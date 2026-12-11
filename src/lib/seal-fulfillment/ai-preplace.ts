import { and, asc, eq, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { getVertexAccessToken } from '@/lib/ai-chat/auth';
import { loadAiChatConfig } from '@/lib/ai-chat/config';
import { readNoFollow } from '@/lib/attachments/storage';
import { DEFAULT_COMPANY_CODE, getCompanyProfileByCode } from '@/lib/company/service';
import { getDb } from '@/lib/db';
import {
  attachmentSealPlacements,
  attachments,
  companySeals,
  sealFulfillmentTasks,
} from '@/lib/db/schema';
import { getPdfPageVisualGeometry } from '@/lib/pdf/page-geometry';
import type { FormType } from '@/lib/procurement/form-registry';
import { MM_TO_PDF_PT, type CompanySealTypeCode } from '@/lib/signatures/constants';
import {
  createPerforationSliceBoxes,
  type SealPlacementBox,
} from '@/lib/signatures/pdf-stamp-engine';

const mmToPt = (mm: number) => mm * MM_TO_PDF_PT;

export type ExtractedTextSpan = {
  str: string;
  xRatio: number;
  yRatio: number;
  wRatio: number;
  hRatio: number;
};

export type ExtractedTextLine = {
  str: string;
  xRatio: number;
  yRatio: number;
  wRatio: number;
  hRatio: number;
};

export type ExtractedRect = {
  xRatio: number;
  yRatio: number;
  wRatio: number;
  hRatio: number;
};

export type ExtractedPage = {
  pageIndex: number;
  widthPt: number;
  heightPt: number;
  spans: ExtractedTextSpan[];
  lines?: ExtractedTextLine[];
  rects?: ExtractedRect[];
};

export type SealRecord = {
  id: string;
  name: string;
  sealType: CompanySealTypeCode;
  widthMm: number;
  heightMm: number;
};

export type VisionSealZone = {
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  wRatio: number;
  hRatio: number;
  label?: string;
};

type Mat2D = [number, number, number, number, number, number];

function multiplyMat2D(m1: Mat2D, m2: Mat2D): Mat2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMat2D(m: Mat2D, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function mergeSpansIntoLines(spans: ExtractedTextSpan[]): ExtractedTextLine[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => {
    const dy = a.yRatio - b.yRatio;
    if (Math.abs(dy) > 0.008) return dy;
    return a.xRatio - b.xRatio;
  });

  const lines: ExtractedTextLine[] = [];
  for (const s of sorted) {
    const sMidY = s.yRatio + s.hRatio * 0.5;
    let best: ExtractedTextLine | null = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const candidate = lines[i]!;
      const cMidY = candidate.yRatio + candidate.hRatio * 0.5;
      const maxH = Math.max(candidate.hRatio, s.hRatio, 0.012);
      if (Math.abs(sMidY - cMidY) > maxH * 0.65) {
        if (s.yRatio - candidate.yRatio > 0.04) break;
        continue;
      }
      const cRight = candidate.xRatio + candidate.wRatio;
      const gap = s.xRatio - cRight;
      // Keep distinct left/right party columns separate when horizontal gap >= 7.5% of page width
      if (gap >= -0.02 && gap < 0.075) {
        best = candidate;
        break;
      }
    }

    if (best) {
      const newLeft = Math.min(best.xRatio, s.xRatio);
      const newRight = Math.max(best.xRatio + best.wRatio, s.xRatio + s.wRatio);
      const newTop = Math.min(best.yRatio, s.yRatio);
      const newBottom = Math.max(best.yRatio + best.hRatio, s.yRatio + s.hRatio);
      best.str = `${best.str}${s.xRatio - (best.xRatio + best.wRatio) > 0.012 ? ' ' : ''}${s.str}`;
      best.xRatio = newLeft;
      best.yRatio = newTop;
      best.wRatio = newRight - newLeft;
      best.hRatio = newBottom - newTop;
    } else {
      lines.push({ ...s });
    }
  }
  return lines;
}

async function ensurePdfjsServerWorker(): Promise<void> {
  const g = globalThis as { pdfjsWorker?: unknown };
  if (!g.pdfjsWorker) {
    // Pre-register main-thread worker handler so Next.js / Turbopack SSR chunks
    // never attempt relative dynamic `import("./pdf.worker.mjs")` from `.next/server`.
    const workerMod = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    g.pdfjsWorker = workerMod;
  }
}

