import { NextResponse, type NextRequest } from 'next/server';
import { getAuthConfig, sessionCookieNames } from '@/lib/auth/config';
import { clearAuthCookies, isSameOriginRequest, noStore, setSessionCookie } from '@/lib/auth/http';
import { evaluateSessionLifetimes, extendSessionExpiry, resolveSession } from '@/lib/auth/sessions';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/session-refresh
 * Sliding session & HTTP cookie renewal for installed iOS/Android PWAs and desktop tabs.
 * Re-validates that the employee is still active & non-revoked in PostgreSQL before
 * sliding both `app_sessions.expires_at` and the first-party `__Host-accsys_sid` cookie,
 * strictly clamped to the 30-day (`sessionMaxLifetimeMs`) absolute lifetime cap from `created_at`.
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
    const expired = NextResponse.json({ ok: false, error: 'unauthenticated' }, { status: 401 });
    clearAuthCookies(expired, cfg);
    return noStore(expired);
  }

  const now = Date.now();
  const lifetime = evaluateSessionLifetimes({
    createdAt: employee.authenticatedAt,
    expiresAt: new Date(now + cfg.sessionIdleTtlMs),
    idleTtlMs: cfg.sessionIdleTtlMs,
    maxLifetimeMs: cfg.sessionMaxLifetimeMs,
    now,
  });
  if (!lifetime.valid) {
    const expired = NextResponse.json({ ok: false, error: 'session_max_lifetime_exceeded' }, { status: 401 });
    clearAuthCookies(expired, cfg);
    return noStore(expired);
  }

  const remainingAllowedMs = Math.max(0, lifetime.nextCappedExpiresAtMs - now);
  await extendSessionExpiry(employee.sessionId, cfg.sessionIdleTtlMs, cfg.sessionMaxLifetimeMs);

  const res = NextResponse.json({
    ok: true,
    expiresInSeconds: Math.floor(remainingAllowedMs / 1000),
    absoluteExpiresAt: new Date(lifetime.absoluteDeadlineMs).toISOString(),
  });
  setSessionCookie(res, cfg, rawToken, remainingAllowedMs);
  return noStore(res);
}
