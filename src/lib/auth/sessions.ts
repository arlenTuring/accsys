import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import {
  DEFAULT_IDLE_SESSION_HOURS,
  DEFAULT_SESSION_HOURS,
  MAX_IDLE_SESSION_HOURS,
  MAX_SESSION_HOURS,
} from '@/lib/auth/config';
import { isQaTestLoginEnabled } from '@/lib/auth/qa-test-login';
import { hashToken, randomToken } from '@/lib/auth/tokens';
import { closuresForRoles, permissionsForRoles } from '@/lib/authz/access';
import type { Permission } from '@/lib/authz/permissions';
import { getDb, type Db } from '@/lib/db';
import { appSessions, departments, employeeAccessRoles, employeeIdentities, employees } from '@/lib/db/schema';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Executor = Db | Tx;

export type SessionEmployee = {
  id: string;
  employeeCode: string;
  name: string;
  email: string;
  title: string | null;
  departmentId: string;
  departmentCode: string;
  departmentName: string;
  /** Primary access-role code (staff / finance / seal_custodian / admin / custom). */
  role: string;
  /** All assigned access-role codes (supports multi-role e.g. ['finance', 'seal_custodian']). */
  roles: string[];
  /** Union of capabilities across all assigned access roles, resolved on every session lookup. */
  permissions: Permission[];
  /** Modules and pages each role closes (see lib/authz/role-modules). */
  roleClosures: string[][];
  isGeneralManager: boolean;
  isChairman: boolean;
  sessionId: string;
  /** When this session was created by a login. */
  authenticatedAt: Date;
};

/** Creates a session and returns the raw token for the cookie (only its hash is stored). */
export async function createSession(
  tx: Executor,
  input: { employeeId: string; identityId: string | null; ttlMs: number }
): Promise<{ token: string; sessionId: string }> {
  const token = randomToken();
  const [row] = await tx
    .insert(appSessions)
    .values({
      tokenHash: hashToken(token),
      employeeId: input.employeeId,
      identityId: input.identityId,
      expiresAt: sql`now() + make_interval(secs => ${Math.floor(input.ttlMs / 1000)})`,
    })
    .returning({ id: appSessions.id });
  return { token, sessionId: row.id };
}

export function configuredSessionLimitsMs(env: Record<string, string | undefined> = process.env): {
  idleTtlMs: number;
  maxLifetimeMs: number;
} {
  const parsedMax = Number(
    env.SESSION_MAX_LIFETIME_HOURS?.trim() ||
      env.SESSION_TTL_HOURS?.trim() ||
      String(DEFAULT_SESSION_HOURS),
  );
  const maxHours =
    Number.isFinite(parsedMax) && parsedMax > 0 && parsedMax <= MAX_SESSION_HOURS
      ? parsedMax
      : DEFAULT_SESSION_HOURS;

  const defaultIdle = Math.min(maxHours, DEFAULT_IDLE_SESSION_HOURS);
  const maxAllowedIdle = Math.min(maxHours, MAX_IDLE_SESSION_HOURS);
  const parsedIdle = Number(env.SESSION_IDLE_TTL_HOURS?.trim() || String(defaultIdle));
  const idleHours =
    Number.isFinite(parsedIdle) && parsedIdle > 0 && parsedIdle <= maxAllowedIdle
      ? parsedIdle
      : defaultIdle;

  return {
    idleTtlMs: idleHours * 3600_000,
    maxLifetimeMs: maxHours * 3600_000,
  };
}

/**
 * R-01: Pure evaluation of session validity and capped sliding expiry.
 * - Absolute lifetime cap: `now - createdAt.getTime() >= maxLifetimeMs` -> expired, never extendable.
 * - Idle timeout: `now >= expiresAt.getTime()` -> expired due to inactivity.
 * - Capped renewal: `Math.min(now + idleTtlMs, createdAt.getTime() + maxLifetimeMs)`.
 */
export function evaluateSessionLifetimes(input: {
  createdAt: Date;
  expiresAt: Date;
  idleTtlMs: number;
  maxLifetimeMs: number;
  now?: number;
}): {
  valid: boolean;
  reason?: 'absolute_lifetime_exceeded' | 'idle_timeout';
  absoluteDeadlineMs: number;
  nextCappedExpiresAtMs: number;
  shouldSlide: boolean;
} {
  const now = input.now ?? Date.now();
  const createdMs = input.createdAt.getTime();
  const expiresMs = input.expiresAt.getTime();
  const absoluteDeadlineMs = createdMs + input.maxLifetimeMs;

  if (now >= absoluteDeadlineMs) {
    return {
      valid: false,
      reason: 'absolute_lifetime_exceeded',
      absoluteDeadlineMs,
      nextCappedExpiresAtMs: absoluteDeadlineMs,
      shouldSlide: false,
    };
  }
  if (now >= expiresMs) {
    return {
      valid: false,
      reason: 'idle_timeout',
      absoluteDeadlineMs,
      nextCappedExpiresAtMs: expiresMs,
      shouldSlide: false,
    };
  }

  const nextCappedExpiresAtMs = Math.min(now + input.idleTtlMs, absoluteDeadlineMs);
  const remainingIdleMs = expiresMs - now;
  const shouldSlide =
    remainingIdleMs < input.idleTtlMs * 0.75 && nextCappedExpiresAtMs > expiresMs;

  return {
    valid: true,
    absoluteDeadlineMs,
    nextCappedExpiresAtMs,
    shouldSlide,
  };
}

