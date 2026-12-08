'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { confirmDialog } from '@/app/components/dialog';
import {
  createMySignatureAction,
  deleteMySignatureAction,
  setDefaultMySignatureAction,
} from '@/lib/signatures/actions';
import {
  SIGNATURE_PRINT_HEIGHT_MM,
  SIGNATURE_PRINT_MAX_WIDTH_MM,
} from '@/lib/signatures/constants';
import { processImageSourceToCroppedPng } from '@/lib/signatures/image-processing';
import type { EmployeeSignatureItem } from '@/lib/signatures/service';

type Point = { x: number; y: number };
type Stroke = { points: Point[]; color: string; width: number };

const PAD_W = 600;
const PAD_H = 210;
const EXPORT_SCALE = 3;

const INK_COLORS = [
  { label: '墨黑', value: '#111827' },
  { label: '深藍簽名', value: '#0F2D5C' },
  { label: '原子筆藍', value: '#155EEF' },
] as const;

const STROKE_WIDTHS = [
  { label: '細', value: 2.2 },
  { label: '適中', value: 3.4 },
  { label: '粗', value: 5.0 },
] as const;

function drawSmoothStroke(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  const pts = stroke.points;
  if (pts.length === 0) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = stroke.width;

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0]!.x, pts[0]!.y, stroke.width / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = (pts[i]!.x + pts[i + 1]!.x) / 2;
    const midY = (pts[i]!.y + pts[i + 1]!.y) / 2;
    ctx.quadraticCurveTo(pts[i]!.x, pts[i]!.y, midX, midY);
  }
  const last = pts[pts.length - 1]!;
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
  ctx.restore();
}

function exportTightCroppedStrokes(strokes: Stroke[]): {
  dataUrl: string;
  widthPx: number;
  heightPx: number;
} | null {
  if (strokes.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const s of strokes) {
    const pad = s.width / 2 + 3;
    for (const p of s.points) {
      if (p.x - pad < minX) minX = p.x - pad;
      if (p.y - pad < minY) minY = p.y - pad;
      if (p.x + pad > maxX) maxX = p.x + pad;
      if (p.y + pad > maxY) maxY = p.y + pad;
    }
  }

  minX = Math.max(0, Math.floor(minX));
  minY = Math.max(0, Math.floor(minY));
  maxX = Math.min(PAD_W, Math.ceil(maxX));
  maxY = Math.min(PAD_H, Math.ceil(maxY));

  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  const outW = Math.round(w * EXPORT_SCALE);
  const outH = Math.round(h * EXPORT_SCALE);

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, outW, outH);
  ctx.save();
  ctx.scale(EXPORT_SCALE, EXPORT_SCALE);
  ctx.translate(-minX, -minY);
  for (const s of strokes) {
    drawSmoothStroke(ctx, s);
  }
  ctx.restore();

  return {
    dataUrl: canvas.toDataURL('image/png'),
    widthPx: outW,
    heightPx: outH,
  };
}

