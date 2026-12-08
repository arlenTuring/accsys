'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createMySignatureAction, listMySignaturesAction } from '@/lib/signatures/actions';
import type { EmployeeSignatureItem } from '@/lib/signatures/service';
import { DEFAULT_INK_COLOR } from './types';

export type InkPoint = {
  x: number;
  y: number;
};

export type InkStroke = {
  points: InkPoint[];
  color: string;
  width: number;
};

export type CroppedHandwritingResult = {
  dataUrl: string;
  widthPx: number;
  heightPx: number;
};

export type SavedSignatureItem = {
  id: string;
  dataUrl: string;
  widthPx: number;
  heightPx: number;
  createdAt: string;
};

export const PAD_LOGICAL_WIDTH = 640;
export const PAD_LOGICAL_HEIGHT = 240;
const EXPORT_DPI_SCALE = 3;
const SAVED_SIGNATURES_STORAGE_KEY = 'accsys_pdf_saved_signatures_v1';
const MAX_SAVED_SIGNATURES = 6;

const INK_COLOR_PRESETS = [
  { label: '墨黑', value: '#111111' },
  { label: '深藍簽名', value: '#0F2D5C' },
  { label: '藍筆', value: '#1B6FD1' },
  { label: '紅筆', value: '#DC2626' },
] as const;

const STROKE_WIDTH_OPTIONS = [
  { label: '細', value: 2 },
  { label: '適中', value: 3.5 },
  { label: '粗', value: 5.5 },
  { label: '特粗', value: 8 },
] as const;

export type BoundingBox = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

/**
 * Compute tight bounding box around drawn ink strokes in logical canvas coordinates.
 */
export function computeStrokesBoundingBox(
  strokes: readonly InkStroke[],
  canvasWidth = PAD_LOGICAL_WIDTH,
  canvasHeight = PAD_LOGICAL_HEIGHT,
  paddingPx = 8
): BoundingBox | null {
  let hasPoints = false;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const stroke of strokes) {
    if (!stroke.points.length) continue;
    const halfW = Math.max(1, stroke.width / 2);
    for (const pt of stroke.points) {
      hasPoints = true;
      if (pt.x - halfW < minX) minX = pt.x - halfW;
      if (pt.y - halfW < minY) minY = pt.y - halfW;
      if (pt.x + halfW > maxX) maxX = pt.x + halfW;
      if (pt.y + halfW > maxY) maxY = pt.y + halfW;
    }
  }

  if (!hasPoints) return null;

  const clampedMinX = Math.max(0, Math.floor(minX - paddingPx));
  const clampedMinY = Math.max(0, Math.floor(minY - paddingPx));
  const clampedMaxX = Math.min(canvasWidth, Math.ceil(maxX + paddingPx));
  const clampedMaxY = Math.min(canvasHeight, Math.ceil(maxY + paddingPx));

  const width = Math.max(16, clampedMaxX - clampedMinX);
  const height = Math.max(16, clampedMaxY - clampedMinY);

  return {
    minX: clampedMinX,
    minY: clampedMinY,
    maxX: clampedMinX + width,
    maxY: clampedMinY + height,
    width,
    height,
  };
}

/**
 * Render a smooth ink stroke using midpoint quadratic Bezier interpolation.
 */
export function drawSmoothStrokeOnContext(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
  offsetX = 0,
  offsetY = 0
) {
  const pts = stroke.points;
  if (pts.length === 0) return;

  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = stroke.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(
      pts[0].x - offsetX,
      pts[0].y - offsetY,
      Math.max(1, stroke.width / 2),
      0,
      Math.PI * 2
    );
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(pts[0].x - offsetX, pts[0].y - offsetY);

  if (pts.length === 2) {
    ctx.lineTo(pts[1].x - offsetX, pts[1].y - offsetY);
    ctx.stroke();
    ctx.restore();
    return;
  }

  for (let i = 1; i < pts.length - 1; i++) {
    const curX = pts[i].x - offsetX;
    const curY = pts[i].y - offsetY;
    const nextX = pts[i + 1].x - offsetX;
    const nextY = pts[i + 1].y - offsetY;
    const midX = (curX + nextX) / 2;
    const midY = (curY + nextY) / 2;
    ctx.quadraticCurveTo(curX, curY, midX, midY);
  }

  const last = pts[pts.length - 1];
  ctx.lineTo(last.x - offsetX, last.y - offsetY);
  ctx.stroke();
  ctx.restore();
}

