import {
  computeContainedVisualRect,
  getPdfPageVisualGeometry,
  isolateExistingPageGraphicsState,
  visualRectToPdfDrawParams,
} from '@/lib/pdf/page-geometry';
import {
  formatCompactPageSummary,
  parseCustomPageRangeSpec,
  resolveExportPageSelection,
  validateFromToPageRange,
  type ExportPageRangeMode,
  type PageRangeValidationResult,
} from './page-range';
import { renderStampPng } from './stamps';

export {
  formatCompactPageSummary,
  parseCustomPageRangeSpec,
  resolveExportPageSelection,
  validateFromToPageRange,
  type ExportPageRangeMode,
  type PageRangeValidationResult,
};
import {
  computeTextBoxPadding,
  computeTextLineHeightMultiplier,
  resolveTextStyle,
  type Annotation,
  type NoteAnnotation,
  type PageSize,
  type TextAnnotation,
} from './types';

type PdfLib = typeof import('pdf-lib');

async function getPdfLib(): Promise<PdfLib> {
  return import('pdf-lib');
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const cleaned = hex.replace('#', '');
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned;
  const n = Number.parseInt(full, 16);
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255,
  };
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    if (!paragraph) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const ch of paragraph) {
      const trial = current + ch;
      if (ctx.measureText(trial).width > maxWidth && current) {
        lines.push(current);
        current = ch;
      } else {
        current = trial;
      }
    }
    if (current) lines.push(current);
  }
  return lines.length ? lines : [''];
}

/** Rasterize CJK-capable text via browser canvas (pdf-lib WinAnsi cannot encode Chinese). */
async function renderTextPng(options: {
  content: string;
  color: string;
  fontSize: number;
  bold?: boolean;
  widthPx: number;
  heightPx: number;
  padding?: number;
  background?: string | null;
  borderColor?: string | null;
  borderWidth?: number;
}): Promise<Uint8Array | null> {
  const {
    content,
    color,
    fontSize,
    bold,
    widthPx,
    heightPx,
    padding = 4,
    background = null,
    borderColor = null,
    borderWidth = 0,
  } = options;

  const hasBg = Boolean(background && background !== 'transparent');
  const hasBorder = Boolean(
    borderColor && borderColor !== 'transparent' && borderWidth > 0,
  );
  const hasVisibleText =
    Boolean(color && color !== 'transparent') && content.length > 0;

  if (!hasBg && !hasBorder && !hasVisibleText) {
    return null;
  }

  const dpr = 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, Math.round(widthPx * dpr));
  canvas.height = Math.max(2, Math.round(heightPx * dpr));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('無法建立匯出畫布');

  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, widthPx, heightPx);

  if (hasBg && background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, widthPx, heightPx);
  }
  if (hasBorder && borderColor) {
    const bw = Math.max(0.5, borderWidth);
    const inset = bw / 2;
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = bw;
    ctx.strokeRect(
      inset,
      inset,
      Math.max(0.5, widthPx - bw),
      Math.max(0.5, heightPx - bw),
    );
  }

  if (hasVisibleText) {
    const bwOffset = hasBorder ? borderWidth : 0;
    const effectivePadding =
      options.padding !== undefined
        ? padding
        : computeTextBoxPadding(widthPx, heightPx, fontSize);
    const textOrigin = bwOffset + effectivePadding;
    ctx.fillStyle = color;
    ctx.font = `${bold ? '700' : '400'} ${fontSize}px "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", "Heiti TC", sans-serif`;
    ctx.textBaseline = 'top';

    const maxWidth = Math.max(1, widthPx - textOrigin * 2);
    const lines = wrapLines(ctx, content, maxWidth);
    const lineHeight =
      fontSize * computeTextLineHeightMultiplier(heightPx, fontSize);
    let y = textOrigin;
    for (let i = 0; i < lines.length; i++) {
      if (i > 0 && y + lineHeight > heightPx) break;
      ctx.fillText(lines[i]!, textOrigin, y);
      y += lineHeight;
    }
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 匯出失敗'))), 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}

async function embedDataUrlImage(
  pdfDoc: import('pdf-lib').PDFDocument,
  src: string
) {
  // Stamps are generated in the page as data URLs; never fetch anything remote.
  if (!src.startsWith('data:image/')) throw new Error('僅支援內嵌圖片');
  const bytes = await fetch(src).then((r) => r.arrayBuffer());
  if (src.startsWith('data:image/png') || src.includes('image/png')) {
    return pdfDoc.embedPng(bytes);
  }
  return pdfDoc.embedJpg(bytes);
}

/**
 * Match CSS `object-contain` geometry inside a PDF bounding box (bottom-left origin)
 * so exported images/signatures preserve exact aspect ratio without stretching.
 */
export function computeContainedImageRect(
  boxX: number,
  boxY: number,
  boxWidth: number,
  boxHeight: number,
  intrinsicWidth: number,
  intrinsicHeight: number
): { x: number; y: number; width: number; height: number } {
  if (
    intrinsicWidth <= 0 ||
    intrinsicHeight <= 0 ||
    boxWidth <= 0 ||
    boxHeight <= 0
  ) {
    return { x: boxX, y: boxY, width: boxWidth, height: boxHeight };
  }
  const scale = Math.min(boxWidth / intrinsicWidth, boxHeight / intrinsicHeight);
  const width = intrinsicWidth * scale;
  const height = intrinsicHeight * scale;
  const x = boxX + (boxWidth - width) / 2;
  const y = boxY + (boxHeight - height) / 2;
  return { x, y, width, height };
}

/**
 * Extract specific 0-based page indices from a PDF into a new PDF document,
 * preserving page rotation, CropBox, vector graphics, and overlaid annotations.
 */
export async function extractPdfPages(
  pdfBytes: ArrayBuffer | Uint8Array,
  pageIndices: readonly number[],
): Promise<Uint8Array> {
  const { PDFDocument } = await getPdfLib();
  const src = await PDFDocument.load(pdfBytes);
  const total = src.getPageCount();

  const validIndices = pageIndices.filter(
    (idx) => Number.isInteger(idx) && idx >= 0 && idx < total,
  );
  if (validIndices.length === 0) {
    throw new Error('沒有符合指定範圍的頁面可供匯出');
  }

  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, validIndices);
  for (const page of copied) {
    out.addPage(page);
  }
  return out.save();
}

