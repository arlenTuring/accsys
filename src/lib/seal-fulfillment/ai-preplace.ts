import { and, asc, eq, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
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
import type { SealPlacementBox } from '@/lib/signatures/pdf-stamp-engine';

const mmToPt = (mm: number) => mm * MM_TO_PDF_PT;

type ExtractedTextSpan = {
  str: string;
  xRatio: number;
  yRatio: number;
  wRatio: number;
};

type ExtractedPage = {
  pageIndex: number;
  widthPt: number;
  heightPt: number;
  spans: ExtractedTextSpan[];
};

async function extractPdfLayout(bytes: Uint8Array): Promise<ExtractedPage[]> {
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      disableFontFace: true,
      isEvalSupported: false,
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
          10,
          Math.hypot(Number(tx[0] ?? 0), Number(tx[1] ?? 0)) ||
            Math.hypot(Number(tx[2] ?? 0), Number(tx[3] ?? 12)),
        );
        const yTopPt = vyBaselinePt - fontH;
        spans.push({
          str: item.str.trim(),
          xRatio: Math.max(0, Math.min(0.95, vxPt / widthPt)),
          yRatio: Math.max(0, Math.min(0.95, yTopPt / heightPt)),
          wRatio: Math.max(0.01, Math.min(0.9, Number(item.width ?? 0) / widthPt)),
        });
      }
      pages.push({ pageIndex: i - 1, widthPt, heightPt, spans });
    }
    await doc.destroy();
    return pages;
  } catch {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    return doc.getPages().map((p, idx) => {
      const { visualWidth, visualHeight } = getPdfPageVisualGeometry(p);
      return { pageIndex: idx, widthPt: visualWidth, heightPt: visualHeight, spans: [] };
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

type SealRecord = {
  id: string;
  name: string;
  sealType: CompanySealTypeCode;
  widthMm: number;
  heightMm: number;
};

function selectTargetSeals(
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

  const primarySeals: SealRecord[] = [];
  const addUnique = (s: SealRecord | null) => {
    if (s && !primarySeals.some((x) => x.id === s.id)) primarySeals.push(s);
  };

  if (requestedCodes.includes('invoice_seal') || documentKind.includes('invoice') || documentKind === 'quotation') {
    addUnique(byType('invoice_seal'));
  }
  if (requestedCodes.includes('registration_seal')) {
    addUnique(byType('registration_seal'));
  }
  if (requestedCodes.includes('contract_seal')) {
    addUnique(byType('contract_seal') ?? byType('registration_seal'));
  }
  if (requestedCodes.includes('bank_seal')) {
    addUnique(byType('bank_seal'));
  }
  if (requestedCodes.includes('customs_seal')) {
    addUnique(byType('customs_seal'));
  }

  // Sensible default if applicant didn't match a specific seal type
  if (primarySeals.length === 0) {
    addUnique(byType('contract_seal') ?? byType('registration_seal') ?? available[0] ?? null);
  }

  // Pair representative small seal when signature/e_signature/registration/contract is used
  const wantsRepSeal =
    requestedCodes.includes('signature') ||
    requestedCodes.includes('e_signature') ||
    requestedCodes.includes('registration_seal') ||
    requestedCodes.includes('contract_seal');
  const repSeal = wantsRepSeal ? byType('small_seal') : null;

  const perfSeal =
    byType('perforation') ?? byType('contract_seal') ?? byType('registration_seal') ?? null;
  const enablePerforation =
    pageCount >= 2 &&
    Boolean(perfSeal) &&
    (requestedCodes.includes('perforation') ||
      documentKind === 'contract' ||
      documentKind === 'agreement' ||
      documentKind === 'nda');

  return {
    primarySeals,
    repSeal: repSeal && !primarySeals.some((p) => p.id === repSeal.id) ? repSeal : null,
    enablePerforation,
    perforationSealId: enablePerforation && perfSeal ? perfSeal.id : null,
  };
}

function computeAiBoxesForPages(
  pages: ExtractedPage[],
  companyKeywords: string[],
  primarySeals: SealRecord[],
  repSeal: SealRecord | null,
  enablePerforation: boolean,
): { boxes: SealPlacementBox[]; reason: string } {
  if (pages.length === 0 || primarySeals.length === 0) {
    return { boxes: [], reason: '尚無可用公司印鑑，請由用印管理員手動選擇印章。' };
  }

  const companyTerms = [
    ...companyKeywords.filter((k) => k.length >= 2),
    '台灣智慧駕駛',
    '台灣圖靈',
    '圖靈股份',
    '統一發票專用章',
    '公司印鑑',
    '報價公司',
    '立契約書人',
    '甲方',
    '乙方',
  ];
  const repTerms = ['代表人', '負責人', '授權代表', '董事長'];

  let targetPage = pages[pages.length - 1]!;
  let companyAnchor: ExtractedTextSpan | null = null;
  let repAnchor: ExtractedTextSpan | null = null;
  let matchedTerm = '';

  // Scan from last page backwards for signature block
  for (let pIdx = pages.length - 1; pIdx >= 0; pIdx--) {
    const p = pages[pIdx]!;
    // Prefer spans in the lower 65% of a page (signature block rather than header title)
    const lowerSpans = p.spans.filter((s) => s.yRatio >= 0.32);
    const searchPool = lowerSpans.length > 0 ? lowerSpans : p.spans;

    for (const term of companyTerms) {
      const hit = [...searchPool].reverse().find((s) => s.str.includes(term));
      if (hit) {
        targetPage = p;
        companyAnchor = hit;
        matchedTerm = term;
        break;
      }
    }
    if (companyAnchor) {
      const sameColumnSpans = p.spans.filter(
        (s) =>
          s.yRatio >= companyAnchor!.yRatio - 0.04 &&
          Math.abs(s.xRatio - companyAnchor!.xRatio) < 0.35,
      );
      for (const rTerm of repTerms) {
        const rHit = sameColumnSpans.find((s) => s.str.includes(rTerm));
        if (rHit) {
          repAnchor = rHit;
          break;
        }
      }
      break;
    }
  }

  const boxes: SealPlacementBox[] = [];
  const wPt = Math.max(1, targetPage.widthPt);
  const hPt = Math.max(1, targetPage.heightPt);

  let cursorX = companyAnchor
    ? Math.min(0.74, Math.max(0.14, companyAnchor.xRatio + Math.min(0.24, companyAnchor.wRatio * 0.65)))
    : 0.56;
  const baseY = companyAnchor
    ? Math.min(0.84, Math.max(0.12, companyAnchor.yRatio - 0.015))
    : 0.72;

  for (const seal of primarySeals) {
    const boxWRatio = mmToPt(seal.widthMm) / wPt;
    const boxHRatio = mmToPt(seal.heightMm) / hPt;
    const clampedX = Math.max(0.04, Math.min(0.95 - boxWRatio, cursorX));
    const clampedY = Math.max(0.04, Math.min(0.95 - boxHRatio, baseY));
    boxes.push({
      id: crypto.randomUUID(),
      sealId: seal.id,
      sealName: seal.name,
      sealType: seal.sealType,
      pageIndex: targetPage.pageIndex,
      xRatio: Number(clampedX.toFixed(4)),
      yRatio: Number(clampedY.toFixed(4)),
      widthMm: seal.widthMm,
      heightMm: seal.heightMm,
    });
    cursorX += boxWRatio + 0.03;
  }

  if (repSeal) {
    const repWRatio = mmToPt(repSeal.widthMm) / wPt;
    const repHRatio = mmToPt(repSeal.heightMm) / hPt;
    const repX = repAnchor
      ? Math.max(0.05, Math.min(0.95 - repWRatio, repAnchor.xRatio + Math.min(0.2, repAnchor.wRatio + 0.02)))
      : Math.max(0.05, Math.min(0.95 - repWRatio, cursorX));
    const repY = repAnchor
      ? Math.max(0.05, Math.min(0.95 - repHRatio, repAnchor.yRatio - 0.01))
      : Math.max(
          0.05,
          Math.min(
            0.95 - repHRatio,
            baseY + ((mmToPt(primarySeals[0]!.heightMm) - mmToPt(repSeal.heightMm)) / hPt) * 0.5,
          ),
        );
    boxes.push({
      id: crypto.randomUUID(),
      sealId: repSeal.id,
      sealName: repSeal.name,
      sealType: repSeal.sealType,
      pageIndex: targetPage.pageIndex,
      xRatio: Number(repX.toFixed(4)),
      yRatio: Number(repY.toFixed(4)),
      widthMm: repSeal.widthMm,
      heightMm: repSeal.heightMm,
    });
  }

  const sealNames = boxes.map((b) => `「${b.sealName}」`).join('、');
  const perfNote = enablePerforation ? `，並因文件共 ${pages.length} 頁自動啟用「跨頁騎縫章」` : '';
  const reason = companyAnchor
    ? `AI 已於第 ${targetPage.pageIndex + 1} 頁偵測到關鍵欄位（${matchedTerm}${repAnchor ? '／代表人' : ''}），自動預蓋 ${sealNames}${perfNote}。請檢查位置是否合適，可直接拖曳微調或新增其他印鑑。`
    : `AI 未偵測到明確簽章文字座標，已於第 ${targetPage.pageIndex + 1} 頁預設簽署區預放 ${sealNames}${perfNote}，請用印管理員檢查並拖曳調整位置。`;

  return { boxes, reason };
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
    : ['台灣圖靈股份有限公司', '台灣圖靈'];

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

    let pages: ExtractedPage[] = [{ pageIndex: 0, widthPt: 595.28, heightPt: 841.89, spans: [] }];
    try {
      const rawBytes = await readNoFollow(att.storagePath);
      if (isPdf) {
        pages = await extractPdfLayout(new Uint8Array(rawBytes));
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
    const { boxes, reason } = computeAiBoxesForPages(
      pages,
      keywords,
      selection.primarySeals,
      selection.repSeal,
      selection.enablePerforation,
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
