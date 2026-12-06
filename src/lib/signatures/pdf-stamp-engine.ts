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
  widthMm: number;
  heightMm: number;
};

export type ResolvedSealAsset = {
  id: string;
  widthMm: number;
  heightMm: number;
  imageDataUrl: string;
};

function decodePngDataUrl(dataUrl: string): Uint8Array | null {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) return null;
  return new Uint8Array(Buffer.from(dataUrl.slice(prefix.length), 'base64'));
}

/**
 * Takes an original PDF (or PNG/JPEG image) byte buffer, embeds the corporate
 * seals at exact 1:1 millimeter physical dimensions (`1mm = 72/25.4 pt`), and
 * optionally applies an automatic cross-page right-edge perforation seal (`騎縫章`).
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

    // Fit onto standard A4 portrait (210mm x 297mm) with subtle margin if image is large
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

  // 1. Stamp explicit placement boxes at exact 1:1 physical mm size
  for (const box of input.placements) {
    const page = pages[box.pageIndex];
    if (!page) continue;

    const embedded = await getEmbeddedSeal(box.sealId);
    if (!embedded) continue;

    const geo = getPdfPageVisualGeometry(page);
    const { visualWidth: pageW, visualHeight: pageH } = geo;
    const boxW = Math.max(5, box.widthMm) * MM_TO_PDF_PT;
    const boxH = Math.max(5, box.heightMm) * MM_TO_PDF_PT;

    const aspectScale = Math.min(boxW / embedded.width, boxH / embedded.height);
    const drawW = embedded.width * aspectScale;
    const drawH = embedded.height * aspectScale;

    const clampedXRatio = Math.max(0, Math.min(0.98, box.xRatio));
    const clampedYRatio = Math.max(0, Math.min(0.98, box.yRatio));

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

  // 2. Automatic Cross-Page Perforation Seal (騎縫章) along visual right edge vertical center
  if (input.enablePerforation && input.perforationSealId) {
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
