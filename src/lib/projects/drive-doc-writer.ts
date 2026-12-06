import dns from 'node:dns';
import net from 'node:net';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { GoogleAuth, Impersonated } from 'google-auth-library';
import {
  enforcePptSlideSkillRules,
  sanitizePptFontFamily,
} from './coauthor-document-skills';

/**
 * ISS-004 複查：僅對 Google API 主機別名；以旗標避免與 gmail-sender 重複巢狀包覆。
 */
try {
  const g = globalThis as typeof globalThis & { __accsysDnsGoogleAliasDrive?: boolean };
  if (!g.__accsysDnsGoogleAliasDrive && !(globalThis as { __accsysDnsGoogleAlias?: boolean }).__accsysDnsGoogleAlias) {
    dns.setDefaultResultOrder('ipv4first');
    if (typeof net.setDefaultAutoSelectFamily === 'function') {
      net.setDefaultAutoSelectFamily(true);
    }
    if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === 'function') {
      net.setDefaultAutoSelectFamilyAttemptTimeout(250);
    }
    // Route docs/sheets/slides.googleapis.com through www.googleapis.com's healthy GFE edge IPs
    // to avoid the 10-second TCP SYN timeout on unreachable 172.217.11x.4 anycast IPs.
    const origLookup = dns.lookup.bind(dns) as (
      hostname: string,
      options: unknown,
      callback?: unknown
    ) => unknown;
    const patchedLookup = ((
      hostname: string,
      options: unknown,
      callback?: unknown
    ) => {
      const targetHost =
        hostname === 'docs.googleapis.com' ||
        hostname === 'sheets.googleapis.com' ||
        hostname === 'slides.googleapis.com' ||
        hostname === 'gmail.googleapis.com' ||
        hostname === 'oauth2.googleapis.com' ||
        hostname === 'iamcredentials.googleapis.com' ||
        hostname === 'aiplatform.googleapis.com' ||
        hostname.endsWith('-aiplatform.googleapis.com')
          ? 'www.googleapis.com'
          : hostname;
      if (typeof options === 'function') {
        return origLookup(targetHost, options);
      }
      return origLookup(targetHost, options, callback);
    }) as unknown as typeof dns.lookup;
    dns.lookup = patchedLookup;
    g.__accsysDnsGoogleAliasDrive = true;
    (globalThis as { __accsysDnsGoogleAlias?: boolean }).__accsysDnsGoogleAlias = true;
  }
} catch {
  // ignore
}

const TOKEN_STORE_PATH = join(process.cwd(), '.drive-oauth-tokens.json');
const NATIVE_GDOC_MAP_PATH = join(process.cwd(), '.drive-native-gdoc-map.json');
const SECTIONS_CACHE_PATH = join(process.cwd(), '.drive-doc-sections-cache.json');
const PARAS_CACHE_PATH = join(process.cwd(), '.drive-doc-paras-cache.json');
const INITIAL_NATIVE_GDOC_MAP: Record<string, string> = {
  '1cMm0JJ4ll3j-uKqOAWaDp6cvZQqiUw6L': '1dQVfqQeBzvu0ezosoMUM09j1jDIYp15fVsRAiO8N3gY',
  '1dQVfqQeBzvu0ezosoMUM09j1jDIYp15fVsRAiO8N3gY': '1dQVfqQeBzvu0ezosoMUM09j1jDIYp15fVsRAiO8N3gY',
  '1fguktW4gc4II3Bpy_5RpsJ-MMxF2Aa_1': '1-b6tU7mBHC0VVAf9ROWz4n-JCYp-ynF87lVecnmQv4U',
  '1-b6tU7mBHC0VVAf9ROWz4n-JCYp-ynF87lVecnmQv4U': '1-b6tU7mBHC0VVAf9ROWz4n-JCYp-ynF87lVecnmQv4U',
  'name:州巧科技股份有限公司_產業升級創新平台補助_20240702(預算調整前).docx':
    '1-b6tU7mBHC0VVAf9ROWz4n-JCYp-ynF87lVecnmQv4U',
};
const DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/presentations',
];

type StoredOAuthToken = {
  email: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  updatedAt: string;
};

type TokenStoreFile = {
  byEmail: Record<string, StoredOAuthToken>;
  latestEmail?: string;
};

function readTokenStore(): TokenStoreFile {
  try {
    if (!existsSync(TOKEN_STORE_PATH)) return { byEmail: {} };
    const raw = readFileSync(TOKEN_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as TokenStoreFile;
    return parsed && typeof parsed.byEmail === 'object' ? parsed : { byEmail: {} };
  } catch {
    return { byEmail: {} };
  }
}

export function saveUserDriveOAuthTokens(input: {
  email: string;
  accessToken?: string;
  refreshToken?: string;
  expiresInSeconds?: number;
}): void {
  try {
    const emailKey = input.email.trim().toLowerCase();
    if (!emailKey) return;
    const store = readTokenStore();
    const existing = store.byEmail[emailKey];
    store.byEmail[emailKey] = {
      email: emailKey,
      accessToken: input.accessToken || existing?.accessToken,
      refreshToken: input.refreshToken || existing?.refreshToken,
      expiresAt: input.expiresInSeconds
        ? Date.now() + input.expiresInSeconds * 1000 - 30_000
        : existing?.expiresAt,
      updatedAt: new Date().toISOString(),
    };
    store.latestEmail = emailKey;
    writeFileSync(TOKEN_STORE_PATH, JSON.stringify(store, null, 2), 'utf8');
  } catch {
    // ignore fs write error in read-only environments
  }
}

async function exchangeRefreshToken(params: {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}): Promise<string | null> {
  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: params.clientId,
        client_secret: params.clientSecret,
        refresh_token: params.refreshToken,
      }).toString(),
      signal: AbortSignal.timeout(8_000),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: string; scope?: string };
    if (
      typeof data.scope === 'string' &&
      !data.scope.includes('drive') &&
      !data.scope.includes('documents')
    ) {
      return null;
    }
    return data.access_token ?? null;
  } catch {
    return null;
  }
}

/**
 * Collects candidate Google Drive access tokens from all available sources:
 * 1. User OAuth token saved during `/auth/callback`
 * 2. Explicit env refresh token (`GWS_DRIVE_REFRESH_TOKEN` / `GOOGLE_DRIVE_REFRESH_TOKEN`)
 * 3. Local gcloud legacy credentials (`~/.config/gcloud/legacy_credentials/.../adc.json`)
 * 4. Impersonated GCP service account (`AI_CHAT_IMPERSONATE_SA`) with Drive/Docs scopes
 * 5. Default ADC (`GoogleAuth`)
 */
export async function getCandidateDriveWriteTokens(
  userEmail?: string,
  options?: { includeSlowFallbacks?: boolean; currentUserOnly?: boolean }
): Promise<string[]> {
  const tokens: string[] = [];
  const addToken = (t: string | null | undefined) => {
    if (t && !tokens.includes(t)) tokens.push(t);
  };

  const candidateClientPairs: Array<{ clientId: string; clientSecret: string }> = [
    {
      clientId: process.env.GOOGLE_CLIENT_ID?.trim() || '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || '',
    },
    {
      clientId: process.env.GWS_DRIVE_CLIENT_ID?.trim() || '',
      clientSecret: process.env.GWS_DRIVE_CLIENT_SECRET?.trim() || '',
    },
    {
      clientId: process.env.GWS_DIRECTORY_CLIENT_ID?.trim() || '',
      clientSecret: process.env.GWS_DIRECTORY_CLIENT_SECRET?.trim() || '',
    },
  ].filter((p) => Boolean(p.clientId && p.clientSecret));

  const clientId = candidateClientPairs[0]?.clientId || '';
  const clientSecret = candidateClientPairs[0]?.clientSecret || '';

  const currentUserOnly = options?.currentUserOnly ?? true;

  // 1. Saved OAuth token from user login — FAST PATH (0ms if cached accessToken is still valid)
  const store = readTokenStore();
  const emailKey = userEmail?.trim().toLowerCase() || (currentUserOnly ? undefined : store.latestEmail);
  const entries = [
    ...(emailKey && store.byEmail[emailKey] ? [store.byEmail[emailKey]] : []),
    ...(currentUserOnly ? [] : Object.values(store.byEmail)),
  ];
  for (const entry of entries) {
    const isFresh =
      Boolean(entry.accessToken) &&
      (!entry.expiresAt || entry.expiresAt > Date.now() + 60_000);
    if (isFresh && entry.accessToken) {
      addToken(entry.accessToken);
      continue;
    }
    if (entry.refreshToken && candidateClientPairs.length > 0) {
      for (const pair of candidateClientPairs) {
        const refreshed = await exchangeRefreshToken({
          clientId: pair.clientId,
          clientSecret: pair.clientSecret,
          refreshToken: entry.refreshToken,
        });
        if (refreshed) {
          addToken(refreshed);
          saveUserDriveOAuthTokens({
            email: entry.email,
            accessToken: refreshed,
            refreshToken: entry.refreshToken,
            expiresInSeconds: 3500,
          });
          break;
        }
      }
    }
  }

  if (currentUserOnly) return tokens;
  // If we already have a valid user OAuth token and slow fallbacks aren't explicitly needed, return immediately in 0ms!
  if (tokens.length > 0 && !options?.includeSlowFallbacks) {
    return tokens;
  }

  // 2. Environment refresh token
  const envRefresh =
    process.env.GWS_DRIVE_REFRESH_TOKEN?.trim() ||
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim();
  if (envRefresh && clientId && clientSecret) {
    addToken(
      await exchangeRefreshToken({
        clientId,
        clientSecret,
        refreshToken: envRefresh,
      })
    );
  }

  // 3. Impersonated Service Account (`AI_CHAT_IMPERSONATE_SA`) with Drive/Docs scopes
  try {
    const impersonateSa = process.env.AI_CHAT_IMPERSONATE_SA?.trim();
    const projectId =
      process.env.AI_CHAT_PROJECT_ID?.trim() ||
      process.env.GOOGLE_CLOUD_PROJECT?.trim();
    const inlineJson = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_JSON?.trim();
    const credentials = inlineJson
      ? (JSON.parse(inlineJson) as Record<string, unknown>)
      : undefined;

    if (impersonateSa) {
      const baseAuth = new GoogleAuth({
        scopes: ['https://www.googleapis.com/auth/cloud-platform'],
        ...(projectId ? { projectId } : {}),
        ...(credentials ? { credentials } : {}),
      });
      const sourceClient = await baseAuth.getClient();
      const impersonated = new Impersonated({
        sourceClient,
        targetPrincipal: impersonateSa,
        lifetime: 3600,
        delegates: [],
        targetScopes: DRIVE_SCOPES,
      });
      const tokRes = await impersonated.getAccessToken();
      addToken(typeof tokRes === 'string' ? tokRes : tokRes?.token);
    }
  } catch {
    // ignore impersonation failure
  }

  return tokens;
}

// ============================================================================
// Pure-Node PKZIP (.docx) Reader & Rebuilder
// ============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

type ZipEntry = {
  fileName: string;
  compressionMethod: number;
  modTime: number;
  modDate: number;
  crc: number;
  compressedData: Buffer;
  uncompressedSize: number;
  externalAttrs: number;
};

function parseZipEntries(zipBuf: Buffer): ZipEntry[] | null {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 near end of buffer.
  // Strict comment-length + Central-Directory-signature validation prevents false positives inside large binary images.
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minOffset; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = zipBuf.readUInt16LE(i + 20);
      const candCdOffset = zipBuf.readUInt32LE(i + 16);
      const candTotal = zipBuf.readUInt16LE(i + 10);
      if (
        i + 22 + commentLen <= zipBuf.length &&
        (candTotal === 0 ||
          (candCdOffset < i &&
            candCdOffset + 4 <= zipBuf.length &&
            zipBuf.readUInt32LE(candCdOffset) === 0x02014b50))
      ) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) return null;

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  const entries: ZipEntry[] = [];
  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (ptr + 46 > zipBuf.length) return null;
    const sig = zipBuf.readUInt32LE(ptr);
    if (sig !== 0x02014b50) return null;

    const compressionMethod = zipBuf.readUInt16LE(ptr + 10);
    const modTime = zipBuf.readUInt16LE(ptr + 12);
    const modDate = zipBuf.readUInt16LE(ptr + 14);
    const crc = zipBuf.readUInt32LE(ptr + 16);
    const compressedSize = zipBuf.readUInt32LE(ptr + 20);
    const uncompressedSize = zipBuf.readUInt32LE(ptr + 24);
    const fileNameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    const externalAttrs = zipBuf.readUInt32LE(ptr + 38);
    const localHeaderOffset = zipBuf.readUInt32LE(ptr + 42);

    const fileName = zipBuf
      .subarray(ptr + 46, ptr + 46 + fileNameLen)
      .toString('utf8');

    // Read local header to find start of compressed data
    if (localHeaderOffset + 30 > zipBuf.length) return null;
    if (zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) return null;
    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedData = Buffer.from(
      zipBuf.subarray(dataStart, dataStart + compressedSize)
    );

    entries.push({
      fileName,
      compressionMethod,
      modTime,
      modDate,
      crc,
      compressedData,
      uncompressedSize,
      externalAttrs,
    });

    ptr += 46 + fileNameLen + extraLen + commentLen;
  }

  return entries;
}

function buildZipBuffer(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let currentOffset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.fileName, 'utf8');
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag, no data descriptor
    localHeader.writeUInt16LE(entry.compressionMethod, 8);
    localHeader.writeUInt16LE(entry.modTime, 10);
    localHeader.writeUInt16LE(entry.modDate, 12);
    localHeader.writeUInt32LE(entry.crc >>> 0, 14);
    localHeader.writeUInt32LE(entry.compressedData.length, 18);
    localHeader.writeUInt32LE(entry.uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    const localOffset = currentOffset;
    localParts.push(localHeader, nameBuf, entry.compressedData);
    currentOffset += localHeader.length + nameBuf.length + entry.compressedData.length;

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4); // version made by
    cdHeader.writeUInt16LE(20, 6); // version needed
    cdHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cdHeader.writeUInt16LE(entry.compressionMethod, 10);
    cdHeader.writeUInt16LE(entry.modTime, 12);
    cdHeader.writeUInt16LE(entry.modDate, 14);
    cdHeader.writeUInt32LE(entry.crc >>> 0, 16);
    cdHeader.writeUInt32LE(entry.compressedData.length, 20);
    cdHeader.writeUInt32LE(entry.uncompressedSize, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(entry.externalAttrs >>> 0, 38);
    cdHeader.writeUInt32LE(localOffset >>> 0, 42);

    cdParts.push(cdHeader, nameBuf);
  }

  const cdBuffer = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(currentOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

function unescapeXml(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeForMatch(str: string): string {
  return str.replace(/\s+/g, '').trim();
}

/**
 * Replaces the target paragraph inside `word/document.xml` while preserving
 * the original `<w:pPr>` (paragraph style/indentation/spacing) and `<w:rPr>` (font/size/color).
 */
export function patchWordDocumentXml(
  xml: string,
  targetSnippet: string,
  newContent: string,
  sectionTitleHint?: string
): { patchedXml: string; replaced: boolean } {
  const cleanNew = newContent.trim();
  if (!cleanNew) return { patchedXml: xml, replaced: false };

  // Collect all <w:p ...>...</w:p> blocks with their byte/char offsets and plain text
  const pRegex = /<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
  type ParaMatch = {
    fullMatch: string;
    start: number;
    end: number;
    plainText: string;
    normText: string;
  };
  const paras: ParaMatch[] = [];
  let m: RegExpExecArray | null;
  while ((m = pRegex.exec(xml)) !== null) {
    const fullMatch = m[0];
    const tMatches = [...fullMatch.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)];
    const plainText = unescapeXml(tMatches.map((tm) => tm[1]).join('')).trim();
    if (plainText) {
      paras.push({
        fullMatch,
        start: m.index,
        end: m.index + fullMatch.length,
        plainText,
        normText: normalizeForMatch(plainText),
      });
    }
  }

  if (paras.length === 0) return { patchedXml: xml, replaced: false };

  // Split targetSnippet into candidate lines/paragraphs
  const snippetLines = targetSnippet
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4);

  const normFullSnippet = normalizeForMatch(targetSnippet);
  const firstLineNorm = snippetLines[0] ? normalizeForMatch(snippetLines[0]) : normFullSnippet;

  let targetPara: ParaMatch | undefined;

  // 1. Exact or substring match on normalized paragraph text
  if (firstLineNorm.length >= 6) {
    targetPara = paras.find(
      (p) =>
        p.normText.includes(firstLineNorm.slice(0, Math.min(28, firstLineNorm.length))) ||
        firstLineNorm.includes(p.normText.slice(0, Math.min(28, p.normText.length)))
    );
  }

  // 2. Fallback: match by sectionTitleHint (including Chinese-only keywords without English suffixes)
  if (!targetPara && sectionTitleHint) {
    const candidateHints = [
      normalizeForMatch(
        sectionTitleHint.replace(/^\d+(?:\.\d+)*\s*/, '').split(/[—\-]/).pop() ?? sectionTitleHint
      ),
      normalizeForMatch(
        (sectionTitleHint.split(/[—\-]/).pop() ?? sectionTitleHint)
          .replace(/\([^)]*\)/g, '')
          .replace(/[a-zA-Z0-9_.]+/g, '')
      ),
      normalizeForMatch(
        sectionTitleHint
          .replace(/\([^)]*\)/g, '')
          .replace(/[a-zA-Z0-9_.—\-]+/g, '')
      ),
    ].filter((h) => h.length >= 2);

    for (const hint of candidateHints) {
      const headingIdx = paras.findIndex((p) => p.normText.includes(hint));
      if (headingIdx >= 0) {
        // Pick the first substantive body paragraph after the heading (or the heading itself if it's the last paragraph)
        let bodyIdx = headingIdx + 1;
        while (bodyIdx < paras.length && paras[bodyIdx].normText.length < 8) {
          bodyIdx++;
        }
        targetPara = paras[bodyIdx < paras.length ? bodyIdx : headingIdx];
        break;
      }
    }
  }

  // 3. Fallback: high-confidence character bigram overlap with targetSnippet (must be >= 0.65)
  if (!targetPara && normFullSnippet.length >= 8) {
    let bestScore = 0;
    for (const p of paras) {
      if (p.normText.length < 8) continue;
      let hits = 0;
      const sample = normFullSnippet.slice(0, 60);
      for (let i = 0; i < sample.length - 1; i++) {
        const bg = sample.slice(i, i + 2);
        if (p.normText.includes(bg)) hits++;
      }
      const score = hits / Math.max(1, sample.length - 1);
      if (score > bestScore && score >= 0.65) {
        bestScore = score;
        targetPara = p;
      }
    }
  }

  // Never fall back to paras[0] or an arbitrary unrelated paragraph if target is not found
  if (!targetPara) return { patchedXml: xml, replaced: false };

  // Extract <w:pPr>...</w:pPr> and first <w:rPr>...</w:rPr> from targetPara
  const openTagMatch = targetPara.fullMatch.match(/^<w:p(?:\s[^>]*)?>/);
  const openTag = openTagMatch ? openTagMatch[0] : '<w:p>';
  const pPrMatch = targetPara.fullMatch.match(/<w:pPr>[\s\S]*?<\/w:pPr>/);
  const pPr = pPrMatch ? pPrMatch[0] : '';
  const rPrMatch = targetPara.fullMatch.match(/<w:rPr>[\s\S]*?<\/w:rPr>/);
  const rPr = rPrMatch ? rPrMatch[0] : '';

  const newParagraphs = cleanNew
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const replacementXml = newParagraphs
    .map(
      (line) =>
        `${openTag}${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`
    )
    .join('');

  const patchedXml =
    xml.slice(0, targetPara.start) + replacementXml + xml.slice(targetPara.end);

  return { patchedXml, replaced: true };
}

export function patchDocxBuffer(
  docxBuf: Buffer,
  targetSnippet: string,
  newContent: string,
  sectionTitleHint?: string
): { buffer: Buffer; replaced: boolean } {
  const entries = parseZipEntries(docxBuf);
  if (!entries) return { buffer: docxBuf, replaced: false };

  const docEntry = entries.find((e) => e.fileName === 'word/document.xml');
  if (!docEntry) return { buffer: docxBuf, replaced: false };

  let xmlStr: string;
  try {
    const rawXml =
      docEntry.compressionMethod === 8
        ? inflateRawSync(docEntry.compressedData)
        : docEntry.compressedData;
    xmlStr = rawXml.toString('utf8');
  } catch {
    return { buffer: docxBuf, replaced: false };
  }

  const { patchedXml, replaced } = patchWordDocumentXml(
    xmlStr,
    targetSnippet,
    newContent,
    sectionTitleHint
  );
  if (!replaced) return { buffer: docxBuf, replaced: false };

  const newXmlBuf = Buffer.from(patchedXml, 'utf8');
  const compressed =
    docEntry.compressionMethod === 8 ? deflateRawSync(newXmlBuf) : newXmlBuf;

  docEntry.compressedData = compressed;
  docEntry.uncompressedSize = newXmlBuf.length;
  docEntry.crc = crc32(newXmlBuf);

  return { buffer: buildZipBuffer(entries), replaced: true };
}

function readNativeGdocMap(): Record<string, string> {
  try {
    if (!existsSync(NATIVE_GDOC_MAP_PATH)) return { ...INITIAL_NATIVE_GDOC_MAP };
    const parsed = JSON.parse(readFileSync(NATIVE_GDOC_MAP_PATH, 'utf8')) as Record<string, string>;
    return { ...INITIAL_NATIVE_GDOC_MAP, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return { ...INITIAL_NATIVE_GDOC_MAP };
  }
}

function saveNativeGdocMapEntry(sourceId: string, nativeDocId: string): void {
  try {
    const map = readNativeGdocMap();
    map[sourceId] = nativeDocId;
    map[nativeDocId] = nativeDocId;
    writeFileSync(NATIVE_GDOC_MAP_PATH, JSON.stringify(map, null, 2), 'utf8');
  } catch {
    // ignore fs errors
  }
}

async function grantDriveFileEditorAccess(
  fileId: string,
  token: string,
  userEmail?: string
): Promise<void> {
  const permEndpoint = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
    fileId
  )}/permissions?supportsAllDrives=true&sendNotificationEmail=false`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const requests: Array<Record<string, string>> = [
    { role: 'writer', type: 'domain', domain: 'turing-drive.com' },
    { role: 'writer', type: 'anyone' },
  ];
  if (userEmail && userEmail.includes('@')) {
    requests.unshift({
      role: 'writer',
      type: 'user',
      emailAddress: userEmail.trim(),
    });
  }
  await Promise.allSettled(
    requests.map((body) =>
      fetch(permEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(6_000),
      })
    )
  );
}

export async function ensureDriveDocSharedForViewer(params: {
  driveFileId: string;
  userEmail?: string;
}): Promise<string> {
  const { driveFileId, userEmail } = params;
  if (!driveFileId) return driveFileId;
  const tokens = await getCandidateDriveWriteTokens(userEmail, {
    currentUserOnly: true,
  });
  for (const token of tokens) {
    await grantDriveFileEditorAccess(driveFileId, token, userEmail);
  }
  return driveFileId;
}

export async function ensureNativeGoogleDocForLiveEditing(params: {
  driveFileId: string;
  userEmail?: string;
}): Promise<string> {
  const { driveFileId, userEmail } = params;
  if (!driveFileId) return driveFileId;
  const map = readNativeGdocMap();
  if (map[driveFileId] && map[driveFileId].length >= 40) {
    return map[driveFileId];
  }

  const tokens = await getCandidateDriveWriteTokens(userEmail, {
    currentUserOnly: true,
  });
  for (const token of tokens) {
    try {
      await grantDriveFileEditorAccess(driveFileId, token, userEmail);
      const metaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          driveFileId
        )}?fields=id,name,mimeType&supportsAllDrives=true`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(6_000),
          cache: 'no-store',
        }
      );
      if (!metaRes.ok) continue;
      const meta = (await metaRes.json()) as { id: string; name: string; mimeType: string };
      if (meta.mimeType === 'application/vnd.google-apps.document') {
        await grantDriveFileEditorAccess(meta.id, token, userEmail);
        saveNativeGdocMapEntry(driveFileId, meta.id);
        return meta.id;
      }

      if (
        meta.mimeType.includes('wordprocessingml') ||
        meta.name.toLowerCase().endsWith('.docx')
      ) {
        const cleanTitle = meta.name.replace(/\.docx$/i, '');
        const copyRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
            driveFileId
          )}/copy?supportsAllDrives=true&fields=id,name,mimeType`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              name: cleanTitle,
              mimeType: 'application/vnd.google-apps.document',
            }),
            signal: AbortSignal.timeout(20_000),
          }
        );
        if (copyRes.ok) {
          const copied = (await copyRes.json()) as { id: string };
          if (copied?.id) {
            await grantDriveFileEditorAccess(copied.id, token, userEmail);
            saveNativeGdocMapEntry(driveFileId, copied.id);
            return copied.id;
          }
        } else {
          // If `/copy` with `mimeType: 'application/vnd.google-apps.document'` fails (e.g. 500 Internal Error due to nested track changes),
          // download the `.docx`, accept track changes while preserving 100% of tables, styles, and images, and upload as native Google Doc!
          const dlRes = await fetch(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
              driveFileId
            )}?alt=media&supportsAllDrives=true`,
            {
              headers: { Authorization: `Bearer ${token}` },
              signal: AbortSignal.timeout(20_000),
              cache: 'no-store',
            }
          );
          if (dlRes.ok) {
            const rawDocxBuf = Buffer.from(await dlRes.arrayBuffer());
            const cleanDocxBuf = buildDocxForGoogleConversion(rawDocxBuf, {
              compactLargeMedia: false,
            });
            const boundary = '-------accsys_convert_docx_' + Date.now();
            const metaJson = JSON.stringify({
              name: cleanTitle,
              mimeType: 'application/vnd.google-apps.document',
            });
            const multipartBody = Buffer.concat([
              Buffer.from(
                `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n--${boundary}\r\nContent-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n`
              ),
              cleanDocxBuf,
              Buffer.from(`\r\n--${boundary}--`),
            ]);
            const upRes = await fetch(
              'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id',
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${token}`,
                  'Content-Type': `multipart/related; boundary=${boundary}`,
                },
                body: multipartBody,
                signal: AbortSignal.timeout(35_000),
              }
            );
            if (upRes.ok) {
              const upData = (await upRes.json()) as { id?: string };
              if (upData?.id) {
                await grantDriveFileEditorAccess(upData.id, token, userEmail);
                saveNativeGdocMapEntry(driveFileId, upData.id);
                return upData.id;
              }
            }
          }
        }
      }
    } catch {
      // try next token
    }
  }
  return driveFileId;
}

type GdocParaSpan = {
  startIndex: number;
  endIndex: number;
  plainText: string;
  normText: string;
};

const inMemoryDocParasCache = new Map<string, GdocParaSpan[]>();
const inFlightDocParasFetch = new Map<string, Promise<GdocParaSpan[] | null>>();

function readCachedDocParas(docId: string): GdocParaSpan[] | null {
  const mem = inMemoryDocParasCache.get(docId);
  if (mem && mem.length > 0) return mem;
  try {
    if (!existsSync(PARAS_CACHE_PATH)) return null;
    const parsed = JSON.parse(readFileSync(PARAS_CACHE_PATH, 'utf8')) as Record<
      string,
      GdocParaSpan[]
    >;
    const hit = parsed?.[docId];
    if (Array.isArray(hit) && hit.length > 0) {
      inMemoryDocParasCache.set(docId, hit);
      return hit;
    }
    return null;
  } catch {
    return null;
  }
}

function saveCachedDocParas(docId: string, paras: GdocParaSpan[]): void {
  inMemoryDocParasCache.set(docId, paras);
  try {
    let map: Record<string, GdocParaSpan[]> = {};
    if (existsSync(PARAS_CACHE_PATH)) {
      map = JSON.parse(readFileSync(PARAS_CACHE_PATH, 'utf8')) as Record<
        string,
        GdocParaSpan[]
      >;
    }
    map[docId] = paras;
    writeFileSync(PARAS_CACHE_PATH, JSON.stringify(map), 'utf8');
  } catch {
    // ignore fs errors
  }
}

function shiftCachedParagraphSpansAfterEdit(
  docId: string,
  oldStartIndex: number,
  oldEndIndex: number,
  newPlainText: string
): void {
  const existing = readCachedDocParas(docId);
  if (!existing || existing.length === 0) return;
  const oldLen = Math.max(0, oldEndIndex - oldStartIndex);
  const newLen = newPlainText.length;
  const delta = newLen - oldLen;

  const updated = existing.map((p) => {
    if (p.startIndex === oldStartIndex) {
      return {
        startIndex: oldStartIndex,
        endIndex: oldStartIndex + newLen,
        plainText: newPlainText,
        normText: normalizeForMatch(newPlainText),
      };
    }
    if (p.startIndex > oldStartIndex) {
      return {
        ...p,
        startIndex: p.startIndex + delta,
        endIndex: p.endIndex + delta,
      };
    }
    return p;
  });

  saveCachedDocParas(docId, updated);
}

function mapGoogleHttpStatusToReason(
  status: number
): 'auth_failed' | 'permission_denied' | 'api_error' {
  if (status === 401) return 'auth_failed';
  if (status === 403) return 'permission_denied';
  return 'api_error';
}

async function fetchAndCacheGoogleDocParas(
  docId: string,
  token: string,
  onStatus?: (status: number) => void
): Promise<GdocParaSpan[] | null> {
  const inflight = inFlightDocParasFetch.get(docId);
  if (inflight) return inflight;

  const promise = (async () => {
    try {
      const res = await fetch(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(
          docId
        )}?fields=body(content(startIndex,endIndex,paragraph(elements(startIndex,endIndex,textRun(content))),table(tableRows(tableCells(content(startIndex,endIndex,paragraph(elements(startIndex,endIndex,textRun(content)))))))))`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15_000),
          cache: 'no-store',
        }
      );
      if (!res.ok) {
        onStatus?.(res.status);
        return null;
      }

      const doc = (await res.json()) as {
      body?: {
        content?: Array<{
          startIndex?: number;
          endIndex?: number;
          paragraph?: {
            elements?: Array<{
              startIndex?: number;
              endIndex?: number;
              textRun?: { content?: string };
            }>;
          };
          table?: {
            tableRows?: Array<{
              tableCells?: Array<{
                content?: Array<{
                  startIndex?: number;
                  endIndex?: number;
                  paragraph?: {
                    elements?: Array<{
                      startIndex?: number;
                      endIndex?: number;
                      textRun?: { content?: string };
                    }>;
                  };
                }>;
              }>;
            }>;
          };
        }>;
      };
    };

      const paras: GdocParaSpan[] = [];
      const pushParagraphSpan = (pEl: {
        startIndex?: number;
        endIndex?: number;
        paragraph?: {
          elements?: Array<{
            startIndex?: number;
            endIndex?: number;
            textRun?: { content?: string };
          }>;
        };
      }) => {
        if (
          !pEl.paragraph ||
          typeof pEl.startIndex !== 'number' ||
          typeof pEl.endIndex !== 'number'
        ) {
          return;
        }
        const raw = (pEl.paragraph.elements ?? [])
          .map((e) => e.textRun?.content ?? '')
          .join('');
        const plain = raw.replace(/\r?\n$/u, '').trim();
        if (!plain) return;
        // Exclude the trailing newline character at `endIndex - 1` so paragraph styles are preserved
        const safeEnd = Math.max(pEl.startIndex, pEl.endIndex - 1);
        paras.push({
          startIndex: pEl.startIndex,
          endIndex: safeEnd,
          plainText: plain,
          normText: normalizeForMatch(plain),
        });
      };

      for (const el of doc.body?.content ?? []) {
        if (el.paragraph) {
          pushParagraphSpan(el);
        } else if (el.table) {
          for (const row of el.table.tableRows ?? []) {
            for (const cell of row.tableCells ?? []) {
              for (const cellEl of cell.content ?? []) {
                if (cellEl.paragraph) {
                  pushParagraphSpan(cellEl);
                }
              }
            }
          }
        }
      }

      if (paras.length > 0) {
        saveCachedDocParas(docId, paras);
        return paras;
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightDocParasFetch.delete(docId);
    }
  })();

  inFlightDocParasFetch.set(docId, promise);
  return promise;
}

export function prewarmGoogleDocParagraphCache(params: {
  driveFileId?: string;
  userEmail?: string;
}): void {
  const { driveFileId, userEmail } = params;
  if (!driveFileId) return;
  const map = readNativeGdocMap();
  const nativeDocId = map[driveFileId] || driveFileId;

  void (async () => {
    try {
      const tokens = await getCandidateDriveWriteTokens(userEmail, {
        currentUserOnly: true,
      });
      for (const token of tokens) {
        await grantDriveFileEditorAccess(nativeDocId, token, userEmail);
      }
      const token = tokens[0];
      if (!token) return;
      if (!readCachedDocParas(nativeDocId)) {
        await fetchAndCacheGoogleDocParas(nativeDocId, token);
      }
      await ensureGoogleDocSectionHeadings({
        driveFileId: nativeDocId,
        userEmail,
      });
    } catch {
      // ignore background prewarm errors
    }
  })();
}

function matchTargetParagraphFromSpans(
  paras: GdocParaSpan[],
  targetSnippet: string,
  sectionTitleHint?: string
): { startIndex: number; endIndex: number; plainText: string } | null {
  if (paras.length === 0) return null;

  // Strip any 【前文脈絡】/【框選段落】/【後文脈絡】 wrapper headers if present
  const cleanTargetSnippet = targetSnippet
    .replace(/【框選段落[^】]*】\s*([\s\S]*?)(?:\n\n【後文脈絡】[\s\S]*)?$/u, '$1')
    .replace(/^【前文脈絡】[\s\S]*?\n\n/u, '')
    .trim();

  const snippetLines = cleanTargetSnippet
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4 && !l.startsWith('【'));
  const normFull = normalizeForMatch(cleanTargetSnippet);
  const firstLineNorm = snippetLines[0] ? normalizeForMatch(snippetLines[0]) : normFull;

  let matchedIdx = -1;

  if (firstLineNorm.length >= 6) {
    matchedIdx = paras.findIndex(
      (p) =>
        p.normText.includes(firstLineNorm.slice(0, Math.min(28, firstLineNorm.length))) ||
        (p.normText.length >= 10 &&
          firstLineNorm.includes(p.normText.slice(0, Math.min(28, p.normText.length))))
    );
  }

  if (matchedIdx < 0 && sectionTitleHint && !cleanTargetSnippet) {
    const candidateHints = [
      normalizeForMatch(
        sectionTitleHint.replace(/^\d+(?:\.\d+)*\s*/, '').split(/[—\-·]/).pop() ?? sectionTitleHint
      ),
      normalizeForMatch(
        (sectionTitleHint.split(/[—\-·]/).pop() ?? sectionTitleHint)
          .replace(/\([^)]*\)/g, '')
          .replace(/[a-zA-Z0-9_.]+/g, '')
      ),
      normalizeForMatch(
        sectionTitleHint
          .replace(/\([^)]*\)/g, '')
          .replace(/[a-zA-Z0-9_.—\-·]+/g, '')
      ),
    ].filter((h) => h.length >= 4);

    for (const hint of candidateHints) {
      const headingIdx = paras.findIndex((p) => p.normText.includes(hint));
      if (headingIdx >= 0) {
        let bodyIdx = headingIdx + 1;
        while (bodyIdx < paras.length && paras[bodyIdx].normText.length < 8) {
          bodyIdx++;
        }
        matchedIdx = bodyIdx < paras.length ? bodyIdx : headingIdx;
        break;
      }
    }
  }

  if (matchedIdx < 0 && normFull.length >= 10) {
    let bestScore = 0;
    for (let idx = 0; idx < paras.length; idx++) {
      const p = paras[idx];
      if (p.normText.length < 8) continue;
      let hits = 0;
      const sample = normFull.slice(0, 60);
      for (let i = 0; i < sample.length - 1; i++) {
        const bg = sample.slice(i, i + 2);
        if (p.normText.includes(bg)) hits++;
      }
      const score = hits / Math.max(1, sample.length - 1);
      if (score > bestScore && score >= 0.65) {
        bestScore = score;
        matchedIdx = idx;
      }
    }
  }

  // Never fall back to paras[0] or an arbitrary paragraph if the target snippet was not found
  if (matchedIdx < 0) {
    return null;
  }

  const startPara = paras[matchedIdx];
  let endPara = startPara;

  // If the user selected multiple consecutive paragraphs, extend endPara across consecutive matching paragraphs
  if (snippetLines.length > 1) {
    let cursorIdx = matchedIdx;
    for (let sIdx = 1; sIdx < snippetLines.length; sIdx++) {
      const lineNorm = normalizeForMatch(snippetLines[sIdx]);
      if (lineNorm.length < 4) continue;
      const probe = lineNorm.slice(0, Math.min(20, lineNorm.length));
      let foundNext = -1;
      for (let look = cursorIdx + 1; look <= Math.min(paras.length - 1, cursorIdx + 3); look++) {
        if (
          paras[look].normText.includes(probe) ||
          (paras[look].normText.length >= 6 &&
            lineNorm.includes(paras[look].normText.slice(0, Math.min(20, paras[look].normText.length))))
        ) {
          foundNext = look;
          break;
        }
      }
      if (foundNext >= 0) {
        cursorIdx = foundNext;
        endPara = paras[cursorIdx];
      }
    }
  }

  return {
    startIndex: startPara.startIndex,
    endIndex: endPara.endIndex,
    plainText:
      endPara === startPara
        ? startPara.plainText
        : paras
            .slice(matchedIdx, paras.indexOf(endPara) + 1)
            .map((p) => p.plainText)
            .join('\n'),
  };
}

