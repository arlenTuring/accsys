import { inflateSync, unzipSync } from 'fflate';
import { parse3dxmlEntries } from './parse-3dxml';
import { parseGlbOrGltfBuffer } from './parse-glb';
import { parseFacetedStepBlob } from './parse-step-faceted';
import {
  parseStepIgesOrBrepBuffer,
  type BRepCadKind,
} from './parse-step-iges';
import {
  parsePartitionedStepBlob,
  type StepProgressCallback,
} from './parse-step-partitioned';
import {
  parseObjBlob,
  parseObjBytes,
  parseStlBuffer,
} from './parse-stl-obj';
import type { CadModel } from './types';

export const MAX_CAD_FILE_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB input file cap
export const MAX_UNZIPPED_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB ZIP-bomb protection cap

/** Threshold above which `Blob` inputs use `Blob.slice()` random-access / chunked readers instead of single `Blob.arrayBuffer()`. */
const STREAMING_BLOB_THRESHOLD_BYTES = 128 * 1024 * 1024; // 128 MB
/** Threshold above which STEP files stream via `parseFacetedStepBlob` (`Blob.slice`) instead of 32-bit OpenCASCADE WASM heap. */
const STREAMING_STEP_THRESHOLD_BYTES = 64 * 1024 * 1024; // 64 MB
/** Chromium / V8 single contiguous `Blob.arrayBuffer()` limit (~2 GiB - 1). */
const MAX_SINGLE_ARRAYBUFFER_BYTES = 2_147_483_647;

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

const utf8NonFatal = new TextDecoder('utf-8', { fatal: false });
const utf8Strict = new TextDecoder('utf-8', { fatal: true });
let cachedGb18030Decoder: TextDecoder | null = null;
let cachedBig5Decoder: TextDecoder | null = null;

function countReplacementChars(s: string): number {
  let c = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 0xfffd) c++;
  }
  return c;
}

/**
 * Decodes ZIP entry filenames accurately across modern UTF-8 archives AND legacy Windows CAD exporters
 * (e.g., Datakit CrossManager / CATIA / WinRAR on Simplified or Traditional Chinese Windows where General Purpose
 * Bit 11 is unset and filenames are stored in GBK/GB18030 or Big5).
 */
export function decodeZipEntryFileName(
  nameBytes: Uint8Array,
  gpFlags: number,
  extraBytes?: Uint8Array,
): string {
  // 1. Info-ZIP Unicode Path Extra Field (0x7075): [version=1 (1B), nameCRC32 (4B), utf8Name...]
  if (extraBytes && extraBytes.byteLength >= 6) {
    const dv = new DataView(
      extraBytes.buffer,
      extraBytes.byteOffset,
      extraBytes.byteLength,
    );
    let ep = 0;
    while (ep + 4 <= extraBytes.byteLength) {
      const headerId = dv.getUint16(ep, true);
      const dataSize = dv.getUint16(ep + 2, true);
      const dataStart = ep + 4;
      const dataEnd = Math.min(extraBytes.byteLength, dataStart + dataSize);
      if (headerId === 0x7075 && dataEnd - dataStart >= 6 && extraBytes[dataStart] === 1) {
        return utf8NonFatal.decode(extraBytes.subarray(dataStart + 5, dataEnd));
      }
      ep += 4 + dataSize;
    }
  }

  // 2. Explicit UTF-8 bit flag (Bit 11 = 0x0800)
  if ((gpFlags & 0x0800) !== 0) {
    return utf8NonFatal.decode(nameBytes);
  }

  // 3. Fast ASCII check
  let allAscii = true;
  for (let i = 0; i < nameBytes.byteLength; i++) {
    if (nameBytes[i] >= 0x80) {
      allAscii = false;
      break;
    }
  }
  if (allAscii) {
    return utf8NonFatal.decode(nameBytes);
  }

  // 4. Try strict UTF-8 (some tools write UTF-8 without setting bit 11)
  try {
    return utf8Strict.decode(nameBytes);
  } catch {
    // Not valid UTF-8 -> Legacy Windows codepage (GB18030/GBK/CP936 or Big5/CP950)
  }

  try {
    if (!cachedGb18030Decoder) {
      cachedGb18030Decoder = new TextDecoder('gb18030', { fatal: false });
    }
    const gbkDecoded = cachedGb18030Decoder.decode(nameBytes);
    const gbkRepl = countReplacementChars(gbkDecoded);
    if (gbkRepl === 0) {
      return gbkDecoded;
    }
    if (!cachedBig5Decoder) {
      cachedBig5Decoder = new TextDecoder('big5', { fatal: false });
    }
    const big5Decoded = cachedBig5Decoder.decode(nameBytes);
    return countReplacementChars(big5Decoded) < gbkRepl ? big5Decoded : gbkDecoded;
  } catch {
    return utf8NonFatal.decode(nameBytes);
  }
}

