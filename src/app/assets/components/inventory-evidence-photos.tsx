'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  MAX_INVENTORY_LINE_PHOTOS,
  type HandoverEvidencePhoto,
  type HandoverFormSummary,
  type HandoverLineItem,
} from '@/lib/assets/inventory-form-constants';
import { formatTaipeiDateTime } from '@/lib/taipei-date';

const PHOTO_INPUT_ACCEPT =
  'image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif';

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 行動端高解析相機照片智慧輕量化：
 * 若單張照片大於 1.5MB 且瀏覽器原生可解碼，自動等比縮放至最長邊 2048px JPEG（品質 0.86），
 * 保留財產編號標籤清晰度並將上傳耗時縮短至毫秒級；若為無法於前端解碼之 HEIC 則直接上傳原檔由後端轉預覽。
 */
async function optimizePhotoBeforeUpload(file: File): Promise<File> {
  if (
    typeof window === 'undefined' ||
    typeof createImageBitmap !== 'function' ||
    file.size <= 1_500_000 ||
    !/^image\/(jpeg|jpg|png|webp)$/i.test(file.type)
  ) {
    return file;
  }

  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 2048;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.86)
    );
    if (!blob || blob.size >= file.size) return file;

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'evidence';
    return new File([blob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: file.lastModified,
    });
  } catch {
    return file;
  }
}

