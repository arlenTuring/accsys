import { describe, expect, it } from 'vitest';
import {
  PDFContentStream,
  PDFDocument,
  PDFName,
  concatTransformationMatrix,
  degrees,
  pushGraphicsState,
} from 'pdf-lib';
import {
  computeContainedVisualRect,
  getPdfPageVisualGeometry,
  isolateExistingPageGraphicsState,
  normalizePageRotation,
  visualRectToPdfDrawParams,
  visualRectToRawPdfBoundingBox,
} from './page-geometry';
import { exportAnnotatedPdf } from '@/app/tools/pdf-editor/export-pdf';
import { stampDocumentToPdf } from '@/lib/signatures/pdf-stamp-engine';

/**
 * Evaluates pdf-lib's exact drawImage / drawRectangle CTM:
 *   translate(x, y) -> rotateRadians(deg * pi / 180) -> scale(width, height)
 * on unit-square point (s, t) where:
 *   (0, 0) = upright image bottom-left
 *   (1, 0) = upright image bottom-right
 *   (0, 1) = upright image top-left
 *   (1, 1) = upright image top-right
 */
function evalPdfLibLocalToRaw(
  params: { x: number; y: number; width: number; height: number; rotateDeg: number },
  s: number,
  t: number,
): [number, number] {
  const rad = (params.rotateDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const u = s * params.width;
  const v = t * params.height;
  return [params.x + u * cos - v * sin, params.y + u * sin + v * cos];
}

function multiplyPdfMatrices(
  m1: [number, number, number, number, number, number],
  m2: [number, number, number, number, number, number],
): [number, number, number, number, number, number] {
  // Row-vector PDF CTM composition: M_new = m2 * m1
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a2 * a1 + b2 * c1,
    a2 * b1 + b2 * d1,
    c2 * a1 + d2 * c1,
    c2 * b1 + d2 * d1,
    e2 * a1 + f2 * c1 + e1,
    e2 * b1 + f2 * d1 + f1,
  ];
}

