'use client';

/**
 * Shared client-side store for PWA installation state (`beforeinstallprompt`,
 * standalone detection, iOS detection) so controls in both the Account Popover
 * and Notifications Center stay synchronized without intrusive auto-popups.
 */

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

type Listener = () => void;

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
const listeners = new Set<Listener>();

function emitChange() {
  for (const fn of listeners) {
    fn();
  }
}

export function setDeferredInstallPrompt(evt: BeforeInstallPromptEvent | null) {
  deferredInstallPrompt = evt;
  emitChange();
}

export function getDeferredInstallPrompt(): BeforeInstallPromptEvent | null {
  return deferredInstallPrompt;
}

export function subscribePwaStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function detectIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    nav.standalone === true
  );
}

export function detectIsIosDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  const isAppleMobile = /iPhone|iPad|iPod/i.test(ua);
  const isIpadOs =
    window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1;
  return isAppleMobile || isIpadOs;
}

export function detectDeviceLabel(): string {
  if (typeof window === 'undefined') return '行動／桌面裝置';
  const ua = window.navigator.userAgent || '';
  const standalone = detectIsStandalone();
  const modeSuffix = standalone ? '桌面 App' : '瀏覽器';
  if (/iPhone/i.test(ua)) return `iPhone (${modeSuffix})`;
  if (/iPad/i.test(ua) || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1)) {
    return `iPad (${modeSuffix})`;
  }
  if (/Android/i.test(ua)) return `Android 手機 (${modeSuffix})`;
  if (/Macintosh|Mac OS X/i.test(ua)) return `Mac (${modeSuffix})`;
  if (/Windows/i.test(ua)) return `Windows (${modeSuffix})`;
  return `裝置 (${modeSuffix})`;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}
