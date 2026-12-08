import {
  buildBoundsFromMinMax,
  computeBoundsFromPositions,
  computeVertexNormals,
  extractCreaseEdges,
  IDENTITY_MAT4,
  mergeBounds,
} from './matrix';
import type {
  CadMeshPrototype,
  CadModel,
  CadOccurrence,
  CadTreeNode,
} from './types';

const DEFAULT_STEP_RGB: [number, number, number] = [0.76, 0.8, 0.85];
const STREAM_SLICE_BYTES = 16 * 1024 * 1024; // 16 MiB per Blob.slice() read

class GrowableFloat32 {
  buf: Float32Array;
  length = 0;

  constructor(initialCapacity = 65_536) {
    this.buf = new Float32Array(initialCapacity);
  }

  push(v: number): number {
    if (this.length >= this.buf.length) {
      const next = new Float32Array(
        Math.min(536_870_912, Math.max(this.length + 1, Math.floor(this.buf.length * 1.75))),
      );
      next.set(this.buf);
      this.buf = next;
    }
    const idx = this.length;
    this.buf[idx] = v;
    this.length = idx + 1;
    return idx;
  }
}

class GrowableInt32 {
  buf: Int32Array;
  length = 0;

  constructor(initialCapacity = 65_536) {
    this.buf = new Int32Array(initialCapacity);
  }

  push(v: number): number {
    if (this.length >= this.buf.length) {
      const next = new Int32Array(
        Math.min(536_870_912, Math.max(this.length + 1, Math.floor(this.buf.length * 1.75))),
      );
      next.set(this.buf);
      this.buf = next;
    }
    const idx = this.length;
    this.buf[idx] = v;
    this.length = idx + 1;
    return idx;
  }

  toExact(): Int32Array {
    return this.buf.subarray(0, this.length);
  }
}

/**
 * Decodes an ISO 10303-21 (STEP Part 21) string body (without outer single quotes),
 * handling `''` -> `'`, `\\` -> `\`, `\X\HH` (ISO-8859-1), `\X2\HHHH...\X0\` (UTF-16BE),
 * and `\X4\HHHHHHHH...\X0\` (UTF-32BE).
 */
