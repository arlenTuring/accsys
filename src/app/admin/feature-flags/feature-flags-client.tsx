'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { confirmDialog } from '@/app/components/dialog';
import {
  applySystemLicenseKey,
  resetSystemFeatureFlagsToDefault,
  toggleSystemFeatureFlag,
} from '@/lib/feature-flags/actions';
import {
  FEATURE_FLAG_DEFINITIONS,
  type FeatureFlagCategory,
  type FeatureFlagKey,
  type FeatureFlagMap,
} from '@/lib/feature-flags/definitions';
import type { VerifiedLicenseInfo } from '@/lib/feature-flags/license';
import type { FeatureFlagAuditItem } from '@/lib/feature-flags/service';
import { formatTaipeiDateTime } from '@/lib/taipei-date';

export function FeatureFlagsClient({
  initialLicense,
  initialFlags,
  initialHistory,
}: {
  initialLicense: VerifiedLicenseInfo;
  initialFlags: FeatureFlagMap;
  initialHistory: FeatureFlagAuditItem[];
}) {
  const router = useRouter();
  const [license, setLicense] = useState<VerifiedLicenseInfo>(initialLicense);
  const [flags, setFlags] = useState<FeatureFlagMap>(initialFlags);

  // License key input state
  const [licenseInput, setLicenseInput] = useState('');
  const [applyingLicense, setApplyingLicense] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);

  // Search & filter state
  const [searchKw, setSearchKw] = useState('');
  const [filterCategory, setFilterCategory] = useState<
    'ALL' | FeatureFlagCategory
  >('ALL');
  const [filterStatus, setFilterStatus] = useState<
    'ALL' | 'ENABLED' | 'DISABLED' | 'UNLICENSED'
  >('ALL');
  const [pendingKey, setPendingKey] = useState<
    FeatureFlagKey | 'RESET' | null
  >(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reauthUrl, setReauthUrl] = useState<string | null>(null);

  const licensedSet = useMemo(
    () => new Set<FeatureFlagKey>(license.licensedModules),
    [license.licensedModules]
  );

  const categories = useMemo(() => {
    const set = new Set<FeatureFlagCategory>();
    for (const d of FEATURE_FLAG_DEFINITIONS) {
      set.add(d.category);
    }
    return Array.from(set);
  }, []);

  const stats = useMemo(() => {
    const total = FEATURE_FLAG_DEFINITIONS.length;
    const licensedCount = FEATURE_FLAG_DEFINITIONS.filter((d) =>
      licensedSet.has(d.key)
    ).length;
    const unlicensedCount = total - licensedCount;
    const enabledCount = FEATURE_FLAG_DEFINITIONS.filter(
      (d) => flags[d.key]
    ).length;
    const disabledCount = total - enabledCount;
    return {
      total,
      licensedCount,
      unlicensedCount,
      enabledCount,
      disabledCount,
    };
  }, [flags, licensedSet]);

  const filteredDefs = useMemo(() => {
    const kw = searchKw.trim().toLowerCase();
    return FEATURE_FLAG_DEFINITIONS.filter((def) => {
      if (filterCategory !== 'ALL' && def.category !== filterCategory) {
        return false;
      }
      const isEnabled = Boolean(flags[def.key]);
      const isLicensed = licensedSet.has(def.key);
      if (filterStatus === 'ENABLED' && !isEnabled) return false;
      if (filterStatus === 'DISABLED' && isEnabled) return false;
      if (filterStatus === 'UNLICENSED' && isLicensed) return false;

      if (kw) {
        const hay = `${def.key} ${def.title} ${def.category} ${def.description} ${def.affectedRoutes.join(' ')}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [flags, licensedSet, searchKw, filterCategory, filterStatus]);

  const groupedDefs = useMemo(() => {
    const groups = new Map<
      FeatureFlagCategory,
      typeof FEATURE_FLAG_DEFINITIONS
    >();
    for (const def of filteredDefs) {
      const list = groups.get(def.category) ?? [];
      list.push(def);
      groups.set(def.category, list);
    }
    return Array.from(groups.entries());
  }, [filteredDefs]);

  const handleApplyLicenseKey = async () => {
    setErrorMsg(null);
    setReauthUrl(null);
    setBannerMsg(null);
    const targetKey = licenseInput.trim();
    if (!targetKey) {
      setErrorMsg('請先貼上由授權中心簽發的系統授權碼（ACCSYS-LIC-...）');
      return;
    }

    setApplyingLicense(true);
    const res = await applySystemLicenseKey({ licenseKey: targetKey });
    setApplyingLicense(false);

    if (res.ok) {
      setLicense(res.license);
      setFlags(res.flags);
      setLicenseInput('');
      setBannerMsg(
        `已成功驗證並套用授權碼「${res.license.planName}」！本次授權有效期間為 ${res.license.startsAt} 起至 ${res.license.expiresAt === 'PERMANENT' ? '永久有效' : `${res.license.expiresAt} 止`}，共授權開啟 ${res.license.licensedModules.length} 項功能模組。`
      );
      router.refresh();
    } else {
      setErrorMsg(res.error);
      if (res.code === 'reauth_required') {
        const target = res.reauthUrl || '/auth/google?returnTo=%2Fadmin%2Ffeature-flags';
        setReauthUrl(target);
        window.location.assign(target);
      }
    }
  };

  const handleToggle = async (key: FeatureFlagKey, nextEnabled: boolean) => {
    setErrorMsg(null);
    setReauthUrl(null);
    setBannerMsg(null);
    const def = FEATURE_FLAG_DEFINITIONS.find((d) => d.key === key);
    if (!def) return;

    if (nextEnabled && !licensedSet.has(key)) {
      setErrorMsg(
        `「${def.title}」未包含在目前生效的授權碼（${license.planName}）中，嚴格禁止越權開啟！請先輸入包含此功能的授權碼。`
      );
      return;
    }

    setPendingKey(key);
    const res = await toggleSystemFeatureFlag({ key, enabled: nextEnabled });
    setPendingKey(null);

    if (res.ok) {
      setFlags(res.flags);
      setLicense(res.license);
      setBannerMsg(
        `已將「${def.title}」設為【${nextEnabled ? '開啟' : '關閉'}】（左側導覽列與網址路由守衛已即時同步）`
      );
      router.refresh();
    } else {
      setErrorMsg(res.error);
      if (res.code === 'reauth_required') {
        const target = res.reauthUrl || '/auth/google?returnTo=%2Fadmin%2Ffeature-flags';
        setReauthUrl(target);
        window.location.assign(target);
      }
    }
  };

  const handleResetDefaults = async () => {
    setErrorMsg(null);
    setReauthUrl(null);
    setBannerMsg(null);
    const ok = await confirmDialog({
      title: '是否恢復為系統預設標準授權碼？',
      message: [
        '系統預設標準授權碼設定如下：',
        '• 專案助手（/tools/project-assistant）：【未授權・預設強制關閉】',
        '• 其餘 10 項系統模組與功能：【已授權・預設開啟】',
        '',
        '恢復後，任何使用者直接輸入 /tools/project-assistant 網址也將被嚴格攔截。確定要執行嗎？',
      ].join('\n'),
      confirmLabel: '確認恢復預設標準授權',
      cancelLabel: '取消',
    });
    if (!ok) return;

    setPendingKey('RESET');
    const res = await resetSystemFeatureFlagsToDefault();
    setPendingKey(null);

    if (res.ok) {
      setLicense(res.license);
      setFlags(res.flags);
      setBannerMsg(
        '已恢復系統預設標準授權碼（專案助手設為未授權關閉，其餘 10 項功能開啟）'
      );
      router.refresh();
    } else {
      setErrorMsg(res.error);
      if (res.code === 'reauth_required') {
        const target = res.reauthUrl || '/auth/google?returnTo=%2Fadmin%2Ffeature-flags';
        setReauthUrl(target);
        window.location.assign(target);
      }
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="section-title">系統管理</p>
          <h1 className="page-title">功能授權</h1>
          <p className="page-subtitle">
            設定系統授權碼與開放模組（未開放模組強制攔截網址與 API）。
          </p>
        </div>
        <button
          type="button"
          onClick={handleResetDefaults}
          disabled={pendingKey !== null || applyingLicense}
          className="rounded-lg border border-td-border-strong bg-white px-4 py-2 text-xs font-semibold text-td-body shadow-2xs transition hover:bg-td-subtle disabled:opacity-50"
        >
          {pendingKey === 'RESET'
            ? '恢復預設中…'
            : '↺ 恢復預設標準授權（專案助手關閉）'}
        </button>
      </section>

      {errorMsg && (
        <div className="flex items-center justify-between rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>
            {errorMsg}
            {reauthUrl && (
              <>
                {' '}
                <a className="font-semibold underline" href={reauthUrl}>
                  前往 Google 重新登入
                </a>
              </>
            )}
          </span>
          <button
            type="button"
            onClick={() => {
              setErrorMsg(null);
              setReauthUrl(null);
            }}
            className="text-xs font-semibold underline"
          >
            關閉
          </button>
        </div>
      )}

      {bannerMsg && (
        <div className="flex items-center justify-between rounded-md border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-3 text-sm text-[#047857]">
          <span>{bannerMsg}</span>
          <button
            type="button"
            onClick={() => setBannerMsg(null)}
            className="text-xs font-semibold underline"
          >
            關閉
          </button>
        </div>
      )}

      {/* Active License Certificate + License Input Box */}
      <section className="grid gap-4 lg:grid-cols-12">
        {/* Left 7 cols: Current Active License Card */}
        <div className="lg:col-span-7 flex flex-col justify-between rounded-card border border-td-border bg-td-blue-dark p-5 text-white shadow-card space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="rounded bg-emerald-400/20 px-2 py-0.5 text-xs font-semibold text-emerald-200 ring-1 ring-inset ring-emerald-400/40">
                授權生效中
              </span>
              <span className="text-sm font-semibold text-white">
                已開通 {stats.licensedCount} / {stats.total} 項模組
              </span>
            </div>
            {license.remainingDays !== null ? (
              <span className="rounded bg-amber-400/20 px-2 py-0.5 font-mono text-xs font-semibold text-amber-200 ring-1 ring-inset ring-amber-400/40">
                剩餘 {license.remainingDays} 天
              </span>
            ) : (
              <span className="rounded bg-white/15 px-2 py-0.5 text-xs font-semibold text-white ring-1 ring-inset ring-white/25">
                永久授權
              </span>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 rounded-md bg-white/8 p-3.5 ring-1 ring-white/15">
            <div>
              <div className="text-xs text-td-muted">生效開始日</div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
                {license.startsAt} 起
              </div>
            </div>
            <div>
              <div className="text-xs text-amber-200">到期日</div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-amber-300">
                {license.expiresAt === 'PERMANENT'
                  ? '永久有效 (PERMANENT)'
                  : `${license.expiresAt} 止`}
              </div>
            </div>
          </div>

          <div className="rounded-md bg-black/25 px-3.5 py-3 ring-1 ring-white/10">
            <div className="mb-1.5 flex items-center justify-between text-xs text-td-muted">
              <span>系統授權金鑰</span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(license.licenseKey);
                  setCopiedKey(true);
                  setTimeout(() => setCopiedKey(false), 1800);
                }}
                className="rounded bg-white/15 px-2.5 py-0.5 text-xs font-semibold text-white hover:bg-white/25"
              >
                {copiedKey ? '已複製' : '複製授權碼'}
              </button>
            </div>
            <div className="break-all font-mono text-xs font-semibold tracking-wide text-emerald-300 select-all">
              {license.licenseKey}
            </div>
          </div>
        </div>

        {/* Right 5 cols: Apply License Key Form */}
        <div className="lg:col-span-5 flex flex-col justify-between rounded-card border border-td-border bg-white p-5 shadow-card space-y-3">
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-td-blue-dark">
              更換系統授權碼
            </h3>
            <p className="text-xs leading-relaxed text-td-muted">
              貼上授權碼以更新開放模組與期限。
            </p>
            <input
              type="text"
              value={licenseInput}
              onChange={(e) => {
                setLicenseInput(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="例如：ACCSYS-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
              aria-label="系統授權碼輸入框"
              className="h-9 w-full rounded-md border border-td-border-strong bg-white px-3 py-1.5 font-mono text-xs text-td-blue-dark focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/20"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            {licenseInput.trim() && (
              <button
                type="button"
                onClick={() => setLicenseInput('')}
                className="btn-secondary text-xs"
              >
                清除
              </button>
            )}
            <button
              type="button"
              disabled={applyingLicense || !licenseInput.trim()}
              onClick={() => void handleApplyLicenseKey()}
              className="btn-primary text-xs"
            >
              {applyingLicense ? '驗證中…' : '套用授權碼'}
            </button>
          </div>
        </div>
      </section>

      {/* Search & Filters */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-td-border bg-white p-3.5 shadow-card">
        <div className="flex flex-wrap items-center gap-2.5 text-sm">
          <input
            type="search"
            value={searchKw}
            onChange={(e) => setSearchKw(e.target.value)}
            placeholder="搜尋功能名稱、說明或受保護路由…"
            className="h-9 w-64 rounded-md border border-td-border-strong bg-white px-3 py-1.5 text-xs text-td-blue-dark focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/20"
          />
          <select
            value={filterCategory}
            onChange={(e) =>
              setFilterCategory(e.target.value as 'ALL' | FeatureFlagCategory)
            }
            aria-label="篩選功能分類"
            className="rounded-lg border border-td-border-strong bg-white px-3 py-1.5 text-sm"
          >
            <option value="ALL">全部分類（共 {categories.length} 類）</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
          <select
            value={filterStatus}
            onChange={(e) =>
              setFilterStatus(
                e.target.value as
                  | 'ALL'
                  | 'ENABLED'
                  | 'DISABLED'
                  | 'UNLICENSED'
              )
            }
            aria-label="篩選授權與開關狀態"
            className="rounded-lg border border-td-border-strong bg-white px-3 py-1.5 text-sm"
          >
            <option value="ALL">全部功能（{stats.total}）</option>
            <option value="ENABLED">開啟中（{stats.enabledCount}）</option>
            <option value="DISABLED">
              已關閉／含未授權（{stats.disabledCount}）
            </option>
            <option value="UNLICENSED">
              未獲授權碼開通（{stats.unlicensedCount}）
            </option>
          </select>
        </div>
        <span className="text-xs text-td-muted">
          顯示 {filteredDefs.length} / {FEATURE_FLAG_DEFINITIONS.length} 項功能
        </span>
      </section>

      {/* Feature Flags Grouped List */}
      <div className="space-y-5">
        {groupedDefs.map(([category, items]) => (
          <section
            key={category}
            className="overflow-hidden rounded-xl border border-td-border bg-white shadow-2xs"
          >
            <div className="flex items-center justify-between border-b border-td-line bg-td-subtle/80 px-5 py-3">
              <h2 className="text-sm font-bold text-td-blue-dark">{category}</h2>
              <span className="text-xs text-td-muted">
                共 {items.length} 項功能
              </span>
            </div>

            <div className="divide-y divide-td-line">
              {items.map((def) => {
                const isLicensed = licensedSet.has(def.key);
                const isEnabled = isLicensed && Boolean(flags[def.key]);
                const isBusy = pendingKey === def.key;

                return (
                  <div
                    key={def.key}
                    className={`flex flex-wrap items-center justify-between gap-4 px-5 py-4 transition ${
                      !isLicensed
                        ? 'bg-rose-50/35'
                        : !isEnabled
                          ? 'bg-amber-50/25'
                          : 'hover:bg-td-subtle/70'
                    }`}
                  >
                    <div className="min-w-[260px] flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-td-ink">
                          {def.title}
                        </span>
                        {isLicensed ? (
                          <span className="badge-approved">
                            授權已開通（至{' '}
                            {license.expiresAt === 'PERMANENT'
                              ? '永久'
                              : license.expiresAt}
                            ）
                          </span>
                        ) : (
                          <span className="badge-returned">
                            未獲授權・鎖定關閉
                          </span>
                        )}
                        <span className="badge-withdrawn">
                          {def.defaultEnabled ? '預設開啟' : '預設關閉'}
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-td-muted">
                        {def.description}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="text-xs font-semibold text-td-muted">
                          受保護路由：
                        </span>
                        {def.affectedRoutes.map((route) => (
                          <code
                            key={route}
                            className="rounded bg-td-line px-1.5 py-0.5 font-mono text-xs text-td-blue-dark"
                          >
                            {route}
                          </code>
                        ))}
                      </div>
                    </div>

                    {/* Right Side Switch Control */}
                    <div className="flex items-center gap-3">
                      {!isLicensed ? (
                        <span className="badge-returned">
                          需更新授權碼開通
                        </span>
                      ) : (
                        <>
                          <span
                            className={`rounded-full px-2.5 py-1 text-xs font-bold ${
                              isEnabled
                                ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                                : 'bg-slate-200 text-td-body'
                            }`}
                          >
                            {isEnabled ? '● 已開啟' : '○ 已手動關閉'}
                          </span>

                          <button
                            type="button"
                            role="switch"
                            aria-checked={isEnabled}
                            aria-label={`切換 ${def.title}`}
                            disabled={isBusy}
                            onClick={() =>
                              void handleToggle(def.key, !isEnabled)
                            }
                            className={`relative inline-flex h-7 w-13 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none disabled:opacity-50 ${
                              isEnabled ? 'bg-emerald-600' : 'bg-slate-300'
                            }`}
                          >
                            <span
                              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
                                isEnabled ? 'translate-x-6' : 'translate-x-0.5'
                              }`}
                            />
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleToggle(def.key, !isEnabled)
                            }
                            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                              isEnabled
                                ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                            }`}
                          >
                            {isBusy
                              ? '處理中…'
                              : isEnabled
                                ? '暫時關閉'
                                : '重新開啟'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {/* Audit History Section */}
      {initialHistory.length > 0 && (
        <section className="rounded-xl border border-td-border bg-white p-5 shadow-2xs space-y-3">
          <h2 className="text-sm font-bold text-td-blue-dark">
            最近授權碼套用與功能開關變更紀錄
          </h2>
          <div className="overflow-x-auto rounded-lg border border-td-line">
            <table className="w-full text-xs">
              <thead className="bg-td-subtle text-td-muted">
                <tr className="border-b text-left">
                  <th className="px-3 py-2 font-semibold">變更時間</th>
                  <th className="px-3 py-2 font-semibold">操作人員</th>
                  <th className="px-3 py-2 font-semibold">變更內容</th>
                  <th className="px-3 py-2 font-semibold">狀態</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-td-line">
                {initialHistory.map((item) => (
                  <tr key={item.id}>
                    <td className="px-3 py-2 font-mono text-td-muted whitespace-nowrap">
                      {formatTaipeiDateTime(item.occurredAt)}
                    </td>
                    <td className="px-3 py-2 font-medium text-td-ink whitespace-nowrap">
                      {item.actorName}
                    </td>
                    <td className="px-3 py-2 text-td-ink">
                      {item.changedTitle}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {item.actionType === 'LICENSE_APPLIED' ? (
                        <span className="badge-pending">
                          套用授權碼
                        </span>
                      ) : item.enabled === null ? (
                        <span className="rounded bg-td-line px-2 py-0.5 font-medium text-td-body">
                          恢復預設標準授權
                        </span>
                      ) : item.enabled ? (
                        <span className="rounded bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
                          已開啟
                        </span>
                      ) : (
                        <span className="rounded bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                          已關閉
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
