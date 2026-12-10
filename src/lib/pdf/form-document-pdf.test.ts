import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  resolveFormExportTargetFromUrl,
  buildFormPdfExportHref,
} from '@/app/components/print-button';
import { renderEnterpriseFormPdf } from './form-document-pdf';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function makeSampleSignatureDataUrl(): string {
  const w = 180;
  const h = 64;
  const raw = Buffer.alloc((w * 4 + 1) * h, 0);
  const putDot = (cx: number, cy: number, r = 1.4) => {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const x = Math.round(cx + dx);
        const y = Math.round(cy + dy);
        if (x < 0 || x >= w || y < 0 || y >= h) continue;
        const dist = Math.hypot(cx - x, cy - y);
        if (dist > r + 0.8) continue;
        const alpha = Math.round(Math.max(0, Math.min(1, r + 0.8 - dist)) * 235);
        const off = y * (w * 4 + 1) + 1 + x * 4;
        raw[off] = 20;
        raw[off + 1] = 32;
        raw[off + 2] = 56;
        raw[off + 3] = Math.max(raw[off + 3]!, alpha);
      }
    }
  };
  const stroke = (pts: Array<[number, number]>) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i]!;
      const [x1, y1] = pts[i + 1]!;
      const steps = Math.max(12, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        putDot(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
      }
    }
  };
  // Stylized three-character cursive signature flourish
  stroke([[18, 16], [44, 15], [40, 29], [20, 29], [22, 16]]);
  stroke([[31, 29], [28, 36], [16, 38], [46, 37], [43, 51], [18, 50], [20, 38]]);
  stroke([[66, 15], [96, 14], [81, 25], [82, 34], [75, 33]]);
  stroke([[62, 37], [102, 35], [99, 50], [65, 50], [66, 37], [78, 50], [89, 36]]);
  stroke([[116, 18], [136, 17], [126, 17], [125, 48], [115, 50], [139, 43]]);
  stroke([[147, 15], [144, 34], [136, 51], [145, 35], [165, 51]]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

const SAMPLE_SIG_PNG = makeSampleSignatureDataUrl();

async function extractPdfText(bytes: Uint8Array): Promise<{ pages: number; linesByPage: string[] }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true }).promise;
  const linesByPage: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items.map((x) => ('str' in x ? x.str : '')).join(' ');
    linesByPage.push(pageText);
  }
  return { pages: doc.numPages, linesByPage };
}

