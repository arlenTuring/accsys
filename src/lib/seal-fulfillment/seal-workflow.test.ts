import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { describeEvent, resolveLauncherHref } from '@/lib/ai-chat/launcher-events';
import { SYSTEM_ROLE_PERMISSIONS, type Permission } from '@/lib/authz/permissions';
import { canExecuteSealWorkbench } from '@/lib/seal-fulfillment/service';
import { stampDocumentToPdf, type ResolvedSealAsset } from '@/lib/signatures/pdf-stamp-engine';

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
