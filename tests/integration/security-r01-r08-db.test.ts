import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setEmployeeRoles } from '@/lib/admin/accounts/service';
import { createSession, extendSessionExpiry, resolveSession } from '@/lib/auth/sessions';
import { getDb } from '@/lib/db';
import { appSessions, departments, employees, notifications } from '@/lib/db/schema';
import { decryptCredential, encryptCredential } from '@/lib/security/credential-crypto';
import { reencryptDatabaseCredentials } from '../../scripts/rotate-credential-encryption';

describe('R-01, R-07 & R-08 PostgreSQL 16 integration verification', () => {
  const tag = `sec${Date.now()}`;
  let deptId = '';
  let adminId = '';
  let staffId = '';
  const createdSessionIds: string[] = [];
  const testOauthEmail = `${tag}-drive@turing-drive.com`;

  beforeAll(async () => {
    const db = getDb();
    const [dept] = await db
      .select({ id: departments.id })
      .from(departments)
      .where(eq(departments.active, true))
      .limit(1);
    deptId = dept!.id;

    const [adm] = await db
      .insert(employees)
      .values({
        employeeCode: `${tag}-A`,
        name: '資安測試管理員',
        departmentId: deptId,
        googleEmail: `${tag}-admin@turing-drive.com`,
        role: 'admin',
        accessEnabled: true,
      })
      .returning({ id: employees.id });
    adminId = adm!.id;

    const [stf] = await db
      .insert(employees)
      .values({
        employeeCode: `${tag}-S`,
        name: '資安測試一般員工',
        departmentId: deptId,
        googleEmail: `${tag}-staff@turing-drive.com`,
        role: 'staff',
        accessEnabled: true,
      })
      .returning({ id: employees.id });
    staffId = stf!.id;
  });

  afterAll(async () => {
    const db = getDb();
    await db.execute(sql`DELETE FROM employee_oauth_tokens WHERE email = ${testOauthEmail}`);
    for (const sid of createdSessionIds) {
      await db.delete(appSessions).where(eq(appSessions.id, sid));
    }
    await db.execute(
      sql`DELETE FROM notifications WHERE recipient_employee_id IN (${adminId}, ${staffId}) OR form_id = ${staffId}::uuid`,
    );
    await db.execute(
      sql`DELETE FROM employee_access_roles WHERE employee_id IN (${adminId}::uuid, ${staffId}::uuid)`,
    );
    await db.execute(
      sql`DELETE FROM audit_events WHERE false`,
    ).catch(() => {});
  });

  it('R-01: enforces 30-day absolute lifetime cap from created_at, 7-day idle timeout, and clamps sliding renewal in PostgreSQL', async () => {
    const db = getDb();
    const idle7dMs = 168 * 3600_000;
    const max30dMs = 720 * 3600_000;

    // 1) Active session created 28 days ago: sliding 7-day renewal must clamp expires_at to created_at + 30d (Day +2), not Day +7
    const s1 = await createSession(db, { employeeId: staffId, identityId: null, ttlMs: idle7dMs });
    createdSessionIds.push(s1.sessionId);
    await db.execute(sql`
      UPDATE app_sessions
      SET created_at = now() - interval '28 days',
          expires_at = now() + interval '1 day'
      WHERE id = ${s1.sessionId}::uuid
    `);
    await extendSessionExpiry(s1.sessionId, idle7dMs, max30dMs);
    const [clampedRow] = await db.execute<{ diff_hours: number }>(sql`
      SELECT EXTRACT(EPOCH FROM (expires_at - created_at)) / 3600.0 AS diff_hours
      FROM app_sessions
      WHERE id = ${s1.sessionId}::uuid
    `);
    expect(Math.round(Number(clampedRow!.diff_hours))).toBe(720);

    // 2) Session past 30-day absolute lifetime cap is rejected even if expires_at is still in the future
    await db.execute(sql`
      UPDATE app_sessions
      SET created_at = now() - interval '31 days',
          expires_at = now() + interval '5 days'
      WHERE id = ${s1.sessionId}::uuid
    `);
    expect(await resolveSession(s1.token)).toBeNull();

    // 3) Session past 7-day idle timeout is rejected even when created_at is within 30 days
    const s2 = await createSession(db, { employeeId: staffId, identityId: null, ttlMs: idle7dMs });
    createdSessionIds.push(s2.sessionId);
    await db.execute(sql`
      UPDATE app_sessions
      SET created_at = now() - interval '10 days',
          expires_at = now() - interval '1 minute'
      WHERE id = ${s2.sessionId}::uuid
    `);
    expect(await resolveSession(s2.token)).toBeNull();
  });

  it('R-07: changing an employee role via setEmployeeRoles dispatches a security_alert notification to active admins', async () => {
    const db = getDb();
    const res = await setEmployeeRoles(
      {
        id: adminId,
        role: 'admin',
        roles: ['admin'],
        permissions: ['accounts.manage'],
        authenticatedAt: new Date(),
      },
      {
        employeeId: staffId,
        roles: ['finance'],
      },
    );
    expect(res).toEqual({ ok: true });

    const alerts = await db
      .select({
        caseNumber: notifications.caseNumber,
        message: notifications.message,
      })
      .from(notifications)
      .where(eq(notifications.recipientEmployeeId, adminId));
    expect(alerts.some((a) => a.caseNumber.startsWith('SEC-ROLE-'))).toBe(true);
  });

  it('R-08: rotates CREDENTIAL_ENCRYPTION_KEY and re-encrypts employee_oauth_tokens without data loss', async () => {
    const db = getDb();
    const keyV1 = `v1-master-encryption-key-${randomUUID()}-32chars`;
    const keyV2 = `v2-master-encryption-key-${randomUUID()}-32chars`;
    const aad = `employee_oauth_tokens:${testOauthEmail}`;

    const encRefreshV1 = encryptCredential('1//0g-drill-refresh-token', {
      purpose: 'oauth-token',
      aad,
      env: { NODE_ENV: 'production', CREDENTIAL_ENCRYPTION_KEY: keyV1 },
    });

    await db.execute(sql`
      INSERT INTO employee_oauth_tokens (email, employee_id, encrypted_access_token, encrypted_refresh_token, updated_at)
      VALUES (${testOauthEmail}, ${staffId}::uuid, NULL, ${encRefreshV1}, now())
    `);

    const rotated = await reencryptDatabaseCredentials({
      NODE_ENV: 'production',
      CREDENTIAL_ENCRYPTION_KEY: keyV2,
      CREDENTIAL_ENCRYPTION_KEY_PREVIOUS: keyV1,
    });
    expect(rotated.oauthRows).toBeGreaterThanOrEqual(1);

    const [row] = await db.execute<{ encrypted_refresh_token: string }>(sql`
      SELECT encrypted_refresh_token FROM employee_oauth_tokens WHERE email = ${testOauthEmail}
    `);
    // Old key alone can no longer decrypt; new key alone decrypts cleanly
    expect(
      decryptCredential(row!.encrypted_refresh_token, {
        purpose: 'oauth-token',
        aad,
        env: { NODE_ENV: 'production', CREDENTIAL_ENCRYPTION_KEY: keyV1 },
      }),
    ).toBeNull();
    expect(
      decryptCredential(row!.encrypted_refresh_token, {
        purpose: 'oauth-token',
        aad,
        env: { NODE_ENV: 'production', CREDENTIAL_ENCRYPTION_KEY: keyV2 },
      }),
    ).toBe('1//0g-drill-refresh-token');
  });
});