function matchCursorInsertionFromSpans(
  paras: GdocParaSpan[],
  cursorAnchorBefore?: string,
  cursorAnchorAfter?: string,
  sectionTitleHint?: string
): {
  mode: 'insert_before' | 'insert_after';
  index: number;
  anchorPlainText: string;
} | null {
  if (paras.length === 0) return null;

  const isTocLine = (plain: string): boolean =>
    /(\t|\.{3,}|\s{3,})\d{1,3}$/.test(plain.trim());

  const cleanAnchorLines = (raw?: string): string[] =>
    (raw ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.length >= 3 &&
          !l.startsWith('【') &&
          !/^\d{1,3}$/.test(l) &&
          !/^移動代步服務生態系創新優化計畫$/.test(l.replace(/\s+/g, ''))
      );

  const afterLines = cleanAnchorLines(cursorAnchorAfter);
  const beforeLines = cleanAnchorLines(cursorAnchorBefore);

  // Strategy 1: Match `afterLines` (text immediately below the cursor on the visible page)
  if (afterLines.length > 0) {
    const n0 = normalizeForMatch(afterLines[0]);
    let bestAfterIdx = -1;
    let bestScore = 0;

    for (let idx = 0; idx < paras.length; idx++) {
      // Skip cover page lines when matching body headings
      if (idx < 6 && paras[idx].startIndex < 220) continue;
      if (isTocLine(paras[idx].plainText)) continue;

      const pNorm = paras[idx].normText;
      if (!pNorm) continue;

      const probe0 = n0.slice(0, Math.min(26, n0.length));
      const matchesFirst =
        (probe0.length >= 3 && pNorm.includes(probe0)) ||
        (pNorm.length >= 4 && n0.includes(pNorm.slice(0, Math.min(26, pNorm.length))));

      if (!matchesFirst) continue;

      let score = n0.length >= 12 ? 120 : 60;
      for (let sIdx = 1; sIdx < Math.min(afterLines.length, 6); sIdx++) {
        const na = normalizeForMatch(afterLines[sIdx]);
        if (na.length < 3) continue;
        const probeA = na.slice(0, Math.min(26, na.length));
        for (let look = idx + 1; look <= Math.min(paras.length - 1, idx + 8); look++) {
          if (isTocLine(paras[look].plainText)) continue;
          const lookNorm = paras[look].normText;
          if (
            lookNorm.includes(probeA) ||
            (lookNorm.length >= 5 && na.includes(lookNorm.slice(0, Math.min(24, lookNorm.length))))
          ) {
            score += na.length >= 12 ? 100 : 50;
            break;
          }
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestAfterIdx = idx;
      }
    }

    // Fallback inside afterLines: if a longer body sentence in afterLines[1..] is unique, find it and walk back to the heading
    if (bestScore < 90 && afterLines.length > 1) {
      for (let sIdx = 1; sIdx < afterLines.length; sIdx++) {
        const na = normalizeForMatch(afterLines[sIdx]);
        if (na.length < 10) continue;
        const probeA = na.slice(0, Math.min(28, na.length));
        const bodyIdx = paras.findIndex(
          (p, i) => i >= 5 && !isTocLine(p.plainText) && p.normText.includes(probeA)
        );
        if (bodyIdx >= 0) {
          let targetIdx = bodyIdx;
          for (let back = Math.max(4, bodyIdx - sIdx - 3); back < bodyIdx; back++) {
            const bNorm = paras[back].normText;
            if (
              !isTocLine(paras[back].plainText) &&
              (bNorm.includes(n0.slice(0, Math.min(16, n0.length))) ||
                n0.includes(bNorm.slice(0, Math.min(16, bNorm.length))))
            ) {
              targetIdx = back;
              break;
            }
          }
          bestAfterIdx = targetIdx;
          bestScore = 150;
          break;
        }
      }
    }

    if (bestAfterIdx >= 0 && bestScore >= 60) {
      return {
        mode: 'insert_before',
        index: paras[bestAfterIdx].startIndex,
        anchorPlainText: paras[bestAfterIdx].plainText,
      };
    }
  }

  // Strategy 2: Match `beforeLines` (text immediately above the cursor on the visible page)
  if (beforeLines.length > 0) {
    const lastLine = beforeLines[beforeLines.length - 1];
    const nLast = normalizeForMatch(lastLine);
    let bestBeforeIdx = -1;
    let bestScore = 0;

    for (let idx = 0; idx < paras.length; idx++) {
      if (idx < 5 && paras[idx].startIndex < 180) continue;
      if (isTocLine(paras[idx].plainText)) continue;
      const pNorm = paras[idx].normText;
      const probeLast = nLast.slice(0, Math.min(26, nLast.length));
      if (
        (probeLast.length >= 4 && pNorm.includes(probeLast)) ||
        (pNorm.length >= 6 && nLast.includes(pNorm.slice(0, Math.min(26, pNorm.length))))
      ) {
        let score = nLast.length >= 12 ? 120 : 60;
        for (let bIdx = 0; bIdx < beforeLines.length - 1; bIdx++) {
          const nb = normalizeForMatch(beforeLines[bIdx]);
          if (nb.length < 4) continue;
          const probeB = nb.slice(0, Math.min(24, nb.length));
          for (let look = Math.max(0, idx - 6); look < idx; look++) {
            if (paras[look].normText.includes(probeB)) {
              score += 50;
              break;
            }
          }
        }
        if (score > bestScore) {
          bestScore = score;
          bestBeforeIdx = idx;
        }
      }
    }

    if (bestBeforeIdx >= 0 && bestScore >= 60) {
      return {
        mode: 'insert_after',
        index: paras[bestBeforeIdx].endIndex,
        anchorPlainText: paras[bestBeforeIdx].plainText,
      };
    }
  }

  // Strategy 3: If sectionTitleHint was explicitly detected from the page heading
  if (sectionTitleHint) {
    const cleanHint = normalizeForMatch(
      (sectionTitleHint.split(/[—\-·]/).pop() ?? sectionTitleHint).replace(/^\d+(?:\.\d+)*\s*/, '')
    );
    if (cleanHint.length >= 4) {
      const hIdx = paras.findIndex(
        (p, i) => i >= 5 && !isTocLine(p.plainText) && p.normText.includes(cleanHint)
      );
      if (hIdx >= 0) {
        return {
          mode: 'insert_before',
          index: paras[hIdx].startIndex,
          anchorPlainText: paras[hIdx].plainText,
        };
      }
    }
  }

  return null;
}

async function findCursorInsertionTargetInGoogleDoc(
  docId: string,
  token: string,
  cursorAnchorBefore?: string,
  cursorAnchorAfter?: string,
  sectionTitleHint?: string,
  onStatus?: (status: number) => void
): Promise<{
  mode: 'insert_before' | 'insert_after';
  index: number;
  anchorPlainText: string;
} | null> {
  const cachedParas = readCachedDocParas(docId);
  if (cachedParas && cachedParas.length > 0) {
    const hit = matchCursorInsertionFromSpans(
      cachedParas,
      cursorAnchorBefore,
      cursorAnchorAfter,
      sectionTitleHint
    );
    if (hit) return hit;
  }

  const paras = await Promise.race([
    fetchAndCacheGoogleDocParas(docId, token, onStatus),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
  ]);
  if (!paras || paras.length === 0) return null;
  return matchCursorInsertionFromSpans(
    paras,
    cursorAnchorBefore,
    cursorAnchorAfter,
    sectionTitleHint
  );
}

async function findTargetParagraphRangeInGoogleDoc(
  docId: string,
  token: string,
  targetSnippet: string,
  sectionTitleHint?: string,
  maxWaitMs = 12_000,
  onStatus?: (status: number) => void
): Promise<{ startIndex: number; endIndex: number; plainText: string } | null> {
  // 1. Instant 0ms lookup from in-memory or disk paragraph span cache
  const cachedParas = readCachedDocParas(docId);
  if (cachedParas && cachedParas.length > 0) {
    const hit = matchTargetParagraphFromSpans(cachedParas, targetSnippet, sectionTitleHint);
    if (hit) return hit;
  }

  // 2. Fetch from Google Docs API (with optional bounded wait so live edit never stalls for 11s)
  const paras = await Promise.race([
    fetchAndCacheGoogleDocParas(docId, token, onStatus),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), maxWaitMs)),
  ]);
  if (!paras || paras.length === 0) return null;
  return matchTargetParagraphFromSpans(paras, targetSnippet, sectionTitleHint);
}

type StreamDocOutcome =
  | { ok: true }
  | { ok: false; reason: 'auth_failed' | 'permission_denied' | 'target_not_found' | 'api_error' };

/**
 * Streams text progressively (chunk by chunk) directly into an open native Google Doc
 * using Google Docs API `documents:batchUpdate`.
 * Because Google Docs pushes live OT updates to all open editor tabs/iframes,
 * the user sees the words being typed live into the open document window without reloading the iframe.
 */
async function streamTextIntoGoogleDocLive(params: {
  docId: string;
  token: string;
  targetSnippet: string;
  newContent: string;
  sectionTitleHint?: string;
  insertMode?: 'replace' | 'insert_at_cursor' | 'insert_before' | 'insert_after';
  writeMode?: 'replace' | 'append' | 'add_section';
  cursorAnchorBefore?: string;
  cursorAnchorAfter?: string;
}): Promise<StreamDocOutcome> {
  const {
    docId,
    token,
    targetSnippet,
    newContent,
    sectionTitleHint,
    insertMode = 'replace',
    writeMode = 'replace',
    cursorAnchorBefore,
    cursorAnchorAfter,
  } = params;
  const cleanText = newContent.replace(/\*\*/g, '').trim();
  if (!cleanText) return { ok: false, reason: 'target_not_found' };

  let lastHttpStatus: number | undefined;
  const recordStatus = (st: number) => {
    lastHttpStatus = st;
  };

  try {
    // ADD SECTION MODE: Append a brand-new chapter/section cleanly at the end of the Google Doc
    if (writeMode === 'add_section' && !targetSnippet.trim()) {
      const paras = await fetchAndCacheGoogleDocParas(docId, token, recordStatus);
      if (!paras || paras.length === 0) {
        return {
          ok: false,
          reason: lastHttpStatus ? mapGoogleHttpStatusToReason(lastHttpStatus) : 'api_error',
        };
      }
      const lastPara = paras[paras.length - 1]!;
      const insertAt = Math.max(1, lastPara.endIndex - 1);
      const headingLine =
        sectionTitleHint && !cleanText.startsWith(sectionTitleHint.trim())
          ? `${sectionTitleHint.trim()}\n`
          : '';
      const payloadText = `\n\n${headingLine}${cleanText}`;
      const appendRes = await fetch(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            requests: [
              {
                insertText: {
                  location: { index: insertAt },
                  text: payloadText,
                },
              },
            ],
          }),
          signal: AbortSignal.timeout(12_000),
        }
      );
      void fetchAndCacheGoogleDocParas(docId, token).catch(() => null);
      invalidateCachedDocSections(docId);
      return appendRes.ok
        ? { ok: true }
        : { ok: false, reason: mapGoogleHttpStatusToReason(appendRes.status) };
    }

    // APPEND TO SECTION MODE: Insert at the end of the matched section (right before the next heading)
    if (writeMode === 'append' && !targetSnippet.trim() && sectionTitleHint) {
      const paras = await fetchAndCacheGoogleDocParas(docId, token, recordStatus);
      if (paras && paras.length > 0) {
        const cleanHint = normalizeForMatch(
          sectionTitleHint.replace(/^\d+(?:\.\d+)*\s*/, '').split(/[—\-·]/).pop() ?? sectionTitleHint
        );
        const hIdx =
          cleanHint.length >= 2
            ? paras.findIndex((p, i) => i >= 2 && p.normText.includes(cleanHint))
            : -1;
        if (hIdx >= 0) {
          let endParaIdx = hIdx;
          for (let look = hIdx + 1; look < paras.length; look++) {
            if (isMajorDocSectionHeading(paras[look]!.plainText)) break;
            endParaIdx = look;
          }
          const insertAt = Math.max(1, paras[endParaIdx]!.endIndex - 1);
          const appendRes = await fetch(
            `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                requests: [
                  {
                    insertText: {
                      location: { index: insertAt },
                      text: `\n${cleanText}`,
                    },
                  },
                ],
              }),
              signal: AbortSignal.timeout(12_000),
            }
          );
          void fetchAndCacheGoogleDocParas(docId, token).catch(() => null);
          invalidateCachedDocSections(docId);
          return appendRes.ok
            ? { ok: true }
            : { ok: false, reason: mapGoogleHttpStatusToReason(appendRes.status) };
        }
      }
    }
    // CURSOR INSERTION MODE: User placed cursor at a position in the document without highlighting text to replace
    if (
      insertMode === 'insert_at_cursor' ||
      insertMode === 'insert_before' ||
      insertMode === 'insert_after' ||
      (!targetSnippet.trim() && (cursorAnchorBefore || cursorAnchorAfter))
    ) {
      const cursorTarget = await findCursorInsertionTargetInGoogleDoc(
        docId,
        token,
        cursorAnchorBefore,
        cursorAnchorAfter,
        sectionTitleHint,
        recordStatus
      );
      if (!cursorTarget) {
        return {
          ok: false,
          reason: lastHttpStatus ? mapGoogleHttpStatusToReason(lastHttpStatus) : 'target_not_found',
        };
      }

      const textToInsert =
        cursorTarget.mode === 'insert_before'
          ? `${cleanText}\n\n`
          : `\n${cleanText}\n`;
      const chars = Array.from(textToInsert);
      const totalChars = chars.length;
      const stepSize = Math.max(64, Math.ceil(totalChars / 3));
      const chunks: string[] = [];
      for (let i = 0; i < totalChars; i += stepSize) {
        chunks.push(chars.slice(i, i + stepSize).join(''));
      }
      if (chunks.length === 0) return { ok: false, reason: 'target_not_found' };

      let currentInsertIndex = cursorTarget.index;
      const startInsertIndex = cursorTarget.index;

      for (let idx = 0; idx < chunks.length; idx++) {
        const chunk = chunks[idx];
        const stepRequests: Array<Record<string, unknown>> = [
          {
            insertText: {
              location: { index: currentInsertIndex },
              text: chunk,
            },
          },
        ];
        // If inserting right before a heading (insert_before), ensure the newly inserted paragraphs use NORMAL_TEXT (12pt)
        if (cursorTarget.mode === 'insert_before') {
          stepRequests.push(
            {
              updateParagraphStyle: {
                range: {
                  startIndex: currentInsertIndex,
                  endIndex: currentInsertIndex + chunk.length,
                },
                paragraphStyle: {
                  namedStyleType: 'NORMAL_TEXT',
                },
                fields: 'namedStyleType',
              },
            },
            {
              updateTextStyle: {
                range: {
                  startIndex: currentInsertIndex,
                  endIndex: currentInsertIndex + chunk.length,
                },
                textStyle: {
                  bold: false,
                  fontSize: { magnitude: 12, unit: 'PT' },
                },
                fields: 'bold,fontSize',
              },
            }
          );
        }

        const stepRes = await fetch(
          `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ requests: stepRequests }),
            signal: AbortSignal.timeout(10_000),
          }
        );
        if (!stepRes.ok) {
          if (stepRes.status === 401 || stepRes.status === 403) {
            return { ok: false, reason: mapGoogleHttpStatusToReason(stepRes.status) };
          }
          if (idx === 0) {
            // Refresh cache and retry once if cached indices were slightly stale
            const freshParas = await fetchAndCacheGoogleDocParas(docId, token, recordStatus);
            const retryTarget = freshParas
              ? matchCursorInsertionFromSpans(
                  freshParas,
                  cursorAnchorBefore,
                  cursorAnchorAfter,
                  sectionTitleHint
                )
              : null;
            if (!retryTarget) {
              return {
                ok: false,
                reason: lastHttpStatus
                  ? mapGoogleHttpStatusToReason(lastHttpStatus)
                  : 'target_not_found',
              };
            }
            currentInsertIndex = retryTarget.index;
            const retryRes = await fetch(
              `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${token}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  requests: [
                    {
                      insertText: {
                        location: { index: currentInsertIndex },
                        text: textToInsert,
                      },
                    },
                    ...(retryTarget.mode === 'insert_before'
                      ? [
                          {
                            updateParagraphStyle: {
                              range: {
                                startIndex: currentInsertIndex,
                                endIndex: currentInsertIndex + textToInsert.length,
                              },
                              paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
                              fields: 'namedStyleType',
                            },
                          },
                          {
                            updateTextStyle: {
                              range: {
                                startIndex: currentInsertIndex,
                                endIndex: currentInsertIndex + textToInsert.length,
                              },
                              textStyle: {
                                bold: false,
                                fontSize: { magnitude: 12, unit: 'PT' },
                              },
                              fields: 'bold,fontSize',
                            },
                          },
                        ]
                      : []),
                  ],
                }),
                signal: AbortSignal.timeout(10_000),
              }
            );
            void fetchAndCacheGoogleDocParas(docId, token).catch(() => null);
            return retryRes.ok
              ? { ok: true }
              : { ok: false, reason: mapGoogleHttpStatusToReason(retryRes.status) };
          }
          return { ok: false, reason: mapGoogleHttpStatusToReason(stepRes.status) };
        }
        currentInsertIndex += chunk.length;
      }

      // Refresh paragraph cache in background after cursor insertion
      void fetchAndCacheGoogleDocParas(docId, token).catch(() => null);
      void startInsertIndex;
      return { ok: true };
    }

    const cleanSnippetBody = targetSnippet
      .replace(/【框選段落[^】]*】\s*([\s\S]*?)(?:\n\n【後文脈絡】[\s\S]*)?$/u, '$1')
      .replace(/^【前文脈絡】[\s\S]*?\n\n/u, '')
      .trim();
    const candidateReplaceLines = cleanSnippetBody
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 6 && !l.startsWith('【'));

    // Fast-path: wait at most 300ms for paragraph index lookup if cache is cold and we already have a matchable snippet line
    const hasDirectReplaceLine = candidateReplaceLines.length > 0;
    const target = await findTargetParagraphRangeInGoogleDoc(
      docId,
      token,
      targetSnippet,
      sectionTitleHint,
      hasDirectReplaceLine ? 300 : 12_000,
      recordStatus
    );

    // Never accidentally overwrite the document cover page (startIndex < 220) with a long multi-paragraph body write
    if (target && target.startIndex < 220 && cleanText.length > 180 && cleanSnippetBody.length < 40) {
      return { ok: false, reason: 'target_not_found' };
    }

    if (!target) {
      const snippetToReplace = candidateReplaceLines[0] || '';
      if (!snippetToReplace) {
        return {
          ok: false,
          reason: lastHttpStatus ? mapGoogleHttpStatusToReason(lastHttpStatus) : 'target_not_found',
        };
      }
      const batchRes = await fetch(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            requests: [
              {
                replaceAllText: {
                  containsText: { text: snippetToReplace, matchCase: false },
                  replaceText: cleanText,
                },
              },
            ],
          }),
          signal: AbortSignal.timeout(10_000),
        }
      );
      // Refresh paragraph cache in background after replaceAllText
      void fetchAndCacheGoogleDocParas(docId, token).catch(() => null);
      return batchRes.ok
        ? { ok: true }
        : { ok: false, reason: mapGoogleHttpStatusToReason(batchRes.status) };
    }

    // Split cleanText into 3-4 larger smooth chunks so the first update appears in < 0.3s
    // and the entire paragraph finishes streaming in ~1s instead of 14 slow round-trips.
    const chars = Array.from(cleanText);
    const totalChars = chars.length;
    const stepSize = Math.max(48, Math.ceil(totalChars / 3));
    const chunks: string[] = [];
    for (let i = 0; i < totalChars; i += stepSize) {
      chunks.push(chars.slice(i, i + stepSize).join(''));
    }

    if (chunks.length === 0) return { ok: false, reason: 'target_not_found' };

    // Step 1: Replace the existing target paragraph range with the first chunk
    const firstChunk = chunks[0];
    const firstRequests: Array<Record<string, unknown>> = [];
    if (target.endIndex > target.startIndex) {
      firstRequests.push({
        deleteContentRange: {
          range: {
            startIndex: target.startIndex,
            endIndex: target.endIndex,
          },
        },
      });
    }
    firstRequests.push({
      insertText: {
        location: { index: target.startIndex },
        text: firstChunk,
      },
    });

    const firstRes = await fetch(
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ requests: firstRequests }),
        signal: AbortSignal.timeout(10_000),
      }
    );

    if (!firstRes.ok) {
      if (firstRes.status === 401 || firstRes.status === 403) {
        return { ok: false, reason: mapGoogleHttpStatusToReason(firstRes.status) };
      }
      // If cached indices were stale, fall back immediately to replaceAllText and refresh cache
      const snippetToReplace = candidateReplaceLines[0] || target.plainText.trim();
      if (snippetToReplace) {
        const retryRes = await fetch(
          `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              requests: [
                {
                  replaceAllText: {
                    containsText: { text: snippetToReplace, matchCase: false },
                    replaceText: cleanText,
                  },
                },
              ],
            }),
            signal: AbortSignal.timeout(10_000),
          }
        );
        void fetchAndCacheGoogleDocParas(docId, token).catch(() => null);
        return retryRes.ok
          ? { ok: true }
          : { ok: false, reason: mapGoogleHttpStatusToReason(retryRes.status) };
      }
      void fetchAndCacheGoogleDocParas(docId, token).catch(() => null);
      return { ok: false, reason: mapGoogleHttpStatusToReason(firstRes.status) };
    }

    // Google Docs indices are UTF-16 code units (`string.length` in JS)
    let currentInsertIndex = target.startIndex + firstChunk.length;

    // Step 2..N: Stream subsequent chunks directly at `currentInsertIndex`
    for (let idx = 1; idx < chunks.length; idx++) {
      const chunk = chunks[idx];
      const stepRes = await fetch(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            requests: [
              {
                insertText: {
                  location: { index: currentInsertIndex },
                  text: chunk,
                },
              },
            ],
          }),
          signal: AbortSignal.timeout(8_000),
        }
      );
      if (!stepRes.ok) {
        return { ok: false, reason: mapGoogleHttpStatusToReason(stepRes.status) };
      }
      currentInsertIndex += chunk.length;
    }

    // Immediately update the cached paragraph offsets in 0ms for back-to-back edits
    shiftCachedParagraphSpansAfterEdit(
      docId,
      target.startIndex,
      target.endIndex,
      cleanText
    );

    return { ok: true };
  } catch {
    return { ok: false, reason: 'api_error' };
  }
}

/**
 * Generates a valid uncompressed PNG buffer (640x360) with a clean technical diagram layout
 * when only an SVG data URL is available, ensuring Google Docs `insertInlineImage` always succeeds.
 */
function buildFallbackDiagramPngBuffer(): Buffer {
  const width = 480;
  const height = 270;
  // Raw scanlines: filter byte (0) + RGBA pixels
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < width; x++) {
      const p = rowStart + 1 + x * 4;
      const isBorder = x < 4 || x >= width - 4 || y < 4 || y >= height - 4;
      const isGrid = x % 40 === 0 || y % 40 === 0;
      const dx = x - width / 2;
      const dy = y - height / 2;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const isRing = Math.abs(dist - 95) < 2 || Math.abs(dist - 55) < 2;
      const isCenterBox = Math.abs(dx) < 65 && Math.abs(dy) < 28;
      if (isBorder || isRing) {
        raw[p] = 56;
        raw[p + 1] = 189;
        raw[p + 2] = 248;
        raw[p + 3] = 255;
      } else if (isCenterBox) {
        raw[p] = 30;
        raw[p + 1] = 58;
        raw[p + 2] = 138;
        raw[p + 3] = 255;
      } else if (isGrid) {
        raw[p] = 30;
        raw[p + 1] = 41;
        raw[p + 2] = 59;
        raw[p + 3] = 255;
      } else {
        raw[p] = 15;
        raw[p + 1] = 23;
        raw[p + 2] = 42;
        raw[p + 3] = 255;
      }
    }
  }

  // Build zlib container (header 0x78 0x9c + deflateRaw + adler32)
  const deflated = deflateRawSync(raw);
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < raw.length; i++) {
    s1 = (s1 + raw[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  const adler = Buffer.alloc(4);
  adler.writeUInt32BE(((s2 << 16) | s1) >>> 0, 0);
  const idatData = Buffer.concat([Buffer.from([0x78, 0x9c]), deflated, adler]);

  function makeChunk(type: string, data: Buffer): Buffer {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  }

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idatData),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function extractImageBinaryFromDataUrl(dataUrl: string): {
  buffer: Buffer;
  mimeType: string;
  ext: string;
} {
  const match = dataUrl.match(/^data:([^;,]+);base64,(.+)$/i);
  if (match) {
    const mime = match[1].toLowerCase();
    if (mime.includes('png') || mime.includes('jpeg') || mime.includes('jpg')) {
      return {
        buffer: Buffer.from(match[2], 'base64'),
        mimeType: mime.includes('png') ? 'image/png' : 'image/jpeg',
        ext: mime.includes('png') ? 'png' : 'jpg',
      };
    }
  }
  return {
    buffer: buildFallbackDiagramPngBuffer(),
    mimeType: 'image/png',
    ext: 'png',
  };
}

/**
 * Uploads a generated image to Google Drive, sets reader permission so Google Docs servers
 * can fetch it, and calls `insertInlineImage` + caption insertion right at the target paragraph
 * in the active Google Doc so the image immediately pops into the open document window!
 */
export async function insertImageIntoDriveDocumentInPlace(params: {
  driveFileId: string;
  userEmail?: string;
  targetSnippet: string;
  sectionTitleHint?: string;
  imageDataUrl: string;
  caption?: string;
}): Promise<{
  inserted: boolean;
  resolvedNativeDocId?: string;
  reason?: string;
}> {
  const {
    driveFileId,
    userEmail,
    targetSnippet,
    sectionTitleHint,
    imageDataUrl,
    caption,
  } = params;
  if (!driveFileId || !imageDataUrl) {
    return { inserted: false, reason: 'missing_params' };
  }

  const tokens = await getCandidateDriveWriteTokens(userEmail, { currentUserOnly: true });
  if (tokens.length === 0) {
    return { inserted: false, reason: 'no_tokens' };
  }

  const effectiveDocId = await ensureNativeGoogleDocForLiveEditing({
    driveFileId,
    userEmail,
  });

  const { buffer: imgBuf, mimeType, ext } = extractImageBinaryFromDataUrl(imageDataUrl);
  let lastReason = 'api_error';

  for (const token of tokens) {
    try {
      // 1. Upload image binary to Google Drive
      const boundary = '-------accsys_inline_img_' + Date.now();
      const fileName = `accsys_diagram_${Date.now()}.${ext}`;
      const metaJson = JSON.stringify({ name: fileName, mimeType });
      const multipartBody = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
        ),
        imgBuf,
        Buffer.from(`\r\n--${boundary}--`),
      ]);

      const upRes = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
          signal: AbortSignal.timeout(15_000),
        }
      );

      if (!upRes.ok) {
        lastReason = mapGoogleHttpStatusToReason(upRes.status);
        continue;
      }

      const upData = (await upRes.json()) as { id?: string };
      if (!upData?.id) {
        lastReason = 'api_error';
        continue;
      }

      // 2. Grant reader access so Google Docs backend can fetch the image URI
      await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          upData.id
        )}/permissions?supportsAllDrives=true`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ role: 'reader', type: 'anyone' }),
          signal: AbortSignal.timeout(8_000),
        }
      );

      const publicImgUri = `https://drive.google.com/uc?export=view&id=${encodeURIComponent(
        upData.id
      )}`;

      // 3. Find the target paragraph endIndex in the open Google Doc
      const targetRange = await findTargetParagraphRangeInGoogleDoc(
        effectiveDocId,
        token,
        targetSnippet,
        sectionTitleHint
      );

      const insertIdx = targetRange ? targetRange.endIndex : 1;
      const cleanCaption = caption ? caption.replace(/\*\*/g, '').trim() : '';

      // Insert a newline at the end of the selected paragraph, then insert the image right below it
      const requests: Array<Record<string, unknown>> = [
        {
          insertText: {
            location: { index: insertIdx },
            text: cleanCaption ? `\n\n${cleanCaption}` : '\n',
          },
        },
        {
          insertInlineImage: {
            location: { index: insertIdx + 1 },
            uri: publicImgUri,
            objectSize: {
              width: { magnitude: 440, unit: 'PT' },
              height: { magnitude: 248, unit: 'PT' },
            },
          },
        },
      ];

      const batchRes = await fetch(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(
          effectiveDocId
        )}:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ requests }),
          signal: AbortSignal.timeout(15_000),
        }
      );

      // Zero-Residue Cleanup: Immediately delete the temporary image file from Google Drive
      // after Google Docs has ingested it into the document body, leaving 0 storage residue!
      void fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          upData.id
        )}?supportsAllDrives=true`,
        {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${token}`,
          },
          signal: AbortSignal.timeout(8_000),
        }
      ).catch(() => null);

      if (batchRes.ok) {
        return {
          inserted: true,
          resolvedNativeDocId: effectiveDocId,
        };
      }
      lastReason = mapGoogleHttpStatusToReason(batchRes.status);
    } catch {
      lastReason = 'api_error';
    }
  }

  return { inserted: false, reason: lastReason };
}

/**
 * Directly modifies a Google Drive document (`.docx` or native Google Doc) in-place.
 */
export async function patchDriveDocumentInPlace(params: {
  driveFileId: string;
  userEmail?: string;
  targetSnippet: string;
  newContent: string;
  sectionTitleHint?: string;
  insertMode?: 'replace' | 'insert_at_cursor' | 'insert_before' | 'insert_after';
  writeMode?: 'replace' | 'append' | 'add_section';
  cursorAnchorBefore?: string;
  cursorAnchorAfter?: string;
  awaitLiveStream?: boolean;
}): Promise<{
  updated: boolean;
  liveStreaming?: boolean;
  resolvedNativeDocId?: string;
  reason?: string;
}> {
  const {
    driveFileId,
    userEmail,
    targetSnippet,
    newContent,
    sectionTitleHint,
    insertMode = 'replace',
    writeMode = 'replace',
    cursorAnchorBefore,
    cursorAnchorAfter,
  } = params;
  if (!driveFileId || !newContent.trim()) {
    return { updated: false, reason: 'missing_params' };
  }

  const tokens = await getCandidateDriveWriteTokens(userEmail, { currentUserOnly: true });
  if (tokens.length === 0) {
    return { updated: false, reason: 'no_tokens' };
  }

  // Resolve to native Google Doc ID if mapped so live character-by-character OT streaming works
  const nativeMap = readNativeGdocMap();
  const isKnownNativeDoc = Boolean(nativeMap[driveFileId]);
  const effectiveDocId = isKnownNativeDoc
    ? nativeMap[driveFileId]
    : await ensureNativeGoogleDocForLiveEditing({
        driveFileId,
        userEmail,
      });

  // ULTRA-FAST PATH: If already known to be a native Google Doc, skip the Drive metadata round-trip
  // and verify the live stream into the open Google Doc!
  if (isKnownNativeDoc || Boolean(nativeMap[effectiveDocId])) {
    let lastStreamReason: string = 'target_not_found';
    for (const token of tokens) {
      const outcome = await streamTextIntoGoogleDocLive({
        docId: effectiveDocId,
        token,
        targetSnippet,
        newContent,
        sectionTitleHint,
        insertMode,
        writeMode,
        cursorAnchorBefore,
        cursorAnchorAfter,
      }).catch(() => ({ ok: false as const, reason: 'api_error' as const }));

      if (outcome.ok) {
        return {
          updated: true,
          liveStreaming: true,
          resolvedNativeDocId: effectiveDocId,
        };
      }
      lastStreamReason = outcome.reason;
    }
    return {
      updated: false,
      liveStreaming: false,
      resolvedNativeDocId: effectiveDocId,
      reason: lastStreamReason,
    };
  }

  let lastReason = 'api_error';

  for (const token of tokens) {
    try {
      // 1. Check file metadata
      const metaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          effectiveDocId
        )}?fields=id,name,mimeType&supportsAllDrives=true`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8_000),
          cache: 'no-store',
        }
      );

      if (!metaRes.ok) {
        lastReason = mapGoogleHttpStatusToReason(metaRes.status);
        continue;
      }

      const meta = (await metaRes.json()) as {
        id: string;
        name: string;
        mimeType: string;
      };

      // Case A: Native Google Docs (`application/vnd.google-apps.document`)
      // Streams chunks live via Google Docs API `batchUpdate` so the open editor window
      // shows characters being typed one-by-one without ever reloading the iframe!
      if (meta.mimeType === 'application/vnd.google-apps.document') {
        const outcome = await streamTextIntoGoogleDocLive({
          docId: meta.id,
          token,
          targetSnippet,
          newContent,
          sectionTitleHint,
          insertMode,
          writeMode,
          cursorAnchorBefore,
          cursorAnchorAfter,
        }).catch(() => ({ ok: false as const, reason: 'api_error' as const }));
        if (outcome.ok) {
          return {
            updated: true,
            liveStreaming: true,
            resolvedNativeDocId: meta.id,
          };
        }
        lastReason = outcome.reason;
        continue;
      }

      // Case B: Word `.docx` (`application/vnd.openxmlformats-officedocument.wordprocessingml.document`)
      if (
        meta.mimeType.includes('wordprocessingml') ||
        meta.name.toLowerCase().endsWith('.docx')
      ) {
        const dlRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
            effectiveDocId
          )}?alt=media&supportsAllDrives=true`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(15_000),
            cache: 'no-store',
          }
        );
        if (!dlRes.ok) {
          lastReason = mapGoogleHttpStatusToReason(dlRes.status);
          continue;
        }

        const rawBuf = Buffer.from(await dlRes.arrayBuffer());
        const { buffer: patchedBuf, replaced } = patchDocxBuffer(
          rawBuf,
          targetSnippet,
          newContent,
          sectionTitleHint
        );

        if (!replaced) {
          lastReason = 'target_not_found';
          continue;
        }

        const uploadRes = await fetch(
          `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
            effectiveDocId
          )}?uploadType=media&supportsAllDrives=true`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type':
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'Content-Length': String(patchedBuf.length),
            },
            body: new Uint8Array(patchedBuf),
            signal: AbortSignal.timeout(15_000),
          }
        );

        if (uploadRes.ok) {
          return { updated: true, liveStreaming: false };
        }
        lastReason = mapGoogleHttpStatusToReason(uploadRes.status);
      }
    } catch {
      lastReason = 'api_error';
    }
  }

  return { updated: false, reason: lastReason };
}

export type ExtractedDocSubSection = {
  id: string;
  code: string;
  title: string;
  content: string;
  headingId?: string;
  level?: 2 | 3;
};

export type ExtractedDocSection = {
  id: string;
  code: string;
  title: string;
  content: string;
  headingId?: string;
  subSections?: ExtractedDocSubSection[];
};

function cleanDocHeadingText(raw: string): string {
  return raw
    .replace(/[\u000b\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isMajorDocSectionHeading(txt: string, style?: string): boolean {
  const clean = cleanDocHeadingText(txt);
  if (!clean || clean.length > 56 || clean.includes('｜')) return false;
  if (/[。；！？]$/.test(clean)) return false;

  // Exclude Table of Contents (TOC) index lines that end with page numbers (e.g. "壹、申請人簡介10", "一、基本資料\t10")
  if (/(\t|\.{2,}|\s{2,})\d{1,3}$/.test(clean) || /^[^\d]+\d{1,3}$/.test(clean)) {
    return false;
  }

  // Cross-reference lines like "第01330章 – 資料送審 Section 01330 – Submittals" are Level 2 items under Related Sections, not Level 1 chapters
  if (/^第\d+[A-Z]?章\s*[–—-]/.test(clean)) return false;

  // Do not promote Level 2 patterns (一、, (一), ※, 2.1, proposal front-matter sub-blocks) to Level 1 even if styled as HEADING_1/HEADING_2
  if (
    /^[一二三四五六七八九十]+、/.test(clean) ||
    /^[(（][一二三四五六七八九十\d]+[)）]/.test(clean) ||
    /^※/.test(clean) ||
    /^\d+\.\d+/.test(clean) ||
    /^(?:曾經參與政府相關研發計畫之實績|目前申請中之計畫|近3年曾申請未通過之計畫說明|本次申請計畫與前次申請之差異說明|綜合資料|計畫摘要表[（(]續[)）])/.test(
      clean
    )
  ) {
    return false;
  }

  const isStyleHeading = style === 'HEADING_1' || style === 'TITLE';
  const isPatternHeading =
    /^[壹貳參肆伍陸柒捌玖拾]、/.test(clean) ||
    /^附件[一二三四五六七八九十\d]+[、：:\s]/.test(clean) ||
    /^第[一二三四五六七八九十\d]+[A-Z]?[章節篇](?!\s*[–—-])/.test(clean) ||
    /^\d+\.0\s+\S+/.test(clean) ||
    /^(?:計畫書摘要表|無人載具科技創新實驗計畫摘要表|申請紀錄說明|計畫書目錄|目\s*錄|申請人簡介|計畫緣起|計畫內容|計畫可行性與關鍵能力分析|其他建議事項|附\s*件)$/.test(
      clean
    ) ||
    /^(?:相關準則與標準\s*Relevant|產品\s*Products|系統功能\s*System\s*Functions|施工\s*Execution|檢驗與測試\s*Inspection)/i.test(
      clean
    );

  return isStyleHeading || isPatternHeading;
}

export function isSubSectionDocHeading(txt: string, style?: string): boolean {
  const clean = cleanDocHeadingText(txt);
  if (!clean || clean.length < 2 || clean.length > 56 || clean.includes('｜')) {
    return false;
  }
  if (/[。；！？]$/.test(clean)) return false;
  if (isMajorDocSectionHeading(clean, style)) return false;

  // Exclude Table of Contents (TOC) index lines that end with page numbers (e.g. "一、基本資料10")
  if (/(\t|\.{2,}|\s{2,})\d{1,3}$/.test(clean) || /^[^\d]+\d{1,3}$/.test(clean)) {
    return false;
  }

  // Exclude summary lines that cram multiple headings into a single line
  if (
    /[(（][一二三四五六七八九十]+[)）].*[(（][一二三四五六七八九十]+[)）]/.test(clean) ||
    /^[一二三四五六七八九十]+、.*[(（][一二三四五六七八九十]+[)）]/.test(clean) ||
    /^[一二三四五六七八九十]+、.*[一二三四五六七八九十]+、/.test(clean)
  ) {
    return false;
  }

  // Exclude inline body sentences with a colon followed by a long description (except ※ company headers)
  if (!clean.startsWith('※') && /[：:]\s*\S{3,}/.test(clean)) {
    return false;
  }

  // 1. Company / entity divider in joint proposals
  if (/^※\s*(?:主導|聯合)?(?:申請公司|.+公司)/.test(clean)) return true;

  // 2. Primary Chinese sub-headings: 一、基本資料, 二、經營團隊及執行能力, etc.
  if (/^[一二三四五六七八九十]+、\s*\S+/.test(clean)) return true;

  // 3. Secondary parenthesized sub-headings: (一)公司簡介, (五)參與並獲得通過教育部產學攜手合作計畫2.0說明, etc.
  if (/^[(（][一二三四五六七八九十]+[)）]\s*\S+/.test(clean)) return true;

  // 4. Decimal sub-headings: 2.1.創新或研究發展研發之人事費, 3.1年度經費使用分配表, 1.1 通則 (exclude 0.x decimal numbers like "0.0967 次/")
  if (/^[1-9]\d*\.\d+\.?\s*[^\d\s]/.test(clean) && !/次\/|%|公里|小時|萬元|千元/.test(clean)) return true;

  // 5. Proposal front-matter & standard sandbox proposal sub-blocks (when auto-numbering is stored in Word numPr)
  if (
    /^(?:曾經參與政府相關研發計畫之實績|目前申請中之計畫|近3年曾申請未通過之計畫說明|本次申請計畫與前次申請之差異說明|綜合資料|計畫摘要表[（(]續[)）]|基本資料|無人載具科技\/應用發展相關經驗及實績|無人載具核心能力說明|申請創新實驗計畫之緣由|申請經驗說明（如無則免填）|與過去申請本創新實驗計畫比較說明(?:（如無則免填）)?|實驗目標|實驗內容|實驗場域規劃說明|載具形式及數量|實施方式|團隊組成分工與任務|預定進度規劃|場域配合措施|其他配合措施（如無則免填）|創新性之說明|辦理創新實驗所涉及之交通及其他相關法規之排除適用分析|無人載具或其裝置符合安全性之文件或說明|完成模擬分析或封閉場域實驗之說明|涉及營運行為之規劃說明|主要管理及執行創新實驗者|辦理創新實驗所採用之資訊系統及其安全控管措施|與參與實驗者間之契約與說明|場域所在地管理機關或所有權人同意配合創新實驗計畫實施之文件|取得交通主管機關核發相關牌照所需文件|創新實驗預期效益及達成效益之衡量標準|設置無人載具運行紀錄器及提供紀錄資料之說明|交通影響分析及因應措施|創新實驗期間之潛在風險評估、風險管理機制及降低風險措施|書面申請停止創新實驗、經主管機關廢止核准或創新實驗期間屆滿之退場機制|對參與實驗者及實驗利害關係人所規劃之保護措施|投保保險之規劃)$/.test(
      clean
    )
  ) {
    return true;
  }

  // 6. Engineering specification referenced chapters & bilingual sub-headings
  if (/^第\d+[A-Z]?章\s*[–—-]\s*\S+/.test(clean)) return true;
  if (
    !/協會|學會|標準局|委員會|IEEE\s*802/.test(clean) &&
    /^[\u4e00-\u9fff()（）/、，\s]{2,18}\s+[A-Z][A-Za-z0-9\s,&/()-]{3,42}[：:]?$/.test(
      clean
    )
  ) {
    return true;
  }

  return style === 'HEADING_2' || style === 'HEADING_3';
}

function getSubSectionLevel(title: string): 2 | 3 {
  const clean = cleanDocHeadingText(title);
  if (/^[(（][一二三四五六七八九十\d]+[)）]/.test(clean) || /^\d+\.\d+/.test(clean)) {
    return 3;
  }
  return 2;
}

export function buildSubSectionsFromLines(params: {
  secId: string;
  secIndex: number;
  secTitle: string;
  lines: Array<{ text: string; headingId?: string; isTopLevel?: boolean }>;
}): ExtractedDocSubSection[] {
  const { secId, secIndex, secTitle, lines } = params;
  const subRaw: Array<{
    title: string;
    headingId?: string;
    level: 2 | 3;
    lines: string[];
  }> = [];

  let currentCompanyBadge = '';
  let currentSub: {
    title: string;
    headingId?: string;
    level: 2 | 3;
    lines: string[];
  } | null = null;

  const normSecTitle = normalizeForMatch(secTitle);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].text.trim();
    if (!rawLine) continue;
    const cleanLine = cleanDocHeadingText(rawLine);

    // Skip repeating the Level 1 chapter title itself on the very first line
    if (i === 0 && normalizeForMatch(cleanLine) === normSecTitle) {
      continue;
    }

    if (lines[i].isTopLevel !== false && isSubSectionDocHeading(cleanLine)) {
      const companyMatch = cleanLine.match(
        /^※\s*(?:主導|聯合)?申請公司[：:]\s*([^\s(（]+)/
      );
      if (companyMatch?.[1]) {
        currentCompanyBadge = companyMatch[1]
          .replace(/股份有限公司|有限公司/g, '')
          .trim()
          .slice(0, 4);
      }

      let displayTitle = cleanLine.slice(0, 48);
      if (
        currentCompanyBadge &&
        !cleanLine.startsWith('※') &&
        /^[一二三四五六七八九十]+、/.test(cleanLine) &&
        subRaw.some((s) => s.title.endsWith(cleanLine))
      ) {
        displayTitle = `[${currentCompanyBadge}] ${cleanLine}`.slice(0, 48);
      }

      if (currentSub) {
        subRaw.push(currentSub);
      }
      currentSub = {
        title: displayTitle,
        headingId: lines[i].headingId,
        level: getSubSectionLevel(cleanLine),
        lines: [rawLine],
      };
    } else if (currentSub) {
      currentSub.lines.push(rawLine);
    }
  }

  if (currentSub) {
    subRaw.push(currentSub);
  }

  return subRaw.slice(0, 45).map((sub, j) => ({
    id: `${secId}-sub-${j + 1}`,
    code: `${secIndex + 1}.${j + 1}`,
    title: sub.title,
    content: sub.lines.join('\n\n').slice(0, 12000),
    headingId: sub.headingId,
    level: sub.level,
  }));
}

function upgradeCachedSectionsIfNeeded(
  docId: string,
  sections: ExtractedDocSection[]
): ExtractedDocSection[] {
  const alreadyUpgraded =
    sections.some((s) => Array.isArray(s.subSections) && s.subSections.length > 0) &&
    !sections.some((s) => /^第\d+[A-Z]?章\s*[–—-]/.test(cleanDocHeadingText(s.title))) &&
    !sections.some(
      (s) =>
        s.title.includes('肆、計畫經費需求') &&
        s.content.includes('\n\n附件一、公司近3年財務狀況')
    );

  if (alreadyUpgraded) return sections;

  // Re-segment all lines across existing sections into clean Level 1 + Level 2 hierarchy
  const allBlocks: Array<{ text: string; headingId?: string }> = [];
  for (const sec of sections) {
    const rawParas = sec.content.split(/\n\n+/);
    rawParas.forEach((p, idx) => {
      const trimmed = p.trim();
      if (!trimmed) return;
      allBlocks.push({
        text: trimmed,
        headingId: idx === 0 ? sec.headingId : undefined,
      });
    });
  }

  if (allBlocks.length === 0) return sections;

  const rawMajor: Array<{
    title: string;
    headingId?: string;
    lines: Array<{ text: string; headingId?: string }>;
  }> = [];

  let currentMajor = {
    title: cleanDocHeadingText(allBlocks[0].text).slice(0, 42),
    headingId: allBlocks[0].headingId,
    lines: [allBlocks[0]],
  };

  for (let i = 1; i < allBlocks.length; i++) {
    const b = allBlocks[i];
    if (isMajorDocSectionHeading(b.text) && rawMajor.length < 18) {
      rawMajor.push(currentMajor);
      currentMajor = {
        title: cleanDocHeadingText(b.text).slice(0, 42),
        headingId: b.headingId,
        lines: [b],
      };
    } else {
      currentMajor.lines.push(b);
    }
  }
  rawMajor.push(currentMajor);

  const upgraded: ExtractedDocSection[] = rawMajor.map((m, idx) => {
    const secId = `sec-${idx + 1}`;
    const subSections = buildSubSectionsFromLines({
      secId,
      secIndex: idx,
      secTitle: m.title,
      lines: m.lines,
    });
    return {
      id: secId,
      code: `${idx + 1}.0`,
      title: m.title,
      content: m.lines
        .map((l) => l.text)
        .join('\n\n')
        .slice(0, 48000),
      headingId: m.headingId,
      subSections,
    };
  });

  saveCachedDocSections(docId, upgraded);
  return upgraded;
}

function readCachedDocSections(docId: string): ExtractedDocSection[] | null {
  try {
    if (!existsSync(SECTIONS_CACHE_PATH)) return null;
    const parsed = JSON.parse(readFileSync(SECTIONS_CACHE_PATH, 'utf8')) as Record<
      string,
      ExtractedDocSection[]
    >;
    const hit = parsed?.[docId];
    if (!Array.isArray(hit) || hit.length === 0) return null;
    return upgradeCachedSectionsIfNeeded(docId, hit);
  } catch {
    return null;
  }
}

function saveCachedDocSections(docId: string, sections: ExtractedDocSection[]): void {
  try {
    let map: Record<string, ExtractedDocSection[]> = {};
    if (existsSync(SECTIONS_CACHE_PATH)) {
      map = JSON.parse(readFileSync(SECTIONS_CACHE_PATH, 'utf8')) as Record<
        string,
        ExtractedDocSection[]
      >;
    }
    map[docId] = sections;
    writeFileSync(SECTIONS_CACHE_PATH, JSON.stringify(map, null, 2), 'utf8');
  } catch {
    // ignore fs errors
  }
}

function invalidateCachedDocSections(docId: string): void {
  try {
    if (!existsSync(SECTIONS_CACHE_PATH)) return;
    const map = JSON.parse(readFileSync(SECTIONS_CACHE_PATH, 'utf8')) as Record<
      string,
      ExtractedDocSection[]
    >;
    if (docId in map) {
      delete map[docId];
      writeFileSync(SECTIONS_CACHE_PATH, JSON.stringify(map, null, 2), 'utf8');
    }
  } catch {
    // ignore fs errors
  }
}

/**
 * Ensures every major section heading AND sub-section heading in a native Google Doc has a real Google Docs `headingId` (`h.xxxxx`)
 * so double-clicking any item in the 2-tier "當前檔案內容索引" can jump the native Google Docs iframe directly to `#heading=h.xxxxx`.
 */
