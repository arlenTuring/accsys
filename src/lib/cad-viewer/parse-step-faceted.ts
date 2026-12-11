import {
  buildBoundsFromMinMax,
  computeBoundsFromPositions,
  computeVertexNormals,
  extractCreaseEdges,
  IDENTITY_MAT4,
  mergeBounds,
} from './matrix';
import type {
  CadMeshPrototype,
  CadModel,
  CadOccurrence,
  CadTreeNode,
} from './types';

const DEFAULT_STEP_RGB: [number, number, number] = [0.76, 0.8, 0.85];
const STREAM_SLICE_BYTES = 16 * 1024 * 1024; // 16 MiB per Blob.slice() read

class GrowableFloat32 {
  buf: Float32Array;
  length = 0;

  constructor(initialCapacity = 65_536) {
    this.buf = new Float32Array(initialCapacity);
  }

  push(v: number): number {
    if (this.length >= this.buf.length) {
      const next = new Float32Array(
        Math.min(536_870_912, Math.max(this.length + 1, Math.floor(this.buf.length * 1.75))),
      );
      next.set(this.buf);
      this.buf = next;
    }
    const idx = this.length;
    this.buf[idx] = v;
    this.length = idx + 1;
    return idx;
  }
}

class GrowableInt32 {
  buf: Int32Array;
  length = 0;

  constructor(initialCapacity = 65_536) {
    this.buf = new Int32Array(initialCapacity);
  }

  push(v: number): number {
    if (this.length >= this.buf.length) {
      const next = new Int32Array(
        Math.min(536_870_912, Math.max(this.length + 1, Math.floor(this.buf.length * 1.75))),
      );
      next.set(this.buf);
      this.buf = next;
    }
    const idx = this.length;
    this.buf[idx] = v;
    this.length = idx + 1;
    return idx;
  }

  toExact(): Int32Array {
    return this.buf.subarray(0, this.length);
  }
}

const PREDEFINED_STEP_COLOURS: Record<string, [number, number, number]> = {
  black: [0.12, 0.14, 0.17],
  white: [0.96, 0.97, 0.98],
  red: [0.85, 0.2, 0.2],
  green: [0.18, 0.68, 0.34],
  blue: [0.18, 0.44, 0.86],
  yellow: [0.92, 0.78, 0.16],
  magenta: [0.82, 0.24, 0.76],
  cyan: [0.16, 0.74, 0.84],
};

const ISO_8859_PAGE_DECODERS: Record<string, string> = {
  A: 'iso-8859-1',
  B: 'iso-8859-2',
  C: 'iso-8859-3',
  D: 'iso-8859-4',
  E: 'iso-8859-5',
  F: 'iso-8859-6',
  G: 'iso-8859-7',
  H: 'iso-8859-8',
  I: 'iso-8859-9',
};

const cachedPageDecoders = new Map<string, TextDecoder>();
function decode8BitShiftByte(byteVal: number, pageLetter: string): string {
  const encName = ISO_8859_PAGE_DECODERS[pageLetter] || 'iso-8859-1';
  if (encName === 'iso-8859-1') {
    return String.fromCharCode(byteVal & 0xff);
  }
  try {
    let dec = cachedPageDecoders.get(encName);
    if (!dec) {
      dec = new TextDecoder(encName, { fatal: false });
      cachedPageDecoders.set(encName, dec);
    }
    return dec.decode(new Uint8Array([byteVal & 0xff]));
  } catch {
    return String.fromCharCode(byteVal & 0xff);
  }
}

const utf8StrictStep = new TextDecoder('utf-8', { fatal: true });
const utf8LooseStep = new TextDecoder('utf-8', { fatal: false });
let stepGb18030Decoder: TextDecoder | null = null;
let stepBig5Decoder: TextDecoder | null = null;
let stepWin1252Decoder: TextDecoder | null = null;

function countReplacementCharsInStep(s: string): number {
  let c = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 0xfffd) c++;
  }
  return c;
}

/**
 * Decodes raw byte slices of STEP metadata statements across ASCII, Edition-3 UTF-8,
 * legacy Asian CAD codepages (GB18030/GBK, Big5), and European Windows-1252 / ISO-8859-1
 * so non-ASCII part/assembly names never suffer Mojibake (`Le002`, `Le021`, `Le054`, `Le059`, `P002`).
 */
export function decodeStepRawBytes(bytes: Uint8Array): string {
  let hasHighBit = false;
  for (let i = 0; i < bytes.byteLength; i++) {
    if (bytes[i] >= 0x80) {
      hasHighBit = true;
      break;
    }
  }
  if (!hasHighBit) {
    return utf8LooseStep.decode(bytes);
  }

  try {
    return utf8StrictStep.decode(bytes);
  } catch {
    // Non-UTF-8 8-bit sequence -> check CJK (GB18030/Big5) vs Western Windows-1252
  }

  // Heuristic: CJK multibyte sequences have consecutive high-bit or lead+trail pairs; single isolated high bytes (e.g. ä, é, ü, ø) are Western Windows-1252/Latin-1
  let multiBytePairs = 0;
  let isolatedHigh = 0;
  for (let i = 0; i < bytes.byteLength; i++) {
    if (bytes[i] >= 0x81 && bytes[i] <= 0xfe) {
      const next = i + 1 < bytes.byteLength ? bytes[i + 1] : 0;
      if (next >= 0x40 && next <= 0xfe && next !== 0x7f) {
        multiBytePairs++;
        i++;
      } else {
        isolatedHigh++;
      }
    }
  }

  if (multiBytePairs > 0 && isolatedHigh === 0) {
    try {
      if (!stepGb18030Decoder) {
        stepGb18030Decoder = new TextDecoder('gb18030', { fatal: false });
      }
      const gbk = stepGb18030Decoder.decode(bytes);
      const gbkRepl = countReplacementCharsInStep(gbk);
      if (gbkRepl === 0) return gbk;
      if (!stepBig5Decoder) {
        stepBig5Decoder = new TextDecoder('big5', { fatal: false });
      }
      const big5 = stepBig5Decoder.decode(bytes);
      if (countReplacementCharsInStep(big5) < gbkRepl) return big5;
      return gbk;
    } catch {
      // fall through to Windows-1252
    }
  }

  try {
    if (!stepWin1252Decoder) {
      stepWin1252Decoder = new TextDecoder('windows-1252', { fatal: false });
    }
    return stepWin1252Decoder.decode(bytes);
  } catch {
    return utf8LooseStep.decode(bytes);
  }
}

