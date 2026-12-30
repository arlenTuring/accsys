import { hasAnyPermission, type Permission } from '@/lib/authz/permissions';
import { FORM_LABELS } from '@/lib/procurement/form-registry';

// Single source for every "where do I file / find this form" entry point:
// the navigation menus and the /forms hub render from here.

/** `legacyType`: form_type of a hard-coded form a designer form may replace (migration batches). */
export type FormEntry = { title: string; description: string; href: string; legacyType?: string };
export type RecordLink = { label: string; href: string };
/** Shown to holders of any listed permission; an empty list means 系統管理員 only. */
export type ManagedLink = RecordLink & { permissions: readonly Permission[] };
export type FormCategory = {
  id: string;
  title: string;
  description: string;
  forms: FormEntry[];
  records: RecordLink[];
};

export const FORM_CATEGORIES: FormCategory[] = [
  {
    id: 'procurement',
    title: '採購流程',
    description: '請購 → 採購 → 驗收 → 付款',
    forms: [
      { title: FORM_LABELS.purchase_request, description: '申請購買物品或服務', href: '/requests/new', legacyType: 'purchase_request' },
      { title: FORM_LABELS.purchase_order, description: '依核准請購建立採購', href: '/purchase-orders/new', legacyType: 'purchase_order' },
      { title: FORM_LABELS.acceptance, description: '收貨或服務驗收', href: '/acceptances/new', legacyType: 'acceptance' },
      { title: '費用申請單(採購付款)', description: '驗收或預付款請款', href: '/expense-requests/new', legacyType: 'expense_request' },
    ],
    records: [
      { label: '我的請購單', href: '/requests' },
      { label: '我的採購單', href: '/purchase-orders' },
      { label: '我的驗收單', href: '/acceptances' },
      { label: '我的採購付款', href: '/expense-requests' },
    ],
  },
  {
    id: 'expense',
    title: '費用報支',
    description: '一般費用與差旅報支',
    forms: [
      { title: FORM_LABELS.department_expense, description: '部門預算報支', href: '/expense-claims/department/new', legacyType: 'department_expense' },
      { title: FORM_LABELS.minor_expense, description: '單筆 NT$10,000 以下', href: '/expense-claims/minor/new', legacyType: 'minor_expense' },
      { title: FORM_LABELS.project_expense, description: '產品專案預算報支', href: '/expense-claims/project/new', legacyType: 'project_expense' },
      { title: FORM_LABELS.revenue_expense, description: '客戶專案預算報支', href: '/expense-claims/revenue/new', legacyType: 'revenue_expense' },
      { title: '費用申請單(免走採購)', description: 'NT$10,000 以下免採購請款', href: '/expense-requests/new?mode=standalone', legacyType: 'standalone_expense_request' },
      { title: FORM_LABELS.travel_expense, description: '出差報告與旅費報支', href: '/travel-expenses/new', legacyType: 'travel_expense' },
    ],
    records: [
      { label: '我的費用申請', href: '/expense-claims' },
      { label: '我的出差報支', href: '/travel-expenses' },
    ],
  },
  {
    id: 'seal',
    title: '用印申請',
    description: '公司印鑑用印申請',
    forms: [
      { title: FORM_LABELS.contract_seal_request, description: '合約、NDA、MOU', href: '/seal-requests/contracts/new', legacyType: 'contract_seal_request' },
      {
        title: FORM_LABELS.general_seal_request,
        description: '報價單、公文、銀行文件',
        href: '/seal-requests/general/new',
        legacyType: 'general_seal_request',
      },
      { title: FORM_LABELS.invoice_seal_request, description: '客戶發票／Invoice', href: '/seal-requests/invoices/new', legacyType: 'invoice_seal_request' },
    ],
    records: [{ label: '我的用印申請', href: '/seal-requests' }],
  },
  {
    id: 'budget',
    title: '預算管理',
    description: '部門或專案預算申請',
    forms: [
      {
        title: '預算申請單',
        description: '新增或調整部門／專案預算',
        href: '/f/budget-plan-request/new',
        legacyType: 'budget_plan_request',
      },
    ],
    records: [{ label: '我的預算申請單', href: '/f/budget-plan-request' }],
  },
  {
    id: 'asset',
    title: '資產管理',
    description: '保管異動、借出與報廢',
    forms: [
      { title: FORM_LABELS.asset_transfer, description: '保管異動、借出、出售或報廢', href: '/asset-transfers/new', legacyType: 'asset_transfer' },
    ],
    records: [
      { label: '我的資產管理', href: '/assets/mine' },
      { label: '我的資產異動', href: '/asset-transfers' },
    ],
  },
];

/** Links that belong under「我的申請」for every signed-in employee. */
export const MY_APPLICATION_LINKS: RecordLink[] = [
  { label: '申請進度總覽', href: '/applications' },
  { label: '草稿庫', href: '/applications/drafts' },
];

export const BUDGET_PLATFORM_SUB_LINKS: RecordLink[] = [
  { label: '主檔管理', href: '/budget-codes/projects' },
  { label: '建立預算', href: '/budget-codes/overview' },
  { label: '預算管理', href: '/budget-codes/management' },
  { label: '預算分析', href: '/budget-codes/analysis' },
];