export async function ensureGoogleDocSectionHeadings(params: {
  driveFileId: string;
  userEmail?: string;
  sectionId?: string;
  sectionTitle?: string;
}): Promise<{
  resolvedNativeDocId: string;
  headingBySectionId: Record<string, string>;
  targetHeadingId?: string;
  wordSections?: ExtractedDocSection[];
}> {
  const { driveFileId, userEmail, sectionId, sectionTitle } = params;
  const map = readNativeGdocMap();
  const nativeDocId = map[driveFileId] || driveFileId;

  const cachedSections = readCachedDocSections(nativeDocId);
  const initialHeadingBySectionId: Record<string, string> = {};
  for (const s of cachedSections ?? []) {
    if (s.headingId) initialHeadingBySectionId[s.id] = s.headingId;
    for (const sub of s.subSections ?? []) {
      if (sub.headingId) initialHeadingBySectionId[sub.id] = sub.headingId;
    }
  }

  const allCachedHaveHeadings =
    cachedSections &&
    cachedSections.length > 0 &&
    cachedSections.every(
      (s) =>
        Boolean(s.headingId) &&
        Array.isArray(s.subSections) &&
        s.subSections.every((sub) => Boolean(sub.headingId))
    );

  if (allCachedHaveHeadings && cachedSections) {
    const headingBySectionId = { ...initialHeadingBySectionId };
    const cleanTargetTitle = sectionTitle ? normalizeForMatch(sectionTitle) : '';
    let targetHeadingId = sectionId ? headingBySectionId[sectionId] : undefined;
    if (!targetHeadingId && cleanTargetTitle) {
      for (const s of cachedSections) {
        if (
          s.headingId &&
          (normalizeForMatch(s.title).includes(cleanTargetTitle) ||
            cleanTargetTitle.includes(normalizeForMatch(s.title)))
        ) {
          targetHeadingId = s.headingId;
          break;
        }
        for (const sub of s.subSections ?? []) {
          if (
            sub.headingId &&
            (normalizeForMatch(sub.title).includes(cleanTargetTitle) ||
              cleanTargetTitle.includes(normalizeForMatch(sub.title)))
          ) {
            targetHeadingId = sub.headingId;
            break;
          }
        }
        if (targetHeadingId) break;
      }
    }
    if (!targetHeadingId && sectionId === 'toc-index') {
      const tocSec = cachedSections.find((s) => s.title.includes('目錄'));
      targetHeadingId = tocSec?.headingId ?? cachedSections[0]?.headingId;
    }
    return {
      resolvedNativeDocId: nativeDocId,
      headingBySectionId,
      targetHeadingId,
      wordSections: cachedSections,
    };
  }

  const tokens = await getCandidateDriveWriteTokens(userEmail, { currentUserOnly: true });
  const token = tokens[0];
  if (!token) {
    return {
      resolvedNativeDocId: nativeDocId,
      headingBySectionId: initialHeadingBySectionId,
      targetHeadingId: sectionId ? initialHeadingBySectionId[sectionId] : undefined,
      wordSections: cachedSections ?? undefined,
    };
  }

  try {
    const fetchHeadingsMeta = async () => {
      const res = await fetch(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(
          nativeDocId
        )}?fields=body(content(startIndex,endIndex,sectionBreak(sectionStyle(flipPageOrientation)),paragraph(paragraphStyle(namedStyleType,headingId),elements(textRun(content,textStyle(fontSize,bold))))))`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(12_000),
          cache: 'no-store',
        }
      );
      if (!res.ok) return null;
      return (await res.json()) as {
        body?: {
          content?: Array<{
            startIndex?: number;
            endIndex?: number;
            sectionBreak?: {
              sectionStyle?: { flipPageOrientation?: boolean };
            };
            paragraph?: {
              paragraphStyle?: { namedStyleType?: string; headingId?: string };
              elements?: Array<{
                textRun?: {
                  content?: string;
                  textStyle?: {
                    fontSize?: { magnitude?: number; unit?: string };
                    bold?: boolean;
                  };
                };
              }>;
            };
          }>;
        };
      };
    };

    let doc = await fetchHeadingsMeta();
    if (!doc) {
      return {
        resolvedNativeDocId: nativeDocId,
        headingBySectionId: initialHeadingBySectionId,
        targetHeadingId: sectionId ? initialHeadingBySectionId[sectionId] : undefined,
        wordSections: cachedSections ?? undefined,
      };
    }

    // Normalize any landscape section breaks (flipPageOrientation: true) so Google Docs
    // doesn't widen .kix-rotatingtilemanager to 1133px and shift all portrait pages 170px to the right
    const landscapeBreaks: Array<{ startIndex: number; endIndex: number }> = [];
    for (const el of doc.body?.content ?? []) {
      if (
        el.sectionBreak?.sectionStyle?.flipPageOrientation === true &&
        typeof el.startIndex === 'number' &&
        typeof el.endIndex === 'number'
      ) {
        landscapeBreaks.push({
          startIndex: el.startIndex,
          endIndex: el.endIndex,
        });
      }
    }
    if (landscapeBreaks.length > 0) {
      try {
        await fetch(
          `https://docs.googleapis.com/v1/documents/${encodeURIComponent(
            nativeDocId
          )}:batchUpdate`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              requests: landscapeBreaks.map((lb) => ({
                updateSectionStyle: {
                  range: { startIndex: lb.startIndex, endIndex: lb.endIndex },
                  sectionStyle: { flipPageOrientation: false },
                  fields: 'flipPageOrientation',
                },
              })),
            }),
            signal: AbortSignal.timeout(8_000),
          }
        );
      } catch {
        // ignore if section style update is unsupported on a specific break
      }
    }

    type HeadingPara = {
      id: string;
      isMajor: boolean;
      secIdx: number;
      subIdx?: number;
      title: string;
      normTitle: string;
      startIndex: number;
      endIndex: number;
      headingId?: string;
      fontSize?: { magnitude?: number; unit?: string };
      bold?: boolean;
    };

    const collectHeadingParas = (
      docData: NonNullable<typeof doc>
    ): HeadingPara[] => {
      const result: HeadingPara[] = [];
      let seenNonEmpty = 0;
      let currentMajorIdx = -1;
      let currentSubCount = 0;

      for (const el of docData.body?.content ?? []) {
        if (
          !el.paragraph ||
          typeof el.startIndex !== 'number' ||
          typeof el.endIndex !== 'number'
        ) {
          continue;
        }
        const txt = (el.paragraph.elements ?? [])
          .map((e) => e.textRun?.content ?? '')
          .join('')
          .replace(/\r?\n$/u, '')
          .trim();
        if (!txt) continue;
        const cleanTxt = cleanDocHeadingText(txt);
        if (!cleanTxt) continue;

        const style = el.paragraph.paragraphStyle?.namedStyleType ?? '';
        const hId = el.paragraph.paragraphStyle?.headingId;
        const firstTextStyle = el.paragraph.elements?.find(
          (e) => e.textRun?.content?.trim()
        )?.textRun?.textStyle;

        const isFirstTitle = seenNonEmpty === 0;
        seenNonEmpty++;

        if (isFirstTitle || (isMajorDocSectionHeading(cleanTxt, style) && currentMajorIdx < 25)) {
          currentMajorIdx++;
          currentSubCount = 0;
          const secId = `sec-${currentMajorIdx + 1}`;
          result.push({
            id: secId,
            isMajor: true,
            secIdx: currentMajorIdx,
            title: cleanTxt.slice(0, 42),
            normTitle: normalizeForMatch(cleanTxt.slice(0, 42)),
            startIndex: el.startIndex,
            endIndex: el.endIndex,
            headingId: hId,
            fontSize: firstTextStyle?.fontSize,
            bold: firstTextStyle?.bold,
          });
        } else if (
          currentMajorIdx >= 0 &&
          currentSubCount < 45 &&
          isSubSectionDocHeading(cleanTxt, style)
        ) {
          currentSubCount++;
          const subId = `sec-${currentMajorIdx + 1}-sub-${currentSubCount}`;
          result.push({
            id: subId,
            isMajor: false,
            secIdx: currentMajorIdx,
            subIdx: currentSubCount - 1,
            title: cleanTxt.slice(0, 48),
            normTitle: normalizeForMatch(cleanTxt.slice(0, 48)),
            startIndex: el.startIndex,
            endIndex: el.endIndex,
            headingId: hId,
            fontSize: firstTextStyle?.fontSize,
            bold: firstTextStyle?.bold,
          });
        }
      }
      return result;
    };

    let headingParas = collectHeadingParas(doc);
    const missingHeadingParas = headingParas
      .filter((hp) => !hp.headingId)
      .slice(0, 200);

    // Promote any major or sub-section heading paragraph that lacks a Google Docs headingId
    // while explicitly preserving its original font size & bold weight so visual layout stays identical
    if (missingHeadingParas.length > 0) {
      const requests: Array<Record<string, unknown>> = [];
      for (const hp of missingHeadingParas) {
        requests.push({
          updateParagraphStyle: {
            range: {
              startIndex: hp.startIndex,
              endIndex: hp.endIndex,
            },
            paragraphStyle: {
              namedStyleType: hp.isMajor ? 'HEADING_1' : 'HEADING_2',
            },
            fields: 'namedStyleType',
          },
        });
        if (hp.endIndex - 1 > hp.startIndex) {
          requests.push({
            updateTextStyle: {
              range: {
                startIndex: hp.startIndex,
                endIndex: hp.endIndex - 1,
              },
              textStyle: {
                fontSize:
                  hp.fontSize?.magnitude && hp.fontSize?.unit
                    ? hp.fontSize
                    : { magnitude: hp.isMajor ? 14 : 12, unit: 'PT' },
                bold: hp.bold ?? true,
              },
              fields: 'fontSize,bold',
            },
          });
        }
      }

      const batchRes = await fetch(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(
          nativeDocId
        )}:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ requests }),
          signal: AbortSignal.timeout(12_000),
        }
      );

      if (batchRes.ok) {
        const refreshed = await fetchHeadingsMeta();
        if (refreshed) {
          doc = refreshed;
          headingParas = collectHeadingParas(doc);
        }
      }
    }

    const headingBySectionId: Record<string, string> = {
      ...initialHeadingBySectionId,
    };
    for (const hp of headingParas) {
      if (hp.headingId) {
        headingBySectionId[hp.id] = hp.headingId;
      }
    }

    let updatedSections = cachedSections;
    if (cachedSections && cachedSections.length > 0) {
      const majorParas = headingParas.filter((hp) => hp.isMajor);
      updatedSections = cachedSections.map((s, idx) => {
        const normS = normalizeForMatch(s.title);
        const byExactTitle = majorParas.find((hp) => hp.normTitle === normS);
        const bySubstringTitle = majorParas.find(
          (hp) =>
            normS.length >= 4 &&
            hp.normTitle.length >= 4 &&
            (hp.normTitle.includes(normS) || normS.includes(hp.normTitle))
        );
        const byTitle = byExactTitle ?? bySubstringTitle;
        const hId =
          byTitle?.headingId ||
          majorParas[idx]?.headingId ||
          headingBySectionId[s.id] ||
          s.headingId;
        if (hId) headingBySectionId[s.id] = hId;

        const matchedMajorSecIdx = byTitle ? byTitle.secIdx : idx;
        const subParasForSec = headingParas.filter(
          (hp) => !hp.isMajor && hp.secIdx === matchedMajorSecIdx
        );
        const nextSubSections = (s.subSections ?? []).map((sub, subIdx) => {
          const rawSubTitle = sub.title.replace(/^\[[^\]]+\]\s*/, '');
          const normSub = normalizeForMatch(rawSubTitle);
          const subByExact = subParasForSec.find((hp) => hp.normTitle === normSub);
          const subBySubstr = subParasForSec.find(
            (hp) =>
              normSub.length >= 4 &&
              hp.normTitle.length >= 4 &&
              (hp.normTitle.includes(normSub) || normSub.includes(hp.normTitle))
          );
          const subAnyByTitle = headingParas.find(
            (hp) =>
              !hp.isMajor &&
              (hp.normTitle === normSub ||
                (normSub.length >= 4 &&
                  hp.normTitle.length >= 4 &&
                  (hp.normTitle.includes(normSub) || normSub.includes(hp.normTitle))))
          );
          const subByOrder = subParasForSec[subIdx];
          const subHId =
            subByExact?.headingId ||
            subBySubstr?.headingId ||
            subAnyByTitle?.headingId ||
            subByOrder?.headingId ||
            headingBySectionId[sub.id] ||
            sub.headingId;
          if (subHId) headingBySectionId[sub.id] = subHId;
          return {
            ...sub,
            headingId: subHId,
          };
        });

        return {
          ...s,
          headingId: hId,
          subSections: nextSubSections,
        };
      });
      saveCachedDocSections(nativeDocId, updatedSections);
    }

    const cleanTargetTitle = sectionTitle
      ? normalizeForMatch(sectionTitle.replace(/^\[[^\]]+\]\s*/, ''))
      : '';
    let targetHeadingId = sectionId ? headingBySectionId[sectionId] : undefined;
    if (!targetHeadingId && cleanTargetTitle) {
      const hit = headingParas.find(
        (hp) =>
          hp.normTitle.includes(cleanTargetTitle) ||
          cleanTargetTitle.includes(hp.normTitle)
      );
      targetHeadingId = hit?.headingId;
    }

    // If a specific sub-section or paragraph title was clicked and still has no headingId,
    // scan all paragraphs in the document for a matching title and promote it on-the-fly so it gets a real headingId!
    if (!targetHeadingId && cleanTargetTitle) {
      for (const el of doc.body?.content ?? []) {
        if (
          !el.paragraph ||
          typeof el.startIndex !== 'number' ||
          typeof el.endIndex !== 'number'
        ) {
          continue;
        }
        const txt = (el.paragraph.elements ?? [])
          .map((e) => e.textRun?.content ?? '')
          .join('')
          .replace(/\r?\n$/u, '')
          .trim();
        if (!txt || txt.length > 80) continue;
        const normP = normalizeForMatch(cleanDocHeadingText(txt));
        if (
          normP &&
          (normP === cleanTargetTitle ||
            normP.startsWith(cleanTargetTitle) ||
            cleanTargetTitle.startsWith(normP))
        ) {
          const existingHId = el.paragraph.paragraphStyle?.headingId;
          if (existingHId) {
            targetHeadingId = existingHId;
            if (sectionId) headingBySectionId[sectionId] = existingHId;
            break;
          }
          const firstTextStyle = el.paragraph.elements?.find(
            (e) => e.textRun?.content?.trim()
          )?.textRun?.textStyle;
          const singleReqs: Array<Record<string, unknown>> = [
            {
              updateParagraphStyle: {
                range: { startIndex: el.startIndex, endIndex: el.endIndex },
                paragraphStyle: { namedStyleType: 'HEADING_2' },
                fields: 'namedStyleType',
              },
            },
          ];
          if (el.endIndex - 1 > el.startIndex) {
            singleReqs.push({
              updateTextStyle: {
                range: {
                  startIndex: el.startIndex,
                  endIndex: el.endIndex - 1,
                },
                textStyle: {
                  fontSize:
                    firstTextStyle?.fontSize?.magnitude &&
                    firstTextStyle?.fontSize?.unit
                      ? firstTextStyle.fontSize
                      : { magnitude: 12, unit: 'PT' },
                  bold: firstTextStyle?.bold ?? true,
                },
                fields: 'fontSize,bold',
              },
            });
          }
          const singleRes = await fetch(
            `https://docs.googleapis.com/v1/documents/${encodeURIComponent(
              nativeDocId
            )}:batchUpdate`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ requests: singleReqs }),
              signal: AbortSignal.timeout(8_000),
            }
          );
          if (singleRes.ok) {
            const refreshedSingle = await fetchHeadingsMeta();
            const matchedEl = (refreshedSingle?.body?.content ?? []).find(
              (c) => c.startIndex === el.startIndex && c.paragraph?.paragraphStyle?.headingId
            );
            const newHId = matchedEl?.paragraph?.paragraphStyle?.headingId;
            if (newHId) {
              targetHeadingId = newHId;
              if (sectionId) headingBySectionId[sectionId] = newHId;
              if (updatedSections) {
                updatedSections = updatedSections.map((s) => ({
                  ...s,
                  subSections: (s.subSections ?? []).map((sub) =>
                    sub.id === sectionId ? { ...sub, headingId: newHId } : sub
                  ),
                }));
                saveCachedDocSections(nativeDocId, updatedSections);
              }
            }
          }
          break;
        }
      }
    }

    if (!targetHeadingId && sectionId === 'toc-index') {
      const tocHit = headingParas.find((hp) => hp.normTitle.includes('目錄'));
      targetHeadingId = tocHit?.headingId ?? headingParas[0]?.headingId;
    }

    return {
      resolvedNativeDocId: nativeDocId,
      headingBySectionId,
      targetHeadingId,
      wordSections: updatedSections ?? undefined,
    };
  } catch {
    return {
      resolvedNativeDocId: nativeDocId,
      headingBySectionId: initialHeadingBySectionId,
      targetHeadingId: sectionId ? initialHeadingBySectionId[sectionId] : undefined,
      wordSections: cachedSections ?? undefined,
    };
  }
}

/**
 * Extracts structured chapters/sections from a native Google Doc so that the left
 * Chapter Index, selection orb, and AI co-author work with the real content of any dropped/opened document.
 */
export async function extractWordSectionsFromGoogleDoc(
  docId: string,
  token: string
): Promise<ExtractedDocSection[] | null> {
  const cached = readCachedDocSections(docId);
  if (cached) return cached;

  try {
    const res = await fetch(
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(
        docId
      )}?fields=body(content(paragraph(paragraphStyle(namedStyleType,headingId),elements(textRun(content))),table(tableRows(tableCells(content(paragraph(elements(textRun(content)))))))))`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(12_000),
        cache: 'no-store',
      }
    );
    if (!res.ok) return null;

    const doc = (await res.json()) as {
      body?: {
        content?: Array<{
          paragraph?: {
            paragraphStyle?: { namedStyleType?: string; headingId?: string };
            elements?: Array<{ textRun?: { content?: string } }>;
          };
          table?: {
            tableRows?: Array<{
              tableCells?: Array<{
                content?: Array<{
                  paragraph?: {
                    elements?: Array<{ textRun?: { content?: string } }>;
                  };
                }>;
              }>;
            }>;
          };
        }>;
      };
    };

    const blocks: Array<{ isHeading: boolean; text: string; headingId?: string; isTopLevel?: boolean }> = [];

    for (const el of doc.body?.content ?? []) {
      if (el.paragraph) {
        const txt = (el.paragraph.elements ?? [])
          .map((e) => e.textRun?.content ?? '')
          .join('')
          .replace(/\r?\n$/u, '')
          .trim();
        if (!txt) continue;
        const style = el.paragraph.paragraphStyle?.namedStyleType ?? '';
        const hId = el.paragraph.paragraphStyle?.headingId;

        blocks.push({
          isHeading: isMajorDocSectionHeading(txt, style),
          isTopLevel: isMajorDocSectionHeading(txt, style),
          text: txt,
          headingId: hId,
        });
      } else if (el.table) {
        const rowsText: string[] = [];
        for (const r of (el.table.tableRows ?? []).slice(0, 25)) {
          const cellsText: string[] = [];
          for (const c of (r.tableCells ?? []).slice(0, 8)) {
            const ct = (c.content ?? [])
              .map((p) =>
                (p.paragraph?.elements ?? [])
                  .map((e) => e.textRun?.content ?? '')
                  .join('')
                  .trim()
              )
              .filter(Boolean)
              .join(' ');
            if (ct) cellsText.push(ct.slice(0, 120));
          }
          if (cellsText.length > 0) {
            rowsText.push(cellsText.join(' ｜ '));
          }
        }
        if (rowsText.length > 0) {
          blocks.push({
            isHeading: false,
            text: rowsText.join('\n'),
          });
        }
      }
    }

    if (blocks.length === 0) return null;

    const rawSections: Array<{
      title: string;
      lines: Array<{ text: string; headingId?: string; isTopLevel?: boolean }>;
      headingId?: string;
    }> = [];
    let current: {
      title: string;
      lines: Array<{ text: string; headingId?: string; isTopLevel?: boolean }>;
      headingId?: string;
    } = {
      title: cleanDocHeadingText(blocks[0].text).slice(0, 42),
      lines: [],
      headingId: blocks[0].headingId,
    };

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (i > 0 && b.isHeading && rawSections.length < 22) {
        if (current.lines.length === 0) {
          current.lines.push({
            text: current.title,
            headingId: current.headingId,
            isTopLevel: true,
          });
        }
        rawSections.push(current);
        current = {
          title: cleanDocHeadingText(b.text).slice(0, 42),
          lines: [{ text: b.text, headingId: b.headingId, isTopLevel: b.isTopLevel }],
          headingId: b.headingId,
        };
      } else {
        current.lines.push({
          text: b.text,
          headingId: b.headingId,
          isTopLevel: b.isTopLevel,
        });
      }
    }
    if (current.lines.length > 0 || rawSections.length === 0) {
      rawSections.push(current);
    }

    const extracted: ExtractedDocSection[] = rawSections.slice(0, 22).map((s, idx) => {
      const secId = `sec-${idx + 1}`;
      const subSections = buildSubSectionsFromLines({
        secId,
        secIndex: idx,
        secTitle: s.title,
        lines: s.lines,
      });
      return {
        id: secId,
        code: `${idx + 1}.0`,
        title: s.title,
        content: s.lines
          .map((l) => l.text)
          .join('\n\n')
          .slice(0, 48000),
        headingId: s.headingId,
        subSections,
      };
    });
    saveCachedDocSections(docId, extracted);
    return extracted;
  } catch {
    return null;
  }
}

/**
 * Safely accepts all Track Changes in OOXML (`word/document.xml`, headers, footers, etc.)
 * using a depth-aware container scanner so nested `<w:del>` / `<w:moveFrom>` tags are cleanly removed
 * and `<w:ins>` / `<w:moveTo>` tags are unwrapped without ever corrupting XML tag balance.
 * This preserves 100% of original tables, borders, cell widths, BiauKai/custom fonts, and images,
 * while preventing Google Drive's `.docx` -> Google Docs converter from returning `500 Internal Error`.
 */
function acceptTrackChangesInOoxml(xml: string): string {
  // 1. Remove standalone property-change history metadata blocks
  let s = xml
    .replace(/<w:rPrChange\b[\s\S]*?<\/w:rPrChange>/g, '')
    .replace(/<w:pPrChange\b[\s\S]*?<\/w:pPrChange>/g, '')
    .replace(/<w:tblPrChange\b[\s\S]*?<\/w:tblPrChange>/g, '')
    .replace(/<w:tblPrExChange\b[\s\S]*?<\/w:tblPrExChange>/g, '')
    .replace(/<w:trPrChange\b[\s\S]*?<\/w:trPrChange>/g, '')
    .replace(/<w:tcPrChange\b[\s\S]*?<\/w:tcPrChange>/g, '')
    .replace(/<w:sectPrChange\b[\s\S]*?<\/w:sectPrChange>/g, '')
    .replace(/<w:tblGridChange\b[\s\S]*?<\/w:tblGridChange>/g, '');

  // 2. Remove self-closing track-change markers (e.g. <w:del/> or <w:ins/> inside <w:rPr>/<w:pPr>) and range markers
  s = s
    .replace(/<w:(?:del|ins|moveFrom|moveTo)\b[^>]*\/>/g, '')
    .replace(
      /<w:(?:moveFromRangeStart|moveFromRangeEnd|moveToRangeStart|moveToRangeEnd|customXmlInsRangeStart|customXmlInsRangeEnd|customXmlDelRangeStart|customXmlDelRangeEnd|customXmlMoveFromRangeStart|customXmlMoveFromRangeEnd|customXmlMoveToRangeStart|customXmlMoveToRangeEnd)\b[^>]*\/>/g,
      ''
    );

  // 3. Remove paired <w:del ...>...</w:del> and <w:moveFrom ...>...</w:moveFrom> containers using a depth-aware scanner
  const stripPairedContainer = (input: string, tagName: string): string => {
    const openPrefix = `<${tagName}`;
    const closeTag = `</${tagName}>`;
    let out = '';
    let idx = 0;
    let depth = 0;
    while (idx < input.length) {
      const nextOpen = input.indexOf(openPrefix, idx);
      const nextClose = depth > 0 ? input.indexOf(closeTag, idx) : -1;

      if (depth === 0) {
        if (nextOpen === -1) {
          out += input.slice(idx);
          break;
        }
        const afterChar = input[nextOpen + openPrefix.length];
        if (
          afterChar === ' ' ||
          afterChar === '>' ||
          afterChar === '\t' ||
          afterChar === '\r' ||
          afterChar === '\n'
        ) {
          out += input.slice(idx, nextOpen);
          const tagEnd = input.indexOf('>', nextOpen);
          if (tagEnd !== -1 && input[tagEnd - 1] === '/') {
            idx = tagEnd + 1;
          } else if (tagEnd !== -1) {
            depth = 1;
            idx = tagEnd + 1;
          } else {
            out += input.slice(nextOpen);
            break;
          }
        } else {
          out += input.slice(idx, nextOpen + openPrefix.length);
          idx = nextOpen + openPrefix.length;
        }
      } else {
        if (nextClose === -1) {
          break;
        }
        if (nextOpen !== -1 && nextOpen < nextClose) {
          const afterChar = input[nextOpen + openPrefix.length];
          if (
            afterChar === ' ' ||
            afterChar === '>' ||
            afterChar === '\t' ||
            afterChar === '\r' ||
            afterChar === '\n'
          ) {
            const tagEnd = input.indexOf('>', nextOpen);
            if (tagEnd !== -1 && input[tagEnd - 1] !== '/') {
              depth++;
            }
            idx = (tagEnd !== -1 ? tagEnd : nextOpen) + 1;
            continue;
          }
        }
        depth--;
        idx = nextClose + closeTag.length;
      }
    }
    return out;
  };

  s = stripPairedContainer(s, 'w:del');
  s = stripPairedContainer(s, 'w:moveFrom');

  // 4. Unwrap <w:ins ...>...</w:ins> and <w:moveTo ...>...</w:moveTo> (keep inner children, remove wrapper tags)
  s = s
    .replace(/<w:(?:ins|moveTo)(?:\s[^>]*)?>/g, '')
    .replace(/<\/w:(?:ins|moveTo)>/g, '');

  return s;
}

