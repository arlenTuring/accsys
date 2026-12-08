import {
  computeBoundsFromPositions,
  computeVertexNormals,
  createEmptyBounds,
  extractCreaseEdges,
  IDENTITY_MAT4,
  mergeBounds,
  transformBounds,
} from './matrix';
import type {
  CadMeshPrototype,
  CadModel,
  CadOccurrence,
  CadTreeNode,
  Mat4Tuple,
} from './types';

const STL_DEFAULT_RGB: [number, number, number] = [0.68, 0.75, 0.84];
const OBJ_PALETTE: [number, number, number][] = [
  [0.70, 0.77, 0.86],
  [0.24, 0.52, 0.86],
  [0.34, 0.68, 0.56],
  [0.86, 0.62, 0.26],
  [0.58, 0.52, 0.78],
  [0.78, 0.42, 0.44],
];

/**
 * Parses both Binary STL (including VisCAM/Materialise 16-bit per-triangle RGB) and ASCII STL into a `CadModel`.
 */
export function parseStlBuffer(
  buffer: ArrayBuffer,
  fileName: string,
): CadModel {
  const t0 = performance.now();
  const bytes = new Uint8Array(buffer);
  const cleanName = fileName.replace(/\.[^.]+$/, '') || 'STL_Part';

  let isBinary = false;
  if (bytes.byteLength >= 84) {
    const dv = new DataView(buffer);
    const triCount = dv.getUint32(80, true);
    const expectedLen = 84 + triCount * 50;
    if (triCount > 0 && expectedLen === bytes.byteLength) {
      isBinary = true;
    } else if (bytes.byteLength > 84) {
      // Check if non-ASCII bytes appear in body when header wasn't strictly sized
      const headerStr = new TextDecoder('ascii').decode(bytes.subarray(0, Math.min(256, bytes.length)));
      if (!headerStr.trimStart().startsWith('solid') || !headerStr.includes('facet')) {
        if (triCount > 0 && expectedLen <= bytes.byteLength && expectedLen + 512 >= bytes.byteLength) {
          isBinary = true;
        }
      }
    }
  }

  let positions: Float32Array;
  let normals: Float32Array;
  let colors: Float32Array;
  let indices: Uint32Array;

  if (isBinary) {
    const dv = new DataView(buffer);
    const maxPossible = Math.floor((bytes.byteLength - 84) / 50);
    const declaredCount = dv.getUint32(80, true);
    const triCount = Math.min(declaredCount, maxPossible);

    // Detect Materialise Magics "COLOR=" header if present
    const headerAscii = new TextDecoder('ascii').decode(bytes.subarray(0, 80));
    const magicsMode = headerAscii.includes('COLOR=');

    positions = new Float32Array(triCount * 9);
    normals = new Float32Array(triCount * 9);
    colors = new Float32Array(triCount * 9);
    indices = new Uint32Array(triCount * 3);

    for (let t = 0; t < triCount; t++) {
      const off = 84 + t * 50;
      let nx = dv.getFloat32(off, true);
      let ny = dv.getFloat32(off + 4, true);
      let nz = dv.getFloat32(off + 8, true);

      const v0x = dv.getFloat32(off + 12, true);
      const v0y = dv.getFloat32(off + 16, true);
      const v0z = dv.getFloat32(off + 20, true);
      const v1x = dv.getFloat32(off + 24, true);
      const v1y = dv.getFloat32(off + 28, true);
      const v1z = dv.getFloat32(off + 32, true);
      const v2x = dv.getFloat32(off + 36, true);
      const v2y = dv.getFloat32(off + 40, true);
      const v2z = dv.getFloat32(off + 44, true);

      if (Math.hypot(nx, ny, nz) < 1e-6) {
        const ux = v1x - v0x;
        const uy = v1y - v0y;
        const uz = v1z - v0z;
        const vx = v2x - v0x;
        const vy = v2y - v0y;
        const vz = v2z - v0z;
        nx = uy * vz - uz * vy;
        ny = uz * vx - ux * vz;
        nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
      }

      const attr = dv.getUint16(off + 48, true);
      let r = STL_DEFAULT_RGB[0];
      let g = STL_DEFAULT_RGB[1];
      let b = STL_DEFAULT_RGB[2];
      if (attr & 0x8000) {
        const c0 = (attr & 0x1f) / 31;
        const c1 = ((attr >> 5) & 0x1f) / 31;
        const c2 = ((attr >> 10) & 0x1f) / 31;
        if (magicsMode) {
          r = c0;
          g = c1;
          b = c2;
        } else {
          r = c2;
          g = c1;
          b = c0;
        }
      }

      const pBase = t * 9;
      positions[pBase] = v0x;
      positions[pBase + 1] = v0y;
      positions[pBase + 2] = v0z;
      positions[pBase + 3] = v1x;
      positions[pBase + 4] = v1y;
      positions[pBase + 5] = v1z;
      positions[pBase + 6] = v2x;
      positions[pBase + 7] = v2y;
      positions[pBase + 8] = v2z;

      for (let k = 0; k < 3; k++) {
        normals[pBase + k * 3] = nx;
        normals[pBase + k * 3 + 1] = ny;
        normals[pBase + k * 3 + 2] = nz;
        colors[pBase + k * 3] = r;
        colors[pBase + k * 3 + 1] = g;
        colors[pBase + k * 3 + 2] = b;
        indices[t * 3 + k] = t * 3 + k;
      }
    }
  } else {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const posArr: number[] = [];
    const vertexRegex = /vertex\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/g;
    let m: RegExpExecArray | null;
    while ((m = vertexRegex.exec(text)) !== null) {
      posArr.push(
        Number.parseFloat(m[1]),
        Number.parseFloat(m[2]),
        Number.parseFloat(m[3]),
      );
    }

    const triCount = Math.floor(posArr.length / 9);
    positions = new Float32Array(posArr.slice(0, triCount * 9));
    indices = new Uint32Array(triCount * 3);
    colors = new Float32Array(triCount * 9);
    for (let i = 0; i < triCount * 3; i++) {
      indices[i] = i;
      colors[i * 3] = STL_DEFAULT_RGB[0];
      colors[i * 3 + 1] = STL_DEFAULT_RGB[1];
      colors[i * 3 + 2] = STL_DEFAULT_RGB[2];
    }
    normals = computeVertexNormals(positions, indices);
  }

  if (indices.length === 0) {
    throw new Error('此 STL 檔案未包含有效的三角網格頂點資料。');
  }

  const protoId = 'stl_proto_1';
  const proto: CadMeshPrototype = {
    id: protoId,
    name: cleanName,
    positions,
    normals,
    colors,
    indices,
    edgeSegments: extractCreaseEdges(positions, indices, 32),
    triangleCount: Math.floor(indices.length / 3),
    vertexCount: Math.floor(positions.length / 3),
    localBounds: computeBoundsFromPositions(positions),
  };

  const worldBounds = transformBounds(proto.localBounds, IDENTITY_MAT4);
  const occ: CadOccurrence = {
    id: 'occ_1',
    treeNodeId: 'node_1',
    name: cleanName,
    path: [cleanName],
    prototypeId: protoId,
    worldMatrix: [...IDENTITY_MAT4] as Mat4Tuple,
    overrideColor: null,
    worldBounds,
  };

  return {
    fileName,
    fileSizeBytes: bytes.byteLength,
    format: 'stl',
    defaultUpAxis: 'Z',
    unitLabel: 'mm',
    rootNode: {
      id: 'node_1',
      name: cleanName,
      kind: 'part',
      occurrenceId: 'occ_1',
      occurrenceIds: ['occ_1'],
      children: [],
    },
    prototypes: { [protoId]: proto },
    occurrences: [occ],
    bounds: worldBounds,
    stats: {
      uniquePrototypeCount: 1,
      occurrenceCount: 1,
      totalTriangles: proto.triangleCount,
      totalVertices: proto.vertexCount,
      binarySkippedCount: 0,
      parseDurationMs: Math.max(1, Math.round(performance.now() - t0)),
    },
    warnings: [],
  };
}