export function PersonalSignatureSection({
  initialSignatures,
}: {
  initialSignatures: EmployeeSignatureItem[];
}) {
  const router = useRouter();
  const [signatures, setSignatures] = useState<EmployeeSignatureItem[]>(initialSignatures);
  const [prevInitialSignatures, setPrevInitialSignatures] = useState(initialSignatures);
  if (prevInitialSignatures !== initialSignatures) {
    setPrevInitialSignatures(initialSignatures);
    setSignatures(initialSignatures);
  }
  const [dialogOpen, setDialogOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (dialogOpen && !el.open) el.showModal();
    if (!dialogOpen && el.open) el.close();
  }, [dialogOpen]);

  const defaultSig = signatures.find((s) => s.isDefault) ?? signatures[0] ?? null;

  return (
    <div className="border-b border-slate-100 px-4 py-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-td-blue-dark">電子手繪簽章</span>
          {defaultSig && <span className="badge-approved">已啟用</span>}
        </div>
        <button
          type="button"
          onClick={() => setDialogOpen(true)}
          className="text-xs font-semibold text-td-blue hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
        >
          {defaultSig ? '管理／重簽' : '+ 新增手繪簽章'}
        </button>
      </div>

      {defaultSig ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-slate-200/90 bg-[#F8FAFC] px-3 py-2">
          <div className="flex h-11 w-32 shrink-0 items-center justify-center rounded border border-dashed border-slate-300 bg-white px-2 py-1">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={defaultSig.imageDataUrl}
              alt={defaultSig.label}
              className="max-h-full max-w-full object-contain"
            />
          </div>
          <div className="min-w-0 flex-1 text-right">
            <p className="truncate text-xs font-semibold text-td-blue-dark">{defaultSig.label}</p>
            <p className="mt-0.5 font-mono text-[11px] text-td-muted">
              紙本上限 {SIGNATURE_PRINT_MAX_WIDTH_MM}×{SIGNATURE_PRINT_HEIGHT_MM}mm
            </p>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setDialogOpen(true)}
          className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-slate-300 bg-[#F8FAFC] px-3 py-2.5 text-xs font-medium text-td-muted transition hover:border-td-blue hover:bg-td-blue-light/40 hover:text-td-blue"
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            className="h-3.5 w-3.5"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M11.5 2.5a1.414 1.414 0 0 1 2 2L5.5 12.5l-3 .5.5-3 8.5-7.5Z"
            />
          </svg>
          <span>尚未設定簽名，點擊手寫繪製（列印紙本自動套印）</span>
        </button>
      )}

      <dialog
        ref={dialogRef}
        onCancel={(e) => {
          e.preventDefault();
          setDialogOpen(false);
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) setDialogOpen(false);
        }}
        className="m-auto w-[calc(100%-1.5rem)] max-w-2xl rounded-xl border border-td-border bg-white p-0 text-td-blue-dark shadow-xl backdrop:bg-td-blue-dark/45 backdrop:backdrop-blur-[1.5px] print:hidden"
      >
        {dialogOpen && (
          <SignatureDialogContent
            signatures={signatures}
            onSignaturesChange={(next) => {
              setSignatures(next);
              router.refresh();
            }}
            onClose={() => setDialogOpen(false)}
          />
        )}
      </dialog>
    </div>
  );
}