/**
 * R-01: Extends an active, non-revoked, non-expired session's idle expiry,
 * strictly clamped to `created_at + maxLifetimeMs` (30-day absolute ceiling).
 */
export async function extendSessionExpiry(
  sessionId: string,
  idleTtlMs: number,
  maxLifetimeMs = configuredSessionLimitsMs().maxLifetimeMs,
): Promise<void> {
  const idleSecs = Math.max(60, Math.floor(idleTtlMs / 1000));
  const maxSecs = Math.max(idleSecs, Math.floor(maxLifetimeMs / 1000));
  await getDb()
    .update(appSessions)
    .set({
      expiresAt: sql`LEAST(now() + make_interval(secs => ${idleSecs}), ${appSessions.createdAt} + make_interval(secs => ${maxSecs}))`,
    })
    .where(
      and(
        eq(appSessions.id, sessionId),
        isNull(appSessions.revokedAt),
        gt(appSessions.expiresAt, sql`now()`),
        gt(sql`${appSessions.createdAt} + make_interval(secs => ${maxSecs})`, sql`now()`),
      ),
    );
}

/**
 * Looks up a session token. Valid only if the session is neither revoked nor
 * past its idle timeout (`expires_at`) nor past its 30-day absolute lifetime cap
 * from `created_at`, the employee still has access, and (for Google logins) the
 * identity binding is still active. Role and profile are read fresh on every call.
 * Automatically slides `expiresAt` forward once >= 25% of the idle TTL has elapsed,
 * never exceeding `created_at + maxLifetimeMs`.
 */
export async function resolveSession(token: string | undefined | null): Promise<SessionEmployee | null> {
  if (!token || token.length > 200) return null;
  const { idleTtlMs, maxLifetimeMs } = configuredSessionLimitsMs();
  const maxSecs = Math.max(60, Math.floor(maxLifetimeMs / 1000));
  const rows = await getDb()
    .select({
      id: employees.id,
      employeeCode: employees.employeeCode,
      name: employees.name,
      email: employees.googleEmail,
      title: employees.title,
      departmentId: employees.departmentId,
      departmentCode: departments.code,
      departmentName: departments.name,
      role: employees.role,
      isGeneralManager: employees.isGeneralManager,
      isChairman: employees.isChairman,
      sessionId: appSessions.id,
      authenticatedAt: appSessions.createdAt,
      expiresAt: appSessions.expiresAt,
      identityId: appSessions.identityId,
    })
    .from(appSessions)
    .innerJoin(employees, eq(employees.id, appSessions.employeeId))
    .innerJoin(departments, eq(departments.id, employees.departmentId))
    .leftJoin(employeeIdentities, eq(employeeIdentities.id, appSessions.identityId))
    .where(
      and(
        eq(appSessions.tokenHash, hashToken(token)),
        isNull(appSessions.revokedAt),
        gt(appSessions.expiresAt, sql`now()`),
        gt(sql`${appSessions.createdAt} + make_interval(secs => ${maxSecs})`, sql`now()`),
        eq(employees.accessEnabled, true),
        or(isNull(appSessions.identityId), isNull(employeeIdentities.revokedAt))
      )
    )
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  // Sessions without a Google identity only come from dev login or explicit QA password login.
  if (row.identityId === null && process.env.NODE_ENV === 'production' && !isQaTestLoginEnabled()) {
    return null;
  }

  const createdAt = new Date(row.authenticatedAt);
  const expiresAt = new Date(row.expiresAt);
  const lifetime = evaluateSessionLifetimes({
    createdAt,
    expiresAt,
    idleTtlMs,
    maxLifetimeMs,
  });
  if (!lifetime.valid) return null;

  if (lifetime.shouldSlide) {
    void extendSessionExpiry(row.sessionId, idleTtlMs, maxLifetimeMs).catch(() => {});
  }
  const assignedRoleRows = await getDb()
    .select({ roleCode: employeeAccessRoles.roleCode })
    .from(employeeAccessRoles)
    .where(eq(employeeAccessRoles.employeeId, row.id));
  const roles = [...new Set([row.role, ...assignedRoleRows.map((r) => r.roleCode)].filter(Boolean))];
  const [permissions, roleClosures] = await Promise.all([permissionsForRoles(roles), closuresForRoles(roles)]);
  return {
    id: row.id,
    employeeCode: row.employeeCode,
    name: row.name,
    email: row.email ?? '',
    title: row.title,
    departmentId: row.departmentId,
    departmentCode: row.departmentCode,
    departmentName: row.departmentName,
    role: row.role,
    roles,
    permissions,
    roleClosures,
    isGeneralManager: row.isGeneralManager,
    isChairman: row.isChairman,
    sessionId: row.sessionId,
    authenticatedAt: new Date(row.authenticatedAt),
  };
}

export async function revokeSessionToken(tx: Executor, token: string, reason: string): Promise<string | null> {
  const rows = await tx
    .update(appSessions)
    .set({ revokedAt: sql`now()`, revokedReason: reason })
    .where(and(eq(appSessions.tokenHash, hashToken(token)), isNull(appSessions.revokedAt)))
    .returning({ employeeId: appSessions.employeeId });
  return rows[0]?.employeeId ?? null;
}

export async function revokeEmployeeSessions(tx: Executor, employeeId: string, reason: string): Promise<number> {
  const rows = await tx
    .update(appSessions)
    .set({ revokedAt: sql`now()`, revokedReason: reason })
    .where(and(eq(appSessions.employeeId, employeeId), isNull(appSessions.revokedAt)))
    .returning({ id: appSessions.id });
  return rows.length;
}
