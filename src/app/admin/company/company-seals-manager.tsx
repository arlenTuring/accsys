'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { confirmDialog } from '@/app/components/dialog';
import {
  createCompanySealAction,
  deleteCompanySealAction,
  updateCompanySealAction,
} from '@/lib/signatures/actions';
import {
  COMPANY_SEAL_TYPE_MAP,
  COMPANY_SEAL_TYPE_PRESETS,
  type CompanySealTypeCode,
} from '@/lib/signatures/constants';
import { processImageSourceToCroppedPng } from '@/lib/signatures/image-processing';
import type { CompanySealItem } from '@/lib/signatures/service';

const CHECKERBOARD_BG = {
  backgroundImage:
    'linear-gradient(45deg, #f1f5f9 25%, transparent 25%), linear-gradient(-45deg, #f1f5f9 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #f1f5f9 75%), linear-gradient(-45deg, transparent 75%, #f1f5f9 75%)',
  backgroundSize: '12px 12px',
  backgroundPosition: '0 0, 0 6px, 6px -6px, -6px 0px',
};

export function CompanySealsManager({
  initialSeals,
}: {
  initialSeals: CompanySealItem[];
}) {
  const [seals, setSeals] = useState<CompanySealItem[]>(initialSeals);
  const [prevInitialSeals, setPrevInitialSeals] = useState(initialSeals);
  if (prevInitialSeals !== initialSeals) {
    setPrevInitialSeals(initialSeals);
    setSeals(initialSeals);
  }
  const [adding, setAdding] = useState(false);

  // Add form state
  const [sealType, setSealType] = useState<CompanySealTypeCode>('registration_seal');
  const [name, setName] = useState<string>(COMPANY_SEAL_TYPE_PRESETS[0].defaultName);
  const [widthMm, setWidthMm] = useState<string>(String(COMPANY_SEAL_TYPE_PRESETS[0].widthMm));
  const [heightMm, setHeightMm] = useState<string>(String(COMPANY_SEAL_TYPE_PRESETS[0].heightMm));
  const [autoStampInternalForms, setAutoStampInternalForms] = useState(false);

  // Image upload & background removal state
  const [rawImageSrc, setRawImageSrc] = useState<string | null>(null);
  const [removeBg, setRemoveBg] = useState(true);
  const [threshold, setThreshold] = useState(226);
  const [processedImage, setProcessedImage] = useState<{
    dataUrl: string;
    widthPx: number;
    heightPx: number;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reauthUrl, setReauthUrl] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const handleActionFailure = (res: { error: string; code?: string; reauthUrl?: string }) => {
    setError(res.error);
    if (res.code === 'reauth_required') {
      const target = res.reauthUrl || '/auth/google?returnTo=%2Fadmin%2Fcompany';
      setReauthUrl(target);
      window.location.assign(target);
    } else {
      setReauthUrl(null);
    }
  };

  useEffect(() => {
    if (!rawImageSrc) return;
    let cancelled = false;
    processImageSourceToCroppedPng(rawImageSrc, {
      mode: 'seal',
      threshold,
      removeBackground: removeBg,
    })
      .then((res) => {
        if (!cancelled) {
          setProcessedImage(res);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setProcessedImage(null);
          setError(err instanceof Error ? err.message : '印章去背處理失敗');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [rawImageSrc, removeBg, threshold]);

  const handleSelectSealType = (nextType: CompanySealTypeCode) => {
    setSealType(nextType);
    const preset = COMPANY_SEAL_TYPE_MAP[nextType];
    if (preset) {
      setName(preset.defaultName);
      setWidthMm(String(preset.widthMm));
      setHeightMm(String(preset.heightMm));
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);

    if (!processedImage) {
      setError('請先上傳印章圖片（支援白紙蓋章照片自動去背或透明 PNG）');
      return;
    }

    const w = Number(widthMm);
    const h = Number(heightMm);
    if (!Number.isFinite(w) || w < 5 || w > 120 || !Number.isFinite(h) || h < 5 || h > 120) {
      setError('物理寬度與高度須介於 5mm 至 120mm 之間');
      return;
    }

    setBusy(true);
    const res = await createCompanySealAction({
      name,
      sealType,
      widthMm: w,
      heightMm: h,
      imageDataUrl: processedImage.dataUrl,
      autoStampInternalForms,
    });
    setBusy(false);

    if (!res.ok) {
      handleActionFailure(res);
      return;
    }

    setSeals((prev) => [...prev, res.seal]);
    setAdding(false);
    setRawImageSrc(null);
    setProcessedImage(null);
    setAutoStampInternalForms(false);
    setMessage(`已新增公司印章「${res.seal.name}」（${res.seal.widthMm}×${res.seal.heightMm}mm）`);
  };

  const handleTogglePatch = async (
    seal: CompanySealItem,
    patch: { active?: boolean; autoStampInternalForms?: boolean },
  ) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    const res = await updateCompanySealAction({
      sealId: seal.id,
      ...patch,
    });
    setBusy(false);
    if (!res.ok) {
      handleActionFailure(res);
      return;
    }
    setSeals((prev) => prev.map((s) => (s.id === seal.id ? res.seal : s)));
  };

  const handleDelete = async (seal: CompanySealItem) => {
    const ok = await confirmDialog({
      title: '刪除此公司印章？',
      message: `確定要從公司印鑑庫移除「${seal.name}（${seal.sealTypeLabel}）」嗎？`,
      confirmLabel: '確定刪除',
      tone: 'danger',
    });
    if (!ok) return;

    setBusy(true);
    setError(null);
    setMessage(null);
    const res = await deleteCompanySealAction(seal.id);
    setBusy(false);
    if (!res.ok) {
      handleActionFailure(res);
      return;
    }
    setSeals((prev) => prev.filter((s) => s.id !== seal.id));
    setMessage(`已刪除「${seal.name}」`);
  };

  // Preview scale: 2.2 px per mm so 30mm = 66px on screen
  const previewW = Math.min(180, Math.max(20, (Number(widthMm) || 30) * 2.2));
  const previewH = Math.min(140, Math.max(20, (Number(heightMm) || 30) * 2.2));

  return (
    <section className="card space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-td-blue-dark">
            公司印鑑庫（電子用印與實體尺寸設定）
          </h2>
          <p className="mt-1 text-xs leading-5 text-td-muted">
            上傳白紙蓋章照自動去背，依 mm 1:1 比例套印。
          </p>
        </div>
        {!adding && (
          <button
            type="button"
            onClick={() => {
              setAdding(true);
              setError(null);
              setMessage(null);
            }}
            className="btn-primary !min-h-9 !px-3.5 text-xs"
          >
            + 新增公司印章
          </button>
        )}
      </div>

      {error && (
        <p className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
          {error}
          {reauthUrl && (
            <>
              {' '}
              <a className="font-semibold underline" href={reauthUrl}>
                前往 Google 重新登入
              </a>
            </>
          )}
        </p>
      )}
      {message && (
        <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-[#047857]">
          {message}
        </p>
      )}

      {/* Add Seal Form */}
      {adding && (
        <form
          onSubmit={handleCreate}
          className="space-y-4 rounded-xl border border-td-blue/30 bg-td-subtle p-4"
        >
          <div className="flex items-center justify-between border-b border-td-border pb-2.5">
            <h3 className="text-sm font-semibold text-td-blue-dark">新增公司印鑑</h3>
            <button
              type="button"
              onClick={() => {
                setAdding(false);
                setRawImageSrc(null);
                setProcessedImage(null);
              }}
              className="text-xs font-medium text-td-muted hover:text-td-blue-dark"
            >
              取消
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-3">
              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-td-blue-dark">印鑑種類</span>
                <select
                  value={sealType}
                  onChange={(e) => handleSelectSealType(e.target.value as CompanySealTypeCode)}
                  className="base-select h-9 w-full rounded-md border border-td-border-strong bg-white px-3 text-base md:text-xs text-td-blue-dark"
                >
                  {COMPANY_SEAL_TYPE_PRESETS.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.label}（標準 {p.widthMm}×{p.heightMm}mm）
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-td-blue-dark">印章顯示名稱</span>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={60}
                  required
                  placeholder="例如：公司大章、統一發票專用章"
                  className="h-9 w-full rounded-md border border-td-border-strong bg-white px-3 text-base md:text-xs text-td-blue-dark"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-td-blue-dark">實際寬度（mm）</span>
                  <input
                    type="number"
                    step="0.5"
                    min={5}
                    max={120}
                    value={widthMm}
                    onChange={(e) => setWidthMm(e.target.value)}
                    required
                    className="h-9 w-full rounded-md border border-td-border-strong bg-white px-3 font-mono tabular-nums text-base md:text-xs text-td-blue-dark"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-td-blue-dark">實際高度（mm）</span>
                  <input
                    type="number"
                    step="0.5"
                    min={5}
                    max={120}
                    value={heightMm}
                    onChange={(e) => setHeightMm(e.target.value)}
                    required
                    className="h-9 w-full rounded-md border border-td-border-strong bg-white px-3 font-mono tabular-nums text-base md:text-xs text-td-blue-dark"
                  />
                </label>
              </div>

              <label className="flex items-start gap-2 rounded-md border border-td-border bg-white p-2.5 text-xs">
                <input
                  type="checkbox"
                  checked={autoStampInternalForms}
                  onChange={(e) => setAutoStampInternalForms(e.target.checked)}
                  className="mt-0.5 rounded border-td-border-strong text-td-blue"
                />
                <span>
                  <strong className="font-semibold text-td-blue-dark">
                    內部單據簽核完成後自動加蓋於可列印紙本
                  </strong>
                  <span className="mt-0.5 block text-td-muted">
                    勾選後，當請購、採購、報支等內部單據「全部簽核核准」時，列印紙本簽核區將自動蓋上此章。
                  </span>
                </span>
              </label>
            </div>

            {/* Upload + Live Background Removal & Physical Scale Preview */}
            <div className="flex flex-col justify-between space-y-3 rounded-lg border border-td-border bg-white p-3.5">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="btn-secondary !min-h-8 cursor-pointer !px-3 !py-1 text-xs">
                    <span>選擇印章圖片／白紙蓋章照</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = () => {
                          if (typeof reader.result === 'string') {
                            setRawImageSrc(reader.result);
                          }
                        };
                        reader.readAsDataURL(file);
                      }}
                    />
                  </label>

                  <label className="inline-flex items-center gap-1.5 text-xs font-medium text-td-blue-dark">
                    <input
                      type="checkbox"
                      checked={removeBg}
                      onChange={(e) => setRemoveBg(e.target.checked)}
                      className="rounded border-td-border-strong text-td-blue"
                    />
                    自動去白底留印泥
                  </label>
                </div>

                {rawImageSrc && removeBg && (
                  <label className="flex items-center justify-between gap-2 text-xs text-td-muted">
                    <span>白紙去背靈敏度</span>
                    <input
                      type="range"
                      min={175}
                      max={248}
                      value={threshold}
                      onChange={(e) => setThreshold(Number(e.target.value))}
                      className="w-36 accent-td-blue"
                    />
                  </label>
                )}
              </div>

              {processedImage ? (
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-td-muted">去背透明底檢視</p>
                    <div
                      style={CHECKERBOARD_BG}
                      className="flex h-32 items-center justify-center rounded-md border border-td-border p-2"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={processedImage.dataUrl}
                        alt="去背預覽"
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-td-muted">
                      紙本比例預覽（{widthMm}×{heightMm}mm）
                    </p>
                    <div className="flex h-32 items-center justify-center rounded-md border border-td-border bg-white p-2">
                      <div
                        style={{ width: `${previewW}px`, height: `${previewH}px` }}
                        className="flex items-center justify-center border border-dashed border-td-border-strong"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={processedImage.dataUrl}
                          alt="紙本比例預覽"
                          className="h-full w-full object-contain mix-blend-multiply"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex h-32 items-center justify-center rounded-md border border-dashed border-td-border bg-td-subtle px-4 text-center text-xs text-td-muted">
                  支援直接將實體印章蓋在白紙上拍照上傳，系統會自動去背、裁除四周留白並轉為高解析透明印鑑。
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-td-border pt-3">
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="btn-secondary !min-h-8 !px-3.5 text-xs"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busy || !processedImage}
              className="btn-primary !min-h-8 !px-4 text-xs disabled:opacity-50"
            >
              {busy ? '儲存中…' : '儲存至公司印鑑庫'}
            </button>
          </div>
        </form>
      )}

      {/* Existing Seals Grid */}
      {seals.length === 0 ? (
        <div className="rounded-lg border border-dashed border-td-border bg-td-subtle px-4 py-8 text-center text-sm text-td-muted">
          尚未建立公司印章。點擊右上角「+ 新增公司印章」即可新增公司大章、小章、發票章或合約章。
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {seals.map((seal) => (
            <div
              key={seal.id}
              className={`flex flex-col justify-between gap-3 rounded-lg border p-3.5 transition ${
                seal.active
                  ? 'border-td-border bg-white'
                  : 'border-td-border bg-td-subtle opacity-70'
              }`}
            >
              <div className="flex items-start gap-3">
                <div
                  style={CHECKERBOARD_BG}
                  className="flex h-20 w-20 shrink-0 items-center justify-center rounded-md border border-td-border p-1.5"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={seal.imageDataUrl}
                    alt={seal.name}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="truncate text-sm font-semibold text-td-blue-dark">
                      {seal.name}
                    </h3>
                    {seal.active ? (
                      <span className="badge-approved">啟用中</span>
                    ) : (
                      <span className="badge-withdrawn">已停用</span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-td-muted">{seal.sealTypeLabel}</p>
                  <p className="mt-1 font-mono text-xs font-semibold tabular-nums text-td-blue-dark">
                    實體尺寸：{seal.widthMm} × {seal.heightMm} mm
                  </p>
                </div>
              </div>

              <div className="space-y-2 border-t border-td-line pt-2.5 text-xs">
                <label className="flex cursor-pointer items-center justify-between gap-2 text-td-blue-dark">
                  <span>內部單據核准紙本自動蓋印</span>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={seal.autoStampInternalForms}
                    onChange={(e) =>
                      handleTogglePatch(seal, { autoStampInternalForms: e.target.checked })
                    }
                    className="rounded border-td-border-strong text-td-blue"
                  />
                </label>

                <div className="flex items-center justify-between pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleTogglePatch(seal, { active: !seal.active })}
                    className="btn-secondary !min-h-7 !px-2.5 !py-1 text-xs"
                  >
                    {seal.active ? '停用' : '啟用'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleDelete(seal)}
                    className="rounded-md px-2.5 py-1 text-xs font-medium text-red-600 transition hover:bg-red-50"
                  >
                    刪除
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
