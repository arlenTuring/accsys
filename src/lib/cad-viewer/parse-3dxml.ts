import {
  computeBoundsFromPositions,
  computeVertexNormals,
  createEmptyBounds,
  extractCreaseEdges,
  IDENTITY_MAT4,
  mat4From3dxml12,
  mergeBounds,
  multiplyMat4,
  transformBounds,
} from './matrix';
import type {
  CadMeshPrototype,
  CadModel,
  CadOccurrence,
  CadParseWarning,
  CadTreeNode,
  Mat4Tuple,
} from './types';
import {
  findAllDescendants,
  findChild,
  parseXmlLite,
  type XmlLiteNode,
} from './xml-lite';

const DEFAULT_PART_RGB: [number, number, number] = [0.72, 0.77, 0.84];

const utf8NonFatalDecoder = new TextDecoder('utf-8', { fatal: false });
const utf8StrictDecoder = new TextDecoder('utf-8', { fatal: true });
let xmlGb18030Decoder: TextDecoder | null = null;
let xmlBig5Decoder: TextDecoder | null = null;

/**
 * Decodes small/medium XML product structure & Manifest documents (`Manifest.xml`, `.3dxml`),
 * automatically falling back to GB18030/GBK or Big5 when legacy Windows CAD exporters (e.g. Datakit)
 * write GBK/Big5 bytes despite declaring `encoding="utf-8"`.
 */
function decodeUtf8(bytes: Uint8Array): string {
  try {
    return utf8StrictDecoder.decode(bytes);
  } catch {
    // Non-UTF8 byte sequence present (e.g. GBK `<Root>总.3dxml</Root>` in Manifest.xml)
  }
  try {
    if (!xmlGb18030Decoder) {
      xmlGb18030Decoder = new TextDecoder('gb18030', { fatal: false });
    }
    const gbk = xmlGb18030Decoder.decode(bytes);
    let gbkRepl = 0;
    for (let i = 0; i < gbk.length; i++) {
      if (gbk.charCodeAt(i) === 0xfffd) gbkRepl++;
    }
    if (gbkRepl === 0) return gbk;
    if (!xmlBig5Decoder) {
      xmlBig5Decoder = new TextDecoder('big5', { fatal: false });
    }
    const big5 = xmlBig5Decoder.decode(bytes);
    let big5Repl = 0;
    for (let i = 0; i < big5.length; i++) {
      if (big5.charCodeAt(i) === 0xfffd) big5Repl++;
    }
    return big5Repl < gbkRepl ? big5 : gbk;
  } catch {
    return utf8NonFatalDecoder.decode(bytes);
  }
}

function isLikelyXmlBytes(bytes: Uint8Array): boolean {
  let i = 0;
  // Skip UTF-8 BOM if present
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    i = 3;
  }
  while (i < bytes.length && i < 128 && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0d || bytes[i] === 0x0a)) {
    i++;
  }
  return i < bytes.length && bytes[i] === 0x3c; // '<'
}

function normalizeEntryKey(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').trim();
}

function stripUrnPrefix(uri: string): { filePart: string; fragmentId: string | null } {
  let cleaned = uri.trim();
  if (cleaned.toLowerCase().startsWith('urn:3dxml:')) {
    cleaned = cleaned.slice('urn:3dxml:'.length);
  } else if (cleaned.toLowerCase().startsWith('file://')) {
    cleaned = cleaned.slice('file://'.length);
  }
  const hashIdx = cleaned.indexOf('#');
  if (hashIdx >= 0) {
    return {
      filePart: normalizeEntryKey(cleaned.slice(0, hashIdx)),
      fragmentId: cleaned.slice(hashIdx + 1).trim() || null,
    };
  }
  return {
    filePart: normalizeEntryKey(cleaned),
    fragmentId: null,
  };
}

function parseColorFromNode(node: XmlLiteNode | undefined): [number, number, number] | null {
  if (!node) return null;
  const colorNodes = node.tag === 'Color' ? [node] : findAllDescendants(node, 'Color');
  if (colorNodes.length === 0) return null;
  const c = colorNodes[0];
  const rRaw = Number.parseFloat(c.attrs.red ?? c.attrs.r ?? '');
  const gRaw = Number.parseFloat(c.attrs.green ?? c.attrs.g ?? '');
  const bRaw = Number.parseFloat(c.attrs.blue ?? c.attrs.b ?? '');
  if (!Number.isFinite(rRaw) || !Number.isFinite(gRaw) || !Number.isFinite(bRaw)) {
    return null;
  }
  const scale = rRaw > 1.001 || gRaw > 1.001 || bRaw > 1.001 ? 1 / 255 : 1;
  return [
    Math.min(1, Math.max(0, rRaw * scale)),
    Math.min(1, Math.max(0, gRaw * scale)),
    Math.min(1, Math.max(0, bRaw * scale)),
  ];
}

function parseFloatList(raw: string): number[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(/[\s,]+/);
  const out = new Array<number>(parts.length);
  let count = 0;
  for (let i = 0; i < parts.length; i++) {
    const v = Number.parseFloat(parts[i]);
    if (Number.isFinite(v)) {
      out[count++] = v;
    }
  }
  out.length = count;
  return out;
}

function parseIntList(raw: string): number[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(/[\s,]+/);
  const out: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const v = Number.parseInt(parts[i], 10);
    if (Number.isFinite(v) && v >= 0) {
      out.push(v);
    }
  }
  return out;
}

/**
 * Parses a `.3DRep` XML node (either root `<XMLRepresentation>` or an inline `<Representation>` / `<PolygonalRepType>`)
 * into a GPU-ready `CadMeshPrototype`.
 * Handles `<Positions>`, `<Normals>`, `<Faces>` (`triangles`, `strips`, `fans`), per-face `<Color>`,
 * and `<Edges><Polyline vertices="..."/></Edges>`.
 */