describe('Enterprise Form Document PDF Renderer', () => {
  it('renders structured A4 portrait PDF with CJK labels, word-safe wrapping, audit table, and framed signatures', async () => {
    const pdfBytes = await renderEnterpriseFormPdf({
      documentBadgeTitle: '企業電子簽核核准憑證（不可變快照）',
      formName: '公出差旅申請單',
      formNumber: '20261122BT0026',
      caseNumber: 'CASE-20261122-0026',
      status: 'approved',
      version: 3,
      applicantName: '呂孟耿',
      applicantSignatureDataUrl: SAMPLE_SIG_PNG,
      departmentName: '資訊安全暨專案研發部',
      submittedAt: '2026-11-22T03:48:00.000Z',
      approvedAt: '2026-11-22T03:48:00.000Z',
      generatedAtText: '2026/12/09 18:15',
      sections: [
        {
          title: '差旅申請內容',
          blocks: [
            {
              kind: 'kv',
              items: [
                { label: '出差起始時間', value: '2026-11-24 08:30' },
                { label: '出差結束時間', value: '2026-11-25 18:30' },
                { label: '預支旅費', value: 'NT$ 3,500', emphasize: true },
                { label: '職務代理人', value: '呂孟耿' },
                { label: '出差地點', value: '桃園龜山自駕車測試場及新竹科學園區研發中心', span: 2 },
                { label: '簽核代理備註', value: '公出期間由資訊安全部主管協同代理緊急事務', span: 2 },
                {
                  label: '出差事由',
                  value: '[AI建單][GO] 呂孟耿(0054) 赴桃園龜山與新竹自駕測試場域執行實車耐久度測試與系統校準',
                  span: 2,
                },
                {
                  label: '行程概要',
                  value:
                    'Day 1: 台北總部出發 → 桃園龜山測試場實車感測器標定；Day 2: 新竹研發中心控台聯調 → 返回台北總部',
                  span: 2,
                },
              ],
            },
          ],
        },
      ],
      approvalNodes: [
        {
          label: '申請單位主管',
          approverName: '沈大維',
          delegatedFromName: null,
          state: 'approved',
          actedAt: '2026-11-22T03:48:00.000Z',
          comment: null,
        },
        {
          label: '總經理',
          approverName: '沈大維',
          delegatedFromName: null,
          state: 'auto_approved',
          actedAt: '2026-11-22T03:48:00.000Z',
          comment: null,
        },
        {
          label: '資安暨專案主管會簽',
          approverName: '呂孟耿',
          delegatedFromName: null,
          state: 'approved',
          actedAt: '2026-11-22T03:48:00.000Z',
          comment: '同意前往實車耐久測試場域',
          signatureDataUrl: SAMPLE_SIG_PNG,
        },
      ],
      attestationLines: [
        '本文件為核准當下之不可變 PDF 快照，來源單後續變更不會改寫此檔。',
        '列印姓名不等於數位簽章；雜湊僅供完整性核對。（表單版本 v3，accsys-approved-pdf-v3）',
      ],
    });

    if (process.env.SAVE_SAMPLE_PDF_PATH) {
      writeFileSync(process.env.SAVE_SAMPLE_PDF_PATH, pdfBytes);
    }

    expect(pdfBytes.length).toBeGreaterThan(1_000_000);
    expect(pdfBytes.length).toBeLessThan(6_000_000);

    const parsed = await PDFDocument.load(pdfBytes);
    expect(parsed.getPageCount()).toBe(1);

    const { pages, linesByPage } = await extractPdfText(pdfBytes);
    expect(pages).toBe(1);
    const fullText = linesByPage.join('\n');
    const compactText = fullText.replace(/\s+/g, '');

    // Core S6 acceptance & readability invariants
    expect(compactText).toContain('20261122BT0026');
    expect(compactText).toContain('出差地點：');
    expect(compactText).toContain('出差事由：');
    expect(compactText).toContain('已核准');
    expect(compactText).toContain('系統代簽');
    expect(compactText).toContain('資安暨專案主管會簽');
    expect(compactText).toContain('第1/1頁');

    // ASCII identifier must stay intact as one token, never split mid-word across lines
    expect(fullText).toContain('accsys-approved-pdf-v3');
  }, 30_000);

  it('paginates multi-page line-item tables cleanly with repeating headers and page numbering', async () => {
    const rows = Array.from({ length: 48 }, (_, idx) => [
      String(idx + 1),
      `2026/11/${String((idx % 28) + 1).padStart(2, '0')}`,
      '交通費',
      '台北 → 新竹高鐵往返與園區接駁計程車資報支項目',
      '1,490',
    ]);

    const pdfBytes = await renderEnterpriseFormPdf({
      formName: '出差報告暨旅費報支單',
      formNumber: '20261130TE0088',
      status: 'pending_approval',
      applicantName: '測試員工',
      departmentName: '系統工程部',
      submittedAt: '2026-11-30T02:00:00.000Z',
      generatedAtText: '2026/12/09 18:20',
      sections: [
        {
          title: '出差旅費結算明細',
          blocks: [
            {
              kind: 'table',
              columns: [
                { header: '#', align: 'center', weight: 0.45 },
                { header: '日期', align: 'center', weight: 1.0 },
                { header: '類別', align: 'center', weight: 0.9 },
                { header: '備註說明', align: 'left', weight: 2.8 },
                { header: '新臺幣金額', align: 'right', weight: 1.2 },
              ],
              rows,
              footerRows: [{ label: '差旅報支合計', value: 'NT$ 71,520', emphasize: true }],
            },
          ],
        },
      ],
      approvalNodes: [],
    });

    const { pages, linesByPage } = await extractPdfText(pdfBytes);
    expect(pages).toBeGreaterThanOrEqual(2);
    expect(linesByPage[0]!.replace(/\s+/g, '')).toContain(`第1/${pages}頁`);
    expect(linesByPage[1]!.replace(/\s+/g, '')).toContain('（續頁）');
    expect(linesByPage[pages - 1]!.replace(/\s+/g, '')).toContain('NT$71,520');
  }, 30_000);

  it('splits travel-expense costItems into horizontal category summary + per-category blocks + grand total in PDF', async () => {
    const { buildCustomFormPdfSections } = await import('./form-export-service');
    const { parseDefinition } = await import('@/lib/custom-forms/definition');
    const { TRAVEL_EXPENSE_FORM } = await import('@/lib/custom-forms/migrated/travel');
    const parsed = parseDefinition(TRAVEL_EXPENSE_FORM.schema, TRAVEL_EXPENSE_FORM.flow);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const sections = await buildCustomFormPdfSections({
      schema: parsed.schema,
      preloadedLabels: { '33333333-3333-4333-8333-333333333333': '高雄自駕車專案' },
      data: {
        budgetCodeId: '33333333-3333-4333-8333-333333333333',
        advanceAmount: '2000',
        tripStartDate: '2026-12-01',
        tripEndDate: '2026-12-02',
        purpose: '高雄場域實測',
        tripOrderNo: '20261128BT0009',
        companions: '無',
        reportItems: {
          rows: [{ tripDate: '2026-12-01', location: '高雄', itinerary: '實測', timeSlot: '09:00-18:00' }],
          total: null,
        },
        costItems: {
          rows: [
            {
              expenseDate: '2026-12-01',
              category: '交通費',
              fromStation: '台北',
              toStation: '左營',
              summary: '高鐵往返',
              currency: 'TWD',
              amount: '2980.00',
              exchangeRate: 1,
              twdAmount: '2980.00',
            },
            {
              expenseDate: '2026-12-01',
              category: '住宿費',
              summary: '高雄商旅住宿 1 晚',
              currency: 'TWD',
              amount: '2500.00',
              exchangeRate: 1,
              twdAmount: '2500.00',
            },
            {
              expenseDate: '2026-12-02',
              category: '車資',
              mileage: '10',
              summary: '場域接駁計程車',
              currency: 'TWD',
              amount: '350.00',
              exchangeRate: 1,
              twdAmount: '350.00',
            },
          ],
          total: '5830.00',
        },
      },
    });

    const costSection = sections.find((s) => s.title.includes('出差旅費結算'));
    expect(costSection).toBeDefined();
    const tableTitles = (costSection?.blocks ?? [])
      .filter((b) => b.kind === 'table')
      .map((b) => (b.kind === 'table' ? b.title : ''));

    expect(tableTitles).toEqual([
      '各類別費用統計總表',
      '【交通費】報支明細（1 筆）',
      '【車資】報支明細（1 筆）',
      '【住宿費】報支明細（1 筆）',
    ]);

    const pdfBytes = await renderEnterpriseFormPdf({
      formName: '出差報告暨旅費報支單',
      formNumber: '20261209TR0001',
      status: 'approved',
      applicantName: '阮振瑋',
      departmentName: '研發部',
      submittedAt: '2026-12-09T10:00:00.000Z',
      generatedAtText: '2026/12/09 19:00',
      sections,
      approvalNodes: [],
    });

    const { linesByPage } = await extractPdfText(pdfBytes);
    const compact = linesByPage.join('\n').replace(/\s+/g, '');
    expect(compact).toContain('各類別費用統計總表');
    expect(compact).toContain('機票費');
    expect(compact).toContain('交通費');
    expect(compact).toContain('車資');
    expect(compact).toContain('日支費');
    expect(compact).toContain('住宿費');
    expect(compact).toContain('雜費');
    expect(compact).toContain('【交通費】報支明細');
    expect(compact).toContain('【車資】報支明細');
    expect(compact).toContain('【住宿費】報支明細');
    expect(compact).toContain('NT$5,830');
    expect(compact).toContain('公司應補發');
    expect(compact).toContain('NT$3,830');
  }, 30_000);
});

