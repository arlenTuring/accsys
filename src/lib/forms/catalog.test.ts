import { describe, expect, it, vi } from 'vitest';
import { FORM_ROUTE_PREFIX, FORM_TYPES } from '@/lib/procurement/form-registry';
import {
  FINANCE_LINKS,
  FORM_CATEGORIES,
  MY_APPLICATION_LINKS,
  isNewFormPage,
  isRecordPage,
  isUnder,
  mergeCatalog,
} from './catalog';

const mockGetFilableDefinitions = vi.fn();

vi.mock('@/lib/custom-forms/queries', () => ({
  getFilableDefinitions: (...args: unknown[]) => mockGetFilableDefinitions(...args),
}));

describe('form catalog', () => {
  const formHrefs = FORM_CATEGORIES.flatMap((c) => c.forms.map((f) => f.href));
  const recordHrefs = FORM_CATEGORIES.flatMap((c) => c.records.map((r) => r.href));
  // Designer forms get their entries from published definitions in the database.
  const builtIn = FORM_TYPES.filter((t) => t !== 'custom');

  it('offers a "new" entry for every built-in form type', () => {
    for (const type of builtIn) {
      expect(formHrefs, type).toContain(`${FORM_ROUTE_PREFIX[type]}/new`);
    }
  });

  it('lists every built-in form type under some "my records" page', () => {
    for (const type of builtIn) {
      expect(recordHrefs.some((href) => isUnder(FORM_ROUTE_PREFIX[type], href)), type).toBe(true);
    }
  });

  it('tells new-form pages from record pages', () => {
    expect(isNewFormPage('/forms')).toBe(true);
    expect(isNewFormPage('/expense-claims/minor/new')).toBe(true);
    expect(isRecordPage('/expense-claims/minor/new')).toBe(false);
    expect(isRecordPage('/expense-claims/minor/123')).toBe(true);
    expect(isRecordPage('/assets')).toBe(false);
    expect(isUnder('/asset-transfers', '/assets')).toBe(false);
    expect(isNewFormPage('/f/admin-purchase/new')).toBe(true);
    expect(isRecordPage('/f/admin-purchase')).toBe(true);
    expect(isRecordPage('/f/admin-purchase/123')).toBe(true);
    expect(isRecordPage('/applications/drafts')).toBe(true);
    expect(isRecordPage('/applications/drafts/abc')).toBe(true);
  });

  it('keeps the draft library under my applications and case tracking under admin', () => {
    expect(MY_APPLICATION_LINKS.some((l) => l.href === '/applications/drafts')).toBe(true);
    expect(FINANCE_LINKS.some((l) => l.href === '/applications/drafts')).toBe(false);
    expect(FINANCE_LINKS.some((l) => l.href === '/case-tracking')).toBe(false);
  });

  it('merges designer forms into existing or new categories without touching the base', () => {
    const merged = mergeCatalog([
      { key: 'seal-x', name: '新用印', description: 'd', categoryKey: 'seal', categoryTitle: '用印申請', categoryDescription: '' },
      { key: 'leave', name: '請假單', description: '', categoryKey: 'hr', categoryTitle: '人事', categoryDescription: '人事表單' },
    ]);
    const seal = merged.find((c) => c.id === 'seal')!;
    expect(seal.forms.at(-1)).toEqual({ title: '新用印', description: 'd', href: '/f/seal-x/new' });
    expect(seal.records.at(-1)).toEqual({ label: '我的新用印', href: '/f/seal-x' });
    expect(merged.at(-1)).toMatchObject({ id: 'hr', title: '人事', forms: [{ href: '/f/leave/new' }] });
    expect(FORM_CATEGORIES.find((c) => c.id === 'seal')!.forms.some((f) => f.href === '/f/seal-x/new')).toBe(false);
  });

  it('includes 預算申請單 and 資產異動申請單 under 簽核管理 catalog while keeping internal budget tasks hidden', async () => {
    mockGetFilableDefinitions.mockResolvedValueOnce([
      {
        key: 'purchase-request',
        name: '請購單',
        description: '需要購買物品或服務時，先提出請購。',
        categoryKey: 'procurement',
        categoryTitle: '採購流程',
        categoryDescription: '',
        legacyFormType: 'purchase_request',
      },
      {
        key: 'budget-request',
        name: '年度預算申請單',
        description: '年度預算填報',
        categoryKey: 'procurement',
        categoryTitle: '採購流程',
        categoryDescription: '',
        legacyFormType: null,
      },
      {
        key: 'budget-plan-request',
        name: '預算申請單',
        description: '開放申請部門預算或專案預算；採財務預算規劃同款會計科目組合新增架構。',
        categoryKey: 'budget',
        categoryTitle: '預算管理',
        categoryDescription: '開放申請部門預算或專案預算。',
        legacyFormType: 'budget_plan_request',
      },
      {
        key: 'asset-transfer',
        name: '資產異動申請單',
        description: '財產保管人異動、借出、合併、出售或報廢；核准後自動更新財產清冊。',
        categoryKey: 'asset',
        categoryTitle: '資產管理',
        categoryDescription: '財產保管人異動、借出、合併、出售或報廢。',
        legacyFormType: 'asset_transfer',
      },
    ]);

    const { getFormCatalog } = await import('./catalog-server');
    const catalog = await getFormCatalog();

    const budgetCategory = catalog.find((c) => c.id === 'budget');
    expect(budgetCategory).toBeDefined();
    expect(budgetCategory?.title).toBe('預算管理');
    expect(budgetCategory?.forms).toEqual([
      {
        title: '預算申請單',
        description: '開放申請部門預算或專案預算；採財務預算規劃同款會計科目組合新增架構。',
        href: '/f/budget-plan-request/new',
        legacyType: 'budget_plan_request',
      },
    ]);
    expect(budgetCategory?.records).toEqual([{ label: '我的預算申請單', href: '/f/budget-plan-request' }]);

    const assetCategory = catalog.find((c) => c.id === 'asset');
    expect(assetCategory).toBeDefined();
    expect(assetCategory?.title).toBe('資產管理');
    expect(assetCategory?.forms).toEqual([
      {
        title: '資產異動申請單',
        description: '財產保管人異動、借出、合併、出售或報廢；核准後自動更新財產清冊。',
        href: '/f/asset-transfer/new',
        legacyType: 'asset_transfer',
      },
    ]);
    expect(assetCategory?.records).toEqual([{ label: '我的資產異動', href: '/asset-transfers' }]);

    const allFormHrefs = catalog.flatMap((c) => c.forms.map((f) => f.href));
    expect(allFormHrefs).toContain('/f/budget-plan-request/new');
    expect(allFormHrefs).not.toContain('/f/budget-request/new');
  });
});
