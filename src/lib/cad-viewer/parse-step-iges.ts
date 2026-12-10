import type {
  OcctBrepFace,
  OcctImportResult,
  OcctMesh,
  OcctModule,
  OcctNode,
} from 'occt-import-js';
import {
  buildBoundsFromMinMax,
  computeBoundsFromPositions,
  computeVertexNormals,
  extractCreaseEdges,
  IDENTITY_MAT4,
  mergeBounds,
} from './matrix';
import { normalizeStepFortranExponentsInPlace } from './parse-step-faceted';
import type {
  CadMeshPrototype,
  CadModel,
  CadOccurrence,
  CadTreeNode,
} from './types';

export type BRepCadKind = 'step' | 'iges' | 'brep';

const DEFAULT_CAD_RGB: [number, number, number] = [0.76, 0.8, 0.85];

let cachedOcctPromise: Promise<OcctModule> | null = null;

/**
 * Lazily initializes and caches the OpenCASCADE WebAssembly module (`occt-import-js`).
 * - In browser: resolves `/occt-import-js.wasm` from Next.js `public/`.
 * - In Node.js / Vitest: uses Emscripten's built-in local `dist/occt-import-js.wasm` reader.
 */
export async function getOcctInstance(): Promise<OcctModule> {
  if (!cachedOcctPromise) {
    cachedOcctPromise = (async () => {
      // Import our CSP-safe vendored Emscripten loader (`DYNAMIC_EXECUTION=0`
      // pure closures; zero `new Function` / `eval`) rather than upstream
      // `node_modules/occt-import-js`, so strict production CSP without
      // `'unsafe-eval'` never blocks embind initialization.
      const mod = await import('../../../public/occt-import-js.js');
      const initOcct = mod.default;
      const isBrowser = typeof window !== 'undefined';
      return initOcct(
        isBrowser
          ? {
              locateFile: (file: string) =>
                file.endsWith('.wasm') ? '/occt-import-js.wasm' : file,
            }
          : undefined,
      );
    })().catch((err) => {
      cachedOcctPromise = null;
      throw err;
    });
  }
  return cachedOcctPromise;
}

export function resetOcctInstance(): void {
  cachedOcctPromise = null;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0.78;
  return Math.max(0, Math.min(1, n));
}

function quantizeCoordKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
}

/**
 * Extracts exact B-Rep topological face boundary curves from OpenCASCADE `brep_faces` ranges.
 * Every triangle edge appearing strictly once within a single B-Rep surface patch is a true CAD boundary curve
 * (including cylindrical seams, fillet tangency lines, and planar split faces).
 */
function extractBrepBoundaryEdges(
  positions: Float32Array,
  indices: Uint32Array,
  brepFaces: OcctBrepFace[],
): Float32Array {
  const triCount = Math.floor(indices.length / 3);
  if (triCount === 0 || brepFaces.length === 0) {
    return extractCreaseEdges(positions, indices, 28);
  }

  // Deduplicate final world/local line segments across adjacent B-Rep faces so shared boundary curves draw once
  const emittedGlobalEdges = new Set<string>();
  const outCoords: number[] = [];

  for (const face of brepFaces) {
    const firstTri = Math.max(0, face.first);
    const lastTri = Math.min(triCount - 1, face.last);
    if (lastTri < firstTri) continue;

    const faceEdgeCounts = new Map<
      string,
      { count: number; aIdx: number; bIdx: number }
    >();

    for (let t = firstTri; t <= lastTri; t++) {
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];
      const corners: [number, number][] = [
        [i0, i1],
        [i1, i2],
        [i2, i0],
      ];

      for (const [u, v] of corners) {
        const ku = quantizeCoordKey(
          positions[u * 3],
          positions[u * 3 + 1],
          positions[u * 3 + 2],
        );
        const kv = quantizeCoordKey(
          positions[v * 3],
          positions[v * 3 + 1],
          positions[v * 3 + 2],
        );
        if (ku === kv) continue;
        const key = ku < kv ? `${ku}|${kv}` : `${kv}|${ku}`;
        const existing = faceEdgeCounts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          faceEdgeCounts.set(key, { count: 1, aIdx: u, bIdx: v });
        }
      }
    }

    for (const [edgeKey, rec] of faceEdgeCounts.entries()) {
      if (rec.count !== 1) continue;
      if (emittedGlobalEdges.has(edgeKey)) continue;
      emittedGlobalEdges.add(edgeKey);

      const a3 = rec.aIdx * 3;
      const b3 = rec.bIdx * 3;
      outCoords.push(
        positions[a3],
        positions[a3 + 1],
        positions[a3 + 2],
        positions[b3],
        positions[b3 + 1],
        positions[b3 + 2],
      );
    }
  }

  if (outCoords.length === 0) {
    return extractCreaseEdges(positions, indices, 28);
  }
  return new Float32Array(outCoords);
}