export function decodeStepStringBody(raw: string): string {
  if (!raw) return '';
  if (!raw.includes("'") && !raw.includes('\\')) {
    return raw;
  }

  let out = '';
  let i = 0;
  const n = raw.length;

  while (i < n) {
    const ch = raw[i];
    if (ch === "'" && i + 1 < n && raw[i + 1] === "'") {
      out += "'";
      i += 2;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < n && raw[i + 1] === '\\') {
        out += '\\';
        i += 2;
        continue;
      }
      // \X2\<hex4...>\X0\ (UCS-2 / UTF-16BE)
      if (raw.startsWith('\\X2\\', i)) {
        const endSeq = raw.indexOf('\\X0\\', i + 4);
        const hexPart =
          endSeq !== -1 ? raw.slice(i + 4, endSeq) : raw.slice(i + 4);
        const cleanHex = hexPart.replace(/\s+/g, '');
        for (let h = 0; h + 4 <= cleanHex.length; h += 4) {
          const code = Number.parseInt(cleanHex.slice(h, h + 4), 16);
          if (!Number.isNaN(code)) {
            out += String.fromCharCode(code);
          }
        }
        i = endSeq !== -1 ? endSeq + 4 : n;
        continue;
      }
      // \X4\<hex8...>\X0\ (UCS-4 / UTF-32BE)
      if (raw.startsWith('\\X4\\', i)) {
        const endSeq = raw.indexOf('\\X0\\', i + 4);
        const hexPart =
          endSeq !== -1 ? raw.slice(i + 4, endSeq) : raw.slice(i + 4);
        const cleanHex = hexPart.replace(/\s+/g, '');
        for (let h = 0; h + 8 <= cleanHex.length; h += 8) {
          const cp = Number.parseInt(cleanHex.slice(h, h + 8), 16);
          if (!Number.isNaN(cp) && cp <= 0x10ffff) {
            out += String.fromCodePoint(cp);
          }
        }
        i = endSeq !== -1 ? endSeq + 4 : n;
        continue;
      }
      // \X\<hex2> (8-bit Latin-1)
      if (raw.startsWith('\\X\\', i) && i + 5 <= n) {
        const code = Number.parseInt(raw.slice(i + 3, i + 5), 16);
        if (!Number.isNaN(code)) {
          out += String.fromCharCode(code);
          i += 5;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }

  return out;
}

const asciiDecoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Advances past a STEP single-quoted literal `'...'` starting at `quoteStart` (`bytes[quoteStart] === 0x27`),
 * properly handling escaped doubled quotes `''`. Returns index immediately after closing `'`, or `-1` if incomplete.
 */
function skipStepQuotedBytes(
  bytes: Uint8Array,
  quoteStart: number,
  end: number,
): number {
  let p = quoteStart + 1;
  while (p < end) {
    const idx = bytes.indexOf(0x27, p);
    if (idx === -1 || idx >= end) return -1;
    if (idx + 1 < end && bytes[idx + 1] === 0x27) {
      p = idx + 2;
      continue;
    }
    // Guard against `' ` right at the exact last byte of a non-final chunk where next chunk might start with `'`
    return idx + 1;
  }
  return -1;
}

function extractStepQuotedString(
  bytes: Uint8Array,
  quoteStart: number,
  afterQuote: number,
): string {
  if (afterQuote - quoteStart <= 2) return '';
  const body = asciiDecoder.decode(bytes.subarray(quoteStart + 1, afterQuote - 1));
  return decodeStepStringBody(body);
}

/**
 * Finds the terminating `;` (`0x3B`) of a STEP statement starting from `start`,
 * skipping over `'...'` string literals and `/* ... * /` block comments.
 * Returns `-1` if `;` is not present before `limit`.
 */
function findStatementSemicolon(
  bytes: Uint8Array,
  start: number,
  limit: number,
): number {
  let p = start;
  while (p < limit) {
    const b = bytes[p];
    if (b === 0x3b) {
      return p;
    }
    if (b === 0x27) {
      // Single-quoted string
      p++;
      while (p < limit) {
        if (bytes[p] === 0x27) {
          if (p + 1 < limit && bytes[p + 1] === 0x27) {
            p += 2;
            continue;
          }
          // If quote sits on the exact boundary `limit - 1`, treat as incomplete in case next byte is `'`
          if (p + 1 >= limit) return -1;
          p++;
          break;
        }
        p++;
      }
      if (p >= limit) return -1;
      continue;
    }
    if (b === 0x2f && p + 1 < limit && bytes[p + 1] === 0x2a) {
      // /* ... */ block comment
      p += 2;
      let closed = false;
      while (p + 1 < limit) {
        if (bytes[p] === 0x2a && bytes[p + 1] === 0x2f) {
          p += 2;
          closed = true;
          break;
        }
        p++;
      }
      if (!closed) return -1;
      continue;
    }
    p++;
  }
  return -1;
}

/**
 * Zero-allocation ASCII byte float parser for STEP coordinates (e.g. `-576.98077`, `-2.856437E-5`, `0.`).
 * Advances `state.pos` past the parsed number.
 */
function parseNextFloatFromBytes(
  bytes: Uint8Array,
  start: number,
  end: number,
  outNextPos: { pos: number },
): number {
  let p = start;
  while (p < end) {
    const c = bytes[p];
    if (
      (c >= 0x30 && c <= 0x39) ||
      c === 0x2d ||
      c === 0x2b ||
      c === 0x2e
    ) {
      break;
    }
    p++;
  }
  if (p >= end) {
    outNextPos.pos = end;
    return Number.NaN;
  }

  let sign = 1;
  if (bytes[p] === 0x2d) {
    sign = -1;
    p++;
  } else if (bytes[p] === 0x2b) {
    p++;
  }

  let intPart = 0;
  while (p < end) {
    const d = bytes[p] - 0x30;
    if (d < 0 || d > 9) break;
    intPart = intPart * 10 + d;
    p++;
  }

  let fracPart = 0;
  let fracDiv = 1;
  if (p < end && bytes[p] === 0x2e) {
    p++;
    while (p < end) {
      const d = bytes[p] - 0x30;
      if (d < 0 || d > 9) break;
      if (fracDiv < 1e15) {
        fracPart = fracPart * 10 + d;
        fracDiv *= 10;
      }
      p++;
    }
  }

  let value = sign * (intPart + fracPart / fracDiv);

  if (p < end && (bytes[p] === 0x45 || bytes[p] === 0x65)) {
    p++;
    let expSign = 1;
    if (p < end && bytes[p] === 0x2d) {
      expSign = -1;
      p++;
    } else if (p < end && bytes[p] === 0x2b) {
      p++;
    }
    let expVal = 0;
    while (p < end) {
      const d = bytes[p] - 0x30;
      if (d < 0 || d > 9) break;
      expVal = expVal * 10 + d;
      p++;
    }
    if (expVal !== 0) {
      value *= Math.pow(10, expSign * expVal);
    }
  }

  outNextPos.pos = p;
  return value;
}

function matchAsciiKeyword(
  bytes: Uint8Array,
  offset: number,
  end: number,
  kw: string,
): boolean {
  const len = kw.length;
  if (offset + len > end) return false;
  for (let i = 0; i < len; i++) {
    if (bytes[offset + i] !== kw.charCodeAt(i)) return false;
  }
  const nextByte = offset + len < end ? bytes[offset + len] : 0x28;
  return nextByte === 0x28 || nextByte <= 0x20;
}

function scanAllEntityRefsInRange(
  bytes: Uint8Array,
  start: number,
  end: number,
): number[] {
  const ids: number[] = [];
  let p = start;
  while (p < end) {
    const b = bytes[p];
    if (b === 0x27) {
      const next = skipStepQuotedBytes(bytes, p, end);
      if (next === -1) break;
      p = next;
      continue;
    }
    if (b === 0x23) {
      p++;
      let id = 0;
      let digits = 0;
      while (p < end) {
        const d = bytes[p] - 0x30;
        if (d < 0 || d > 9) break;
        id = id * 10 + d;
        digits++;
        p++;
      }
      if (digits > 0) ids.push(id);
      continue;
    }
    p++;
  }
  return ids;
}

function scanLastStepBoolean(
  bytes: Uint8Array,
  start: number,
  end: number,
): boolean {
  // Scan backward from `;` for `.T.` or `.F.`
  for (let p = end - 1; p >= start + 2; p--) {
    if (bytes[p] === 0x2e && bytes[p - 2] === 0x2e) {
      const mid = bytes[p - 1];
      if (mid === 0x54 || mid === 0x74) return true;
      if (mid === 0x46 || mid === 0x66) return false;
    }
  }
  return true;
}

function extractFirstTwoQuotedStrings(
  bytes: Uint8Array,
  start: number,
  end: number,
): [string, string] {
  let first = '';
  let second = '';
  let count = 0;
  let p = start;
  while (p < end && count < 2) {
    if (bytes[p] === 0x27) {
      const after = skipStepQuotedBytes(bytes, p, end);
      if (after === -1) break;
      const val = extractStepQuotedString(bytes, p, after);
      if (count === 0) first = val;
      else second = val;
      count++;
      p = after;
      continue;
    }
    p++;
  }
  return [first, second];
}

async function estimateMaxStepEntityId(blob: Blob): Promise<number> {
  const tailSize = Math.min(blob.size, 512 * 1024);
  const tailBytes = new Uint8Array(
    await blob.slice(blob.size - tailSize, blob.size).arrayBuffer(),
  );
  let maxId = 65_536;
  let p = 0;
  while (p < tailBytes.length) {
    if (tailBytes[p] === 0x23) {
      p++;
      let id = 0;
      let digits = 0;
      while (p < tailBytes.length) {
        const d = tailBytes[p] - 0x30;
        if (d < 0 || d > 9) break;
        id = id * 10 + d;
        digits++;
        p++;
      }
      if (digits > 0 && id > maxId && id < 500_000_000) {
        maxId = id;
      }
      continue;
    }
    p++;
  }
  return maxId;
}

type ParsedStepShell = {
  shellId: number;
  name: string;
  faceIds: Int32Array;
};

/**
 * High-capacity `Blob.slice()` streaming parser for faceted ISO 10303-21 STEP files
 * (`.step` / `.stp` AP203 / AP214 / AP242 containing `POLY_LOOP` + `OPEN_SHELL` / `CLOSED_SHELL`).
 *
 * Designed specifically to load multi-hundred-MB and multi-GB STEP exports (e.g. 2.7+ GB, 70M+ lines,
 * 9.25M+ triangles) in 16 MiB chunks without ever calling `File.arrayBuffer()` (bypassing Chromium's
 * 2 GiB `NotReadableError` limit and 32-bit WebAssembly's 2–4 GB heap ceiling).
 */
export async function parseFacetedStepBlob(
  blob: Blob,
  fileName: string,
): Promise<CadModel> {
  const t0 = performance.now();
  const totalBytes = blob.size;
  const estMaxId = await estimateMaxStepEntityId(blob);

  let entityRef = new Int32Array(estMaxId + 4096);
  const ensureEntityCapacity = (id: number) => {
    if (id >= entityRef.length) {
      const nextLen = Math.max(id + 4096, Math.floor(entityRef.length * 1.5));
      const grown = new Int32Array(nextLen);
      grown.set(entityRef);
      entityRef = grown;
    }
  };

  const posX = new GrowableFloat32(262_144);
  const posY = new GrowableFloat32(262_144);
  const posZ = new GrowableFloat32(262_144);

  const triP0 = new GrowableInt32(524_288);
  const triP1 = new GrowableInt32(524_288);
  const triP2 = new GrowableInt32(524_288);
  const extraLoopTris = new Map<number, number[]>();
  const deferredFaceBounds: {
    faceId: number;
    boundId: number;
  }[] = [];

  const shells: ParsedStepShell[] = [];
  // Metadata maps (compact: only product/shell/color/assembly entities, typically dozens to a few thousand)
  const solidToShells = new Map<number, { name: string; shellIds: number[] }>();
  const shapeRepToItems = new Map<number, { name: string; itemIds: number[] }>();
  const productNames = new Map<number, string>();
  const formationToProduct = new Map<number, number>();
  const prodDefToFormation = new Map<number, number>();
  const prodDefShapeToDef = new Map<number, number>();
  const sdrList: { pdsId: number; shapeRepId: number }[] = [];
  const nauoList: {
    nauoId: number;
    name: string;
    parentDefId: number;
    childDefId: number;
  }[] = [];

  const colourRgbMap = new Map<number, [number, number, number]>();
  const styleChainTarget = new Map<number, number>();
  const styledItems: { styleId: number; targetId: number }[] = [];

  let unitScaleToMm = 1;
  let hasCurvedNurbsSurface = false;

  // Streaming state across 16 MiB Blob slices
  let carryover: Uint8Array = new Uint8Array(0);
  let activeShell: {
    shellId: number;
    name: string;
    faceIds: GrowableInt32;
  } | null = null;

  const numPos = { pos: 0 };

  for (let fileOffset = 0; fileOffset < totalBytes; fileOffset += STREAM_SLICE_BYTES) {
    const sliceEnd = Math.min(totalBytes, fileOffset + STREAM_SLICE_BYTES);
    const isFinalChunk = sliceEnd >= totalBytes;
    const rawChunk = new Uint8Array(
      await blob.slice(fileOffset, sliceEnd).arrayBuffer(),
    );

    let buf: Uint8Array;
    if (carryover.byteLength > 0) {
      buf = new Uint8Array(carryover.byteLength + rawChunk.byteLength);
      buf.set(carryover, 0);
      buf.set(rawChunk, carryover.byteLength);
      carryover = new Uint8Array(0);
    } else {
      buf = rawChunk;
    }

    const bufLen = buf.byteLength;
    let p = 0;

    while (p < bufLen) {
      // Mode A: Streaming a potentially multi-megabyte OPEN_SHELL / CLOSED_SHELL `(#f1,#f2,...)` list
      if (activeShell !== null) {
        const safeScanLimit = isFinalChunk ? bufLen : Math.max(p, bufLen - 64);
        let closedParen = -1;

        let sp = p;
        while (sp < safeScanLimit) {
          const b = buf[sp];
          if (b === 0x29) {
            closedParen = sp;
            break;
          }
          if (b === 0x23) {
            sp++;
            let fid = 0;
            let digits = 0;
            while (sp < bufLen) {
              const d = buf[sp] - 0x30;
              if (d < 0 || d > 9) break;
              fid = fid * 10 + d;
              digits++;
              sp++;
            }
            if (digits > 0) {
              activeShell.faceIds.push(fid);
            }
            continue;
          }
          sp++;
        }

        if (closedParen !== -1) {
          // Locate terminating `;` of OPEN_SHELL / CLOSED_SHELL
          const semi = buf.indexOf(0x3b, closedParen + 1);
          if (semi === -1 && !isFinalChunk) {
            // Almost at chunk edge right between `)` and `;` -> carry from closedParen
            carryover = buf.slice(closedParen);
            p = bufLen;
            break;
          }
          shells.push({
            shellId: activeShell.shellId,
            name: activeShell.name,
            faceIds: activeShell.faceIds.toExact(),
          });
          activeShell = null;
          p = semi !== -1 ? semi + 1 : bufLen;
          continue;
        }

        // Not closed yet -> carry remaining tail (< 64 bytes) to next chunk
        if (!isFinalChunk && sp < bufLen) {
          carryover = buf.slice(sp);
        }
        p = bufLen;
        break;
      }

      // Mode B: Standard STEP statement scanning (`#id = ...;`)
      while (p < bufLen && buf[p] <= 0x20) p++;
      if (p >= bufLen) break;

      // Skip block comments `/* ... */` between statements
      if (buf[p] === 0x2f && p + 1 < bufLen && buf[p + 1] === 0x2a) {
        let cp = p + 2;
        let closed = false;
        while (cp + 1 < bufLen) {
          if (buf[cp] === 0x2a && buf[cp + 1] === 0x2f) {
            cp += 2;
            closed = true;
            break;
          }
          cp++;
        }
        if (!closed) {
          if (!isFinalChunk) carryover = buf.slice(p);
          break;
        }
        p = cp;
        continue;
      }

      // Non-entity header lines (`ISO-10303-21;`, `HEADER;`, `DATA;`, `ENDSEC;`, `END-ISO-10303-21;`)
      if (buf[p] !== 0x23) {
        const semi = findStatementSemicolon(buf, p, bufLen);
        if (semi === -1) {
          if (!isFinalChunk) carryover = buf.slice(p);
          break;
        }
        p = semi + 1;
        continue;
      }

      // Parse `#<entityId> =`
      const stmtStart = p;
      p++; // skip '#'
      let entityId = 0;
      let idDigits = 0;
      while (p < bufLen) {
        const d = buf[p] - 0x30;
        if (d < 0 || d > 9) break;
        entityId = entityId * 10 + d;
        idDigits++;
        p++;
      }
      while (p < bufLen && buf[p] <= 0x20) p++;
      if (p >= bufLen || idDigits === 0 || buf[p] !== 0x3d) {
        if (!isFinalChunk && bufLen - stmtStart < 4096) {
          carryover = buf.slice(stmtStart);
          break;
        }
        const semi = buf.indexOf(0x3b, p);
        p = semi !== -1 ? semi + 1 : bufLen;
        continue;
      }
      p++; // skip '='
      while (p < bufLen && buf[p] <= 0x20) p++;
      if (p >= bufLen) {
        if (!isFinalChunk) carryover = buf.slice(stmtStart);
        break;
      }

      // Check for OPEN_SHELL or CLOSED_SHELL BEFORE searching for `;`, because its face list can span 80+ MiB!
      const firstChar = buf[p];
      if (
        (firstChar === 0x4f && matchAsciiKeyword(buf, p, bufLen, 'OPEN_SHELL')) ||
        (firstChar === 0x43 && matchAsciiKeyword(buf, p, bufLen, 'CLOSED_SHELL'))
      ) {
        // Ensure the shell's `'name', (` header prefix is fully inside this chunk
        if (!isFinalChunk && bufLen - stmtStart < 2048) {
          carryover = buf.slice(stmtStart);
          break;
        }
        const openParen1 = buf.indexOf(0x28, p);
        if (openParen1 === -1) {
          if (!isFinalChunk) carryover = buf.slice(stmtStart);
          break;
        }
        let hp = openParen1 + 1;
        while (hp < bufLen && buf[hp] <= 0x20) hp++;
        let shellName = '';
        if (hp < bufLen && buf[hp] === 0x27) {
          const afterQ = skipStepQuotedBytes(buf, hp, bufLen);
          if (afterQ === -1) {
            if (!isFinalChunk) carryover = buf.slice(stmtStart);
            break;
          }
          shellName = extractStepQuotedString(buf, hp, afterQ);
          hp = afterQ;
        }
        const listOpenParen = buf.indexOf(0x28, hp);
        if (listOpenParen === -1) {
          if (!isFinalChunk) carryover = buf.slice(stmtStart);
          break;
        }
        activeShell = {
          shellId: entityId,
          name: shellName,
          faceIds: new GrowableInt32(1024),
        };
        p = listOpenParen + 1;
        continue;
      }

      // All other STEP statements fit easily within a single statement bounded by `;`
      const semi = findStatementSemicolon(buf, p, bufLen);
      if (semi === -1) {
        if (!isFinalChunk) {
          carryover = buf.slice(stmtStart);
        }
        break;
      }

      // Fast first-byte dispatch across the 70M+ statements
      if (firstChar === 0x43) {
        // 'C': CARTESIAN_POINT | COLOUR_RGB | CONVERSION_BASED_UNIT
        if (matchAsciiKeyword(buf, p, semi, 'CARTESIAN_POINT')) {
          let cp = p + 15;
          while (cp < semi && buf[cp] !== 0x28) cp++;
          cp++; // inside outer '('
          while (cp < semi && buf[cp] <= 0x20) cp++;
          if (cp < semi && buf[cp] === 0x27) {
            const afterName = skipStepQuotedBytes(buf, cp, semi);
            if (afterName !== -1) cp = afterName;
          }
          const coordOpen = buf.indexOf(0x28, cp);
          if (coordOpen !== -1 && coordOpen < semi) {
            const x = parseNextFloatFromBytes(buf, coordOpen + 1, semi, numPos);
            const y = parseNextFloatFromBytes(buf, numPos.pos, semi, numPos);
            const z = parseNextFloatFromBytes(buf, numPos.pos, semi, numPos);
            if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
              const vIdx = posX.push(x);
              posY.push(y);
              posZ.push(z);
              ensureEntityCapacity(entityId);
              entityRef[entityId] = vIdx + 1; // 1-based vertex index
            }
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'COLOUR_RGB')) {
          let cp = p + 10;
          while (cp < semi && buf[cp] !== 0x28) cp++;
          cp++;
          while (cp < semi && buf[cp] <= 0x20) cp++;
          if (cp < semi && buf[cp] === 0x27) {
            const afterName = skipStepQuotedBytes(buf, cp, semi);
            if (afterName !== -1) cp = afterName;
          }
          const r = parseNextFloatFromBytes(buf, cp, semi, numPos);
          const g = parseNextFloatFromBytes(buf, numPos.pos, semi, numPos);
          const b = parseNextFloatFromBytes(buf, numPos.pos, semi, numPos);
          if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
            colourRgbMap.set(entityId, [
              Math.max(0, Math.min(1, r)),
              Math.max(0, Math.min(1, g)),
              Math.max(0, Math.min(1, b)),
            ]);
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'CONVERSION_BASED_UNIT')) {
          const text = asciiDecoder.decode(buf.subarray(p, semi)).toUpperCase();
          if (text.includes('INCH')) {
            unitScaleToMm = 25.4;
          } else if (text.includes('FOOT') || text.includes('FEET')) {
            unitScaleToMm = 304.8;
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'CYLINDRICAL_SURFACE') ||
          matchAsciiKeyword(buf, p, semi, 'CONICAL_SURFACE')
        ) {
          hasCurvedNurbsSurface = true;
        }
      } else if (firstChar === 0x50) {
        // 'P': POLY_LOOP | PRODUCT | PRODUCT_DEFINITION | PRODUCT_DEFINITION_FORMATION | PRODUCT_DEFINITION_SHAPE | PRESENTATION_STYLE_ASSIGNMENT
        if (matchAsciiKeyword(buf, p, semi, 'POLY_LOOP')) {
          let cp = p + 9;
          while (cp < semi && buf[cp] !== 0x28) cp++;
          cp++;
          while (cp < semi && buf[cp] <= 0x20) cp++;
          if (cp < semi && buf[cp] === 0x27) {
            const afterName = skipStepQuotedBytes(buf, cp, semi);
            if (afterName !== -1) cp = afterName;
          }
          const listOpen = buf.indexOf(0x28, cp);
          if (listOpen !== -1 && listOpen < semi) {
            // Fast inline scan of `#ptId` integers inside `(#p0,#p1,#p2,...)`
            let lp = listOpen + 1;
            let p0 = 0;
            let p1 = 0;
            let p2 = 0;
            let count = 0;
            let extraPts: number[] | null = null;

            while (lp < semi && buf[lp] !== 0x29) {
              if (buf[lp] === 0x23) {
                lp++;
                let pid = 0;
                let digits = 0;
                while (lp < semi) {
                  const d = buf[lp] - 0x30;
                  if (d < 0 || d > 9) break;
                  pid = pid * 10 + d;
                  digits++;
                  lp++;
                }
                if (digits > 0) {
                  if (count === 0) p0 = pid;
                  else if (count === 1) p1 = pid;
                  else if (count === 2) p2 = pid;
                  else {
                    if (!extraPts) extraPts = [];
                    extraPts.push(pid);
                  }
                  count++;
                }
                continue;
              }
              lp++;
            }

            if (count >= 3) {
              const firstTriIdx = triP0.push(p0);
              triP1.push(p1);
              triP2.push(p2);
              ensureEntityCapacity(entityId);
              entityRef[entityId] = firstTriIdx + 1;

              if (extraPts !== null) {
                const fanIndices: number[] = [];
                let prevPt = p2;
                for (const nextPt of extraPts) {
                  const fIdx = triP0.push(p0);
                  triP1.push(prevPt);
                  triP2.push(nextPt);
                  fanIndices.push(fIdx + 1);
                  prevPt = nextPt;
                }
                extraLoopTris.set(entityId, fanIndices);
              }
            }
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'PRODUCT_DEFINITION_FORMATION') ||
          matchAsciiKeyword(
            buf,
            p,
            semi,
            'PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE',
          )
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 28, semi);
          if (refs.length > 0) {
            formationToProduct.set(entityId, refs[0]);
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'PRODUCT_DEFINITION_SHAPE')) {
          const refs = scanAllEntityRefsInRange(buf, p + 24, semi);
          if (refs.length > 0) {
            prodDefShapeToDef.set(entityId, refs[0]);
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'PRODUCT_DEFINITION')) {
          const refs = scanAllEntityRefsInRange(buf, p + 18, semi);
          if (refs.length > 0) {
            prodDefToFormation.set(entityId, refs[0]);
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'PRODUCT')) {
          const [code, label] = extractFirstTwoQuotedStrings(buf, p + 7, semi);
          productNames.set(entityId, label.trim() || code.trim() || `Part_${entityId}`);
        } else if (
          matchAsciiKeyword(buf, p, semi, 'PRESENTATION_STYLE_ASSIGNMENT')
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 29, semi);
          if (refs.length > 0) {
            styleChainTarget.set(entityId, refs[0]);
          }
        }
      } else if (firstChar === 0x46) {
        // 'F': FACE_OUTER_BOUND | FACE_BOUND | FACE_SURFACE | FACETED_BREP | FILL_AREA_STYLE | FILL_AREA_STYLE_COLOUR
        if (
          matchAsciiKeyword(buf, p, semi, 'FACE_OUTER_BOUND') ||
          matchAsciiKeyword(buf, p, semi, 'FACE_BOUND')
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 10, semi);
          if (refs.length > 0) {
            const orient = scanLastStepBoolean(buf, p + 10, semi);
            ensureEntityCapacity(entityId);
            entityRef[entityId] = orient ? refs[0] : -refs[0];
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'FACE_SURFACE')) {
          const refs = scanAllEntityRefsInRange(buf, p + 12, semi);
          if (refs.length >= 1) {
            const firstBoundId = refs[0];
            ensureEntityCapacity(entityId);
            const resolvedLoop =
              firstBoundId < entityRef.length ? entityRef[firstBoundId] : 0;
            if (resolvedLoop !== 0) {
              entityRef[entityId] = resolvedLoop;
            } else {
              deferredFaceBounds.push({
                faceId: entityId,
                boundId: firstBoundId,
              });
            }
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'FILL_AREA_STYLE_COLOUR') ||
          matchAsciiKeyword(buf, p, semi, 'FILL_AREA_STYLE')
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 15, semi);
          if (refs.length > 0) {
            styleChainTarget.set(entityId, refs[0]);
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'FACETED_BREP')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 12, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 12, semi);
          if (refs.length > 0) {
            solidToShells.set(entityId, { name, shellIds: refs });
          }
        }
      } else if (firstChar === 0x41) {
        // 'A': ADVANCED_FACE | ADVANCED_BREP_SHAPE_REPRESENTATION
        if (matchAsciiKeyword(buf, p, semi, 'ADVANCED_FACE')) {
          const refs = scanAllEntityRefsInRange(buf, p + 13, semi);
          if (refs.length >= 1) {
            const firstBoundId = refs[0];
            ensureEntityCapacity(entityId);
            const resolvedLoop =
              firstBoundId < entityRef.length ? entityRef[firstBoundId] : 0;
            if (resolvedLoop !== 0) {
              entityRef[entityId] = resolvedLoop;
            } else {
              deferredFaceBounds.push({
                faceId: entityId,
                boundId: firstBoundId,
              });
            }
          }
        } else if (
          matchAsciiKeyword(
            buf,
            p,
            semi,
            'ADVANCED_BREP_SHAPE_REPRESENTATION',
          )
        ) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 34, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 34, semi);
          if (refs.length > 0) {
            shapeRepToItems.set(entityId, {
              name,
              itemIds: refs.slice(0, -1),
            });
          }
        }
      } else if (firstChar === 0x53) {
        // 'S': SHELL_BASED_SURFACE_MODEL | SHAPE_DEFINITION_REPRESENTATION | SHAPE_REPRESENTATION | STYLED_ITEM | SURFACE_STYLE_* | SURFACE_SIDE_STYLE | SPHERICAL_SURFACE
        if (matchAsciiKeyword(buf, p, semi, 'SHELL_BASED_SURFACE_MODEL')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 25, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 25, semi);
          if (refs.length > 0) {
            solidToShells.set(entityId, { name, shellIds: refs });
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'SHAPE_DEFINITION_REPRESENTATION')
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 31, semi);
          if (refs.length >= 2) {
            sdrList.push({ pdsId: refs[0], shapeRepId: refs[1] });
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'SHAPE_REPRESENTATION')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 20, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 20, semi);
          if (refs.length > 0) {
            shapeRepToItems.set(entityId, {
              name,
              itemIds: refs.slice(0, -1),
            });
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'STYLED_ITEM')) {
          const refs = scanAllEntityRefsInRange(buf, p + 11, semi);
          if (refs.length >= 2) {
            styledItems.push({
              styleId: refs[0],
              targetId: refs[refs.length - 1],
            });
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'SURFACE_STYLE_FILL_AREA') ||
          matchAsciiKeyword(buf, p, semi, 'SURFACE_SIDE_STYLE') ||
          matchAsciiKeyword(buf, p, semi, 'SURFACE_STYLE_USAGE')
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 18, semi);
          if (refs.length > 0) {
            styleChainTarget.set(entityId, refs[0]);
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'SPHERICAL_SURFACE') ||
          matchAsciiKeyword(buf, p, semi, 'SURFACE_OF_REVOLUTION') ||
          matchAsciiKeyword(buf, p, semi, 'SURFACE_OF_LINEAR_EXTRUSION')
        ) {
          hasCurvedNurbsSurface = true;
        }
      } else if (firstChar === 0x4d) {
        // 'M': MANIFOLD_SURFACE_SHAPE_REPRESENTATION | MANIFOLD_SOLID_BREP
        if (
          matchAsciiKeyword(
            buf,
            p,
            semi,
            'MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
          )
        ) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 37, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 37, semi);
          if (refs.length > 0) {
            shapeRepToItems.set(entityId, {
              name,
              itemIds: refs.slice(0, -1),
            });
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'MANIFOLD_SOLID_BREP')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 19, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 19, semi);
          if (refs.length > 0) {
            solidToShells.set(entityId, { name, shellIds: [refs[0]] });
          }
        }
      } else if (firstChar === 0x42) {
        // 'B': BREP_WITH_VOIDS | B_SPLINE_SURFACE*
        if (matchAsciiKeyword(buf, p, semi, 'BREP_WITH_VOIDS')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 15, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 15, semi);
          if (refs.length > 0) {
            solidToShells.set(entityId, { name, shellIds: [refs[0]] });
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'B_SPLINE_SURFACE') ||
          matchAsciiKeyword(buf, p, semi, 'B_SPLINE_SURFACE_WITH_KNOTS') ||
          matchAsciiKeyword(buf, p, semi, 'BOUNDED_SURFACE')
        ) {
          hasCurvedNurbsSurface = true;
        }
      } else if (firstChar === 0x4e) {
        // 'N': NEXT_ASSEMBLY_USAGE_OCCURRENCE
        if (
          matchAsciiKeyword(buf, p, semi, 'NEXT_ASSEMBLY_USAGE_OCCURRENCE')
        ) {
          const [, instName] = extractFirstTwoQuotedStrings(buf, p + 30, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 30, semi);
          if (refs.length >= 2) {
            nauoList.push({
              nauoId: entityId,
              name: instName,
              parentDefId: refs[0],
              childDefId: refs[1],
            });
          }
        }
      } else if (firstChar === 0x28) {
        // '(' Complex entity instance: check SI_UNIT(.MILLI.,.METRE.) etc.
        const cpx = asciiDecoder.decode(buf.subarray(p, Math.min(semi, p + 512)));
        if (cpx.includes('SI_UNIT') && cpx.includes('.METRE.')) {
          if (cpx.includes('.MILLI.')) {
            unitScaleToMm = 1;
          } else if (cpx.includes('.CENTI.')) {
            unitScaleToMm = 10;
          } else if (cpx.includes('.DECI.')) {
            unitScaleToMm = 100;
          } else if (cpx.includes('.MICRO.')) {
            unitScaleToMm = 0.001;
          } else if (unitScaleToMm === 1) {
            unitScaleToMm = 1000;
          }
        }
      }

      p = semi + 1;
    }

    // Cooperatively yield between 16 MiB chunks in browser so loading progress UI stays responsive
    if (typeof window !== 'undefined') {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  // Patch any out-of-order FACE_SURFACE -> FACE_OUTER_BOUND references
  for (const def of deferredFaceBounds) {
    if (def.boundId < entityRef.length && def.faceId < entityRef.length) {
      entityRef[def.faceId] = entityRef[def.boundId];
    }
  }

  if (triP0.length === 0 || shells.length === 0) {
    if (hasCurvedNurbsSurface) {
      throw new Error(
        `「${fileName}」為超大型精確 NURBS 曲面 STEP 檔案（${(totalBytes / (1024 * 1024)).toFixed(0)} MB），超出瀏覽器 32-bit WebAssembly 單一記憶體上限；請於 CAD 軟體分件匯出或轉為 .3dxml 組裝檔後開啟。`,
      );
    }
    throw new Error(
      `此 STEP 檔案（${fileName}）未包含可繪製的 3D 實體或三角化 POLY_LOOP 曲面。`,
    );
  }

  // Resolve STYLED_ITEM target entity -> COLOUR_RGB
  const resolveStyleColor = (
    startId: number,
  ): [number, number, number] | null => {
    let cur: number | undefined = startId;
    for (let depth = 0; depth < 10 && cur !== undefined; depth++) {
      const rgb = colourRgbMap.get(cur);
      if (rgb) return rgb;
      cur = styleChainTarget.get(cur);
    }
    return null;
  };

  const entityColorMap = new Map<number, [number, number, number]>();
  for (const si of styledItems) {
    const rgb = resolveStyleColor(si.styleId);
    if (rgb) {
      entityColorMap.set(si.targetId, rgb);
    }
  }

  // Map shellId -> owning solidId, shapeRepId, productName, and RGB color
  const shellToSolidId = new Map<number, number>();
  for (const [solidId, rec] of solidToShells.entries()) {
    for (const sid of rec.shellIds) {
      shellToSolidId.set(sid, solidId);
    }
  }

  const itemToShapeRepId = new Map<number, number>();
  for (const [repId, rec] of shapeRepToItems.entries()) {
    for (const itemId of rec.itemIds) {
      itemToShapeRepId.set(itemId, repId);
    }
  }

  const shapeRepToProdName = new Map<number, string>();
  const prodDefToShapeRep = new Map<number, number>();
  for (const sdr of sdrList) {
    const defId = prodDefShapeToDef.get(sdr.pdsId);
    if (defId !== undefined) {
      prodDefToShapeRep.set(defId, sdr.shapeRepId);
      const formId = prodDefToFormation.get(defId);
      const prodId =
        formId !== undefined ? formationToProduct.get(formId) : undefined;
      const pName =
        prodId !== undefined ? productNames.get(prodId) : undefined;
      if (pName) {
        shapeRepToProdName.set(sdr.shapeRepId, pName);
      }
    }
  }

  // Also map NAUO childDefId -> preferred instance name if product name was generic
  const shapeRepToNauoName = new Map<number, string>();
  for (const nauo of nauoList) {
    const childRep = prodDefToShapeRep.get(nauo.childDefId);
    if (childRep !== undefined && nauo.name.trim()) {
      shapeRepToNauoName.set(childRep, nauo.name.trim());
    }
  }

  // Reusable O(1) vertex remapping tables across all shells (zero Map allocations!)
  const totalGlobalVerts = posX.length;
  const vertStamp = new Int32Array(totalGlobalVerts + 1);
  const vertLocalIdx = new Int32Array(totalGlobalVerts + 1);
  let currentStamp = 0;

  const rawPosX = posX.buf;
  const rawPosY = posY.buf;
  const rawPosZ = posZ.buf;
  const rawTri0 = triP0.buf;
  const rawTri1 = triP1.buf;
  const rawTri2 = triP2.buf;

  const prototypes: Record<string, CadMeshPrototype> = {};
  const occurrences: CadOccurrence[] = [];
  const childTreeNodes: CadTreeNode[] = [];
  const stemName = fileName.replace(/\.[^.]+$/, '') || 'STEP_Assembly';

  for (let sIdx = 0; sIdx < shells.length; sIdx++) {
    const shell = shells[sIdx];
    const solidId = shellToSolidId.get(shell.shellId);
    const repId =
      (solidId !== undefined ? itemToShapeRepId.get(solidId) : undefined) ??
      itemToShapeRepId.get(shell.shellId);

    const partName =
      (repId !== undefined ? shapeRepToProdName.get(repId) : undefined) ||
      (repId !== undefined ? shapeRepToNauoName.get(repId) : undefined) ||
      shell.name.trim() ||
      (solidId !== undefined
        ? solidToShells.get(solidId)?.name.trim()
        : undefined) ||
      `${stemName}_Part_${sIdx + 1}`;

    const partRgb =
      (solidId !== undefined ? entityColorMap.get(solidId) : undefined) ??
      entityColorMap.get(shell.shellId) ??
      (repId !== undefined ? entityColorMap.get(repId) : undefined) ??
      DEFAULT_STEP_RGB;

    currentStamp++;
    const faceArr = shell.faceIds;

    // Pass 1 over shell's faceIds: count exact triangles & unique vertices
    let shellTriCount = 0;
    let localVertCount = 0;

    const visitTrianglePoints = (p0Ent: number, p1Ent: number, p2Ent: number) => {
      if (
        p0Ent <= 0 ||
        p1Ent <= 0 ||
        p2Ent <= 0 ||
        p0Ent >= entityRef.length ||
        p1Ent >= entityRef.length ||
        p2Ent >= entityRef.length
      ) {
        return;
      }
      const v0 = entityRef[p0Ent];
      const v1 = entityRef[p1Ent];
      const v2 = entityRef[p2Ent];
      if (v0 <= 0 || v1 <= 0 || v2 <= 0) return;

      if (vertStamp[v0] !== currentStamp) {
        vertStamp[v0] = currentStamp;
        vertLocalIdx[v0] = localVertCount++;
      }
      if (vertStamp[v1] !== currentStamp) {
        vertStamp[v1] = currentStamp;
        vertLocalIdx[v1] = localVertCount++;
      }
      if (vertStamp[v2] !== currentStamp) {
        vertStamp[v2] = currentStamp;
        vertLocalIdx[v2] = localVertCount++;
      }
      shellTriCount++;
    };

    for (let f = 0; f < faceArr.length; f++) {
      const fid = faceArr[f];
      if (fid <= 0 || fid >= entityRef.length) continue;
      const signedLoopId = entityRef[fid];
      if (signedLoopId === 0) continue;
      const loopId = Math.abs(signedLoopId);
      if (loopId >= entityRef.length) continue;
      const firstTri1 = entityRef[loopId];
      if (firstTri1 <= 0) continue;

      const t0 = firstTri1 - 1;
      visitTrianglePoints(rawTri0[t0], rawTri1[t0], rawTri2[t0]);

      const extras = extraLoopTris.get(loopId);
      if (extras) {
        for (let e = 0; e < extras.length; e++) {
          const te = extras[e] - 1;
          visitTrianglePoints(rawTri0[te], rawTri1[te], rawTri2[te]);
        }
      }
    }

    if (shellTriCount === 0 || localVertCount === 0) {
      shell.faceIds = new Int32Array(0);
      continue;
    }

    // Pass 2 over shell's faceIds: populate compact local positions, colors, and triangle indices
    const positions = new Float32Array(localVertCount * 3);
    const colors = new Float32Array(localVertCount * 3);
    const indices = new Uint32Array(shellTriCount * 3);

    // Fill vertex colors once
    const cr = partRgb[0];
    const cg = partRgb[1];
    const cb = partRgb[2];
    for (let v = 0; v < localVertCount; v++) {
      const v3 = v * 3;
      colors[v3] = cr;
      colors[v3 + 1] = cg;
      colors[v3 + 2] = cb;
    }

    currentStamp++;
    let writtenVerts = 0;
    let writtenTris = 0;

    const emitTriangle = (
      p0Ent: number,
      p1Ent: number,
      p2Ent: number,
      reverseWinding: boolean,
    ) => {
      if (
        p0Ent <= 0 ||
        p1Ent <= 0 ||
        p2Ent <= 0 ||
        p0Ent >= entityRef.length ||
        p1Ent >= entityRef.length ||
        p2Ent >= entityRef.length
      ) {
        return;
      }
      const gv0 = entityRef[p0Ent];
      const gv1 = entityRef[p1Ent];
      const gv2 = entityRef[p2Ent];
      if (gv0 <= 0 || gv1 <= 0 || gv2 <= 0) return;

      const mapVert = (gv: number): number => {
        if (vertStamp[gv] !== currentStamp) {
          vertStamp[gv] = currentStamp;
          const lv = writtenVerts++;
          vertLocalIdx[gv] = lv;
          const srcIdx = gv - 1;
          positions[lv * 3] = rawPosX[srcIdx] * unitScaleToMm;
          positions[lv * 3 + 1] = rawPosY[srcIdx] * unitScaleToMm;
          positions[lv * 3 + 2] = rawPosZ[srcIdx] * unitScaleToMm;
          return lv;
        }
        return vertLocalIdx[gv];
      };

      const lv0 = mapVert(gv0);
      const lv1 = mapVert(gv1);
      const lv2 = mapVert(gv2);
      const outBase = writtenTris * 3;
      if (!reverseWinding) {
        indices[outBase] = lv0;
        indices[outBase + 1] = lv1;
        indices[outBase + 2] = lv2;
      } else {
        indices[outBase] = lv0;
        indices[outBase + 1] = lv2;
        indices[outBase + 2] = lv1;
      }
      writtenTris++;
    };

    for (let f = 0; f < faceArr.length; f++) {
      const fid = faceArr[f];
      if (fid <= 0 || fid >= entityRef.length) continue;
      const signedLoopId = entityRef[fid];
      if (signedLoopId === 0) continue;
      const reverse = signedLoopId < 0;
      const loopId = Math.abs(signedLoopId);
      if (loopId >= entityRef.length) continue;
      const firstTri1 = entityRef[loopId];
      if (firstTri1 <= 0) continue;

      const t0 = firstTri1 - 1;
      emitTriangle(rawTri0[t0], rawTri1[t0], rawTri2[t0], reverse);

      const extras = extraLoopTris.get(loopId);
      if (extras) {
        for (let e = 0; e < extras.length; e++) {
          const te = extras[e] - 1;
          emitTriangle(rawTri0[te], rawTri1[te], rawTri2[te], reverse);
        }
      }
    }

    // Free shell.faceIds immediately to keep peak RAM minimal on 9M+ triangle assemblies
    shell.faceIds = new Int32Array(0);

    const normals = computeVertexNormals(positions, indices);
    const edgeSegments = extractCreaseEdges(positions, indices, 32);
    const localBounds = computeBoundsFromPositions(positions);

    const protoId = `step_stream_proto_${sIdx + 1}`;
    const occId = `step_stream_occ_${sIdx + 1}`;
    const nodeId = `step_stream_node_${sIdx + 1}`;

    prototypes[protoId] = {
      id: protoId,
      name: partName,
      positions,
      normals,
      colors,
      indices,
      edgeSegments,
      triangleCount: writtenTris,
      vertexCount: writtenVerts,
      localBounds,
    };

    occurrences.push({
      id: occId,
      treeNodeId: nodeId,
      name: partName,
      path: [stemName, partName],
      prototypeId: protoId,
      worldMatrix: IDENTITY_MAT4,
      overrideColor: null,
      worldBounds: localBounds,
    });

    childTreeNodes.push({
      id: nodeId,
      name: partName,
      kind: 'part',
      occurrenceId: occId,
      occurrenceIds: [occId],
      children: [],
    });

    if (typeof window !== 'undefined' && sIdx % 8 === 7) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  if (occurrences.length === 0) {
    throw new Error(
      `此 STEP 檔案（${fileName}）未包含有效可繪製的 3D 曲面或實體。`,
    );
  }

  const rootNode: CadTreeNode =
    childTreeNodes.length === 1
      ? childTreeNodes[0]
      : {
          id: 'step_stream_root',
          name: stemName,
          kind: 'assembly',
          occurrenceId: null,
          occurrenceIds: occurrences.map((o) => o.id),
          children: childTreeNodes,
        };

  let totalTriangles = 0;
  let totalVertices = 0;
  for (const occ of occurrences) {
    const proto = prototypes[occ.prototypeId];
    totalTriangles += proto.triangleCount;
    totalVertices += proto.vertexCount;
  }

  const overallBounds =
    occurrences.length > 0
      ? mergeBounds(occurrences.map((o) => o.worldBounds))
      : buildBoundsFromMinMax(-50, -50, -50, 50, 50, 50);

  return {
    fileName,
    fileSizeBytes: totalBytes,
    format: 'step',
    defaultUpAxis: 'Z',
    unitLabel: unitScaleToMm === 1000 ? 'm (→mm)' : 'mm',
    rootNode,
    prototypes,
    occurrences,
    bounds: overallBounds,
    stats: {
      uniquePrototypeCount: Object.keys(prototypes).length,
      occurrenceCount: occurrences.length,
      totalTriangles,
      totalVertices,
      binarySkippedCount: 0,
      parseDurationMs: Math.round(performance.now() - t0),
    },
    warnings: [],
  };
}
