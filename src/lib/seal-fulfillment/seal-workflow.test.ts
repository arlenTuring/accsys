import { existsSync, readFileSync } from 'node:fs';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { describeEvent, resolveLauncherHref } from '@/lib/ai-chat/launcher-events';
import { SYSTEM_ROLE_PERMISSIONS, type Permission } from '@/lib/authz/permissions';
import {
  computeAiBoxesForPages,
  extractPdfLayout,
  packSealsIntoZone,
  selectTargetSeals,
  type SealRecord,
} from '@/lib/seal-fulfillment/ai-preplace';
import { canExecuteSealWorkbench } from '@/lib/seal-fulfillment/service';
import { MM_TO_PDF_PT } from '@/lib/signatures/constants';
import {
  createPerforationSliceBoxes,
  stampDocumentToPdf,
  type ResolvedSealAsset,
} from '@/lib/signatures/pdf-stamp-engine';

// Minimal valid 2x2 red PNG
const TINY_RED_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVQIW2P8z8DwnxFMIwkwMjAAAJcBA/8c7L2oAAAAAElFTkSuQmCC';

function mergeSystemRolePerms(roles: readonly ('staff' | 'finance' | 'seal_custodian' | 'admin')[]): Permission[] {
  const s = new Set<Permission>();
  for (const r of roles) {
    for (const p of SYSTEM_ROLE_PERMISSIONS[r]) s.add(p);
  }
  return [...s];
}

describe('Multi-Role RBAC & Seal Custodian Authorization', () => {
  it('merges permissions across multiple roles (e.g. finance + seal_custodian)', () => {
    const merged = mergeSystemRolePerms(['finance', 'seal_custodian']);
    expect(merged).toContain('forms.read_all');
    expect(merged).toContain('seals.execute');
    for (const p of SYSTEM_ROLE_PERMISSIONS.finance) {
      expect(merged).toContain(p);
    }
  });

  it('grants workbench execution only to seal_custodian, admin, or seals.execute holders', () => {
    expect(canExecuteSealWorkbench(null)).toBe(false);
    expect(
      canExecuteSealWorkbench({
        id: 'emp-1',
        role: 'staff',
        roles: ['staff'],
        permissions: [...SYSTEM_ROLE_PERMISSIONS.staff],
      }),
    ).toBe(false);
    expect(
      canExecuteSealWorkbench({
        id: 'emp-2',
        role: 'finance',
        roles: ['finance'],
        permissions: [...SYSTEM_ROLE_PERMISSIONS.finance],
      }),
    ).toBe(false);
    expect(
      canExecuteSealWorkbench({
        id: 'emp-3',
        role: 'finance',
        roles: ['finance', 'seal_custodian'],
        permissions: mergeSystemRolePerms(['finance', 'seal_custodian']),
      }),
    ).toBe(true);
    expect(
      canExecuteSealWorkbench({
        id: 'emp-4',
        role: 'admin',
        roles: ['admin'],
        permissions: [...SYSTEM_ROLE_PERMISSIONS.admin],
      }),
    ).toBe(true);
  });
});

describe('Seal Workflow Notification & Launcher Routing', () => {
  it('routes seal_requested notifications directly to /seal-workbench/<taskId>', () => {
    const taskId = '11111111-2222-3333-4444-555555555555';
    const formId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const msg = `用印申請單(合約類) SC-202612-0903 已完成全部簽核（/seal-workbench/${taskId}）`;
    expect(resolveLauncherHref('contract_seal_request', formId, msg)).toBe(
      `/seal-workbench/${taskId}`,
    );
    expect(resolveLauncherHref('custom', formId, msg)).toBe(`/seal-workbench/${taskId}`);
  });

  it('routes seal_delivered notifications to the form detail page where editions are displayed', () => {
    const formId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const msg = `用印申請單 SC-202612-0901 已完成第 2 版 (v2) 正式蓋章並寄送（/f/_/${formId}）`;
    expect(resolveLauncherHref('custom', formId, msg)).toBe(`/f/_/${formId}`);
    expect(resolveLauncherHref('contract_seal_request', formId, '')).toBe(
      `/seal-requests/contracts/${formId}`,
    );
  });

  it('produces clear event titles for seal_requested and seal_delivered', () => {
    const reqDesc = describeEvent({
      type: 'seal_requested',
      formType: 'custom',
      nudge: false,
      message: '請前往檢查 AI 預蓋位置（/seal-workbench/11111111-2222-3333-4444-555555555555）',
      facts: null,
      reason: null,
      viewerId: 'emp-1',
    });
    expect(reqDesc.title).toContain('待您用印');

    const delivDesc = describeEvent({
      type: 'seal_delivered',
      formType: 'custom',
      nudge: false,
      message: '已完成第 2 版 (v2) 蓋章並寄送',
      facts: null,
      reason: null,
      viewerId: 'emp-1',
    });
    expect(delivDesc.title).toContain('已完成用印寄送');
  });
});