export async function extractPdfLayout(bytes: Uint8Array): Promise<ExtractedPage[]> {
  try {
    await ensurePdfjsServerWorker();
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      disableFontFace: true,
      isEvalSupported: false,
      useSystemFonts: true,
      verbosity: 0,
    });
    const doc = await loadingTask.promise;
    const pages: ExtractedPage[] = [];
    const maxPages = Math.min(doc.numPages, 30);

    for (let i = 1; i <= maxPages; i++) {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 1 });
      const widthPt = Math.max(1, viewport.width);
      const heightPt = Math.max(1, viewport.height);
      const content = await page.getTextContent();
      const spans: ExtractedTextSpan[] = [];

      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const tx = item.transform as number[];
        const rawX = Number(tx[4] ?? 0);
        const rawY = Number(tx[5] ?? 0);
        const [vxPt, vyBaselinePt] = viewport.convertToViewportPoint(rawX, rawY);
        const fontH = Math.max(
          9,
          Number(item.height ?? 0) ||
            Math.hypot(Number(tx[0] ?? 0), Number(tx[1] ?? 0)) ||
            Math.hypot(Number(tx[2] ?? 0), Number(tx[3] ?? 12)),
        );
        const yTopPt = vyBaselinePt - fontH * 0.88;
        const rawW = Math.max(fontH * item.str.trim().length * 0.55, Number(item.width ?? 0));
        spans.push({
          str: item.str.trim(),
          xRatio: Math.max(0, Math.min(0.96, vxPt / widthPt)),
          yRatio: Math.max(0, Math.min(0.96, yTopPt / heightPt)),
          wRatio: Math.max(0.01, Math.min(0.94, rawW / widthPt)),
          hRatio: Math.max(0.01, Math.min(0.12, (fontH * 1.15) / heightPt)),
        });
      }

      const rects: ExtractedRect[] = [];
      try {
        const ops = await page.getOperatorList();
        const OPS = pdfjs.OPS;
        const ctmStack: Mat2D[] = [];
        let ctm: Mat2D = [1, 0, 0, 1, 0, 0];

        const pushCandidateRect = (x0: number, y0: number, x1: number, y1: number) => {
          const [p1x, p1y] = applyMat2D(ctm, x0, y0);
          const [p2x, p2y] = applyMat2D(ctm, x1, y1);
          const [v1x, v1y] = viewport.convertToViewportPoint(p1x, p1y);
          const [v2x, v2y] = viewport.convertToViewportPoint(p2x, p2y);
          const left = Math.max(0, Math.min(v1x, v2x) / widthPt);
          const right = Math.min(1, Math.max(v1x, v2x) / widthPt);
          const top = Math.max(0, Math.min(v1y, v2y) / heightPt);
          const bottom = Math.min(1, Math.max(v1y, v2y) / heightPt);
          const wRatio = right - left;
          const hRatio = bottom - top;
          // Keep plausible signature / stamp boxes & table cells (ignore thin rules & full-page borders)
          if (wRatio >= 0.14 && wRatio <= 0.92 && hRatio >= 0.045 && hRatio <= 0.52) {
            const dup = rects.some(
              (r) =>
                Math.abs(r.xRatio - left) < 0.008 &&
                Math.abs(r.yRatio - top) < 0.008 &&
                Math.abs(r.wRatio - wRatio) < 0.008 &&
                Math.abs(r.hRatio - hRatio) < 0.008,
            );
            if (!dup) {
              rects.push({ xRatio: left, yRatio: top, wRatio, hRatio });
            }
          }
        };

        for (let idx = 0; idx < ops.fnArray.length; idx++) {
          const fn = ops.fnArray[idx];
          const args = ops.argsArray[idx];
          if (fn === OPS.save) {
            ctmStack.push(ctm);
          } else if (fn === OPS.restore) {
            ctm = ctmStack.pop() ?? [1, 0, 0, 1, 0, 0];
          } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
            ctm = multiplyMat2D(ctm, [
              Number(args[0]),
              Number(args[1]),
              Number(args[2]),
              Number(args[3]),
              Number(args[4]),
              Number(args[5]),
            ]);
          } else if (fn === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
            const rx = Number(args[0]);
            const ry = Number(args[1]);
            const rw = Number(args[2]);
            const rh = Number(args[3]);
            pushCandidateRect(rx, ry, rx + rw, ry + rh);
          } else if (fn === OPS.constructPath && Array.isArray(args)) {
            const minMax = args[2];
            if (Array.isArray(minMax) && minMax.length >= 4) {
              pushCandidateRect(
                Number(minMax[0]),
                Number(minMax[1]),
                Number(minMax[2]),
                Number(minMax[3]),
              );
            }
          }
        }
      } catch {
        // Vector box extraction is best-effort; text lines remain intact
      }

      pages.push({
        pageIndex: i - 1,
        widthPt,
        heightPt,
        spans,
        lines: mergeSpansIntoLines(spans),
        rects,
      });
    }
    await doc.destroy();
    return pages;
  } catch {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    return doc.getPages().map((p, idx) => {
      const { visualWidth, visualHeight } = getPdfPageVisualGeometry(p);
      return {
        pageIndex: idx,
        widthPt: visualWidth,
        heightPt: visualHeight,
        spans: [],
        lines: [],
        rects: [],
      };
    });
  }
}

export async function readRequestedSealCodes(
  formType: FormType,
  formId: string,
): Promise<{ requestedCodes: string[]; documentKind: string }> {
  const db = getDb();
  if (formType === 'contract_seal_request') {
    const [row] = await db.execute<{ seals: string[] | null; document_type: string | null }>(sql`
      select seals, document_type from contract_seal_requests where id = ${formId} limit 1
    `);
    return {
      requestedCodes: Array.isArray(row?.seals) ? row.seals : [],
      documentKind: row?.document_type ?? 'contract',
    };
  }
  if (formType === 'general_seal_request') {
    const [row] = await db.execute<{ seals: string[] | null; document_type: string | null }>(sql`
      select seals, document_type from general_seal_requests where id = ${formId} limit 1
    `);
    return {
      requestedCodes: Array.isArray(row?.seals) ? row.seals : [],
      documentKind: row?.document_type ?? 'general_document',
    };
  }
  if (formType === 'invoice_seal_request') {
    const [row] = await db.execute<{ seal: string | null; invoice_type: string | null }>(sql`
      select seal, invoice_type from invoice_seal_requests where id = ${formId} limit 1
    `);
    return {
      requestedCodes: row?.seal ? [row.seal] : ['invoice_seal'],
      documentKind: row?.invoice_type ?? 'invoice',
    };
  }
  if (formType === 'custom') {
    const [row] = await db.execute<{
      data: Record<string, unknown> | null;
      def_key: string | null;
    }>(sql`
      select fs.data, fd.key as def_key
      from form_submissions fs
      join form_definitions fd on fd.id = fs.definition_id
      where fs.id = ${formId}
      limit 1
    `);
    const data = row?.data ?? {};
    const rawSeals = data.seals;
    const seals = Array.isArray(rawSeals)
      ? rawSeals.filter((x): x is string => typeof x === 'string')
      : typeof data.seal === 'string' && data.seal
        ? [data.seal]
        : [];
    const docType =
      typeof data.documentType === 'string'
        ? data.documentType
        : typeof data.invoiceType === 'string'
          ? `invoice_${data.invoiceType}`
          : (row?.def_key ?? 'contract');
    return { requestedCodes: seals, documentKind: docType };
  }
  return { requestedCodes: [], documentKind: 'general' };
}

