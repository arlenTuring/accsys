'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { IconClose } from '@/app/components/ui-icons';
import {
  detectIsIosDevice,
  detectIsStandalone,
  getDeferredInstallPrompt,
  setDeferredInstallPrompt,
  subscribePwaStore,
} from '@/app/components/pwa-store';

export type InstallPlatformKind =
  | 'ios-inapp'
  | 'ios-browser'
  | 'android'
  | 'macos-safari'
  | 'desktop-browser';

const BANNER_DISMISSED_KEY = 'accsys:pwa-install-banner-dismissed-v1';

export function detectInstallPlatform(): InstallPlatformKind {
  if (typeof window === 'undefined') return 'desktop-browser';
  const ua = window.navigator.userAgent || '';

  if (detectIsIosDevice()) {
    if (/Line\/|FBAN|FBAV|Instagram|MicroMessenger/i.test(ua)) {
      return 'ios-inapp';
    }
    return 'ios-browser';
  }

  if (/Android/i.test(ua)) {
    return 'android';
  }

  const isMac = /Macintosh|Mac OS X/i.test(ua);
  const isSafariOnly = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox/i.test(ua);
  if (isMac && isSafariOnly) {
    return 'macos-safari';
  }

  return 'desktop-browser';
}

export function PwaInstallButton({
  variant,
}: {
  variant: 'login-card' | 'mobile-pill' | 'rail-icon' | 'menu-row';
}) {
  const installPrompt = useSyncExternalStore(
    subscribePwaStore,
    getDeferredInstallPrompt,
    () => null,
  );

  const [mounted, setMounted] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [platform, setPlatform] = useState<InstallPlatformKind>('desktop-browser');
  const [modalOpen, setModalOpen] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      setIsStandalone(detectIsStandalone());
      setPlatform(detectInstallPlatform());
      setMounted(true);
    });
    return () => {
      active = false;
    };
  }, []);

  if (!mounted || isStandalone) {
    return null;
  }

  async function handleClick() {
    if (installPrompt) {
      try {
        await installPrompt.prompt();
        const choice = await installPrompt.userChoice.catch(() => null);
        if (choice?.outcome === 'accepted') {
          setDeferredInstallPrompt(null);
          return;
        }
      } catch {
        // Fall back to visual guide modal
      }
    }
    setModalOpen(true);
  }

  return (
    <>
      {variant === 'login-card' && (
        <div className="mt-3 w-full">
          <button
            type="button"
            onClick={handleClick}
            className="flex w-full items-center justify-between gap-3 rounded-card border border-td-border bg-white px-4 py-3 text-left shadow-2xs transition hover:border-td-blue hover:bg-td-blue-light/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-td-blue-light text-td-blue">
                <InstallPhoneIcon className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <span className="block text-xs font-semibold text-td-blue-dark">
                  {installPrompt ? '一鍵安裝 ACCSYS App 到桌面' : '安裝 ACCSYS 到手機／電腦主畫面'}
                </span>
                <span className="block truncate text-xs text-td-muted">
                  免商店上架 · 全螢幕操作 · 支援簽核推播通知
                </span>
              </div>
            </div>
            <span className="shrink-0 rounded bg-td-blue px-2.5 py-1 text-xs font-semibold text-white">
              {installPrompt ? '立即安裝' : '安裝步驟'}
            </span>
          </button>
        </div>
      )}

      {variant === 'mobile-pill' && (
        <button
          type="button"
          onClick={handleClick}
          aria-label="安裝 ACCSYS 到手機主畫面"
          className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md border border-td-blue/35 bg-td-blue-light/60 px-2.5 text-xs font-semibold text-td-blue transition hover:bg-td-blue hover:text-white"
        >
          <InstallPhoneIcon className="h-3.5 w-3.5" />
          <span className="hidden min-[400px]:inline">安裝 App</span>
        </button>
      )}

      {variant === 'rail-icon' && (
        <button
          type="button"
          onClick={handleClick}
          title="安裝 ACCSYS 桌面應用程式（免上架 App 模式）"
          aria-label="安裝 ACCSYS 桌面應用程式"
          className="hidden h-9 w-9 items-center justify-center rounded-xl border border-td-blue/30 bg-td-blue-light/50 text-td-blue shadow-2xs transition hover:border-td-blue hover:bg-td-blue hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/35 md:flex"
        >
          <InstallPhoneIcon className="h-4 w-4" />
        </button>
      )}

      {variant === 'menu-row' && (
        <button
          type="button"
          onClick={handleClick}
          className="inline-flex items-center gap-1 rounded border border-td-blue/30 bg-td-blue-light/50 px-2.5 py-1 text-xs font-semibold text-td-blue transition hover:border-td-blue hover:bg-td-blue hover:text-white"
        >
          <InstallPhoneIcon className="h-3.5 w-3.5" />
          <span>{installPrompt ? '一鍵安裝桌面 App' : '安裝到手機／電腦桌面'}</span>
        </button>
      )}

      {modalOpen && (
        <PwaInstallGuideModal
          platform={platform}
          hasDirectPrompt={Boolean(installPrompt)}
          onDirectInstall={async () => {
            if (!installPrompt) return;
            await installPrompt.prompt();
            const choice = await installPrompt.userChoice.catch(() => null);
            if (choice?.outcome === 'accepted') {
              setDeferredInstallPrompt(null);
              setModalOpen(false);
            }
          }}
          onClose={() => setModalOpen(false)}
        />
      )}
    </>
  );
}