describe('1:1 Millimeter Multi-Edition PDF Stamping & Cross-Page Perforation', () => {
  it('embeds explicit company seals and cross-page perforation seals without corrupting pages', async () => {
    const src = await PDFDocument.create();
    src.addPage([595.28, 841.89]);
    src.addPage([595.28, 841.89]);
    const srcBytes = await src.save();

    const bigId = '11111111-1111-4111-8111-111111111111';
    const perfId = '22222222-2222-4222-8222-222222222222';
    const sealsById = new Map<string, ResolvedSealAsset>([
      [bigId, { id: bigId, widthMm: 30, heightMm: 30, imageDataUrl: TINY_RED_PNG_DATA_URL }],
      [perfId, { id: perfId, widthMm: 20, heightMm: 38, imageDataUrl: TINY_RED_PNG_DATA_URL }],
    ]);

    const stamped = await stampDocumentToPdf({
      sourceBytes: srcBytes,
      sourceMimeType: 'application/pdf',
      enablePerforation: true,
      perforationSealId: perfId,
      sealsById,
      placements: [
        {
          id: 'box-1',
          sealId: bigId,
          sealName: '公司大章',
          sealType: 'registration_seal',
          pageIndex: 1,
          xRatio: 0.2,
          yRatio: 0.72,
          widthMm: 30,
          heightMm: 30,
        },
      ],
    });

    const loaded = await PDFDocument.load(stamped);
    expect(loaded.getPageCount()).toBe(2);
    expect(stamped.byteLength).toBeGreaterThan(srcBytes.byteLength);
  });
});

const DEMO_SEALS: SealRecord[] = [
  { id: 's-reg', name: '公司變更登記大章', sealType: 'registration_seal', widthMm: 30, heightMm: 30 },
  { id: 's-small', name: '負責人小章（陳維隆）', sealType: 'small_seal', widthMm: 16, heightMm: 16 },
  { id: 's-contract', name: '台灣智駕合約專用章', sealType: 'contract_seal', widthMm: 42, heightMm: 30 },
  { id: 's-invoice', name: '統一發票專用章', sealType: 'invoice_seal', widthMm: 46, heightMm: 30 },
  { id: 's-perf', name: '跨頁騎縫專用章', sealType: 'perforation', widthMm: 20, heightMm: 38 },
];

function findSystemChineseFont(): string | null {
  for (const p of [
    '/Library/Fonts/Arial Unicode.ttf',
    '/System/Library/Fonts/STHeiti Medium.ttc',
    '/System/Library/Fonts/Supplemental/Songti.ttc',
  ]) {
    if (existsSync(p)) return p;
  }
  return null;
}