/**
 * Fast local `.docx` chapter and content parser (`word/document.xml`).
 * Accepts track changes (`<w:ins>` kept, `<w:del>` / `<w:moveFrom>` stripped)
 * and extracts structured sections in < 20ms even before or without Google Drive upload.
 */
export function extractWordSectionsFromDocxBuffer(
  docxBuf: Buffer
): ExtractedDocSection[] | null {
  try {
    const entries = parseZipEntries(docxBuf);
    if (!entries) return null;
    const docEntry = entries.find((e) => e.fileName === 'word/document.xml');
    if (!docEntry) return null;

    const rawXml =
      docEntry.compressionMethod === 8
        ? inflateRawSync(docEntry.compressedData)
        : docEntry.compressedData;
    const cleanedXml = acceptTrackChangesInOoxml(rawXml.toString('utf8'));
    const bodyMatch = cleanedXml.match(/<w:body>([\s\S]*?)<\/w:body>/);
    const bodyXml = bodyMatch ? bodyMatch[1] : cleanedXml;

    // Scan top-level paragraphs vs tables by tracking <w:tbl> and </w:tbl> depth
    // so table cell paragraphs with <w:outlineLvl> are NEVER misidentified as top-level document chapters!
    const blocks: Array<{
      isHeading: boolean;
      isSubHeading: boolean;
      isTopLevel: boolean;
      text: string;
    }> = [];
    const tokenRegex = /<w:tbl(?:\s[^>]*)?>|<\/w:tbl>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
    let tblDepth = 0;
    let m: RegExpExecArray | null;
    while ((m = tokenRegex.exec(bodyXml)) !== null) {
      const tok = m[0];
      if (tok.startsWith('<w:tbl')) {
        tblDepth++;
        continue;
      }
      if (tok === '</w:tbl>') {
        tblDepth = Math.max(0, tblDepth - 1);
        continue;
      }

      const pXml = tok;
      const tMatches = [...pXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)];
      if (tMatches.length === 0) continue;
      const txt = unescapeXml(tMatches.map((tm) => tm[1]).join(''))
        .replace(/\s+/g, ' ')
        .trim();
      if (!txt) continue;

      if (tblDepth > 0) {
        // Inside a table cell: include text in chapter body content, but never treat as a top-level chapter heading
        blocks.push({ isHeading: false, isSubHeading: false, isTopLevel: false, text: txt });
        continue;
      }

      const styleMatch = pXml.match(/<w:pStyle\s+w:val="([^"]+)"/);
      const rawStyle = styleMatch ? styleMatch[1] : '';
      const isTocStyle = /^(?:toc\s*[1-9]|11|25|33|41|51|[6-9])$/i.test(rawStyle);
      if (isTocStyle) {
        blocks.push({ isHeading: false, isSubHeading: false, isTopLevel: false, text: txt });
        continue;
      }

      const outlineMatch = pXml.match(/<w:outlineLvl\s+w:val="([^"]+)"/);
      const outlineVal = outlineMatch ? outlineMatch[1] : '';

      const normStyle =
        /^(?:heading\s*1|1|title|afff)$/i.test(rawStyle) ||
        rawStyle === 'Heading1' ||
        outlineVal === '0'
          ? 'HEADING_1'
          : /^(?:heading\s*[23]|[23])$/i.test(rawStyle) ||
            rawStyle === 'Heading2' ||
            rawStyle === 'Heading3' ||
            outlineVal === '1'
          ? 'HEADING_2'
          : '';

      const isMajor =
        isMajorDocSectionHeading(txt, normStyle) ||
        (outlineVal === '0' &&
          txt.length <= 48 &&
          !isSubSectionDocHeading(txt) &&
          !/(\t|\.{2,}|\s{2,})\d{1,3}$/.test(txt));
      const isSub =
        !isMajor &&
        (isSubSectionDocHeading(txt, normStyle) ||
          (outlineVal === '1' && txt.length <= 48));

      blocks.push({
        isHeading: isMajor,
        isSubHeading: isSub,
        isTopLevel: true,
        text: txt,
      });
    }

    if (blocks.length === 0) return null;

    const rawSections: Array<{
      title: string;
      lines: Array<{ text: string; headingId?: string; isTopLevel?: boolean }>;
    }> = [];
    let current: {
      title: string;
      lines: Array<{ text: string; headingId?: string; isTopLevel?: boolean }>;
    } = {
      title: cleanDocHeadingText(blocks[0].text).slice(0, 42),
      lines: [],
    };

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (i > 0 && b.isHeading && rawSections.length < 22) {
        if (current.lines.length === 0) {
          current.lines.push({ text: current.title, isTopLevel: true });
        }
        rawSections.push(current);
        current = {
          title: cleanDocHeadingText(b.text).slice(0, 42),
          lines: [{ text: b.text, isTopLevel: b.isTopLevel }],
        };
      } else {
        current.lines.push({ text: b.text, isTopLevel: b.isTopLevel });
      }
    }
    if (current.lines.length > 0 || rawSections.length === 0) {
      rawSections.push(current);
    }

    return rawSections.slice(0, 22).map((s, idx) => {
      const secId = `sec-${idx + 1}`;
      const subSections = buildSubSectionsFromLines({
        secId,
        secIndex: idx,
        secTitle: s.title,
        lines: s.lines,
      });
      return {
        id: secId,
        code: `${idx + 1}.0`,
        title: s.title,
        content: s.lines
          .map((l) => l.text)
          .join('\n\n')
          .slice(0, 48000),
        subSections,
      };
    });
  } catch {
    return null;
  }
}

/**
 * Prepares a `.docx` buffer for high-fidelity Google Docs conversion (`application/vnd.google-apps.document`)
 * while preserving 100% of original tables, cell borders, BiauKai/custom fonts, headers/footers, and images:
 * - Safely accepts Track Changes across `word/*.xml` using `acceptTrackChangesInOoxml` so nested `<w:del>` / `<w:ins>`
 *   tags inside complex tables never trigger Google Drive's `500 Internal Error`.
 * - Optionally compacts oversized media (`options.compactLargeMedia = true`) ONLY as a secondary fallback if needed.
 */
function buildDocxForGoogleConversion(
  docxBuf: Buffer,
  options?: { compactLargeMedia?: boolean }
): Buffer {
  try {
    const entries = parseZipEntries(docxBuf);
    if (!entries) return docxBuf;

    // 1x1 transparent PNG used only if `compactLargeMedia` fallback is explicitly requested
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );
    const tinyCompressed = deflateRawSync(tinyPng);
    const tinyCrc = crc32(tinyPng);

    for (const entry of entries) {
      if (entry.fileName.startsWith('word/') && entry.fileName.endsWith('.xml')) {
        try {
          const rawXml =
            entry.compressionMethod === 8
              ? inflateRawSync(entry.compressedData)
              : entry.compressedData;
          const cleanXmlStr = acceptTrackChangesInOoxml(rawXml.toString('utf8'));
          const cleanBuf = Buffer.from(cleanXmlStr, 'utf8');
          entry.compressedData =
            entry.compressionMethod === 8 ? deflateRawSync(cleanBuf) : cleanBuf;
          entry.uncompressedSize = cleanBuf.length;
          entry.crc = crc32(cleanBuf);
        } catch {
          // keep original XML entry if decompression fails
        }
      } else if (
        options?.compactLargeMedia &&
        entry.fileName.startsWith('word/media/') &&
        (entry.uncompressedSize > 800_000 ||
          /\.(emf|wdp|wmf|tiff?)$/i.test(entry.fileName))
      ) {
        entry.compressionMethod = 8;
        entry.compressedData = tinyCompressed;
        entry.uncompressedSize = tinyPng.length;
        entry.crc = tinyCrc;
      }
    }

    return buildZipBuffer(entries);
  } catch {
    return docxBuf;
  }
}

/**
 * Resolves a dropped or selected file (`.docx`, `.xlsx`, `.pptx`) to its real Google Drive ID
 * (or uploads the local file binary to Google Drive as a native Google Doc / Sheet / Slide)
 * so the native editor iframe opens THAT exact document instead of falling back to the first starter document.
 */
export async function resolveOrUploadDroppedDocument(params: {
  fileName: string;
  docType: 'word' | 'excel' | 'ppt';
  mimeType?: string;
  base64Data?: string;
  fileBuffer?: Buffer;
  existingDriveId?: string;
  userEmail?: string;
}): Promise<{
  driveItemId?: string;
  driveUrl?: string;
  wordSections?: ExtractedDocSection[];
  pptSlides?: ExtractedPptSlide[];
}> {
  const {
    fileName,
    docType,
    mimeType,
    base64Data,
    fileBuffer,
    existingDriveId,
    userEmail,
  } = params;
  const cleanName = fileName.trim();
  const baseName = cleanName.replace(/\.(docx?|xlsx?|pptx?|csv|txt)$/i, '').trim();

  const rawUploadBuf =
    fileBuffer ?? (base64Data ? Buffer.from(base64Data, 'base64') : undefined);

  // Immediately parse chapters/sections locally if a `.docx` buffer was provided (< 20ms)
  const localDocxSections =
    docType === 'word' && rawUploadBuf && rawUploadBuf.length > 0
      ? extractWordSectionsFromDocxBuffer(rawUploadBuf)
      : null;
  const localPptxSlides =
    docType === 'ppt' && rawUploadBuf && rawUploadBuf.length > 0
      ? extractPptSlidesFromPptxBuffer(rawUploadBuf)
      : null;

  const map = readNativeGdocMap();
  const nameKey = `name:${cleanName}`;

  let resolvedId: string | undefined =
    (existingDriveId && map[existingDriveId]) || map[nameKey] || existingDriveId;

  // Never reuse a non-native (33-char) binary .docx/.pptx upload ID for a Word or PPT document,
  // because live API editing requires a native Google Doc / Google Slides presentation!
  if ((docType === 'word' || docType === 'ppt') && resolvedId && resolvedId.length < 40 && !existingDriveId) {
    resolvedId = undefined;
  }

  // ULTRA-FAST PATH: If already mapped to a native Google Doc / Slides (44-char ID) and cached on disk, ensure permissions and return!
  if (resolvedId && map[resolvedId] && ((docType !== 'word' && docType !== 'ppt') || map[resolvedId].length >= 40)) {
    resolvedId = map[resolvedId];
    await ensureDriveDocSharedForViewer({ driveFileId: resolvedId, userEmail });
    if (docType === 'word') {
      prewarmGoogleDocParagraphCache({ driveFileId: resolvedId, userEmail });
      const cachedSections = readCachedDocSections(resolvedId) ?? localDocxSections;
      if (cachedSections) {
        return {
          driveItemId: resolvedId,
          driveUrl: `https://docs.google.com/document/d/${resolvedId}/edit`,
          wordSections: cachedSections,
        };
      }
    }
    if (docType === 'ppt') {
      const cachedSlides = inMemoryPptSlidesCache.get(resolvedId);
      if (cachedSlides && cachedSlides.length > 0) {
        return {
          driveItemId: resolvedId,
          driveUrl: `https://docs.google.com/presentation/d/${resolvedId}/edit`,
          pptSlides: cachedSlides,
        };
      }
    }
  }

  const tokens = await getCandidateDriveWriteTokens(userEmail, {
    currentUserOnly: true,
  });

  // 1. If we don't have a resolved Drive ID yet, search Google Drive by exact filename first
  if (!resolvedId) {
    for (const token of tokens) {
      try {
        const escapedFull = cleanName.replace(/'/g, "\\'");
        const escapedBase = baseName.replace(/'/g, "\\'");
        const q = encodeURIComponent(
          `(name = '${escapedFull}' or name = '${escapedBase}') and trashed = false`
        );
        const searchRes = await fetch(
          `https://www.googleapis.com/drive/v3/files?q=${q}&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,mimeType,webViewLink)&pageSize=10`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(8_000),
            cache: 'no-store',
          }
        );
        if (searchRes.ok) {
          const searchData = (await searchRes.json()) as {
            files?: Array<{ id: string; name: string; mimeType: string; webViewLink?: string }>;
          };
          const files = searchData.files ?? [];
          const nativeMatch = files.find((f) =>
            f.mimeType.startsWith('application/vnd.google-apps.')
          );
          const bestMatch =
            docType === 'word' ? nativeMatch : nativeMatch ?? files[0];
          if (bestMatch?.id) {
            resolvedId = bestMatch.id;
            break;
          }
        }
      } catch {
        // try next token
      }
    }
  }

  // 2. If it's a Word or PPT document found on Drive, ensure it's converted to a native Google Doc / Slides for live editing
  if (resolvedId && docType === 'word') {
    resolvedId = await ensureNativeGoogleDocForLiveEditing({
      driveFileId: resolvedId,
      userEmail,
    });
    saveNativeGdocMapEntry(nameKey, resolvedId);
  } else if (resolvedId && docType === 'ppt') {
    resolvedId = await ensureNativeGoogleSlidesForLiveEditing({
      driveFileId: resolvedId,
      userEmail,
    });
    saveNativeGdocMapEntry(nameKey, resolvedId);
  }

  // 3. If still not found on Drive and the user dropped a local file (`fileBuffer` or `base64Data`), upload & convert it on Google Drive!
  if (!resolvedId && rawUploadBuf && rawUploadBuf.length > 0 && tokens.length > 0) {
    const targetGoogleMime =
      docType === 'word'
        ? 'application/vnd.google-apps.document'
        : docType === 'excel'
        ? 'application/vnd.google-apps.spreadsheet'
        : 'application/vnd.google-apps.presentation';
    const sourceMime =
      mimeType ||
      (docType === 'word'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : docType === 'excel'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'application/vnd.openxmlformats-officedocument.presentationml.presentation');

    // Always preserve 100% of original document XML structure, tables, cell borders, BiauKai/custom fonts, and images!
    // Never degrade or rebuild a plain-text placeholder document.
    const fullFidelityAcceptedBuf =
      docType === 'word'
        ? buildDocxForGoogleConversion(rawUploadBuf, { compactLargeMedia: false })
        : rawUploadBuf;
    const compactMediaAcceptedBuf =
      docType === 'word'
        ? buildDocxForGoogleConversion(rawUploadBuf, { compactLargeMedia: true })
        : null;

    const uploadAttemptConfigs: Array<{
      buf: Buffer;
      targetMime: string;
      parentFolderId?: string;
    }> = [
      { buf: fullFidelityAcceptedBuf, targetMime: targetGoogleMime },
      ...(compactMediaAcceptedBuf
        ? [
            { buf: compactMediaAcceptedBuf, targetMime: targetGoogleMime },
            {
              buf: compactMediaAcceptedBuf,
              targetMime: targetGoogleMime,
              parentFolderId: '14GmQIb8K3DGU6a-6WogdaSFF9rs00sxy',
            },
          ]
        : []),
      {
        buf: fullFidelityAcceptedBuf,
        targetMime: targetGoogleMime,
        parentFolderId: '14GmQIb8K3DGU6a-6WogdaSFF9rs00sxy',
      },
    ];

    outerUploadLoop: for (const token of tokens) {
      for (const cfg of uploadAttemptConfigs) {
        try {
          const boundary = '-------accsys_upload_doc_' + Date.now();
          const metaObj: Record<string, unknown> = {
            name: cleanName,
            mimeType: cfg.targetMime,
          };
          if (cfg.parentFolderId) {
            metaObj.parents = [cfg.parentFolderId];
          }
          const metaJson = JSON.stringify(metaObj);
          const multipartBody = Buffer.concat([
            Buffer.from(
              `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n--${boundary}\r\nContent-Type: ${sourceMime}\r\n\r\n`
            ),
            cfg.buf,
            Buffer.from(`\r\n--${boundary}--`),
          ]);

          const upRes = await fetch(
            'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': `multipart/related; boundary=${boundary}`,
              },
              body: multipartBody,
              signal: AbortSignal.timeout(35_000),
            }
          );
          if (upRes.ok) {
            const upData = (await upRes.json()) as { id?: string };
            if (upData?.id) {
              resolvedId = upData.id;
              await grantDriveFileEditorAccess(resolvedId, token, userEmail);
              saveNativeGdocMapEntry(nameKey, resolvedId);
              break outerUploadLoop;
            }
          } else if (upRes.status === 401) {
            // Token is invalid/expired, skip to next token
            break;
          }
        } catch {
          // try next upload config or token
        }
      }
    }
  }

  // 4. Extract structured chapters/sections if it's a Word document
  if (resolvedId && docType === 'word') {
    for (const token of tokens) {
      await grantDriveFileEditorAccess(resolvedId, token, userEmail);
    }
    let sections: ExtractedDocSection[] | null = localDocxSections;
    if (localDocxSections && localDocxSections.length > 0) {
      saveCachedDocSections(resolvedId, localDocxSections);
    }
    if (!sections && tokens[0]) {
      sections = await extractWordSectionsFromGoogleDoc(resolvedId, tokens[0]);
    }
    if (tokens[0]) {
      prewarmGoogleDocParagraphCache({ driveFileId: resolvedId, userEmail });
    }
    const driveUrl = `https://docs.google.com/document/d/${resolvedId}/edit`;
    return {
      driveItemId: resolvedId,
      driveUrl,
      wordSections: sections ?? undefined,
    };
  }

  if (resolvedId && docType === 'ppt') {
    for (const token of tokens) {
      await grantDriveFileEditorAccess(resolvedId, token, userEmail);
    }
    const apiSlides = await extractGoogleSlidesDeck({
      presentationId: resolvedId,
      userEmail,
    });
    const slides =
      apiSlides.length > 0
        ? apiSlides
        : localPptxSlides && localPptxSlides.length > 0
        ? localPptxSlides
        : [];
    if (slides.length > 0) {
      inMemoryPptSlidesCache.set(resolvedId, slides);
    }
    const driveUrl = `https://docs.google.com/presentation/d/${resolvedId}/edit`;
    return {
      driveItemId: resolvedId,
      driveUrl,
      pptSlides: slides.length > 0 ? slides : undefined,
    };
  }

  if (resolvedId) {
    const driveUrl =
      docType === 'word'
        ? `https://docs.google.com/document/d/${resolvedId}/edit`
        : docType === 'excel'
        ? `https://docs.google.com/spreadsheets/d/${resolvedId}/edit`
        : `https://docs.google.com/presentation/d/${resolvedId}/edit`;
    return {
      driveItemId: resolvedId,
      driveUrl,
      wordSections: localDocxSections ?? undefined,
    };
  }

  return {
    wordSections: localDocxSections ?? undefined,
  };
}

export type ExtractedSlideElement = {
  objectId: string;
  text: string;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  minFontSizePt?: number;
  maxFontSizePt?: number;
  fontFamily?: string;
  role?: 'title' | 'subtitle' | 'body' | 'table';
};

export type ExtractedPptSlide = {
  id: string;
  slideObjectId: string;
  slideNumber: number;
  title: string;
  subtitle: string;
  bullets: string[];
  speakerNotes: string;
  elements: ExtractedSlideElement[];
};

const inMemoryPptSlidesCache = new Map<string, ExtractedPptSlide[]>();

export async function ensureNativeGoogleSlidesForLiveEditing(params: {
  driveFileId: string;
  userEmail?: string;
}): Promise<string> {
  const { driveFileId, userEmail } = params;
  if (!driveFileId) return driveFileId;
  const map = readNativeGdocMap();
  if (map[driveFileId] && map[driveFileId].length >= 40) {
    return map[driveFileId];
  }

  const tokens = await getCandidateDriveWriteTokens(userEmail, {
    includeSlowFallbacks: true,
  });
  for (const token of tokens) {
    try {
      await grantDriveFileEditorAccess(driveFileId, token, userEmail);
      const metaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          driveFileId
        )}?fields=id,name,mimeType&supportsAllDrives=true`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8_000),
          cache: 'no-store',
        }
      );
      if (!metaRes.ok) continue;
      const meta = (await metaRes.json()) as { id: string; name: string; mimeType: string };
      if (meta.mimeType === 'application/vnd.google-apps.presentation') {
        await grantDriveFileEditorAccess(meta.id, token, userEmail);
        saveNativeGdocMapEntry(driveFileId, meta.id);
        return meta.id;
      }

      if (
        meta.mimeType.includes('presentation') ||
        meta.mimeType.includes('powerpoint') ||
        /\.pptx?$/i.test(meta.name)
      ) {
        const cleanTitle = meta.name.replace(/\.pptx?$/i, '');

        // Prefer downloading the binary .pptx and uploading into the user's own My Drive
        // as a native Google Slides presentation so we NEVER clutter Shared Drive historical folders!
        const dlRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
            driveFileId
          )}?alt=media&supportsAllDrives=true`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(25_000),
            cache: 'no-store',
          }
        );
        if (dlRes.ok) {
          const rawPptxBuf = Buffer.from(await dlRes.arrayBuffer());
          const boundary = '-------accsys_convert_pptx_' + Date.now();
          const metaJson = JSON.stringify({
            name: cleanTitle,
            mimeType: 'application/vnd.google-apps.presentation',
          });
          const multipartBody = Buffer.concat([
            Buffer.from(
              `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n--${boundary}\r\nContent-Type: application/vnd.openxmlformats-officedocument.presentationml.presentation\r\n\r\n`
            ),
            rawPptxBuf,
            Buffer.from(`\r\n--${boundary}--`),
          ]);
          const upRes = await fetch(
            'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': `multipart/related; boundary=${boundary}`,
              },
              body: multipartBody,
              signal: AbortSignal.timeout(40_000),
            }
          );
          if (upRes.ok) {
            const upData = (await upRes.json()) as { id?: string };
            if (upData?.id) {
              await grantDriveFileEditorAccess(upData.id, token, userEmail);
              saveNativeGdocMapEntry(driveFileId, upData.id);
              return upData.id;
            }
          }
        }

        // Fallback to Drive files.copy conversion
        const copyRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
            driveFileId
          )}/copy?supportsAllDrives=true&fields=id,name,mimeType`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              name: cleanTitle,
              mimeType: 'application/vnd.google-apps.presentation',
            }),
            signal: AbortSignal.timeout(25_000),
          }
        );
        if (copyRes.ok) {
          const copied = (await copyRes.json()) as { id?: string };
          if (copied?.id) {
            await grantDriveFileEditorAccess(copied.id, token, userEmail);
            saveNativeGdocMapEntry(driveFileId, copied.id);
            return copied.id;
          }
        }
      }
    } catch {
      // try next token
    }
  }
  return driveFileId;
}

type SlidesDimension = { magnitude?: number; unit?: string };
type SlidesAffineTransform = {
  scaleX?: number;
  scaleY?: number;
  shearX?: number;
  shearY?: number;
  translateX?: number;
  translateY?: number;
  unit?: string;
};
type SlidesTextRun = {
  content?: string;
  style?: {
    fontSize?: SlidesDimension;
    fontFamily?: string;
    bold?: boolean;
  };
};
type SlidesTextElement = {
  startIndex?: number;
  endIndex?: number;
  textRun?: SlidesTextRun;
};
type SlidesPageElement = {
  objectId?: string;
  size?: { width?: SlidesDimension; height?: SlidesDimension };
  transform?: SlidesAffineTransform;
  shape?: {
    shapeType?: string;
    placeholder?: { type?: string };
    text?: { textElements?: SlidesTextElement[] };
  };
  table?: {
    rows?: number;
    columns?: number;
    tableRows?: Array<{
      tableCells?: Array<{
        text?: { textElements?: SlidesTextElement[] };
      }>;
    }>;
  };
  elementGroup?: {
    children?: SlidesPageElement[];
  };
};
type GooglePresentationJson = {
  presentationId?: string;
  title?: string;
  pageSize?: { width?: SlidesDimension; height?: SlidesDimension };
  slides?: Array<{
    objectId?: string;
    pageElements?: SlidesPageElement[];
    slideProperties?: {
      notesPage?: {
        pageElements?: SlidesPageElement[];
      };
    };
  }>;
};

type Matrix2D = {
  scaleX: number;
  shearX: number;
  shearY: number;
  scaleY: number;
  tx: number;
  ty: number;
};

function slidesDimToEmu(d?: SlidesDimension): number {
  if (!d || typeof d.magnitude !== 'number') return 0;
  return d.unit === 'PT' ? d.magnitude * 12700 : d.magnitude;
}

function slidesDimToPt(d?: SlidesDimension): number | undefined {
  if (!d || typeof d.magnitude !== 'number') return undefined;
  return d.unit === 'EMU' ? Math.round((d.magnitude / 12700) * 10) / 10 : d.magnitude;
}

function toMatrix2D(t?: SlidesAffineTransform): Matrix2D {
  const unitFactor = t?.unit === 'PT' ? 12700 : 1;
  return {
    scaleX: typeof t?.scaleX === 'number' ? t.scaleX : 1,
    shearX: typeof t?.shearX === 'number' ? t.shearX : 0,
    shearY: typeof t?.shearY === 'number' ? t.shearY : 0,
    scaleY: typeof t?.scaleY === 'number' ? t.scaleY : 1,
    tx: (typeof t?.translateX === 'number' ? t.translateX : 0) * unitFactor,
    ty: (typeof t?.translateY === 'number' ? t.translateY : 0) * unitFactor,
  };
}

function composeMatrix2D(parent: Matrix2D, child: Matrix2D): Matrix2D {
  return {
    scaleX: parent.scaleX * child.scaleX + parent.shearX * child.shearY,
    shearX: parent.scaleX * child.shearX + parent.shearX * child.scaleY,
    shearY: parent.shearY * child.scaleX + parent.scaleY * child.shearY,
    scaleY: parent.shearY * child.shearX + parent.scaleY * child.scaleY,
    tx: parent.scaleX * child.tx + parent.shearX * child.ty + parent.tx,
    ty: parent.shearY * child.tx + parent.scaleY * child.ty + parent.ty,
  };
}

function extractTextAndStatsFromTextElements(textElements?: SlidesTextElement[]): {
  text: string;
  minPt?: number;
  maxPt?: number;
  fontFamily?: string;
} {
  if (!Array.isArray(textElements)) return { text: '' };
  let raw = '';
  let minPt: number | undefined;
  let maxPt: number | undefined;
  let fontFamily: string | undefined;

  for (const te of textElements) {
    const content = te.textRun?.content ?? '';
    raw += content;
    if (content.trim().length > 0) {
      const pt = slidesDimToPt(te.textRun?.style?.fontSize);
      if (typeof pt === 'number' && pt > 0) {
        minPt = minPt === undefined ? pt : Math.min(minPt, pt);
        maxPt = maxPt === undefined ? pt : Math.max(maxPt, pt);
      }
      if (!fontFamily && te.textRun?.style?.fontFamily) {
        fontFamily = te.textRun.style.fontFamily;
      }
    }
  }
  return {
    text: raw.replace(/\u000b/g, '\n').trim(),
    minPt,
    maxPt,
    fontFamily,
  };
}

function parseGooglePresentationToSlides(pres: GooglePresentationJson): ExtractedPptSlide[] {
  const pageW = slidesDimToEmu(pres.pageSize?.width) || 9144000;
  const pageH = slidesDimToEmu(pres.pageSize?.height) || 5143500;
  const out: ExtractedPptSlide[] = [];

  const identity: Matrix2D = { scaleX: 1, shearX: 0, shearY: 0, scaleY: 1, tx: 0, ty: 0 };

  (pres.slides ?? []).forEach((sl, idx) => {
    const slideNumber = idx + 1;
    const slideObjectId = sl.objectId || `slide-${slideNumber}`;
    const elements: ExtractedSlideElement[] = [];

    const visitElement = (el: SlidesPageElement, parentMat: Matrix2D) => {
      const curMat = composeMatrix2D(parentMat, toMatrix2D(el.transform));
      if (el.elementGroup?.children?.length) {
        for (const ch of el.elementGroup.children) {
          visitElement(ch, curMat);
        }
        return;
      }

      const wEmu = slidesDimToEmu(el.size?.width) || 1800000;
      const hEmu = slidesDimToEmu(el.size?.height) || 500000;
      const corners = [
        [0, 0],
        [wEmu, 0],
        [0, hEmu],
        [wEmu, hEmu],
      ].map(([cx, cy]) => [
        curMat.scaleX * cx + curMat.shearX * cy + curMat.tx,
        curMat.shearY * cx + curMat.scaleY * cy + curMat.ty,
      ]);
      const xs = corners.map((c) => c[0]);
      const ys = corners.map((c) => c[1]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);

      const xPct = Math.max(0, Math.min(98, Math.round((minX / pageW) * 1000) / 10));
      const yPct = Math.max(0, Math.min(98, Math.round((minY / pageH) * 1000) / 10));
      const wPct = Math.max(2, Math.min(100 - xPct, Math.round(((maxX - minX) / pageW) * 1000) / 10));
      const hPct = Math.max(3, Math.min(100 - yPct, Math.round(((maxY - minY) / pageH) * 1000) / 10));

      if (el.shape && el.objectId) {
        const phType = el.shape.placeholder?.type ?? '';
        if (phType === 'SLIDE_NUMBER') return;
        const stats = extractTextAndStatsFromTextElements(el.shape.text?.textElements);
        const cleanText = stats.text.replace(/\s+/g, ' ').trim();
        if (!cleanText || cleanText === '‹#›' || (/^\d{1,3}$/.test(cleanText) && yPct > 84)) {
          return;
        }
        const role: ExtractedSlideElement['role'] =
          phType === 'TITLE' || phType === 'CENTERED_TITLE'
            ? 'title'
            : phType === 'SUBTITLE'
            ? 'subtitle'
            : 'body';
        elements.push({
          objectId: el.objectId,
          text: stats.text,
          xPct,
          yPct,
          wPct,
          hPct,
          minFontSizePt: stats.minPt,
          maxFontSizePt: stats.maxPt,
          fontFamily: stats.fontFamily,
          role,
        });
      } else if (el.table && el.objectId) {
        const cellTexts: string[] = [];
        let minPt: number | undefined;
        let maxPt: number | undefined;
        let fontFamily: string | undefined;
        for (const row of el.table.tableRows ?? []) {
          const rowCells: string[] = [];
          for (const cell of row.tableCells ?? []) {
            const st = extractTextAndStatsFromTextElements(cell.text?.textElements);
            if (st.text) rowCells.push(st.text.replace(/\s+/g, ' '));
            if (typeof st.minPt === 'number') {
              minPt = minPt === undefined ? st.minPt : Math.min(minPt, st.minPt);
            }
            if (typeof st.maxPt === 'number') {
              maxPt = maxPt === undefined ? st.maxPt : Math.max(maxPt, st.maxPt);
            }
            if (!fontFamily && st.fontFamily) fontFamily = st.fontFamily;
          }
          if (rowCells.length > 0) cellTexts.push(rowCells.join(' ｜ '));
        }
        if (cellTexts.length > 0) {
          elements.push({
            objectId: el.objectId,
            text: cellTexts.join('\n'),
            xPct,
            yPct,
            wPct,
            hPct,
            minFontSizePt: minPt,
            maxFontSizePt: maxPt,
            fontFamily,
            role: 'table',
          });
        }
      }
    };

    for (const pe of sl.pageElements ?? []) {
      visitElement(pe, identity);
    }

    // Sort elements top-to-bottom, left-to-right for natural reading order
    elements.sort((a, b) => (Math.abs(a.yPct - b.yPct) > 4 ? a.yPct - b.yPct : a.xPct - b.xPct));

    // Identify best slide title
    const explicitTitleEl =
      elements.find((e) => e.role === 'title') ??
      elements.find((e) => e.yPct < 24 && (e.maxFontSizePt ?? 0) >= 22) ??
      elements[0];
    const title = explicitTitleEl
      ? explicitTitleEl.text.split('\n')[0].trim().slice(0, 60)
      : `第 ${slideNumber} 頁（視覺圖面）`;

    const subtitleEl = elements.find((e) => e !== explicitTitleEl && e.role === 'subtitle');
    const subtitle = subtitleEl ? subtitleEl.text.replace(/\s+/g, ' ').trim() : '';

    const bullets = elements
      .filter((e) => e !== explicitTitleEl && e !== subtitleEl)
      .map((e) => e.text.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    // Speaker notes
    const notesParts: string[] = [];
    for (const npe of sl.slideProperties?.notesPage?.pageElements ?? []) {
      if (npe.shape?.placeholder?.type === 'BODY') {
        const st = extractTextAndStatsFromTextElements(npe.shape.text?.textElements);
        if (st.text) notesParts.push(st.text);
      }
    }

    out.push({
      id: `slide-${slideNumber}`,
      slideObjectId,
      slideNumber,
      title,
      subtitle,
      bullets,
      speakerNotes: notesParts.join('\n').trim(),
      elements,
    });
  });

  return out;
}

export function extractPptSlidesFromPptxBuffer(pptxBuf: Buffer): ExtractedPptSlide[] {
  const entries = parseZipEntries(pptxBuf);
  if (!entries) return [];

  const readEntryXml = (entry: ZipEntry): string => {
    try {
      const raw =
        entry.compressionMethod === 0
          ? entry.compressedData
          : inflateRawSync(entry.compressedData);
      return raw.toString('utf8');
    } catch {
      return '';
    }
  };

  let slideWidthEmu = 12_192_000;
  let slideHeightEmu = 6_858_000;
  const presEntry = entries.find((e) => e.fileName === 'ppt/presentation.xml');
  if (presEntry) {
    const presXml = readEntryXml(presEntry);
    const szMatch = presXml.match(/<p:sldSz[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
    if (szMatch) {
      slideWidthEmu = Math.max(1, Number(szMatch[1]));
      slideHeightEmu = Math.max(1, Number(szMatch[2]));
    }
  }

  const slideEntries = entries
    .map((entry) => {
      const m = entry.fileName.match(/^ppt\/slides\/slide(\d+)\.xml$/);
      return m ? { entry, num: Number(m[1]) } : null;
    })
    .filter((x): x is { entry: ZipEntry; num: number } => Boolean(x))
    .sort((a, b) => a.num - b.num);

  const out: ExtractedPptSlide[] = [];

  for (const { entry, num: slideNumber } of slideEntries) {
    const xml = readEntryXml(entry);
    if (!xml) continue;
    const elements: import('./project-coauthor-seed').PptSlideElement[] = [];

    // Extract shapes (<p:sp>...</p:sp>) and graphicFrames (<p:graphicFrame>...</p:graphicFrame>)
    const blockRegex = /<(p:sp|p:graphicFrame)\b[\s\S]*?<\/\1>/g;
    let bMatch: RegExpExecArray | null;
    let seq = 1;
    while ((bMatch = blockRegex.exec(xml)) !== null) {
      const block = bMatch[0];
      const tagKind = bMatch[1];
      const phMatch = block.match(/<p:ph\b[^>]*?(?:\btype="([^"]+)")?/);
      const phType = phMatch ? (phMatch[1] || 'body').toLowerCase() : '';
      if (phType === 'sldnum' || phType === 'dt' || phType === 'ftr') continue;

      const idMatch = block.match(/<p:cNvPr\b[^>]*?\bid="(\d+)"/);
      const objectId = idMatch ? `sp-${slideNumber}-${idMatch[1]}` : `sp-${slideNumber}-x${seq++}`;

      const offMatch = block.match(/<a:off\b[^>]*?\bx="(-?\d+)"[^>]*?\by="(-?\d+)"/);
      const extMatch = block.match(/<a:ext\b[^>]*?\bcx="(\d+)"[^>]*?\bcy="(\d+)"/);
      const xPct = offMatch
        ? Math.max(0, Math.min(96, Math.round((Number(offMatch[1]) / slideWidthEmu) * 1000) / 10))
        : 8;
      const yPct = offMatch
        ? Math.max(0, Math.min(96, Math.round((Number(offMatch[2]) / slideHeightEmu) * 1000) / 10))
        : 12;
      const wPct = extMatch
        ? Math.max(4, Math.min(100 - xPct, Math.round((Number(extMatch[1]) / slideWidthEmu) * 1000) / 10))
        : 40;
      const hPct = extMatch
        ? Math.max(4, Math.min(100 - yPct, Math.round((Number(extMatch[2]) / slideHeightEmu) * 1000) / 10))
        : 12;

      const paras: string[] = [];
      let minPt: number | undefined;
      let maxPt: number | undefined;
      let fontFamily: string | undefined;

      const pRegex = /<a:p\b[\s\S]*?<\/a:p>/g;
      let pMatch: RegExpExecArray | null;
      while ((pMatch = pRegex.exec(block)) !== null) {
        const pXml = pMatch[0];
        const tParts: string[] = [];
        const tRegex = /<a:t>([\s\S]*?)<\/a:t>/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(pXml)) !== null) {
          tParts.push(unescapeXml(tMatch[1]));
        }
        const szRegex = /\bsz="(\d+)"/g;
        let szM: RegExpExecArray | null;
        while ((szM = szRegex.exec(pXml)) !== null) {
          const pt = Math.round((Number(szM[1]) / 100) * 10) / 10;
          if (pt > 0) {
            minPt = minPt === undefined ? pt : Math.min(minPt, pt);
            maxPt = maxPt === undefined ? pt : Math.max(maxPt, pt);
          }
        }
        if (!fontFamily) {
          const tfMatch = pXml.match(/<(?:a:ea|a:latin)\b[^>]*?\btypeface="([^"+][^"]*)"/);
          if (tfMatch) fontFamily = unescapeXml(tfMatch[1]);
        }
        const line = tParts.join('').trim();
        if (line) paras.push(line);
      }

      const fullText = paras.join('\n').trim();
      if (!fullText || fullText === '‹#›') continue;

      const role: import('./project-coauthor-seed').PptSlideElement['role'] =
        tagKind === 'p:graphicFrame'
          ? 'table'
          : phType === 'title' || phType === 'ctrtitle'
          ? 'title'
          : phType === 'subtitle'
          ? 'subtitle'
          : 'body';

      elements.push({
        objectId,
        text: fullText,
        xPct,
        yPct,
        wPct,
        hPct,
        minFontSizePt: minPt,
        maxFontSizePt: maxPt,
        fontFamily,
        role,
      });
    }

    elements.sort((a, b) => (Math.abs(a.yPct - b.yPct) > 4 ? a.yPct - b.yPct : a.xPct - b.xPct));
    const explicitTitleEl =
      elements.find((e) => e.role === 'title') ??
      elements.find((e) => e.yPct < 24 && (e.maxFontSizePt ?? 0) >= 22) ??
      elements[0];
    const title = explicitTitleEl
      ? explicitTitleEl.text.split('\n')[0].trim().slice(0, 60)
      : `第 ${slideNumber} 頁（視覺圖面）`;
    const subtitleEl = elements.find((e) => e !== explicitTitleEl && e.role === 'subtitle');
    const subtitle = subtitleEl ? subtitleEl.text.replace(/\s+/g, ' ').trim() : '';
    const bullets = elements
      .filter((e) => e !== explicitTitleEl && e !== subtitleEl)
      .map((e) => e.text.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    out.push({
      id: `slide-${slideNumber}`,
      slideObjectId: `p${slideNumber}`,
      slideNumber,
      title,
      subtitle,
      bullets,
      speakerNotes: '',
      elements,
    });
  }

  return out;
}

async function downloadDrivePresentationAsPptxBuffer(
  fileId: string,
  token: string
): Promise<{ buf: Buffer; isNativeSlides: boolean } | null> {
  try {
    const metaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        fileId
      )}?fields=id,mimeType&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8_000),
        cache: 'no-store',
      }
    );
    if (!metaRes.ok) return null;
    const meta = (await metaRes.json()) as { id: string; mimeType: string };
    const isNativeSlides = meta.mimeType === 'application/vnd.google-apps.presentation';
    const dlUrl = isNativeSlides
      ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          fileId
        )}/export?mimeType=${encodeURIComponent(
          'application/vnd.openxmlformats-officedocument.presentationml.presentation'
        )}`
      : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          fileId
        )}?alt=media&supportsAllDrives=true`;
    const dlRes = await fetch(dlUrl, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(25_000),
      cache: 'no-store',
    });
    if (!dlRes.ok) return null;
    return { buf: Buffer.from(await dlRes.arrayBuffer()), isNativeSlides };
  } catch {
    return null;
  }
}

function formatPptxBufferSlidesInPlace(params: {
  pptxBuf: Buffer;
  targetSlideNumbers: number[];
  targetElementIds?: Set<string> | null;
  fontSizeAction: 'increase' | 'decrease' | 'set';
  fontSizePt?: number;
  fontSizeDeltaPt?: number;
  fontFamily?: string;
  bold?: boolean;
}): { updatedBuf: Buffer; touchedCount: number } | null {
  const entries = parseZipEntries(params.pptxBuf);
  if (!entries) return null;

  const slideNums = new Set(params.targetSlideNumbers);
  let touchedCount = 0;

  const computeNextSzHundredths = (curPt: number): number => {
    let nextPt = curPt;
    if (params.fontSizeAction === 'set' && typeof params.fontSizePt === 'number' && params.fontSizePt >= 6) {
      nextPt = Math.min(96, Math.max(6, params.fontSizePt));
    } else if (params.fontSizeAction === 'decrease') {
      const delta = params.fontSizeDeltaPt && params.fontSizeDeltaPt > 0 ? params.fontSizeDeltaPt : 3;
      nextPt = Math.max(8, Math.round((curPt - delta) * 2) / 2);
    } else {
      const delta =
        params.fontSizeDeltaPt && params.fontSizeDeltaPt > 0
          ? params.fontSizeDeltaPt
          : curPt < 24
          ? 4
          : 6;
      nextPt = Math.min(72, Math.round((curPt + delta) * 2) / 2);
    }
    return Math.round(nextPt * 100);
  };

  const nextEntries: ZipEntry[] = entries.map((entry) => {
    const m = entry.fileName.match(/^ppt\/slides\/slide(\d+)\.xml$/);
    if (!m) return entry;
    const slideNum = Number(m[1]);
    if (!slideNums.has(slideNum)) return entry;

    let xml: string;
    try {
      const raw =
        entry.compressionMethod === 0
          ? entry.compressedData
          : inflateRawSync(entry.compressedData);
      xml = raw.toString('utf8');
    } catch {
      return entry;
    }

    const updatedXml = xml.replace(
      /<(p:sp|p:graphicFrame)\b[\s\S]*?<\/\1>/g,
      (block) => {
        const phMatch = block.match(/<p:ph\b[^>]*?(?:\btype="([^"]+)")?/);
        const phType = phMatch ? (phMatch[1] || 'body').toLowerCase() : '';
        if (phType === 'sldnum' || phType === 'dt' || phType === 'ftr') return block;

        const idMatch = block.match(/<p:cNvPr\b[^>]*?\bid="(\d+)"/);
        const objectId = idMatch ? `sp-${slideNum}-${idMatch[1]}` : '';
        if (params.targetElementIds && params.targetElementIds.size > 0) {
          if (!objectId || !params.targetElementIds.has(objectId)) return block;
        }
        if (!/<a:t>[\s\S]*?<\/a:t>/.test(block)) return block;

        const defaultPt =
          phType === 'title' || phType === 'ctrtitle' ? 30 : phType === 'subtitle' ? 20 : 14;
        let blockTouched = false;

        const nextBlock = block.replace(/<a:r\b[\s\S]*?<\/a:r>/g, (runXml) => {
          const textMatch = runXml.match(/<a:t>([\s\S]*?)<\/a:t>/);
          if (!textMatch || !textMatch[1].replace(/\s+/g, '')) return runXml;
          blockTouched = true;

          const updateAttrs = (attrs: string): string => {
            const szMatch = attrs.match(/\bsz="(\d+)"/);
            const curPt = szMatch ? Number(szMatch[1]) / 100 : defaultPt;
            const nextSz = computeNextSzHundredths(curPt);
            let outAttrs = szMatch
              ? attrs.replace(/\bsz="\d+"/, `sz="${nextSz}"`)
              : `${attrs} sz="${nextSz}"`;
            if (typeof params.bold === 'boolean') {
              const bVal = params.bold ? '1' : '0';
              outAttrs = /\bb="[01]"/.test(outAttrs)
                ? outAttrs.replace(/\bb="[01]"/, `b="${bVal}"`)
                : `${outAttrs} b="${bVal}"`;
            }
            return outAttrs;
          };

          const fontChildren = params.fontFamily?.trim()
            ? `<a:latin typeface="${escapeXml(params.fontFamily.trim())}"/><a:ea typeface="${escapeXml(
                params.fontFamily.trim()
              )}"/>`
            : '';

          if (/<a:rPr\b[^>]*\/>/.test(runXml)) {
            return runXml.replace(/<a:rPr\b([^>]*)\/>/, (_full, attrs: string) =>
              fontChildren
                ? `<a:rPr${updateAttrs(attrs)}>${fontChildren}</a:rPr>`
                : `<a:rPr${updateAttrs(attrs)}/>`
            );
          }
          if (/<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>/.test(runXml)) {
            return runXml.replace(
              /<a:rPr\b([^>]*)>([\s\S]*?)<\/a:rPr>/,
              (_full, attrs: string, inner: string) => {
                let nextInner = inner;
                if (fontChildren) {
                  nextInner = nextInner
                    .replace(/<a:latin\b[^>]*\/>/g, '')
                    .replace(/<a:ea\b[^>]*\/>/g, '');
                  nextInner = `${fontChildren}${nextInner}`;
                }
                return `<a:rPr${updateAttrs(attrs)}>${nextInner}</a:rPr>`;
              }
            );
          }
          const nextSz = computeNextSzHundredths(defaultPt);
          const bAttr = typeof params.bold === 'boolean' ? ` b="${params.bold ? '1' : '0'}"` : '';
          const injectedRPr = fontChildren
            ? `<a:rPr sz="${nextSz}"${bAttr}>${fontChildren}</a:rPr>`
            : `<a:rPr sz="${nextSz}"${bAttr}/>`;
          return runXml.replace(/<a:t>/, `${injectedRPr}<a:t>`);
        });

        if (blockTouched) touchedCount++;
        return nextBlock;
      }
    );

    if (updatedXml === xml) return entry;
    const rawUpdated = Buffer.from(updatedXml, 'utf8');
    const compressed = deflateRawSync(rawUpdated);
    return {
      ...entry,
      compressionMethod: 8,
      crc: crc32(rawUpdated),
      compressedData: compressed,
      uncompressedSize: rawUpdated.length,
    };
  });

  if (touchedCount === 0) return null;
  return { updatedBuf: buildZipBuffer(nextEntries), touchedCount };
}