/**
 * Slim, non-intrusive 1-line mobile install prompt at the top of mobile browser view.
 * Automatically disappears once installed (`standalone`) OR when user taps `✕` (saved in localStorage).
 */
export function PwaMobileInstallBanner() {
  const pathname = usePathname() || '';
  const installPrompt = useSyncExternalStore(
    subscribePwaStore,
    getDeferredInstallPrompt,
    () => null,
  );

  const [visible, setVisible] = useState(false);
  const [platform, setPlatform] = useState<InstallPlatformKind>('desktop-browser');
  const [modalOpen, setModalOpen] = useState(false);

  const isDocumentOrFormView =
    pathname.startsWith('/f/') ||
    pathname.startsWith('/requests/') ||
    pathname.startsWith('/purchase-orders/') ||
    pathname.startsWith('/acceptances/') ||
    pathname.startsWith('/expense-requests/') ||
    pathname.startsWith('/expense-claims/') ||
    pathname.startsWith('/travel-expenses/') ||
    pathname.startsWith('/seal-requests/') ||
    pathname.startsWith('/asset-transfers/') ||
    pathname.startsWith('/email-approval') ||
    pathname.startsWith('/cases/');

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active || typeof window === 'undefined') return;
      if (detectIsStandalone()) return;
      try {
        if (window.localStorage.getItem(BANNER_DISMISSED_KEY) === '1') {
          return;
        }
      } catch {
        // ignore storage errors
      }
      setPlatform(detectInstallPlatform());
      setVisible(true);
    });
    return () => {
      active = false;
    };
  }, []);

  if (!visible || isDocumentOrFormView) return null;

  function handleDismiss() {
    setVisible(false);
    try {
      window.localStorage.setItem(BANNER_DISMISSED_KEY, '1');
    } catch {
      // ignore
    }
  }

  async function handleInstallTap() {
    if (installPrompt) {
      try {
        await installPrompt.prompt();
        const choice = await installPrompt.userChoice.catch(() => null);
        if (choice?.outcome === 'accepted') {
          setDeferredInstallPrompt(null);
          setVisible(false);
          return;
        }
      } catch {
        // fall through to modal
      }
    }
    setModalOpen(true);
  }

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-blue-200/80 bg-td-blue-light/70 px-3.5 py-1.5 text-xs md:hidden print:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-td-blue text-white">
            <InstallPhoneIcon className="h-3.5 w-3.5" />
          </span>
          <span className="truncate font-medium text-td-blue-dark">
            加到手機主畫面，全螢幕簽核更順暢
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleInstallTap}
            className="min-h-9 rounded bg-td-blue px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-td-blue-hover"
          >
            {installPrompt ? '一鍵安裝' : '查看安裝'}
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="關閉安裝提示（不再顯示）"
            className="-mr-2 flex h-11 w-11 items-center justify-center rounded text-td-muted hover:bg-white/70 hover:text-td-blue-dark"
          >
            <IconClose className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {modalOpen && (
        <PwaInstallGuideModal
          platform={platform}
          hasDirectPrompt={Boolean(installPrompt)}
          onDirectInstall={async () => {
            if (!installPrompt) return;
            await installPrompt.prompt();
            const choice = await installPrompt.userChoice.catch(() => null);
            if (choice?.outcome === 'accepted') {
              setDeferredInstallPrompt(null);
              setModalOpen(false);
              setVisible(false);
            }
          }}
          onClose={() => setModalOpen(false)}
        />
      )}
    </>
  );
}

