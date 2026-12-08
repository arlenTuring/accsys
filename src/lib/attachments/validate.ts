import {
  MAX_FILE_SIZE_BYTES,
  type StoredMime,
  formatBytesLabel,
} from '@/lib/attachments/policy';

export type ValidationResult = { ok: true } | { ok: false; error: string };

export { MAX_FILE_SIZE_BYTES, MAX_ATTACHMENTS_PER_FORM } from '@/lib/attachments/policy';

export type AllowedMime = StoredMime;

const EXTENSION: Partial<Record<AllowedMime, string>> = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.3dxml': '.3dxml',
  'model/step': '.step',
  'model/iges': '.iges',
  'model/gltf-binary': '.glb',
  'model/stl': '.stl',
};

/** Size check before reading the body. */
export function validateAttachmentFile(input: { sizeBytes: number }): ValidationResult {
  if (input.sizeBytes <= 0) return { ok: false, error: '檔案內容為空' };
  if (input.sizeBytes > MAX_FILE_SIZE_BYTES) {
    return { ok: false, error: `檔案大小不可超過 ${formatBytesLabel(MAX_FILE_SIZE_BYTES)}` };
  }
  return { ok: true };
}

function starts(bytes: Uint8Array, sig: number[], at = 0): boolean {
  return sig.every((b, i) => bytes[at + i] === b);
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let s = '';
  for (let i = 0; i < len && start + i < bytes.length; i++) s += String.fromCharCode(bytes[start + i]!);
  return s;
}

/** HEIC/HEIF: ISO BMFF with ftyp brand heic/heif/mif1/msf1. */
function sniffHeic(bytes: Uint8Array): 'image/heic' | 'image/heif' | null {
  if (bytes.length < 12) return null;
  if (readAscii(bytes, 4, 4) !== 'ftyp') return null;
  const brand = readAscii(bytes, 8, 4).toLowerCase();
  if (brand === 'heic' || brand === 'heix' || brand === 'heim' || brand === 'heis') return 'image/heic';
  if (brand === 'heif' || brand === 'hevc' || brand === 'mif1' || brand === 'msf1') return 'image/heif';
  // Compatible brands after major brand
  const boxSize = (bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!;
  const end = Math.min(bytes.length, Math.max(16, boxSize));
  const compat = readAscii(bytes, 16, Math.max(0, end - 16)).toLowerCase();
  if (/heic|heix|heif|mif1|msf1/.test(compat)) {
    return /heic|heix/.test(compat) ? 'image/heic' : 'image/heif';
  }
  return null;
}

function sniffOfficeOpenXml(bytes: Uint8Array): AllowedMime | null {
  // ZIP local file header
  if (!starts(bytes, [0x50, 0x4b, 0x03, 0x04])) return null;
  // Look for [Content_Types].xml near the start (typical OOXML layout).
  const head = readAscii(bytes, 0, Math.min(bytes.length, 8192));
  if (!head.includes('[Content_Types].xml')) return null;
  if (head.includes('word/')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (head.includes('xl/')) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  if (head.includes('ppt/')) {
    return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  }
  return null;
}

function sniffGlb(bytes: Uint8Array): 'model/gltf-binary' | null {
  if (bytes.length < 20) return null;
  // Magic 'glTF' (0x67 0x6C 0x54 0x46) + version 2 uint32LE + exact byteLength uint32LE
  if (!starts(bytes, [0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00])) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const totalLen = dv.getUint32(8, true);
  if (totalLen !== bytes.length) return null;
  return 'model/gltf-binary';
}

function skipBomAndAsciiWhitespace(bytes: Uint8Array, maxSkip = 32): number {
  let pos = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    pos = 3;
  }
  while (pos < bytes.length && pos < maxSkip) {
    const b = bytes[pos]!;
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) pos++;
    else break;
  }
  return pos;
}