describe('resolveFormExportTargetFromUrl', () => {
  const uid = '11111111-2222-3333-4444-555555555555';

  it('resolves all 13 ACCSYS form route patterns accurately', () => {
    expect(resolveFormExportTargetFromUrl(`/f/business-trip/${uid}`)).toEqual({
      formType: 'custom',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/requests/${uid}`)).toEqual({
      formType: 'purchase_request',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/purchase-orders/${uid}`)).toEqual({
      formType: 'purchase_order',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/acceptances/${uid}`)).toEqual({
      formType: 'acceptance',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/expense-requests/${uid}`)).toEqual({
      formType: 'expense_request',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/travel-expenses/${uid}?print=1`)).toEqual({
      formType: 'travel_expense',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/expense-claims/department/${uid}`)).toEqual({
      formType: 'department_expense',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/expense-claims/project/${uid}`)).toEqual({
      formType: 'project_expense',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/expense-claims/revenue/${uid}`)).toEqual({
      formType: 'revenue_expense',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/expense-claims/minor/${uid}`)).toEqual({
      formType: 'minor_expense',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/seal-requests/contracts/${uid}`)).toEqual({
      formType: 'contract_seal_request',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/seal-requests/general/${uid}`)).toEqual({
      formType: 'general_seal_request',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/seal-requests/invoices/${uid}`)).toEqual({
      formType: 'invoice_seal_request',
      formId: uid,
    });
    expect(resolveFormExportTargetFromUrl(`/asset-transfers/${uid}`)).toEqual({
      formType: 'asset_transfer',
      formId: uid,
    });

    // Rejects edit routes or non-UUIDs
    expect(resolveFormExportTargetFromUrl(`/f/business-trip/${uid}/edit`)).toBeNull();
    expect(resolveFormExportTargetFromUrl('/requests/new')).toBeNull();

    expect(buildFormPdfExportHref({ formType: 'custom', formId: uid }, true)).toBe(
      `/api/forms/export-pdf?formType=custom&formId=${uid}&download=1`
    );
  });
});
