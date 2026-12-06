import { eq } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { recordAudit } from '@/lib/audit/record';
import { getAuthConfig } from '@/lib/auth/config';
import { getDevPersonaEmail } from '@/lib/auth/dev-persona-emails';
import { isDevLoginAllowed, isLoopbackHostHeader } from '@/lib/auth/dev-personas';
import { ensureStageTestAccounts } from '@/lib/auth/ensure-stage-test-accounts';
import { loginErrorRedirect, noStore, redirectTo, setSessionCookie } from '@/lib/auth/http';
import { safeReturnTo } from '@/lib/auth/redirect';
import { createSession } from '@/lib/auth/sessions';
import { getDb } from '@/lib/db';
import { employees } from '@/lib/db/schema';

export const dynamic = 'force-dynamic';

/** Development-only persona login (404 unless `next dev` + NEXT_PUBLIC_DEV_LOGIN=true). */
export async function GET(request: NextRequest) {
  if (!isDevLoginAllowed() || !isLoopbackHostHeader(request.headers.get('host'))) {
    // ISS-005：關閉時仍回 404，但附 hint 引導改用 QA 登入或開啟 NEXT_PUBLIC_DEV_LOGIN
    return NextResponse.json(
      {
        error: 'not_found',
        hint:
          'Dev persona login is disabled or host is not loopback. Set NEXT_PUBLIC_DEV_LOGIN=true for local next dev, or use QA login on /login (POST /auth/qa-login).',
      },
      { status: 404 }
    );
  }
  const cfg = getAuthConfig();
  const email = getDevPersonaEmail(request.nextUrl.searchParams.get('as')) ?? process.env.DEV_LOGIN_EMAIL?.trim();
  if (!email) return loginErrorRedirect(cfg, 'auth_failed');

  // 第 39 條：確保 10 大關卡測試帳號皆已自動建置於資料庫
  await ensureStageTestAccounts();

  const token = await getDb().transaction(async (tx) => {
    const [employee] = await tx
      .select({ id: employees.id, accessEnabled: employees.accessEnabled })
      .from(employees)
      .where(eq(employees.googleEmail, email));
    if (!employee?.accessEnabled) return null;
    const session = await createSession(tx, { employeeId: employee.id, identityId: null, ttlMs: cfg.sessionTtlMs });
    await recordAudit(tx, {
      actorEmployeeId: employee.id,
      action: 'auth.dev_login',
      entityType: 'session',
      entityId: session.sessionId,
    });
    return session.token;
  });
  if (!token) return loginErrorRedirect(cfg, 'not_registered');

  const returnTo = safeReturnTo(request.nextUrl.searchParams.get('returnTo'), cfg.appOrigin);
  const res = redirectTo(cfg, returnTo || '/applications');
  setSessionCookie(res, cfg, token);
  return noStore(res);
}
