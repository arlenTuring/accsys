'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import {
  detectDeviceLabel,
  detectIsIosDevice,
  detectIsStandalone,
  getDeferredInstallPrompt,
  setDeferredInstallPrompt,
  subscribePwaStore,
  urlBase64ToUint8Array,
} from '@/app/components/pwa-store';

type PushPreferences = {
  enabled: boolean;
  notifyActionRequired: boolean;
  notifyGeneralUpdates: boolean;
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
};

type SubscribedDevice = {
  id: string;
  endpoint: string;
  deviceLabel: string;
  active: boolean;
  lastSuccessAt: string | null;
  updatedAt: string;
};

type PushApiResponse = {
  ok: boolean;
  error?: string;
  vapidPublicKey?: string;
  preferences?: PushPreferences;
  devices?: SubscribedDevice[];
  attempted?: number;
  delivered?: number;
};

const DEFAULT_PREFS: PushPreferences = {
  enabled: false,
  notifyActionRequired: true,
  notifyGeneralUpdates: false,
  quietHoursEnabled: true,
  quietStartHour: 20,
  quietEndHour: 8,
};

const HOURS = Array.from({ length: 24 }, (_, i) => i);

function formatHour(h: number): string {
  return `${String(h).padStart(2, '0')}:00`;
}

function arrayBufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

type Props = {
  variant: 'compact' | 'full';
  onNavigate?: () => void;
};

