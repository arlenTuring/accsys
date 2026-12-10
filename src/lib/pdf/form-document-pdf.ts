import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from 'pdf-lib';
import {
  MM_TO_PDF_PT,
  SIGNATURE_PRINT_HEIGHT_MM,
  SIGNATURE_PRINT_MAX_WIDTH_MM,
} from '@/lib/signatures/constants';

const COMMON_FONT = 'assets/fonts/NotoSansTC-Common.otf';
const FULL_FONT = 'assets/fonts/NotoSansCJKtc-Regular.otf';
const fontCache = new Map<string, Uint8Array>();

async function loadFontBytes(file: string): Promise<Uint8Array | null> {
  const hit = fontCache.get(file);
  if (hit) return hit;
  try {
    const bytes = new Uint8Array(await readFile(path.join(process.cwd(), file)));
    fontCache.set(file, bytes);
    return bytes;
  } catch {
    return null;
  }
}

type FontkitParsed = {
  hasGlyphForCodePoint(codePoint: number): boolean;
};

const parsedFontCache = new Map<string, FontkitParsed>();

function getParsedFont(key: string, bytes: Uint8Array): FontkitParsed {
  const hit = parsedFontCache.get(key);
  if (hit) return hit;
  const parsed = fontkit.create(bytes) as unknown as FontkitParsed;
  parsedFontCache.set(key, parsed);
  return parsed;
}

/**
 * Normalize whitespace/control characters so pdf-lib never encounters unmapped control glyphs.
 */
export function sanitizePdfText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\t/g, '  ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200D\uFEFF]/g, '')
    .replace(/[^\S\n\u3000]/g, ' ');
}

/**
 * Embeds the CJK font in full (`subset: false`) so @pdf-lib/fontkit never drops CID glyphs.
 * Uses the 3 MB common Traditional Chinese font whenever every glyph is covered, falling back
 * to the 16 MB full CJK font only when rare characters appear.
 */
async function pickFontWithValidator(sampleText: string): Promise<{
  bytes: Uint8Array;
  hasGlyph: (codePoint: number) => boolean;
}> {
  const common = await loadFontBytes(COMMON_FONT);
  if (common) {
    const parsedCommon = getParsedFont(COMMON_FONT, common);
    const allCovered = [...sampleText].every(
      (ch) => ch === '\n' || parsedCommon.hasGlyphForCodePoint(ch.codePointAt(0)!)
    );
    if (allCovered) {
      return {
        bytes: common,
        hasGlyph: (cp) => parsedCommon.hasGlyphForCodePoint(cp),
      };
    }
  }
  const full = await loadFontBytes(FULL_FONT);
  if (full) {
    const parsedFull = getParsedFont(FULL_FONT, full);
    return {
      bytes: full,
      hasGlyph: (cp) => parsedFull.hasGlyphForCodePoint(cp),
    };
  }
  if (common) {
    const parsedCommon = getParsedFont(COMMON_FONT, common);
    return {
      bytes: common,
      hasGlyph: (cp) => parsedCommon.hasGlyphForCodePoint(cp),
    };
  }
  throw new Error('cjk_font_missing: see assets/fonts/README.md');
}

function stripUnsupportedGlyphs(
  text: string,
  hasGlyph: (cp: number) => boolean
): string {
  const clean = sanitizePdfText(text);
  let out = '';
  for (const ch of clean) {
    if (ch === '\n') {
      out += ch;
      continue;
    }
    const cp = ch.codePointAt(0)!;
    if (hasGlyph(cp)) {
      out += ch;
    } else if (hasGlyph(0x25a1)) {
      out += '□';
    }
  }
  return out;
}

const CLOSING_PUNCT = new Set([
  '。', '，', '、', '；', '：', '！', '？', '）', '》', '」', '』', '】', '〕', ',', '.', ':', ';', '!', '?', ')', ']',
]);

/**
 * Tokenizes a line into atomic wrap units so ASCII words/numbers/IDs stay intact on word boundaries,
 * while CJK characters can break cleanly between characters.
 */
function tokenizeLineForWrap(line: string): string[] {
  const tokens: string[] = [];
  const regex = /[A-Za-z0-9_./:@#+$%&*=-]+| +|./gu;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    tokens.push(match[0]);
  }
  return tokens;
}

/**
 * Pixel-accurate text wrapper using actual glyph advances from the embedded font.
 */