export function selectTargetSeals(
  available: SealRecord[],
  requestedCodes: string[],
  documentKind: string,
  pageCount: number,
): {
  primarySeals: SealRecord[];
  repSeal: SealRecord | null;
  enablePerforation: boolean;
  perforationSealId: string | null;
} {
  const byType = (t: CompanySealTypeCode) => available.find((s) => s.sealType === t) ?? null;

  const nonPerforationCodes = requestedCodes.filter((c) => c !== 'perforation');
  const hasExplicitSelection = nonPerforationCodes.length > 0;

  const primarySeals: SealRecord[] = [];
  const addUnique = (s: SealRecord | null) => {
    if (s && !primarySeals.some((x) => x.id === s.id)) primarySeals.push(s);
  };

  if (requestedCodes.includes('registration_seal')) {
    addUnique(byType('registration_seal'));
  }
  if (requestedCodes.includes('contract_seal')) {
    addUnique(byType('contract_seal') ?? byType('registration_seal'));
  }
  if (requestedCodes.includes('invoice_seal')) {
    addUnique(byType('invoice_seal'));
  }
  if (requestedCodes.includes('bank_seal')) {
    addUnique(byType('bank_seal'));
  }
  if (requestedCodes.includes('customs_seal')) {
    addUnique(byType('customs_seal'));
  }

  const explicitRepRequested =
    requestedCodes.includes('signature') ||
    requestedCodes.includes('e_signature') ||
    requestedCodes.includes('small_seal');

  let repSeal: SealRecord | null = explicitRepRequested ? byType('small_seal') : null;

  // Fallback ONLY when the form did not specify any face seal at all
  if (!hasExplicitSelection) {
    if (documentKind.includes('invoice')) {
      addUnique(byType('invoice_seal'));
    } else {
      addUnique(byType('contract_seal') ?? byType('registration_seal') ?? available[0] ?? null);
      repSeal = byType('small_seal');
    }
  } else if (primarySeals.length === 0 && repSeal) {
    // Applicant requested only representative small seal / signature
    primarySeals.push(repSeal);
    repSeal = null;
  } else if (primarySeals.length === 0) {
    addUnique(byType('contract_seal') ?? byType('registration_seal') ?? available[0] ?? null);
  }

  const perfSeal =
    byType('perforation') ?? byType('contract_seal') ?? byType('registration_seal') ?? null;
  const enablePerforation =
    pageCount >= 2 &&
    Boolean(perfSeal) &&
    (requestedCodes.includes('perforation') ||
      (!hasExplicitSelection &&
        (documentKind === 'contract' || documentKind === 'agreement' || documentKind === 'nda')));

  return {
    primarySeals,
    repSeal: repSeal && !primarySeals.some((p) => p.id === repSeal!.id) ? repSeal : null,
    enablePerforation,
    perforationSealId: enablePerforation && perfSeal ? perfSeal.id : null,
  };
}

/**
 * Lines like `（甲方公司大小章用印處）` or `(公司印鑑簽章處)` are stamp target
 * placeholders meant to be stamped directly over, unlike printed info lines
 * (`代表人：陳維隆` or `地址：...`) which must remain legible.
 */
function isPureStampPlaceholderLine(str: string): boolean {
  const cleaned = str.replace(/[\s()（）[\]【】「」『』:：._\-—]/g, '');
  if (!cleaned) return true;
  // If it contains a colon followed by real entity text (e.g. `代表人：陳維隆` or `統一發票專用章：台灣智慧駕駛`), it's an info line
  if (/[:：]\s*[^\s()（）]{2,}/.test(str) && !/[:：]\s*(蓋章|用印|簽章|印鑑)/.test(str)) {
    return false;
  }
  const stripped = cleaned.replace(
    /甲方|乙方|丙方|買方|賣方|立約人|報價廠商|廠商|營業人|公司|代表人|負責人|大小章|大章|小章|印鑑章|印鑑|統一發票專用章|發票章|合約章|專用章|簽名|簽章處|用印處|蓋章處|簽章欄|用印欄|蓋章欄|簽章|用印|蓋章|請蓋|處|欄/g,
    '',
  );
  return stripped.length <= 2;
}

const STAMP_HINT_TERMS = [
  '統一發票專用章',
  '公司印鑑簽章處',
  '大小章用印處',
  '印鑑用印處',
  '公司大小章',
  '簽章處',
  '用印處',
  '蓋章處',
  '用印欄',
  '簽章欄',
  '公司印鑑',
];

const PARTY_PREFIX_RE = /^(甲方|乙方|丙方|買方|賣方|買受人|銷售人|報價公司|報價廠商|承包商|立契約書人|廠商名稱|公司名稱)\s*[:：]/;
const REP_TERMS = ['代表人', '負責人', '授權代表', '法定代理人', '董事長'];

type BoxRect = { left: number; top: number; right: number; bottom: number };

function rectIntersectionArea(a: BoxRect, b: BoxRect): number {
  const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ix * iy;
}

/**
 * Packs 1..N seals at exact 1:1 physical millimeter ratios inside `zone` with
 * a strict zero-overlap invariant (auto-shrinking gap or wrapping into rows
 * instead of ever clamping two seals onto the same coordinates).
 */
