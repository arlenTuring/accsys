import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { revokeEmployeeSessions } from '@/lib/auth/sessions';
import { actorHas } from '@/lib/authz/access';
import { isUuid } from '@/lib/authz/forms';
import { getDb } from '@/lib/db';
import { accessRolePermissions, accessRoles, employeeAccessRoles, employeeIdentities, employees, identityLinkRequests } from '@/lib/db/schema';
import { revokeAndDeleteEmployeeDriveOAuthTokens } from '@/lib/projects/oauth-token-store';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';
import { notifyActiveAdminsOfSecurityEvent } from '@/lib/security/admin-alerts';

export type AdminActor = { id: string; role: string; roles?: readonly string[]; permissions?: readonly string[]; authenticatedAt: Date };

export type AccountActionError =
  | 'forbidden'
  | 'reauth_required'
  | 'rate_limited'
  | 'not_found'
  | 'invalid_state'
  | 'conflict'
  | 'self_action'
  | 'employee_disabled'
  | 'employee_already_bound'
  | 'duplicate_code'
  | 'duplicate_email'
  | 'invalid_input';

export type AccountActionResult = { ok: true } | { ok: false; error: AccountActionError };

export const RECENT_AUTH_MS = 15 * 60_000;

export async function guard(actor: AdminActor | null, now = Date.now()): Promise<AccountActionError | null> {
  if (!actor || !(await actorHas(actor, 'accounts.manage'))) return 'forbidden';
  if (now - actor.authenticatedAt.getTime() > RECENT_AUTH_MS) return 'reauth_required';
  const limit = await hitRateLimit(`admin-action:${actor.id}`, RATE_LIMITS.adminActionPerEmployee);
  return limit.allowed ? null : 'rate_limited';
}

/** ISS-026: 人員目錄操作允許 org.directory 或 accounts.manage */
export async function guardDirectory(
  actor: AdminActor | null,
  now = Date.now(),
): Promise<AccountActionError | null> {
  if (
    !actor ||
    (!(await actorHas(actor, 'org.directory')) && !(await actorHas(actor, 'accounts.manage')))
  ) {
    return 'forbidden';
  }
  if (now - actor.authenticatedAt.getTime() > RECENT_AUTH_MS) return 'reauth_required';
  const limit = await hitRateLimit(`admin-action:${actor.id}`, RATE_LIMITS.adminActionPerEmployee);
  return limit.allowed ? null : 'rate_limited';
}

const fail = (error: AccountActionError): AccountActionResult => ({ ok: false, error });

export type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

/**
 * Account changes run one at a time, and the actor must still be an enabled
 * admin inside the transaction: otherwise two admins demoting or disabling
 * each other at the same moment would both succeed and leave none.
 */
export async function lockAsAdmin(tx: Tx, actorId: string): Promise<boolean> {
  await tx.execute(sql`select pg_advisory_xact_lock(4242002503)`);
  const [me] = await tx
    .select({ role: employees.role, accessEnabled: employees.accessEnabled })
    .from(employees)
    .where(eq(employees.id, actorId));
  if (!me?.accessEnabled) return false;
  const assigned = await tx
    .select({ roleCode: employeeAccessRoles.roleCode })
    .from(employeeAccessRoles)
    .where(eq(employeeAccessRoles.employeeId, actorId));
  const codes = [...new Set([me.role, ...assigned.map((r) => r.roleCode)])];
  if (codes.includes('admin')) return true;
  const [ok] = await tx
    .select({ id: accessRoles.id })
    .from(accessRoles)
    .innerJoin(accessRolePermissions, eq(accessRolePermissions.roleId, accessRoles.id))
    .where(
      and(
        inArray(accessRoles.code, codes),
        eq(accessRoles.active, true),
        eq(accessRolePermissions.permission, 'accounts.manage'),
      ),
    )
    .limit(1);
  return Boolean(ok);
}