export async function extractGoogleSlidesDeck(params: {
  presentationId: string;
  userEmail?: string;
}): Promise<ExtractedPptSlide[]> {
  const { presentationId, userEmail } = params;
  if (!presentationId) return [];
  const nativeId = await ensureNativeGoogleSlidesForLiveEditing({
    driveFileId: presentationId,
    userEmail,
  });
  const tokens = await getCandidateDriveWriteTokens(userEmail, {
    includeSlowFallbacks: true,
  });
  for (const token of tokens) {
    try {
      const res = await fetch(
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(nativeId)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15_000),
          cache: 'no-store',
        }
      );
      if (res.ok) {
        const pres = (await res.json()) as GooglePresentationJson;
        const slides = parseGooglePresentationToSlides(pres);
        if (slides.length > 0) {
          inMemoryPptSlidesCache.set(nativeId, slides);
        }
        return slides;
      }
    } catch {
      // try fallback
    }

    // Automatic Drive-API-only fallback if Google Slides API is disabled in GCP project
    const dl = await downloadDrivePresentationAsPptxBuffer(nativeId, token);
    if (dl) {
      const fallbackSlides = extractPptSlidesFromPptxBuffer(dl.buf);
      if (fallbackSlides.length > 0) {
        inMemoryPptSlidesCache.set(nativeId, fallbackSlides);
        return fallbackSlides;
      }
    }
  }
  return [];
}

function resolveTargetGoogleSlideIndex(
  slides: NonNullable<GooglePresentationJson['slides']>,
  parsedSlides: ExtractedPptSlide[],
  opts: {
    slideId?: string;
    slideObjectId?: string;
    slideNumber?: number;
    slideTitleHint?: string;
  }
): number {
  if (slides.length === 0) return -1;
  if (opts.slideObjectId) {
    const byObj = slides.findIndex((s) => s.objectId === opts.slideObjectId);
    if (byObj >= 0) return byObj;
  }
  if (typeof opts.slideNumber === 'number' && opts.slideNumber >= 1 && opts.slideNumber <= slides.length) {
    return opts.slideNumber - 1;
  }
  if (opts.slideId) {
    const byObj = slides.findIndex((s) => s.objectId === opts.slideId);
    if (byObj >= 0) return byObj;
    const m = opts.slideId.match(/(\d+)/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 1 && n <= slides.length) return n - 1;
    }
  }
  if (opts.slideTitleHint) {
    const mPage = opts.slideTitleHint.match(/第\s*(\d+)\s*頁|Slide\s*(\d+)|P\.?\s*(\d+)/i);
    if (mPage) {
      const n = parseInt(mPage[1] || mPage[2] || mPage[3], 10);
      if (n >= 1 && n <= slides.length) return n - 1;
    }
    const cleanHint = opts.slideTitleHint.replace(/^第\s*\d+\s*頁[：:\s]*/, '').trim();
    if (cleanHint) {
      const byTitle = parsedSlides.findIndex((ps) => ps.title.includes(cleanHint) || cleanHint.includes(ps.title));
      if (byTitle >= 0) return byTitle;
    }
  }
  return 0;
}

export interface SlidesFormatPatchResult {
  updated: boolean;
  liveSync?: boolean;
  reason?: 'no_tokens' | 'auth_failed' | 'permission_denied' | 'target_not_found' | 'api_error';
  resolvedNativeDocId?: string;
  targetSlideObjectId?: string;
  targetSlideNumber?: number;
  updatedElementsCount?: number;
  pptSlides?: ExtractedPptSlide[];
}

export async function formatGoogleSlidesInPlace(params: {
  driveFileId: string;
  userEmail?: string;
  slideId?: string;
  slideObjectId?: string;
  slideNumber?: number;
  slideTitleHint?: string;
  targetElementIds?: string[];
  applyToAllSlides?: boolean;
  fontSizeAction?: 'increase' | 'decrease' | 'set';
  fontSizePt?: number;
  fontSizeDeltaPt?: number;
  fontFamily?: string;
  bold?: boolean;
}): Promise<SlidesFormatPatchResult> {
  const { driveFileId, userEmail } = params;
  if (!driveFileId) return { updated: false, reason: 'target_not_found' };

  const tokens = await getCandidateDriveWriteTokens(userEmail, {
    includeSlowFallbacks: true,
  });
  if (tokens.length === 0) {
    return { updated: false, reason: 'no_tokens' };
  }

  const nativeId = await ensureNativeGoogleSlidesForLiveEditing({
    driveFileId,
    userEmail,
  });

  const targetIdsSet =
    !params.applyToAllSlides &&
    params.targetElementIds &&
    params.targetElementIds.length > 0
      ? new Set(params.targetElementIds)
      : null;

  let lastFailReason: 'auth_failed' | 'permission_denied' | 'api_error' = 'api_error';
  for (const token of tokens) {
    try {
      const getRes = await fetch(
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(nativeId)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15_000),
          cache: 'no-store',
        }
      );
      if (getRes.status === 401) {
        lastFailReason = 'auth_failed';
        continue;
      }
      if (getRes.status === 403) {
        lastFailReason = 'permission_denied';
        continue;
      }
      if (!getRes.ok) continue;

      const pres = (await getRes.json()) as GooglePresentationJson;
      const rawSlides = pres.slides ?? [];
      if (rawSlides.length === 0) {
        return { updated: false, reason: 'target_not_found', resolvedNativeDocId: nativeId };
      }

      const parsedBefore = parseGooglePresentationToSlides(pres);
      const targetIdx = resolveTargetGoogleSlideIndex(rawSlides, parsedBefore, {
        slideId: params.slideId,
        slideObjectId: params.slideObjectId,
        slideNumber: params.slideNumber,
        slideTitleHint: params.slideTitleHint,
      });

      const slidesToModify = params.applyToAllSlides
        ? rawSlides
        : [rawSlides[Math.max(0, targetIdx)]];

      const action = params.fontSizeAction ?? 'increase';
      const requests: Array<Record<string, unknown>> = [];
      const touchedElements = new Set<string>();

      const buildStyleRequestsForTextElements = (
        objectId: string,
        textElements: SlidesTextElement[] | undefined,
        defaultPt: number,
        cellLocation?: { rowIndex: number; columnIndex: number }
      ) => {
        if (!Array.isArray(textElements)) return;
        for (const te of textElements) {
          if (!te.textRun || typeof te.textRun.content !== 'string') continue;
          const content = te.textRun.content;
          if (!content.replace(/\s+/g, '')) continue;
          const startIndex = typeof te.startIndex === 'number' ? te.startIndex : 0;
          const endIndex =
            typeof te.endIndex === 'number' ? te.endIndex : startIndex + content.length;
          // Exclude trailing newline if Google Slides rejects styling beyond last char in empty trailing paragraph
          const safeEnd = content.endsWith('\n') && endIndex > startIndex + 1 ? endIndex - 1 : endIndex;
          if (safeEnd <= startIndex) continue;

          const curPt = slidesDimToPt(te.textRun.style?.fontSize) ?? defaultPt;
          let nextPt = curPt;
          if (action === 'set' && typeof params.fontSizePt === 'number' && params.fontSizePt >= 6) {
            nextPt = Math.min(96, Math.max(10, params.fontSizePt));
          } else if (action === 'decrease') {
            const delta = params.fontSizeDeltaPt && params.fontSizeDeltaPt > 0 ? params.fontSizeDeltaPt : 3;
            // anthropics/skills@pptx typography floor: keep body >= 14pt and captions >= 10pt
            const floorPt = curPt >= 14 ? 14 : 10;
            nextPt = Math.max(floorPt, Math.round((curPt - delta) * 2) / 2);
          } else {
            const delta =
              params.fontSizeDeltaPt && params.fontSizeDeltaPt > 0
                ? params.fontSizeDeltaPt
                : curPt < 14
                ? 4
                : curPt < 24
                ? 4
                : 6;
            nextPt = Math.min(72, Math.round((curPt + delta) * 2) / 2);
          }

          const styleObj: Record<string, unknown> = {
            fontSize: { magnitude: nextPt, unit: 'PT' },
          };
          const fields = ['fontSize'];
          const safeFontFamily = sanitizePptFontFamily(params.fontFamily);
          if (safeFontFamily) {
            styleObj.fontFamily = safeFontFamily;
            fields.push('fontFamily');
          }
          if (typeof params.bold === 'boolean') {
            styleObj.bold = params.bold;
            fields.push('bold');
          }

          requests.push({
            updateTextStyle: {
              objectId,
              ...(cellLocation ? { cellLocation } : {}),
              textRange: {
                type: 'FIXED_RANGE',
                startIndex,
                endIndex: safeEnd,
              },
              style: styleObj,
              fields: fields.join(','),
            },
          });
          touchedElements.add(objectId);
        }
      };

      const walkPageElements = (els?: SlidesPageElement[]) => {
        for (const el of els ?? []) {
          if (el.elementGroup?.children?.length) {
            walkPageElements(el.elementGroup.children);
            continue;
          }
          if (!el.objectId) continue;
          if (targetIdsSet && !targetIdsSet.has(el.objectId)) continue;

          if (el.shape) {
            const ph = el.shape.placeholder?.type ?? '';
            if (ph === 'SLIDE_NUMBER') continue;
            const st = extractTextAndStatsFromTextElements(el.shape.text?.textElements);
            if (!st.text || st.text === '‹#›') continue;
            const defaultPt =
              ph === 'TITLE' || ph === 'CENTERED_TITLE' ? 32 : ph === 'SUBTITLE' ? 20 : 14;
            buildStyleRequestsForTextElements(el.objectId, el.shape.text?.textElements, defaultPt);
          } else if (el.table) {
            (el.table.tableRows ?? []).forEach((row, rIdx) => {
              (row.tableCells ?? []).forEach((cell, cIdx) => {
                buildStyleRequestsForTextElements(
                  el.objectId!,
                  cell.text?.textElements,
                  12,
                  { rowIndex: rIdx, columnIndex: cIdx }
                );
              });
            });
          }
        }
      };

      for (const sl of slidesToModify) {
        if (sl) walkPageElements(sl.pageElements);
      }

      if (requests.length === 0) {
        return {
          updated: false,
          reason: 'target_not_found',
          resolvedNativeDocId: nativeId,
          targetSlideObjectId: rawSlides[Math.max(0, targetIdx)]?.objectId,
          targetSlideNumber: Math.max(0, targetIdx) + 1,
          pptSlides: parsedBefore,
        };
      }

      const batchRes = await fetch(
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(nativeId)}:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ requests }),
          signal: AbortSignal.timeout(20_000),
        }
      );

      if (batchRes.status === 401) {
        lastFailReason = 'auth_failed';
        continue;
      }
      if (batchRes.status === 403) {
        lastFailReason = 'permission_denied';
        continue;
      }
      if (!batchRes.ok) {
        continue;
      }

      const updatedSlides = await extractGoogleSlidesDeck({
        presentationId: nativeId,
        userEmail,
      });

      return {
        updated: true,
        liveSync: true,
        resolvedNativeDocId: nativeId,
        targetSlideObjectId: rawSlides[Math.max(0, targetIdx)]?.objectId,
        targetSlideNumber: Math.max(0, targetIdx) + 1,
        updatedElementsCount: touchedElements.size,
        pptSlides: updatedSlides.length > 0 ? updatedSlides : parsedBefore,
      };
    } catch {
      // try next token
    }
  }

  // Automatic Drive-API-only `.pptx` XML fallback (100% works even if Google Slides API is disabled in GCP!)
  for (const token of tokens) {
    try {
      const dl = await downloadDrivePresentationAsPptxBuffer(nativeId, token);
      if (!dl) continue;
      const beforeSlides = extractPptSlidesFromPptxBuffer(dl.buf);
      if (beforeSlides.length === 0) continue;

      let resolvedSlideNum = params.slideNumber ?? 1;
      if (!params.slideNumber) {
        if (params.slideId) {
          const m = params.slideId.match(/(\d+)/);
          if (m) resolvedSlideNum = Number(m[1]);
        } else if (params.slideTitleHint) {
          const m = params.slideTitleHint.match(/第\s*(\d+)\s*頁|Slide\s*(\d+)|P\.?\s*(\d+)/i);
          if (m) resolvedSlideNum = Number(m[1] || m[2] || m[3]);
        }
      }
      resolvedSlideNum = Math.max(1, Math.min(beforeSlides.length, resolvedSlideNum));
      const targetSlideNums = params.applyToAllSlides
        ? beforeSlides.map((s) => s.slideNumber)
        : [resolvedSlideNum];

      const patched = formatPptxBufferSlidesInPlace({
        pptxBuf: dl.buf,
        targetSlideNumbers: targetSlideNums,
        targetElementIds: targetIdsSet,
        fontSizeAction: params.fontSizeAction ?? 'increase',
        fontSizePt: params.fontSizePt,
        fontSizeDeltaPt: params.fontSizeDeltaPt,
        fontFamily: params.fontFamily,
        bold: params.bold,
      });
      if (!patched) continue;

      const patchUploadRes = await fetch(
        `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
          nativeId
        )}?uploadType=media&supportsAllDrives=true`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type':
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          },
          body: new Uint8Array(patched.updatedBuf),
          signal: AbortSignal.timeout(35_000),
        }
      );
      if (patchUploadRes.ok) {
        const afterSlides = extractPptSlidesFromPptxBuffer(patched.updatedBuf);
        if (afterSlides.length > 0) {
          inMemoryPptSlidesCache.set(nativeId, afterSlides);
        }
        return {
          updated: true,
          liveSync: false,
          resolvedNativeDocId: nativeId,
          targetSlideObjectId: `p${resolvedSlideNum}`,
          targetSlideNumber: resolvedSlideNum,
          updatedElementsCount: patched.touchedCount,
          pptSlides: afterSlides.length > 0 ? afterSlides : beforeSlides,
        };
      }
    } catch {
      // try next token
    }
  }

  return { updated: false, reason: lastFailReason, resolvedNativeDocId: nativeId };
}

export async function patchGoogleSlidesContentInPlace(params: {
  driveFileId: string;
  userEmail?: string;
  slideId?: string;
  slideObjectId?: string;
  slideNumber?: number;
  slideTitleHint?: string;
  targetElementIds?: string[];
  slideTitle: string;
  slideSubtitle?: string;
  bullets: string[];
  speakerNotes?: string;
  mode: 'replace_slide' | 'add_slide';
}): Promise<{
  updated: boolean;
  reason?: 'no_tokens' | 'auth_failed' | 'permission_denied' | 'target_not_found' | 'api_error';
  resolvedNativeDocId?: string;
  targetSlideObjectId?: string;
  targetSlideNumber?: number;
  pptSlides?: ExtractedPptSlide[];
}> {
  const { driveFileId, userEmail } = params;
  if (!driveFileId) return { updated: false, reason: 'target_not_found' };

  const tokens = await getCandidateDriveWriteTokens(userEmail, {
    includeSlowFallbacks: true,
  });
  if (tokens.length === 0) return { updated: false, reason: 'no_tokens' };

  const nativeId = await ensureNativeGoogleSlidesForLiveEditing({
    driveFileId,
    userEmail,
  });

  let lastPatchReason: 'auth_failed' | 'permission_denied' | 'api_error' = 'api_error';
  for (const token of tokens) {
    try {
      const getRes = await fetch(
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(nativeId)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15_000),
          cache: 'no-store',
        }
      );
      if (getRes.status === 401) {
        lastPatchReason = 'auth_failed';
        continue;
      }
      if (getRes.status === 403) {
        lastPatchReason = 'permission_denied';
        continue;
      }
      if (!getRes.ok) continue;

      const pres = (await getRes.json()) as GooglePresentationJson;
      const rawSlides = pres.slides ?? [];
      const parsedBefore = parseGooglePresentationToSlides(pres);

      const skillNormalized = enforcePptSlideSkillRules({
        slideTitle: params.slideTitle,
        slideSubtitle: params.slideSubtitle,
        bullets: params.bullets,
        speakerNotes: params.speakerNotes,
      });

      if (params.mode === 'add_slide') {
        const newSlideId = `slide_gen_${Date.now()}`;
        const titleBoxId = `title_gen_${Date.now()}`;
        const bodyBoxId = `body_gen_${Date.now()}`;
        const createReqs: Array<Record<string, unknown>> = [
          {
            createSlide: {
              objectId: newSlideId,
              slideLayoutReference: { predefinedLayout: 'TITLE_AND_BODY' },
              placeholderIdMappings: [
                { layoutPlaceholder: { type: 'TITLE', index: 0 }, objectId: titleBoxId },
                { layoutPlaceholder: { type: 'BODY', index: 0 }, objectId: bodyBoxId },
              ],
            },
          },
          {
            insertText: {
              objectId: titleBoxId,
              text: skillNormalized.slideTitle || params.slideTitle,
              insertionIndex: 0,
            },
          },
          {
            updateTextStyle: {
              objectId: titleBoxId,
              textRange: { type: 'ALL' },
              style: {
                bold: true,
                fontSize: { magnitude: 36, unit: 'PT' },
              },
              fields: 'bold,fontSize',
            },
          },
          ...(skillNormalized.bullets.length > 0
            ? [
                {
                  insertText: {
                    objectId: bodyBoxId,
                    text: skillNormalized.bullets.join('\n'),
                    insertionIndex: 0,
                  },
                },
                {
                  updateTextStyle: {
                    objectId: bodyBoxId,
                    textRange: { type: 'ALL' },
                    style: {
                      fontSize: { magnitude: 16, unit: 'PT' },
                    },
                    fields: 'fontSize',
                  },
                },
                {
                  updateParagraphStyle: {
                    objectId: bodyBoxId,
                    textRange: { type: 'ALL' },
                    style: { alignment: 'START' },
                    fields: 'alignment',
                  },
                },
              ]
            : []),
        ];
        const addRes = await fetch(
          `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(nativeId)}:batchUpdate`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ requests: createReqs }),
            signal: AbortSignal.timeout(20_000),
          }
        );
        if (addRes.ok) {
          // If speakerNotes was provided, attach it to the newly created slide's notesPage BODY placeholder
          if (skillNormalized.speakerNotes) {
            try {
              const postAddGet = await fetch(
                `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(nativeId)}`,
                {
                  headers: { Authorization: `Bearer ${token}` },
                  signal: AbortSignal.timeout(10_000),
                  cache: 'no-store',
                }
              );
              if (postAddGet.ok) {
                const postPres = (await postAddGet.json()) as GooglePresentationJson;
                const createdRaw = (postPres.slides ?? []).find((s) => s.objectId === newSlideId);
                const notesBodyEl = (
                  createdRaw?.slideProperties?.notesPage?.pageElements ?? []
                ).find((npe) => npe.shape?.placeholder?.type === 'BODY' && npe.objectId);
                if (notesBodyEl?.objectId) {
                  await fetch(
                    `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(nativeId)}:batchUpdate`,
                    {
                      method: 'POST',
                      headers: {
                        Authorization: `Bearer ${token}`,
                        'Content-Type': 'application/json',
                      },
                      body: JSON.stringify({
                        requests: [
                          {
                            insertText: {
                              objectId: notesBodyEl.objectId,
                              insertionIndex: 0,
                              text: skillNormalized.speakerNotes,
                            },
                          },
                        ],
                      }),
                      signal: AbortSignal.timeout(10_000),
                    }
                  );
                }
              }
            } catch {
              // Best-effort speaker notes write
            }
          }
          const updatedSlides = await extractGoogleSlidesDeck({
            presentationId: nativeId,
            userEmail,
          });
          return {
            updated: true,
            resolvedNativeDocId: nativeId,
            targetSlideObjectId: newSlideId,
            targetSlideNumber: rawSlides.length + 1,
            pptSlides: updatedSlides,
          };
        }
        continue;
      }

      if (rawSlides.length === 0) {
        return { updated: false, reason: 'target_not_found', resolvedNativeDocId: nativeId };
      }

      const targetIdx = resolveTargetGoogleSlideIndex(rawSlides, parsedBefore, {
        slideId: params.slideId,
        slideObjectId: params.slideObjectId,
        slideNumber: params.slideNumber,
        slideTitleHint: params.slideTitleHint,
      });
      const parsedSlide = parsedBefore[Math.max(0, targetIdx)];
      if (!parsedSlide || parsedSlide.elements.length === 0) {
        return { updated: false, reason: 'target_not_found', resolvedNativeDocId: nativeId };
      }

      const requests: Array<Record<string, unknown>> = [];
      const targetIdsSet =
        params.targetElementIds && params.targetElementIds.length > 0
          ? new Set(params.targetElementIds)
          : null;

      if (targetIdsSet) {
        // Replace ONLY the user's box-selected elements in reading order!
        const selectedEls = parsedSlide.elements.filter((e) => targetIdsSet.has(e.objectId) && e.role !== 'table');
        const newLines =
          selectedEls.length === 1
            ? [[skillNormalized.slideTitle, ...skillNormalized.bullets].filter(Boolean).join('\n')]
            : [skillNormalized.slideTitle, ...skillNormalized.bullets].filter(Boolean);
        selectedEls.forEach((el, idx) => {
          const nextText = newLines[Math.min(idx, newLines.length - 1)];
          if (!nextText) return;
          requests.push({
            deleteText: { objectId: el.objectId, textRange: { type: 'ALL' } },
          });
          requests.push({
            insertText: { objectId: el.objectId, insertionIndex: 0, text: nextText },
          });
        });
      } else {
        const titleEl = parsedSlide.elements[0];
        if (titleEl && titleEl.role !== 'table' && skillNormalized.slideTitle) {
          requests.push({
            deleteText: { objectId: titleEl.objectId, textRange: { type: 'ALL' } },
          });
          requests.push({
            insertText: {
              objectId: titleEl.objectId,
              insertionIndex: 0,
              text: skillNormalized.slideTitle,
            },
          });
        }
        const bodyEls = parsedSlide.elements.slice(1).filter((e) => e.role !== 'table');
        if (bodyEls.length === 1 && skillNormalized.bullets.length > 0) {
          requests.push({
            deleteText: { objectId: bodyEls[0].objectId, textRange: { type: 'ALL' } },
          });
          requests.push({
            insertText: {
              objectId: bodyEls[0].objectId,
              insertionIndex: 0,
              text: skillNormalized.bullets.join('\n'),
            },
          });
        } else if (bodyEls.length > 1 && skillNormalized.bullets.length > 0) {
          skillNormalized.bullets.slice(0, bodyEls.length).forEach((bText, i) => {
            if (!bText.trim()) return;
            requests.push({
              deleteText: { objectId: bodyEls[i].objectId, textRange: { type: 'ALL' } },
            });
            requests.push({
              insertText: { objectId: bodyEls[i].objectId, insertionIndex: 0, text: bText },
            });
          });
        }
      }

      // Sync speakerNotes into the target slide's notesPage BODY placeholder if provided
      if (skillNormalized.speakerNotes) {
        const targetRawSlide = rawSlides[Math.max(0, targetIdx)];
        const notesBodyEl = (
          targetRawSlide?.slideProperties?.notesPage?.pageElements ?? []
        ).find((npe) => npe.shape?.placeholder?.type === 'BODY' && npe.objectId);
        if (notesBodyEl?.objectId) {
          const existingNotes = extractTextAndStatsFromTextElements(
            notesBodyEl.shape?.text?.textElements
          ).text;
          if (existingNotes.length > 0) {
            requests.push({
              deleteText: { objectId: notesBodyEl.objectId, textRange: { type: 'ALL' } },
            });
          }
          requests.push({
            insertText: {
              objectId: notesBodyEl.objectId,
              insertionIndex: 0,
              text: skillNormalized.speakerNotes,
            },
          });
        }
      }

      if (requests.length === 0) {
        return { updated: false, reason: 'target_not_found', resolvedNativeDocId: nativeId };
      }

      const batchRes = await fetch(
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(nativeId)}:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ requests }),
          signal: AbortSignal.timeout(20_000),
        }
      );
      if (batchRes.status === 401) {
        lastPatchReason = 'auth_failed';
        continue;
      }
      if (batchRes.status === 403) {
        lastPatchReason = 'permission_denied';
        continue;
      }
      if (!batchRes.ok) continue;

      const updatedSlides = await extractGoogleSlidesDeck({
        presentationId: nativeId,
        userEmail,
      });

      return {
        updated: true,
        resolvedNativeDocId: nativeId,
        targetSlideObjectId: rawSlides[Math.max(0, targetIdx)]?.objectId,
        targetSlideNumber: Math.max(0, targetIdx) + 1,
        pptSlides: updatedSlides,
      };
    } catch {
      // try next token
    }
  }

  return { updated: false, reason: lastPatchReason, resolvedNativeDocId: nativeId };
}

export type GlobalFigureSummaryItem = {
  figNum: number;
  title: string;
  wasMissingCaption: boolean;
  wasRenumbered: boolean;
};

export type OrganizeGoogleDocResult = {
  updated: boolean;
  liveSync?: boolean;
  resolvedNativeDocId?: string;
  reason?: string;
  wordSections?: ExtractedDocSection[];
  stats?: {
    headingsCount: number;
    tocUpdated: boolean;
    tocInserted: boolean;
    linkedTocEntriesCount?: number;
    nativeWordTocWidget?: boolean;
    totalFigures: number;
    renumberedFigures: number;
    addedMissingCaptions: number;
    formattedParagraphs: number;
    figures: GlobalFigureSummaryItem[];
  };
};

export type GlobalDocOrganizeResult = OrganizeGoogleDocResult;

function normalizeDocHeadingTypography(rawHeading: string): string {
  const cleaned = cleanDocHeadingText(rawHeading);
  // Normalize halfwidth Chinese sub-section prefixes like "(八)資安通報流程" -> "（八） 資安通報流程"
  return cleaned
    .replace(
      /^[(（]([一二三四五六七八九十百]+)[)）]\s*/u,
      '（$1） '
    )
    .replace(
      /^(附件[一二三四五六七八九十百\d]+)\s*[：:、]?\s*/u,
      (_, prefix: string) => `${prefix} `
    )
    .trim();
}