function parseMtlColors(mtlText: string): Map<string, [number, number, number]> {
  const map = new Map<string, [number, number, number]>();
  let currentMtl = '';
  for (const rawLine of mtlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('newmtl ')) {
      currentMtl = line.slice(7).trim();
    } else if (currentMtl && line.startsWith('Kd ')) {
      const parts = line.slice(3).trim().split(/\s+/).map(Number.parseFloat);
      if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
        map.set(currentMtl, [
          Math.min(1, Math.max(0, parts[0])),
          Math.min(1, Math.max(0, parts[1])),
          Math.min(1, Math.max(0, parts[2])),
        ]);
      }
    }
  }
  return map;
}

const OBJ_STREAM_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MB UTF-8 streaming slice (avoids V8 ~512 MB max string limit)

function createObjParserSession(
  fileName: string,
  fileSizeBytes: number,
  mtlText?: string,
) {
  const t0 = performance.now();
  const cleanRootName = fileName.replace(/\.[^.]+$/, '') || 'OBJ_Model';
  const mtlColors = mtlText
    ? parseMtlColors(mtlText)
    : new Map<string, [number, number, number]>();

  const globalPos: number[] = [];
  const globalPosColor: ([number, number, number] | null)[] = [];
  const globalNorm: number[] = [];

  type GroupAccumulator = {
    name: string;
    positions: number[];
    normals: number[];
    colors: number[];
    indices: number[];
    hasExplicitNormals: boolean;
    vertMap: Map<string, number>;
  };

  const groups: GroupAccumulator[] = [];
  let activeGroup: GroupAccumulator | null = null;
  let currentMaterial = '';

  const ensureGroup = (name: string): GroupAccumulator => {
    const existing = groups.find((g) => g.name === name);
    if (existing) return existing;
    const created: GroupAccumulator = {
      name,
      positions: [],
      normals: [],
      colors: [],
      indices: [],
      hasExplicitNormals: true,
      vertMap: new Map(),
    };
    groups.push(created);
    return created;
  };

  const feedLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) return;

    const sp = line.indexOf(' ');
    const kw = sp === -1 ? line : line.slice(0, sp);
    const rest = sp === -1 ? '' : line.slice(sp + 1).trim();

    if (kw === 'v') {
      const nums = rest.split(/\s+/).map(Number.parseFloat);
      if (nums.length >= 3) {
        globalPos.push(nums[0], nums[1], nums[2]);
        if (nums.length >= 6 && nums.slice(3, 6).every((n) => Number.isFinite(n))) {
          const scale = nums[3] > 1.001 || nums[4] > 1.001 || nums[5] > 1.001 ? 1 / 255 : 1;
          globalPosColor.push([nums[3] * scale, nums[4] * scale, nums[5] * scale]);
        } else {
          globalPosColor.push(null);
        }
      }
    } else if (kw === 'vn') {
      const nums = rest.split(/\s+/).map(Number.parseFloat);
      if (nums.length >= 3) {
        globalNorm.push(nums[0], nums[1], nums[2]);
      }
    } else if (kw === 'o' || kw === 'g') {
      const gName = rest || `${cleanRootName}_${groups.length + 1}`;
      activeGroup = ensureGroup(gName);
    } else if (kw === 'usemtl') {
      currentMaterial = rest;
    } else if (kw === 'f') {
      if (!activeGroup) {
        activeGroup = ensureGroup(cleanRootName);
      }
      const tokens = rest.split(/\s+/).filter(Boolean);
      if (tokens.length < 3) return;

      const groupIdx = groups.indexOf(activeGroup);
      const defaultGroupRgb =
        mtlColors.get(currentMaterial) ?? OBJ_PALETTE[groupIdx % OBJ_PALETTE.length];

      const vTotal = globalPos.length / 3;
      const vnTotal = globalNorm.length / 3;
      const polyVerts: number[] = [];

      for (const tok of tokens) {
        const segs = tok.split('/');
        let vi = Number.parseInt(segs[0], 10);
        if (!Number.isFinite(vi) || vi === 0) continue;
        vi = vi < 0 ? vTotal + vi : vi - 1;
        if (vi < 0 || vi >= vTotal) continue;

        let vni = -1;
        if (segs.length >= 3 && segs[2]) {
          const rawVn = Number.parseInt(segs[2], 10);
          if (Number.isFinite(rawVn) && rawVn !== 0) {
            vni = rawVn < 0 ? vnTotal + rawVn : rawVn - 1;
            if (vni < 0 || vni >= vnTotal) vni = -1;
          }
        }
        if (vni === -1) {
          activeGroup.hasExplicitNormals = false;
        }

        const rgb = globalPosColor[vi] ?? defaultGroupRgb;
        const key = `${vi}:${vni}:${Math.round(rgb[0] * 255)},${Math.round(rgb[1] * 255)},${Math.round(rgb[2] * 255)}`;
        let localIdx = activeGroup.vertMap.get(key);
        if (localIdx === undefined) {
          localIdx = activeGroup.positions.length / 3;
          activeGroup.positions.push(
            globalPos[vi * 3],
            globalPos[vi * 3 + 1],
            globalPos[vi * 3 + 2],
          );
          if (vni >= 0) {
            activeGroup.normals.push(
              globalNorm[vni * 3],
              globalNorm[vni * 3 + 1],
              globalNorm[vni * 3 + 2],
            );
          } else {
            activeGroup.normals.push(0, 1, 0);
          }
          activeGroup.colors.push(rgb[0], rgb[1], rgb[2]);
          activeGroup.vertMap.set(key, localIdx);
        }
        polyVerts.push(localIdx);
      }

      for (let k = 2; k < polyVerts.length; k++) {
        activeGroup.indices.push(polyVerts[0], polyVerts[k - 1], polyVerts[k]);
      }
    }
  };

  let carry = '';
  const feedTextChunk = (chunk: string) => {
    const combined = carry + chunk;
    let start = 0;
    let nl = combined.indexOf('\n', start);
    while (nl !== -1) {
      const slice =
        nl > start && combined.charCodeAt(nl - 1) === 13
          ? combined.slice(start, nl - 1)
          : combined.slice(start, nl);
      feedLine(slice);
      start = nl + 1;
      nl = combined.indexOf('\n', start);
    }
    carry = combined.slice(start);
  };

  const finish = (): CadModel => {
    if (carry.length > 0) {
      feedLine(carry);
      carry = '';
    }

    const nonEmptyGroups = groups.filter((g) => g.indices.length >= 3);
    if (nonEmptyGroups.length === 0) {
      throw new Error('此 OBJ 檔案未包含有效的面（Face）或頂點資料。');
    }

    const prototypes: Record<string, CadMeshPrototype> = {};
    const occurrences: CadOccurrence[] = [];
    const childNodes: CadTreeNode[] = [];

    for (let i = 0; i < nonEmptyGroups.length; i++) {
      const g = nonEmptyGroups[i];
      const protoId = `obj_proto_${i + 1}`;
      const positions = new Float32Array(g.positions);
      const indices = new Uint32Array(g.indices);
      const normals = g.hasExplicitNormals
        ? new Float32Array(g.normals)
        : computeVertexNormals(positions, indices);
      const colors = new Float32Array(g.colors);

      const proto: CadMeshPrototype = {
        id: protoId,
        name: g.name,
        positions,
        normals,
        colors,
        indices,
        edgeSegments: extractCreaseEdges(positions, indices, 32),
        triangleCount: Math.floor(indices.length / 3),
        vertexCount: Math.floor(positions.length / 3),
        localBounds: computeBoundsFromPositions(positions),
      };
      prototypes[protoId] = proto;

      const occId = `occ_${i + 1}`;
      const nodeId = `node_${i + 1}`;
      const worldBounds = transformBounds(proto.localBounds, IDENTITY_MAT4);
      occurrences.push({
        id: occId,
        treeNodeId: nodeId,
        name: g.name,
        path: nonEmptyGroups.length > 1 ? [cleanRootName, g.name] : [g.name],
        prototypeId: protoId,
        worldMatrix: [...IDENTITY_MAT4] as Mat4Tuple,
        overrideColor: null,
        worldBounds,
      });
      childNodes.push({
        id: nodeId,
        name: g.name,
        kind: 'part',
        occurrenceId: occId,
        occurrenceIds: [occId],
        children: [],
      });
    }

    const rootNode: CadTreeNode =
      childNodes.length === 1
        ? childNodes[0]
        : {
            id: 'node_root',
            name: cleanRootName,
            kind: 'assembly',
            occurrenceId: null,
            occurrenceIds: occurrences.map((o) => o.id),
            children: childNodes,
          };

    const bounds =
      occurrences.length > 0
        ? mergeBounds(occurrences.map((o) => o.worldBounds))
        : createEmptyBounds();

    return {
      fileName,
      fileSizeBytes,
      format: 'obj',
      defaultUpAxis: 'Y',
      unitLabel: 'mm',
      rootNode,
      prototypes,
      occurrences,
      bounds,
      stats: {
        uniquePrototypeCount: Object.keys(prototypes).length,
        occurrenceCount: occurrences.length,
        totalTriangles: occurrences.reduce(
          (acc, o) => acc + prototypes[o.prototypeId].triangleCount,
          0,
        ),
        totalVertices: occurrences.reduce(
          (acc, o) => acc + prototypes[o.prototypeId].vertexCount,
          0,
        ),
        binarySkippedCount: 0,
        parseDurationMs: Math.max(1, Math.round(performance.now() - t0)),
      },
      warnings: [],
    };
  };

  return { feedTextChunk, finish };
}