/** ISS-026: 交易內二次檢核允許 org.directory 或 accounts.manage */
export async function lockAsDirectoryOperator(tx: Tx, actorId: string): Promise<boolean> {
  await tx.execute(sql`select pg_advisory_xact_lock(4242002503)`);
  const [me] = await tx
    .select({ role: employees.role, accessEnabled: employees.accessEnabled })
    .from(employees)
    .where(eq(employees.id, actorId));
  if (!me?.accessEnabled) return false;
  const assigned = await tx
    .select({ roleCode: employeeAccessRoles.roleCode })
    .from(employeeAccessRoles)
    .where(eq(employeeAccessRoles.employeeId, actorId));
  const codes = [...new Set([me.role, ...assigned.map((r) => r.roleCode)])];
  if (codes.includes('admin')) return true;
  const [ok] = await tx
    .select({ id: accessRoles.id })
    .from(accessRoles)
    .innerJoin(accessRolePermissions, eq(accessRolePermissions.roleId, accessRoles.id))
    .where(
      and(
        inArray(accessRoles.code, codes),
        eq(accessRoles.active, true),
        inArray(accessRolePermissions.permission, ['accounts.manage', 'org.directory']),
      ),
    )
    .limit(1);
  return Boolean(ok);
}

/** Binds a pending (or previously rejected) Google account to an employee. */
export async function approveLinkRequest(
  actor: AdminActor | null,
  input: { requestId: string; employeeId: string }
): Promise<AccountActionResult> {
  const denied = await guard(actor);
  if (denied) return fail(denied);
  if (!isUuid(input?.requestId) || !isUuid(input.employeeId)) return fail('invalid_input');
  if (input.employeeId === actor!.id) return fail('self_action');

  return getDb().transaction(async (tx) => {
    if (!(await lockAsAdmin(tx, actor!.id))) return fail('forbidden');
    const [request] = await tx
      .select()
      .from(identityLinkRequests)
      .where(eq(identityLinkRequests.id, input.requestId))
      .for('update');
    if (!request) return fail('not_found');
    if (request.status === 'approved') return fail('invalid_state');

    const [employee] = await tx
      .select({ id: employees.id, accessEnabled: employees.accessEnabled, googleEmail: employees.googleEmail })
      .from(employees)
      .where(eq(employees.id, input.employeeId))
      .for('update');
    if (!employee) return fail('not_found');
    if (!employee.accessEnabled) return fail('employee_disabled');

    // Moving an employee to another Google account is two explicit steps:
    // revoke the current binding first, then approve the new one.
    const [active] = await tx
      .select({ id: employeeIdentities.id })
      .from(employeeIdentities)
      .where(
        and(
          eq(employeeIdentities.employeeId, employee.id),
          eq(employeeIdentities.provider, 'google'),
          isNull(employeeIdentities.revokedAt)
        )
      );
    if (active) return fail('employee_already_bound');

    const [identity] = await tx
      .insert(employeeIdentities)
      .values({
        employeeId: employee.id,
        provider: request.provider,
        issuer: request.issuer,
        subject: request.subject,
        email: request.email,
      })
      .onConflictDoUpdate({
        // A previously revoked binding of this same Google account is re-activated.
        target: [employeeIdentities.provider, employeeIdentities.issuer, employeeIdentities.subject],
        set: { employeeId: employee.id, email: request.email, revokedAt: null },
        setWhere: sql`${employeeIdentities.revokedAt} is not null`,
      })
      .returning({ id: employeeIdentities.id });
    if (!identity) return fail('invalid_state');

    await tx
      .update(identityLinkRequests)
      .set({
        status: 'approved',
        decidedAt: sql`now()`,
        decidedByEmployeeId: actor!.id,
        approvedEmployeeId: employee.id,
      })
      .where(eq(identityLinkRequests.id, request.id));
    await recordAudit(tx, {
      actorEmployeeId: actor!.id,
      action: 'identity.linked',
      entityType: 'employee',
      entityId: employee.id,
      details: {
        identityId: identity.id,
        linkRequestId: request.id,
        email: request.email,
        emailMatchesEmployeeRecord: (employee.googleEmail ?? '').toLowerCase() === request.email,
        conflictReason: request.conflictReason,
      },
    });
    return { ok: true };
  });
}

