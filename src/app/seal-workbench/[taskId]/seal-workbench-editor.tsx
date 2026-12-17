'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SealEditionsPanel } from '@/app/components/seal-editions-panel';
import {
  executeStampAndDeliverAction,
  saveSealWorkbenchDraftAction,
} from '@/lib/seal-fulfillment/actions';
import type {
  CustodianSealAssetView,
  WorkbenchAttachmentItem,
  WorkbenchTaskDetail,
} from '@/lib/seal-fulfillment/service';
import {
  createPerforationSliceBoxes,
  type SealPlacementBox,
} from '@/lib/signatures/pdf-stamp-engine';

type RenderedPage = {
  pageIndex: number;
  dataUrl: string;
  widthMm: number;
  heightMm: number;
};

type AttachmentDraftState = {
  attachmentId: string;
  placements: SealPlacementBox[];
  enablePerforation: boolean;
  perforationSealId: string | null;
};

export function SealWorkbenchEditor({ detail }: { detail: WorkbenchTaskDetail }) {
  const router = useRouter();
  const [activeAttIndex, setActiveAttIndex] = useState(0);
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [pagesByAtt, setPagesByAtt] = useState<Record<string, RenderedPage[]>>({});
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [selectedBoxId, setSelectedBoxId] = useState<string | null>(null);

  const [drafts, setDrafts] = useState<Record<string, AttachmentDraftState>>(() => {
    const init: Record<string, AttachmentDraftState> = {};
    for (const att of detail.attachments) {
      init[att.id] = {
        attachmentId: att.id,
        placements: att.placements,
        enablePerforation: att.enablePerforation,
        perforationSealId: att.perforationSealId,
      };
    }
    return init;
  });

  // Recipients state: applicant selected by default
  const [recipientIds, setRecipientIds] = useState<string[]>(() => [detail.applicant.id]);
  const [colleagueQuery, setColleagueQuery] = useState('');
  const [extraName, setExtraName] = useState('');
  const [extraEmail, setExtraEmail] = useState('');
  const [extraRecipients, setExtraRecipients] = useState<{ name: string; email: string }[]>([]);
  const [note, setNote] = useState('');

  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [optimisticEditionNumber, setOptimisticEditionNumber] = useState(
    detail.latestEditionNumber,
  );
  const latestEditionNumber = Math.max(optimisticEditionNumber, detail.latestEditionNumber);

  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const dragRef = useRef<{
    boxId: string;
    attId: string;
    pageIndex: number;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    boxW: number;
    boxH: number;
    isSlice: boolean;
  } | null>(null);

  const activeAtt: WorkbenchAttachmentItem | undefined = detail.attachments[activeAttIndex];
  const activeDraft = activeAtt ? drafts[activeAtt.id] : undefined;
  const activePages = useMemo(
    () => (activeAtt ? (pagesByAtt[activeAtt.id] ?? []) : []),
    [activeAtt, pagesByAtt],
  );

  const sealsById = useMemo(() => {
    return new Map<string, CustodianSealAssetView>(
      detail.sealsCatalog.map((s) => [s.id, s]),
    );
  }, [detail.sealsCatalog]);

  // Render pages of active attachment
  useEffect(() => {
    if (!activeAtt || pagesByAtt[activeAtt.id]) return;
    let cancelled = false;
    (async () => {
      setLoadingPdf(true);
      try {
        if (activeAtt.mimeType === 'application/pdf') {
          const pdfjs = await import('pdfjs-dist');
          pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
          const res = await fetch(activeAtt.previewUrl, { credentials: 'same-origin' });
          if (!res.ok) throw new Error('無法載入 PDF 附件');
          const buf = await res.arrayBuffer();
          const doc = await pdfjs.getDocument({ data: buf }).promise;
          const rendered: RenderedPage[] = [];
          const count = Math.min(doc.numPages, 25);
          for (let i = 1; i <= count; i++) {
            const page = await doc.getPage(i);
            const vp1 = page.getViewport({ scale: 1 });
            const vp = page.getViewport({ scale: 1.6 });
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(vp.width);
            canvas.height = Math.ceil(vp.height);
            const ctx = canvas.getContext('2d');
            if (ctx) {
              await page.render({ canvasContext: ctx, viewport: vp }).promise;
            }
            rendered.push({
              pageIndex: i - 1,
              dataUrl: canvas.toDataURL('image/jpeg', 0.9),
              widthMm: (vp1.width * 25.4) / 72,
              heightMm: (vp1.height * 25.4) / 72,
            });
          }
          await doc.destroy();
          if (!cancelled) {
            setPagesByAtt((prev) => ({ ...prev, [activeAtt.id]: rendered }));
            setActivePageIndex(rendered.length > 0 ? rendered.length - 1 : 0);
          }
        } else {
          const img = new window.Image();
          img.crossOrigin = 'use-credentials';
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error('無法載入圖片附件'));
            img.src = activeAtt.previewUrl;
          });
          const aspect = img.naturalHeight / Math.max(1, img.naturalWidth);
          if (!cancelled) {
            setPagesByAtt((prev) => ({
              ...prev,
              [activeAtt.id]: [
                {
                  pageIndex: 0,
                  dataUrl: activeAtt.previewUrl,
                  widthMm: 210,
                  heightMm: Math.max(80, Math.min(420, 210 * aspect)),
                },
              ],
            }));
            setActivePageIndex(0);
          }
        }
      } catch (e) {
        if (!cancelled) {
          setBanner({
            tone: 'err',
            text: e instanceof Error ? e.message : '載入附件預覽失敗',
          });
        }
      } finally {
        if (!cancelled) setLoadingPdf(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeAtt, pagesByAtt]);

  // Materialize legacy non-box perforation settings into movable/deletable clipSlice boxes once pages load
  useEffect(() => {
    if (!activeAtt || activePages.length === 0) return;
    setDrafts((prev) => {
      const cur = prev[activeAtt.id];
      if (!cur || !cur.enablePerforation || cur.placements.some((b) => Boolean(b.clipSlice))) {
        return prev;
      }
      const perfId =
        cur.perforationSealId ??
        detail.sealsCatalog.find((s) => s.sealType === 'perforation')?.id ??
        detail.sealsCatalog[0]?.id ??
        null;
      const perfAsset = perfId ? sealsById.get(perfId) : null;
      if (!perfAsset) return prev;
      const generated = createPerforationSliceBoxes(activePages, perfAsset);
      if (generated.length === 0) return prev;
      return {
        ...prev,
        [activeAtt.id]: {
          ...cur,
          perforationSealId: perfAsset.id,
          placements: [...cur.placements, ...generated],
        },
      };
    });
  }, [activeAtt, activePages, detail.sealsCatalog, sealsById]);

  // Pointer drag tracking
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const el = pageRefs.current.get(d.pageIndex);
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dx = (e.clientX - d.startClientX) / rect.width;
      const dy = (e.clientY - d.startClientY) / rect.height;
      let nextX = Math.max(0, Math.min(1 - d.boxW, d.origX + dx));
      const nextY = Math.max(0, Math.min(1 - d.boxH, d.origY + dy));
      // Gentle magnetic edge snap for perforation slices while keeping full free movement across the page
      if (d.isSlice) {
        if (nextX < 0.012) nextX = 0;
        else if (nextX > 1 - d.boxW - 0.012) nextX = Math.max(0, 1 - d.boxW);
      }
      setDrafts((prev) => {
        const cur = prev[d.attId];
        if (!cur) return prev;
        return {
          ...prev,
          [d.attId]: {
            ...cur,
            placements: cur.placements.map((b) =>
              b.id === d.boxId
                ? { ...b, xRatio: Number(nextX.toFixed(4)), yRatio: Number(nextY.toFixed(4)) }
                : b,
            ),
          },
        };
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  const addSealToCurrentPage = useCallback(
    (seal: CustodianSealAssetView) => {
      if (!activeAtt) return;
      const targetPage = activePages[activePageIndex] ?? activePages[activePages.length - 1];
      const pageIdx = targetPage?.pageIndex ?? 0;
      const wMm = Math.max(1, targetPage?.widthMm ?? 210);
      const hMm = Math.max(1, targetPage?.heightMm ?? 297);
      const boxW = Math.min(0.8, seal.widthMm / wMm);
      const boxH = Math.min(0.8, seal.heightMm / hMm);

      setDrafts((prev) => {
        const cur = prev[activeAtt.id];
        if (!cur) return prev;
        const existingOnPage = cur.placements.filter((p) => p.pageIndex === pageIdx).length;
        const offset = (existingOnPage % 5) * 0.045;
        const newBox: SealPlacementBox = {
          id: crypto.randomUUID(),
          sealId: seal.id,
          sealName: seal.name,
          sealType: seal.sealType,
          pageIndex: pageIdx,
          xRatio: Math.min(1 - boxW, 0.52 + offset),
          yRatio: Math.min(1 - boxH, 0.7 + offset * 0.5),
          widthMm: seal.widthMm,
          heightMm: seal.heightMm,
        };
        setSelectedBoxId(newBox.id);
        return {
          ...prev,
          [activeAtt.id]: {
            ...cur,
            placements: [...cur.placements, newBox],
          },
        };
      });
    },
    [activeAtt, activePageIndex, activePages],
  );

  const removeBox = (attId: string, boxId: string) => {
    setDrafts((prev) => {
      const cur = prev[attId];
      if (!cur) return prev;
      const removed = cur.placements.find((b) => b.id === boxId);
      const nextPlacements = cur.placements.filter((b) => b.id !== boxId);
      const stillHasPerfSlices = nextPlacements.some((b) => Boolean(b.clipSlice));
      // If user deleted the last perforation slice box via ×, turn off enablePerforation so nothing is auto-stamped
      const nextEnablePerf = removed?.clipSlice ? stillHasPerfSlices : cur.enablePerforation;
      return {
        ...prev,
        [attId]: {
          ...cur,
          placements: nextPlacements,
          enablePerforation: nextEnablePerf,
          perforationSealId: nextEnablePerf ? cur.perforationSealId : null,
        },
      };
    });
    if (selectedBoxId === boxId) setSelectedBoxId(null);
  };

  const onSaveDraftOnly = async () => {
    setBusy(true);
    setBanner(null);
    const res = await saveSealWorkbenchDraftAction({
      taskId: detail.taskId,
      attachments: Object.values(drafts),
      expectedLatestEditionNumber: latestEditionNumber,
    });
    setBusy(false);
    if (!res.ok) {
      setBanner({ tone: 'err', text: res.error });
      return;
    }
    setBanner({ tone: 'ok', text: '已暫存印章調整位置（尚未產出正式版次與寄送）' });
  };

  const onExecuteStampAndDeliver = async () => {
    setBusy(true);
    setBanner(null);
    const res = await executeStampAndDeliverAction({
      taskId: detail.taskId,
      attachments: Object.values(drafts),
      recipientEmployeeIds: recipientIds,
      extraRecipients,
      note,
      expectedNextEditionNumber: latestEditionNumber + 1,
    });
    setBusy(false);
    if (!res.ok) {
      setBanner({ tone: 'err', text: res.error });
      if ('conflict' in res && res.conflict) {
        router.refresh();
      }
      return;
    }
    setOptimisticEditionNumber(res.editionNumber);
    setNote('');
    setBanner({
      tone: 'ok',
      text: `已完成第 v${res.editionNumber} 版正式蓋章並同步寄送給收件人！申請人端已可立即查看此版次。`,
    });
    router.refresh();
  };

  const toggleRecipient = (empId: string) => {
    setRecipientIds((prev) =>
      prev.includes(empId) ? prev.filter((x) => x !== empId) : [...prev, empId],
    );
  };

  const addExtraRecipient = () => {
    const email = extraEmail.trim();
    if (!email || !email.includes('@')) {
      setBanner({ tone: 'err', text: '請輸入有效的收件人 Email' });
      return;
    }
    setExtraRecipients((prev) => [
      ...prev,
      { name: extraName.trim() || email, email },
    ]);
    setExtraName('');
    setExtraEmail('');
  };

  const filteredColleagues = useMemo(() => {
    const q = colleagueQuery.trim().toLowerCase();
    const list = detail.colleagues.filter((c) => c.id !== detail.applicant.id);
    if (!q) return list.slice(0, 12);
    return list.filter((c) =>
      `${c.employeeCode} ${c.name} ${c.departmentName} ${c.email}`
        .toLowerCase()
        .includes(q),
    );
  }, [colleagueQuery, detail.applicant.id, detail.colleagues]);

  const nextEdition = latestEditionNumber + 1;

  return (
    <div className="space-y-6">
      {banner && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-sm font-medium ${
            banner.tone === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {banner.text}
        </div>
      )}

      {detail.attachments.length === 0 ? (
        <div className="card py-10 text-center text-sm text-td-muted">
          此申請單尚無可蓋章之 PDF 或圖片附件。
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1fr_23rem]">
          {/* Left: Interactive AI-Preplaced PDF / Image Canvas */}
          <div className="space-y-4 min-w-0">
            {/* Attachment & Page Switcher */}
            {(detail.attachments.length > 1 || activePages.length > 1) && (
              <div className="card space-y-3 p-3.5">
                {detail.attachments.length > 1 && (
                  <div
                    className={`flex flex-nowrap items-center gap-1.5 overflow-x-auto no-scrollbar ${
                      activePages.length > 1 ? 'border-b border-td-border pb-3' : ''
                    }`}
                  >
                    {detail.attachments.map((att, idx) => {
                      const attDraft = drafts[att.id];
                      const faceCnt = (attDraft?.placements ?? []).filter(
                        (b) => !b.clipSlice,
                      ).length;
                      const perfCnt = (attDraft?.placements ?? []).filter((b) =>
                        Boolean(b.clipSlice),
                      ).length;
                      return (
                        <button
                          key={att.id}
                          type="button"
                          onClick={() => {
                            setActiveAttIndex(idx);
                            setSelectedBoxId(null);
                          }}
                          className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                            idx === activeAttIndex
                              ? 'bg-td-blue text-white'
                              : 'bg-[#F8FAFC] text-td-muted hover:text-td-blue-dark'
                          }`}
                        >
                          附件 {idx + 1}：{att.fileName}（{faceCnt} 顆章
                          {perfCnt > 0 || attDraft?.enablePerforation ? '＋騎縫' : ''}）
                        </button>
                      );
                    })}
                  </div>
                )}

                {activePages.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="font-medium text-td-muted">新增印章目標頁：</span>
                    {activePages.map((p) => (
                      <button
                        key={p.pageIndex}
                        type="button"
                        onClick={() => {
                          setActivePageIndex(p.pageIndex);
                          pageRefs.current
                            .get(p.pageIndex)
                            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }}
                        className={`rounded px-2 py-0.5 font-mono text-xs transition ${
                          activePageIndex === p.pageIndex
                            ? 'bg-td-blue text-white font-semibold'
                            : 'bg-slate-100 text-td-muted hover:text-td-blue-dark'
                        }`}
                      >
                        第 {p.pageIndex + 1} 頁
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Document Canvas */}
            <div className="rounded-xl border border-td-border bg-slate-200/80 p-3 sm:p-5 space-y-6 max-h-[82dvh] overflow-y-auto">
              {loadingPdf ? (
                <div className="py-20 text-center text-sm text-td-muted">
                  正在高解析度渲染文件與公司印鑑圖層…
                </div>
              ) : (
                activePages.map((pg) => {
                  const pageBoxes = (activeDraft?.placements ?? []).filter(
                    (b) => b.pageIndex === pg.pageIndex,
                  );

                  return (
                    <div
                      key={pg.pageIndex}
                      onClick={() => setActivePageIndex(pg.pageIndex)}
                      className="mx-auto max-w-3xl space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-xs text-slate-600 px-1">
                        <span className="font-semibold">
                          第 {pg.pageIndex + 1} / {activePages.length} 頁
                          {activePageIndex === pg.pageIndex && (
                            <span className="ml-2 rounded bg-td-blue px-1.5 py-0.5 text-[10px] text-white">
                              目前選取頁
                            </span>
                          )}
                        </span>
                        <span className="font-mono text-[11px]">
                          紙張尺寸 {Math.round(pg.widthMm)} × {Math.round(pg.heightMm)} mm
                        </span>
                      </div>

                      <div
                        ref={(el) => {
                          if (el) pageRefs.current.set(pg.pageIndex, el);
                          else pageRefs.current.delete(pg.pageIndex);
                        }}
                        className="relative select-none overflow-hidden rounded border border-slate-300 bg-white shadow-lg"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={pg.dataUrl}
                          alt={`第 ${pg.pageIndex + 1} 頁`}
                          draggable={false}
                          className="block w-full pointer-events-none"
                        />

                        {/* Draggable & deletable real 1:1 mm company seals (including sliced cross-page 騎縫章) */}
                        {pageBoxes.map((box) => {
                          const wRatio = Math.min(0.9, box.widthMm / Math.max(1, pg.widthMm));
                          const hRatio = Math.min(0.9, box.heightMm / Math.max(1, pg.heightMm));
                          const asset = sealsById.get(box.sealId);
                          const isSelected = selectedBoxId === box.id;
                          const slice = box.clipSlice;
                          const nearRightEdge = box.xRatio + wRatio > 0.92;
                          const nearLeftEdge = box.xRatio < 0.08;
                          const nearTopEdge = box.yRatio < 0.035;

                          const sliceLabel = slice
                            ? slice.sliceCount === 2
                              ? slice.sliceIndex === 0
                                ? '騎縫左半'
                                : '騎縫右半'
                              : `騎縫 ${slice.sliceIndex + 1}/${slice.sliceCount}`
                            : null;

                          return (
                            <div
                              key={box.id}
                              onPointerDown={(e) => {
                                if ((e.target as HTMLElement).closest('button')) return;
                                e.preventDefault();
                                e.stopPropagation();
                                setSelectedBoxId(box.id);
                                setActivePageIndex(pg.pageIndex);
                                if (!activeAtt) return;
                                dragRef.current = {
                                  boxId: box.id,
                                  attId: activeAtt.id,
                                  pageIndex: pg.pageIndex,
                                  startClientX: e.clientX,
                                  startClientY: e.clientY,
                                  origX: box.xRatio,
                                  origY: box.yRatio,
                                  boxW: wRatio,
                                  boxH: hRatio,
                                  isSlice: Boolean(slice),
                                };
                              }}
                              style={{
                                left: `${box.xRatio * 100}%`,
                                top: `${box.yRatio * 100}%`,
                                width: `${wRatio * 100}%`,
                                height: `${hRatio * 100}%`,
                              }}
                              className={`group absolute touch-none cursor-grab active:cursor-grabbing rounded transition-shadow ${
                                isSelected
                                  ? 'ring-2 ring-red-600 bg-red-50/15 z-20'
                                  : 'ring-1 ring-dashed ring-red-500/70 hover:ring-2 hover:ring-red-600 z-10'
                              }`}
                            >
                              {asset ? (
                                slice ? (
                                  <div className="h-full w-full overflow-hidden pointer-events-none">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={asset.imageDataUrl}
                                      alt={`${box.sealName}（${sliceLabel}）`}
                                      draggable={false}
                                      style={{
                                        width: `${slice.sliceCount * 100}%`,
                                        maxWidth: 'none',
                                        transform: `translateX(-${(slice.sliceIndex / slice.sliceCount) * 100}%)`,
                                      }}
                                      className="h-full object-fill opacity-90 mix-blend-multiply"
                                    />
                                  </div>
                                ) : (
                                  /* eslint-disable-next-line @next/next/no-img-element */
                                  <img
                                    src={asset.imageDataUrl}
                                    alt={box.sealName}
                                    draggable={false}
                                    className="h-full w-full object-contain opacity-90 mix-blend-multiply pointer-events-none"
                                  />
                                )
                              ) : (
                                <div className="flex h-full w-full items-center justify-center bg-red-50/70 text-[10px] font-bold text-red-700">
                                  {box.sealName}
                                </div>
                              )}

                              <span
                                className={`pointer-events-none absolute -bottom-5 whitespace-nowrap rounded bg-slate-900/85 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-0 transition group-hover:opacity-100 ${
                                  nearLeftEdge
                                    ? 'left-0'
                                    : nearRightEdge
                                      ? 'right-0'
                                      : 'left-1/2 -translate-x-1/2'
                                }`}
                              >
                                {box.sealName}
                                {sliceLabel ? ` · ${sliceLabel}` : `（${box.widthMm}×${box.heightMm}mm）`} · 拖曳移動
                              </span>

                              <button
                                type="button"
                                title={sliceLabel ? `移除此頁${sliceLabel}` : '移除此印章'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (activeAtt) removeBox(activeAtt.id, box.id);
                                }}
                                className={`absolute flex h-5 w-5 items-center justify-center rounded-full bg-red-600 text-xs font-bold text-white shadow hover:bg-red-700 ${
                                  nearRightEdge ? '-left-2.5' : '-right-2.5'
                                } ${nearTopEdge ? 'top-0.5' : '-top-2'}`}
                              >
                                ×
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right: Seal Palette + Perforation + Recipient Picker + Publish Edition */}
          <aside className="space-y-4">
            {/* Card 1: Form Summary */}
            <div className="card space-y-2.5 p-4 text-xs">
              <h2 className="text-sm font-semibold text-td-blue-dark">申請單摘要</h2>
              <dl className="space-y-1.5">
                <div className="flex justify-between gap-2">
                  <dt className="text-td-muted">申請人</dt>
                  <dd className="font-medium text-td-blue-dark">
                    {detail.applicant.employeeCode} {detail.applicant.name}（{detail.applicant.departmentName}）
                  </dd>
                </div>
                {detail.subject && (
                  <div className="flex justify-between gap-2">
                    <dt className="shrink-0 text-td-muted">主旨</dt>
                    <dd className="text-right font-medium text-td-blue-dark">{detail.subject}</dd>
                  </div>
                )}
                {detail.requestedSealLabels.length > 0 && (
                  <div className="pt-1">
                    <dt className="mb-1 text-td-muted">申請勾選印鑑</dt>
                    <dd className="flex flex-wrap gap-1">
                      {detail.requestedSealLabels.map((lbl) => (
                        <span
                          key={lbl}
                          className="rounded border border-slate-200 bg-[#F8FAFC] px-2 py-0.5 text-[11px] font-medium text-td-blue-dark"
                        >
                          {lbl}
                        </span>
                      ))}
                    </dd>
                  </div>
                )}
              </dl>
            </div>

            {/* Card 2: Add / Adjust Company Seals */}
            <div className="card space-y-3 p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-td-blue-dark">
                  點選新增公司印鑑（第 {activePageIndex + 1} 頁）
                </h2>
                <span className="text-[11px] text-td-muted">1:1 比例</span>
              </div>

              {detail.sealsCatalog.length === 0 ? (
                <p className="text-xs text-red-700">
                  公司印鑑庫尚無印章，請先至「系統管理 → 公司資訊與印鑑庫」新增。
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {detail.sealsCatalog.map((seal) => (
                    <button
                      key={seal.id}
                      type="button"
                      onClick={() => addSealToCurrentPage(seal)}
                      className="flex flex-col items-center gap-1.5 rounded-lg border border-td-border bg-white p-2 text-center transition hover:border-red-400 hover:bg-red-50/30"
                    >
                      <div className="flex h-12 w-full items-center justify-center">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={seal.imageDataUrl}
                          alt={seal.name}
                          className="max-h-12 max-w-full object-contain"
                        />
                      </div>
                      <span className="line-clamp-1 text-xs font-semibold text-td-blue-dark">
                        + {seal.name}
                      </span>
                      <span className="font-mono text-[10px] text-td-muted">
                        {seal.widthMm}×{seal.heightMm}mm
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* Cross-page perforation toggle */}
              {activeAtt && activeDraft && (
                <div className="rounded-lg border border-td-border bg-[#F8FAFC] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-xs font-semibold text-td-blue-dark cursor-pointer">
                      <input
                        type="checkbox"
                        checked={
                          activeDraft.enablePerforation ||
                          activeDraft.placements.some((b) => Boolean(b.clipSlice))
                        }
                        onChange={(e) => {
                          const checked = e.target.checked;
                          const defaultPerfId =
                            activeDraft.perforationSealId ??
                            detail.sealsCatalog.find((s) => s.sealType === 'perforation')?.id ??
                            detail.sealsCatalog[0]?.id ??
                            null;
                          const perfAsset = defaultPerfId ? sealsById.get(defaultPerfId) : null;
                          setDrafts((prev) => {
                            const cur = prev[activeAtt.id]!;
                            const withoutPerf = cur.placements.filter((b) => !b.clipSlice);
                            const added =
                              checked && perfAsset && activePages.length > 0
                                ? createPerforationSliceBoxes(activePages, perfAsset)
                                : [];
                            return {
                              ...prev,
                              [activeAtt.id]: {
                                ...cur,
                                enablePerforation: checked,
                                perforationSealId: checked ? defaultPerfId : null,
                                placements: [...withoutPerf, ...added],
                              },
                            };
                          });
                        }}
                      />
                      <span>跨頁騎縫章（可拖曳移動／點 × 單獨刪除）</span>
                    </label>
                  </div>
                  {(activeDraft.enablePerforation ||
                    activeDraft.placements.some((b) => Boolean(b.clipSlice))) && (
                    <div className="flex items-center gap-1.5">
                      <select
                        value={
                          activeDraft.perforationSealId ??
                          activeDraft.placements.find((b) => Boolean(b.clipSlice))?.sealId ??
                          ''
                        }
                        onChange={(e) => {
                          const nextSealId = e.target.value || null;
                          const nextAsset = nextSealId ? sealsById.get(nextSealId) : null;
                          setDrafts((prev) => {
                            const cur = prev[activeAtt.id]!;
                            const nextPlacements = nextAsset
                              ? cur.placements.map((b) => {
                                  if (!b.clipSlice) return b;
                                  const pg = activePages.find((p) => p.pageIndex === b.pageIndex);
                                  const pgW = Math.max(1, pg?.widthMm ?? 210);
                                  const oldWRatio = b.widthMm / pgW;
                                  const newWidthMm = Number(
                                    (nextAsset.widthMm / b.clipSlice.sliceCount).toFixed(2),
                                  );
                                  const newWRatio = Math.min(0.45, newWidthMm / pgW);
                                  const wasRightFlush = b.xRatio + oldWRatio > 0.96;
                                  return {
                                    ...b,
                                    sealId: nextAsset.id,
                                    sealName: nextAsset.name,
                                    sealType: nextAsset.sealType,
                                    widthMm: newWidthMm,
                                    heightMm: nextAsset.heightMm,
                                    xRatio: wasRightFlush
                                      ? Number(Math.max(0, 1 - newWRatio).toFixed(4))
                                      : b.xRatio,
                                  };
                                })
                              : cur.placements;
                            return {
                              ...prev,
                              [activeAtt.id]: {
                                ...cur,
                                perforationSealId: nextSealId,
                                placements: nextPlacements,
                              },
                            };
                          });
                        }}
                        className="base-select min-w-0 flex-1 rounded border border-td-border bg-white px-2 py-1.5 text-xs"
                      >
                        {detail.sealsCatalog.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}（{s.widthMm}×{s.heightMm}mm）
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        title="重新產生各頁邊緣騎縫章"
                        onClick={() => {
                          const perfId =
                            activeDraft.perforationSealId ??
                            detail.sealsCatalog.find((s) => s.sealType === 'perforation')?.id ??
                            detail.sealsCatalog[0]?.id ??
                            null;
                          const perfAsset = perfId ? sealsById.get(perfId) : null;
                          if (!perfAsset || activePages.length === 0) return;
                          setDrafts((prev) => {
                            const cur = prev[activeAtt.id]!;
                            const withoutPerf = cur.placements.filter((b) => !b.clipSlice);
                            return {
                              ...prev,
                              [activeAtt.id]: {
                                ...cur,
                                enablePerforation: true,
                                perforationSealId: perfAsset.id,
                                placements: [
                                  ...withoutPerf,
                                  ...createPerforationSliceBoxes(activePages, perfAsset),
                                ],
                              },
                            };
                          });
                        }}
                        className="btn-secondary shrink-0 !px-2 !py-1.5 text-[11px]"
                      >
                        重設位置
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Card 3: Recipients Selection */}
            <div className="card space-y-3 p-4">
              <div className="space-y-0.5">
                <h2 className="text-sm font-semibold text-td-blue-dark">
                  選擇蓋章完成後寄送對象
                </h2>
                <p className="text-xs text-td-muted">
                  寄送正式用印 PDF 與通知。
                </p>
              </div>

              {/* Applicant default checkbox */}
              <label className="flex items-center justify-between gap-2 rounded-md border border-blue-200 bg-td-blue-light/40 px-3 py-2 text-xs cursor-pointer">
                <span className="flex items-center gap-2 font-medium text-td-blue-dark">
                  <input
                    type="checkbox"
                    checked={recipientIds.includes(detail.applicant.id)}
                    onChange={() => toggleRecipient(detail.applicant.id)}
                  />
                  <span>
                    申請人：{detail.applicant.employeeCode} {detail.applicant.name}
                  </span>
                </span>
                <span className="badge-pending">預設</span>
              </label>

              {/* Additional colleagues */}
              <div className="space-y-1.5">
                <input
                  type="search"
                  value={colleagueQuery}
                  onChange={(e) => setColleagueQuery(e.target.value)}
                  placeholder="搜尋並加選其他公司同仁（如財會、法務）…"
                  className="w-full rounded border border-td-border px-2.5 py-1.5 text-base md:text-xs"
                />
                <div className="max-h-36 space-y-1 overflow-y-auto rounded border border-td-border bg-[#F8FAFC] p-1.5">
                  {filteredColleagues.map((c) => {
                    const checked = recipientIds.includes(c.id);
                    return (
                      <label
                        key={c.id}
                        className={`flex items-center justify-between gap-2 rounded px-2 py-1 text-xs cursor-pointer transition ${
                          checked ? 'bg-white font-medium text-td-blue-dark shadow-2xs' : 'text-td-muted hover:bg-white'
                        }`}
                      >
                        <span className="flex items-center gap-2 truncate">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleRecipient(c.id)}
                          />
                          <span className="truncate">
                            {c.employeeCode} {c.name}（{c.departmentName}）
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Optional external email recipient */}
              <div className="space-y-1.5 border-t border-td-border pt-2.5">
                <p className="text-xs font-medium text-td-muted">額外寄送外部／指定信箱（選填）</p>
                <div className="grid grid-cols-[5.5rem_1fr_auto] gap-1.5">
                  <input
                    type="text"
                    value={extraName}
                    onChange={(e) => setExtraName(e.target.value)}
                    placeholder="稱呼"
                    className="rounded border border-td-border px-2 py-1 text-base md:text-xs"
                  />
                  <input
                    type="email"
                    value={extraEmail}
                    onChange={(e) => setExtraEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="rounded border border-td-border px-2 py-1 text-base md:text-xs"
                  />
                  <button
                    type="button"
                    onClick={addExtraRecipient}
                    className="btn-secondary !px-2.5 !py-1 text-xs"
                  >
                    加入
                  </button>
                </div>
                {extraRecipients.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {extraRecipients.map((r, idx) => (
                      <span
                        key={`${r.email}-${idx}`}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px]"
                      >
                        <span>
                          {r.name} ({r.email})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setExtraRecipients((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="text-red-600 font-bold"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Card 4: Edition Note & Publish CTA */}
            <div className="card space-y-3 p-4">
              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-td-blue-dark">
                  本次用印說明（將同步記錄於第 v{nextEdition} 版歷程）
                </span>
                <textarea
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={
                    nextEdition === 1
                      ? '選填，例如：已確認合約大章、負責人小章與騎縫章位置無誤'
                      : `選填，例如：調整第 2 頁印章位置並補蓋騎縫章（產出第 v${nextEdition} 版）`
                  }
                  className="w-full rounded border border-td-border px-2.5 py-1.5 text-base md:text-xs"
                />
              </label>

              {detail.latestEditionNumber > 0 && (
                <p className="rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-4 text-amber-900">
                  送出將新增 v{nextEdition}，舊版次保留。
                </p>
              )}

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onExecuteStampAndDeliver()}
                  className="btn-primary w-full justify-center py-2.5 text-sm font-semibold"
                >
                  {busy
                    ? '正在壓印 1:1 印鑑並寄送…'
                    : nextEdition === 1
                      ? '確認蓋章並寄送（產出第 v1 版）'
                      : `重新蓋章並重送（新增第 v${nextEdition} 版）`}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onSaveDraftOnly()}
                  className="btn-secondary w-full justify-center py-1.5 text-xs"
                >
                  僅暫存目前調整位置（暫不寄送）
                </button>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Synchronized Dual-Side Editions History */}
      <SealEditionsPanel
        summary={{
          taskId: detail.taskId,
          status: detail.status,
          caseNumber: detail.caseNumber,
          formTitle: detail.formTitle,
          assignedOfficerName: null,
          canOpenWorkbench: true,
          editions: detail.editions,
        }}
        hideWorkbenchLink
      />
    </div>
  );
}