export const FINANCE_LINKS: ManagedLink[] = [
  { label: '預算管理平台', href: '/budget-codes/projects', permissions: ['finance.budget', 'master_data.manage'] },
  { label: '全公司財產清冊', href: '/assets', permissions: ['finance.assets', 'finance.inventory'] },
  { label: '財產盤點', href: '/assets/inventory-forms', permissions: ['finance.assets', 'finance.inventory'] },
];

/** 操作教學 for administrators opens with any of these (see lib/guide/resolve-role-tiers). */
const ADMIN_GUIDE: readonly Permission[] = [
  'org.manage',
  'org.directory',
  'org.access_roles',
  'accounts.manage',
  'forms.design',
  'forms.delete',
  'company.announcements',
  'company.regulations',
  'company.surveys',
  'audit.read',
];

export const ADMIN_LINKS: ManagedLink[] = [
  { label: '簽核追蹤', href: '/case-tracking', permissions: ['finance.cases', 'forms.read_all'] },
  { label: '功能授權', href: '/admin/feature-flags', permissions: [] },
  { label: '公司資料', href: '/admin/company', permissions: ['master_data.manage'] },
  { label: '帳號權限', href: '/admin/accounts', permissions: ['accounts.manage', 'org.access_roles'] },
  { label: '組織簽核', href: '/admin/org', permissions: ['org.manage', 'org.directory'] },
  { label: '表單設計', href: '/admin/form-builder', permissions: ['forms.design'] },
  { label: '信箱設定', href: '/admin/email-settings', permissions: [] },
  { label: '系統日誌', href: '/admin/system-logs', permissions: ['audit.read'] },
  { label: '公告管理', href: '/admin/announcements', permissions: ['company.announcements'] },
  { label: '規章管理', href: '/admin/regulations', permissions: ['company.regulations', 'company.announcements'] },
  { label: '問卷管理', href: '/admin/surveys', permissions: ['company.surveys'] },
  { label: '操作教學', href: '/admin/guide', permissions: ADMIN_GUIDE },
];

export const linksFor = (links: ManagedLink[], who: { role: string; roles?: readonly string[]; permissions: readonly string[] }): ManagedLink[] =>
  who.role === 'admin' || who.roles?.includes('admin') ? links : links.filter((l) => hasAnyPermission(who.permissions, l.permissions));

/** Company-wide info links every employee can open (read / respond). */
export const COMPANY_INFO_LINKS: RecordLink[] = [
  { label: '公司公告', href: '/announcements' },
  { label: '公司規章', href: '/regulations' },
  { label: '內部問卷', href: '/surveys' },
];

/** A published designer form the viewer may file (from the database). */
export type DesignerFormEntry = {
  key: string;
  name: string;
  description: string;
  categoryKey: string;
  categoryTitle: string;
  categoryDescription: string;
  /** Hard-coded form this one replaces, if any. */
  legacyFormType?: string | null;
};

/**
 * Built-in forms plus published designer forms: each designer form joins its
 * category (new categories follow the built-in ones, in the given order) with
 * a "new" entry and its own "my records" link.
 *
 * `retired` (form_type -> designer key) lists hard-coded forms a published
 * designer form replaced: their entry is taken over in place by that designer
 * form, or dropped for viewers who may not file it. Their records links stay
 * (old forms remain readable there, and those pages list the new forms too).
 */
export function mergeCatalog(designerForms: DesignerFormEntry[], base: FormCategory[] = FORM_CATEGORIES, retired: Record<string, string> = {}): FormCategory[] {
  const categories = base.map((c) => ({ ...c, forms: [...c.forms], records: [...c.records] }));
  const byKey = new Map(designerForms.map((f) => [f.key, f]));
  const placed = new Set<string>();
  for (const c of categories) {
    c.forms = c.forms.flatMap((entry) => {
      const key = entry.legacyType ? retired[entry.legacyType] : undefined;
      if (!key) return [entry];
      const f = byKey.get(key);
      if (!f || placed.has(f.key)) return [];
      placed.add(f.key);
      return [{ title: f.name, description: f.description, href: `/f/${f.key}/new` }];
    });
  }
  for (const f of designerForms) {
    if (placed.has(f.key)) continue;
    let category = categories.find((c) => c.id === f.categoryKey);
    if (!category) {
      category = { id: f.categoryKey, title: f.categoryTitle, description: f.categoryDescription, forms: [], records: [] };
      categories.push(category);
    }
    category.forms.push({ title: f.name, description: f.description, href: `/f/${f.key}/new` });
    category.records.push({ label: `我的${f.name}`, href: `/f/${f.key}` });
  }
  return categories.filter((c) => c.forms.length > 0);
}

/** True when `pathname` is `href` itself or a page below it (so /assets does not match /asset-transfers). */
export function isUnder(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

const DESIGNER_NEW = /^\/f\/[^/]+\/new$/;

export const isNewFormPage = (pathname: string) =>
  pathname === '/forms' || DESIGNER_NEW.test(pathname) || FORM_CATEGORIES.some((c) => c.forms.some((f) => isUnder(pathname, f.href)));

export const isRecordPage = (pathname: string) =>
  !isNewFormPage(pathname) &&
  (isUnder(pathname, '/f') ||
    isUnder(pathname, '/approvals') ||
    isUnder(pathname, '/applications') ||
    MY_APPLICATION_LINKS.some((l) => isUnder(pathname, l.href)) ||
    FORM_CATEGORIES.some((c) => c.records.some((r) => isUnder(pathname, r.href))));