export async function rejectLinkRequest(
  actor: AdminActor | null,
  input: { requestId: string }
): Promise<AccountActionResult> {
  const denied = await guard(actor);
  if (denied) return fail(denied);
  if (!isUuid(input?.requestId)) return fail('invalid_input');
  return getDb().transaction(async (tx) => {
    if (!(await lockAsAdmin(tx, actor!.id))) return fail('forbidden');
    const rows = await tx
      .update(identityLinkRequests)
      .set({ status: 'rejected', decidedAt: sql`now()`, decidedByEmployeeId: actor!.id })
      .where(and(eq(identityLinkRequests.id, input.requestId), eq(identityLinkRequests.status, 'pending')))
      .returning({ id: identityLinkRequests.id });
    if (rows.length === 0) return fail('invalid_state');
    await recordAudit(tx, {
      actorEmployeeId: actor!.id,
      action: 'identity.link_rejected',
      entityType: 'identity_link_request',
      entityId: input.requestId,
    });
    return { ok: true };
  });
}

export async function revokeIdentity(
  actor: AdminActor | null,
  input: { employeeId: string }
): Promise<AccountActionResult> {
  const denied = await guard(actor);
  if (denied) return fail(denied);
  if (!isUuid(input?.employeeId)) return fail('invalid_input');
  if (input.employeeId === actor!.id) return fail('self_action');
  const txOutcome = await getDb().transaction(async (tx) => {
    if (!(await lockAsAdmin(tx, actor!.id))) return { result: fail('forbidden'), revokedEmails: [] as string[] };
    const rows = await tx
      .update(employeeIdentities)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(employeeIdentities.employeeId, input.employeeId), isNull(employeeIdentities.revokedAt)))
      .returning({ id: employeeIdentities.id, email: employeeIdentities.email });
    if (rows.length === 0) return { result: fail('invalid_state'), revokedEmails: [] as string[] };
    const sessions = await revokeEmployeeSessions(tx, input.employeeId, 'identity_revoked');
    await recordAudit(tx, {
      actorEmployeeId: actor!.id,
      action: 'identity.revoked',
      entityType: 'employee',
      entityId: input.employeeId,
      details: { identityIds: rows.map((r) => r.id), sessionsRevoked: sessions },
    });
    return {
      result: { ok: true } as AccountActionResult,
      revokedEmails: rows.map((r) => r.email).filter((e): e is string => Boolean(e)),
    };
  });

  if (txOutcome.result.ok) {
    // SEC-02: Delete stored Drive OAuth tokens & revoke at Google on identity revocation
    await revokeAndDeleteEmployeeDriveOAuthTokens({
      employeeId: input.employeeId,
      email: txOutcome.revokedEmails[0] ?? null,
    }).catch(() => {});
  }

  return txOutcome.result;
}

export async function setEmployeeAccess(
  actor: AdminActor | null,
  input: { employeeId: string; enabled: boolean; reason?: string }
): Promise<AccountActionResult> {
  const denied = await guard(actor);
  if (denied) return fail(denied);
  if (!isUuid(input?.employeeId) || typeof input.enabled !== 'boolean') return fail('invalid_input');
  if (input.employeeId === actor!.id) return fail('self_action');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!input.enabled && (reason === '' || reason.length > 200)) return fail('invalid_input');

  const txOutcome = await getDb().transaction(async (tx) => {
    if (!(await lockAsAdmin(tx, actor!.id))) return { result: fail('forbidden'), googleEmail: null as string | null };
    const rows = await tx
      .update(employees)
      .set(
        input.enabled
          ? { accessEnabled: true, disabledAt: null, disabledReason: null }
          : { accessEnabled: false, disabledAt: sql`now()`, disabledReason: reason }
      )
      .where(and(eq(employees.id, input.employeeId), eq(employees.accessEnabled, !input.enabled)))
      .returning({ id: employees.id, googleEmail: employees.googleEmail });
    if (rows.length === 0) return { result: fail('invalid_state'), googleEmail: null as string | null };
    const sessions = input.enabled ? 0 : await revokeEmployeeSessions(tx, input.employeeId, 'access_disabled');
    await recordAudit(tx, {
      actorEmployeeId: actor!.id,
      action: input.enabled ? 'employee.access_enabled' : 'employee.access_disabled',
      entityType: 'employee',
      entityId: input.employeeId,
      details: input.enabled ? {} : { reason, sessionsRevoked: sessions },
    });
    await notifyActiveAdminsOfSecurityEvent(tx, {
      category: 'role_change',
      entityId: input.employeeId,
      dedupeKey: `${input.employeeId}:${input.enabled ? 'enabled' : 'disabled'}:${Date.now()}`,
      message: `【帳號存取權限異動警示】管理員已將員工（ID：${input.employeeId.slice(0, 8)}）系統存取狀態變更為【${input.enabled ? '啟用' : `停用（原因：${reason}）`}】。`,
    });
    return {
      result: { ok: true } as AccountActionResult,
      googleEmail: rows[0]?.googleEmail ?? null,
    };
  });

  if (txOutcome.result.ok && !input.enabled) {
    // SEC-02: Delete stored Drive OAuth tokens & revoke at Google on account disablement
    await revokeAndDeleteEmployeeDriveOAuthTokens({
      employeeId: input.employeeId,
      email: txOutcome.googleEmail,
    }).catch(() => {});
  }

  return txOutcome.result;
}