function buildPrototypeFromOcctMesh(
  mesh: OcctMesh,
  protoId: string,
  fallbackName: string,
): CadMeshPrototype | null {
  const srcPos = mesh.attributes?.position?.array;
  const srcIdx = mesh.index?.array;
  if (!srcPos || !srcIdx || srcPos.length < 9 || srcIdx.length < 3) {
    return null;
  }

  const srcVertexCount = Math.floor(srcPos.length / 3);
  const triCount = Math.floor(srcIdx.length / 3);
  const srcNorm = mesh.attributes?.normal?.array;
  const hasValidNormals = Boolean(srcNorm && srcNorm.length === srcPos.length);

  const defaultRgb: [number, number, number] = mesh.color
    ? [clamp01(mesh.color[0]), clamp01(mesh.color[1]), clamp01(mesh.color[2])]
    : DEFAULT_CAD_RGB;

  const brepFaces = mesh.brep_faces ?? [];
  const hasDistinctFaceColors = brepFaces.some(
    (f) =>
      f.color !== null &&
      Array.isArray(f.color) &&
      (Math.abs(f.color[0] - defaultRgb[0]) > 1e-3 ||
        Math.abs(f.color[1] - defaultRgb[1]) > 1e-3 ||
        Math.abs(f.color[2] - defaultRgb[2]) > 1e-3),
  );

  let positions: Float32Array;
  let normals: Float32Array;
  let colors: Float32Array;
  let indices: Uint32Array;

  if (!hasDistinctFaceColors) {
    positions = Float32Array.from(srcPos);
    for (let i = 0; i < positions.length; i++) {
      if (!Number.isFinite(positions[i])) positions[i] = 0;
    }
    indices = Uint32Array.from(srcIdx.slice(0, triCount * 3));
    normals = hasValidNormals
      ? Float32Array.from(srcNorm!)
      : computeVertexNormals(positions, indices);
    colors = new Float32Array(srcVertexCount * 3);
    for (let v = 0; v < srcVertexCount; v++) {
      colors[v * 3] = defaultRgb[0];
      colors[v * 3 + 1] = defaultRgb[1];
      colors[v * 3 + 2] = defaultRgb[2];
    }
  } else {
    // Map each triangle to its B-Rep face RGB override and split shared boundary vertices cleanly
    const triColors: [number, number, number][] = new Array(triCount).fill(
      defaultRgb,
    );
    for (const face of brepFaces) {
      if (!face.color) continue;
      const rgb: [number, number, number] = [
        clamp01(face.color[0]),
        clamp01(face.color[1]),
        clamp01(face.color[2]),
      ];
      const start = Math.max(0, face.first);
      const end = Math.min(triCount - 1, face.last);
      for (let t = start; t <= end; t++) {
        triColors[t] = rgb;
      }
    }

    const outPos: number[] = [];
    const outNorm: number[] = [];
    const outCol: number[] = [];
    const outIdx = new Uint32Array(triCount * 3);
    const splitMap = new Map<string, number>();

    for (let t = 0; t < triCount; t++) {
      const rgb = triColors[t];
      const colorKey = `${Math.round(rgb[0] * 255)},${Math.round(rgb[1] * 255)},${Math.round(rgb[2] * 255)}`;
      for (let c = 0; c < 3; c++) {
        const sv = srcIdx[t * 3 + c];
        const key = `${sv}_${colorKey}`;
        let nv = splitMap.get(key);
        if (nv === undefined) {
          nv = outPos.length / 3;
          splitMap.set(key, nv);
          const px = srcPos[sv * 3];
          const py = srcPos[sv * 3 + 1];
          const pz = srcPos[sv * 3 + 2];
          outPos.push(
            Number.isFinite(px) ? px : 0,
            Number.isFinite(py) ? py : 0,
            Number.isFinite(pz) ? pz : 0,
          );
          if (hasValidNormals) {
            outNorm.push(
              srcNorm![sv * 3],
              srcNorm![sv * 3 + 1],
              srcNorm![sv * 3 + 2],
            );
          }
          outCol.push(rgb[0], rgb[1], rgb[2]);
        }
        outIdx[t * 3 + c] = nv;
      }
    }

    positions = new Float32Array(outPos);
    indices = outIdx;
    normals = hasValidNormals
      ? new Float32Array(outNorm)
      : computeVertexNormals(positions, indices);
    colors = new Float32Array(outCol);
  }

  const edgeSegments = extractBrepBoundaryEdges(positions, indices, brepFaces);
  const localBounds = computeBoundsFromPositions(positions);

  return {
    id: protoId,
    name: mesh.name?.trim() || fallbackName,
    positions,
    normals,
    colors,
    indices,
    edgeSegments,
    triangleCount: triCount,
    vertexCount: positions.length / 3,
    localBounds,
  };
}

