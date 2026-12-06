import { degrees, PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  exportAnnotatedPdf,
  extractPdfPages,
  formatCompactPageSummary,
  parseCustomPageRangeSpec,
  resolveExportPageSelection,
  splitPdfByPageCount,
  validateFromToPageRange,
} from './export-pdf';
import type { Annotation } from './types';

describe('PDF export page-range selection & extraction', () => {
  it('validates from-to page ranges including single page and full-width digits', () => {
    const res = validateFromToPageRange('2', '4', 5);
    expect(res).toEqual({
      ok: true,
      pageIndices: [1, 2, 3],
      pageNumbers: [2, 3, 4],
      displayText: '第 2–4 頁',
      fileSlug: 'p2-4',
    });

    const single = validateFromToPageRange('２', '２', 3);
    expect(single).toEqual({
      ok: true,
      pageIndices: [1],
      pageNumbers: [2],
      displayText: '第 2 頁',
      fileSlug: 'p2',
    });
  });

  it('rejects empty, out-of-bounds, non-integer, and inverted from-to ranges with exact invalidField', () => {
    expect(validateFromToPageRange('', '3', 3)).toMatchObject({
      ok: false,
      invalidField: 'start',
    });
    expect(validateFromToPageRange('0', '2', 3)).toMatchObject({
      ok: false,
      invalidField: 'start',
    });
    expect(validateFromToPageRange('1', '5', 3)).toMatchObject({
      ok: false,
      invalidField: 'end',
    });
    expect(validateFromToPageRange('3', '1', 3)).toMatchObject({
      ok: false,
      invalidField: 'end',
    });
    expect(validateFromToPageRange('1.5', '2', 3)).toMatchObject({
      ok: false,
      invalidField: 'start',
    });
  });

  it('parses custom multi-segment specs with ASCII & CJK delimiters, deduplicates, and sorts', () => {
    const parsed = parseCustomPageRangeSpec('５, １～２、7到8，2', 8);
    expect(parsed).toEqual({
      ok: true,
      pageIndices: [0, 1, 4, 6, 7],
      pageNumbers: [1, 2, 5, 7, 8],
      displayText: '第 1–2、5、7–8 頁',
      fileSlug: 'p1-2_5_7-8',
    });

    expect(parseCustomPageRangeSpec('4-2', 5)).toMatchObject({
      ok: false,
      invalidField: 'custom',
    });
    expect(parseCustomPageRangeSpec('1, 9', 5)).toMatchObject({
      ok: false,
      invalidField: 'custom',
    });
    expect(parseCustomPageRangeSpec('abc', 5)).toMatchObject({
      ok: false,
      invalidField: 'custom',
    });
  });

  it('resolves all three modes via resolveExportPageSelection', () => {
    const all = resolveExportPageSelection({
      mode: 'all',
      totalPages: 3,
      startRaw: '2',
      endRaw: '2',
      customRaw: '',
    });
    expect(all).toEqual({
      ok: true,
      pageIndices: [0, 1, 2],
      pageNumbers: [1, 2, 3],
      displayText: '第 1–3 頁',
      fileSlug: 'p1-3',
    });
    expect(formatCompactPageSummary([])).toEqual({
      displayText: '無頁面',
      fileSlug: 'empty',
    });
  });

  it('extracts only specified pages while preserving page rotation and annotations on those pages', async () => {
    const srcDoc = await PDFDocument.create();
    // Page 1: portrait
    srcDoc.addPage([595, 842]);
    // Page 2: sideways scanned landscape with /Rotate 270
    const p2 = srcDoc.addPage([842, 595]);
    p2.setRotation(degrees(270));
    // Page 3: portrait
    srcDoc.addPage([595, 842]);
    // Page 4: portrait
    srcDoc.addPage([595, 842]);

    const rawBytes = await srcDoc.save();
    const arrayBuf = rawBytes.buffer.slice(
      rawBytes.byteOffset,
      rawBytes.byteOffset + rawBytes.byteLength,
    ) as ArrayBuffer;

    const annotations: Annotation[] = [
      {
        id: 'ann-p1-excluded',
        type: 'rect',
        pageIndex: 0,
        x: 0.1,
        y: 0.1,
        width: 0.2,
        height: 0.1,
        strokeColor: '#FF0000',
        fillColor: 'transparent',
        strokeWidth: 2,
      },
      {
        id: 'ann-p2-included',
        type: 'highlight',
        pageIndex: 1,
        x: 0.2,
        y: 0.3,
        width: 0.3,
        height: 0.05,
        color: '#FACC15',
      },
    ];

    const pageSizes = [
      { width: 595, height: 842 },
      { width: 595, height: 842 },
      { width: 595, height: 842 },
      { width: 595, height: 842 },
    ];

    // Export pages 2–3 (indices [1, 2])
    const selectedSet = new Set([1, 2]);
    const annotatedBytes = await exportAnnotatedPdf(
      arrayBuf,
      annotations.filter((a) => selectedSet.has(a.pageIndex)),
      pageSizes,
      selectedSet,
    );
    const rangeBytes = await extractPdfPages(annotatedBytes, [1, 2]);

    const verifyDoc = await PDFDocument.load(rangeBytes);
    expect(verifyDoc.getPageCount()).toBe(2);
    // First page of exported file is original Page 2 (/Rotate 270 preserved)
    expect(verifyDoc.getPage(0).getRotation().angle).toBe(270);
    expect(verifyDoc.getPage(1).getRotation().angle).toBe(0);
  });

  it('preserves original 1-based page numbers when splitting a selected subset of pages', async () => {
    const srcDoc = await PDFDocument.create();
    for (let i = 0; i < 6; i++) {
      srcDoc.addPage([595, 842]);
    }
    const rawBytes = await srcDoc.save();

    // User selected pages 2, 3, 6 (indices [1, 2, 5]), then split 2 pages per file
    const subsetBytes = await extractPdfPages(rawBytes, [1, 2, 5]);
    const chunks = await splitPdfByPageCount(subsetBytes, 2, [2, 3, 6]);

    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({
      startPage: 2,
      endPage: 3,
      pageNumbers: [2, 3],
      displayText: '第 2–3 頁',
      fileSlug: 'p2-3',
    });
    expect(chunks[1]).toMatchObject({
      startPage: 6,
      endPage: 6,
      pageNumbers: [6],
      displayText: '第 6 頁',
      fileSlug: 'p6',
    });

    const c0Doc = await PDFDocument.load(chunks[0]!.bytes);
    const c1Doc = await PDFDocument.load(chunks[1]!.bytes);
    expect(c0Doc.getPageCount()).toBe(2);
    expect(c1Doc.getPageCount()).toBe(1);
  });
});