function findCaseInsensitiveTag(
  haystack: string,
  tagUpper: string,
  fromIndex: number,
): number {
  const limit = haystack.length - tagUpper.length;
  for (let i = fromIndex; i <= limit; i++) {
    if (haystack.charCodeAt(i) !== 92 /* \ */) continue;
    let ok = true;
    for (let j = 1; j < tagUpper.length; j++) {
      let c = haystack.charCodeAt(i + j);
      if (c >= 97 && c <= 122) c -= 32;
      if (c !== tagUpper.charCodeAt(j)) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

/**
 * Decodes an ISO 10303-21 (STEP Part 21 Edition 1/2/3) string body (without outer single quotes),
 * handling:
 * - `''` -> `'`, `\\` -> `\`
 * - `\X\HH` (ISO-8859-1), `\X2\HHHH...\X0\` (UCS-2 / UTF-16BE incl. surrogate pairs & unclosed/nested runs),
 *   `\X4\HHHHHHHH...\X0\` (UCS-4 / UTF-32BE) — case-insensitive
 * - `\P{A..I}\` code-page shift + `\S\<char>` 8-bit high-bit shift (`Le008`, `Le009`)
 * - `\Q\<decimal>\` Edition-3 numeric character reference (`Le030`, `Le040`–`Le042`)
 * - `\N\` / `\T\` directives & illegal control-character stripping (`P003`, `Le017`)
 */
/**
 * Normalizes legacy Fortran double-precision float exponents (`1.0D0`, `2.54D+01`, `-3.5d-4`)
 * to ISO 10303-21 `'E'` notation in-place on a raw STEP `Uint8Array` (zero allocation, zero byte-offset shift)
 * so OpenCASCADE's C++ `StepFile_Read` lexer accepts them without `ERR StepFile : Incorrect Syntax`.
 */
export function normalizeStepFortranExponentsInPlace(bytes: Uint8Array): Uint8Array {
  const n = bytes.length;
  let i = 0;
  let inString = false;

  const isIdentByte = (b: number): boolean =>
    (b >= 0x41 && b <= 0x5a) || // A-Z
    (b >= 0x61 && b <= 0x7a) || // a-z
    (b >= 0x30 && b <= 0x39) || // 0-9
    b === 0x5f || // _
    b === 0x23;   // #

  while (i < n) {
    const b = bytes[i];
    if (inString) {
      if (b === 0x27) {
        if (i + 1 < n && bytes[i + 1] === 0x27) {
          i += 2;
          continue;
        }
        inString = false;
      }
      i++;
      continue;
    }

    if (b === 0x27) {
      inString = true;
      i++;
      continue;
    }

    // Block comment /* ... */
    if (b === 0x2f && i + 1 < n && bytes[i + 1] === 0x2a) {
      i += 2;
      while (i + 1 < n && !(bytes[i] === 0x2a && bytes[i + 1] === 0x2f)) {
        i++;
      }
      i += 2;
      continue;
    }

    // Check start of numeric literal (not preceded by identifier char)
    const prev = i > 0 ? bytes[i - 1] : 0x20;
    if (
      !isIdentByte(prev) &&
      ((b >= 0x30 && b <= 0x39) ||
        (b === 0x2e && i + 1 < n && bytes[i + 1] >= 0x30 && bytes[i + 1] <= 0x39))
    ) {
      let j = i;
      while (j < n && bytes[j] >= 0x30 && bytes[j] <= 0x39) j++;
      if (j < n && bytes[j] === 0x2e) {
        j++;
        while (j < n && bytes[j] >= 0x30 && bytes[j] <= 0x39) j++;
      }
      if (j < n && (bytes[j] === 0x44 || bytes[j] === 0x64)) {
        const next = j + 1 < n ? bytes[j + 1] : 0;
        if (
          next === 0x2b ||
          next === 0x2d ||
          (next >= 0x30 && next <= 0x39)
        ) {
          bytes[j] = 0x45; // 'E'
          i = j + 1;
          continue;
        }
      }
      i = j;
      continue;
    }

    i++;
  }
  return bytes;
}

export function decodeStepString(quotedOrRaw: string): string {
  const trimmed = quotedOrRaw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return decodeStepStringBody(trimmed.slice(1, -1));
  }
  return decodeStepStringBody(quotedOrRaw);
}

export function decodeStepStringBody(raw: string): string {
  if (!raw) return '';
  let hasSpecial = false;
  for (let k = 0; k < raw.length; k++) {
    const cc = raw.charCodeAt(k);
    if (cc === 39 || cc === 92 || cc < 32) {
      hasSpecial = true;
      break;
    }
  }
  if (!hasSpecial) return raw;

  let out = '';
  let i = 0;
  const n = raw.length;
  let activePage = 'A';

  while (i < n) {
    const ch = raw[i];
    const code0 = raw.charCodeAt(i);

    if (code0 < 32) {
      if (code0 === 9 || code0 === 10 || code0 === 13) {
        out += ' ';
      }
      i++;
      continue;
    }

    if (ch === "'" && i + 1 < n && raw[i + 1] === "'") {
      out += "'";
      i += 2;
      continue;
    }

    if (ch === '\\') {
      if (i + 1 < n && raw[i + 1] === '\\') {
        out += '\\';
        i += 2;
        continue;
      }

      const nextUpper =
        i + 1 < n ? raw[i + 1].toUpperCase() : '';

      // \X2\<hex4...>\X0\ (UCS-2 / UTF-16BE)
      if (
        nextUpper === 'X' &&
        i + 3 < n &&
        raw[i + 2] === '2' &&
        raw[i + 3] === '\\'
      ) {
        const endX0 = findCaseInsensitiveTag(raw, '\\X0\\', i + 4);
        const nestedX2 = findCaseInsensitiveTag(raw, '\\X2\\', i + 4);
        const useNestedStop =
          nestedX2 !== -1 && (endX0 === -1 || nestedX2 < endX0);
        const endPos = useNestedStop
          ? nestedX2
          : endX0 !== -1
            ? endX0
            : n;
        const hexPart = raw.slice(i + 4, endPos).replace(/\s+/g, '');
        const units: number[] = [];
        for (let h = 0; h + 4 <= hexPart.length; h += 4) {
          const u = Number.parseInt(hexPart.slice(h, h + 4), 16);
          if (!Number.isNaN(u)) units.push(u);
        }
        for (let uIdx = 0; uIdx < units.length; uIdx++) {
          const u = units[uIdx];
          if (
            u >= 0xd800 &&
            u <= 0xdbff &&
            uIdx + 1 < units.length &&
            units[uIdx + 1] >= 0xdc00 &&
            units[uIdx + 1] <= 0xdfff
          ) {
            const cp =
              0x10000 + ((u - 0xd800) << 10) + (units[uIdx + 1] - 0xdc00);
            out += String.fromCodePoint(cp);
            uIdx++;
          } else if (u >= 32) {
            out += String.fromCharCode(u);
          }
        }
        i = useNestedStop ? nestedX2 : endX0 !== -1 ? endX0 + 4 : n;
        continue;
      }

      // \X4\<hex8...>\X0\ (UCS-4 / UTF-32BE)
      if (
        nextUpper === 'X' &&
        i + 3 < n &&
        raw[i + 2] === '4' &&
        raw[i + 3] === '\\'
      ) {
        const endX0 = findCaseInsensitiveTag(raw, '\\X0\\', i + 4);
        const hexPart = (
          endX0 !== -1 ? raw.slice(i + 4, endX0) : raw.slice(i + 4)
        ).replace(/\s+/g, '');
        for (let h = 0; h + 8 <= hexPart.length; h += 8) {
          const cp = Number.parseInt(hexPart.slice(h, h + 8), 16);
          if (
            !Number.isNaN(cp) &&
            cp >= 32 &&
            cp <= 0x10ffff &&
            !(cp >= 0xd800 && cp <= 0xdfff)
          ) {
            out += String.fromCodePoint(cp);
          }
        }
        i = endX0 !== -1 ? endX0 + 4 : n;
        continue;
      }

      // \X\<hex2> (8-bit ISO-8859)
      if (nextUpper === 'X' && i + 2 < n && raw[i + 2] === '\\' && i + 5 <= n) {
        const byteVal = Number.parseInt(raw.slice(i + 3, i + 5), 16);
        if (!Number.isNaN(byteVal)) {
          if (byteVal >= 32) {
            out += decode8BitShiftByte(byteVal, activePage);
          }
          i += 5;
          continue;
        }
      }

      // \P{A..I}\ ISO-8859 codepage selector
      if (nextUpper === 'P' && i + 3 < n && raw[i + 3] === '\\') {
        const pageChar = raw[i + 2].toUpperCase();
        if (pageChar >= 'A' && pageChar <= 'I') {
          activePage = pageChar;
        }
        i += 4;
        continue;
      }

      // \S\<char> 8-bit shift directive (adds 0x80 in active ISO-8859 page, e.g. \S\d -> 'ä')
      if (nextUpper === 'S' && i + 3 < n && raw[i + 2] === '\\') {
        const targetIdx = i + 3;
        if (
          raw[targetIdx] === "'" &&
          targetIdx + 1 < n &&
          raw[targetIdx + 1] === "'"
        ) {
          out += decode8BitShiftByte(0x27 + 0x80, activePage);
          i = targetIdx + 2;
        } else {
          out += decode8BitShiftByte(
            (raw.charCodeAt(targetIdx) & 0x7f) + 0x80,
            activePage,
          );
          i = targetIdx + 1;
        }
        continue;
      }

      // \Q\<decimal>\ Edition-3 decimal Unicode code point
      if (nextUpper === 'Q' && i + 2 < n && raw[i + 2] === '\\') {
        const closeSlash = raw.indexOf('\\', i + 3);
        if (closeSlash !== -1) {
          const decStr = raw.slice(i + 3, closeSlash).trim();
          if (/^\d+$/.test(decStr)) {
            const cp = Number.parseInt(decStr, 10);
            if (
              cp >= 32 &&
              cp <= 0x10ffff &&
              !(cp >= 0xd800 && cp <= 0xdfff)
            ) {
              out += String.fromCodePoint(cp);
            }
          }
          i = closeSlash + 1;
          continue;
        }
      }

      // \N\ (newline) or \T\ (tab)
      if (
        (nextUpper === 'N' || nextUpper === 'T') &&
        i + 2 < n &&
        raw[i + 2] === '\\'
      ) {
        out += ' ';
        i += 3;
        continue;
      }
    }

    out += ch;
    i++;
  }

  return out;
}

const asciiDecoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Advances past a STEP single-quoted literal `'...'` starting at `quoteStart` (`bytes[quoteStart] === 0x27`),
 * properly handling escaped doubled quotes `''`. Returns index immediately after closing `'`, or `-1` if incomplete.
 */
function skipStepQuotedBytes(
  bytes: Uint8Array,
  quoteStart: number,
  end: number,
): number {
  let p = quoteStart + 1;
  while (p < end) {
    const idx = bytes.indexOf(0x27, p);
    if (idx === -1 || idx >= end) return -1;
    if (idx + 1 < end && bytes[idx + 1] === 0x27) {
      p = idx + 2;
      continue;
    }
    // Guard against `' ` right at the exact last byte of a non-final chunk where next chunk might start with `'`
    return idx + 1;
  }
  return -1;
}

function extractStepQuotedString(
  bytes: Uint8Array,
  quoteStart: number,
  afterQuote: number,
): string {
  if (afterQuote - quoteStart <= 2) return '';
  const body = decodeStepRawBytes(bytes.subarray(quoteStart + 1, afterQuote - 1));
  return decodeStepStringBody(body);
}

/**
 * Finds the terminating `;` (`0x3B`) of a STEP statement starting from `start`,
 * skipping over `'...'` string literals and `/* ... * /` block comments.
 * Returns `-1` if `;` is not present before `limit`.
 */
function findStatementSemicolon(
  bytes: Uint8Array,
  start: number,
  limit: number,
): number {
  let p = start;
  while (p < limit) {
    const b = bytes[p];
    if (b === 0x3b) {
      return p;
    }
    if (b === 0x27) {
      // Single-quoted string
      p++;
      while (p < limit) {
        if (bytes[p] === 0x27) {
          if (p + 1 < limit && bytes[p + 1] === 0x27) {
            p += 2;
            continue;
          }
          // If quote sits on the exact boundary `limit - 1`, treat as incomplete in case next byte is `'`
          if (p + 1 >= limit) return -1;
          p++;
          break;
        }
        p++;
      }
      if (p >= limit) return -1;
      continue;
    }
    if (b === 0x2f && p + 1 < limit && bytes[p + 1] === 0x2a) {
      // /* ... */ block comment
      p += 2;
      let closed = false;
      while (p + 1 < limit) {
        if (bytes[p] === 0x2a && bytes[p + 1] === 0x2f) {
          p += 2;
          closed = true;
          break;
        }
        p++;
      }
      if (!closed) return -1;
      continue;
    }
    p++;
  }
  return -1;
}

/**
 * Zero-allocation ASCII byte float parser for STEP coordinates (e.g. `-576.98077`, `-2.856437E-5`, `0.`).
 * Advances `state.pos` past the parsed number.
 */
function parseNextFloatFromBytes(
  bytes: Uint8Array,
  start: number,
  end: number,
  outNextPos: { pos: number },
): number {
  let p = start;
  while (p < end) {
    const c = bytes[p];
    if (
      (c >= 0x30 && c <= 0x39) ||
      c === 0x2d ||
      c === 0x2b ||
      c === 0x2e
    ) {
      break;
    }
    p++;
  }
  if (p >= end) {
    outNextPos.pos = end;
    return Number.NaN;
  }

  let sign = 1;
  if (bytes[p] === 0x2d) {
    sign = -1;
    p++;
  } else if (bytes[p] === 0x2b) {
    p++;
  }

  let intPart = 0;
  while (p < end) {
    const d = bytes[p] - 0x30;
    if (d < 0 || d > 9) break;
    intPart = intPart * 10 + d;
    p++;
  }

  let fracPart = 0;
  let fracDiv = 1;
  if (p < end && bytes[p] === 0x2e) {
    p++;
    while (p < end) {
      const d = bytes[p] - 0x30;
      if (d < 0 || d > 9) break;
      if (fracDiv < 1e15) {
        fracPart = fracPart * 10 + d;
        fracDiv *= 10;
      }
      p++;
    }
  }

  let value = sign * (intPart + fracPart / fracDiv);

  if (
    p < end &&
    (bytes[p] === 0x45 ||
      bytes[p] === 0x65 ||
      bytes[p] === 0x44 ||
      bytes[p] === 0x64)
  ) {
    p++;
    let expSign = 1;
    if (p < end && bytes[p] === 0x2d) {
      expSign = -1;
      p++;
    } else if (p < end && bytes[p] === 0x2b) {
      p++;
    }
    let expVal = 0;
    while (p < end) {
      const d = bytes[p] - 0x30;
      if (d < 0 || d > 9) break;
      expVal = expVal * 10 + d;
      p++;
    }
    if (expVal !== 0) {
      value *= Math.pow(10, expSign * expVal);
    }
  }

  outNextPos.pos = p;
  return value;
}

function matchAsciiKeyword(
  bytes: Uint8Array,
  offset: number,
  end: number,
  kw: string,
): boolean {
  const len = kw.length;
  if (offset + len > end) return false;
  for (let i = 0; i < len; i++) {
    let b = bytes[offset + i];
    if (b >= 0x61 && b <= 0x7a) b -= 0x20;
    if (b !== kw.charCodeAt(i)) return false;
  }
  const nextByte = offset + len < end ? bytes[offset + len] : 0x28;
  return nextByte === 0x28 || nextByte <= 0x20 || nextByte === 0x2f;
}

type ByteSpan = { start: number; end: number };

/**
 * Splits top-level comma-separated arguments inside `ENTITY_NAME(arg0, arg1, ...)`
 * into byte spans `[start, end)` without allocating intermediate strings.
 */
function splitStepTopLevelArgSpans(
  bytes: Uint8Array,
  stmtStart: number,
  stmtEnd: number,
): ByteSpan[] {
  let openParen = -1;
  for (let i = stmtStart; i < stmtEnd; i++) {
    if (bytes[i] === 0x28) {
      openParen = i;
      break;
    }
  }
  if (openParen === -1) return [];

  let closeParen = stmtEnd;
  for (let i = stmtEnd - 1; i > openParen; i--) {
    if (bytes[i] === 0x29) {
      closeParen = i;
      break;
    }
  }

  const spans: ByteSpan[] = [];
  let depth = 0;
  let segStart = openParen + 1;
  let p = openParen + 1;
  while (p < closeParen) {
    const b = bytes[p];
    if (b === 0x27) {
      const next = skipStepQuotedBytes(bytes, p, closeParen);
      if (next === -1) break;
      p = next;
      continue;
    }
    if (b === 0x2f && p + 1 < closeParen && bytes[p + 1] === 0x2a) {
      p += 2;
      while (p + 1 < closeParen && !(bytes[p] === 0x2a && bytes[p + 1] === 0x2f)) {
        p++;
      }
      p += 2;
      continue;
    }
    if (b === 0x28) {
      depth++;
    } else if (b === 0x29) {
      if (depth > 0) depth--;
    } else if (b === 0x2c && depth === 0) {
      spans.push({ start: segStart, end: p });
      segStart = p + 1;
    }
    p++;
  }
  if (segStart <= closeParen) {
    spans.push({ start: segStart, end: closeParen });
  }
  return spans;
}

function parsePositiveIntsInSpan(
  bytes: Uint8Array,
  span: ByteSpan,
): Int32Array {
  const out = new GrowableInt32(64);
  let p = span.start;
  while (p < span.end) {
    const b = bytes[p];
    if (b >= 0x30 && b <= 0x39) {
      let val = 0;
      while (p < span.end) {
        const d = bytes[p] - 0x30;
        if (d < 0 || d > 9) break;
        val = val * 10 + d;
        p++;
      }
      out.push(val);
      continue;
    }
    p++;
  }
  return out.toExact();
}

function parseNestedIntTuplesToTriangles(
  bytes: Uint8Array,
  span: ByteSpan,
  mode: 'triangles' | 'strips' | 'fans',
  target: GrowableInt32,
): void {
  let p = span.start;
  // Find outer '(' of `((...), (...))`
  while (p < span.end && bytes[p] <= 0x20) p++;
  if (p >= span.end || bytes[p] !== 0x28) return;
  p++; // inside outer '('

  const tupleBuf: number[] = [];
  while (p < span.end) {
    const b = bytes[p];
    if (b === 0x28) {
      // Start of inner tuple `(i1, i2, i3, ...)`
      tupleBuf.length = 0;
      p++;
      while (p < span.end && bytes[p] !== 0x29) {
        const c = bytes[p];
        if (c >= 0x30 && c <= 0x39) {
          let val = 0;
          while (p < span.end) {
            const d = bytes[p] - 0x30;
            if (d < 0 || d > 9) break;
            val = val * 10 + d;
            p++;
          }
          tupleBuf.push(val);
          continue;
        }
        p++;
      }
      if (p < span.end && bytes[p] === 0x29) p++;

      if (tupleBuf.length >= 3) {
        if (mode === 'triangles') {
          target.push(tupleBuf[0]);
          target.push(tupleBuf[1]);
          target.push(tupleBuf[2]);
        } else if (mode === 'strips') {
          for (let m = 0; m + 2 < tupleBuf.length; m++) {
            if ((m & 1) === 0) {
              target.push(tupleBuf[m]);
              target.push(tupleBuf[m + 1]);
              target.push(tupleBuf[m + 2]);
            } else {
              target.push(tupleBuf[m + 1]);
              target.push(tupleBuf[m]);
              target.push(tupleBuf[m + 2]);
            }
          }
        } else {
          const center = tupleBuf[0];
          for (let m = 1; m + 1 < tupleBuf.length; m++) {
            target.push(center);
            target.push(tupleBuf[m]);
            target.push(tupleBuf[m + 1]);
          }
        }
      }
      continue;
    }
    p++;
  }
}

function scanAllEntityRefsInRange(
  bytes: Uint8Array,
  start: number,
  end: number,
): number[] {
  const ids: number[] = [];
  let p = start;
  while (p < end) {
    const b = bytes[p];
    if (b === 0x27) {
      const next = skipStepQuotedBytes(bytes, p, end);
      if (next === -1) break;
      p = next;
      continue;
    }
    if (b === 0x23) {
      p++;
      let id = 0;
      let digits = 0;
      while (p < end) {
        const d = bytes[p] - 0x30;
        if (d < 0 || d > 9) break;
        id = id * 10 + d;
        digits++;
        p++;
      }
      if (digits > 0) ids.push(id);
      continue;
    }
    p++;
  }
  return ids;
}

function scanLastStepBoolean(
  bytes: Uint8Array,
  start: number,
  end: number,
): boolean {
  // Scan backward from `;` for `.T.` or `.F.`
  for (let p = end - 1; p >= start + 2; p--) {
    if (bytes[p] === 0x2e && bytes[p - 2] === 0x2e) {
      const mid = bytes[p - 1];
      if (mid === 0x54 || mid === 0x74) return true;
      if (mid === 0x46 || mid === 0x66) return false;
    }
  }
  return true;
}

function extractFirstTwoQuotedStrings(
  bytes: Uint8Array,
  start: number,
  end: number,
): [string, string] {
  let first = '';
  let second = '';
  let count = 0;
  let p = start;
  while (p < end && count < 2) {
    if (bytes[p] === 0x27) {
      const after = skipStepQuotedBytes(bytes, p, end);
      if (after === -1) break;
      const val = extractStepQuotedString(bytes, p, after);
      if (count === 0) first = val;
      else second = val;
      count++;
      p = after;
      continue;
    }
    p++;
  }
  return [first, second];
}

async function estimateMaxStepEntityId(blob: Blob): Promise<number> {
  const tailSize = Math.min(blob.size, 512 * 1024);
  const tailBytes = new Uint8Array(
    await blob.slice(blob.size - tailSize, blob.size).arrayBuffer(),
  );
  let maxId = 65_536;
  let p = 0;
  while (p < tailBytes.length) {
    if (tailBytes[p] === 0x23) {
      p++;
      let id = 0;
      let digits = 0;
      while (p < tailBytes.length) {
        const d = tailBytes[p] - 0x30;
        if (d < 0 || d > 9) break;
        id = id * 10 + d;
        digits++;
        p++;
      }
      if (digits > 0 && id > maxId && id < 500_000_000) {
        maxId = id;
      }
      continue;
    }
    p++;
  }
  return maxId;
}

type ParsedStepShell = {
  shellId: number;
  name: string;
  faceIds: Int32Array;
};

/**
 * High-capacity `Blob.slice()` streaming parser for faceted ISO 10303-21 STEP files
 * (`.step` / `.stp` AP203 / AP214 / AP242 containing `POLY_LOOP` + `OPEN_SHELL` / `CLOSED_SHELL`).
 *
 * Designed specifically to load multi-hundred-MB and multi-GB STEP exports (e.g. 2.7+ GB, 70M+ lines,
 * 9.25M+ triangles) in 16 MiB chunks without ever calling `File.arrayBuffer()` (bypassing Chromium's
 * 2 GiB `NotReadableError` limit and 32-bit WebAssembly's 2–4 GB heap ceiling).
 */
export async function parseFacetedStepBlob(
  blob: Blob,
  fileName: string,
): Promise<CadModel> {
  const t0 = performance.now();
  const totalBytes = blob.size;
  const estMaxId = await estimateMaxStepEntityId(blob);

  let entityRef = new Int32Array(estMaxId + 4096);
  const ensureEntityCapacity = (id: number) => {
    if (id >= entityRef.length) {
      const nextLen = Math.max(id + 4096, Math.floor(entityRef.length * 1.5));
      const grown = new Int32Array(nextLen);
      grown.set(entityRef);
      entityRef = grown;
    }
  };

  const posX = new GrowableFloat32(262_144);
  const posY = new GrowableFloat32(262_144);
  const posZ = new GrowableFloat32(262_144);

  const triP0 = new GrowableInt32(524_288);
  const triP1 = new GrowableInt32(524_288);
  const triP2 = new GrowableInt32(524_288);
  const extraLoopTris = new Map<number, number[]>();
  const deferredFaceBounds: {
    faceId: number;
    boundId: number;
  }[] = [];

  const shells: ParsedStepShell[] = [];
  // Metadata maps (compact: only product/shell/color/assembly entities, typically dozens to a few thousand)
  const solidToShells = new Map<number, { name: string; shellIds: number[] }>();
  const shapeRepToItems = new Map<number, { name: string; itemIds: number[] }>();
  const productNames = new Map<number, string>();
  const formationToProduct = new Map<number, number>();
  const prodDefToFormation = new Map<number, number>();
  const prodDefShapeToDef = new Map<number, number>();
  const sdrList: { pdsId: number; shapeRepId: number }[] = [];
  const nauoList: {
    nauoId: number;
    name: string;
    parentDefId: number;
    childDefId: number;
  }[] = [];

  const colourRgbMap = new Map<number, [number, number, number]>();
  const styleChainTarget = new Map<number, number>();
  const styledItems: { styleId: number; targetId: number }[] = [];

  // AP242 Tessellated Geometry (ISO 10303-42) tables
  const coordLists = new Map<number, { baseGv: number; count: number }>();
  const tessFaces: {
    faceId: number;
    name: string;
    coordListId: number;
    pnindex: Int32Array;
    tris: Int32Array;
  }[] = [];
  let maxSeenEntityId = estMaxId;

  let unitScaleToMm = 1;
  let hasCurvedNurbsSurface = false;

  // Streaming state across 16 MiB Blob slices
  let carryover: Uint8Array = new Uint8Array(0);
  let activeShell: {
    shellId: number;
    name: string;
    faceIds: GrowableInt32;
  } | null = null;

  const numPos = { pos: 0 };

  for (let fileOffset = 0; fileOffset < totalBytes; fileOffset += STREAM_SLICE_BYTES) {
    const sliceEnd = Math.min(totalBytes, fileOffset + STREAM_SLICE_BYTES);
    const isFinalChunk = sliceEnd >= totalBytes;
    const rawChunk = new Uint8Array(
      await blob.slice(fileOffset, sliceEnd).arrayBuffer(),
    );

    let buf: Uint8Array;
    if (carryover.byteLength > 0) {
      buf = new Uint8Array(carryover.byteLength + rawChunk.byteLength);
      buf.set(carryover, 0);
      buf.set(rawChunk, carryover.byteLength);
      carryover = new Uint8Array(0);
    } else {
      buf = rawChunk;
    }

    const bufLen = buf.byteLength;
    let p = 0;

    while (p < bufLen) {
      // Mode A: Streaming a potentially multi-megabyte OPEN_SHELL / CLOSED_SHELL `(#f1,#f2,...)` list
      if (activeShell !== null) {
        const safeScanLimit = isFinalChunk ? bufLen : Math.max(p, bufLen - 64);
        let closedParen = -1;

        let sp = p;
        while (sp < safeScanLimit) {
          const b = buf[sp];
          if (b === 0x29) {
            closedParen = sp;
            break;
          }
          if (b === 0x23) {
            sp++;
            let fid = 0;
            let digits = 0;
            while (sp < bufLen) {
              const d = buf[sp] - 0x30;
              if (d < 0 || d > 9) break;
              fid = fid * 10 + d;
              digits++;
              sp++;
            }
            if (digits > 0) {
              activeShell.faceIds.push(fid);
            }
            continue;
          }
          sp++;
        }

        if (closedParen !== -1) {
          // Locate terminating `;` of OPEN_SHELL / CLOSED_SHELL
          const semi = buf.indexOf(0x3b, closedParen + 1);
          if (semi === -1 && !isFinalChunk) {
            // Almost at chunk edge right between `)` and `;` -> carry from closedParen
            carryover = buf.slice(closedParen);
            p = bufLen;
            break;
          }
          shells.push({
            shellId: activeShell.shellId,
            name: activeShell.name,
            faceIds: activeShell.faceIds.toExact(),
          });
          activeShell = null;
          p = semi !== -1 ? semi + 1 : bufLen;
          continue;
        }

        // Not closed yet -> carry remaining tail (< 64 bytes) to next chunk
        if (!isFinalChunk && sp < bufLen) {
          carryover = buf.slice(sp);
        }
        p = bufLen;
        break;
      }

      // Mode B: Standard STEP statement scanning (`#id = ...;`)
      while (
        p < bufLen &&
        (buf[p] <= 0x20 ||
          buf[p] === 0x3b /* stray ';' from ';;' */ ||
          buf[p] === 0xef ||
          buf[p] === 0xbb ||
          buf[p] === 0xbf)
      ) {
        p++;
      }
      if (p >= bufLen) break;

      // Skip block comments `/* ... */` between statements
      if (buf[p] === 0x2f && p + 1 < bufLen && buf[p + 1] === 0x2a) {
        let cp = p + 2;
        let closed = false;
        while (cp + 1 < bufLen) {
          if (buf[cp] === 0x2a && buf[cp + 1] === 0x2f) {
            cp += 2;
            closed = true;
            break;
          }
          cp++;
        }
        if (!closed) {
          if (!isFinalChunk) carryover = buf.slice(p);
          break;
        }
        p = cp;
        continue;
      }

      // Non-entity header lines (`ISO-10303-21;`, `HEADER;`, `DATA;`, `ENDSEC;`, `END-ISO-10303-21;`)
      if (buf[p] !== 0x23) {
        const semi = findStatementSemicolon(buf, p, bufLen);
        if (semi === -1) {
          if (!isFinalChunk) carryover = buf.slice(p);
          break;
        }
        p = semi + 1;
        continue;
      }

      // Parse `#<entityId> =`
      const stmtStart = p;
      p++; // skip '#'
      let entityId = 0;
      let idDigits = 0;
      while (p < bufLen) {
        const d = buf[p] - 0x30;
        if (d < 0 || d > 9) break;
        entityId = entityId * 10 + d;
        idDigits++;
        p++;
      }
      if (entityId > maxSeenEntityId) {
        maxSeenEntityId = entityId;
      }
      while (p < bufLen && buf[p] <= 0x20) p++;
      if (p >= bufLen || idDigits === 0 || buf[p] !== 0x3d) {
        if (!isFinalChunk && bufLen - stmtStart < 4096) {
          carryover = buf.slice(stmtStart);
          break;
        }
        const semi = buf.indexOf(0x3b, p);
        p = semi !== -1 ? semi + 1 : bufLen;
        continue;
      }
      p++; // skip '='
      while (p < bufLen && buf[p] <= 0x20) p++;
      if (p >= bufLen) {
        if (!isFinalChunk) carryover = buf.slice(stmtStart);
        break;
      }

      // Check for OPEN_SHELL, CLOSED_SHELL, or TESSELLATED_SHELL BEFORE searching for `;`, because its face list can span 80+ MiB!
      const rawFirst = buf[p];
      const firstChar =
        rawFirst >= 0x61 && rawFirst <= 0x7a ? rawFirst - 0x20 : rawFirst;
      if (
        (firstChar === 0x4f && matchAsciiKeyword(buf, p, bufLen, 'OPEN_SHELL')) ||
        (firstChar === 0x43 && matchAsciiKeyword(buf, p, bufLen, 'CLOSED_SHELL')) ||
        (firstChar === 0x54 &&
          matchAsciiKeyword(buf, p, bufLen, 'TESSELLATED_SHELL'))
      ) {
        // Ensure the shell's `'name', (` header prefix is fully inside this chunk
        if (!isFinalChunk && bufLen - stmtStart < 2048) {
          carryover = buf.slice(stmtStart);
          break;
        }
        const openParen1 = buf.indexOf(0x28, p);
        if (openParen1 === -1) {
          if (!isFinalChunk) carryover = buf.slice(stmtStart);
          break;
        }
        let hp = openParen1 + 1;
        while (hp < bufLen && buf[hp] <= 0x20) hp++;
        let shellName = '';
        if (hp < bufLen && buf[hp] === 0x27) {
          const afterQ = skipStepQuotedBytes(buf, hp, bufLen);
          if (afterQ === -1) {
            if (!isFinalChunk) carryover = buf.slice(stmtStart);
            break;
          }
          shellName = extractStepQuotedString(buf, hp, afterQ);
          hp = afterQ;
        }
        const listOpenParen = buf.indexOf(0x28, hp);
        if (listOpenParen === -1) {
          if (!isFinalChunk) carryover = buf.slice(stmtStart);
          break;
        }
        activeShell = {
          shellId: entityId,
          name: shellName,
          faceIds: new GrowableInt32(1024),
        };
        p = listOpenParen + 1;
        continue;
      }

      // All other STEP statements fit easily within a single statement bounded by `;`
      const semi = findStatementSemicolon(buf, p, bufLen);
      if (semi === -1) {
        if (!isFinalChunk) {
          carryover = buf.slice(stmtStart);
        }
        break;
      }

      // Fast first-byte dispatch across the 70M+ statements
      if (firstChar === 0x43) {
        // 'C': CARTESIAN_POINT | COLOUR_RGB | CONVERSION_BASED_UNIT | COORDINATES_LIST | COMPLEX_TRIANGULATED_*
        if (matchAsciiKeyword(buf, p, semi, 'CARTESIAN_POINT')) {
          let cp = p + 15;
          while (cp < semi && buf[cp] !== 0x28) cp++;
          cp++; // inside outer '('
          while (cp < semi && buf[cp] <= 0x20) cp++;
          if (cp < semi && buf[cp] === 0x27) {
            const afterName = skipStepQuotedBytes(buf, cp, semi);
            if (afterName !== -1) cp = afterName;
          }
          const coordOpen = buf.indexOf(0x28, cp);
          if (coordOpen !== -1 && coordOpen < semi) {
            const x = parseNextFloatFromBytes(buf, coordOpen + 1, semi, numPos);
            const y = parseNextFloatFromBytes(buf, numPos.pos, semi, numPos);
            const z = parseNextFloatFromBytes(buf, numPos.pos, semi, numPos);
            if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
              const vIdx = posX.push(x);
              posY.push(y);
              posZ.push(z);
              ensureEntityCapacity(entityId);
              entityRef[entityId] = vIdx + 1; // 1-based vertex index
            }
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'COORDINATES_LIST')) {
          const argSpans = splitStepTopLevelArgSpans(buf, p + 16, semi);
          if (argSpans.length >= 3) {
            const ptsSpan = argSpans[2];
            let cp = ptsSpan.start;
            while (cp < ptsSpan.end && buf[cp] <= 0x20) cp++;
            if (cp < ptsSpan.end && buf[cp] === 0x28) {
              cp++; // inside outer '('
              let baseGv = 0;
              let ptCount = 0;
              while (cp < ptsSpan.end) {
                if (buf[cp] === 0x28) {
                  let closeTuple = cp + 1;
                  while (closeTuple < ptsSpan.end && buf[closeTuple] !== 0x29) {
                    closeTuple++;
                  }
                  const x = parseNextFloatFromBytes(buf, cp + 1, closeTuple, numPos);
                  const y = parseNextFloatFromBytes(
                    buf,
                    numPos.pos,
                    closeTuple,
                    numPos,
                  );
                  const z = parseNextFloatFromBytes(
                    buf,
                    numPos.pos,
                    closeTuple,
                    numPos,
                  );
                  const vIdx = posX.push(Number.isFinite(x) ? x : 0);
                  posY.push(Number.isFinite(y) ? y : 0);
                  posZ.push(Number.isFinite(z) ? z : 0);
                  if (ptCount === 0) baseGv = vIdx + 1;
                  ptCount++;
                  cp = closeTuple + 1;
                  continue;
                }
                cp++;
              }
              if (ptCount > 0) {
                coordLists.set(entityId, { baseGv, count: ptCount });
              }
            }
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'COMPLEX_TRIANGULATED_FACE') ||
          matchAsciiKeyword(buf, p, semi, 'COMPLEX_TRIANGULATED_SURFACE_SET')
        ) {
          const isFace = matchAsciiKeyword(
            buf,
            p,
            semi,
            'COMPLEX_TRIANGULATED_FACE',
          );
          const kwLen = isFace ? 25 : 32;
          const [name] = extractFirstTwoQuotedStrings(buf, p + kwLen, semi);
          const argSpans = splitStepTopLevelArgSpans(buf, p + kwLen, semi);
          // Supports both 8-arg COMPLEX_TRIANGULATED_FACE / 7-arg COMPLEX_TRIANGULATED_SURFACE_SET
          // and 6-arg variants where optional geometric_link / pnindex is omitted:
          // strips is always second-to-last, fans is always last.
          if (argSpans.length >= 6) {
            const stripsPos = argSpans.length - 2;
            const fansPos = argSpans.length - 1;
            const pnIdxPos = argSpans.length >= 7 ? argSpans.length - 3 : -1;
            const coordRefs = scanAllEntityRefsInRange(
              buf,
              argSpans[1].start,
              argSpans[1].end,
            );
            if (coordRefs.length > 0) {
              const pnindex =
                pnIdxPos >= 4
                  ? parsePositiveIntsInSpan(buf, argSpans[pnIdxPos])
                  : new Int32Array(0);
              const trisBuf = new GrowableInt32(256);
              parseNestedIntTuplesToTriangles(
                buf,
                argSpans[stripsPos],
                'strips',
                trisBuf,
              );
              parseNestedIntTuplesToTriangles(
                buf,
                argSpans[fansPos],
                'fans',
                trisBuf,
              );
              if (trisBuf.length >= 3) {
                tessFaces.push({
                  faceId: entityId,
                  name,
                  coordListId: coordRefs[0],
                  pnindex,
                  tris: trisBuf.toExact(),
                });
              }
            }
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'COLOUR_RGB')) {
          let cp = p + 10;
          while (cp < semi && buf[cp] !== 0x28) cp++;
          cp++;
          while (cp < semi && buf[cp] <= 0x20) cp++;
          if (cp < semi && buf[cp] === 0x27) {
            const afterName = skipStepQuotedBytes(buf, cp, semi);
            if (afterName !== -1) cp = afterName;
          }
          const r = parseNextFloatFromBytes(buf, cp, semi, numPos);
          const g = parseNextFloatFromBytes(buf, numPos.pos, semi, numPos);
          const b = parseNextFloatFromBytes(buf, numPos.pos, semi, numPos);
          if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
            colourRgbMap.set(entityId, [
              Math.max(0, Math.min(1, r)),
              Math.max(0, Math.min(1, g)),
              Math.max(0, Math.min(1, b)),
            ]);
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'CONVERSION_BASED_UNIT')) {
          const text = asciiDecoder.decode(buf.subarray(p, semi)).toUpperCase();
          if (text.includes('INCH') || text.includes("'IN'")) {
            unitScaleToMm = 25.4;
          } else if (text.includes('FOOT') || text.includes('FEET') || text.includes("'FT'")) {
            unitScaleToMm = 304.8;
          } else if (text.includes('YARD')) {
            unitScaleToMm = 914.4;
          } else if (text.includes('MILE')) {
            unitScaleToMm = 1_609_344;
          } else if (text.includes('CENTIMET')) {
            unitScaleToMm = 10;
          } else if (text.includes('MICRON') || text.includes('MICROMET')) {
            unitScaleToMm = 0.001;
          } else if (
            text.includes('METRE') ||
            text.includes('METER')
          ) {
            if (!text.includes('MILLI')) unitScaleToMm = 1000;
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'CYLINDRICAL_SURFACE') ||
          matchAsciiKeyword(buf, p, semi, 'CONICAL_SURFACE')
        ) {
          hasCurvedNurbsSurface = true;
        }
      } else if (firstChar === 0x50) {
        // 'P': POLY_LOOP | PRODUCT | PRODUCT_DEFINITION | PRODUCT_DEFINITION_FORMATION | PRODUCT_DEFINITION_SHAPE | PRESENTATION_STYLE_ASSIGNMENT
        if (matchAsciiKeyword(buf, p, semi, 'POLY_LOOP')) {
          let cp = p + 9;
          while (cp < semi && buf[cp] !== 0x28) cp++;
          cp++;
          while (cp < semi && buf[cp] <= 0x20) cp++;
          if (cp < semi && buf[cp] === 0x27) {
            const afterName = skipStepQuotedBytes(buf, cp, semi);
            if (afterName !== -1) cp = afterName;
          }
          const listOpen = buf.indexOf(0x28, cp);
          if (listOpen !== -1 && listOpen < semi) {
            // Fast inline scan of `#ptId` integers inside `(#p0,#p1,#p2,...)`
            let lp = listOpen + 1;
            let p0 = 0;
            let p1 = 0;
            let p2 = 0;
            let count = 0;
            let extraPts: number[] | null = null;

            while (lp < semi && buf[lp] !== 0x29) {
              if (buf[lp] === 0x23) {
                lp++;
                let pid = 0;
                let digits = 0;
                while (lp < semi) {
                  const d = buf[lp] - 0x30;
                  if (d < 0 || d > 9) break;
                  pid = pid * 10 + d;
                  digits++;
                  lp++;
                }
                if (digits > 0) {
                  if (count === 0) p0 = pid;
                  else if (count === 1) p1 = pid;
                  else if (count === 2) p2 = pid;
                  else {
                    if (!extraPts) extraPts = [];
                    extraPts.push(pid);
                  }
                  count++;
                }
                continue;
              }
              lp++;
            }

            if (count >= 3) {
              const firstTriIdx = triP0.push(p0);
              triP1.push(p1);
              triP2.push(p2);
              ensureEntityCapacity(entityId);
              entityRef[entityId] = firstTriIdx + 1;

              if (extraPts !== null) {
                const fanIndices: number[] = [];
                let prevPt = p2;
                for (const nextPt of extraPts) {
                  const fIdx = triP0.push(p0);
                  triP1.push(prevPt);
                  triP2.push(nextPt);
                  fanIndices.push(fIdx + 1);
                  prevPt = nextPt;
                }
                extraLoopTris.set(entityId, fanIndices);
              }
            }
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'PRODUCT_DEFINITION_FORMATION') ||
          matchAsciiKeyword(
            buf,
            p,
            semi,
            'PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE',
          )
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 28, semi);
          if (refs.length > 0) {
            formationToProduct.set(entityId, refs[0]);
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'PRODUCT_DEFINITION_SHAPE')) {
          const refs = scanAllEntityRefsInRange(buf, p + 24, semi);
          if (refs.length > 0) {
            prodDefShapeToDef.set(entityId, refs[0]);
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'PRODUCT_DEFINITION')) {
          const refs = scanAllEntityRefsInRange(buf, p + 18, semi);
          if (refs.length > 0) {
            prodDefToFormation.set(entityId, refs[0]);
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'PRODUCT')) {
          const [code, label] = extractFirstTwoQuotedStrings(buf, p + 7, semi);
          productNames.set(entityId, label.trim() || code.trim() || `Part_${entityId}`);
        } else if (
          matchAsciiKeyword(buf, p, semi, 'PRESENTATION_STYLE_ASSIGNMENT')
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 29, semi);
          if (refs.length > 0) {
            styleChainTarget.set(entityId, refs[0]);
          }
        }
      } else if (firstChar === 0x46) {
        // 'F': FACE_OUTER_BOUND | FACE_BOUND | FACE_SURFACE | FACETED_BREP | FILL_AREA_STYLE | FILL_AREA_STYLE_COLOUR
        if (
          matchAsciiKeyword(buf, p, semi, 'FACE_OUTER_BOUND') ||
          matchAsciiKeyword(buf, p, semi, 'FACE_BOUND')
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 10, semi);
          if (refs.length > 0) {
            const orient = scanLastStepBoolean(buf, p + 10, semi);
            ensureEntityCapacity(entityId);
            entityRef[entityId] = orient ? refs[0] : -refs[0];
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'FACE_SURFACE')) {
          const refs = scanAllEntityRefsInRange(buf, p + 12, semi);
          if (refs.length >= 1) {
            const firstBoundId = refs[0];
            ensureEntityCapacity(entityId);
            const resolvedLoop =
              firstBoundId < entityRef.length ? entityRef[firstBoundId] : 0;
            if (resolvedLoop !== 0) {
              entityRef[entityId] = resolvedLoop;
            } else {
              deferredFaceBounds.push({
                faceId: entityId,
                boundId: firstBoundId,
              });
            }
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'FILL_AREA_STYLE_COLOUR') ||
          matchAsciiKeyword(buf, p, semi, 'FILL_AREA_STYLE')
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 15, semi);
          if (refs.length > 0) {
            styleChainTarget.set(entityId, refs[0]);
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'FACETED_BREP')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 12, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 12, semi);
          if (refs.length > 0) {
            solidToShells.set(entityId, { name, shellIds: refs });
          }
        }
      } else if (firstChar === 0x41) {
        // 'A': ADVANCED_FACE | ADVANCED_BREP_SHAPE_REPRESENTATION
        if (matchAsciiKeyword(buf, p, semi, 'ADVANCED_FACE')) {
          const refs = scanAllEntityRefsInRange(buf, p + 13, semi);
          if (refs.length >= 1) {
            const firstBoundId = refs[0];
            ensureEntityCapacity(entityId);
            const resolvedLoop =
              firstBoundId < entityRef.length ? entityRef[firstBoundId] : 0;
            if (resolvedLoop !== 0) {
              entityRef[entityId] = resolvedLoop;
            } else {
              deferredFaceBounds.push({
                faceId: entityId,
                boundId: firstBoundId,
              });
            }
          }
        } else if (
          matchAsciiKeyword(
            buf,
            p,
            semi,
            'ADVANCED_BREP_SHAPE_REPRESENTATION',
          )
        ) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 34, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 34, semi);
          if (refs.length > 0) {
            shapeRepToItems.set(entityId, {
              name,
              itemIds: refs.slice(0, -1),
            });
          }
        }
      } else if (firstChar === 0x53) {
        // 'S': SHELL_BASED_SURFACE_MODEL | SHAPE_DEFINITION_REPRESENTATION | SHAPE_REPRESENTATION | STYLED_ITEM | SURFACE_STYLE_* | SURFACE_SIDE_STYLE | SPHERICAL_SURFACE
        if (matchAsciiKeyword(buf, p, semi, 'SHELL_BASED_SURFACE_MODEL')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 25, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 25, semi);
          if (refs.length > 0) {
            solidToShells.set(entityId, { name, shellIds: refs });
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'SHAPE_DEFINITION_REPRESENTATION')
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 31, semi);
          if (refs.length >= 2) {
            sdrList.push({ pdsId: refs[0], shapeRepId: refs[1] });
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'SHAPE_REPRESENTATION')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 20, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 20, semi);
          if (refs.length > 0) {
            shapeRepToItems.set(entityId, {
              name,
              itemIds: refs.slice(0, -1),
            });
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'STYLED_ITEM')) {
          const refs = scanAllEntityRefsInRange(buf, p + 11, semi);
          if (refs.length >= 2) {
            styledItems.push({
              styleId: refs[0],
              targetId: refs[refs.length - 1],
            });
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'SURFACE_STYLE_FILL_AREA') ||
          matchAsciiKeyword(buf, p, semi, 'SURFACE_SIDE_STYLE') ||
          matchAsciiKeyword(buf, p, semi, 'SURFACE_STYLE_USAGE')
        ) {
          const refs = scanAllEntityRefsInRange(buf, p + 18, semi);
          if (refs.length > 0) {
            styleChainTarget.set(entityId, refs[0]);
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'SPHERICAL_SURFACE') ||
          matchAsciiKeyword(buf, p, semi, 'SURFACE_OF_REVOLUTION') ||
          matchAsciiKeyword(buf, p, semi, 'SURFACE_OF_LINEAR_EXTRUSION')
        ) {
          hasCurvedNurbsSurface = true;
        }
      } else if (firstChar === 0x4d) {
        // 'M': MANIFOLD_SURFACE_SHAPE_REPRESENTATION | MANIFOLD_SOLID_BREP
        if (
          matchAsciiKeyword(
            buf,
            p,
            semi,
            'MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
          )
        ) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 37, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 37, semi);
          if (refs.length > 0) {
            shapeRepToItems.set(entityId, {
              name,
              itemIds: refs.slice(0, -1),
            });
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'MANIFOLD_SOLID_BREP')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 19, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 19, semi);
          if (refs.length > 0) {
            solidToShells.set(entityId, { name, shellIds: [refs[0]] });
          }
        }
      } else if (firstChar === 0x42) {
        // 'B': BREP_WITH_VOIDS | B_SPLINE_SURFACE*
        if (matchAsciiKeyword(buf, p, semi, 'BREP_WITH_VOIDS')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 15, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 15, semi);
          if (refs.length > 0) {
            solidToShells.set(entityId, { name, shellIds: [refs[0]] });
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'B_SPLINE_SURFACE') ||
          matchAsciiKeyword(buf, p, semi, 'B_SPLINE_SURFACE_WITH_KNOTS') ||
          matchAsciiKeyword(buf, p, semi, 'BOUNDED_SURFACE')
        ) {
          hasCurvedNurbsSurface = true;
        }
      } else if (firstChar === 0x4e) {
        // 'N': NEXT_ASSEMBLY_USAGE_OCCURRENCE
        if (
          matchAsciiKeyword(buf, p, semi, 'NEXT_ASSEMBLY_USAGE_OCCURRENCE')
        ) {
          const [, instName] = extractFirstTwoQuotedStrings(buf, p + 30, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 30, semi);
          if (refs.length >= 2) {
            nauoList.push({
              nauoId: entityId,
              name: instName,
              parentDefId: refs[0],
              childDefId: refs[1],
            });
          }
        }
      } else if (firstChar === 0x54) {
        // 'T': TRIANGULATED_FACE | TRIANGULATED_SURFACE_SET | TESSELLATED_SOLID | TESSELLATED_SHAPE_REPRESENTATION | TOROIDAL_SURFACE
        if (
          matchAsciiKeyword(buf, p, semi, 'TRIANGULATED_FACE') ||
          matchAsciiKeyword(buf, p, semi, 'TRIANGULATED_SURFACE_SET')
        ) {
          const isFace = matchAsciiKeyword(buf, p, semi, 'TRIANGULATED_FACE');
          const kwLen = isFace ? 17 : 24;
          const [name] = extractFirstTwoQuotedStrings(buf, p + kwLen, semi);
          const argSpans = splitStepTopLevelArgSpans(buf, p + kwLen, semi);
          // Supports both 7-arg TRIANGULATED_FACE and 6-arg TRIANGULATED_SURFACE_SET / compact TRIANGULATED_FACE:
          // triangles is always the last argument, pnindex is second-to-last (if flat integer list).
          if (argSpans.length >= 5) {
            const trisPos = argSpans.length - 1;
            const pnIdxPos = argSpans.length >= 6 ? argSpans.length - 2 : -1;
            const coordRefs = scanAllEntityRefsInRange(
              buf,
              argSpans[1].start,
              argSpans[1].end,
            );
            if (coordRefs.length > 0) {
              const pnindex =
                pnIdxPos >= 4
                  ? parsePositiveIntsInSpan(buf, argSpans[pnIdxPos])
                  : new Int32Array(0);
              const trisBuf = new GrowableInt32(256);
              parseNestedIntTuplesToTriangles(
                buf,
                argSpans[trisPos],
                'triangles',
                trisBuf,
              );
              if (trisBuf.length >= 3) {
                tessFaces.push({
                  faceId: entityId,
                  name,
                  coordListId: coordRefs[0],
                  pnindex,
                  tris: trisBuf.toExact(),
                });
              }
            }
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'TESSELLATED_SOLID')) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 17, semi);
          const argSpans = splitStepTopLevelArgSpans(buf, p + 17, semi);
          const refs =
            argSpans.length >= 2
              ? scanAllEntityRefsInRange(buf, argSpans[1].start, argSpans[1].end)
              : scanAllEntityRefsInRange(buf, p + 17, semi);
          if (refs.length > 0) {
            solidToShells.set(entityId, { name, shellIds: refs });
          }
        } else if (
          matchAsciiKeyword(buf, p, semi, 'TESSELLATED_SHAPE_REPRESENTATION')
        ) {
          const [name] = extractFirstTwoQuotedStrings(buf, p + 32, semi);
          const refs = scanAllEntityRefsInRange(buf, p + 32, semi);
          if (refs.length > 0) {
            shapeRepToItems.set(entityId, {
              name,
              itemIds: refs.slice(0, -1),
            });
          }
        } else if (matchAsciiKeyword(buf, p, semi, 'TOROIDAL_SURFACE')) {
          hasCurvedNurbsSurface = true;
        }
      } else if (firstChar === 0x44) {
        // 'D': DRAUGHTING_PRE_DEFINED_COLOUR
        if (matchAsciiKeyword(buf, p, semi, 'DRAUGHTING_PRE_DEFINED_COLOUR')) {
          const [cName] = extractFirstTwoQuotedStrings(buf, p + 29, semi);
          const rgb = PREDEFINED_STEP_COLOURS[cName.trim().toLowerCase()];
          if (rgb) {
            colourRgbMap.set(entityId, rgb);
          }
        }
      } else if (firstChar === 0x28) {
        // '(' Complex entity instance: check SI_UNIT(.MILLI.,.METRE.) etc.
        const cpx = asciiDecoder
          .decode(buf.subarray(p, Math.min(semi, p + 512)))
          .toUpperCase();
        if (cpx.includes('SI_UNIT') && cpx.includes('.METRE.')) {
          if (cpx.includes('.MILLI.')) {
            unitScaleToMm = 1;
          } else if (cpx.includes('.CENTI.')) {
            unitScaleToMm = 10;
          } else if (cpx.includes('.DECI.')) {
            unitScaleToMm = 100;
          } else if (cpx.includes('.MICRO.')) {
            unitScaleToMm = 0.001;
          } else if (unitScaleToMm === 1) {
            unitScaleToMm = 1000;
          }
        }
      }

      p = semi + 1;
    }

    // Cooperatively yield between 16 MiB chunks in browser so loading progress UI stays responsive
    if (typeof window !== 'undefined') {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  // Patch any out-of-order FACE_SURFACE -> FACE_OUTER_BOUND references
  for (const def of deferredFaceBounds) {
    if (def.boundId < entityRef.length && def.faceId < entityRef.length) {
      entityRef[def.faceId] = entityRef[def.boundId];
    }
  }

  // Resolve AP242 tessellated faces (TRIANGULATED_FACE / TRIANGULATED_SURFACE_SET / COMPLEX_TRIANGULATED_*)
  if (tessFaces.length > 0) {
    const facesAlreadyInShells = new Set<number>();
    for (const sh of shells) {
      for (let i = 0; i < sh.faceIds.length; i++) {
        facesAlreadyInShells.add(sh.faceIds[i]);
      }
    }

    let nextVirtualLoopId = Math.max(maxSeenEntityId + 1, entityRef.length);

    for (const tf of tessFaces) {
      const cl = coordLists.get(tf.coordListId);
      if (!cl || cl.count <= 0) continue;
      const pnLen = tf.pnindex.length;
      const mapLocalToGv = (rawIdx: number): number => {
        const pt1 =
          pnLen > 0
            ? rawIdx >= 1 && rawIdx <= pnLen
              ? tf.pnindex[rawIdx - 1]
              : 0
            : rawIdx;
        if (pt1 < 1 || pt1 > cl.count) return 0;
        return cl.baseGv + (pt1 - 1);
      };

      let firstTri1 = 0;
      const extras: number[] = [];
      for (let t = 0; t + 2 < tf.tris.length; t += 3) {
        const gv0 = mapLocalToGv(tf.tris[t]);
        const gv1 = mapLocalToGv(tf.tris[t + 1]);
        const gv2 = mapLocalToGv(tf.tris[t + 2]);
        if (gv0 <= 0 || gv1 <= 0 || gv2 <= 0) continue;
        // Store negated global 1-based vertex index (-gv) so emitTriangle/visitTrianglePoints resolves in O(1)
        const pushedIdx = triP0.push(-gv0) + 1;
        triP1.push(-gv1);
        triP2.push(-gv2);
        if (firstTri1 === 0) {
          firstTri1 = pushedIdx;
        } else {
          extras.push(pushedIdx);
        }
      }

      if (firstTri1 > 0) {
        const vLoopId = nextVirtualLoopId++;
        ensureEntityCapacity(Math.max(tf.faceId, vLoopId));
        entityRef[tf.faceId] = vLoopId;
        entityRef[vLoopId] = firstTri1;
        if (extras.length > 0) {
          extraLoopTris.set(vLoopId, extras);
        }
        if (!facesAlreadyInShells.has(tf.faceId)) {
          shells.push({
            shellId: tf.faceId,
            name: tf.name,
            faceIds: Int32Array.of(tf.faceId),
          });
        }
      }
    }
  }

  if (triP0.length === 0 || shells.length === 0) {
    if (hasCurvedNurbsSurface) {
      throw new Error(
        `「${fileName}」為超大型精確 NURBS 曲面 STEP 檔案（${(totalBytes / (1024 * 1024)).toFixed(0)} MB），超出瀏覽器 32-bit WebAssembly 單一記憶體上限；請於 CAD 軟體分件匯出或轉為 .3dxml 組裝檔後開啟。`,
      );
    }
    throw new Error(
      `此 STEP 檔案（${fileName}）未包含可繪製的 3D 實體或三角化 POLY_LOOP 曲面。`,
    );
  }

  // Resolve STYLED_ITEM target entity -> COLOUR_RGB
  const resolveStyleColor = (
    startId: number,
  ): [number, number, number] | null => {
    let cur: number | undefined = startId;
    for (let depth = 0; depth < 10 && cur !== undefined; depth++) {
      const rgb = colourRgbMap.get(cur);
      if (rgb) return rgb;
      cur = styleChainTarget.get(cur);
    }
    return null;
  };

  const entityColorMap = new Map<number, [number, number, number]>();
  for (const si of styledItems) {
    const rgb = resolveStyleColor(si.styleId);
    if (rgb) {
      entityColorMap.set(si.targetId, rgb);
    }
  }

  // Map shellId -> owning solidId, shapeRepId, productName, and RGB color
  const shellToSolidId = new Map<number, number>();
  for (const [solidId, rec] of solidToShells.entries()) {
    for (const sid of rec.shellIds) {
      shellToSolidId.set(sid, solidId);
    }
  }

  const itemToShapeRepId = new Map<number, number>();
  for (const [repId, rec] of shapeRepToItems.entries()) {
    for (const itemId of rec.itemIds) {
      itemToShapeRepId.set(itemId, repId);
    }
  }

  const shapeRepToProdName = new Map<number, string>();
  const prodDefToShapeRep = new Map<number, number>();
  for (const sdr of sdrList) {
    const defId = prodDefShapeToDef.get(sdr.pdsId);
    if (defId !== undefined) {
      prodDefToShapeRep.set(defId, sdr.shapeRepId);
      const formId = prodDefToFormation.get(defId);
      const prodId =
        formId !== undefined ? formationToProduct.get(formId) : undefined;
      const pName =
        prodId !== undefined ? productNames.get(prodId) : undefined;
      if (pName) {
        shapeRepToProdName.set(sdr.shapeRepId, pName);
      }
    }
  }

  // Also map NAUO childDefId -> preferred instance name if product name was generic
  const shapeRepToNauoName = new Map<number, string>();
  for (const nauo of nauoList) {
    const childRep = prodDefToShapeRep.get(nauo.childDefId);
    if (childRep !== undefined && nauo.name.trim()) {
      shapeRepToNauoName.set(childRep, nauo.name.trim());
    }
  }

  // Reusable O(1) vertex remapping tables across all shells (zero Map allocations!)
  const totalGlobalVerts = posX.length;
  const vertStamp = new Int32Array(totalGlobalVerts + 1);
  const vertLocalIdx = new Int32Array(totalGlobalVerts + 1);
  let currentStamp = 0;

  const rawPosX = posX.buf;
  const rawPosY = posY.buf;
  const rawPosZ = posZ.buf;
  const rawTri0 = triP0.buf;
  const rawTri1 = triP1.buf;
  const rawTri2 = triP2.buf;

  const prototypes: Record<string, CadMeshPrototype> = {};
  const occurrences: CadOccurrence[] = [];
  const childTreeNodes: CadTreeNode[] = [];
  const stemName = fileName.replace(/\.[^.]+$/, '') || 'STEP_Assembly';

  for (let sIdx = 0; sIdx < shells.length; sIdx++) {
    const shell = shells[sIdx];
    const solidId = shellToSolidId.get(shell.shellId);
    const repId =
      (solidId !== undefined ? itemToShapeRepId.get(solidId) : undefined) ??
      itemToShapeRepId.get(shell.shellId);

    const partName =
      (repId !== undefined ? shapeRepToProdName.get(repId) : undefined) ||
      (repId !== undefined ? shapeRepToNauoName.get(repId) : undefined) ||
      shell.name.trim() ||
      (solidId !== undefined
        ? solidToShells.get(solidId)?.name.trim()
        : undefined) ||
      `${stemName}_Part_${sIdx + 1}`;

    const partRgb =
      (solidId !== undefined ? entityColorMap.get(solidId) : undefined) ??
      entityColorMap.get(shell.shellId) ??
      (repId !== undefined ? entityColorMap.get(repId) : undefined) ??
      DEFAULT_STEP_RGB;

    currentStamp++;
    const faceArr = shell.faceIds;

    // Pass 1 over shell's faceIds: count exact triangles & unique vertices
    let shellTriCount = 0;
    let localVertCount = 0;

    const resolvePointGv = (pEnt: number): number => {
      if (pEnt < 0) {
        const gv = -pEnt;
        return gv <= totalGlobalVerts ? gv : 0;
      }
      if (pEnt > 0 && pEnt < entityRef.length) {
        return entityRef[pEnt];
      }
      return 0;
    };

    const visitTrianglePoints = (p0Ent: number, p1Ent: number, p2Ent: number) => {
      const v0 = resolvePointGv(p0Ent);
      const v1 = resolvePointGv(p1Ent);
      const v2 = resolvePointGv(p2Ent);
      if (v0 <= 0 || v1 <= 0 || v2 <= 0) return;

      if (vertStamp[v0] !== currentStamp) {
        vertStamp[v0] = currentStamp;
        vertLocalIdx[v0] = localVertCount++;
      }
      if (vertStamp[v1] !== currentStamp) {
        vertStamp[v1] = currentStamp;
        vertLocalIdx[v1] = localVertCount++;
      }
      if (vertStamp[v2] !== currentStamp) {
        vertStamp[v2] = currentStamp;
        vertLocalIdx[v2] = localVertCount++;
      }
      shellTriCount++;
    };

    for (let f = 0; f < faceArr.length; f++) {
      const fid = faceArr[f];
      if (fid <= 0 || fid >= entityRef.length) continue;
      const signedLoopId = entityRef[fid];
      if (signedLoopId === 0) continue;
      const loopId = Math.abs(signedLoopId);
      if (loopId >= entityRef.length) continue;
      const firstTri1 = entityRef[loopId];
      if (firstTri1 <= 0) continue;

      const t0 = firstTri1 - 1;
      visitTrianglePoints(rawTri0[t0], rawTri1[t0], rawTri2[t0]);

      const extras = extraLoopTris.get(loopId);
      if (extras) {
        for (let e = 0; e < extras.length; e++) {
          const te = extras[e] - 1;
          visitTrianglePoints(rawTri0[te], rawTri1[te], rawTri2[te]);
        }
      }
    }

    if (shellTriCount === 0 || localVertCount === 0) {
      shell.faceIds = new Int32Array(0);
      continue;
    }

    // Pass 2 over shell's faceIds: populate compact local positions, colors, and triangle indices
    const positions = new Float32Array(localVertCount * 3);
    const colors = new Float32Array(localVertCount * 3);
    const indices = new Uint32Array(shellTriCount * 3);

    // Fill vertex colors once
    const cr = partRgb[0];
    const cg = partRgb[1];
    const cb = partRgb[2];
    for (let v = 0; v < localVertCount; v++) {
      const v3 = v * 3;
      colors[v3] = cr;
      colors[v3 + 1] = cg;
      colors[v3 + 2] = cb;
    }

    currentStamp++;
    let writtenVerts = 0;
    let writtenTris = 0;

    const emitTriangle = (
      p0Ent: number,
      p1Ent: number,
      p2Ent: number,
      reverseWinding: boolean,
    ) => {
      const gv0 = resolvePointGv(p0Ent);
      const gv1 = resolvePointGv(p1Ent);
      const gv2 = resolvePointGv(p2Ent);
      if (gv0 <= 0 || gv1 <= 0 || gv2 <= 0) return;

      const mapVert = (gv: number): number => {
        if (vertStamp[gv] !== currentStamp) {
          vertStamp[gv] = currentStamp;
          const lv = writtenVerts++;
          vertLocalIdx[gv] = lv;
          const srcIdx = gv - 1;
          positions[lv * 3] = rawPosX[srcIdx] * unitScaleToMm;
          positions[lv * 3 + 1] = rawPosY[srcIdx] * unitScaleToMm;
          positions[lv * 3 + 2] = rawPosZ[srcIdx] * unitScaleToMm;
          return lv;
        }
        return vertLocalIdx[gv];
      };

      const lv0 = mapVert(gv0);
      const lv1 = mapVert(gv1);
      const lv2 = mapVert(gv2);
      const outBase = writtenTris * 3;
      if (!reverseWinding) {
        indices[outBase] = lv0;
        indices[outBase + 1] = lv1;
        indices[outBase + 2] = lv2;
      } else {
        indices[outBase] = lv0;
        indices[outBase + 1] = lv2;
        indices[outBase + 2] = lv1;
      }
      writtenTris++;
    };

    for (let f = 0; f < faceArr.length; f++) {
      const fid = faceArr[f];
      if (fid <= 0 || fid >= entityRef.length) continue;
      const signedLoopId = entityRef[fid];
      if (signedLoopId === 0) continue;
      const reverse = signedLoopId < 0;
      const loopId = Math.abs(signedLoopId);
      if (loopId >= entityRef.length) continue;
      const firstTri1 = entityRef[loopId];
      if (firstTri1 <= 0) continue;

      const t0 = firstTri1 - 1;
      emitTriangle(rawTri0[t0], rawTri1[t0], rawTri2[t0], reverse);

      const extras = extraLoopTris.get(loopId);
      if (extras) {
        for (let e = 0; e < extras.length; e++) {
          const te = extras[e] - 1;
          emitTriangle(rawTri0[te], rawTri1[te], rawTri2[te], reverse);
        }
      }
    }

    // Free shell.faceIds immediately to keep peak RAM minimal on 9M+ triangle assemblies
    shell.faceIds = new Int32Array(0);

    const normals = computeVertexNormals(positions, indices);
    const edgeSegments = extractCreaseEdges(positions, indices, 32);
    const localBounds = computeBoundsFromPositions(positions);

    const protoId = `step_stream_proto_${sIdx + 1}`;
    const occId = `step_stream_occ_${sIdx + 1}`;
    const nodeId = `step_stream_node_${sIdx + 1}`;

    prototypes[protoId] = {
      id: protoId,
      name: partName,
      positions,
      normals,
      colors,
      indices,
      edgeSegments,
      triangleCount: writtenTris,
      vertexCount: writtenVerts,
      localBounds,
    };

    occurrences.push({
      id: occId,
      treeNodeId: nodeId,
      name: partName,
      path: [stemName, partName],
      prototypeId: protoId,
      worldMatrix: IDENTITY_MAT4,
      overrideColor: null,
      worldBounds: localBounds,
    });

    childTreeNodes.push({
      id: nodeId,
      name: partName,
      kind: 'part',
      occurrenceId: occId,
      occurrenceIds: [occId],
      children: [],
    });

    if (typeof window !== 'undefined' && sIdx % 8 === 7) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  if (occurrences.length === 0) {
    throw new Error(
      `此 STEP 檔案（${fileName}）未包含有效可繪製的 3D 曲面或實體。`,
    );
  }

  const rootNode: CadTreeNode =
    childTreeNodes.length === 1
      ? childTreeNodes[0]
      : {
          id: 'step_stream_root',
          name: stemName,
          kind: 'assembly',
          occurrenceId: null,
          occurrenceIds: occurrences.map((o) => o.id),
          children: childTreeNodes,
        };

  let totalTriangles = 0;
  let totalVertices = 0;
  for (const occ of occurrences) {
    const proto = prototypes[occ.prototypeId];
    totalTriangles += proto.triangleCount;
    totalVertices += proto.vertexCount;
  }

  const overallBounds =
    occurrences.length > 0
      ? mergeBounds(occurrences.map((o) => o.worldBounds))
      : buildBoundsFromMinMax(-50, -50, -50, 50, 50, 50);

  return {
    fileName,
    fileSizeBytes: totalBytes,
    format: 'step',
    defaultUpAxis: 'Z',
    unitLabel: unitScaleToMm === 1000 ? 'm (→mm)' : 'mm',
    rootNode,
    prototypes,
    occurrences,
    bounds: overallBounds,
    stats: {
      uniquePrototypeCount: Object.keys(prototypes).length,
      occurrenceCount: occurrences.length,
      totalTriangles,
      totalVertices,
      binarySkippedCount: 0,
      parseDurationMs: Math.round(performance.now() - t0),
    },
    warnings: [],
  };
}
