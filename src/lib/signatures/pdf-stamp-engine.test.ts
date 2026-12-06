import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { stampDocumentToPdf } from './pdf-stamp-engine';

// Minimal valid 1x1 red transparent PNG base64
const TINY_RED_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('pdf-stamp-engine', () => {
  it('stamps explicit 1:1 mm boxes and cross-page perforation seals onto a multi-page PDF', async () => {
    const srcDoc = await PDFDocument.create();
    srcDoc.addPage([595.28, 841.89]); // Page 1 (A4)
    srcDoc.addPage([595.28, 841.89]); // Page 2 (A4)
    srcDoc.addPage([595.28, 841.89]); // Page 3 (A4)
    const sourceBytes = await srcDoc.save();

    const sealsById = new Map([
      [
        'seal-big',
        {
          id: 'seal-big',
          widthMm: 30,
          heightMm: 30,
          imageDataUrl: TINY_RED_PNG_DATA_URL,
        },
      ],
      [
        'seal-small',
        {
          id: 'seal-small',
          widthMm: 18,
          heightMm: 18,
          imageDataUrl: TINY_RED_PNG_DATA_URL,
        },
      ],
    ]);

    const stampedBytes = await stampDocumentToPdf({
      sourceBytes,
      sourceMimeType: 'application/pdf',
      placements: [
        {
          id: 'p1',
          sealId: 'seal-big',
          sealName: '公司大章',
          sealType: 'registration_seal',
          pageIndex: 2,
          xRatio: 0.62,
          yRatio: 0.74,
          widthMm: 30,
          heightMm: 30,
        },
        {
          id: 'p2',
          sealId: 'seal-small',
          sealName: '負責人小章',
          sealType: 'small_seal',
          pageIndex: 2,
          xRatio: 0.78,
          yRatio: 0.77,
          widthMm: 18,
          heightMm: 18,
        },
      ],
      enablePerforation: true,
      perforationSealId: 'seal-big',
      sealsById,
    });

    expect(stampedBytes.byteLength).toBeGreaterThan(sourceBytes.byteLength);
    const loaded = await PDFDocument.load(stampedBytes);
    expect(loaded.getPageCount()).toBe(3);
  });

  it('converts a PNG attachment to an A4 stamped PDF cleanly', async () => {
    const rawPng = Buffer.from(
      TINY_RED_PNG_DATA_URL.slice('data:image/png;base64,'.length),
      'base64',
    );
    const sealsById = new Map([
      [
        'seal-invoice',
        {
          id: 'seal-invoice',
          widthMm: 45,
          heightMm: 30,
          imageDataUrl: TINY_RED_PNG_DATA_URL,
        },
      ],
    ]);

    const out = await stampDocumentToPdf({
      sourceBytes: new Uint8Array(rawPng),
      sourceMimeType: 'image/png',
      placements: [
        {
          id: 'inv-1',
          sealId: 'seal-invoice',
          sealName: '統一發票專用章',
          sealType: 'invoice_seal',
          pageIndex: 0,
          xRatio: 0.65,
          yRatio: 0.72,
          widthMm: 45,
          heightMm: 30,
        },
      ],
      enablePerforation: false,
      perforationSealId: null,
      sealsById,
    });

    const loaded = await PDFDocument.load(out);
    expect(loaded.getPageCount()).toBe(1);
  });
});
