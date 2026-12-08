import { unzipSync } from 'fflate';
import { parse3dxmlEntries } from './parse-3dxml';
import { parseGlbOrGltfBuffer } from './parse-glb';
import {
  parseStepIgesOrBrepBuffer,
  type BRepCadKind,
} from './parse-step-iges';
import { parseObjText, parseStlBuffer } from './parse-stl-obj';
import type { CadModel } from './types';

export const MAX_CAD_FILE_BYTES = 120 * 1024 * 1024; // 120 MB input archive cap
export const MAX_UNZIPPED_BYTES = 350 * 1024 * 1024; // 350 MB ZIP-bomb protection cap

function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

function isGlbMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x67 && // 'g'
    bytes[1] === 0x6c && // 'l'
    bytes[2] === 0x54 && // 'T'
    bytes[3] === 0x46    // 'F'
  );
}

function peekLeadingText(bytes: Uint8Array, maxBytes = 1024): string {
  let start = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    start = 3;
  }
  return new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(start, Math.min(bytes.length, start + maxBytes)))
    .trimStart();
}

function detectBRepKindFromName(lowerName: string): BRepCadKind | null {
  if (
    lowerName.endsWith('.step') ||
    lowerName.endsWith('.stp') ||
    lowerName.endsWith('.p21')
  ) {
    return 'step';
  }
  if (lowerName.endsWith('.iges') || lowerName.endsWith('.igs')) {
    return 'iges';
  }
  if (lowerName.endsWith('.brep') || lowerName.endsWith('.brp')) {
    return 'brep';
  }
  return null;
}

function detectBRepKindFromHead(head: string): BRepCadKind | null {
  if (/^ISO-10303-21\s*;/i.test(head)) {
    return 'step';
  }
  if (head.startsWith('DBRep_DrawableShape') || head.startsWith('CASCADE Topology')) {
    return 'brep';
  }
  // Standard fixed 80-column IGES record has 'S' at column 73 (index 72) of line 1
  const firstLine = head.split(/\r?\n/)[0] ?? '';
  if (firstLine.length >= 73 && firstLine[72] === 'S' && /^[\d ]+$/.test(firstLine.slice(73, 80))) {
    return 'iges';
  }
  return null;
}

function safeUnzip(bytes: Uint8Array): Record<string, Uint8Array> {
  let totalUncompressed = 0;
  return unzipSync(bytes, {
    filter(file) {
      if (file.name.endsWith('/')) return false;
      totalUncompressed += file.originalSize;
      if (totalUncompressed > MAX_UNZIPPED_BYTES) {
        throw new Error('壓縮封裝解壓後超過 350 MB 安全上限，已中止本機載入。');
      }
      return true;
    },
  });
}

function toExactArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

/**
 * Universal client-side CAD & 3D mesh loader with content sniffing.
 * Supports:
 * - Dassault `.3dxml` (ZIP package or uncompressed XML, plus `.3dxml` wrapped inside `.zip`)
 * - `.step` / `.stp` (ISO 10303-21 AP203 / AP214 / AP242 via OpenCASCADE WASM)
 * - `.iges` / `.igs` & `.brep` (via OpenCASCADE WASM)
 * - `.glb` / `.gltf`
 * - `.stl` (Binary & ASCII)
 * - `.obj` (including `.zip` containing `.obj` + `.mtl`)
 */
