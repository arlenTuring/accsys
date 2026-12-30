'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { canPreviewInBrowser } from '@/lib/attachments/policy';
import { sniffAllowedType } from '@/lib/attachments/validate';

export type ViewerItem = {
  id: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  /** Prefer controlled preview URL; download is optional. */
  previewUrl: string;
  /** A file picked in a form and not uploaded yet: shown from the browser instead of previewUrl. */
  file?: File;
  downloadUrl?: string;
  analysisSummary?: string | null;
  confirmationNote?: string | null;
};

type Props = {
  items: ViewerItem[];
  initialIndex?: number;
  open: boolean;
  onClose: () => void;
};

const SCAN_FAIL_HINT = '無法預覽：格式不支援、轉換未完成，或權限不足。';
const LOAD_FAIL_HINT = '預覽載入失敗，請重試，或下載原檔查看。';

/** Converted previews of picked files, so opening one again does not convert it again. */
const convertedFiles = new WeakMap<File, Blob>();

/** PDF and photos stay in the browser; Word, Excel and HEIC are converted by the server, which stores nothing. */
async function openPickedFile(file: File): Promise<Response> {
  const mime = sniffAllowedType(new Uint8Array(await file.arrayBuffer()));
  if (mime && canPreviewInBrowser(mime)) return new Response(file, { headers: { 'Content-Type': mime } });
  const done = convertedFiles.get(file);
  if (done) return new Response(done);
  const body = new FormData();
  body.set('file', file);
  const res = await fetch('/api/attachments/preview', { method: 'POST', body });
  if (!res.ok) return res;
  const blob = await res.blob();
  convertedFiles.set(file, blob);
  return new Response(blob);
}

/** Keeps a picture rotated around its top-left corner inside the scrollable area. */
const ROTATION_SHIFT: Record<number, string> = {
  0: '',
  90: ' translateY(-100%)',
  180: ' translate(-100%, -100%)',
  270: ' translateX(-100%)',
};