export function packSealsIntoZone(
  seals: SealRecord[],
  pageIndex: number,
  pageWidthPt: number,
  pageHeightPt: number,
  zone: BoxRect,
  align: 'center' | 'left' = 'center',
): SealPlacementBox[] {
  if (seals.length === 0) return [];
  const wPt = Math.max(1, pageWidthPt);
  const hPt = Math.max(1, pageHeightPt);

  const items = seals.map((seal) => ({
    seal,
    w: Math.min(0.85, mmToPt(seal.widthMm) / wPt),
    h: Math.min(0.85, mmToPt(seal.heightMm) / hPt),
  }));

  const zoneW = Math.max(0.08, zone.right - zone.left);
  const zoneH = Math.max(0.05, zone.bottom - zone.top);

  const prefGapX = mmToPt(5.5) / wPt;
  const minGapX = mmToPt(2.5) / wPt;
  const gapY = mmToPt(3.5) / hPt;

  const singleRowSumW = items.reduce((acc, it) => acc + it.w, 0);
  let gapX = prefGapX;
  if (items.length > 1 && singleRowSumW + prefGapX * (items.length - 1) > zoneW) {
    if (singleRowSumW + minGapX * (items.length - 1) <= zoneW) {
      gapX = (zoneW - singleRowSumW) / (items.length - 1);
    } else {
      gapX = minGapX;
    }
  }

  // Build rows so no row exceeds available width (unless a single seal is wider than zoneW)
  const maxRowW = Math.max(zoneW, Math.max(...items.map((i) => i.w)));
  const rows: (typeof items)[] = [];
  let curRow: typeof items = [];
  let curW = 0;

  for (const it of items) {
    const nextW = curRow.length === 0 ? it.w : curW + gapX + it.w;
    if (curRow.length > 0 && nextW > maxRowW && curRow.length >= 1) {
      // Only wrap if wrapping stays within page width; check if single row actually fits page margin
      rows.push(curRow);
      curRow = [it];
      curW = it.w;
    } else {
      curRow.push(it);
      curW = nextW;
    }
  }
  if (curRow.length > 0) rows.push(curRow);

  const rowMetrics = rows.map((r) => ({
    items: r,
    width: r.reduce((s, it) => s + it.w, 0) + gapX * Math.max(0, r.length - 1),
    height: Math.max(...r.map((it) => it.h)),
  }));

  const totalBlockH =
    rowMetrics.reduce((s, r) => s + r.height, 0) + gapY * Math.max(0, rowMetrics.length - 1);

  let startY = zone.top + Math.max(0, (zoneH - totalBlockH) * 0.5);
  if (startY + totalBlockH > 0.965) {
    startY = Math.max(0.03, 0.965 - totalBlockH);
  }
  startY = Math.max(0.03, startY);

  const boxes: SealPlacementBox[] = [];
  let cursorY = startY;

  for (const row of rowMetrics) {
    let startX =
      align === 'center'
        ? zone.left + (zoneW - row.width) * 0.5
        : zone.left + Math.min(0.02, Math.max(0, (zoneW - row.width) * 0.25));

    // Shift the ENTIRE row as a rigid body so individual items never collapse onto each other
    if (startX + row.width > 0.965) {
      startX = 0.965 - row.width;
    }
    if (startX < 0.03) {
      startX = 0.03;
    }

    let cursorX = startX;
    for (const it of row.items) {
      // Vertically center smaller seal (e.g. 16mm small seal) alongside 30mm big seal
      const itemY = Math.max(
        0.03,
        Math.min(0.965 - it.h, cursorY + (row.height - it.h) * 0.5),
      );
      boxes.push({
        id: crypto.randomUUID(),
        sealId: it.seal.id,
        sealName: it.seal.name,
        sealType: it.seal.sealType,
        pageIndex,
        xRatio: Number(cursorX.toFixed(4)),
        yRatio: Number(itemY.toFixed(4)),
        widthMm: it.seal.widthMm,
        heightMm: it.seal.heightMm,
      });
      cursorX += it.w + gapX;
    }
    cursorY += row.height + gapY;
  }

  return boxes;
}

type AnchorMatch = {
  page: ExtractedPage;
  anchorLine: ExtractedTextLine;
  repLine: ExtractedTextLine | null;
  matchedTerm: string;
  score: number;
};

function findBestSignatureAnchor(
  pages: ExtractedPage[],
  companyKeywords: string[],
): AnchorMatch | null {
  const ourNames = Array.from(
    new Set(
      [
        ...companyKeywords.map((k) => k.trim()).filter((k) => k.length >= 2),
        '台灣智慧駕駛',
        '台灣圖靈',
        '圖靈股份',
      ].flatMap((name) => {
        const short = name.replace(/股份有限公司|有限公司|股份|公司$/g, '').trim();
        return short.length >= 2 && short !== name ? [name, short] : [name];
      }),
    ),
  );

  let best: AnchorMatch | null = null;

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx]!;
    const lines = page.lines && page.lines.length > 0 ? page.lines : mergeSpansIntoLines(page.spans);
    if (lines.length === 0) continue;

    // Later pages get a bonus because multi-page contracts place signature blocks at the end
    const pageBonus = pIdx === pages.length - 1 ? 25 : pIdx * 6;

    for (const line of lines) {
      // Ignore top page running headers (`yRatio < 0.14`) unless page has almost nothing else
      if (line.yRatio < 0.14) continue;

      let score = 0;
      let matchedTerm = '';

      const ourHit = ourNames.find((n) => line.str.includes(n));
      const hintHit = STAMP_HINT_TERMS.find((h) => line.str.includes(h));
      const hasPartyPrefix = PARTY_PREFIX_RE.test(line.str);

      if (ourHit) {
        // Avoid matching intro party definition near top of page 1 of multi-page contract
        // when a real bottom signature block exists
        const isLowerHalf = line.yRatio >= 0.42;
        score += isLowerHalf ? 115 : pages.length === 1 && line.yRatio >= 0.25 ? 85 : 30;
        if (hasPartyPrefix) score += 35;
        if (hintHit) score += 30;
        matchedTerm = ourHit;
      } else if (hintHit && line.yRatio >= 0.3) {
        // Make sure this stamp hint doesn't explicitly belong ONLY to counterparty
        const isCounterpartyHint =
          /乙方|買方/.test(line.str) &&
          lines.some(
            (other) =>
              Math.abs(other.yRatio - line.yRatio) < 0.22 &&
              /甲方|賣方|報價公司/.test(other.str) &&
              ourNames.some((n) => other.str.includes(n)),
          );
        if (isCounterpartyHint) continue;
        score += 80;
        matchedTerm = hintHit;
      } else if (hasPartyPrefix && line.yRatio >= 0.48) {
        // Generic party line (only used if our company name isn't printed anywhere in signature area)
        score += 40;
        matchedTerm = line.str.split(/[:：]/)[0] ?? '簽署欄';
      }

      if (score <= 0) continue;

      // Look for nearby representative or stamp-hint lines in the SAME column
      const nearbySameCol = lines.filter(
        (other) =>
          other !== line &&
          other.yRatio >= line.yRatio - 0.04 &&
          other.yRatio <= line.yRatio + 0.24 &&
          Math.abs(other.xRatio - line.xRatio) < 0.22,
      );
      const repLine =
        nearbySameCol.find((other) => REP_TERMS.some((r) => other.str.includes(r))) ?? null;
      const nearbyHint = nearbySameCol.some((other) =>
        STAMP_HINT_TERMS.some((h) => other.str.includes(h)),
      );

      if (repLine) score += 28;
      if (nearbyHint) score += 24;
      score += pageBonus + Math.round(line.yRatio * 20);

      if (!best || score > best.score) {
        best = {
          page,
          anchorLine: line,
          repLine,
          matchedTerm,
          score,
        };
      }
    }
  }

  return best;
}

