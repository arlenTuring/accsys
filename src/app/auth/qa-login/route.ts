import { asc, eq, or } from 'drizzle-orm';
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
  sanitizeAttemptedQaAccount,
  verifyQaTestCredentials,
} from '@/lib/auth/qa-test-login';
import { DEFAULT_AFTER_LOGIN, safeReturnTo } from '@/lib/auth/redirect';
import { createSession, revokeSessionToken } from '@/lib/auth/sessions';
import { getDb } from '@/lib/db';
import { employees } from '@/lib/db/schema';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';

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

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return noStore(qaErrorRedirect(cfg.appOrigin, 'invalid_test_credentials', null));
  }

  const rawUsername = String(formData.get('username') ?? '');
  const sanitizedAccount = sanitizeAttemptedQaAccount(rawUsername);
  const rawPassword = String(formData.get('password') ?? '');
  const rawReturnTo = formData.get('returnTo');
  const returnTo = safeReturnTo(typeof rawReturnTo === 'string' ? rawReturnTo : null, cfg.appOrigin);

  const limit = await hitRateLimit(`qa-login:${ip}`, RATE_LIMITS.qaLoginPerIp);
  if (!limit.allowed) {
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
            reason: 'rate_limited',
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
    await getDb().transaction(async (tx) => {
      await recordAudit(tx, {
        actorEmployeeId: null,
        action: 'auth.qa_test_login_failed',
        entityType: 'session',
        entityId: null,
        requestId,
        details: {
          attemptedAccount: sanitizedAccount,
          reason: 'invalid_test_credentials',
        },
      });
    });
    return noStore(qaErrorRedirect(cfg.appOrigin, 'invalid_test_credentials', returnTo));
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
      },
    });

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