export async function exportAnnotatedPdf(
  originalBytes: ArrayBuffer,
  annotations: Annotation[],
  pageSizes: PageSize[],
  onlyPageIndices?: ReadonlySet<number>,
): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await getPdfLib();
  const pdfDoc = await PDFDocument.load(originalBytes);
  const pages = pdfDoc.getPages();

  const isolatedPages = new Set<number>();

  for (const ann of annotations) {
    if (onlyPageIndices && !onlyPageIndices.has(ann.pageIndex)) continue;
    const page = pages[ann.pageIndex];
    if (!page) continue;
    if (!isolatedPages.has(ann.pageIndex)) {
      isolateExistingPageGraphicsState(page);
      isolatedPages.add(ann.pageIndex);
    }

    // Resolve visible CropBox ∩ MediaBox + `/Rotate` (0 | 90 | 180 | 270) so
    // normalized visual coordinates from pdfjs-dist always land upright at the
    // exact target spot on rotated/scanned/cropped PDF pages.
    const geo = getPdfPageVisualGeometry(page);
    const { visualWidth: pw, visualHeight: ph } = geo;
    const display = pageSizes[ann.pageIndex];
    const displayW = display?.width ?? pw;
    const displayH = display?.height ?? ph;

    const visualRect = {
      vx: ann.x * pw,
      vy: ann.y * ph,
      vw: ann.width * pw,
      vh: ann.height * ph,
    };
    const drawBox = visualRectToPdfDrawParams(geo, visualRect);

    const widthPx = Math.max(2, ann.width * displayW);
    const heightPx = Math.max(2, ann.height * displayH);

    if (ann.type === 'text') {
      const textAnn = ann as TextAnnotation;
      const textStyle = resolveTextStyle(textAnn);
      const png = await renderTextPng({
        content: textAnn.content,
        color: textStyle.color,
        fontSize: textAnn.fontSize,
        bold: textAnn.bold,
        widthPx,
        heightPx,
        background: textStyle.backgroundColor,
        borderColor: textStyle.borderColor,
        borderWidth: textStyle.borderWidth,
      });
      if (png) {
        const img = await pdfDoc.embedPng(png);
        page.drawImage(img, {
          x: drawBox.x,
          y: drawBox.y,
          width: drawBox.width,
          height: drawBox.height,
          rotate: drawBox.rotate,
        });
      }
    } else if (ann.type === 'rect') {
      const stroke = hexToRgb(ann.strokeColor);
      const fill = hexToRgb(ann.fillColor);
      const hasFill = ann.fillColor !== 'transparent' && !ann.fillColor.endsWith('00');
      page.drawRectangle({
        x: drawBox.x,
        y: drawBox.y,
        width: drawBox.width,
        height: drawBox.height,
        rotate: drawBox.rotate,
        borderColor: rgb(stroke.r, stroke.g, stroke.b),
        borderWidth: ann.strokeWidth,
        color: hasFill ? rgb(fill.r, fill.g, fill.b) : undefined,
        opacity: hasFill ? 0.15 : 1,
        borderOpacity: 1,
      });
    } else if (ann.type === 'highlight') {
      const color = hexToRgb(ann.color);
      page.drawRectangle({
        x: drawBox.x,
        y: drawBox.y,
        width: drawBox.width,
        height: drawBox.height,
        rotate: drawBox.rotate,
        color: rgb(color.r, color.g, color.b),
        opacity: 0.35,
        borderWidth: 0,
      });
    } else if (ann.type === 'note') {
      const noteAnn = ann as NoteAnnotation;
      const png = await renderTextPng({
        content: noteAnn.content,
        color: '#0F2D5C',
        fontSize: 12,
        widthPx,
        heightPx,
        padding: 6,
        background: noteAnn.color,
        borderColor: '#E8A838',
        borderWidth: 1,
      });
      if (png) {
        const img = await pdfDoc.embedPng(png);
        page.drawImage(img, {
          x: drawBox.x,
          y: drawBox.y,
          width: drawBox.width,
          height: drawBox.height,
          rotate: drawBox.rotate,
        });
      }
    } else if (ann.type === 'stamp') {
      const png = await renderStampPng(
        {
          kind: ann.kind,
          color: ann.color,
          fillColor: ann.fillColor,
          strokeColor: ann.strokeColor,
          strokeWidth: ann.strokeWidth,
        },
        widthPx,
        heightPx,
      );
      if (png) {
        const img = await pdfDoc.embedPng(png);
        page.drawImage(img, {
          x: drawBox.x,
          y: drawBox.y,
          width: drawBox.width,
          height: drawBox.height,
          rotate: drawBox.rotate,
        });
      }
    } else if (ann.type === 'image' && ann.src) {
      const embedded = await embedDataUrlImage(pdfDoc, ann.src);
      const fittedVisual = computeContainedVisualRect(
        visualRect,
        embedded.width,
        embedded.height,
      );
      const fittedDraw = visualRectToPdfDrawParams(geo, fittedVisual);
      page.drawImage(embedded, {
        x: fittedDraw.x,
        y: fittedDraw.y,
        width: fittedDraw.width,
        height: fittedDraw.height,
        rotate: fittedDraw.rotate,
      });
    }
  }

  return pdfDoc.save();
}