/**
 * Re-render strokes onto a high-DPI tightly cropped transparent PNG data URL.
 */
export function exportCroppedStrokesToDataUrl(
  strokes: readonly InkStroke[],
  canvasWidth = PAD_LOGICAL_WIDTH,
  canvasHeight = PAD_LOGICAL_HEIGHT
): CroppedHandwritingResult | null {
  const bbox = computeStrokesBoundingBox(strokes, canvasWidth, canvasHeight, 8);
  if (!bbox) return null;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = Math.max(2, Math.round(bbox.width * EXPORT_DPI_SCALE));
  outCanvas.height = Math.max(2, Math.round(bbox.height * EXPORT_DPI_SCALE));

  const ctx = outCanvas.getContext('2d');
  if (!ctx) return null;

  ctx.scale(EXPORT_DPI_SCALE, EXPORT_DPI_SCALE);
  ctx.clearRect(0, 0, bbox.width, bbox.height);

  for (const stroke of strokes) {
    drawSmoothStrokeOnContext(ctx, stroke, bbox.minX, bbox.minY);
  }

  return {
    dataUrl: outCanvas.toDataURL('image/png'),
    widthPx: bbox.width,
    heightPx: bbox.height,
  };
}

function loadSavedSignatures(): SavedSignatureItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SAVED_SIGNATURES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedSignatureItem =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as SavedSignatureItem).id === 'string' &&
        typeof (item as SavedSignatureItem).dataUrl === 'string' &&
        (item as SavedSignatureItem).dataUrl.startsWith('data:image/png')
    );
  } catch {
    return [];
  }
}

function persistSavedSignatures(items: SavedSignatureItem[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SAVED_SIGNATURES_STORAGE_KEY,
      JSON.stringify(items.slice(0, MAX_SAVED_SIGNATURES))
    );
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

/**
 * ISS-095 (複查加固): 過濾本機 `localStorage` 暫存簽名匣中已存在於伺服器 `employee_signatures` 之重複影像，
 * 避免使用者將手寫簽名同步寫回伺服器簽名庫後，在 PDF 編輯器介面出現雙重重複卡片。
 */
export function deduplicateLocalSignaturesAgainstSystem(
  localItems: readonly SavedSignatureItem[] | undefined | null,
  systemItems: readonly EmployeeSignatureItem[] | undefined | null,
): SavedSignatureItem[] {
  if (!Array.isArray(localItems) || localItems.length === 0) return [];
  const systemDataUrls = new Set(
    (systemItems ?? []).map((s) => (typeof s?.imageDataUrl === 'string' ? s.imageDataUrl.trim() : '')),
  );
  return localItems.filter(
    (item) =>
      Boolean(item) &&
      typeof item.dataUrl === 'string' &&
      item.dataUrl.startsWith('data:image/png') &&
      !systemDataUrls.has(item.dataUrl.trim()),
  );
}

/**
 * ISS-095: Sorts employee system signatures deterministically with default signature first,
 * followed by newest signatures, and filters out invalid data URLs.
 */
export function sortSystemSignaturesForPdfEditor(
  items: readonly EmployeeSignatureItem[] | undefined | null,
): EmployeeSignatureItem[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  return items
    .filter(
      (s): s is EmployeeSignatureItem =>
        Boolean(s) &&
        typeof s.id === 'string' &&
        typeof s.imageDataUrl === 'string' &&
        s.imageDataUrl.startsWith('data:image/png') &&
        Number(s.widthPx) > 0 &&
        Number(s.heightPx) > 0,
    )
    .slice()
    .sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return b.createdAt.localeCompare(a.createdAt);
    });
}

type Props = {
  open: boolean;
  initialSystemSignatures?: EmployeeSignatureItem[];
  onClose: () => void;
  onConfirm: (result: CroppedHandwritingResult) => void;
};

