import {
  PDFDocument,
  clip,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  type PDFImage,
} from 'pdf-lib';
import {
  getPdfPageVisualGeometry,
  isolateExistingPageGraphicsState,
  visualRectToPdfDrawParams,
  visualRectToRawPdfBoundingBox,
} from '@/lib/pdf/page-geometry';
import { MM_TO_PDF_PT, type CompanySealTypeCode } from './constants';

export type SealClipSlice = {
  /** 0-based slice index from left to right (e.g. 0 = left half, 1 = right half) */
  sliceIndex: number;
  /** Total horizontal slices across the full seal image (>= 2) */
  sliceCount: number;
};

export type SealPlacementBox = {
  id: string;
  sealId: string;
  sealName: string;
  sealType: CompanySealTypeCode;
  /** 0-based page index */
  pageIndex: number;
  /** Top-left normalized position (0..1) relative to page width & height */
  xRatio: number;
  yRatio: number;
  /** Visual width of this box (for sliced perforation boxes, the slice width in mm) */
  widthMm: number;
  heightMm: number;
  /** Optional horizontal crop slice for movable/deletable cross-page perforation seals (騎縫章) */
  clipSlice?: SealClipSlice;
};

export type ResolvedSealAsset = {
  id: string;
  widthMm: number;
  heightMm: number;
  imageDataUrl: string;
};

/**
 * Generates movable & deletable cross-page perforation seal boxes (`騎縫章`)
 * across adjacent page edges (left half on Page k right edge, right half on Page k+1 left edge).
 * Client- and server-safe.
 */
export function createPerforationSliceBoxes(
  pages: {
    pageIndex: number;
    widthMm: number;
    heightMm: number;
    avoidYRanges?: { top: number; bottom: number }[];
  }[],
  seal: {
    id: string;
    name: string;
    sealType: CompanySealTypeCode;
    widthMm: number;
    heightMm: number;
  },
): SealPlacementBox[] {
  if (pages.length === 0) return [];
  const halfWidthMm = Number(Math.max(2, seal.widthMm * 0.5).toFixed(2));

  const pickCleanYRatio = (
    hRatio: number,
    avoidRanges: { top: number; bottom: number }[],
  ): number => {
    const candidates = [0.5, 0.38, 0.62, 0.28, 0.72, 0.2];
    let bestTop = Math.max(0.04, Math.min(0.96 - hRatio, 0.5 - hRatio * 0.5));
    let bestOverlap = Infinity;

    for (const center of candidates) {
      const top = Math.max(0.04, Math.min(0.96 - hRatio, center - hRatio * 0.5));
      const bottom = top + hRatio;
      let overlap = 0;
      for (const r of avoidRanges) {
        overlap += Math.max(0, Math.min(bottom, r.bottom) - Math.max(top, r.top));
      }
      // Slight preference for staying near vertical center when equally clear
      const penalty = overlap + Math.abs(center - 0.5) * 0.04;
      if (penalty < bestOverlap) {
        bestOverlap = penalty;
        bestTop = top;
      }
    }
    return Number(bestTop.toFixed(4));
  };

  if (pages.length === 1) {
    const p = pages[0]!;
    const sliceWRatio = Math.min(0.45, halfWidthMm / Math.max(1, p.widthMm));
    const hRatio = Math.min(0.85, seal.heightMm / Math.max(1, p.heightMm));
    const yRatio = pickCleanYRatio(hRatio, p.avoidYRanges ?? []);
    return [
      {
        id: crypto.randomUUID(),
        sealId: seal.id,
        sealName: seal.name,
        sealType: seal.sealType,
        pageIndex: p.pageIndex,
        xRatio: Number(Math.max(0, 1 - sliceWRatio).toFixed(4)),
        yRatio,
        widthMm: halfWidthMm,
        heightMm: seal.heightMm,
        clipSlice: { sliceIndex: 0, sliceCount: 2 },
      },
    ];
  }

  const out: SealPlacementBox[] = [];
  for (let k = 0; k < pages.length - 1; k++) {
    const leftPage = pages[k]!;
    const rightPage = pages[k + 1]!;
    const leftWRatio = Math.min(0.45, halfWidthMm / Math.max(1, leftPage.widthMm));
    const hRatio = Math.min(0.85, seal.heightMm / Math.max(1, leftPage.heightMm));
    const combinedAvoid = [
      ...(leftPage.avoidYRanges ?? []),
      ...(rightPage.avoidYRanges ?? []),
    ];
    const seamYRatio = pickCleanYRatio(hRatio, combinedAvoid);

    // Left half of seal on Page k right edge
    out.push({
      id: crypto.randomUUID(),
      sealId: seal.id,
      sealName: seal.name,
      sealType: seal.sealType,
      pageIndex: leftPage.pageIndex,
      xRatio: Number(Math.max(0, 1 - leftWRatio).toFixed(4)),
      yRatio: seamYRatio,
      widthMm: halfWidthMm,
      heightMm: seal.heightMm,
      clipSlice: { sliceIndex: 0, sliceCount: 2 },
    });

    // Right half of seal on Page k+1 left edge
    out.push({
      id: crypto.randomUUID(),
      sealId: seal.id,
      sealName: seal.name,
      sealType: seal.sealType,
      pageIndex: rightPage.pageIndex,
      xRatio: 0,
      yRatio: seamYRatio,
      widthMm: halfWidthMm,
      heightMm: seal.heightMm,
      clipSlice: { sliceIndex: 1, sliceCount: 2 },
    });
  }
  return out;
}

