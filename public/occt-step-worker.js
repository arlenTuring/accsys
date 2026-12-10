/* Dedicated Web Worker for parallel OpenCASCADE STEP sub-batch tessellation */
'use strict';

let occtPromise = null;

function clamp01(n) {
  if (!Number.isFinite(n)) return 0.78;
  return Math.max(0, Math.min(1, n));
}

function computeVertexNormals(positions, indices) {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const ia = indices[i] * 3;
    const ib = indices[i + 1] * 3;
    const ic = indices[i + 2] * 3;
    const ax = positions[ia];
    const ay = positions[ia + 1];
    const az = positions[ia + 2];
    const ux = positions[ib] - ax;
    const uy = positions[ib + 1] - ay;
    const uz = positions[ib + 2] - az;
    const vx = positions[ic] - ax;
    const vy = positions[ic + 1] - ay;
    const vz = positions[ic + 2] - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    normals[ia] += nx;
    normals[ia + 1] += ny;
    normals[ia + 2] += nz;
    normals[ib] += nx;
    normals[ib + 1] += ny;
    normals[ib + 2] += nz;
    normals[ic] += nx;
    normals[ic + 1] += ny;
    normals[ic + 2] += nz;
  }
  for (let i = 0; i + 2 < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    if (len > 1e-10) {
      normals[i] /= len;
      normals[i + 1] /= len;
      normals[i + 2] /= len;
    } else {
      normals[i + 2] = 1;
    }
  }
  return normals;
}

function packOcctMesh(mesh, transferList, skipEdges) {
  const srcPos = mesh && mesh.attributes && mesh.attributes.position && mesh.attributes.position.array;
  const srcIdx = mesh && mesh.index && mesh.index.array;
  if (!srcPos || !srcIdx || srcPos.length < 9 || srcIdx.length < 3) {
    return null;
  }

  const srcVertexCount = Math.floor(srcPos.length / 3);
  const triCount = Math.floor(srcIdx.length / 3);
  const srcNorm = mesh.attributes && mesh.attributes.normal && mesh.attributes.normal.array;
  const hasValidNormals = Boolean(srcNorm && srcNorm.length === srcPos.length);
  const defaultRgb = mesh.color
    ? [clamp01(mesh.color[0]), clamp01(mesh.color[1]), clamp01(mesh.color[2])]
    : [0.76, 0.8, 0.85];

  const brepFaces = mesh.brep_faces || [];
  let hasDistinctFaceColors = false;
  for (let i = 0; i < brepFaces.length; i++) {
    const f = brepFaces[i];
    if (
      f &&
      Array.isArray(f.color) &&
      (Math.abs(f.color[0] - defaultRgb[0]) > 1e-3 ||
        Math.abs(f.color[1] - defaultRgb[1]) > 1e-3 ||
        Math.abs(f.color[2] - defaultRgb[2]) > 1e-3)
    ) {
      hasDistinctFaceColors = true;
      break;
    }
  }

  let positions;
  let normals;
  let colors;
  let indices;

  if (!hasDistinctFaceColors) {
    positions = new Float32Array(srcPos);
    indices =
      srcIdx.length === triCount * 3
        ? new Uint32Array(srcIdx)
        : new Uint32Array(srcIdx.slice(0, triCount * 3));
    normals = hasValidNormals
      ? new Float32Array(srcNorm)
      : computeVertexNormals(positions, indices);
    colors = new Float32Array(srcVertexCount * 3);
    const cr = defaultRgb[0];
    const cg = defaultRgb[1];
    const cb = defaultRgb[2];
    for (let v = 0; v < colors.length; v += 3) {
      colors[v] = cr;
      colors[v + 1] = cg;
      colors[v + 2] = cb;
    }
  } else {
    const triR = new Float32Array(triCount);
    const triG = new Float32Array(triCount);
    const triB = new Float32Array(triCount);
    triR.fill(defaultRgb[0]);
    triG.fill(defaultRgb[1]);
    triB.fill(defaultRgb[2]);
    for (let i = 0; i < brepFaces.length; i++) {
      const face = brepFaces[i];
      if (!face || !face.color) continue;
      const r = clamp01(face.color[0]);
      const g = clamp01(face.color[1]);
      const b = clamp01(face.color[2]);
      const start = Math.max(0, face.first);
      const end = Math.min(triCount - 1, face.last);
      for (let t = start; t <= end; t++) {
        triR[t] = r;
        triG[t] = g;
        triB[t] = b;
      }
    }
    const outPos = [];
    const outNorm = [];
    const outCol = [];
    indices = new Uint32Array(triCount * 3);
    const splitMap = new Map();
    for (let t = 0; t < triCount; t++) {
      const r = triR[t];
      const g = triG[t];
      const b = triB[t];
      const cKey = ((Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255)) >>> 0;
      for (let c = 0; c < 3; c++) {
        const sv = srcIdx[t * 3 + c];
        const mapKey = sv * 16777216 + cKey;
        let nv = splitMap.get(mapKey);
        if (nv === undefined) {
          nv = outPos.length / 3;
          splitMap.set(mapKey, nv);
          outPos.push(srcPos[sv * 3], srcPos[sv * 3 + 1], srcPos[sv * 3 + 2]);
          if (hasValidNormals) {
            outNorm.push(srcNorm[sv * 3], srcNorm[sv * 3 + 1], srcNorm[sv * 3 + 2]);
          }
          outCol.push(r, g, b);
        }
        indices[t * 3 + c] = nv;
      }
    }
    positions = new Float32Array(outPos);
    normals = hasValidNormals
      ? new Float32Array(outNorm)
      : computeVertexNormals(positions, indices);
    colors = new Float32Array(outCol);
  }

  let edgePositions;
  if (!skipEdges && triCount <= 120000 && brepFaces.length > 0) {
    const outEdges = [];
    for (let fIdx = 0; fIdx < brepFaces.length; fIdx++) {
      const face = brepFaces[fIdx];
      if (!face) continue;
      const first = Math.max(0, face.first);
      const last = Math.min(triCount - 1, face.last);
      if (last < first) continue;
      const edgeCounts = new Map();
      for (let t = first; t <= last; t++) {
        const i0 = srcIdx[t * 3];
        const i1 = srcIdx[t * 3 + 1];
        const i2 = srcIdx[t * 3 + 2];
        const a0 = i0 < i1 ? i0 * srcVertexCount + i1 : i1 * srcVertexCount + i0;
        const a1 = i1 < i2 ? i1 * srcVertexCount + i2 : i2 * srcVertexCount + i1;
        const a2 = i2 < i0 ? i2 * srcVertexCount + i0 : i0 * srcVertexCount + i2;
        edgeCounts.set(a0, (edgeCounts.get(a0) || 0) + 1);
        edgeCounts.set(a1, (edgeCounts.get(a1) || 0) + 1);
        edgeCounts.set(a2, (edgeCounts.get(a2) || 0) + 1);
      }
      for (const [ek, count] of edgeCounts.entries()) {
        if (count !== 1) continue;
        const va = Math.floor(ek / srcVertexCount);
        const vb = ek - va * srcVertexCount;
        outEdges.push(
          srcPos[va * 3],
          srcPos[va * 3 + 1],
          srcPos[va * 3 + 2],
          srcPos[vb * 3],
          srcPos[vb * 3 + 1],
          srcPos[vb * 3 + 2],
        );
      }
    }
    edgePositions = new Float32Array(outEdges);
  } else {
    edgePositions = new Float32Array(0);
  }

  transferList.push(
    positions.buffer,
    normals.buffer,
    colors.buffer,
    indices.buffer,
    edgePositions.buffer,
  );
  return {
    name: (mesh.name && String(mesh.name).trim()) || '',
    positions,
    normals,
    colors,
    indices,
    edgePositions,
  };
}

