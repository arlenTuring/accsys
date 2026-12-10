import type {
  OcctMesh,
  OcctNode,
  OcctTriangulationParams,
} from 'occt-import-js';
import {
  computeBoundsFromPositions,
  computeVertexNormals,
  IDENTITY_MAT4,
  mergeBounds,
  multiplyMat4,
  transformBounds,
} from './matrix';
import {
  decodeStepRawBytes,
  decodeStepStringBody,
  normalizeStepFortranExponentsInPlace,
} from './parse-step-faceted';
import { getOcctInstance, resetOcctInstance } from './parse-step-iges';
import type {
  CadBoundingBox,
  CadMeshPrototype,
  CadModel,
  CadOccurrence,
  CadTreeNode,
  Mat4Tuple,
} from './types';

const STREAM_CHUNK_BYTES = 32 * 1024 * 1024; // 32 MiB streaming chunks (fewer Blob IPC hops)
const TARGET_BATCH_BYTES = 12 * 1024 * 1024; // ~12 MiB per mini-STEP batch (tighter load balancing across 8-10 workers)
const MAX_SINGLE_JOB_BYTES = 8 * 1024 * 1024; // Split multi-solid representations exceeding 8 MiB into parallel sub-jobs
const WAVE_READ_WINDOW_BYTES = 32 * 1024 * 1024; // 32 MiB sequential window for multi-batch streaming merge-scatter
const WAVE_FAST_PREVIEW_MAX_BYTES = 56 * 1024 * 1024; // Wave 0 fast preview cap (~400-800 parts in first seconds)
const WAVE_STEADY_MAX_BYTES = 480 * 1024 * 1024; // Memory-bounded steady-state wave cap (~480 MiB mini-STEP buffers, halved wave sweeps)
const COALESCE_GAP_BYTES = 1024 * 1024; // 1 MiB gap coalescing for one-time Pass 2 placement coordinate reads
const DEFAULT_CAD_RGB: [number, number, number] = [0.76, 0.8, 0.85];

const LEAF_SHAPE_REP_TYPES = new Set([
  'ADVANCED_BREP_SHAPE_REPRESENTATION',
  'MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
  'NON_MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
  'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION',
  'GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION',
  'EDGE_BASED_WIREFRAME_SHAPE_REPRESENTATION',
  'FACETED_BREP_SHAPE_REPRESENTATION',
  'TESSELLATED_SHAPE_REPRESENTATION',
  'CSG_SHAPE_REPRESENTATION',
  'COMPOUND_SHAPE_REPRESENTATION',
]);

const BREP_ITEM_TYPES = new Set([
  'MANIFOLD_SOLID_BREP',
  'BREP_WITH_VOIDS',
  'FACETED_BREP_WITH_VOIDS',
  'SHELL_BASED_SURFACE_MODEL',
  'FACE_BASED_SURFACE_MODEL',
  'FACETED_BREP',
  'GEOMETRIC_SET',
  'GEOMETRIC_CURVE_SET',
  'TESSELLATED_SOLID',
  'TESSELLATED_SHELL',
  'TRIANGULATED_FACE',
  'TRIANGULATED_SURFACE_SET',
  'COMPLEX_TRIANGULATED_FACE',
  'COMPLEX_TRIANGULATED_SURFACE_SET',
]);

export type StepProgressCallback = (label: string, percent?: number) => void;

export interface PartitionedStepParseOptions {
  onProgress?: StepProgressCallback;
  /** Emitted throttled (~every 2.5s) as batches complete so the 3D viewport renders interactively right away. */
  onPartialModel?: (partialModel: CadModel) => void;
}

class StepCsrGraph {
  stmtOff: Float64Array;
  stmtLen: Uint32Array;
  refStart: Uint32Array;
  refCount: Uint32Array;
  refTargets: Uint32Array;
  maxId = 0;
  totalRefs = 0;

  constructor(initialMaxId = 1_048_576, initialRefCap = 2_097_152) {
    this.stmtOff = new Float64Array(initialMaxId);
    this.stmtLen = new Uint32Array(initialMaxId);
    this.refStart = new Uint32Array(initialMaxId);
    this.refCount = new Uint32Array(initialMaxId);
    this.refTargets = new Uint32Array(initialRefCap);
  }

  ensureId(id: number): void {
    if (id < this.stmtOff.length) {
      if (id > this.maxId) this.maxId = id;
      return;
    }
    let nextCap = this.stmtOff.length;
    while (nextCap <= id) {
      nextCap = Math.min(134_217_728, Math.max(id + 1, Math.floor(nextCap * 1.75)));
      if (nextCap <= id) nextCap = id + 1024;
    }
    const nextOff = new Float64Array(nextCap);
    nextOff.set(this.stmtOff);
    this.stmtOff = nextOff;

    const nextLen = new Uint32Array(nextCap);
    nextLen.set(this.stmtLen);
    this.stmtLen = nextLen;

    const nextStart = new Uint32Array(nextCap);
    nextStart.set(this.refStart);
    this.refStart = nextStart;

    const nextCount = new Uint32Array(nextCap);
    nextCount.set(this.refCount);
    this.refCount = nextCount;

    if (id > this.maxId) this.maxId = id;
  }

  pushRef(targetId: number): void {
    if (this.totalRefs >= this.refTargets.length) {
      const nextCap = Math.min(
        268_435_456,
        Math.max(this.totalRefs + 1, Math.floor(this.refTargets.length * 1.75)),
      );
      const next = new Uint32Array(nextCap);
      next.set(this.refTargets);
      this.refTargets = next;
    }
    this.refTargets[this.totalRefs++] = targetId;
  }
}

type ProductRec = { idStr: string; name: string };
type NauoRec = {
  id: number;
  instanceName: string;
  relatingPd: number;
  relatedPd: number;
};
type RrRec = {
  id: number;
  rep1: number;
  rep2: number;
  transformId: number;
  hasTransform: boolean;
};
type IdtRec = { axis1: number; axis2: number };
type Axis3dRec = { pointId: number; zDirId: number; xDirId: number };
type Cto3dRec = {
  xDirId: number;
  yDirId: number;
  originId: number;
  scale: number;
  zDirId: number;
};
type RepRec = {
  id: number;
  entityType: string;
  name: string;
  items: number[];
  contextId: number;
};
type RepMapRec = { originId: number; mappedRepId: number };
type MappedItemRec = { repMapId: number; targetId: number };

type PackedWorkerMesh = {
  name: string;
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  edgePositions: Float32Array;
};

type TessellationJob = {
  jobKey: string;
  repId: number;
  entityType: string;
  items: number[];
  contextId: number;
  closureIds: Uint32Array;
  estimatedBytes: number;
};

const latin1Decoder = new TextDecoder('iso-8859-1');

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0.78;
  return Math.max(0, Math.min(1, n));
}

function formatMb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Extracts top-level comma-separated arguments inside `ENTITY_NAME(arg0, arg1, ...)`. */
function parseEntityTopArgs(bodyAfterParen: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let inQuote = false;
  let start = 0;
  const n = bodyAfterParen.length;

  for (let i = 0; i < n; i++) {
    const c = bodyAfterParen.charCodeAt(i);
    if (inQuote) {
      if (c === 39 /* ' */) {
        if (i + 1 < n && bodyAfterParen.charCodeAt(i + 1) === 39) {
          i++;
        } else {
          inQuote = false;
        }
      }
      continue;
    }
    if (c === 39 /* ' */) {
      inQuote = true;
    } else if (c === 40 /* ( */) {
      depth++;
    } else if (c === 41 /* ) */) {
      if (depth === 0) {
        args.push(bodyAfterParen.slice(start, i).trim());
        return args;
      }
      depth--;
    } else if (c === 44 /* , */ && depth === 0) {
      args.push(bodyAfterParen.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = bodyAfterParen.slice(start).trim();
  if (tail) args.push(tail);
  return args;
}

function parseStepRefArg(arg: string | undefined): number {
  if (!arg) return 0;
  const idx = arg.indexOf('#');
  if (idx === -1) return 0;
  let num = 0;
  for (let i = idx + 1; i < arg.length; i++) {
    const c = arg.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      num = num * 10 + (c - 48);
    } else {
      break;
    }
  }
  return num;
}

function parseStepRefList(arg: string | undefined): number[] {
  if (!arg) return [];
  const out: number[] = [];
  let i = 0;
  const n = arg.length;
  while (i < n) {
    if (arg.charCodeAt(i) === 35 /* # */) {
      i++;
      let num = 0;
      let digits = 0;
      while (i < n) {
        const c = arg.charCodeAt(i);
        if (c >= 48 && c <= 57) {
          num = num * 10 + (c - 48);
          digits++;
          i++;
        } else {
          break;
        }
      }
      if (digits > 0 && num > 0) out.push(num);
    } else {
      i++;
    }
  }
  return out;
}

function parseStepQuotedString(arg: string | undefined): string {
  if (!arg) return '';
  const first = arg.indexOf("'");
  const last = arg.lastIndexOf("'");
  if (first === -1 || last <= first) return '';
  return decodeStepStringBody(arg.slice(first + 1, last))
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

/**
 * Locates the opening `(` of a STEP entity after its keyword (skipping optional spaces,
 * newlines, and comments, e.g. SolidWorks `ENTITY_NAME ( arg0, arg1 ) ;`) and parses its
 * top-level comma-separated arguments.
 */
function decodeEntityArgsFromBuf(
  buf: Uint8Array,
  afterKwPos: number,
  stmtEndExclusive: number,
): string[] {
  let p = afterKwPos;
  while (p < stmtEndExclusive) {
    const b = buf[p];
    if (b <= 32) {
      p++;
      continue;
    }
    if (b === 47 /* / */ && p + 1 < stmtEndExclusive && buf[p + 1] === 42 /* * */) {
      p += 2;
      while (p + 1 < stmtEndExclusive && !(buf[p] === 42 && buf[p + 1] === 47)) {
        p++;
      }
      p += 2;
      continue;
    }
    break;
  }
  if (p >= stmtEndExclusive || buf[p] !== 40 /* ( */) {
    return [];
  }
  return parseEntityTopArgs(
    decodeStepRawBytes(buf.subarray(p + 1, stmtEndExclusive - 1)),
  );
}

function parseStepFloat(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  const normalized =
    trimmed.includes('D') || trimmed.includes('d')
      ? trimmed.replace(/[dD]([+-]?\d+)/, 'E$1')
      : trimmed;
  return Number.parseFloat(normalized);
}

function isIdentCharCode(c: number): boolean {
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 /* _ */
  );
}

/**
 * Finds a member entity inside a STEP complex instance `( MEMBER_A (...) MEMBER_B (...) )`
 * at exact identifier boundaries (tolerating arbitrary whitespace before `(` as emitted by
 * SolidWorks `SwSTEP 2.0`) and returns its parsed top-level arguments.
 */
function findComplexMemberArgs(
  stmtText: string,
  memberName: string,
): string[] | null {
  const n = stmtText.length;
  const mLen = memberName.length;
  let inQuote = false;
  let inComment = false;

  for (let i = 0; i <= n - mLen; i++) {
    const c = stmtText.charCodeAt(i);
    if (inComment) {
      if (c === 42 /* * */ && i + 1 < n && stmtText.charCodeAt(i + 1) === 47 /* / */) {
        inComment = false;
        i++;
      }
      continue;
    }
    if (inQuote) {
      if (c === 39 /* ' */) {
        if (i + 1 < n && stmtText.charCodeAt(i + 1) === 39) i++;
        else inQuote = false;
      }
      continue;
    }
    if (c === 47 /* / */ && i + 1 < n && stmtText.charCodeAt(i + 1) === 42 /* * */) {
      inComment = true;
      i++;
      continue;
    }
    if (c === 39 /* ' */) {
      inQuote = true;
      continue;
    }

    if (c !== memberName.charCodeAt(0)) continue;
    if (i > 0 && isIdentCharCode(stmtText.charCodeAt(i - 1))) continue;
    const afterName = i + mLen;
    if (afterName < n && isIdentCharCode(stmtText.charCodeAt(afterName))) continue;
    if (!stmtText.startsWith(memberName, i)) continue;

    let p = afterName;
    while (p < n) {
      const pc = stmtText.charCodeAt(p);
      if (pc <= 32) {
        p++;
        continue;
      }
      if (pc === 47 && p + 1 < n && stmtText.charCodeAt(p + 1) === 42) {
        p += 2;
        while (
          p + 1 < n &&
          !(stmtText.charCodeAt(p) === 42 && stmtText.charCodeAt(p + 1) === 47)
        ) {
          p++;
        }
        p += 2;
        continue;
      }
      break;
    }
    if (p < n && stmtText.charCodeAt(p) === 40 /* ( */) {
      return parseEntityTopArgs(stmtText.slice(p + 1));
    }
  }
  return null;
}

function parseTripleNumbers(stmtText: string): [number, number, number] | null {
  const n = stmtText.length;
  let inQuote = false;
  let inComment = false;
  let firstParen = -1;
  let innerParen = -1;
  let closeParen = -1;

  for (let i = 0; i < n; i++) {
    const c = stmtText.charCodeAt(i);
    if (inComment) {
      if (c === 42 && i + 1 < n && stmtText.charCodeAt(i + 1) === 47) {
        inComment = false;
        i++;
      }
      continue;
    }
    if (inQuote) {
      if (c === 39) {
        if (i + 1 < n && stmtText.charCodeAt(i + 1) === 39) i++;
        else inQuote = false;
      }
      continue;
    }
    if (c === 47 && i + 1 < n && stmtText.charCodeAt(i + 1) === 42) {
      inComment = true;
      i++;
      continue;
    }
    if (c === 39) {
      inQuote = true;
      continue;
    }
    if (c === 40 /* ( */) {
      if (firstParen === -1) {
        firstParen = i;
      } else if (innerParen === -1) {
        innerParen = i;
      }
    } else if (c === 41 /* ) */ && innerParen !== -1) {
      closeParen = i;
      break;
    }
  }

  if (innerParen === -1 || closeParen === -1) return null;
  const parts = stmtText.slice(innerParen + 1, closeParen).split(',');
  if (parts.length < 3) return null;
  const x = parseStepFloat(parts[0]);
  const y = parseStepFloat(parts[1]);
  const z = parseStepFloat(parts[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return null;
  }
  return [x, y, z];
}

function buildSanitizedMiniStepHeader(rawHeaderSection: string): string {
  const schemaMatch = rawHeaderSection.match(
    /FILE_SCHEMA\s*\(\s*\(\s*'([A-Za-z0-9_]+(?:\s*\{[^']*\})?)'/i,
  );
  const schemaName = schemaMatch?.[1]?.trim() || 'AUTOMOTIVE_DESIGN';
  return (
    'ISO-10303-21;\n' +
    'HEADER;\n' +
    "FILE_DESCRIPTION(('ACCSYS STEP Slice'),'2;1');\n" +
    "FILE_NAME('slice.stp','2026-01-01',(''),(''),'ACCSYS','','');\n" +
    `FILE_SCHEMA(('${schemaName}'));\n` +
    'ENDSEC;\n' +
    'DATA;\n'
  );
}

function normalizeVec3(
  v: [number, number, number],
  fallback: [number, number, number],
): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-12) return fallback;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function crossVec3(
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dotVec3(
  a: [number, number, number],
  b: [number, number, number],
): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Inverts a general 4x4 affine transformation matrix (column-major). */
function invertAffineMat4(m: Mat4Tuple): Mat4Tuple {
  const a00 = m[0], a01 = m[4], a02 = m[8],  tx = m[12];
  const a10 = m[1], a11 = m[5], a12 = m[9],  ty = m[13];
  const a20 = m[2], a21 = m[6], a22 = m[10], tz = m[14];

  const c00 = a11 * a22 - a12 * a21;
  const c01 = a02 * a21 - a01 * a22;
  const c02 = a01 * a12 - a02 * a11;

  const c10 = a12 * a20 - a10 * a22;
  const c11 = a00 * a22 - a02 * a20;
  const c12 = a02 * a10 - a00 * a12;

  const c20 = a10 * a21 - a11 * a20;
  const c21 = a01 * a20 - a00 * a21;
  const c22 = a00 * a11 - a01 * a10;

  const det = a00 * c00 + a10 * c01 + a20 * c02;
  if (Math.abs(det) < 1e-14) {
    return [...IDENTITY_MAT4] as Mat4Tuple;
  }
  const invDet = 1 / det;

  const r00 = c00 * invDet, r01 = c01 * invDet, r02 = c02 * invDet;
  const r10 = c10 * invDet, r11 = c11 * invDet, r12 = c12 * invDet;
  const r20 = c20 * invDet, r21 = c21 * invDet, r22 = c22 * invDet;

  const itx = -(r00 * tx + r01 * ty + r02 * tz);
  const ity = -(r10 * tx + r11 * ty + r12 * tz);
  const itz = -(r20 * tx + r21 * ty + r22 * tz);

  return [
    r00, r10, r20, 0,
    r01, r11, r21, 0,
    r02, r12, r22, 0,
    itx, ity, itz, 1,
  ];
}

function parseSiLengthScaleToMm(uUpper: string): number | null {
  if (!uUpper.includes('.METRE.')) return null;
  if (uUpper.includes('.MILLI.')) return 1;
  if (uUpper.includes('.CENTI.')) return 10;
  if (uUpper.includes('.DECI.')) return 100;
  if (uUpper.includes('.MICRO.')) return 0.001;
  if (uUpper.includes('.NANO.')) return 1e-6;
  if (uUpper.includes('.KILO.')) return 1_000_000;
  return 1000;
}

function resolveUnitEntityScaleToMm(
  unitId: number,
  graph: StepCsrGraph,
  unitStmtById: Map<number, string>,
  depth = 0,
): number | null {
  if (depth > 4 || unitId <= 0 || unitId > graph.maxId) return null;
  const raw = unitStmtById.get(unitId);
  if (!raw) return null;
  const uUpper = raw.toUpperCase();

  // Reject non-length units (e.g. PLANE_ANGLE_UNIT / SOLID_ANGLE_UNIT) unless LENGTH is explicitly involved
  if (
    (uUpper.includes('PLANE_ANGLE_UNIT') ||
      uUpper.includes('SOLID_ANGLE_UNIT')) &&
    !uUpper.includes('LENGTH')
  ) {
    return null;
  }

  // 1) LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4), #base_unit)
  if (uUpper.includes('LENGTH_MEASURE')) {
    const numMatch = uUpper.match(
      /LENGTH_MEASURE\s*\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[ED][+-]?\d+)?)\s*\)/,
    );
    const factor = numMatch ? parseStepFloat(numMatch[1]) : Number.NaN;
    let baseScale = 1;
    const rs = graph.refStart[unitId];
    const rc = graph.refCount[unitId];
    for (let j = 0; j < rc; j++) {
      const sub = resolveUnitEntityScaleToMm(
        graph.refTargets[rs + j],
        graph,
        unitStmtById,
        depth + 1,
      );
      if (sub !== null && sub > 0) {
        baseScale = sub;
        break;
      }
    }
    if (Number.isFinite(factor) && factor > 0) {
      return factor * baseScale;
    }
  }

  // 2) CONVERSION_BASED_UNIT('INCH', #measure_with_unit)
  if (uUpper.includes('CONVERSION_BASED_UNIT')) {
    const rs = graph.refStart[unitId];
    const rc = graph.refCount[unitId];
    for (let j = 0; j < rc; j++) {
      const sub = resolveUnitEntityScaleToMm(
        graph.refTargets[rs + j],
        graph,
        unitStmtById,
        depth + 1,
      );
      if (sub !== null && sub > 0) return sub;
    }
    if (/INCH|'IN'/.test(uUpper)) return 25.4;
    if (/FOOT|FEET|'FT'/.test(uUpper)) return 304.8;
    if (/YARD/.test(uUpper)) return 914.4;
    if (/MILE/.test(uUpper)) return 1_609_344;
    if (/MICRON|MICROMET/.test(uUpper)) return 0.001;
    if (/CENTIMET/.test(uUpper)) return 10;
    if (/MILLIMET/.test(uUpper)) return 1;
    if (/METRE|METER/.test(uUpper)) return 1000;
  }

  // 3) SI_UNIT(.MILLI., .METRE.)
  return parseSiLengthScaleToMm(uUpper);
}

