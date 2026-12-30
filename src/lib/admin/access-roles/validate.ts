import { ALL_PERMISSIONS, isPermission, isSystemRoleCode, type Permission } from '@/lib/authz/permissions';
import { isClosable, withoutClosedPermissions } from '@/lib/authz/role-modules';

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const CODE = /^[a-z][a-z0-9_]{0,39}$/;
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;
const HTML_ANGLE_RE = /[<>]/;
const RESERVED_ADMIN_DISPLAY_NAMES = new Set(['系統管理員', 'system admin', 'administrator']);

export type AccessRoleInput = {
  code: string;
  name: string;
  description: string;
  permissions: Permission[];
  /** Modules and pages the role may not open. */
  closedFeatures: string[];
};

export function parseAccessRole(
  raw: unknown,
  creating: boolean,
  options?: { allowEmptyPermissions?: boolean; isSystemRole?: boolean },
): Parsed<AccessRoleInput> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  const description = typeof r.description === 'string' ? r.description.trim() : '';
  if (!name || name.length > 30 || CONTROL.test(name) || HTML_ANGLE_RE.test(name)) {
    return { ok: false, error: '名稱需為 1–30 字，且不可包含控制字元或 HTML 標籤' };
  }
  if ((creating || !options?.isSystemRole) && RESERVED_ADMIN_DISPLAY_NAMES.has(name.toLowerCase())) {
    return { ok: false, error: '自訂角色名稱不可冒用「系統管理員」保留名稱' };
  }
  if (description.length > 200 || CONTROL.test(description) || HTML_ANGLE_RE.test(description)) {
    return { ok: false, error: '說明最多 200 字，且不可包含控制字元或 HTML 標籤' };
  }

  let code = typeof r.code === 'string' ? r.code.trim() : '';
  if (creating) {
    if (!CODE.test(code)) return { ok: false, error: '代號需為小寫英文字母開頭、最多 40 字的英數與底線' };
    if (isSystemRoleCode(code)) return { ok: false, error: 'staff、finance、seal_custodian、admin 為系統內建代號，請換一個' };
  } else {
    code = '';
  }

  // ISS-075 (複查加固): 明確要求 permissions 必須為陣列，阻擋非陣列型別被靜默轉為空陣列繞過檢查
  if (!Array.isArray(r.permissions)) {
    return { ok: false, error: '權限清單格式不正確' };
  }
  const rawPerms = r.permissions;
  const permissions: Permission[] = [];
  const seen = new Set<string>();
  for (const p of rawPerms) {
    if (!isPermission(p)) return { ok: false, error: '含有未知的權限項目' };
    if (seen.has(p)) continue;
    seen.add(p);
    permissions.push(p);
  }
  // Reject unknown extras already handled; ensure we only keep catalog keys.
  if (permissions.some((p) => !(ALL_PERMISSIONS as string[]).includes(p))) {
    return { ok: false, error: '含有未知的權限項目' };
  }
  const rawClosed = r.closedFeatures ?? [];
  if (!Array.isArray(rawClosed) || rawClosed.length > 200 || !rawClosed.every(isClosable)) {
    return { ok: false, error: '含有未知的模組或功能' };
  }
  const closedFeatures = [...new Set(rawClosed)].sort();
  const granted = withoutClosedPermissions(permissions, closedFeatures);

  // ISS-075: a custom role must differ from 一般員工: grant something, or close something.
  // Built-in roles always need a permission (an empty 財會 falls back to its defaults).
  const restricts = closedFeatures.length > 0 && !options?.isSystemRole;
  if (!options?.allowEmptyPermissions && granted.length === 0 && !restricts) {
    return { ok: false, error: '請至少勾選一項權限' };
  }

  return { ok: true, value: { code, name, description, permissions: granted, closedFeatures } };
}
