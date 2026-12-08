import { strToU8, zipSync } from 'fflate';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import * as THREE from 'three';
import { USDZExporter } from 'three/examples/jsm/exporters/USDZExporter.js';
import { buildStandaloneCadHtml } from './export-standalone-html';
import {
  exportBakedPartsToStepAsync,
  type StepExportResult,
  type StepFileExtension,
} from './export-step';
import { transformPointMat4 } from './matrix';
import type {
  CadExportFormat,
  CadMeasurement,
  CadModel,
  CadSectionPlaneState,
  Mat4Tuple,
  UpAxis,
} from './types';

export type BakedCadPart = {
  occurrenceId: string;
  name: string;
  /** World-space positions in millimetres (length = vertexCount * 3). */
  positions: Float32Array;
  /** World-space unit normals (length = vertexCount * 3). */
  normals: Float32Array;
  /** Per-vertex sRGB colors 0..1 (length = vertexCount * 3). */
  colors: Float32Array;
  /** Triangle indices with corrected CCW winding (length = triangleCount * 3). */
  indices: Uint32Array;
  /** Dominant sRGB color [r, g, b] in 0..1 for formats using per-object materials (3MF / USDZ). */
  dominantColor: [number, number, number];
  vertexCount: number;
  triangleCount: number;
};

export type CadExportArtifact = {
  bytes: Uint8Array;
  /** Pre-chunked Blob for streaming large CAD exports without contiguous ArrayBuffer limits. */
  blob?: Blob;
  /** Total exported byte count across `blob` or `bytes`. */
  byteLength?: number;
  mimeType: string;
  extension: CadExportFormat;
  suggestedFileName: string;
};

function determinant3x3(m: Mat4Tuple): number {
  const m00 = m[0], m01 = m[4], m02 = m[8];
  const m10 = m[1], m11 = m[5], m12 = m[9];
  const m20 = m[2], m21 = m[6], m22 = m[10];
  return (
    m00 * (m11 * m22 - m12 * m21) -
    m01 * (m10 * m22 - m12 * m20) +
    m02 * (m10 * m21 - m11 * m20)
  );
}

function transformAndNormalizeNormal(
  m: Mat4Tuple,
  nx: number,
  ny: number,
  nz: number,
): [number, number, number] {
  // Upper-left 3x3 normal transform (handles rigid + uniform scale; renormalized)
  const rx = m[0] * nx + m[4] * ny + m[8] * nz;
  const ry = m[1] * nx + m[5] * ny + m[9] * nz;
  const rz = m[2] * nx + m[6] * ny + m[10] * nz;
  const len = Math.hypot(rx, ry, rz);
  if (len < 1e-9) return [0, 0, 1];
  return [rx / len, ry / len, rz / len];
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.8;
  return Math.max(0, Math.min(1, v));
}

function sanitizeObjGroupName(raw: string): string {
  const cleaned = raw.replace(/[\r\n\t]+/g, '_').trim();
  return cleaned.replace(/\s+/g, '_') || 'Part';
}

