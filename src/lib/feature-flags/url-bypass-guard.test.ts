import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_FEATURE_FLAG_KEYS,
  DEFAULT_FEATURE_FLAGS,
  resolveFeatureFlagForFormKey,
  resolveFeatureFlagForPath,
  type FeatureFlagKey,
} from './definitions';
import { generateLicenseKey, verifyLicenseKey } from './license';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('Module Authorization & Direct URL Path Bypass Guard', () => {
  it('maps every controlled page, dynamic /f/* route, /cases/*, /docs/*, and /api/* route to its exact module flag', () => {
    const matrix: Array<[string, FeatureFlagKey]> = [
      ['/tools/project-assistant', 'project_assistant'],
      ['/tools/project-assistant/viewer?doc=123', 'project_assistant'],
      ['/api/projects/coauthor', 'project_assistant'],
      ['/api/mcp/workspace', 'project_assistant'],
      ['/tools/ai-chat', 'ai_chat'],
      ['/api/ai-chat/send', 'ai_chat'],
      ['/api/ai-chat/live/stream', 'ai_chat'],
      ['/api/teaching-ai', 'ai_chat'],
      ['/tools', 'tools_workspace'],
      ['/tools/3d-viewer', 'tools_workspace'],
      ['/tools/pdf-editor', 'tools_workspace'],
      ['/pdf-editor', 'tools_workspace'],
      ['/email-approval', 'email_inline_approval'],
      ['/api/email-approval', 'email_inline_approval'],
      ['/budget-codes', 'budget_management_platform'],
      ['/budget-codes/projects', 'budget_management_platform'],
      ['/my-tasks/budget', 'budget_management_platform'],
      ['/f/budget-plan-request/new', 'budget_management_platform'],
      ['/f/budget-request/new', 'budget_management_platform'],
      ['/f/budget-change/new', 'budget_management_platform'],
      ['/assets', 'asset_management_module'],
      ['/assets/mine', 'asset_management_module'],
      ['/assets/inventory-forms', 'asset_management_module'],
      ['/asset-transfers/new', 'asset_management_module'],
      ['/f/asset-transfer/new', 'asset_management_module'],
      ['/api/assets/export', 'asset_management_module'],
      ['/cases/20261210CA0001', 'procurement_module'],
      ['/requests/new', 'procurement_module'],
      ['/purchase-orders/new', 'procurement_module'],
      ['/acceptances/new', 'procurement_module'],
      ['/expense-requests/new', 'procurement_module'],
      ['/f/purchase-request/new', 'procurement_module'],
      ['/f/purchase-order/new', 'procurement_module'],
      ['/f/acceptance/new', 'procurement_module'],
      ['/f/procurement-payment/new', 'procurement_module'],
      ['/expense-claims', 'expense_claim_module'],
      ['/travel-expenses/new', 'expense_claim_module'],
      ['/f/expense-claim/new', 'expense_claim_module'],
      ['/f/travel-expense/new', 'expense_claim_module'],
      ['/f/business-trip/new', 'expense_claim_module'],
      ['/seal-requests/contracts/new', 'seal_request_module'],
      ['/seal-workbench', 'seal_request_module'],
      ['/api/seal-editions/123', 'seal_request_module'],
      ['/api/attachments/123/stamped', 'seal_request_module'],
      ['/docs/nda-mou-review-notes.pdf', 'seal_request_module'],
      ['/f/contract-seal/new', 'seal_request_module'],
      ['/f/general-seal/new', 'seal_request_module'],
      ['/f/invoice-seal/new', 'seal_request_module'],
      ['/announcements', 'company_info_hub'],
      ['/regulations', 'company_info_hub'],
      ['/surveys', 'company_info_hub'],
      ['/admin/announcements', 'company_info_hub'],
      ['/admin/regulations/new', 'company_info_hub'],
      ['/admin/surveys', 'company_info_hub'],
    ];

    for (const [path, expectedFlag] of matrix) {
      expect(resolveFeatureFlagForPath(path), path).toBe(expectedFlag);
    }
  });

  it('never locks administrators out of /admin/feature-flags, /admin/accounts, /admin/org, or /login', () => {
    expect(resolveFeatureFlagForPath('/admin/feature-flags')).toBeNull();
    expect(resolveFeatureFlagForPath('/admin/accounts')).toBeNull();
    expect(resolveFeatureFlagForPath('/admin/org')).toBeNull();
    expect(resolveFeatureFlagForPath('/admin/form-builder')).toBeNull();
    expect(resolveFeatureFlagForPath('/login')).toBeNull();
    expect(resolveFeatureFlagForPath('/auth/google')).toBeNull();
  });

  it('enforces module lock on brand-new custom Form Builder forms via categoryKey', () => {
    expect(resolveFeatureFlagForFormKey('brand-new-procurement-form', 'procurement')).toBe(
      'procurement_module',
    );
    expect(resolveFeatureFlagForFormKey('brand-new-expense-form', 'expense')).toBe(
      'expense_claim_module',
    );
    expect(resolveFeatureFlagForFormKey('brand-new-seal-form', 'seal')).toBe(
      'seal_request_module',
    );
    expect(resolveFeatureFlagForFormKey('brand-new-budget-form', 'budget')).toBe(
      'budget_management_platform',
    );
    expect(resolveFeatureFlagForFormKey('brand-new-asset-form', 'asset')).toBe(
      'asset_management_module',
    );
  });

  it('blocks /api/forms/export-pdf with HTTP 403 when the target form module is disabled', async () => {
    const authMod = await import('@/lib/auth/current-employee');
    const serviceMod = await import('./service');
    vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue({
      id: '20000000-0000-4000-8000-000000000001',
      employeeCode: '0002',
      name: '沈大維',
      email: 'gm@turing-drive.com',
      title: '執行長',
      departmentId: '10000000-0000-4000-8000-000000000001',
      departmentCode: 'GM',
      departmentName: '總經理室',
      role: 'staff',
      roles: ['staff'],
      permissions: [],
      roleClosures: [],
      isGeneralManager: true,
      isChairman: false,
      sessionId: '30000000-0000-4000-8000-000000000001',
      authenticatedAt: new Date(),
    });
    vi.spyOn(serviceMod, 'getSystemFeatureFlags').mockResolvedValue({
      ...DEFAULT_FEATURE_FLAGS,
      procurement_module: false,
    });

    const { GET } = await import('@/app/api/forms/export-pdf/route');
    const res = await GET(
      new Request(
        'https://accsys.turing-drive.org/api/forms/export-pdf?formType=purchase_request&formId=40000000-0000-4000-8000-000000000001',
      ),
    );
    expect(res.status).toBe(403);
  });

  it('verifies license keys across local ACCSYS_LICENSE Studio and GCP ACCSYS_LICENSE_SECRET', () => {
    vi.stubEnv('ACCSYS_LICENSE_SECRET', 'shared-gcp-and-local-license-secret-32chars!');
    const key = generateLicenseKey({
      licensedModules: ALL_FEATURE_FLAG_KEYS,
      startsAt: '2026-12-01',
      expiresAt: 'PERMANENT',
    });
    const verified = verifyLicenseKey(key);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.license.licensedModules).toHaveLength(ALL_FEATURE_FLAG_KEYS.length);
      expect(verified.flags.project_assistant).toBe(true);
    }
  });
});
