import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateProdSecurityConfig } from '../../../scripts/verify-prod-security-config';
import { encryptLocalGmailSecrets } from '../../../scripts/rotate-credential-encryption';
import { isQaTestLoginEnabled, isQaTestLoginIpAllowed } from '@/lib/auth/qa-test-login';
import { RECENT_ADMIN_AUTH_MS } from '@/lib/auth/reauth';
import { evaluateSessionLifetimes, type SessionEmployee } from '@/lib/auth/sessions';
import { createCadShareToken, verifyCadShareToken } from '@/lib/cad-viewer/share-token';
import { createEmailApprovalToken, verifyEmailApprovalToken } from '@/lib/email/approval-token';
import { loadSingleMailboxGmailOAuth } from '@/lib/email/config';
import { notifyActiveAdminsOfSecurityEvent } from '@/lib/security/admin-alerts';
import { decryptCredential, encryptCredential, isEncryptedCredential } from '@/lib/security/credential-crypto';

const REPO_ROOT = process.cwd();
const readRepo = (rel: string) => readFileSync(path.join(REPO_ROOT, rel), 'utf8');

function makeAdminEmployee(loginMinutesAgo: number): SessionEmployee {
  return {
    id: '00000000-0000-4000-8000-000000000065',
    employeeCode: '0065',
    name: '吳旭東',
    email: 'ivan_wu@turing-drive.com',
    title: '協理',
    departmentId: '10000000-0000-4000-8000-000000000001',
    departmentCode: 'AD',
    departmentName: '管理部',
    role: 'admin',
    roles: ['admin'],
    permissions: ['audit.read', 'master_data.manage', 'accounts.manage', 'org.access_roles'],
    roleClosures: [],
    isGeneralManager: false,
    isChairman: false,
    sessionId: '99999999-9999-4999-8999-999999999999',
    authenticatedAt: new Date(Date.now() - loginMinutesAgo * 60_000),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('ACCSYS Security Remediation Review Verification (R-01 ~ R-10)', () => {
  describe('R-01: Session 30-day absolute lifetime cap, 7-day idle timeout & 15-min admin step-up reauth', () => {
    const IDLE_7D_MS = 168 * 3600_000;
    const MAX_30D_MS = 720 * 3600_000;
    const t0 = Date.parse('2026-12-01T00:00:00.000Z');

    it('expires immediately once absolute 30-day lifetime from created_at is exceeded, even if expires_at is later', () => {
      const evalAt30dPlus1s = evaluateSessionLifetimes({
        createdAt: new Date(t0),
        expiresAt: new Date(t0 + 35 * 24 * 3600_000),
        idleTtlMs: IDLE_7D_MS,
        maxLifetimeMs: MAX_30D_MS,
        now: t0 + MAX_30D_MS + 1_000,
      });
      expect(evalAt30dPlus1s.valid).toBe(false);
      expect(evalAt30dPlus1s.reason).toBe('absolute_lifetime_exceeded');
    });

    it('expires after 7 days of inactivity (idle timeout) and clamps Day-28 renewal strictly to Day-30 ceiling', () => {
      const idleExpired = evaluateSessionLifetimes({
        createdAt: new Date(t0),
        expiresAt: new Date(t0 + IDLE_7D_MS),
        idleTtlMs: IDLE_7D_MS,
        maxLifetimeMs: MAX_30D_MS,
        now: t0 + IDLE_7D_MS + 1_000,
      });
      expect(idleExpired.valid).toBe(false);
      expect(idleExpired.reason).toBe('idle_timeout');

      // Active user on Day 28: sliding 7-day window would reach Day 35, must clamp to Day 30
      const day28 = t0 + 28 * 24 * 3600_000;
      const clamped = evaluateSessionLifetimes({
        createdAt: new Date(t0),
        expiresAt: new Date(day28 + 24 * 3600_000),
        idleTtlMs: IDLE_7D_MS,
        maxLifetimeMs: MAX_30D_MS,
        now: day28,
      });
      expect(clamped.valid).toBe(true);
      expect(clamped.shouldSlide).toBe(true);
      expect(clamped.nextCappedExpiresAtMs).toBe(t0 + MAX_30D_MS);
    });

    it('requires 15-minute re-authentication (and returns Google re-login URL) when an admin logged in >15m ago modifies feature flags, email settings, company seals, or exports system logs', async () => {
      expect(RECENT_ADMIN_AUTH_MS).toBe(15 * 60_000);
      const empMod = await import('@/lib/auth/current-employee');
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeAdminEmployee(20));

      // 1) Feature flags
      const { toggleSystemFeatureFlag } = await import('@/lib/feature-flags/actions');
      const flagRes = await toggleSystemFeatureFlag({ key: 'project_assistant', enabled: false });
      expect(flagRes.ok).toBe(false);
      if (!flagRes.ok) {
        expect(flagRes.code).toBe('reauth_required');
        expect(flagRes.reauthUrl).toContain('/auth/google?returnTo=%2Fadmin%2Ffeature-flags');
      }

      // 2) Email settings
      const { updateEmailConnectionSettingsAction } = await import('@/app/admin/email-settings/actions');
      const emailRes = await updateEmailConnectionSettingsAction({
        enabled: true,
        delegatedUser: 'turing-drive_mis@turing-drive.com',
        displayFromEmail: 'no-reply@turing-drive.com',
        displayFromName: 'ACCSYS',
        testModeOnly: true,
        allowedTestRecipients: ['test-recipient@turing-drive.com'],
      });
      expect(emailRes.ok).toBe(false);
      if (!emailRes.ok) {
        expect(emailRes.code).toBe('reauth_required');
        expect(emailRes.reauthUrl).toContain('/auth/google?returnTo=%2Fadmin%2Femail-settings');
      }

      // 3) Company seals
      const { deleteCompanySeal } = await import('@/lib/signatures/service');
      const sealRes = await deleteCompanySeal('11111111-1111-4111-8111-111111111111');
      expect(sealRes.ok).toBe(false);
      if (!sealRes.ok) {
        expect(sealRes.code).toBe('reauth_required');
        expect(sealRes.reauthUrl).toContain('/auth/google?returnTo=%2Fadmin%2Fcompany');
      }

      // 4) System audit logs CSV export redirects browser directly to Google re-login
      const { GET: exportLogs } = await import('@/app/api/admin/system-logs/export/route');
      const browserRes = await exportLogs(
        new NextRequest('https://accsys.turing-drive.org/api/admin/system-logs/export'),
      );
      expect(browserRes.status).toBe(303);
      expect(browserRes.headers.get('location')).toContain('/auth/google?returnTo=%2Fadmin%2Fsystem-logs');
    });
  });

  describe('R-02: QA production login rejects wildcard `*` and auto-disables on QA_TEST_LOGIN_EXPIRES_AT', () => {
    const baseProdQa = {
      NODE_ENV: 'production',
      QA_TEST_LOGIN_ENABLED: 'true',
      QA_TEST_LOGIN_ALLOW_IN_PRODUCTION: 'I_ACCEPT_PROD_QA_RISK',
      QA_GM_PASSWORD: 'StrongUatPassword#2026',
    };

    it('rejects `*` in production and returns false once QA_TEST_LOGIN_EXPIRES_AT has passed', () => {
      const now = Date.parse('2026-12-16T12:00:00Z');
      expect(
        isQaTestLoginEnabled(
          {
            ...baseProdQa,
            QA_TEST_LOGIN_ALLOWED_IPS: '*',
            QA_TEST_LOGIN_EXPIRES_AT: '2026-12-20T00:00:00Z',
          },
          now,
        ),
      ).toBe(false);

      expect(
        isQaTestLoginEnabled(
          {
            ...baseProdQa,
            QA_TEST_LOGIN_ALLOWED_IPS: '203.0.113.10',
            QA_TEST_LOGIN_EXPIRES_AT: '2026-12-16T11:59:59Z',
          },
          now,
        ),
      ).toBe(false);

      const validUat = {
        ...baseProdQa,
        QA_TEST_LOGIN_ALLOWED_IPS: '203.0.113.10, 10.88.0.0/16',
        QA_TEST_LOGIN_EXPIRES_AT: '2026-12-20T00:00:00Z',
      };
      expect(isQaTestLoginEnabled(validUat, now)).toBe(true);
      expect(isQaTestLoginIpAllowed('10.88.12.34', validUat)).toBe(true);
      expect(isQaTestLoginIpAllowed('198.51.100.1', validUat)).toBe(false);
    });
  });

  describe('R-03: verify-prod-security-config.ts enforces R-02, R-04, R-05 and is wired into deploy scripts', () => {
    const validProdEnv = {
      NODE_ENV: 'production',
      NEXT_PUBLIC_DEV_LOGIN: 'false',
      QA_TEST_LOGIN_ENABLED: 'false',
      ATTACHMENT_SCAN: 'clamav',
      TRUSTED_CLIENT_IP_HEADER: 'x-real-ip',
      ENABLE_HSTS: 'true',
      BACKUP_REQUIRE_ENCRYPTION: 'true',
      BACKUP_AGE_RECIPIENT: 'age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p',
      BACKUP_OFFSITE_TARGET: 'gs://accsys-prod-offsite-backups',
      SESSION_SECRET: 's'.repeat(40),
      CREDENTIAL_ENCRYPTION_KEY: 'c'.repeat(40),
      EMAIL_APPROVAL_SECRET: 'e'.repeat(40),
      CAD_SHARE_SECRET: 'd'.repeat(40),
    };

    it('passes on a hardened production env and fails when QA login is enabled or CREDENTIAL_ENCRYPTION_KEY / backup encryption is missing', () => {
      const emptyTmp = mkdtempSync(path.join(tmpdir(), 'accsys-r03-'));
      try {
        expect(evaluateProdSecurityConfig(validProdEnv, { rootDir: emptyTmp })).toEqual([]);

        const qaIssues = evaluateProdSecurityConfig(
          { ...validProdEnv, QA_TEST_LOGIN_ENABLED: 'true' },
          { rootDir: emptyTmp },
        );
        expect(qaIssues.some((i) => i.code === 'SEC-07_QA_LOGIN_ENABLED' && i.severity === 'error')).toBe(true);

        const wildcardQaIssues = evaluateProdSecurityConfig(
          {
            ...validProdEnv,
            QA_TEST_LOGIN_ENABLED: 'true',
            QA_TEST_LOGIN_ALLOW_IN_PRODUCTION: 'I_ACCEPT_PROD_QA_RISK',
            QA_TEST_LOGIN_ALLOWED_IPS: '*',
            QA_TEST_LOGIN_EXPIRES_AT: '2027-01-01T00:00:00Z',
          },
          { rootDir: emptyTmp, now: Date.parse('2026-12-16T00:00:00Z') },
        );
        expect(wildcardQaIssues.some((i) => i.code === 'R-02_QA_WILDCARD_OR_EMPTY_IPS')).toBe(true);

        const missingEncIssues = evaluateProdSecurityConfig(
          { ...validProdEnv, CREDENTIAL_ENCRYPTION_KEY: '' },
          { rootDir: emptyTmp },
        );
        expect(missingEncIssues.some((i) => i.code === 'SEC-02_ENCRYPTION_KEY_MISSING')).toBe(true);

        const missingBackupIssues = evaluateProdSecurityConfig(
          { ...validProdEnv, BACKUP_REQUIRE_ENCRYPTION: 'false', BACKUP_AGE_RECIPIENT: '' },
          { rootDir: emptyTmp },
        );
        expect(missingBackupIssues.some((i) => i.code === 'R-05_BACKUP_ENCRYPTION_REQUIRED')).toBe(true);
        expect(missingBackupIssues.some((i) => i.code === 'R-05_BACKUP_KEY_MISSING')).toBe(true);
      } finally {
        rmSync(emptyTmp, { recursive: true, force: true });
      }

      expect(readRepo('start.sh')).toContain('scripts/verify-prod-security-config.ts');
      expect(readRepo('sync.sh')).toContain('scripts/verify-prod-security-config.ts');
      expect(readRepo('.github/workflows/ci.yml')).toContain('scripts/verify-prod-security-config.ts');
    });
  });

  describe('R-04: Production refuses SESSION_SECRET fallback and enforces >=32-char independent secrets with *_PREVIOUS rotation', () => {
    it('rejects SESSION_SECRET-only production env and <32-char keys across credential-crypto, email-approval, and cad-share', () => {
      const sessionOnlyProd = {
        NODE_ENV: 'production',
        SESSION_SECRET: 'x'.repeat(48),
      };

      expect(() =>
        encryptCredential('secret-payload', { purpose: 'oauth-token', env: sessionOnlyProd }),
      ).toThrow();
      expect(
        decryptCredential('enc:v1:AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.AAAA', {
          purpose: 'oauth-token',
          env: sessionOnlyProd,
        }),
      ).toBeNull();

      expect(() =>
        createEmailApprovalToken({
          formType: 'custom',
          formId: '22222222-2222-4222-8222-222222222222',
          stepOrder: 1,
          version: 1,
          approverEmployeeId: '33333333-3333-4333-8333-333333333333',
          env: sessionOnlyProd,
        }),
      ).toThrow();

      expect(() =>
        createCadShareToken({
          source: { kind: 'sample' },
          createdByEmployeeId: '11111111-1111-4111-8111-111111111111',
          env: sessionOnlyProd,
        }),
      ).toThrow();

      // 24-char secrets (< 32 minimum) must also be rejected
      const shortSecretsProd = {
        NODE_ENV: 'production',
        CREDENTIAL_ENCRYPTION_KEY: 'a'.repeat(24),
        EMAIL_APPROVAL_SECRET: 'b'.repeat(24),
        CAD_SHARE_SECRET: 'c'.repeat(24),
      };
      expect(() =>
        encryptCredential('secret', { purpose: 'oauth-token', env: shortSecretsProd }),
      ).toThrow();
      expect(() =>
        createEmailApprovalToken({
          formType: 'custom',
          formId: '22222222-2222-4222-8222-222222222222',
          stepOrder: 1,
          version: 1,
          approverEmployeeId: '33333333-3333-4333-8333-333333333333',
          env: shortSecretsProd,
        }),
      ).toThrow();
      expect(() =>
        createCadShareToken({
          source: { kind: 'sample' },
          createdByEmployeeId: '11111111-1111-4111-8111-111111111111',
          env: shortSecretsProd,
        }),
      ).toThrow();

      // Smooth *_PREVIOUS key rotation
      const oldCad = 'old-cad-secret-with-at-least-32-characters!!';
      const newCad = 'new-cad-secret-with-at-least-32-characters!!';
      const { token } = createCadShareToken({
        source: { kind: 'sample' },
        createdByEmployeeId: '11111111-1111-4111-8111-111111111111',
        env: { NODE_ENV: 'production', CAD_SHARE_SECRET: oldCad },
      });
      expect(
        verifyCadShareToken(token, {
          env: {
            NODE_ENV: 'production',
            CAD_SHARE_SECRET: newCad,
            CAD_SHARE_SECRET_PREVIOUS: oldCad,
          },
        }).ok,
      ).toBe(true);

      const oldEmail = 'old-email-secret-with-at-least-32-characters!!';
      const newEmail = 'new-email-secret-with-at-least-32-characters!!';
      const emailTok = createEmailApprovalToken({
        formType: 'custom',
        formId: '22222222-2222-4222-8222-222222222222',
        stepOrder: 1,
        version: 1,
        approverEmployeeId: '33333333-3333-4333-8333-333333333333',
        env: { NODE_ENV: 'production', EMAIL_APPROVAL_SECRET: oldEmail },
      });
      expect(
        verifyEmailApprovalToken(emailTok, Date.now(), {
          NODE_ENV: 'production',
          EMAIL_APPROVAL_SECRET: newEmail,
          EMAIL_APPROVAL_SECRET_PREVIOUS: oldEmail,
        }).ok,
      ).toBe(true);
    });
  });

  describe('R-05 & R-06: Encrypted .age backup config & Gmail single-mailbox OAuth / encrypted SA migration', () => {
    it('configures mandatory age encryption + offsite replication in compose.prod.yml and restore-drill.sh', () => {
      const composeProd = readRepo('deploy/compose.prod.yml');
      expect(composeProd).toContain('BACKUP_REQUIRE_ENCRYPTION');
      expect(composeProd).toContain('BACKUP_AGE_RECIPIENT');
      expect(composeProd).toContain('BACKUP_OFFSITE_TARGET');
      expect(readRepo('deploy/backup/restore-drill.sh')).toContain('accsys.dump.age');
    });

    it('migrates plaintext gmail-service-account.json into 0600 AES-256-GCM .enc and supports single-mailbox OAuth', () => {
      const tmp = mkdtempSync(path.join(tmpdir(), 'accsys-r06-'));
      try {
        const secretsDir = path.join(tmp, 'deploy/secrets');
        mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
        const sampleSa = JSON.stringify({
          type: 'service_account',
          project_id: 'demo-proj',
          private_key_id: 'kid-1',
          private_key: '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n',
          client_email: 'mailer@demo-proj.iam.gserviceaccount.com',
          client_id: '12345',
        });
        const plainPath = path.join(secretsDir, 'gmail-service-account.json');
        writeFileSync(plainPath, sampleSa, { mode: 0o600 });
        chmodSync(plainPath, 0o600);

        const env = {
          NODE_ENV: 'production',
          CREDENTIAL_ENCRYPTION_KEY: 'k'.repeat(48),
        };
        const migrated = encryptLocalGmailSecrets(tmp, env);
        expect(migrated.migratedSaFile).toBe(true);
        expect(existsSync(plainPath)).toBe(false);

        const encPath = path.join(secretsDir, 'gmail-service-account.enc');
        expect(existsSync(encPath)).toBe(true);
        expect(statSync(encPath).mode & 0o777).toBe(0o600);
        const stored = readFileSync(encPath, 'utf8').trim();
        expect(isEncryptedCredential(stored)).toBe(true);
        expect(
          decryptCredential(stored, {
            purpose: 'gmail-service-account',
            aad: 'system_email_settings:default',
            env,
          }),
        ).toBe(sampleSa);

        const oauth = loadSingleMailboxGmailOAuth({
          GMAIL_SENDER_OAUTH_CLIENT_ID: 'cid.apps.googleusercontent.com',
          GMAIL_SENDER_OAUTH_CLIENT_SECRET: 'csec',
          GMAIL_SENDER_OAUTH_REFRESH_TOKEN: '1//single-mailbox-refresh',
          GMAIL_DELEGATED_USER: 'turing-drive_mis@turing-drive.com',
        });
        expect(oauth?.senderEmail).toBe('turing-drive_mis@turing-drive.com');
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });
  });

  describe('R-07: Admin security alert notifications for all 4 high-risk event categories', () => {
    function createMockAlertDb() {
      const insertedBatches: Array<Array<Record<string, unknown>>> = [];
      let selectCall = 0;
      const executor = {
        select: () => ({
          from: () => ({
            where: async () => {
              selectCall += 1;
              if (selectCall % 2 === 1) {
                return [{ employeeId: '00000000-0000-4000-8000-000000000099' }];
              }
              return [
                { id: '00000000-0000-4000-8000-000000000065' },
                { id: '00000000-0000-4000-8000-000000000099' },
              ];
            },
          }),
        }),
        insert: () => ({
          values: (rows: Array<Record<string, unknown>>) => {
            insertedBatches.push(rows);
            return {
              onConflictDoNothing: async () => {},
            };
          },
        }),
      };
      return { executor, insertedBatches };
    }

    it('1) notifies all active admins on role / permission changes (SEC-ROLE)', async () => {
      const { executor, insertedBatches } = createMockAlertDb();
      const res = await notifyActiveAdminsOfSecurityEvent(executor as never, {
        category: 'role_change',
        entityId: '11111111-1111-4111-8111-111111111111',
        message: '【員工權限角色異動警示】角色已變更為 [finance, seal_custodian]',
      });
      expect(res.notifiedCount).toBe(2);
      expect(insertedBatches[0]).toHaveLength(2);
      expect(insertedBatches[0]?.[0]?.caseNumber).toMatch(/^SEC-ROLE-/);
      expect(insertedBatches[0]?.[0]?.formType).toBe('security_alert');
    });

    it('2) notifies all active admins on feature-flag / license changes (SEC-FLAG)', async () => {
      const { executor, insertedBatches } = createMockAlertDb();
      const res = await notifyActiveAdminsOfSecurityEvent(executor as never, {
        category: 'feature_flag_change',
        message: '【系統功能開關變更警示】專案助手已關閉',
      });
      expect(res.notifiedCount).toBe(2);
      expect(insertedBatches[0]?.[0]?.caseNumber).toMatch(/^SEC-FLAG-/);
    });

    it('3) notifies all active admins on email system configuration changes (SEC-MAIL)', async () => {
      const { executor, insertedBatches } = createMockAlertDb();
      const res = await notifyActiveAdminsOfSecurityEvent(executor as never, {
        category: 'email_config_change',
        message: '【系統信箱設定異動警示】委派寄件信箱設定已更新',
      });
      expect(res.notifiedCount).toBe(2);
      expect(insertedBatches[0]?.[0]?.caseNumber).toMatch(/^SEC-MAIL-/);
    });

    it('4) notifies all active admins on bulk property / audit log exports (SEC-EXP)', async () => {
      const { executor, insertedBatches } = createMockAlertDb();
      const res = await notifyActiveAdminsOfSecurityEvent(executor as never, {
        category: 'bulk_export',
        message: '【財產清冊大量匯出警示】全公司財產清冊已匯出（共 312 筆）',
      });
      expect(res.notifiedCount).toBe(2);
      expect(insertedBatches[0]?.[0]?.caseNumber).toMatch(/^SEC-EXP-/);
    });
  });

  describe('R-08 & R-09: Updated incident-response runbook & rate limiting on asset inventory photo upload API', () => {
    it('documents key rotation, employee_oauth_tokens revocation, session mass logout & QA shutdown in incident-response.md', () => {
      const doc = readRepo('docs/operations/incident-response.md');
      expect(doc).toContain('CREDENTIAL_ENCRYPTION_KEY');
      expect(doc).toContain('rotate-credential-encryption.ts --reencrypt-db');
      expect(doc).toContain('EMAIL_APPROVAL_SECRET');
      expect(doc).toContain('CAD_SHARE_SECRET');
      expect(doc).toContain('employee_oauth_tokens');
      expect(doc).toContain('app_sessions');
      expect(doc).toContain('QA_TEST_LOGIN_ENABLED=false');
    });

    it('enforces hitRateLimit on POST /api/assets/inventory-forms/[id]/lines/[lineId]/photos and returns HTTP 429 when exceeded', async () => {
      const featureMod = await import('@/lib/feature-flags/assert-path');
      const empMod = await import('@/lib/auth/current-employee');
      const rlMod = await import('@/lib/rate-limit');

      vi.spyOn(featureMod, 'checkFeatureEnabledForPath').mockResolvedValue({ ok: true });
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeAdminEmployee(1));
      vi.spyOn(rlMod, 'hitRateLimit').mockResolvedValue({ allowed: false, hits: 41 });

      const { POST } = await import(
        '@/app/api/assets/inventory-forms/[id]/lines/[lineId]/photos/route'
      );
      const res = await POST(
        new Request('https://accsys.turing-drive.org/api/assets/inventory-forms/b1/lines/l1/photos', {
          method: 'POST',
        }),
        { params: Promise.resolve({ id: 'b1', lineId: 'l1' }) },
      );
      expect(res.status).toBe(429);
      const body = (await res.json()) as { ok: boolean; code: string };
      expect(body.ok).toBe(false);
      expect(body.code).toBe('rate_limited');
    });
  });
});
