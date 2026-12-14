'use client';

import { useEffect } from 'react';
import {
  setDeferredInstallPrompt,
  type BeforeInstallPromptEvent,
} from '@/app/components/pwa-store';

const SESSION_REFRESH_STORAGE_KEY = 'accsys:last-session-refresh-ms';
const SESSION_REFRESH_INTERVAL_MS = 12 * 3600_000; // Refresh cookie & DB expiry at most once per 12h

type Props = {
  authenticated: boolean;
  pendingBadgeCount?: number;
};

export function PwaRuntimeManager({ authenticated, pendingBadgeCount = 0 }: Props) {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .catch(() => {
          // Non-fatal (e.g. private browsing restrictions)
        });
    }

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e as BeforeInstallPromptEvent);
    };

    const handleInstalled = () => {
      setDeferredInstallPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  // Sync OS Home Screen App Icon Badge with pending task count
  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (!authenticated || pendingBadgeCount <= 0) {
      nav.clearAppBadge?.().catch(() => {});
    } else {
      nav.setAppBadge?.(pendingBadgeCount).catch(() => {});
    }
  }, [authenticated, pendingBadgeCount]);

  // Sliding session & __Host- cookie renewal when opening or resuming the PWA
  useEffect(() => {
    if (!authenticated || typeof window === 'undefined') return;

    const maybeRefreshSession = () => {
      try {
        const lastRaw = window.localStorage.getItem(SESSION_REFRESH_STORAGE_KEY);
        const lastMs = lastRaw ? Number(lastRaw) : 0;
        const now = Date.now();
        if (Number.isFinite(lastMs) && now - lastMs < SESSION_REFRESH_INTERVAL_MS) {
          return;
        }
        window.localStorage.setItem(SESSION_REFRESH_STORAGE_KEY, String(now));
      } catch {
        // Proceed even if localStorage is blocked
      }

      fetch('/api/auth/session-refresh', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
      }).catch(() => {});
    };

    maybeRefreshSession();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        maybeRefreshSession();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [authenticated]);

  return null;
}