function escapeXmlAttr(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function rgbToHexUpper(rgbVal: [number, number, number]): string {
  const r = Math.round(clamp01(rgbVal[0]) * 255)
    .toString(16)
    .padStart(2, '0');
  const g = Math.round(clamp01(rgbVal[1]) * 255)
    .toString(16)
    .padStart(2, '0');
  const b = Math.round(clamp01(rgbVal[2]) * 255)
    .toString(16)
    .padStart(2, '0');
  return `#${r}${g}${b}`.toUpperCase();
}

/**
 * Resolves all visible assembly occurrences into world-space millimetre triangle meshes
 * so exported CAD/3D files reflect the exact BOM visibility / isolate filter.
 */
export function collectBakedVisibleParts(
  model: CadModel,
  visibleOccurrenceIds?: ReadonlySet<string>,
): BakedCadPart[] {
  const parts: BakedCadPart[] = [];

  for (const occ of model.occurrences) {
    if (visibleOccurrenceIds && !visibleOccurrenceIds.has(occ.id)) {
      continue;
    }
    const proto = model.prototypes[occ.prototypeId];
    if (!proto || proto.triangleCount === 0 || proto.vertexCount === 0) {
      continue;
    }

    const vCount = proto.vertexCount;
    const tCount = proto.triangleCount;
    const positions = new Float32Array(vCount * 3);
    const normals = new Float32Array(vCount * 3);
    const colors = new Float32Array(vCount * 3);
    const ov = occ.overrideColor;
    const flipWinding = determinant3x3(occ.worldMatrix) < 0;

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;

    for (let v = 0; v < vCount; v++) {
      const v3 = v * 3;
      const wp = transformPointMat4(
        occ.worldMatrix,
        proto.positions[v3],
        proto.positions[v3 + 1],
        proto.positions[v3 + 2],
      );
      positions[v3] = wp[0];
      positions[v3 + 1] = wp[1];
      positions[v3 + 2] = wp[2];

      const wn = transformAndNormalizeNormal(
        occ.worldMatrix,
        proto.normals[v3],
        proto.normals[v3 + 1],
        proto.normals[v3 + 2],
      );
      normals[v3] = flipWinding ? -wn[0] : wn[0];
      normals[v3 + 1] = flipWinding ? -wn[1] : wn[1];
      normals[v3 + 2] = flipWinding ? -wn[2] : wn[2];

      const cr = ov ? clamp01(ov[0]) : clamp01(proto.colors[v3]);
      const cg = ov ? clamp01(ov[1]) : clamp01(proto.colors[v3 + 1]);
      const cb = ov ? clamp01(ov[2]) : clamp01(proto.colors[v3 + 2]);
      colors[v3] = cr;
      colors[v3 + 1] = cg;
      colors[v3 + 2] = cb;
      sumR += cr;
      sumG += cg;
      sumB += cb;
    }

    const indices = new Uint32Array(tCount * 3);
    if (!flipWinding) {
      indices.set(proto.indices.subarray(0, tCount * 3));
    } else {
      for (let t = 0; t < tCount; t++) {
        indices[t * 3] = proto.indices[t * 3];
        indices[t * 3 + 1] = proto.indices[t * 3 + 2];
        indices[t * 3 + 2] = proto.indices[t * 3 + 1];
      }
    }

    parts.push({
      occurrenceId: occ.id,
      name: occ.name,
      positions,
      normals,
      colors,
      indices,
      dominantColor: [sumR / vCount, sumG / vCount, sumB / vCount],
      vertexCount: vCount,
      triangleCount: tCount,
    });
  }

  if (parts.length === 0) {
    throw new Error('目前沒有任何可見零件可供匯出，請先於 BOM 零件樹顯示至少一個零件。');
  }

  return parts;
}

/**
 * 1. Binary STL Exporter (units: mm, with 15-bit VisCAM RGB attribute bytes).
 */
export function exportModelToBinaryStl(
  model: CadModel,
  visibleOccurrenceIds?: ReadonlySet<string>,
): Uint8Array {
  const parts = collectBakedVisibleParts(model, visibleOccurrenceIds);
  const totalTris = parts.reduce((acc, p) => acc + p.triangleCount, 0);

  const buf = new ArrayBuffer(84 + totalTris * 50);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);

  const headerBytes = strToU8(
    'ACCSYS 3D CAD Binary STL Export (units: millimeter)',
  );
  u8.set(headerBytes.subarray(0, Math.min(headerBytes.length, 80)), 0);
  dv.setUint32(80, totalTris, true);

  let offset = 84;
  for (const part of parts) {
    const { positions, colors, indices, triangleCount } = part;
    for (let t = 0; t < triangleCount; t++) {
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];

      const x0 = positions[i0 * 3], y0 = positions[i0 * 3 + 1], z0 = positions[i0 * 3 + 2];
      const x1 = positions[i1 * 3], y1 = positions[i1 * 3 + 1], z1 = positions[i1 * 3 + 2];
      const x2 = positions[i2 * 3], y2 = positions[i2 * 3 + 1], z2 = positions[i2 * 3 + 2];

      const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
      const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-9) {
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
      }

      dv.setFloat32(offset, nx, true);
      dv.setFloat32(offset + 4, ny, true);
      dv.setFloat32(offset + 8, nz, true);

      dv.setFloat32(offset + 12, x0, true);
      dv.setFloat32(offset + 16, y0, true);
      dv.setFloat32(offset + 20, z0, true);

      dv.setFloat32(offset + 24, x1, true);
      dv.setFloat32(offset + 28, y1, true);
      dv.setFloat32(offset + 32, z1, true);

      dv.setFloat32(offset + 36, x2, true);
      dv.setFloat32(offset + 40, y2, true);
      dv.setFloat32(offset + 44, z2, true);

      const r5 = Math.round(colors[i0 * 3] * 31) & 0x1f;
      const g5 = Math.round(colors[i0 * 3 + 1] * 31) & 0x1f;
      const b5 = Math.round(colors[i0 * 3 + 2] * 31) & 0x1f;
      const attr = 0x8000 | (r5 << 10) | (g5 << 5) | b5;
      dv.setUint16(offset + 48, attr, true);

      offset += 50;
    }
  }

  return u8;
}

/**
 * 2. Wavefront OBJ Exporter (units: mm, preserving named part objects `o`, normals `vn`, and per-vertex RGB).
 */
export function exportModelToObj(
  model: CadModel,
  visibleOccurrenceIds?: ReadonlySet<string>,
): Uint8Array {
  const parts = collectBakedVisibleParts(model, visibleOccurrenceIds);
  const lines: string[] = [
    '# ACCSYS 3D CAD Wavefront OBJ Export',
    `# Source: ${model.fileName.replace(/[\r\n]+/g, ' ')}`,
    '# Units: millimeter',
    '',
  ];

  let globalVertexOffset = 1;
  for (let pIdx = 0; pIdx < parts.length; pIdx++) {
    const part = parts[pIdx];
    lines.push(`o ${sanitizeObjGroupName(part.name)}_${pIdx + 1}`);

    for (let v = 0; v < part.vertexCount; v++) {
      const v3 = v * 3;
      lines.push(
        `v ${part.positions[v3].toFixed(4)} ${part.positions[v3 + 1].toFixed(4)} ${part.positions[v3 + 2].toFixed(4)} ${part.colors[v3].toFixed(3)} ${part.colors[v3 + 1].toFixed(3)} ${part.colors[v3 + 2].toFixed(3)}`,
      );
    }

    for (let v = 0; v < part.vertexCount; v++) {
      const v3 = v * 3;
      lines.push(
        `vn ${part.normals[v3].toFixed(4)} ${part.normals[v3 + 1].toFixed(4)} ${part.normals[v3 + 2].toFixed(4)}`,
      );
    }

    for (let t = 0; t < part.triangleCount; t++) {
      const a = globalVertexOffset + part.indices[t * 3];
      const b = globalVertexOffset + part.indices[t * 3 + 1];
      const c = globalVertexOffset + part.indices[t * 3 + 2];
      lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
    }

    lines.push('');
    globalVertexOffset += part.vertexCount;
  }

  return strToU8(lines.join('\n'));
}