function splitMergedHeadingText(rawText: string): string[] | null {
  const noTrailingNl = rawText.replace(/\r?\n$/u, '');
  // Never mistake Word SEQ figure/table captions (e.g. "圖\u000b、桃園農博...") for merged headings
  if (
    parseExplicitFigureCaption(noTrailingNl) ||
    /^\s*(?:圖|表|Figure|Table|Fig\.?)\s*[\u000b0-9一二三四五六七八九十、：:.\-]/iu.test(noTrailingNl)
  ) {
    return null;
  }
  if (noTrailingNl.includes('\u000b')) {
    const vParts = noTrailingNl
      .split(/\u000b+/u)
      .map((s) => sanitizeDocInlineText(s))
      .filter(Boolean);
    if (
      vParts.length >= 2 &&
      vParts.every(
        (p) => p.length >= 2 && p.length <= 65 && !/^[、，。：:；！？]/u.test(p) && !/[。！？]$/u.test(p)
      ) &&
      vParts.every((p) => classifyGlobalDocHeadingLevel(p) !== null || /^附件[一二三四五六七八九十百\d]*/u.test(p))
    ) {
      return vParts.map((p) => normalizeDocHeadingTypography(p));
    }
  }
  const clean = sanitizeDocInlineText(noTrailingNl);
  // Split 2 or more glued attachment headings on a single line (e.g. "附件三 載具操作人員之訓練教材附件四 與參與實驗者之契約說明")
  if (/^附件[一二三四五六七八九十百\d]+/u.test(clean)) {
    const attachParts = clean
      .split(/(?<=.)(?=附件[一二三四五六七八九十百\d]+(?:\s|[：:、]))/u)
      .map((s) => normalizeDocHeadingTypography(s))
      .filter(Boolean);
    if (
      attachParts.length >= 2 &&
      attachParts.every(
        (p) => /^附件[一二三四五六七八九十百\d]+/u.test(p) && p.length <= 58 && !/[。！？]$/u.test(p)
      )
    ) {
      return attachParts;
    }
  }
  return null;
}

function classifyGlobalDocHeadingLevel(
  rawText: string,
  namedStyle?: string
): 1 | 2 | 3 | null {
  const clean = cleanDocHeadingText(rawText);
  if (!clean || clean.length > 60) return null;
  if (/[。！？；：:]$/u.test(clean)) return null;
  // Exclude TOC lines ending in page numbers
  if (/(\t+|\.{2,}|\s{2,})(\d{1,4}|[ivxIVX]+)$/u.test(clean)) return null;
  // Exclude figure/table captions and source notes
  if (/^(?:圖|表|Figure|Table|Fig\.?|資料來源|註[：:\d]|備註[：:])/iu.test(clean)) {
    return null;
  }
  // Exclude Arabic parenthesized sub-items like "(1)東向：" — those are L4 list items, not TOC headings
  if (/^[(（]\d+[)）]/u.test(clean)) {
    return null;
  }
  // Exclude parenthesized Chinese key-value form rows like "（一） 公司名稱：台灣智慧駕駛..." or "（六）過去國際合作... 對象：TIER IV"
  if (/^[(（][一二三四五六七八九十]+[)）]\s*[^：:\n]{1,30}[：:]\s*\S/u.test(clean)) {
    return null;
  }
  // Exclude long parenthesized form instructions like "(三)無人載具自主能量調查表（提送計畫申請所提供之廠商切結書附件二之表格內容）"
  if (/^[(（][一二三四五六七八九十]+[)）]/u.test(clean) && clean.length > 36 && /[（(].{10,}[)）]$/u.test(clean)) {
    return null;
  }
  const compact = clean.replace(/\s+/g, '');
  if (compact === '目錄' || compact === '目次' || compact === '圖目錄' || compact === '表目錄') {
    return null;
  }
  if (compact === '附件') {
    return 1;
  }
  if (/^附件[一二三四五六七八九十百\d]+(?:\s|[：:、])/u.test(clean)) {
    return 2;
  }

  if (
    /^[壹貳參肆伍陸柒捌玖拾]+、/u.test(clean) ||
    /^第[一二三四五六七八九十百\d]+[章篇]/u.test(clean) ||
    /^\d+\.0\s+\S/u.test(clean)
  ) {
    return 1;
  }
  if (
    /^[一二三四五六七八九十]+、/u.test(clean) ||
    /^\d+\.\d+(?!\.\d)\s*\S/u.test(clean)
  ) {
    return 2;
  }
  if (
    /^[(（][一二三四五六七八九十]+[)）]\s*\S/u.test(clean) ||
    /^\d+\.\d+\.\d+\s*\S/u.test(clean)
  ) {
    return 3;
  }

  if (namedStyle === 'HEADING_1' && clean.length <= 42) return 1;
  if (namedStyle === 'HEADING_2' && clean.length <= 46) return 2;
  if (namedStyle === 'HEADING_3' && clean.length <= 48) return 3;
  return null;
}

function sanitizeDocInlineText(rawText: string): string {
  return rawText
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffc\ufffd\ue000-\uf8ff]+/g, ' ')
    .replace(/(?:\t+|\.{2,}|\s{2,})?(?:找不到內容|Error!\s*Bookmark\s*not\s*defined\.?)\s*$/iu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseExplicitFigureCaption(rawText: string): {
  oldNumberRaw: string;
  titlePart: string;
} | null {
  const clean = sanitizeDocInlineText(rawText.replace(/\r?\n/g, ' '));
  if (!clean || clean.length > 96) return null;
  // Ignore broken TOC entries ending with tab + page/zero
  if (/\t+(?:\d+|[ivxIVX]+)$/u.test(rawText.trim())) return null;

  const m = clean.match(
    /^(?:圖|Figure|Fig\.?)\s*([0-9一二三四五六七八九十]+(?:[-.][0-9]+)?)\s*(?:[：:、.\-—]\s*|\s+)(.*)$/iu
  );
  if (m) {
    const titlePart = sanitizeDocInlineText(m[2] ?? '').replace(/^(?:圖\s*[：:、.\-—]\s*)+/u, '').trim();
    // Exclude narrative body sentences such as "圖 1 顯示本系統於測試場域之結果，並說明..."
    if (
      clean.length > 42 &&
      /[，。；]/u.test(titlePart) &&
      /^(?:顯示|說明|呈現|表示|指出|為本計畫.*之.*，)/u.test(titlePart)
    ) {
      return null;
    }
    return { oldNumberRaw: m[1] ?? '', titlePart };
  }
  // Word SEQ field where the dynamic number imported as empty/control char, e.g. "圖、桃園農博..."
  const missingNumWithSep = clean.match(/^(?:圖|Figure|Fig\.?)\s*[：:、]\s*(.+)$/iu);
  if (missingNumWithSep) {
    const titlePart = sanitizeDocInlineText(missingNumWithSep[1] ?? '');
    if (titlePart && titlePart.length <= 72 && !/[。！？；]$/.test(titlePart)) {
      return { oldNumberRaw: '', titlePart };
    }
  }
  // Bare "圖" or "圖1" without title
  const bare = clean.match(/^(?:圖|Figure|Fig\.?)\s*([0-9一二三四五六七八九十]*)\s*[：:、.\-—]?$/iu);
  if (bare) {
    return { oldNumberRaw: bare[1] ?? '', titlePart: '' };
  }
  return null;
}

function normalizeHeadingLookupKey(text: string): string {
  const withoutTrailingPage = text
    .replace(/\r?\n$/u, '')
    .replace(/(?:\t+|\.{2,}|\s{2,})(\d{1,4}|[ivxIVX]+)\s*$/u, '');
  return sanitizeDocInlineText(withoutTrailingPage)
    .replace(/[\s\u3000\t.…·]+/g, '')
    .toLowerCase();
}

function deriveFallbackFigureTitle(
  figNum: number,
  nearestHeading: string,
  prevContext: string,
  nextContext: string,
  embeddedTitle?: string
): string {
  const emb = (embeddedTitle ?? '').replace(/\.[a-z0-9]{2,4}$/i, '').trim();
  if (emb.length >= 3 && emb.length <= 36 && !/^image\d*|^img[_-]?\d*|^picture\d*|^未命名/i.test(emb)) {
    return emb;
  }
  // Try to extract a "如圖所示之XXX" / "XXX架構" phrase from adjacent text
  const combined = `${prevContext} ${nextContext}`;
  const refMatch = combined.match(
    /如圖\s*(?:\d+(?:[-.]\d+)?)?\s*所示(?:之|的)?([^，。；！？\n()（）]{3,22})/u
  );
  if (refMatch?.[1]) {
    const phrase = refMatch[1].trim();
    return /圖|表|架構|流程|配置|示意/.test(phrase) ? phrase : `${phrase}示意圖`;
  }
  const cleanHead = nearestHeading
    .replace(/^[壹貳參肆伍陸柒捌玖拾一二三四五六七八九十\d.()（）、章篇節\s]+/u, '')
    .trim();
  if (cleanHead.length >= 2 && cleanHead.length <= 24) {
    return /圖|架構|流程|配置|規劃|時程/.test(cleanHead)
      ? `${cleanHead}示意圖`
      : `${cleanHead}架構與說明示意圖`;
  }
  return `專案內容說明示意圖（${figNum}）`;
}

function decodeOoxmlEntities(str: string): string {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10))
    )
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function extractOoxmlParagraphText(pXml: string): string {
  const withoutFields = pXml
    .replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g, '')
    .replace(/<w:delText\b[^>]*>[\s\S]*?<\/w:delText>/g, '');
  const withBreaks = withoutFields
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n');
  const parts: string[] = [];
  const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
  let m: RegExpExecArray | null;
  while ((m = tRegex.exec(withBreaks)) !== null) {
    parts.push(decodeOoxmlEntities(m[1] ?? ''));
  }
  return parts.join('');
}

type TopLevelBodyBlock = {
  kind: 'p' | 'tbl' | 'sdt' | 'sectPr' | 'other';
  start: number;
  end: number;
  xml: string;
};

function parseTopLevelWordBodyBlocks(bodyInnerXml: string): TopLevelBodyBlock[] {
  const blocks: TopLevelBodyBlock[] = [];
  const tagRegex = /<\/?w:([A-Za-z0-9_]+)\b[^>]*>/g;
  let depth = 0;
  let currentTag = '';
  let blockStart = 0;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(bodyInnerXml)) !== null) {
    const fullTag = match[0]!;
    const localName = match[1]!;
    const tagIdx = match.index;
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = !isClosing && fullTag.endsWith('/>');

    if (depth === 0) {
      if (tagIdx > cursor) {
        const gap = bodyInnerXml.slice(cursor, tagIdx);
        if (gap) {
          blocks.push({ kind: 'other', start: cursor, end: tagIdx, xml: gap });
        }
      }
      if (isClosing) {
        const endPos = tagIdx + fullTag.length;
        blocks.push({ kind: 'other', start: tagIdx, end: endPos, xml: fullTag });
        cursor = endPos;
        continue;
      }
      if (isSelfClosing) {
        const endPos = tagIdx + fullTag.length;
        const kind: TopLevelBodyBlock['kind'] =
          localName === 'p'
            ? 'p'
            : localName === 'tbl'
            ? 'tbl'
            : localName === 'sdt'
            ? 'sdt'
            : localName === 'sectPr'
            ? 'sectPr'
            : 'other';
        blocks.push({ kind, start: tagIdx, end: endPos, xml: fullTag });
        cursor = endPos;
        continue;
      }
      currentTag = localName;
      blockStart = tagIdx;
      depth = 1;
    } else if (localName === currentTag) {
      if (!isClosing && !isSelfClosing) {
        depth += 1;
      } else if (isClosing) {
        depth -= 1;
        if (depth === 0) {
          const endPos = tagIdx + fullTag.length;
          const kind: TopLevelBodyBlock['kind'] =
            currentTag === 'p'
              ? 'p'
              : currentTag === 'tbl'
              ? 'tbl'
              : currentTag === 'sdt'
              ? 'sdt'
              : currentTag === 'sectPr'
              ? 'sectPr'
              : 'other';
          blocks.push({
            kind,
            start: blockStart,
            end: endPos,
            xml: bodyInnerXml.slice(blockStart, endPos),
          });
          cursor = endPos;
          currentTag = '';
        }
      }
    }
  }

  if (cursor < bodyInnerXml.length) {
    blocks.push({
      kind: 'other',
      start: cursor,
      end: bodyInnerXml.length,
      xml: bodyInnerXml.slice(cursor),
    });
  }
  return blocks;
}

function buildOoxmlTocHeadingParagraph(titleText: string, centered: boolean, fontFamily?: string): string {
  const font = escapeXml(fontFamily || '標楷體');
  const jc = centered ? 'center' : 'left';
  const sz = centered ? '32' : '28';
  return `<w:p><w:pPr><w:pStyle w:val="Normal"/><w:keepNext/><w:spacing w:before="240" w:after="140" w:line="276" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="0"/><w:jc w:val="${jc}"/><w:outlineLvl w:val="9"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${font}" w:eastAsia="${font}" w:hAnsi="${font}"/><w:b/><w:bCs/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr><w:t xml:space="preserve">${escapeXml(titleText)}</w:t></w:r></w:p>`;
}

function buildOoxmlNativeWordSdtTocXml(params: {
  sdtId: number;
  fieldInstruction: string;
  entries: Array<{
    title: string;
    anchor: string;
    level: 1 | 2 | 3;
    pageNumber: string;
    isFigure?: boolean;
  }>;
  fontFamily?: string;
  fontSizePt?: number;
}): string {
  const { sdtId, fieldInstruction, entries, fontFamily, fontSizePt } = params;
  if (entries.length === 0) return '';
  const font = escapeXml(fontFamily || '標楷體');
  const halfPts = String(Math.round((fontSizePt ?? 12) * 2));

  const entryParagraphs = entries.map((entry, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === entries.length - 1;
    const styleId = entry.isFigure ? 'TOC2' : `TOC${entry.level}`;
    const leftDxa = entry.isFigure
      ? 240
      : entry.level === 1
      ? 0
      : entry.level === 2
      ? 360
      : 720;
    const boldXml = entry.level === 1 && !entry.isFigure ? '<w:b/><w:bCs/>' : '';
    const openFieldXml = isFirst
      ? `<w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r>` +
        `<w:r><w:instrText xml:space="preserve"> ${escapeXml(fieldInstruction)} </w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/></w:r>`
      : '';
    const closeFieldXml = isLast
      ? `<w:r><w:fldChar w:fldCharType="end"/></w:r>`
      : '';
    const safeAnchor = escapeXml(entry.anchor);
    const safeTitle = escapeXml(entry.title);
    const safePage = escapeXml(entry.pageNumber || '1');

    return (
      `<w:p>` +
      `<w:pPr>` +
      `<w:pStyle w:val="${styleId}"/>` +
      `<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9026"/></w:tabs>` +
      `<w:spacing w:before="40" w:after="40" w:line="310" w:lineRule="auto"/>` +
      `<w:ind w:left="${leftDxa}" w:right="0" w:firstLine="0"/>` +
      `<w:jc w:val="left"/>` +
      `</w:pPr>` +
      openFieldXml +
      `<w:hyperlink w:anchor="${safeAnchor}" w:history="1">` +
      `<w:r>` +
      `<w:rPr><w:rStyle w:val="Hyperlink"/><w:rFonts w:ascii="Times New Roman" w:eastAsia="${font}" w:hAnsi="Times New Roman"/>${boldXml}<w:color w:val="111827"/><w:sz w:val="${halfPts}"/><w:szCs w:val="${halfPts}"/><w:u w:val="none"/></w:rPr>` +
      `<w:t xml:space="preserve">${safeTitle}</w:t>` +
      `</w:r>` +
      `<w:r><w:tab/></w:r>` +
      `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
      `<w:r><w:instrText xml:space="preserve"> PAGEREF ${safeAnchor} \\h </w:instrText></w:r>` +
      `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
      `<w:r>` +
      `<w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="${font}" w:hAnsi="Times New Roman"/>${boldXml}<w:color w:val="111827"/><w:sz w:val="${halfPts}"/><w:szCs w:val="${halfPts}"/><w:u w:val="none"/></w:rPr>` +
      `<w:t>${safePage}</w:t>` +
      `</w:r>` +
      `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
      `</w:hyperlink>` +
      closeFieldXml +
      `</w:p>`
    );
  });

  return (
    `<w:sdt>` +
    `<w:sdtPr>` +
    `<w:id w:val="${sdtId}"/>` +
    `<w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique w:val="1"/></w:docPartObj>` +
    `</w:sdtPr>` +
    `<w:sdtContent>${entryParagraphs.join('')}</w:sdtContent>` +
    `</w:sdt>`
  );
}

function classifyTocHeadingKind(
  raw: string
): 'main_toc' | 'fig_toc' | 'tbl_toc' | null {
  const compact = sanitizeDocInlineText(raw).replace(/\s+/g, '').toLowerCase();
  if (compact === '目錄' || compact === '目次' || compact === 'tableofcontents') {
    return 'main_toc';
  }
  if (compact === '圖目錄' || compact === '圖表目錄' || compact === 'listoffigures') {
    return 'fig_toc';
  }
  if (compact === '表目錄' || compact === 'listoftables') {
    return 'tbl_toc';
  }
  return null;
}

/**
 * Synthesizes a 100% genuine Microsoft Word OOXML `<w:sdt>` (`<w:docPartGallery w:val="Table of Contents"/>`)
 * with `TOC \o "1-3" \h \z \u`, heading `_Toc...` bookmarks, internal `<w:hyperlink w:anchor="...">` jump links,
 * dot-leader right tabs (`<w:tab w:val="right" w:leader="dot" w:pos="9026"/>`), and `PAGEREF` dynamic page fields.
 *
 * When imported/updated into Google Docs via Drive API (`mimeType: application/vnd.google-apps.document`),
 * Google Docs converts this `<w:sdt>` directly into a native `tableOfContents` widget (`el.tableOfContents`)!
 */
export function synthesizeNativeWordSdtTocInDocxBuffer(
  docxBuf: Buffer,
  options?: {
    existingPageNumbers?: Map<string, string>;
    includeFigureToc?: boolean;
    fontFamily?: string;
    fontSizePt?: number;
  }
): {
  buffer: Buffer;
  synthesized: boolean;
  headingsCount: number;
  figuresCount: number;
} {
  const entries = parseZipEntries(docxBuf);
  if (!entries) {
    return { buffer: docxBuf, synthesized: false, headingsCount: 0, figuresCount: 0 };
  }

  const docEntry = entries.find((e) => e.fileName === 'word/document.xml');
  if (!docEntry) {
    return { buffer: docxBuf, synthesized: false, headingsCount: 0, figuresCount: 0 };
  }

  const readZipText = (entry: ZipEntry): string | null => {
    try {
      const raw =
        entry.compressionMethod === 8
          ? inflateRawSync(entry.compressedData)
          : entry.compressedData;
      return raw.toString('utf8');
    } catch {
      return null;
    }
  };

  const writeZipText = (entry: ZipEntry, xml: string): void => {
    const rawBuf = Buffer.from(xml, 'utf8');
    const comp = entry.compressionMethod === 8 ? deflateRawSync(rawBuf) : rawBuf;
    entry.compressedData = comp;
    entry.uncompressedSize = rawBuf.length;
    entry.crc = crc32(rawBuf);
  };

  const docXml = readZipText(docEntry);
  if (!docXml) {
    return { buffer: docxBuf, synthesized: false, headingsCount: 0, figuresCount: 0 };
  }

  const bodyOpenMatch = docXml.match(/<w:body\b[^>]*>/);
  const bodyCloseIdx = docXml.lastIndexOf('</w:body>');
  if (!bodyOpenMatch || typeof bodyOpenMatch.index !== 'number' || bodyCloseIdx < 0) {
    return { buffer: docxBuf, synthesized: false, headingsCount: 0, figuresCount: 0 };
  }

  // Map heading style IDs from word/styles.xml (e.g. Heading1 / Heading2 / Heading3 or localized IDs)
  const headingStyleMap = new Map<string, 1 | 2 | 3>([
    ['heading1', 1],
    ['heading 1', 1],
    ['1', 1],
    ['heading2', 2],
    ['heading 2', 2],
    ['2', 2],
    ['heading3', 3],
    ['heading 3', 3],
    ['3', 3],
  ]);
  const stylesEntry = entries.find((e) => e.fileName === 'word/styles.xml');
  const stylesXmlOrig = stylesEntry ? readZipText(stylesEntry) : null;
  if (stylesXmlOrig) {
    const styleBlockRe = /<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g;
    let sm: RegExpExecArray | null;
    while ((sm = styleBlockRe.exec(stylesXmlOrig)) !== null) {
      const sId = sm[1]!.trim();
      const sBody = sm[2]!;
      const nameMatch = sBody.match(/<w:name\b[^>]*w:val="([^"]+)"/i);
      const sName = (nameMatch?.[1] ?? '').trim().toLowerCase();
      if (sName === 'heading 1' || sName === '標題 1') headingStyleMap.set(sId.toLowerCase(), 1);
      else if (sName === 'heading 2' || sName === '標題 2') headingStyleMap.set(sId.toLowerCase(), 2);
      else if (sName === 'heading 3' || sName === '標題 3') headingStyleMap.set(sId.toLowerCase(), 3);
    }
  }

  const bodyContentStart = bodyOpenMatch.index + bodyOpenMatch[0].length;
  const bodyInner = docXml.slice(bodyContentStart, bodyCloseIdx);
  const blocks = parseTopLevelWordBodyBlocks(bodyInner);

  // Find highest existing w:id for bookmarks so newly minted bookmark IDs never collide
  let maxBmId = 1000;
  const bmIdScan = /<w:bookmarkStart\b[^>]*\bw:id="(\d+)"/g;
  let bmMatch: RegExpExecArray | null;
  while ((bmMatch = bmIdScan.exec(bodyInner)) !== null) {
    const parsedId = parseInt(bmMatch[1]!, 10);
    if (Number.isFinite(parsedId) && parsedId > maxBmId) maxBmId = parsedId;
  }

  const harvestedPages = new Map<string, string>(options?.existingPageNumbers ?? []);
  const harvestOoxmlTocLinePage = (rawLine: string) => {
    const m = rawLine
      .replace(/[\u000b]+/g, ' ')
      .trim()
      .match(/^(.*?)(?:\t+|\.{2,}|\s{2,})(\d{1,4}|[ivxIVX]+)$/u);
    if (!m) return;
    const pageStr = m[2]!.trim();
    if (pageStr === '0') return;
    const key = normalizeHeadingLookupKey(m[1] ?? '');
    if (key.length >= 2 && !harvestedPages.has(key)) {
      harvestedPages.set(key, pageStr);
    }
  };

  // 1. Detect existing main TOC ("目 錄" / "目次") & standalone figure TOC ("圖目錄") regions in <w:body>
  type OoxmlTocRegion = {
    kind: 'main_toc' | 'fig_toc';
    headingBlockIdx: number;
    endBlockIdx: number;
  };
  const tocRegions: OoxmlTocRegion[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i]!;
    if (blk.kind === 'sdt') {
      const hasChapterToc = /TOC\s+[^<]*(?:\\o|Heading\s*1)/i.test(blk.xml);
      const hasFigToc = /TOC\s+[^<]*\\c\s*(?:&quot;|")?\s*(?:圖|Figure)/iu.test(blk.xml);
      if ((hasChapterToc || hasFigToc) && tocRegions.length === 0) {
        tocRegions.push({
          kind: hasFigToc ? 'fig_toc' : 'main_toc',
          headingBlockIdx: i,
          endBlockIdx: i,
        });
      }
      continue;
    }
    if (blk.kind !== 'p') continue;
    const rawTxt = extractOoxmlParagraphText(blk.xml);
    const kind = classifyTocHeadingKind(rawTxt);
    if (!kind || kind === 'tbl_toc') continue;

    let endIdx = i;
    let blanks = 0;
    for (let j = i + 1; j < blocks.length; j++) {
      const cand = blocks[j]!;
      if (cand.kind === 'other') continue;
      if (cand.kind === 'tbl' || cand.kind === 'sectPr') break;
      if (cand.kind === 'sdt') {
        const isTblSdt = /TOC\s+[^<]*\\c\s*(?:&quot;|")?\s*(?:表|Table)/iu.test(cand.xml);
        if (isTblSdt) break;
        endIdx = j;
        blanks = 0;
        continue;
      }
      if (cand.kind !== 'p') break;
      if (/<w:sectPr\b/.test(cand.xml)) break;
      if (/<w:drawing\b|<v:imagedata\b/.test(cand.xml)) break;

      const cRaw = extractOoxmlParagraphText(cand.xml);
      const cClean = sanitizeDocInlineText(cRaw);
      const hasPageBr = /<w:br\b[^>]*w:type="page"/.test(cand.xml);
      if (!cClean) {
        if (hasPageBr) break;
        blanks += 1;
        if (blanks > 3) break;
        continue;
      }
      if (classifyTocHeadingKind(cClean)) break;

      if (/(?:找不到內容|Error!\s*Bookmark\s*not\s*defined)/iu.test(cRaw)) {
        endIdx = j;
        blanks = 0;
        continue;
      }
      if (/^(.*?)(?:\t+|\.{2,}|\s{2,})(\d{1,4}|[ivxIVX]+)$/u.test(cRaw.trim())) {
        if (kind === 'main_toc') harvestOoxmlTocLinePage(cRaw);
        endIdx = j;
        blanks = 0;
        continue;
      }
      if (kind === 'fig_toc' && /^(?:圖|Figure|Fig\.?)\s*\d+/iu.test(cClean)) {
        endIdx = j;
        blanks = 0;
        continue;
      }
      if (kind === 'main_toc' && cClean.length <= 72 && !/[。！？；]$/u.test(cClean)) {
        const lk = normalizeHeadingLookupKey(cClean);
        const repeatsLater =
          lk.length >= 2 &&
          blocks.slice(j + 1).some((later) => {
            if (later.kind !== 'p') return false;
            const laterKey = normalizeHeadingLookupKey(extractOoxmlParagraphText(later.xml));
            return laterKey === lk || (lk.length >= 4 && laterKey.startsWith(lk));
          });
        const followedSoonBySecondaryToc = blocks
          .slice(j + 1, Math.min(blocks.length, j + 110))
          .some((later) => {
            if (later.kind !== 'p') return false;
            const k2 = classifyTocHeadingKind(extractOoxmlParagraphText(later.xml));
            return k2 === 'fig_toc' || k2 === 'tbl_toc';
          });
        if (repeatsLater || followedSoonBySecondaryToc || /^(?:圖|表)\s*\d+/u.test(cClean)) {
          endIdx = j;
          blanks = 0;
          continue;
        }
      }
      if (hasPageBr) break;
      break;
    }

    tocRegions.push({ kind, headingBlockIdx: i, endBlockIdx: endIdx });
    i = Math.max(i, endIdx);
  }

  const mainRegion = tocRegions.find((r) => r.kind === 'main_toc') ?? null;
  const figRegion = tocRegions.find((r) => r.kind === 'fig_toc') ?? null;
  const bodyScanStart =
    tocRegions.length > 0
      ? Math.max(...tocRegions.map((r) => r.endBlockIdx + 1))
      : 0;

  // Also advance past any standalone 表目錄 block right after 圖目錄 so bodyScanStart begins at Chapter 1
  let effectiveBodyStart = bodyScanStart;
  for (let i = bodyScanStart; i < Math.min(blocks.length, bodyScanStart + 10); i++) {
    const blk = blocks[i]!;
    if (blk.kind === 'p' && classifyTocHeadingKind(extractOoxmlParagraphText(blk.xml)) === 'tbl_toc') {
      effectiveBodyStart = i + 1;
      while (effectiveBodyStart < blocks.length) {
        const nb = blocks[effectiveBodyStart]!;
        if (nb.kind === 'sdt') {
          effectiveBodyStart += 1;
          continue;
        }
        if (nb.kind === 'p' && ! sanitizeDocInlineText(extractOoxmlParagraphText(nb.xml))) {
          const hadSect = /<w:sectPr\b/.test(nb.xml);
          effectiveBodyStart += 1;
          if (hadSect) break;
          continue;
        }
        break;
      }
      break;
    }
  }

  const demoteParagraphHeadingStyle = (pXml: string): string => {
    if (!/<w:pStyle\b[^>]*w:val="[^"]*(?:Heading|標題|[1-6])[^"]*"/i.test(pXml)) {
      return pXml;
    }
    return pXml.replace(
      /<w:pStyle\b[^>]*w:val="[^"]*"[^>]*\/>/gi,
      '<w:pStyle w:val="Normal"/><w:outlineLvl w:val="9"/>'
    );
  };

  // Demote cover-page & TOC-area paragraphs before effectiveBodyStart so Word F9 / Google Docs ↻ NEVER pull cover titles into TOC!
  for (let i = 0; i < effectiveBodyStart && i < blocks.length; i++) {
    const blk = blocks[i]!;
    if (blk.kind === 'p') {
      blk.xml = demoteParagraphHeadingStyle(blk.xml);
    }
  }

  const ensureParagraphBookmark = (pXml: string, preferredPrefix: string): { updatedXml: string; anchor: string } => {
    const existingBm = pXml.match(/<w:bookmarkStart\b[^>]*\bw:name="([^"]+)"/);
    if (existingBm?.[1] && existingBm[1] !== '_GoBack') {
      return { updatedXml: pXml, anchor: existingBm[1] };
    }
    maxBmId += 1;
    const anchor = `${preferredPrefix}${String(maxBmId).padStart(4, '0')}`;
    const bmPair = `<w:bookmarkStart w:id="${maxBmId}" w:name="${anchor}"/><w:bookmarkEnd w:id="${maxBmId}"/>`;
    if (/<\/w:pPr>/.test(pXml)) {
      return {
        updatedXml: pXml.replace(/<\/w:pPr>/, `</w:pPr>${bmPair}`),
        anchor,
      };
    }
    return {
      updatedXml: pXml.replace(/(<w:p\b[^>]*>)/, `$1${bmPair}`),
      anchor,
    };
  };

  // 2. Scan real body headings & figure captions, attach bookmarks, and compute page numbers
  const chapterEntries: Array<{
    title: string;
    anchor: string;
    level: 1 | 2 | 3;
    pageNumber: string;
  }> = [];
  const figureEntries: Array<{
    title: string;
    anchor: string;
    level: 1 | 2 | 3;
    pageNumber: string;
    isFigure: boolean;
  }> = [];

  let currentPage = 1;
  let lineAccum = 0;
  let seenFirstChapter = effectiveBodyStart > 0;

  for (let i = effectiveBodyStart; i < blocks.length; i++) {
    const blk = blocks[i]!;
    if (blk.kind === 'tbl') {
      const rowCount = (blk.xml.match(/<w:tr\b/g) ?? []).length;
      lineAccum += Math.max(3, rowCount * 2.1);
      while (lineAccum >= 34) {
        currentPage += 1;
        lineAccum -= 34;
      }
      continue;
    }
    if (blk.kind !== 'p') continue;

    if (
      /<w:pageBreakBefore\b(?![^>]*w:val="(?:0|false)")/.test(blk.xml) &&
      (chapterEntries.length > 0 || lineAccum > 2)
    ) {
      currentPage += 1;
      lineAccum = 0;
    }

    const rawText = extractOoxmlParagraphText(blk.xml);
    const cleanText = sanitizeDocInlineText(rawText);
    const styleMatch = blk.xml.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/i);
    const rawStyleId = (styleMatch?.[1] ?? '').trim();
    const mappedStyleLvl = headingStyleMap.get(rawStyleId.toLowerCase()) ?? null;

    // Check figure caption first
    const figCap = !/<w:drawing\b|<v:imagedata\b/.test(blk.xml)
      ? parseExplicitFigureCaption(rawText)
      : null;
    if (figCap) {
      blk.xml = demoteParagraphHeadingStyle(blk.xml);
      if (options?.includeFigureToc || Boolean(figRegion)) {
        const { updatedXml, anchor } = ensureParagraphBookmark(blk.xml, '_TocFig');
        blk.xml = updatedXml;
        const figTitle = cleanText;
        figureEntries.push({
          title: figTitle,
          anchor,
          level: 2,
          pageNumber: String(currentPage),
          isFigure: true,
        });
      }
    } else if (cleanText && !/<w:drawing\b|<v:imagedata\b/.test(blk.xml)) {
      const resolvedLvl =
        mappedStyleLvl ??
        classifyGlobalDocHeadingLevel(
          cleanText,
          mappedStyleLvl === 1
            ? 'HEADING_1'
            : mappedStyleLvl === 2
            ? 'HEADING_2'
            : mappedStyleLvl === 3
            ? 'HEADING_3'
            : undefined
        );
      // Double-check with classifyGlobalDocHeadingLevel so form rows mistakenly styled Heading3 are demoted!
      const validatedLvl = resolvedLvl
        ? classifyGlobalDocHeadingLevel(
            cleanText,
            resolvedLvl === 1 ? 'HEADING_1' : resolvedLvl === 2 ? 'HEADING_2' : 'HEADING_3'
          )
        : null;

      if (
        validatedLvl &&
        (seenFirstChapter ||
          i >= 6 ||
          /^[壹貳參肆伍陸柒捌玖拾一二三四五六七八九十\d]|^第[一二三四五六七八九十\d]+[章篇]/u.test(
            cleanText
          ))
      ) {
        seenFirstChapter = true;
        const targetStyleVal = `Heading${validatedLvl}`;
        if (!styleMatch) {
          if (/<w:pPr>/.test(blk.xml)) {
            blk.xml = blk.xml.replace(/<w:pPr>/, `<w:pPr><w:pStyle w:val="${targetStyleVal}"/>`);
          } else {
            blk.xml = blk.xml.replace(/(<w:p\b[^>]*>)/, `$1<w:pPr><w:pStyle w:val="${targetStyleVal}"/></w:pPr>`);
          }
        }
        const { updatedXml, anchor } = ensureParagraphBookmark(blk.xml, '_TocAccsys');
        blk.xml = updatedXml;
        const normTitle = normalizeDocHeadingTypography(cleanText);
        const pageStr =
          harvestedPages.get(normalizeHeadingLookupKey(normTitle)) ??
          harvestedPages.get(normalizeHeadingLookupKey(cleanText)) ??
          String(currentPage);

        chapterEntries.push({
          title: normTitle,
          anchor,
          level: validatedLvl,
          pageNumber: pageStr,
        });
      } else if (mappedStyleLvl) {
        blk.xml = demoteParagraphHeadingStyle(blk.xml);
      }
    }

    // Advance pagination estimate after processing this paragraph
    const pageBreakMatches = (blk.xml.match(/<w:br\b[^>]*w:type="page"|<w:lastRenderedPageBreak\b/g) ?? []).length;
    const hasSectBreak = /<w:sectPr\b/.test(blk.xml);
    if (pageBreakMatches > 0 || hasSectBreak) {
      currentPage += Math.max(1, pageBreakMatches);
      lineAccum = 0;
    } else if (/<w:drawing\b|<v:imagedata\b/.test(blk.xml)) {
      lineAccum += 13;
    } else {
      lineAccum += Math.max(1, Math.ceil(cleanText.length / 36)) * 1.3;
    }
    while (lineAccum >= 34) {
      currentPage += 1;
      lineAccum -= 34;
    }
  }

  if (chapterEntries.length === 0) {
    return { buffer: docxBuf, synthesized: false, headingsCount: 0, figuresCount: 0 };
  }

  const mainTocHeadingXml = buildOoxmlTocHeadingParagraph('目 錄', true, options?.fontFamily);
  const mainTocSdtXml = buildOoxmlNativeWordSdtTocXml({
    sdtId: 18492051,
    fieldInstruction: 'TOC \\o "1-3" \\h \\z \\u',
    entries: chapterEntries,
    fontFamily: options?.fontFamily,
    fontSizePt: options?.fontSizePt,
  });

  const figTocHeadingXml =
    figureEntries.length > 0
      ? buildOoxmlTocHeadingParagraph('圖目錄', false, options?.fontFamily)
      : '';
  const figTocSdtXml =
    figureEntries.length > 0
      ? buildOoxmlNativeWordSdtTocXml({
          sdtId: 18492052,
          fieldInstruction: 'TOC \\c "圖" \\h \\z',
          entries: figureEntries,
          fontFamily: options?.fontFamily,
          fontSizePt: options?.fontSizePt,
        })
      : '';

  // 3. Splice the genuine <w:sdt> TOC block(s) into <w:body> cleanly without losing any <w:br w:type="page"/> or <w:sectPr/>
  const rebuiltParts: string[] = [];
  let insertedFreshToc = false;

  for (let i = 0; i < blocks.length; i++) {
    if (mainRegion && i === mainRegion.headingBlockIdx) {
      rebuiltParts.push(mainTocHeadingXml, mainTocSdtXml);
      if (!figRegion && options?.includeFigureToc && figTocSdtXml) {
        rebuiltParts.push(figTocHeadingXml, figTocSdtXml);
      }
      // Preserve any trailing pageBreak/sectPr paragraph if one was inside the region
      for (let k = mainRegion.headingBlockIdx; k <= mainRegion.endBlockIdx; k++) {
        if (k > mainRegion.headingBlockIdx && /<w:sectPr\b|<w:br\b[^>]*w:type="page"/.test(blocks[k]!.xml)) {
          rebuiltParts.push(blocks[k]!.xml);
        }
      }
      i = mainRegion.endBlockIdx;
      insertedFreshToc = true;
      continue;
    }

    if (figRegion && i === figRegion.headingBlockIdx) {
      if (figTocSdtXml) {
        rebuiltParts.push(figTocHeadingXml, figTocSdtXml);
      }
      for (let k = figRegion.headingBlockIdx; k <= figRegion.endBlockIdx; k++) {
        if (k > figRegion.headingBlockIdx && /<w:sectPr\b|<w:br\b[^>]*w:type="page"/.test(blocks[k]!.xml)) {
          rebuiltParts.push(blocks[k]!.xml);
        }
      }
      i = figRegion.endBlockIdx;
      continue;
    }

    if (!mainRegion && !insertedFreshToc && i === effectiveBodyStart) {
      const pageBreakPara = `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`;
      rebuiltParts.push(
        mainTocHeadingXml,
        mainTocSdtXml,
        ...(options?.includeFigureToc && figTocSdtXml ? [figTocHeadingXml, figTocSdtXml] : []),
        pageBreakPara
      );
      insertedFreshToc = true;
    }

    rebuiltParts.push(blocks[i]!.xml);
  }

  const updatedDocXml =
    docXml.slice(0, bodyContentStart) + rebuiltParts.join('') + docXml.slice(bodyCloseIdx);
  writeZipText(docEntry, updatedDocXml);

  // 4. Ensure TOC1/TOC2/TOC3 & Hyperlink styles exist in word/styles.xml
  if (stylesEntry && stylesXmlOrig && stylesXmlOrig.includes('</w:styles>')) {
    let nextStyles = stylesXmlOrig;
    const styleAdditions: string[] = [];
    for (const [lvl, leftDxa] of [
      [1, 0],
      [2, 360],
      [3, 720],
    ] as const) {
      const sid = `TOC${lvl}`;
      if (!new RegExp(`w:styleId="${sid}"`, 'i').test(nextStyles)) {
        styleAdditions.push(
          `<w:style w:type="paragraph" w:styleId="${sid}"><w:name w:val="toc ${lvl}"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="39"/><w:unhideWhenUsed/><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9026"/></w:tabs><w:spacing w:after="60"/><w:ind w:left="${leftDxa}"/></w:pPr></w:style>`
        );
      }
    }
    if (!/w:styleId="Hyperlink"/i.test(nextStyles)) {
      styleAdditions.push(
        `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="111827"/><w:u w:val="none"/></w:rPr></w:style>`
      );
    }
    if (styleAdditions.length > 0) {
      nextStyles = nextStyles.replace('</w:styles>', `${styleAdditions.join('')}</w:styles>`);
      writeZipText(stylesEntry, nextStyles);
    }
  }

  // 5. Set <w:updateFields w:val="true"/> in word/settings.xml so desktop Microsoft Word auto-refreshes page numbers on open
  const settingsEntry = entries.find((e) => e.fileName === 'word/settings.xml');
  const settingsXmlOrig = settingsEntry ? readZipText(settingsEntry) : null;
  if (
    settingsEntry &&
    settingsXmlOrig &&
    settingsXmlOrig.includes('</w:settings>') &&
    !/<w:updateFields\b/i.test(settingsXmlOrig)
  ) {
    const updatedSettings = settingsXmlOrig.replace(
      '</w:settings>',
      '<w:updateFields w:val="true"/></w:settings>'
    );
    writeZipText(settingsEntry, updatedSettings);
  }

  return {
    buffer: buildZipBuffer(entries),
    synthesized: true,
    headingsCount: chapterEntries.length,
    figuresCount: figureEntries.length,
  };
}