export async function loadCadModelFromBuffer(
  buffer: ArrayBuffer,
  fileName: string,
): Promise<CadModel> {
  if (buffer.byteLength === 0) {
    throw new Error('選取的檔案內容為空（0 Bytes）。');
  }
  if (buffer.byteLength > MAX_CAD_FILE_BYTES) {
    throw new Error('單一檔案大小超過 120 MB 瀏覽器記憶體安全上限。');
  }

  const bytes = new Uint8Array(buffer);
  const lowerName = fileName.toLowerCase().trim();

  // 1. Binary GLB magic ("glTF")
  if (isGlbMagic(bytes)) {
    return parseGlbOrGltfBuffer(buffer, fileName, 'glb');
  }

  // 2. ZIP container (.3dxml archive or .zip wrapper around .3dxml / .step / .iges / .glb / .stl / .obj)
  if (isZipMagic(bytes)) {
    const entries = safeUnzip(bytes);
    const keys = Object.keys(entries);

    // Case 2a: Standard .3dxml package (contains Manifest.xml, .3DRep, or .3dxml XML)
    const hasManifest = keys.some((k) => k.toLowerCase().endsWith('manifest.xml'));
    const has3dRep = keys.some((k) => k.toLowerCase().endsWith('.3drep'));
    const inner3dxmlKeys = keys.filter((k) => k.toLowerCase().endsWith('.3dxml'));

    if (!hasManifest && !has3dRep && inner3dxmlKeys.length === 1 && isZipMagic(entries[inner3dxmlKeys[0]])) {
      const innerName = inner3dxmlKeys[0].split('/').pop() || fileName;
      const innerEntries = safeUnzip(entries[inner3dxmlKeys[0]]);
      return parse3dxmlEntries(innerEntries, innerName, entries[inner3dxmlKeys[0]].byteLength);
    }

    if (hasManifest || has3dRep || inner3dxmlKeys.length > 0 || lowerName.endsWith('.3dxml')) {
      return parse3dxmlEntries(entries, fileName, bytes.byteLength);
    }

    // Case 2b: ZIP containing STEP / IGES / BREP
    const brepEntryKey = keys.find((k) => detectBRepKindFromName(k.toLowerCase()) !== null);
    if (brepEntryKey) {
      const brepKind = detectBRepKindFromName(brepEntryKey.toLowerCase())!;
      return parseStepIgesOrBrepBuffer(
        toExactArrayBuffer(entries[brepEntryKey]),
        brepEntryKey.split('/').pop() || fileName,
        brepKind,
      );
    }

    // Case 2c: ZIP containing GLB / STL / OBJ (+ optional MTL)
    const glbKey = keys.find((k) => k.toLowerCase().endsWith('.glb'));
    if (glbKey) {
      return parseGlbOrGltfBuffer(
        toExactArrayBuffer(entries[glbKey]),
        glbKey.split('/').pop() || fileName,
        'glb',
      );
    }

    const stlKey = keys.find((k) => k.toLowerCase().endsWith('.stl'));
    if (stlKey) {
      return parseStlBuffer(
        toExactArrayBuffer(entries[stlKey]),
        stlKey.split('/').pop() || fileName,
      );
    }

    const objKey = keys.find((k) => k.toLowerCase().endsWith('.obj'));
    if (objKey) {
      const mtlKey = keys.find((k) => k.toLowerCase().endsWith('.mtl'));
      const objText = new TextDecoder('utf-8', { fatal: false }).decode(entries[objKey]);
      const mtlText = mtlKey
        ? new TextDecoder('utf-8', { fatal: false }).decode(entries[mtlKey])
        : undefined;
      return parseObjText(
        objText,
        objKey.split('/').pop() || fileName,
        entries[objKey].byteLength,
        mtlText,
      );
    }

    throw new Error(
      '壓縮檔內未偵測到支援的 3D 模型（.3dxml / .step / .stp / .iges / .igs / .glb / .stl / .obj）。',
    );
  }

  // 3. Text / B-Rep / XML / JSON / Binary-STL content sniffing
  const head = peekLeadingText(bytes, 1024);

  // STEP / IGES / BREP by header signature or file extension
  const brepKind = detectBRepKindFromHead(head) ?? detectBRepKindFromName(lowerName);
  if (brepKind) {
    return parseStepIgesOrBrepBuffer(buffer, fileName, brepKind);
  }

  // Uncompressed XML .3dxml or .3DRep
  if (
    head.startsWith('<?xml') ||
    head.startsWith('<Model_3dxml') ||
    head.startsWith('<XMLRepresentation') ||
    head.startsWith('<ProductStructure')
  ) {
    return parse3dxmlEntries({ [fileName]: bytes }, fileName, bytes.byteLength);
  }

  // JSON .gltf
  if (head.startsWith('{') && head.includes('"asset"')) {
    return parseGlbOrGltfBuffer(buffer, fileName, 'gltf');
  }

  // STL by extension or ASCII "solid " + "facet" or exact binary STL byte formula
  if (lowerName.endsWith('.stl')) {
    return parseStlBuffer(buffer, fileName);
  }
  if (head.startsWith('solid') && head.includes('facet')) {
    return parseStlBuffer(buffer, fileName);
  }
  if (bytes.byteLength >= 84) {
    const dv = new DataView(buffer);
    const triCount = dv.getUint32(80, true);
    if (triCount > 0 && 84 + triCount * 50 === bytes.byteLength) {
      return parseStlBuffer(buffer, fileName);
    }
  }

  // Wavefront .obj by extension or `v ` / `f ` lines
  if (
    lowerName.endsWith('.obj') ||
    /(?:^|\r?\n)v\s+[+-]?\d/.test(head)
  ) {
    const objText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return parseObjText(objText, fileName, bytes.byteLength);
  }

  throw new Error(
    `無法辨識「${fileName}」的 3D 格式。目前支援 .3dxml（含 .zip 封裝）、.step / .stp、.iges / .igs、.brep、.glb、.gltf、.stl 與 .obj。`,
  );
}