export function HandwritingPadModal({
  open,
  initialSystemSignatures = [],
  onClose,
  onConfirm,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pressedOutsideRef = useRef(false);
  const activeStrokeRef = useRef<InkStroke | null>(null);

  const titleId = useId();
  const customColorId = useId();
  const widthGroupName = useId();

  const [strokes, setStrokes] = useState<InkStroke[]>([]);
  const [inkColor, setInkColor] = useState(DEFAULT_INK_COLOR);
  const [strokeWidth, setStrokeWidth] = useState<number>(3.5);
  const [validationMsg, setValidationMsg] = useState<string | null>(null);
  const [systemSignatures, setSystemSignatures] = useState<EmployeeSignatureItem[]>(() =>
    sortSystemSignaturesForPdfEditor(initialSystemSignatures),
  );
  const [prevInitialSigs, setPrevInitialSigs] = useState(initialSystemSignatures);
  if (prevInitialSigs !== initialSystemSignatures) {
    setPrevInitialSigs(initialSystemSignatures);
    setSystemSignatures(sortSystemSignaturesForPdfEditor(initialSystemSignatures));
  }
  const [savedItems, setSavedItems] = useState<SavedSignatureItem[]>(() =>
    loadSavedSignatures()
  );
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setSavedItems(loadSavedSignatures());
      setValidationMsg(null);
      setStatusNotice(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listMySignaturesAction()
      .then((res) => {
        if (!cancelled && res.ok) {
          setSystemSignatures(sortSystemSignaturesForPdfEditor(res.signatures));
        }
      })
      .catch(() => {
        /* keep initialSystemSignatures fallback */
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const defaultSystemSignature = useMemo(
    () => systemSignatures.find((s) => s.isDefault) ?? systemSignatures[0] ?? null,
    [systemSignatures],
  );

  const redrawCanvas = useCallback(
    (completedStrokes: readonly InkStroke[], inProgress: InkStroke | null) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = typeof window !== 'undefined' ? Math.max(2, window.devicePixelRatio || 1) : 2;
      const targetW = Math.round(PAD_LOGICAL_WIDTH * dpr);
      const targetH = Math.round(PAD_LOGICAL_HEIGHT * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, PAD_LOGICAL_WIDTH, PAD_LOGICAL_HEIGHT);
      for (const s of completedStrokes) {
        drawSmoothStrokeOnContext(ctx, s);
      }
      if (inProgress) {
        drawSmoothStrokeOnContext(ctx, inProgress);
      }
      ctx.restore();
    },
    []
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      redrawCanvas(strokes, activeStrokeRef.current);
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, redrawCanvas, strokes]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleNativeClose = () => {
      dialog.returnValue = '';
      if (open) onClose();
    };
    dialog.addEventListener('close', handleNativeClose);
    return () => dialog.removeEventListener('close', handleNativeClose);
  }, [onClose, open]);

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>): InkPoint => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = PAD_LOGICAL_WIDTH / Math.max(1, rect.width);
    const scaleY = PAD_LOGICAL_HEIGHT / Math.max(1, rect.height);
    return {
      x: Math.min(PAD_LOGICAL_WIDTH, Math.max(0, (e.clientX - rect.left) * scaleX)),
      y: Math.min(PAD_LOGICAL_HEIGHT, Math.max(0, (e.clientY - rect.top) * scaleY)),
    };
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setValidationMsg(null);
    setStatusNotice(null);

    const pt = getCanvasPoint(e);
    const nextStroke: InkStroke = {
      points: [pt],
      color: inkColor,
      width: strokeWidth,
    };
    activeStrokeRef.current = nextStroke;
    e.currentTarget.setPointerCapture(e.pointerId);
    redrawCanvas(strokes, nextStroke);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cur = activeStrokeRef.current;
    if (!cur || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    e.preventDefault();

    const pt = getCanvasPoint(e);
    const prev = cur.points[cur.points.length - 1];
    const dist = Math.hypot(pt.x - prev.x, pt.y - prev.y);
    if (dist < 1.2) return;

    cur.points.push(pt);
    redrawCanvas(strokes, cur);
  };

  const commitActiveStroke = () => {
    const cur = activeStrokeRef.current;
    if (!cur) return;
    activeStrokeRef.current = null;
    setStrokes((prev) => [...prev, cur]);
  };

  const handleUndo = () => {
    setStrokes((prev) => prev.slice(0, -1));
    setValidationMsg(null);
  };

  const handleClear = () => {
    activeStrokeRef.current = null;
    setStrokes([]);
    setValidationMsg(null);
    setStatusNotice(null);
  };

  const visibleSavedItems = useMemo(
    () => deduplicateLocalSignaturesAgainstSystem(savedItems, systemSignatures),
    [savedItems, systemSignatures],
  );

  const handleSaveToPresets = async () => {
    const cropped = exportCroppedStrokesToDataUrl(strokes);
    if (!cropped) {
      setValidationMsg('請先在下方畫布手寫簽名或塗鴉，再儲存為常用簽名。');
      return;
    }
    setValidationMsg(null);
    // ISS-095 (複查加固): 雙向同步 — 於 PDF 編輯器手寫儲存常用簽名時優先寫入伺服器 employee_signatures，
    // 使「個人設定 -> 我的電子簽名」與其他裝置即刻同步；若離線或已達 6 組上限則自動退回本機暫存匣。
    try {
      const syncRes = await createMySignatureAction({
        label: 'PDF 工具手寫簽名',
        imageDataUrl: cropped.dataUrl,
        widthPx: cropped.widthPx,
        heightPx: cropped.heightPx,
        makeDefault: systemSignatures.length === 0,
      });
      if (syncRes.ok) {
        setSystemSignatures((prev) =>
          sortSystemSignaturesForPdfEditor([
            syncRes.signature,
            ...prev.map((item) =>
              syncRes.signature.isDefault ? { ...item, isDefault: false } : item,
            ),
          ]),
        );
        setStatusNotice('已同步存入您的跨裝置「個人電子簽名庫」，個人設定與簽核單據皆可共用。');
        return;
      }
    } catch {
      /* fallback to browser localStorage when unauthenticated or network unavailable */
    }
    const nextItem: SavedSignatureItem = {
      id: `sig_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      dataUrl: cropped.dataUrl,
      widthPx: cropped.widthPx,
      heightPx: cropped.heightPx,
      createdAt: new Date().toISOString(),
    };
    const updated = [nextItem, ...savedItems].slice(0, MAX_SAVED_SIGNATURES);
    setSavedItems(updated);
    persistSavedSignatures(updated);
    setStatusNotice('已存入本機常用簽名匣（雲端簽名庫已滿或暫無法連線），日後可直接點選快速貼上。');
  };

  const handleDeleteSaved = (id: string) => {
    const updated = savedItems.filter((item) => item.id !== id);
    setSavedItems(updated);
    persistSavedSignatures(updated);
  };

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    const cropped = exportCroppedStrokesToDataUrl(strokes);
    if (!cropped) {
      setValidationMsg('畫布目前是空白的，請先用滑鼠或觸控筆手寫簽名／塗鴉後再確認。');
      return;
    }
    setStrokes([]);
    setValidationMsg(null);
    onConfirm(cropped);
  };

  const isPointerOutsideDialog = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const r = dialog.getBoundingClientRect();
    return (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    );
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="m-auto w-full max-w-2xl rounded-2xl border border-td-border bg-white p-0 text-td-blue-dark shadow-xl"
      onPointerDown={(e) => {
        pressedOutsideRef.current = isPointerOutsideDialog(e);
      }}
      onPointerUp={(e) => {
        if (pressedOutsideRef.current && isPointerOutsideDialog(e)) {
          onClose();
        }
        pressedOutsideRef.current = false;
      }}
    >
      <form onSubmit={handleConfirm} className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 id={titleId} className="text-lg font-bold text-td-blue-dark">
              手寫塗鴉／個人簽名
            </h1>
            <p className="mt-0.5 text-xs text-td-muted">
              在下方空白處手寫簽名或塗鴉，完成後會自動去背裁切，轉成可自由拖曳與縮放大小的透明圖片貼到頁面上。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉手寫塗鴉視窗"
            className="rounded-lg p-1.5 text-td-muted hover:bg-td-surface hover:text-td-blue-dark"
          >
            ✕
          </button>
        </div>

        {/* 筆色與粗細控制列 */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-td-border bg-td-surface px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-td-muted">筆色</span>
            {INK_COLOR_PRESETS.map((preset) => {
              const active = inkColor.toLowerCase() === preset.value.toLowerCase();
              return (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => setInkColor(preset.value)}
                  aria-label={`筆色：${preset.label}`}
                  title={preset.label}
                  className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-medium transition ${
                    active
                      ? 'border-td-blue bg-td-blue-light text-td-blue-dark ring-1 ring-td-blue'
                      : 'border-td-border bg-white text-td-muted hover:text-td-blue-dark'
                  }`}
                >
                  <span
                    className="inline-block h-3.5 w-3.5 rounded-full border border-black/15"
                    style={{ backgroundColor: preset.value }}
                  />
                  {preset.label}
                </button>
              );
            })}
            <label
              htmlFor={customColorId}
              className="flex cursor-pointer items-center gap-1 text-xs text-td-muted"
            >
              自訂
              <input
                id={customColorId}
                type="color"
                name="customInkColor"
                value={inkColor}
                onChange={(e) => setInkColor(e.target.value)}
                className="h-7 w-8 cursor-pointer rounded border border-td-border bg-white"
              />
            </label>
          </div>

          <fieldset className="flex flex-wrap items-center gap-2 border-0 p-0">
            <legend className="sr-only">筆畫粗細</legend>
            <span className="text-xs font-semibold text-td-muted" aria-hidden="true">
              粗細
            </span>
            {STROKE_WIDTH_OPTIONS.map((opt) => {
              const optId = `${widthGroupName}-${opt.value}`;
              const checked = strokeWidth === opt.value;
              return (
                <div key={opt.value} className="inline-flex items-center">
                  <input
                    id={optId}
                    type="radio"
                    name={widthGroupName}
                    value={opt.value}
                    checked={checked}
                    onChange={() => setStrokeWidth(opt.value)}
                    className="sr-only-live"
                  />
                  <label
                    htmlFor={optId}
                    className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      checked
                        ? 'border-td-blue bg-td-blue text-white'
                        : 'border-td-border bg-white text-td-blue-dark hover:bg-td-blue-light'
                    }`}
                  >
                    {opt.label}
                  </label>
                </div>
              );
            })}
          </fieldset>
        </div>

        {/* 手寫畫布區 */}
        <div className="mt-3">
          <div
            className="relative overflow-hidden rounded-xl border-2 border-dashed border-td-blue/40 bg-white"
            style={{
              backgroundImage:
                'radial-gradient(rgba(15, 45, 92, 0.08) 1px, transparent 1px)',
              backgroundSize: '16px 16px',
            }}
          >
            {/* 簽名輔助底線（僅供視覺對齊，不會匯出至圖片中） */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-8 bottom-12 border-b border-slate-200/90"
            />
            {strokes.length === 0 && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm font-medium text-slate-400 select-none"
              >
                請在此處使用滑鼠、觸控板或觸控筆簽名／塗鴉
              </div>
            )}
            <canvas
              ref={canvasRef}
              aria-label="手寫簽名與塗鴉畫布"
              className="block h-auto w-full cursor-crosshair select-none"
              style={{
                aspectRatio: `${PAD_LOGICAL_WIDTH} / ${PAD_LOGICAL_HEIGHT}`,
                touchAction: 'none',
                WebkitUserSelect: 'none',
                userSelect: 'none',
              }}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={commitActiveStroke}
              onPointerCancel={commitActiveStroke}
              onLostPointerCapture={commitActiveStroke}
            />
          </div>

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleUndo}
                disabled={strokes.length === 0}
                className="btn-ghost !px-3 !py-1.5 text-xs"
              >
                ↶ 復原上一筆
              </button>
              <button
                type="button"
                onClick={handleClear}
                disabled={strokes.length === 0}
                className="btn-ghost !px-3 !py-1.5 text-xs text-red-600 hover:!bg-red-50"
              >
                清除重寫
              </button>
            </div>

            <button
              type="button"
              onClick={handleSaveToPresets}
              className="btn-secondary !px-3 !py-1.5 text-xs"
            >
              ＋ 存為常用簽名
            </button>
          </div>
        </div>

        {/* 驗證或狀態訊息 */}
        {validationMsg && (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800"
          >
            {validationMsg}
          </p>
        )}
        {statusNotice && !validationMsg && (
          <p
            role="status"
            className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800"
          >
            {statusNotice}
          </p>
        )}

        {/* ISS-095: 系統個人電子簽名庫（跨裝置同步，預設簽名置頂） */}
        <div className="mt-4 border-t border-td-border pt-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-td-blue-dark">
              我的個人電子簽名（跨裝置同步・點選直接貼上頁面）
            </p>
            {defaultSystemSignature && (
              <button
                type="button"
                onClick={() =>
                  onConfirm({
                    dataUrl: defaultSystemSignature.imageDataUrl,
                    widthPx: defaultSystemSignature.widthPx,
                    heightPx: defaultSystemSignature.heightPx,
                  })
                }
                className="btn-secondary !px-2.5 !py-1 text-xs font-semibold"
              >
                一鍵套用系統預設簽名
              </button>
            )}
          </div>
          {systemSignatures.length === 0 ? (
            <p className="rounded-lg border border-dashed border-td-border bg-td-surface px-3 py-2 text-xs text-td-muted">
              尚未建立跨裝置系統電子簽名；可於左下角個人選單「我的電子簽名」新增預設簽章，或直接使用上方畫布手寫。
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {systemSignatures.map((sig) => (
                <button
                  key={sig.id}
                  type="button"
                  onClick={() =>
                    onConfirm({
                      dataUrl: sig.imageDataUrl,
                      widthPx: sig.widthPx,
                      heightPx: sig.heightPx,
                    })
                  }
                  title={`套用${sig.isDefault ? '系統預設簽名：' : '個人簽名：'}${sig.label}`}
                  className={`group flex flex-col items-start gap-1 rounded-lg border p-2 text-left transition ${
                    sig.isDefault
                      ? 'border-td-blue bg-td-blue-light/50 hover:bg-td-blue-light'
                      : 'border-td-border bg-td-surface hover:border-td-blue'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span className="max-w-[96px] truncate text-[11px] font-medium text-td-blue-dark">
                      {sig.label}
                    </span>
                    {sig.isDefault && (
                      <span className="shrink-0 rounded border border-td-blue/30 bg-td-blue-light px-1.5 py-0.5 text-[10px] font-semibold text-td-blue">
                        系統預設簽名
                      </span>
                    )}
                  </div>
                  <div className="flex h-11 w-32 items-center justify-center overflow-hidden rounded bg-white p-1">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={sig.imageDataUrl}
                      alt={sig.isDefault ? `系統預設簽名：${sig.label}` : sig.label}
                      className="max-h-full max-w-full object-contain"
                    />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 本機暫存常用簽名快速貼上列 */}
        {visibleSavedItems.length > 0 && (
          <div className="mt-3 border-t border-td-border pt-3">
            <p className="mb-2 text-xs font-semibold text-td-muted">
              本機暫存常用簽名匣（點一下可直接貼到頁面上移動）
            </p>
            <div className="flex flex-wrap gap-2">
              {visibleSavedItems.map((sig, idx) => (
                <div
                  key={sig.id}
                  className="group relative flex items-center rounded-lg border border-td-border bg-td-surface p-1.5 transition hover:border-td-blue"
                >
                  <button
                    type="button"
                    onClick={() =>
                      onConfirm({
                        dataUrl: sig.dataUrl,
                        widthPx: sig.widthPx,
                        heightPx: sig.heightPx,
                      })
                    }
                    className="flex h-11 w-28 items-center justify-center overflow-hidden rounded bg-white p-1"
                    title={`套用常用簽名 ${idx + 1}`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={sig.dataUrl}
                      alt={`常用簽名 ${idx + 1}`}
                      className="max-h-full max-w-full object-contain"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSaved(sig.id)}
                    aria-label={`刪除常用簽名 ${idx + 1}`}
                    title="移除此常用簽名"
                    className="ml-1 rounded px-1.5 py-0.5 text-xs text-td-muted hover:bg-red-50 hover:text-red-600"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-td-border pt-4">
          <button type="button" onClick={onClose} className="btn-ghost">
            取消
          </button>
          <button type="submit" className="btn-primary">
            完成並轉為可移動圖片
          </button>
        </div>
      </form>
    </dialog>
  );
}
