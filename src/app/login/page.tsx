import Link from 'next/link';
import { redirect } from 'next/navigation';
import { BrandLogo } from '@/app/components/brand-logo';
import { PwaInstallButton } from '@/app/components/pwa-install-guide';
import { QaTestLoginCard } from '@/app/login/qa-test-login-card';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { DEV_PERSONAS, isDevLoginAllowed } from '@/lib/auth/dev-personas';
import { getLoginErrorMessage } from '@/lib/auth/login-errors';
import { getEnabledQaPersonas } from '@/lib/auth/qa-test-login';
import { DEFAULT_AFTER_LOGIN, safeReturnTo } from '@/lib/auth/redirect';
import { LanguageSwitcher } from '@/lib/i18n/context';
import { getServerI18n } from '@/lib/i18n/server';

export const dynamic = 'force-dynamic';

function configuredOrigin(): string {
  const raw = process.env.APP_ORIGIN?.trim();
  if (!raw) return 'http://localhost:3001';
  try {
    return new URL(raw).origin;
  } catch {
    return 'http://localhost:3001';
  }
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; returnTo?: string; qa?: string }>;
}) {
  const [{ t }, params] = await Promise.all([getServerI18n(), searchParams]);
  const returnTo = safeReturnTo(params.returnTo ?? null, configuredOrigin());
  const employee = await getCurrentEmployee();
  if (employee) redirect(returnTo === DEFAULT_AFTER_LOGIN ? '/tools/ai-chat' : returnTo);

  const errorMessage = getLoginErrorMessage(params.error ?? null);
  const qaPersonas = getEnabledQaPersonas();
  const qaDefaultOpen = params.qa === '1' || params.error === 'invalid_test_credentials';
  const googleHref =
    returnTo && returnTo !== DEFAULT_AFTER_LOGIN
      ? `/auth/google?returnTo=${encodeURIComponent(returnTo)}`
      : '/auth/google';

  return (
    <main className="relative min-h-screen bg-td-surface px-4 py-10 sm:px-6 lg:px-8">
      <div className="pointer-events-none absolute inset-0 bg-login-grid bg-grid" />

      <div className="relative mx-auto flex max-w-md justify-end pb-2">
        <LanguageSwitcher variant="row" />
      </div>

      <div className="relative mx-auto flex min-h-[75vh] max-w-md flex-col items-center justify-center">
        <BrandLogo href={undefined} showProduct />
        <p className="mt-3 text-center text-sm leading-6 text-td-muted">{t.loginPage.subtitle}</p>

        {errorMessage && (
          <p
            role="alert"
            className="mt-5 w-full rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            {errorMessage}
          </p>
        )}

        <div className="card mt-6 w-full space-y-4">
          <a
            href={googleHref}
            className="btn-primary flex w-full items-center justify-center gap-2.5 !min-h-10 text-sm"
          >
            <GoogleMark />
            {t.loginPage.googleLoginBtn}
          </a>
          <p className="text-center text-xs leading-5 text-td-muted">
            {t.loginPage.workspaceNotice}
          </p>
        </div>

        <PwaInstallButton variant="login-card" />

        {qaPersonas.length > 0 && (
          <QaTestLoginCard
            personas={qaPersonas}
            defaultOpen={qaDefaultOpen}
            returnTo={returnTo !== DEFAULT_AFTER_LOGIN ? returnTo : undefined}
          />
        )}

        {isDevLoginAllowed() && (
          <details className="card mt-4 w-full !p-0">
            <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-xs font-semibold text-td-blue-dark hover:bg-slate-50">
              <span>開發測試帳號快速登入（{DEV_PERSONAS.length} 組簽核角色）</span>
              <span className="text-td-muted">展開選擇</span>
            </summary>
            <div className="grid grid-cols-2 gap-2 border-t border-slate-100 p-4 text-xs">
              {DEV_PERSONAS.map((p) => (
                <a
                  key={p.id}
                  href={`/auth/dev?as=${p.id}`}
                  className="rounded-md border border-td-border bg-white p-2.5 transition hover:border-td-blue hover:bg-td-blue-light/40"
                >
                  <span className="block font-mono text-xs font-semibold text-td-blue">
                    {p.stageBadge}
                  </span>
                  <span className="mt-0.5 block font-semibold text-td-blue-dark">
                    {p.name} ({p.employeeCode})
                  </span>
                  <span className="block text-xs text-td-muted">
                    {p.department} · {p.roleLabel}
                  </span>
                </a>
              ))}
            </div>
          </details>
        )}

        <p className="mt-6 text-center text-xs text-td-muted">
          {t.loginPage.supportPrefix}{' '}
          <Link href="/" className="font-semibold text-td-blue hover:underline">
            {t.loginPage.homeLink}
          </Link>
        </p>
      </div>
    </main>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}