function SignatureDialogContent({
  signatures,
  onSignaturesChange,
  onClose,
}: {
  signatures: EmployeeSignatureItem[];
  onSignaturesChange: (next: EmployeeSignatureItem[]) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'draw' | 'upload'>('draw');
  const [label, setLabel] = useState('預設簽名');
  const [inkColor, setInkColor] = useState<string>(INK_COLORS[0].value);
  const [strokeWidth, setStrokeWidth] = useState<number>(STROKE_WIDTHS[1].value);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Upload state
  const [rawUploadSrc, setRawUploadSrc] = useState<string | null>(null);
  const [threshold, setThreshold] = useState(215);
  const [removeBg, setRemoveBg] = useState(true);
  const [processedUpload, setProcessedUpload] = useState<{
    dataUrl: string;
    widthPx: number;
    heightPx: number;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const redrawPad = useCallback((allStrokes: Stroke[], current: Stroke | null) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (canvas.width !== PAD_W * dpr || canvas.height !== PAD_H * dpr) {
      canvas.width = PAD_W * dpr;
      canvas.height = PAD_H * dpr;
    }
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, PAD_W, PAD_H);

    // Subtle baseline guide
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(28, PAD_H * 0.74);
    ctx.lineTo(PAD_W - 28, PAD_H * 0.74);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const s of allStrokes) drawSmoothStroke(ctx, s);
    if (current) drawSmoothStroke(ctx, current);
    ctx.restore();
  }, []);

  useEffect(() => {
    if (tab === 'draw') {
      redrawPad(strokes, activeStrokeRef.current);
    }
  }, [tab, strokes, redrawPad]);

  useEffect(() => {
    if (!rawUploadSrc) return;
    let cancelled = false;
    processImageSourceToCroppedPng(rawUploadSrc, {
      mode: 'signature',
      threshold,
      removeBackground: removeBg,
    })
      .then((res) => {
        if (!cancelled) {
          setProcessedUpload(res);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setProcessedUpload(null);
          setError(err instanceof Error ? err.message : '圖片處理失敗');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [rawUploadSrc, threshold, removeBg]);

  const toLogicalPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * PAD_W,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * PAD_H,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toLogicalPoint(e);
    activeStrokeRef.current = { points: [pt], color: inkColor, width: strokeWidth };
    redrawPad(strokes, activeStrokeRef.current);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activeStrokeRef.current) return;
    e.preventDefault();
    const pt = toLogicalPoint(e);
    activeStrokeRef.current.points.push(pt);
    redrawPad(strokes, activeStrokeRef.current);
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activeStrokeRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const done = activeStrokeRef.current;
    activeStrokeRef.current = null;
    setStrokes((prev) => [...prev, done]);
  };

  const handleSave = async () => {
    setError(null);
    const payload =
      tab === 'draw' ? exportTightCroppedStrokes(strokes) : processedUpload;
    if (!payload) {
      setError(tab === 'draw' ? '請先在下方畫布簽寫您的姓名' : '請先選擇有效的簽名圖片');
      return;
    }

    setBusy(true);
    const res = await createMySignatureAction({
      label,
      imageDataUrl: payload.dataUrl,
      widthPx: payload.widthPx,
      heightPx: payload.heightPx,
      makeDefault: true,
    });
    setBusy(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    const updated = [
      res.signature,
      ...signatures.map((s) => ({ ...s, isDefault: false })),
    ];
    onSignaturesChange(updated);
    setStrokes([]);
    setRawUploadSrc(null);
    setProcessedUpload(null);
  };

  const handleSetDefault = async (sigId: string) => {
    setBusy(true);
    setError(null);
    const res = await setDefaultMySignatureAction(sigId);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onSignaturesChange(
      signatures.map((s) => ({ ...s, isDefault: s.id === sigId })),
    );
  };

  const handleDelete = async (sig: EmployeeSignatureItem) => {
    const confirmed = await confirmDialog({
      title: '刪除此手繪簽章？',
      message: `刪除「${sig.label}」後，已核准歷史單據上的簽名快照仍會保留，不受影響。`,
      confirmLabel: '刪除簽章',
      tone: 'danger',
    });
    if (!confirmed) return;

    setBusy(true);
    setError(null);
    const res = await deleteMySignatureAction(sig.id);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    const remaining = signatures.filter((s) => s.id !== sig.id);
    if (sig.isDefault && remaining.length > 0) {
      remaining[0] = { ...remaining[0]!, isDefault: true };
    }
    onSignaturesChange(remaining);
  };

  return (
    <div className="flex max-h-[88dvh] flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 bg-[#F8FAFC] px-5 py-3.5">
        <div>
          <h2 className="text-base font-semibold text-td-blue-dark">個人電子手繪簽章</h2>
          <p className="mt-0.5 text-xs text-td-muted">
            自動裁切四周留白並鎖定紙本標準尺寸（上限 {SIGNATURE_PRINT_MAX_WIDTH_MM}×{SIGNATURE_PRINT_HEIGHT_MM}mm），簽核通過後自動印於簽核格。
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-200/60 hover:text-td-blue-dark"
          aria-label="關閉"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.75} className="h-4 w-4">
            <path strokeLinecap="round" d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {/* Mode Tabs */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="inline-flex rounded-lg border border-td-border bg-[#F8FAFC] p-0.5">
            <button
              type="button"
              onClick={() => setTab('draw')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                tab === 'draw'
                  ? 'bg-white text-td-blue shadow-2xs'
                  : 'text-td-muted hover:text-td-blue-dark'
              }`}
            >
              手寫板直接簽名
            </button>
            <button
              type="button"
              onClick={() => setTab('upload')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                tab === 'upload'
                  ? 'bg-white text-td-blue shadow-2xs'
                  : 'text-td-muted hover:text-td-blue-dark'
              }`}
            >
              上傳紙本簽名照（自動去背）
            </button>
          </div>

          <label className="flex items-center gap-2 text-xs">
            <span className="font-semibold text-td-muted">簽章名稱</span>
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              maxLength={40}
              placeholder="例如：預設簽名、英文簽名"
              className="h-8 w-40 rounded-md border border-[#CBD5E1] bg-white px-2.5 text-base md:text-xs text-td-blue-dark focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/20"
            />
          </label>
        </div>

        {tab === 'draw' ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-[#F8FAFC] px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-td-muted">筆色：</span>
                  {INK_COLORS.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() => setInkColor(c.value)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition ${
                        inkColor === c.value
                          ? 'border-td-blue bg-white text-td-blue-dark ring-1 ring-td-blue/30'
                          : 'border-transparent text-td-muted hover:bg-white'
                      }`}
                    >
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: c.value }}
                      />
                      {c.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1">
                  <span className="font-medium text-td-muted">粗細：</span>
                  {STROKE_WIDTHS.map((w) => (
                    <button
                      key={w.value}
                      type="button"
                      onClick={() => setStrokeWidth(w.value)}
                      className={`rounded-md border px-2 py-1 text-xs font-medium transition ${
                        strokeWidth === w.value
                          ? 'border-td-blue bg-white text-td-blue-dark'
                          : 'border-transparent text-td-muted hover:bg-white'
                      }`}
                    >
                      {w.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={strokes.length === 0}
                  onClick={() => setStrokes((prev) => prev.slice(0, -1))}
                  className="btn-secondary !min-h-7 !px-2.5 !py-1 text-xs disabled:opacity-40"
                >
                  復原上一筆
                </button>
                <button
                  type="button"
                  disabled={strokes.length === 0}
                  onClick={() => setStrokes([])}
                  className="btn-secondary !min-h-7 !px-2.5 !py-1 text-xs disabled:opacity-40"
                >
                  清除重寫
                </button>
              </div>
            </div>

            <div className="relative overflow-hidden rounded-lg border-2 border-dashed border-[#CBD5E1] bg-white">
              <canvas
                ref={canvasRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={finishStroke}
                onPointerCancel={finishStroke}
                className="block aspect-[600/210] w-full cursor-crosshair touch-none select-none"
              />
              {strokes.length === 0 && (
                <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-400">
                  請使用滑鼠、觸控板或手指於此處手寫簽名
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3 rounded-lg border border-slate-200 bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="btn-secondary !min-h-8 cursor-pointer !px-3 !py-1.5 text-xs">
                <span>選擇簽名照片或圖檔</span>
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
                        setRawUploadSrc(reader.result);
                      }
                    };
                    reader.readAsDataURL(file);
                  }}
                />
              </label>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="inline-flex items-center gap-1.5 font-medium text-td-blue-dark">
                  <input
                    type="checkbox"
                    checked={removeBg}
                    onChange={(e) => setRemoveBg(e.target.checked)}
                    className="rounded border-slate-300 text-td-blue"
                  />
                  自動去除白紙背景
                </label>
                {removeBg && (
                  <label className="inline-flex items-center gap-2 text-td-muted">
                    <span>去背強度</span>
                    <input
                      type="range"
                      min={170}
                      max={245}
                      value={threshold}
                      onChange={(e) => setThreshold(Number(e.target.value))}
                      className="w-24 accent-td-blue"
                    />
                  </label>
                )}
              </div>
            </div>

            {processedUpload ? (
              <div className="flex items-center justify-center rounded-md border border-slate-200 bg-white p-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={processedUpload.dataUrl}
                  alt="去背預覽"
                  className="max-h-24 max-w-full object-contain"
                />
              </div>
            ) : (
              <p className="py-6 text-center text-xs text-td-muted">
                可白紙黑筆／藍筆簽名後拍照上傳，系統將自動清除紙張背景並裁切四周空白。
              </p>
            )}
          </div>
        )}

        {error && (
          <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            {error}
          </p>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={handleSave}
            className="btn-primary !min-h-9 !px-4 text-xs"
          >
            {busy ? '儲存中…' : '儲存簽章並設為預設'}
          </button>
        </div>

        {/* Existing Signatures List */}
        {signatures.length > 0 && (
          <div className="space-y-2 border-t border-slate-200 pt-3.5">
            <h3 className="text-xs font-semibold text-td-blue-dark">
              已儲存的手繪簽章（{signatures.length}/6）
            </h3>
            <ul className="grid gap-2 sm:grid-cols-2">
              {signatures.map((sig) => (
                <li
                  key={sig.id}
                  className={`flex items-center justify-between gap-2.5 rounded-lg border p-2.5 ${
                    sig.isDefault
                      ? 'border-td-blue/40 bg-td-blue-light/35'
                      : 'border-td-border bg-white'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="flex h-11 w-24 shrink-0 items-center justify-center rounded border border-slate-200 bg-white p-1">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={sig.imageDataUrl}
                        alt={sig.label}
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-td-blue-dark">
                          {sig.label}
                        </span>
                        {sig.isDefault && <span className="badge-approved">預設</span>}
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] text-td-muted">
                        {sig.widthPx}×{sig.heightPx}px
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {!sig.isDefault && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSetDefault(sig.id)}
                        className="btn-secondary !min-h-7 !px-2 !py-1 text-xs"
                      >
                        設為預設
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDelete(sig)}
                      className="rounded-md px-2 py-1 text-xs font-medium text-red-600 transition hover:bg-red-50"
                    >
                      刪除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
