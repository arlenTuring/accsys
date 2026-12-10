'use client';

import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { InventoryEvidencePhotos } from '@/app/assets/components/inventory-evidence-photos';
import { inputCls } from '@/app/components/form-fields';
import { ASSET_STATUS_LABELS } from '@/lib/asset-transfers/constants';
import { updateAndConfirmHandoverLinesAction } from '@/lib/assets/actions';
import {
  CUSTODIAN_MODIFY_EXISTENCE_FACTS,
  CUSTODIAN_MODIFY_FACT_LABELS,
  EXISTENCE_FACT_LABELS,
  type ExistenceFact,
  type HandoverFormDetail,
  type HandoverFormSummary,
  type HandoverLineItem,
  type InventoryRealtimePatchEvent,
} from '@/lib/assets/inventory-form-constants';
import type { RegisterRow } from '@/lib/assets/queries';
import {
  applyRealtimePatchToDetail,
  useInventoryRealtimeStream,
} from '@/lib/assets/use-inventory-realtime';
import { formatTaipeiDateTime } from '@/lib/taipei-date';

function formatDateTimeTw(iso: string | null | undefined): string {
  if (!iso) return '—';
  return formatTaipeiDateTime(iso, 'minute') || iso.replace('T', ' ');
}

type ActiveHandoverContext = {
  form: HandoverFormDetail;
  line: HandoverLineItem;
};

type ModifyDraftState = {
  row: RegisterRow;
  batchId: string;
  lineId: string;
  existenceFact: ExistenceFact;
  physicalQuantity: number;
  newLocation: string;
  explanation: string;
};