/**
 * 3. Binary Little-Endian PLY Exporter (units: mm, with float32 positions + normals + uint8 sRGB colors).
 */
export function exportModelToBinaryPly(
  model: CadModel,
  visibleOccurrenceIds?: ReadonlySet<string>,
): Uint8Array {
  const parts = collectBakedVisibleParts(model, visibleOccurrenceIds);
  const totalVertices = parts.reduce((acc, p) => acc + p.vertexCount, 0);
  const totalFaces = parts.reduce((acc, p) => acc + p.triangleCount, 0);

  const header = [
    'ply',
    'format binary_little_endian 1.0',
    'comment ACCSYS 3D CAD Export (units: millimeter)',
    `element vertex ${totalVertices}`,
    'property float x',
    'property float y',
    'property float z',
    'property float nx',
    'property float ny',
    'property float nz',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    `element face ${totalFaces}`,
    'property list uchar uint vertex_indices',
    'end_header\n',
  ].join('\n');

  const headerBytes = strToU8(header);
  // Each vertex: 6 * 4 (24 bytes float32) + 3 * 1 (3 bytes uchar RGB) = 27 bytes
  // Each triangle face: 1 byte count (3) + 3 * 4 (12 bytes uint32) = 13 bytes
  const bodyByteLength = totalVertices * 27 + totalFaces * 13;
  const buf = new ArrayBuffer(headerBytes.byteLength + bodyByteLength);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);

  u8.set(headerBytes, 0);
  let offset = headerBytes.byteLength;

  for (const part of parts) {
    for (let v = 0; v < part.vertexCount; v++) {
      const v3 = v * 3;
      dv.setFloat32(offset, part.positions[v3], true);
      dv.setFloat32(offset + 4, part.positions[v3 + 1], true);
      dv.setFloat32(offset + 8, part.positions[v3 + 2], true);
      dv.setFloat32(offset + 12, part.normals[v3], true);
      dv.setFloat32(offset + 16, part.normals[v3 + 1], true);
      dv.setFloat32(offset + 20, part.normals[v3 + 2], true);
      u8[offset + 24] = Math.round(part.colors[v3] * 255);
      u8[offset + 25] = Math.round(part.colors[v3 + 1] * 255);
      u8[offset + 26] = Math.round(part.colors[v3 + 2] * 255);
      offset += 27;
    }
  }

  let baseVertex = 0;
  for (const part of parts) {
    for (let t = 0; t < part.triangleCount; t++) {
      u8[offset] = 3;
      dv.setUint32(offset + 1, baseVertex + part.indices[t * 3], true);
      dv.setUint32(offset + 5, baseVertex + part.indices[t * 3 + 1], true);
      dv.setUint32(offset + 9, baseVertex + part.indices[t * 3 + 2], true);
      offset += 13;
    }
    baseVertex += part.vertexCount;
  }

  return u8;
}

/**
 * 4. 3MF (3D Manufacturing Format v1.2.3) Exporter — OPC ZIP package with `unit="millimeter"`,
 * part object names, and `<basematerials>` sRGB colors for additive manufacturing slicers.
 */
