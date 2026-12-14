/* ACCSYS Service Worker — Security-first PWA & Web Push handler
 * Never caches authenticated HTML, Server Actions, or private /api/* payloads.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Pass-through fetch handler for static public PWA icons only so Chromium browsers
// always enable 1-click `beforeinstallprompt` immediately, while authenticated HTML
// and /api/* requests bypass Service Worker caching completely.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method === 'GET' &&
    url.origin === self.location.origin &&
    (url.pathname === '/pwa-icon-192.png' ||
      url.pathname === '/pwa-icon-512.png' ||
      url.pathname === '/pwa-maskable-512.png')
  ) {
    event.respondWith(fetch(event.request));
  }
});

function sanitizeSameOriginPath(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
    return '/tools/ai-chat';
  }
  return rawUrl;
}

self.addEventListener('push', (event) => {
  let payload = {
    title: 'ACCSYS 簽核通知',
    body: '您有一筆新的系統待辦或通知，點擊前往檢視。',
    url: '/applications',
    tag: 'accsys-notification',
    badgeCount: 1,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: typeof parsed.title === 'string' && parsed.title ? parsed.title : payload.title,
          body: typeof parsed.body === 'string' && parsed.body ? parsed.body : payload.body,
          url: sanitizeSameOriginPath(parsed.url),
          tag: typeof parsed.tag === 'string' && parsed.tag ? parsed.tag : payload.tag,
          badgeCount:
            typeof parsed.badgeCount === 'number' && parsed.badgeCount >= 0
              ? parsed.badgeCount
              : 1,
        };
      }
    } catch {
      const text = event.data.text();
      if (text) payload.body = text.slice(0, 240);
    }
  }

  const showTask = self.registration.showNotification(payload.title, {
    body: payload.body,
    icon: '/pwa-icon-192.png',
    badge: '/pwa-icon-192.png',
    tag: payload.tag,
    renotify: true,
    data: { url: payload.url },
  });

  const badgeTask =
    self.navigator && typeof self.navigator.setAppBadge === 'function' && payload.badgeCount > 0
      ? self.navigator.setAppBadge(payload.badgeCount).catch(() => {})
      : Promise.resolve();

  event.waitUntil(Promise.all([showTask, badgeTask]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const relPath = sanitizeSameOriginPath(event.notification.data && event.notification.data.url);
  const destinationUrl = new URL(relPath, self.location.origin).href;

  if (self.navigator && typeof self.navigator.clearAppBadge === 'function') {
    self.navigator.clearAppBadge().catch(() => {});
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (windowClients) => {
        for (const client of windowClients) {
          if (client.url.startsWith(self.location.origin) && 'focus' in client) {
            try {
              if ('navigate' in client) {
                await client.navigate(destinationUrl);
              }
            } catch {
              // ignore navigate errors and still focus
            }
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(destinationUrl);
        }
        return undefined;
      }),
  );
});