/**
 * Pre-sanitizes STEP / IGES / BREP raw byte buffers before feeding them to OpenCASCADE C++ WASM:
 * 1. Transcodes UTF-16LE / UTF-16BE text exports (e.g. Windows PowerShell `Out-File` / Notepad) to UTF-8.
 * 2. Strips UTF-8 BOM (`0xEF 0xBB 0xBF`) and any proprietary PDM/HTTP wrapper lines preceding `ISO-10303-21;`.
 * 3. Appends `END-ISO-10303-21;` when a STEP stream was truncated at EOF after `ENDSEC;`.
 */
export function sanitizeBRepBytes(
  rawBytes: Uint8Array,
  kind: BRepCadKind,
): Uint8Array {
  let bytes = rawBytes;

  // Detect UTF-16LE (BOM FF FE, or ASCII interleaved with 0x00 at odd indices)
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) ||
      (bytes[0] >= 0x20 &&
        bytes[0] <= 0x7e &&
        bytes[1] === 0x00 &&
        bytes[2] >= 0x20 &&
        bytes[2] <= 0x7e &&
        bytes[3] === 0x00))
  ) {
    const start = bytes[0] === 0xff && bytes[1] === 0xfe ? 2 : 0;
    const text = new TextDecoder('utf-16le', { fatal: false }).decode(
      bytes.subarray(start),
    );
    bytes = new TextEncoder().encode(text);
  } else if (
    bytes.length >= 4 &&
    ((bytes[0] === 0xfe && bytes[1] === 0xff) ||
      (bytes[0] === 0x00 &&
        bytes[1] >= 0x20 &&
        bytes[1] <= 0x7e &&
        bytes[2] === 0x00 &&
        bytes[3] >= 0x20 &&
        bytes[3] <= 0x7e))
  ) {
    const start = bytes[0] === 0xfe && bytes[1] === 0xff ? 2 : 0;
    const text = new TextDecoder('utf-16be', { fatal: false }).decode(
      bytes.subarray(start),
    );
    bytes = new TextEncoder().encode(text);
  }

  // Strip UTF-8 BOM
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    bytes = bytes.subarray(3);
  }

  if (kind === 'step') {
    // Strip leading PDM/email wrapper preamble before `ISO-10303-21;` (scan first 4 KB)
    const headScanLen = Math.min(bytes.length, 4096);
    const headStr = new TextDecoder('latin1').decode(
      bytes.subarray(0, headScanLen),
    );
    const isoMatch = /ISO-10303-21\s*;/i.exec(headStr);
    if (isoMatch && isoMatch.index > 0) {
      bytes = bytes.subarray(isoMatch.index);
    }

    // Repair missing trailing `END-ISO-10303-21;` on truncated STEP exports
    const tailScanLen = Math.min(bytes.length, 512);
    const tailStr = new TextDecoder('latin1').decode(
      bytes.subarray(bytes.length - tailScanLen),
    );
    if (!/END-ISO-10303-21\s*;/i.test(tailStr) && /ENDSEC\s*;/i.test(tailStr)) {
      const suffix = new TextEncoder().encode('\nEND-ISO-10303-21;\n');
      const merged = new Uint8Array(bytes.length + suffix.length);
      merged.set(bytes, 0);
      merged.set(suffix, bytes.length);
      bytes = merged;
    } else if (bytes === rawBytes) {
      // Clone only if any Fortran 'D' float exponent is present before mutating in-place
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === 0x44 || bytes[i] === 0x64) {
          bytes = bytes.slice();
          break;
        }
      }
    }
    normalizeStepFortranExponentsInPlace(bytes);
  }

  return bytes;
}

