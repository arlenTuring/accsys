import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { recordAudit } from '@/lib/audit/record';
import { AuthConfigError, getAuthConfig, sessionCookieNames } from '@/lib/auth/config';
import {
  clientIp,
  isSameOriginRequest,
  newRequestId,
  noStore,
  redirectTo,
  setSessionCookie,
} from '@/lib/auth/http';
import {
  isQaTestLoginEnabled,
  isQaTestLoginIpAllowed,
  resolveQaRateLimitAccountKey,
  sanitizeAttemptedQaAccount,
  verifyQaTestCredentials,
} from '@/lib/auth/qa-test-login';
import { DEFAULT_AFTER_LOGIN, safeReturnTo } from '@/lib/auth/redirect';
import { createSession, revokeSessionToken } from '@/lib/auth/sessions';
import { getDb } from '@/lib/db';
import { employeeAccessRoles, employees, notifications } from '@/lib/db/schema';
import { hitRateLimit, peekRateLimit, RATE_LIMITS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

function qaErrorRedirect(appOrigin: string, code: string, returnTo: string | null): NextResponse {
  const url = new URL('/login', appOrigin);
  url.searchParams.set('error', code);
  url.searchParams.set('qa', '1');
  if (returnTo && returnTo !== DEFAULT_AFTER_LOGIN) {
    url.searchParams.set('returnTo', returnTo);
  }
  return NextResponse.redirect(url, 303);
}

/**
 * POST /auth/qa-login — Password-authenticated QA test account login for
 * final-stage approval roles (General Manager / CEO & Chairman).
 * Returns 404 unless QA_TEST_LOGIN_ENABLED=true and passwords are configured.
 */
export async function POST(request: NextRequest) {
  if (!isQaTestLoginEnabled()) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  let cfg;
  try {
    cfg = getAuthConfig();
  } catch (err) {
    console.error('[auth] qa-login unavailable:', err instanceof AuthConfigError ? err.message : err);
    return NextResponse.redirect(new URL('/login?error=auth_unavailable', request.nextUrl.origin), 303);
  }

  if (!isSameOriginRequest(request, cfg.appOrigin)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const requestId = newRequestId();
  const ip = clientIp(request, cfg);

  // SEC-07: Enforce source IP allowlist whenever QA_TEST_LOGIN_ALLOWED_IPS is configured (mandatory in production break-glass)
  if (!isQaTestLoginIpAllowed(ip)) {
    try {
      await getDb().transaction(async (tx) => {
        await recordAudit(tx, {
          actorEmployeeId: null,
          action: 'auth.qa_test_login_failed',
          entityType: 'session',
          entityId: null,
          requestId,
          details: {
            ip,
            reason: 'ip_not_allowlisted',
          },
        });
      });
    } catch {
      /* never mask 403 if DB audit write fails */
    }
    return NextResponse.json({ error: 'forbidden_ip' }, { status: 403 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return noStore(qaErrorRedirect(cfg.appOrigin, 'invalid_test_credentials', null));
  }

  const rawUsername = String(formData.get('username') ?? '');
  const sanitizedAccount = sanitizeAttemptedQaAccount(rawUsername);
  const accountRateKey = resolveQaRateLimitAccountKey(rawUsername);
  const rawPassword = String(formData.get('password') ?? '');
  const rawReturnTo = formData.get('returnTo');
  const returnTo = safeReturnTo(typeof rawReturnTo === 'string' ? rawReturnTo : null, cfg.appOrigin);

  // SEC-07: Enforce BOTH per-IP rate limit (without letting a missing IP header create a
  // 15-request global DoS bucket) AND per-target-account failed-attempt lockout (5 failed attempts / 15m
  // across all aliases & IPs). Successful password logins do not increment the failed-attempt bucket
  // so legitimate QA testers switching roles repeatedly are never falsely locked out.
  const ipLimit =
    ip !== 'unknown'
      ? await hitRateLimit(`qa-login:ip:${ip}`, RATE_LIMITS.qaLoginPerIp)
      : await hitRateLimit('qa-login:ip-unknown-fallback', RATE_LIMITS.qaLoginUnknownIpFallback);
  const accountLimit = ipLimit.allowed
    ? await peekRateLimit(`qa-login:acct:${accountRateKey}`, RATE_LIMITS.qaLoginPerAccount)
    : { allowed: true, hits: 0 };

  if (!ipLimit.allowed || !accountLimit.allowed) {
    try {
      await getDb().transaction(async (tx) => {
        await recordAudit(tx, {
          actorEmployeeId: null,
          action: 'auth.qa_test_login_failed',
          entityType: 'session',
          entityId: null,
          requestId,
          details: {
            attemptedAccount: sanitizedAccount,
            ip,
            reason: 'rate_limited',
            rateLimitScope: !ipLimit.allowed ? 'ip' : 'account',
          },
        });
      });
    } catch {
      /* never mask rate-limit redirect if DB audit write fails */
    }
    return noStore(qaErrorRedirect(cfg.appOrigin, 'rate_limited', returnTo));
  }

  const matchedPersona = verifyQaTestCredentials(rawUsername, rawPassword);
  if (!matchedPersona) {
    const failedHit = await hitRateLimit(
      `qa-login:acct:${accountRateKey}`,
      RATE_LIMITS.qaLoginPerAccount,
    );
    const failureCode = failedHit.allowed ? 'invalid_test_credentials' : 'rate_limited';
    await getDb().transaction(async (tx) => {
      await recordAudit(tx, {
        actorEmployeeId: null,
        action: 'auth.qa_test_login_failed',
        entityType: 'session',
        entityId: null,
        requestId,
        details: {
          attemptedAccount: sanitizedAccount,
          ip,
          reason: failureCode,
          ...(!failedHit.allowed ? { rateLimitScope: 'account' } : {}),
        },
      });
    });
    return noStore(qaErrorRedirect(cfg.appOrigin, failureCode, returnTo));
  }

  const previousToken = sessionCookieNames()
    .map((name) => request.cookies.get(name)?.value)
    .find(Boolean);

  const outcome = await getDb().transaction(async (tx) => {
    const candidates = await tx
      .select({
        id: employees.id,
        employeeCode: employees.employeeCode,
        accessEnabled: employees.accessEnabled,
      })
      .from(employees)
      .where(
        matchedPersona.id === 'gm'
          ? or(eq(employees.employeeCode, matchedPersona.employeeCode), eq(employees.isGeneralManager, true))
          : or(eq(employees.employeeCode, matchedPersona.employeeCode), eq(employees.isChairman, true)),
      )
      .orderBy(asc(employees.employeeCode));

    const employee =
      candidates.find((c) => c.employeeCode === matchedPersona.employeeCode) ?? candidates[0];

    if (!employee) {
      await recordAudit(tx, {
        actorEmployeeId: null,
        action: 'auth.qa_test_login_failed',
        entityType: 'session',
        entityId: null,
        requestId,
        details: {
          attemptedAccount: sanitizedAccount,
          qaRole: matchedPersona.id,
          reason: 'not_registered',
        },
      });
      return { kind: 'not_registered' as const };
    }
    if (!employee.accessEnabled) {
      await recordAudit(tx, {
        actorEmployeeId: employee.id,
        action: 'auth.qa_test_login_failed',
        entityType: 'session',
        entityId: null,
        requestId,
        details: {
          attemptedAccount: sanitizedAccount,
          qaRole: matchedPersona.id,
          employeeCode: employee.employeeCode,
          reason: 'access_disabled',
        },
      });
      return { kind: 'access_disabled' as const };
    }

    if (previousToken) {
      await revokeSessionToken(tx, previousToken, 'replaced_by_login');
    }

    const session = await createSession(tx, {
      employeeId: employee.id,
      identityId: null,
      ttlMs: cfg.sessionTtlMs,
    });

    await recordAudit(tx, {
      actorEmployeeId: employee.id,
      action: 'auth.qa_test_login',
      entityType: 'session',
      entityId: session.sessionId,
      requestId,
      details: {
        qaRole: matchedPersona.id,
        employeeCode: employee.employeeCode,
        ip,
      },
    });

    // SEC-07: Immediately notify all active system administrators whenever a high-privilege QA persona signs in
    const adminRoleRows = await tx
      .select({ employeeId: employeeAccessRoles.employeeId })
      .from(employeeAccessRoles)
      .where(eq(employeeAccessRoles.roleCode, 'admin'));
    const extraAdminIds = adminRoleRows.map((r) => r.employeeId);
    const activeAdmins = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(
        and(
          eq(employees.accessEnabled, true),
          extraAdminIds.length > 0
            ? or(eq(employees.role, 'admin'), inArray(employees.id, extraAdminIds))
            : eq(employees.role, 'admin')
        )
      );
    if (activeAdmins.length > 0) {
      const alertMsg = `【高權限 QA 測試帳號登入警示】角色「${matchedPersona.title}（${employee.employeeCode}）」已透過 QA 測試密碼通道登入（來源 IP：${ip}）。請於稽核日誌確認是否為授權測試。`;
      await tx
        .insert(notifications)
        .values(
          activeAdmins.map((admin) => ({
            recipientEmployeeId: admin.id,
            type: 'request_approved' as const,
            formType: 'security_alert',
            formId: session.sessionId,
            caseNumber: `SEC-QA-${session.sessionId.slice(0, 8)}`,
            message: alertMsg,
            eventKey: `security_alert:qa_login:${session.sessionId}:${admin.id}`,
          }))
        )
        .onConflictDoNothing();
    }

    return { kind: 'signed_in' as const, token: session.token };
  });

  if (outcome.kind !== 'signed_in') {
    return noStore(qaErrorRedirect(cfg.appOrigin, outcome.kind, returnTo));
  }

  const destination = returnTo && returnTo !== DEFAULT_AFTER_LOGIN ? returnTo : '/approvals';
  const res = redirectTo(cfg, destination);
  setSessionCookie(res, cfg, outcome.token);
  return noStore(res);
}
