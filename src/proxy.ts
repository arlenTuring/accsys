import { NextResponse, type NextRequest } from 'next/server';
import { LEGACY_SESSION_COOKIE, sessionCookieNames } from '@/lib/auth/config';
import { isSameOriginRequest } from '@/lib/auth/http';
import { isPublicPath } from '@/lib/auth/public-paths';
import { buildCsp, hstsHeader } from '@/lib/security-headers';

function appOrigin(request: NextRequest): string {
  const configured = process.env.APP_ORIGIN?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      // fall through; login itself reports the configuration error
    }
  }
  return request.nextUrl.origin;
}

/**
 * 1. Navigation helper only: sends visitors without a session cookie to
 *    /login. It does not authorize anything -- every page, action and API
 *    route resolves the session against the database itself.
 * 2. Per-request CSP nonce and HSTS (runtime settings).
 */
// Attachment downloads keep their own sandbox policy; the page CSP set here
// would otherwise replace it on the final response.
const ATTACHMENT_CSP = "default-src 'none'; sandbox";

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const nonce = btoa(crypto.randomUUID());
  const csp = pathname.startsWith('/api/attachments/')
    ? ATTACHMENT_CSP
    : buildCsp(nonce, process.env.NODE_ENV === 'development', {
        // Every non-API HTML document must carry 'wasm-unsafe-eval' so Next.js
        // client-side <Link> SPA navigation from /, /my-tasks, or /tools into
        // /tools/3d-viewer (OpenCASCADE WASM) does not inherit a WASM-blocking CSP.
        allowWasm: !pathname.startsWith('/api/'),
      });

  // SEC-08: Unified CSRF / Cross-Origin guard for ALL state-changing /api/* endpoints
  // (POST, PUT, PATCH, DELETE) so cookie-authenticated API routes cannot be invoked cross-site.
  const method = request.method.toUpperCase();
  if (pathname.startsWith('/api/') && !SAFE_HTTP_METHODS.has(method)) {
    const expectedOrigin = appOrigin(request);
    if (!isSameOriginRequest(request, expectedOrigin)) {
      const denied = NextResponse.json(
        { ok: false, error: 'forbidden_cross_origin' },
        {
          status: 403,
          headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
        }
      );
      denied.headers.set('Content-Security-Policy', csp);
      const hsts = hstsHeader();
      if (hsts) denied.headers.set('Strict-Transport-Security', hsts);
      return denied;
    }
  }

  let res: NextResponse;
  const hasSession = sessionCookieNames().some((name) => request.cookies.has(name));
  if (isPublicPath(pathname) || hasSession) {
    const headers = new Headers(request.headers);
    headers.set('x-nonce', nonce);
    headers.set('x-pathname', pathname);
    headers.set('Content-Security-Policy', csp);
    res = NextResponse.next({ request: { headers } });
  } else {
    // Fixed origin (not the Host header) so a forged Host cannot steer the redirect.
    const login = new URL('/login', appOrigin(request));
    login.searchParams.set('returnTo', `${pathname}${search}`);
    res = NextResponse.redirect(login);
  }

  res.headers.set('Content-Security-Policy', csp);
  res.headers.set('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(), payment=(), usb=()');
  const hsts = hstsHeader();
  if (hsts) res.headers.set('Strict-Transport-Security', hsts);
  // Pre-P2 cookies carried only an email; they are never honoured again.
  if (request.cookies.has(LEGACY_SESSION_COOKIE)) res.cookies.delete(LEGACY_SESSION_COOKIE);
  return res;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|sw\\.js|pwa-icon-192\\.png|pwa-icon-512\\.png|pwa-maskable-512\\.png|apple-touch-icon\\.png|pdf.worker.min.mjs|occt-import-js\\.wasm|occt-import-js\\.js|occt-step-worker\\.js|pcm-capture-worklet\\.js|admin-guide/|guide/).*)'],
};
