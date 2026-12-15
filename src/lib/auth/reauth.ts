import { hasRecentAuthentication, type CurrentEmployee } from '@/lib/auth/current-employee';

/**
 * R-01: Sensitive administrator actions (feature flags & licenses, accounts &
 * access roles, email system settings, company seals, and audit/bulk data
 * exports) require an interactive login within the past 15 minutes.
 */
export const RECENT_ADMIN_AUTH_MS = 15 * 60_000;

export function buildGoogleReauthUrl(returnTo: string, loginHint?: string | null): string {
  const safePath = returnTo.startsWith('/') ? returnTo : '/admin';
  const params = new URLSearchParams({ returnTo: safePath });
  if (loginHint && loginHint.includes('@')) {
    params.set('loginHint', loginHint);
  }
  return `/auth/google?${params.toString()}`;
}

export type RecentAdminAuthCheck =
  | { ok: true }
  | {
      ok: false;
      code: 'reauth_required';
      error: string;
      reauthUrl: string;
    };

export function checkRecentAdminAuth(
  employee: Pick<CurrentEmployee, 'authenticatedAt'> & { email?: string | null },
  options: {
    returnTo: string;
    actionLabel: string;
    now?: number;
  },
): RecentAdminAuthCheck {
  const ok = hasRecentAuthentication(
    employee as CurrentEmployee,
    RECENT_ADMIN_AUTH_MS,
    options.now ?? Date.now(),
  );
  if (ok) return { ok: true };
  return {
    ok: false,
    code: 'reauth_required',
    error: `${options.actionLabel}需要 15 分鐘內重新驗證身分，請透過 Google 重新登入後再試`,
    reauthUrl: buildGoogleReauthUrl(options.returnTo, employee.email ?? null),
  };
}
