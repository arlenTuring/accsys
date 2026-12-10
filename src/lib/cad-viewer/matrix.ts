import type { CadBoundingBox, Mat4Tuple } from './types';

export const IDENTITY_MAT4: Mat4Tuple = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

/**
 * Converts a Dassault 3DXML 12-float `<RelativeMatrix>` string
 * (`r11 r12 r13  r21 r22 r23  r31 r32 r33  tx ty tz`, where the 3 vectors are local X, Y, Z basis vectors
 * in parent coordinates and `(tx, ty, tz)` is the translation in mm) into a column-major 4x4 matrix.
 */
export function mat4From3dxml12(rawText: string | null | undefined): Mat4Tuple {
  if (!rawText) return [...IDENTITY_MAT4] as Mat4Tuple;
  const nums = rawText
    .trim()
    .split(/[\s,]+/)
    .map((s) => Number.parseFloat(s))
    .filter((n) => Number.isFinite(n));

  if (nums.length < 12) return [...IDENTITY_MAT4] as Mat4Tuple;

  return [
    nums[0], nums[1], nums[2], 0,
    nums[3], nums[4], nums[5], 0,
    nums[6], nums[7], nums[8], 0,
    nums[9], nums[10], nums[11], 1,
  ];
}

/** Multiplies two column-major 4x4 matrices: out = a * b. */
export function multiplyMat4(a: Mat4Tuple, b: Mat4Tuple): Mat4Tuple {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out as Mat4Tuple;
}

export function transformPointMat4(
  m: Mat4Tuple,
  x: number,
  y: number,
  z: number,
): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

export function createEmptyBounds(): CadBoundingBox {
  return {
    min: [0, 0, 0],
    max: [0, 0, 0],
    size: [0, 0, 0],
    center: [0, 0, 0],
    diagonal: 0,
  };
}

export function buildBoundsFromMinMax(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): CadBoundingBox {
  if (!Number.isFinite(minX) || minX > maxX) {
    return createEmptyBounds();
  }
  const sx = maxX - minX;
  const sy = maxY - minY;
  const sz = maxZ - minZ;
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    size: [sx, sy, sz],
    center: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
    diagonal: Math.hypot(sx, sy, sz),
  };
}

export function computeBoundsFromPositions(positions: Float32Array): CadBoundingBox {
  if (positions.length < 3) return createEmptyBounds();
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return buildBoundsFromMinMax(minX, minY, minZ, maxX, maxY, maxZ);
}

/** Transforms an axis-aligned local bounding box by a 4x4 matrix (evaluating all 8 corners). */
export function transformBounds(box: CadBoundingBox, m: Mat4Tuple): CadBoundingBox {
  const [x0, y0, z0] = box.min;
  const [x1, y1, z1] = box.max;
  const corners: [number, number, number][] = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x0, y1, z0],
    [x1, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x0, y1, z1],
    [x1, y1, z1],
  ];

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const [cx, cy, cz] of corners) {
    const [tx, ty, tz] = transformPointMat4(m, cx, cy, cz);
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tz < minZ) minZ = tz;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
    if (tz > maxZ) maxZ = tz;
  }

  return buildBoundsFromMinMax(minX, minY, minZ, maxX, maxY, maxZ);
}

export function mergeBounds(boxes: readonly CadBoundingBox[]): CadBoundingBox {
  if (boxes.length === 0) return createEmptyBounds();
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const b of boxes) {
    if (b.min[0] < minX) minX = b.min[0];
    if (b.min[1] < minY) minY = b.min[1];
    if (b.min[2] < minZ) minZ = b.min[2];
    if (b.max[0] > maxX) maxX = b.max[0];
    if (b.max[1] > maxY) maxY = b.max[1];
    if (b.max[2] > maxZ) maxZ = b.max[2];
  }
  return buildBoundsFromMinMax(minX, minY, minZ, maxX, maxY, maxZ);
}

/**
 * Computes flat/smooth vertex normals when a CAD file omits explicit `<Normals>`.
 */
export function computeVertexNormals(
  positions: Float32Array,
  indices: Uint32Array,
): Float32Array {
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
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
      continue;
    }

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

/**
 * Extracts crisp CAD feature edges (boundary edges + sharp crease edges above thresholdDeg)
 * for meshes (like STL/OBJ or 3DRep without explicit `<Edges>`) so parts have clean CAD outlines.
 */
export function extractCreaseEdges(
  positions: Float32Array,
  indices: Uint32Array,
  thresholdDeg = 32,
  maxTrianglesForEdges = 250_000,
): Float32Array {
  const triCount = Math.floor(indices.length / 3);
  if (triCount === 0 || triCount > maxTrianglesForEdges) {
    return new Float32Array(0);
  }

  const cosThreshold = Math.cos((thresholdDeg * Math.PI) / 180);
  const quantize = (v: number) => Math.round(v * 1e4);
  const posKeyMap = new Map<string, number>();
  const canonicalVertex = new Int32Array(positions.length / 3);

  for (let v = 0; v < canonicalVertex.length; v++) {
    const k = `${quantize(positions[v * 3])},${quantize(positions[v * 3 + 1])},${quantize(positions[v * 3 + 2])}`;
    const existing = posKeyMap.get(k);
    if (existing !== undefined) {
      canonicalVertex[v] = existing;
    } else {
      posKeyMap.set(k, v);
      canonicalVertex[v] = v;
    }
  }

  type EdgeEntry = {
    v0: number;
    v1: number;
    nx: number;
    ny: number;
    nz: number;
    count: number;
    isCrease: boolean;
  };

  const edgeMap = new Map<string, EdgeEntry>();

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];

    const ax = positions[i0 * 3];
    const ay = positions[i0 * 3 + 1];
    const az = positions[i0 * 3 + 2];
    const ux = positions[i1 * 3] - ax;
    const uy = positions[i1 * 3 + 1] - ay;
    const uz = positions[i1 * 3 + 2] - az;
    const vx = positions[i2 * 3] - ax;
    const vy = positions[i2 * 3 + 1] - ay;
    const vz = positions[i2 * 3 + 2] - az;

    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-11) continue;
    nx /= len;
    ny /= len;
    nz /= len;

    const verts = [i0, i1, i2];
    for (let e = 0; e < 3; e++) {
      const va = verts[e];
      const vb = verts[(e + 1) % 3];
      const ca = canonicalVertex[va];
      const cb = canonicalVertex[vb];
      if (ca === cb) continue;

      const lo = ca < cb ? ca : cb;
      const hi = ca < cb ? cb : ca;
      const key = `${lo}:${hi}`;
      const prev = edgeMap.get(key);
      if (!prev) {
        edgeMap.set(key, {
          v0: va,
          v1: vb,
          nx,
          ny,
          nz,
          count: 1,
          isCrease: false,
        });
      } else {
        prev.count += 1;
        const dot = prev.nx * nx + prev.ny * ny + prev.nz * nz;
        if (dot < cosThreshold) {
          prev.isCrease = true;
        }
      }
    }
  }

  const out: number[] = [];
  for (const entry of edgeMap.values()) {
    if (entry.count === 1 || entry.isCrease) {
      const a = entry.v0 * 3;
      const b = entry.v1 * 3;
      out.push(
        positions[a], positions[a + 1], positions[a + 2],
        positions[b], positions[b + 1], positions[b + 2],
      );
    }
  }
  return new Float32Array(out);
}