/**
 * Parses Wavefront `.obj` (and optional `.mtl` text) into a `CadModel`, splitting `o` / `g` groups into BOM parts.
 */
export function parseObjText(
  objText: string,
  fileName: string,
  fileSizeBytes: number,
  mtlText?: string,
): CadModel {
  const session = createObjParserSession(fileName, fileSizeBytes, mtlText);
  session.feedTextChunk(objText);
  return session.finish();
}

/**
 * Chunked UTF-8 byte decoder for large `.obj` buffers (> 512 MB V8 max string length safe).
 */
export function parseObjBytes(
  objBytes: Uint8Array,
  fileName: string,
  fileSizeBytes = objBytes.byteLength,
  mtlText?: string,
): CadModel {
  const session = createObjParserSession(fileName, fileSizeBytes, mtlText);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  for (let offset = 0; offset < objBytes.byteLength; offset += OBJ_STREAM_CHUNK_BYTES) {
    const end = Math.min(objBytes.byteLength, offset + OBJ_STREAM_CHUNK_BYTES);
    const textChunk = decoder.decode(objBytes.subarray(offset, end), {
      stream: end < objBytes.byteLength,
    });
    session.feedTextChunk(textChunk);
  }
  return session.finish();
}

/**
 * Streaming `Blob.slice()` `.obj` parser for multi-GB `.obj` files up to 5 GB without allocating a single multi-GB ArrayBuffer.
 */
export async function parseObjBlob(
  blob: Blob,
  fileName: string,
  mtlText?: string,
): Promise<CadModel> {
  const session = createObjParserSession(fileName, blob.size, mtlText);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  for (let offset = 0; offset < blob.size; offset += OBJ_STREAM_CHUNK_BYTES) {
    const end = Math.min(blob.size, offset + OBJ_STREAM_CHUNK_BYTES);
    const sliceBuf = await blob.slice(offset, end).arrayBuffer();
    const textChunk = decoder.decode(new Uint8Array(sliceBuf), {
      stream: end < blob.size,
    });
    session.feedTextChunk(textChunk);
  }
  return session.finish();
}