function decodePngDataUrl(dataUrl: string): Uint8Array | null {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) return null;
  return new Uint8Array(Buffer.from(dataUrl.slice(prefix.length), 'base64'));
}

/**
 * Takes an original PDF (or PNG/JPEG image) byte buffer, embeds the corporate
 * seals at exact 1:1 millimeter physical dimensions (`1mm = 72/25.4 pt`),
 * including movable/deletable sliced perforation boxes (`clipSlice`) and legacy
 * automatic cross-page perforation fallback when no explicit `clipSlice` boxes exist.
 */
export async function stampDocumentToPdf(input: {
  sourceBytes: Uint8Array;
  sourceMimeType: string;
  placements: SealPlacementBox[];
  enablePerforation: boolean;
  perforationSealId: string | null;
  sealsById: Map<string, ResolvedSealAsset>;
}): Promise<Uint8Array> {
  let pdfDoc: PDFDocument;

  if (input.sourceMimeType === 'application/pdf') {
    pdfDoc = await PDFDocument.load(input.sourceBytes, { ignoreEncryption: true });
  } else if (
    input.sourceMimeType === 'image/png' ||
    input.sourceMimeType === 'image/jpeg' ||
    input.sourceMimeType === 'image/jpg'
  ) {
    pdfDoc = await PDFDocument.create();
    const img =
      input.sourceMimeType === 'image/png'
        ? await pdfDoc.embedPng(input.sourceBytes)
        : await pdfDoc.embedJpg(input.sourceBytes);

    const a4W = 210 * MM_TO_PDF_PT;
    const a4H = 297 * MM_TO_PDF_PT;
    const page = pdfDoc.addPage([a4W, a4H]);
    const scale = Math.min(a4W / img.width, a4H / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    page.drawImage(img, {
      x: (a4W - drawW) / 2,
      y: (a4H - drawH) / 2,
      width: drawW,
      height: drawH,
    });
  } else {
    throw new Error('僅支援對 PDF、PNG 或 JPG 附件執行自動電子用印');
  }

  const pages = pdfDoc.getPages();
  if (pages.length === 0) {
    return pdfDoc.save();
  }
  for (const page of pages) {
    isolateExistingPageGraphicsState(page);
  }

  const embeddedCache = new Map<string, PDFImage>();
  const getEmbeddedSeal = async (sealId: string): Promise<PDFImage | null> => {
    const hit = embeddedCache.get(sealId);
    if (hit) return hit;
    const asset = input.sealsById.get(sealId);
    if (!asset) return null;
    const pngBytes = decodePngDataUrl(asset.imageDataUrl);
    if (!pngBytes) return null;
    const embedded = await pdfDoc.embedPng(pngBytes);
    embeddedCache.set(sealId, embedded);
    return embedded;
  };

  // 1. Stamp explicit placement boxes (full seals + movable/deletable sliced perforation seals)
  for (const box of input.placements) {
    const page = pages[box.pageIndex];
    if (!page) continue;

    const embedded = await getEmbeddedSeal(box.sealId);
    if (!embedded) continue;

    const geo = getPdfPageVisualGeometry(page);
    const { visualWidth: pageW, visualHeight: pageH } = geo;
    const clampedXRatio = Math.max(0, Math.min(0.998, box.xRatio));
    const clampedYRatio = Math.max(0, Math.min(0.995, box.yRatio));

    if (
      box.clipSlice &&
      box.clipSlice.sliceCount >= 2 &&
      box.clipSlice.sliceIndex >= 0 &&
      box.clipSlice.sliceIndex < box.clipSlice.sliceCount
    ) {
      const { sliceIndex, sliceCount } = box.clipSlice;
      const sliceBoxW = Math.max(1.5, box.widthMm) * MM_TO_PDF_PT;
      const fullBoxW = sliceBoxW * sliceCount;
      const boxH = Math.max(5, box.heightMm) * MM_TO_PDF_PT;

      const aspectScale = Math.min(fullBoxW / embedded.width, boxH / embedded.height);
      const fullDrawW = embedded.width * aspectScale;
      const drawH = embedded.height * aspectScale;
      const sliceDrawW = fullDrawW / sliceCount;

      const vx = Math.min(pageW - sliceDrawW, clampedXRatio * pageW + (sliceBoxW - sliceDrawW) / 2);
      const vy = Math.min(pageH - drawH, clampedYRatio * pageH + (boxH - drawH) / 2);

      const clipRaw = visualRectToRawPdfBoundingBox(geo, {
        vx: Math.max(0, vx),
        vy: Math.max(0, vy),
        vw: sliceDrawW,
        vh: drawH,
      });
      const imgDraw = visualRectToPdfDrawParams(geo, {
        vx: Math.max(0, vx) - sliceIndex * sliceDrawW,
        vy: Math.max(0, vy),
        vw: fullDrawW,
        vh: drawH,
      });

      page.pushOperators(
        pushGraphicsState(),
        rectangle(clipRaw.x, clipRaw.y, clipRaw.width, clipRaw.height),
        clip(),
        endPath(),
      );
      page.drawImage(embedded, {
        x: imgDraw.x,
        y: imgDraw.y,
        width: imgDraw.width,
        height: imgDraw.height,
        rotate: imgDraw.rotate,
        opacity: 0.9,
      });
      page.pushOperators(popGraphicsState());
      continue;
    }

    const boxW = Math.max(5, box.widthMm) * MM_TO_PDF_PT;
    const boxH = Math.max(5, box.heightMm) * MM_TO_PDF_PT;

    const aspectScale = Math.min(boxW / embedded.width, boxH / embedded.height);
    const drawW = embedded.width * aspectScale;
    const drawH = embedded.height * aspectScale;

    const vx = clampedXRatio * pageW + (boxW - drawW) / 2;
    const vy = clampedYRatio * pageH + (boxH - drawH) / 2;
    const drawParams = visualRectToPdfDrawParams(geo, {
      vx,
      vy,
      vw: drawW,
      vh: drawH,
    });

    page.drawImage(embedded, {
      x: drawParams.x,
      y: drawParams.y,
      width: drawParams.width,
      height: drawParams.height,
      rotate: drawParams.rotate,
      opacity: 0.92,
    });
  }

  // 2. Legacy automatic cross-page perforation fallback (only when no explicit clipSlice boxes exist)
  const hasExplicitClipSlices = input.placements.some((b) => Boolean(b.clipSlice));
  if (input.enablePerforation && input.perforationSealId && !hasExplicitClipSlices) {
    const perfAsset = input.sealsById.get(input.perforationSealId);
    const embeddedPerf = await getEmbeddedSeal(input.perforationSealId);

    if (perfAsset && embeddedPerf) {
      const boxW = Math.max(10, perfAsset.widthMm) * MM_TO_PDF_PT;
      const boxH = Math.max(10, perfAsset.heightMm) * MM_TO_PDF_PT;
      const aspectScale = Math.min(boxW / embeddedPerf.width, boxH / embeddedPerf.height);
      const drawW = embeddedPerf.width * aspectScale;
      const drawH = embeddedPerf.height * aspectScale;

      const totalPages = pages.length;
      const slices = totalPages === 1 ? 2 : Math.min(totalPages, 12);
      const sliceW = drawW / slices;

      pages.forEach((page, pageIdx) => {
        const geo = getPdfPageVisualGeometry(page);
        const { visualWidth: pageW, visualHeight: pageH } = geo;
        const sliceIdx = pageIdx % slices;

        const clipRaw = visualRectToRawPdfBoundingBox(geo, {
          vx: pageW - sliceW,
          vy: (pageH - drawH) / 2,
          vw: sliceW,
          vh: drawH,
        });
        const imgDraw = visualRectToPdfDrawParams(geo, {
          vx: pageW - (sliceIdx + 1) * sliceW,
          vy: (pageH - drawH) / 2,
          vw: drawW,
          vh: drawH,
        });

        page.pushOperators(
          pushGraphicsState(),
          rectangle(clipRaw.x, clipRaw.y, clipRaw.width, clipRaw.height),
          clip(),
          endPath(),
        );
        page.drawImage(embeddedPerf, {
          x: imgDraw.x,
          y: imgDraw.y,
          width: imgDraw.width,
          height: imgDraw.height,
          rotate: imgDraw.rotate,
          opacity: 0.9,
        });
        page.pushOperators(popGraphicsState());
      });
    }
  }

  return pdfDoc.save();
}
