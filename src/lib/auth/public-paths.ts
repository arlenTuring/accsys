/** Paths reachable without a session cookie (navigation only; pages still check the session). */
export function isPublicPath(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname === '/login' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/sw.js' ||
    pathname === '/apple-icon' ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/pwa-icon-192.png' ||
    pathname === '/pwa-icon-512.png' ||
    pathname === '/pwa-maskable-512.png' ||
    pathname === '/icon' ||
    pathname === '/icon.png' ||
    pathname === '/email-approval' ||
    pathname === '/api/email-approval' ||
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/admin-guide/') ||
    pathname.startsWith('/guide/')
  );
}