function collectMeshIndicesUnderNode(node, out) {
  if (!node) return;
  if (Array.isArray(node.meshes)) {
    for (let i = 0; i < node.meshes.length; i++) {
      out.push(node.meshes[i]);
    }
  }
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) {
      collectMeshIndicesUnderNode(node.children[i], out);
    }
  }
}

function mapRepNodes(node, byKey) {
  if (!node) return;
  const name = typeof node.name === 'string' ? node.name.trim() : '';
  if (name.startsWith('__REP_') && name.endsWith('__')) {
    const key = name.slice(6, -2);
    let arr = byKey.get(key);
    if (!arr) {
      arr = [];
      byKey.set(key, arr);
    }
    collectMeshIndicesUnderNode(node, arr);
    return;
  }
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) {
      mapRepNodes(node.children[i], byKey);
    }
  }
}

function ensureOcct() {
  if (!occtPromise) {
    self.importScripts('/occt-import-js.js?v=csp2');
    occtPromise = self.occtimportjs({
      locateFile(file) {
        return file.endsWith('.wasm') ? '/occt-import-js.wasm' : file;
      },
    });
  }
  return occtPromise;
}

self.onmessage = async function (ev) {
  const msg = ev.data;
  if (!msg || typeof msg.id !== 'number') return;
  try {
    const occt = await ensureOcct();
    if (msg.warmup) {
      self.postMessage({ id: msg.id, ok: true, jobs: [] });
      return;
    }
    const bytes = msg.bytes instanceof Uint8Array ? msg.bytes : new Uint8Array(msg.bytes);
    const result = occt.ReadStepFile(bytes, msg.params || { linearUnit: 'millimeter' });
    if (!result || !result.success) {
      self.postMessage({ id: msg.id, ok: false, error: 'OCCT ReadStepFile returned unsuccessful' });
      return;
    }

    const meshes = result.meshes || [];
    const byKey = new Map();
    mapRepNodes(result.root, byKey);

    // Also recover __REP_<key>__ attached directly on mesh names (bare surface/shell representations)
    for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
      const m = meshes[mIdx];
      const mName = m && typeof m.name === 'string' ? m.name.trim() : '';
      if (mName.startsWith('__REP_') && mName.endsWith('__')) {
        const key = mName.slice(6, -2);
        let arr = byKey.get(key);
        if (!arr) {
          arr = [];
          byKey.set(key, arr);
        }
        if (arr.indexOf(mIdx) === -1) {
          arr.push(mIdx);
        }
      }
    }

    // Fallback when a batch has 1 job and OCCT omitted product name on root
    if (byKey.size === 0 && Array.isArray(msg.jobKeys) && msg.jobKeys.length === 1 && meshes.length > 0) {
      const all = [];
      for (let i = 0; i < meshes.length; i++) all.push(i);
      byKey.set(msg.jobKeys[0], all);
    }

    const transferList = [];
    const jobs = [];
    for (const [jobKey, meshIdxs] of byKey.entries()) {
      const packedMeshes = [];
      const seen = new Set();
      for (let i = 0; i < meshIdxs.length; i++) {
        const mIdx = meshIdxs[i];
        if (seen.has(mIdx)) continue;
        seen.add(mIdx);
        const packed = packOcctMesh(meshes[mIdx], transferList, Boolean(msg.skipEdges));
        if (packed) packedMeshes.push(packed);
      }
      jobs.push({ jobKey, meshes: packedMeshes });
    }

    self.postMessage({ id: msg.id, ok: true, jobs }, transferList);
  } catch (err) {
    // Reset WASM instance on any runtime/heap trap so subsequent jobs get a clean OpenCASCADE heap
    occtPromise = null;
    self.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