function readUint64AsSafeNumber(dv: DataView, byteOffset: number): number {
  const lo = dv.getUint32(byteOffset, true);
  const hi = dv.getUint32(byteOffset + 4, true);
  return hi * 4294967296 + lo;
}

function safeUnzip(bytes: Uint8Array): Record<string, Uint8Array> {
  const totalSize = bytes.byteLength;
  const tailLen = Math.min(totalSize, 65557 + 128);
  const tailStart = totalSize - tailLen;
  let eocdOffset = -1;
  for (let i = totalSize - 22; i >= tailStart; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }

  // Fallback to fflate unzipSync only if standard Central Directory EOCD is absent
  if (eocdOffset === -1) {
    let totalUncompressed = 0;
    return unzipSync(bytes, {
      filter(file) {
        if (file.name.endsWith('/')) return false;
        totalUncompressed += file.originalSize;
        if (totalUncompressed > MAX_UNZIPPED_BYTES) {
          throw new Error('壓縮封裝解壓後超過 10 GB 安全上限，已中止本機載入。');
        }
        return true;
      },
    });
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let cdSize = dv.getUint32(eocdOffset + 12, true);
  let cdOffset = dv.getUint32(eocdOffset + 16, true);

  const zip64LocPos = eocdOffset - 20;
  if (zip64LocPos >= 0 && dv.getUint32(zip64LocPos, true) === 0x07064b50) {
    const z64Off = readUint64AsSafeNumber(dv, zip64LocPos + 8);
    if (z64Off + 56 <= totalSize && dv.getUint32(z64Off, true) === 0x06064b50) {
      cdSize = readUint64AsSafeNumber(dv, z64Off + 40);
      cdOffset = readUint64AsSafeNumber(dv, z64Off + 48);
    }
  }

  const out: Record<string, Uint8Array> = {};
  let totalUncompressed = 0;
  let p = cdOffset;
  const cdEnd = Math.min(totalSize, cdOffset + cdSize);

  while (p + 46 <= cdEnd && dv.getUint32(p, true) === 0x02014b50) {
    const gpFlags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    let compressedSize = dv.getUint32(p + 20, true);
    let uncompressedSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    let localHeaderOffset = dv.getUint32(p + 42, true);

    const nameStart = p + 46;
    const extraStart = nameStart + nameLen;
    const extraEnd = extraStart + extraLen;
    if (extraEnd > cdEnd) break;

    const name = decodeZipEntryFileName(
      bytes.subarray(nameStart, extraStart),
      gpFlags,
      extraLen > 0 ? bytes.subarray(extraStart, extraEnd) : undefined,
    );

    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      let ep = extraStart;
      while (ep + 4 <= extraEnd) {
        const headerId = dv.getUint16(ep, true);
        const dataSize = dv.getUint16(ep + 2, true);
        let zp = ep + 4;
        const zEnd = Math.min(extraEnd, zp + dataSize);
        if (headerId === 0x0001) {
          if (uncompressedSize === 0xffffffff && zp + 8 <= zEnd) {
            uncompressedSize = readUint64AsSafeNumber(dv, zp);
            zp += 8;
          }
          if (compressedSize === 0xffffffff && zp + 8 <= zEnd) {
            compressedSize = readUint64AsSafeNumber(dv, zp);
            zp += 8;
          }
          if (localHeaderOffset === 0xffffffff && zp + 8 <= zEnd) {
            localHeaderOffset = readUint64AsSafeNumber(dv, zp);
            zp += 8;
          }
          break;
        }
        ep += 4 + dataSize;
      }
    }

    p = extraEnd + commentLen;
    if (name.endsWith('/')) continue;

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNZIPPED_BYTES) {
      throw new Error('壓縮封裝解壓後超過 10 GB 安全上限，已中止本機載入。');
    }

    if (localHeaderOffset + 30 > totalSize || dv.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`ZIP 條目「${name}」標頭不完整。`);
    }
    const lhNameLen = dv.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = dv.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > totalSize) {
      throw new Error(`ZIP 條目「${name}」壓縮區段超出檔案結尾。`);
    }

    const rawSlice = bytes.subarray(dataStart, dataEnd);
    if (method === 0) {
      out[name] = rawSlice.slice();
    } else if (method === 8) {
      const target =
        uncompressedSize > 0 && uncompressedSize <= 2_147_483_647
          ? new Uint8Array(uncompressedSize)
          : undefined;
      out[name] = inflateSync(rawSlice, target ? { out: target } : undefined);
    } else {
      throw new Error(
        `ZIP 條目「${name}」使用了瀏覽器不支援的壓縮演算法（method=${method}）。`,
      );
    }
  }

  return out;
}