function sniff3dxml(bytes: Uint8Array): 'application/vnd.3dxml' | null {
  // 1. ZIP-packaged Dassault 3DXML archive (must contain Manifest.xml, .3dxml, or .3DRep entry)
  if (starts(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    const head = readAscii(bytes, 0, Math.min(bytes.length, 16384));
    const tailStart = Math.max(0, bytes.length - 16384);
    const tail = tailStart > 0 ? readAscii(bytes, tailStart, bytes.length - tailStart) : '';
    const combined = `${head}\n${tail}`;
    if (
      /Manifest\.xml/i.test(combined) ||
      /\.3dxml/i.test(combined) ||
      /\.3drep/i.test(combined)
    ) {
      return 'application/vnd.3dxml';
    }
    return null;
  }
  // 2. Uncompressed XML 3DXML document starting with <?xml ...?> + <Model_3dxml or <Model_3dxml
  const pos = skipBomAndAsciiWhitespace(bytes);
  const head = readAscii(bytes, pos, Math.min(bytes.length - pos, 512));
  if (/^(?:<\?xml\b[^?]*\?>\s*)?<Model_3dxml\b/.test(head)) {
    return 'application/vnd.3dxml';
  }
  return null;
}

function sniffStep(bytes: Uint8Array): 'model/step' | null {
  const pos = skipBomAndAsciiWhitespace(bytes);
  const head = readAscii(bytes, pos, Math.min(bytes.length - pos, 512));
  if (!head.startsWith('ISO-10303-21;')) return null;
  if (!/\bHEADER\s*;/.test(head)) return null;
  if (/<(?:html|!doctype|script|svg)\b/i.test(head)) return null;
  return 'model/step';
}

function sniffIges(bytes: Uint8Array): 'model/iges' | null {
  if (bytes.length < 81) return null;
  // First 80 columns must be printable ASCII and must not start with '<' (HTML/XML guard)
  if (bytes[0] === 0x3c) return null;
  for (let i = 0; i < 80; i++) {
    const b = bytes[i]!;
    if (b < 0x20 || b > 0x7e) return null;
  }
  // Line 1 terminator at index 80 must be \r or \n
  if (bytes[80] !== 0x0a && bytes[80] !== 0x0d) return null;
  const line1 = readAscii(bytes, 0, 80);
  if (line1[72] !== 'S') return null;
  if (!/^[ 0-9]{6}1$/.test(line1.slice(73, 80))) return null;
  return 'model/iges';
}

function sniffStl(bytes: Uint8Array): 'model/stl' | null {
  // 1. Binary STL: 80-byte header + uint32LE triCount + 50 bytes * triCount === bytes.length
  if (bytes.length >= 134 && (bytes.length - 84) % 50 === 0) {
    const headerAscii = readAscii(bytes, 0, 80);
    if (!/<(?:html|!doctype|script|svg)\b/i.test(headerAscii)) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const triCount = dv.getUint32(80, true);
      if (triCount >= 1 && 84 + triCount * 50 === bytes.length) {
        let allFinite = true;
        for (let f = 0; f < 12; f++) {
          if (!Number.isFinite(dv.getFloat32(84 + f * 4, true))) {
            allFinite = false;
            break;
          }
        }
        if (allFinite) return 'model/stl';
      }
    }
  }
  // 2. ASCII STL: starts with "solid" followed by "facet normal", "outer loop", "vertex"
  const pos = skipBomAndAsciiWhitespace(bytes);
  const head = readAscii(bytes, pos, Math.min(bytes.length - pos, 2048));
  if (
    /^solid(?:[ \t][^\r\n]*)?\r?\n/.test(head) &&
    /\bfacet\s+normal\b/.test(head) &&
    /\bouter\s+loop\b/.test(head) &&
    /\bvertex\s+[-+0-9.]/.test(head) &&
    !/<(?:html|!doctype|script|svg)\b/i.test(head)
  ) {
    return 'model/stl';
  }
  return null;
}

/**
 * Determines the type from the file's own bytes; the browser-supplied MIME type
 * and extension are ignored for security decisions.
 */
export function sniffAllowedType(bytes: Uint8Array): AllowedMime | null {
  if (starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'; // %PDF-
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (
    starts(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    bytes.length >= 12 &&
    starts(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return 'image/webp';
  }
  const heic = sniffHeic(bytes);
  if (heic) return heic;
  const office = sniffOfficeOpenXml(bytes);
  if (office) return office;
  const glb = sniffGlb(bytes);
  if (glb) return glb;
  const dxml = sniff3dxml(bytes);
  if (dxml) return dxml;
  const step = sniffStep(bytes);
  if (step) return step;
  const iges = sniffIges(bytes);
  if (iges) return iges;
  const stl = sniffStl(bytes);
  if (stl) return stl;
  return null;
}

/** Display name only (never used in a path). */
export function sanitizeFileName(raw: string, mime: AllowedMime): string {
  const base = raw.normalize('NFC').split(/[\\/]/).pop() ?? '';
  let name = base
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 150);
  if (!name) name = 'attachment';
  const ext = EXTENSION[mime];
  if (!ext) return name;
  if (!name.toLowerCase().endsWith(ext) && !(mime === 'image/jpeg' && /\.jpe?g$/i.test(name))) {
    if (mime === 'image/heif' && /\.heic$/i.test(name)) return name;
    if (mime === 'model/step' && /\.(?:stp|p21)$/i.test(name)) return name;
    if (mime === 'model/iges' && /\.igs$/i.test(name)) return name;
    name += ext;
  }
  return name;
}

/** Force download Content-Disposition. */
export function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** Inline disposition for controlled preview of safe static types only. */
export function contentDispositionInline(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