describe('Smart AI / Vector-Box Seal Pre-Placement Engine', () => {
  it('strictly respects applicant requested seals on quotations without force-injecting invoice seal', () => {
    const sel = selectTargetSeals(DEMO_SEALS, ['registration_seal', 'signature'], 'quotation', 1);
    expect(sel.primarySeals.map((s) => s.sealType)).toEqual(['registration_seal']);
    expect(sel.repSeal?.sealType).toBe('small_seal');
    expect(sel.enablePerforation).toBe(false);
  });

  it('places quotation big + small seals cleanly inside bottom-right signature box below text with zero overlap', async () => {
    const fontPath = findSystemChineseFont();
    if (!fontPath) return;

    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const font = await pdf.embedFont(readFileSync(fontPath), { subset: true });
    const page = pdf.addPage([595.28, 841.89]);
    page.drawText('台灣智慧駕駛股份有限公司 TURING DRIVE INC.', { x: 56, y: 841.89 - 54, size: 12, font });
    page.drawRectangle({ x: 310, y: 120, width: 228, height: 165, borderWidth: 1 });
    page.drawText('報價公司：台灣智慧駕駛股份有限公司', { x: 322, y: 262, size: 10.5, font });
    page.drawText('代表人：陳維隆（公司印鑑簽章處）', { x: 322, y: 238, size: 10, font });
    const bytes = await pdf.save();

    const pages = await extractPdfLayout(bytes);
    expect(pages).toHaveLength(1);
    expect(pages[0]!.spans.length).toBeGreaterThan(0);
    expect((pages[0]!.rects ?? []).length).toBeGreaterThan(0);

    const sel = selectTargetSeals(DEMO_SEALS, ['registration_seal', 'signature'], 'quotation', 1);
    const { boxes, reason } = computeAiBoxesForPages(
      pages,
      ['台灣智慧駕駛股份有限公司', '50773141'],
      sel.primarySeals,
      sel.repSeal,
      sel.enablePerforation,
    );

    expect(reason).toContain('已定位第 1 頁');
    expect(boxes).toHaveLength(2);

    const big = boxes.find((b) => b.sealType === 'registration_seal')!;
    const small = boxes.find((b) => b.sealType === 'small_seal')!;
    const bigW = (big.widthMm * MM_TO_PDF_PT) / 595.28;
    const bigH = (big.heightMm * MM_TO_PDF_PT) / 841.89;
    const smallW = (small.widthMm * MM_TO_PDF_PT) / 595.28;
    const smallH = (small.heightMm * MM_TO_PDF_PT) / 841.89;

    // 1. Zero overlap between big seal and small seal
    expect(big.xRatio + bigW).toBeLessThan(small.xRatio);

    // 2. Both seals completely inside drawn signature box (x: 310..538 => 0.5208..0.9038, y: 0.6615..0.8575)
    expect(big.xRatio).toBeGreaterThanOrEqual(0.52);
    expect(small.xRatio + smallW).toBeLessThanOrEqual(0.905);
    expect(big.yRatio).toBeGreaterThanOrEqual(0.715); // Below "代表人：陳維隆" line (~0.717)
    expect(big.yRatio + bigH).toBeLessThanOrEqual(0.858);
    expect(small.yRatio + smallH).toBeLessThanOrEqual(0.858);
  });

  it('isolates Party A column from Party B column in a two-column contract signature frame', async () => {
    const fontPath = findSystemChineseFont();
    if (!fontPath) return;

    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const font = await pdf.embedFont(readFileSync(fontPath), { subset: true });
    const p1 = pdf.addPage([595.28, 841.89]);
    p1.drawText('甲方：台灣智慧駕駛股份有限公司', { x: 56, y: 700, size: 11.5, font });

    const p2 = pdf.addPage([595.28, 841.89]);
    p2.drawRectangle({ x: 56, y: 110, width: 595.28 - 112, height: 230, borderWidth: 1 });
    p2.drawText('甲方：台灣智慧駕駛股份有限公司', { x: 72, y: 278, size: 11.5, font });
    p2.drawText('代表人：陳維隆', { x: 72, y: 248, size: 11.5, font });
    p2.drawText('統一編號：50773141', { x: 72, y: 220, size: 10.5, font });
    p2.drawText('地址：新北市三重區重新路四段97號4樓', { x: 72, y: 198, size: 10, font });
    p2.drawText('（甲方公司大小章用印處）', { x: 72, y: 132, size: 10, font });

    p2.drawText('乙方：南部科學園區管理局協力營運中心', { x: 330, y: 278, size: 11.5, font });
    p2.drawText('代表人：鄭秀絨', { x: 330, y: 248, size: 11.5, font });
    p2.drawText('（乙方公司印鑑用印處）', { x: 330, y: 132, size: 10, font });
    const bytes = await pdf.save();

    const pages = await extractPdfLayout(bytes);
    const sel = selectTargetSeals(
      DEMO_SEALS,
      ['contract_seal', 'signature', 'perforation'],
      'mou',
      pages.length,
    );
    const { boxes } = computeAiBoxesForPages(
      pages,
      ['台灣智慧駕駛股份有限公司'],
      sel.primarySeals,
      sel.repSeal,
      sel.enablePerforation,
    );

    expect(boxes).toHaveLength(2);
    for (const b of boxes) {
      expect(b.pageIndex).toBe(1); // Targets Page 2 signature block, not Page 1 header
      const wRatio = (b.widthMm * MM_TO_PDF_PT) / 595.28;
      // Strictly stays in Party A left column (< 0.53), never crossing into Party B (0.554)
      expect(b.xRatio + wRatio).toBeLessThan(0.535);
    }
  });

  it('never overlaps seals even when packing 4 large seals into a narrow zone (auto row-wrapping)', () => {
    const boxes = packSealsIntoZone(
      DEMO_SEALS.slice(0, 4),
      0,
      595.28,
      841.89,
      { left: 0.55, top: 0.65, right: 0.9, bottom: 0.9 },
      'center',
    );
    expect(boxes).toHaveLength(4);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const aRight = a.xRatio + (a.widthMm * MM_TO_PDF_PT) / 595.28;
        const aBottom = a.yRatio + (a.heightMm * MM_TO_PDF_PT) / 841.89;
        const bRight = b.xRatio + (b.widthMm * MM_TO_PDF_PT) / 595.28;
        const bBottom = b.yRatio + (b.heightMm * MM_TO_PDF_PT) / 841.89;
        const overlaps =
          a.xRatio < bRight - 0.001 &&
          aRight > b.xRatio + 0.001 &&
          a.yRatio < bBottom - 0.001 &&
          aBottom > b.yRatio + 0.001;
        expect(overlaps).toBe(false);
      }
    }
  });

  it('generates movable & deletable cross-page perforation slice boxes and stamps moved/partially-deleted slices accurately', async () => {
    const perfSeal = DEMO_SEALS.find((s) => s.sealType === 'perforation')!;
    const sliceBoxes = createPerforationSliceBoxes(
      [
        {
          pageIndex: 0,
          widthMm: 210,
          heightMm: 297,
          avoidYRanges: [{ top: 0.43, bottom: 0.58 }], // Obstacle right at vertical center!
        },
        { pageIndex: 1, widthMm: 210, heightMm: 297 },
      ],
      perfSeal,
    );

    expect(sliceBoxes).toHaveLength(2);
    const [leftHalfOnP1, rightHalfOnP2] = sliceBoxes;
    expect(leftHalfOnP1?.pageIndex).toBe(0);
    expect(leftHalfOnP1?.clipSlice).toEqual({ sliceIndex: 0, sliceCount: 2 });
    expect(leftHalfOnP1?.widthMm).toBe(10); // half of 20mm
    expect(leftHalfOnP1?.xRatio).toBeGreaterThan(0.94);
    // Shifted away from the 0.43..0.58 obstacle at vertical center
    expect(
      (leftHalfOnP1?.yRatio ?? 0) + 38 / 297 <= 0.431 || (leftHalfOnP1?.yRatio ?? 0) >= 0.579,
    ).toBe(true);

    expect(rightHalfOnP2?.pageIndex).toBe(1);
    expect(rightHalfOnP2?.clipSlice).toEqual({ sliceIndex: 1, sliceCount: 2 });
    expect(rightHalfOnP2?.xRatio).toBe(0);

    // Simulate user deleting Page 1's half and dragging Page 2's half up to yRatio = 0.22
    const userAdjusted = [{ ...rightHalfOnP2!, yRatio: 0.22 }];
    const pdf = await PDFDocument.create();
    pdf.addPage([595.28, 841.89]);
    pdf.addPage([595.28, 841.89]);
    const sourceBytes = await pdf.save();

    const sealsById = new Map<string, ResolvedSealAsset>([
      [
        perfSeal.id,
        {
          id: perfSeal.id,
          widthMm: perfSeal.widthMm,
          heightMm: perfSeal.heightMm,
          imageDataUrl: TINY_RED_PNG_DATA_URL,
        },
      ],
    ]);

    const stampedBytes = await stampDocumentToPdf({
      sourceBytes,
      sourceMimeType: 'application/pdf',
      placements: userAdjusted,
      enablePerforation: true,
      perforationSealId: perfSeal.id,
      sealsById,
    });

    const outDoc = await PDFDocument.load(stampedBytes);
    expect(outDoc.getPageCount()).toBe(2);
    expect(stampedBytes.byteLength).toBeGreaterThan(sourceBytes.byteLength);
  });
});
