'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getAttachmentSealPlacementAction,
  saveAttachmentSealPlacementAction,
} from '@/lib/signatures/actions';
import type {
  AttachmentSealPlacementConfig,
  SealCatalogEntry,
} from '@/lib/signatures/attachment-placements';
import { MM_TO_PDF_PT } from '@/lib/signatures/constants';
import {
  createPerforationSliceBoxes,
  type SealPlacementBox,
} from '@/lib/signatures/pdf-stamp-engine';

type TextAnchor = {
  text: string;
  /** Normalized 0..1 from left */
  xRatio: number;
  /** Normalized 0..1 from top */
  yRatio: number;
};

type RenderedPageSheet = {
  pageIndex: number;
  imageUrl: string;
  widthMm: number;
  heightMm: number;
  anchors: TextAnchor[];
};

let pdfWorkerInitialized = false;

async function renderAttachmentPages(
  attachmentId: string,
  mimeType: string,
): Promise<RenderedPageSheet[]> {
  const res = await fetch(`/api/attachments/${attachmentId}/preview`, {
    credentials: 'same-origin',
  });
  if (!res.ok) {
    throw new Error('無法讀取附件預覽內容');
  }

  if (mimeType === 'application/pdf') {
    const pdfjs = await import('pdfjs-dist');
    if (!pdfWorkerInitialized) {
      pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
      pdfWorkerInitialized = true;
    }
    const buf = await res.arrayBuffer();
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(buf),
      useSystemFonts: true,
      isEvalSupported: false,
      disableAutoFetch: true,
    }).promise;

    const sheets: RenderedPageSheet[] = [];
    const maxPages = Math.min(doc.numPages, 60);
    try {
      for (let p = 1; p <= maxPages; p++) {
        const page = await doc.getPage(p);
        const vp1 = page.getViewport({ scale: 1 });
        const widthMm = Math.max(50, vp1.width / MM_TO_PDF_PT);
        const heightMm = Math.max(50, vp1.height / MM_TO_PDF_PT);

        const renderScale = 1.4;
        const viewport = page.getViewport({ scale: renderScale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) throw new Error('無法建立 PDF 預覽畫布');

        await (
          page.render({
            canvasContext: ctx,
            viewport,
            canvas,
          } as Parameters<typeof page.render>[0])
        ).promise;

        const anchors: TextAnchor[] = [];
        try {
          const textContent = await page.getTextContent();
          for (const item of textContent.items) {
            if (!('str' in item) || !item.str.trim()) continue;
            const tx = item.transform;
            if (!Array.isArray(tx) || tx.length < 6) continue;
            const xPt = Number(tx[4]) || 0;
            const yPt = Number(tx[5]) || 0;
            anchors.push({
              text: item.str.trim(),
              xRatio: Math.max(0, Math.min(0.95, xPt / vp1.width)),
              yRatio: Math.max(0, Math.min(0.95, 1 - yPt / vp1.height)),
            });
          }
        } catch {
          // Ignore text extraction failure on scanned PDFs
        }

        sheets.push({
          pageIndex: p - 1,
          imageUrl: canvas.toDataURL('image/jpeg', 0.88),
          widthMm,
          heightMm,
          anchors,
        });
        canvas.width = 0;
        canvas.height = 0;
      }
    } finally {
      await doc.destroy();
    }
    return sheets;
  }

  // Image attachment: fit onto standard A4 sheet (210mm x 297mm) matching server stamp engine
  const blob = await res.blob();
  const bitmapUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('圖片載入失敗'));
      el.src = bitmapUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 992; // A4 @ ~120 DPI
    canvas.height = 1403;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('無法建立畫布');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const scale = Math.min(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
    const drawW = img.naturalWidth * scale;
    const drawH = img.naturalHeight * scale;
    ctx.drawImage(
      img,
      (canvas.width - drawW) / 2,
      (canvas.height - drawH) / 2,
      drawW,
      drawH,
    );
    return [
      {
        pageIndex: 0,
        imageUrl: canvas.toDataURL('image/jpeg', 0.9),
        widthMm: 210,
        heightMm: 297,
        anchors: [],
      },
    ];
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

function smartSuggestBoxes(
  pages: RenderedPageSheet[],
  catalog: SealCatalogEntry[],
  companyKeywords: string[],
): { boxes: SealPlacementBox[]; targetPageIndex: number; reason: string } {
  if (pages.length === 0 || catalog.length === 0) {
    return { boxes: [], targetPageIndex: 0, reason: '' };
  }

  const bigSeal =
    catalog.find((s) => s.sealType === 'contract_seal') ??
    catalog.find((s) => s.sealType === 'registration_seal') ??
    catalog[0]!;
  const smallSeal = catalog.find((s) => s.sealType === 'small_seal') ?? null;
  const invoiceSeal = catalog.find((s) => s.sealType === 'invoice_seal') ?? null;

  const partyKeywords = [
    ...companyKeywords,
    '立合約書人',
    '立契約書人',
    '簽章',
    '公司章',
    '用印處',
    '甲方',
    '乙方',
  ].filter(Boolean);

  const repKeywords = ['代表人', '負責人', '董事長', '授權代表'];
  const invoiceKeywords = ['統一發票專用章', '發票專用章', '營業人蓋用統一發票'];

  // Scan from last page backwards (signature blocks are usually on the last page)
  for (let idx = pages.length - 1; idx >= 0; idx--) {
    const page = pages[idx]!;
    if (page.anchors.length === 0) continue;

    // 1. Check invoice stamp keyword first
    const invHit = page.anchors.find((a) =>
      invoiceKeywords.some((kw) => a.text.includes(kw)),
    );
    if (invHit && (invoiceSeal ?? bigSeal)) {
      const targetSeal = invoiceSeal ?? bigSeal;
      return {
        targetPageIndex: idx,
        reason: `已在第 ${idx + 1} 頁偵測到「${invHit.text}」，自動預放 1:1 發票章框`,
        boxes: [
          {
            id: crypto.randomUUID(),
            sealId: targetSeal.id,
            sealName: targetSeal.name,
            sealType: targetSeal.sealType,
            pageIndex: idx,
            xRatio: Math.min(0.75, Math.max(0.08, invHit.xRatio)),
            yRatio: Math.min(0.85, Math.max(0.08, invHit.yRatio + 0.02)),
            widthMm: targetSeal.widthMm,
            heightMm: targetSeal.heightMm,
          },
        ],
      };
    }

    // 2. Check contract/company signature block keywords (prefer bottom 65% of page)
    const partyHits = page.anchors.filter((a) =>
      partyKeywords.some((kw) => kw.length >= 2 && a.text.includes(kw)),
    );
    const bestParty =
      partyHits.filter((a) => a.yRatio >= 0.35).at(-1) ?? partyHits.at(-1) ?? null;

    const repHits = page.anchors.filter((a) =>
      repKeywords.some((kw) => a.text.includes(kw)),
    );
    const bestRep =
      repHits.filter((a) => a.yRatio >= 0.35).at(-1) ?? repHits.at(-1) ?? null;

    if (bestParty || bestRep) {
      const boxes: SealPlacementBox[] = [];
      const baseAnchor = bestParty ?? bestRep!;
      const bigX = Math.min(0.74, Math.max(0.12, baseAnchor.xRatio + 0.14));
      const bigY = Math.min(0.82, Math.max(0.12, baseAnchor.yRatio - 0.01));

      boxes.push({
        id: crypto.randomUUID(),
        sealId: bigSeal.id,
        sealName: bigSeal.name,
        sealType: bigSeal.sealType,
        pageIndex: idx,
        xRatio: bigX,
        yRatio: bigY,
        widthMm: bigSeal.widthMm,
        heightMm: bigSeal.heightMm,
      });

      if (smallSeal) {
        const repX = bestRep
          ? Math.min(0.84, Math.max(0.15, bestRep.xRatio + 0.16))
          : Math.min(0.84, bigX + (bigSeal.widthMm + 6) / page.widthMm);
        const repY = bestRep
          ? Math.min(0.86, Math.max(0.14, bestRep.yRatio - 0.01))
          : Math.min(0.86, bigY + 0.02);

        boxes.push({
          id: crypto.randomUUID(),
          sealId: smallSeal.id,
          sealName: smallSeal.name,
          sealType: smallSeal.sealType,
          pageIndex: idx,
          xRatio: repX,
          yRatio: repY,
          widthMm: smallSeal.widthMm,
          heightMm: smallSeal.heightMm,
        });
      }

      return {
        targetPageIndex: idx,
        reason: `已在第 ${idx + 1} 頁偵測到簽章關鍵字「${baseAnchor.text}」，自動預放 1:1 印鑑虛線框`,
        boxes,
      };
    }
  }

  // Fallback for scanned PDFs / images without selectable text: place on last page bottom-right
  const lastIdx = pages.length - 1;
  const lastPage = pages[lastIdx]!;
  const fallbackBoxes: SealPlacementBox[] = [
    {
      id: crypto.randomUUID(),
      sealId: bigSeal.id,
      sealName: bigSeal.name,
      sealType: bigSeal.sealType,
      pageIndex: lastIdx,
      xRatio: 0.58,
      yRatio: 0.73,
      widthMm: bigSeal.widthMm,
      heightMm: bigSeal.heightMm,
    },
  ];
  if (smallSeal) {
    fallbackBoxes.push({
      id: crypto.randomUUID(),
      sealId: smallSeal.id,
      sealName: smallSeal.name,
      sealType: smallSeal.sealType,
      pageIndex: lastIdx,
      xRatio: Math.min(0.84, 0.58 + (bigSeal.widthMm + 6) / lastPage.widthMm),
      yRatio: 0.76,
      widthMm: smallSeal.widthMm,
      heightMm: smallSeal.heightMm,
    });
  }

  return {
    targetPageIndex: lastIdx,
    reason: `已於最後一頁（第 ${lastIdx + 1} 頁）右下角預放 1:1 比例印鑑框，請直接拖曳至蓋印處`,
    boxes: fallbackBoxes,
  };
}

export function AttachmentSealPlacerModal({
  attachmentId,
  fileName,
  mimeType,
  onClose,
  onSaved,
}: {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [config, setConfig] = useState<AttachmentSealPlacementConfig | null>(null);
  const [pages, setPages] = useState<RenderedPageSheet[]>([]);
  const [activePageIndex, setActivePageIndex] = useState(0);

  const [boxes, setBoxes] = useState<SealPlacementBox[]>([]);
  const [enablePerforation, setEnablePerforation] = useState(false);
  const [perforationSealId, setPerforationSealId] = useState<string | null>(null);

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    boxId: string;
    startClientX: number;
    startClientY: number;
    origXRatio: number;
    origYRatio: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const [cfgRes, renderedPages] = await Promise.all([
          getAttachmentSealPlacementAction(attachmentId),
          renderAttachmentPages(attachmentId, mimeType),
        ]);
        if (cancelled) return;
        if (!cfgRes.ok) {
          setError(cfgRes.error);
          setLoading(false);
          return;
        }

        const cfg = cfgRes.config;
        setConfig(cfg);
        setPages(renderedPages);

        const defaultPerfSeal =
          cfg.perforationSealId ??
          cfg.sealsCatalog.find((s) => s.sealType === 'perforation')?.id ??
          cfg.sealsCatalog.find((s) => s.sealType === 'contract_seal')?.id ??
          cfg.sealsCatalog[0]?.id ??
          null;
        setPerforationSealId(defaultPerfSeal);
        setEnablePerforation(cfg.enablePerforation);

        if (cfg.placements.length > 0 || cfg.enablePerforation) {
          let initialBoxes = cfg.placements;
          if (
            cfg.enablePerforation &&
            !initialBoxes.some((b) => Boolean(b.clipSlice)) &&
            renderedPages.length > 0
          ) {
            const perfEntry =
              cfg.sealsCatalog.find((s) => s.id === defaultPerfSeal) ??
              cfg.sealsCatalog[0] ??
              null;
            if (perfEntry) {
              initialBoxes = [
                ...initialBoxes,
                ...createPerforationSliceBoxes(renderedPages, perfEntry),
              ];
            }
          }
          setBoxes(initialBoxes);
          const firstBoxPage = initialBoxes[0]?.pageIndex ?? 0;
          setActivePageIndex(Math.min(Math.max(0, firstBoxPage), renderedPages.length - 1));
        } else if (cfg.canEditPlacements && cfg.sealsCatalog.length > 0) {
          const suggested = smartSuggestBoxes(
            renderedPages,
            cfg.sealsCatalog,
            cfg.companyKeywords,
          );
          setBoxes(suggested.boxes);
          setActivePageIndex(suggested.targetPageIndex);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '載入附件與印鑑設定失敗');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attachmentId, mimeType]);

  const activeSheet = pages[activePageIndex] ?? null;

  const handleAddSealBox = useCallback(
    (seal: SealCatalogEntry) => {
      if (!activeSheet) return;
      const offsetCount = boxes.filter((b) => b.pageIndex === activePageIndex).length;
      const shift = (offsetCount % 4) * 0.035;
      setBoxes((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          sealId: seal.id,
          sealName: seal.name,
          sealType: seal.sealType,
          pageIndex: activePageIndex,
          xRatio: Math.min(0.78, 0.56 + shift),
          yRatio: Math.min(0.82, 0.68 + shift),
          widthMm: seal.widthMm,
          heightMm: seal.heightMm,
        },
      ]);
    },
    [activePageIndex, activeSheet, boxes],
  );

  const handleBoxPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    box: SealPlacementBox,
  ) => {
    if (!config?.canEditPlacements) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      boxId: box.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origXRatio: box.xRatio,
      origYRatio: box.yRatio,
    };
  };

  const handleBoxPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    const sheetEl = sheetRef.current;
    if (!drag || !sheetEl || !activeSheet) return;

    const rect = sheetEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dxRatio = (e.clientX - drag.startClientX) / rect.width;
    const dyRatio = (e.clientY - drag.startClientY) / rect.height;

    setBoxes((prev) =>
      prev.map((b) => {
        if (b.id !== drag.boxId) return b;
        const boxW = b.widthMm / activeSheet.widthMm;
        const maxX = Math.max(0, 1 - boxW);
        const maxY = Math.max(0, 1 - b.heightMm / activeSheet.heightMm);
        let nextX = Math.max(0, Math.min(maxX, drag.origXRatio + dxRatio));
        if (b.clipSlice) {
          if (nextX < 0.012) nextX = 0;
          else if (nextX > maxX - 0.012) nextX = maxX;
        }
        return {
          ...b,
          xRatio: Number(nextX.toFixed(4)),
          yRatio: Number(Math.max(0, Math.min(maxY, drag.origYRatio + dyRatio)).toFixed(4)),
        };
      }),
    );
  };

  const handleBoxPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release errors
      }
      dragStateRef.current = null;
    }
  };

  const handleRemoveBox = (boxId: string) => {
    setBoxes((prev) => {
      const removed = prev.find((b) => b.id === boxId);
      const next = prev.filter((b) => b.id !== boxId);
      if (removed?.clipSlice && !next.some((b) => Boolean(b.clipSlice))) {
        setEnablePerforation(false);
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (!config) return;
    setSaving(true);
    setError(null);
    const res = await saveAttachmentSealPlacementAction({
      attachmentId,
      placements: boxes,
      enablePerforation,
      perforationSealId: enablePerforation ? perforationSealId : null,
    });
    setSaving(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onSaved();
  };

  const perfSealEntry =
    config?.sealsCatalog.find((s) => s.id === perforationSealId) ?? null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-3 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="電子用印位置設定"
    >
      <div className="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate text-base font-bold text-slate-900">
              電子用印位置設定 — {fileName}
            </h2>
            <p className="text-xs text-slate-500">
              1:1 實體比例預覽；簽核通過後壓印正式印鑑。
            </p>
          </div>
          <div className="flex items-center gap-2">
            {config?.formStatus === 'approved' &&
              (boxes.length > 0 || enablePerforation) && (
                <a
                  href={`/api/attachments/${attachmentId}/stamped`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                >
                  下載已用印 PDF
                </a>
              )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              關閉
            </button>
          </div>
        </div>

        {loading ? (
          <div className="flex flex-1 items-center justify-center p-10 text-sm text-slate-500">
            正在解析文件頁面與智慧偵測簽章位置…
          </div>
        ) : error && !config ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10">
            <p className="text-sm font-medium text-red-600">{error}</p>
            <button type="button" onClick={onClose} className="btn-secondary">
              返回
            </button>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            {/* Left sidebar: Seal toolbox & page switcher */}
            <aside className="flex w-full shrink-0 flex-col gap-4 overflow-y-auto border-b border-slate-200 bg-slate-50/70 p-4 lg:w-80 lg:border-b-0 lg:border-r">
              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {error}
                </div>
              )}

              {config && config.sealsCatalog.length === 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-900">
                  <p className="font-semibold">尚未建立公司印鑑庫</p>
                  <p className="mt-1">
                    請系統管理員先前往「公司資訊 → 公司印鑑庫」上傳公司大章、小章或合約章（支援白紙拍照自動去背），即可在此處預拉蓋印框。
                  </p>
                </div>
              ) : (
                <>
                  {/* Add seal buttons */}
                  <div>
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-700">
                        點選印鑑加入本頁（第 {activePageIndex + 1} 頁）
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5">
                      {config?.sealsCatalog.map((seal) => (
                        <button
                          key={seal.id}
                          type="button"
                          disabled={!config.canEditPlacements}
                          onClick={() => handleAddSealBox(seal)}
                          className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs transition hover:border-red-300 hover:bg-red-50/40 disabled:opacity-50"
                        >
                          <span className="font-semibold text-slate-800">
                            ＋ {seal.name}
                          </span>
                          <span className="rounded bg-red-50 px-1.5 py-0.5 font-mono text-[10px] text-red-700">
                            {seal.widthMm}×{seal.heightMm}mm
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Cross-page perforation toggle */}
                  <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5">
                    <label className="flex cursor-pointer items-start gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={enablePerforation || boxes.some((b) => Boolean(b.clipSlice))}
                        disabled={!config?.canEditPlacements}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setEnablePerforation(checked);
                          const targetEntry =
                            perfSealEntry ??
                            config?.sealsCatalog.find((s) => s.sealType === 'perforation') ??
                            config?.sealsCatalog[0] ??
                            null;
                          if (checked && targetEntry) {
                            setPerforationSealId(targetEntry.id);
                            setBoxes((prev) => [
                              ...prev.filter((b) => !b.clipSlice),
                              ...createPerforationSliceBoxes(pages, targetEntry),
                            ]);
                          } else if (!checked) {
                            setBoxes((prev) => prev.filter((b) => !b.clipSlice));
                          }
                        }}
                        className="mt-0.5 rounded border-slate-300 text-red-600"
                      />
                      <span>
                        <span className="block font-semibold text-slate-800">
                          跨頁騎縫章
                        </span>
                        <span className="text-[11px] text-slate-500">
                          可於頁面上直接拖曳移動或點 ✕ 單獨刪除
                        </span>
                      </span>
                    </label>
                    {(enablePerforation || boxes.some((b) => Boolean(b.clipSlice))) && (
                      <select
                        value={perforationSealId ?? ''}
                        disabled={!config?.canEditPlacements}
                        onChange={(e) => {
                          const nextId = e.target.value || null;
                          setPerforationSealId(nextId);
                          const nextEntry =
                            config?.sealsCatalog.find((s) => s.id === nextId) ?? null;
                          if (nextEntry) {
                            setBoxes((prev) =>
                              prev.map((b) => {
                                if (!b.clipSlice) return b;
                                const pg = pages.find((p) => p.pageIndex === b.pageIndex);
                                const pgW = Math.max(1, pg?.widthMm ?? 210);
                                const oldWRatio = b.widthMm / pgW;
                                const newWidthMm = Number(
                                  (nextEntry.widthMm / b.clipSlice.sliceCount).toFixed(2),
                                );
                                const newWRatio = Math.min(0.45, newWidthMm / pgW);
                                const wasRightFlush = b.xRatio + oldWRatio > 0.96;
                                return {
                                  ...b,
                                  sealId: nextEntry.id,
                                  sealName: nextEntry.name,
                                  sealType: nextEntry.sealType,
                                  widthMm: newWidthMm,
                                  heightMm: nextEntry.heightMm,
                                  xRatio: wasRightFlush
                                    ? Number(Math.max(0, 1 - newWRatio).toFixed(4))
                                    : b.xRatio,
                                };
                              }),
                            );
                          }
                        }}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                      >
                        {config?.sealsCatalog.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}（{s.widthMm}×{s.heightMm}mm）
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </>
              )}

              {/* Page navigator */}
              {pages.length > 1 && (
                <div>
                  <p className="mb-1.5 text-xs font-semibold text-slate-700">
                    切換頁碼（共 {pages.length} 頁）
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {pages.map((p) => {
                      const countOnPage = boxes.filter(
                        (b) => b.pageIndex === p.pageIndex,
                      ).length;
                      const active = p.pageIndex === activePageIndex;
                      return (
                        <button
                          key={p.pageIndex}
                          type="button"
                          onClick={() => setActivePageIndex(p.pageIndex)}
                          className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                            active
                              ? 'border-td-blue bg-td-blue text-white'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          第 {p.pageIndex + 1} 頁
                          {countOnPage > 0 && (
                            <span
                              className={`ml-1 rounded-full px-1.5 text-[10px] ${
                                active
                                  ? 'bg-white/25 text-white'
                                  : 'bg-red-100 text-red-700'
                              }`}
                            >
                              {countOnPage}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Placed boxes summary */}
              <div className="flex-1">
                <p className="mb-1.5 text-xs font-semibold text-slate-700">
                  已標註用印清單（{boxes.length} 處）
                </p>
                {boxes.length === 0 ? (
                  <p className="text-xs text-slate-400">尚未放置單頁印鑑框。</p>
                ) : (
                  <ul className="space-y-1.5">
                    {boxes.map((b) => (
                      <li
                        key={b.id}
                        className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <button
                          type="button"
                          onClick={() => setActivePageIndex(b.pageIndex)}
                          className="truncate text-left font-medium text-slate-700 hover:text-td-blue"
                        >
                          第 {b.pageIndex + 1} 頁 · {b.sealName}
                        </button>
                        {config?.canEditPlacements && (
                          <button
                            type="button"
                            onClick={() => handleRemoveBox(b.id)}
                            className="ml-2 shrink-0 text-slate-400 hover:text-red-600"
                            title="移除此印章框"
                          >
                            ✕
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Save action */}
              {config?.canEditPlacements && (
                <div className="border-t border-slate-200 pt-3">
                  <button
                    type="button"
                    disabled={saving || config.sealsCatalog.length === 0}
                    onClick={() => void handleSave()}
                    className="btn-primary w-full justify-center py-2.5 text-sm"
                  >
                    {saving
                      ? '儲存中…'
                      : config.formStatus === 'approved'
                        ? '儲存位置並立即產生用印 PDF'
                        : '儲存預定用印位置'}
                  </button>
                </div>
              )}
            </aside>

            {/* Center interactive document canvas */}
            <div className="flex flex-1 items-start justify-center overflow-auto bg-slate-200/70 p-4 sm:p-6">
              {activeSheet && (
                <div
                  ref={sheetRef}
                  className="relative select-none bg-white shadow-xl ring-1 ring-slate-300"
                  style={{
                    width: 'min(100%, 680px)',
                    aspectRatio: `${activeSheet.widthMm} / ${activeSheet.heightMm}`,
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={activeSheet.imageUrl}
                    alt={`第 ${activePageIndex + 1} 頁預覽`}
                    draggable={false}
                    className="pointer-events-none block h-full w-full object-contain"
                  />

                  {/* Explicit 1:1 mm seal placement dashed frames on active page (including movable/deletable 騎縫章) */}
                  {boxes
                    .filter((b) => b.pageIndex === activePageIndex)
                    .map((box) => {
                      const wRatio = box.widthMm / activeSheet.widthMm;
                      const widthPct = wRatio * 100;
                      const heightPct = (box.heightMm / activeSheet.heightMm) * 100;
                      const nearRightEdge = box.xRatio + wRatio > 0.92;
                      const nearTopEdge = box.yRatio < 0.035;
                      const sliceLabel = box.clipSlice
                        ? box.clipSlice.sliceCount === 2
                          ? box.clipSlice.sliceIndex === 0
                            ? '騎縫左半'
                            : '騎縫右半'
                          : `騎縫 ${box.clipSlice.sliceIndex + 1}/${box.clipSlice.sliceCount}`
                        : null;
                      return (
                        <div
                          key={box.id}
                          onPointerDown={(e) => handleBoxPointerDown(e, box)}
                          onPointerMove={handleBoxPointerMove}
                          onPointerUp={handleBoxPointerUp}
                          onPointerCancel={handleBoxPointerUp}
                          onLostPointerCapture={handleBoxPointerUp}
                          style={{
                            left: `${box.xRatio * 100}%`,
                            top: `${box.yRatio * 100}%`,
                            width: `${widthPct}%`,
                            height: `${heightPct}%`,
                          }}
                          className={`group absolute flex flex-col items-center justify-center border-2 border-dashed border-red-600 bg-red-600/12 text-center shadow-sm ${
                            config?.canEditPlacements
                              ? 'touch-none cursor-grab active:cursor-grabbing'
                              : 'cursor-default'
                          }`}
                        >
                          <div className="pointer-events-none flex h-[88%] w-[88%] flex-col items-center justify-center border border-red-600/50 px-0.5">
                            <span className="line-clamp-2 text-[10px] font-bold leading-tight text-red-700">
                              {sliceLabel ?? box.sealName}
                            </span>
                            <span className="mt-0.5 font-mono text-[8px] font-semibold text-red-600/90">
                              {box.widthMm}×{box.heightMm}mm
                            </span>
                          </div>
                          {config?.canEditPlacements && (
                            <button
                              type="button"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={() => handleRemoveBox(box.id)}
                              className={`absolute flex h-5 w-5 items-center justify-center rounded-full bg-red-600 text-[10px] font-bold text-white shadow hover:bg-red-700 ${
                                nearRightEdge ? '-left-2.5' : '-right-2.5'
                              } ${nearTopEdge ? 'top-0.5' : '-top-2.5'}`}
                              title="移除"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