/** Split a PDF into chunks of `pagesPerFile` pages. e.g. 10 pages / 3 → 4 files. */
export async function splitPdfByPageCount(
  pdfBytes: ArrayBuffer | Uint8Array,
  pagesPerFile: number,
  sourcePageNumbers?: readonly number[],
): Promise<
  {
    startPage: number;
    endPage: number;
    pageNumbers: number[];
    displayText: string;
    fileSlug: string;
    bytes: Uint8Array;
  }[]
> {
  const { PDFDocument } = await getPdfLib();
  const per = Math.max(1, Math.floor(pagesPerFile));
  const src = await PDFDocument.load(pdfBytes);
  const total = src.getPageCount();
  if (total === 0) return [];

  const chunks: {
    startPage: number;
    endPage: number;
    pageNumbers: number[];
    displayText: string;
    fileSlug: string;
    bytes: Uint8Array;
  }[] = [];
  for (let start = 0; start < total; start += per) {
    const end = Math.min(total, start + per);
    const indices = Array.from({ length: end - start }, (_, i) => start + i);
    const part = await PDFDocument.create();
    const copied = await part.copyPages(src, indices);
    for (const page of copied) part.addPage(page);
    const chunkPageNumbers = indices.map((idx) =>
      sourcePageNumbers && sourcePageNumbers[idx] !== undefined
        ? sourcePageNumbers[idx]!
        : idx + 1,
    );
    const { displayText, fileSlug } = formatCompactPageSummary(chunkPageNumbers);
    chunks.push({
      startPage: chunkPageNumbers[0] ?? start + 1,
      endPage: chunkPageNumbers[chunkPageNumbers.length - 1] ?? end,
      pageNumbers: chunkPageNumbers,
      displayText,
      fileSlug,
      bytes: await part.save(),
    });
  }
  return chunks;
}

export function downloadPdfBytes(bytes: Uint8Array, downloadName: string) {
  const blob = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = downloadName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}
