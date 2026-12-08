import type { BakedCadPart } from './export-cad';

export type StepFileExtension = 'stp' | 'step';

export type StepExportResult = {
  /** Contiguous UTF-8 bytes when total size <= maxContiguousBytes (256 MiB), otherwise first chunk preview. */
  bytes: Uint8Array;
  /** Pre-assembled multi-chunk Blob safe for multi-hundred-MB / multi-GB browser downloads. */
  blob: Blob;
  /** Exact total UTF-8 byte length across all chunks. */
  byteLength: number;
  /** Number of non-degenerate B-Rep faces written. */
  emittedFaceCount: number;
  /** Number of exported solid/surface parts written. */
  emittedPartCount: number;
};

const MAX_CONTIGUOUS_STEP_BYTES = 256 * 1024 * 1024; // 256 MiB
const TEXT_FLUSH_CHARS = 65_536;
const BINARY_CHUNK_TARGET_BYTES = 4 * 1024 * 1024; // 4 MiB per Blob chunk

/**
 * Encodes an arbitrary UTF-16 JS string into an ISO 10303-21 (STEP Part 21) string literal `'...'`.
 * - Printable ASCII (`0x20..0x7E`): single quotes `'` -> `''`, backslashes `\` -> `\\`.
 * - Non-ASCII characters (Traditional/Simplified Chinese, CJK, symbols): ISO 10303-21 §6.4.3.3
 *   `\X2\<UTF-16BE hex>\X0\` encoding so CATIA, SOLIDWORKS, NX, Creo, FreeCAD, and OpenCASCADE
 *   preserve CJK BOM part names without mojibake.
 */
export function encodeStepString(raw: string): string {
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim();
  if (cleaned.length === 0) return "''";

  let out = "'";
  let inHex = false;

  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      if (inHex) {
        out += '\\X0\\';
        inHex = false;
      }
      if (code === 0x27) {
        out += "''";
      } else if (code === 0x5c) {
        out += '\\\\';
      } else {
        out += cleaned[i];
      }
    } else {
      if (!inHex) {
        out += '\\X2\\';
        inHex = true;
      }
      out += code.toString(16).toUpperCase().padStart(4, '0');
    }
  }

  if (inHex) {
    out += '\\X0\\';
  }
  out += "'";
  return out;
}

/**
 * Formats a JS number into a strict ISO 10303-21 BNF REAL literal:
 * - Always contains an explicit decimal point `.` (before any `E` exponent).
 * - Uses uppercase `E` for scientific notation (`1.E-6`, never `1e-6`).
 * - Normalizes `-0` and sub-picometre noise (`|v| < 1e-12`) to `0.`.
 */
export function formatStepReal(val: number, decimals = 6): string {
  if (!Number.isFinite(val) || Math.abs(val) < 1e-12) {
    return '0.';
  }

  const abs = Math.abs(val);
  if (abs < 1e-4 || abs >= 1e9) {
    const exp = val.toExponential(decimals).toUpperCase();
    const eIdx = exp.indexOf('E');
    if (eIdx === -1) {
      return exp.includes('.') ? exp : `${exp}.`;
    }
    let mantissa = exp.slice(0, eIdx);
    const exponent = exp.slice(eIdx);
    if (!mantissa.includes('.')) {
      mantissa += '.';
    } else {
      mantissa = mantissa.replace(/0+$/, '');
    }
    return `${mantissa}${exponent}`;
  }

  const fixed = val.toFixed(decimals);
  let trimmed = fixed.replace(/0+$/, '');
  if (trimmed === '-0.') {
    trimmed = '0.';
  }
  if (!trimmed.includes('.')) {
    trimmed += '.';
  }
  return trimmed;
}

/**
 * Streaming UTF-8 chunk builder that flushes strings through `TextEncoder` into
 * fixed ~4 MiB `Uint8Array` blocks so large assemblies never hit V8's 512 MiB string limit.
 */