function choosePrimaryRole(roles: readonly string[]): string {
  if (roles.includes('admin')) return 'admin';
  if (roles.includes('finance')) return 'finance';
  const nonStaff = roles.filter((r) => r !== 'staff');
  if (nonStaff.length > 0) return nonStaff[0]!;
  return 'staff';
}

export async function setEmployeeRoles(
  actor: AdminActor | null,
  input: { employeeId: string; roles: string[]; expectedRoles?: string[] }
): Promise<AccountActionResult> {
  const denied = await guard(actor);
  if (denied) return fail(denied);
  if (!isUuid(input?.employeeId) || !Array.isArray(input.roles)) return fail('invalid_input');

  const requested = [...new Set(input.roles.map((r) => String(r ?? '').trim()).filter(Boolean))];
  const normalized =
    requested.length > 1 ? requested.filter((r) => r !== 'staff') : requested.length === 1 ? requested : ['staff'];

  return getDb().transaction(async (tx) => {
    if (!(await lockAsAdmin(tx, actor!.id))) return fail('forbidden');
    const [before] = await tx
      .select({ role: employees.role })
      .from(employees)
      .where(eq(employees.id, input.employeeId))
      .for('update');
    if (!before) return fail('not_found');

    const prevAssigned = await tx
      .select({ roleCode: employeeAccessRoles.roleCode })
      .from(employeeAccessRoles)
      .where(eq(employeeAccessRoles.employeeId, input.employeeId));
    const prevSet = new Set([before.role, ...prevAssigned.map((r) => r.roleCode)]);

    // ISS-056: 若前端傳入畫面檢視當時的 expectedRoles，比對目前實際角色集合，防止雙人同時點擊覆蓋
    if (Array.isArray(input.expectedRoles)) {
      const expectedSet = new Set(input.expectedRoles.map((r) => String(r ?? '').trim()).filter(Boolean));
      const actualNormalized = prevSet.size > 1 ? [...prevSet].filter((r) => r !== 'staff') : [...prevSet];
      const expNormalized = expectedSet.size > 1 ? [...expectedSet].filter((r) => r !== 'staff') : [...expectedSet];
      if (
        actualNormalized.length !== expNormalized.length ||
        actualNormalized.some((r) => !expNormalized.includes(r))
      ) {
        return fail('conflict');
      }
    }

    // Prevent an admin from removing their own admin capability (self-lockout guard),
    // while allowing adding/removing secondary roles such as 'seal_custodian'.
    if (input.employeeId === actor!.id && prevSet.has('admin') && !normalized.includes('admin')) {
      return fail('self_action');
    }

    const activeRoles = await tx
      .select({ code: accessRoles.code, active: accessRoles.active })
      .from(accessRoles)
      .where(inArray(accessRoles.code, normalized));
    if (activeRoles.length !== normalized.length || activeRoles.some((r) => !r.active)) {
      return fail('invalid_input');
    }

    const primaryRole = choosePrimaryRole(normalized);
    await tx.update(employees).set({ role: primaryRole }).where(eq(employees.id, input.employeeId));
    await tx.delete(employeeAccessRoles).where(eq(employeeAccessRoles.employeeId, input.employeeId));
    await tx
      .insert(employeeAccessRoles)
      .values(normalized.map((roleCode) => ({ employeeId: input.employeeId, roleCode })))
      .onConflictDoNothing();

    await recordAudit(tx, {
      actorEmployeeId: actor!.id,
      action: 'employee.roles_changed',
      entityType: 'employee',
      entityId: input.employeeId,
      details: { from: [...prevSet], to: normalized, primaryRole },
    });
    await notifyActiveAdminsOfSecurityEvent(tx, {
      category: 'role_change',
      entityId: input.employeeId,
      dedupeKey: `${input.employeeId}:${normalized.join('+')}:${Date.now()}`,
      message: `【員工權限角色異動警示】員工（ID：${input.employeeId.slice(0, 8)}）之系統角色已由 [${[...prevSet].join(', ')}] 變更為 [${normalized.join(', ')}]。`,
    });
    return { ok: true };
  });
}