export function InventoryConfirmClient({
  rows,
  currentScope,
  canViewDepartment,
  openForms: initialOpenForms = [],
  initialHandoverId = null,
}: {
  rows: RegisterRow[];
  currentScope: 'mine' | 'department';
  canReviewInventory: boolean;
  canViewDepartment: boolean;
  openForms?: HandoverFormDetail[];
  initialHandoverId?: string | null;
}) {
  const router = useRouter();
  const [openForms, setOpenForms] =
    useState<HandoverFormDetail[]>(initialOpenForms);

  useEffect(() => {
    setOpenForms(initialOpenForms);
  }, [initialOpenForms]);

  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // 預設不直接打開盤點單，使用者點選【財產清點單 INV-...】標題後才進入盤點模式使用下方清單做盤點動作
  const [activeFormId, setActiveFormId] = useState<string | null>(() => {
    if (
      initialHandoverId &&
      initialOpenForms.some((f) => f.id === initialHandoverId)
    ) {
      return initialHandoverId;
    }
    return null;
  });

  // 保管人在清單中按下「修改／不在原地佐證」的明細 ID（line.id）
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [modifyDraft, setModifyDraft] = useState<ModifyDraftState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 監聽開啟中之清點單的即時狀態（例如清點人已完成複核或結案，零輪詢、零整頁刷新）
  const watchedBatchIdsKey = useMemo(
    () =>
      openForms
        .filter((f) => f.status === 'open' && !f.voided)
        .map((f) => f.id)
        .join(','),
    [openForms]
  );

  const handleRealtimePatch = useCallback(
    (patch: InventoryRealtimePatchEvent) => {
      setOpenForms((prev) => {
        const next = prev
          .map((f) =>
            f.id === patch.batchId ? applyRealtimePatchToDetail(f, patch) : f
          )
          .filter((f) => f.status === 'open' && !f.voided);

        if (
          (patch.kind === 'form_completed' || patch.kind === 'form_voided') &&
          patch.batchId === activeFormId
        ) {
          setActiveFormId(null);
          setEditingLineId(null);
          setModifyDraft(null);
          setNotice(patch.summaryText);
        }
        return next;
      });
    },
    [activeFormId]
  );

  useInventoryRealtimeStream({
    url: watchedBatchIdsKey
      ? `/api/assets/inventory-forms/stream?batchIds=${encodeURIComponent(watchedBatchIdsKey)}`
      : null,
    enabled: Boolean(watchedBatchIdsKey),
    onPatch: handleRealtimePatch,
  });

  const replaceFormDetail = useCallback((updatedDetail: HandoverFormDetail) => {
    setOpenForms((prev) =>
      prev
        .map((f) => (f.id === updatedDetail.id ? updatedDetail : f))
        .filter((f) => f.status === 'open' && !f.voided)
    );
  }, []);

  const handleLocalLinePhotoPatched = useCallback(
    (
      batchId: string,
      updatedLine: HandoverLineItem | undefined,
      updatedSummary: HandoverFormSummary | undefined
    ) => {
      if (!updatedLine) return;
      setOpenForms((prev) =>
        prev.map((f) =>
          f.id === batchId
            ? applyRealtimePatchToDetail(f, {
                eventId: 'local-photo',
                kind: 'snapshot',
                batchId: f.id,
                formNumber: f.formNumber,
                actorId: 'self',
                actorName: '',
                actorRole: 'custodian',
                summaryText: '',
                at: new Date().toISOString(),
                changedLineIds: [updatedLine.id],
                changedAssetTags: [updatedLine.assetTag],
                summary: updatedSummary,
                updatedLines: [updatedLine],
              })
            : f
        )
      );
      setNotice(
        `已更新「${updatedLine.assetTag}」佐證照片，盤點人清單已即時同步顯示！`
      );
    },
    []
  );

  const activeForm = useMemo(
    () => openForms.find((f) => f.id === activeFormId) ?? null,
    [openForms, activeFormId]
  );

  // 僅當使用者點開某張【財產清點單】時，才將該單明細映射至下方資產清單
  const handoverMap = useMemo(() => {
    const byAssetId = new Map<string, ActiveHandoverContext>();
    const byTag = new Map<string, ActiveHandoverContext>();
    if (!activeForm) return { byAssetId, byTag };

    for (const line of activeForm.lines) {
      const ctx: ActiveHandoverContext = { form: activeForm, line };
      if (line.assetId && !byAssetId.has(line.assetId)) {
        byAssetId.set(line.assetId, ctx);
      }
      if (line.assetTag && !byTag.has(line.assetTag)) {
        byTag.set(line.assetTag, ctx);
      }
    }
    return { byAssetId, byTag };
  }, [activeForm]);

  const getHandoverForRow = (r: RegisterRow): ActiveHandoverContext | null => {
    return (
      handoverMap.byAssetId.get(r.id) ?? handoverMap.byTag.get(r.tag) ?? null
    );
  };

  // 是否已點開清點單進入盤點模式
  const isInventoryMode = activeForm !== null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => {
      if (!q) return true;
      return [
        r.tag,
        r.name,
        r.custodianName,
        r.custodyDepartmentName ?? '',
        r.location,
        r.itemKind ?? '',
        r.description ?? '',
      ].some((v) => v.toLowerCase().includes(q));
    });
  }, [rows, query]);

  // 檢查是否為該盤點單初輪最後一筆未確認項目
  const isLastUnconfirmedInForm = (
    form: HandoverFormDetail,
    currentLineId: string
  ): boolean => {
    const hadUnconfirmedBefore = form.lines.some(
      (l) => !l.state.custodianConfirmed
    );
    return (
      hadUnconfirmedBefore &&
      form.lines.every(
        (l) => l.id === currentLineId || l.state.custodianConfirmed
      )
    );
  };

  // 保管人在清單直接點擊「確認」（在原地實盤無誤，或將未尋獲即時修正回原位置存在）
  const handleQuickConfirmLine = async (
    form: HandoverFormDetail,
    line: HandoverLineItem,
    row: RegisterRow
  ) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    const wasMissing = line.state.existenceFact === 'missing';
    const effectiveLocation =
      line.state.originalLocation || row.location || '';
    const willFinishAll = isLastUnconfirmedInForm(form, line.id);

    const res = await updateAndConfirmHandoverLinesAction({
      batchId: form.id,
      lineIds: [line.id],
      party: 'custodian',
      confirm: true,
      locationAction: 'agree_current',
      confirmedLocation: effectiveLocation,
      changeType: 'none',
      confirmedStatus: row.status ?? line.state.originalStatus,
      existenceFact: 'exists',
      physicalQuantity: line.state.bookQuantity || row.quantity || 1,
      custodianNote: '',
    });
    setBusy(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    if (res.detail) {
      replaceFormDetail(res.detail);
    }

    if (editingLineId === line.id) {
      setEditingLineId(null);
      setModifyDraft(null);
    }

    if (willFinishAll) {
      setNotice(
        `【財產清點單 ${form.formNumber}】已完成初輪盤點確認並即時同步至盤點人畫面！（於清點人正式結案前，您仍可隨時補傳佐證照片或修正狀態）`
      );
    } else if (wasMissing) {
      setNotice(
        `已將「${row.tag}（${row.name}）」由未尋獲即時修正為「物品存在（原位置無誤）」，盤點人畫面已同步更新！`
      );
    } else {
      setNotice(`已完成「${row.tag}（${row.name}）」確認並即時同步至盤點人！`);
    }
  };

  // 保管人在清單點擊「修改／不在原地佐證」展開 ① 與 ②
  const toggleModifyLine = (
    form: HandoverFormDetail,
    line: HandoverLineItem,
    row: RegisterRow
  ) => {
    setError(null);
    if (editingLineId === line.id) {
      setEditingLineId(null);
      setModifyDraft(null);
      return;
    }
    setEditingLineId(line.id);
    setModifyDraft({
      row,
      batchId: form.id,
      lineId: line.id,
      existenceFact: line.state.existenceFact,
      physicalQuantity:
        line.state.existenceFact === 'missing'
          ? 0
          : line.physicalQuantity || row.quantity || line.state.bookQuantity,
      newLocation:
        line.state.confirmedLocation ||
        line.state.originalLocation ||
        row.location ||
        '',
      explanation: line.state.custodianNote ?? '',
    });
  };

  // 送出保管人「修改／不在原地佐證」內容（零整頁重刷）
  const handleSubmitModifyDraft = async (
    form: HandoverFormDetail,
    line: HandoverLineItem,
    andRedirectToTransfer = false
  ) => {
    if (!modifyDraft) return;
    setError(null);
    setNotice(null);

    const {
      row,
      existenceFact,
      physicalQuantity,
      newLocation,
      explanation,
    } = modifyDraft;
    const trimmedLoc = newLocation.trim();
    const trimmedNote = explanation.trim();
    const wasMissing = line.state.existenceFact === 'missing';
    const willFinishAll = isLastUnconfirmedInForm(form, line.id);

    setBusy(true);
    const effectiveLocation =
      trimmedLoc || line.state.originalLocation || row.location || '';

    const res = await updateAndConfirmHandoverLinesAction({
      batchId: form.id,
      lineIds: [line.id],
      party: 'custodian',
      confirm: true,
      locationAction: 'change_needed',
      confirmedLocation: effectiveLocation,
      changeType:
        existenceFact === 'exists_damaged'
          ? 'scrap_or_idle'
          : 'location_change',
      confirmedStatus: row.status ?? line.state.originalStatus,
      existenceFact,
      physicalQuantity,
      custodianNote: trimmedNote,
    });
    setBusy(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    if (res.detail) {
      replaceFormDetail(res.detail);
    }

    setEditingLineId(null);
    setModifyDraft(null);

    if (andRedirectToTransfer) {
      const qs = new URLSearchParams();
      qs.set('assetId', row.id);
      if (trimmedLoc) qs.set('newLocation', trimmedLoc);
      if (trimmedNote) qs.set('remark', trimmedNote);
      router.push(`/asset-transfers/new?${qs.toString()}`);
      return;
    }

    if (willFinishAll) {
      setNotice(
        `【財產清點單 ${form.formNumber}】已全部盤點回報完成並即時同步至盤點人畫面！`
      );
    } else if (wasMissing && existenceFact !== 'missing') {
      setNotice(
        `已即時修正「${row.tag}（${row.name}）」不存在狀態為「${EXISTENCE_FACT_LABELS[existenceFact]}」，盤點人畫面已同步更新！`
      );
    } else {
      setNotice(
        `已提交「${row.tag}（${row.name}）」的位置／狀態修改與佐證資訊，盤點人清單已即時同步。`
      );
    }
  };

  const renderModifyPanel = (
    form: HandoverFormDetail,
    line: HandoverLineItem,
    row: RegisterRow
  ) => {
    if (!modifyDraft || modifyDraft.lineId !== line.id) return null;
    const bookQty = row.quantity ?? line.state.bookQuantity;
    const unitLabel = row.unit ?? line.state.unit ?? '台';
    const origLoc = row.location || line.state.originalLocation || '未填';
    const custName = row.custodianName || form.custodianName;

    return (
      <div className="grid gap-4 rounded-xl border border-amber-300 bg-white p-4 shadow-sm lg:grid-cols-12">
        {/* ① 確認此物品之存在事實（含不在原地但實盤存在、損壞、未尋獲，支援由不存在即時修正回存在） */}
        <div className="space-y-2.5 rounded-xl border border-amber-200 bg-amber-50/40 p-3.5 lg:col-span-5">
          <div className="text-xs font-bold text-slate-900">
            ① 確認此物品之存在事實
          </div>
          <div className="space-y-1.5">
            {CUSTODIAN_MODIFY_EXISTENCE_FACTS.map((fact) => (
              <label
                key={fact}
                className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs transition ${
                  modifyDraft.existenceFact === fact
                    ? fact === 'exists'
                      ? 'border-td-blue bg-td-blue-light font-semibold text-td-blue-dark'
                      : fact === 'exists_damaged'
                        ? 'border-amber-500 bg-amber-50 font-semibold text-amber-950'
                        : 'border-rose-500 bg-rose-50 font-semibold text-rose-950'
                    : 'border-slate-200 bg-white text-slate-700'
                }`}
              >
                <input
                  type="radio"
                  name={`mine-exist-${line.id}`}
                  checked={modifyDraft.existenceFact === fact}
                  onChange={() =>
                    setModifyDraft((m) =>
                      m
                        ? {
                            ...m,
                            existenceFact: fact,
                            physicalQuantity:
                              fact === 'missing'
                                ? 0
                                : m.physicalQuantity || bookQty,
                          }
                        : m
                    )
                  }
                />
                <span>{CUSTODIAN_MODIFY_FACT_LABELS[fact]}</span>
              </label>
            ))}
          </div>
          <label className="block pt-1 text-xs font-semibold text-slate-700">
            實盤數量（帳載 {bookQty} {unitLabel}）
            <input
              type="number"
              min={0}
              value={modifyDraft.physicalQuantity}
              onChange={(e) =>
                setModifyDraft((m) =>
                  m
                    ? {
                        ...m,
                        physicalQuantity: Number(e.target.value) || 0,
                      }
                    : m
                )
              }
              className="field mt-1 w-full bg-white py-1 font-mono text-xs tabular-nums"
            />
          </label>
        </div>

        {/* ② 實際所在位置、點交說明與現場位置佐證照片 */}
        <div className="flex flex-col justify-between space-y-3 rounded-xl border border-amber-200 bg-amber-50/40 p-3.5 lg:col-span-7">
          <div className="space-y-3">
            <div className="text-xs font-bold text-slate-900">
              ② 實際所在位置、說明與照片佐證（上傳後立即同步至盤點人畫面）
            </div>
            <label className="block text-[11px] font-semibold text-slate-700">
              目前實際所在位置（若物品不在原地，請填寫實際存放地點）
              <input
                type="text"
                value={modifyDraft.newLocation}
                onChange={(e) =>
                  setModifyDraft((m) =>
                    m ? { ...m, newLocation: e.target.value } : m
                  )
                }
                placeholder={`目前登記位置：${origLoc}`}
                className="field mt-1 w-full bg-white py-1.5 text-base md:text-xs"
              />
            </label>
            <label className="block text-[11px] font-semibold text-emerald-950">
              保管人（{custName}）說明：
              <input
                type="text"
                value={modifyDraft.explanation}
                onChange={(e) =>
                  setModifyDraft((m) =>
                    m ? { ...m, explanation: e.target.value } : m
                  )
                }
                placeholder="請填寫說明（如：目前放置於會議室／實驗室、出差攜帶、已尋獲並拍照佐證…）"
                className="field mt-1 w-full bg-white py-1.5 text-base md:text-xs"
              />
            </label>

            <div className="rounded-lg border border-slate-200 bg-white p-3">
              <InventoryEvidencePhotos
                batchId={form.id}
                lineId={line.id}
                assetTag={row.tag}
                assetName={row.name}
                reportedLocation={modifyDraft.newLocation}
                custodianNote={modifyDraft.explanation}
                photos={line.evidencePhotos}
                canUpload={form.canActAsCustodian && form.status === 'open'}
                disabled={busy}
                onLinePatched={(updatedLine, updatedSummary) =>
                  handleLocalLinePhotoPatched(
                    form.id,
                    updatedLine,
                    updatedSummary
                  )
                }
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleSubmitModifyDraft(form, line, true)}
              className="text-[11px] font-bold text-indigo-700 underline hover:text-indigo-900"
            >
              提交說明並直接帶入《資產異動申請單》→
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditingLineId(null);
                  setModifyDraft(null);
                }}
                className="btn-secondary text-xs"
              >
                收合面板
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleSubmitModifyDraft(form, line, false)}
                className="rounded-lg bg-amber-600 px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-amber-700 disabled:opacity-50"
              >
                {busy ? '儲存同步中…' : '儲存修改並即時同步'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
          <span>{notice}</span>
          <Link
            href="/asset-transfers"
            className="font-bold text-indigo-700 underline hover:text-indigo-900"
          >
            前往「財產清單紀錄」檢視 →
          </Link>
        </div>
      )}

      {/* 1. 進行中之【財產清點單 INV-...】標題列：結案前皆可展開進行確認、上傳不在原地佐證照片或即時修正不存在狀態 */}
      {openForms.length > 0 && (
        <div className="space-y-2">
          {openForms.map((form) => {
            const isOpened = activeFormId === form.id;
            const remaining = Math.max(
              0,
              form.totalLines - form.custodianConfirmedLines
            );
            return (
              <button
                key={form.id}
                type="button"
                onClick={() => {
                  setEditingLineId(null);
                  setModifyDraft(null);
                  setActiveFormId((prev) =>
                    prev === form.id ? null : form.id
                  );
                }}
                className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-left transition ${
                  isOpened
                    ? 'border-indigo-500 bg-indigo-50/70 shadow-xs'
                    : remaining > 0
                      ? 'border-indigo-200 bg-white hover:border-indigo-400 hover:bg-indigo-50/30'
                      : 'border-emerald-200 bg-emerald-50/30 hover:border-emerald-400'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-slate-900">
                    【財產清點單 {form.formNumber}】
                  </span>
                  {remaining > 0 ? (
                    <span className="badge-returned">
                      待確認 {remaining} / {form.totalLines} 項
                    </span>
                  ) : (
                    <span className="badge-approved">
                      初輪已確認（清點人複核中 · 結案前仍可補充照片或修正）
                    </span>
                  )}
                  {form.photoCount > 0 && (
                    <span className="rounded bg-td-blue-light px-2 py-0.5 font-mono text-[11px] font-semibold text-td-blue">
                      佐證照片 {form.photoCount} 張
                    </span>
                  )}
                </div>
                <span className="text-xs font-semibold text-indigo-700">
                  {isOpened
                    ? '收合盤點模式 ▲'
                    : remaining > 0
                      ? '點此開始盤點 →'
                      : '點此補充照片／修正狀態 →'}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 2. 工具列：範圍切換、搜尋、批次轉移 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {canViewDepartment && (
            <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 text-xs shadow-2xs">
              <Link
                href="/assets/mine?scope=mine"
                className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                  currentScope === 'mine'
                    ? 'bg-td-blue text-white'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                我名下的資產
              </Link>
              <Link
                href="/assets/mine?scope=department"
                className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                  currentScope === 'department'
                    ? 'bg-td-blue text-white'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                轄下部門資產
              </Link>
            </div>
          )}

          {selectedIds.length > 0 ? (
            <div className="inline-flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50/80 px-3 py-1.5">
              <span className="text-xs font-bold text-td-blue-dark">
                已勾選 {selectedIds.length} 項資產
              </span>
              <Link
                href={`/asset-transfers/new?assetIds=${encodeURIComponent(selectedIds.join(','))}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-td-blue px-3.5 py-1.5 text-xs font-bold text-white shadow-xs transition hover:bg-td-blue-dark"
              >
                帶入《資產異動申請單》({selectedIds.length} 項) →
              </Link>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                取消勾選
              </button>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-600">
              勾選下方多筆資產，即可一次帶入《資產異動申請單》辦理批次轉移
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-td-muted">
            共 {filtered.length} 項資產
          </span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜尋財產編號、資產名稱、位置..."
            className={`${inputCls} w-64`}
          />
        </div>
      </div>

      {/* 3. 名下資產清單表格 */}
      <section className="card overflow-x-auto">
        <table className="w-full min-w-[860px] text-sm">
          <thead>
            <tr className="border-b border-td-border text-left text-xs text-td-muted">
              <th className="w-9 py-2.5 pr-2">
                <input
                  type="checkbox"
                  aria-label="全選資產"
                  checked={
                    filtered.length > 0 &&
                    filtered.every((r) => selectedIds.includes(r.id))
                  }
                  onChange={() => {
                    const allIds = filtered.map((r) => r.id);
                    if (allIds.every((id) => selectedIds.includes(id))) {
                      setSelectedIds((prev) =>
                        prev.filter((id) => !allIds.includes(id))
                      );
                    } else {
                      setSelectedIds((prev) => [
                        ...new Set([...prev, ...allIds]),
                      ]);
                    }
                  }}
                />
              </th>
              <th className="py-2.5 pr-3">財產編號 / 種類</th>
              <th className="py-2.5 pr-3">資產名稱 / 規格說明</th>
              <th className="py-2.5 pr-3">保管人 / 部門</th>
              <th className="py-2.5 pr-3">數量</th>
              <th className="py-2.5 pr-3">物品存放位置 / 佐證</th>
              <th className="py-2.5 pr-3">保管狀態</th>
              {isInventoryMode && (
                <th className="py-2.5 pr-3">盤點點交狀態</th>
              )}
              <th className="py-2.5 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-td-border">
            {filtered.map((r) => {
              const handoverCtx = isInventoryMode
                ? getHandoverForRow(r)
                : null;
              const line = handoverCtx?.line;
              const isCustodianConfirmed = Boolean(
                line?.state.custodianConfirmed
              );
              const isNotAtOrigSpot =
                line?.state.locationAction === 'change_needed' &&
                line.state.existenceFact === 'exists';
              const isChangeNeeded =
                line?.state.locationAction === 'change_needed' ||
                (line?.state.existenceFact &&
                  line.state.existenceFact !== 'exists') ||
                Boolean(line?.state.custodianNote) ||
                Boolean(line && line.evidencePhotos.length > 0);
              const isEditingThisRow = Boolean(
                line && editingLineId === line.id
              );
              const isRowSelected = selectedIds.includes(r.id);
              const transferTargetIds =
                selectedIds.length > 0
                  ? isRowSelected
                    ? selectedIds
                    : [...selectedIds, r.id]
                  : [r.id];
              const transferHref = `/asset-transfers/new?assetIds=${encodeURIComponent(
                transferTargetIds.join(',')
              )}`;

              return (
                <Fragment key={r.id}>
                  <tr
                    className={`transition ${
                      isRowSelected
                        ? 'bg-blue-50/60 hover:bg-blue-50/90'
                        : 'hover:bg-slate-50/70'
                    }`}
                  >
                    <td className="py-3 pr-2">
                      <input
                        type="checkbox"
                        aria-label={`選取 ${r.tag}`}
                        checked={isRowSelected}
                        onChange={() =>
                          setSelectedIds((prev) =>
                            prev.includes(r.id)
                              ? prev.filter((x) => x !== r.id)
                              : [...prev, r.id]
                          )
                        }
                        className="h-4 w-4 cursor-pointer rounded border-slate-300 text-td-blue"
                      />
                    </td>
                    <td className="py-3 pr-3">
                      <div className="font-mono font-bold text-td-blue-dark">
                        {r.tag}
                      </div>
                      <div className="text-xs text-td-muted">
                        {r.itemKind || r.accountingSubject || '一般資產'}
                      </div>
                    </td>
                    <td className="py-3 pr-3">
                      <div className="font-semibold text-td-blue-dark">
                        {r.name}
                      </div>
                      {r.description && (
                        <div className="text-xs text-td-muted">
                          {r.description}
                        </div>
                      )}
                    </td>
                    <td className="py-3 pr-3 text-xs">
                      <div className="font-medium text-slate-800">
                        {r.custodianName}
                      </div>
                      <div className="text-td-muted">
                        {r.custodyDepartmentName ?? r.custodianDepartment}
                      </div>
                    </td>
                    <td className="py-3 pr-3 font-mono text-xs font-semibold tabular-nums text-slate-700">
                      {r.quantity} {r.unit ?? '台'}
                    </td>
                    <td className="py-3 pr-3 text-xs">
                      <div className="font-semibold text-slate-800">
                        {r.location || '未填寫位置'}
                      </div>
                      {isInventoryMode && line && isChangeNeeded && (
                        <div className="mt-1 space-y-1 rounded-md border border-amber-200 bg-amber-50/80 px-2 py-1.5 text-[11px] text-amber-950">
                          {line.state.existenceFact !== 'exists' ? (
                            <div className="font-bold text-rose-900">
                              狀態：{EXISTENCE_FACT_LABELS[line.state.existenceFact]}
                            </div>
                          ) : isNotAtOrigSpot ? (
                            <div className="font-bold text-td-blue">
                              物品存在・不在原地
                            </div>
                          ) : null}
                          {line.state.confirmedLocation &&
                            line.state.confirmedLocation !==
                              line.state.originalLocation && (
                              <div className="font-semibold">
                                實際位置：{line.state.confirmedLocation}
                              </div>
                            )}
                          {line.state.custodianNote && (
                            <div>說明：{line.state.custodianNote}</div>
                          )}
                          {line.evidencePhotos.length > 0 && !isEditingThisRow && (
                            <div className="pt-0.5">
                              <InventoryEvidencePhotos
                                batchId={handoverCtx!.form.id}
                                lineId={line.id}
                                assetTag={r.tag}
                                assetName={r.name}
                                reportedLocation={line.state.confirmedLocation}
                                custodianNote={line.state.custodianNote}
                                photos={line.evidencePhotos}
                                compact
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3 pr-3 text-xs">
                      <span className="badge-approved">
                        {ASSET_STATUS_LABELS[r.status]}
                      </span>
                    </td>

                    {isInventoryMode && (
                      <td className="py-3 pr-3 text-xs">
                        {handoverCtx ? (
                          isCustodianConfirmed ? (
                            <div className="space-y-0.5">
                              {line?.state.existenceFact === 'missing' ? (
                                <span className="inline-block rounded bg-rose-100 px-2 py-0.5 font-semibold text-rose-900">
                                  未尋獲（可隨時修正）
                                </span>
                              ) : isNotAtOrigSpot ? (
                                <span className="badge-pending">
                                  不在原地・已回報
                                </span>
                              ) : isChangeNeeded ? (
                                <span className="badge-returned">
                                  已修改並提交說明
                                </span>
                              ) : (
                                <span className="badge-approved">已確認</span>
                              )}
                              <div className="text-[11px] text-slate-500">
                                {line?.state.inspectorConfirmed
                                  ? '清點人已複核'
                                  : `確認於 ${formatDateTimeTw(line?.state.custodianConfirmedAt)}`}
                              </div>
                            </div>
                          ) : (
                            <span className="badge-returned">待確認</span>
                          )
                        ) : (
                          <span className="text-slate-400">非本批清點範圍</span>
                        )}
                      </td>
                    )}

                    <td className="whitespace-nowrap py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        {isInventoryMode && handoverCtx && line && (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                handleQuickConfirmLine(
                                  handoverCtx.form,
                                  line,
                                  r
                                )
                              }
                              className={`rounded-lg px-3 py-1.5 text-xs font-bold shadow-2xs transition disabled:opacity-50 ${
                                isCustodianConfirmed && !isChangeNeeded
                                  ? 'border border-emerald-600 bg-emerald-50 text-emerald-800'
                                  : 'bg-emerald-600 text-white hover:bg-emerald-700'
                              }`}
                            >
                              {line.state.existenceFact === 'missing'
                                ? '修正為在原地'
                                : '確認'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                toggleModifyLine(handoverCtx.form, line, r)
                              }
                              className={`rounded-lg px-3 py-1.5 text-xs font-bold shadow-2xs transition disabled:opacity-50 ${
                                isEditingThisRow || isChangeNeeded
                                  ? 'bg-amber-600 text-white hover:bg-amber-700'
                                  : 'border border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100'
                              }`}
                            >
                              {line.evidencePhotos.length > 0
                                ? `修改／照片 (${line.evidencePhotos.length})`
                                : '修改／佐證'}
                            </button>
                          </>
                        )}
                        <Link
                          href={transferHref}
                          className={`rounded-lg px-3 py-1.5 text-xs font-bold shadow-2xs transition ${
                            isRowSelected && selectedIds.length > 1
                              ? 'bg-td-blue text-white hover:bg-td-blue-dark'
                              : 'border border-td-blue/30 bg-white text-td-blue hover:bg-td-blue hover:text-white'
                          }`}
                        >
                          {selectedIds.length > 1 && isRowSelected
                            ? `轉移已選 (${selectedIds.length} 項)`
                            : selectedIds.length > 0 && !isRowSelected
                              ? `併入轉移 (${transferTargetIds.length} 項)`
                              : '轉移'}
                        </Link>
                      </div>
                    </td>
                  </tr>

                  {isEditingThisRow && handoverCtx && (
                    <tr className="bg-amber-50/40">
                      <td
                        colSpan={isInventoryMode ? 9 : 8}
                        className="px-4 py-3"
                      >
                        {renderModifyPanel(
                          handoverCtx.form,
                          handoverCtx.line,
                          r
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td
                  colSpan={isInventoryMode ? 9 : 8}
                  className="py-8 text-center text-sm text-td-muted"
                >
                  目前名下尚無符合條件的資產紀錄。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}
