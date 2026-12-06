import { describe, expect, it } from 'vitest';
import { resolveFeatureFlagForPath } from './definitions';
import { actionLabel } from '@/lib/admin/system-logs/queries';
import { escapeHtml, renderTemplateHtml, renderTemplateString } from '@/lib/email/templates';
import { ADMIN_NAV_PERMISSIONS, hasAnyPermission } from '@/lib/authz/permissions';

describe('ISS-011 seal_request_module path guards', () => {
  it('blocks /seal-workbench when module path is resolved', () => {
    expect(resolveFeatureFlagForPath('/seal-workbench')).toBe('seal_request_module');
    expect(resolveFeatureFlagForPath('/seal-workbench/task/1')).toBe('seal_request_module');
  });

  it('blocks /api/seal-editions/* edition downloads', () => {
    expect(resolveFeatureFlagForPath('/api/seal-editions/abc')).toBe('seal_request_module');
  });

  it('still resolves legacy seal request routes', () => {
    expect(resolveFeatureFlagForPath('/seal-requests')).toBe('seal_request_module');
    expect(resolveFeatureFlagForPath('/f/contract-seal/new')).toBe('seal_request_module');
  });
});

describe('ISS-014 / ISS-019 / ISS-058 action labels', () => {
  it('labels plural roles_changed for permission audit', () => {
    expect(actionLabel('employee.roles_changed')).toBe('變更人員複數權限角色');
  });

  it('labels QA login auth events', () => {
    expect(actionLabel('auth.qa_test_login')).toBe('登入成功 (QA 測試帳號)');
    expect(actionLabel('auth.qa_test_login_failed')).toBe('登入失敗 (QA 測試帳號)');
  });

  it('labels seal fulfillment and inventory form actions in Chinese', () => {
    expect(actionLabel('seal_fulfillment.edition_delivered')).toBe('寄送用印版次');
    expect(actionLabel('asset_inventory_form.created')).toBe('建立財產清點單');
    expect(actionLabel('feature_flags.updated')).toBe('更新功能授權設定');
  });
});

describe('ISS-017 finance must not pass ADMIN_NAV_PERMISSIONS alone as system-admin', () => {
  it('finance.cases is inside ADMIN_NAV_PERMISSIONS (root cause of old bug)', () => {
    expect(ADMIN_NAV_PERMISSIONS).toContain('finance.cases');
  });

  it('finance-only permission set matches ADMIN_NAV (would wrongly pass old gate)', () => {
    expect(hasAnyPermission(['finance.cases'], ADMIN_NAV_PERMISSIONS)).toBe(true);
  });

  it('staff-only does not match ADMIN_NAV', () => {
    expect(hasAnyPermission([], ADMIN_NAV_PERMISSIONS)).toBe(false);
  });
});

describe('ISS-018 path flags for server assert coverage', () => {
  it('surveys and announcements map to company_info_hub', () => {
    expect(resolveFeatureFlagForPath('/surveys')).toBe('company_info_hub');
    expect(resolveFeatureFlagForPath('/announcements')).toBe('company_info_hub');
    expect(resolveFeatureFlagForPath('/regulations')).toBe('company_info_hub');
  });

  it('assets and transfers map to asset_management_module', () => {
    expect(resolveFeatureFlagForPath('/assets')).toBe('asset_management_module');
    expect(resolveFeatureFlagForPath('/asset-transfers')).toBe('asset_management_module');
  });

  it('seal and procurement list pages map to module flags', () => {
    expect(resolveFeatureFlagForPath('/seal-workbench')).toBe('seal_request_module');
    expect(resolveFeatureFlagForPath('/seal-requests')).toBe('seal_request_module');
    expect(resolveFeatureFlagForPath('/acceptances')).toBe('procurement_module');
    expect(resolveFeatureFlagForPath('/requests')).toBe('procurement_module');
    expect(resolveFeatureFlagForPath('/purchase-orders')).toBe('procurement_module');
    expect(resolveFeatureFlagForPath('/expense-claims')).toBe('expense_claim_module');
  });
});

describe('ISS-022 template render safety', () => {
  it('keeps unknown placeholders', () => {
    expect(renderTemplateString('x={{missing}}', {})).toBe('x={{missing}}');
  });

  it('escapes HTML in renderTemplateHtml', () => {
    expect(escapeHtml('<script>')).toBe('&lt;script&gt;');
    expect(
      renderTemplateHtml('<p>{{name}}</p>', { name: '<img onerror=1>' })
    ).toBe('<p>&lt;img onerror=1&gt;</p>');
  });

  it('plain renderTemplateString does not escape (text body)', () => {
    expect(renderTemplateString('Hi {{name}}', { name: '<b>A</b>' })).toBe('Hi <b>A</b>');
  });
});

describe('ISS-029 / ISS-046 / ISS-059 remediation markers', () => {
  it('master_data.manage remains a defined permission key', async () => {
    const { PERMISSIONS } = await import('@/lib/authz/permissions');
    expect(PERMISSIONS['master_data.manage']).toBeTruthy();
  });

  it('ASSET_STATUS_LABELS includes scrapped for deactivate path', async () => {
    const { ASSET_STATUS_LABELS } = await import('@/lib/asset-transfers/constants');
    expect(ASSET_STATUS_LABELS.scrapped).toBeTruthy();
  });

  it('regulation update audit action has Chinese label', () => {
    expect(actionLabel('company_regulation.update')).toBe('更新公司規章內容');
  });
});