export function PushNotificationControls({ variant, onNavigate }: Props) {
  const installPrompt = useSyncExternalStore(
    subscribePwaStore,
    getDeferredInstallPrompt,
    () => null,
  );

  const [mounted, setMounted] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIos, setIsIos] = useState(false);
  const [pushSupported, setPushSupported] = useState(false);
  const [permissionState, setPermissionState] = useState<NotificationPermission>('default');
  const [localEndpoint, setLocalEndpoint] = useState<string | null>(null);
  const [vapidPublicKey, setVapidPublicKey] = useState<string>('');
  const [prefs, setPrefs] = useState<PushPreferences>(DEFAULT_PREFS);
  const [devices, setDevices] = useState<SubscribedDevice[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'info' | 'err'; text: string } | null>(
    null,
  );
  const [showIosGuide, setShowIosGuide] = useState(false);

  const syncState = useCallback(async () => {
    const standalone = detectIsStandalone();
    const ios = detectIsIosDevice();
    const supported =
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window;

    let perm: NotificationPermission = 'default';
    if (typeof window !== 'undefined' && 'Notification' in window) {
      perm = Notification.permission;
    }

    let currentEndpoint: string | null = null;
    if (supported) {
      try {
        const reg = await navigator.serviceWorker.getRegistration('/');
        const sub = await reg?.pushManager.getSubscription();
        currentEndpoint = sub?.endpoint ?? null;
      } catch {
        currentEndpoint = null;
      }
    }

    let serverData: PushApiResponse | null = null;
    try {
      const res = await fetch('/api/push', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.ok) {
        serverData = (await res.json()) as PushApiResponse;
      }
    } catch {
      serverData = null;
    }

    // If user revoked OS browser permission, auto-clean stale subscription silently
    if (perm === 'denied' && currentEndpoint) {
      fetch('/api/push', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unsubscribe', endpoint: currentEndpoint }),
      }).catch(() => {});
      currentEndpoint = null;
    }

    setIsStandalone(standalone);
    setIsIos(ios);
    setPushSupported(supported);
    setPermissionState(perm);
    setLocalEndpoint(currentEndpoint);
    if (serverData?.ok) {
      if (serverData.vapidPublicKey) setVapidPublicKey(serverData.vapidPublicKey);
      if (serverData.preferences) setPrefs(serverData.preferences);
      if (serverData.devices) setDevices(serverData.devices);
    }
    setMounted(true);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(async () => {
      if (!active) return;
      await syncState();
    });
    return () => {
      active = false;
    };
  }, [syncState]);

  const isThisDeviceSubscribed = Boolean(
    localEndpoint &&
      prefs.enabled &&
      devices.some((d) => d.endpoint === localEndpoint && d.active),
  );

  async function handleEnableThisDevice() {
    setFeedback(null);

    if (isIos && !isStandalone) {
      setShowIosGuide(true);
      setFeedback({
        kind: 'info',
        text: 'iPhone / iPad 請先點選 Safari 下方「分享」→「加入主畫面」，從桌面打開 ACCSYS 後即可開啟手機推播。',
      });
      return;
    }

    if (!pushSupported) {
      setFeedback({
        kind: 'info',
        text: '目前瀏覽器環境不支援 Web Push（若使用 iPhone，請先「加入主畫面」再開啟）。',
      });
      return;
    }

    if (!vapidPublicKey) {
      setFeedback({ kind: 'err', text: '尚未取得伺服器推播金鑰，請重新整理頁面再試。' });
      return;
    }

    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      setPermissionState(perm);
      if (perm !== 'granted') {
        setFeedback({
          kind: 'info',
          text: '未授權通知權限，系統不會發送任何推播打擾您。若日後想開啟，請於瀏覽器或手機網站設定允許通知。',
        });
        return;
      }

      let reg = await navigator.serviceWorker.getRegistration('/');
      if (!reg) {
        reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      }
      await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        });
      }

      const p256dh = arrayBufferToBase64Url(sub.getKey('p256dh'));
      const auth = arrayBufferToBase64Url(sub.getKey('auth'));

      const res = await fetch('/api/push', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'subscribe',
          endpoint: sub.endpoint,
          p256dh,
          auth,
          deviceLabel: detectDeviceLabel(),
        }),
      });
      const json = (await res.json()) as PushApiResponse;
      if (!res.ok || !json.ok) {
        throw new Error(json.error || '開啟推播失敗');
      }

      setLocalEndpoint(sub.endpoint);
      if (json.preferences) setPrefs(json.preferences);
      if (json.devices) setDevices(json.devices);
      setFeedback({
        kind: 'ok',
        text: '已開啟本裝置推播通知（預設僅通知需您處理的待辦，且 20:00–08:00 自動靜音勿擾）。',
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '開啟推播失敗，請稍後再試。',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDisableThisDevice() {
    setFeedback(null);
    setBusy(true);
    try {
      let endpointToRemove = localEndpoint;
      if (pushSupported) {
        const reg = await navigator.serviceWorker.getRegistration('/');
        const sub = await reg?.pushManager.getSubscription();
        if (sub) {
          endpointToRemove = sub.endpoint;
          await sub.unsubscribe().catch(() => {});
        }
      }

      const res = await fetch('/api/push', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'unsubscribe',
          endpoint: endpointToRemove ?? '',
        }),
      });
      const json = (await res.json()) as PushApiResponse;
      setLocalEndpoint(null);
      if (json.preferences) setPrefs(json.preferences);
      if (json.devices) setDevices(json.devices);
      setFeedback({
        kind: 'ok',
        text: '已關閉此裝置的推播通知，系統不會再發送推播至此裝置。',
      });
    } catch {
      setFeedback({ kind: 'err', text: '關閉推播時發生錯誤，請稍後再試。' });
    } finally {
      setBusy(false);
    }
  }

  async function handleDisableAllDevices() {
    setFeedback(null);
    setBusy(true);
    try {
      if (pushSupported) {
        const reg = await navigator.serviceWorker.getRegistration('/');
        const sub = await reg?.pushManager.getSubscription();
        if (sub) {
          await sub.unsubscribe().catch(() => {});
        }
      }

      const res = await fetch('/api/push', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disable_all' }),
      });
      const json = (await res.json()) as PushApiResponse;
      setLocalEndpoint(null);
      if (json.preferences) setPrefs(json.preferences);
      if (json.devices) setDevices(json.devices);
      setFeedback({
        kind: 'ok',
        text: '已一鍵關閉您名下所有裝置的推播通知。',
      });
    } catch {
      setFeedback({ kind: 'err', text: '停用所有裝置時發生錯誤，請稍後再試。' });
    } finally {
      setBusy(false);
    }
  }

  async function handlePatchPreferences(patch: Partial<PushPreferences>) {
    setFeedback(null);
    const optimistic = { ...prefs, ...patch };
    setPrefs(optimistic);
    try {
      const res = await fetch('/api/push', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = (await res.json()) as PushApiResponse;
      if (res.ok && json.ok && json.preferences) {
        setPrefs(json.preferences);
      }
    } catch {
      // Revert on failure
      await syncState();
    }
  }

  async function handleSendTestPush() {
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch('/api/push', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test' }),
      });
      const json = (await res.json()) as PushApiResponse;
      if (!res.ok || !json.ok) {
        setFeedback({ kind: 'err', text: json.error || '測試推播發送失敗' });
        return;
      }
      if ((json.delivered ?? 0) > 0) {
        setFeedback({
          kind: 'ok',
          text: `已成功發送測試推播至 ${json.delivered} 台裝置！請查看手機／桌面通知列。`,
        });
      } else {
        setFeedback({
          kind: 'info',
          text: '目前沒有連線中的推播裝置，請先點選「開啟此裝置推播」。',
        });
      }
    } catch {
      setFeedback({ kind: 'err', text: '測試推播發送失敗，請稍後再試。' });
    } finally {
      setBusy(false);
    }
  }

  async function handleInstallApp() {
    if (installPrompt) {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice.catch(() => null);
      if (choice?.outcome === 'accepted') {
        setDeferredInstallPrompt(null);
      }
      return;
    }
    setShowIosGuide((v) => !v);
  }

  if (variant === 'compact') {
    return (
      <div className="border-b border-slate-100 px-4 py-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-td-blue-dark">手機／桌面推播通知</span>
              {mounted && (
                <span className={isThisDeviceSubscribed ? 'badge-approved' : 'badge-withdrawn'}>
                  {isThisDeviceSubscribed ? '此裝置已開啟' : '已關閉'}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-td-muted">
              {isThisDeviceSubscribed
                ? prefs.quietHoursEnabled
                  ? `僅重要待辦 · ${formatHour(prefs.quietStartHour)}–${formatHour(prefs.quietEndHour)} 自動勿擾`
                  : '即時接收簽核待辦提醒，隨時可一鍵關閉'
                : '預設不打擾；開啟後輪到您簽核才會通知'}
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={isThisDeviceSubscribed}
            aria-label="切換此裝置推播通知"
            disabled={!mounted || busy}
            onClick={() =>
              isThisDeviceSubscribed ? handleDisableThisDevice() : handleEnableThisDevice()
            }
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 disabled:opacity-50 ${
              isThisDeviceSubscribed ? 'bg-td-blue' : 'bg-slate-300'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                isThisDeviceSubscribed ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {feedback && (
          <p
            className={`mt-2 rounded-md border px-2.5 py-1.5 text-[11px] leading-4 ${
              feedback.kind === 'err'
                ? 'border-red-200 bg-red-50 text-red-700'
                : feedback.kind === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-blue-200 bg-blue-50/70 text-td-blue-dark'
            }`}
          >
            {feedback.text}
          </p>
        )}

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/notifications"
            onClick={onNavigate}
            className="font-semibold text-td-blue hover:underline"
          >
            推播過濾與勿擾設定 →
          </Link>

          {mounted && !isStandalone && (installPrompt || isIos) && (
            <button
              type="button"
              onClick={handleInstallApp}
              className="inline-flex items-center gap-1 rounded border border-td-border bg-[#F8FAFC] px-2 py-1 text-[11px] font-semibold text-td-blue-dark transition hover:border-td-blue hover:bg-white hover:text-td-blue"
            >
              {installPrompt ? '📲 安裝到手機桌面' : '📲 iPhone 加入主畫面教學'}
            </button>
          )}
        </div>

        {showIosGuide && !isStandalone && (
          <div className="mt-2 rounded-md border border-slate-200 bg-[#F8FAFC] p-2.5 text-[11px] leading-4 text-td-blue-dark">
            <p className="font-semibold">免上架安裝為 iPhone / iPad 全螢幕 App：</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-td-muted">
              <li>
                點選 Safari 瀏覽器底部（或右上角）的 <strong className="text-td-blue-dark">分享</strong> 按鈕
              </li>
              <li>
                往下滑選擇 <strong className="text-td-blue-dark">「加入主畫面」</strong>，從桌面開啟即可全螢幕操作並接收推播
              </li>
            </ol>
          </div>
        )}
      </div>
    );
  }

  // Full control card for /notifications
  return (
    <section
      aria-label="手機桌面 App 與推播勿擾設定"
      className="rounded-card border border-td-border bg-white p-4 shadow-card sm:p-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-td-blue-dark">
              手機推播通知與勿擾控制
            </h2>
            {mounted && (
              <span className={isThisDeviceSubscribed ? 'badge-approved' : 'badge-withdrawn'}>
                {isThisDeviceSubscribed ? '此裝置接收中' : '此裝置已關閉'}
              </span>
            )}
            {mounted && isStandalone && (
              <span className="badge-pending">全螢幕 App 模式</span>
            )}
          </div>
          <p className="text-xs leading-5 text-td-muted">
            預設不主動打擾。您可自由決定是否在此手機／電腦接收簽核推播，並隨時可一鍵關閉或設定下班夜間靜音。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isThisDeviceSubscribed ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={handleSendTestPush}
                className="btn-secondary !min-h-9 !px-3 text-xs"
              >
                發送測試推播
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleDisableThisDevice}
                className="rounded-md border border-red-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-50"
              >
                關閉此裝置推播
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!mounted || busy}
              onClick={handleEnableThisDevice}
              className="btn-primary !min-h-9 !px-3.5 text-xs"
            >
              開啟此裝置推播通知
            </button>
          )}

          {mounted && !isStandalone && (installPrompt || isIos) && (
            <button
              type="button"
              onClick={handleInstallApp}
              className="btn-secondary !min-h-9 !px-3 text-xs"
            >
              {installPrompt ? '安裝到主畫面（App 模式）' : 'iPhone 加入主畫面說明'}
            </button>
          )}
        </div>
      </div>

      {permissionState === 'denied' && (
        <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          此瀏覽器目前已設為「封鎖通知」，系統絕不會跳出授權視窗打擾您。若日後想恢復通知，請由瀏覽器網址列鎖頭或手機系統設定開啟通知權限。
        </p>
      )}

      {showIosGuide && !isStandalone && (
        <div className="mt-3 rounded-md border border-blue-200 bg-td-blue-light/40 p-3 text-xs leading-5 text-td-blue-dark">
          <p className="font-semibold">如何在 iPhone / Android 免上架享受原生 App 體驗：</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-td-muted">
            <li>
              <strong className="text-td-blue-dark">iPhone / iPad (Safari)：</strong>點選下方工具列的「分享」圖示 → 點選「加入主畫面」→ 從手機桌面點開 ACCSYS 圖示（全螢幕無網址列，且支援鎖定畫面簽核推播）。
            </li>
            <li>
              <strong className="text-td-blue-dark">Android (Chrome)：</strong>點選右上角選單「安裝應用程式」或「加到主畫面」即可。
            </li>
          </ul>
        </div>
      )}

      {feedback && (
        <p
          role="status"
          className={`mt-3 rounded-md border px-3 py-2 text-xs ${
            feedback.kind === 'err'
              ? 'border-red-200 bg-red-50 text-red-700'
              : feedback.kind === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-blue-200 bg-blue-50/70 text-td-blue-dark'
          }`}
        >
          {feedback.text}
        </p>
      )}

      {/* Anti-spam category & quiet-hours filters */}
      <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-3.5 md:grid-cols-3">
        <label className="flex cursor-pointer items-start justify-between gap-3 rounded-md border border-slate-200/90 bg-[#F8FAFC] p-3">
          <div className="min-w-0">
            <span className="block text-xs font-semibold text-td-blue-dark">
              重要待辦提醒
            </span>
            <span className="mt-0.5 block text-[11px] leading-4 text-td-muted">
              輪到您簽核、單據被退回需修改、待用印作業時通知
            </span>
          </div>
          <input
            type="checkbox"
            checked={prefs.notifyActionRequired}
            onChange={(e) => handlePatchPreferences({ notifyActionRequired: e.target.checked })}
            className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-td-blue focus:ring-td-blue"
          />
        </label>

        <label className="flex cursor-pointer items-start justify-between gap-3 rounded-md border border-slate-200/90 bg-[#F8FAFC] p-3">
          <div className="min-w-0">
            <span className="block text-xs font-semibold text-td-blue-dark">
              一般進度知會（預設關閉）
            </span>
            <span className="mt-0.5 block text-[11px] leading-4 text-td-muted">
              單據已核准完成、已完成用印等知會訊息，不勾選可避免打擾
            </span>
          </div>
          <input
            type="checkbox"
            checked={prefs.notifyGeneralUpdates}
            onChange={(e) => handlePatchPreferences({ notifyGeneralUpdates: e.target.checked })}
            className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-td-blue focus:ring-td-blue"
          />
        </label>

        <div className="rounded-md border border-slate-200/90 bg-[#F8FAFC] p-3">
          <label className="flex cursor-pointer items-start justify-between gap-3">
            <div className="min-w-0">
              <span className="block text-xs font-semibold text-td-blue-dark">
                下班／夜間自動勿擾
              </span>
              <span className="mt-0.5 block text-[11px] leading-4 text-td-muted">
                勿擾時段只留站內紀錄，手機絕不響鈴震動
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.quietHoursEnabled}
              onChange={(e) => handlePatchPreferences({ quietHoursEnabled: e.target.checked })}
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-td-blue focus:ring-td-blue"
            />
          </label>

          {prefs.quietHoursEnabled && (
            <div className="mt-2 flex items-center gap-1.5 text-xs text-td-blue-dark">
              <span className="text-[11px] text-td-muted">靜音：</span>
              <select
                aria-label="勿擾開始時間"
                value={prefs.quietStartHour}
                onChange={(e) =>
                  handlePatchPreferences({ quietStartHour: Number(e.target.value) })
                }
                className="rounded border border-[#CBD5E1] bg-white px-2 py-0.5 font-mono text-xs"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {formatHour(h)}
                  </option>
                ))}
              </select>
              <span className="text-td-muted">～</span>
              <select
                aria-label="勿擾結束時間"
                value={prefs.quietEndHour}
                onChange={(e) =>
                  handlePatchPreferences({ quietEndHour: Number(e.target.value) })
                }
                className="rounded border border-[#CBD5E1] bg-white px-2 py-0.5 font-mono text-xs"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {formatHour(h)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Multi-device overview & 1-tap global turn-off */}
      {mounted && (devices.length > 0 || prefs.enabled) && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-1.5 text-td-muted">
            <span>目前已啟用推播裝置（{devices.length} 台）：</span>
            {devices.map((d) => (
              <span
                key={d.id}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-td-blue-dark"
              >
                {d.deviceLabel}
                {d.endpoint === localEndpoint ? '（本機）' : ''}
              </span>
            ))}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleDisableAllDevices}
            className="text-xs font-semibold text-red-700 hover:underline disabled:opacity-50"
          >
            一鍵停用我名下全部裝置推播
          </button>
        </div>
      )}
    </section>
  );
}