class StepChunkWriter {
  private readonly encoder = new TextEncoder();
  private readonly chunks: Uint8Array[] = [];
  private activeBlock = new Uint8Array(BINARY_CHUNK_TARGET_BYTES);
  private activeOffset = 0;
  private pendingText = '';
  private totalBytes = 0;

  write(text: string): void {
    this.pendingText += text;
    if (this.pendingText.length >= TEXT_FLUSH_CHARS) {
      this.flushPendingText();
    }
  }

  writeLine(line: string): void {
    this.pendingText += line;
    this.pendingText += '\n';
    if (this.pendingText.length >= TEXT_FLUSH_CHARS) {
      this.flushPendingText();
    }
  }

  private flushPendingText(): void {
    if (this.pendingText.length === 0) return;
    const encoded = this.encoder.encode(this.pendingText);
    this.pendingText = '';

    let srcOffset = 0;
    while (srcOffset < encoded.byteLength) {
      const remainingInBlock =
        this.activeBlock.byteLength - this.activeOffset;
      const toCopy = Math.min(
        remainingInBlock,
        encoded.byteLength - srcOffset,
      );
      this.activeBlock.set(
        encoded.subarray(srcOffset, srcOffset + toCopy),
        this.activeOffset,
      );
      this.activeOffset += toCopy;
      srcOffset += toCopy;
      this.totalBytes += toCopy;

      if (this.activeOffset === this.activeBlock.byteLength) {
        this.chunks.push(this.activeBlock);
        this.activeBlock = new Uint8Array(BINARY_CHUNK_TARGET_BYTES);
        this.activeOffset = 0;
      }
    }
  }

  finish(mimeType = 'application/step'): {
    bytes: Uint8Array;
    blob: Blob;
    byteLength: number;
  } {
    this.flushPendingText();
    if (this.activeOffset > 0) {
      this.chunks.push(this.activeBlock.subarray(0, this.activeOffset));
      this.activeOffset = 0;
    }

    const blobParts: BlobPart[] = this.chunks.map((c) =>
      c.byteOffset === 0 && c.byteLength === c.buffer.byteLength
        ? (c.buffer as ArrayBuffer)
        : (c.slice().buffer as ArrayBuffer),
    );
    const blob = new Blob(blobParts, { type: mimeType });

    if (this.chunks.length === 0) {
      return { bytes: new Uint8Array(0), blob, byteLength: 0 };
    }
    if (this.chunks.length === 1) {
      return {
        bytes: this.chunks[0],
        blob,
        byteLength: this.totalBytes,
      };
    }

    if (this.totalBytes <= MAX_CONTIGUOUS_STEP_BYTES) {
      const merged = new Uint8Array(this.totalBytes);
      let offset = 0;
      for (const chunk of this.chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return {
        bytes: merged,
        blob,
        byteLength: this.totalBytes,
      };
    }

    // For >256 MiB assemblies, avoid allocating a single giant contiguous ArrayBuffer;
    // return `blob` for zero-copy streaming download and the first chunk in `bytes`.
    return {
      bytes: this.chunks[0],
      blob,
      byteLength: this.totalBytes,
    };
  }
}

type CachedPlane = {
  planeId: number;
  ox: number;
  oy: number;
  oz: number;
  nx: number;
  ny: number;
  nz: number;
};

type EmittedPartRecord = {
  productId: number;
  productDefId: number;
  shapeRepId: number;
  shellModelId: number;
  partName: string;
  dominantColor: [number, number, number];
};

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.78;
  return Math.max(0, Math.min(1, v));
}

function buildIsoTimestamp(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, '');
}

/**
 * Core STEP ISO 10303-214 (AP214 `AUTOMOTIVE_DESIGN`) generator.
 * Supports both synchronous calls (for unit tests / small-to-medium models) and
 * cooperative async yielding (`yieldEveryTriangles > 0`) for responsive browser UI on large assemblies.
 */
