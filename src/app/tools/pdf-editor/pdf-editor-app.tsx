'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { EmployeeSignatureItem } from '@/lib/signatures/service';
import { AnnotationLayer } from './annotation-layer';
import {
  HandwritingPadModal,
  PAD_LOGICAL_WIDTH,
  type CroppedHandwritingResult,
} from './handwriting-pad';
import {
  formatCompactPageSummary,
  resolveExportPageSelection,
  type ExportPageRangeMode,
} from './page-range';
import {
  DEFAULT_HIGHLIGHT,
  DEFAULT_NOTE_COLOR,
  DEFAULT_RECT_STROKE,
  DEFAULT_STAMP_COLOR,
  DEFAULT_STAMP_STROKE_WIDTH,
  DEFAULT_TEXT_BORDER_WIDTH,
  DEFAULT_TEXT_COLOR,
  STAMP_PRESETS,
  isFilledStampKind,
  resolveStampStyle,
  resolveTextStyle,
  type Annotation,
  type EditorTool,
  type PageSize,
  type StampAnnotation,
  type StampKind,
  type TextAnnotation,
} from './types';
import { StampGlyph } from './stamps';

type EyedropperTarget = 'fill' | 'stroke' | 'text_color' | 'text_bg' | 'text_border';

const EYEDROPPER_LABELS: Record<EyedropperTarget, { full: string; short: string }> = {
  fill: { full: '圖章內部顏色', short: '圖章內部' },
  stroke: { full: '圖章框線顏色', short: '圖章框線' },
  text_color: { full: '文字顏色', short: '文字色' },
  text_bg: { full: '文字框背景顏色', short: '背景色' },
  text_border: { full: '文字框框線顏色', short: '框線色' },
};

type PdfPageView = {
  pageIndex: number;
  imageUrl: string;
  width: number;
  height: number;
};