function buildAiPerforationBoxes(
  pages: ExtractedPage[],
  perforationSeal: SealRecord | null | undefined,
): SealPlacementBox[] {
  if (!perforationSeal || pages.length < 2) return [];
  const sheetInputs = pages.map((p) => {
    const lines = p.lines && p.lines.length > 0 ? p.lines : mergeSpansIntoLines(p.spans);
    // Avoid printed text lines touching the extreme left (< 12%) or extreme right (> 88%) page edges
    const edgeObstacles = lines
      .filter((l) => l.xRatio < 0.12 || l.xRatio + l.wRatio > 0.88)
      .map((l) => ({ top: l.yRatio, bottom: l.yRatio + l.hRatio }));
    return {
      pageIndex: p.pageIndex,
      widthMm: (Math.max(1, p.widthPt) * 25.4) / 72,
      heightMm: (Math.max(1, p.heightPt) * 25.4) / 72,
      avoidYRanges: edgeObstacles,
    };
  });
  return createPerforationSliceBoxes(sheetInputs, perforationSeal);
}

export function computeAiBoxesForPages(
  pages: ExtractedPage[],
  companyKeywords: string[],
  primarySeals: SealRecord[],
  repSeal: SealRecord | null,
  enablePerforation: boolean,
  visionZone?: VisionSealZone | null,
  perforationSeal?: SealRecord | null,
): { boxes: SealPlacementBox[]; reason: string } {
  const allSeals = [...primarySeals, ...(repSeal ? [repSeal] : [])];
  if (pages.length === 0 || allSeals.length === 0) {
    return { boxes: [], reason: '尚無可用公司印鑑，請手動選擇印章。' };
  }

  const perfBoxes = enablePerforation ? buildAiPerforationBoxes(pages, perforationSeal) : [];
  const anchor = findBestSignatureAnchor(pages, companyKeywords);

  // If deterministic PDF vector/text analysis found no anchor, use Vision AI zone if available
  if (!anchor && visionZone) {
    const vPage = pages[visionZone.pageIndex] ?? pages[pages.length - 1]!;
    const faceBoxes = packSealsIntoZone(
      allSeals,
      vPage.pageIndex,
      vPage.widthPt,
      vPage.heightPt,
      {
        left: Math.max(0.04, visionZone.xRatio),
        top: Math.max(0.04, visionZone.yRatio),
        right: Math.min(0.96, visionZone.xRatio + visionZone.wRatio),
        bottom: Math.min(0.96, visionZone.yRatio + visionZone.hRatio),
      },
      'center',
    );
    const sealNames = faceBoxes.map((b) => `「${b.sealName}」`).join('、');
    const perfNote = enablePerforation ? `＋跨頁騎縫章` : '';
    return {
      boxes: [...faceBoxes, ...perfBoxes],
      reason: `AI 視覺已定位第 ${vPage.pageIndex + 1} 頁${visionZone.label ? `「${visionZone.label}」` : '簽章區'}，預蓋 ${sealNames}${perfNote}。`,
    };
  }

  // Fallback when document is blank / unanchored and Vision is unavailable
  if (!anchor) {
    const targetPage = pages[pages.length - 1]!;
    const faceBoxes = packSealsIntoZone(
      allSeals,
      targetPage.pageIndex,
      targetPage.widthPt,
      targetPage.heightPt,
      { left: 0.52, top: 0.71, right: 0.92, bottom: 0.87 },
      'center',
    );
    const sealNames = faceBoxes.map((b) => `「${b.sealName}」`).join('、');
    const perfNote = enablePerforation ? `＋跨頁騎縫章` : '';
    return {
      boxes: [...faceBoxes, ...perfBoxes],
      reason: `未偵測到明確簽章欄位，已預放於第 ${targetPage.pageIndex + 1} 頁右下簽署區：${sealNames}${perfNote}。`,
    };
  }

  const targetPage = anchor.page;
  const wPt = Math.max(1, targetPage.widthPt);
  const hPt = Math.max(1, targetPage.heightPt);
  const lines =
    targetPage.lines && targetPage.lines.length > 0
      ? targetPage.lines
      : mergeSpansIntoLines(targetPage.spans);
  const rects = targetPage.rects ?? [];

  const anchorMidX = anchor.anchorLine.xRatio + Math.min(0.08, anchor.anchorLine.wRatio * 0.3);
  const anchorMidY = anchor.anchorLine.yRatio + anchor.anchorLine.hRatio * 0.5;

  // Find smallest enclosing drawn rectangle (signature frame / stamp box / table cell)
  const enclosingRect =
    rects
      .filter(
        (r) =>
          anchorMidX >= r.xRatio - 0.015 &&
          anchorMidX <= r.xRatio + r.wRatio + 0.015 &&
          anchorMidY >= r.yRatio - 0.015 &&
          anchorMidY <= r.yRatio + r.hRatio + 0.015,
      )
      .sort((a, b) => a.wRatio * a.hRatio - b.wRatio * b.hRatio)[0] ?? null;

  let colLeft = enclosingRect ? enclosingRect.xRatio : Math.max(0.05, anchor.anchorLine.xRatio - 0.015);
  let colRight = enclosingRect ? enclosingRect.xRatio + enclosingRect.wRatio : 0.94;
  const boxTop = enclosingRect ? enclosingRect.yRatio : Math.max(0.05, anchor.anchorLine.yRatio - 0.02);
  const boxBottom = enclosingRect ? enclosingRect.yRatio + enclosingRect.hRatio : 0.93;

  // Clip column horizontally against any sibling party column (e.g. 甲方 left vs 乙方 right inside same wide box)
  const siblingColumnLines = lines.filter(
    (l) =>
      l !== anchor.anchorLine &&
      Math.abs(l.yRatio - anchor.anchorLine.yRatio) < 0.16 &&
      Math.abs(l.xRatio - anchor.anchorLine.xRatio) >= 0.24 &&
      (PARTY_PREFIX_RE.test(l.str) ||
        REP_TERMS.some((r) => l.str.includes(r)) ||
        STAMP_HINT_TERMS.some((h) => l.str.includes(h))),
  );
  for (const sib of siblingColumnLines) {
    if (sib.xRatio > anchor.anchorLine.xRatio + 0.2) {
      colRight = Math.min(colRight, sib.xRatio - 0.025);
    } else if (sib.xRatio + sib.wRatio < anchor.anchorLine.xRatio - 0.02) {
      colLeft = Math.max(colLeft, Math.max(anchor.anchorLine.xRatio - 0.02, sib.xRatio + sib.wRatio + 0.02));
    }
  }

  // Gather printed lines inside our column starting from anchorLine downwards
  const colLines = lines
    .filter(
      (l) =>
        l.yRatio >= anchor.anchorLine.yRatio - 0.01 &&
        l.yRatio <= boxBottom + 0.01 &&
        l.xRatio + l.wRatio > colLeft + 0.01 &&
        l.xRatio < colRight - 0.01,
    )
    .sort((a, b) => a.yRatio - b.yRatio);

  // Separate printed info lines (must NOT be covered) from pure stamp placeholder lines (`（甲方公司大小章用印處）`)
  const clusterInfoLines: ExtractedTextLine[] = [];
  let purePlaceholderLine: ExtractedTextLine | null = null;
  let lastInfoBottom = anchor.anchorLine.yRatio + anchor.anchorLine.hRatio;

  for (const l of colLines) {
    if (isPureStampPlaceholderLine(l.str)) {
      if (!purePlaceholderLine) purePlaceholderLine = l;
      continue;
    }
    // Stop growing info cluster if there is a large vertical blank gap (> 5.5% page height) — that gap IS the stamp space!
    if (clusterInfoLines.length > 0 && l.yRatio - lastInfoBottom > 0.055) {
      break;
    }
    clusterInfoLines.push(l);
    lastInfoBottom = Math.max(lastInfoBottom, l.yRatio + l.hRatio);
  }

  const infoTop =
    clusterInfoLines.length > 0 ? clusterInfoLines[0]!.yRatio : anchor.anchorLine.yRatio;
  const infoBottom =
    clusterInfoLines.length > 0
      ? Math.max(...clusterInfoLines.map((l) => l.yRatio + l.hRatio))
      : anchor.anchorLine.yRatio + anchor.anchorLine.hRatio;
  const infoRight =
    clusterInfoLines.length > 0
      ? Math.max(...clusterInfoLines.map((l) => l.xRatio + l.wRatio))
      : anchor.anchorLine.xRatio + anchor.anchorLine.wRatio;

  const packNeedW =
    allSeals.reduce((s, x) => s + mmToPt(x.widthMm) / wPt, 0) +
    (mmToPt(5) / wPt) * Math.max(0, allSeals.length - 1);
  const packNeedH = Math.max(...allSeals.map((x) => mmToPt(x.heightMm) / hPt));

  const padX = Math.min(0.014, Math.max(0.004, (colRight - colLeft - packNeedW) * 0.15));

  // Build candidate stamp zones & score them by zero text-overlap + box containment
  const candidates: { zone: BoxRect; align: 'center' | 'left'; baseBonus: number }[] = [];

  // Candidate 1: Below info cluster (standard vertical box / contract party column)
  const belowAvailH = boxBottom - infoBottom;
  const belowPadY = Math.max(0.002, Math.min(0.012, (belowAvailH - packNeedH) * 0.25));
  const belowTop = infoBottom + belowPadY;
  const belowBottom = enclosingRect
    ? Math.max(belowTop + packNeedH, boxBottom - belowPadY)
    : Math.min(0.95, belowTop + Math.max(packNeedH + 0.02, 0.12));
  candidates.push({
    zone: {
      left: colLeft + padX,
      top: belowTop,
      right: colRight - padX,
      bottom: belowBottom,
    },
    align: enclosingRect && !siblingColumnLines.length ? 'center' : 'left',
    baseBonus: purePlaceholderLine && purePlaceholderLine.yRatio >= infoBottom - 0.01 ? 35 : 20,
  });

  // Candidate 2: To the right of info lines (for wide horizontal table cells `[ 公司簽章 | 台灣智慧駕駛     (stamp) ]`)
  if (colRight - (infoRight + 0.018) >= packNeedW * 0.92) {
    candidates.push({
      zone: {
        left: infoRight + 0.018,
        top: Math.max(boxTop + 0.005, infoTop - 0.01),
        right: colRight - padX,
        bottom: Math.min(boxBottom - 0.005, Math.max(infoBottom + 0.02, infoTop + packNeedH + 0.015)),
      },
      align: 'center',
      baseBonus: 12,
    });
  }

  // Non-placeholder text obstacles on the target page
  const obstacleRects: BoxRect[] = lines
    .filter((l) => !isPureStampPlaceholderLine(l.str))
    .map((l) => ({
      left: l.xRatio,
      top: l.yRatio,
      right: l.xRatio + l.wRatio,
      bottom: l.yRatio + l.hRatio,
    }));

  let bestBoxes: SealPlacementBox[] = [];
  let bestScore = -Infinity;

  for (const cand of candidates) {
    const placed = packSealsIntoZone(
      allSeals,
      targetPage.pageIndex,
      wPt,
      hPt,
      cand.zone,
      cand.align,
    );
    let score = cand.baseBonus;

    for (const b of placed) {
      const bRect: BoxRect = {
        left: b.xRatio,
        top: b.yRatio,
        right: b.xRatio + mmToPt(b.widthMm) / wPt,
        bottom: b.yRatio + mmToPt(b.heightMm) / hPt,
      };

      // Penalize covering printed non-placeholder text
      for (const obs of obstacleRects) {
        const area = rectIntersectionArea(bRect, obs);
        if (area > 0) {
          score -= area * 4500;
        }
      }

      // Penalize crossing enclosing vector frame borders
      if (enclosingRect) {
        const eRight = enclosingRect.xRatio + enclosingRect.wRatio;
        const eBottom = enclosingRect.yRatio + enclosingRect.hRatio;
        const overLeft = Math.max(0, enclosingRect.xRatio - bRect.left);
        const overTop = Math.max(0, enclosingRect.yRatio - bRect.top);
        const overRight = Math.max(0, bRect.right - eRight);
        const overBottom = Math.max(0, bRect.bottom - eBottom);
        score -= (overLeft + overTop + overRight + overBottom) * 900;
      }

      // Penalize intruding past column boundary (e.g. into counterparty column)
      if (bRect.right > colRight + 0.01) {
        score -= (bRect.right - colRight) * 2500;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestBoxes = placed;
    }
  }

  const sealNames = bestBoxes.map((b) => `「${b.sealName}」`).join('、');
  const perfNote = enablePerforation ? `＋跨頁騎縫章` : '';
  const anchorDesc = `${anchor.matchedTerm}${anchor.repLine ? '／代表人' : ''}`;
  const reason = `已定位第 ${targetPage.pageIndex + 1} 頁「${anchorDesc}」簽章區，預蓋 ${sealNames}${perfNote}。`;

  return { boxes: [...bestBoxes, ...perfBoxes], reason };
}

function visionEndpoint(projectId: string, location: string, model: string): string {
  if (location === 'global') {
    return `https://aiplatform.googleapis.com/v1/projects/${projectId}/locations/global/publishers/google/models/${model}:generateContent`;
  }
  return `https://${location}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${location}/publishers/google/models/${model}:generateContent`;
}

/**
 * Multimodal Gemini Vision detector for scanned PDFs, image attachments (PNG/JPG),
 * or layouts without extractable PDF text anchors. Returns normalized 0..1 blank
 * stampable zone for our company.
 */
async function detectSealZoneWithVision(input: {
  bytes: Uint8Array;
  mimeType: string;
  companyKeywords: string[];
  pageCount: number;
}): Promise<VisionSealZone | null> {
  if (input.bytes.length === 0 || input.bytes.length > 12 * 1024 * 1024) return null;
  const cfg = loadAiChatConfig();
  if (!cfg.enabled || !cfg.projectId) return null;

  let token: string;
  try {
    ({ token } = await getVertexAccessToken(cfg));
  } catch {
    return null;
  }

  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < input.bytes.length; i += chunk) {
    binary += String.fromCharCode(...input.bytes.subarray(i, i + chunk));
  }
  const base64 = Buffer.from(binary, 'binary').toString('base64');

  const names = input.companyKeywords.filter(Boolean).join('、') || '台灣智慧駕駛股份有限公司';
  const prompt = `你是企業用印定位器。請找出文件中屬於我方公司（${names}）的「空白蓋章區域」（例如公司印鑑簽章處、統一發票專用章欄、我方立約人下方空白區；切勿選到對方／客戶欄位，也避開已印文字）。
只輸出單一 JSON 物件，不要 markdown：
{"found":true,"pageNumber":1,"ymin":720,"xmin":530,"ymax":850,"xmax":890,"label":"公司印鑑簽章處"}
座標為 0..1000 整數（左上角 0,0，右下角 1000,1000）。若完全無簽章區才回 {"found":false}。`;

  try {
    const res = await fetch(visionEndpoint(cfg.projectId, cfg.location, cfg.model), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'x-goog-user-project': cfg.projectId,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              { inlineData: { mimeType: input.mimeType, data: base64 } },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 256,
          thinkingConfig: { thinkingLevel: 'LOW' },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
    };
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .filter((p) => typeof p.text === 'string' && !p.thought)
      .map((p) => p.text!)
      .join('\n')
      .trim();
    const s = text.indexOf('{');
    const e = text.lastIndexOf('}');
    if (s < 0 || e <= s) return null;
    const obj = JSON.parse(text.slice(s, e + 1)) as Record<string, unknown>;
    if (!obj.found) return null;

    const pageNum = Math.max(1, Math.min(input.pageCount, Number(obj.pageNumber) || input.pageCount));
    const xmin = Math.max(0, Math.min(960, Number(obj.xmin) || 520)) / 1000;
    const ymin = Math.max(0, Math.min(960, Number(obj.ymin) || 700)) / 1000;
    const xmax = Math.max(xmin + 0.08, Math.min(980, Number(obj.xmax) || 900) / 1000);
    const ymax = Math.max(ymin + 0.06, Math.min(980, Number(obj.ymax) || 860) / 1000);

    return {
      pageIndex: pageNum - 1,
      xRatio: xmin,
      yRatio: ymin,
      wRatio: xmax - xmin,
      hRatio: ymax - ymin,
      label: typeof obj.label === 'string' ? obj.label.slice(0, 30) : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Runs server-side AI seal pre-placement for all PDF/image attachments on a
 * fulfillment task. Idempotent when `overwriteWorking` is false (preserves
 * manual edits if the custodian has already adjusted positions).
 */
export async function precomputeAiSealPlacementsForTask(
  taskId: string,
  options?: { overwriteWorking?: boolean },
): Promise<void> {
  const db = getDb();
  const [task] = await db
    .select()
    .from(sealFulfillmentTasks)
    .where(eq(sealFulfillmentTasks.id, taskId))
    .limit(1);
  if (!task) return;

  const formType = task.formType as FormType;
  const formId = task.formId;

  const [profile, sealRows, attRows, reqMeta] = await Promise.all([
    getCompanyProfileByCode(DEFAULT_COMPANY_CODE),
    db
      .select({
        id: companySeals.id,
        name: companySeals.name,
        sealType: companySeals.sealType,
        widthMm: companySeals.widthMm,
        heightMm: companySeals.heightMm,
      })
      .from(companySeals)
      .where(and(eq(companySeals.companyCode, DEFAULT_COMPANY_CODE), eq(companySeals.active, true)))
      .orderBy(asc(companySeals.sortOrder), asc(companySeals.createdAt)),
    db
      .select()
      .from(attachments)
      .where(and(eq(attachments.formType, formType), eq(attachments.formId, formId)))
      .orderBy(asc(attachments.createdAt)),
    readRequestedSealCodes(formType, formId),
  ]);

  const availableSeals: SealRecord[] = sealRows.map((s) => ({
    id: s.id,
    name: s.name,
    sealType: s.sealType as CompanySealTypeCode,
    widthMm: Number(s.widthMm) || 30,
    heightMm: Number(s.heightMm) || 30,
  }));
  if (availableSeals.length === 0) return;

  const keywords = profile
    ? [profile.legalName, profile.taxId, ...(profile.nameAliases ?? [])].filter(Boolean)
    : ['台灣智慧駕駛股份有限公司', '台灣智慧駕駛', '台灣圖靈股份有限公司', '台灣圖靈'];

  for (const att of attRows) {
    const isPdf = att.mimeType === 'application/pdf';
    const isImg = /^image\/(png|jpe?g)$/.test(att.mimeType);
    if (!isPdf && !isImg) continue;

    const [existing] = await db
      .select()
      .from(attachmentSealPlacements)
      .where(eq(attachmentSealPlacements.attachmentId, att.id))
      .limit(1);

    if (
      existing &&
      !options?.overwriteWorking &&
      Array.isArray(existing.placements) &&
      existing.placements.length > 0
    ) {
      continue;
    }

    let pages: ExtractedPage[] = [
      { pageIndex: 0, widthPt: 595.28, heightPt: 841.89, spans: [], lines: [], rects: [] },
    ];
    let rawUint8: Uint8Array | null = null;
    try {
      const rawBytes = await readNoFollow(att.storagePath);
      rawUint8 = new Uint8Array(rawBytes);
      if (isPdf) {
        pages = await extractPdfLayout(rawUint8);
      }
    } catch {
      // Keep fallback single A4 page geometry if storage file cannot be parsed
    }

    const selection = selectTargetSeals(
      availableSeals,
      reqMeta.requestedCodes,
      reqMeta.documentKind,
      pages.length,
    );

    const hasTextAnchor = Boolean(findBestSignatureAnchor(pages, keywords));
    const visionZone =
      !hasTextAnchor && rawUint8
        ? await detectSealZoneWithVision({
            bytes: rawUint8,
            mimeType: att.mimeType,
            companyKeywords: keywords,
            pageCount: pages.length,
          })
        : null;

    const selectedPerfSeal = selection.perforationSealId
      ? (availableSeals.find((s) => s.id === selection.perforationSealId) ?? null)
      : null;

    const { boxes, reason } = computeAiBoxesForPages(
      pages,
      keywords,
      selection.primarySeals,
      selection.repSeal,
      selection.enablePerforation,
      visionZone,
      selectedPerfSeal,
    );

    await db
      .insert(attachmentSealPlacements)
      .values({
        attachmentId: att.id,
        formType,
        formId,
        placements: boxes,
        aiSuggestedPlacements: boxes,
        aiReason: reason,
        enablePerforation: selection.enablePerforation,
        perforationSealId: selection.perforationSealId,
      })
      .onConflictDoUpdate({
        target: attachmentSealPlacements.attachmentId,
        set: {
          placements: boxes,
          aiSuggestedPlacements: boxes,
          aiReason: reason,
          enablePerforation: selection.enablePerforation,
          perforationSealId: selection.perforationSealId,
          updatedByEmployeeId: null,
          updatedAt: sql`now()`,
        },
      });
  }

  await db
    .update(sealFulfillmentTasks)
    .set({ aiPreplacedAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(sealFulfillmentTasks.id, task.id));
}
