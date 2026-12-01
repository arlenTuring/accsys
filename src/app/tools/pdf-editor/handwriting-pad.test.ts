import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { computeContainedImageRect, exportAnnotatedPdf } from './export-pdf';
import { computeStrokesBoundingBox, type InkStroke } from './handwriting-pad';
import { computeProportionalPageBox, resolveCrossPageDragUpdate } from './pdf-editor-app';

describe('PDF Editor handwriting & movable signature image helpers', () => {
  it('returns null bounding box when strokes are empty', () => {
    expect(computeStrokesBoundingBox([])).toBeNull();
    expect(
      computeStrokesBoundingBox([{ points: [], color: '#111111', width: 3.5 }])
    ).toBeNull();
  });

  it('computes tight cropped bounding box around signature strokes with padding and clamping', () => {
    const strokes: InkStroke[] = [
      {
        color: '#0F2D5C',
        width: 4,
        points: [
          { x: 100, y: 80 },
          { x: 240, y: 120 },
        ],
      },
      {
        color: '#0F2D5C',
        width: 4,
        points: [
          { x: 150, y: 60 },
          { x: 190, y: 140 },
        ],
      },
    ];

    const bbox = computeStrokesBoundingBox(strokes, 640, 240, 8);
    expect(bbox).not.toBeNull();
    // minX = 100 - 2 - 8 = 90; maxX = 240 + 2 + 8 = 250 -> width = 160
    // minY = 60 - 2 - 8 = 50; maxY = 140 + 2 + 8 = 150 -> height = 100
    expect(bbox).toEqual({
      minX: 90,
      minY: 50,
      maxX: 250,
      maxY: 150,
      width: 160,
      height: 100,
    });
  });

  it('clamps strokes near canvas edges cleanly within bounds', () => {
    const strokes: InkStroke[] = [
      {
        color: '#111111',
        width: 6,
        points: [
          { x: 2, y: 3 },
          { x: 639, y: 238 },
        ],
      },
    ];
    const bbox = computeStrokesBoundingBox(strokes, 640, 240, 8);
    expect(bbox).toEqual({
      minX: 0,
      minY: 0,
      maxX: 640,
      maxY: 240,
      width: 640,
      height: 240,
    });
  });

  it('preserves exact signature aspect ratio on landscape A4 PDF pages', () => {
    // 3:1 wide signature placed on a landscape A4 page (842 x 595)
    const box = computeProportionalPageBox({
      imgWidthPx: 240,
      imgHeightPx: 80,
      pageWidthPx: 842,
      pageHeightPx: 595,
      isSignature: true,
    });

    const renderedWidthPx = box.width * 842;
    const renderedHeightPx = box.height * 595;
    expect(renderedWidthPx / renderedHeightPx).toBeCloseTo(3, 1);
  });

  it('fits contained image rect without stretching during PDF export', () => {
    // 300x100 (3:1) signature inside a 150x150 square box at (20, 40)
    const rect = computeContainedImageRect(20, 40, 150, 150, 300, 100);
    expect(rect.width).toBeCloseTo(150, 4);
    expect(rect.height).toBeCloseTo(50, 4);
    expect(rect.x).toBeCloseTo(20, 4);
    expect(rect.y).toBeCloseTo(90, 4);
  });

  it('embeds a transparent PNG signature annotation into exported PDF bytes cleanly', async () => {
    const srcPdf = await PDFDocument.create();
    srcPdf.addPage([842, 595]);
    const originalBytes = await srcPdf.save();

    // Minimal valid 1x1 transparent PNG data URL
    const transparentPng1x1 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQYV2P4z8DwHwAFgwJ/l7XpNwAAAABJRU5ErkJggg==';

    const copyBuf = new ArrayBuffer(originalBytes.byteLength);
    new Uint8Array(copyBuf).set(originalBytes);

    const outBytes = await exportAnnotatedPdf(
      copyBuf,
      [
        {
          id: 'sig_1',
          type: 'image',
          isSignature: true,
          pageIndex: 0,
          x: 0.82,
          y: 0.45,
          width: 0.12,
          height: 0.04,
          src: transparentPng1x1,
        },
      ],
      [{ width: 842, height: 595 }]
    );

    const reloaded = await PDFDocument.load(outBytes);
    expect(reloaded.getPageCount()).toBe(1);
    expect(outBytes.byteLength).toBeGreaterThan(originalBytes.byteLength);
  });

  it('moves dragged signature seamlessly from Page 1 onto Page 2 across page gap', () => {
    const pageRects = [
      { pageIndex: 0, left: 100, top: 0, width: 800, height: 560 },
      { pageIndex: 1, left: 100, top: 610, width: 800, height: 560 },
    ];

    // Pointer dragged down onto Page 2's signature column (x = 760, y = 850)
    const moved = resolveCrossPageDragUpdate({
      clientX: 760,
      clientY: 850,
      offsetX: 40,
      offsetY: 15,
      annWidthPx: 80,
      annHeightPx: 30,
      isImage: true,
      pageRects,
    });

    expect(moved).not.toBeNull();
    expect(moved!.pageIndex).toBe(1);
    expect(moved!.x).toBeCloseTo((760 - 40 - 100) / 800, 4);
    expect(moved!.y).toBeCloseTo((850 - 15 - 610) / 560, 4);
    expect(moved!.width).toBeCloseTo(80 / 800, 4);
    expect(moved!.height).toBeCloseTo(30 / 560, 4);
  });
});