function detectContextScaleToMm(
  contextId: number,
  graph: StepCsrGraph,
  unitStmtById: Map<number, string>,
): number {
  if (contextId <= 0 || contextId > graph.maxId) return 1;
  const start = graph.refStart[contextId];
  const count = graph.refCount[contextId];
  for (let i = 0; i < count; i++) {
    const refId = graph.refTargets[start + i];
    const scale = resolveUnitEntityScaleToMm(refId, graph, unitStmtById, 0);
    if (scale !== null && scale > 0) {
      return scale;
    }
  }
  return 1;
}

/** Packs an in-process `OcctMesh` into the same compact typed-array structure produced by `occt-step-worker.js`. */
function packOcctMeshInProcess(
  mesh: OcctMesh,
  skipEdges = false,
): PackedWorkerMesh | null {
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
    indices = Uint32Array.from(
      srcIdx.length === triCount * 3 ? srcIdx : srcIdx.slice(0, triCount * 3),
    );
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
    const triR = new Float32Array(triCount).fill(defaultRgb[0]);
    const triG = new Float32Array(triCount).fill(defaultRgb[1]);
    const triB = new Float32Array(triCount).fill(defaultRgb[2]);
    for (const face of brepFaces) {
      if (!face.color) continue;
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

    const outPos: number[] = [];
    const outNorm: number[] = [];
    const outCol: number[] = [];
    indices = new Uint32Array(triCount * 3);
    const splitMap = new Map<number, number>();

    for (let t = 0; t < triCount; t++) {
      const r = triR[t];
      const g = triG[t];
      const b = triB[t];
      const cKey =
        ((Math.round(r * 255) << 16) |
          (Math.round(g * 255) << 8) |
          Math.round(b * 255)) >>>
        0;
      for (let c = 0; c < 3; c++) {
        const sv = srcIdx[t * 3 + c];
        const mapKey = sv * 16_777_216 + cKey;
        let nv = splitMap.get(mapKey);
        if (nv === undefined) {
          nv = outPos.length / 3;
          splitMap.set(mapKey, nv);
          outPos.push(srcPos[sv * 3], srcPos[sv * 3 + 1], srcPos[sv * 3 + 2]);
          if (hasValidNormals) {
            outNorm.push(
              srcNorm![sv * 3],
              srcNorm![sv * 3 + 1],
              srcNorm![sv * 3 + 2],
            );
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

  let edgePositions: Float32Array;
  if (!skipEdges && triCount <= 120_000 && brepFaces.length > 0) {
    const outEdges: number[] = [];
    for (const face of brepFaces) {
      const first = Math.max(0, face.first);
      const last = Math.min(triCount - 1, face.last);
      if (last < first) continue;
      const edgeCounts = new Map<number, number>();
      for (let t = first; t <= last; t++) {
        const i0 = srcIdx[t * 3];
        const i1 = srcIdx[t * 3 + 1];
        const i2 = srcIdx[t * 3 + 2];
        const a0 = i0 < i1 ? i0 * srcVertexCount + i1 : i1 * srcVertexCount + i0;
        const a1 = i1 < i2 ? i1 * srcVertexCount + i2 : i2 * srcVertexCount + i1;
        const a2 = i2 < i0 ? i2 * srcVertexCount + i0 : i0 * srcVertexCount + i2;
        edgeCounts.set(a0, (edgeCounts.get(a0) ?? 0) + 1);
        edgeCounts.set(a1, (edgeCounts.get(a1) ?? 0) + 1);
        edgeCounts.set(a2, (edgeCounts.get(a2) ?? 0) + 1);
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

  return {
    name: mesh.name?.trim() || '',
    positions,
    normals,
    colors,
    indices,
    edgePositions,
  };
}

function collectNodeMeshes(node: OcctNode, out: number[]): void {
  for (const m of node.meshes ?? []) out.push(m);
  for (const child of node.children ?? []) collectNodeMeshes(child, out);
}

function mapOcctRepNodes(node: OcctNode, byKey: Map<string, number[]>): void {
  const name = (node.name ?? '').trim();
  if (name.startsWith('__REP_') && name.endsWith('__')) {
    const key = name.slice(6, -2);
    const list = byKey.get(key) ?? [];
    collectNodeMeshes(node, list);
    byKey.set(key, list);
    return;
  }
  for (const child of node.children ?? []) {
    mapOcctRepNodes(child, byKey);
  }
}

/** Merges 1 or more packed meshes belonging to a representation into a single GPU-instancing `CadMeshPrototype`. */
function mergePackedMeshesToPrototype(
  protoId: string,
  name: string,
  meshes: PackedWorkerMesh[],
): CadMeshPrototype | null {
  if (meshes.length === 0) return null;

  if (meshes.length === 1) {
    const m = meshes[0];
    const vertexCount = Math.floor(m.positions.length / 3);
    const triangleCount = Math.floor(m.indices.length / 3);
    if (vertexCount === 0 || triangleCount === 0) return null;
    return {
      id: protoId,
      name: name || m.name || protoId,
      positions: m.positions,
      normals: m.normals,
      colors: m.colors,
      indices: m.indices,
      edgeSegments: m.edgePositions,
      triangleCount,
      vertexCount,
      localBounds: computeBoundsFromPositions(m.positions),
    };
  }

  let totalPosLen = 0;
  let totalIdxLen = 0;
  let totalEdgeLen = 0;
  for (const m of meshes) {
    totalPosLen += m.positions.length;
    totalIdxLen += m.indices.length;
    totalEdgeLen += m.edgePositions.length;
  }
  if (totalPosLen < 9 || totalIdxLen < 3) return null;

  const positions = new Float32Array(totalPosLen);
  const normals = new Float32Array(totalPosLen);
  const colors = new Float32Array(totalPosLen);
  const indices = new Uint32Array(totalIdxLen);
  const edgeSegments = new Float32Array(totalEdgeLen);

  let posOff = 0;
  let idxOff = 0;
  let edgeOff = 0;
  let vertexBase = 0;

  for (const m of meshes) {
    positions.set(m.positions, posOff);
    normals.set(m.normals, posOff);
    colors.set(m.colors, posOff);
    posOff += m.positions.length;

    for (let i = 0; i < m.indices.length; i++) {
      indices[idxOff + i] = m.indices[i] + vertexBase;
    }
    idxOff += m.indices.length;
    vertexBase += Math.floor(m.positions.length / 3);

    if (m.edgePositions.length > 0) {
      edgeSegments.set(m.edgePositions, edgeOff);
      edgeOff += m.edgePositions.length;
    }
  }

  return {
    id: protoId,
    name,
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

/** Browser Web Worker client with automatic crash recovery for a single worker slot. */
class BrowserOcctWorkerSlot {
  private worker: Worker | null = null;
  private reqSeq = 1;

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker('/occt-step-worker.js?v=fast3');
    }
    return this.worker;
  }

  reset(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  /** Pre-compiles OpenCASCADE WASM in background during Pass 1 file indexing; resolves `false` if unavailable. */
  warmup(): Promise<boolean> {
    return new Promise((resolve) => {
      let w: Worker;
      try {
        w = this.ensureWorker();
      } catch {
        this.reset();
        resolve(false);
        return;
      }

      const id = this.reqSeq++;
      const cleanup = () => {
        w.removeEventListener('message', onMsg);
        w.removeEventListener('error', onErr);
      };
      const onMsg = (ev: MessageEvent) => {
        const data = ev.data as { id?: number; ok?: boolean } | undefined;
        if (!data || data.id !== id) return;
        cleanup();
        if (!data.ok) {
          this.reset();
          resolve(false);
          return;
        }
        resolve(true);
      };
      const onErr = () => {
        cleanup();
        this.reset();
        resolve(false);
      };

      w.addEventListener('message', onMsg);
      w.addEventListener('error', onErr);
      try {
        w.postMessage({ id, warmup: true });
      } catch {
        cleanup();
        this.reset();
        resolve(false);
      }
    });
  }

  runBatch(
    bytes: Uint8Array,
    jobKeys: string[],
    params: OcctTriangulationParams,
    skipEdges = false,
  ): Promise<Map<string, PackedWorkerMesh[]>> {
    return new Promise((resolve, reject) => {
      let w: Worker;
      try {
        w = this.ensureWorker();
      } catch (err) {
        reject(err);
        return;
      }

      const id = this.reqSeq++;
      const cleanup = () => {
        w.removeEventListener('message', onMsg);
        w.removeEventListener('error', onErr);
      };

      const onMsg = (ev: MessageEvent) => {
        const data = ev.data as
          | {
              id: number;
              ok: true;
              jobs: Array<{ jobKey: string; meshes: PackedWorkerMesh[] }>;
            }
          | { id: number; ok: false; error: string };
        if (!data || data.id !== id) return;
        cleanup();
        if (!data.ok) {
          this.reset();
          reject(new Error(data.error || 'OCCT worker batch failed'));
          return;
        }
        const out = new Map<string, PackedWorkerMesh[]>();
        for (const j of data.jobs) {
          out.set(j.jobKey, j.meshes);
        }
        resolve(out);
      };

      const onErr = (ev: ErrorEvent) => {
        cleanup();
        this.reset();
        reject(new Error(ev.message || 'OCCT Web Worker initialization/runtime error'));
      };

      w.addEventListener('message', onMsg);
      w.addEventListener('error', onErr);

      const copy =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes
          : bytes.slice();
      w.postMessage(
        { id, bytes: copy, jobKeys, params, skipEdges },
        [copy.buffer],
      );
    });
  }
}

async function runBatchInProcess(
  bytes: Uint8Array,
  jobKeys: string[],
  params: OcctTriangulationParams,
  skipEdges = false,
): Promise<Map<string, PackedWorkerMesh[]>> {
  try {
    const occt = await getOcctInstance();
    const res = occt.ReadStepFile(bytes, params);
    if (!res?.success) {
      throw new Error('OpenCASCADE ReadStepFile returned unsuccessful');
    }
    const byKey = new Map<string, number[]>();
    if (res.root) {
      mapOcctRepNodes(res.root, byKey);
    }
    if (byKey.size === 0 && jobKeys.length === 1 && res.meshes.length > 0) {
      byKey.set(
        jobKeys[0],
        res.meshes.map((_, idx) => idx),
      );
    }

    const out = new Map<string, PackedWorkerMesh[]>();
    for (const [key, idxs] of byKey.entries()) {
      const packedList: PackedWorkerMesh[] = [];
      const seen = new Set<number>();
      for (const mIdx of idxs) {
        if (seen.has(mIdx)) continue;
        seen.add(mIdx);
        const mesh = res.meshes[mIdx];
        if (!mesh) continue;
        const packed = packOcctMeshInProcess(mesh, skipEdges);
        if (packed) packedList.push(packed);
      }
      out.set(key, packedList);
    }
    return out;
  } catch (err) {
    resetOcctInstance();
    throw err;
  }
}

/**
 * Partitioned Streaming B-Rep / NURBS STEP Assembly Parser (`Blob.slice()` + CSR Dependency Closure + Multi-Worker OCCT WASM).
 *
 * Designed specifically for large exact NURBS STEP AP203 / AP214 / AP242 assemblies (64 MB up to 5 GB, e.g. 600+ MB CATIA V5
 * full-vehicle assemblies with millions of `CARTESIAN_POINT` / `B_SPLINE_SURFACE` / `ADVANCED_FACE` entities) that exceed
 * a single 32-bit OpenCASCADE WebAssembly 2 GiB heap when read monolithically.
 */
export async function parsePartitionedStepBlob(
  file: Blob,
  fileName: string,
  onProgressOrOptions?: StepProgressCallback | PartitionedStepParseOptions,
): Promise<CadModel> {
  const onProgress =
    typeof onProgressOrOptions === 'function'
      ? onProgressOrOptions
      : onProgressOrOptions?.onProgress;
  const onPartialModel =
    typeof onProgressOrOptions === 'object' && onProgressOrOptions !== null
      ? onProgressOrOptions.onPartialModel
      : undefined;

  const startedAt = performance.now();
  const totalBytes = file.size;

  // Pre-warm Web Worker pool in parallel while Pass 1 indexes the file on the main thread
  const canUseBrowserWorkers =
    typeof window !== 'undefined' && typeof Worker !== 'undefined';
  const hwThreads =
    typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 4;
  const maxWorkerCap = totalBytes > 1200 * 1024 * 1024 ? 8 : 10;
  const targetPoolSize =
    canUseBrowserWorkers && totalBytes >= 2 * 1024 * 1024
      ? Math.max(1, Math.min(maxWorkerCap, Math.max(2, hwThreads - 1)))
      : canUseBrowserWorkers
        ? Math.min(2, Math.max(1, hwThreads - 1))
        : 0;
  const prewarmedSlots = Array.from(
    { length: targetPoolSize },
    () => new BrowserOcctWorkerSlot(),
  );
  const prewarmPromise: Promise<boolean[]> =
    prewarmedSlots.length > 0
      ? Promise.all(prewarmedSlots.map((s) => s.warmup()))
      : Promise.resolve([]);

  try {
  const graph = new StepCsrGraph(
    Math.min(33_554_432, Math.max(65_536, Math.ceil(totalBytes / 60))),
    Math.min(100_663_296, Math.max(131_072, Math.ceil(totalBytes / 24))),
  );

  // Assembly, placement, unit & styling tables captured during Pass 1 streaming scan
  const products = new Map<number, ProductRec>();
  const pdfToProduct = new Map<number, number>();
  const pdToPdf = new Map<number, number>();
  const pdsToDef = new Map<number, number>(); // #pds / #property_def -> #pd OR #nauo
  const shapeAspectToShape = new Map<number, number>(); // #shape_aspect -> #pds
  const sdrList: Array<{ pdsId: number; repId: number }> = [];
  const nauos: NauoRec[] = [];
  const nauoById = new Map<number, NauoRec>();
  const cdsrList: Array<{ rrId: number; pdsId: number }> = [];
  const rrs = new Map<number, RrRec>();
  const idts = new Map<number, IdtRec>();
  const axis3ds = new Map<number, Axis3dRec>();
  const cto3ds = new Map<number, Cto3dRec>();
  const repMaps = new Map<number, RepMapRec>();
  const mappedItems = new Map<number, MappedItemRec>();
  const reps = new Map<number, RepRec>();
  const candidateBrepItems = new Set<number>();
  const styledTargetAssignments = new Map<number, number[]>(); // geometryTargetId -> PRESENTATION_STYLE_ASSIGNMENT ref IDs
  const unitStmtById = new Map<number, string>();
  const neededPointIds = new Set<number>();
  const neededDirIds = new Set<number>();
  let firstGlobalContextId = 0;

  let headerText = '';
  let inDataSection = false;
  let carry = new Uint8Array(0);
  let carryBaseOffset = 0;

  // ============================================================================
  // PASS 1: Pipelined 32 MiB Streaming CSR Statement & Assembly Graph Indexer
  // ============================================================================
  let nextSlicePromise: Promise<ArrayBuffer> | null =
    totalBytes > 0
      ? file.slice(0, Math.min(totalBytes, STREAM_CHUNK_BYTES)).arrayBuffer()
      : null;

  for (let offset = 0; offset < totalBytes; offset += STREAM_CHUNK_BYTES) {
    const end = Math.min(totalBytes, offset + STREAM_CHUNK_BYTES);
    const nextOffset = offset + STREAM_CHUNK_BYTES;
    const prefetchNext =
      nextOffset < totalBytes
        ? file
            .slice(
              nextOffset,
              Math.min(totalBytes, nextOffset + STREAM_CHUNK_BYTES),
            )
            .arrayBuffer()
        : null;
    const sliceBytes = new Uint8Array(
      await (nextSlicePromise ?? file.slice(offset, end).arrayBuffer()),
    );
    nextSlicePromise = prefetchNext;

    let buf: Uint8Array;
    let bufBaseOffset: number;
    if (carry.byteLength > 0) {
      buf = new Uint8Array(carry.byteLength + sliceBytes.byteLength);
      buf.set(carry, 0);
      buf.set(sliceBytes, carry.byteLength);
      bufBaseOffset = carryBaseOffset;
    } else {
      buf = sliceBytes;
      bufBaseOffset = offset;
    }

    const len = buf.byteLength;
    let stmtStart = 0;
    let inQuote = false;
    let inComment = false;

    for (let i = 0; i < len; i++) {
      const b = buf[i];
      if (inComment) {
        if (b === 42 /* * */ && i + 1 < len && buf[i + 1] === 47 /* / */) {
          inComment = false;
          i++;
        }
        continue;
      }
      if (inQuote) {
        if (b === 39 /* ' */) {
          if (i + 1 < len && buf[i + 1] === 39) {
            i++;
          } else {
            inQuote = false;
          }
        }
        continue;
      }
      if (b === 47 /* / */ && i + 1 < len && buf[i + 1] === 42 /* * */) {
        inComment = true;
        i++;
        continue;
      }
      if (b === 39 /* ' */) {
        inQuote = true;
        continue;
      }
      if (b !== 59 /* ; */) {
        continue;
      }

      // Complete STEP statement [stmtStart .. i] inclusive of ';'
      let s = stmtStart;
      while (
        s <= i &&
        (buf[s] <= 32 ||
          buf[s] === 0xef ||
          buf[s] === 0xbb ||
          buf[s] === 0xbf)
      ) {
        s++;
      }
      const e = i + 1;
      stmtStart = e;
      if (s >= e || buf[s] === 59 /* empty statement ';;' */) continue;

      if (!inDataSection) {
        const token = latin1Decoder
          .decode(buf.subarray(s, Math.min(e, s + 256)))
          .trim();
        if (/^DATA(?:\s*\([\s\S]*\))?\s*;$/i.test(token)) {
          if (!headerText) {
            const rawHeader = latin1Decoder.decode(
              buf.subarray(0, Math.min(len, e)),
            );
            headerText = buildSanitizedMiniStepHeader(rawHeader);
          }
          inDataSection = true;
        }
        continue;
      }

      if (buf[s] !== 35 /* # */) {
        const kw = latin1Decoder.decode(buf.subarray(s, Math.min(e, s + 16))).trim();
        if (/^ENDSEC\s*;$/i.test(kw)) {
          inDataSection = false;
        }
        continue;
      }

      // Parse `#<id> = ... ;`
      let p = s + 1;
      let id = 0;
      while (p < e) {
        const c = buf[p];
        if (c >= 48 && c <= 57) {
          id = id * 10 + (c - 48);
          p++;
        } else {
          break;
        }
      }
      if (id <= 0) continue;
      while (p < e && (buf[p] <= 32 || buf[p] === 61 /* = */)) p++;
      if (p >= e) continue;

      graph.ensureId(id);
      graph.stmtOff[id] = bufBaseOffset + s;
      graph.stmtLen[id] = e - s;

      // Extract leading entity keyword (or '(' for complex entity instances)
      const isComplex = buf[p] === 40 /* ( */;
      let kwStart = p;
      if (isComplex) {
        kwStart++;
        while (kwStart < e && buf[kwStart] <= 32) kwStart++;
      }
      let kwEnd = kwStart;
      while (kwEnd < e) {
        const c = buf[kwEnd];
        if (
          (c >= 65 && c <= 90) ||
          (c >= 97 && c <= 122) ||
          (c >= 48 && c <= 57) ||
          c === 95 /* _ */
        ) {
          kwEnd++;
        } else {
          break;
        }
      }

      // Scan outgoing `#ref` edges outside single quotes & comments
      const refStartIdx = graph.totalRefs;
      let rq = false;
      let rc = false;
      for (let k = p; k < e; k++) {
        const cb = buf[k];
        if (rc) {
          if (cb === 42 && k + 1 < e && buf[k + 1] === 47) {
            rc = false;
            k++;
          }
          continue;
        }
        if (rq) {
          if (cb === 39) {
            if (k + 1 < e && buf[k + 1] === 39) k++;
            else rq = false;
          }
          continue;
        }
        if (cb === 47 && k + 1 < e && buf[k + 1] === 42) {
          rc = true;
          k++;
          continue;
        }
        if (cb === 39) {
          rq = true;
          continue;
        }
        if (cb === 35 /* # */) {
          let rNum = 0;
          let rDigits = 0;
          let rk = k + 1;
          while (rk < e) {
            const d = buf[rk];
            if (d >= 48 && d <= 57) {
              rNum = rNum * 10 + (d - 48);
              rDigits++;
              rk++;
            } else {
              break;
            }
          }
          if (rDigits > 0 && rNum > 0) {
            graph.pushRef(rNum);
          }
          k = rk - 1;
        }
      }
      graph.refStart[id] = refStartIdx;
      graph.refCount[id] = graph.totalRefs - refStartIdx;

      // Tight byte-level (firstChar, kwLen) prefilter: skips 99.5% of bulk geometry entities
      // (4.6M CARTESIAN_POINT, 800k ORIENTED_EDGE, 450k EDGE_CURVE, 350k B_SPLINE_*, 140k ADVANCED_FACE, 250k LINE)
      // without invoking TextDecoder.decode!
      const rawFirst = buf[kwStart];
      const firstChar =
        rawFirst >= 97 && rawFirst <= 122 ? rawFirst - 32 : rawFirst;
      const kwLen = kwEnd - kwStart;
      if (!isComplex && kwLen < 7) continue;

      let mayMatchMetadata = isComplex;
      if (!mayMatchMetadata) {
        switch (firstChar) {
          case 80 /* P */:
            mayMatchMetadata =
              kwLen === 7 ||
              kwLen === 18 ||
              kwLen === 19 ||
              kwLen === 24 ||
              kwLen === 28 ||
              kwLen === 50;
            break;
          case 83 /* S */:
            mayMatchMetadata =
              kwLen === 7 ||
              kwLen === 11 ||
              kwLen === 12 ||
              kwLen === 20 ||
              kwLen === 25 ||
              kwLen === 31 ||
              kwLen === 33;
            break;
          case 78 /* N */:
            mayMatchMetadata = kwLen === 30 || kwLen === 41;
            break;
          case 67 /* C */:
            mayMatchMetadata =
              kwLen === 21 ||
              kwLen === 24 ||
              kwLen === 25 ||
              kwLen === 29 ||
              kwLen === 32 ||
              kwLen === 36 ||
              kwLen === 38;
            break;
          case 82 /* R */:
            mayMatchMetadata = kwLen === 18 || kwLen === 27 || kwLen === 47;
            break;
          case 73 /* I */:
            mayMatchMetadata = kwLen === 27;
            break;
          case 65 /* A */:
            mayMatchMetadata = kwLen === 18 || kwLen === 34;
            break;
          case 77 /* M */:
            mayMatchMetadata = kwLen === 11 || kwLen === 19 || kwLen === 37;
            break;
          case 71 /* G */:
            mayMatchMetadata =
              kwLen === 13 ||
              kwLen === 19 ||
              kwLen === 32 ||
              kwLen === 50 ||
              kwLen === 52;
            break;
          case 69 /* E */:
            mayMatchMetadata = kwLen === 41;
            break;
          case 70 /* F */:
            mayMatchMetadata =
              (kwLen === 12 &&
                (buf[kwStart + 4] & ~32) === 84 /* T in FACETED_BREP */) ||
              kwLen === 23 ||
              kwLen === 24 ||
              kwLen === 33;
            break;
          case 84 /* T */:
            mayMatchMetadata = kwLen === 17 || kwLen === 24 || kwLen === 32;
            break;
          case 79 /* O */:
            mayMatchMetadata = kwLen === 23;
            break;
          case 66 /* B */:
            mayMatchMetadata =
              kwLen === 15 &&
              (buf[kwStart + 1] & ~32) === 82 /* R in BREP_WITH_VOIDS */;
            break;
          case 76 /* L */:
            mayMatchMetadata = kwLen === 11 || kwLen === 24;
            break;
          default:
            mayMatchMetadata = false;
        }
      }

      if (mayMatchMetadata) {
        const kw = latin1Decoder.decode(buf.subarray(kwStart, kwEnd)).toUpperCase();
        if (isComplex) {
          const stmtText = decodeStepRawBytes(buf.subarray(p, e - 1));
          const stmtUpper = stmtText.toUpperCase();
          if (
            firstGlobalContextId === 0 &&
            stmtUpper.includes('GEOMETRIC_REPRESENTATION_CONTEXT')
          ) {
            firstGlobalContextId = id;
          }
          if (stmtUpper.includes('REPRESENTATION_RELATIONSHIP')) {
            const rrArgs = findComplexMemberArgs(
              stmtUpper,
              'REPRESENTATION_RELATIONSHIP',
            );
            if (rrArgs) {
              const rep1 = parseStepRefArg(rrArgs[2]);
              const rep2 = parseStepRefArg(rrArgs[3]);
              let transformId = 0;
              let hasTransform = false;
              const trArgs = findComplexMemberArgs(
                stmtUpper,
                'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION',
              );
              if (trArgs) {
                transformId = parseStepRefArg(trArgs[0]);
                hasTransform = transformId > 0;
              }
              if (rep1 > 0 && rep2 > 0) {
                rrs.set(id, { id, rep1, rep2, transformId, hasTransform });
              }
            }
          }
          if (
            stmtUpper.includes('LENGTH_UNIT') ||
            stmtUpper.includes('CONVERSION_BASED_UNIT') ||
            stmtUpper.includes('SI_UNIT')
          ) {
            unitStmtById.set(id, stmtUpper);
          }
          if (
            stmtUpper.includes('MANIFOLD_SOLID_BREP') ||
            stmtUpper.includes('BREP_WITH_VOIDS') ||
            stmtUpper.includes('SHELL_BASED_SURFACE_MODEL') ||
            stmtUpper.includes('FACETED_BREP')
          ) {
            candidateBrepItems.add(id);
          }
          if (
            stmtUpper.includes('SHAPE_REPRESENTATION') &&
            !stmtUpper.includes('REPRESENTATION_RELATIONSHIP')
          ) {
            let matchedType = 'SHAPE_REPRESENTATION';
            let srArgs = findComplexMemberArgs(stmtText, 'SHAPE_REPRESENTATION') ??
              findComplexMemberArgs(stmtUpper, 'SHAPE_REPRESENTATION');
            if (!srArgs) {
              for (const leafType of LEAF_SHAPE_REP_TYPES) {
                if (stmtUpper.includes(leafType)) {
                  srArgs =
                    findComplexMemberArgs(stmtText, leafType) ??
                    findComplexMemberArgs(stmtUpper, leafType);
                  if (srArgs) {
                    matchedType = leafType;
                    break;
                  }
                }
              }
            } else {
              for (const leafType of LEAF_SHAPE_REP_TYPES) {
                if (
                  stmtUpper.includes(leafType) &&
                  findComplexMemberArgs(stmtUpper, leafType)
                ) {
                  matchedType = leafType;
                  break;
                }
              }
            }
            if (srArgs) {
              reps.set(id, {
                id,
                entityType: matchedType,
                name: parseStepQuotedString(srArgs[0]),
                items: parseStepRefList(srArgs[1]),
                contextId: parseStepRefArg(srArgs[2]),
              });
            }
          }
          continue;
        }

        if (kw === 'PRODUCT') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          products.set(id, {
            idStr: parseStepQuotedString(args[0]),
            name: parseStepQuotedString(args[1]),
          });
        } else if (
          kw === 'PRODUCT_DEFINITION_FORMATION' ||
          kw === 'PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE'
        ) {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const prodId = parseStepRefArg(args[2]);
          if (prodId > 0) pdfToProduct.set(id, prodId);
        } else if (kw === 'PRODUCT_DEFINITION') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const pdfId = parseStepRefArg(args[2]);
          if (pdfId > 0) pdToPdf.set(id, pdfId);
        } else if (
          kw === 'PRODUCT_DEFINITION_SHAPE' ||
          kw === 'PROPERTY_DEFINITION'
        ) {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const defId = parseStepRefArg(args[2]);
          if (defId > 0) pdsToDef.set(id, defId);
        } else if (kw === 'SHAPE_ASPECT') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const ofShapeId = parseStepRefArg(args[2]);
          if (ofShapeId > 0) shapeAspectToShape.set(id, ofShapeId);
        } else if (kw === 'SHAPE_DEFINITION_REPRESENTATION') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const pdsId = parseStepRefArg(args[0]);
          const repId = parseStepRefArg(args[1]);
          if (pdsId > 0 && repId > 0) sdrList.push({ pdsId, repId });
        } else if (kw === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const relatingPd = parseStepRefArg(args[3]);
          const relatedPd = parseStepRefArg(args[4]);
          if (relatingPd > 0 && relatedPd > 0) {
            const rec: NauoRec = {
              id,
              instanceName:
                parseStepQuotedString(args[1]) ||
                parseStepQuotedString(args[0]),
              relatingPd,
              relatedPd,
            };
            nauos.push(rec);
            nauoById.set(id, rec);
          }
        } else if (kw === 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const rrId = parseStepRefArg(args[0]);
          const pdsId = parseStepRefArg(args[1]);
          if (rrId > 0 && pdsId > 0) cdsrList.push({ rrId, pdsId });
        } else if (
          kw === 'SHAPE_REPRESENTATION_RELATIONSHIP' ||
          kw === 'REPRESENTATION_RELATIONSHIP'
        ) {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const rep1 = parseStepRefArg(args[2]);
          const rep2 = parseStepRefArg(args[3]);
          if (rep1 > 0 && rep2 > 0) {
            rrs.set(id, {
              id,
              rep1,
              rep2,
              transformId: 0,
              hasTransform: false,
            });
          }
        } else if (kw === 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const rep1 = parseStepRefArg(args[2]);
          const rep2 = parseStepRefArg(args[3]);
          const transformId = parseStepRefArg(args[4]);
          if (rep1 > 0 && rep2 > 0) {
            rrs.set(id, {
              id,
              rep1,
              rep2,
              transformId,
              hasTransform: transformId > 0,
            });
          }
        } else if (kw === 'ITEM_DEFINED_TRANSFORMATION') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const axis1 = parseStepRefArg(args[2]);
          const axis2 = parseStepRefArg(args[3]);
          if (axis1 > 0 && axis2 > 0) idts.set(id, { axis1, axis2 });
        } else if (kw === 'AXIS2_PLACEMENT_3D') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const pointId = parseStepRefArg(args[1]);
          const zDirId = parseStepRefArg(args[2]);
          const xDirId = parseStepRefArg(args[3]);
          axis3ds.set(id, { pointId, zDirId, xDirId });
        } else if (kw === 'CARTESIAN_TRANSFORMATION_OPERATOR_3D') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const xDirId = parseStepRefArg(args[2]);
          const yDirId = parseStepRefArg(args[3]);
          const originId = parseStepRefArg(args[4]);
          const scaleParsed = args[5] ? parseStepFloat(args[5]) : 1;
          const zDirId = parseStepRefArg(args[6]);
          cto3ds.set(id, {
            xDirId,
            yDirId,
            originId,
            // Preserve negative scale factors (e.g. -1.0 for mirrored left/right CAD components)
            scale:
              Number.isFinite(scaleParsed) && Math.abs(scaleParsed) > 1e-12
                ? scaleParsed
                : 1,
            zDirId,
          });
        } else if (kw === 'REPRESENTATION_MAP') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const originId = parseStepRefArg(args[0]);
          const mappedRepId = parseStepRefArg(args[1]);
          if (originId > 0 && mappedRepId > 0) {
            repMaps.set(id, { originId, mappedRepId });
          }
        } else if (kw === 'MAPPED_ITEM') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const repMapId = parseStepRefArg(args[1]);
          const targetId = parseStepRefArg(args[2]);
          if (repMapId > 0 && targetId > 0) {
            mappedItems.set(id, { repMapId, targetId });
          }
        } else if (kw === 'SHAPE_REPRESENTATION' || LEAF_SHAPE_REP_TYPES.has(kw)) {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          reps.set(id, {
            id,
            entityType: kw,
            name: parseStepQuotedString(args[0]),
            items: parseStepRefList(args[1]),
            contextId: parseStepRefArg(args[2]),
          });
        } else if (BREP_ITEM_TYPES.has(kw)) {
          candidateBrepItems.add(id);
        } else if (kw === 'STYLED_ITEM') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const styleRefs = parseStepRefList(args[1]);
          const targetId = parseStepRefArg(args[2]);
          if (
            targetId > 0 &&
            styleRefs.length > 0 &&
            !styledTargetAssignments.has(targetId)
          ) {
            styledTargetAssignments.set(targetId, styleRefs);
          }
        } else if (kw === 'OVER_RIDING_STYLED_ITEM') {
          const args = decodeEntityArgsFromBuf(buf, kwEnd, e);
          const styleRefs = parseStepRefList(args[1]);
          const targetId = parseStepRefArg(args[2]);
          if (targetId > 0 && styleRefs.length > 0) {
            // Override takes precedence over base STYLED_ITEM without pulling `over_ridden_style` parent representation into sub-slices
            styledTargetAssignments.set(targetId, styleRefs);
          }
        } else if (
          kw === 'LENGTH_UNIT' ||
          kw === 'SI_UNIT' ||
          kw === 'CONVERSION_BASED_UNIT' ||
          kw === 'LENGTH_MEASURE_WITH_UNIT'
        ) {
          unitStmtById.set(id, latin1Decoder.decode(buf.subarray(p, e - 1)));
        } else if (kw === 'GEOMETRIC_REPRESENTATION_CONTEXT') {
          if (firstGlobalContextId === 0) {
            firstGlobalContextId = id;
          }
        }
      }
    }

    if (end < totalBytes && stmtStart < len) {
      carry = buf.slice(stmtStart);
      carryBaseOffset = bufBaseOffset + stmtStart;
    } else {
      carry = new Uint8Array(0);
      carryBaseOffset = end;
    }

    const pass1Pct =
      totalBytes > 0 ? Math.min(18, Math.max(1, Math.round((end / totalBytes) * 18))) : 10;
    onProgress?.(
      `正在索引 STEP 幾何相依圖（${formatMb(end)} / ${formatMb(totalBytes)}）…`,
      pass1Pct,
    );
    await yieldToUi();
  }

  if (graph.maxId === 0) {
    throw new Error(
      `此 STEP 檔案（${fileName}）未包含有效的 ISO 10303-21 DATA 幾何實體區段。`,
    );
  }

  // Fallback for flat solid-only STEP dumps without explicit SHAPE_REPRESENTATION wrappers
  if (reps.size === 0 && candidateBrepItems.size > 0) {
    const virtualRepId = graph.maxId + 1;
    reps.set(virtualRepId, {
      id: virtualRepId,
      entityType: 'ADVANCED_BREP_SHAPE_REPRESENTATION',
      name: fileName.replace(/\.[^.]+$/, '') || 'Part',
      items: [...candidateBrepItems],
      contextId: firstGlobalContextId,
    });
  }

  if (reps.size === 0) {
    throw new Error(
      `此 STEP 檔案（${fileName}）未包含可解析的 SHAPE_REPRESENTATION 或 B-Rep 幾何實體定義。`,
    );
  }

  if (!headerText) {
    headerText =
      "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ACCSYS STEP Slice'),'2;1');\nFILE_NAME('slice.stp','2026-01-01',(''),(''),'','','');\nFILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF'));\nENDSEC;\nDATA;\n";
  }
  const headerBytes = new TextEncoder().encode(headerText);

  // ============================================================================
  // PASS 1.5: Resolve Assembly Placement Coordinates, Units & Leaf Representations
  // ============================================================================
  for (const idt of idts.values()) {
    const a1 = axis3ds.get(idt.axis1);
    const a2 = axis3ds.get(idt.axis2);
    if (a1) {
      if (a1.pointId > 0) neededPointIds.add(a1.pointId);
      if (a1.zDirId > 0) neededDirIds.add(a1.zDirId);
      if (a1.xDirId > 0) neededDirIds.add(a1.xDirId);
    }
    if (a2) {
      if (a2.pointId > 0) neededPointIds.add(a2.pointId);
      if (a2.zDirId > 0) neededDirIds.add(a2.zDirId);
      if (a2.xDirId > 0) neededDirIds.add(a2.xDirId);
    }
  }
  for (const rm of repMaps.values()) {
    const a = axis3ds.get(rm.originId);
    if (a) {
      if (a.pointId > 0) neededPointIds.add(a.pointId);
      if (a.zDirId > 0) neededDirIds.add(a.zDirId);
      if (a.xDirId > 0) neededDirIds.add(a.xDirId);
    }
  }
  for (const mi of mappedItems.values()) {
    const a = axis3ds.get(mi.targetId);
    if (a) {
      if (a.pointId > 0) neededPointIds.add(a.pointId);
      if (a.zDirId > 0) neededDirIds.add(a.zDirId);
      if (a.xDirId > 0) neededDirIds.add(a.xDirId);
    }
    const c = cto3ds.get(mi.targetId);
    if (c) {
      if (c.originId > 0) neededPointIds.add(c.originId);
      if (c.xDirId > 0) neededDirIds.add(c.xDirId);
      if (c.yDirId > 0) neededDirIds.add(c.yDirId);
      if (c.zDirId > 0) neededDirIds.add(c.zDirId);
    }
  }

  // Batch-read only the ~thousands of CARTESIAN_POINT & DIRECTION statements used by assembly transforms
  const coordsById = new Map<number, [number, number, number]>();
  const placementCoordIds = Array.from(
    new Set([...neededPointIds, ...neededDirIds]),
  )
    .filter((id) => id > 0 && id <= graph.maxId && graph.stmtLen[id] > 0)
    .sort((a, b) => graph.stmtOff[a] - graph.stmtOff[b]);

  if (placementCoordIds.length > 0) {
    let i = 0;
    while (i < placementCoordIds.length) {
      const spanStart = graph.stmtOff[placementCoordIds[i]];
      let spanEnd = spanStart + graph.stmtLen[placementCoordIds[i]];
      const group: number[] = [placementCoordIds[i]];
      i++;
      while (i < placementCoordIds.length) {
        const nextId = placementCoordIds[i];
        const off = graph.stmtOff[nextId];
        const end = off + graph.stmtLen[nextId];
        if (
          off - spanEnd <= COALESCE_GAP_BYTES &&
          end - spanStart <= STREAM_CHUNK_BYTES
        ) {
          spanEnd = Math.max(spanEnd, end);
          group.push(nextId);
          i++;
        } else {
          break;
        }
      }
      const chunk = new Uint8Array(
        await file.slice(spanStart, spanEnd).arrayBuffer(),
      );
      for (const id of group) {
        const ls = graph.stmtOff[id] - spanStart;
        const text = latin1Decoder.decode(
          chunk.subarray(ls, ls + graph.stmtLen[id]),
        );
        const triple = parseTripleNumbers(text);
        if (triple) coordsById.set(id, triple);
      }
    }
  }

  // Per-representation unit scale factor to mm (because OCCT converts each mini-STEP to linearUnit: 'millimeter')
  const contextScaleCache = new Map<number, number>();
  const getRepScaleToMm = (repId: number): number => {
    const rep = reps.get(repId);
    if (!rep || rep.contextId <= 0) return 1;
    let cached = contextScaleCache.get(rep.contextId);
    if (cached === undefined) {
      cached = detectContextScaleToMm(rep.contextId, graph, unitStmtById);
      contextScaleCache.set(rep.contextId, cached);
    }
    return cached;
  };

  const buildAxisMat4 = (axisId: number, scaleToMm: number): Mat4Tuple => {
    const ax = axis3ds.get(axisId);
    if (!ax) return [...IDENTITY_MAT4] as Mat4Tuple;
    const p = coordsById.get(ax.pointId) ?? [0, 0, 0];
    const zAxis = normalizeVec3(
      coordsById.get(ax.zDirId) ?? [0, 0, 1],
      [0, 0, 1],
    );
    let xRaw = coordsById.get(ax.xDirId);
    if (!xRaw) {
      xRaw =
        Math.abs(zAxis[0]) < 0.9
          ? [1, 0, 0]
          : [0, 1, 0];
    }
    // Gram-Schmidt orthogonalize X against Z per ISO 10303-42 `build_axes`
    const dotZX = dotVec3(xRaw, zAxis);
    const xProj: [number, number, number] = [
      xRaw[0] - dotZX * zAxis[0],
      xRaw[1] - dotZX * zAxis[1],
      xRaw[2] - dotZX * zAxis[2],
    ];
    const xAxis = normalizeVec3(
      xProj,
      Math.abs(zAxis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0],
    );
    const yAxis = normalizeVec3(crossVec3(zAxis, xAxis), [0, 1, 0]);

    return [
      xAxis[0], xAxis[1], xAxis[2], 0,
      yAxis[0], yAxis[1], yAxis[2], 0,
      zAxis[0], zAxis[1], zAxis[2], 0,
      p[0] * scaleToMm, p[1] * scaleToMm, p[2] * scaleToMm, 1,
    ];
  };

  const buildTargetPlacementMat4 = (
    targetId: number,
    scaleToMm: number,
  ): Mat4Tuple => {
    if (axis3ds.has(targetId)) {
      return buildAxisMat4(targetId, scaleToMm);
    }
    const cto = cto3ds.get(targetId);
    if (!cto) return [...IDENTITY_MAT4] as Mat4Tuple;
    const p = coordsById.get(cto.originId) ?? [0, 0, 0];
    const zAxis = normalizeVec3(
      coordsById.get(cto.zDirId) ?? [0, 0, 1],
      [0, 0, 1],
    );
    const xAxis = normalizeVec3(
      coordsById.get(cto.xDirId) ?? [1, 0, 0],
      [1, 0, 0],
    );
    const yAxis = cto.yDirId
      ? normalizeVec3(
          coordsById.get(cto.yDirId) ?? crossVec3(zAxis, xAxis),
          crossVec3(zAxis, xAxis),
        )
      : normalizeVec3(crossVec3(zAxis, xAxis), [0, 1, 0]);
    const s = cto.scale;
    return [
      xAxis[0] * s, xAxis[1] * s, xAxis[2] * s, 0,
      yAxis[0] * s, yAxis[1] * s, yAxis[2] * s, 0,
      zAxis[0] * s, zAxis[1] * s, zAxis[2] * s, 0,
      p[0] * scaleToMm, p[1] * scaleToMm, p[2] * scaleToMm, 1,
    ];
  };

  // Identify geometric leaf representations:
  // 1) Typed geometric shape representations (ADVANCED_BREP_SHAPE_REPRESENTATION, MANIFOLD_SURFACE_SHAPE_REPRESENTATION, ...)
  // 2) Untyped SHAPE_REPRESENTATION whose items directly include B-Rep solids/shells/surfaces
  const geometricLeafRepIds = new Set<number>();
  for (const rep of reps.values()) {
    const hasBrepItem = rep.items.some((itemId) => candidateBrepItems.has(itemId));
    if (LEAF_SHAPE_REP_TYPES.has(rep.entityType)) {
      const onlyMapped =
        rep.items.length > 0 &&
        !hasBrepItem &&
        rep.items.every((it) => mappedItems.has(it) || axis3ds.has(it));
      if (!onlyMapped) {
        geometricLeafRepIds.add(rep.id);
      }
    } else if (hasBrepItem) {
      geometricLeafRepIds.add(rep.id);
    }
  }

  // Link neutral SHAPE_REPRESENTATION -> geometric leaf representations via non-transformed SHAPE_REPRESENTATION_RELATIONSHIP
  const neutralRepLinks = new Map<number, number[]>();
  const addNeutralLink = (a: number, b: number) => {
    const list = neutralRepLinks.get(a);
    if (list) {
      if (!list.includes(b)) list.push(b);
    } else {
      neutralRepLinks.set(a, [b]);
    }
  };
  for (const rr of rrs.values()) {
    if (rr.hasTransform) continue;
    addNeutralLink(rr.rep1, rr.rep2);
    addNeutralLink(rr.rep2, rr.rep1);
  }

  // Multi-hop definition target resolver: handles hybrid AP203 `SHAPE_ASPECT -> PRODUCT_DEFINITION_SHAPE / PROPERTY_DEFINITION -> PRODUCT_DEFINITION / NAUO`
  // as well as exporters that pass `#product_definition_shape` directly into `NEXT_ASSEMBLY_USAGE_OCCURRENCE` (`zellyn §12.6`).
  const resolveDefTarget = (rawId: number): number => {
    let cur = rawId;
    for (let hop = 0; hop < 4; hop++) {
      const nextShape = shapeAspectToShape.get(cur);
      if (nextShape !== undefined && nextShape > 0 && nextShape !== cur) {
        cur = nextShape;
        continue;
      }
      const nextDef = pdsToDef.get(cur);
      if (nextDef !== undefined && nextDef > 0 && nextDef !== cur) {
        cur = nextDef;
        continue;
      }
      break;
    }
    return cur;
  };

  for (const nauo of nauos) {
    nauo.relatingPd = resolveDefTarget(nauo.relatingPd);
    nauo.relatedPd = resolveDefTarget(nauo.relatedPd);
  }

  // Map ProductDefinition -> associated Representations
  const pdToReps = new Map<number, Set<number>>();
  const repToPds = new Map<number, Set<number>>();
  for (const { pdsId, repId } of sdrList) {
    const defId = resolveDefTarget(pdsId);
    if (!defId || nauoById.has(defId)) continue; // Skip NAUO PDS entries
    let set = pdToReps.get(defId);
    if (!set) {
      set = new Set<number>();
      pdToReps.set(defId, set);
    }
    set.add(repId);

    let rSet = repToPds.get(repId);
    if (!rSet) {
      rSet = new Set<number>();
      repToPds.set(repId, rSet);
    }
    rSet.add(defId);
  }

  const getProductLabel = (pdId: number): string => {
    const pdfId = pdToPdf.get(pdId);
    const prodId = pdfId ? pdfToProduct.get(pdfId) : undefined;
    const prod = prodId ? products.get(prodId) : undefined;
    if (!prod) return `Part_${pdId}`;
    const idStr = prod.idStr.trim();
    const nameStr = prod.name.trim();
    if (idStr && nameStr && idStr !== nameStr && !idStr.includes(nameStr)) {
      return `${idStr} — ${nameStr}`;
    }
    return idStr || nameStr || `Part_${pdId}`;
  };

  // Resolve any representation ID to its direct geometric leaf representations + MAPPED_ITEM child occurrences
  const collectLeafRepsForRep = (
    startRepId: number,
    visited = new Set<number>(),
  ): Array<{ leafRepId: number; localMatrix: Mat4Tuple }> => {
    if (visited.has(startRepId)) return [];
    visited.add(startRepId);

    const out: Array<{ leafRepId: number; localMatrix: Mat4Tuple }> = [];
    if (geometricLeafRepIds.has(startRepId)) {
      out.push({
        leafRepId: startRepId,
        localMatrix: [...IDENTITY_MAT4] as Mat4Tuple,
      });
    }

    const rep = reps.get(startRepId);
    if (rep) {
      const parentScale = getRepScaleToMm(startRepId);
      for (const itemId of rep.items) {
        const mi = mappedItems.get(itemId);
        if (!mi) continue;
        const rm = repMaps.get(mi.repMapId);
        if (!rm) continue;
        const childScale = getRepScaleToMm(rm.mappedRepId);
        const originMat = buildAxisMat4(rm.originId, childScale);
        const targetMat = buildTargetPlacementMat4(mi.targetId, parentScale);
        const mapMat = multiplyMat4(targetMat, invertAffineMat4(originMat));
        for (const sub of collectLeafRepsForRep(
          rm.mappedRepId,
          new Set(visited),
        )) {
          out.push({
            leafRepId: sub.leafRepId,
            localMatrix: multiplyMat4(mapMat, sub.localMatrix),
          });
        }
      }
    }

    // Traverse neutral representation links ONLY if startRepId wasn't already a self-contained leaf
    if (!geometricLeafRepIds.has(startRepId)) {
      for (const neighborRepId of neutralRepLinks.get(startRepId) ?? []) {
        if (visited.has(neighborRepId)) continue;
        // Avoid crossing into another ProductDefinition's neutral assembly rep
        const neighborOwners = repToPds.get(neighborRepId);
        const myOwners = repToPds.get(startRepId);
        if (
          neighborOwners &&
          myOwners &&
          neighborOwners.size > 0 &&
          myOwners.size > 0 &&
          ![...neighborOwners].some((o) => myOwners.has(o))
        ) {
          continue;
        }
        for (const sub of collectLeafRepsForRep(
          neighborRepId,
          new Set(visited),
        )) {
          out.push(sub);
        }
      }
    }

    return out;
  };

  // Resolve NAUO assembly edges + transformation matrices from CDSR -> RRWT -> IDT
  const nauoTransform = new Map<number, Mat4Tuple>();
  for (const { rrId, pdsId } of cdsrList) {
    const defId = resolveDefTarget(pdsId);
    if (!defId) continue;
    const nauo = nauoById.get(defId);
    const rr = rrs.get(rrId);
    if (!nauo || !rr || !rr.hasTransform) continue;
    const idt = idts.get(rr.transformId);
    if (!idt) continue;

    const parentReps = pdToReps.get(nauo.relatingPd);
    const childReps = pdToReps.get(nauo.relatedPd);
    const rep1IsParent =
      Boolean(parentReps?.has(rr.rep1)) && !childReps?.has(rr.rep1);
    const rep2IsChild =
      Boolean(childReps?.has(rr.rep2)) && !parentReps?.has(rr.rep2);

    const scale1 = getRepScaleToMm(rr.rep1);
    const scale2 = getRepScaleToMm(rr.rep2);
    const mAxis1 = buildAxisMat4(idt.axis1, scale1);
    const mAxis2 = buildAxisMat4(idt.axis2, scale2);

    // ISO 10303-43: IDT(axis1, axis2) maps rep1 -> rep2 via M(axis2) * inv(M(axis1)).
    // In CAx-IF / CATIA / SolidWorks / OCCT, rep1 = childRep & rep2 = parentRep -> childToParent = M(axis2)*inv(M(axis1)).
    // If an exporter reversed RR(parentRep, childRep), invert direction -> M(axis1)*inv(M(axis2)).
    const childToParent =
      rep1IsParent || rep2IsChild
        ? multiplyMat4(mAxis1, invertAffineMat4(mAxis2))
        : multiplyMat4(mAxis2, invertAffineMat4(mAxis1));
    nauoTransform.set(nauo.id, childToParent);
  }

  const childrenByPd = new Map<number, NauoRec[]>();
  const childPdSet = new Set<number>();
  for (const nauo of nauos) {
    childPdSet.add(nauo.relatedPd);
    const list = childrenByPd.get(nauo.relatingPd);
    if (list) list.push(nauo);
    else childrenByPd.set(nauo.relatingPd, [nauo]);
  }

  // Determine root ProductDefinition(s)
  const allPds = new Set<number>([...pdToPdf.keys(), ...pdToReps.keys()]);
  for (const nauo of nauos) {
    allPds.add(nauo.relatingPd);
    allPds.add(nauo.relatedPd);
  }
  let rootPds = [...allPds].filter((pd) => !childPdSet.has(pd));
  if (rootPds.length === 0 && allPds.size > 0) {
    rootPds = [Math.min(...allPds)];
  }

  // Cache per-PD resolved leaf representations
  const pdLeafRepsCache = new Map<
    number,
    Array<{ leafRepId: number; localMatrix: Mat4Tuple }>
  >();
  const getLeafRepsForPd = (
    pdId: number,
  ): Array<{ leafRepId: number; localMatrix: Mat4Tuple }> => {
    const cached = pdLeafRepsCache.get(pdId);
    if (cached) return cached;
    const seenLeaves = new Map<string, { leafRepId: number; localMatrix: Mat4Tuple }>();
    for (const repId of pdToReps.get(pdId) ?? []) {
      for (const item of collectLeafRepsForRep(repId)) {
        const key = `${item.leafRepId}:${item.localMatrix.map((n) => n.toFixed(4)).join(',')}`;
        if (!seenLeaves.has(key)) {
          seenLeaves.set(key, item);
        }
      }
    }
    const list = [...seenLeaves.values()];
    pdLeafRepsCache.set(pdId, list);
    return list;
  };

  // ============================================================================
  // PASS 2: Dependency Closure Slicing & Sub-Representation Job Planning
  // ============================================================================
  // Collect only leaf representations actually referenced by the assembly (or all leaf reps if flat STEP)
  const activeLeafRepIds = new Set<number>();
  const visitedActivePds = new Set<number>();
  const markActivePds = (pdId: number) => {
    if (visitedActivePds.has(pdId)) return;
    visitedActivePds.add(pdId);
    for (const item of getLeafRepsForPd(pdId)) {
      activeLeafRepIds.add(item.leafRepId);
    }
    for (const nauo of childrenByPd.get(pdId) ?? []) {
      markActivePds(nauo.relatedPd);
    }
  };
  for (const rPd of rootPds) {
    markActivePds(rPd);
  }
  // Ensure disconnected cyclic sub-assemblies are never orphaned
  if (visitedActivePds.size < allPds.size) {
    const sortedAll = [...allPds].sort((a, b) => a - b);
    for (const candidatePd of sortedAll) {
      if (!visitedActivePds.has(candidatePd)) {
        rootPds.push(candidatePd);
        markActivePds(candidatePd);
      }
    }
  }
  if (activeLeafRepIds.size === 0) {
    for (const repId of geometricLeafRepIds) {
      activeLeafRepIds.add(repId);
    }
  }

  const visitStamp = new Uint32Array(graph.maxId + 1);
  let currentStamp = 1;
  const bfsQueue = new Uint32Array(Math.min(graph.maxId + 1, 2_097_152));
  let dynamicQueue: number[] | null = null;

  /** Computes transitive `#id` closure + attached `STYLED_ITEM` / `OVER_RIDING_STYLED_ITEM` closures. */
  const computeClosure = (
    seedIds: readonly number[],
  ): { ids: Uint32Array; styleIds: number[]; totalStmtBytes: number } => {
    currentStamp++;
    if (currentStamp >= 0xffffffff) {
      visitStamp.fill(0);
      currentStamp = 1;
    }
    const stamp = currentStamp;
    const collected: number[] = [];
    const styleIds: number[] = [];
    let totalStmtBytes = 0;

    let qHead = 0;
    let qTail = 0;
    dynamicQueue = null;

    const enqueue = (id: number) => {
      if (id <= 0 || id > graph.maxId) return;
      if (visitStamp[id] === stamp) return;
      if (graph.stmtLen[id] === 0) return;
      visitStamp[id] = stamp;
      collected.push(id);
      totalStmtBytes += graph.stmtLen[id] + 1;
      if (!dynamicQueue && qTail < bfsQueue.length) {
        bfsQueue[qTail++] = id;
      } else {
        if (!dynamicQueue) {
          dynamicQueue = Array.from(bfsQueue.subarray(qHead, qTail));
          qHead = 0;
        }
        dynamicQueue.push(id);
      }
    };

    for (const sId of seedIds) enqueue(sId);

    const drainQueue = () => {
      while (true) {
        let curr = 0;
        if (!dynamicQueue) {
          if (qHead >= qTail) break;
          curr = bfsQueue[qHead++];
        } else {
          if (qHead >= dynamicQueue.length) break;
          curr = dynamicQueue[qHead++];
        }
        const rs = graph.refStart[curr];
        const rc = graph.refCount[curr];
        for (let i = 0; i < rc; i++) {
          enqueue(graph.refTargets[rs + i]);
        }
      }
    };

    drainQueue();

    // Pull in PRESENTATION_STYLE_ASSIGNMENT -> COLOUR_RGB chains (without traversing OVER_RIDING_STYLED_ITEM parent reps!)
    let addedStyleRefs = false;
    const geomSnapshotLen = collected.length;
    for (let i = 0; i < geomSnapshotLen; i++) {
      const psaList = styledTargetAssignments.get(collected[i]);
      if (!psaList) continue;
      for (const psaId of psaList) {
        if (visitStamp[psaId] !== stamp) {
          addedStyleRefs = true;
          enqueue(psaId);
        }
      }
    }
    if (addedStyleRefs) {
      drainQueue();
    }

    const sorted = new Uint32Array(collected);
    sorted.sort();
    return { ids: sorted, styleIds, totalStmtBytes };
  };

  // Build tessellation jobs (automatically splitting multi-solid representations > 14 MiB into sub-jobs!)
  const repSubJobKeys = new Map<number, string[]>();
  const allJobs: TessellationJob[] = [];

  for (const repId of activeLeafRepIds) {
    const rep = reps.get(repId);
    if (!rep) continue;
    const effContextId =
      rep.contextId > 0 ? rep.contextId : firstGlobalContextId;
    const baseSeeds =
      repId <= graph.maxId
        ? [repId, ...(effContextId > 0 ? [effContextId] : [])]
        : [...rep.items, ...(effContextId > 0 ? [effContextId] : [])];

    const fullClosure = computeClosure(baseSeeds);
    const geomItems = rep.items.filter((it) => !axis3ds.has(it));
    const axisItems = rep.items.filter((it) => axis3ds.has(it));

    if (
      fullClosure.totalStmtBytes <= MAX_SINGLE_JOB_BYTES ||
      geomItems.length <= 1
    ) {
      const jobKey = `${repId}`;
      repSubJobKeys.set(repId, [jobKey]);
      allJobs.push({
        jobKey,
        repId,
        entityType: rep.entityType,
        items: rep.items,
        contextId: effContextId,
        closureIds: fullClosure.ids,
        estimatedBytes: fullClosure.totalStmtBytes,
      });
    } else {
      // Oversized multi-solid leaf representation (e.g. 99 MB 53-solid compound):
      // Partition its geometric items into <= 14 MiB sub-representations!
      const subKeys: string[] = [];
      let currentChunkItems: number[] = [];
      let currentChunkBytes = 0;
      let partIndex = 0;

      const flushSubChunk = (itemsForChunk: number[]) => {
        const jobKey = `${repId}_${partIndex++}`;
        subKeys.push(jobKey);
        const seeds = [
          ...axisItems,
          ...itemsForChunk,
          ...(effContextId > 0 ? [effContextId] : []),
        ];
        const subClosure = computeClosure(seeds);
        allJobs.push({
          jobKey,
          repId,
          entityType: rep.entityType,
          items: [...axisItems, ...itemsForChunk],
          contextId: effContextId,
          closureIds: subClosure.ids,
          estimatedBytes: subClosure.totalStmtBytes,
        });
      };

      for (const gItem of geomItems) {
        const itemClosure = computeClosure(
          effContextId > 0 ? [gItem, effContextId] : [gItem],
        );
        if (
          currentChunkItems.length > 0 &&
          currentChunkBytes + itemClosure.totalStmtBytes > MAX_SINGLE_JOB_BYTES
        ) {
          flushSubChunk(currentChunkItems);
          currentChunkItems = [];
          currentChunkBytes = 0;
        }
        currentChunkItems.push(gItem);
        currentChunkBytes += itemClosure.totalStmtBytes;
      }
      if (currentChunkItems.length > 0) {
        flushSubChunk(currentChunkItems);
      }
      repSubJobKeys.set(repId, subKeys);
    }
  }

  // Partition jobs into compact batches (`TARGET_BATCH_BYTES` = 12 MiB) and isolate oversized (> 10 MiB)
  // single-solid NURBS jobs so parallel worker waves keep all CPU cores saturated without tail stragglers.
  const OVERSIZED_SINGLE_SOLID_BYTES = 10 * 1024 * 1024;
  const normalJobs: TessellationJob[] = [];
  const monsterBatches: TessellationJob[][] = [];

  for (const job of allJobs) {
    if (job.estimatedBytes > OVERSIZED_SINGLE_SOLID_BYTES) {
      monsterBatches.push([job]);
    } else {
      normalJobs.push(job);
    }
  }

  // Sort normal jobs smallest-first for initial fast-preview wave packing, then by offset for remaining batches
  normalJobs.sort((a, b) => a.estimatedBytes - b.estimatedBytes);
  monsterBatches.sort((a, b) => b[0].estimatedBytes - a[0].estimatedBytes);

  const batchEstimatedBytes = (b: TessellationJob[]): number => {
    let sum = 0;
    for (let i = 0; i < b.length; i++) sum += b[i].estimatedBytes;
    return sum;
  };

  // Pack Wave 0 fast-preview batches from the lightest normal parts so 400-800 parts render on screen right away
  const fastPreviewBatches: TessellationJob[][] = [];
  let previewAccumBytes = 0;
  let normalSplitIdx = 0;
  let curPreviewBatch: TessellationJob[] = [];
  let curPreviewBatchBytes = 0;
  const FAST_PREVIEW_BATCH_TARGET = 6 * 1024 * 1024;

  while (
    normalSplitIdx < normalJobs.length &&
    previewAccumBytes < WAVE_FAST_PREVIEW_MAX_BYTES &&
    fastPreviewBatches.length < 10
  ) {
    const job = normalJobs[normalSplitIdx];
    if (
      curPreviewBatch.length > 0 &&
      curPreviewBatchBytes + job.estimatedBytes > FAST_PREVIEW_BATCH_TARGET
    ) {
      fastPreviewBatches.push(curPreviewBatch);
      curPreviewBatch = [];
      curPreviewBatchBytes = 0;
      if (fastPreviewBatches.length >= 10) break;
    }
    curPreviewBatch.push(job);
    curPreviewBatchBytes += job.estimatedBytes;
    previewAccumBytes += job.estimatedBytes;
    normalSplitIdx++;
  }
  if (curPreviewBatch.length > 0) {
    fastPreviewBatches.push(curPreviewBatch);
  }

  const remainingNormalJobs = normalJobs.slice(normalSplitIdx);
  remainingNormalJobs.sort((a, b) => {
    const offA = a.closureIds.length > 0 ? graph.stmtOff[a.closureIds[0]] : 0;
    const offB = b.closureIds.length > 0 ? graph.stmtOff[b.closureIds[0]] : 0;
    return offA - offB;
  });

  const normalBatches: TessellationJob[][] = [];
  let pendingBatch: TessellationJob[] = [];
  let pendingBytes = 0;
  for (const job of remainingNormalJobs) {
    if (
      pendingBatch.length > 0 &&
      pendingBytes + job.estimatedBytes > TARGET_BATCH_BYTES
    ) {
      normalBatches.push(pendingBatch);
      pendingBatch = [];
      pendingBytes = 0;
    }
    pendingBatch.push(job);
    pendingBytes += job.estimatedBytes;
  }
  if (pendingBatch.length > 0) {
    normalBatches.push(pendingBatch);
  }

  // Group batches into memory-bounded streaming waves (`waves: TessellationJob[][][]`):
  // - Wave 0: `fastPreviewBatches` (puts hundreds of parts in the interactive 3D viewport within seconds)
  // - Waves 1..N: Interleaved `monsterBatches` + `normalBatches` (~288 MiB max per wave, LPT-sorted inside each wave)
  const waves: TessellationJob[][][] = [];
  if (fastPreviewBatches.length > 0) {
    waves.push(fastPreviewBatches);
  }

  const interleavedQueue: TessellationJob[][] = [];
  let mCursor = 0;
  let nCursor = 0;
  while (mCursor < monsterBatches.length || nCursor < normalBatches.length) {
    if (mCursor < monsterBatches.length) interleavedQueue.push(monsterBatches[mCursor++]);
    if (mCursor < monsterBatches.length) interleavedQueue.push(monsterBatches[mCursor++]);
    if (nCursor < normalBatches.length) interleavedQueue.push(normalBatches[nCursor++]);
  }

  let curWave: TessellationJob[][] = [];
  let curWaveBytes = 0;
  for (const b of interleavedQueue) {
    const bBytes = batchEstimatedBytes(b);
    if (curWave.length > 0 && curWaveBytes + bBytes > WAVE_STEADY_MAX_BYTES) {
      // LPT (largest first) within each steady wave so heavy solids never become end-of-wave stragglers
      curWave.sort((x, y) => batchEstimatedBytes(y) - batchEstimatedBytes(x));
      waves.push(curWave);
      curWave = [];
      curWaveBytes = 0;
    }
    curWave.push(b);
    curWaveBytes += bBytes;
  }
  if (curWave.length > 0) {
    curWave.sort((x, y) => batchEstimatedBytes(y) - batchEstimatedBytes(x));
    waves.push(curWave);
  }

  const totalBatchesCount = waves.reduce((acc, w) => acc + w.length, 0);

  // ============================================================================
  // PASS 3: Wave-Bucketed Sequential Merge-Scatter + Multi-Worker OCCT Tessellation
  // ============================================================================
  type BatchPlan = {
    orderedUnion: Uint32Array;
    footerBytes: Uint8Array;
    totalOutLen: number;
  };

  const textEncoder = new TextEncoder();

  const prepareBatchPlan = (batchJobs: TessellationJob[]): BatchPlan => {
    currentStamp++;
    if (currentStamp >= 0xffffffff) {
      visitStamp.fill(0);
      currentStamp = 1;
    }
    const unionStamp = currentStamp;

    // Mark original top-level shape_representation IDs as already visited so we exclude them
    // (we emit synthetic named `__REP_<jobKey>__` bindings in the footer instead).
    for (const j of batchJobs) {
      if (j.repId > 0 && j.repId <= graph.maxId) {
        visitStamp[j.repId] = unionStamp;
      }
    }

    const unionArr: number[] = [];
    for (const j of batchJobs) {
      for (let i = 0; i < j.closureIds.length; i++) {
        const cid = j.closureIds[i];
        if (visitStamp[cid] !== unionStamp) {
          visitStamp[cid] = unionStamp;
          unionArr.push(cid);
        }
      }
    }

    // Also ensure any representation-level style assignments on job.repId have their PSA closures present
    const extraPsaSeeds: number[] = [];
    for (const j of batchJobs) {
      const repPsa = styledTargetAssignments.get(j.repId);
      if (repPsa) {
        for (const pid of repPsa) extraPsaSeeds.push(pid);
      }
    }
    if (extraPsaSeeds.length > 0) {
      const psaClosure = computeClosure(extraPsaSeeds);
      const existing = new Set<number>(unionArr);
      for (let i = 0; i < psaClosure.ids.length; i++) {
        const pid = psaClosure.ids[i];
        if (!existing.has(pid)) {
          existing.add(pid);
          unionArr.push(pid);
        }
      }
    }

    const sortedUnion = new Uint32Array(unionArr);
    sortedUnion.sort(); // Native C++ radix/timsort
    let monotonic = true;
    for (let i = 1; i < sortedUnion.length; i++) {
      if (graph.stmtOff[sortedUnion[i]] < graph.stmtOff[sortedUnion[i - 1]]) {
        monotonic = false;
        break;
      }
    }
    let orderedUnion = sortedUnion;
    if (!monotonic) {
      const asArr = Array.from(sortedUnion);
      asArr.sort((a, b) => graph.stmtOff[a] - graph.stmtOff[b]);
      orderedUnion = new Uint32Array(asArr);
    }

    const MAX_SUBSHAPE_STYLES_PER_BATCH = orderedUnion.length <= 20_000 ? 400 : 0;

    let synId = graph.maxId + 100;
    const footerLines: string[] = [];
    const appCtxId = synId++;
    const prodCtxId = synId++;
    const pdCtxId = synId++;
    footerLines.push(`#${appCtxId}=APPLICATION_CONTEXT('automotive design');`);
    footerLines.push(`#${prodCtxId}=PRODUCT_CONTEXT('',#${appCtxId},'mechanical');`);
    footerLines.push(
      `#${pdCtxId}=PRODUCT_DEFINITION_CONTEXT('part definition',#${appCtxId},'design');`,
    );

    let fallbackGeomCtxId = 0;
    if (batchJobs.some((j) => j.contextId <= 0)) {
      const lenUnitId = synId++;
      const angUnitId = synId++;
      const solidAngUnitId = synId++;
      const uncId = synId++;
      fallbackGeomCtxId = synId++;
      footerLines.push(
        `#${lenUnitId}=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));`,
      );
      footerLines.push(
        `#${angUnitId}=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));`,
      );
      footerLines.push(
        `#${solidAngUnitId}=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());`,
      );
      footerLines.push(
        `#${uncId}=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-5),#${lenUnitId},'distance_accuracy_value','');`,
      );
      footerLines.push(
        `#${fallbackGeomCtxId}=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${uncId}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lenUnitId},#${angUnitId},#${solidAngUnitId}))REPRESENTATION_CONTEXT('3D','3D Context'));`,
      );
    }

    const syntheticStyledIds: number[] = [];
    for (const job of batchJobs) {
      const prodId = synId++;
      const pdfId = synId++;
      const pdId = synId++;
      const pdsId = synId++;
      const repSynId = synId++;
      const sdrId = synId++;
      const tag = `__REP_${job.jobKey}__`;
      const itemsExpr = job.items.map((x) => `#${x}`).join(',');
      const jobCtxId = job.contextId > 0 ? job.contextId : fallbackGeomCtxId;

      footerLines.push(`#${prodId}=PRODUCT('${tag}','${tag}','',(#${prodCtxId}));`);
      footerLines.push(`#${pdfId}=PRODUCT_DEFINITION_FORMATION('','',#${prodId});`);
      footerLines.push(`#${pdId}=PRODUCT_DEFINITION('design','',#${pdfId},#${pdCtxId});`);
      footerLines.push(`#${pdsId}=PRODUCT_DEFINITION_SHAPE('','',#${pdId});`);
      footerLines.push(
        `#${repSynId}=${job.entityType}('${tag}',(${itemsExpr}),#${jobCtxId});`,
      );
      footerLines.push(`#${sdrId}=SHAPE_DEFINITION_REPRESENTATION(#${pdsId},#${repSynId});`);

      let fallbackStyleRefs = styledTargetAssignments.get(job.repId);
      if (
        (!fallbackStyleRefs || fallbackStyleRefs.length === 0) &&
        MAX_SUBSHAPE_STYLES_PER_BATCH === 0
      ) {
        let bestPsa = 0;
        let bestCount = 0;
        const counts = new Map<number, number>();
        for (let ci = 0; ci < job.closureIds.length; ci++) {
          const refs = styledTargetAssignments.get(job.closureIds[ci]);
          if (!refs || refs.length === 0) continue;
          const p0 = refs[0];
          const next = (counts.get(p0) ?? 0) + 1;
          counts.set(p0, next);
          if (next > bestCount) {
            bestCount = next;
            bestPsa = p0;
          }
        }
        if (bestPsa > 0) {
          fallbackStyleRefs = [bestPsa];
        }
      }

      if (fallbackStyleRefs && fallbackStyleRefs.length > 0) {
        for (const itId of job.items) {
          if (!axis3ds.has(itId) && !styledTargetAssignments.has(itId)) {
            const stSynId = synId++;
            syntheticStyledIds.push(stSynId);
            footerLines.push(
              `#${stSynId}=STYLED_ITEM('',(${fallbackStyleRefs.map((r) => `#${r}`).join(',')}),#${itId});`,
            );
          }
        }
      }
    }

    let subShapeStyleCount = 0;
    for (const cid of orderedUnion) {
      const styleRefs = styledTargetAssignments.get(cid);
      if (!styleRefs || styleRefs.length === 0) continue;
      const isTopLevelSolid = candidateBrepItems.has(cid);
      if (!isTopLevelSolid) {
        if (subShapeStyleCount >= MAX_SUBSHAPE_STYLES_PER_BATCH) continue;
        subShapeStyleCount++;
      }
      const stSynId = synId++;
      syntheticStyledIds.push(stSynId);
      footerLines.push(
        `#${stSynId}=STYLED_ITEM('',(${styleRefs.map((r) => `#${r}`).join(',')}),#${cid});`,
      );
    }

    if (syntheticStyledIds.length > 0 && batchJobs.length > 0) {
      const mdgprId = synId++;
      const mdgprCtxId =
        batchJobs[0].contextId > 0 ? batchJobs[0].contextId : fallbackGeomCtxId;
      footerLines.push(
        `#${mdgprId}=MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${syntheticStyledIds
          .map((s) => `#${s}`)
          .join(',')}),#${mdgprCtxId});`,
      );
    }

    footerLines.push('ENDSEC;');
    footerLines.push('END-ISO-10303-21;\n');

    const footerBytes = textEncoder.encode(footerLines.join('\n'));
    let totalOutLen = headerBytes.byteLength + footerBytes.byteLength;
    for (let i = 0; i < orderedUnion.length; i++) {
      const len = graph.stmtLen[orderedUnion[i]];
      if (len > 0) totalOutLen += len + 1;
    }

    return { orderedUnion, footerBytes, totalOutLen };
  };

  /**
   * Materializes ALL mini-STEP batch buffers for an entire wave in ONE sequential `0 -> file.size` sweep!
   * Eliminates the O(batches * file.size) Chromium `Blob.slice()` IPC storm on SolidWorks `SwSTEP` files
   * where every part's entity IDs are scattered across the entire multi-GB file.
   */
  const materializeWaveMiniSteps = async (
    waveBatches: TessellationJob[][],
  ): Promise<Uint8Array[]> => {
    const batchCount = waveBatches.length;
    if (batchCount === 0) return [];

    const plans = new Array<BatchPlan>(batchCount);
    const outBufs = new Array<Uint8Array>(batchCount);
    const readIdx = new Int32Array(batchCount);
    const writePos = new Int32Array(batchCount);

    for (let k = 0; k < batchCount; k++) {
      const plan = prepareBatchPlan(waveBatches[k]);
      plans[k] = plan;
      const buf = new Uint8Array(plan.totalOutLen);
      buf.set(headerBytes, 0);
      outBufs[k] = buf;
      writePos[k] = headerBytes.byteLength;
    }

    while (true) {
      let minOff = Infinity;
      for (let k = 0; k < batchCount; k++) {
        const ids = plans[k].orderedUnion;
        let ri = readIdx[k];
        while (ri < ids.length && graph.stmtLen[ids[ri]] === 0) {
          ri++;
        }
        readIdx[k] = ri;
        if (ri < ids.length) {
          const off = graph.stmtOff[ids[ri]];
          if (off < minOff) minOff = off;
        }
      }

      if (minOff === Infinity) break;

      const windowStart = minOff;
      const windowTargetEnd = Math.min(
        totalBytes,
        windowStart + WAVE_READ_WINDOW_BYTES,
      );
      let actualReadEnd = windowTargetEnd;

      for (let k = 0; k < batchCount; k++) {
        const ids = plans[k].orderedUnion;
        let ti = readIdx[k];
        while (ti < ids.length) {
          const id = ids[ti];
          const off = graph.stmtOff[id];
          if (off >= windowTargetEnd) break;
          const endOff = off + graph.stmtLen[id];
          if (endOff > actualReadEnd) actualReadEnd = endOff;
          ti++;
        }
      }
      actualReadEnd = Math.min(totalBytes, actualReadEnd);

      const chunk = new Uint8Array(
        await file.slice(windowStart, actualReadEnd).arrayBuffer(),
      );

      for (let k = 0; k < batchCount; k++) {
        const ids = plans[k].orderedUnion;
        const dst = outBufs[k];
        let ri = readIdx[k];
        let wp = writePos[k];
        while (ri < ids.length) {
          const id = ids[ri];
          const len = graph.stmtLen[id];
          if (len === 0) {
            ri++;
            continue;
          }
          const off = graph.stmtOff[id];
          if (off >= windowTargetEnd) break;
          const localStart = off - windowStart;
          dst.set(chunk.subarray(localStart, localStart + len), wp);
          wp += len;
          dst[wp++] = 10; // '\n'
          ri++;
        }
        readIdx[k] = ri;
        writePos[k] = wp;
      }
    }

    const finalized = new Array<Uint8Array>(batchCount);
    for (let k = 0; k < batchCount; k++) {
      const dst = outBufs[k];
      const fb = plans[k].footerBytes;
      let wp = writePos[k];
      dst.set(fb, wp);
      wp += fb.byteLength;
      const view = wp === dst.byteLength ? dst : dst.subarray(0, wp);
      finalized[k] = normalizeStepFortranExponentsInPlace(view);
    }
    return finalized;
  };

  const buildBatchMiniStep = async (
    batchJobs: TessellationJob[],
  ): Promise<Uint8Array> => {
    const arr = await materializeWaveMiniSteps([batchJobs]);
    return arr[0];
  };

  // Estimate physical assembly span in mm from placement origins
  let minPtX = Infinity, minPtY = Infinity, minPtZ = Infinity;
  let maxPtX = -Infinity, maxPtY = -Infinity, maxPtZ = -Infinity;
  const sampleUnitScale =
    activeLeafRepIds.size > 0
      ? getRepScaleToMm(activeLeafRepIds.values().next().value!)
      : 1;
  for (const ptId of neededPointIds) {
    const pt = coordsById.get(ptId);
    if (!pt) continue;
    const x = pt[0] * sampleUnitScale;
    const y = pt[1] * sampleUnitScale;
    const z = pt[2] * sampleUnitScale;
    if (x < minPtX) minPtX = x;
    if (y < minPtY) minPtY = y;
    if (z < minPtZ) minPtZ = z;
    if (x > maxPtX) maxPtX = x;
    if (y > maxPtY) maxPtY = y;
    if (z > maxPtZ) maxPtZ = z;
  }
  const assemblySpanMm =
    minPtX <= maxPtX
      ? Math.hypot(maxPtX - minPtX, maxPtY - minPtY, maxPtZ - minPtZ)
      : 0;

  const isHeavyAssembly =
    activeLeafRepIds.size > 400 ||
    allJobs.length > 40 ||
    totalBytes > 120 * 1024 * 1024;
  const isUltraLargeStep = totalBytes > 450 * 1024 * 1024;
  const isMultiGbStep = totalBytes > 1200 * 1024 * 1024;

  const defaultParams: OcctTriangulationParams =
    isMultiGbStep && assemblySpanMm > 500
      ? {
          linearUnit: 'millimeter',
          linearDeflectionType: 'absolute_value',
          linearDeflection: Math.max(
            4.5,
            Math.min(10.0, assemblySpanMm * 0.00095),
          ),
          angularDeflection: 1.25,
        }
      : isMultiGbStep
        ? {
            linearUnit: 'millimeter',
            linearDeflectionType: 'bounding_box_ratio',
            linearDeflection: 0.048,
            angularDeflection: 1.25,
          }
        : isHeavyAssembly && assemblySpanMm > 500
          ? {
              linearUnit: 'millimeter',
              linearDeflectionType: 'absolute_value',
              linearDeflection: isUltraLargeStep
                ? Math.max(2.5, Math.min(6.5, assemblySpanMm * 0.00055))
                : Math.max(1.0, Math.min(3.5, assemblySpanMm * 0.00022)),
              angularDeflection: isUltraLargeStep ? 1.05 : 0.72,
            }
          : isHeavyAssembly
            ? {
                linearUnit: 'millimeter',
                linearDeflectionType: 'bounding_box_ratio',
                linearDeflection: isUltraLargeStep ? 0.024 : 0.01,
                angularDeflection: isUltraLargeStep ? 1.05 : 0.72,
              }
            : {
                linearUnit: 'millimeter',
              };

  const coarseRetryParams: OcctTriangulationParams = {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: isMultiGbStep ? 0.06 : isUltraLargeStep ? 0.038 : 0.025,
    angularDeflection: isMultiGbStep ? 1.4 : isUltraLargeStep ? 1.15 : 0.9,
  };

  const skipEdges = isHeavyAssembly;
  const meshesByJobKey = new Map<string, PackedWorkerMesh[]>();

  const nonMmScale = [...contextScaleCache.values()].find(
    (s) => Math.abs(s - 1) > 1e-3,
  );
  const resolvedUnitLabel =
    nonMmScale === undefined
      ? 'mm'
      : Math.abs(nonMmScale - 25.4) < 1e-2
        ? 'in (→mm)'
        : Math.abs(nonMmScale - 304.8) < 1e-1
          ? 'ft (→mm)'
          : Math.abs(nonMmScale - 10) < 1e-2
            ? 'cm (→mm)'
            : Math.abs(nonMmScale - 1000) < 1e-1
              ? 'm (→mm)'
              : Math.abs(nonMmScale - 0.001) < 1e-5
                ? 'µm (→mm)'
                : `×${nonMmScale} (→mm)`;

  // Reusable O(1) prototype cache so incremental progressive 3D snapshots take < 5 ms to build
  const builtProtoCache = new Map<
    number,
    { meshCount: number; proto: CadMeshPrototype }
  >();

  const assembleModelSnapshot = (allowEmpty: boolean): CadModel | null => {
    const prototypes: Record<string, CadMeshPrototype> = {};
    const repToProtoId = new Map<number, string>();
    let totalProtoTriangles = 0;

    for (const [repId, subKeys] of repSubJobKeys.entries()) {
      let meshCount = 0;
      for (let si = 0; si < subKeys.length; si++) {
        const mList = meshesByJobKey.get(subKeys[si]);
        if (mList) meshCount += mList.length;
      }
      if (meshCount === 0) continue;

      const protoId = `step-rep-${repId}`;
      const cached = builtProtoCache.get(repId);
      let proto: CadMeshPrototype | null;

      if (cached && cached.meshCount === meshCount) {
        proto = cached.proto;
      } else {
        const collectedMeshes: PackedWorkerMesh[] = [];
        for (let si = 0; si < subKeys.length; si++) {
          const mList = meshesByJobKey.get(subKeys[si]);
          if (mList) {
            for (let mi = 0; mi < mList.length; mi++) {
              collectedMeshes.push(mList[mi]);
            }
          }
        }
        const rep = reps.get(repId);
        proto = mergePackedMeshesToPrototype(
          protoId,
          rep?.name || `Rep_${repId}`,
          collectedMeshes,
        );
        if (proto) {
          builtProtoCache.set(repId, { meshCount, proto });
        }
      }

      if (proto) {
        prototypes[protoId] = proto;
        repToProtoId.set(repId, protoId);
        totalProtoTriangles += proto.triangleCount;
      }
    }

    if (Object.keys(prototypes).length === 0 || totalProtoTriangles === 0) {
      if (allowEmpty) return null;
      throw new Error(
        `OpenCASCADE 未能從「${fileName}」萃取出有效的 3D 曲面或實體網格。`,
      );
    }

    const occurrences: CadOccurrence[] = [];
    let nodeSeq = 1;
    let occSeq = 1;

    const buildPdTree = (
      pdId: number,
      displayName: string,
      parentMatrix: Mat4Tuple,
      ancestorPath: string[],
      ancestorStack: Set<number>,
    ): CadTreeNode | null => {
      if (ancestorStack.has(pdId)) return null;
      ancestorStack.add(pdId);

      const currentPath = [...ancestorPath, displayName];
      const directLeaves = getLeafRepsForPd(pdId).filter((l) =>
        repToProtoId.has(l.leafRepId),
      );
      const childNauos = childrenByPd.get(pdId) ?? [];

      const childNodes: CadTreeNode[] = [];
      const descendantOccIds: string[] = [];

      if (directLeaves.length === 1 && childNauos.length === 0) {
        const leaf = directLeaves[0];
        const protoId = repToProtoId.get(leaf.leafRepId)!;
        const proto = prototypes[protoId];
        const worldMatrix = multiplyMat4(parentMatrix, leaf.localMatrix);
        const worldBounds = transformBounds(proto.localBounds, worldMatrix);
        const nodeId = `step-node-${nodeSeq++}`;
        const occId = `step-occ-${occSeq++}`;

        occurrences.push({
          id: occId,
          treeNodeId: nodeId,
          name: displayName,
          path: currentPath,
          prototypeId: protoId,
          worldMatrix,
          overrideColor: null,
          worldBounds,
        });
        ancestorStack.delete(pdId);
        return {
          id: nodeId,
          name: displayName,
          kind: 'part',
          occurrenceId: occId,
          occurrenceIds: [occId],
          children: [],
        };
      }

      for (let i = 0; i < directLeaves.length; i++) {
        const leaf = directLeaves[i];
        const protoId = repToProtoId.get(leaf.leafRepId)!;
        const proto = prototypes[protoId];
        const worldMatrix = multiplyMat4(parentMatrix, leaf.localMatrix);
        const worldBounds = transformBounds(proto.localBounds, worldMatrix);
        const partName =
          directLeaves.length === 1
            ? displayName
            : `${displayName} [${i + 1}]`;
        const nodeId = `step-node-${nodeSeq++}`;
        const occId = `step-occ-${occSeq++}`;

        occurrences.push({
          id: occId,
          treeNodeId: nodeId,
          name: partName,
          path: [...currentPath, ...(directLeaves.length > 1 ? [partName] : [])],
          prototypeId: protoId,
          worldMatrix,
          overrideColor: null,
          worldBounds,
        });
        descendantOccIds.push(occId);
        childNodes.push({
          id: nodeId,
          name: partName,
          kind: 'part',
          occurrenceId: occId,
          occurrenceIds: [occId],
          children: [],
        });
      }

      for (const nauo of childNauos) {
        const relMat =
          nauoTransform.get(nauo.id) ?? ([...IDENTITY_MAT4] as Mat4Tuple);
        const childWorld = multiplyMat4(parentMatrix, relMat);
        const baseChildName = getProductLabel(nauo.relatedPd);
        const childNode = buildPdTree(
          nauo.relatedPd,
          baseChildName,
          childWorld,
          currentPath,
          ancestorStack,
        );
        if (childNode) {
          childNodes.push(childNode);
          for (let oi = 0; oi < childNode.occurrenceIds.length; oi++) {
            descendantOccIds.push(childNode.occurrenceIds[oi]);
          }
        }
      }

      ancestorStack.delete(pdId);
      if (descendantOccIds.length === 0) return null;

      return {
        id: `step-node-${nodeSeq++}`,
        name: displayName,
        kind: 'assembly',
        occurrenceId: null,
        occurrenceIds: descendantOccIds,
        children: childNodes,
      };
    };

    const topNodes: CadTreeNode[] = [];
    for (const rPd of rootPds) {
      const built = buildPdTree(
        rPd,
        getProductLabel(rPd),
        [...IDENTITY_MAT4] as Mat4Tuple,
        [],
        new Set<number>(),
      );
      if (built) topNodes.push(built);
    }

    if (occurrences.length === 0) {
      for (const [repId, protoId] of repToProtoId.entries()) {
        const proto = prototypes[protoId];
        const partName = proto.name || `Part_${repId}`;
        const nodeId = `step-node-${nodeSeq++}`;
        const occId = `step-occ-${occSeq++}`;
        const worldMatrix = [...IDENTITY_MAT4] as Mat4Tuple;
        const worldBounds: CadBoundingBox = proto.localBounds;
        occurrences.push({
          id: occId,
          treeNodeId: nodeId,
          name: partName,
          path: [fileName, partName],
          prototypeId: protoId,
          worldMatrix,
          overrideColor: null,
          worldBounds,
        });
        topNodes.push({
          id: nodeId,
          name: partName,
          kind: 'part',
          occurrenceId: occId,
          occurrenceIds: [occId],
          children: [],
        });
      }
    }

    const rootNode: CadTreeNode =
      topNodes.length === 1
        ? topNodes[0]
        : {
            id: 'step-root',
            name: fileName.replace(/\.[^.]+$/, '') || fileName,
            kind: 'assembly',
            occurrenceId: null,
            occurrenceIds: occurrences.map((o) => o.id),
            children: topNodes,
          };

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
      fileSizeBytes: totalBytes,
      format: 'step',
      defaultUpAxis: 'Z',
      unitLabel: resolvedUnitLabel,
      rootNode,
      prototypes,
      occurrences,
      bounds: mergeBounds(occurrences.map((o) => o.worldBounds)),
      stats: {
        uniquePrototypeCount: Object.keys(prototypes).length,
        occurrenceCount: occurrences.length,
        totalTriangles,
        totalVertices,
        binarySkippedCount: 0,
        parseDurationMs: Math.round(performance.now() - startedAt),
      },
      warnings: [],
    };
  };

  let completedBatches = 0;
  let completedJobs = 0;
  const totalJobsCount = allJobs.length;
  let lastPartialEmitAt = 0;
  let lastEmittedMeshKeysCount = 0;

  const maybeEmitPartialSnapshot = (force = false) => {
    if (!onPartialModel) return;
    if (completedJobs >= totalJobsCount) return; // Final pass emits complete model
    if (meshesByJobKey.size === 0 || meshesByJobKey.size === lastEmittedMeshKeysCount) {
      return;
    }
    const now = performance.now();
    if (!force && now - lastPartialEmitAt < 2500) return;
    const partial = assembleModelSnapshot(true);
    if (partial) {
      lastPartialEmitAt = performance.now();
      lastEmittedMeshKeysCount = meshesByJobKey.size;
      onPartialModel(partial);
    }
  };

  const reportBatchProgress = (forcePartial = false) => {
    const jobRatio = totalJobsCount > 0 ? completedJobs / totalJobsCount : 0;
    const batchRatio =
      totalBatchesCount > 0 ? completedBatches / totalBatchesCount : 0;
    const blendedRatio = jobRatio * 0.65 + batchRatio * 0.35;
    const pct = Math.min(98, Math.max(20, Math.round(20 + blendedRatio * 78)));
    const liveHint =
      lastEmittedMeshKeysCount > 0 ? ' · 畫面已可自由旋轉檢視' : '';
    onProgress?.(
      `正在平行三角化 NURBS 曲面零件（批次 ${completedBatches} / ${totalBatchesCount}，已完成 ${completedJobs.toLocaleString()} / ${totalJobsCount.toLocaleString()} 件${liveHint}）…`,
      pct,
    );
    maybeEmitPartialSnapshot(forcePartial);
  };

  const executeBatchWithFallbackSplit = async (
    batchJobs: TessellationJob[],
    runner: (
      bytes: Uint8Array,
      keys: string[],
      params: OcctTriangulationParams,
    ) => Promise<Map<string, PackedWorkerMesh[]>>,
    useCoarse = false,
    prebuiltBytes?: Uint8Array,
  ): Promise<void> => {
    const isOversizedSingleSolid =
      batchJobs.length === 1 &&
      batchJobs[0].estimatedBytes > OVERSIZED_SINGLE_SOLID_BYTES;
    const effectiveCoarse = useCoarse || isOversizedSingleSolid;
    const bytes =
      prebuiltBytes && prebuiltBytes.byteLength > 0
        ? prebuiltBytes
        : await buildBatchMiniStep(batchJobs);
    const keys = batchJobs.map((j) => j.jobKey);
    try {
      const result = await runner(
        bytes,
        keys,
        effectiveCoarse ? coarseRetryParams : defaultParams,
      );
      for (const [k, v] of result.entries()) {
        meshesByJobKey.set(k, v);
      }
      completedJobs += batchJobs.length;
      return;
    } catch {
      if (batchJobs.length > 1) {
        const mid = batchJobs.length >> 1;
        await executeBatchWithFallbackSplit(
          batchJobs.slice(0, mid),
          runner,
          useCoarse,
        );
        await executeBatchWithFallbackSplit(
          batchJobs.slice(mid),
          runner,
          useCoarse,
        );
        return;
      }
      if (!effectiveCoarse) {
        try {
          const retryBytes =
            bytes.byteLength > 0 ? bytes : await buildBatchMiniStep(batchJobs);
          const singleRes = await runner(retryBytes, keys, coarseRetryParams);
          for (const [k, v] of singleRes.entries()) {
            meshesByJobKey.set(k, v);
          }
        } catch {
          // Skip individual corrupted B-Rep solid while preserving the remaining assembly
        }
      }
      completedJobs += 1;
    }
  };

  const prewarmStatuses = await prewarmPromise;
  const readySlots: BrowserOcctWorkerSlot[] = [];
  for (let i = 0; i < prewarmedSlots.length; i++) {
    if (prewarmStatuses[i] && readySlots.length < totalBatchesCount) {
      readySlots.push(prewarmedSlots[i]);
    } else {
      prewarmedSlots[i].reset();
    }
  }

  if (waves.length > 0) {
    onProgress?.(
      `正在準備第 1 / ${waves.length} 波幾何資料區塊（共 ${totalJobsCount.toLocaleString()} 件獨立零件）…`,
      20,
    );
    await yieldToUi();

    let nextWaveBuffersPromise: Promise<Uint8Array[]> | null =
      materializeWaveMiniSteps(waves[0]);

    for (let wIdx = 0; wIdx < waves.length; wIdx++) {
      const waveBatches = waves[wIdx];
      const waveBuffers = await nextWaveBuffersPromise!;

      // Overlap main-thread sequential Blob prefetch of wave (wIdx + 1) with Worker C++ WASM execution of wave wIdx!
      nextWaveBuffersPromise =
        wIdx + 1 < waves.length
          ? materializeWaveMiniSteps(waves[wIdx + 1])
          : null;

      if (readySlots.length > 0) {
        let localIdx = 0;
        const activeSlots = readySlots.slice(
          0,
          Math.min(readySlots.length, waveBatches.length),
        );
        const runWaveSlot = async (slot: BrowserOcctWorkerSlot) => {
          while (localIdx < waveBatches.length) {
            const k = localIdx++;
            const batchJobs = waveBatches[k];
            const buf = waveBuffers[k];
            waveBuffers[k] = new Uint8Array(0); // Release reference immediately as buffer transfers to Worker
            await executeBatchWithFallbackSplit(
              batchJobs,
              (b, keys, params) => slot.runBatch(b, keys, params, skipEdges),
              false,
              buf,
            );
            completedBatches++;
            reportBatchProgress(false);
          }
        };
        await Promise.all(activeSlots.map((slot) => runWaveSlot(slot)));
      } else {
        for (let k = 0; k < waveBatches.length; k++) {
          const batchJobs = waveBatches[k];
          const buf = waveBuffers[k];
          waveBuffers[k] = new Uint8Array(0);
          await executeBatchWithFallbackSplit(
            batchJobs,
            (b, keys, params) => runBatchInProcess(b, keys, params, skipEdges),
            false,
            buf,
          );
          completedBatches++;
          reportBatchProgress(false);
          await yieldToUi();
        }
      }

      // Guarantee an immediate 3D viewport snapshot right after Wave 0 (Fast Preview Wave) finishes!
      if (wIdx === 0) {
        maybeEmitPartialSnapshot(true);
      }
    }
  }

  // ============================================================================
  // PASS 4: Assemble Final Prototypes, Hierarchical BOM Tree & World Occurrences
  // ============================================================================
  onProgress?.('正在組裝完整 3D 零件階層與世界座標矩陣…', 99);
  await yieldToUi();

  return assembleModelSnapshot(false)!;
  } finally {
    for (const s of prewarmedSlots) {
      s.reset();
    }
  }
}
