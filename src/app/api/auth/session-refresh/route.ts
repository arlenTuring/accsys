import { NextResponse, type NextRequest } from 'next/server';
import { getAuthConfig, sessionCookieNames } from '@/lib/auth/config';
import { isSameOriginRequest, noStore, setSessionCookie } from '@/lib/auth/http';
import { extendSessionExpiry, resolveSession } from '@/lib/auth/sessions';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/session-refresh
 * Sliding session & HTTP cookie renewal for installed iOS/Android PWAs and desktop tabs.
 * Re-validates that the employee is still active & non-revoked in PostgreSQL before
 * sliding both `app_sessions.expires_at` and the first-party `__Host-accsys_sid` cookie.
 */
export async function POST(request: NextRequest) {
  let cfg;
  try {
    cfg = getAuthConfig();
  } catch {
    return noStore(NextResponse.json({ ok: false, error: 'auth_unavailable' }, { status: 503 }));
  }

  if (!isSameOriginRequest(request, cfg.appOrigin)) {
    return noStore(NextResponse.json({ ok: false, error: 'forbidden' }, { status: 403 }));
  }

  const rawToken = sessionCookieNames()
    .map((name) => request.cookies.get(name)?.value)
    .find(Boolean);

  if (!rawToken) {
    return noStore(NextResponse.json({ ok: false, error: 'unauthenticated' }, { status: 401 }));
  }

  const employee = await resolveSession(rawToken);
  if (!employee) {
    return noStore(NextResponse.json({ ok: false, error: 'unauthenticated' }, { status: 401 }));
  }

  await extendSessionExpiry(employee.sessionId, cfg.sessionTtlMs);

  const res = NextResponse.json({
    ok: true,
    expiresInSeconds: Math.floor(cfg.sessionTtlMs / 1000),
  });
  setSessionCookie(res, cfg, rawToken);
  return noStore(res);
}