function uid() {
  return `ann_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Compute normalized (0–1) width & height on a PDF page that preserve exact image aspect ratio.
 */
export function computeProportionalPageBox(options: {
  imgWidthPx: number;
  imgHeightPx: number;
  pageWidthPx: number;
  pageHeightPx: number;
  isSignature: boolean;
}): { width: number; height: number } {
  const { imgWidthPx, imgHeightPx, pageWidthPx, pageHeightPx, isSignature } = options;
  const safeImgW = Math.max(1, imgWidthPx);
  const safeImgH = Math.max(1, imgHeightPx);
  const safePageW = Math.max(1, pageWidthPx);
  const safePageH = Math.max(1, pageHeightPx);

  // Signatures scale proportionally to how wide the user wrote on the 640px pad (clamped 8%–24% of page width)
  let widthFrac = isSignature
    ? Math.min(0.24, Math.max(0.08, (safeImgW / PAD_LOGICAL_WIDTH) * 0.28))
    : 0.3;

  let heightFrac = (widthFrac * safePageW * (safeImgH / safeImgW)) / safePageH;

  const maxHFrac = isSignature ? 0.18 : 0.45;
  if (heightFrac > maxHFrac) {
    const ratio = maxHFrac / heightFrac;
    heightFrac = maxHFrac;
    widthFrac *= ratio;
  }

  return {
    width: Math.min(0.9, Math.max(0.02, Number(widthFrac.toFixed(4)))),
    height: Math.min(0.9, Math.max(0.015, Number(heightFrac.toFixed(4)))),
  };
}

export type PageScreenRect = {
  pageIndex: number;
  left: number;
  top: number;
  width: number;
  height: number;
};

/**
 * Compute target page index and normalized (x, y, width, height) during a drag gesture,
 * allowing seamless dragging across any page in a multi-page PDF.
 */
export function resolveCrossPageDragUpdate(options: {
  clientX: number;
  clientY: number;
  offsetX: number;
  offsetY: number;
  annWidthPx: number;
  annHeightPx: number;
  initialPageIndex?: number;
  initialWidth?: number;
  initialHeight?: number;
  isImage?: boolean;
  pageRects: readonly PageScreenRect[];
}): {
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
} | null {
  const {
    clientX,
    clientY,
    offsetX,
    offsetY,
    annWidthPx,
    annHeightPx,
    initialPageIndex,
    initialWidth,
    initialHeight,
    pageRects,
  } = options;

  const validPages = pageRects.filter((r) => r.width > 0 && r.height > 0);
  if (validPages.length === 0) return null;

  const boxLeftPx = clientX - offsetX;
  const boxTopPx = clientY - offsetY;
  const boxCenterY = boxTopPx + annHeightPx / 2;

  let targetPage = validPages[0];
  let bestDistY = Infinity;

  for (const rect of validPages) {
    const bottom = rect.top + rect.height;
    const distY =
      boxCenterY < rect.top
        ? rect.top - boxCenterY
        : boxCenterY > bottom
          ? boxCenterY - bottom
          : 0;

    if (distY < bestDistY) {
      bestDistY = distY;
      targetPage = rect;
      if (distY === 0) break;
    }
  }

  // Keep exact resized width/height when staying on the same page; never inflate small stamps
  const samePage =
    initialPageIndex !== undefined &&
    targetPage.pageIndex === initialPageIndex &&
    initialWidth !== undefined &&
    initialHeight !== undefined;

  const minWFrac = 0.001;
  const minHFrac = 0.001;

  const width = samePage
    ? initialWidth
    : Math.min(0.95, Math.max(minWFrac, annWidthPx / targetPage.width));
  const height = samePage
    ? initialHeight
    : Math.min(0.95, Math.max(minHFrac, annHeightPx / targetPage.height));

  const rawX = (boxLeftPx - targetPage.left) / targetPage.width;
  const rawY = (boxTopPx - targetPage.top) / targetPage.height;

  return {
    pageIndex: targetPage.pageIndex,
    x: Math.min(1 - width, Math.max(0, rawX)),
    y: Math.min(1 - height, Math.max(0, rawY)),
    width,
    height,
  };
}

export function PdfEditorApp({
  initialSystemSignatures = [],
}: {
  initialSystemSignatures?: EmployeeSignatureItem[];
} = {}) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [pages, setPages] = useState<PdfPageView[]>([]);
  const [pageSizes, setPageSizes] = useState<PageSize[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [placementHint, setPlacementHint] = useState<string | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [tool, setTool] = useState<EditorTool>('select');
  const [showHandwritingPad, setShowHandwritingPad] = useState(false);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [textColor, setTextColor] = useState<string>(DEFAULT_TEXT_COLOR);
  const [textBgColor, setTextBgColor] = useState<string>('transparent');
  const [textBorderColor, setTextBorderColor] = useState<string>('transparent');
  const [textBorderWidth, setTextBorderWidth] = useState<number>(0);
  const [lastSolidTextColor, setLastSolidTextColor] = useState<string>(DEFAULT_TEXT_COLOR);
  const [lastSolidTextBgColor, setLastSolidTextBgColor] = useState<string>('#FFFFFF');
  const [lastSolidTextBorderColor, setLastSolidTextBorderColor] = useState<string>('#000000');
  const [fontSize, setFontSize] = useState(16);
  const [textBold, setTextBold] = useState(false);
  const [markColor, setMarkColor] = useState(DEFAULT_HIGHLIGHT);
  const [stampKind, setStampKind] = useState<StampKind>('check');
  const [stampFillColor, setStampFillColor] = useState<string>('transparent');
  const [stampStrokeColor, setStampStrokeColor] = useState<string>(DEFAULT_STAMP_COLOR);
  const [stampStrokeWidth, setStampStrokeWidth] = useState<number>(DEFAULT_STAMP_STROKE_WIDTH);
  const [lastSolidFillColor, setLastSolidFillColor] = useState<string>('#FFFFFF');
  const [lastSolidStrokeColor, setLastSolidStrokeColor] = useState<string>(DEFAULT_STAMP_COLOR);
  const [eyedropperTarget, setEyedropperTarget] = useState<EyedropperTarget | null>(null);
  const [eyedropperHover, setEyedropperHover] = useState<{
    clientX: number;
    clientY: number;
    hex: string;
  } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [pageRangeMode, setPageRangeMode] = useState<ExportPageRangeMode>('all');
  const [rangeStartInput, setRangeStartInput] = useState<string>('1');
  const [rangeEndInput, setRangeEndInput] = useState<string>('1');
  const [customRangeInput, setCustomRangeInput] = useState<string>('1');
  const [visiblePageOnOpen, setVisiblePageOnOpen] = useState<number>(1);
  const [rangeError, setRangeError] = useState<{
    message: string;
    field: 'start' | 'end' | 'custom';
  } | null>(null);
  const [politeRangeAnnounce, setPoliteRangeAnnounce] = useState<string>('');
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [pagesPerFile, setPagesPerFile] = useState(3);
  const [drawStart, setDrawStart] = useState<{
    pageIndex: number;
    x: number;
    y: number;
  } | null>(null);
  const [draftBox, setDraftBox] = useState<{
    pageIndex: number;
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);

  const movePageSelectId = useId();
  const rangeStartId = useId();
  const rangeEndId = useId();
  const customRangeId = useId();
  const customHintId = useId();
  const rangeErrorId = useId();
  const pagesPerFileId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const rangeStartRef = useRef<HTMLInputElement>(null);
  const rangeEndRef = useRef<HTMLInputElement>(null);
  const customRangeRef = useRef<HTMLInputElement>(null);
  const announceTimerRef = useRef<number | null>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const samplerCanvasesRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const pagesStageRef = useRef<HTMLDivElement>(null);
  const annotationsRef = useRef<Annotation[]>(annotations);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [viewZoom, setViewZoom] = useState(1);
  const [renderedPageSizes, setRenderedPageSizes] = useState<
    Record<number, { width: number; height: number }>
  >({});

  useEffect(() => {
    if (pages.length === 0 || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      setRenderedPageSizes((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const idxStr = el.dataset.pageIndex;
          if (idxStr === undefined) continue;
          const idx = Number(idxStr);
          const w = Math.round(entry.contentRect.width);
          const h = Math.round(entry.contentRect.height);
          if (w > 0 && h > 0 && (prev[idx]?.width !== w || prev[idx]?.height !== h)) {
            next[idx] = { width: w, height: h };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    for (const el of pageRefs.current.values()) {
      ro.observe(el);
    }
    return () => ro.disconnect();
  }, [pages, viewZoom]);

  useLayoutEffect(() => {
    annotationsRef.current = annotations;
  });

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    const el = pagesStageRef.current;
    if (!el) return;

    const clampZoom = (z: number) => Math.min(3.5, Math.max(0.5, z));

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.01);
        setViewZoom((prev) => clampZoom(Number((prev * factor).toFixed(3))));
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
        setViewZoom((prev) => clampZoom(Number((prev * factor).toFixed(3))));
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', onGestureStart, { passive: false });
    el.addEventListener('gesturechange', onGestureChange, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
    };
  }, [pdfBytes]);

  useEffect(() => {
    if (!placementHint) return;
    const timer = window.setTimeout(() => setPlacementHint(null), 6000);
    return () => window.clearTimeout(timer);
  }, [placementHint]);

  const selected = useMemo(
    () => annotations.find((a) => a.id === selectedId) ?? null,
    [annotations, selectedId]
  );

  // Toolbar follows the selected annotation; adjusted during render, not in an effect.
  const [toolbarSyncedTo, setToolbarSyncedTo] = useState<Annotation | null>(null);
  if (selected !== toolbarSyncedTo) {
    setToolbarSyncedTo(selected);
    if (selected?.type === 'text') {
      const resolved = resolveTextStyle(selected);
      setTextColor(resolved.color);
      setTextBgColor(resolved.backgroundColor);
      setTextBorderColor(resolved.borderColor);
      setTextBorderWidth(resolved.borderWidth);
      setFontSize(selected.fontSize);
      setTextBold(!!selected.bold);
      if (resolved.color !== 'transparent') {
        setLastSolidTextColor(resolved.color);
      }
      if (resolved.backgroundColor !== 'transparent') {
        setLastSolidTextBgColor(resolved.backgroundColor);
      }
      if (resolved.borderColor !== 'transparent') {
        setLastSolidTextBorderColor(resolved.borderColor);
      }
    } else if (selected?.type === 'stamp') {
      const resolved = resolveStampStyle(selected);
      setStampKind(selected.kind);
      setStampFillColor(resolved.fillColor);
      setStampStrokeColor(resolved.strokeColor);
      setStampStrokeWidth(resolved.strokeWidth);
      if (resolved.fillColor !== 'transparent') {
        setLastSolidFillColor(resolved.fillColor);
      }
      if (resolved.strokeColor !== 'transparent') {
        setLastSolidStrokeColor(resolved.strokeColor);
      }
    }
  }

  // Pre-warm offscreen page canvases when eyedropper is active so pixel sampling is instant (0ms)
  useEffect(() => {
    if (!eyedropperTarget || pages.length === 0) return;
    let cancelled = false;

    for (const p of pages) {
      if (samplerCanvasesRef.current.has(p.pageIndex)) continue;
      const img = new window.Image();
      img.onload = () => {
        if (cancelled) return;
        const c = document.createElement('canvas');
        c.width = Math.max(1, img.naturalWidth);
        c.height = Math.max(1, img.naturalHeight);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, c.width, c.height);
        samplerCanvasesRef.current.set(p.pageIndex, c);
      };
      img.src = p.imageUrl;
    }

    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setEyedropperTarget(null);
        setEyedropperHover(null);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onEsc);
    };
  }, [eyedropperTarget, pages]);

  const samplePageHexAt = useCallback(
    (pageIndex: number, clientX: number, clientY: number): string | null => {
      const el = pageRefs.current.get(pageIndex);
      const canvas = samplerCanvasesRef.current.get(pageIndex);
      if (!el || !canvas) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const u = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const v = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
      const px = Math.min(canvas.width - 1, Math.max(0, Math.round(u * (canvas.width - 1))));
      const py = Math.min(canvas.height - 1, Math.max(0, Math.round(v * (canvas.height - 1))));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      const d = ctx.getImageData(px, py, 1, 1).data;
      const toHex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
      return `#${toHex(d[0] ?? 0)}${toHex(d[1] ?? 0)}${toHex(d[2] ?? 0)}`;
    },
    [],
  );

  const patchStampStyle = useCallback(
    (patch: Partial<Pick<StampAnnotation, 'fillColor' | 'strokeColor' | 'strokeWidth'>>) => {
      const nextFill = patch.fillColor ?? stampFillColor;
      const nextStroke = patch.strokeColor ?? stampStrokeColor;
      const nextWidth =
        typeof patch.strokeWidth === 'number'
          ? Math.max(0, Math.min(20, patch.strokeWidth))
          : stampStrokeWidth;

      if (patch.fillColor !== undefined) {
        setStampFillColor(nextFill);
        if (nextFill !== 'transparent') setLastSolidFillColor(nextFill);
      }
      if (patch.strokeColor !== undefined) {
        setStampStrokeColor(nextStroke);
        if (nextStroke !== 'transparent') setLastSolidStrokeColor(nextStroke);
      }
      if (patch.strokeWidth !== undefined) {
        setStampStrokeWidth(nextWidth);
      }

      if (selected?.type === 'stamp') {
        const fallbackColor =
          nextStroke !== 'transparent'
            ? nextStroke
            : nextFill !== 'transparent'
              ? nextFill
              : selected.color;
        setAnnotations((prev) =>
          prev.map((a) =>
            a.id === selected.id && a.type === 'stamp'
              ? {
                  ...a,
                  color: fallbackColor,
                  fillColor: nextFill,
                  strokeColor: nextStroke,
                  strokeWidth: nextWidth,
                }
              : a,
          ),
        );
      }
    },
    [selected, stampFillColor, stampStrokeColor, stampStrokeWidth],
  );

  const patchTextStyle = useCallback(
    (
      patch: Partial<
        Pick<
          TextAnnotation,
          'color' | 'backgroundColor' | 'borderColor' | 'borderWidth' | 'fontSize' | 'bold'
        >
      >,
    ) => {
      if (patch.color !== undefined) {
        setTextColor(patch.color);
        if (patch.color !== 'transparent') setLastSolidTextColor(patch.color);
      }
      if (patch.backgroundColor !== undefined) {
        setTextBgColor(patch.backgroundColor);
        if (patch.backgroundColor !== 'transparent') {
          setLastSolidTextBgColor(patch.backgroundColor);
        }
      }
      if (patch.borderColor !== undefined) {
        setTextBorderColor(patch.borderColor);
        if (patch.borderColor !== 'transparent') {
          setLastSolidTextBorderColor(patch.borderColor);
        }
      }
      if (patch.borderWidth !== undefined) {
        setTextBorderWidth(Math.min(20, Math.max(0, patch.borderWidth)));
      }
      if (patch.fontSize !== undefined) {
        setFontSize(patch.fontSize);
      }
      if (patch.bold !== undefined) {
        setTextBold(patch.bold);
      }

      if (selected?.type === 'text') {
        setAnnotations((prev) =>
          prev.map((a) => {
            if (a.id !== selected.id || a.type !== 'text') return a;
            return {
              ...a,
              ...patch,
              ...(patch.borderWidth !== undefined
                ? { borderWidth: Math.min(20, Math.max(0, patch.borderWidth)) }
                : {}),
            };
          }),
        );
      }
    },
    [selected],
  );

  const applySampledColor = useCallback(
    (target: EyedropperTarget, hex: string) => {
      const label = EYEDROPPER_LABELS[target].full;
      if (target === 'fill') {
        patchStampStyle({ fillColor: hex });
      } else if (target === 'stroke') {
        const ensuredWidth = stampStrokeWidth === 0 ? DEFAULT_STAMP_STROKE_WIDTH : stampStrokeWidth;
        patchStampStyle({ strokeColor: hex, strokeWidth: ensuredWidth });
      } else if (target === 'text_color') {
        patchTextStyle({ color: hex });
      } else if (target === 'text_bg') {
        patchTextStyle({ backgroundColor: hex });
      } else if (target === 'text_border') {
        const ensuredWidth = textBorderWidth === 0 ? DEFAULT_TEXT_BORDER_WIDTH : textBorderWidth;
        patchTextStyle({ borderColor: hex, borderWidth: ensuredWidth });
      }
      setPlacementHint(`已擷取顏色 ${hex} 並套用至${label}`);
      setEyedropperTarget(null);
      setEyedropperHover(null);
    },
    [patchStampStyle, patchTextStyle, stampStrokeWidth, textBorderWidth],
  );

  const launchNativeEyeDropper = useCallback(
    async (target: EyedropperTarget) => {
      const EyeDropperCtor =
        typeof window !== 'undefined'
          ? (
              window as unknown as {
                EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> };
              }
            ).EyeDropper
          : undefined;
      if (!EyeDropperCtor) return;
      try {
        const res = await new EyeDropperCtor().open();
        if (res?.sRGBHex) {
          applySampledColor(target, res.sRGBHex.toUpperCase());
        }
      } catch {
        // User cancelled OS eyedropper
      }
    },
    [applySampledColor],
  );

  /**
   * Find the PDF page currently most visible in the viewport and its visible center point (0–1).
   */
  const resolveVisiblePagePlacement = useCallback((): {
    pageIndex: number;
    centerX: number;
    centerY: number;
  } => {
    if (typeof window === 'undefined' || pages.length === 0) {
      return { pageIndex: selected?.pageIndex ?? 0, centerX: 0.5, centerY: 0.35 };
    }

    const viewportTop = 110; // below sticky toolbar
    const viewportBottom = window.innerHeight;
    const viewportCenterY = (viewportTop + viewportBottom) / 2;

    let bestPageIndex = selected?.pageIndex ?? 0;
    let bestVisibleOverlap = -1;
    let bestCenterY = 0.35;

    for (const [idx, el] of pageRefs.current.entries()) {
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0 || rect.width <= 0) continue;
      const visibleTop = Math.max(rect.top, viewportTop);
      const visibleBottom = Math.min(rect.bottom, viewportBottom);
      const overlap = Math.max(0, visibleBottom - visibleTop);

      if (overlap > bestVisibleOverlap) {
        bestVisibleOverlap = overlap;
        bestPageIndex = idx;
        const rawY = (viewportCenterY - rect.top) / rect.height;
        bestCenterY = Math.min(0.85, Math.max(0.15, rawY));
      }
    }

    return { pageIndex: bestPageIndex, centerX: 0.5, centerY: bestCenterY };
  }, [pages.length, selected?.pageIndex]);

  const insertMovableImage = useCallback(
    (input: {
      src: string;
      widthPx: number;
      heightPx: number;
      isSignature: boolean;
    }) => {
      const { pageIndex, centerX, centerY } = resolveVisiblePagePlacement();
      const pageMeta = pages[pageIndex] ?? pages[0];
      const { width, height } = computeProportionalPageBox({
        imgWidthPx: input.widthPx,
        imgHeightPx: input.heightPx,
        pageWidthPx: pageMeta?.width ?? 800,
        pageHeightPx: pageMeta?.height ?? 1100,
        isSignature: input.isSignature,
      });

      const x = Math.min(1 - width, Math.max(0, centerX - width / 2));
      const y = Math.min(1 - height, Math.max(0, centerY - height / 2));

      const ann: Annotation = {
        id: uid(),
        type: 'image',
        pageIndex,
        x,
        y,
        width,
        height,
        src: input.src,
        isSignature: input.isSignature,
      };

      setAnnotations((prev) => [...prev, ann]);
      setEditMode(true);
      setTool('select');
      setSelectedId(ann.id);
      if (input.isSignature) {
        setPlacementHint(
          '已將手寫塗鴉轉為可移動圖片！請直接按住圖片拖曳至想貼上的位置（右下角可縮放大小，方向鍵可微調）。'
        );
      }
    },
    [pages, resolveVisiblePagePlacement]
  );

  const loadPdf = useCallback(async (file: File) => {
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setError('請上傳 PDF 檔案');
      return;
    }
    setLoading(true);
    setError(null);
    setPlacementHint(null);
    setAnnotations([]);
    setSelectedId(null);
    setEditMode(false);
    setTool('select');
    setEyedropperTarget(null);
    setEyedropperHover(null);
    samplerCanvasesRef.current.clear();
    try {
      const { loadAndRenderPdf } = await import('./load-pdf');
      const { bytes, pages: rendered } = await loadAndRenderPdf(file);
      const totalLoaded = rendered.length;
      setPdfBytes(bytes);
      setFileName(file.name);
      setPages(rendered);
      setPageSizes(rendered.map((p) => ({ width: p.width, height: p.height })));
      setPageRangeMode('all');
      setRangeStartInput('1');
      setRangeEndInput(String(Math.max(1, totalLoaded)));
      setCustomRangeInput(totalLoaded > 1 ? `1-${totalLoaded}` : '1');
      setRangeError(null);
      setPoliteRangeAnnounce('');
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : '無法讀取 PDF');
      setPdfBytes(null);
      setPages([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const file = e.dataTransfer.files?.[0];
      if (file) void loadPdf(file);
    },
    [loadPdf]
  );

  const updateAnnotation = useCallback((next: Annotation) => {
    setAnnotations((prev) => prev.map((a) => (a.id === next.id ? next : a)));
  }, []);

  const startAnnotationDrag = useCallback(
    (annotationId: string, e: React.PointerEvent) => {
      if (!editMode || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      dragCleanupRef.current?.();
      setSelectedId(annotationId);

      const initialAnn = annotationsRef.current.find((a) => a.id === annotationId);
      if (!initialAnn) return;

      const startPageEl = pageRefs.current.get(initialAnn.pageIndex);
      if (!startPageEl) return;

      const startPageRect = startPageEl.getBoundingClientRect();
      const annWidthPx = Math.max(2, initialAnn.width * startPageRect.width);
      const annHeightPx = Math.max(2, initialAnn.height * startPageRect.height);
      const annLeftPx = startPageRect.left + initialAnn.x * startPageRect.width;
      const annTopPx = startPageRect.top + initialAnn.y * startPageRect.height;

      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const offsetX = e.clientX - annLeftPx;
      const offsetY = e.clientY - annTopPx;

      let hasDragged = false;
      let lastClientX = e.clientX;
      let lastClientY = e.clientY;
      let autoScrollRaf = 0;

      const applyAtPointer = (cx: number, cy: number) => {
        const pageRects: PageScreenRect[] = [];
        for (const [idx, el] of pageRefs.current.entries()) {
          const r = el.getBoundingClientRect();
          pageRects.push({
            pageIndex: idx,
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
          });
        }
        pageRects.sort((a, b) => a.pageIndex - b.pageIndex);

        const nextPos = resolveCrossPageDragUpdate({
          clientX: cx,
          clientY: cy,
          offsetX,
          offsetY,
          annWidthPx,
          annHeightPx,
          initialPageIndex: initialAnn.pageIndex,
          initialWidth: initialAnn.width,
          initialHeight: initialAnn.height,
          pageRects,
        });
        if (!nextPos) return;

        setAnnotations((prev) =>
          prev.map((a) => (a.id === annotationId ? { ...a, ...nextPos } : a))
        );
      };

      const stepAutoScroll = () => {
        if (hasDragged) {
          const topEdge = 128; // below sticky toolbar
          const bottomEdge = window.innerHeight - 64;
          let scrollDeltaY = 0;

          if (lastClientY > bottomEdge) {
            scrollDeltaY = Math.min(22, Math.ceil((lastClientY - bottomEdge) * 0.28));
          } else if (lastClientY < topEdge) {
            scrollDeltaY = -Math.min(22, Math.ceil((topEdge - lastClientY) * 0.28));
          }

          if (scrollDeltaY !== 0) {
            window.scrollBy(0, scrollDeltaY);
            applyAtPointer(lastClientX, lastClientY);
          }
        }
        autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
      };

      const onMove = (ev: PointerEvent) => {
        lastClientX = ev.clientX;
        lastClientY = ev.clientY;
        if (!hasDragged) {
          if (Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) < 3) {
            return;
          }
          hasDragged = true;
        }
        applyAtPointer(ev.clientX, ev.clientY);
      };

      const onWindowScroll = () => {
        if (!hasDragged) return;
        applyAtPointer(lastClientX, lastClientY);
      };

      const cleanup = () => {
        if (autoScrollRaf) window.cancelAnimationFrame(autoScrollRaf);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        window.removeEventListener('scroll', onWindowScroll);
        if (dragCleanupRef.current === cleanup) {
          dragCleanupRef.current = null;
        }
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
      window.addEventListener('scroll', onWindowScroll, { passive: true });
      autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
    },
    [editMode]
  );

  const deleteAnnotation = useCallback((id: string) => {
    setAnnotations((prev) => prev.filter((a) => a.id !== id));
    setSelectedId((cur) => (cur === id ? null : cur));
  }, []);

  const duplicateAnnotation = useCallback((id: string) => {
    setAnnotations((prev) => {
      const src = prev.find((a) => a.id === id);
      if (!src) return prev;
      const offset = 0.03;
      const clone: Annotation = {
        ...src,
        id: uid(),
        x: Math.min(1 - src.width, src.x + offset),
        y: Math.min(1 - src.height, src.y + offset),
      };
      setSelectedId(clone.id);
      return [...prev, clone];
    });
  }, []);

  const addTextAt = (pageIndex: number, x: number, y: number) => {
    const ann: TextAnnotation = {
      id: uid(),
      type: 'text',
      pageIndex,
      x: Math.min(0.72, Math.max(0, x)),
      y: Math.min(0.9, Math.max(0, y)),
      width: 0.28,
      height: 0.06,
      content: '',
      color: textColor,
      backgroundColor: textBgColor,
      borderColor: textBorderColor,
      borderWidth: textBorderWidth,
      fontSize,
      bold: textBold,
    };
    setAnnotations((prev) => [...prev, ann]);
    setSelectedId(ann.id);
    setTool('select');
  };

  const addNoteAt = (pageIndex: number, x: number, y: number) => {
    const ann: Annotation = {
      id: uid(),
      type: 'note',
      pageIndex,
      x: Math.min(0.75, Math.max(0, x)),
      y: Math.min(0.82, Math.max(0, y)),
      width: 0.22,
      height: 0.14,
      content: '',
      color: DEFAULT_NOTE_COLOR,
    };
    setAnnotations((prev) => [...prev, ann]);
    setSelectedId(ann.id);
    setTool('select');
  };

  const addStampAt = (pageIndex: number, x: number, y: number) => {
    const preset = STAMP_PRESETS.find((p) => p.kind === stampKind) ?? STAMP_PRESETS[0];
    const size = preset.defaultSize;
    const height =
      stampKind === 'line' ? Math.max(0.012, size * 0.15) : size;
    const width = stampKind === 'line' ? size : size;
    const fallbackColor =
      stampStrokeColor !== 'transparent'
        ? stampStrokeColor
        : stampFillColor !== 'transparent'
          ? stampFillColor
          : DEFAULT_STAMP_COLOR;
    const ann: Annotation = {
      id: uid(),
      type: 'stamp',
      kind: stampKind,
      color: fallbackColor,
      fillColor: stampFillColor,
      strokeColor: stampStrokeColor,
      strokeWidth: stampStrokeWidth,
      pageIndex,
      x: Math.min(1 - width, Math.max(0, x - width / 2)),
      y: Math.min(1 - height, Math.max(0, y - height / 2)),
      width,
      height,
    };
    setAnnotations((prev) => [...prev, ann]);
    setSelectedId(ann.id);
    setTool('select');
  };

  const onPageClick = (pageIndex: number, e: React.MouseEvent<HTMLDivElement>) => {
    if (!editMode) return;
    if (eyedropperTarget) {
      e.preventDefault();
      e.stopPropagation();
      const sampled = samplePageHexAt(pageIndex, e.clientX, e.clientY);
      if (sampled) {
        applySampledColor(eyedropperTarget, sampled);
      }
      return;
    }

    const el = pageRefs.current.get(pageIndex);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;

    if (tool === 'text') {
      addTextAt(pageIndex, x, y);
      return;
    }
    if (tool === 'note') {
      addNoteAt(pageIndex, x, y);
      return;
    }
    if (tool === 'stamp') {
      addStampAt(pageIndex, x, y);
      return;
    }
    if (tool === 'select') {
      setSelectedId(null);
    }
  };

  const onPagePointerDown = (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (eyedropperTarget) return;
    if (!editMode || (tool !== 'rect' && tool !== 'highlight')) return;
    if ((e.target as HTMLElement).closest('[data-annotation]')) return;
    const el = pageRefs.current.get(pageIndex);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    setDrawStart({ pageIndex, x, y });
    setDraftBox({ pageIndex, x, y, width: 0, height: 0 });
    el.setPointerCapture(e.pointerId);
  };

  const onPagePointerMove = (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (eyedropperTarget) {
      const hex = samplePageHexAt(pageIndex, e.clientX, e.clientY);
      if (hex) {
        setEyedropperHover({ clientX: e.clientX, clientY: e.clientY, hex });
      }
      return;
    }
    if (!drawStart || drawStart.pageIndex !== pageIndex) return;
    const el = pageRefs.current.get(pageIndex);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x2 = (e.clientX - rect.left) / rect.width;
    const y2 = (e.clientY - rect.top) / rect.height;
    const x = Math.min(drawStart.x, x2);
    const y = Math.min(drawStart.y, y2);
    setDraftBox({
      pageIndex,
      x,
      y,
      width: Math.abs(x2 - drawStart.x),
      height: Math.abs(y2 - drawStart.y),
    });
  };

  const onPagePointerUp = (pageIndex: number) => {
    if (!drawStart || drawStart.pageIndex !== pageIndex || !draftBox) {
      setDrawStart(null);
      setDraftBox(null);
      return;
    }
    if (draftBox.width > 0.0015 && draftBox.height > 0.0015) {
      const id = uid();
      if (tool === 'highlight') {
        setAnnotations((prev) => [
          ...prev,
          {
            id,
            type: 'highlight',
            pageIndex,
            x: draftBox.x,
            y: draftBox.y,
            width: draftBox.width,
            height: draftBox.height,
            color: markColor,
          },
        ]);
      } else {
        setAnnotations((prev) => [
          ...prev,
          {
            id,
            type: 'rect',
            pageIndex,
            x: draftBox.x,
            y: draftBox.y,
            width: draftBox.width,
            height: draftBox.height,
            strokeColor: DEFAULT_RECT_STROKE,
            fillColor: 'transparent',
            strokeWidth: 2,
          },
        ]);
      }
      setSelectedId(id);
      setTool('select');
    }
    setDrawStart(null);
    setDraftBox(null);
  };

  const onPickImage = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      setError('請選擇圖片檔');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const src = String(reader.result);
      const probe = new window.Image();
      probe.onload = () => {
        insertMovableImage({
          src,
          widthPx: probe.naturalWidth || 320,
          heightPx: probe.naturalHeight || 200,
          isSignature: false,
        });
      };
      probe.onerror = () => {
        insertMovableImage({
          src,
          widthPx: 320,
          heightPx: 200,
          isSignature: false,
        });
      };
      probe.src = src;
    };
    reader.readAsDataURL(file);
  };

  const openHandwritingModal = () => {
    setError(null);
    setEditMode(true);
    setTool('draw');
    setShowHandwritingPad(true);
  };

  const handleConfirmHandwriting = (cropped: CroppedHandwritingResult) => {
    setShowHandwritingPad(false);
    insertMovableImage({
      src: cropped.dataUrl,
      widthPx: cropped.widthPx,
      heightPx: cropped.heightPx,
      isSignature: true,
    });
  };

  useEffect(() => {
    return () => {
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!showExportDialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !exporting) {
        e.preventDefault();
        setShowExportDialog(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showExportDialog, exporting]);

  const schedulePoliteRangeAnnouncement = useCallback((msg: string) => {
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
    }
    setPoliteRangeAnnounce('');
    announceTimerRef.current = window.setTimeout(() => {
      setPoliteRangeAnnounce(msg);
    }, 450);
  }, []);

  const clearRangeErrorIfValid = useCallback(
    (
      nextMode: ExportPageRangeMode,
      nextStart: string,
      nextEnd: string,
      nextCustom: string,
    ) => {
      if (!rangeError) return;
      const check = resolveExportPageSelection({
        mode: nextMode,
        totalPages: pages.length,
        startRaw: nextStart,
        endRaw: nextEnd,
        customRaw: nextCustom,
      });
      if (check.ok) {
        setRangeError(null);
        if (announceTimerRef.current !== null) {
          window.clearTimeout(announceTimerRef.current);
        }
        setPoliteRangeAnnounce('');
      }
    },
    [pages.length, rangeError],
  );

  const validateRangeOnBlur = useCallback(() => {
    if (pageRangeMode === 'all') return;
    const check = resolveExportPageSelection({
      mode: pageRangeMode,
      totalPages: pages.length,
      startRaw: rangeStartInput,
      endRaw: rangeEndInput,
      customRaw: customRangeInput,
    });
    if (!check.ok) {
      const field = check.invalidField ?? (pageRangeMode === 'custom' ? 'custom' : 'start');
      setRangeError({ message: check.error, field });
      schedulePoliteRangeAnnouncement(check.error);
    }
  }, [
    customRangeInput,
    pageRangeMode,
    pages.length,
    rangeEndInput,
    rangeStartInput,
    schedulePoliteRangeAnnouncement,
  ]);

  const stepPageNumberInput = (
    currentRaw: string,
    delta: 1 | -1,
    setter: (next: string) => void,
    isStart: boolean,
  ) => {
    const total = Math.max(1, pages.length);
    const parsed = Number.parseInt(currentRaw.trim(), 10);
    const base = Number.isNaN(parsed) ? (isStart ? 1 : total) : parsed;
    const nextVal = String(Math.min(total, Math.max(1, base + delta)));
    setter(nextVal);
    clearRangeErrorIfValid(
      pageRangeMode,
      isStart ? nextVal : rangeStartInput,
      isStart ? rangeEndInput : nextVal,
      customRangeInput,
    );
  };

  const openExportDialog = () => {
    if (!pdfBytes) return;
    setError(null);
    setRangeError(null);
    setPoliteRangeAnnounce('');
    const { pageIndex } = resolveVisiblePagePlacement();
    setVisiblePageOnOpen(Math.min(Math.max(1, pages.length), pageIndex + 1));
    setShowExportDialog(true);
  };

  const liveRangeSelection = useMemo(
    () =>
      resolveExportPageSelection({
        mode: pageRangeMode,
        totalPages: pages.length,
        startRaw: rangeStartInput,
        endRaw: rangeEndInput,
        customRaw: customRangeInput,
      }),
    [customRangeInput, pageRangeMode, pages.length, rangeEndInput, rangeStartInput],
  );

  const selectedPageNumbers = useMemo(
    () => (liveRangeSelection.ok ? liveRangeSelection.pageNumbers : []),
    [liveRangeSelection],
  );

  const selectedAnnotationsCount = useMemo(() => {
    if (!liveRangeSelection.ok) return 0;
    const idxSet = new Set(liveRangeSelection.pageIndices);
    return annotations.filter((a) => idxSet.has(a.pageIndex)).length;
  }, [annotations, liveRangeSelection]);

  const splitPreviewChunks = useMemo(() => {
    const per = Math.max(1, Math.floor(pagesPerFile) || 1);
    if (selectedPageNumbers.length === 0) return [];
    const chunks: string[] = [];
    for (let i = 0; i < selectedPageNumbers.length; i += per) {
      const slice = selectedPageNumbers.slice(i, i + per);
      chunks.push(formatCompactPageSummary(slice).displayText);
    }
    return chunks;
  }, [pagesPerFile, selectedPageNumbers]);

  const splitPreviewCount = splitPreviewChunks.length;

  const handleExport = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!pdfBytes || exporting) return;

    const selection = resolveExportPageSelection({
      mode: pageRangeMode,
      totalPages: pages.length,
      startRaw: rangeStartInput,
      endRaw: rangeEndInput,
      customRaw: customRangeInput,
    });

    if (!selection.ok) {
      const field =
        selection.invalidField ?? (pageRangeMode === 'custom' ? 'custom' : 'start');
      setRangeError({ message: selection.error, field });
      if (field === 'start') {
        rangeStartRef.current?.focus();
      } else if (field === 'end') {
        rangeEndRef.current?.focus();
      } else {
        customRangeRef.current?.focus();
      }
      return;
    }

    setRangeError(null);
    setExporting(true);
    setError(null);
    try {
      const source = pdfBytes.slice(0);
      const baseName = (fileName ?? 'document').replace(/\.pdf$/i, '');

      const {
        downloadPdfBytes,
        exportAnnotatedPdf,
        extractPdfPages,
        splitPdfByPageCount,
      } = await import('./export-pdf');

      const selectedSet = new Set(selection.pageIndices);
      const relevantAnnotations = annotations.filter((a) =>
        selectedSet.has(a.pageIndex),
      );

      let workingBytes: Uint8Array;
      if (relevantAnnotations.length > 0) {
        workingBytes = await exportAnnotatedPdf(
          source,
          relevantAnnotations,
          pageSizes,
          selectedSet,
        );
      } else {
        workingBytes = new Uint8Array(source);
      }

      const isFullInOrder =
        selection.pageIndices.length === pages.length &&
        selection.pageIndices.every((idx, idxPos) => idx === idxPos);

      if (!isFullInOrder) {
        workingBytes = await extractPdfPages(workingBytes, selection.pageIndices);
      }

      if (splitEnabled) {
        const per = Math.max(1, Math.floor(pagesPerFile) || 1);
        const chunks = await splitPdfByPageCount(
          workingBytes,
          per,
          selection.pageNumbers,
        );
        for (let i = 0; i < chunks.length; i++) {
          const chunk = chunks[i]!;
          const name = `${baseName}-edited-${chunk.fileSlug}.pdf`;
          downloadPdfBytes(chunk.bytes, name);
          // Stagger downloads so browsers don't block subsequent files
          if (i < chunks.length - 1) {
            await new Promise((r) => setTimeout(r, 350));
          }
        }
      } else {
        const suffix =
          pageRangeMode === 'all' ? 'edited.pdf' : `edited-${selection.fileSlug}.pdf`;
        downloadPdfBytes(workingBytes, `${baseName}-${suffix}`);
      }

      setShowExportDialog(false);
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : '匯出失敗');
    } finally {
      setExporting(false);
    }
  };

  const clearDoc = () => {
    setPdfBytes(null);
    setPages([]);
    setPageSizes([]);
    setAnnotations([]);
    setSelectedId(null);
    setFileName(null);
    setEditMode(false);
    setTool('select');
    setShowHandwritingPad(false);
    setEyedropperTarget(null);
    setEyedropperHover(null);
    samplerCanvasesRef.current.clear();
    setError(null);
    setPlacementHint(null);
    setRangeError(null);
    setPoliteRangeAnnounce('');
    setPageRangeMode('all');
    setShowExportDialog(false);
  };

  return (
    <main className="page-shell !max-w-7xl">
      <section className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="section-title">
            <Link href="/tools" className="hover:text-td-blue">
              工具區
            </Link>
            {' / '}
            PDF
          </p>
          <h1 className="page-title">PDF 編輯器</h1>
          <p className="page-subtitle">
            疊加簽名、文字、圖片、框線與螢光筆並匯出。
          </p>
        </div>
        <Link href="/tools" className="btn-ghost text-sm">
          ← 返回工具區
        </Link>
      </section>

      {error && !pdfBytes && (
        <p className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}

      {!pdfBytes && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
          className={`card flex min-h-[720px] flex-col items-center justify-center border-dashed text-center transition ${
            dragOver ? 'border-td-blue bg-td-blue-light/50' : 'border-td-border'
          }`}
        >
          <p className="text-lg font-semibold text-td-blue-dark">拖曳 PDF 到此處</p>
          <p className="mt-2 text-sm text-td-muted">或從本機選擇檔案</p>
          <button
            type="button"
            className="btn-primary mt-6"
            onClick={() => fileInputRef.current?.click()}
            disabled={loading}
          >
            {loading ? '載入中…' : '選擇 PDF'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadPdf(f);
            }}
          />
        </div>
      )}

      {pdfBytes && (
        <div className="sticky top-16 z-30 -mx-4 mb-4 border-b border-td-border bg-td-surface/95 px-4 py-3 shadow-sm backdrop-blur sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          {error && (
            <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          {placementHint && !error && (
            <p
              role="status"
              className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800"
            >
              {placementHint}
            </p>
          )}
          {eyedropperTarget && (
            <div
              role="status"
              className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-td-blue/40 bg-td-blue-light px-3 py-2 text-xs font-medium text-td-blue-dark"
            >
              <span>
                色彩擷取器已開啟（目標：
                <strong>{EYEDROPPER_LABELS[eyedropperTarget].full}</strong>
                ）— 請直接在下方 PDF 頁面上點選欲擷取的顏色
              </span>
              <div className="flex items-center gap-2">
                {typeof window !== 'undefined' && 'EyeDropper' in window && (
                  <button
                    type="button"
                    onClick={() => void launchNativeEyeDropper(eyedropperTarget)}
                    className="rounded-md border border-td-blue/40 bg-white px-2.5 py-1 text-xs font-semibold text-td-blue hover:bg-td-blue hover:text-white"
                  >
                    系統全螢幕滴管
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setEyedropperTarget(null);
                    setEyedropperHover(null);
                  }}
                  className="rounded-md bg-white px-2.5 py-1 text-xs font-medium text-td-muted hover:bg-td-line"
                >
                  取消 (Esc)
                </button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={editMode ? 'btn-primary' : 'btn-secondary'}
              onClick={() => {
                setEditMode((v) => !v);
                if (editMode) {
                  setTool('select');
                  setShowHandwritingPad(false);
                }
              }}
            >
              {editMode ? '結束編輯' : '編輯'}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={exporting}
              title="匯出 PDF（可指定頁數範圍或拆分）"
              onClick={openExportDialog}
            >
              {exporting ? '匯出中…' : '匯出 PDF'}
            </button>
            <button type="button" className="btn-ghost" onClick={clearDoc}>
              重新選擇檔案
            </button>
            {fileName && (
              <span className="ml-auto truncate text-xs text-td-muted sm:max-w-[40%]">
                {fileName}
                {pages.length > 0 ? ` · ${pages.length} 頁` : ''}
                {annotations.length > 0 ? ` · ${annotations.length} 個註解` : ''}
              </span>
            )}
          </div>

          {editMode && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-td-border/80 pt-3">
              <ToolButton active={tool === 'select'} onClick={() => setTool('select')} label="選取" />
              <ToolButton active={tool === 'text'} onClick={() => setTool('text')} label="文字" />
              <ToolButton
                active={tool === 'image'}
                onClick={() => {
                  setTool('image');
                  imageInputRef.current?.click();
                }}
                label="圖片"
              />
              <ToolButton
                active={tool === 'draw' || showHandwritingPad}
                onClick={openHandwritingModal}
                label="手寫塗鴉"
              />
              <ToolButton active={tool === 'rect'} onClick={() => setTool('rect')} label="框線" />
              <ToolButton
                active={tool === 'highlight'}
                onClick={() => setTool('highlight')}
                label="螢光筆"
              />
              <ToolButton active={tool === 'note'} onClick={() => setTool('note')} label="便利貼" />
              <ToolButton active={tool === 'stamp'} onClick={() => setTool('stamp')} label="圖章" />

              <span className="mx-1 hidden h-6 w-px bg-td-border sm:inline" />

              {(tool === 'stamp' || selected?.type === 'stamp') && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {STAMP_PRESETS.map((preset) => {
                      const isActive =
                        selected?.type === 'stamp'
                          ? selected.kind === preset.kind
                          : tool === 'stamp' && stampKind === preset.kind;
                      return (
                        <button
                          key={preset.kind}
                          type="button"
                          title={preset.label}
                          onClick={() => {
                            setStampKind(preset.kind);
                            const nextFilled = isFilledStampKind(preset.kind);
                            if (selected?.type === 'stamp') {
                              const curStyle = resolveStampStyle(selected);
                              let nextFill = curStyle.fillColor;
                              let nextStroke = curStyle.strokeColor;
                              let nextW = curStyle.strokeWidth;

                              if (nextFilled && nextFill === 'transparent') {
                                nextFill =
                                  nextStroke !== 'transparent' ? nextStroke : lastSolidFillColor;
                              } else if (!nextFilled && nextStroke === 'transparent') {
                                nextStroke =
                                  nextFill !== 'transparent' ? nextFill : lastSolidStrokeColor;
                                if (nextW === 0) nextW = DEFAULT_STAMP_STROKE_WIDTH;
                              }

                              setStampFillColor(nextFill);
                              setStampStrokeColor(nextStroke);
                              setStampStrokeWidth(nextW);
                              updateAnnotation({
                                ...selected,
                                kind: preset.kind,
                                fillColor: nextFill,
                                strokeColor: nextStroke,
                                strokeWidth: nextW,
                              });
                            } else {
                              setTool('stamp');
                              if (nextFilled && stampFillColor === 'transparent') {
                                setStampFillColor(lastSolidStrokeColor);
                                setStampStrokeColor('transparent');
                              } else if (!nextFilled && stampStrokeColor === 'transparent') {
                                setStampStrokeColor(lastSolidStrokeColor);
                                setStampFillColor('transparent');
                                if (stampStrokeWidth === 0) {
                                  setStampStrokeWidth(DEFAULT_STAMP_STROKE_WIDTH);
                                }
                              }
                            }
                          }}
                          className={`flex h-9 w-9 items-center justify-center rounded-lg border p-1.5 transition ${
                            isActive
                              ? 'border-td-blue bg-td-blue-light'
                              : 'border-td-border bg-white hover:bg-td-surface'
                          }`}
                        >
                          <StampGlyph kind={preset.kind} color="#1E293B" />
                        </button>
                      );
                    })}
                  </div>

                  <StampColorChannelControl
                    label="內部"
                    value={stampFillColor}
                    fallbackHex={lastSolidFillColor}
                    sampling={eyedropperTarget === 'fill'}
                    onPickHex={(hex) => patchStampStyle({ fillColor: hex })}
                    onToggleTransparent={() =>
                      patchStampStyle({
                        fillColor:
                          stampFillColor === 'transparent' ? lastSolidFillColor : 'transparent',
                      })
                    }
                    onToggleEyedropper={() => {
                      setEyedropperHover(null);
                      setEyedropperTarget((cur) => (cur === 'fill' ? null : 'fill'));
                    }}
                  />

                  <StampColorChannelControl
                    label="框線"
                    value={stampStrokeColor}
                    fallbackHex={lastSolidStrokeColor}
                    sampling={eyedropperTarget === 'stroke'}
                    onPickHex={(hex) =>
                      patchStampStyle({
                        strokeColor: hex,
                        strokeWidth:
                          stampStrokeWidth === 0 ? DEFAULT_STAMP_STROKE_WIDTH : stampStrokeWidth,
                      })
                    }
                    onToggleTransparent={() =>
                      patchStampStyle({
                        strokeColor:
                          stampStrokeColor === 'transparent' ? lastSolidStrokeColor : 'transparent',
                      })
                    }
                    onToggleEyedropper={() => {
                      setEyedropperHover(null);
                      setEyedropperTarget((cur) => (cur === 'stroke' ? null : 'stroke'));
                    }}
                  />

                  <div className="flex items-center gap-1.5 rounded-lg border border-td-border bg-white px-2.5 py-1 text-xs text-td-muted">
                    <span className="font-medium text-td-blue-dark">粗細</span>
                    <input
                      type="range"
                      min={0}
                      max={12}
                      step={0.5}
                      value={stampStrokeWidth}
                      onChange={(e) => {
                        const nextW = Number(e.target.value);
                        patchStampStyle({
                          strokeWidth: nextW,
                          ...(nextW > 0 && stampStrokeColor === 'transparent'
                            ? { strokeColor: lastSolidStrokeColor }
                            : {}),
                        });
                      }}
                      className="w-20 cursor-pointer accent-td-blue"
                      aria-label="圖章框線粗細"
                    />
                    <input
                      type="number"
                      min={0}
                      max={20}
                      step={0.5}
                      value={stampStrokeWidth}
                      onChange={(e) => {
                        const nextW = Math.max(0, Math.min(20, Number(e.target.value) || 0));
                        patchStampStyle({
                          strokeWidth: nextW,
                          ...(nextW > 0 && stampStrokeColor === 'transparent'
                            ? { strokeColor: lastSolidStrokeColor }
                            : {}),
                        });
                      }}
                      className="w-12 rounded border border-td-border px-1 py-0.5 text-right font-mono text-xs tabular-nums text-td-blue-dark"
                      aria-label="圖章框線粗細數值"
                    />
                    <span className="text-xs text-td-muted">px</span>
                  </div>
                </div>
              )}

              {(tool === 'text' || selected?.type === 'text') && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-td-border bg-td-subtle/70 px-2.5 py-1.5">
                  <StampColorChannelControl
                    label="文字"
                    value={textColor}
                    fallbackHex={lastSolidTextColor}
                    sampling={eyedropperTarget === 'text_color'}
                    onPickHex={(hex) => patchTextStyle({ color: hex })}
                    onToggleTransparent={() =>
                      patchTextStyle({
                        color: textColor === 'transparent' ? lastSolidTextColor : 'transparent',
                      })
                    }
                    onToggleEyedropper={() => {
                      setEyedropperHover(null);
                      setEyedropperTarget((cur) => (cur === 'text_color' ? null : 'text_color'));
                    }}
                  />

                  <StampColorChannelControl
                    label="背景"
                    value={textBgColor}
                    fallbackHex={lastSolidTextBgColor}
                    sampling={eyedropperTarget === 'text_bg'}
                    onPickHex={(hex) => patchTextStyle({ backgroundColor: hex })}
                    onToggleTransparent={() =>
                      patchTextStyle({
                        backgroundColor:
                          textBgColor === 'transparent' ? lastSolidTextBgColor : 'transparent',
                      })
                    }
                    onToggleEyedropper={() => {
                      setEyedropperHover(null);
                      setEyedropperTarget((cur) => (cur === 'text_bg' ? null : 'text_bg'));
                    }}
                  />

                  <StampColorChannelControl
                    label="框線"
                    value={textBorderColor}
                    fallbackHex={lastSolidTextBorderColor}
                    sampling={eyedropperTarget === 'text_border'}
                    onPickHex={(hex) =>
                      patchTextStyle({
                        borderColor: hex,
                        borderWidth:
                          textBorderWidth === 0 ? DEFAULT_TEXT_BORDER_WIDTH : textBorderWidth,
                      })
                    }
                    onToggleTransparent={() => {
                      const turningSolid = textBorderColor === 'transparent';
                      patchTextStyle({
                        borderColor: turningSolid ? lastSolidTextBorderColor : 'transparent',
                        ...(turningSolid && textBorderWidth === 0
                          ? { borderWidth: DEFAULT_TEXT_BORDER_WIDTH }
                          : {}),
                      });
                    }}
                    onToggleEyedropper={() => {
                      setEyedropperHover(null);
                      setEyedropperTarget((cur) =>
                        cur === 'text_border' ? null : 'text_border',
                      );
                    }}
                  />

                  <div className="flex items-center gap-1.5 rounded-lg border border-td-border bg-white px-2.5 py-1 text-xs text-td-muted">
                    <span className="font-medium text-td-blue-dark">粗細</span>
                    <input
                      type="range"
                      min={0}
                      max={12}
                      step={0.5}
                      value={textBorderWidth}
                      onChange={(e) => {
                        const nextW = Number(e.target.value);
                        patchTextStyle({
                          borderWidth: nextW,
                          ...(nextW > 0 && textBorderColor === 'transparent'
                            ? { borderColor: lastSolidTextBorderColor }
                            : {}),
                        });
                      }}
                      className="w-20 cursor-pointer accent-td-blue"
                      aria-label="文字框線粗細"
                    />
                    <input
                      type="number"
                      min={0}
                      max={20}
                      step={0.5}
                      value={textBorderWidth}
                      onChange={(e) => {
                        const nextW = Math.min(20, Math.max(0, Number(e.target.value) || 0));
                        patchTextStyle({
                          borderWidth: nextW,
                          ...(nextW > 0 && textBorderColor === 'transparent'
                            ? { borderColor: lastSolidTextBorderColor }
                            : {}),
                        });
                      }}
                      className="w-12 rounded border border-td-border px-1 py-0.5 text-right font-mono text-xs tabular-nums text-td-blue-dark"
                      aria-label="文字框線粗細數值"
                    />
                    <span className="text-xs text-td-muted">px</span>
                  </div>

                  <label className="flex items-center gap-1.5 rounded-lg border border-td-border bg-white px-2.5 py-1 text-xs text-td-muted">
                    <span className="font-medium text-td-blue-dark">字級</span>
                    <input
                      type="number"
                      min={4}
                      max={72}
                      value={fontSize}
                      onChange={(e) => {
                        const next = Math.min(72, Math.max(4, Number(e.target.value) || 4));
                        patchTextStyle({ fontSize: next });
                      }}
                      className="w-12 rounded border border-td-border px-1 py-0.5 text-right font-mono text-xs tabular-nums text-td-blue-dark"
                    />
                  </label>

                  <button
                    type="button"
                    className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                      textBold
                        ? 'border-td-blue bg-td-blue text-white'
                        : 'border-td-border bg-white text-td-blue-dark hover:bg-td-subtle'
                    }`}
                    onClick={() => patchTextStyle({ bold: !textBold })}
                  >
                    粗體 B
                  </button>
                </div>
              )}

              {(tool === 'highlight' || selected?.type === 'highlight') && (
                <label className="flex items-center gap-1.5 text-xs text-td-muted">
                  螢光色
                  <input
                    type="color"
                    value={markColor}
                    onChange={(e) => {
                      setMarkColor(e.target.value);
                      if (selected?.type === 'highlight') {
                        updateAnnotation({ ...selected, color: e.target.value });
                      }
                    }}
                    className="h-8 w-10 cursor-pointer rounded border border-td-border bg-white"
                  />
                </label>
              )}

              {selected && (
                <>
                  {pages.length > 1 && (
                    <div className="flex items-center gap-1.5 text-xs text-td-muted">
                      <label htmlFor={movePageSelectId}>移至</label>
                      <select
                        id={movePageSelectId}
                        value={selected.pageIndex}
                        onChange={(e) => {
                          const targetIdx = Number(e.target.value);
                          if (!Number.isNaN(targetIdx)) {
                            updateAnnotation({ ...selected, pageIndex: targetIdx });
                            pageRefs.current
                              .get(targetIdx)
                              ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                          }
                        }}
                        className="rounded-md border border-td-border bg-white py-1 pl-2 pr-7 text-xs text-td-blue-dark"
                      >
                        {pages.map((p) => (
                          <option key={p.pageIndex} value={p.pageIndex}>
                            第 {p.pageIndex + 1} 頁
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <button
                    type="button"
                    className="btn-secondary !py-1.5"
                    onClick={() => duplicateAnnotation(selected.id)}
                  >
                    複製選取
                  </button>
                  <button
                    type="button"
                    className="btn-ghost !text-red-600 hover:!bg-red-50"
                    onClick={() => deleteAnnotation(selected.id)}
                  >
                    刪除選取
                  </button>
                </>
              )}

              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void onPickImage(f);
                  e.target.value = '';
                }}
              />
            </div>
          )}
        </div>
      )}

      {pdfBytes && (
        <div ref={pagesStageRef} className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-td-muted">
              {editMode && tool === 'text' && '點擊頁面放置文字框；用上方「⠿ 拖曳」移動'}
              {editMode && tool === 'note' && '點擊頁面放置便利貼；用上方把手拖曳'}
              {editMode && tool === 'stamp' && '選圖章後點頁面放置；可拖曳縮放'}
              {editMode && (tool === 'rect' || tool === 'highlight') && '在頁面上拖曳繪製'}
              {editMode &&
                tool === 'select' &&
                selected?.type === 'image' &&
                '按住手寫簽名或圖片可直接拖曳至想貼上的位置；拖拉右下角等比例縮放（方向鍵可微調）'}
              {editMode && selectedId && ' · 點空白處或按 Esc 取消選取'}
              {!editMode && '往下滑瀏覽各頁；支援觸控板雙指縮放與 Ctrl/Cmd + 滑鼠滾輪縮放'}
            </p>
            <div className="flex items-center gap-1 rounded-lg border border-td-border bg-white px-2 py-1 text-xs">
              <button
                type="button"
                onClick={() => setViewZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
                className="px-1.5 font-bold text-td-blue-dark hover:text-td-blue"
                title="縮小"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => setViewZoom(1)}
                className="min-w-[44px] text-center font-mono font-semibold text-td-blue-dark"
                title="重設為 100%"
              >
                {Math.round(viewZoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setViewZoom((z) => Math.min(3.5, Number((z + 0.15).toFixed(2))))}
                className="px-1.5 font-bold text-td-blue-dark hover:text-td-blue"
                title="放大"
              >
                +
              </button>
            </div>
          </div>

          {pages.map((page) => (
            <div
              key={page.pageIndex}
              className={`card !p-3 ${viewZoom > 1 ? 'overflow-x-auto pt-7' : 'overflow-visible'}`}
            >
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-td-muted">
                第 {page.pageIndex + 1} 頁
              </p>
              <div
                ref={(el) => {
                  if (el) pageRefs.current.set(page.pageIndex, el);
                  else pageRefs.current.delete(page.pageIndex);
                }}
                data-annotation-page
                data-page-index={page.pageIndex}
                className={`relative mx-auto overflow-visible rounded-md border border-td-border bg-white shadow-sm transition-[width] duration-75 ${
                  eyedropperTarget ? 'cursor-crosshair' : ''
                }`}
                style={{ width: page.width * viewZoom, maxWidth: viewZoom > 1 ? 'none' : '100%' }}
                onClick={(e) => onPageClick(page.pageIndex, e)}
                onPointerDown={(e) => onPagePointerDown(page.pageIndex, e)}
                onPointerMove={(e) => onPagePointerMove(page.pageIndex, e)}
                onPointerUp={() => onPagePointerUp(page.pageIndex)}
                onPointerLeave={() => {
                  if (eyedropperTarget) setEyedropperHover(null);
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={page.imageUrl}
                  alt={`第 ${page.pageIndex + 1} 頁`}
                  className="block h-auto w-full rounded-md select-none"
                  style={{ aspectRatio: `${page.width} / ${page.height}` }}
                  draggable={false}
                />

                {annotations
                  .filter((a) => a.pageIndex === page.pageIndex)
                  .map((ann) => {
                    const domSize = renderedPageSizes[page.pageIndex];
                    const effectivePageW = domSize?.width ?? page.width * viewZoom;
                    const effectivePageH = domSize?.height ?? page.height * viewZoom;
                    return (
                      <div key={ann.id} data-annotation>
                        <AnnotationLayer
                          annotation={ann}
                          selected={selectedId === ann.id}
                          editable={editMode}
                          eyedropperActive={eyedropperTarget !== null}
                          pageWidth={effectivePageW}
                          pageHeight={effectivePageH}
                          basePageWidth={page.width}
                          basePageHeight={page.height}
                          onSelect={setSelectedId}
                          onDeselect={() => setSelectedId(null)}
                          onStartDrag={startAnnotationDrag}
                          onChange={updateAnnotation}
                          onDelete={deleteAnnotation}
                          onDuplicate={duplicateAnnotation}
                        />
                      </div>
                    );
                  })}

                {draftBox && draftBox.pageIndex === page.pageIndex && (
                  <div
                    className="pointer-events-none absolute border-2 border-dashed border-td-blue bg-td-blue/10"
                    style={{
                      left: `${draftBox.x * 100}%`,
                      top: `${draftBox.y * 100}%`,
                      width: `${draftBox.width * 100}%`,
                      height: `${draftBox.height * 100}%`,
                    }}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <HandwritingPadModal
        open={showHandwritingPad}
        initialSystemSignatures={initialSystemSignatures}
        onClose={() => {
          setShowHandwritingPad(false);
          if (tool === 'draw') setTool('select');
        }}
        onConfirm={handleConfirmHandwriting}
      />

      {eyedropperTarget && eyedropperHover && (
        <div
          className="pointer-events-none fixed z-50 flex items-center gap-2 rounded-full border border-td-border-strong bg-slate-900/95 px-3 py-1.5 text-xs text-white shadow-xl"
          style={{
            left: Math.min(
              (typeof window !== 'undefined' ? window.innerWidth : 1200) - 180,
              eyedropperHover.clientX + 16,
            ),
            top: Math.max(12, eyedropperHover.clientY - 42),
          }}
        >
          <span
            className="h-5 w-5 shrink-0 rounded-full border-2 border-white shadow-inner"
            style={{ backgroundColor: eyedropperHover.hex }}
          />
          <span className="font-mono font-semibold tracking-tight">{eyedropperHover.hex}</span>
          <span className="text-xs text-td-muted">
            → {EYEDROPPER_LABELS[eyedropperTarget].short}
          </span>
        </div>
      )}

      {showExportDialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-td-blue-dark/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-dialog-title"
          onClick={() => !exporting && setShowExportDialog(false)}
        >
          <form
            noValidate
            aria-labelledby="export-dialog-title"
            onSubmit={(e) => void handleExport(e)}
            className="card my-auto w-full max-w-md shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="export-dialog-title" className="text-lg font-bold text-td-blue-dark">
              匯出設定
            </h2>
            <p className="mt-1 text-sm text-td-muted">
              目前共 {pages.length} 頁
              {annotations.length > 0
                ? `，含 ${annotations.length} 個註解`
                : '（尚未加入註解，將匯出原檔）'}
            </p>

            <div aria-live="polite" className="sr-only">
              {politeRangeAnnounce}
            </div>

            <fieldset className="mt-5 space-y-2">
              <legend className="mb-2 text-sm font-semibold text-td-blue-dark">
                匯出頁數範圍
              </legend>

              {/* Option 1: All pages */}
              <div
                className={`rounded-lg border px-3 py-2.5 transition ${
                  pageRangeMode === 'all'
                    ? 'border-td-blue bg-td-blue-light/40'
                    : 'border-td-border bg-td-surface hover:border-td-border-strong'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    id={`${rangeStartId}-mode-all`}
                    type="radio"
                    name="pageRangeMode"
                    value="all"
                    checked={pageRangeMode === 'all'}
                    onChange={() => {
                      setPageRangeMode('all');
                      setRangeError(null);
                      setPoliteRangeAnnounce('');
                    }}
                    className="mt-1 h-4 w-4 cursor-pointer accent-td-blue"
                  />
                  <label
                    htmlFor={`${rangeStartId}-mode-all`}
                    className="flex-1 cursor-pointer select-none"
                  >
                    <span className="block text-sm font-semibold text-td-blue-dark">
                      全部頁面
                    </span>
                    <span className="mt-0.5 block text-xs text-td-muted">
                      匯出完整文件（第 1–{pages.length} 頁）
                    </span>
                  </label>
                </div>
              </div>

              {/* Option 2: From page X to page Y */}
              <div
                className={`rounded-lg border px-3 py-2.5 transition ${
                  pageRangeMode === 'from_to'
                    ? 'border-td-blue bg-td-blue-light/40'
                    : 'border-td-border bg-td-surface hover:border-td-border-strong'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    id={`${rangeStartId}-mode-from-to`}
                    type="radio"
                    name="pageRangeMode"
                    value="from_to"
                    checked={pageRangeMode === 'from_to'}
                    onChange={() => {
                      setPageRangeMode('from_to');
                      setRangeError(null);
                      setPoliteRangeAnnounce('');
                    }}
                    className="mt-1 h-4 w-4 cursor-pointer accent-td-blue"
                  />
                  <label
                    htmlFor={`${rangeStartId}-mode-from-to`}
                    className="flex-1 cursor-pointer select-none"
                  >
                    <span className="block text-sm font-semibold text-td-blue-dark">
                      指定起訖頁數
                    </span>
                    <span className="mt-0.5 block text-xs text-td-muted">
                      自由設定要從第幾頁匯出到第幾頁
                    </span>
                  </label>
                </div>

                {pageRangeMode === 'from_to' && (
                  <div className="mt-3 border-t border-td-border/70 pt-3">
                    <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2.5">
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor={rangeStartId}
                          className="text-xs font-medium text-td-blue-dark"
                        >
                          起始頁（1–{pages.length}）
                        </label>
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-td-muted">第</span>
                          <input
                            ref={rangeStartRef}
                            id={rangeStartId}
                            name="rangeStart"
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            autoComplete="off"
                            spellCheck={false}
                            enterKeyHint="next"
                            value={rangeStartInput}
                            aria-invalid={rangeError?.field === 'start' ? 'true' : 'false'}
                            aria-describedby={
                              rangeError?.field === 'start' ? rangeErrorId : undefined
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              setRangeStartInput(val);
                              clearRangeErrorIfValid(
                                'from_to',
                                val,
                                rangeEndInput,
                                customRangeInput,
                              );
                            }}
                            onBlur={validateRangeOnBlur}
                            onKeyDown={(e) => {
                              if (e.key === 'ArrowUp') {
                                e.preventDefault();
                                stepPageNumberInput(rangeStartInput, 1, setRangeStartInput, true);
                              } else if (e.key === 'ArrowDown') {
                                e.preventDefault();
                                stepPageNumberInput(rangeStartInput, -1, setRangeStartInput, true);
                              }
                            }}
                            className={`w-full rounded-md border bg-white px-2.5 py-1.5 text-right font-mono text-base tabular-nums text-td-blue-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 sm:text-sm ${
                              rangeError?.field === 'start'
                                ? 'border-red-500 bg-red-50/40'
                                : 'border-td-border-strong'
                            }`}
                          />
                          <span className="text-xs text-td-muted">頁</span>
                        </div>
                      </div>

                      <span
                        aria-hidden="true"
                        className="pb-2 text-xs font-medium text-td-muted"
                      >
                        到
                      </span>

                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor={rangeEndId}
                          className="text-xs font-medium text-td-blue-dark"
                        >
                          結束頁（1–{pages.length}）
                        </label>
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-td-muted">第</span>
                          <input
                            ref={rangeEndRef}
                            id={rangeEndId}
                            name="rangeEnd"
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            autoComplete="off"
                            spellCheck={false}
                            enterKeyHint="done"
                            value={rangeEndInput}
                            aria-invalid={rangeError?.field === 'end' ? 'true' : 'false'}
                            aria-describedby={
                              rangeError?.field === 'end' ? rangeErrorId : undefined
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              setRangeEndInput(val);
                              clearRangeErrorIfValid(
                                'from_to',
                                rangeStartInput,
                                val,
                                customRangeInput,
                              );
                            }}
                            onBlur={validateRangeOnBlur}
                            onKeyDown={(e) => {
                              if (e.key === 'ArrowUp') {
                                e.preventDefault();
                                stepPageNumberInput(rangeEndInput, 1, setRangeEndInput, false);
                              } else if (e.key === 'ArrowDown') {
                                e.preventDefault();
                                stepPageNumberInput(rangeEndInput, -1, setRangeEndInput, false);
                              }
                            }}
                            className={`w-full rounded-md border bg-white px-2.5 py-1.5 text-right font-mono text-base tabular-nums text-td-blue-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 sm:text-sm ${
                              rangeError?.field === 'end'
                                ? 'border-red-500 bg-red-50/40'
                                : 'border-td-border-strong'
                            }`}
                          />
                          <span className="text-xs text-td-muted">頁</span>
                        </div>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-td-muted">快速帶入：</span>
                      <button
                        type="button"
                        onClick={() => {
                          const p = String(visiblePageOnOpen);
                          setRangeStartInput(p);
                          setRangeEndInput(p);
                          setRangeError(null);
                          setPoliteRangeAnnounce('');
                        }}
                        className="rounded border border-td-border-strong bg-white px-2 py-0.5 text-xs font-medium text-td-blue-dark transition hover:border-td-blue hover:text-td-blue"
                      >
                        僅目前頁（第 {visiblePageOnOpen} 頁）
                      </button>
                      {pages.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            setRangeStartInput('1');
                            setRangeEndInput(String(pages.length));
                            setRangeError(null);
                            setPoliteRangeAnnounce('');
                          }}
                          className="rounded border border-td-border-strong bg-white px-2 py-0.5 text-xs font-medium text-td-blue-dark transition hover:border-td-blue hover:text-td-blue"
                        >
                          第 1–{pages.length} 頁
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Option 3: Custom multi-segment page numbers */}
              <div
                className={`rounded-lg border px-3 py-2.5 transition ${
                  pageRangeMode === 'custom'
                    ? 'border-td-blue bg-td-blue-light/40'
                    : 'border-td-border bg-td-surface hover:border-td-border-strong'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    id={`${rangeStartId}-mode-custom`}
                    type="radio"
                    name="pageRangeMode"
                    value="custom"
                    checked={pageRangeMode === 'custom'}
                    onChange={() => {
                      setPageRangeMode('custom');
                      setRangeError(null);
                      setPoliteRangeAnnounce('');
                    }}
                    className="mt-1 h-4 w-4 cursor-pointer accent-td-blue"
                  />
                  <label
                    htmlFor={`${rangeStartId}-mode-custom`}
                    className="flex-1 cursor-pointer select-none"
                  >
                    <span className="block text-sm font-semibold text-td-blue-dark">
                      自訂跳頁或多段範圍
                    </span>
                    <span className="mt-0.5 block text-xs text-td-muted">
                      例如輸入 1-2, 4 或 1, 3, 5
                    </span>
                  </label>
                </div>

                {pageRangeMode === 'custom' && (
                  <div className="mt-3 flex flex-col gap-1 border-t border-td-border/70 pt-3">
                    <label
                      htmlFor={customRangeId}
                      className="text-xs font-medium text-td-blue-dark"
                    >
                      指定頁碼（共 {pages.length} 頁）
                    </label>
                    <input
                      ref={customRangeRef}
                      id={customRangeId}
                      name="customRange"
                      type="text"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint="done"
                      placeholder={pages.length >= 3 ? '例如：1-2, 3' : '例如：1'}
                      value={customRangeInput}
                      aria-invalid={rangeError?.field === 'custom' ? 'true' : 'false'}
                      aria-describedby={
                        rangeError?.field === 'custom'
                          ? `${customHintId} ${rangeErrorId}`
                          : customHintId
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        setCustomRangeInput(val);
                        clearRangeErrorIfValid(
                          'custom',
                          rangeStartInput,
                          rangeEndInput,
                          val,
                        );
                      }}
                      onBlur={validateRangeOnBlur}
                      className={`w-full rounded-md border bg-white px-3 py-1.5 font-mono text-base tabular-nums text-td-blue-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 sm:text-sm ${
                        rangeError?.field === 'custom'
                          ? 'border-red-500 bg-red-50/40'
                          : 'border-td-border-strong'
                      }`}
                    />
                    <p id={customHintId} className="text-xs text-td-muted">
                      以逗號分隔單頁與起訖頁碼，例如：1-2, 4
                    </p>
                  </div>
                )}
              </div>
            </fieldset>

            {rangeError && (
              <div
                id={rangeErrorId}
                className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
              >
                <svg
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="mt-0.5 h-4 w-4 shrink-0 text-red-600"
                  aria-hidden="true"
                >
                  <path
                    fillRule="evenodd"
                    d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-8-5a.75.75 0 0 1 .75.75v4.5a.75.75 0 0 1-1.5 0v-4.5A.75.75 0 0 1 10 5Zm0 10a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
                    clipRule="evenodd"
                  />
                </svg>
                <span>{rangeError.message}</span>
              </div>
            )}

            {pageRangeMode !== 'all' && liveRangeSelection.ok && !rangeError && (
              <p className="mt-3 rounded-md bg-td-blue-light/60 px-3 py-2 text-xs text-td-blue-dark">
                將匯出 <strong>{liveRangeSelection.pageNumbers.length} 頁</strong>（
                {liveRangeSelection.displayText}
                {annotations.length > 0
                  ? `，含此範圍內 ${selectedAnnotationsCount} 個註解`
                  : ''}
                ）
              </p>
            )}

            <div className="mt-4 rounded-lg border border-td-border bg-td-surface px-3 py-3">
              <div className="flex items-start gap-3">
                <input
                  id={`${pagesPerFileId}-split-toggle`}
                  name="splitEnabled"
                  type="checkbox"
                  className="mt-1 h-4 w-4 cursor-pointer accent-td-blue"
                  checked={splitEnabled}
                  onChange={(e) => setSplitEnabled(e.target.checked)}
                />
                <label
                  htmlFor={`${pagesPerFileId}-split-toggle`}
                  className="flex-1 cursor-pointer select-none"
                >
                  <span className="block text-sm font-semibold text-td-blue-dark">
                    拆分 PDF
                  </span>
                  <span className="mt-0.5 block text-xs text-td-muted">
                    將選取匯出的頁面依固定頁數切成多個檔案下載
                  </span>
                </label>
              </div>

              {splitEnabled && (
                <div className="mt-3 space-y-2 border-t border-td-border/70 pt-3">
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor={pagesPerFileId}
                      className="text-xs font-medium text-td-blue-dark"
                    >
                      每份幾頁
                    </label>
                    <input
                      id={pagesPerFileId}
                      name="pagesPerFile"
                      type="number"
                      min={1}
                      max={Math.max(1, selectedPageNumbers.length || pages.length)}
                      value={pagesPerFile}
                      onChange={(e) =>
                        setPagesPerFile(Math.max(1, Number(e.target.value) || 1))
                      }
                      className="w-28 rounded-md border border-td-border-strong bg-white px-3 py-1.5 font-mono text-base tabular-nums text-td-blue-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 sm:text-sm"
                    />
                  </div>
                  {liveRangeSelection.ok && selectedPageNumbers.length > 0 && (
                    <p className="rounded-md bg-td-blue-light/60 px-3 py-2 text-xs text-td-blue-dark">
                      已選 {selectedPageNumbers.length} 頁 ÷ 每份{' '}
                      {Math.max(1, Math.floor(pagesPerFile) || 1)} 頁 →{' '}
                      <strong>會下載 {splitPreviewCount} 個檔案</strong>
                      <span className="mt-1 block text-xs text-td-muted">
                        例如：
                        {splitPreviewChunks.slice(0, 4).join('、')}
                        {splitPreviewCount > 4 ? '…' : ''}
                      </span>
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-ghost"
                disabled={exporting}
                onClick={() => setShowExportDialog(false)}
              >
                取消
              </button>
              <button
                type="submit"
                className="btn-primary"
                disabled={exporting || pages.length === 0}
              >
                {exporting
                  ? '匯出中…'
                  : splitEnabled && liveRangeSelection.ok
                    ? `確認匯出（${splitPreviewCount} 個檔）`
                    : pageRangeMode !== 'all' && liveRangeSelection.ok
                      ? `確認匯出（共 ${liveRangeSelection.pageNumbers.length} 頁）`
                      : '確認匯出'}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}

function StampColorChannelControl({
  label,
  value,
  fallbackHex,
  sampling,
  onPickHex,
  onToggleTransparent,
  onToggleEyedropper,
}: {
  label: string;
  value: string;
  fallbackHex: string;
  sampling: boolean;
  onPickHex: (hex: string) => void;
  onToggleTransparent: () => void;
  onToggleEyedropper: () => void;
}) {
  const isTransparent = value === 'transparent';
  const pickerHex = isTransparent ? fallbackHex : value;

  return (
    <div className="flex items-center gap-1.5 rounded-lg border border-td-border bg-white px-2.5 py-1 text-xs">
      <span className="font-medium text-td-blue-dark">{label}</span>

      {/* Swatch + native color input */}
      <label
        className="relative flex h-6 w-7 cursor-pointer items-center justify-center overflow-hidden rounded border border-td-border-strong shadow-inner"
        title={`${label}調色盤（目前：${isTransparent ? '透明' : value}）`}
        style={
          isTransparent
            ? {
                backgroundImage:
                  'linear-gradient(45deg, #cbd5e1 25%, transparent 25%), linear-gradient(-45deg, #cbd5e1 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #cbd5e1 75%), linear-gradient(-45deg, transparent 75%, #cbd5e1 75%)',
                backgroundSize: '8px 8px',
                backgroundPosition: '0 0, 0 4px, 4px -4px, -4px 0',
                backgroundColor: '#ffffff',
              }
            : { backgroundColor: value }
        }
      >
        {isTransparent && (
          <span
            aria-hidden
            className="pointer-events-none h-[1.5px] w-9 rotate-[-35deg] bg-red-500"
          />
        )}
        <input
          type="color"
          value={pickerHex}
          onChange={(e) => onPickHex(e.target.value.toUpperCase())}
          className="sr-only"
          aria-label={`選擇圖章${label}顏色`}
        />
      </label>

      {/* Eyedropper / color sampler button */}
      <button
        type="button"
        onClick={onToggleEyedropper}
        title={`用色彩擷取器吸取顏色替換${label}`}
        aria-label={`用色彩擷取器吸取顏色替換${label}`}
        aria-pressed={sampling}
        className={`flex h-6 w-6 items-center justify-center rounded border transition ${
          sampling
            ? 'border-td-blue bg-td-blue text-white shadow-sm'
            : 'border-td-border bg-td-subtle text-td-blue-dark hover:border-td-blue hover:text-td-blue'
        }`}
      >
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-3.5 w-3.5"
          aria-hidden
        >
          <path d="M13.5 3.5a2.12 2.12 0 0 1 3 3L14 9l-3-3 2.5-2.5Z" />
          <path d="m11 6-6.5 6.5L3 17l4.5-1.5L14 9" />
          <path d="m9.5 4.5 6 6" />
        </svg>
      </button>

      {/* Transparency toggle */}
      <button
        type="button"
        onClick={onToggleTransparent}
        aria-pressed={isTransparent}
        title={isTransparent ? `恢復${label}實色` : `將${label}設為透明`}
        className={`rounded border px-1.5 py-0.5 text-xs font-medium transition ${
          isTransparent
            ? 'border-td-blue bg-td-blue-light font-semibold text-td-blue'
            : 'border-td-border bg-td-subtle text-td-muted hover:border-td-border-strong hover:text-td-blue-dark'
        }`}
      >
        透明
      </button>
    </div>
  );
}

function ToolButton({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        active
          ? 'rounded-lg bg-td-blue px-3 py-1.5 text-sm font-semibold text-white'
          : 'rounded-lg border border-td-border bg-white px-3 py-1.5 text-sm font-medium text-td-blue-dark hover:bg-td-blue-light'
      }
    >
      {label}
    </button>
  );
}