export function exportModelTo3mf(
  model: CadModel,
  visibleOccurrenceIds?: ReadonlySet<string>,
): Uint8Array {
  const parts = collectBakedVisibleParts(model, visibleOccurrenceIds);

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

  const baseMaterialLines = parts.map(
    (p, idx) =>
      `      <base name="${escapeXmlAttr(p.name || `Part_${idx + 1}`)}" displaycolor="${rgbToHexUpper(p.dominantColor)}"/>`,
  );

  const objectXmlBlocks: string[] = [];
  const buildItemLines: string[] = [];

  parts.forEach((part, idx) => {
    const objId = idx + 2; // id="1" is <basematerials>
    const vLines: string[] = [];
    for (let v = 0; v < part.vertexCount; v++) {
      const v3 = v * 3;
      vLines.push(
        `          <vertex x="${part.positions[v3].toFixed(4)}" y="${part.positions[v3 + 1].toFixed(4)}" z="${part.positions[v3 + 2].toFixed(4)}"/>`,
      );
    }

    const tLines: string[] = [];
    for (let t = 0; t < part.triangleCount; t++) {
      tLines.push(
        `          <triangle v1="${part.indices[t * 3]}" v2="${part.indices[t * 3 + 1]}" v3="${part.indices[t * 3 + 2]}"/>`,
      );
    }

    objectXmlBlocks.push(`    <object id="${objId}" name="${escapeXmlAttr(part.name)}" type="model" pid="1" pindex="${idx}">
      <mesh>
        <vertices>
${vLines.join('\n')}
        </vertices>
        <triangles>
${tLines.join('\n')}
        </triangles>
      </mesh>
    </object>`);

    buildItemLines.push(`    <item objectid="${objId}"/>`);
  });

  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="zh-TW" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Application">ACCSYS 3D CAD Viewer</metadata>
  <metadata name="Title">${escapeXmlAttr(model.fileName)}</metadata>
  <resources>
    <basematerials id="1">
${baseMaterialLines.join('\n')}
    </basematerials>
${objectXmlBlocks.join('\n')}
  </resources>
  <build>
${buildItemLines.join('\n')}
  </build>
</model>`;

  return zipSync({
    '[Content_Types].xml': strToU8(contentTypesXml),
    '_rels/.rels': strToU8(relsXml),
    '3D/3dmodel.model': strToU8(modelXml),
  });
}

/**
 * 5. glTF 2.0 Binary (`.glb`) Exporter — pure, zero-DOM Khronos glTF 2.0 serializer.
 * Converts millimetre CAD coordinates to glTF's mandated Y-up meter (`× 0.001`) space,
 * preserving every assembly occurrence node name, PBR metallic-roughness material, normals, and vertex colors.
 */
export function exportModelToGlb(
  model: CadModel,
  visibleOccurrenceIds?: ReadonlySet<string>,
  upAxis: UpAxis = model.defaultUpAxis,
): Uint8Array {
  const parts = collectBakedVisibleParts(model, visibleOccurrenceIds);
  const MM_TO_M = 0.001;

  type BufferViewDef = {
    buffer: 0;
    byteOffset: number;
    byteLength: number;
    target?: number;
  };
  type AccessorDef = {
    bufferView: number;
    byteOffset: 0;
    componentType: number;
    count: number;
    type: 'SCALAR' | 'VEC3';
    min?: [number, number, number];
    max?: [number, number, number];
  };

  const bufferViews: BufferViewDef[] = [];
  const accessors: AccessorDef[] = [];
  const meshes: {
    name: string;
    primitives: {
      attributes: { POSITION: number; NORMAL: number; COLOR_0: number };
      indices: number;
      material: 0;
    }[];
  }[] = [];
  const nodes: { name: string; mesh: number }[] = [];
  const binChunks: Uint8Array[] = [];
  let runningBinOffset = 0;

  const appendBinChunk = (rawBytes: Uint8Array, target?: number): number => {
    const byteOffset = runningBinOffset;
    const byteLength = rawBytes.byteLength;
    const pad = (4 - (byteLength % 4)) % 4;
    binChunks.push(rawBytes);
    if (pad > 0) {
      binChunks.push(new Uint8Array(pad));
    }
    runningBinOffset += byteLength + pad;
    const viewIdx = bufferViews.length;
    bufferViews.push(
      target !== undefined
        ? { buffer: 0, byteOffset, byteLength, target }
        : { buffer: 0, byteOffset, byteLength },
    );
    return viewIdx;
  };

  parts.forEach((part, idx) => {
    const posMeters = new Float32Array(part.vertexCount * 3);
    const normYup = new Float32Array(part.vertexCount * 3);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let v = 0; v < part.vertexCount; v++) {
      const v3 = v * 3;
      const cx = part.positions[v3] * MM_TO_M;
      const cy = part.positions[v3 + 1] * MM_TO_M;
      const cz = part.positions[v3 + 2] * MM_TO_M;

      // Rotate Z-up CAD space into glTF Y-up world space: (x, y, z)_cad -> (x, z, -y)_gltf
      const gx = cx;
      const gy = upAxis === 'Z' ? cz : cy;
      const gz = upAxis === 'Z' ? -cy : cz;
      posMeters[v3] = gx;
      posMeters[v3 + 1] = gy;
      posMeters[v3 + 2] = gz;

      if (gx < minX) minX = gx;
      if (gy < minY) minY = gy;
      if (gz < minZ) minZ = gz;
      if (gx > maxX) maxX = gx;
      if (gy > maxY) maxY = gy;
      if (gz > maxZ) maxZ = gz;

      const nx = part.normals[v3];
      const ny = part.normals[v3 + 1];
      const nz = part.normals[v3 + 2];
      normYup[v3] = nx;
      normYup[v3 + 1] = upAxis === 'Z' ? nz : ny;
      normYup[v3 + 2] = upAxis === 'Z' ? -ny : nz;
    }

    const posView = appendBinChunk(
      new Uint8Array(posMeters.buffer, posMeters.byteOffset, posMeters.byteLength),
      34962, // ARRAY_BUFFER
    );
    const posAcc = accessors.length;
    accessors.push({
      bufferView: posView,
      byteOffset: 0,
      componentType: 5126, // FLOAT
      count: part.vertexCount,
      type: 'VEC3',
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });

    const normView = appendBinChunk(
      new Uint8Array(normYup.buffer, normYup.byteOffset, normYup.byteLength),
      34962,
    );
    const normAcc = accessors.length;
    accessors.push({
      bufferView: normView,
      byteOffset: 0,
      componentType: 5126,
      count: part.vertexCount,
      type: 'VEC3',
    });

    const colView = appendBinChunk(
      new Uint8Array(part.colors.buffer, part.colors.byteOffset, part.colors.byteLength),
      34962,
    );
    const colAcc = accessors.length;
    accessors.push({
      bufferView: colView,
      byteOffset: 0,
      componentType: 5126,
      count: part.vertexCount,
      type: 'VEC3',
    });

    const idxView = appendBinChunk(
      new Uint8Array(part.indices.buffer, part.indices.byteOffset, part.indices.byteLength),
      34963, // ELEMENT_ARRAY_BUFFER
    );
    const idxAcc = accessors.length;
    accessors.push({
      bufferView: idxView,
      byteOffset: 0,
      componentType: 5125, // UNSIGNED_INT
      count: part.indices.length,
      type: 'SCALAR',
    });

    meshes.push({
      name: part.name,
      primitives: [
        {
          attributes: {
            POSITION: posAcc,
            NORMAL: normAcc,
            COLOR_0: colAcc,
          },
          indices: idxAcc,
          material: 0,
        },
      ],
    });

    nodes.push({
      name: part.name || `Part_${idx + 1}`,
      mesh: idx,
    });
  });

  const gltfJson = {
    asset: {
      version: '2.0',
      generator: 'ACCSYS 3D CAD Viewer',
    },
    scene: 0,
    scenes: [
      {
        name: model.rootNode.name || 'Assembly',
        nodes: nodes.map((_, idx) => idx),
      },
    ],
    nodes,
    materials: [
      {
        name: 'CAD_VertexColor_PBR',
        doubleSided: true,
        pbrMetallicRoughness: {
          baseColorFactor: [1, 1, 1, 1],
          metallicFactor: 0.14,
          roughnessFactor: 0.44,
        },
      },
    ],
    meshes,
    accessors,
    bufferViews,
    buffers: [{ byteLength: runningBinOffset }],
  };

  let jsonBytes = strToU8(JSON.stringify(gltfJson));
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  if (jsonPad > 0) {
    const padded = new Uint8Array(jsonBytes.byteLength + jsonPad);
    padded.set(jsonBytes, 0);
    padded.fill(0x20, jsonBytes.byteLength); // pad JSON chunk with ASCII spaces per glTF 2.0 spec
    jsonBytes = padded;
  }

  const totalLength = 12 + 8 + jsonBytes.byteLength + 8 + runningBinOffset;
  const outBuf = new ArrayBuffer(totalLength);
  const outU8 = new Uint8Array(outBuf);
  const outDv = new DataView(outBuf);

  // 12-byte GLB header
  outDv.setUint32(0, 0x46546c67, true); // 'glTF'
  outDv.setUint32(4, 2, true); // version 2
  outDv.setUint32(8, totalLength, true);

  // Chunk 0: JSON
  outDv.setUint32(12, jsonBytes.byteLength, true);
  outDv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  outU8.set(jsonBytes, 20);

  // Chunk 1: BIN
  const binHeaderOffset = 20 + jsonBytes.byteLength;
  outDv.setUint32(binHeaderOffset, runningBinOffset, true);
  outDv.setUint32(binHeaderOffset + 4, 0x004e4942, true); // 'BIN\0'

  let cursor = binHeaderOffset + 8;
  for (const chunk of binChunks) {
    outU8.set(chunk, cursor);
    cursor += chunk.byteLength;
  }

  return outU8;
}

/**
 * 6. Apple Quick Look AR (`.usdz`) Exporter via Three.js `USDZExporter`.
 * Scales millimetre CAD parts into USDZ meters (`× 0.001`) with Y-up orientation and per-part PBR materials.
 */
export async function exportModelToUsdz(
  model: CadModel,
  visibleOccurrenceIds?: ReadonlySet<string>,
  upAxis: UpAxis = model.defaultUpAxis,
): Promise<Uint8Array> {
  const parts = collectBakedVisibleParts(model, visibleOccurrenceIds);
  const MM_TO_M = 0.001;
  const scene = new THREE.Scene();

  parts.forEach((part, idx) => {
    const posMeters = new Float32Array(part.vertexCount * 3);
    const normYup = new Float32Array(part.vertexCount * 3);

    for (let v = 0; v < part.vertexCount; v++) {
      const v3 = v * 3;
      const cx = part.positions[v3] * MM_TO_M;
      const cy = part.positions[v3 + 1] * MM_TO_M;
      const cz = part.positions[v3 + 2] * MM_TO_M;
      posMeters[v3] = cx;
      posMeters[v3 + 1] = upAxis === 'Z' ? cz : cy;
      posMeters[v3 + 2] = upAxis === 'Z' ? -cy : cz;

      const nx = part.normals[v3];
      const ny = part.normals[v3 + 1];
      const nz = part.normals[v3 + 2];
      normYup[v3] = nx;
      normYup[v3 + 1] = upAxis === 'Z' ? nz : ny;
      normYup[v3 + 2] = upAxis === 'Z' ? -ny : nz;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(posMeters, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normYup, 3));
    geom.setIndex(new THREE.BufferAttribute(part.indices, 1));

    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(
        part.dominantColor[0],
        part.dominantColor[1],
        part.dominantColor[2],
      ),
      roughness: 0.44,
      metalness: 0.14,
    });

    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = sanitizeObjGroupName(part.name || `Part_${idx + 1}`).replace(
      /[^A-Za-z0-9_]/g,
      '_',
    );
    if (/^\d/.test(mesh.name)) {
      mesh.name = `P_${mesh.name}`;
    }
    scene.add(mesh);
  });

  scene.updateMatrixWorld(true);
  const exporter = new USDZExporter();
  const usdzBytes = await exporter.parseAsync(scene);

  scene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      if (obj.material instanceof THREE.Material) obj.material.dispose();
    }
  });

  return usdzBytes instanceof Uint8Array
    ? usdzBytes
    : new Uint8Array(usdzBytes);
}

function toSafeWinAnsi(text: string): string {
  // Replace non-WinAnsi characters with safe ASCII representation when browser <canvas> isn't available
  return text.replace(/[^\x20-\x7e]/g, '?');
}

function hasNonAscii(text: string): boolean {
  return /[^\x20-\x7e]/.test(text);
}

function rasterizeTextLinePngDataUrl(
  text: string,
  fontSizePt: number,
  colorCss: string,
  bold = false,
): { pngBytes: Uint8Array; widthPt: number; heightPt: number } | null {
  if (typeof document === 'undefined') return null;
  const scale = 2.5;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const fontPx = Math.round(fontSizePt * scale);
  const fontSpec = `${bold ? '700' : '500'} ${fontPx}px "Noto Sans TC", "PingFang TC", -apple-system, sans-serif`;
  ctx.font = fontSpec;
  const metrics = ctx.measureText(text);
  const widthPx = Math.max(Math.ceil(metrics.width) + 8, 16);
  const heightPx = Math.ceil(fontPx * 1.38);

  canvas.width = widthPx;
  canvas.height = heightPx;

  const ctx2 = canvas.getContext('2d');
  if (!ctx2) return null;
  ctx2.font = fontSpec;
  ctx2.fillStyle = colorCss;
  ctx2.textBaseline = 'middle';
  ctx2.fillText(text, 0, heightPx / 2);

  const dataUrl = canvas.toDataURL('image/png');
  const b64 = dataUrl.split(',')[1];
  if (!b64) return null;
  const bin = atob(b64);
  const pngBytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) pngBytes[i] = bin.charCodeAt(i);

  return {
    pngBytes,
    widthPt: widthPx / scale,
    heightPt: heightPx / scale,
  };
}

function decodeDataUrlToBytes(dataUrl: string): Uint8Array | null {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return null;
  const b64 = dataUrl.slice(commaIdx + 1);
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

export type CadPdfReportOptions = {
  model: CadModel;
  visibleOccurrenceCount: number;
  measurements: CadMeasurement[];
  viewportPngDataUrl?: string | null;
};

/**
 * 7. Single-Page A4 Engineering 3D Inspection Sheet PDF (`pdf-lib`).
 * Includes viewport snapshot, bounding box envelope (mm), BOM part/triangle statistics,
 * and point-to-point engineering measurements table (`L`, `dX`, `dY`, `dZ`).
 */
export async function exportModelInspectionPdf(
  options: CadPdfReportOptions,
): Promise<Uint8Array> {
  const { model, visibleOccurrenceCount, measurements, viewportPngDataUrl } =
    options;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`3D CAD Inspection Report - ${model.fileName}`);
  pdfDoc.setCreator('ACCSYS 3D CAD Viewer');

  // A4 Portrait (595.28 x 841.89 pt)
  const PAGE_W = 595.28;
  const PAGE_H = 841.89;
  const MARGIN = 36;
  const CONTENT_W = PAGE_W - MARGIN * 2;
  const page = pdfDoc.addPage([PAGE_W, PAGE_H]);

  const fontSans = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const drawSafeText = async (
    text: string,
    x: number,
    y: number,
    sizePt: number,
    bold: boolean,
    colorRgb: [number, number, number],
    colorCss: string,
  ) => {
    if (hasNonAscii(text)) {
      const raster = rasterizeTextLinePngDataUrl(text, sizePt, colorCss, bold);
      if (raster) {
        const img = await pdfDoc.embedPng(raster.pngBytes);
        page.drawImage(img, {
          x,
          y: y - raster.heightPt * 0.25,
          width: Math.min(raster.widthPt, CONTENT_W - (x - MARGIN)),
          height: raster.heightPt,
        });
        return;
      }
    }
    page.drawText(toSafeWinAnsi(text), {
      x,
      y,
      size: sizePt,
      font: bold ? fontBold : fontSans,
      color: rgb(colorRgb[0], colorRgb[1], colorRgb[2]),
    });
  };

  // Top Header Band
  page.drawRectangle({
    x: MARGIN,
    y: PAGE_H - MARGIN - 48,
    width: CONTENT_W,
    height: 48,
    color: rgb(0.06, 0.09, 0.16), // #0F172A td-blue-dark
  });

  page.drawText('ACCSYS 3D CAD ENGINEERING INSPECTION SHEET', {
    x: MARGIN + 14,
    y: PAGE_H - MARGIN - 20,
    size: 11,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  const timestampIso = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  page.drawText(`Generated locally (Zero Server Upload) | ${timestampIso}`, {
    x: MARGIN + 14,
    y: PAGE_H - MARGIN - 36,
    size: 8.5,
    font: fontMono,
    color: rgb(0.75, 0.82, 0.92),
  });

  // Model Metadata Grid Box
  const metaTopY = PAGE_H - MARGIN - 58;
  const metaBoxH = 74;
  page.drawRectangle({
    x: MARGIN,
    y: metaTopY - metaBoxH,
    width: CONTENT_W,
    height: metaBoxH,
    color: rgb(0.97, 0.98, 0.99),
    borderColor: rgb(0.8, 0.84, 0.88),
    borderWidth: 0.8,
  });

  await drawSafeText(
    `File: ${model.fileName} (${model.format.toUpperCase()})`,
    MARGIN + 12,
    metaTopY - 18,
    10,
    true,
    [0.06, 0.09, 0.16],
    '#0F172A',
  );

  const [sx, sy, sz] = model.bounds.size;
  page.drawText(
    `Envelope (X x Y x Z): ${sx.toFixed(2)} x ${sy.toFixed(2)} x ${sz.toFixed(2)} mm   |   Diagonal: ${model.bounds.diagonal.toFixed(2)} mm`,
    {
      x: MARGIN + 12,
      y: metaTopY - 37,
      size: 9,
      font: fontMono,
      color: rgb(0.08, 0.37, 0.94), // #155EEF td-blue
    },
  );

  page.drawText(
    `Visible Parts: ${visibleOccurrenceCount}/${model.stats.occurrenceCount}   |   Unique Prototypes: ${model.stats.uniquePrototypeCount}   |   Triangles: ${model.stats.totalTriangles.toLocaleString()}`,
    {
      x: MARGIN + 12,
      y: metaTopY - 55,
      size: 8.5,
      font: fontMono,
      color: rgb(0.32, 0.38, 0.46),
    },
  );

  // Viewport Snapshot Frame
  const snapTopY = metaTopY - metaBoxH - 12;
  const snapBoxH = 340;
  page.drawRectangle({
    x: MARGIN,
    y: snapTopY - snapBoxH,
    width: CONTENT_W,
    height: snapBoxH,
    color: rgb(1, 1, 1),
    borderColor: rgb(0.8, 0.84, 0.88),
    borderWidth: 0.8,
  });

  if (viewportPngDataUrl) {
    const pngBytes = decodeDataUrlToBytes(viewportPngDataUrl);
    if (pngBytes && pngBytes.byteLength > 8) {
      const embedded = await pdfDoc.embedPng(pngBytes);
      const pad = 10;
      const availW = CONTENT_W - pad * 2;
      const availH = snapBoxH - pad * 2;
      const scale = Math.min(availW / embedded.width, availH / embedded.height);
      const drawW = embedded.width * scale;
      const drawH = embedded.height * scale;
      page.drawImage(embedded, {
        x: MARGIN + (CONTENT_W - drawW) / 2,
        y: snapTopY - snapBoxH + (snapBoxH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    }
  } else {
    page.drawText(
      '[ 3D Viewport Snapshot Placeholder - Generated in Headless / Batch Mode ]',
      {
        x: MARGIN + 80,
        y: snapTopY - snapBoxH / 2,
        size: 9.5,
        font: fontMono,
        color: rgb(0.45, 0.5, 0.58),
      },
    );
  }

  // Point-to-Point Engineering Measurements Table
  let cursorY = snapTopY - snapBoxH - 22;
  page.drawText(
    `POINT-TO-POINT ENGINEERING MEASUREMENTS (${measurements.length})`,
    {
      x: MARGIN,
      y: cursorY,
      size: 9.5,
      font: fontBold,
      color: rgb(0.06, 0.09, 0.16),
    },
  );

  cursorY -= 16;
  page.drawRectangle({
    x: MARGIN,
    y: cursorY - 6,
    width: CONTENT_W,
    height: 18,
    color: rgb(0.94, 0.96, 0.98),
  });
  page.drawText(
    'ID     Distance (L)       dX (mm)     dY (mm)     dZ (mm)     Parts (P1 -> P2)',
    {
      x: MARGIN + 8,
      y: cursorY,
      size: 8,
      font: fontMono,
      color: rgb(0.2, 0.25, 0.33),
    },
  );

  if (measurements.length === 0) {
    cursorY -= 20;
    page.drawText(
      'No active point-to-point measurements recorded at export time.',
      {
        x: MARGIN + 8,
        y: cursorY,
        size: 8.5,
        font: fontSans,
        color: rgb(0.42, 0.47, 0.55),
      },
    );
  } else {
    const maxRows = Math.min(measurements.length, 11);
    for (let i = 0; i < maxRows; i++) {
      const m = measurements[i];
      cursorY -= 17;
      const rowMetric = `${m.label.padEnd(6)} ${(m.distanceMm.toFixed(2) + ' mm').padEnd(18)} ${m.deltaMm[0].toFixed(2).padEnd(11)} ${m.deltaMm[1].toFixed(2).padEnd(11)} ${m.deltaMm[2].toFixed(2).padEnd(11)} `;
      page.drawText(rowMetric, {
        x: MARGIN + 8,
        y: cursorY,
        size: 8,
        font: fontMono,
        color: rgb(0.06, 0.09, 0.16),
      });

      const partPair = `${m.part1Name} -> ${m.part2Name}`.slice(0, 34);
      await drawSafeText(
        partPair,
        MARGIN + 8 + 305,
        cursorY,
        8,
        false,
        [0.3, 0.35, 0.43],
        '#475569',
      );
    }
  }

  return pdfDoc.save();
}

export function exportModelToStandaloneHtml(params: {
  model: CadModel;
  visibleOccurrenceIds?: ReadonlySet<string>;
  upAxis?: UpAxis;
  sectionPlane?: CadSectionPlaneState;
  measurements?: CadMeasurement[];
}): Uint8Array {
  const parts = collectBakedVisibleParts(
    params.model,
    params.visibleOccurrenceIds,
  );
  return buildStandaloneCadHtml({
    model: params.model,
    parts,
    upAxis: params.upAxis,
    sectionPlane: params.sectionPlane,
    measurements: params.measurements,
  });
}

/**
 * 8. ISO 10303-214 (STEP AP214 `.stp` / `.step`) B-Rep Surface & Assembly Exporter.
 * Preserves 1:1 millimetre units, BOM assembly product hierarchy, CJK Unicode names (`\X2\...\X0\`),
 * welded topological vertices, coplanar PLANE sharing, and per-part surface RGB styling.
 */
export async function exportModelToStep(params: {
  model: CadModel;
  visibleOccurrenceIds?: ReadonlySet<string>;
  extension?: StepFileExtension;
  onProgress?: (percent: number) => void;
}): Promise<StepExportResult> {
  const parts = collectBakedVisibleParts(
    params.model,
    params.visibleOccurrenceIds,
  );
  const fileNameStem =
    params.model.fileName.replace(/\.[^.]+$/, '') || 'CAD_Assembly';
  const assemblyName =
    params.model.rootNode.name.trim() || fileNameStem || 'CAD_Assembly';
  return exportBakedPartsToStepAsync({
    parts,
    assemblyName,
    fileNameStem,
    extension: params.extension ?? 'stp',
    onProgress: params.onProgress,
  });
}

/**
 * Unified dispatcher returning `{ bytes, blob, byteLength, mimeType, extension, suggestedFileName }`
 * for all 10 client-side CAD/3D & offline HTML export formats.
 */
export async function exportCadModel(params: {
  format: CadExportFormat;
  model: CadModel;
  visibleOccurrenceIds?: ReadonlySet<string>;
  upAxis?: UpAxis;
  sectionPlane?: CadSectionPlaneState;
  measurements?: CadMeasurement[];
  viewportPngDataUrl?: string | null;
  onProgress?: (percent: number) => void;
}): Promise<CadExportArtifact> {
  const {
    format,
    model,
    visibleOccurrenceIds,
    upAxis = model.defaultUpAxis,
    sectionPlane,
    measurements = [],
    viewportPngDataUrl = null,
    onProgress,
  } = params;

  const stem = model.fileName.replace(/\.[^.]+$/, '') || 'cad-model';
  const visibleCount = visibleOccurrenceIds
    ? visibleOccurrenceIds.size
    : model.occurrences.length;

  switch (format) {
    case 'stp':
    case 'step': {
      const stepRes = await exportModelToStep({
        model,
        visibleOccurrenceIds,
        extension: format,
        onProgress,
      });
      return {
        bytes: stepRes.bytes,
        blob: stepRes.blob,
        byteLength: stepRes.byteLength,
        mimeType: 'application/step',
        extension: format,
        suggestedFileName: `${stem}.${format}`,
      };
    }
    case 'glb':
      return {
        bytes: exportModelToGlb(model, visibleOccurrenceIds, upAxis),
        mimeType: 'model/gltf-binary',
        extension: 'glb',
        suggestedFileName: `${stem}.glb`,
      };
    case 'stl':
      return {
        bytes: exportModelToBinaryStl(model, visibleOccurrenceIds),
        mimeType: 'model/stl',
        extension: 'stl',
        suggestedFileName: `${stem}.stl`,
      };
    case 'obj':
      return {
        bytes: exportModelToObj(model, visibleOccurrenceIds),
        mimeType: 'model/obj',
        extension: 'obj',
        suggestedFileName: `${stem}.obj`,
      };
    case 'ply':
      return {
        bytes: exportModelToBinaryPly(model, visibleOccurrenceIds),
        mimeType: 'application/x-ply',
        extension: 'ply',
        suggestedFileName: `${stem}.ply`,
      };
    case '3mf':
      return {
        bytes: exportModelTo3mf(model, visibleOccurrenceIds),
        mimeType: 'model/3mf',
        extension: '3mf',
        suggestedFileName: `${stem}.3mf`,
      };
    case 'usdz':
      return {
        bytes: await exportModelToUsdz(model, visibleOccurrenceIds, upAxis),
        mimeType: 'model/vnd.usdz+zip',
        extension: 'usdz',
        suggestedFileName: `${stem}.usdz`,
      };
    case 'pdf':
      return {
        bytes: await exportModelInspectionPdf({
          model,
          visibleOccurrenceCount: visibleCount,
          measurements,
          viewportPngDataUrl,
        }),
        mimeType: 'application/pdf',
        extension: 'pdf',
        suggestedFileName: `${stem}-inspection-report.pdf`,
      };
    case 'html':
      return {
        bytes: exportModelToStandaloneHtml({
          model,
          visibleOccurrenceIds,
          upAxis,
          sectionPlane,
          measurements,
        }),
        mimeType: 'text/html;charset=utf-8',
        extension: 'html',
        suggestedFileName: `${stem}-3d-viewer.html`,
      };
  }
}
