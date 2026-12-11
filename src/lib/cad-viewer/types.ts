export type CadFormatKind =
  | '3dxml'
  | 'step'
  | 'iges'
  | 'brep'
  | 'stl'
  | 'obj'
  | 'glb'
  | 'gltf';

export type UpAxis = 'Z' | 'Y';

export type StandardViewId =
  | 'iso'
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'top'
  | 'bottom';

export type SectionAxis = 'X' | 'Y' | 'Z';

export type CadSectionPlaneState = {
  enabled: boolean;
  axis: SectionAxis;
  /** Slice position 0..100 across model bounding box along `axis`. */
  percent: number;
  /** Invert clipping normal direction (+axis vs -axis). */
  inverted: boolean;
  /** Render translucent section plane helper frame in 3D viewport. */
  showPlaneHelper: boolean;
};

export type CadMeasureSnapPoint = {
  id: string;
  /** 1-based point sequence index (1 => P1, 2 => P2, ...). */
  index: number;
  label: string;
  /** Snapped 3D coordinate in CAD model space (mm). */
  point: [number, number, number];
  /** Name of the tangible 3D component this point is attached to. */
  partName: string;
  /** True when snapped to an exact mesh corner vertex. */
  snapped: boolean;
  /** Distinct hex color assigned to this snapped point. */
  color: string;
};

export type CadMeasurement = {
  id: string;
  label: string;
  /** Start point in CAD model coordinates (mm). */
  p1: [number, number, number];
  /** End point in CAD model coordinates (mm). */
  p2: [number, number, number];
  part1Name: string;
  part2Name: string;
  /** Direct 3D Euclidean distance in mm. */
  distanceMm: number;
  /** Absolute axis deltas |p2 - p1| in mm. */
  deltaMm: [number, number, number];
  /** Distinct hex color for this segment (differs from adjacent segments). */
  color?: string;
  /** Start & end point labels (e.g. P1, P2) and distinct point colors. */
  p1Label?: string;
  p2Label?: string;
  p1Color?: string;
  p2Color?: string;
};

export type CadExportFormat =
  | 'stp'
  | 'step'
  | 'glb'
  | 'stl'
  | 'obj'
  | 'ply'
  | '3mf'
  | 'usdz'
  | 'pdf'
  | 'html';

export type CadViewerViewPreset = {
  upAxis?: UpAxis;
  orthographic?: boolean;
  showEdges?: boolean;
  wireframe?: boolean;
  sectionEnabled?: boolean;
  sectionAxis?: SectionAxis;
  sectionPercent?: number;
  sectionInverted?: boolean;
};

export type CadColorRgba = [number, number, number, number];

/** 16-element column-major 4x4 transformation matrix (units in millimetres for 3DXML/STEP/STL). */
export type Mat4Tuple = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export type CadBoundingBox = {
  min: [number, number, number];
  max: [number, number, number];
  size: [number, number, number];
  center: [number, number, number];
  diagonal: number;
};

/**
 * Unique tessellated part geometry ("Read once, drawn at every occurrence via GPU Instancing").
 */
export type CadMeshPrototype = {
  id: string;
  name: string;
  /** Interleaved or flat x,y,z vertex positions (length = vertexCount * 3). */
  positions: Float32Array;
  /** Flat nx,ny,nz vertex normals (length = vertexCount * 3). */
  normals: Float32Array;
  /** Per-vertex sRGB colors r,g,b in 0..1 (length = vertexCount * 3). */
  colors: Float32Array;
  /** Triangle vertex indices (length = triangleCount * 3). */
  indices: Uint32Array;
  /** Pairwise line segment endpoints x0,y0,z0, x1,y1,z1 for CAD feature edges. */
  edgeSegments: Float32Array;
  triangleCount: number;
  vertexCount: number;
  localBounds: CadBoundingBox;
};

/**
 * Single placed part occurrence in the assembly world coordinate space (before Z-up/Y-up root flip).
 */
export type CadOccurrence = {
  id: string;
  treeNodeId: string;
  name: string;
  path: string[];
  prototypeId: string;
  /** Column-major 4x4 world matrix in CAD model coordinates (mm). */
  worldMatrix: Mat4Tuple;
  /** Optional occurrence-level RGB override [r, g, b] in 0..1. */
  overrideColor: [number, number, number] | null;
  worldBounds: CadBoundingBox;
};

export type CadTreeNodeKind = 'assembly' | 'part' | 'binary-skipped';

export type CadTreeNode = {
  id: string;
  name: string;
  kind: CadTreeNodeKind;
  /** Linked occurrence ID when kind === 'part'. */
  occurrenceId: string | null;
  /** All descendant occurrence IDs under this node (inclusive if leaf part). */
  occurrenceIds: string[];
  children: CadTreeNode[];
  /** Optional format note when kind === 'binary-skipped' (e.g. 'UVR' | 'CGR' | 'XVL'). */
  binaryFormat?: string;
};

export type CadParseWarning = {
  code:
    | 'BINARY_REPS_SKIPPED'
    | 'ONLY_BINARY_REPS'
    | 'EMPTY_GEOMETRY'
    | 'MISSING_REP_FILE';
  message: string;
};

export type CadModel = {
  fileName: string;
  fileSizeBytes: number;
  format: CadFormatKind;
  defaultUpAxis: UpAxis;
  unitLabel: string;
  rootNode: CadTreeNode;
  prototypes: Record<string, CadMeshPrototype>;
  occurrences: CadOccurrence[];
  /** Overall bounding box in model coordinates (mm). */
  bounds: CadBoundingBox;
  stats: {
    uniquePrototypeCount: number;
    occurrenceCount: number;
    totalTriangles: number;
    totalVertices: number;
    binarySkippedCount: number;
    parseDurationMs: number;
  };
  warnings: CadParseWarning[];
};
