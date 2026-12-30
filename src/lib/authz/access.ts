import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { accessRolePermissions, accessRoles, employeeAccessRoles, employees } from '@/lib/db/schema';
import {
  ALL_PERMISSIONS,
  hasAnyPermission,
  hasPermission,
  isPermission,
  type Permission,
  SYSTEM_ROLE_PERMISSIONS,
} from './permissions';

/**
 * Resolves the permission set for one or more access-role codes (multi-role union).
 * System admin always has every permission (even if the table rows drift).
 */
export async function permissionsForRoles(roleCodes: readonly string[]): Promise<Permission[]> {
  const unique = [...new Set(roleCodes.map((r) => r.trim()).filter(Boolean))];
  if (unique.length === 0) return [];
  if (unique.includes('admin')) return [...ALL_PERMISSIONS];

  const db = getDb();
  const roles = await db
    .select({
      id: accessRoles.id,
      code: accessRoles.code,
      active: accessRoles.active,
      isSystem: accessRoles.isSystem,
    })
    .from(accessRoles)
    .where(inArray(accessRoles.code, unique));

  const activeRoles = roles.filter((r) => r.active);
  const out = new Set<Permission>();

  for (const code of unique) {
    const found = roles.find((r) => r.code === code);
    if (!found || !found.active) {
      if (code === 'finance') {
        for (const p of SYSTEM_ROLE_PERMISSIONS.finance) out.add(p);
      } else if (code === 'seal_custodian') {
        for (const p of SYSTEM_ROLE_PERMISSIONS.seal_custodian) out.add(p);
      }
    }
  }

  if (activeRoles.length > 0) {
    const rows = await db
      .select({ roleId: accessRolePermissions.roleId, permission: accessRolePermissions.permission })
      .from(accessRolePermissions)
      .where(
        inArray(
          accessRolePermissions.roleId,
          activeRoles.map((r) => r.id),
        ),
      );
    for (const r of rows) {
      if (isPermission(r.permission)) out.add(r.permission);
    }
    for (const role of activeRoles) {
      const hasDbPerms = rows.some((r) => r.roleId === role.id && isPermission(r.permission));
      if (!hasDbPerms && role.isSystem) {
        if (role.code === 'finance') {
          for (const p of SYSTEM_ROLE_PERMISSIONS.finance) out.add(p);
        } else if (role.code === 'seal_custodian') {
          for (const p of SYSTEM_ROLE_PERMISSIONS.seal_custodian) out.add(p);
        }
      }
    }
  }

  return [...out];
}

/** What each active role closes. Admin never loses anything; 一般員工 is only the base when it is the sole role. */
export async function closuresForRoles(roleCodes: readonly string[]): Promise<string[][]> {
  if (roleCodes.includes('admin')) return [];
  const others = roleCodes.filter((r) => r !== 'staff');
  const codes = others.length > 0 ? others : [...roleCodes];
  if (codes.length === 0) return [];
  const rows = await getDb()
    .select({ closed: accessRoles.closedFeatures })
    .from(accessRoles)
    .where(and(inArray(accessRoles.code, codes), eq(accessRoles.active, true)));
  return rows.map((r) => r.closed);
}

/** The same for a known employee, for AI turns and scripts that run without a request session. */
export async function closuresForEmployee(employeeId: string): Promise<string[][]> {
  const db = getDb();
  const [[employee], extra] = await Promise.all([
    db.select({ role: employees.role }).from(employees).where(eq(employees.id, employeeId)).limit(1),
    db.select({ code: employeeAccessRoles.roleCode }).from(employeeAccessRoles).where(eq(employeeAccessRoles.employeeId, employeeId)),
  ]);
  return employee ? closuresForRoles([...new Set([employee.role, ...extra.map((r) => r.code)])]) : [];
}

export async function permissionsForRole(roleCode: string): Promise<Permission[]> {
  return permissionsForRoles([roleCode]);
}

export type PermissionActor = {
  id: string;
  role: string;
  roles?: readonly string[] | null;
  permissions?: readonly string[] | null;
} | null | undefined;

/** Uses session-cached permissions when present; otherwise loads by role code(s). */
export async function actorPermissions(actor: PermissionActor): Promise<Permission[]> {
  if (!actor) return [];
  if (actor.permissions) return actor.permissions.filter(isPermission);
  const codes = actor.roles && actor.roles.length > 0 ? actor.roles : [actor.role];
  return permissionsForRoles(codes);
}

export async function actorHas(actor: PermissionActor, permission: Permission): Promise<boolean> {
  if (!actor) return false;
  if (actor.role === 'admin' || actor.roles?.includes('admin')) return true;
  if (actor.permissions) return hasPermission(actor.permissions, permission);
  const codes = actor.roles && actor.roles.length > 0 ? actor.roles : [actor.role];
  return hasPermission(await permissionsForRoles(codes), permission);
}

export async function actorHasAny(actor: PermissionActor, permissions: readonly Permission[]): Promise<boolean> {
  if (!actor) return false;
  if (actor.role === 'admin' || actor.roles?.includes('admin')) return true;
  if (actor.permissions) return hasAnyPermission(actor.permissions, permissions);
  const codes = actor.roles && actor.roles.length > 0 ? actor.roles : [actor.role];
  return hasAnyPermission(await permissionsForRoles(codes), permissions);
}

export { ADMIN_NAV_PERMISSIONS, FINANCE_NAV_PERMISSIONS } from './permissions';