export async function setEmployeeRole(
  actor: AdminActor | null,
  input: { employeeId: string; role: string }
): Promise<AccountActionResult> {
  if (input?.employeeId === actor?.id) {
    const denied = await guard(actor);
    if (denied) return fail(denied);
    return fail('self_action');
  }
  return setEmployeeRoles(actor, {
    employeeId: input?.employeeId,
    roles: typeof input?.role === 'string' && input.role ? [input.role] : [],
  });
}

/** Used by the bootstrap CLI to decide whether it may still run. */
export async function countActiveAdminBindings(): Promise<number> {
  const rows = await getDb()
    .select({ id: employeeIdentities.id })
    .from(employeeIdentities)
    .innerJoin(employees, eq(employees.id, employeeIdentities.employeeId))
    .where(
      and(isNull(employeeIdentities.revokedAt), eq(employees.role, 'admin'), eq(employees.accessEnabled, true))
    );
  return rows.length;
}


export type BootstrapResult =
  | { ok: true; employeeId: string }
  | { ok: false; error: 'admin_already_bound' | 'not_found' | 'not_admin' | 'employee_disabled' | 'invalid_state' };

/**
 * One-time bootstrap for the very first admin login, run from a server shell
 * (scripts/auth-bootstrap.ts). Refuses as soon as any enabled admin has an
 * active Google binding; from then on bindings go through the admin page.
 */
export async function bootstrapFirstAdminBinding(input: {
  requestId: string;
  employeeCode: string;
}): Promise<BootstrapResult> {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(4242002502)`);
    const [existing] = await tx
      .select({ id: employeeIdentities.id })
      .from(employeeIdentities)
      .innerJoin(employees, eq(employees.id, employeeIdentities.employeeId))
      .where(
        and(isNull(employeeIdentities.revokedAt), eq(employees.role, 'admin'), eq(employees.accessEnabled, true))
      )
      .limit(1);
    if (existing) return { ok: false, error: 'admin_already_bound' };

    const [employee] = await tx
      .select({ id: employees.id, role: employees.role, accessEnabled: employees.accessEnabled })
      .from(employees)
      .where(eq(employees.employeeCode, input.employeeCode));
    if (!employee) return { ok: false, error: 'not_found' };
    if (employee.role !== 'admin') return { ok: false, error: 'not_admin' };
    if (!employee.accessEnabled) return { ok: false, error: 'employee_disabled' };

    const [request] = await tx
      .select()
      .from(identityLinkRequests)
      .where(and(eq(identityLinkRequests.id, input.requestId), eq(identityLinkRequests.status, 'pending')))
      .for('update');
    if (!request) return { ok: false, error: 'not_found' };

    const [identity] = await tx
      .insert(employeeIdentities)
      .values({
        employeeId: employee.id,
        provider: request.provider,
        issuer: request.issuer,
        subject: request.subject,
        email: request.email,
      })
      .onConflictDoNothing()
      .returning({ id: employeeIdentities.id });
    if (!identity) return { ok: false, error: 'invalid_state' };

    await tx
      .update(identityLinkRequests)
      .set({ status: 'approved', decidedAt: sql`now()`, approvedEmployeeId: employee.id })
      .where(eq(identityLinkRequests.id, request.id));
    await recordAudit(tx, {
      actorEmployeeId: null,
      action: 'identity.bootstrap_admin_linked',
      entityType: 'employee',
      entityId: employee.id,
      details: { identityId: identity.id, linkRequestId: request.id, email: request.email },
    });
    return { ok: true, employeeId: employee.id };
  });
}
