import { transformPointMat4 } from './matrix';
import type {
  CadBoundingBox,
  CadMeasurement,
  CadMeshPrototype,
  CadSectionPlaneState,
  Mat4Tuple,
  SectionAxis,
  UpAxis,
} from './types';

export const DEFAULT_SECTION_PLANE_STATE: CadSectionPlaneState = {
  enabled: false,
  axis: 'X',
  percent: 50,
  inverted: false,
  showPlaneHelper: true,
};

/**
 * Converts a point from Three.js scene world space back to CAD model space (mm),
 * accounting for the `Z-up` (`rotateX(-90deg)`) or `Y-up` (`identity`) root transform.
 */
export function scenePointToCadPoint(
  scenePt: [number, number, number],
  upAxis: UpAxis,
): [number, number, number] {
  if (upAxis === 'Z') {
    // Forward Z-up transform: (x_cad, y_cad, z_cad) -> (x_cad, z_cad, -y_cad)
    // Inverse transform: x_cad = x_s, y_cad = -z_s, z_cad = y_s
    return [scenePt[0], -scenePt[2], scenePt[1]];
  }
  return [scenePt[0], scenePt[1], scenePt[2]];
}

/**
 * Converts a point from CAD model space (mm) to Three.js scene world space.
 */
export function cadPointToScenePoint(
  cadPt: [number, number, number],
  upAxis: UpAxis,
): [number, number, number] {
  if (upAxis === 'Z') {
    return [cadPt[0], cadPt[2], -cadPt[1]];
  }
  return [cadPt[0], cadPt[1], cadPt[2]];
}

/**
 * Converts a direction vector from CAD model space to Three.js scene world space.
 */
export function cadVectorToSceneVector(
  cadVec: [number, number, number],
  upAxis: UpAxis,
): [number, number, number] {
  return cadPointToScenePoint(cadVec, upAxis);
}

/**
 * Snaps a raw CAD-space raycast hit point to the nearest corner vertex of the hit triangle
 * when within `snapRadiusMm`, enabling exact corner-to-corner engineering dimensioning.
 */
export function snapHitPointToTriangleVertex(
  hitCadPoint: [number, number, number],
  proto: CadMeshPrototype,
  worldMatrix: Mat4Tuple,
  faceIndex: number | null | undefined,
  snapRadiusMm: number,
): { point: [number, number, number]; snappedToVertex: boolean } {
  if (
    faceIndex === null ||
    faceIndex === undefined ||
    faceIndex < 0 ||
    faceIndex * 3 + 2 >= proto.indices.length ||
    snapRadiusMm <= 0
  ) {
    return { point: hitCadPoint, snappedToVertex: false };
  }

  let bestDistSq = snapRadiusMm * snapRadiusMm;
  let bestVertex: [number, number, number] | null = null;

  for (let c = 0; c < 3; c++) {
    const vi = proto.indices[faceIndex * 3 + c];
    const lx = proto.positions[vi * 3];
    const ly = proto.positions[vi * 3 + 1];
    const lz = proto.positions[vi * 3 + 2];
    const worldV = transformPointMat4(worldMatrix, lx, ly, lz);
    const dx = worldV[0] - hitCadPoint[0];
    const dy = worldV[1] - hitCadPoint[1];
    const dz = worldV[2] - hitCadPoint[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 <= bestDistSq) {
      bestDistSq = d2;
      bestVertex = worldV;
    }
  }

  if (bestVertex) {
    return { point: bestVertex, snappedToVertex: true };
  }
  return { point: hitCadPoint, snappedToVertex: false };
}

/**
 * Builds an engineering point-to-point `CadMeasurement` in millimetres.
 */
export function createCadMeasurement(
  id: string,
  label: string,
  p1: [number, number, number],
  p2: [number, number, number],
  part1Name: string,
  part2Name: string,
): CadMeasurement {
  const dx = Math.abs(p2[0] - p1[0]);
  const dy = Math.abs(p2[1] - p1[1]);
  const dz = Math.abs(p2[2] - p1[2]);
  const distanceMm = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]);

  return {
    id,
    label,
    p1: [p1[0], p1[1], p1[2]],
    p2: [p2[0], p2[1], p2[2]],
    part1Name,
    part2Name,
    distanceMm,
    deltaMm: [dx, dy, dz],
  };
}

export type ComputedSectionPlane = {
  /** Cut coordinate along the selected CAD axis in mm. */
  cutCoordMm: number;
  /** Coplanar center point in CAD model coordinates (mm). */
  cadCenterPoint: [number, number, number];
  /** Clipping plane normal in Three.js scene space (unit vector). */
  sceneNormal: [number, number, number];
  /** Coplanar point in Three.js scene space. */
  scenePoint: [number, number, number];
  /** Three.js `Plane.constant` where `sceneNormal · x + constant >= 0` is kept. */
  sceneConstant: number;
  /** Width/height extent in mm for drawing the translucent section plane helper frame. */
  helperSpanMm: number;
};

function axisIndex(axis: SectionAxis): 0 | 1 | 2 {
  return axis === 'X' ? 0 : axis === 'Y' ? 1 : 2;
}

/**
 * Computes the mathematical Three.js clipping plane parameters for an X / Y / Z CAD section cut.
 * - At `percent = 100` (non-inverted), `cutCoordMm` sits just beyond `bounds.max[axis]`, keeping 100% of the model.
 * - At `percent = 50`, slices strictly through the middle of the bounding box along `axis`.
 * - When `inverted = true`, flips the kept half-space (`>= cutCoordMm`).
 */
export function computeSectionClippingPlane(
  bounds: CadBoundingBox,
  state: CadSectionPlaneState,
  upAxis: UpAxis,
): ComputedSectionPlane {
  const idx = axisIndex(state.axis);
  const clampedPct = Math.max(0, Math.min(100, state.percent));
  const minVal = bounds.min[idx];
  const maxVal = bounds.max[idx];
  const pad = Math.max((maxVal - minVal) * 0.001, 0.02);

  const effectiveMin = minVal - pad;
  const effectiveMax = maxVal + pad;
  const cutCoordMm =
    effectiveMin + (effectiveMax - effectiveMin) * (clampedPct / 100);

  const cadCenterPoint: [number, number, number] = [
    bounds.center[0],
    bounds.center[1],
    bounds.center[2],
  ];
  cadCenterPoint[idx] = cutCoordMm;

  // Non-inverted keeps coords <= cutCoordMm => normal points toward -axis (`-1 * coord + cutCoord >= 0`)
  // Inverted keeps coords >= cutCoordMm => normal points toward +axis (`+1 * coord - cutCoord >= 0`)
  const sign = state.inverted ? 1 : -1;
  const cadNormal: [number, number, number] = [0, 0, 0];
  cadNormal[idx] = sign;

  const sceneNormal = cadVectorToSceneVector(cadNormal, upAxis);
  const scenePoint = cadPointToScenePoint(cadCenterPoint, upAxis);
  const sceneConstant = -(
    sceneNormal[0] * scenePoint[0] +
    sceneNormal[1] * scenePoint[1] +
    sceneNormal[2] * scenePoint[2]
  );

  const helperSpanMm = Math.max(
    bounds.size[0],
    bounds.size[1],
    bounds.size[2],
    40,
  ) * 1.18;

  return {
    cutCoordMm,
    cadCenterPoint,
    sceneNormal,
    scenePoint,
    sceneConstant,
    helperSpanMm,
  };
}