async function buildStepAp214Internal(params: {
  parts: BakedCadPart[];
  assemblyName: string;
  fileNameStem?: string;
  extension: StepFileExtension;
  yieldEveryTriangles: number;
  onProgress?: (percent: number) => void;
}): Promise<StepExportResult> {
  const {
    parts,
    assemblyName,
    fileNameStem,
    extension,
    yieldEveryTriangles,
    onProgress,
  } = params;

  const totalInputTriangles = parts.reduce(
    (acc, p) => acc + p.triangleCount,
    0,
  );
  const safeStem = assemblyName.trim() || 'CAD_Assembly';
  const safeFileStem = (fileNameStem ?? safeStem).trim() || safeStem;
  const headerFileName = `${safeFileStem}.${extension}`;
  const isoNow = buildIsoTimestamp();

  const writer = new StepChunkWriter();

  // 1. ISO-10303-21 Clear-Text Exchange Header (STEP AP214 Automotive Design)
  writer.writeLine('ISO-10303-21;');
  writer.writeLine('HEADER;');
  writer.writeLine(
    "FILE_DESCRIPTION(('STEP AP214 3D CAD Model exported by ACCSYS'),'2;1');",
  );
  writer.writeLine(
    `FILE_NAME(${encodeStepString(headerFileName)},'${isoNow}',('ACCSYS 3D CAD Engineering'),('ACCSYS'),'ACCSYS ISO-10303-214 Exporter','ACCSYS Enterprise','');`,
  );
  writer.writeLine(
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
  );
  writer.writeLine('ENDSEC;');
  writer.writeLine('DATA;');

  // 2. Shared Application Context & Millimetre (mm) Geometric Representation Context
  let nextId = 1;
  const allocId = () => nextId++;

  const appCtxId = allocId(); // #1
  const appProtoId = allocId(); // #2
  const prodCtxId = allocId(); // #3
  const prodDefCtxId = allocId(); // #4
  const lenUnitId = allocId(); // #5
  const angUnitId = allocId(); // #6
  const solidAngUnitId = allocId(); // #7
  const uncertId = allocId(); // #8
  const geomCtxId = allocId(); // #9
  const originPtId = allocId(); // #10
  const dirZId = allocId(); // #11
  const dirXId = allocId(); // #12
  const worldAxisId = allocId(); // #13

  writer.writeLine(
    `#${appCtxId}=APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
  );
  writer.writeLine(
    `#${appProtoId}=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${appCtxId});`,
  );
  writer.writeLine(
    `#${prodCtxId}=PRODUCT_CONTEXT('',#${appCtxId},'mechanical');`,
  );
  writer.writeLine(
    `#${prodDefCtxId}=PRODUCT_DEFINITION_CONTEXT('part definition',#${appCtxId},'design');`,
  );
  writer.writeLine(
    `#${lenUnitId}=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));`,
  );
  writer.writeLine(
    `#${angUnitId}=(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.));`,
  );
  writer.writeLine(
    `#${solidAngUnitId}=(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT());`,
  );
  writer.writeLine(
    `#${uncertId}=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-04),#${lenUnitId},'distance_accuracy_value','confusion accuracy');`,
  );
  writer.writeLine(
    `#${geomCtxId}=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${uncertId})) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lenUnitId},#${angUnitId},#${solidAngUnitId})) REPRESENTATION_CONTEXT('Context3D','3D Mechanical Context in Millimetres'));`,
  );
  writer.writeLine(`#${originPtId}=CARTESIAN_POINT('',(0.,0.,0.));`);
  writer.writeLine(`#${dirZId}=DIRECTION('',(0.,0.,1.));`);
  writer.writeLine(`#${dirXId}=DIRECTION('',(1.,0.,0.));`);
  writer.writeLine(
    `#${worldAxisId}=AXIS2_PLACEMENT_3D('',#${originPtId},#${dirZId},#${dirXId});`,
  );

  // Deduplicated DIRECTION cache across the entire STEP file (quantized to 1e-6)
  const directionCache = new Map<string, number>();
  directionCache.set('0,0,1000000', dirZId);
  directionCache.set('1000000,0,0', dirXId);

  const getOrCreateDirection = (
    dx: number,
    dy: number,
    dz: number,
  ): number => {
    const qx = Math.round(dx * 1e6);
    const qy = Math.round(dy * 1e6);
    const qz = Math.round(dz * 1e6);
    const key = `${qx},${qy},${qz}`;
    const cached = directionCache.get(key);
    if (cached !== undefined) return cached;
    const id = allocId();
    writer.writeLine(
      `#${id}=DIRECTION('',(${formatStepReal(dx, 6)},${formatStepReal(dy, 6)},${formatStepReal(dz, 6)}));`,
    );
    if (directionCache.size < 250_000) {
      directionCache.set(key, id);
    }
    return id;
  };

  // Track duplicate BOM part names so PRODUCT.id stays strictly unique in SOLIDWORKS/CATIA
  const nameCounts = new Map<string, number>();
  for (const p of parts) {
    const baseName = p.name.trim() || 'Part';
    nameCounts.set(baseName, (nameCounts.get(baseName) ?? 0) + 1);
  }
  const seenNames = new Map<string, number>();

  const emittedParts: EmittedPartRecord[] = [];
  let totalEmittedFaces = 0;
  let processedTriangles = 0;
  let nextYieldAt =
    yieldEveryTriangles > 0 ? yieldEveryTriangles : Number.POSITIVE_INFINITY;

  // 3. Emit each visible CAD occurrence as a welded B-Rep SHELL_BASED_SURFACE_MODEL
  for (const part of parts) {
    const pos = part.positions;
    const idx = part.indices;
    const tCount = part.triangleCount;

    // Topological vertex welding at 1e-4 mm (0.1 µm) precision within this part
    const vertexIdMap = new Map<string, number>();
    const weldedVertId = new Int32Array(part.vertexCount);
    const weldedX = new Float64Array(part.vertexCount);
    const weldedY = new Float64Array(part.vertexCount);
    const weldedZ = new Float64Array(part.vertexCount);

    const getWeldedPointId = (vIdx: number): number => {
      const existing = weldedVertId[vIdx];
      if (existing !== 0) return existing;

      const x = pos[vIdx * 3];
      const y = pos[vIdx * 3 + 1];
      const z = pos[vIdx * 3 + 2];
      const qx = Math.round(x * 1e4);
      const qy = Math.round(y * 1e4);
      const qz = Math.round(z * 1e4);
      const key = `${qx},${qy},${qz}`;

      let ptId = vertexIdMap.get(key);
      if (ptId === undefined) {
        ptId = allocId();
        writer.writeLine(
          `#${ptId}=CARTESIAN_POINT('',(${formatStepReal(x, 5)},${formatStepReal(y, 5)},${formatStepReal(z, 5)}));`,
        );
        vertexIdMap.set(key, ptId);
      }

      weldedVertId[vIdx] = ptId;
      weldedX[vIdx] = qx * 1e-4;
      weldedY[vIdx] = qy * 1e-4;
      weldedZ[vIdx] = qz * 1e-4;
      return ptId;
    };

    const coplanarCache = new Map<string, CachedPlane>();
    const faceIds: number[] = [];

    for (let t = 0; t < tCount; t++) {
      processedTriangles++;
      if (processedTriangles >= nextYieldAt) {
        nextYieldAt = processedTriangles + yieldEveryTriangles;
        if (onProgress && totalInputTriangles > 0) {
          onProgress(
            Math.min(
              98,
              Math.round((processedTriangles / totalInputTriangles) * 95),
            ),
          );
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }

      const i0 = idx[t * 3];
      const i1 = idx[t * 3 + 1];
      const i2 = idx[t * 3 + 2];
      if (i0 === i1 || i1 === i2 || i2 === i0) continue;

      const ax = pos[i0 * 3];
      const ay = pos[i0 * 3 + 1];
      const az = pos[i0 * 3 + 2];
      const bx = pos[i1 * 3];
      const by = pos[i1 * 3 + 1];
      const bz = pos[i1 * 3 + 2];
      const cx = pos[i2 * 3];
      const cy = pos[i2 * 3 + 1];
      const cz = pos[i2 * 3 + 2];

      const abx = bx - ax;
      const aby = by - ay;
      const abz = bz - az;
      const acx = cx - ax;
      const acy = cy - ay;
      const acz = cz - az;

      // Right-hand cross product N = AB x AC
      const crx = aby * acz - abz * acy;
      const cry = abz * acx - abx * acz;
      const crz = abx * acy - aby * acx;
      const crossLen = Math.hypot(crx, cry, crz);
      const abLen = Math.hypot(abx, aby, abz);

      // Skip zero-area / collinear degenerate triangles
      if (crossLen < 1e-8 || abLen < 1e-6) continue;

      const pt0 = getWeldedPointId(i0);
      const pt1 = getWeldedPointId(i1);
      const pt2 = getWeldedPointId(i2);
      if (pt0 === pt1 || pt1 === pt2 || pt2 === pt0) continue;

      const nx = crx / crossLen;
      const ny = cry / crossLen;
      const nz = crz / crossLen;

      const wx0 = weldedX[i0];
      const wy0 = weldedY[i0];
      const wz0 = weldedZ[i0];
      const wx1 = weldedX[i1];
      const wy1 = weldedY[i1];
      const wz1 = weldedZ[i1];
      const wx2 = weldedX[i2];
      const wy2 = weldedY[i2];
      const wz2 = weldedZ[i2];

      // Check coplanar PLANE cache (verified mathematically against 5e-4 mm tolerance)
      const planeDist = nx * wx0 + ny * wy0 + nz * wz0;
      const planeKey = `${Math.round(nx * 1e4)},${Math.round(ny * 1e4)},${Math.round(nz * 1e4)},${Math.round(planeDist * 1e3)}`;
      let planeId = 0;

      const cand = coplanarCache.get(planeKey);
      if (cand !== undefined) {
        const dotN = nx * cand.nx + ny * cand.ny + nz * cand.nz;
        if (dotN > 0.99995) {
          const d0 = Math.abs(
            (wx0 - cand.ox) * cand.nx +
              (wy0 - cand.oy) * cand.ny +
              (wz0 - cand.oz) * cand.nz,
          );
          const d1 = Math.abs(
            (wx1 - cand.ox) * cand.nx +
              (wy1 - cand.oy) * cand.ny +
              (wz1 - cand.oz) * cand.nz,
          );
          const d2 = Math.abs(
            (wx2 - cand.ox) * cand.nx +
              (wy2 - cand.oy) * cand.ny +
              (wz2 - cand.oz) * cand.nz,
          );
          if (d0 < 5e-4 && d1 < 5e-4 && d2 < 5e-4) {
            planeId = cand.planeId;
          }
        }
      }

      if (planeId === 0) {
        // Recompute exact normal & orthogonal ref direction from welded vertices
        const wabx = wx1 - wx0;
        const waby = wy1 - wy0;
        const wabz = wz1 - wz0;
        const wacx = wx2 - wx0;
        const wacy = wy2 - wy0;
        const wacz = wz2 - wz0;
        const wcrx = waby * wacz - wabz * wacy;
        const wcry = wabz * wacx - wabx * wacz;
        const wcrz = wabx * wacy - waby * wacx;
        const wcrLen = Math.hypot(wcrx, wcry, wcrz);
        const wabLen = Math.hypot(wabx, waby, wabz);
        if (wcrLen < 1e-9 || wabLen < 1e-7) continue;

        const enx = wcrx / wcrLen;
        const eny = wcry / wcrLen;
        const enz = wcrz / wcrLen;
        const erx = wabx / wabLen;
        const ery = waby / wabLen;
        const erz = wabz / wabLen;

        const dirNId = getOrCreateDirection(enx, eny, enz);
        const dirRefId = getOrCreateDirection(erx, ery, erz);
        const axisId = allocId();
        planeId = allocId();
        writer.writeLine(
          `#${axisId}=AXIS2_PLACEMENT_3D('',#${pt0},#${dirNId},#${dirRefId});`,
        );
        writer.writeLine(`#${planeId}=PLANE('',#${axisId});`);

        if (coplanarCache.size < 150_000) {
          coplanarCache.set(planeKey, {
            planeId,
            ox: wx0,
            oy: wy0,
            oz: wz0,
            nx: enx,
            ny: eny,
            nz: enz,
          });
        }
      }

      const loopId = allocId();
      const boundId = allocId();
      const faceId = allocId();
      writer.writeLine(`#${loopId}=POLY_LOOP('',(#${pt0},#${pt1},#${pt2}));`);
      writer.writeLine(`#${boundId}=FACE_OUTER_BOUND('',#${loopId},.T.);`);
      writer.writeLine(
        `#${faceId}=FACE_SURFACE('',(#${boundId}),#${planeId},.T.);`,
      );
      faceIds.push(faceId);
    }

    if (faceIds.length === 0) {
      continue;
    }
    totalEmittedFaces += faceIds.length;

    const baseName = part.name.trim() || `Part_${emittedParts.length + 1}`;
    const dupIdx = (seenNames.get(baseName) ?? 0) + 1;
    seenNames.set(baseName, dupIdx);
    const isDup = (nameCounts.get(baseName) ?? 1) > 1;
    const uniqueProdCode = isDup ? `${baseName}_${dupIdx}` : baseName;

    const encodedLabel = encodeStepString(baseName);
    const encodedCode = encodeStepString(uniqueProdCode);

    // Emit OPEN_SHELL with line-wrapped face IDs (<= 12 IDs per line so line length stays <= 120 chars)
    const shellId = allocId();
    writer.write(`#${shellId}=OPEN_SHELL(${encodedLabel},(`);
    for (let f = 0; f < faceIds.length; f++) {
      if (f > 0) {
        writer.write(f % 12 === 0 ? ',\n' : ',');
      }
      writer.write(`#${faceIds[f]}`);
    }
    writer.writeLine('));');

    const shellModelId = allocId();
    const shapeRepId = allocId();
    const productId = allocId();
    const prodFormId = allocId();
    const productDefId = allocId();
    const prodDefShapeId = allocId();
    const shapeDefRepId = allocId();

    writer.writeLine(
      `#${shellModelId}=SHELL_BASED_SURFACE_MODEL(${encodedLabel},(#${shellId}));`,
    );
    writer.writeLine(
      `#${shapeRepId}=MANIFOLD_SURFACE_SHAPE_REPRESENTATION(${encodedLabel},(#${shellModelId},#${worldAxisId}),#${geomCtxId});`,
    );
    writer.writeLine(
      `#${productId}=PRODUCT(${encodedCode},${encodedLabel},'',(#${prodCtxId}));`,
    );
    writer.writeLine(
      `#${prodFormId}=PRODUCT_DEFINITION_FORMATION('1','',#${productId});`,
    );
    writer.writeLine(
      `#${productDefId}=PRODUCT_DEFINITION('design','',#${prodFormId},#${prodDefCtxId});`,
    );
    writer.writeLine(
      `#${prodDefShapeId}=PRODUCT_DEFINITION_SHAPE('','',#${productDefId});`,
    );
    writer.writeLine(
      `#${shapeDefRepId}=SHAPE_DEFINITION_REPRESENTATION(#${prodDefShapeId},#${shapeRepId});`,
    );

    emittedParts.push({
      productId,
      productDefId,
      shapeRepId,
      shellModelId,
      partName: baseName,
      dominantColor: part.dominantColor,
    });
  }

  if (emittedParts.length === 0) {
    throw new Error(
      '所選零件未包含有效非退化 3D 三角面，無法匯出 STEP 幾何實體。',
    );
  }

  // 4. Root Assembly Product Hierarchy (when >= 2 visible parts are exported)
  const allProductIds: number[] = [];

  if (emittedParts.length > 1) {
    const rootProdId = allocId();
    const rootFormId = allocId();
    const rootDefId = allocId();
    const rootShapeId = allocId();
    const rootRepId = allocId();
    const rootSdrId = allocId();
    const identityXformId = allocId();

    let rootCode = safeStem;
    if (seenNames.has(rootCode)) {
      rootCode = `${safeStem}_Assembly`;
    }
    const encodedRootCode = encodeStepString(rootCode);
    const encodedRootName = encodeStepString(safeStem);

    writer.writeLine(
      `#${rootProdId}=PRODUCT(${encodedRootCode},${encodedRootName},'',(#${prodCtxId}));`,
    );
    writer.writeLine(
      `#${rootFormId}=PRODUCT_DEFINITION_FORMATION('1','',#${rootProdId});`,
    );
    writer.writeLine(
      `#${rootDefId}=PRODUCT_DEFINITION('design','',#${rootFormId},#${prodDefCtxId});`,
    );
    writer.writeLine(
      `#${rootShapeId}=PRODUCT_DEFINITION_SHAPE('','',#${rootDefId});`,
    );
    writer.writeLine(
      `#${rootRepId}=SHAPE_REPRESENTATION(${encodedRootName},(#${worldAxisId}),#${geomCtxId});`,
    );
    writer.writeLine(
      `#${rootSdrId}=SHAPE_DEFINITION_REPRESENTATION(#${rootShapeId},#${rootRepId});`,
    );
    writer.writeLine(
      `#${identityXformId}=ITEM_DEFINED_TRANSFORMATION('','',#${worldAxisId},#${worldAxisId});`,
    );

    allProductIds.push(rootProdId);

    for (let i = 0; i < emittedParts.length; i++) {
      const child = emittedParts[i];
      allProductIds.push(child.productId);

      const relId = allocId();
      const nauoId = allocId();
      const nauoShapeId = allocId();
      const cdsrId = allocId();
      const instRef = encodeStepString(`NAUO_${i + 1}`);
      const instName = encodeStepString(child.partName);

      writer.writeLine(
        `#${relId}=(REPRESENTATION_RELATIONSHIP('','',#${rootRepId},#${child.shapeRepId}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#${identityXformId}) SHAPE_REPRESENTATION_RELATIONSHIP());`,
      );
      writer.writeLine(
        `#${nauoId}=NEXT_ASSEMBLY_USAGE_OCCURRENCE(${instRef},${instName},'',#${rootDefId},#${child.productDefId},$);`,
      );
      writer.writeLine(
        `#${nauoShapeId}=PRODUCT_DEFINITION_SHAPE('','',#${nauoId});`,
      );
      writer.writeLine(
        `#${cdsrId}=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#${relId},#${nauoShapeId});`,
      );
    }
  } else {
    allProductIds.push(emittedParts[0].productId);
  }

  // 5. Product Category Declaration (mandatory for strict CATIA / NX AP214 conformance)
  const prodCatId = allocId();
  writer.write(`#${prodCatId}=PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(`);
  for (let i = 0; i < allProductIds.length; i++) {
    if (i > 0) {
      writer.write(i % 12 === 0 ? ',\n' : ',');
    }
    writer.write(`#${allProductIds[i]}`);
  }
  writer.writeLine('));');

  // 6. Per-Part Surface RGB Presentation Styling (STEP AP214 Mechanical Design Presentation)
  const styleAssignmentCache = new Map<string, number>();
  const styledItemIds: number[] = [];

  for (const child of emittedParts) {
    const r = clamp01(child.dominantColor[0]);
    const g = clamp01(child.dominantColor[1]);
    const b = clamp01(child.dominantColor[2]);
    const colorKey = `${Math.round(r * 1000)},${Math.round(g * 1000)},${Math.round(b * 1000)}`;

    let styleAssignId = styleAssignmentCache.get(colorKey);
    if (styleAssignId === undefined) {
      const colId = allocId();
      const fillColId = allocId();
      const fillStyleId = allocId();
      const surfFillId = allocId();
      const sideStyleId = allocId();
      const usageId = allocId();
      styleAssignId = allocId();

      writer.writeLine(
        `#${colId}=COLOUR_RGB('',${formatStepReal(r, 4)},${formatStepReal(g, 4)},${formatStepReal(b, 4)});`,
      );
      writer.writeLine(`#${fillColId}=FILL_AREA_STYLE_COLOUR('',#${colId});`);
      writer.writeLine(`#${fillStyleId}=FILL_AREA_STYLE('',(#${fillColId}));`);
      writer.writeLine(`#${surfFillId}=SURFACE_STYLE_FILL_AREA(#${fillStyleId});`);
      writer.writeLine(
        `#${sideStyleId}=SURFACE_SIDE_STYLE('',(#${surfFillId}));`,
      );
      writer.writeLine(
        `#${usageId}=SURFACE_STYLE_USAGE(.BOTH.,#${sideStyleId});`,
      );
      writer.writeLine(
        `#${styleAssignId}=PRESENTATION_STYLE_ASSIGNMENT((#${usageId}));`,
      );
      styleAssignmentCache.set(colorKey, styleAssignId);
    }

    const styledId = allocId();
    writer.writeLine(
      `#${styledId}=STYLED_ITEM('',(#${styleAssignId}),#${child.shellModelId});`,
    );
    styledItemIds.push(styledId);
  }

  if (styledItemIds.length > 0) {
    const mdgprId = allocId();
    writer.write(
      `#${mdgprId}=MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(`,
    );
    for (let i = 0; i < styledItemIds.length; i++) {
      if (i > 0) {
        writer.write(i % 12 === 0 ? ',\n' : ',');
      }
      writer.write(`#${styledItemIds[i]}`);
    }
    writer.writeLine(`),#${geomCtxId});`);
  }

  writer.writeLine('ENDSEC;');
  writer.writeLine('END-ISO-10303-21;');

  if (onProgress) {
    onProgress(100);
  }

  const finished = writer.finish('application/step');
  return {
    bytes: finished.bytes,
    blob: finished.blob,
    byteLength: finished.byteLength,
    emittedFaceCount: totalEmittedFaces,
    emittedPartCount: emittedParts.length,
  };
}

/**
 * Asynchronous STEP AP214 (`.stp` / `.step`) exporter with cooperative main-thread yielding
 * so multi-hundred-thousand-triangle CAD exports keep browser UI responsive.
 */
export async function exportBakedPartsToStepAsync(params: {
  parts: BakedCadPart[];
  assemblyName: string;
  fileNameStem?: string;
  extension?: StepFileExtension;
  yieldEveryTriangles?: number;
  onProgress?: (percent: number) => void;
}): Promise<StepExportResult> {
  return buildStepAp214Internal({
    parts: params.parts,
    assemblyName: params.assemblyName,
    fileNameStem: params.fileNameStem,
    extension: params.extension ?? 'stp',
    yieldEveryTriangles: params.yieldEveryTriangles ?? 25_000,
    onProgress: params.onProgress,
  });
}