/**
 * Random-access ZIP32 + ZIP64 extractor operating directly over `Blob.slice()` without
 * allocating a single multi-GB contiguous `ArrayBuffer` in V8.
 * Supports `.3dxml` and `.zip` archives up to 5 GB (including > 4 GiB ZIP64 central directories).
 */
export async function unzipBlobRandomAccess(
  blob: Blob,
): Promise<Record<string, Uint8Array>> {
  const totalSize = blob.size;
  const tailLen = Math.min(totalSize, 65557 + 128);
  const tailStart = totalSize - tailLen;
  const tailBuf = await blob.slice(tailStart, totalSize).arrayBuffer();
  const tailBytes = new Uint8Array(tailBuf);
  const tailDv = new DataView(tailBuf);

  // Locate End of Central Directory (0x06054b50) scanning backward from end of file
  let eocdPos = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (
      tailBytes[i] === 0x50 &&
      tailBytes[i + 1] === 0x4b &&
      tailBytes[i + 2] === 0x05 &&
      tailBytes[i + 3] === 0x06
    ) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    throw new Error('ZIP / 3DXML 封裝結尾目錄（EOCD）損毀或不完整，無法解壓縮。');
  }

  let cdSize = tailDv.getUint32(eocdPos + 12, true);
  let cdOffset = tailDv.getUint32(eocdPos + 16, true);

  // Check for ZIP64 End of Central Directory Locator (0x07064b50) 20 bytes immediately before EOCD
  const zip64LocPos = eocdPos - 20;
  if (
    zip64LocPos >= 0 &&
    tailDv.getUint32(zip64LocPos, true) === 0x07064b50
  ) {
    const zip64EocdOffset = readUint64AsSafeNumber(tailDv, zip64LocPos + 8);
    const z64Buf = await blob
      .slice(zip64EocdOffset, Math.min(totalSize, zip64EocdOffset + 56))
      .arrayBuffer();
    const z64Dv = new DataView(z64Buf);
    if (z64Buf.byteLength >= 56 && z64Dv.getUint32(0, true) === 0x06064b50) {
      cdSize = readUint64AsSafeNumber(z64Dv, 40);
      cdOffset = readUint64AsSafeNumber(z64Dv, 48);
    }
  }

  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > totalSize) {
    throw new Error('ZIP / 3DXML 中央目錄偏移量超出檔案範圍。');
  }

  const cdBuf = await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdBytes = new Uint8Array(cdBuf);
  const cdDv = new DataView(cdBuf);

  type ZipEntryMeta = {
    name: string;
    method: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  };

  const entriesMeta: ZipEntryMeta[] = [];
  let totalUncompressed = 0;
  let p = 0;

  while (p + 46 <= cdBytes.byteLength) {
    if (cdDv.getUint32(p, true) !== 0x02014b50) {
      break;
    }
    const gpFlags = cdDv.getUint16(p + 8, true);
    const method = cdDv.getUint16(p + 10, true);
    let compressedSize = cdDv.getUint32(p + 20, true);
    let uncompressedSize = cdDv.getUint32(p + 24, true);
    const nameLen = cdDv.getUint16(p + 28, true);
    const extraLen = cdDv.getUint16(p + 30, true);
    const commentLen = cdDv.getUint16(p + 32, true);
    let localHeaderOffset = cdDv.getUint32(p + 42, true);

    const nameStart = p + 46;
    const extraStart = nameStart + nameLen;
    if (extraStart + extraLen > cdBytes.byteLength) break;

    const name = decodeZipEntryFileName(
      cdBytes.subarray(nameStart, extraStart),
      gpFlags,
      extraLen > 0
        ? cdBytes.subarray(extraStart, extraStart + extraLen)
        : undefined,
    );

    // Parse ZIP64 Extra Field (0x0001) when 32-bit fields hold 0xFFFFFFFF sentinel
    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      let ep = extraStart;
      const extraEnd = extraStart + extraLen;
      while (ep + 4 <= extraEnd) {
        const headerId = cdDv.getUint16(ep, true);
        const dataSize = cdDv.getUint16(ep + 2, true);
        let zp = ep + 4;
        const zEnd = Math.min(extraEnd, zp + dataSize);
        if (headerId === 0x0001) {
          if (uncompressedSize === 0xffffffff && zp + 8 <= zEnd) {
            uncompressedSize = readUint64AsSafeNumber(cdDv, zp);
            zp += 8;
          }
          if (compressedSize === 0xffffffff && zp + 8 <= zEnd) {
            compressedSize = readUint64AsSafeNumber(cdDv, zp);
            zp += 8;
          }
          if (localHeaderOffset === 0xffffffff && zp + 8 <= zEnd) {
            localHeaderOffset = readUint64AsSafeNumber(cdDv, zp);
            zp += 8;
          }
          break;
        }
        ep += 4 + dataSize;
      }
    }

    p = extraStart + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNZIPPED_BYTES) {
      throw new Error('壓縮封裝解壓後超過 10 GB 安全上限，已中止本機載入。');
    }

    entriesMeta.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  const out: Record<string, Uint8Array> = {};
  for (let idx = 0; idx < entriesMeta.length; idx++) {
    const entry = entriesMeta[idx];
    const lhBuf = await blob
      .slice(entry.localHeaderOffset, Math.min(totalSize, entry.localHeaderOffset + 30))
      .arrayBuffer();
    if (lhBuf.byteLength < 30) {
      throw new Error(`ZIP 條目「${entry.name}」標頭不完整。`);
    }
    const lhDv = new DataView(lhBuf);
    if (lhDv.getUint32(0, true) !== 0x04034b50) {
      throw new Error(`ZIP 條目「${entry.name}」標頭簽章錯誤。`);
    }
    const localNameLen = lhDv.getUint16(26, true);
    const localExtraLen = lhDv.getUint16(28, true);
    const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > totalSize) {
      throw new Error(`ZIP 條目「${entry.name}」壓縮區段超出檔案結尾。`);
    }

    const rawSlice = new Uint8Array(await blob.slice(dataStart, dataEnd).arrayBuffer());
    if (entry.method === 0) {
      out[entry.name] = rawSlice;
    } else if (entry.method === 8) {
      const target =
        entry.uncompressedSize > 0 && entry.uncompressedSize <= 2_147_483_647
          ? new Uint8Array(entry.uncompressedSize)
          : undefined;
      out[entry.name] = inflateSync(rawSlice, target ? { out: target } : undefined);
    } else {
      throw new Error(
        `ZIP 條目「${entry.name}」使用了瀏覽器不支援的壓縮演算法（method=${entry.method}，僅支援 Store/Deflate）。`,
      );
    }

    // Yield periodically on multi-hundred-part assemblies so UI stays responsive
    if (idx > 0 && idx % 40 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  return out;
}