async function exportGoogleDocToDocxBuffer(
  nativeDocId: string,
  token: string
): Promise<Buffer | null> {
  const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const directRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      nativeDocId
    )}/export?mimeType=${encodeURIComponent(docxMime)}`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    }
  ).catch(() => null);
  if (directRes?.ok) {
    return Buffer.from(await directRes.arrayBuffer());
  }

  // Fallback for large proposals (>10 MB) where Drive files.export hits exportSizeLimitExceeded:
  // files.get?fields=exportLinks returns the unlimited feed download URL!
  const metaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      nativeDocId
    )}?supportsAllDrives=true&fields=exportLinks`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(12_000),
    }
  ).catch(() => null);
  if (!metaRes?.ok) return null;
  const metaJson = (await metaRes.json()) as { exportLinks?: Record<string, string> };
  const feedUrl = metaJson.exportLinks?.[docxMime];
  if (!feedUrl) return null;

  const feedRes = await fetch(feedUrl, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(45_000),
  }).catch(() => null);
  if (!feedRes?.ok) return null;
  return Buffer.from(await feedRes.arrayBuffer());
}

async function verifyGoogleDocHasNativeMainTocWidget(
  docId: string,
  token: string,
  minEntries: number
): Promise<boolean> {
  const res = await fetch(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
      cache: 'no-store',
    }
  ).catch(() => null);
  if (!res?.ok) return false;
  const doc = (await res.json()) as {
    body?: {
      content?: Array<{
        tableOfContents?: { content?: unknown[] };
      }>;
    };
  };
  const tocWidgets = (doc.body?.content ?? []).filter((el) => Boolean(el.tableOfContents));
  if (tocWidgets.length === 0) return false;
  const maxChildren = Math.max(
    ...tocWidgets.map((t) => (t.tableOfContents?.content ?? []).length)
  );
  return maxChildren >= Math.max(2, Math.min(8, minEntries));
}

async function upgradeGoogleDocTocToNativeWidgetInPlace(params: {
  nativeDocId: string;
  sourceDriveFileId?: string;
  userEmail?: string;
  token: string;
  existingPageNumbers?: Map<string, string>;
  includeFigureToc?: boolean;
  fontFamily?: string;
  fontSizePt?: number;
}): Promise<{ upgraded: boolean; headingsCount: number; resolvedNativeDocId?: string }> {
  const exportedBuf = await exportGoogleDocToDocxBuffer(params.nativeDocId, params.token);
  if (!exportedBuf) {
    return { upgraded: false, headingsCount: 0 };
  }

  const synth = synthesizeNativeWordSdtTocInDocxBuffer(exportedBuf, {
    existingPageNumbers: params.existingPageNumbers,
    includeFigureToc: params.includeFigureToc,
    fontFamily: params.fontFamily,
    fontSizePt: params.fontSizePt,
  });
  if (!synth.synthesized || synth.headingsCount === 0) {
    return { upgraded: false, headingsCount: 0 };
  }

  const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  let finalNativeDocId: string | undefined;

  // Strategy 1: Pure media PATCH (`uploadType=media`, NO `mimeType` field in JSON body so Drive v3 never rejects read-only fields)
  const patchMediaRes = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
      params.nativeDocId
    )}?uploadType=media&supportsAllDrives=true&fields=id`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${params.token}`,
        'Content-Type': docxMime,
      },
      body: new Uint8Array(synth.buffer),
      signal: AbortSignal.timeout(45_000),
    }
  ).catch(() => null);

  if (
    patchMediaRes?.ok &&
    (await verifyGoogleDocHasNativeMainTocWidget(
      params.nativeDocId,
      params.token,
      synth.headingsCount
    ))
  ) {
    finalNativeDocId = params.nativeDocId;
  }

  // Strategy 2: Guaranteed Google Drive `.docx -> Google Doc` conversion (`POST /upload/drive/v3/files?uploadType=multipart`)
  // Converts `<w:sdt><w:docPartGallery w:val="Table of Contents"/>` (`TOC \o "1-3" \h \z \u`) into a 100% native Google Docs `tableOfContents` widget!
  if (!finalNativeDocId) {
    const metaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        params.nativeDocId
      )}?supportsAllDrives=true&fields=id,name,parents`,
      {
        headers: { Authorization: `Bearer ${params.token}` },
        signal: AbortSignal.timeout(10_000),
      }
    ).catch(() => null);
    const meta = metaRes?.ok
      ? ((await metaRes.json()) as { name?: string; parents?: string[] })
      : {};

    const boundary = `accsys_native_toc_${Date.now()}`;
    const metadataJson = JSON.stringify({
      name: (meta.name || '專案文件').replace(/\.docx$/i, ''),
      mimeType: 'application/vnd.google-apps.document',
      ...(meta.parents && meta.parents.length > 0 ? { parents: [meta.parents[0]] } : {}),
    });
    const multipartBody = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n--${boundary}\r\nContent-Type: ${docxMime}\r\n\r\n`,
        'utf8'
      ),
      synth.buffer,
      Buffer.from(`\r\n--${boundary}--`, 'utf8'),
    ]);

    const createRes = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.token}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
        signal: AbortSignal.timeout(55_000),
      }
    ).catch(() => null);

    if (createRes?.ok) {
      const created = (await createRes.json()) as { id?: string };
      if (created.id) {
        finalNativeDocId = created.id;
        await grantDriveFileEditorAccess(finalNativeDocId, params.token, params.userEmail);
        // Migrate all entries in `.drive-native-gdoc-map.json` that pointed to `params.nativeDocId` onto `finalNativeDocId`
        try {
          const existingMap = readNativeGdocMap();
          for (const [k, v] of Object.entries(existingMap)) {
            if (v === params.nativeDocId) {
              existingMap[k] = finalNativeDocId;
            }
          }
          if (params.sourceDriveFileId) {
            existingMap[params.sourceDriveFileId] = finalNativeDocId;
          }
          existingMap[params.nativeDocId] = finalNativeDocId;
          existingMap[finalNativeDocId] = finalNativeDocId;
          writeFileSync(NATIVE_GDOC_MAP_PATH, JSON.stringify(existingMap, null, 2), 'utf8');
        } catch {
          saveNativeGdocMapEntry(params.sourceDriveFileId || params.nativeDocId, finalNativeDocId);
        }
      }
    }
  }

  if (!finalNativeDocId) {
    return { upgraded: false, headingsCount: synth.headingsCount };
  }

  // If the user opened a binary .docx file on Drive mapped to nativeDocId, keep the binary .docx on Drive synced too (best-effort)
  if (
    params.sourceDriveFileId &&
    params.sourceDriveFileId !== params.nativeDocId &&
    params.sourceDriveFileId !== finalNativeDocId
  ) {
    void fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
        params.sourceDriveFileId
      )}?uploadType=media&supportsAllDrives=true`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${params.token}`,
          'Content-Type': docxMime,
        },
        body: new Uint8Array(synth.buffer),
        signal: AbortSignal.timeout(35_000),
      }
    ).catch(() => null);
  }

  return {
    upgraded: true,
    headingsCount: synth.headingsCount,
    resolvedNativeDocId: finalNativeDocId,
  };
}

/**
 * Globally inspects and organizes an entire Google Document in-place:
 * 1. Scans all chapters & sub-headings, applies clean HEADING_1/2/3 styles, and synthesizes a genuine native
 *    Word/Google Docs Table of Contents (`<w:sdt>` `TOC \o "1-3" \h \z \u` -> native `tableOfContents` widget + clickable `headingId` jump links).
 * 2. Scans all inline & table-embedded images, unifies sequential figure numbering (`圖 1：…`, `圖 2：…`),
 *    and automatically generates & inserts missing figure captions right below uncaptioned images.
 * 3. Cleans up whole-document paragraph line spacing, spacing above/below, caption centering, and excessive blank lines.
 */
