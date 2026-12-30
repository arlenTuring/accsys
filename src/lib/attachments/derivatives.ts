import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { getDb } from '@/lib/db';
import { attachmentDerivatives, attachments } from '@/lib/db/schema';
import { canPreviewInBrowser } from '@/lib/attachments/policy';
import { readIfExists, readNoFollow, writeNew } from '@/lib/attachments/storage';
import { sniffAllowedType } from '@/lib/attachments/validate';

export const RENDERER_VERSION = 'accsys-preview-2';

async function runIsolated(
  cmd: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number }
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const basePath = process.env.PATH ?? '/usr/bin:/bin';
    const enrichedPath = `${basePath}:/opt/homebrew/bin:/usr/local/bin:/Applications/LibreOffice.app/Contents/MacOS:/tmp/accsys-bin`;
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { NODE_ENV: process.env.NODE_ENV, PATH: enrichedPath, LANG: 'C', HOME: opts.cwd },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, opts.timeoutMs);
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString('utf8').slice(0, 4000);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stderr });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stderr: err.message });
    });
  });
}

/** Convert HEIC/HEIF bytes to JPEG using heic-convert (wasm) when available. */
export async function heicToJpeg(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    // Optional dependency — install heic-convert for production HEIC support.
    const mod = (await import('heic-convert')) as {
      default?: (o: { buffer: Buffer; format: string; quality: number }) => Promise<Buffer>;
    };
    const convert = mod.default ?? (mod as unknown as (o: { buffer: Buffer; format: string; quality: number }) => Promise<Buffer>);
    const out = await convert({ buffer: Buffer.from(bytes), format: 'JPEG', quality: 0.9 });
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

export function isOfficeConvertibleMime(mimeType: string): boolean {
  return (
    mimeType.startsWith('application/vnd.openxmlformats') ||
    mimeType === 'application/msword' ||
    mimeType === 'application/vnd.ms-excel' ||
    mimeType === 'application/vnd.ms-powerpoint' ||
    mimeType.startsWith('application/vnd.oasis.opendocument.')
  );
}

/**
 * ISS-092 (複查加固): 安全建立暫存轉換輸入檔名，保留真實副檔名並移除檔名中額外句點，
 * 避免超長中文檔名（>80 字）截斷副檔名或含多個句點（如 `v1.2_規範.docx`）導致轉換後找不到 `.pdf`。
 */
export function buildSafeOfficeTempNames(fileName: string): { inputFileName: string; outputPdfName: string } {
  const extMatch = /\.(docx?|xlsx?|pptx?|odt|ods|odp)$/i.exec(fileName.trim());
  const safeExt = extMatch ? extMatch[0].toLowerCase() : '.docx';
  const rawStem = extMatch ? fileName.trim().slice(0, -extMatch[0].length) : fileName.trim();
  const safeStem =
    rawStem
      .replace(/[^\w\u4e00-\u9fff-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'doc';
  return {
    inputFileName: `${safeStem}${safeExt}`,
    outputPdfName: `${safeStem}.pdf`,
  };
}

/** One page per worksheet, so wide tables are not cut into loose pages. */
const SINGLE_PAGE_SHEETS = 'pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}';
/** Longest page side (points) a browser canvas can still draw readably; longer sheets use normal paging. */
const MAX_SHEET_PAGE_SIDE = 5000;

async function hasOversizedPage(pdf: Uint8Array): Promise<boolean> {
  const doc = await PDFDocument.load(pdf);
  return doc.getPages().some((p) => Math.max(p.getWidth(), p.getHeight()) > MAX_SHEET_PAGE_SIDE);
}

/** Office → PDF via LibreOffice if `soffice` exists on PATH (optional). */
export async function officeToPdf(bytes: Uint8Array, fileName: string): Promise<Uint8Array | null> {
  if (/\.(xlsx?|ods)$/i.test(fileName.trim())) {
    const sheets = await convertOffice(bytes, fileName, SINGLE_PAGE_SHEETS);
    if (sheets && !(await hasOversizedPage(sheets).catch(() => true))) return sheets;
  }
  return convertOffice(bytes, fileName, 'pdf');
}

/** Each LibreOffice takes hundreds of MB: a few people opening files at once would exhaust the container's memory. */
const MAX_CONVERSIONS = 2;
let converters = 0;
const queue: Array<() => void> = [];

async function convertOffice(bytes: Uint8Array, fileName: string, target: string): Promise<Uint8Array | null> {
  if (converters >= MAX_CONVERSIONS) await new Promise<void>((start) => queue.push(start));
  else converters++;
  try {
    return await runLibreOffice(bytes, fileName, target);
  } finally {
    const next = queue.shift();
    if (next) next(); // hands over this place
    else converters--;
  }
}

async function runLibreOffice(bytes: Uint8Array, fileName: string, target: string): Promise<Uint8Array | null> {
  const dir = await mkdtemp(join(tmpdir(), 'accsys-office-'));
  try {
    const { inputFileName, outputPdfName } = buildSafeOfficeTempNames(fileName);
    const input = join(dir, inputFileName);
    await writeFile(input, bytes);
    const { code, stderr } = await runIsolated(
      'soffice',
      // The app filesystem is read-only: each conversion gets its own profile under the temp dir.
      [`-env:UserInstallation=file://${dir}/profile`, '--headless', '--norestore', '--nolockcheck', '--nodefault', '--convert-to', target, '--outdir', dir, input],
      { cwd: dir, timeoutMs: 60_000 }
    );
    if (code !== 0) {
      console.warn('[derivatives] soffice failed:', stderr.slice(0, 500));
      return null;
    }
    const base = join(dir, outputPdfName);
    const pdf = await readFile(base);
    if (pdf.length < 5 || pdf.subarray(0, 5).toString() !== '%PDF-') return null;
    return new Uint8Array(pdf);
  } catch (err) {
    console.warn('[derivatives] office convert unavailable:', (err as Error).message);
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

type DerivativeResult =
  | { ok: true; derivativeId: string; mimeType: string }
  | { ok: false; error: string; pending?: boolean };

const converting = new Map<string, Promise<DerivativeResult>>();

/** Callers asking for the same file while it converts share that one conversion. */
export function ensurePreviewDerivative(attachmentId: string): Promise<DerivativeResult> {
  const running = converting.get(attachmentId);
  if (running) return running;
  const job = createPreviewDerivative(attachmentId).finally(() => converting.delete(attachmentId));
  converting.set(attachmentId, job);
  return job;
}

async function createPreviewDerivative(attachmentId: string): Promise<DerivativeResult> {
  const db = getDb();
  const [row] = await db.select().from(attachments).where(eq(attachments.id, attachmentId)).limit(1);
  if (!row) return { ok: false, error: 'not_found' };

  const [existing] = await db
    .select()
    .from(attachmentDerivatives)
    .where(
      and(
        eq(attachmentDerivatives.attachmentId, attachmentId),
        eq(attachmentDerivatives.status, 'ready')
      )
    )
    .limit(1);
  if (existing) return { ok: true, derivativeId: existing.id, mimeType: existing.mimeType };

  let bytes: Buffer;
  try {
    bytes = await readNoFollow(row.storagePath);
  } catch {
    return { ok: false, error: 'read_failed' };
  }
  const sniffed = sniffAllowedType(bytes);
  if (sniffed !== row.mimeType) return { ok: false, error: 'type_mismatch' };
  const sourceSha = row.sha256 ?? createHash('sha256').update(bytes).digest('hex');

  let out: Uint8Array | null = null;
  let outMime = 'image/jpeg';
  let kind: 'preview_image' | 'preview_pdf' = 'preview_image';

  if (row.mimeType === 'image/heic' || row.mimeType === 'image/heif') {
    out = await heicToJpeg(bytes);
    outMime = 'image/jpeg';
    kind = 'preview_image';
  } else if (isOfficeConvertibleMime(row.mimeType)) {
    out = await officeToPdf(bytes, row.fileName);
    outMime = 'application/pdf';
    kind = 'preview_pdf';
  } else {
    return { ok: false, error: 'no_derivative_needed' };
  }

  const derId = randomUUID();
  const storagePath = `derivatives/${row.formType}/${row.formId}/${derId}`;

  if (!out) {
    await db.insert(attachmentDerivatives).values({
      id: derId,
      attachmentId,
      kind,
      mimeType: outMime,
      storagePath,
      fileSizeBytes: 0,
      sourceSha256: sourceSha,
      rendererVersion: RENDERER_VERSION,
      status: 'failed',
      error: 'conversion_failed',
    });
    return { ok: false, error: 'conversion_failed' };
  }

  await writeNew(storagePath, out);
  await db.insert(attachmentDerivatives).values({
    id: derId,
    attachmentId,
    kind,
    mimeType: outMime,
    storagePath,
    fileSizeBytes: out.length,
    sourceSha256: sourceSha,
    rendererVersion: RENDERER_VERSION,
    status: 'ready',
  });
  return { ok: true, derivativeId: derId, mimeType: outMime };
}

/**
 * ISS-092: Resolves browser-safe inline preview bytes (PDF / JPEG / PNG / WebP) for
 * non-form attachment modules (such as Company Announcements and Company Regulations),
 * converting `.docx` / `.xlsx` / `.pptx` via LibreOffice (`officeToPdf`) and caching
 * the converted derivative under `derivativeStorageKey`.
 */
export async function resolveInlinePreviewBytes(input: {
  sourceBytes: Buffer;
  fileName: string;
  mimeType: string;
  derivativeStorageKey: string;
}): Promise<
  | {
      ok: true;
      bytes: Buffer;
      fileName: string;
      mimeType: string;
      kind: 'original' | 'derivative';
    }
  | { ok: false; reason: 'unsupported_preview' | 'conversion_failed' }
> {
  if (canPreviewInBrowser(input.mimeType)) {
    return {
      ok: true,
      bytes: input.sourceBytes,
      fileName: input.fileName,
      mimeType: input.mimeType,
      kind: 'original',
    };
  }

  const baseName = input.fileName.replace(/\.[^.]+$/, '') || 'preview';

  if (isOfficeConvertibleMime(input.mimeType)) {
    const cached = await readIfExists(input.derivativeStorageKey).catch(() => null);
    if (cached && cached.length >= 5 && cached.subarray(0, 5).toString() === '%PDF-') {
      return {
        ok: true,
        bytes: cached,
        fileName: `${baseName}.pdf`,
        mimeType: 'application/pdf',
        kind: 'derivative',
      };
    }
    const pdf = await officeToPdf(input.sourceBytes, input.fileName);
    if (!pdf) {
      return { ok: false, reason: 'conversion_failed' };
    }
    await writeNew(input.derivativeStorageKey, pdf).catch((err) => {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    });
    return {
      ok: true,
      bytes: Buffer.from(pdf),
      fileName: `${baseName}.pdf`,
      mimeType: 'application/pdf',
      kind: 'derivative',
    };
  }

  if (input.mimeType === 'image/heic' || input.mimeType === 'image/heif') {
    const cached = await readIfExists(input.derivativeStorageKey).catch(() => null);
    if (cached && cached.length > 0) {
      return {
        ok: true,
        bytes: cached,
        fileName: `${baseName}.jpg`,
        mimeType: 'image/jpeg',
        kind: 'derivative',
      };
    }
    const jpg = await heicToJpeg(input.sourceBytes);
    if (!jpg) {
      return { ok: false, reason: 'conversion_failed' };
    }
    await writeNew(input.derivativeStorageKey, jpg).catch((err) => {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    });
    return {
      ok: true,
      bytes: Buffer.from(jpg),
      fileName: `${baseName}.jpg`,
      mimeType: 'image/jpeg',
      kind: 'derivative',
    };
  }

  return { ok: false, reason: 'unsupported_preview' };
}