/**
 * Parses STEP (`.step` / `.stp` — AP203 / AP214 / AP242), IGES (`.iges` / `.igs`),
 * or OpenCASCADE B-Rep (`.brep` / `.brp`) geometry locally via OpenCASCADE WebAssembly.
 */
export async function parseStepIgesOrBrepBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  kind: BRepCadKind,
): Promise<CadModel> {
  const t0 = performance.now();
  const bytes = sanitizeBRepBytes(new Uint8Array(buffer), kind);
  const occt = await getOcctInstance();

  let result: OcctImportResult;
  try {
    if (kind === 'step') {
      result = occt.ReadStepFile(bytes, { linearUnit: 'millimeter' });
    } else if (kind === 'iges') {
      result = occt.ReadIgesFile(bytes, { linearUnit: 'millimeter' });
    } else {
      result = occt.ReadBrepFile(bytes, null);
    }
  } catch (wasmErr) {
    // Reset cached Emscripten WASM module if C++ aborted or hit out-of-bounds memory
    resetOcctInstance();
    throw wasmErr;
  }

  if (!result || !result.success) {
    const label =
      kind === 'step' ? 'STEP' : kind === 'iges' ? 'IGES' : 'OpenCASCADE BREP';
    throw new Error(
      `OpenCASCADE 幾何核心無法解碼此 ${label} 檔案（${fileName}），請確認檔案未損毀且包含有效實體或曲面。`,
    );
  }

  const prototypes: Record<string, CadMeshPrototype> = {};
  const meshIndexToProtoId = new Map<number, string>();
  const stemName = fileName.replace(/\.[^.]+$/, '') || 'CAD_Part';

  (result.meshes ?? []).forEach((mesh, idx) => {
    const protoId = `occt_proto_${idx}`;
    const proto = buildPrototypeFromOcctMesh(
      mesh,
      protoId,
      `${stemName}_Solid_${idx + 1}`,
    );
    if (proto) {
      prototypes[protoId] = proto;
      meshIndexToProtoId.set(idx, protoId);
    }
  });

  if (Object.keys(prototypes).length === 0) {
    throw new Error(
      `此 ${kind.toUpperCase()} 檔案未包含可三角化繪製的 3D 實體或曲面（可能僅含 2D 草圖線段或空組裝節點）。`,
    );
  }

  const occurrences: CadOccurrence[] = [];
  let nodeSeq = 0;
  let occSeq = 0;

  const createPartLeaf = (
    meshIdx: number,
    preferredName: string,
    pathPrefix: string[],
  ): CadTreeNode | null => {
    const protoId = meshIndexToProtoId.get(meshIdx);
    if (!protoId) return null;
    const proto = prototypes[protoId];
    const partName = preferredName.trim() || proto.name;
    const treeNodeId = `occt_node_${++nodeSeq}`;
    const occId = `occt_occ_${++occSeq}`;
    const path = [...pathPrefix, partName];

    occurrences.push({
      id: occId,
      treeNodeId,
      name: partName,
      path,
      prototypeId: protoId,
      worldMatrix: IDENTITY_MAT4,
      overrideColor: null,
      worldBounds: proto.localBounds,
    });

    return {
      id: treeNodeId,
      name: partName,
      kind: 'part',
      occurrenceId: occId,
      occurrenceIds: [occId],
      children: [],
    };
  };

  const convertOcctNode = (
    node: OcctNode,
    pathPrefix: string[],
    isRoot: boolean,
  ): CadTreeNode | null => {
    const validMeshIndices = (node.meshes ?? []).filter((mIdx) =>
      meshIndexToProtoId.has(mIdx),
    );
    const rawChildren = node.children ?? [];
    const nodeName =
      node.name?.trim() || (isRoot ? stemName : `SubAssembly_${nodeSeq + 1}`);

    // Direct single-solid leaf part (avoids redundant 1-child wrapper nodes in BOM tree)
    if (!isRoot && rawChildren.length === 0 && validMeshIndices.length === 1) {
      const proto = prototypes[meshIndexToProtoId.get(validMeshIndices[0])!];
      const leafName = node.name?.trim() || proto.name;
      return createPartLeaf(validMeshIndices[0], leafName, pathPrefix);
    }

    const thisNodeId = `occt_node_${++nodeSeq}`;
    const nextPath = [...pathPrefix, nodeName];
    const childNodes: CadTreeNode[] = [];
    const descendantOccIds: string[] = [];

    for (let i = 0; i < validMeshIndices.length; i++) {
      const mIdx = validMeshIndices[i];
      const proto = prototypes[meshIndexToProtoId.get(mIdx)!];
      const fallbackSolidName =
        validMeshIndices.length === 1 && node.name?.trim()
          ? node.name.trim()
          : proto.name || `${nodeName}_Solid_${i + 1}`;
      const leaf = createPartLeaf(mIdx, fallbackSolidName, nextPath);
      if (leaf) {
        childNodes.push(leaf);
        for (let oi = 0; oi < leaf.occurrenceIds.length; oi++) {
          descendantOccIds.push(leaf.occurrenceIds[oi]);
        }
      }
    }

    for (const rawChild of rawChildren) {
      const converted = convertOcctNode(rawChild, nextPath, false);
      if (converted && converted.occurrenceIds.length > 0) {
        childNodes.push(converted);
        for (let oi = 0; oi < converted.occurrenceIds.length; oi++) {
          descendantOccIds.push(converted.occurrenceIds[oi]);
        }
      }
    }

    if (descendantOccIds.length === 0 && !isRoot) {
      return null;
    }

    return {
      id: thisNodeId,
      name: nodeName,
      kind: 'assembly',
      occurrenceId: null,
      occurrenceIds: descendantOccIds,
      children: childNodes,
    };
  };

  let rootNode: CadTreeNode | null = result.root
    ? convertOcctNode(result.root, [], true)
    : null;

  // Fallback if IGES/BREP emitted meshes without populating root hierarchy references
  if (!rootNode || occurrences.length === 0) {
    occurrences.length = 0;
    const childLeaves: CadTreeNode[] = [];
    for (const mIdx of meshIndexToProtoId.keys()) {
      const proto = prototypes[meshIndexToProtoId.get(mIdx)!];
      const leaf = createPartLeaf(mIdx, proto.name, [stemName]);
      if (leaf) childLeaves.push(leaf);
    }
    rootNode =
      childLeaves.length === 1
        ? childLeaves[0]
        : {
            id: 'occt_root_fallback',
            name: stemName,
            kind: 'assembly',
            occurrenceId: null,
            occurrenceIds: occurrences.map((o) => o.id),
            children: childLeaves,
          };
  }

  let totalTriangles = 0;
  let totalVertices = 0;
  const usedProtoIds = new Set<string>();

  for (const occ of occurrences) {
    usedProtoIds.add(occ.prototypeId);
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
    fileSizeBytes: buffer.byteLength,
    format: kind,
    defaultUpAxis: 'Z',
    unitLabel: 'mm',
    rootNode,
    prototypes,
    occurrences,
    bounds: overallBounds,
    stats: {
      uniquePrototypeCount: usedProtoIds.size,
      occurrenceCount: occurrences.length,
      totalTriangles,
      totalVertices,
      binarySkippedCount: 0,
      parseDurationMs: Math.round(performance.now() - t0),
    },
    warnings: [],
  };
}