describe('PDF Visual <-> Raw Page Geometry (Rotation 0/90/180/270 + CropBox + CTM Isolation)', () => {
  it('normalizes arbitrary /Rotate angles to 0 | 90 | 180 | 270', () => {
    expect(normalizePageRotation(0)).toBe(0);
    expect(normalizePageRotation(360)).toBe(0);
    expect(normalizePageRotation(90)).toBe(90);
    expect(normalizePageRotation(-270)).toBe(90);
    expect(normalizePageRotation(450)).toBe(90);
    expect(normalizePageRotation(180)).toBe(180);
    expect(normalizePageRotation(-180)).toBe(180);
    expect(normalizePageRotation(270)).toBe(270);
    expect(normalizePageRotation(-90)).toBe(270);
  });

  it.each([
    {
      name: 'Portrait /Rotate 0',
      media: [0, 0, 595, 842] as const,
      crop: null,
      rotate: 0,
    },
    {
      name: 'Sideways-scanned Landscape /Rotate 90 (viewed as Portrait 595x842)',
      media: [0, 0, 842, 595] as const,
      crop: null,
      rotate: 90,
    },
    {
      name: 'Upside-down /Rotate 180',
      media: [0, 0, 595, 842] as const,
      crop: null,
      rotate: 180,
    },
    {
      name: 'Sideways-scanned Landscape /Rotate 270 (exact 在職證明書 scanner case)',
      media: [0, 0, 842, 595] as const,
      crop: null,
      rotate: 270,
    },
    {
      name: 'Cropped + Offset CropBox with /Rotate 270',
      media: [0, 0, 900, 650] as const,
      crop: [48, 36, 780, 540] as const,
      rotate: 270,
    },
    {
      name: 'Cropped + Offset CropBox with /Rotate 90',
      media: [-20, -15, 900, 650] as const,
      crop: [30, 25, 760, 520] as const,
      rotate: 90,
    },
    {
      name: 'Cropped + Offset CropBox with /Rotate 180',
      media: [0, 0, 650, 900] as const,
      crop: [25, 40, 580, 800] as const,
      rotate: 180,
    },
  ])(
    'matches pdfjs-dist PageViewport pixel-for-pixel (position + upright orientation) for $name',
    async ({ media, crop, rotate }) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage([media[2], media[3]]);
      page.setMediaBox(media[0], media[1], media[2], media[3]);
      if (crop) {
        page.setCropBox(crop[0], crop[1], crop[2], crop[3]);
      }
      page.setRotation(degrees(rotate));

      const geo = getPdfPageVisualGeometry(page);
      const savedBytes = await pdfDoc.save();

      // Load the exact PDF into pdfjs-dist (the real browser renderer)
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const loadingTask = pdfjs.getDocument({
        data: new Uint8Array(savedBytes),
        disableFontFace: true,
        isEvalSupported: false,
        verbosity: 0,
      });
      const renderedDoc = await loadingTask.promise;
      const pdfjsPage = await renderedDoc.getPage(1);
      const viewport = pdfjsPage.getViewport({ scale: 1 });

      // 1. Visual dimensions must match pdfjs-dist viewport dimensions 1:1
      expect(geo.visualWidth).toBeCloseTo(viewport.width, 4);
      expect(geo.visualHeight).toBeCloseTo(viewport.height, 4);

      // 2. Simulate 5 ID-card masking boxes ("***") arranged vertically in a table column
      const columnMasks = [0.35, 0.42, 0.49, 0.56, 0.63].map((yFrac, idx) => ({
        vx: (idx < 2 ? 0.455 : 0.448) * geo.visualWidth,
        vy: yFrac * geo.visualHeight,
        vw: 0.045 * geo.visualWidth,
        vh: 0.018 * geo.visualHeight,
      }));

      for (const target of columnMasks) {
        const draw = visualRectToPdfDrawParams(geo, target);

        const [blRawX, blRawY] = evalPdfLibLocalToRaw(draw, 0, 0);
        const [brRawX, brRawY] = evalPdfLibLocalToRaw(draw, 1, 0);
        const [tlRawX, tlRawY] = evalPdfLibLocalToRaw(draw, 0, 1);
        const [trRawX, trRawY] = evalPdfLibLocalToRaw(draw, 1, 1);

        const [blVx, blVy] = viewport.convertToViewportPoint(blRawX, blRawY);
        const [brVx, brVy] = viewport.convertToViewportPoint(brRawX, brRawY);
        const [tlVx, tlVy] = viewport.convertToViewportPoint(tlRawX, tlRawY);
        const [trVx, trVy] = viewport.convertToViewportPoint(trRawX, trRawY);

        expect(tlVx).toBeCloseTo(target.vx, 3);
        expect(tlVy).toBeCloseTo(target.vy, 3);

        expect(trVx).toBeCloseTo(target.vx + target.vw, 3);
        expect(trVy).toBeCloseTo(target.vy, 3);

        expect(blVx).toBeCloseTo(target.vx, 3);
        expect(blVy).toBeCloseTo(target.vy + target.vh, 3);

        expect(brVx).toBeCloseTo(target.vx + target.vw, 3);
        expect(brVy).toBeCloseTo(target.vy + target.vh, 3);

        const rawClip = visualRectToRawPdfBoundingBox(geo, target);
        const [c1x, c1y] = viewport.convertToViewportPoint(rawClip.x, rawClip.y);
        const [c2x, c2y] = viewport.convertToViewportPoint(
          rawClip.x + rawClip.width,
          rawClip.y + rawClip.height,
        );
        expect(Math.min(c1x, c2x)).toBeCloseTo(target.vx, 3);
        expect(Math.max(c1x, c2x)).toBeCloseTo(target.vx + target.vw, 3);
        expect(Math.min(c1y, c2y)).toBeCloseTo(target.vy, 3);
        expect(Math.max(c1y, c2y)).toBeCloseTo(target.vy + target.vh, 3);
      }

      await renderedDoc.destroy();
    },
  );

  it('isolates unbalanced q + rotated cm operators left behind by broken scanner content streams', async () => {
    const srcDoc = await PDFDocument.create();
    const page = srcDoc.addPage([595, 842]);

    // Maliciously inject a broken scanner content stream that applies a 90° rotation CTM
    // AND pushes an extra unclosed `q` without matching `Q`!
    const brokenScannerStream = PDFContentStream.of(srcDoc.context.obj({}), [
      concatTransformationMatrix(0, -1, 1, 0, 0, 842),
      pushGraphicsState(),
      concatTransformationMatrix(842, 0, 0, 595, 0, 0),
    ]);
    page.node.set(
      PDFName.Contents,
      srcDoc.context.register(brokenScannerStream),
    );
    const brokenBytes = await srcDoc.save();

    const transparentPng1x1 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQYV2P4z8DwHwAFgwJ/l7XpNwAAAABJRU5ErkJggg==';

    const copyBuf = new ArrayBuffer(brokenBytes.byteLength);
    new Uint8Array(copyBuf).set(brokenBytes);

    const exported = await exportAnnotatedPdf(
      copyBuf,
      [
        {
          id: 'mask_img',
          type: 'image',
          pageIndex: 0,
          x: 0.4,
          y: 0.3,
          width: 0.1,
          height: 0.05,
          src: transparentPng1x1,
        },
      ],
      [{ width: 595, height: 842 }],
    );

    // Inspect the actual CTM inside pdfjs-dist when painting our appended image!
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(exported),
      disableFontFace: true,
      isEvalSupported: false,
      verbosity: 0,
    }).promise;
    const p1 = await doc.getPage(1);
    const ops = await p1.getOperatorList();

    let ctm: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
    const stack: [number, number, number, number, number, number][] = [];
    let lastImageCtm: [number, number, number, number, number, number] | null = null;

    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === pdfjs.OPS.save) {
        stack.push([...ctm]);
      } else if (fn === pdfjs.OPS.restore) {
        ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
      } else if (fn === pdfjs.OPS.transform) {
        ctm = multiplyPdfMatrices(
          ctm,
          args as [number, number, number, number, number, number],
        );
      } else if (fn === pdfjs.OPS.paintImageXObject) {
        lastImageCtm = [...ctm];
      }
    }

    expect(lastImageCtm).not.toBeNull();
    // Despite the broken scanner stream's 90° rotation + unclosed `q`, our image CTM
    // must have ZERO rotation skew (b ≈ 0, c ≈ 0) and exact centered upright translation!
    const expectedCenteredX = 0.4 * 595 + (0.1 * 595 - 0.05 * 842) / 2;
    expect(lastImageCtm![1]).toBeCloseTo(0, 4);
    expect(lastImageCtm![2]).toBeCloseTo(0, 4);
    expect(lastImageCtm![4]).toBeCloseTo(expectedCenteredX, 2);
    await doc.destroy();

    // Direct idempotency check on isolateExistingPageGraphicsState
    const checkDoc = await PDFDocument.load(exported);
    expect(() => isolateExistingPageGraphicsState(checkDoc.getPages()[0]!)).not.toThrow();
  });

  it('exports annotations & corporate seals upright onto /Rotate 270 scanned PDFs end-to-end', async () => {
    const srcDoc = await PDFDocument.create();
    const p = srcDoc.addPage([842, 595]); // sideways scanner raw page
    p.setRotation(degrees(270)); // displayed as 595 x 842 portrait
    const rawBytes = await srcDoc.save();

    const transparentPng1x1 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQYV2P4z8DwHwAFgwJ/l7XpNwAAAABJRU5ErkJggg==';

    const copyBuf = new ArrayBuffer(rawBytes.byteLength);
    new Uint8Array(copyBuf).set(rawBytes);

    const exportedPdf = await exportAnnotatedPdf(
      copyBuf,
      [
        {
          id: 'mask_rect_1',
          type: 'rect',
          pageIndex: 0,
          x: 0.45,
          y: 0.35,
          width: 0.05,
          height: 0.02,
          strokeColor: '#FFFFFF',
          fillColor: '#FFFFFF',
          strokeWidth: 1,
        },
        {
          id: 'sig_img_1',
          type: 'image',
          isSignature: true,
          pageIndex: 0,
          x: 0.45,
          y: 0.42,
          width: 0.06,
          height: 0.03,
          src: transparentPng1x1,
        },
      ],
      [{ width: 803, height: 1136 }],
    );

    const stampedPdf = await stampDocumentToPdf({
      sourceBytes: exportedPdf,
      sourceMimeType: 'application/pdf',
      placements: [
        {
          id: 'seal_box_1',
          sealId: 'seal_1',
          sealName: '公司大章',
          sealType: 'registration_seal',
          pageIndex: 0,
          xRatio: 0.65,
          yRatio: 0.78,
          widthMm: 30,
          heightMm: 30,
        },
      ],
      enablePerforation: true,
      perforationSealId: 'seal_1',
      sealsById: new Map([
        [
          'seal_1',
          {
            id: 'seal_1',
            widthMm: 30,
            heightMm: 30,
            imageDataUrl: transparentPng1x1,
          },
        ],
      ]),
    });

    const reloaded = await PDFDocument.load(stampedPdf);
    expect(reloaded.getPageCount()).toBe(1);
    expect(reloaded.getPages()[0]!.getRotation().angle).toBe(270);

    const fitted = computeContainedVisualRect(
      { vx: 100, vy: 200, vw: 120, vh: 60 },
      300,
      100,
    );
    expect(fitted).toEqual({ vx: 100, vy: 210, vw: 120, vh: 40 });
  });
});