export function parse3DRepNodeToPrototype(
  repRoot: XmlLiteNode,
  prototypeId: string,
  prototypeName: string,
  fallbackRgb: [number, number, number] = DEFAULT_PART_RGB,
): CadMeshPrototype | null {
  const polyNodes = findAllDescendants(repRoot, 'PolygonalRepType');
  const bagTargets = polyNodes.length > 0 ? polyNodes : [repRoot];

  const outPositions: number[] = [];
  const outNormals: number[] = [];
  const outColors: number[] = [];
  const outIndices: number[] = [];
  const outEdges: number[] = [];
  let hasCompleteNormals = true;

  for (const poly of bagTargets) {
    const vb = findChild(poly, 'VertexBuffer') ?? findAllDescendants(poly, 'VertexBuffer')[0];
    const posNode = vb ? findChild(vb, 'Positions') : findAllDescendants(poly, 'Positions')[0];
    const normNode = vb ? findChild(vb, 'Normals') : findAllDescendants(poly, 'Normals')[0];

    const rawPos = posNode ? parseFloatList(posNode.text) : [];
    const srcVertexCount = Math.floor(rawPos.length / 3);
    const rawNorm = normNode ? parseFloatList(normNode.text) : [];
    const hasSrcNormals = rawNorm.length >= srcVertexCount * 3 && srcVertexCount > 0;
    if (!hasSrcNormals && srcVertexCount > 0) {
      hasCompleteNormals = false;
    }

    // Track emitted vertex per (srcIdx, quantizedColor) so adjacent faces with distinct CATIA colors never bleed
    const emittedVertexMap = new Map<string, number>();

    const emitVertex = (srcIdx: number, rgb: [number, number, number]): number => {
      const colorKey = `${srcIdx}:${Math.round(rgb[0] * 255)},${Math.round(rgb[1] * 255)},${Math.round(rgb[2] * 255)}`;
      const existing = emittedVertexMap.get(colorKey);
      if (existing !== undefined) return existing;

      const newIdx = outPositions.length / 3;
      outPositions.push(rawPos[srcIdx * 3], rawPos[srcIdx * 3 + 1], rawPos[srcIdx * 3 + 2]);
      if (hasSrcNormals) {
        outNormals.push(rawNorm[srcIdx * 3], rawNorm[srcIdx * 3 + 1], rawNorm[srcIdx * 3 + 2]);
      } else {
        outNormals.push(0, 0, 1);
      }
      outColors.push(rgb[0], rgb[1], rgb[2]);
      emittedVertexMap.set(colorKey, newIdx);
      return newIdx;
    };

    const polyLevelColor =
      parseColorFromNode(findChild(poly, 'SurfaceAttributes')) ?? fallbackRgb;

    if (srcVertexCount > 0) {
      const facesContainers = findAllDescendants(poly, 'Faces');
      const targetContainers = facesContainers.length > 0 ? facesContainers : [poly];

      for (const facesGroup of targetContainers) {
        const groupColor =
          parseColorFromNode(findChild(facesGroup, 'SurfaceAttributes')) ?? polyLevelColor;
        const faceNodes = facesGroup.children.filter((c) => c.tag === 'Face');

        for (const face of faceNodes) {
          const faceColor =
            parseColorFromNode(findChild(face, 'SurfaceAttributes')) ?? groupColor;

          // 1. Direct triangles ("i0 i1 i2 ...")
          const triRaw =
            face.attrs.triangles ?? findChild(face, 'Triangles')?.text ?? '';
          if (triRaw) {
            const triIdx = parseIntList(triRaw);
            for (let i = 0; i + 2 < triIdx.length; i += 3) {
              const a = triIdx[i];
              const b = triIdx[i + 1];
              const c = triIdx[i + 2];
              if (a < srcVertexCount && b < srcVertexCount && c < srcVertexCount) {
                outIndices.push(
                  emitVertex(a, faceColor),
                  emitVertex(b, faceColor),
                  emitVertex(c, faceColor),
                );
              }
            }
          }

          // 2. Comma-separated triangle strips ("s0 s1 s2 s3, t0 t1 t2 ...")
          const stripsRaw =
            face.attrs.strips ??
            findChild(face, 'Strips')?.text ??
            findChild(face, 'TriangleStrips')?.text ??
            '';
          if (stripsRaw) {
            const stripGroups = stripsRaw.split(',');
            for (const stripStr of stripGroups) {
              const strip = parseIntList(stripStr);
              for (let k = 2; k < strip.length; k++) {
                const i0 = k % 2 === 0 ? strip[k - 2] : strip[k - 1];
                const i1 = k % 2 === 0 ? strip[k - 1] : strip[k - 2];
                const i2 = strip[k];
                if (
                  i0 < srcVertexCount &&
                  i1 < srcVertexCount &&
                  i2 < srcVertexCount &&
                  i0 !== i1 &&
                  i1 !== i2 &&
                  i0 !== i2
                ) {
                  outIndices.push(
                    emitVertex(i0, faceColor),
                    emitVertex(i1, faceColor),
                    emitVertex(i2, faceColor),
                  );
                }
              }
            }
          }

          // 3. Comma-separated triangle fans ("f0 f1 f2 f3, g0 g1 g2 ...")
          const fansRaw =
            face.attrs.fans ??
            findChild(face, 'Fans')?.text ??
            findChild(face, 'TriangleFans')?.text ??
            '';
          if (fansRaw) {
            const fanGroups = fansRaw.split(',');
            for (const fanStr of fanGroups) {
              const fan = parseIntList(fanStr);
              if (fan.length >= 3) {
                const hub = fan[0];
                for (let k = 2; k < fan.length; k++) {
                  const i1 = fan[k - 1];
                  const i2 = fan[k];
                  if (hub < srcVertexCount && i1 < srcVertexCount && i2 < srcVertexCount) {
                    outIndices.push(
                      emitVertex(hub, faceColor),
                      emitVertex(i1, faceColor),
                      emitVertex(i2, faceColor),
                    );
                  }
                }
              }
            }
          }
        }
      }
    }

    // 4. Feature edges: `<Edges>` -> `<Polyline vertices="x0 y0 z0, x1 y1 z1 ..."/>`
    const edgeGroups = findAllDescendants(poly, 'Edges');
    const polylineSources =
      edgeGroups.length > 0
        ? edgeGroups.flatMap((eg) => findAllDescendants(eg, 'Polyline'))
        : findAllDescendants(poly, 'Polyline');

    for (const pl of polylineSources) {
      const rawVerts = (pl.attrs.vertices ?? pl.text ?? '').trim();
      if (!rawVerts) continue;

      // Check if comma-separated 3D point tuples ("x0 y0 z0, x1 y1 z1") or flat floats / indices
      if (rawVerts.includes(',')) {
        const pointTokens = rawVerts.split(',');
        const pts: [number, number, number][] = [];
        for (const tok of pointTokens) {
          const coords = parseFloatList(tok);
          if (coords.length >= 3) {
            pts.push([coords[0], coords[1], coords[2]]);
          } else if (coords.length === 1 && Number.isInteger(coords[0])) {
            const idx = coords[0];
            if (idx >= 0 && idx < srcVertexCount) {
              pts.push([rawPos[idx * 3], rawPos[idx * 3 + 1], rawPos[idx * 3 + 2]]);
            }
          }
        }
        for (let i = 0; i + 1 < pts.length; i++) {
          outEdges.push(
            pts[i][0], pts[i][1], pts[i][2],
            pts[i + 1][0], pts[i + 1][1], pts[i + 1][2],
          );
        }
      } else {
        const nums = parseFloatList(rawVerts);
        // Heuristic: if every value is an integer index < srcVertexCount and not a multiple of 3 coords, or explicitly indexed
        const allValidIndices =
          srcVertexCount > 0 &&
          nums.length >= 2 &&
          nums.every((n) => Number.isInteger(n) && n >= 0 && n < srcVertexCount) &&
          nums.length % 3 !== 0;

        if (allValidIndices) {
          for (let i = 0; i + 1 < nums.length; i++) {
            const a = nums[i] * 3;
            const b = nums[i + 1] * 3;
            outEdges.push(
              rawPos[a], rawPos[a + 1], rawPos[a + 2],
              rawPos[b], rawPos[b + 1], rawPos[b + 2],
            );
          }
        } else if (nums.length >= 6) {
          const ptCount = Math.floor(nums.length / 3);
          for (let i = 0; i + 1 < ptCount; i++) {
            const a = i * 3;
            const b = (i + 1) * 3;
            outEdges.push(
              nums[a], nums[a + 1], nums[a + 2],
              nums[b], nums[b + 1], nums[b + 2],
            );
          }
        }
      }
    }
  }

  if (outIndices.length === 0 || outPositions.length === 0) {
    return null;
  }

  const positions = new Float32Array(outPositions);
  const indices = new Uint32Array(outIndices);
  const normals = hasCompleteNormals
    ? new Float32Array(outNormals)
    : computeVertexNormals(positions, indices);
  const colors = new Float32Array(outColors);
  const edgeSegments =
    outEdges.length > 0
      ? new Float32Array(outEdges)
      : extractCreaseEdges(positions, indices, 32);

  return {
    id: prototypeId,
    name: prototypeName,
    positions,
    normals,
    colors,
    indices,
    edgeSegments,
    triangleCount: Math.floor(indices.length / 3),
    vertexCount: Math.floor(positions.length / 3),
    localBounds: computeBoundsFromPositions(positions),
  };
}

// ============================================================================
// High-Capacity Direct Byte-Scanner for Large `.3DRep` Meshes (600 MB+ / 5M+ tris)
// Avoids V8's ~512 MiB maximum JS string limit and full-DOM allocation overhead.
// ============================================================================