export function AttachmentViewer({ items, initialIndex = 0, open, onClose }: Props) {
  const [index, setIndex] = useState(initialIndex);
  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportAreaRef = useRef<HTMLDivElement>(null);
  const pinchStartDistRef = useRef<number | null>(null);
  const pdfDocRef = useRef<{ numPages: number; getPage: (n: number) => Promise<unknown>; destroy: () => Promise<void> } | null>(
    null
  );
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);
  /** Only the newest load may touch the state: an older file must never show under the name of this one. */
  const loadSeqRef = useRef(0);
  const objectUrlRef = useRef<string | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const item = items[index] ?? null;

  const cleanup = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    setImageUrl(null);
    const doc = pdfDocRef.current;
    pdfDocRef.current = null;
    void doc?.destroy().catch(() => undefined);
  }, []);

  const loadItem = useCallback(async () => {
    if (!item) return;
    const seq = ++loadSeqRef.current;
    cleanup();
    setStatus('loading');
    setError(null);
    setPage(1);
    setPageCount(0);
    setScale(1);
    setRotation(0);

    try {
      const res = item.file
        ? await openPickedFile(item.file)
        : await fetch(item.previewUrl, { credentials: 'same-origin', cache: 'no-store' });
      if (seq !== loadSeqRef.current) return;
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        if (seq !== loadSeqRef.current) return;
        setError(typeof body.message === 'string' ? body.message : SCAN_FAIL_HINT);
        setStatus('failed');
        return;
      }
      const mime = res.headers.get('Content-Type')?.split(';')[0]?.trim() || item.mimeType;
      const buf = await res.arrayBuffer();
      if (seq !== loadSeqRef.current) return;

      if (mime === 'application/pdf') {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        const loadingTask = pdfjs.getDocument({
          data: new Uint8Array(buf),
          useSystemFonts: true,
          isEvalSupported: false,
          disableAutoFetch: true,
          disableStream: false,
        });
        const doc = await loadingTask.promise;
        if (seq !== loadSeqRef.current) {
          void doc.destroy().catch(() => undefined);
          return;
        }
        pdfDocRef.current = doc as typeof pdfDocRef.current;
        setPageCount(doc.numPages);
        setStatus('ready');
        return;
      }

      if (mime.startsWith('image/')) {
        const blob = new Blob([buf], { type: mime });
        const url = URL.createObjectURL(blob);
        objectUrlRef.current = url;
        setImageUrl(url);
        setStatus('ready');
        return;
      }

      setError('此格式無法站內預覽');
      setStatus('failed');
    } catch {
      if (seq !== loadSeqRef.current) return;
      setError(LOAD_FAIL_HINT);
      setStatus('failed');
    }
  }, [item, cleanup]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => {
      setIndex(initialIndex);
    });
    return () => cancelAnimationFrame(frame);
  }, [open, initialIndex]);

  useEffect(() => {
    if (!open) {
      const frame = requestAnimationFrame(() => cleanup());
      return () => cancelAnimationFrame(frame);
    }
    const frame = requestAnimationFrame(() => {
      void loadItem();
    });
    return () => {
      cancelAnimationFrame(frame);
      cleanup();
    };
  }, [open, index, loadItem, cleanup]);

  useEffect(() => {
    if (!open || status !== 'ready' || !pdfDocRef.current || !canvasRef.current) return;
    let cancelled = false;
    (async () => {
      const doc = pdfDocRef.current!;
      const pdfPage = (await doc.getPage(page)) as {
        getViewport: (o: { scale: number; rotation: number }) => { width: number; height: number };
        render: (o: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }) => {
          promise: Promise<void>;
          cancel: () => void;
        };
      };
      if (cancelled) return;
      const full = pdfPage.getViewport({ scale: 1, rotation });
      const areaWidth = (viewportAreaRef.current?.clientWidth ?? 0) - 32;
      const fit = areaWidth > 0 ? Math.min(1.2, areaWidth / full.width) : 1.2;
      // Browsers draw nothing on a canvas beyond about 16 million pixels or 16,000 per side.
      const drawable = Math.min(Math.sqrt(16e6 / (full.width * full.height)), 16000 / Math.max(full.width, full.height));
      const viewport = pdfPage.getViewport({ scale: Math.min(fit * scale, drawable), rotation });
      const canvas = canvasRef.current!;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const task = pdfPage.render({ canvasContext: ctx, viewport });
      renderTaskRef.current = task;
      await task.promise;
    })().catch(() => {
      if (!cancelled) {
        setError('PDF 頁面渲染失敗');
        setStatus('failed');
      }
    });
    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
    };
  }, [open, status, page, scale, rotation, fullscreen]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && index > 0) setIndex((i) => i - 1);
      if (e.key === 'ArrowRight' && index < items.length - 1) setIndex((i) => i + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, index, items.length]);

  useEffect(() => {
    if (!open) {
      restoreFocusRef.current?.focus?.();
    }
  }, [open]);

  // Support trackpad pinch, mouse wheel zoom (Ctrl/Cmd/Alt + wheel), and touch pinch inside AttachmentViewer
  useEffect(() => {
    const el = viewportAreaRef.current;
    if (!open || !el) return;

    const clampScale = (s: number) => Math.min(4, Math.max(0.4, s));

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.01);
        setScale((prev) => clampScale(Number((prev * factor).toFixed(3))));
      }
    };

    let lastGestureScale = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      lastGestureScale = 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as unknown as { scale: number };
      if (typeof ge.scale === 'number' && ge.scale > 0) {
        const factor = ge.scale / lastGestureScale;
        lastGestureScale = ge.scale;
        setScale((prev) => clampScale(Number((prev * factor).toFixed(3))));
      }
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const [t1, t2] = [e.touches[0], e.touches[1]];
        pinchStartDistRef.current = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchStartDistRef.current) {
        e.preventDefault();
        const [t1, t2] = [e.touches[0], e.touches[1]];
        const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        const factor = dist / pinchStartDistRef.current;
        pinchStartDistRef.current = dist;
        setScale((prev) => clampScale(Number((prev * factor).toFixed(3))));
      }
    };
    const onTouchEnd = () => {
      pinchStartDistRef.current = null;
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', onGestureStart, { passive: false });
    el.addEventListener('gesturechange', onGestureChange, { passive: false });
    el.addEventListener('gestureend', onGestureEnd, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);

    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
      el.removeEventListener('gestureend', onGestureEnd);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
    };
  }, [open]);

  if (!open || !item) return null;

  const shellClass = fullscreen
    ? 'fixed inset-0 z-[80] flex flex-col bg-black/90'
    : 'fixed inset-y-0 right-0 z-[80] flex w-full max-w-3xl flex-col border-l border-td-border bg-white shadow-xl';

  return (
    <div className={shellClass} role="dialog" aria-modal="true" aria-label="附件預覽">
      <header className="flex flex-wrap items-center gap-2 border-b border-td-border bg-white px-3 py-2 text-sm text-td-ink">
        <div className="min-w-0 basis-full">
          <p className="truncate font-medium">{item.fileName}</p>
          <p className="text-xs text-td-muted">
            {item.mimeType} · {(item.fileSizeBytes / 1024).toFixed(1)} KB
            {items.length > 1 ? ` · ${index + 1}/${items.length}` : ''}
          </p>
        </div>
        <button type="button" className="btn-secondary !py-1" disabled={index <= 0} onClick={() => setIndex((i) => i - 1)}>
          上一個
        </button>
        <button
          type="button"
          className="btn-secondary !py-1"
          disabled={index >= items.length - 1}
          onClick={() => setIndex((i) => i + 1)}
        >
          下一個
        </button>
        <button type="button" className="btn-secondary !py-1" onClick={() => setScale((s) => Math.min(3, s + 0.2))}>
          放大
        </button>
        <button type="button" className="btn-secondary !py-1" onClick={() => setScale((s) => Math.max(0.4, s - 0.2))}>
          縮小
        </button>
        <button type="button" className="btn-secondary !py-1" onClick={() => setScale(1)}>
          符合寬度
        </button>
        <button type="button" className="btn-secondary !py-1" onClick={() => setRotation((r) => (r + 90) % 360)}>
          旋轉
        </button>
        {pageCount > 0 && (
          <>
            <button type="button" className="btn-secondary !py-1" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              上一頁
            </button>
            <span className="text-xs">
              <input
                type="number"
                min={1}
                max={pageCount}
                value={page}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (n >= 1 && n <= pageCount) setPage(n);
                }}
                className="w-12 rounded border px-1 py-0.5 text-center"
              />
              / {pageCount}
            </span>
            <button
              type="button"
              className="btn-secondary !py-1"
              disabled={page >= pageCount}
              onClick={() => setPage((p) => p + 1)}
            >
              下一頁
            </button>
          </>
        )}
        <button type="button" className="btn-secondary !py-1" onClick={() => setFullscreen((f) => !f)}>
          {fullscreen ? '縮小檢視' : '全螢幕'}
        </button>
        {item.downloadUrl && (
          <a href={item.downloadUrl} className="btn-secondary !py-1" download>
            下載原檔
          </a>
        )}
        <button
          type="button"
          className="btn-primary !py-1"
          onClick={() => {
            cleanup();
            onClose();
          }}
        >
          關閉
        </button>
      </header>

      {(item.analysisSummary || item.confirmationNote) && (
        <div className="space-y-1 border-b border-amber-100 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {item.analysisSummary && <p>AI 檢查：{item.analysisSummary}</p>}
          {item.confirmationNote && <p>申請人確認：{item.confirmationNote}</p>}
        </div>
      )}

      <div
        ref={viewportAreaRef}
        onDoubleClick={() => setScale((prev) => (Math.abs(prev - 1) > 0.05 ? 1 : 2))}
        className="relative flex-1 overflow-auto bg-td-line p-4"
      >
        {status === 'loading' && <p className="text-sm text-td-muted">載入預覽中…</p>}
        {status === 'failed' && <p className="text-sm text-red-700">{error ?? SCAN_FAIL_HINT}</p>}
        {status === 'ready' && imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageUrl}
            alt={item.fileName}
            style={{ transform: `scale(${scale}) rotate(${rotation}deg)${ROTATION_SHIFT[rotation]}`, transformOrigin: 'top left' }}
            className="max-w-full"
          />
        )}
        {status === 'ready' && pageCount > 0 && <canvas ref={canvasRef} className="mx-auto bg-white shadow" />}
      </div>
    </div>
  );
}