export function InventoryEvidencePhotos({
  batchId,
  lineId,
  assetTag,
  assetName,
  reportedLocation,
  custodianNote,
  photos,
  canUpload = false,
  disabled = false,
  compact = false,
  onLinePatched,
}: {
  batchId: string;
  lineId: string;
  assetTag: string;
  assetName: string;
  reportedLocation?: string;
  custodianNote?: string;
  photos: HandoverEvidencePhoto[];
  canUpload?: boolean;
  disabled?: boolean;
  compact?: boolean;
  onLinePatched?: (
    updatedLine: HandoverLineItem | undefined,
    updatedSummary: HandoverFormSummary | undefined
  ) => void;
}) {
  const inputId = useId();
  const cameraInputId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const [uploadingCount, setUploadingCount] = useState(0);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const activePhoto =
    activeIndex !== null && photos[activeIndex]
      ? photos[activeIndex]
      : activeIndex !== null && photos.length > 0
        ? photos[photos.length - 1]!
        : null;

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (activePhoto) {
      if (!dlg.open) {
        try {
          dlg.showModal();
        } catch {
          dlg.setAttribute('open', '');
        }
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [activePhoto]);

  useEffect(() => {
    if (activeIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && photos.length > 1) {
        e.preventDefault();
        setActiveIndex((idx) =>
          idx === null ? null : (idx - 1 + photos.length) % photos.length
        );
      } else if (e.key === 'ArrowRight' && photos.length > 1) {
        e.preventDefault();
        setActiveIndex((idx) =>
          idx === null ? null : (idx + 1) % photos.length
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, photos.length]);

  const remainingSlots = Math.max(0, MAX_INVENTORY_LINE_PHOTOS - photos.length);

  const handleFilesSelected = async (fileList: FileList | File[] | null) => {
    if (!fileList || disabled || !canUpload) return;
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    setUploadError(null);
    if (remainingSlots <= 0) {
      setUploadError(
        `每筆盤點項次最多上傳 ${MAX_INVENTORY_LINE_PHOTOS} 張佐證照片，請先刪除舊照片後再上傳。`
      );
      return;
    }

    const toUpload = incoming.slice(0, remainingSlots);
    if (incoming.length > remainingSlots) {
      setUploadError(
        `超過單項次上限（${MAX_INVENTORY_LINE_PHOTOS} 張），僅上傳前 ${remainingSlots} 張照片。`
      );
    }

    setUploadingCount((n) => n + toUpload.length);
    for (const rawFile of toUpload) {
      try {
        const readyFile = await optimizePhotoBeforeUpload(rawFile);
        const fd = new FormData();
        fd.set('file', readyFile);

        const res = await fetch(
          `/api/assets/inventory-forms/${encodeURIComponent(batchId)}/lines/${encodeURIComponent(lineId)}/photos`,
          {
            method: 'POST',
            body: fd,
            credentials: 'same-origin',
          }
        );
        const json = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          line?: HandoverLineItem;
          summary?: HandoverFormSummary;
        };
        if (!res.ok || !json.ok) {
          setUploadError(json.error || '照片上傳失敗，請確認格式後重試');
        } else {
          onLinePatched?.(json.line, json.summary);
        }
      } catch {
        setUploadError('網路連線異常，照片上傳失敗，請稍後重試');
      } finally {
        setUploadingCount((n) => Math.max(0, n - 1));
      }
    }
  };

  const handleRemovePhoto = async (photo: HandoverEvidencePhoto) => {
    if (disabled || !canUpload || removingId) return;
    setUploadError(null);
    setRemovingId(photo.id);
    try {
      const res = await fetch(
        `/api/assets/inventory-forms/${encodeURIComponent(batchId)}/lines/${encodeURIComponent(lineId)}/photos/${encodeURIComponent(photo.id)}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        line?: HandoverLineItem;
        summary?: HandoverFormSummary;
      };
      if (!res.ok || !json.ok) {
        setUploadError(json.error || '無法移除此張佐證照片');
      } else {
        onLinePatched?.(json.line, json.summary);
      }
    } catch {
      setUploadError('網路連線異常，移除照片失敗');
    } finally {
      setRemovingId(null);
    }
  };

  if (!canUpload && photos.length === 0) {
    return null;
  }

  return (
    <div className={compact ? 'space-y-2' : 'space-y-2.5'}>
      {/* 標題與上傳控制列 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-td-blue-dark">
          <svg
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            className="h-4 w-4 text-td-blue"
            aria-hidden="true"
          >
            <rect x="2.5" y="4.5" width="15" height="11.5" rx="2" />
            <circle cx="7" cy="8.5" r="1.4" />
            <path d="m4.5 14 3.6-3.4a1 1 0 0 1 1.4 0l2.3 2.1 1.7-1.6a1 1 0 0 1 1.4 0l2.6 2.5" />
          </svg>
          <span>
            位置／實況佐證照片
            {photos.length > 0 && (
              <span className="ml-1.5 rounded bg-td-blue-light px-1.5 py-0.5 font-mono text-[11px] font-bold text-td-blue">
                {photos.length} 張
              </span>
            )}
          </span>
        </div>

        {canUpload && !disabled && (
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              id={inputId}
              type="file"
              accept={PHOTO_INPUT_ACCEPT}
              multiple
              disabled={uploadingCount > 0 || remainingSlots <= 0}
              onChange={(e) => {
                void handleFilesSelected(e.target.files);
                e.currentTarget.value = '';
              }}
              className="sr-only"
            />
            <input
              id={cameraInputId}
              type="file"
              accept="image/*"
              capture="environment"
              disabled={uploadingCount > 0 || remainingSlots <= 0}
              onChange={(e) => {
                void handleFilesSelected(e.target.files);
                e.currentTarget.value = '';
              }}
              className="sr-only"
            />

            <label
              htmlFor={cameraInputId}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md border border-td-blue/40 bg-white px-2.5 py-1 text-xs font-semibold text-td-blue transition hover:bg-td-blue-light md:hidden ${
                uploadingCount > 0 || remainingSlots <= 0
                  ? 'pointer-events-none opacity-50'
                  : ''
              }`}
            >
              拍照佐證
            </label>

            <label
              htmlFor={inputId}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-semibold text-td-blue-dark transition hover:border-td-blue hover:text-td-blue ${
                uploadingCount > 0 || remainingSlots <= 0
                  ? 'pointer-events-none opacity-50'
                  : ''
              }`}
            >
              <svg
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                className="h-3.5 w-3.5"
                aria-hidden="true"
              >
                <path d="M10 13.5V4.5M6.5 8 10 4.5 13.5 8M4 15.5h12" />
              </svg>
              <span>
                {uploadingCount > 0
                  ? `上傳中 (${uploadingCount})…`
                  : photos.length > 0
                    ? `新增照片 (${photos.length}/${MAX_INVENTORY_LINE_PHOTOS})`
                    : '上傳所在位置照片'}
              </span>
            </label>
          </div>
        )}
      </div>

      {/* 拖曳上傳提示框（當保管人開啟編輯且尚未上傳任何照片時顯示） */}
      {canUpload && !disabled && photos.length === 0 && (
        <label
          htmlFor={inputId}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            void handleFilesSelected(e.dataTransfer.files);
          }}
          className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2.5 text-xs transition ${
            dragOver
              ? 'border-td-blue bg-td-blue-light text-td-blue-dark'
              : 'border-slate-300 bg-white/90 text-td-muted hover:border-td-blue/60 hover:bg-slate-50/80'
          }`}
        >
          <span>
            若物品不在原登記位置，請上傳現場照片佐證目前存放地點（支援拖曳或點擊選取，上傳後立即同步至盤點人清單）
          </span>
          <span className="shrink-0 font-mono text-[11px] text-slate-500">
            最多 {MAX_INVENTORY_LINE_PHOTOS} 張
          </span>
        </label>
      )}

      {uploadError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-800">
          {uploadError}
        </div>
      )}

      {/* 照片縮圖列（盤點人與被盤點人皆可點擊放大檢視） */}
      {photos.length > 0 && (
        <div
          onDragOver={
            canUpload && !disabled
              ? (e) => {
                  e.preventDefault();
                  setDragOver(true);
                }
              : undefined
          }
          onDragLeave={
            canUpload && !disabled ? () => setDragOver(false) : undefined
          }
          onDrop={
            canUpload && !disabled
              ? (e) => {
                  e.preventDefault();
                  setDragOver(false);
                  void handleFilesSelected(e.dataTransfer.files);
                }
              : undefined
          }
          className={`flex flex-wrap items-center gap-2.5 rounded-lg p-1 transition ${
            dragOver ? 'bg-td-blue-light/60 ring-1 ring-td-blue' : ''
          }`}
        >
          {photos.map((photo, idx) => {
            const isRemoving = removingId === photo.id;
            const uploadedAtText =
              formatTaipeiDateTime(photo.createdAt, 'minute') || '';
            return (
              <div
                key={photo.id}
                className="group relative overflow-hidden rounded-lg border border-slate-200 bg-slate-50 shadow-2xs transition hover:border-td-blue"
              >
                <button
                  type="button"
                  onClick={() => setActiveIndex(idx)}
                  title={`點擊放大檢視佐證照片：${photo.fileName}${uploadedAtText ? `（${uploadedAtText}）` : ''}`}
                  className="block text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photo.previewUrl}
                    alt={`${assetTag} ${assetName} 位置佐證照片 ${idx + 1}`}
                    loading="lazy"
                    className={
                      compact
                        ? 'h-14 w-20 object-cover transition group-hover:scale-[1.03]'
                        : 'h-20 w-28 object-cover transition group-hover:scale-[1.03]'
                    }
                  />
                  <div className="max-w-[7rem] truncate border-t border-slate-200/80 bg-white px-1.5 py-0.5 text-[10px] text-slate-600">
                    {uploadedAtText || photo.fileName}
                  </div>
                </button>

                {canUpload && !disabled && (
                  <button
                    type="button"
                    disabled={isRemoving}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleRemovePhoto(photo);
                    }}
                    aria-label={`移除照片 ${photo.fileName}`}
                    title="移除此張佐證照片"
                    className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/75 text-[11px] font-bold text-white shadow-xs transition hover:bg-rose-600 disabled:opacity-50"
                  >
                    {isRemoving ? '…' : '×'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 原生 <dialog> 高畫質佐證照片燈箱檢視器 */}
      <dialog
        ref={dialogRef}
        onClose={() => setActiveIndex(null)}
        onClick={(e) => {
          if (e.target === dialogRef.current) {
            setActiveIndex(null);
          }
        }}
        aria-label={`${assetTag} ${assetName} 位置佐證照片檢視`}
        className="w-[min(94vw,56rem)] rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/70"
      >
        {activePhoto && activeIndex !== null && (
          <div className="flex max-h-[90dvh] flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-[#F8FAFC] px-4 py-3">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mono-case rounded bg-slate-200/80 px-2 py-0.5 text-xs font-bold text-td-blue-dark">
                    {assetTag}
                  </span>
                  <span className="truncate text-sm font-bold text-td-blue-dark">
                    {assetName}
                  </span>
                  <span className="rounded bg-td-blue-light px-2 py-0.5 font-mono text-xs font-semibold text-td-blue">
                    照片 {Math.min(activeIndex + 1, photos.length)} /{' '}
                    {photos.length}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-td-muted">
                  <span>
                    上傳人：<strong>{activePhoto.uploadedByName}</strong>
                  </span>
                  <span>
                    上傳時間：
                    {formatTaipeiDateTime(activePhoto.createdAt) ||
                      activePhoto.createdAt}
                  </span>
                  <span className="font-mono">
                    {formatFileSize(activePhoto.fileSizeBytes)}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <a
                  href={activePhoto.downloadUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-secondary !min-h-8 !px-3 !py-1 text-xs"
                >
                  下載原圖
                </a>
                <button
                  type="button"
                  onClick={() => setActiveIndex(null)}
                  className="btn-secondary !min-h-8 !px-3 !py-1 text-xs"
                >
                  關閉
                </button>
              </div>
            </div>

            {(reportedLocation || custodianNote) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-amber-200 bg-amber-50/70 px-4 py-2 text-xs text-amber-950">
                {reportedLocation && (
                  <span>
                    <strong>保管人回報所在位置：</strong>
                    {reportedLocation}
                  </span>
                )}
                {custodianNote && (
                  <span>
                    <strong>保管人說明：</strong>
                    {custodianNote}
                  </span>
                )}
              </div>
            )}

            <div className="relative flex min-h-[18rem] flex-1 items-center justify-center overflow-auto bg-slate-950/95 p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={activePhoto.previewUrl}
                alt={`${assetTag} ${assetName} 佐證照片`}
                className="max-h-[70dvh] max-w-full rounded object-contain"
              />

              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setActiveIndex(
                        (idx) =>
                          ((idx ?? 0) - 1 + photos.length) % photos.length
                      )
                    }
                    aria-label="上一張照片"
                    className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-white/90 px-3 py-2 text-xs font-bold text-slate-900 shadow-md transition hover:bg-white"
                  >
                    ← 上一張
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setActiveIndex(
                        (idx) => ((idx ?? 0) + 1) % photos.length
                      )
                    }
                    aria-label="下一張照片"
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-white/90 px-3 py-2 text-xs font-bold text-slate-900 shadow-md transition hover:bg-white"
                  >
                    下一張 →
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