class GrowableFloat32 {
  buf: Float32Array;
  length = 0;
  constructor(initialCapacity = 4096) {
    this.buf = new Float32Array(initialCapacity);
  }
  private ensure(extra: number) {
    const needed = this.length + extra;
    if (needed <= this.buf.length) return;
    let nextCap = Math.max(needed, Math.floor(this.buf.length * 1.6) + 1024);
    if (nextCap < needed) nextCap = needed;
    const next = new Float32Array(nextCap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }
  push(v: number) {
    if (this.length + 1 > this.buf.length) this.ensure(1);
    this.buf[this.length++] = v;
  }
  push3(a: number, b: number, c: number) {
    if (this.length + 3 > this.buf.length) this.ensure(3);
    const o = this.length;
    this.buf[o] = a;
    this.buf[o + 1] = b;
    this.buf[o + 2] = c;
    this.length = o + 3;
  }
  push6(a: number, b: number, c: number, d: number, e: number, f: number) {
    if (this.length + 6 > this.buf.length) this.ensure(6);
    const o = this.length;
    this.buf[o] = a;
    this.buf[o + 1] = b;
    this.buf[o + 2] = c;
    this.buf[o + 3] = d;
    this.buf[o + 4] = e;
    this.buf[o + 5] = f;
    this.length = o + 6;
  }
  toExact(): Float32Array {
    return this.length === this.buf.length
      ? this.buf
      : this.buf.slice(0, this.length);
  }
}

class GrowableUint32 {
  buf: Uint32Array;
  length = 0;
  constructor(initialCapacity = 4096) {
    this.buf = new Uint32Array(initialCapacity);
  }
  private ensure(extra: number) {
    const needed = this.length + extra;
    if (needed <= this.buf.length) return;
    let nextCap = Math.max(needed, Math.floor(this.buf.length * 1.6) + 1024);
    if (nextCap < needed) nextCap = needed;
    const next = new Uint32Array(nextCap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }
  push3(a: number, b: number, c: number) {
    if (this.length + 3 > this.buf.length) this.ensure(3);
    const o = this.length;
    this.buf[o] = a;
    this.buf[o + 1] = b;
    this.buf[o + 2] = c;
    this.length = o + 3;
  }
  toExact(): Uint32Array {
    return this.length === this.buf.length
      ? this.buf
      : this.buf.slice(0, this.length);
  }
}

function asciiCodes(str: string): number[] {
  const arr = new Array<number>(str.length);
  for (let i = 0; i < str.length; i++) arr[i] = str.charCodeAt(i);
  return arr;
}

const PAT_REP_OPEN = asciiCodes('<Rep');
const PAT_REP_CLOSE = asciiCodes('</Rep>');
const PAT_POLY_OPEN = asciiCodes('<PolygonalRepType');
const PAT_POLY_CLOSE = asciiCodes('</PolygonalRepType>');
const PAT_BAG_TYPE = asciiCodes('BagRepType');
const PAT_POS_OPEN = asciiCodes('<Positions');
const PAT_POS_CLOSE = asciiCodes('</Positions>');
const PAT_NORM_OPEN = asciiCodes('<Normals');
const PAT_NORM_CLOSE = asciiCodes('</Normals>');
const PAT_FACES_OPEN = asciiCodes('<Faces');
const PAT_FACES_CLOSE = asciiCodes('</Faces>');
const PAT_FACE_OPEN = asciiCodes('<Face');
const PAT_FACE_CLOSE = asciiCodes('</Face>');
const PAT_TRIANGLES_OPEN = asciiCodes('<Triangles');
const PAT_TRIANGLES_CLOSE = asciiCodes('</Triangles>');
const PAT_STRIPS_OPEN = asciiCodes('<Strips');
const PAT_STRIPS_CLOSE = asciiCodes('</Strips>');
const PAT_TRISTRIPS_OPEN = asciiCodes('<TriangleStrips');
const PAT_TRISTRIPS_CLOSE = asciiCodes('</TriangleStrips>');
const PAT_FANS_OPEN = asciiCodes('<Fans');
const PAT_FANS_CLOSE = asciiCodes('</Fans>');
const PAT_TRIFANS_OPEN = asciiCodes('<TriangleFans');
const PAT_TRIFANS_CLOSE = asciiCodes('</TriangleFans>');
const PAT_COLOR_OPEN = asciiCodes('<Color');
const PAT_POLYLINE_OPEN = asciiCodes('<Polyline');
const PAT_POLYLINE_CLOSE = asciiCodes('</Polyline>');

const ATTR_ID = asciiCodes('id');
const ATTR_RED = asciiCodes('red');
const ATTR_R = asciiCodes('r');
const ATTR_GREEN = asciiCodes('green');
const ATTR_G = asciiCodes('g');
const ATTR_BLUE = asciiCodes('blue');
const ATTR_B = asciiCodes('b');
const ATTR_TRIANGLES = asciiCodes('triangles');
const ATTR_STRIPS = asciiCodes('strips');
const ATTR_FANS = asciiCodes('fans');
const ATTR_VERTICES = asciiCodes('vertices');

function isXmlWs(b: number): boolean {
  return b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
}

function isTagBoundary(b: number): boolean {
  return b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x3e || b === 0x2f;
}

function findByteInRange(
  bytes: Uint8Array,
  target: number,
  from: number,
  end: number,
): number {
  if (from >= end) return -1;
  const hit = bytes.indexOf(target, from);
  return hit !== -1 && hit < end ? hit : -1;
}

function indexOfSeqInRange(
  bytes: Uint8Array,
  pat: number[],
  from: number,
  end: number,
): number {
  const pLen = pat.length;
  const limit = end - pLen;
  if (from > limit) return -1;
  const b0 = pat[0];
  let pos = from;
  while (pos <= limit) {
    const hit = bytes.indexOf(b0, pos);
    if (hit === -1 || hit > limit) return -1;
    let matched = true;
    for (let j = 1; j < pLen; j++) {
      if (bytes[hit + j] !== pat[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return hit;
    pos = hit + 1;
  }
  return -1;
}

function indexOfTagOpenInRange(
  bytes: Uint8Array,
  pat: number[],
  from: number,
  end: number,
): number {
  const pLen = pat.length;
  let pos = from;
  while (pos <= end - pLen) {
    const hit = indexOfSeqInRange(bytes, pat, pos, end);
    if (hit === -1) return -1;
    const afterIdx = hit + pLen;
    if (afterIdx < end && isTagBoundary(bytes[afterIdx])) {
      return hit;
    }
    pos = hit + 1;
  }
  return -1;
}

/**
 * O(attribute-count) XML opening-tag attribute lookup that jumps over quoted attribute bodies
 * via native SIMD `Uint8Array.indexOf`, avoiding O(attribute-body-length) scans on huge `<Face triangles="...">` tags.
 */
function findAttrValueSpan(
  bytes: Uint8Array,
  tagStart: number,
  tagGt: number,
  attrPat: number[],
): [number, number] | null {
  const aLen = attrPat.length;
  let i = tagStart + 1;
  // Skip opening tag name
  while (i < tagGt && !isXmlWs(bytes[i]) && bytes[i] !== 0x2f) i++;

  while (i < tagGt) {
    while (i < tagGt && isXmlWs(bytes[i])) i++;
    if (i >= tagGt || bytes[i] === 0x2f) return null;

    const nameStart = i;
    while (
      i < tagGt &&
      !isXmlWs(bytes[i]) &&
      bytes[i] !== 0x3d /* '=' */ &&
      bytes[i] !== 0x2f
    ) {
      i++;
    }
    const nameEnd = i;

    while (i < tagGt && isXmlWs(bytes[i])) i++;
    if (i >= tagGt || bytes[i] !== 0x3d) {
      continue;
    }
    i++; // skip '='
    while (i < tagGt && isXmlWs(bytes[i])) i++;
    if (i >= tagGt) return null;

    const quote = bytes[i];
    if (quote !== 0x22 && quote !== 0x27) {
      while (i < tagGt && !isXmlWs(bytes[i])) i++;
      continue;
    }

    const valStart = i + 1;
    const valEnd = findByteInRange(bytes, quote, valStart, tagGt);
    if (valEnd === -1) return null;

    if (nameEnd - nameStart === aLen) {
      let match = true;
      for (let j = 0; j < aLen; j++) {
        if (bytes[nameStart + j] !== attrPat[j]) {
          match = false;
          break;
        }
      }
      if (match) return [valStart, valEnd];
    }

    i = valEnd + 1;
  }
  return null;
}

function parseAsciiFloatInSpan(
  bytes: Uint8Array,
  start: number,
  end: number,
): number {
  let i = start;
  while (i < end && isXmlWs(bytes[i])) i++;
  if (i >= end) return Number.NaN;

  let neg = false;
  if (bytes[i] === 0x2d /* '-' */) {
    neg = true;
    i++;
  } else if (bytes[i] === 0x2b /* '+' */) {
    i++;
  }

  let mantissa = 0;
  let hasDigits = false;
  while (i < end) {
    const d = bytes[i] - 48;
    if (d < 0 || d > 9) break;
    mantissa = mantissa * 10 + d;
    hasDigits = true;
    i++;
  }

  let fracExp = 0;
  if (i < end && bytes[i] === 0x2e /* '.' */) {
    i++;
    while (i < end) {
      const d = bytes[i] - 48;
      if (d < 0 || d > 9) break;
      mantissa = mantissa * 10 + d;
      fracExp--;
      hasDigits = true;
      i++;
    }
  }

  if (!hasDigits) return Number.NaN;

  let exp = fracExp;
  if (i < end && (bytes[i] === 0x65 || bytes[i] === 0x45) /* 'e' | 'E' */) {
    i++;
    let expNeg = false;
    if (i < end && bytes[i] === 0x2d) {
      expNeg = true;
      i++;
    } else if (i < end && bytes[i] === 0x2b) {
      i++;
    }
    let eVal = 0;
    while (i < end) {
      const d = bytes[i] - 48;
      if (d < 0 || d > 9) break;
      eVal = eVal * 10 + d;
      i++;
    }
    exp += expNeg ? -eVal : eVal;
  }

  const val = exp === 0 ? mantissa : mantissa * Math.pow(10, exp);
  return neg ? -val : val;
}

function scanFloatsFromByteSpan(
  bytes: Uint8Array,
  start: number,
  end: number,
  estimatedFloats = 256,
): Float32Array {
  const out = new GrowableFloat32(Math.max(64, estimatedFloats));
  let i = start;
  while (i < end) {
    const b = bytes[i];
    const isStart =
      (b >= 48 && b <= 57) || b === 0x2d || b === 0x2b || b === 0x2e;
    if (!isStart) {
      i++;
      continue;
    }
    let tEnd = i + 1;
    while (tEnd < end) {
      const c = bytes[tEnd];
      if (
        (c >= 48 && c <= 57) ||
        c === 0x2e ||
        c === 0x65 ||
        c === 0x45 ||
        c === 0x2d ||
        c === 0x2b
      ) {
        tEnd++;
      } else {
        break;
      }
    }
    const v = parseAsciiFloatInSpan(bytes, i, tEnd);
    if (Number.isFinite(v)) {
      out.push(v);
    }
    i = tEnd;
  }
  return out.toExact();
}

function parseColorInByteSpan(
  bytes: Uint8Array,
  start: number,
  end: number,
): [number, number, number] | null {
  const cOpen = indexOfTagOpenInRange(bytes, PAT_COLOR_OPEN, start, end);
  if (cOpen === -1) return null;
  const cGt = findByteInRange(bytes, 0x3e, cOpen + 6, end);
  if (cGt === -1) return null;

  const rSpan =
    findAttrValueSpan(bytes, cOpen, cGt, ATTR_RED) ??
    findAttrValueSpan(bytes, cOpen, cGt, ATTR_R);
  const gSpan =
    findAttrValueSpan(bytes, cOpen, cGt, ATTR_GREEN) ??
    findAttrValueSpan(bytes, cOpen, cGt, ATTR_G);
  const bSpan =
    findAttrValueSpan(bytes, cOpen, cGt, ATTR_BLUE) ??
    findAttrValueSpan(bytes, cOpen, cGt, ATTR_B);
  if (!rSpan || !gSpan || !bSpan) return null;

  const rRaw = parseAsciiFloatInSpan(bytes, rSpan[0], rSpan[1]);
  const gRaw = parseAsciiFloatInSpan(bytes, gSpan[0], gSpan[1]);
  const bRaw = parseAsciiFloatInSpan(bytes, bSpan[0], bSpan[1]);
  if (!Number.isFinite(rRaw) || !Number.isFinite(gRaw) || !Number.isFinite(bRaw)) {
    return null;
  }
  const scale = rRaw > 1.001 || gRaw > 1.001 || bRaw > 1.001 ? 1 / 255 : 1;
  return [
    Math.min(1, Math.max(0, rRaw * scale)),
    Math.min(1, Math.max(0, gRaw * scale)),
    Math.min(1, Math.max(0, bRaw * scale)),
  ];
}

function emitTrianglesFromByteSpan(
  bytes: Uint8Array,
  start: number,
  end: number,
  srcVertexCount: number,
  emitV: (srcIdx: number) => number,
  outIndices: GrowableUint32,
) {
  let i = start;
  let k = 0;
  let a = 0;
  let b = 0;
  while (i < end) {
    const ch = bytes[i];
    if (ch < 48 || ch > 57) {
      // Skip negative tokens if any malformed negative index exists
      if (ch === 0x2d) {
        i++;
        while (i < end && bytes[i] >= 48 && bytes[i] <= 57) i++;
        continue;
      }
      i++;
      continue;
    }
    let val = ch - 48;
    i++;
    while (i < end) {
      const d = bytes[i] - 48;
      if (d < 0 || d > 9) break;
      val = val * 10 + d;
      i++;
    }
    if (k === 0) {
      a = val;
      k = 1;
    } else if (k === 1) {
      b = val;
      k = 2;
    } else {
      const c = val;
      k = 0;
      if (a < srcVertexCount && b < srcVertexCount && c < srcVertexCount) {
        outIndices.push3(emitV(a), emitV(b), emitV(c));
      }
    }
  }
}

function emitStripsFromByteSpan(
  bytes: Uint8Array,
  start: number,
  end: number,
  srcVertexCount: number,
  emitV: (srcIdx: number) => number,
  outIndices: GrowableUint32,
) {
  let i = start;
  let k = 0;
  let prev2 = 0;
  let prev1 = 0;
  while (i < end) {
    const ch = bytes[i];
    if (ch === 0x2c /* ',' separates strips */) {
      k = 0;
      i++;
      continue;
    }
    if (ch < 48 || ch > 57) {
      if (ch === 0x2d) {
        i++;
        while (i < end && bytes[i] >= 48 && bytes[i] <= 57) i++;
        continue;
      }
      i++;
      continue;
    }
    let val = ch - 48;
    i++;
    while (i < end) {
      const d = bytes[i] - 48;
      if (d < 0 || d > 9) break;
      val = val * 10 + d;
      i++;
    }
    if (k === 0) {
      prev2 = val;
    } else if (k === 1) {
      prev1 = val;
    } else {
      const i0 = k % 2 === 0 ? prev2 : prev1;
      const i1 = k % 2 === 0 ? prev1 : prev2;
      const i2 = val;
      if (
        i0 < srcVertexCount &&
        i1 < srcVertexCount &&
        i2 < srcVertexCount &&
        i0 !== i1 &&
        i1 !== i2 &&
        i0 !== i2
      ) {
        outIndices.push3(emitV(i0), emitV(i1), emitV(i2));
      }
      prev2 = prev1;
      prev1 = val;
    }
    k++;
  }
}

function emitFansFromByteSpan(
  bytes: Uint8Array,
  start: number,
  end: number,
  srcVertexCount: number,
  emitV: (srcIdx: number) => number,
  outIndices: GrowableUint32,
) {
  let i = start;
  let k = 0;
  let hub = 0;
  let prev = 0;
  while (i < end) {
    const ch = bytes[i];
    if (ch === 0x2c /* ',' separates fans */) {
      k = 0;
      i++;
      continue;
    }
    if (ch < 48 || ch > 57) {
      if (ch === 0x2d) {
        i++;
        while (i < end && bytes[i] >= 48 && bytes[i] <= 57) i++;
        continue;
      }
      i++;
      continue;
    }
    let val = ch - 48;
    i++;
    while (i < end) {
      const d = bytes[i] - 48;
      if (d < 0 || d > 9) break;
      val = val * 10 + d;
      i++;
    }
    if (k === 0) {
      hub = val;
    } else if (k === 1) {
      prev = val;
    } else {
      if (hub < srcVertexCount && prev < srcVertexCount && val < srcVertexCount) {
        outIndices.push3(emitV(hub), emitV(prev), emitV(val));
      }
      prev = val;
    }
    k++;
  }
}

function findChildElementBodySpan(
  bytes: Uint8Array,
  openPat: number[],
  closePat: number[],
  start: number,
  end: number,
): [number, number] | null {
  const openIdx = indexOfTagOpenInRange(bytes, openPat, start, end);
  if (openIdx === -1) return null;
  const gt = findByteInRange(bytes, 0x3e, openIdx + openPat.length, end);
  if (gt === -1 || bytes[gt - 1] === 0x2f) return null;
  const closeIdx = indexOfSeqInRange(bytes, closePat, gt + 1, end);
  if (closeIdx === -1) return null;
  return [gt + 1, closeIdx];
}

/**
 * Direct UTF-8/ASCII byte-level `.3DRep` parser capable of decoding 600 MB+ multi-thousand-rep
 * `.3DRep` files (e.g. full vehicle assemblies exported by Datakit / CATIA) without hitting V8's
 * 512 MiB JS string limit or building millions of XML DOM objects.
 */
export function parse3DRepBytesToPrototype(
  bytes: Uint8Array,
  prototypeId: string,
  prototypeName: string,
  targetFragmentId: string | null = null,
  fallbackRgb: [number, number, number] = DEFAULT_PART_RGB,
): CadMeshPrototype | null {
  const totalLen = bytes.byteLength;
  const polySpans: [number, number, string | null][] = [];

  // 1. Collect all leaf `<Rep ...>` (excluding `BagRepType`) or `<PolygonalRepType ...>` byte spans
  // IMPORTANT: bound `polyHit` search to `repHit` so missing `<PolygonalRepType>` never causes O(N^2) rescans to EOF!
  let cursor = 0;
  while (cursor < totalLen) {
    const repHit = indexOfTagOpenInRange(bytes, PAT_REP_OPEN, cursor, totalLen);
    const polySearchEnd =
      repHit !== -1
        ? Math.min(totalLen, repHit + PAT_POLY_OPEN.length + 1)
        : totalLen;
    const polyHit = indexOfTagOpenInRange(
      bytes,
      PAT_POLY_OPEN,
      cursor,
      polySearchEnd,
    );
    let openIdx = -1;
    let isPolyTag = false;
    if (repHit !== -1 && (polyHit === -1 || repHit <= polyHit)) {
      openIdx = repHit;
    } else if (polyHit !== -1) {
      openIdx = polyHit;
      isPolyTag = true;
    } else {
      break;
    }

    const openPatLen = isPolyTag ? PAT_POLY_OPEN.length : PAT_REP_OPEN.length;
    const tagGt = findByteInRange(bytes, 0x3e, openIdx + openPatLen, totalLen);
    if (tagGt === -1) break;

    if (bytes[tagGt - 1] === 0x2f /* self-closing '/>' */) {
      cursor = tagGt + 1;
      continue;
    }
    if (!isPolyTag && indexOfSeqInRange(bytes, PAT_BAG_TYPE, openIdx, tagGt) !== -1) {
      // Container BagRepType — step inside its body to scan child PolygonalRepType `<Rep>` blocks
      cursor = tagGt + 1;
      continue;
    }

    const closePat = isPolyTag ? PAT_POLY_CLOSE : PAT_REP_CLOSE;
    const closeIdx = indexOfSeqInRange(bytes, closePat, tagGt + 1, totalLen);
    if (closeIdx === -1) break;

    let repId: string | null = null;
    if (targetFragmentId) {
      const idSpan = findAttrValueSpan(bytes, openIdx, tagGt, ATTR_ID);
      if (idSpan) {
        repId = utf8NonFatalDecoder.decode(bytes.subarray(idSpan[0], idSpan[1])).trim();
      }
    }

    polySpans.push([tagGt + 1, closeIdx, repId]);
    cursor = closeIdx + closePat.length;
  }

  if (polySpans.length === 0) {
    polySpans.push([0, totalLen, null]);
  }

  let activeSpans = polySpans;
  if (targetFragmentId) {
    const exact = polySpans.filter((s) => s[2] === targetFragmentId);
    if (exact.length > 0) activeSpans = exact;
  }

  const approxVertHint = Math.min(8_000_000, Math.max(1024, Math.floor(totalLen / 96)));
  const outPositions = new GrowableFloat32(approxVertHint * 3);
  const outNormals = new GrowableFloat32(approxVertHint * 3);
  const outColors = new GrowableFloat32(approxVertHint * 3);
  const outIndices = new GrowableUint32(approxVertHint * 3);
  const outEdges = new GrowableFloat32(1024);
  let hasCompleteNormals = true;

  for (let sIdx = 0; sIdx < activeSpans.length; sIdx++) {
    const [repStart, repEnd] = activeSpans[sIdx];

    const posSpan = findChildElementBodySpan(
      bytes,
      PAT_POS_OPEN,
      PAT_POS_CLOSE,
      repStart,
      repEnd,
    );
    const rawPos = posSpan
      ? scanFloatsFromByteSpan(
          bytes,
          posSpan[0],
          posSpan[1],
          Math.max(64, Math.floor((posSpan[1] - posSpan[0]) / 8)),
        )
      : new Float32Array(0);
    const srcVertexCount = Math.floor(rawPos.length / 3);

    const normSpan = findChildElementBodySpan(
      bytes,
      PAT_NORM_OPEN,
      PAT_NORM_CLOSE,
      repStart,
      repEnd,
    );
    const rawNorm = normSpan
      ? scanFloatsFromByteSpan(bytes, normSpan[0], normSpan[1], srcVertexCount * 3)
      : new Float32Array(0);
    const hasSrcNormals =
      rawNorm.length >= srcVertexCount * 3 && srcVertexCount > 0;
    if (!hasSrcNormals && srcVertexCount > 0) {
      hasCompleteNormals = false;
    }

    if (srcVertexCount > 0) {
      // Zero-string per-vertex (srcIdx, quantized 24-bit RGB) deduplicator
      const firstSlot = new Int32Array(srcVertexCount);
      firstSlot.fill(-1);
      const firstRgbKey = new Int32Array(srcVertexCount);
      let overflowMap: Map<number, number> | null = null;

      let activeR = fallbackRgb[0];
      let activeG = fallbackRgb[1];
      let activeB = fallbackRgb[2];
      let activeRgbKey =
        (Math.round(activeR * 255) << 16) |
        (Math.round(activeG * 255) << 8) |
        Math.round(activeB * 255);

      const setActiveColor = (rgb: [number, number, number]) => {
        activeR = rgb[0];
        activeG = rgb[1];
        activeB = rgb[2];
        activeRgbKey =
          (Math.round(activeR * 255) << 16) |
          (Math.round(activeG * 255) << 8) |
          Math.round(activeB * 255);
      };

      const emitVertexForActiveColor = (srcIdx: number): number => {
        const slot = firstSlot[srcIdx];
        if (slot === -1) {
          const newIdx = outPositions.length / 3;
          const p3 = srcIdx * 3;
          outPositions.push3(rawPos[p3], rawPos[p3 + 1], rawPos[p3 + 2]);
          if (hasSrcNormals) {
            outNormals.push3(rawNorm[p3], rawNorm[p3 + 1], rawNorm[p3 + 2]);
          } else {
            outNormals.push3(0, 0, 1);
          }
          outColors.push3(activeR, activeG, activeB);
          firstSlot[srcIdx] = newIdx;
          firstRgbKey[srcIdx] = activeRgbKey;
          return newIdx;
        }
        if (firstRgbKey[srcIdx] === activeRgbKey) {
          return slot;
        }
        if (!overflowMap) overflowMap = new Map<number, number>();
        const mapKey = srcIdx * 16777216 + activeRgbKey;
        const hit = overflowMap.get(mapKey);
        if (hit !== undefined) return hit;

        const newIdx = outPositions.length / 3;
        const p3 = srcIdx * 3;
        outPositions.push3(rawPos[p3], rawPos[p3 + 1], rawPos[p3 + 2]);
        if (hasSrcNormals) {
          outNormals.push3(rawNorm[p3], rawNorm[p3 + 1], rawNorm[p3 + 2]);
        } else {
          outNormals.push3(0, 0, 1);
        }
        outColors.push3(activeR, activeG, activeB);
        overflowMap.set(mapKey, newIdx);
        return newIdx;
      };

      // Locate `<Faces>` groups (or scan `[repStart .. repEnd]` directly if `<Face>` is ungrouped)
      const firstFacesOpen = indexOfTagOpenInRange(
        bytes,
        PAT_FACES_OPEN,
        repStart,
        repEnd,
      );
      const polyHeaderEnd = firstFacesOpen !== -1 ? firstFacesOpen : repEnd;
      const polyColor =
        parseColorInByteSpan(bytes, repStart, polyHeaderEnd) ?? fallbackRgb;

      const facesRanges: [number, number][] = [];
      if (firstFacesOpen !== -1) {
        let fp = firstFacesOpen;
        while (fp < repEnd) {
          const fOpen = indexOfTagOpenInRange(bytes, PAT_FACES_OPEN, fp, repEnd);
          if (fOpen === -1) break;
          const fGt = findByteInRange(bytes, 0x3e, fOpen + PAT_FACES_OPEN.length, repEnd);
          if (fGt === -1) break;
          if (bytes[fGt - 1] === 0x2f) {
            fp = fGt + 1;
            continue;
          }
          const fClose = indexOfSeqInRange(bytes, PAT_FACES_CLOSE, fGt + 1, repEnd);
          if (fClose === -1) break;
          facesRanges.push([fGt + 1, fClose]);
          fp = fClose + PAT_FACES_CLOSE.length;
        }
      } else {
        facesRanges.push([repStart, repEnd]);
      }

      for (const [fgStart, fgEnd] of facesRanges) {
        const firstFaceIdx = indexOfTagOpenInRange(bytes, PAT_FACE_OPEN, fgStart, fgEnd);
        if (firstFaceIdx === -1) continue;
        const groupColor =
          parseColorInByteSpan(bytes, fgStart, firstFaceIdx) ?? polyColor;

        let fCur = firstFaceIdx;
        while (fCur < fgEnd) {
          const faceOpen = indexOfTagOpenInRange(bytes, PAT_FACE_OPEN, fCur, fgEnd);
          if (faceOpen === -1) break;
          const faceGt = findByteInRange(
            bytes,
            0x3e,
            faceOpen + PAT_FACE_OPEN.length,
            fgEnd,
          );
          if (faceGt === -1) break;

          const selfClosing = bytes[faceGt - 1] === 0x2f;
          let faceBodyStart = faceGt + 1;
          let faceBodyEnd = faceGt + 1;
          let nextCursor = faceGt + 1;

          if (!selfClosing) {
            const faceClose = indexOfSeqInRange(
              bytes,
              PAT_FACE_CLOSE,
              faceGt + 1,
              fgEnd,
            );
            if (faceClose === -1) break;
            faceBodyStart = faceGt + 1;
            faceBodyEnd = faceClose;
            nextCursor = faceClose + PAT_FACE_CLOSE.length;
          }

          const faceColor =
            !selfClosing
              ? parseColorInByteSpan(bytes, faceBodyStart, faceBodyEnd) ?? groupColor
              : groupColor;
          setActiveColor(faceColor);

          // 1. `triangles="..."` or `<Triangles>...</Triangles>`
          const triSpan =
            findAttrValueSpan(bytes, faceOpen, faceGt, ATTR_TRIANGLES) ??
            (!selfClosing
              ? findChildElementBodySpan(
                  bytes,
                  PAT_TRIANGLES_OPEN,
                  PAT_TRIANGLES_CLOSE,
                  faceBodyStart,
                  faceBodyEnd,
                )
              : null);
          if (triSpan) {
            emitTrianglesFromByteSpan(
              bytes,
              triSpan[0],
              triSpan[1],
              srcVertexCount,
              emitVertexForActiveColor,
              outIndices,
            );
          }

          // 2. `strips="..."` or `<Strips>` / `<TriangleStrips>`
          const stripsSpan =
            findAttrValueSpan(bytes, faceOpen, faceGt, ATTR_STRIPS) ??
            (!selfClosing
              ? findChildElementBodySpan(
                  bytes,
                  PAT_STRIPS_OPEN,
                  PAT_STRIPS_CLOSE,
                  faceBodyStart,
                  faceBodyEnd,
                ) ??
                findChildElementBodySpan(
                  bytes,
                  PAT_TRISTRIPS_OPEN,
                  PAT_TRISTRIPS_CLOSE,
                  faceBodyStart,
                  faceBodyEnd,
                )
              : null);
          if (stripsSpan) {
            emitStripsFromByteSpan(
              bytes,
              stripsSpan[0],
              stripsSpan[1],
              srcVertexCount,
              emitVertexForActiveColor,
              outIndices,
            );
          }

          // 3. `fans="..."` or `<Fans>` / `<TriangleFans>`
          const fansSpan =
            findAttrValueSpan(bytes, faceOpen, faceGt, ATTR_FANS) ??
            (!selfClosing
              ? findChildElementBodySpan(
                  bytes,
                  PAT_FANS_OPEN,
                  PAT_FANS_CLOSE,
                  faceBodyStart,
                  faceBodyEnd,
                ) ??
                findChildElementBodySpan(
                  bytes,
                  PAT_TRIFANS_OPEN,
                  PAT_TRIFANS_CLOSE,
                  faceBodyStart,
                  faceBodyEnd,
                )
              : null);
          if (fansSpan) {
            emitFansFromByteSpan(
              bytes,
              fansSpan[0],
              fansSpan[1],
              srcVertexCount,
              emitVertexForActiveColor,
              outIndices,
            );
          }

          fCur = nextCursor;
        }
      }
    }

    // 4. `<Polyline vertices="..."/>` or `<Polyline>...</Polyline>`
    let plCur = repStart;
    while (plCur < repEnd) {
      const plOpen = indexOfTagOpenInRange(bytes, PAT_POLYLINE_OPEN, plCur, repEnd);
      if (plOpen === -1) break;
      const plGt = findByteInRange(
        bytes,
        0x3e,
        plOpen + PAT_POLYLINE_OPEN.length,
        repEnd,
      );
      if (plGt === -1) break;
      const selfClosing = bytes[plGt - 1] === 0x2f;
      let vSpan = findAttrValueSpan(bytes, plOpen, plGt, ATTR_VERTICES);
      let nextPl = plGt + 1;
      if (!selfClosing) {
        const plClose = indexOfSeqInRange(
          bytes,
          PAT_POLYLINE_CLOSE,
          plGt + 1,
          repEnd,
        );
        if (plClose === -1) break;
        if (!vSpan) vSpan = [plGt + 1, plClose];
        nextPl = plClose + PAT_POLYLINE_CLOSE.length;
      }

      if (vSpan && vSpan[1] > vSpan[0]) {
        const rawVerts = utf8NonFatalDecoder
          .decode(bytes.subarray(vSpan[0], vSpan[1]))
          .trim();
        if (rawVerts.includes(',')) {
          const pointTokens = rawVerts.split(',');
          const pts: [number, number, number][] = [];
          for (const tok of pointTokens) {
            const coords = parseFloatList(tok);
            if (coords.length >= 3) {
              pts.push([coords[0], coords[1], coords[2]]);
            } else if (coords.length === 1 && Number.isInteger(coords[0])) {
              const idx = coords[0];
              if (idx >= 0 && idx < srcVertexCount) {
                pts.push([
                  rawPos[idx * 3],
                  rawPos[idx * 3 + 1],
                  rawPos[idx * 3 + 2],
                ]);
              }
            }
          }
          for (let i = 0; i + 1 < pts.length; i++) {
            outEdges.push6(
              pts[i][0],
              pts[i][1],
              pts[i][2],
              pts[i + 1][0],
              pts[i + 1][1],
              pts[i + 1][2],
            );
          }
        } else if (rawVerts) {
          const nums = parseFloatList(rawVerts);
          const allValidIndices =
            srcVertexCount > 0 &&
            nums.length >= 2 &&
            nums.every(
              (n) => Number.isInteger(n) && n >= 0 && n < srcVertexCount,
            ) &&
            nums.length % 3 !== 0;

          if (allValidIndices) {
            for (let i = 0; i + 1 < nums.length; i++) {
              const a = nums[i] * 3;
              const b = nums[i + 1] * 3;
              outEdges.push6(
                rawPos[a],
                rawPos[a + 1],
                rawPos[a + 2],
                rawPos[b],
                rawPos[b + 1],
                rawPos[b + 2],
              );
            }
          } else if (nums.length >= 6) {
            const ptCount = Math.floor(nums.length / 3);
            for (let i = 0; i + 1 < ptCount; i++) {
              const a = i * 3;
              const b = (i + 1) * 3;
              outEdges.push6(
                nums[a],
                nums[a + 1],
                nums[a + 2],
                nums[b],
                nums[b + 1],
                nums[b + 2],
              );
            }
          }
        }
      }
      plCur = nextPl;
    }
  }

  if (outIndices.length === 0 || outPositions.length === 0) {
    return null;
  }

  const positions = outPositions.toExact();
  const indices = outIndices.toExact();
  const normals = hasCompleteNormals
    ? outNormals.toExact()
    : computeVertexNormals(positions, indices);
  const colors = outColors.toExact();
  const edgeSegments =
    outEdges.length > 0
      ? outEdges.toExact()
      : extractCreaseEdges(positions, indices, 32);

  return {
    id: prototypeId,
    name: prototypeName,
    positions,
    normals,
    colors,
    indices,
    edgeSegments,
    triangleCount: Math.floor(indices.length / 3),
    vertexCount: Math.floor(positions.length / 3),
    localBounds: computeBoundsFromPositions(positions),
  };
}

type Ref3DRecord = {
  key: string;
  id: string;
  fileKey: string;
  name: string;
  childInstances: Inst3DRecord[];
  repBindings: { repFile: string; repFragment: string | null; format: string; repName: string }[];
};

type Inst3DRecord = {
  id: string;
  name: string;
  parentRefKey: string;
  targetRefKey: string;
  matrix: Mat4Tuple;
};

type RefRepRecord = {
  key: string;
  id: string;
  name: string;
  format: string;
  associatedFile: string;
};

/**
 * Parses an unzipped Dassault `.3dxml` package (map of relative filename -> Uint8Array)
 * or a standalone uncompressed `.3dxml` XML document into a `CadModel`.
 */
export function parse3dxmlEntries(
  rawEntries: Record<string, Uint8Array>,
  fileName: string,
  fileSizeBytes: number,
): CadModel {
  const t0 = performance.now();

  // Case-insensitive lookup map for package entries
  const entriesByExact = new Map<string, Uint8Array>();
  const entriesByLower = new Map<string, { exactKey: string; bytes: Uint8Array }>();
  const entriesByBasenameLower = new Map<string, { exactKey: string; bytes: Uint8Array }>();

  for (const [k, bytes] of Object.entries(rawEntries)) {
    const norm = normalizeEntryKey(k);
    if (!norm || norm.endsWith('/')) continue;
    entriesByExact.set(norm, bytes);
    entriesByLower.set(norm.toLowerCase(), { exactKey: norm, bytes });
    const base = norm.split('/').pop()!.toLowerCase();
    if (!entriesByBasenameLower.has(base)) {
      entriesByBasenameLower.set(base, { exactKey: norm, bytes });
    }
  }

  const resolveEntry = (requestedPath: string): { key: string; bytes: Uint8Array } | null => {
    const norm = normalizeEntryKey(requestedPath);
    if (!norm) return null;
    const direct = entriesByExact.get(norm);
    if (direct) return { key: norm, bytes: direct };
    const lower = entriesByLower.get(norm.toLowerCase());
    if (lower) return { key: lower.exactKey, bytes: lower.bytes };
    const base = norm.split('/').pop()!.toLowerCase();
    const byBase = entriesByBasenameLower.get(base);
    if (byBase) return { key: byBase.exactKey, bytes: byBase.bytes };
    return null;
  };

  // 1. Locate root XML via Manifest.xml or fallback scan
  let rootEntry: { key: string; bytes: Uint8Array } | null = null;
  const manifestHit = resolveEntry('Manifest.xml');
  if (manifestHit && isLikelyXmlBytes(manifestHit.bytes)) {
    const manifestDoc = parseXmlLite(decodeUtf8(manifestHit.bytes));
    const rootNode = manifestDoc ? findAllDescendants(manifestDoc, 'Root')[0] : undefined;
    if (rootNode?.text) {
      const { filePart } = stripUrnPrefix(rootNode.text);
      rootEntry = resolveEntry(filePart);
    }
  }

  if (!rootEntry) {
    for (const [key, bytes] of entriesByExact.entries()) {
      const lower = key.toLowerCase();
      if (lower === 'manifest.xml') continue;
      if ((lower.endsWith('.3dxml') || lower.endsWith('.xml')) && isLikelyXmlBytes(bytes)) {
        rootEntry = { key, bytes };
        break;
      }
    }
  }

  // Fallback: single raw .3DRep file opened directly
  if (!rootEntry) {
    for (const [key, bytes] of entriesByExact.entries()) {
      if (key.toLowerCase().endsWith('.3drep') && isLikelyXmlBytes(bytes)) {
        rootEntry = { key, bytes };
        break;
      }
    }
  }

  if (!rootEntry || !isLikelyXmlBytes(rootEntry.bytes)) {
    throw new Error('無法在 .3dxml 封裝內找到有效的 XML 產品結構或 Manifest.xml。');
  }

  const isDirectStandalone3dRep = rootEntry.key.toLowerCase().endsWith('.3drep');

  // Parse XML documents on demand & cache them (used for small/medium ProductStructure XMLs, NOT giant .3DRep meshes)
  const parsedXmlCache = new Map<string, XmlLiteNode | null>();
  const getParsedXml = (entryKey: string, bytes: Uint8Array): XmlLiteNode | null => {
    if (parsedXmlCache.has(entryKey)) return parsedXmlCache.get(entryKey)!;
    if (!isLikelyXmlBytes(bytes)) {
      parsedXmlCache.set(entryKey, null);
      return null;
    }
    const doc = parseXmlLite(decodeUtf8(bytes));
    parsedXmlCache.set(entryKey, doc);
    return doc;
  };

  const rootDoc = isDirectStandalone3dRep
    ? null
    : getParsedXml(rootEntry.key, rootEntry.bytes);
  if (!isDirectStandalone3dRep && !rootDoc) {
    throw new Error('無法解析 .3dxml 主結構 XML 內容。');
  }

  // Index inline representations (`id` -> XmlLiteNode) across loaded product XML files
  const inlineRepNodes = new Map<string, XmlLiteNode>();
  // Index DefaultView / GraphicProperties occurrence color overrides (`targetId` -> [r,g,b])
  const occurrenceColorOverrides = new Map<string, [number, number, number]>();

  const ref3DMap = new Map<string, Ref3DRecord>();
  const refRepMap = new Map<string, RefRepRecord>();
  const indexedProductFiles = new Set<string>();

  const makeScopedKey = (fileKey: string, localId: string) => `${fileKey}#${localId}`;

  const resolveRefTargetKey = (currentFileKey: string, rawRefText: string): string => {
    const trimmed = rawRefText.trim();
    if (trimmed.includes('#') || trimmed.toLowerCase().startsWith('urn:3dxml:')) {
      const { filePart, fragmentId } = stripUrnPrefix(trimmed);
      const targetEntry = filePart ? resolveEntry(filePart) : null;
      const resolvedFile = targetEntry ? targetEntry.key : currentFileKey;
      if (targetEntry && !indexedProductFiles.has(resolvedFile)) {
        indexProductXmlFile(resolvedFile, targetEntry.bytes);
      }
      return makeScopedKey(resolvedFile, fragmentId ?? trimmed);
    }
    return makeScopedKey(currentFileKey, trimmed);
  };

  function indexProductXmlFile(fileKey: string, bytes: Uint8Array): string | null {
    if (indexedProductFiles.has(fileKey)) return null;
    indexedProductFiles.add(fileKey);

    const doc = getParsedXml(fileKey, bytes);
    if (!doc) return null;

    // Collect DefaultView GraphicProperties color overrides if present
    const gpNodes = findAllDescendants(doc, 'DefaultViewProperty');
    for (const gp of gpNodes) {
      const occIds = findAllDescendants(gp, 'OccurenceId');
      const occIdAlt = findAllDescendants(gp, 'OccurrenceId');
      const color = parseColorFromNode(gp);
      if (color) {
        for (const o of [...occIds, ...occIdAlt]) {
          const idTxt = (o.text || o.attrs.id || '').trim().split(/[\s/#]+/).pop();
          if (idTxt) occurrenceColorOverrides.set(idTxt, color);
        }
      }
    }

    // Collect inline representations (`<Representation id="...">` or `<PolygonalRepType id="...">`)
    for (const repNode of [
      ...findAllDescendants(doc, 'Representation'),
      ...findAllDescendants(doc, 'XMLRepresentation'),
    ]) {
      if (repNode.attrs.id) {
        inlineRepNodes.set(makeScopedKey(fileKey, repNode.attrs.id), repNode);
      }
    }

    const psNode =
      doc.tag === 'ProductStructure'
        ? doc
        : findAllDescendants(doc, 'ProductStructure')[0];

    if (!psNode) return null;

    const declaredRootId = psNode.attrs.root?.trim() || null;

    // Pass A: Reference3D & legacy Product nodes
    for (const child of psNode.children) {
      if (child.tag === 'Reference3D' || child.tag === 'Product') {
        const id = child.attrs.id ?? child.attrs.name ?? `${ref3DMap.size + 1}`;
        const key = makeScopedKey(fileKey, id);
        const rec: Ref3DRecord = {
          key,
          id,
          fileKey,
          name: child.attrs.name?.trim() || `Part_${id}`,
          childInstances: [],
          repBindings: [],
        };

        // Support v3 legacy direct `associatedFile` / nested `<Representation>` on Reference3D/Product
        if (child.attrs.associatedFile) {
          const { filePart, fragmentId } = stripUrnPrefix(child.attrs.associatedFile);
          rec.repBindings.push({
            repFile: filePart || fileKey,
            repFragment: fragmentId,
            format: child.attrs.format ?? 'TESSELLATED',
            repName: rec.name,
          });
        }
        for (const sub of child.children) {
          if (sub.tag === 'Representation' || sub.tag === 'ReferenceRep') {
            const loc = sub.attrs.associatedFile ?? sub.attrs.location ?? '';
            const { filePart, fragmentId } = stripUrnPrefix(loc);
            if (filePart || fragmentId) {
              rec.repBindings.push({
                repFile: filePart || fileKey,
                repFragment: fragmentId,
                format: sub.attrs.format ?? 'TESSELLATED',
                repName: sub.attrs.name ?? rec.name,
              });
            } else if (findAllDescendants(sub, 'PolygonalRepType').length > 0 || findAllDescendants(sub, 'Faces').length > 0) {
              const inlineId = sub.attrs.id || `inline_${id}_${rec.repBindings.length}`;
              inlineRepNodes.set(makeScopedKey(fileKey, inlineId), sub);
              rec.repBindings.push({
                repFile: fileKey,
                repFragment: inlineId,
                format: sub.attrs.format ?? 'TESSELLATED',
                repName: sub.attrs.name ?? rec.name,
              });
            }
          }
        }

        ref3DMap.set(key, rec);
      } else if (child.tag === 'ReferenceRep') {
        const id = child.attrs.id ?? `${refRepMap.size + 1}`;
        const key = makeScopedKey(fileKey, id);
        refRepMap.set(key, {
          key,
          id,
          name: child.attrs.name?.trim() || `Rep_${id}`,
          format: (child.attrs.format ?? 'TESSELLATED').trim(),
          associatedFile: (child.attrs.associatedFile ?? child.attrs.location ?? '').trim(),
        });
        if (
          !child.attrs.associatedFile &&
          (findAllDescendants(child, 'PolygonalRepType').length > 0 ||
            findAllDescendants(child, 'Faces').length > 0)
        ) {
          inlineRepNodes.set(key, child);
        }
      }
    }

    // Pass B: Instance3D & InstanceRep (v4 flat relational links & v3 nested instances)
    const allInst3DNodes = [
      ...psNode.children.filter((c) => c.tag === 'Instance3D' || c.tag === 'Instance'),
      ...psNode.children
        .filter((c) => c.tag === 'Reference3D' || c.tag === 'Product')
        .flatMap((p) =>
          p.children
            .filter((c) => c.tag === 'Instance3D' || c.tag === 'Instance')
            .map((inst) => ({ inst, implicitParentId: p.attrs.id ?? p.attrs.name ?? '' })),
        ),
    ];

    for (const item of allInst3DNodes) {
      const instNode = 'inst' in item ? item.inst : item;
      const implicitParent = 'implicitParentId' in item ? item.implicitParentId : '';

      const aggRaw =
        findChild(instNode, 'IsAggregatedBy')?.text ??
        instNode.attrs.isAggregatedBy ??
        implicitParent;
      const ofRaw =
        findChild(instNode, 'IsInstanceOf')?.text ??
        instNode.attrs.isInstanceOf ??
        instNode.attrs.reference ??
        '';
      if (!aggRaw || !ofRaw) continue;

      const parentKey = resolveRefTargetKey(fileKey, aggRaw);
      const targetKey = resolveRefTargetKey(fileKey, ofRaw);
      const matRaw =
        findChild(instNode, 'RelativeMatrix')?.text ??
        findChild(instNode, 'Matrix4x3')?.text ??
        instNode.attrs.matrix ??
        '';

      const parentRef = ref3DMap.get(parentKey);
      if (parentRef) {
        parentRef.childInstances.push({
          id: instNode.attrs.id ?? `${parentRef.childInstances.length + 1}`,
          name:
            instNode.attrs.name?.trim() ||
            ref3DMap.get(targetKey)?.name ||
            `Instance_${instNode.attrs.id ?? '1'}`,
          parentRefKey: parentKey,
          targetRefKey: targetKey,
          matrix: mat4From3dxml12(matRaw),
        });
      }
    }

    for (const child of psNode.children) {
      if (child.tag !== 'InstanceRep') continue;
      const aggRaw = findChild(child, 'IsAggregatedBy')?.text ?? child.attrs.isAggregatedBy ?? '';
      const ofRaw = findChild(child, 'IsInstanceOf')?.text ?? child.attrs.isInstanceOf ?? '';
      if (!aggRaw || !ofRaw) continue;

      const parentKey = resolveRefTargetKey(fileKey, aggRaw);
      const repKey = resolveRefTargetKey(fileKey, ofRaw);
      const parentRef = ref3DMap.get(parentKey);
      const repRec = refRepMap.get(repKey);
      if (parentRef && repRec) {
        const { filePart, fragmentId } = stripUrnPrefix(repRec.associatedFile);
        parentRef.repBindings.push({
          repFile: filePart || fileKey,
          repFragment: fragmentId ?? (inlineRepNodes.has(repKey) ? repRec.id : null),
          format: repRec.format,
          repName: repRec.name,
        });
      }
    }

    if (declaredRootId) {
      return makeScopedKey(fileKey, declaredRootId);
    }

    // Determine root Reference3D (one that is never referenced as targetRefKey)
    const referencedTargets = new Set<string>();
    for (const ref of ref3DMap.values()) {
      for (const inst of ref.childInstances) {
        referencedTargets.add(inst.targetRefKey);
      }
    }
    for (const ref of ref3DMap.values()) {
      if (ref.fileKey === fileKey && !referencedTargets.has(ref.key)) {
        return ref.key;
      }
    }
    const firstRef = [...ref3DMap.values()].find((r) => r.fileKey === fileKey);
    return firstRef?.key ?? null;
  }

  const rootRefKey = isDirectStandalone3dRep
    ? null
    : indexProductXmlFile(rootEntry.key, rootEntry.bytes);

  const prototypes: Record<string, CadMeshPrototype> = {};
  const protoLoadStatus = new Map<
    string,
    { status: 'ok'; protoId: string } | { status: 'binary'; format: string } | { status: 'missing' }
  >();
  const occurrences: CadOccurrence[] = [];
  const warnings: CadParseWarning[] = [];
  let binarySkippedCount = 0;
  let missingRepCount = 0;

  const loadPrototypeForBinding = (binding: {
    repFile: string;
    repFragment: string | null;
    format: string;
    repName: string;
  }): { status: 'ok'; protoId: string } | { status: 'binary'; format: string } | { status: 'missing' } => {
    const cacheKey = `${binding.repFile}#${binding.repFragment ?? ''}`;
    const cached = protoLoadStatus.get(cacheKey);
    if (cached) return cached;

    const fmtUpper = binding.format.toUpperCase();
    // Check inline representation first
    if (binding.repFragment) {
      const inlineKey = makeScopedKey(binding.repFile, binding.repFragment);
      const inlineNode = inlineRepNodes.get(inlineKey);
      if (inlineNode) {
        const proto = parse3DRepNodeToPrototype(inlineNode, cacheKey, binding.repName);
        if (proto) {
          prototypes[proto.id] = proto;
          const res = { status: 'ok' as const, protoId: proto.id };
          protoLoadStatus.set(cacheKey, res);
          return res;
        }
      }
    }

    const entry = resolveEntry(binding.repFile);
    if (!entry) {
      const res = { status: 'missing' as const };
      protoLoadStatus.set(cacheKey, res);
      return res;
    }

    if (!isLikelyXmlBytes(entry.bytes)) {
      const detectedFmt =
        fmtUpper && fmtUpper !== 'TESSELLATED'
          ? fmtUpper
          : entry.bytes.length >= 4 &&
              String.fromCharCode(entry.bytes[0], entry.bytes[1], entry.bytes[2]) === 'CGR'
            ? 'CGR'
            : 'Dassault Binary 3DRep';
      const res = { status: 'binary' as const, format: detectedFmt };
      protoLoadStatus.set(cacheKey, res);
      return res;
    }

    const proto = parse3DRepBytesToPrototype(
      entry.bytes,
      cacheKey,
      binding.repName,
      binding.repFragment,
    );
    if (!proto) {
      if (fmtUpper === 'UVR' || fmtUpper === 'XVL' || fmtUpper === 'CGR') {
        const res = { status: 'binary' as const, format: fmtUpper };
        protoLoadStatus.set(cacheKey, res);
        return res;
      }
      const res = { status: 'missing' as const };
      protoLoadStatus.set(cacheKey, res);
      return res;
    }

    prototypes[proto.id] = proto;
    const res = { status: 'ok' as const, protoId: proto.id };
    protoLoadStatus.set(cacheKey, res);
    return res;
  };

  const restoreReadablePartName = (rawName: string, repFile: string): string => {
    const trimmed = rawName.trim();
    if (!trimmed.startsWith('_')) return trimmed;
    const base = repFile.split('/').pop() ?? '';
    const stem = base.replace(/\.3drep$/i, '').trim();
    if (!stem) return trimmed;
    if (/^_+$/.test(trimmed)) return stem;
    // Datakit replaces CJK characters & spaces in Reference3D/Instance3D names with underscores while preserving CJK in `.3DRep` filenames
    if (/[^\x00-\x7f]/.test(stem)) {
      const asciiSkeletonOfStem = stem
        .replace(/[^\x00-\x7f]+/g, '_')
        .replace(/\s+/g, '_')
        .replace(/_+/g, '_');
      const asciiSkeletonOfRaw = trimmed
        .replace(/\s+/g, '_')
        .replace(/_+/g, '_');
      if (asciiSkeletonOfStem === asciiSkeletonOfRaw) {
        return stem;
      }
    }
    return trimmed;
  };

  let nodeSeq = 0;
  const nextNodeId = () => `node_${++nodeSeq}`;

  // Handle direct standalone .3DRep / inline PolygonalRepType without <ProductStructure>
  let rootTreeNode: CadTreeNode;

  if (!rootRefKey) {
    const directProto =
      rootDoc
        ? parse3DRepNodeToPrototype(
            rootDoc,
            `${rootEntry.key}#direct`,
            fileName.replace(/\.[^.]+$/, ''),
          )
        : parse3DRepBytesToPrototype(
            rootEntry.bytes,
            `${rootEntry.key}#direct`,
            fileName.replace(/\.[^.]+$/, ''),
          );
    if (!directProto) {
      throw new Error('此 .3dxml 檔案未包含可繪製的 XML 三角網格（可能為純二進位幾何，建議自 CAD 匯出為 STEP 或 XML Tessellated 3DXML）。');
    }
    prototypes[directProto.id] = directProto;
    const occId = 'occ_1';
    const partNodeId = nextNodeId();
    const worldBounds = transformBounds(directProto.localBounds, IDENTITY_MAT4);
    occurrences.push({
      id: occId,
      treeNodeId: partNodeId,
      name: directProto.name,
      path: [directProto.name],
      prototypeId: directProto.id,
      worldMatrix: [...IDENTITY_MAT4] as Mat4Tuple,
      overrideColor: null,
      worldBounds,
    });
    rootTreeNode = {
      id: partNodeId,
      name: directProto.name,
      kind: 'part',
      occurrenceId: occId,
      occurrenceIds: [occId],
      children: [],
    };
  } else {
    const walkRef = (
      refKey: string,
      displayName: string,
      instanceIdForColor: string | null,
      worldMat: Mat4Tuple,
      ancestry: Set<string>,
      path: string[],
    ): CadTreeNode | null => {
      if (ancestry.has(refKey)) return null; // Prevent cyclic assembly reference
      const ref = ref3DMap.get(refKey);
      if (!ref) return null;

      const nextAncestry = new Set(ancestry);
      nextAncestry.add(refKey);
      const nodeId = nextNodeId();
      const childNodes: CadTreeNode[] = [];
      const collectedOccIds: string[] = [];

      const overrideRgb =
        (instanceIdForColor && occurrenceColorOverrides.get(instanceIdForColor)) ||
        occurrenceColorOverrides.get(ref.id) ||
        null;

      // 1. Direct representations attached to this Reference3D
      for (let bIdx = 0; bIdx < ref.repBindings.length; bIdx++) {
        const binding = ref.repBindings[bIdx];
        const loaded = loadPrototypeForBinding(binding);
        if (loaded.status === 'ok') {
          const proto = prototypes[loaded.protoId];
          const occId = `occ_${occurrences.length + 1}`;
          const worldBounds = transformBounds(proto.localBounds, worldMat);

          const resolvedPartName = restoreReadablePartName(
            displayName,
            binding.repFile,
          );

          // If this Reference3D is a pure leaf part with 1 representation and 0 child instances, attach directly to this node
          if (ref.childInstances.length === 0 && ref.repBindings.length === 1) {
            const nextPath =
              path.length > 0
                ? [...path.slice(0, -1), resolvedPartName]
                : [resolvedPartName];
            occurrences.push({
              id: occId,
              treeNodeId: nodeId,
              name: resolvedPartName,
              path: nextPath,
              prototypeId: proto.id,
              worldMatrix: worldMat,
              overrideColor: overrideRgb,
              worldBounds,
            });
            return {
              id: nodeId,
              name: resolvedPartName,
              kind: 'part',
              occurrenceId: occId,
              occurrenceIds: [occId],
              children: [],
            };
          }

          const leafNodeId = nextNodeId();
          const leafName =
            ref.repBindings.length > 1
              ? `${resolvedPartName} (${binding.repName})`
              : resolvedPartName;
          occurrences.push({
            id: occId,
            treeNodeId: leafNodeId,
            name: leafName,
            path: [...path, leafName],
            prototypeId: proto.id,
            worldMatrix: worldMat,
            overrideColor: overrideRgb,
            worldBounds,
          });
          collectedOccIds.push(occId);
          childNodes.push({
            id: leafNodeId,
            name: leafName,
            kind: 'part',
            occurrenceId: occId,
            occurrenceIds: [occId],
            children: [],
          });
        } else if (loaded.status === 'binary') {
          binarySkippedCount += 1;
          if (ref.childInstances.length === 0 && ref.repBindings.length === 1) {
            return {
              id: nodeId,
              name: displayName,
              kind: 'binary-skipped',
              occurrenceId: null,
              occurrenceIds: [],
              children: [],
              binaryFormat: loaded.format,
            };
          }
          childNodes.push({
            id: nextNodeId(),
            name: displayName,
            kind: 'binary-skipped',
            occurrenceId: null,
            occurrenceIds: [],
            children: [],
            binaryFormat: loaded.format,
          });
        } else {
          missingRepCount += 1;
        }
      }

      // 2. Recurse into placed child occurrences
      for (const inst of ref.childInstances) {
        const childMat = multiplyMat4(worldMat, inst.matrix);
        const childName = inst.name || ref3DMap.get(inst.targetRefKey)?.name || `Part_${inst.id}`;
        const childTree = walkRef(
          inst.targetRefKey,
          childName,
          inst.id,
          childMat,
          nextAncestry,
          [...path, childName],
        );
        if (childTree) {
          childNodes.push(childTree);
          for (let oi = 0; oi < childTree.occurrenceIds.length; oi++) {
            collectedOccIds.push(childTree.occurrenceIds[oi]);
          }
        }
      }

      return {
        id: nodeId,
        name: displayName,
        kind: 'assembly',
        occurrenceId: null,
        occurrenceIds: collectedOccIds,
        children: childNodes,
      };
    };

    const rootRef = ref3DMap.get(rootRefKey)!;
    const built = walkRef(
      rootRefKey,
      rootRef.name,
      null,
      [...IDENTITY_MAT4] as Mat4Tuple,
      new Set(),
      [rootRef.name],
    );

    rootTreeNode = built ?? {
      id: nextNodeId(),
      name: rootRef.name,
      kind: 'assembly',
      occurrenceId: null,
      occurrenceIds: [],
      children: [],
    };
  }

  if (binarySkippedCount > 0 && occurrences.length > 0) {
    warnings.push({
      code: 'BINARY_REPS_SKIPPED',
      message: `此組裝件另有 ${binarySkippedCount} 個零件採用 Dassault 私有二進位／XVL 格式儲存而未繪製（已於零件樹標示）；若需完整檢視所有零件，請自 CATIA／SOLIDWORKS 匯出為 STEP 或 XML Tessellated 3DXML。`,
    });
  } else if (binarySkippedCount > 0 && occurrences.length === 0) {
    warnings.push({
      code: 'ONLY_BINARY_REPS',
      message: `此 .3dxml 內全部 ${binarySkippedCount} 個零件皆以 Dassault 私有二進位幾何（如 UVR／XVL／Binary CGR）儲存，瀏覽器無法直接解碼。請請原設計者改匯出 STEP（.stp）或勾選 XML Tessellation 之 3DXML。`,
    });
  } else if (occurrences.length === 0) {
    warnings.push({
      code: missingRepCount > 0 ? 'MISSING_REP_FILE' : 'EMPTY_GEOMETRY',
      message:
        missingRepCount > 0
          ? `組裝結構內有 ${missingRepCount} 個零件參照之外部 .3DRep 幾何檔未包含於此封裝中。`
          : '此檔案未包含可顯示的 3D 三角網格幾何資料。',
    });
  }

  const overallBounds =
    occurrences.length > 0
      ? mergeBounds(occurrences.map((o) => o.worldBounds))
      : createEmptyBounds();

  let totalTriangles = 0;
  let totalVertices = 0;
  for (const occ of occurrences) {
    const p = prototypes[occ.prototypeId];
    if (p) {
      totalTriangles += p.triangleCount;
      totalVertices += p.vertexCount;
    }
  }

  return {
    fileName,
    fileSizeBytes,
    format: '3dxml',
    defaultUpAxis: 'Z',
    unitLabel: 'mm',
    rootNode: rootTreeNode,
    prototypes,
    occurrences,
    bounds: overallBounds,
    stats: {
      uniquePrototypeCount: Object.keys(prototypes).length,
      occurrenceCount: occurrences.length,
      totalTriangles,
      totalVertices,
      binarySkippedCount,
      parseDurationMs: Math.max(1, Math.round(performance.now() - t0)),
    },
    warnings,
  };
}