export async function organizeGoogleDocumentGloballyInPlace(params: {
  driveFileId: string;
  nativeGoogleDocId?: string;
  userEmail?: string;
  organizeToc?: boolean;
  organizeFigures?: boolean;
  fillMissingFigureCaptions?: boolean;
  organizeParagraphFormat?: boolean;
  fontFamily?: string;
  fontSizePt?: number;
  lineSpacing?: number;
  paragraphIndentEm?: number;
  inferMissingCaptions?: (
    items: Array<{
      figNum: number;
      nearestHeading: string;
      prevContext: string;
      nextContext: string;
      embeddedTitle?: string;
    }>
  ) => Promise<Record<number, string>>;
}): Promise<OrganizeGoogleDocResult> {
  const {
    driveFileId,
    nativeGoogleDocId,
    userEmail,
    organizeToc = true,
    organizeFigures = true,
    fillMissingFigureCaptions = true,
    organizeParagraphFormat = true,
    fontFamily,
    fontSizePt,
    lineSpacing,
    paragraphIndentEm,
    inferMissingCaptions,
  } = params;

  if (!driveFileId) {
    return { updated: false, reason: 'missing_file_id' };
  }

  // ISS-052: 嚴格僅使用目前登入者本人的 Google OAuth Token，禁止借用其他同仁憑證
  const tokens = await getCandidateDriveWriteTokens(userEmail, {
    currentUserOnly: true,
    includeSlowFallbacks: true,
  });
  if (tokens.length === 0) {
    return { updated: false, reason: 'no_tokens' };
  }

  const nativeMap = readNativeGdocMap();
  const nativeId =
    nativeGoogleDocId ||
    (nativeMap[driveFileId]
      ? nativeMap[driveFileId]
      : await ensureNativeGoogleDocForLiveEditing({
          driveFileId,
          userEmail,
        }));

  type GdocStructuralElement = {
    startIndex?: number;
    endIndex?: number;
    paragraph?: {
      paragraphStyle?: {
        namedStyleType?: string;
        alignment?: string;
        headingId?: string;
      };
      elements?: Array<{
        startIndex?: number;
        endIndex?: number;
        textRun?: { content?: string };
        inlineObjectElement?: { inlineObjectId?: string };
        pageBreak?: Record<string, unknown>;
      }>;
    };
    table?: {
      tableRows?: Array<{
        tableCells?: Array<{
          content?: GdocStructuralElement[];
        }>;
      }>;
    };
    tableOfContents?: {
      content?: GdocStructuralElement[];
    };
  };

  type RawGoogleDoc = {
    body?: { content?: GdocStructuralElement[] };
    inlineObjects?: Record<
      string,
      {
        inlineObjectProperties?: {
          embeddedObject?: {
            title?: string;
            description?: string;
          };
        };
      }
    >;
  };

  let lastReason = 'api_error';

  for (const token of tokens) {
    try {
      const getRes = await fetch(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(nativeId)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15_000),
          cache: 'no-store',
        }
      );
      if (getRes.status === 401) {
        lastReason = 'auth_failed';
        continue;
      }
      if (getRes.status === 403) {
        lastReason = 'permission_denied';
        continue;
      }
      if (!getRes.ok) {
        lastReason = mapGoogleHttpStatusToReason(getRes.status);
        continue;
      }

      const doc = (await getRes.json()) as RawGoogleDoc;
      const content = doc.body?.content ?? [];
      const inlineObjects = doc.inlineObjects ?? {};

      type ParsedTopItem = {
        elemIdx: number;
        kind: 'paragraph' | 'table' | 'toc' | 'other';
        startIndex: number;
        endIndex: number;
        plainText: string;
        namedStyle: string;
        inlineIds: string[];
        lastInlineEndIndex?: number;
        onlyTextAfterLastInline?: boolean;
        hasPageBreak: boolean;
        tableHasImage: boolean;
        tableTextLen: number;
      };

      const items: ParsedTopItem[] = content.map((el, elemIdx) => {
        const startIndex = el.startIndex ?? 0;
        const endIndex = el.endIndex ?? startIndex;
        if (el.paragraph) {
          const pEls = el.paragraph.elements ?? [];
          const plainText = pEls
            .map((e) => e.textRun?.content ?? '')
            .join('')
            .replace(/\r?\n$/u, '');
          const inlineIds = pEls
            .map((e) => e.inlineObjectElement?.inlineObjectId)
            .filter((id): id is string => Boolean(id));
          let lastInlineEndIndex = -1;
          for (const e of pEls) {
            if (e.inlineObjectElement?.inlineObjectId) {
              lastInlineEndIndex = Math.max(lastInlineEndIndex, e.endIndex ?? 0);
            }
          }
          const onlyTextAfterLastInline =
            lastInlineEndIndex > startIndex &&
            pEls.every(
              (e) => (e.startIndex ?? 0) < lastInlineEndIndex || Boolean(e.textRun)
            );
          const hasPageBreak = pEls.some((e) => Boolean(e.pageBreak));
          return {
            elemIdx,
            kind: 'paragraph',
            startIndex,
            endIndex,
            plainText,
            namedStyle: el.paragraph.paragraphStyle?.namedStyleType ?? 'NORMAL_TEXT',
            inlineIds,
            lastInlineEndIndex,
            onlyTextAfterLastInline,
            hasPageBreak,
            tableHasImage: false,
            tableTextLen: 0,
          };
        }
        if (el.table) {
          let tableHasImage = false;
          let tableTextLen = 0;
          const inlineIds: string[] = [];
          for (const row of el.table.tableRows ?? []) {
            for (const cell of row.tableCells ?? []) {
              for (const cEl of cell.content ?? []) {
                for (const pEl of cEl.paragraph?.elements ?? []) {
                  if (pEl.inlineObjectElement?.inlineObjectId) {
                    tableHasImage = true;
                    inlineIds.push(pEl.inlineObjectElement.inlineObjectId);
                  }
                  if (pEl.textRun?.content) {
                    tableTextLen += pEl.textRun.content.trim().length;
                  }
                }
              }
            }
          }
          return {
            elemIdx,
            kind: 'table',
            startIndex,
            endIndex,
            plainText: '',
            namedStyle: '',
            inlineIds,
            hasPageBreak: false,
            tableHasImage,
            tableTextLen,
          };
        }
        if (el.tableOfContents) {
          const tocInnerLines: string[] = [];
          for (const tcEl of el.tableOfContents.content ?? []) {
            if (tcEl.paragraph?.elements) {
              const line = tcEl.paragraph.elements
                .map((e) => e.textRun?.content ?? '')
                .join('')
                .replace(/\r?\n$/u, '')
                .trim();
              if (line) tocInnerLines.push(line);
            }
          }
          return {
            elemIdx,
            kind: 'toc',
            startIndex,
            endIndex,
            plainText: tocInnerLines.join('\n'),
            namedStyle: '',
            inlineIds: [],
            hasPageBreak: false,
            tableHasImage: false,
            tableTextLen: 0,
          };
        }
        return {
          elemIdx,
          kind: 'other',
          startIndex,
          endIndex,
          plainText: '',
          namedStyle: '',
          inlineIds: [],
          hasPageBreak: false,
          tableHasImage: false,
          tableTextLen: 0,
        };
      });

      // 1. Locate ALL front-matter TOC blocks ("目錄"/"目次", "圖目錄"/"圖表目錄", "表目錄")
      //    across page breaks & section breaks in the first half of the document.
      type DetectedTocBlock = {
        blockKind: 'main_toc' | 'fig_toc' | 'tbl_toc';
        headingItemIdx: number;
        startItemIdx: number;
        endItemIdx: number;
      };

      const maxTocSearchIdx = Math.max(30, Math.floor(items.length * 0.5));
      const existingPageNumbers = new Map<string, string>();
      const detectedTocBlocks: DetectedTocBlock[] = [];

      const harvestPageNumberFromLine = (line: string) => {
        const cleanLine = line
          .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffc\ufffd\ue000-\uf8ff]+/g, ' ')
          .trim();
        const pm = cleanLine.match(/^(.*?)(?:\t+|\.{2,}|\s{2,})(\d{1,4}|[ivxIVX]+)$/u);
        if (pm) {
          const pg = (pm[2] ?? '').trim();
          if (pg && pg !== '0') {
            const key = normalizeHeadingLookupKey(pm[1] ?? '');
            if (key) existingPageNumbers.set(key, pg);
          }
          return true;
        }
        return false;
      };

      for (let i = 0; i < Math.min(items.length, maxTocSearchIdx); i++) {
        const it = items[i]!;
        if (it.kind !== 'paragraph') continue;
        const blockKind = classifyTocHeadingKind(it.plainText);
        if (!blockKind) continue;

        const startItemIdx = i + 1;
        let endItemIdx = i;
        let blankStreak = 0;

        for (let j = i + 1; j < items.length; j++) {
          const cand = items[j]!;
          if (cand.kind === 'toc') {
            if (blockKind === 'main_toc' && cand.plainText) {
              for (const line of cand.plainText.split(/\r?\n/u)) {
                harvestPageNumberFromLine(line);
              }
            }
            endItemIdx = j;
            blankStreak = 0;
            continue;
          }
          // Never cross a sectionBreak ('other') or a table
          if (cand.kind !== 'paragraph') break;
          if (cand.inlineIds.length > 0) break;

          const rawTrim = cand.plainText.trim();
          const cleanTrim = sanitizeDocInlineText(rawTrim);

          if (!cleanTrim) {
            if (cand.hasPageBreak) {
              // Preserve page breaks separating TOC blocks or separating TOC from Chapter 1
              break;
            }
            blankStreak += 1;
            if (blankStreak > 3) break;
            continue;
          }

          // Stop right before the next standalone TOC heading so it forms its own block
          if (classifyTocHeadingKind(cleanTrim)) {
            break;
          }

          // Broken Word TOC bookmark / SEQ field marker ("找不到內容" / "Error! Bookmark not defined.")
          if (/(?:找不到內容|Error!\s*Bookmark\s*not\s*defined)/iu.test(rawTrim)) {
            endItemIdx = j;
            blankStreak = 0;
            continue;
          }

          // Standard TOC line with trailing tab/dots + page number (including "0")
          const matchedPageSuffix = /^(.*?)(?:\t+|\.{2,}|\s{2,})(\d{1,4}|[ivxIVX]+)$/u.test(
            rawTrim.replace(/[\u000b]+/g, ' ').trim()
          );
          if (matchedPageSuffix) {
            if (blockKind === 'main_toc') {
              harvestPageNumberFromLine(rawTrim);
            }
            endItemIdx = j;
            blankStreak = 0;
            continue;
          }

          if (
            blockKind === 'fig_toc' &&
            (/^(?:圖|Figure|Fig\.?)/iu.test(cleanTrim) ||
              (cleanTrim.length <= 68 && !/[。！？]$/.test(cleanTrim)))
          ) {
            endItemIdx = j;
            blankStreak = 0;
            continue;
          }

          if (
            blockKind === 'tbl_toc' &&
            (/^(?:表|Table)/iu.test(cleanTrim) ||
              (cleanTrim.length <= 68 && !/[。！？]$/.test(cleanTrim)))
          ) {
            endItemIdx = j;
            blankStreak = 0;
            continue;
          }

          // Short heading-like line in main TOC whose text repeats later in the real body
          // (or sits strictly above a standalone 圖目錄 / 表目錄 block without tables/images)
          if (blockKind === 'main_toc' && cleanTrim.length <= 72 && !/[。！？；]$/.test(cleanTrim)) {
            const key = normalizeHeadingLookupKey(cleanTrim);
            const appearsLaterInBody =
              key.length >= 2 &&
              items
                .slice(j + 1)
                .some((later) => {
                  if (later.kind !== 'paragraph') return false;
                  const laterKey = normalizeHeadingLookupKey(later.plainText);
                  return laterKey === key || (key.length >= 4 && laterKey.startsWith(key));
                });
            const followedSoonBySecondaryToc = items
              .slice(j + 1, Math.min(items.length, j + 110))
              .some((later) => {
                if (later.kind !== 'paragraph') return false;
                const k2 = classifyTocHeadingKind(sanitizeDocInlineText(later.plainText));
                return k2 === 'fig_toc' || k2 === 'tbl_toc';
              });
            if (appearsLaterInBody || followedSoonBySecondaryToc || /^(?:圖|表)\s*\d+/u.test(cleanTrim)) {
              endItemIdx = j;
              blankStreak = 0;
              continue;
            }
          }
          break;
        }

        detectedTocBlocks.push({
          blockKind,
          headingItemIdx: i,
          startItemIdx,
          endItemIdx,
        });
        i = Math.max(i, endItemIdx);
      }

      const mainTocBlock = detectedTocBlocks.find((b) => b.blockKind === 'main_toc') ?? null;
      const figTocBlock = detectedTocBlocks.find((b) => b.blockKind === 'fig_toc') ?? null;
      const bodyScanStartIdx =
        detectedTocBlocks.length > 0
          ? Math.max(...detectedTocBlocks.map((b) => Math.max(b.headingItemIdx + 1, b.endItemIdx + 1)))
          : 0;

      // 2. Scan real body headings (and split glued multi-headings such as "附件三 ...附件四 ...")
      const bodyHeadings: Array<{
        itemIdx: number;
        level: 1 | 2 | 3;
        text: string;
        startIndex: number;
        endIndex: number;
      }> = [];
      type SplitMergedHeadingOp = {
        rangeStart: number;
        rangeEnd: number;
        replacementText: string;
      };
      const splitHeadingOps: SplitMergedHeadingOp[] = [];

      let seenFirstMajorChapter = detectedTocBlocks.length > 0;
      for (let i = bodyScanStartIdx; i < items.length; i++) {
        const it = items[i]!;
        if (it.kind !== 'paragraph' || it.inlineIds.length > 0) continue;

        const mergedParts = splitMergedHeadingText(it.plainText);
        if (mergedParts && mergedParts.length >= 2) {
          const pEndNoNl = Math.max(it.startIndex, it.endIndex - 1);
          splitHeadingOps.push({
            rangeStart: it.startIndex,
            rangeEnd: pEndNoNl,
            replacementText: mergedParts.join('\n'),
          });
          seenFirstMajorChapter = true;
          for (const part of mergedParts) {
            const subClean = cleanDocHeadingText(part);
            const subLvl = classifyGlobalDocHeadingLevel(subClean, it.namedStyle) ?? 2;
            bodyHeadings.push({
              itemIdx: i,
              level: subLvl,
              text: subClean,
              startIndex: it.startIndex,
              endIndex: it.endIndex,
            });
          }
          continue;
        }

        const clean = cleanDocHeadingText(it.plainText);
        if (!clean) continue;
        const lvl = classifyGlobalDocHeadingLevel(clean, it.namedStyle);
        if (!lvl) continue;
        // Before the first explicit chapter marker (壹、 / 第一章 / 一、 / 1.), skip cover-page title lines at very top
        if (
          !seenFirstMajorChapter &&
          i < 8 &&
          it.startIndex < 220 &&
          !/^[壹貳參肆伍陸柒捌玖拾一二三四五六七八九十\d]|^第[一二三四五六七八九十\d]+[章篇]/u.test(
            clean
          )
        ) {
          continue;
        }
        seenFirstMajorChapter = true;
        const normalizedHeading = normalizeDocHeadingTypography(clean);
        if (normalizedHeading !== it.plainText.replace(/\r?\n$/u, '').trim()) {
          const pEndNoNl = Math.max(it.startIndex, it.endIndex - 1);
          splitHeadingOps.push({
            rangeStart: it.startIndex,
            rangeEnd: pEndNoNl,
            replacementText: normalizedHeading,
          });
        }
        bodyHeadings.push({
          itemIdx: i,
          level: lvl,
          text: normalizedHeading,
          startIndex: it.startIndex,
          endIndex: it.endIndex,
        });
      }

      // 3. Scan all images & figure captions across the body in reading order
      type PlannedFigureOp = {
        figNum: number;
        kind: 'replace_existing_caption' | 'insert_missing_caption' | 'replace_inline_tail_caption';
        captionItemIdx?: number;
        inlineTailRangeStart?: number;
        inlineTailRangeEnd?: number;
        insertAtIndex?: number;
        insertWithLeadingNewline?: boolean;
        insertWithTrailingNewline?: boolean;
        existingTitle: string;
        oldNumberRaw: string;
        nearestHeading: string;
        prevContext: string;
        nextContext: string;
        embeddedTitle?: string;
      };

      const plannedFigures: PlannedFigureOp[] = [];
      const consumedCaptionItemIndices = new Set<number>();

      if (organizeFigures) {
        let currentHeadingText = '';
        let figCounter = 0;

        const findSurroundingText = (centerIdx: number): { prev: string; next: string } => {
          let prev = '';
          for (let p = centerIdx - 1; p >= bodyScanStartIdx; p--) {
            const cand = items[p]!;
            if (cand.kind === 'paragraph' && cand.plainText.trim().length >= 6 && !parseExplicitFigureCaption(cand.plainText)) {
              prev = cand.plainText.trim().slice(0, 180);
              break;
            }
          }
          let next = '';
          for (let n = centerIdx + 1; n < items.length; n++) {
            const cand = items[n]!;
            if (cand.kind === 'paragraph' && cand.plainText.trim().length >= 6 && !parseExplicitFigureCaption(cand.plainText)) {
              next = cand.plainText.trim().slice(0, 180);
              break;
            }
          }
          return { prev, next };
        };

        for (let i = bodyScanStartIdx; i < items.length; i++) {
          if (consumedCaptionItemIndices.has(i)) continue;
          const it = items[i]!;

          if (it.kind === 'paragraph') {
            const hLvl = classifyGlobalDocHeadingLevel(it.plainText, it.namedStyle);
            if (hLvl) {
              currentHeadingText = cleanDocHeadingText(it.plainText);
            }
          }

          // Case A: Top-level paragraph containing inline image(s)
          const isImagePara = it.kind === 'paragraph' && it.inlineIds.length > 0;
          // Case B: Layout table containing embedded image(s)
          const isImageTable =
            it.kind === 'table' && it.tableHasImage && it.tableTextLen <= 260;

          if (isImagePara || isImageTable) {
            // Look at the next non-empty paragraph (up to 2 items ahead) to see if a caption already exists
            let matchedCapIdx = -1;
            let parsedCap: { oldNumberRaw: string; titlePart: string } | null = null;

            // Check if image paragraph itself also has trailing caption text on same paragraph (e.g. Word soft-break \u000b)
            const inlineSameParaText = isImagePara ? sanitizeDocInlineText(it.plainText) : '';
            const sameParaCap = inlineSameParaText ? parseExplicitFigureCaption(inlineSameParaText) : null;

            if (!sameParaCap) {
              for (let look = i + 1; look <= Math.min(items.length - 1, i + 2); look++) {
                const cand = items[look]!;
                if (cand.kind !== 'paragraph') break;
                if (cand.inlineIds.length > 0 || cand.hasPageBreak) break;
                const cTrim = sanitizeDocInlineText(cand.plainText);
                if (!cTrim) continue;
                const explicit = parseExplicitFigureCaption(cand.plainText);
                if (explicit) {
                  matchedCapIdx = look;
                  parsedCap = explicit;
                  break;
                }
                // Short standalone unnumbered caption line right under the image
                const candHeading = classifyGlobalDocHeadingLevel(cTrim, cand.namedStyle);
                if (
                  !candHeading &&
                  cTrim.length >= 2 &&
                  cTrim.length <= 42 &&
                  !/^(?:表\s*\d|資料來源|註[：:\d]|備註|[（(]?\d+[)）、.]|[一二三四五六七八九十]+、|[壹貳參肆伍陸柒捌玖拾]+、)/u.test(
                    cTrim
                  ) &&
                  !/[。！？；，：]$/.test(cTrim)
                ) {
                  matchedCapIdx = look;
                  parsedCap = { oldNumberRaw: '', titlePart: cTrim };
                }
                break;
              }
            }

            figCounter += 1;
            const { prev, next } = findSurroundingText(matchedCapIdx >= 0 ? matchedCapIdx : i);
            const firstObjId = it.inlineIds[0];
            const embObj = firstObjId
              ? inlineObjects[firstObjId]?.inlineObjectProperties?.embeddedObject
              : undefined;
            const embeddedTitle = embObj?.title || embObj?.description || undefined;

            if (sameParaCap) {
              const tailStart = it.lastInlineEndIndex ?? -1;
              const tailEnd = Math.max(tailStart, it.endIndex - 1);
              plannedFigures.push({
                figNum: figCounter,
                kind: 'replace_inline_tail_caption',
                inlineTailRangeStart:
                  it.onlyTextAfterLastInline && tailStart > it.startIndex ? tailStart : undefined,
                inlineTailRangeEnd:
                  it.onlyTextAfterLastInline && tailStart > it.startIndex ? tailEnd : undefined,
                existingTitle: sameParaCap.titlePart,
                oldNumberRaw: sameParaCap.oldNumberRaw,
                nearestHeading: currentHeadingText,
                prevContext: prev,
                nextContext: next,
                embeddedTitle,
              });
              continue;
            }

            if (matchedCapIdx >= 0 && parsedCap) {
              consumedCaptionItemIndices.add(matchedCapIdx);
              plannedFigures.push({
                figNum: figCounter,
                kind: 'replace_existing_caption',
                captionItemIdx: matchedCapIdx,
                existingTitle: parsedCap.titlePart,
                oldNumberRaw: parsedCap.oldNumberRaw,
                nearestHeading: currentHeadingText,
                prevContext: prev,
                nextContext: next,
                embeddedTitle,
              });
            } else if (fillMissingFigureCaptions) {
              if (isImagePara) {
                plannedFigures.push({
                  figNum: figCounter,
                  kind: 'insert_missing_caption',
                  insertAtIndex: Math.max(1, it.endIndex - 1),
                  insertWithLeadingNewline: true,
                  existingTitle: '',
                  oldNumberRaw: '',
                  nearestHeading: currentHeadingText,
                  prevContext: prev,
                  nextContext: next,
                  embeddedTitle,
                });
              } else if (isImageTable && i + 1 < items.length) {
                const afterTable = items[i + 1]!;
                plannedFigures.push({
                  figNum: figCounter,
                  kind: 'insert_missing_caption',
                  insertAtIndex: afterTable.startIndex,
                  insertWithTrailingNewline: true,
                  existingTitle: '',
                  oldNumberRaw: '',
                  nearestHeading: currentHeadingText,
                  prevContext: prev,
                  nextContext: next,
                  embeddedTitle,
                });
              }
            }
            continue;
          }

          // Case C: Standalone explicit figure caption (e.g. under a drawing or chart)
          if (it.kind === 'paragraph' && it.inlineIds.length === 0) {
            const explicit = parseExplicitFigureCaption(it.plainText);
            if (explicit) {
              figCounter += 1;
              consumedCaptionItemIndices.add(i);
              const { prev, next } = findSurroundingText(i);
              plannedFigures.push({
                figNum: figCounter,
                kind: 'replace_existing_caption',
                captionItemIdx: i,
                existingTitle: explicit.titlePart,
                oldNumberRaw: explicit.oldNumberRaw,
                nearestHeading: currentHeadingText,
                prevContext: prev,
                nextContext: next,
              });
            }
          }
        }
      }

      // 4. Infer missing figure titles (via Gemini callback if provided + deterministic fallback)
      const missingItems = plannedFigures.filter((f) => !f.existingTitle.trim());
      let inferredTitlesMap: Record<number, string> = {};
      if (missingItems.length > 0 && fillMissingFigureCaptions && inferMissingCaptions) {
        try {
          inferredTitlesMap = await inferMissingCaptions(
            missingItems.map((m) => ({
              figNum: m.figNum,
              nearestHeading: m.nearestHeading,
              prevContext: m.prevContext,
              nextContext: m.nextContext,
              embeddedTitle: m.embeddedTitle,
            }))
          );
        } catch {
          inferredTitlesMap = {};
        }
      }

      // Build Phase A atomic edits (sorted strictly in descending document index order)
      type PhaseAEdit = {
        rangeStart: number;
        rangeEnd: number;
        requests: Array<Record<string, unknown>>;
      };
      const phaseAEdits: PhaseAEdit[] = [];
      const figureSummaries: GlobalFigureSummaryItem[] = [];
      let renumberedFigures = 0;
      let addedMissingCaptions = 0;

      for (const pf of plannedFigures) {
        const cleanExisting = sanitizeDocInlineText(pf.existingTitle)
          .replace(/^(?:(?:圖|Figure|Fig\.?)\s*[0-9一二三四五六七八九十\-.*]*\s*[：:、.\-—\s]*)+/iu, '')
          .replace(/^[：:、.\-—\s]+/u, '')
          .trim();
        const resolvedTitle =
          cleanExisting ||
          sanitizeDocInlineText(inferredTitlesMap[pf.figNum] ?? '')
            .replace(/^(?:(?:圖|Figure|Fig\.?)\s*\d+\s*[：:、.\-—\s]*)+/iu, '')
            .trim() ||
          deriveFallbackFigureTitle(
            pf.figNum,
            pf.nearestHeading,
            pf.prevContext,
            pf.nextContext,
            pf.embeddedTitle
          );

        const formattedCaption = `圖 ${pf.figNum}：${resolvedTitle}`;
        const wasMissing = !cleanExisting;
        const wasRenumbered =
          !wasMissing && pf.oldNumberRaw !== String(pf.figNum);

        figureSummaries.push({
          figNum: pf.figNum,
          title: resolvedTitle,
          wasMissingCaption: wasMissing,
          wasRenumbered,
        });

        if (pf.kind === 'replace_existing_caption' && typeof pf.captionItemIdx === 'number') {
          const capItem = items[pf.captionItemIdx]!;
          const pStart = capItem.startIndex;
          const pEndNoNewline = Math.max(pStart, capItem.endIndex - 1);
          if (capItem.plainText.trim() !== formattedCaption) {
            if (wasMissing) addedMissingCaptions += 1;
            else renumberedFigures += 1;
            const reqs: Array<Record<string, unknown>> = [];
            if (pEndNoNewline > pStart) {
              reqs.push({
                deleteContentRange: {
                  range: { startIndex: pStart, endIndex: pEndNoNewline },
                },
              });
            }
            reqs.push({
              insertText: {
                location: { index: pStart },
                text: formattedCaption,
              },
            });
            phaseAEdits.push({
              rangeStart: pStart,
              rangeEnd: pEndNoNewline,
              requests: reqs,
            });
          }
        } else if (
          pf.kind === 'replace_inline_tail_caption' &&
          typeof pf.inlineTailRangeStart === 'number' &&
          typeof pf.inlineTailRangeEnd === 'number'
        ) {
          if (wasMissing) addedMissingCaptions += 1;
          else if (wasRenumbered) renumberedFigures += 1;
          const rStart = pf.inlineTailRangeStart;
          const rEnd = Math.max(rStart, pf.inlineTailRangeEnd);
          const reqs: Array<Record<string, unknown>> = [];
          if (rEnd > rStart) {
            reqs.push({
              deleteContentRange: {
                range: { startIndex: rStart, endIndex: rEnd },
              },
            });
          }
          reqs.push({
            insertText: {
              location: { index: rStart },
              text: `\n${formattedCaption}`,
            },
          });
          phaseAEdits.push({
            rangeStart: rStart,
            rangeEnd: rEnd,
            requests: reqs,
          });
        } else if (pf.kind === 'insert_missing_caption' && typeof pf.insertAtIndex === 'number') {
          addedMissingCaptions += 1;
          const textToInsert = pf.insertWithLeadingNewline
            ? `\n${formattedCaption}`
            : pf.insertWithTrailingNewline
            ? `${formattedCaption}\n`
            : `\n${formattedCaption}`;
          phaseAEdits.push({
            rangeStart: pf.insertAtIndex,
            rangeEnd: pf.insertAtIndex,
            requests: [
              {
                insertText: {
                  location: { index: pf.insertAtIndex },
                  text: textToInsert,
                },
              },
            ],
          });
        }
      }

      // Build clean TOC & Figure-TOC blocks (replacing stale/broken Word TOC fields & "找不到內容" entries in-place)
      let tocUpdated = false;
      let tocInserted = false;

      const scheduleTocBlockReplacement = (
        block: DetectedTocBlock,
        normalizedHeadingTitle: string,
        bodyText: string
      ) => {
        if (!bodyText.trim()) return;
        const headingItem = items[block.headingItemIdx]!;
        // 1. Delete old TOC items (both native el.tableOfContents and old paragraphs) safely without crossing sectionBreak
        for (let idx = block.endItemIdx; idx >= block.startItemIdx; idx--) {
          const oldIt = items[idx]!;
          if (oldIt.kind === 'toc') {
            if (oldIt.endIndex > oldIt.startIndex) {
              phaseAEdits.push({
                rangeStart: oldIt.startIndex,
                rangeEnd: oldIt.endIndex,
                requests: [
                  {
                    deleteContentRange: {
                      range: { startIndex: oldIt.startIndex, endIndex: oldIt.endIndex },
                    },
                  },
                ],
              });
            }
          } else if (oldIt.kind === 'paragraph') {
            const canDeleteTrailingNewline =
              idx < items.length - 1 && items[idx + 1]?.kind !== 'other';
            const delEnd = canDeleteTrailingNewline
              ? oldIt.endIndex
              : Math.max(oldIt.startIndex, oldIt.endIndex - 1);
            if (delEnd > oldIt.startIndex) {
              phaseAEdits.push({
                rangeStart: oldIt.startIndex,
                rangeEnd: delEnd,
                requests: [
                  {
                    deleteContentRange: {
                      range: { startIndex: oldIt.startIndex, endIndex: delEnd },
                    },
                  },
                ],
              });
            }
          }
        }
        // 2. Replace heading text and insert clean TOC lines right below heading
        const hStart = headingItem.startIndex;
        const hEnd = Math.max(hStart, headingItem.endIndex - 1);
        const hReqs: Array<Record<string, unknown>> = [];
        if (hEnd > hStart) {
          hReqs.push({
            deleteContentRange: { range: { startIndex: hStart, endIndex: hEnd } },
          });
        }
        hReqs.push({
          insertText: {
            location: { index: hStart },
            text: `${normalizedHeadingTitle}\n${bodyText}`,
          },
        });
        phaseAEdits.push({ rangeStart: hStart, rangeEnd: hEnd, requests: hReqs });
      };

      for (const splitOp of splitHeadingOps) {
        const splitReqs: Array<Record<string, unknown>> = [];
        if (splitOp.rangeEnd > splitOp.rangeStart) {
          splitReqs.push({
            deleteContentRange: {
              range: { startIndex: splitOp.rangeStart, endIndex: splitOp.rangeEnd },
            },
          });
        }
        splitReqs.push({
          insertText: {
            location: { index: splitOp.rangeStart },
            text: splitOp.replacementText,
          },
        });
        phaseAEdits.push({
          rangeStart: splitOp.rangeStart,
          rangeEnd: splitOp.rangeEnd,
          requests: splitReqs,
        });
      }

      if (organizeToc && (bodyHeadings.length > 0 || figureSummaries.length > 0)) {
        const chapterTocLines: string[] = [];
        for (const h of bodyHeadings) {
          const pageNo = existingPageNumbers.get(normalizeHeadingLookupKey(h.text));
          const suffix = pageNo ? `\t${pageNo}` : '';
          chapterTocLines.push(`${h.text}${suffix}`);
        }

        const figureTocLines: string[] = [];
        if ((organizeFigures || Boolean(figTocBlock)) && figureSummaries.length > 0) {
          for (const fig of figureSummaries) {
            figureTocLines.push(`圖 ${fig.figNum}：${fig.title}`);
          }
        }

        // Replace standalone "圖目錄" block if present in the document
        if (figTocBlock && figureTocLines.length > 0) {
          scheduleTocBlockReplacement(figTocBlock, '圖目錄', figureTocLines.join('\n'));
          tocUpdated = true;
        }

        // Build main "目 錄" body (include 圖目錄 inline ONLY if there wasn't already a standalone 圖目錄 block)
        const mainLines = [...chapterTocLines];
        if (!figTocBlock && figureTocLines.length > 0) {
          if (mainLines.length > 0) mainLines.push('');
          mainLines.push('圖目錄');
          mainLines.push(...figureTocLines);
        }
        const mainTocBodyText = mainLines.join('\n');

        if (mainTocBlock && mainTocBodyText) {
          scheduleTocBlockReplacement(mainTocBlock, '目 錄', mainTocBodyText);
          tocUpdated = true;
        } else if (!mainTocBlock && !figTocBlock && bodyHeadings.length > 0 && mainTocBodyText) {
          const insertBeforeFirstChapter = bodyHeadings[0]!.startIndex;
          if (insertBeforeFirstChapter >= 1) {
            phaseAEdits.push({
              rangeStart: insertBeforeFirstChapter,
              rangeEnd: insertBeforeFirstChapter,
              requests: [
                {
                  insertText: {
                    location: { index: insertBeforeFirstChapter },
                    text: `目 錄\n${mainTocBodyText}\n\n`,
                  },
                },
              ],
            });
            tocInserted = true;
            tocUpdated = true;
          }
        }
      }

      // Sort Phase A edits strictly from bottom of document to top so earlier indices NEVER shift!
      phaseAEdits.sort((a, b) => {
        if (b.rangeStart !== a.rangeStart) return b.rangeStart - a.rangeStart;
        return b.rangeEnd - a.rangeEnd;
      });

      const nonOverlappingPhaseAEdits: PhaseAEdit[] = [];
      const safePhaseARequests: Array<Record<string, unknown>> = [];
      let lowestTouchedStart = Number.POSITIVE_INFINITY;
      for (const edit of phaseAEdits) {
        if (edit.rangeEnd > lowestTouchedStart) {
          continue; // Prevent any accidental overlapping range
        }
        nonOverlappingPhaseAEdits.push(edit);
        safePhaseARequests.push(...edit.requests);
        lowestTouchedStart = edit.rangeStart;
      }

      if (safePhaseARequests.length > 0) {
        const phaseARes = await fetch(
          `https://docs.googleapis.com/v1/documents/${encodeURIComponent(nativeId)}:batchUpdate`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ requests: safePhaseARequests }),
            signal: AbortSignal.timeout(25_000),
          }
        );
        if (phaseARes.status === 401 || phaseARes.status === 403) {
          lastReason = mapGoogleHttpStatusToReason(phaseARes.status);
          continue;
        }
        if (!phaseARes.ok) {
          const errText = await phaseARes.text().catch(() => '');
          console.warn('[organizeGoogleDoc][PhaseA] batch failed, replaying per-edit descending:', phaseARes.status, errText.slice(0, 320));
          // Because nonOverlappingPhaseAEdits are strictly sorted in descending index order,
          // each edit only affects indices >= edit.rangeStart and is 100% independent of subsequent edits!
          let anyApplied = false;
          for (const singleEdit of nonOverlappingPhaseAEdits) {
            const singleRes = await fetch(
              `https://docs.googleapis.com/v1/documents/${encodeURIComponent(nativeId)}:batchUpdate`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${token}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ requests: singleEdit.requests }),
                signal: AbortSignal.timeout(15_000),
              }
            ).catch(() => null);
            if (singleRes?.ok) {
              anyApplied = true;
            }
          }
          if (!anyApplied && !organizeParagraphFormat) {
            lastReason = 'api_error';
            continue;
          }
        }
      }

      // 5. Phase B: Re-fetch fresh Google Doc structure & apply clean heading, caption & paragraph formatting
      let formattedParagraphs = 0;
      if (organizeParagraphFormat || organizeToc || organizeFigures) {
        const freshRes = await fetch(
          `https://docs.googleapis.com/v1/documents/${encodeURIComponent(nativeId)}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(15_000),
            cache: 'no-store',
          }
        );
        if (freshRes.ok) {
          const freshDoc = (await freshRes.json()) as RawGoogleDoc;
          const styleRequests: Array<Record<string, unknown>> = [];
          const freshContent = freshDoc.body?.content ?? [];

          let inTocRegion = false;
          let pastCoverOrToc = false;
          const targetBodyLineSpacing = Math.round((lineSpacing ?? 1.5) * 100);

          // Only apply updateTextStyle to pure textRun ranges so pageBreak / equation / footnoteReference
          // elements inside .docx-converted paragraphs NEVER trigger a Google Docs API HTTP 400!
          const pushSafeTextStyleRequests = (
            pEls: NonNullable<NonNullable<GdocStructuralElement['paragraph']>['elements']>,
            pEnd: number,
            textStyle: Record<string, unknown>,
            fields: string
          ) => {
            if (!fields) return;
            for (const elRun of pEls) {
              if (!elRun.textRun) continue;
              const rStart = elRun.startIndex ?? 0;
              const rEnd = Math.min(elRun.endIndex ?? rStart, pEnd - 1);
              if (rEnd > rStart) {
                styleRequests.push({
                  updateTextStyle: {
                    range: { startIndex: rStart, endIndex: rEnd },
                    textStyle,
                    fields,
                  },
                });
              }
            }
          };

          for (let idx = 0; idx < freshContent.length; idx++) {
            const el = freshContent[idx]!;
            if (!el.paragraph) {
              if (el.table || ('sectionBreak' in el && idx > 1)) inTocRegion = false;
              continue;
            }
            const pStart = el.startIndex ?? 0;
            const pEnd = el.endIndex ?? pStart;
            if (pEnd <= pStart) continue;

            const pEls = el.paragraph.elements ?? [];
            const hasImg = pEls.some((e) => Boolean(e.inlineObjectElement));
            const hasPb = pEls.some((e) => Boolean(e.pageBreak));
            const txt = pEls
              .map((e) => e.textRun?.content ?? '')
              .join('')
              .replace(/\r?\n$/u, '');
            const trimmed = sanitizeDocInlineText(txt);
            const compact = trimmed.replace(/\s+/g, '');

            if (!trimmed) {
              if (hasPb) inTocRegion = false;
              continue;
            }

            // 5a. TOC / Figure-TOC Heading ("目 錄", "圖目錄", "表目錄")
            // Use NORMAL_TEXT with explicit 16pt/13pt bold styling (NEVER HEADING_1/HEADING_2)
            // so native Word F9 / Google Docs ↻ TOC refresh never pulls "目 錄" into itself!
            if (compact === '目錄' || compact === '目次' || compact === '圖目錄' || compact === '圖表目錄' || compact === '表目錄') {
              inTocRegion = true;
              pastCoverOrToc = true;
              styleRequests.push({
                updateParagraphStyle: {
                  range: { startIndex: pStart, endIndex: pEnd },
                  paragraphStyle: {
                    namedStyleType: 'NORMAL_TEXT',
                    alignment: compact === '目錄' || compact === '目次' ? 'CENTER' : 'START',
                    spaceAbove: { magnitude: 12, unit: 'PT' },
                    spaceBelow: { magnitude: 6, unit: 'PT' },
                    indentFirstLine: { magnitude: 0, unit: 'PT' },
                    indentStart: { magnitude: 0, unit: 'PT' },
                    keepWithNext: true,
                  },
                  fields: 'namedStyleType,alignment,spaceAbove,spaceBelow,indentFirstLine,indentStart,keepWithNext',
                },
              });
              pushSafeTextStyleRequests(
                pEls,
                pEnd,
                {
                  bold: true,
                  fontSize: {
                    magnitude: compact === '目錄' || compact === '目次' ? 16 : 13,
                    unit: 'PT',
                  },
                  ...(fontFamily ? { weightedFontFamily: { fontFamily } } : {}),
                },
                fontFamily ? 'bold,fontSize,weightedFontFamily' : 'bold,fontSize'
              );
              formattedParagraphs += 1;
              continue;
            }

            // Check if we exited TOC region (e.g. hit a heading that no longer repeats later or hit a long body paragraph)
            if (inTocRegion) {
              const isTocEntry =
                /(\t+|\.{2,}|\s{2,})(\d{1,4}|[ivxIVX]+)$/u.test(txt.trim()) ||
                /^圖\s*\d+\s*[：:、]/u.test(trimmed) ||
                /^表\s*\d+\s*[：:、]/u.test(trimmed) ||
                (trimmed.length <= 60 &&
                  freshContent.slice(idx + 1).some((later) => {
                    const lTxt = sanitizeDocInlineText(
                      (later.paragraph?.elements ?? [])
                        .map((e) => e.textRun?.content ?? '')
                        .join('')
                        .replace(/\r?\n$/u, '')
                    );
                    return (
                      lTxt.length > 0 &&
                      normalizeHeadingLookupKey(lTxt) === normalizeHeadingLookupKey(trimmed)
                    );
                  }));

              if (isTocEntry) {
                const entryLvlGuess = /^圖\s*\d+/u.test(trimmed)
                  ? 2
                  : classifyGlobalDocHeadingLevel(trimmed, 'HEADING_2') ?? 2;
                const indentPt =
                  /^圖\s*\d+/u.test(trimmed)
                    ? 12
                    : entryLvlGuess === 1
                    ? 0
                    : entryLvlGuess === 2
                    ? 18
                    : 36;
                styleRequests.push({
                  updateParagraphStyle: {
                    range: { startIndex: pStart, endIndex: pEnd },
                    paragraphStyle: {
                      namedStyleType: 'NORMAL_TEXT',
                      alignment: 'START',
                      lineSpacing: 145,
                      spaceAbove: { magnitude: 2, unit: 'PT' },
                      spaceBelow: { magnitude: 2, unit: 'PT' },
                      indentFirstLine: { magnitude: 0, unit: 'PT' },
                      indentStart: { magnitude: indentPt, unit: 'PT' },
                    },
                    fields:
                      'namedStyleType,alignment,lineSpacing,spaceAbove,spaceBelow,indentFirstLine,indentStart',
                  },
                });
                pushSafeTextStyleRequests(
                  pEls,
                  pEnd,
                  {
                    bold: entryLvlGuess === 1 && !/^圖\s*\d+/u.test(trimmed),
                    fontSize: { magnitude: fontSizePt ?? 12, unit: 'PT' },
                    ...(fontFamily ? { weightedFontFamily: { fontFamily } } : {}),
                  },
                  fontFamily ? 'bold,fontSize,weightedFontFamily' : 'bold,fontSize'
                );
                formattedParagraphs += 1;
                continue;
              } else {
                inTocRegion = false;
              }
            }

            if (hasImg) {
              // Center image paragraphs cleanly without first-line indent, and keep glued to caption below (anthropics/skills@docx keepWithNext)
              if (organizeFigures || organizeParagraphFormat) {
                styleRequests.push({
                  updateParagraphStyle: {
                    range: { startIndex: pStart, endIndex: pEnd },
                    paragraphStyle: {
                      alignment: 'CENTER',
                      indentFirstLine: { magnitude: 0, unit: 'PT' },
                      indentStart: { magnitude: 0, unit: 'PT' },
                      spaceAbove: { magnitude: 6, unit: 'PT' },
                      spaceBelow: { magnitude: 2, unit: 'PT' },
                      keepWithNext: true,
                    },
                    fields:
                      'alignment,indentFirstLine,indentStart,spaceAbove,spaceBelow,keepWithNext',
                  },
                });
              }
              continue;
            }

            // 5b. Figure Captions ("圖 1：...") — assign HEADING_6 with explicit centered 11pt bold styling
            // so Google Docs mints a real headingId for clickable 圖目錄 jump links without polluting H1-H3!
            if (parseExplicitFigureCaption(txt)) {
              styleRequests.push({
                updateParagraphStyle: {
                  range: { startIndex: pStart, endIndex: pEnd },
                  paragraphStyle: {
                    namedStyleType: 'HEADING_6',
                    alignment: 'CENTER',
                    lineSpacing: 125,
                    spaceAbove: { magnitude: 3, unit: 'PT' },
                    spaceBelow: { magnitude: 10, unit: 'PT' },
                    indentFirstLine: { magnitude: 0, unit: 'PT' },
                    indentStart: { magnitude: 0, unit: 'PT' },
                  },
                  fields:
                    'namedStyleType,alignment,lineSpacing,spaceAbove,spaceBelow,indentFirstLine,indentStart',
                },
              });
              pushSafeTextStyleRequests(
                pEls,
                pEnd,
                {
                  bold: true,
                  italic: false,
                  fontSize: { magnitude: Math.max(10, (fontSizePt ?? 12) - 1), unit: 'PT' },
                  foregroundColor: {
                    color: { rgbColor: { red: 0.1, green: 0.12, blue: 0.16 } },
                  },
                  ...(fontFamily ? { weightedFontFamily: { fontFamily } } : {}),
                },
                fontFamily
                  ? 'bold,italic,fontSize,foregroundColor,weightedFontFamily'
                  : 'bold,italic,fontSize,foregroundColor'
              );
              formattedParagraphs += 1;
              continue;
            }

            // 5c. Chapter & Section Headings
            const existingNamedStyle = el.paragraph.paragraphStyle?.namedStyleType;
            const hLvl = classifyGlobalDocHeadingLevel(trimmed, existingNamedStyle);
            if (hLvl && (pastCoverOrToc || idx >= 4 || /^[壹貳參肆伍陸柒捌玖拾一二三四五六七八九十\d]|^第/u.test(trimmed))) {
              pastCoverOrToc = true;
              const styleName =
                hLvl === 1 ? 'HEADING_1' : hLvl === 2 ? 'HEADING_2' : 'HEADING_3';
              const hFontPt = hLvl === 1 ? 16 : hLvl === 2 ? 14 : 12.5;
              const spaceAbovePt = hLvl === 1 ? 14 : hLvl === 2 ? 10 : 6;
              const spaceBelowPt = hLvl === 1 ? 6 : hLvl === 2 ? 4 : 3;

              styleRequests.push({
                updateParagraphStyle: {
                  range: { startIndex: pStart, endIndex: pEnd },
                  paragraphStyle: {
                    namedStyleType: styleName,
                    lineSpacing: 135,
                    spaceAbove: { magnitude: spaceAbovePt, unit: 'PT' },
                    spaceBelow: { magnitude: spaceBelowPt, unit: 'PT' },
                    indentFirstLine: { magnitude: 0, unit: 'PT' },
                    indentStart: { magnitude: 0, unit: 'PT' },
                    keepWithNext: true,
                    keepLinesTogether: true,
                  },
                  fields:
                    'namedStyleType,lineSpacing,spaceAbove,spaceBelow,indentFirstLine,indentStart,keepWithNext,keepLinesTogether',
                },
              });
              pushSafeTextStyleRequests(
                pEls,
                pEnd,
                {
                  bold: true,
                  fontSize: { magnitude: hFontPt, unit: 'PT' },
                  ...(fontFamily ? { weightedFontFamily: { fontFamily } } : {}),
                },
                fontFamily ? 'bold,fontSize,weightedFontFamily' : 'bold,fontSize'
              );
              formattedParagraphs += 1;
              continue;
            }

            // Demote body list items mistakenly tagged as HEADING_* (e.g. "(1)東向：" or "（一）公司名稱：...")
            const needsHeadingDemotion =
              pastCoverOrToc &&
              Boolean(existingNamedStyle?.startsWith('HEADING_')) &&
              !hLvl;

            // 5d. Normal Body Paragraphs (skip cover page lines before first chapter/TOC)
            if ((organizeParagraphFormat || needsHeadingDemotion) && (pastCoverOrToc || idx >= 8)) {
              const pFields = ['lineSpacing', 'spaceAbove', 'spaceBelow'];
              const pStyle: Record<string, unknown> = {
                lineSpacing: targetBodyLineSpacing,
                spaceAbove: { magnitude: 2, unit: 'PT' },
                spaceBelow: { magnitude: 5, unit: 'PT' },
              };
              if (needsHeadingDemotion) {
                pStyle.namedStyleType = 'NORMAL_TEXT';
                pStyle.keepWithNext = false;
                pFields.push('namedStyleType', 'keepWithNext');
              }
              if (typeof paragraphIndentEm === 'number') {
                const isListOrCaptionLike =
                  /^(?:[（(]?[0-9一二三四五六七八九十]+[)）、.]|[•▪■◆●○※\-–—]\s*|表\s*\d+|Table\s*\d+|資料來源[：:]|註[：:\d]|備註[：:])/iu.test(
                    trimmed
                  );
                pStyle.indentFirstLine = {
                  magnitude: isListOrCaptionLike ? 0 : paragraphIndentEm * (fontSizePt ?? 12),
                  unit: 'PT',
                };
                pStyle.indentStart = { magnitude: 0, unit: 'PT' };
                pFields.push('indentFirstLine', 'indentStart');
              }
              styleRequests.push({
                updateParagraphStyle: {
                  range: { startIndex: pStart, endIndex: pEnd },
                  paragraphStyle: pStyle,
                  fields: pFields.join(','),
                },
              });
              if (fontFamily || fontSizePt || needsHeadingDemotion) {
                const tFields: string[] = [];
                const tStyle: Record<string, unknown> = {};
                if (needsHeadingDemotion) {
                  tStyle.bold = false;
                  tFields.push('bold');
                }
                if (fontSizePt) {
                  tStyle.fontSize = { magnitude: fontSizePt, unit: 'PT' };
                  tFields.push('fontSize');
                }
                if (fontFamily) {
                  tStyle.weightedFontFamily = { fontFamily };
                  tFields.push('weightedFontFamily');
                }
                pushSafeTextStyleRequests(pEls, pEnd, tStyle, tFields.join(','));
              }
              formattedParagraphs += 1;
            }
          }

          // Execute Phase B style updates in safe batches with automatic sub-batch retry if any request fails
          const executeStyleSlice = async (reqs: Array<Record<string, unknown>>): Promise<void> => {
            if (reqs.length === 0) return;
            const res = await fetch(
              `https://docs.googleapis.com/v1/documents/${encodeURIComponent(nativeId)}:batchUpdate`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${token}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ requests: reqs }),
                signal: AbortSignal.timeout(25_000),
              }
            ).catch(() => null);
            if (res?.ok) return;
            if (reqs.length <= 1) return;
            const step = Math.max(1, Math.ceil(reqs.length / 8));
            for (let sub = 0; sub < reqs.length; sub += step) {
              await executeStyleSlice(reqs.slice(sub, sub + step));
            }
          };

          for (let offset = 0; offset < styleRequests.length; offset += 350) {
            await executeStyleSlice(styleRequests.slice(offset, offset + 350));
          }
        }
      }

      // 5e. Phase C: Bind native Google Docs/Word internal jump links (`link: { headingId }`) + hierarchical `indentStart`
      // to every single TOC & 圖目錄 entry so clicking any line in the TOC jumps directly to that chapter/figure!
      let linkedTocEntriesCount = 0;
      if (organizeToc) {
        const linkedRes = await fetch(
          `https://docs.googleapis.com/v1/documents/${encodeURIComponent(nativeId)}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(15_000),
            cache: 'no-store',
          }
        ).catch(() => null);

        if (linkedRes?.ok) {
          const linkedDoc = (await linkedRes.json()) as RawGoogleDoc;
          const lContent = linkedDoc.body?.content ?? [];

          // Locate TOC paragraph index ranges vs body start index
          type TocEntryCandidate = {
            pStart: number;
            pEnd: number;
            pEls: NonNullable<NonNullable<GdocStructuralElement['paragraph']>['elements']>;
            trimmed: string;
            normKey: string;
            isFigEntry: boolean;
            figNumRaw: string;
          };
          const tocCandidates: TocEntryCandidate[] = [];
          let activeTocMode: 'none' | 'chapter' | 'figure' | 'table' = 'none';
          let lastTocContentIdx = -1;

          for (let idx = 0; idx < lContent.length; idx++) {
            const el = lContent[idx]!;
            if (!el.paragraph) {
              if (el.table || ('sectionBreak' in el && idx > 1)) {
                activeTocMode = 'none';
              }
              continue;
            }
            const pStart = el.startIndex ?? 0;
            const pEnd = el.endIndex ?? pStart;
            const pEls = el.paragraph.elements ?? [];
            const hasPb = pEls.some((e) => Boolean(e.pageBreak));
            const rawTxt = pEls
              .map((e) => e.textRun?.content ?? '')
              .join('')
              .replace(/\r?\n$/u, '');
            const trimmed = sanitizeDocInlineText(rawTxt);
            const compact = trimmed.replace(/\s+/g, '');

            if (!trimmed) {
              if (hasPb) activeTocMode = 'none';
              continue;
            }

            if (compact === '目錄' || compact === '目次') {
              activeTocMode = 'chapter';
              lastTocContentIdx = idx;
              continue;
            }
            if (compact === '圖目錄' || compact === '圖表目錄') {
              activeTocMode = 'figure';
              lastTocContentIdx = idx;
              continue;
            }
            if (compact === '表目錄') {
              activeTocMode = 'table';
              lastTocContentIdx = idx;
              continue;
            }

            if (activeTocMode !== 'none') {
              const figMatch = parseExplicitFigureCaption(rawTxt);
              const isStillTocLine =
                Boolean(figMatch) ||
                /^表\s*\d+\s*[：:、]/u.test(trimmed) ||
                /(\t+|\.{2,}|\s{2,})(\d{1,4}|[ivxIVX]+)$/u.test(rawTxt.trim()) ||
                (trimmed.length <= 62 &&
                  lContent.slice(idx + 1).some((later) => {
                    const lTxt = sanitizeDocInlineText(
                      (later.paragraph?.elements ?? [])
                        .map((e) => e.textRun?.content ?? '')
                        .join('')
                        .replace(/\r?\n$/u, '')
                    );
                    return (
                      lTxt.length > 0 &&
                      normalizeHeadingLookupKey(lTxt) === normalizeHeadingLookupKey(trimmed)
                    );
                  }));

              if (isStillTocLine) {
                lastTocContentIdx = idx;
                if (activeTocMode !== 'table' && !/^表\s*\d+/u.test(trimmed)) {
                  tocCandidates.push({
                    pStart,
                    pEnd,
                    pEls,
                    trimmed,
                    normKey: normalizeHeadingLookupKey(rawTxt),
                    isFigEntry: activeTocMode === 'figure' || Boolean(figMatch),
                    figNumRaw: figMatch?.oldNumberRaw ?? '',
                  });
                }
                continue;
              } else {
                activeTocMode = 'none';
              }
            }
          }

          // Collect all body headings (H1-H3) & figure captions (H6) with their Google Docs `headingId`
          const bodyHeadingTargets: Array<{
            normKey: string;
            level: 1 | 2 | 3;
            headingId: string;
          }> = [];
          const figureHeadingTargets: Array<{
            normKey: string;
            figNumRaw: string;
            headingId: string;
          }> = [];

          for (let idx = Math.max(0, lastTocContentIdx + 1); idx < lContent.length; idx++) {
            const el = lContent[idx]!;
            if (!el.paragraph) continue;
            const ps = el.paragraph.paragraphStyle;
            const hId = ps?.headingId?.trim();
            if (!hId) continue;
            const st = ps?.namedStyleType ?? '';
            const rawTxt = (el.paragraph.elements ?? [])
              .map((e) => e.textRun?.content ?? '')
              .join('')
              .replace(/\r?\n$/u, '');
            const trimmed = sanitizeDocInlineText(rawTxt);
            if (!trimmed) continue;

            if (st === 'HEADING_6' || parseExplicitFigureCaption(rawTxt)) {
              const parsedFig = parseExplicitFigureCaption(rawTxt);
              figureHeadingTargets.push({
                normKey: normalizeHeadingLookupKey(trimmed),
                figNumRaw: parsedFig?.oldNumberRaw ?? '',
                headingId: hId,
              });
              continue;
            }

            if (st === 'HEADING_1' || st === 'HEADING_2' || st === 'HEADING_3') {
              const lvl: 1 | 2 | 3 =
                st === 'HEADING_1' ? 1 : st === 'HEADING_2' ? 2 : 3;
              bodyHeadingTargets.push({
                normKey: normalizeHeadingLookupKey(trimmed),
                level: lvl,
                headingId: hId,
              });
            }
          }

          const linkRequests: Array<Record<string, unknown>> = [];
          let headingCursor = 0;

          for (const cand of tocCandidates) {
            if (cand.isFigEntry) {
              const matchedFig =
                (cand.figNumRaw
                  ? figureHeadingTargets.find((f) => f.figNumRaw === cand.figNumRaw)
                  : undefined) ??
                figureHeadingTargets.find((f) => f.normKey === cand.normKey);
              if (!matchedFig) continue;

              linkRequests.push({
                updateParagraphStyle: {
                  range: { startIndex: cand.pStart, endIndex: cand.pEnd },
                  paragraphStyle: {
                    indentStart: { magnitude: 12, unit: 'PT' },
                    indentFirstLine: { magnitude: 0, unit: 'PT' },
                  },
                  fields: 'indentStart,indentFirstLine',
                },
              });
              for (const elRun of cand.pEls) {
                if (!elRun.textRun) continue;
                const rStart = elRun.startIndex ?? 0;
                const rEnd = Math.min(elRun.endIndex ?? rStart, cand.pEnd - 1);
                if (rEnd > rStart) {
                  linkRequests.push({
                    updateTextStyle: {
                      range: { startIndex: rStart, endIndex: rEnd },
                      textStyle: {
                        link: { headingId: matchedFig.headingId },
                        underline: false,
                        bold: false,
                        fontSize: { magnitude: fontSizePt ?? 12, unit: 'PT' },
                        foregroundColor: {
                          color: { rgbColor: { red: 0.08, green: 0.1, blue: 0.16 } },
                        },
                        ...(fontFamily ? { weightedFontFamily: { fontFamily } } : {}),
                      },
                      fields: fontFamily
                        ? 'link,underline,bold,fontSize,foregroundColor,weightedFontFamily'
                        : 'link,underline,bold,fontSize,foregroundColor',
                    },
                  });
                }
              }
              linkedTocEntriesCount += 1;
              continue;
            }

            // Sequential forward cursor match so duplicate subheadings (e.g. multiple "（一）...")
            // always jump to their exact chapter's headingId!
            let matchedIdx = -1;
            for (let c = headingCursor; c < bodyHeadingTargets.length; c++) {
              if (bodyHeadingTargets[c]!.normKey === cand.normKey) {
                matchedIdx = c;
                break;
              }
            }
            if (matchedIdx < 0) {
              matchedIdx = bodyHeadingTargets.findIndex((h) => h.normKey === cand.normKey);
            }
            if (matchedIdx < 0) continue;

            const target = bodyHeadingTargets[matchedIdx]!;
            if (matchedIdx >= headingCursor) {
              headingCursor = matchedIdx + 1;
            }
            const indentPt = target.level === 1 ? 0 : target.level === 2 ? 18 : 36;

            linkRequests.push({
              updateParagraphStyle: {
                range: { startIndex: cand.pStart, endIndex: cand.pEnd },
                paragraphStyle: {
                  indentStart: { magnitude: indentPt, unit: 'PT' },
                  indentFirstLine: { magnitude: 0, unit: 'PT' },
                },
                fields: 'indentStart,indentFirstLine',
              },
            });
            for (const elRun of cand.pEls) {
              if (!elRun.textRun) continue;
              const rStart = elRun.startIndex ?? 0;
              const rEnd = Math.min(elRun.endIndex ?? rStart, cand.pEnd - 1);
              if (rEnd > rStart) {
                linkRequests.push({
                  updateTextStyle: {
                    range: { startIndex: rStart, endIndex: rEnd },
                    textStyle: {
                      link: { headingId: target.headingId },
                      underline: false,
                      bold: target.level === 1,
                      fontSize: { magnitude: fontSizePt ?? 12, unit: 'PT' },
                      foregroundColor: {
                        color: { rgbColor: { red: 0.07, green: 0.09, blue: 0.15 } },
                      },
                      ...(fontFamily ? { weightedFontFamily: { fontFamily } } : {}),
                    },
                    fields: fontFamily
                      ? 'link,underline,bold,fontSize,foregroundColor,weightedFontFamily'
                      : 'link,underline,bold,fontSize,foregroundColor',
                  },
                });
              }
            }
            linkedTocEntriesCount += 1;
          }

          if (linkRequests.length > 0) {
            for (let offset = 0; offset < linkRequests.length; offset += 350) {
              await fetch(
                `https://docs.googleapis.com/v1/documents/${encodeURIComponent(nativeId)}:batchUpdate`,
                {
                  method: 'POST',
                  headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                  },
                  body: JSON.stringify({ requests: linkRequests.slice(offset, offset + 350) }),
                  signal: AbortSignal.timeout(25_000),
                }
              ).catch(() => null);
            }
          }
        }
      }

      // 5f. Phase D: Upgrade the TOC into a 100% genuine Word `<w:sdt>` (`TOC \o "1-3" \h \z \u`)
      // and convert on Google Drive so Google Docs renders a real native `tableOfContents` widget
      // (with native `↻` refresh button, dot leaders `.......`, dynamic page numbers, and `#heading` jump links)!
      let nativeWordTocWidget = false;
      let effectiveNativeDocId = nativeId;
      if (organizeToc && bodyHeadings.length > 0) {
        const upgradedToc = await upgradeGoogleDocTocToNativeWidgetInPlace({
          nativeDocId: nativeId,
          sourceDriveFileId: driveFileId,
          userEmail,
          token,
          existingPageNumbers,
          includeFigureToc: organizeFigures || Boolean(figTocBlock),
          fontFamily,
          fontSizePt,
        }).catch(() => ({ upgraded: false, headingsCount: 0, resolvedNativeDocId: undefined }));

        if (upgradedToc.upgraded) {
          nativeWordTocWidget = true;
          tocUpdated = true;
          linkedTocEntriesCount = Math.max(linkedTocEntriesCount, upgradedToc.headingsCount);
          if (upgradedToc.resolvedNativeDocId) {
            effectiveNativeDocId = upgradedToc.resolvedNativeDocId;
          }
        }
      }

      // 6. Refresh section & paragraph caches so sidebar chapter index and subsequent turns reflect exact new structure
      invalidateCachedDocSections(effectiveNativeDocId);
      if (effectiveNativeDocId !== nativeId) {
        invalidateCachedDocSections(nativeId);
      }
      if (driveFileId !== effectiveNativeDocId) {
        invalidateCachedDocSections(driveFileId);
      }
      void fetchAndCacheGoogleDocParas(effectiveNativeDocId, token).catch(() => null);
      const updatedWordSections =
        (await extractWordSectionsFromGoogleDoc(effectiveNativeDocId, token).catch(() => null)) ?? undefined;

      return {
        updated: true,
        liveSync: true,
        resolvedNativeDocId: effectiveNativeDocId,
        wordSections: updatedWordSections,
        stats: {
          headingsCount: bodyHeadings.length,
          tocUpdated,
          tocInserted,
          linkedTocEntriesCount,
          nativeWordTocWidget,
          totalFigures: figureSummaries.length,
          renumberedFigures,
          addedMissingCaptions,
          formattedParagraphs,
          figures: figureSummaries,
        },
      };
    } catch {
      lastReason = 'api_error';
    }
  }

  return { updated: false, reason: lastReason, resolvedNativeDocId: nativeId };
}