function toExactArrayBuffer(u8: Uint8Array): ArrayBuffer {
  if (
    u8.byteOffset === 0 &&
    u8.byteLength === u8.buffer.byteLength &&
    u8.buffer instanceof ArrayBuffer
  ) {
    return u8.buffer;
  }
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

function wrapMemoryRangeError(err: unknown, fileName: string): never {
  if (
    err instanceof RangeError ||
    (err instanceof Error &&
      /allocation failed|out of memory|invalid string length|invalid typed array length|offset is outside/i.test(
        err.message,
      ))
  ) {
    throw new Error(
      `載入「${fileName}」時超出目前瀏覽器分頁或 WebAssembly 單一記憶體區塊上限（系統已開放至 5 GB；超大型單體二進位檔受瀏覽器單一緩衝區 2 GB～4 GB 實體記憶體限制，建議以 .3dxml／.step／.zip 組裝封裝或分件開啟）。`,
    );
  }
  if (
    err instanceof Error &&
    (err.name === 'NotReadableError' ||
      /could not be read|permission problems/i.test(err.message))
  ) {
    throw new Error(
      `瀏覽器無法讀取「${fileName}」的本機檔案控制代碼（可能原因：檔案剛下載尚未完成寫入、檔案已被移動／重新命名、位於尚未同步完成的雲端資料夾，或超過瀏覽器單一緩衝區限制）。請確認檔案下載完成後重新點擊「選擇本機 3D / CAD 檔案」載入。`,
    );
  }
  throw err;
}

async function dispatchUnzippedCadEntries(
  entries: Record<string, Uint8Array>,
  fileName: string,
  archiveSizeBytes: number,
): Promise<CadModel> {
  const keys = Object.keys(entries);
  const lowerName = fileName.toLowerCase().trim();

  // Case 2a: Standard .3dxml package (contains Manifest.xml, .3DRep, or .3dxml XML)
  const hasManifest = keys.some((k) => k.toLowerCase().endsWith('manifest.xml'));
  const has3dRep = keys.some((k) => k.toLowerCase().endsWith('.3drep'));
  const inner3dxmlKeys = keys.filter((k) => k.toLowerCase().endsWith('.3dxml'));

  if (
    !hasManifest &&
    !has3dRep &&
    inner3dxmlKeys.length === 1 &&
    isZipMagic(entries[inner3dxmlKeys[0]])
  ) {
    const innerName = inner3dxmlKeys[0].split('/').pop() || fileName;
    const innerEntries = safeUnzip(entries[inner3dxmlKeys[0]]);
    return parse3dxmlEntries(
      innerEntries,
      innerName,
      entries[inner3dxmlKeys[0]].byteLength,
    );
  }

  if (
    hasManifest ||
    has3dRep ||
    inner3dxmlKeys.length > 0 ||
    lowerName.endsWith('.3dxml')
  ) {
    return parse3dxmlEntries(entries, fileName, archiveSizeBytes);
  }

  // Case 2b: ZIP containing STEP / IGES / BREP
  const brepEntryKey = keys.find(
    (k) => detectBRepKindFromName(k.toLowerCase()) !== null,
  );
  if (brepEntryKey) {
    const brepKind = detectBRepKindFromName(brepEntryKey.toLowerCase())!;
    const innerName = brepEntryKey.split('/').pop() || fileName;
    const entryBytes = entries[brepEntryKey];
    if (
      brepKind === 'step' &&
      entryBytes.byteLength > STREAMING_STEP_THRESHOLD_BYTES
    ) {
      const innerBlob = new Blob([toExactArrayBuffer(entryBytes)]);
      if (await probeStepContainsCurvedBRep(innerBlob)) {
        return parsePartitionedStepBlob(innerBlob, innerName);
      }
      try {
        return await parseFacetedStepBlob(innerBlob, innerName);
      } catch {
        return parsePartitionedStepBlob(innerBlob, innerName);
      }
    }
    return parseStepIgesOrBrepBuffer(
      toExactArrayBuffer(entryBytes),
      innerName,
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
    const mtlText = mtlKey
      ? new TextDecoder('utf-8', { fatal: false }).decode(entries[mtlKey])
      : undefined;
    return parseObjBytes(
      entries[objKey],
      objKey.split('/').pop() || fileName,
      entries[objKey].byteLength,
      mtlText,
    );
  }

  throw new Error(
    '壓縮檔內未偵測到支援的 3D 模型（.3dxml / .step / .stp / .iges / .igs / .glb / .stl / .obj）。',
  );
}

const CURVED_NURBS_STEP_RE =
  /ADVANCED_BREP_SHAPE_REPRESENTATION|ADVANCED_FACE|ORIENTED_EDGE|EDGE_CURVE|B_SPLINE_SURFACE|B_SPLINE_CURVE|CYLINDRICAL_SURFACE|CONICAL_SURFACE|SPHERICAL_SURFACE|TOROIDAL_SURFACE|PCURVE|SURFACE_OF_LINEAR_EXTRUSION|SURFACE_OF_REVOLUTION/;

async function probeStepContainsCurvedBRep(file: Blob): Promise<boolean> {
  const windowSize = 64 * 1024;
  const ratios = [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.88, 0.97];
  for (const r of ratios) {
    const off = Math.max(0, Math.min(file.size - windowSize, Math.floor(file.size * r)));
    const end = Math.min(file.size, off + windowSize);
    if (end <= off) continue;
    const sample = utf8NonFatal.decode(
      new Uint8Array(await file.slice(off, end).arrayBuffer()),
    );
    if (CURVED_NURBS_STEP_RE.test(sample)) {
      return true;
    }
  }
  return false;
}

export type LoadCadFileOptions = {
  onProgress?: StepProgressCallback;
};

/**
 * High-capacity `File` / `Blob` CAD loader (supports up to 5 GB):
 * - Validates the 5 GB limit before reading file bytes into RAM.
 * - Uses `Blob.slice()` random-access ZIP32/ZIP64 extraction for large `.3dxml` / `.zip` assemblies,
 *   partitioned CSR + multi-worker OpenCASCADE WASM tessellation for large exact NURBS `.step` / `.stp` assemblies,
 *   streaming mesh extraction for multi-GB faceted `.step` / `.stp`, and chunked decoding for large `.obj` files.
 */
export async function loadCadModelFromFile(
  file: Blob,
  fileName: string,
  options?: LoadCadFileOptions,
): Promise<CadModel> {
  if (file.size === 0) {
    throw new Error('選取的檔案內容為空（0 Bytes）。');
  }
  if (file.size > MAX_CAD_FILE_BYTES) {
    throw new Error('單一檔案大小超過 5 GB 瀏覽器本機載入上限。');
  }

  try {
    const headBytes = new Uint8Array(
      await file.slice(0, Math.min(file.size, 1024)).arrayBuffer(),
    );
    const lowerName = fileName.toLowerCase().trim();
    const headText = peekLeadingText(headBytes, 1024);
    const brepKind =
      detectBRepKindFromHead(headText) ?? detectBRepKindFromName(lowerName);

    // Large STEP (.step / .stp > 64 MB, up to 5 GB):
    // - Curved B-Rep / NURBS STEP assemblies (e.g. 636 MB CATIA V5 AP242 assemblies) -> partitioned CSR + multi-worker OpenCASCADE WASM tessellation.
    // - Pure faceted POLY_LOOP STEP exports (e.g. 3.7 GB faceted exports) -> streaming faceted reader first, falling back to partitioned OCCT.
    if (brepKind === 'step' && file.size > STREAMING_STEP_THRESHOLD_BYTES) {
      if (await probeStepContainsCurvedBRep(file)) {
        return await parsePartitionedStepBlob(
          file,
          fileName,
          options?.onProgress,
        );
      }
      try {
        return await parseFacetedStepBlob(file, fileName);
      } catch {
        return await parsePartitionedStepBlob(
          file,
          fileName,
          options?.onProgress,
        );
      }
    }

    if (file.size > STREAMING_BLOB_THRESHOLD_BYTES) {
      if (isZipMagic(headBytes)) {
        const entries = await unzipBlobRandomAccess(file);
        return await dispatchUnzippedCadEntries(entries, fileName, file.size);
      }

      if (
        brepKind === null &&
        !isGlbMagic(headBytes) &&
        !lowerName.endsWith('.stl') &&
        (lowerName.endsWith('.obj') || /(?:^|\r?\n)v\s+[+-]?\d/.test(headText))
      ) {
        return await parseObjBlob(file, fileName);
      }
    }

    if (file.size > MAX_SINGLE_ARRAYBUFFER_BYTES) {
      throw new RangeError(
        `File size ${file.size} exceeds single ArrayBuffer limit`,
      );
    }

    const buffer = await file.arrayBuffer();
    if (brepKind === 'step') {
      try {
        return await loadCadModelFromBuffer(buffer, fileName);
      } catch (stepErr) {
        // Fallback to partitioned OpenCASCADE reader and faceted reader if monolithic OCCT WASM fails
        try {
          return await parsePartitionedStepBlob(
            file,
            fileName,
            options?.onProgress,
          );
        } catch {
          try {
            return await parseFacetedStepBlob(file, fileName);
          } catch {
            throw stepErr;
          }
        }
      }
    }
    return await loadCadModelFromBuffer(buffer, fileName);
  } catch (err) {
    wrapMemoryRangeError(err, fileName);
  }
}

/**
 * Universal client-side CAD & 3D mesh loader with content sniffing.
 * Supports:
 * - `.3dxml` (ZIP package or uncompressed XML, plus `.3dxml` wrapped inside `.zip`)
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
    throw new Error('單一檔案大小超過 5 GB 瀏覽器本機載入上限。');
  }

  try {
    const bytes = new Uint8Array(buffer);
    const lowerName = fileName.toLowerCase().trim();

    // 1. Binary GLB magic ("glTF")
    if (isGlbMagic(bytes)) {
      return parseGlbOrGltfBuffer(buffer, fileName, 'glb');
    }

    // 2. ZIP container (.3dxml archive or .zip wrapper around .3dxml / .step / .iges / .glb / .stl / .obj)
    if (isZipMagic(bytes)) {
      const entries = safeUnzip(bytes);
      return await dispatchUnzippedCadEntries(entries, fileName, bytes.byteLength);
    }

    // 3. Text / B-Rep / XML / JSON / Binary-STL content sniffing
    const head = peekLeadingText(bytes, 1024);

    // STEP / IGES / BREP by header signature or file extension
    const brepKind = detectBRepKindFromHead(head) ?? detectBRepKindFromName(lowerName);
    if (brepKind) {
      return await parseStepIgesOrBrepBuffer(buffer, fileName, brepKind);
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
      return parseObjBytes(bytes, fileName, bytes.byteLength);
    }

    throw new Error(
      `無法辨識「${fileName}」的 3D 格式。目前支援 .3dxml（含 .zip 封裝）、.step / .stp、.iges / .igs、.brep、.glb、.gltf、.stl 與 .obj。`,
    );
  } catch (err) {
    wrapMemoryRangeError(err, fileName);
  }
}