export function wrapTextByWidth(
  rawText: string,
  font: PDFFont,
  fontSize: number,
  maxWidthPt: number,
  hasGlyph: (cp: number) => boolean
): string[] {
  const safe = stripUnsupportedGlyphs(rawText, hasGlyph);
  if (!safe) return ['—'];

  const safeWidth = Math.max(24, maxWidthPt);
  const measure = (s: string) => font.widthOfTextAtSize(s, fontSize);
  const result: string[] = [];

  for (const para of safe.split('\n')) {
    if (!para.trim()) {
      result.push('');
      continue;
    }
    const tokens = tokenizeLineForWrap(para);
    let current = '';

    const pushCurrent = () => {
      if (current.length > 0) {
        result.push(current.trimEnd());
        current = '';
      }
    };

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (!current && /^ +$/.test(tok)) {
        continue;
      }
      const candidate = current + tok;
      if (measure(candidate) <= safeWidth) {
        current = candidate;
        continue;
      }

      // Avoid leaving closing punctuation orphaned at start of new line if it nearly fits
      if (CLOSING_PUNCT.has(tok) && current.length > 0 && measure(candidate) <= safeWidth + fontSize * 0.65) {
        current = candidate;
        pushCurrent();
        continue;
      }

      if (current.length > 0) {
        pushCurrent();
        if (/^ +$/.test(tok)) continue;
      }

      // Single token wider than column (e.g. very long hash or unbroken string): break char-by-char
      if (measure(tok) > safeWidth) {
        let chunk = '';
        for (const ch of tok) {
          if (chunk && measure(chunk + ch) > safeWidth) {
            result.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      } else {
        current = tok;
      }
    }

    if (current.length > 0) {
      result.push(current.trimEnd());
    }
  }

  return result.length > 0 ? result : ['—'];
}

export type FormPdfKeyValueItem = {
  label: string;
  value: string;
  /** `1` allows side-by-side 2-column pairing; `2` forces full-width row. */
  span?: 1 | 2;
  emphasize?: boolean;
};

export type FormPdfTableColumn = {
  header: string;
  align?: 'left' | 'center' | 'right';
  /** Relative width weight (default: auto-estimated from content & alignment). */
  weight?: number;
};

export type FormPdfTableBlock = {
  kind: 'table';
  title?: string;
  columns: FormPdfTableColumn[];
  rows: string[][];
  footerRows?: Array<{
    label: string;
    value: string;
    emphasize?: boolean;
  }>;
};

export type FormPdfKeyValueBlock = {
  kind: 'kv';
  items: FormPdfKeyValueItem[];
};

export type FormPdfNoteBlock = {
  kind: 'note';
  text: string;
  tone?: 'info' | 'warning';
};

export type FormPdfSection = {
  title: string;
  blocks: Array<FormPdfKeyValueBlock | FormPdfTableBlock | FormPdfNoteBlock>;
};

export type FormPdfApprovalNode = {
  stepTag?: string;
  label: string;
  approverName: string | null;
  delegatedFromName: string | null;
  state: string;
  actedAt: string | null;
  comment: string | null;
  signatureDataUrl?: string | null;
};

export type FormPdfCompanySeal = {
  name: string;
  widthMm: number;
  heightMm: number;
  imageDataUrl: string;
};

export type EnterpriseFormPdfInput = {
  organizationHeader?: string;
  documentBadgeTitle?: string;
  formName: string;
  formNumber: string;
  caseNumber?: string | null;
  status: string;
  version?: number;
  applicantName: string;
  applicantSignatureDataUrl?: string | null;
  departmentName?: string | null;
  filerName?: string | null;
  submittedAt: string | null;
  approvedAt?: string | null;
  generatedAtText: string;
  extraMetaItems?: Array<{ label: string; value: string }>;
  sections: FormPdfSection[];
  approvalNodes: FormPdfApprovalNode[];
  previousRounds?: Array<{ submittedAt: string | null; endedAt: string }>;
  approvedCompanySeals?: FormPdfCompanySeal[];
  attestationLines?: string[];
};

const COLORS = {
  navyDark: rgb(0.06, 0.145, 0.267), // #0F2544
  ink: rgb(0.06, 0.09, 0.165),       // #0F172A
  inkBody: rgb(0.12, 0.16, 0.23),    // #1E293B
  muted: rgb(0.32, 0.376, 0.459),    // #526075
  subtle: rgb(0.45, 0.51, 0.59),     // #738296
  primary: rgb(0.082, 0.369, 0.937), // #155EEF
  primarySoft: rgb(0.937, 0.965, 1), // #EFF6FF
  border: rgb(0.796, 0.835, 0.882),  // #CBD5E1
  borderLight: rgb(0.886, 0.91, 0.941), // #E2E8F0
  surfaceTint: rgb(0.973, 0.98, 0.988), // #F8FAFC
  headerFill: rgb(0.945, 0.961, 0.976), // #F1F5F9
  zebraFill: rgb(0.986, 0.99, 0.995),   // #FBFDFE
  white: rgb(1, 1, 1),
  // Status tones
  approvedBg: rgb(0.925, 0.992, 0.961),     // #ECFDF5
  approvedBorder: rgb(0.431, 0.906, 0.718), // #6EE7B7
  approvedText: rgb(0.016, 0.471, 0.341),   // #047857
  pendingBg: rgb(0.937, 0.965, 1),          // #EFF6FF
  pendingBorder: rgb(0.576, 0.773, 0.992),  // #93C5FD
  pendingText: rgb(0.082, 0.369, 0.937),    // #155EEF
  returnedBg: rgb(1, 0.984, 0.922),         // #FFFBEB
  returnedBorder: rgb(0.988, 0.827, 0.302), // #FCD34D
  returnedText: rgb(0.706, 0.325, 0.035),   // #B45309
  neutralBg: rgb(0.945, 0.961, 0.976),      // #F1F5F9
  neutralBorder: rgb(0.796, 0.835, 0.882),  // #CBD5E1
  neutralText: rgb(0.278, 0.333, 0.412),    // #475569
};

const FORM_STATUS_STYLE: Record<
  string,
  { label: string; bg: RGB; border: RGB; text: RGB }
> = {
  approved: {
    label: '已核准',
    bg: COLORS.approvedBg,
    border: COLORS.approvedBorder,
    text: COLORS.approvedText,
  },
  pending_approval: {
    label: '簽核中',
    bg: COLORS.pendingBg,
    border: COLORS.pendingBorder,
    text: COLORS.pendingText,
  },
  returned: {
    label: '已退回',
    bg: COLORS.returnedBg,
    border: COLORS.returnedBorder,
    text: COLORS.returnedText,
  },
  withdrawn: {
    label: '已撤回',
    bg: COLORS.neutralBg,
    border: COLORS.neutralBorder,
    text: COLORS.neutralText,
  },
};

const NODE_STATE_LABEL: Record<string, { label: string; color: RGB }> = {
  approved: { label: '已核准', color: COLORS.approvedText },
  auto_approved: { label: '系統代簽', color: COLORS.neutralText },
  skipped: { label: '略過', color: COLORS.muted },
  returned: { label: '已退回', color: COLORS.returnedText },
  current: { label: '待簽核', color: COLORS.pendingText },
  waiting: { label: '待簽核', color: COLORS.muted },
  pending: { label: '待簽核', color: COLORS.pendingText },
};

export function formatTaipeiPdfTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('zh-TW', {
      timeZone: 'Asia/Taipei',
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

function collectSampleText(input: EnterpriseFormPdfInput): string {
  const parts: string[] = [
    input.organizationHeader ?? 'TURING DRIVE · ACCSYS',
    input.documentBadgeTitle ?? '企業電子表單簽核憑證',
    input.formName,
    input.formNumber,
    input.caseNumber ?? '',
    input.applicantName,
    input.departmentName ?? '',
    input.filerName ?? '',
    input.generatedAtText,
    '正式單號案號申請人申請部門經辦人送出時間最終核准時間目前狀態PDF產生時間表單內容簽核歷程與稽核紀錄最終核准輪次歷史送簽輪次退回後重送關卡簽核單位職責簽核人員簽核結果簽核時間與意見送件申請人送出已核准系統代簽略過已退回待簽核簽核中已撤回電子簽章與公司核准用印欄合計第頁共頁無簽核紀錄此表單不需簽核已自動核准代理意見版本□—',
  ];
  for (const m of input.extraMetaItems ?? []) {
    parts.push(m.label, m.value);
  }
  for (const sec of input.sections) {
    parts.push(sec.title);
    for (const blk of sec.blocks) {
      if (blk.kind === 'kv') {
        for (const it of blk.items) parts.push(it.label, it.value);
      } else if (blk.kind === 'table') {
        if (blk.title) parts.push(blk.title);
        for (const c of blk.columns) parts.push(c.header);
        for (const r of blk.rows) parts.push(...r);
        for (const f of blk.footerRows ?? []) parts.push(f.label, f.value);
      } else {
        parts.push(blk.text);
      }
    }
  }
  for (const n of input.approvalNodes) {
    parts.push(
      n.stepTag ?? '',
      n.label,
      n.approverName ?? '',
      n.delegatedFromName ?? '',
      n.comment ?? ''
    );
  }
  for (const s of input.approvedCompanySeals ?? []) parts.push(s.name);
  for (const a of input.attestationLines ?? []) parts.push(a);
  return sanitizePdfText(parts.join('\n'));
}

async function tryEmbedDataUrlImage(
  doc: PDFDocument,
  dataUrl: string | null | undefined
): Promise<PDFImage | null> {
  if (!dataUrl) return null;
  const pngPrefix = 'data:image/png;base64,';
  const jpgPrefix = 'data:image/jpeg;base64,';
  const jpgAltPrefix = 'data:image/jpg;base64,';
  try {
    if (dataUrl.startsWith(pngPrefix)) {
      const bytes = Buffer.from(dataUrl.slice(pngPrefix.length), 'base64');
      return await doc.embedPng(bytes);
    }
    if (dataUrl.startsWith(jpgPrefix)) {
      const bytes = Buffer.from(dataUrl.slice(jpgPrefix.length), 'base64');
      return await doc.embedJpg(bytes);
    }
    if (dataUrl.startsWith(jpgAltPrefix)) {
      const bytes = Buffer.from(dataUrl.slice(jpgAltPrefix.length), 'base64');
      return await doc.embedJpg(bytes);
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Renders an enterprise-grade A4 Portrait PDF document for any ACCSYS form or approved snapshot.
 */
export async function renderEnterpriseFormPdf(
  input: EnterpriseFormPdfInput
): Promise<Uint8Array> {
  const sample = collectSampleText(input);
  const { bytes: fontBytes, hasGlyph } = await pickFontWithValidator(sample);

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`${input.formName} - ${input.formNumber}`);
  doc.setProducer('TURING DRIVE ACCSYS Enterprise Form Engine');
  const font = await doc.embedFont(fontBytes, { subset: false });

  const pageWidth = 595.28;  // A4 Portrait width (pt)
  const pageHeight = 841.89; // A4 Portrait height (pt)
  const marginX = 34;
  const topMargin = 32;
  const bottomMargin = 40; // Reserve space for page footer
  const contentWidth = pageWidth - marginX * 2; // 527.28 pt

  let page: PDFPage = doc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - topMargin;

  const safeText = (text: string) => stripUnsupportedGlyphs(text, hasGlyph);

  const drawText = (
    text: string,
    x: number,
    baselineY: number,
    size: number,
    color: RGB = COLORS.ink,
    targetPage: PDFPage = page
  ) => {
    const clean = safeText(text);
    if (!clean) return;
    targetPage.drawText(clean, { x, y: baselineY, size, font, color });
  };

  const drawAlignedText = (
    text: string,
    cellX: number,
    cellWidth: number,
    paddingX: number,
    baselineY: number,
    size: number,
    align: 'left' | 'center' | 'right',
    color: RGB = COLORS.ink,
    targetPage: PDFPage = page
  ) => {
    const clean = safeText(text);
    if (!clean) return;
    const w = font.widthOfTextAtSize(clean, size);
    let tx = cellX + paddingX;
    if (align === 'right') {
      tx = Math.max(cellX + paddingX, cellX + cellWidth - paddingX - w);
    } else if (align === 'center') {
      tx = Math.max(cellX + 2, cellX + (cellWidth - w) / 2);
    }
    targetPage.drawText(clean, { x: tx, y: baselineY, size, font, color });
  };

  const drawContinuationHeader = () => {
    const barH = 22;
    page.drawRectangle({
      x: marginX,
      y: y - barH,
      width: contentWidth,
      height: barH,
      color: COLORS.surfaceTint,
      borderColor: COLORS.border,
      borderWidth: 0.75,
    });
    page.drawRectangle({
      x: marginX,
      y: y - barH,
      width: 3,
      height: barH,
      color: COLORS.navyDark,
    });
    drawText(
      `${input.formName}（續頁）`,
      marginX + 10,
      y - 14.5,
      8.5,
      COLORS.navyDark
    );
    drawAlignedText(
      `正式單號：${input.formNumber}`,
      marginX,
      contentWidth,
      10,
      y - 14.5,
      8.5,
      'right',
      COLORS.muted
    );
    y -= barH + 10;
  };

  const ensureSpace = (neededHeight: number, onNewPage?: () => void) => {
    if (y - neededHeight < bottomMargin) {
      page = doc.addPage([pageWidth, pageHeight]);
      y = pageHeight - topMargin;
      drawContinuationHeader();
      onNewPage?.();
    }
  };

  // =========================================================================
  // 1. CORPORATE DOCUMENT MASTHEAD
  // =========================================================================
  const mastheadH = 68;
  page.drawRectangle({
    x: marginX,
    y: y - mastheadH,
    width: contentWidth,
    height: mastheadH,
    color: COLORS.surfaceTint,
    borderColor: COLORS.border,
    borderWidth: 0.9,
  });
  // Top deep navy brand stripe
  page.drawRectangle({
    x: marginX,
    y: y - 4,
    width: contentWidth,
    height: 4,
    color: COLORS.navyDark,
  });

  const orgHeader = input.organizationHeader ?? 'TURING DRIVE · ACCSYS';
  const docSubtitle =
    input.documentBadgeTitle ??
    (input.status === 'approved' ? '企業電子簽核核准憑證' : '企業電子表單單據憑證');
  drawText(
    `${orgHeader}  ｜  ${docSubtitle}`,
    marginX + 14,
    y - 19,
    8,
    COLORS.muted
  );

  // Main form title
  drawText(input.formName, marginX + 14, y - 40, 16, COLORS.ink);

  // Status Pill Badge (top-right of masthead)
  const st = FORM_STATUS_STYLE[input.status] ?? {
    label: input.status,
    bg: COLORS.neutralBg,
    border: COLORS.neutralBorder,
    text: COLORS.neutralText,
  };
  const badgeText = safeText(st.label);
  const badgeTextW = font.widthOfTextAtSize(badgeText, 9.5);
  const badgeW = badgeTextW + 22;
  const badgeH = 20;
  const badgeX = marginX + contentWidth - 14 - badgeW;
  const badgeY = y - 37;
  page.drawRectangle({
    x: badgeX,
    y: badgeY,
    width: badgeW,
    height: badgeH,
    color: st.bg,
    borderColor: st.border,
    borderWidth: 0.9,
  });
  drawAlignedText(
    badgeText,
    badgeX,
    badgeW,
    0,
    badgeY + 6.2,
    9.5,
    'center',
    st.text
  );

  // Divider inside masthead for document control bar
  page.drawLine({
    start: { x: marginX + 1, y: y - 49 },
    end: { x: marginX + contentWidth - 1, y: y - 49 },
    thickness: 0.6,
    color: COLORS.borderLight,
  });

  const casePart =
    input.caseNumber && input.caseNumber !== input.formNumber
      ? `   ｜   案號：${input.caseNumber}`
      : '';
  drawText(
    `正式單號：${input.formNumber}${casePart}`,
    marginX + 14,
    y - 61,
    8.5,
    COLORS.inkBody
  );
  drawAlignedText(
    `PDF 產生時間（Asia/Taipei）：${input.generatedAtText}`,
    marginX,
    contentWidth,
    14,
    y - 61,
    8,
    'right',
    COLORS.muted
  );

  y -= mastheadH + 8;

  // =========================================================================
  // 2. 4-COLUMN METADATA SUMMARY GRID
  // =========================================================================
  const baseMeta: Array<{ label: string; value: string }> = [
    {
      label: '申請人',
      value: input.filerName
        ? `${input.applicantName}（經辦：${input.filerName}）`
        : input.applicantName,
    },
    {
      label: '申請部門',
      value: input.departmentName?.trim() || '—',
    },
    {
      label: '送出時間',
      value: formatTaipeiPdfTime(input.submittedAt),
    },
    input.status === 'approved' || input.approvedAt
      ? {
          label: '最終核准時間',
          value: formatTaipeiPdfTime(input.approvedAt),
        }
      : {
          label: '簽核狀態',
          value: st.label,
        },
    ...(input.extraMetaItems ?? []),
  ];

  const metaCols = 4;
  const metaColW = contentWidth / metaCols;
  for (let rStart = 0; rStart < baseMeta.length; rStart += metaCols) {
    const rowItems = baseMeta.slice(rStart, rStart + metaCols);
    const wrappedPerCol = rowItems.map((it) =>
      wrapTextByWidth(it.value || '—', font, 9, metaColW - 16, hasGlyph)
    );
    const maxValLines = Math.max(1, ...wrappedPerCol.map((l) => l.length));
    const labelBandH = 15;
    const valBandH = maxValLines * 12.5 + 8;
    const totalRowH = labelBandH + valBandH;

    ensureSpace(totalRowH + 4);

    // Label strip background
    page.drawRectangle({
      x: marginX,
      y: y - labelBandH,
      width: contentWidth,
      height: labelBandH,
      color: COLORS.headerFill,
    });
    // Value strip background
    page.drawRectangle({
      x: marginX,
      y: y - totalRowH,
      width: contentWidth,
      height: valBandH,
      color: COLORS.white,
    });
    // Outer frame
    page.drawRectangle({
      x: marginX,
      y: y - totalRowH,
      width: contentWidth,
      height: totalRowH,
      borderColor: COLORS.border,
      borderWidth: 0.75,
    });
    // Horizontal divider between label & value
    page.drawLine({
      start: { x: marginX, y: y - labelBandH },
      end: { x: marginX + contentWidth, y: y - labelBandH },
      thickness: 0.6,
      color: COLORS.borderLight,
    });

    for (let c = 0; c < metaCols; c++) {
      const cx = marginX + c * metaColW;
      if (c > 0) {
        page.drawLine({
          start: { x: cx, y },
          end: { x: cx, y: y - totalRowH },
          thickness: 0.6,
          color: COLORS.borderLight,
        });
      }
      const item = rowItems[c];
      if (!item) continue;
      drawText(`${item.label}：`, cx + 8, y - 10.8, 7.8, COLORS.muted);
      const valLines = wrappedPerCol[c]!;
      let ly = y - labelBandH - 11.5;
      for (const ln of valLines) {
        drawText(ln, cx + 8, ly, 9, COLORS.ink);
        ly -= 12.5;
      }
    }
    y -= totalRowH;
  }

  y -= 10;

  // =========================================================================
  // HELPER: SECTION HEADER BAR
  // =========================================================================
  const drawSectionBar = (title: string) => {
    const barH = 21;
    ensureSpace(barH + 26);
    page.drawRectangle({
      x: marginX,
      y: y - barH,
      width: contentWidth,
      height: barH,
      color: COLORS.headerFill,
      borderColor: COLORS.border,
      borderWidth: 0.75,
    });
    page.drawRectangle({
      x: marginX,
      y: y - barH,
      width: 3.5,
      height: barH,
      color: COLORS.primary,
    });
    drawText(title, marginX + 10, y - 14.2, 9.8, COLORS.navyDark);
    y -= barH;
  };

  // =========================================================================
  // HELPER: BORDERED KEY-VALUE DESCRIPTIONS GRID (2-COL / FULL-WIDTH AUTO-PAIR)
  // =========================================================================
  const drawKeyValueGrid = (items: FormPdfKeyValueItem[]) => {
    const nonEmpty = items.filter((it) => it.value.trim() !== '');
    if (nonEmpty.length === 0) return;

    const halfW = contentWidth / 2; // 263.64 pt
    const labelColW = 94;
    const halfValW = halfW - labelColW; // 169.64 pt
    const fullValW = contentWidth - labelColW; // 433.28 pt
    const padX = 7;
    const fontSize = 9;
    const lineH = 13;

    const canFitHalf = (it: FormPdfKeyValueItem): boolean => {
      if (it.span === 2) return false;
      if (it.value.includes('\n')) return false;
      const labelLines = wrapTextByWidth(`${it.label}：`, font, 8.3, labelColW - padX * 2, hasGlyph);
      if (labelLines.length > 2) return false;
      const valLines = wrapTextByWidth(it.value, font, fontSize, halfValW - padX * 2, hasGlyph);
      return valLines.length <= 2;
    };

    // Group into rows of either [half, half] or [full]
    type KvRow =
      | { mode: 'pair'; left: FormPdfKeyValueItem; right: FormPdfKeyValueItem }
      | { mode: 'full'; item: FormPdfKeyValueItem };

    const rows: KvRow[] = [];
    let idx = 0;
    while (idx < nonEmpty.length) {
      const cur = nonEmpty[idx]!;
      const next = nonEmpty[idx + 1];
      if (canFitHalf(cur) && next && canFitHalf(next)) {
        rows.push({ mode: 'pair', left: cur, right: next });
        idx += 2;
      } else {
        rows.push({ mode: 'full', item: cur });
        idx += 1;
      }
    }

    for (const row of rows) {
      if (row.mode === 'pair') {
        const lLabel = wrapTextByWidth(`${row.left.label}：`, font, 8.3, labelColW - padX * 2, hasGlyph);
        const lVal = wrapTextByWidth(row.left.value, font, fontSize, halfValW - padX * 2, hasGlyph);
        const rLabel = wrapTextByWidth(`${row.right.label}：`, font, 8.3, labelColW - padX * 2, hasGlyph);
        const rVal = wrapTextByWidth(row.right.value, font, fontSize, halfValW - padX * 2, hasGlyph);

        const maxLines = Math.max(lLabel.length, lVal.length, rLabel.length, rVal.length, 1);
        const rowH = maxLines * lineH + 9;
        ensureSpace(rowH);

        // Shaded label cells
        page.drawRectangle({
          x: marginX,
          y: y - rowH,
          width: labelColW,
          height: rowH,
          color: COLORS.surfaceTint,
        });
        page.drawRectangle({
          x: marginX + halfW,
          y: y - rowH,
          width: labelColW,
          height: rowH,
          color: COLORS.surfaceTint,
        });
        // Value cells
        page.drawRectangle({
          x: marginX + labelColW,
          y: y - rowH,
          width: halfValW,
          height: rowH,
          color: COLORS.white,
        });
        page.drawRectangle({
          x: marginX + halfW + labelColW,
          y: y - rowH,
          width: halfValW,
          height: rowH,
          color: COLORS.white,
        });
        // Row outer border & vertical dividers
        page.drawRectangle({
          x: marginX,
          y: y - rowH,
          width: contentWidth,
          height: rowH,
          borderColor: COLORS.border,
          borderWidth: 0.65,
        });
        for (const vx of [marginX + labelColW, marginX + halfW, marginX + halfW + labelColW]) {
          page.drawLine({
            start: { x: vx, y },
            end: { x: vx, y: y - rowH },
            thickness: 0.6,
            color: COLORS.borderLight,
          });
        }

        let ly = y - 12.5;
        for (const ln of lLabel) {
          drawText(ln, marginX + padX, ly, 8.3, COLORS.muted);
          ly -= lineH;
        }
        ly = y - 12.5;
        for (const ln of lVal) {
          drawText(ln, marginX + labelColW + padX, ly, fontSize, row.left.emphasize ? COLORS.navyDark : COLORS.ink);
          ly -= lineH;
        }
        ly = y - 12.5;
        for (const ln of rLabel) {
          drawText(ln, marginX + halfW + padX, ly, 8.3, COLORS.muted);
          ly -= lineH;
        }
        ly = y - 12.5;
        for (const ln of rVal) {
          drawText(ln, marginX + halfW + labelColW + padX, ly, fontSize, row.right.emphasize ? COLORS.navyDark : COLORS.ink);
          ly -= lineH;
        }
        y -= rowH;
      } else {
        const labelLines = wrapTextByWidth(`${row.item.label}：`, font, 8.3, labelColW - padX * 2, hasGlyph);
        const valLines = wrapTextByWidth(row.item.value, font, fontSize, fullValW - padX * 2, hasGlyph);

        // If a single field has an extremely long multi-line text (> 18 lines), chunk across pages safely
        const maxChunkLines = 24;
        for (let offset = 0; offset < valLines.length; offset += maxChunkLines) {
          const chunk = valLines.slice(offset, offset + maxChunkLines);
          const curLabel = offset === 0 ? labelLines : [`${row.item.label}（續）：`];
          const maxLines = Math.max(curLabel.length, chunk.length, 1);
          const rowH = maxLines * lineH + 9;
          ensureSpace(rowH);

          page.drawRectangle({
            x: marginX,
            y: y - rowH,
            width: labelColW,
            height: rowH,
            color: COLORS.surfaceTint,
          });
          page.drawRectangle({
            x: marginX + labelColW,
            y: y - rowH,
            width: fullValW,
            height: rowH,
            color: COLORS.white,
          });
          page.drawRectangle({
            x: marginX,
            y: y - rowH,
            width: contentWidth,
            height: rowH,
            borderColor: COLORS.border,
            borderWidth: 0.65,
          });
          page.drawLine({
            start: { x: marginX + labelColW, y },
            end: { x: marginX + labelColW, y: y - rowH },
            thickness: 0.6,
            color: COLORS.borderLight,
          });

          let ly = y - 12.5;
          for (const ln of curLabel) {
            drawText(ln, marginX + padX, ly, 8.3, COLORS.muted);
            ly -= lineH;
          }
          ly = y - 12.5;
          for (const ln of chunk) {
            drawText(ln, marginX + labelColW + padX, ly, fontSize, row.item.emphasize ? COLORS.navyDark : COLORS.ink);
            ly -= lineH;
          }
          y -= rowH;
        }
      }
    }
  };

  // =========================================================================
  // HELPER: MULTI-COLUMN ERP DATA TABLE WITH REPEATING PAGE HEADERS
  // =========================================================================
  const drawDataTable = (tbl: FormPdfTableBlock) => {
    if (tbl.columns.length === 0 || tbl.rows.length === 0) return;

    if (tbl.title) {
      ensureSpace(44);
      y -= 4;
      drawText(tbl.title, marginX + 2, y - 10, 8.8, COLORS.navyDark);
      y -= 15;
    }

    // Compute smart proportional column widths
    const weights = tbl.columns.map((col, ci) => {
      if (col.weight && col.weight > 0) return col.weight;
      if (ci === 0 && (col.header === '#' || col.header === '項次')) return 0.52;
      const sampleLen = Math.max(
        col.header.length,
        ...tbl.rows.slice(0, 12).map((r) => Math.min(26, (r[ci] ?? '').length))
      );
      if (col.align === 'right') return Math.max(1.05, Math.min(1.8, sampleLen * 0.14));
      if (col.align === 'center') return Math.max(0.95, Math.min(1.6, sampleLen * 0.14));
      return Math.max(1.3, Math.min(3.4, sampleLen * 0.16));
    });
    const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
    const colWidths = weights.map((w) => (w / totalWeight) * contentWidth);

    const padX = 5;
    const headerFontSize = 8;
    const cellFontSize = 8.3;
    const lineH = 11.5;

    const headerWrapped = tbl.columns.map((c, ci) =>
      wrapTextByWidth(c.header, font, headerFontSize, colWidths[ci]! - padX * 2, hasGlyph)
    );
    const headerLines = Math.max(1, ...headerWrapped.map((l) => l.length));
    const headerH = headerLines * 11 + 7;

    const renderTableHeader = () => {
      page.drawRectangle({
        x: marginX,
        y: y - headerH,
        width: contentWidth,
        height: headerH,
        color: COLORS.surfaceTint,
        borderColor: COLORS.border,
        borderWidth: 0.65,
      });
      let cx = marginX;
      for (let ci = 0; ci < tbl.columns.length; ci++) {
        const cw = colWidths[ci]!;
        if (ci > 0) {
          page.drawLine({
            start: { x: cx, y },
            end: { x: cx, y: y - headerH },
            thickness: 0.55,
            color: COLORS.borderLight,
          });
        }
        let hy = y - 11;
        for (const ln of headerWrapped[ci]!) {
          drawAlignedText(
            ln,
            cx,
            cw,
            padX,
            hy,
            headerFontSize,
            tbl.columns[ci]!.align ?? 'left',
            COLORS.muted
          );
          hy -= 11;
        }
        cx += cw;
      }
      y -= headerH;
    };

    ensureSpace(headerH + 22);
    renderTableHeader();

    for (let ri = 0; ri < tbl.rows.length; ri++) {
      const row = tbl.rows[ri]!;
      const cellLines = tbl.columns.map((_, ci) =>
        wrapTextByWidth(row[ci] ?? '—', font, cellFontSize, colWidths[ci]! - padX * 2, hasGlyph)
      );
      const maxLines = Math.max(1, ...cellLines.map((l) => l.length));
      const rowH = maxLines * lineH + 7;

      if (y - rowH < bottomMargin) {
        page = doc.addPage([pageWidth, pageHeight]);
        y = pageHeight - topMargin;
        drawContinuationHeader();
        renderTableHeader();
      }

      page.drawRectangle({
        x: marginX,
        y: y - rowH,
        width: contentWidth,
        height: rowH,
        color: ri % 2 === 1 ? COLORS.zebraFill : COLORS.white,
        borderColor: COLORS.border,
        borderWidth: 0.6,
      });

      let cx = marginX;
      for (let ci = 0; ci < tbl.columns.length; ci++) {
        const cw = colWidths[ci]!;
        if (ci > 0) {
          page.drawLine({
            start: { x: cx, y },
            end: { x: cx, y: y - rowH },
            thickness: 0.55,
            color: COLORS.borderLight,
          });
        }
        let cy = y - 11.2;
        const align = tbl.columns[ci]!.align ?? 'left';
        for (const ln of cellLines[ci]!) {
          drawAlignedText(ln, cx, cw, padX, cy, cellFontSize, align, COLORS.ink);
          cy -= lineH;
        }
        cx += cw;
      }
      y -= rowH;
    }

    // Footer summary rows (e.g. 合計 / 預支扣抵)
    for (const fRow of tbl.footerRows ?? []) {
      const fRowH = 19;
      ensureSpace(fRowH);
      const valueColW = Math.max(96, colWidths[colWidths.length - 1] ?? 100);
      const labelSpanW = contentWidth - valueColW;

      page.drawRectangle({
        x: marginX,
        y: y - fRowH,
        width: contentWidth,
        height: fRowH,
        color: COLORS.surfaceTint,
        borderColor: COLORS.border,
        borderWidth: 0.65,
      });
      page.drawLine({
        start: { x: marginX + labelSpanW, y },
        end: { x: marginX + labelSpanW, y: y - fRowH },
        thickness: 0.6,
        color: COLORS.borderLight,
      });
      drawAlignedText(
        fRow.label,
        marginX,
        labelSpanW,
        8,
        y - 12.8,
        8.5,
        'right',
        fRow.emphasize ? COLORS.navyDark : COLORS.muted
      );
      drawAlignedText(
        fRow.value,
        marginX + labelSpanW,
        valueColW,
        padX,
        y - 12.8,
        9,
        'right',
        fRow.emphasize ? COLORS.navyDark : COLORS.ink
      );
      y -= fRowH;
    }
  };

  // =========================================================================
  // 3. RENDER ALL FORM CONTENT SECTIONS
  // =========================================================================
  const activeSections = input.sections.filter((s) =>
    s.blocks.some((b) =>
      b.kind === 'kv'
        ? b.items.some((i) => i.value.trim() !== '')
        : b.kind === 'table'
          ? b.rows.length > 0
          : b.text.trim() !== ''
    )
  );

  if (activeSections.length === 0) {
    drawSectionBar('表單內容');
    drawKeyValueGrid([{ label: '內容說明', value: '（無填寫欄位資料）', span: 2 }]);
    y -= 10;
  } else {
    for (const sec of activeSections) {
      drawSectionBar(sec.title || '表單內容');
      for (const blk of sec.blocks) {
        if (blk.kind === 'kv') {
          drawKeyValueGrid(blk.items);
        } else if (blk.kind === 'table') {
          drawDataTable(blk);
        } else if (blk.kind === 'note' && blk.text.trim()) {
          const noteLines = wrapTextByWidth(blk.text, font, 8.5, contentWidth - 20, hasGlyph);
          const noteH = noteLines.length * 12 + 10;
          ensureSpace(noteH + 4);
          const isWarn = blk.tone === 'warning';
          page.drawRectangle({
            x: marginX,
            y: y - noteH,
            width: contentWidth,
            height: noteH,
            color: isWarn ? COLORS.returnedBg : COLORS.surfaceTint,
            borderColor: isWarn ? COLORS.returnedBorder : COLORS.border,
            borderWidth: 0.65,
          });
          let ny = y - 12;
          for (const ln of noteLines) {
            drawText(ln, marginX + 10, ny, 8.5, isWarn ? COLORS.returnedText : COLORS.inkBody);
            ny -= 12;
          }
          y -= noteH;
        }
      }
      y -= 10;
    }
  }

  // =========================================================================
  // 4. APPROVAL AUDIT TRAIL TABLE (簽核歷程與稽核紀錄)
  // =========================================================================
  drawSectionBar(
    input.status === 'approved'
      ? '簽核歷程與稽核紀錄（最終核准輪次）'
      : '簽核歷程與稽核紀錄'
  );

  if (input.approvalNodes.length === 0) {
    drawKeyValueGrid([
      {
        label: '簽核紀錄',
        value:
          input.status === 'approved'
            ? '此表單不需簽核（已自動核准）。'
            : '目前尚無簽核關卡紀錄。',
        span: 2,
      },
    ]);
  } else {
    const auditCols = [
      { header: '關卡', width: 46, align: 'center' as const },
      { header: '簽核單位／職責', width: 132, align: 'left' as const },
      { header: '簽核人員', width: 96, align: 'left' as const },
      { header: '簽核結果', width: 62, align: 'center' as const },
      {
        header: '簽核時間與意見',
        width: contentWidth - (46 + 132 + 96 + 62),
        align: 'left' as const,
      },
    ];

    const renderAuditHeader = () => {
      const hh = 18;
      page.drawRectangle({
        x: marginX,
        y: y - hh,
        width: contentWidth,
        height: hh,
        color: COLORS.surfaceTint,
        borderColor: COLORS.border,
        borderWidth: 0.65,
      });
      let cx = marginX;
      for (let i = 0; i < auditCols.length; i++) {
        const c = auditCols[i]!;
        if (i > 0) {
          page.drawLine({
            start: { x: cx, y },
            end: { x: cx, y: y - hh },
            thickness: 0.55,
            color: COLORS.borderLight,
          });
        }
        drawAlignedText(c.header, cx, c.width, 5, y - 12.2, 8, c.align, COLORS.muted);
        cx += c.width;
      }
      y -= hh;
    };

    ensureSpace(42);
    renderAuditHeader();

    type AuditRow = {
      step: string;
      role: string;
      person: string;
      result: string;
      resultColor: RGB;
      timeAndNote: string;
    };

    const auditRows: AuditRow[] = [
      {
        step: '送件',
        role: '申請人送出',
        person: input.applicantName,
        result: '送出申請',
        resultColor: COLORS.primary,
        timeAndNote: formatTaipeiPdfTime(input.submittedAt),
      },
      ...input.approvalNodes.map((n, idx) => {
        const who = n.approverName ?? '—';
        const person = n.delegatedFromName
          ? `${who}（代理 ${n.delegatedFromName}）`
          : who;
        const stInfo = NODE_STATE_LABEL[n.state] ?? {
          label: n.state,
          color: COLORS.inkBody,
        };
        const timeStr = formatTaipeiPdfTime(n.actedAt);
        const timeAndNote = n.comment
          ? `${timeStr}\n意見：${n.comment}`
          : timeStr;
        return {
          step: n.stepTag ?? `第 ${idx + 1} 關`,
          role: n.label,
          person,
          result: stInfo.label,
          resultColor: stInfo.color,
          timeAndNote,
        };
      }),
    ];

    for (let ri = 0; ri < auditRows.length; ri++) {
      const r = auditRows[ri]!;
      const padX = 5;
      const lineH = 11.5;
      const c0 = wrapTextByWidth(r.step, font, 8.2, auditCols[0]!.width - 6, hasGlyph);
      const c1 = wrapTextByWidth(r.role, font, 8.3, auditCols[1]!.width - padX * 2, hasGlyph);
      const c2 = wrapTextByWidth(r.person, font, 8.3, auditCols[2]!.width - padX * 2, hasGlyph);
      const c3 = wrapTextByWidth(r.result, font, 8.3, auditCols[3]!.width - 6, hasGlyph);
      const c4 = wrapTextByWidth(r.timeAndNote, font, 8.2, auditCols[4]!.width - padX * 2, hasGlyph);

      const maxLines = Math.max(1, c0.length, c1.length, c2.length, c3.length, c4.length);
      const rowH = maxLines * lineH + 7;

      if (y - rowH < bottomMargin) {
        page = doc.addPage([pageWidth, pageHeight]);
        y = pageHeight - topMargin;
        drawContinuationHeader();
        renderAuditHeader();
      }

      page.drawRectangle({
        x: marginX,
        y: y - rowH,
        width: contentWidth,
        height: rowH,
        color: ri % 2 === 1 ? COLORS.zebraFill : COLORS.white,
        borderColor: COLORS.border,
        borderWidth: 0.6,
      });

      const cells = [
        { lines: c0, col: auditCols[0]!, color: COLORS.muted },
        { lines: c1, col: auditCols[1]!, color: COLORS.inkBody },
        { lines: c2, col: auditCols[2]!, color: COLORS.ink },
        { lines: c3, col: auditCols[3]!, color: r.resultColor },
        { lines: c4, col: auditCols[4]!, color: COLORS.inkBody },
      ];

      let cx = marginX;
      for (let ci = 0; ci < cells.length; ci++) {
        const cell = cells[ci]!;
        if (ci > 0) {
          page.drawLine({
            start: { x: cx, y },
            end: { x: cx, y: y - rowH },
            thickness: 0.55,
            color: COLORS.borderLight,
          });
        }
        let cy = y - 11.2;
        for (const ln of cell.lines) {
          drawAlignedText(ln, cx, cell.col.width, padX, cy, 8.3, cell.col.align, cell.color);
          cy -= lineH;
        }
        cx += cell.col.width;
      }
      y -= rowH;
    }
  }

  // Previous rounds (if returned & resubmitted previously)
  if (input.previousRounds && input.previousRounds.length > 0) {
    const roundSummary = input.previousRounds
      .map(
        (r, i) =>
          `第 ${i + 1} 輪：送出 ${formatTaipeiPdfTime(r.submittedAt)} → 退回重送 ${formatTaipeiPdfTime(r.endedAt)}`
      )
      .join('\n');
    drawKeyValueGrid([
      {
        label: '歷史輪次（退回後重送）',
        value: roundSummary,
        span: 2,
      },
    ]);
  }

  y -= 10;

  // =========================================================================
  // 5. FRAMED HANDWRITTEN SIGNATURE & COMPANY SEAL STAMP GRID
  // =========================================================================
  type PreparedStamp = {
    roleTitle: string;
    signerCaption: string;
    embedded: PDFImage;
    maxWmm: number;
    maxHmm: number;
  };

  const preparedStamps: PreparedStamp[] = [];

  if (input.applicantSignatureDataUrl) {
    const img = await tryEmbedDataUrlImage(doc, input.applicantSignatureDataUrl);
    if (img) {
      preparedStamps.push({
        roleTitle: '申請人簽章',
        signerCaption: input.applicantName,
        embedded: img,
        maxWmm: SIGNATURE_PRINT_MAX_WIDTH_MM,
        maxHmm: SIGNATURE_PRINT_HEIGHT_MM,
      });
    }
  }

  for (const n of input.approvalNodes) {
    if (n.signatureDataUrl && (n.state === 'approved' || n.state === 'auto_approved')) {
      const img = await tryEmbedDataUrlImage(doc, n.signatureDataUrl);
      if (img) {
        preparedStamps.push({
          roleTitle: n.label,
          signerCaption: n.approverName ?? '—',
          embedded: img,
          maxWmm: SIGNATURE_PRINT_MAX_WIDTH_MM,
          maxHmm: SIGNATURE_PRINT_HEIGHT_MM,
        });
      }
    }
  }

  for (const seal of input.approvedCompanySeals ?? []) {
    const img = await tryEmbedDataUrlImage(doc, seal.imageDataUrl);
    if (img) {
      preparedStamps.push({
        roleTitle: '公司核准用印',
        signerCaption: seal.name,
        embedded: img,
        maxWmm: seal.widthMm,
        maxHmm: seal.heightMm,
      });
    }
  }

  if (preparedStamps.length > 0) {
    drawSectionBar('電子簽章與公司核准用印欄');

    const colsPerRow = 3;
    const colW = contentWidth / colsPerRow;

    for (let sStart = 0; sStart < preparedStamps.length; sStart += colsPerRow) {
      const rowStamps = preparedStamps.slice(sStart, sStart + colsPerRow);
      const maxImgPtH = Math.max(
        42,
        ...rowStamps.map((stItem) => Math.min(88, stItem.maxHmm * MM_TO_PDF_PT))
      );
      const roleHeaderH = 17;
      const canvasH = maxImgPtH + 14;
      const captionFooterH = 17;
      const boxH = roleHeaderH + canvasH + captionFooterH;

      ensureSpace(boxH + 6);

      // Draw each framed stamp card in the 3-column grid
      for (let c = 0; c < rowStamps.length; c++) {
        const stItem = rowStamps[c]!;
        const bx = marginX + c * colW;

        // Top role strip
        page.drawRectangle({
          x: bx,
          y: y - roleHeaderH,
          width: colW,
          height: roleHeaderH,
          color: COLORS.surfaceTint,
        });
        // Signature white canvas
        page.drawRectangle({
          x: bx,
          y: y - roleHeaderH - canvasH,
          width: colW,
          height: canvasH,
          color: COLORS.white,
        });
        // Bottom signer name strip
        page.drawRectangle({
          x: bx,
          y: y - boxH,
          width: colW,
          height: captionFooterH,
          color: COLORS.zebraFill,
        });
        // Card border & internal horizontal lines
        page.drawRectangle({
          x: bx,
          y: y - boxH,
          width: colW,
          height: boxH,
          borderColor: COLORS.border,
          borderWidth: 0.7,
        });
        page.drawLine({
          start: { x: bx, y: y - roleHeaderH },
          end: { x: bx + colW, y: y - roleHeaderH },
          thickness: 0.55,
          color: COLORS.borderLight,
        });
        page.drawLine({
          start: { x: bx, y: y - roleHeaderH - canvasH },
          end: { x: bx + colW, y: y - roleHeaderH - canvasH },
          thickness: 0.55,
          color: COLORS.borderLight,
        });

        // Role title (fitted cleanly to card width)
        const roleLines = wrapTextByWidth(stItem.roleTitle, font, 7.8, colW - 10, hasGlyph);
        drawAlignedText(
          roleLines[0] ?? stItem.roleTitle,
          bx,
          colW,
          5,
          y - 11.8,
          7.8,
          'center',
          COLORS.muted
        );

        // Physical-mm scaled signature / seal image centered in canvas
        const maxBoxW = Math.min(colW - 16, stItem.maxWmm * MM_TO_PDF_PT);
        const maxBoxH = Math.min(canvasH - 10, stItem.maxHmm * MM_TO_PDF_PT);
        const scale = Math.min(
          maxBoxW / stItem.embedded.width,
          maxBoxH / stItem.embedded.height
        );
        const drawW = stItem.embedded.width * scale;
        const drawH = stItem.embedded.height * scale;

        const imgX = bx + (colW - drawW) / 2;
        const imgY = y - roleHeaderH - canvasH + (canvasH - drawH) / 2;
        page.drawImage(stItem.embedded, {
          x: imgX,
          y: imgY,
          width: drawW,
          height: drawH,
        });

        // Full signer caption (never truncated mid-name)
        const capLines = wrapTextByWidth(stItem.signerCaption, font, 8.2, colW - 10, hasGlyph);
        drawAlignedText(
          capLines[0] ?? stItem.signerCaption,
          bx,
          colW,
          5,
          y - boxH + 5.2,
          8.2,
          'center',
          COLORS.ink
        );
      }

      y -= boxH;
    }

    y -= 10;
  }

  // =========================================================================
  // 6. ATTESTATION / FOOTNOTE CALLOUT BOX
  // =========================================================================
  if (input.attestationLines && input.attestationLines.length > 0) {
    const wrappedAttestation = input.attestationLines.flatMap((line) =>
      wrapTextByWidth(line, font, 7.8, contentWidth - 20, hasGlyph)
    );
    const attH = wrappedAttestation.length * 11.5 + 10;
    ensureSpace(attH + 4);

    page.drawRectangle({
      x: marginX,
      y: y - attH,
      width: contentWidth,
      height: attH,
      color: COLORS.surfaceTint,
      borderColor: COLORS.borderLight,
      borderWidth: 0.65,
    });
    page.drawRectangle({
      x: marginX,
      y: y - attH,
      width: 2.5,
      height: attH,
      color: COLORS.muted,
    });

    let ay = y - 11.5;
    for (const ln of wrappedAttestation) {
      drawText(ln, marginX + 10, ay, 7.8, COLORS.muted);
      ay -= 11.5;
    }
    y -= attH;
  }

  // =========================================================================
  // 7. PAGE NUMBERING & DOCUMENT CONTROL FOOTER ACROSS ALL PAGES
  // =========================================================================
  const allPages = doc.getPages();
  const totalPages = allPages.length;
  for (let pi = 0; pi < totalPages; pi++) {
    const p = allPages[pi]!;
    p.drawLine({
      start: { x: marginX, y: 27 },
      end: { x: marginX + contentWidth, y: 27 },
      thickness: 0.5,
      color: COLORS.borderLight,
    });
    drawText(
      `ACCSYS 企業電子表單系統  ·  ${input.formName}（${input.formNumber}）`,
      marginX,
      16.5,
      7.5,
      COLORS.subtle,
      p
    );
    drawAlignedText(
      `第 ${pi + 1} / ${totalPages} 頁`,
      marginX,
      contentWidth,
      0,
      16.5,
      7.5,
      'right',
      COLORS.subtle,
      p
    );
  }

  return doc.save();
}
