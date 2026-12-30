import {
  FEATURE_FLAG_DEFINITIONS,
  resolveFeatureFlagForFormKey,
  resolveFeatureFlagForPath,
  type FeatureFlagKey,
  type FeatureFlagMap,
} from '@/lib/feature-flags/definitions';
import type { Permission } from './permissions';

/**
 * Which modules and sub-functions a 權限角色 may open.
 *
 * Everything is open unless the role closes it, so existing roles and forms or
 * pages added later keep working. A role stores what it closes: a module key
 * (`procurement_module`) or the path of one page or form (`/surveys`,
 * `/f/purchase-order`). With several roles, a feature is closed only when every
 * role closes it. Closing hides the entry and refuses new filings; records a
 * person must still approve or resubmit stay reachable, so no flow gets stuck.
 */

/** What each role the person holds closes; empty means nothing is closed. */
export type RoleClosures = readonly (readonly string[])[];

export type RoleModule = {
  key: FeatureFlagKey;
  pages: { path: string; label: string }[];
  /** Capabilities granted with the module; closing the module drops them. */
  permissions: Permission[];
};

export const ROLE_MODULES: RoleModule[] = [
  { key: 'ai_chat', pages: [], permissions: [] },
  { key: 'global_floating_assistant', pages: [], permissions: [] },
  { key: 'project_assistant', pages: [], permissions: [] },
  { key: 'procurement_module', pages: [], permissions: [] },
  { key: 'expense_claim_module', pages: [], permissions: [] },
  { key: 'seal_request_module', pages: [], permissions: ['seals.execute'] },
  {
    key: 'budget_management_platform',
    pages: [
      { path: '/my-tasks/budget', label: '年度預算表填報' },
      { path: '/budget-codes/projects', label: '主檔管理' },
      { path: '/budget-codes/overview', label: '建立預算' },
      { path: '/budget-codes/management', label: '預算管理' },
      { path: '/budget-codes/analysis', label: '預算分析' },
    ],
    permissions: ['finance.budget'],
  },
  {
    key: 'asset_management_module',
    pages: [{ path: '/assets/mine', label: '我的資產管理' }],
    permissions: ['finance.assets', 'finance.inventory', 'assets.company_view', 'finance.assets_fields', 'finance.assets_fields_purge'],
  },
  {
    key: 'company_info_hub',
    pages: [
      { path: '/announcements', label: '查看公司公告' },
      { path: '/regulations', label: '查看公司規章' },
      { path: '/surveys', label: '填寫內部問卷' },
    ],
    permissions: ['company.announcements', 'company.regulations', 'company.surveys', 'company.surveys_results'],
  },
  {
    key: 'tools_workspace',
    pages: [
      { path: '/tools/guide', label: '操作教學' },
      { path: '/tools/pdf-editor', label: 'PDF 編輯器' },
      { path: '/tools/3d-viewer', label: '3D 模型檢視器' },
    ],
    permissions: [],
  },
];

const MODULE_KEYS = new Set<string>(ROLE_MODULES.map((m) => m.key));
const PAGES = ROLE_MODULES.flatMap((m) => m.pages);
const FORM_PATH = /^\/f\/[a-z0-9][a-z0-9_-]{0,39}$/;
const MODULE_PERMISSIONS = new Set<Permission>(ROLE_MODULES.flatMap((m) => m.permissions));

/** Capabilities that belong to no module (系統管理, 單據與附件). */
export const isModulePermission = (p: Permission) => MODULE_PERMISSIONS.has(p);

export const isClosable = (key: unknown): key is string =>
  typeof key === 'string' && (MODULE_KEYS.has(key) || FORM_PATH.test(key) || PAGES.some((p) => p.path === key));

export const formPath = (formKey: string) => `/f/${formKey}`;

/** Closing a module takes its capabilities with it, whatever the browser sent. */
export function withoutClosedPermissions(permissions: Permission[], closed: readonly string[]): Permission[] {
  const dropped = new Set(ROLE_MODULES.filter((m) => closed.includes(m.key)).flatMap((m) => m.permissions));
  return permissions.filter((p) => !dropped.has(p));
}

/** Pages reached under another address than the one listed above. */
const SAME_PAGE: Record<string, string> = {
  '/budget-codes': '/budget-codes/projects',
  '/budget-codes/define': '/budget-codes/overview',
  '/budget-codes/dispatch': '/budget-codes/overview',
  '/pdf-editor': '/tools/pdf-editor',
  '/asset-transfers/new': '/f/asset-transfer/new',
};

/** Forms filled from 年度預算表填報 rather than from the form list. */
const BUDGET_TASK_FORMS = new Set(['budget-request', 'budget-change']);

const closedInEveryRole = (closures: RoleClosures, keys: (string | null)[]) =>
  closures.length > 0 && closures.every((closed) => keys.some((k) => k !== null && closed.includes(k)));

export const isModuleClosed = (closures: RoleClosures, key: FeatureFlagKey) => closedInEveryRole(closures, [key]);

/** May not start a new one of this form. */
export function isFormClosed(closures: RoleClosures, formKey: string, categoryKey?: string): boolean {
  return closedInEveryRole(closures, [
    resolveFeatureFlagForFormKey(formKey, categoryKey),
    BUDGET_TASK_FORMS.has(formKey) ? '/my-tasks/budget' : formPath(formKey),
  ]);
}

export function isPathClosed(closures: RoleClosures, rawPath: string): boolean {
  if (closures.length === 0) return false;
  const [clean] = rawPath.split('?');
  const path = SAME_PAGE[clean] ?? clean;
  const form = /^\/f\/([^/]+)(\/new)?(?:\/|$)/.exec(path);
  // Existing records stay open; only filing a new one is refused.
  if (form) return form[2] !== undefined && isFormClosed(closures, form[1]);
  const page = PAGES.find((p) => path === p.path || path.startsWith(`${p.path}/`));
  return closedInEveryRole(closures, [resolveFeatureFlagForPath(path), page?.path ?? null]);
}

/** The company-wide switches with this person's closed modules switched off as well. */
export function applyClosures(flags: FeatureFlagMap, closures: RoleClosures): FeatureFlagMap {
  if (closures.length === 0) return flags;
  const out = { ...flags };
  for (const { key } of ROLE_MODULES) if (isModuleClosed(closures, key)) out[key] = false;
  return out;
}

export const moduleTitle = (key: string) => FEATURE_FLAG_DEFINITIONS.find((d) => d.key === key)?.title ?? key;

/** Readable name of a closed module or page, for the role list and the audit log. */
export const closedLabel = (key: string, formNames: Record<string, string> = {}) =>
  PAGES.find((p) => p.path === key)?.label ?? formNames[key] ?? moduleTitle(key);