function PwaInstallGuideModal({
  platform,
  hasDirectPrompt,
  onDirectInstall,
  onClose,
}: {
  platform: InstallPlatformKind;
  hasDirectPrompt: boolean;
  onDirectInstall: () => Promise<void>;
  onClose: () => void;
}) {
  const [selectedTab, setSelectedTab] = useState<'ios' | 'android' | 'desktop'>(
    platform === 'ios-inapp' || platform === 'ios-browser'
      ? 'ios'
      : platform === 'android'
        ? 'android'
        : 'desktop',
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="安裝 ACCSYS App 到手機或電腦桌面"
      className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-900/45 p-3 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-xl border border-td-border bg-white text-td-blue-dark shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-td-line bg-td-subtle px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-td-blue text-white">
              <InstallPhoneIcon className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-td-blue-dark">
                免上架安裝 ACCSYS App
              </h3>
              <p className="text-xs text-td-muted">
                全螢幕獨立視窗 · 30 天免重登 · 可開關手機簽核推播
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉視窗"
            className="rounded-md p-1.5 text-td-muted hover:bg-slate-200/70 hover:text-td-blue-dark"
          >
            ✕
          </button>
        </div>

        {/* Platform Switcher Tabs */}
        <div className="grid grid-cols-3 gap-1 border-b border-td-line bg-td-subtle/70 p-1.5 text-xs">
          <button
            type="button"
            onClick={() => setSelectedTab('ios')}
            className={`rounded-md py-1.5 font-semibold transition ${
              selectedTab === 'ios'
                ? 'bg-white text-td-blue shadow-2xs ring-1 ring-td-border'
                : 'text-td-muted hover:text-td-blue-dark'
            }`}
          >
            iPhone / iPad
          </button>
          <button
            type="button"
            onClick={() => setSelectedTab('android')}
            className={`rounded-md py-1.5 font-semibold transition ${
              selectedTab === 'android'
                ? 'bg-white text-td-blue shadow-2xs ring-1 ring-td-border'
                : 'text-td-muted hover:text-td-blue-dark'
            }`}
          >
            Android 手機
          </button>
          <button
            type="button"
            onClick={() => setSelectedTab('desktop')}
            className={`rounded-md py-1.5 font-semibold transition ${
              selectedTab === 'desktop'
                ? 'bg-white text-td-blue shadow-2xs ring-1 ring-td-border'
                : 'text-td-muted hover:text-td-blue-dark'
            }`}
          >
            電腦版桌面
          </button>
        </div>

        <div className="space-y-3 p-4 text-xs leading-5">
          {hasDirectPrompt && (
            <div className="rounded-lg border border-blue-200 bg-td-blue-light/50 p-3">
              <p className="font-semibold text-td-blue-dark">此瀏覽器支援一鍵直接安裝：</p>
              <button
                type="button"
                onClick={onDirectInstall}
                className="btn-primary mt-2 w-full !min-h-9 text-xs"
              >
                立即一鍵安裝 ACCSYS App
              </button>
            </div>
          )}

          {selectedTab === 'ios' && (
            <div className="space-y-2.5">
              {platform === 'ios-inapp' && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-amber-900">
                  偵測到您目前在 LINE / App 內建瀏覽器開啟：請先點選畫面右下角{' '}
                  <strong>「以預設瀏覽器 (Safari) 開啟」</strong>，再執行下方兩步驟。
                </div>
              )}

              <div className="flex items-start gap-3 rounded-lg border border-td-border bg-td-subtle p-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-td-blue font-mono text-xs font-bold text-white">
                  1
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-td-blue-dark">
                    點選 Safari 瀏覽器的「分享」按鈕
                  </p>
                  <p className="mt-0.5 text-td-muted">
                    在 iPhone Safari 底部工具列（或 Chrome 網址列右側）找到向上箭頭圖示：
                    <span className="ml-1 inline-flex items-center gap-1 rounded border border-td-border-strong bg-white px-1.5 py-0.5 font-semibold text-td-blue">
                      <IosShareSvg /> 分享
                    </span>
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3 rounded-lg border border-td-border bg-td-subtle p-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-td-blue font-mono text-xs font-bold text-white">
                  2
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-td-blue-dark">
                    往下滑點選「加入主畫面」→ 右上角「新增」
                  </p>
                  <p className="mt-0.5 text-td-muted">
                    選單中點選
                    <span className="mx-1 inline-flex items-center gap-1 rounded border border-td-border-strong bg-white px-1.5 py-0.5 font-semibold text-td-blue-dark">
                      ＋ 加入主畫面
                    </span>
                    後，iPhone 桌面就會出現獨立的 <strong>ACCSYS</strong> 圖示！
                  </p>
                </div>
              </div>
            </div>
          )}

          {selectedTab === 'android' && (
            <div className="space-y-2.5">
              <div className="flex items-start gap-3 rounded-lg border border-td-border bg-td-subtle p-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-td-blue font-mono text-xs font-bold text-white">
                  1
                </span>
                <div>
                  <p className="font-semibold text-td-blue-dark">
                    使用 Chrome 開啟並點選右上角「⋮」選單
                  </p>
                  <p className="mt-0.5 text-td-muted">
                    若上方出現「立即一鍵安裝」按鈕可直接點擊；或點選瀏覽器右上角三個點 <strong className="text-td-blue-dark">⋮</strong>。
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3 rounded-lg border border-td-border bg-td-subtle p-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-td-blue font-mono text-xs font-bold text-white">
                  2
                </span>
                <div>
                  <p className="font-semibold text-td-blue-dark">
                    點選「安裝應用程式」或「加到主畫面」
                  </p>
                  <p className="mt-0.5 text-td-muted">
                    確認安裝後，手機桌面與程式集就會建立全螢幕 ACCSYS App，並可接收待簽核推播。
                  </p>
                </div>
              </div>
            </div>
          )}

          {selectedTab === 'desktop' && (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-td-border bg-td-subtle p-3">
                <p className="font-semibold text-td-blue-dark">
                  Chrome / Edge（Mac & Windows）：
                </p>
                <p className="mt-1 text-td-muted">
                  點選網址列最右側的 <strong className="text-td-blue-dark">「安裝 ACCSYS」螢幕下載圖示</strong>（或右上角 <strong className="text-td-blue-dark">⋮ → 投放、儲存及分享 → 安裝頁面為應用程式</strong>）。
                </p>
              </div>
              <div className="rounded-lg border border-td-border bg-td-subtle p-3">
                <p className="font-semibold text-td-blue-dark">
                  Mac Safari（macOS Sonoma 以上）：
                </p>
                <p className="mt-1 text-td-muted">
                  點選螢幕最上方選單列 <strong className="text-td-blue-dark">「檔案 (File)」→「加入 Dock (Add to Dock…)」</strong>，即可變成獨立桌面視窗。
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end border-t border-td-line bg-td-subtle px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary !min-h-8 !px-4 text-xs"
          >
            我知道了
          </button>
        </div>
      </div>
    </div>
  );
}

function InstallPhoneIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      className={className}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={1.9}
      aria-hidden="true"
    >
      <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 8.5v5.5m0 0-2.25-2.25M12 14l2.25-2.25M10 18.5h4" />
    </svg>
  );
}

function IosShareSvg() {
  return (
    <svg
      className="h-3.5 w-3.5"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v12m0-12-3.5 3.5M12 3l3.5 3.5" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 11v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-8" />
    </svg>
  );
}
