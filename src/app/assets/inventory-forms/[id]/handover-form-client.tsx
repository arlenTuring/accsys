'use client';

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { promptDialog } from '@/app/components/dialog';
import { InventoryEvidencePhotos } from '@/app/assets/components/inventory-evidence-photos';
import {
  completeInventoryHandoverFormAction,
  reassignInventoryHandoverCustodianAction,
  updateAndConfirmHandoverLinesAction,
  voidInventoryHandoverFormAction,
} from '@/lib/assets/actions';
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
import {
  applyRealtimePatchToDetail,
  hasCustodianUpdateAfterInspector,
  useInventoryRealtimeStream,
} from '@/lib/assets/use-inventory-realtime';
import { formatTaipeiDateTime } from '@/lib/taipei-date';

type DraftLineEdit = {
  /** 保管人點選「修改／不在原地佐證」後之存在事實（含實盤正常不在原地、損壞、未尋獲） */
  existenceFact: ExistenceFact;
  physicalQuantity: number;
  confirmedLocation: string;
  custodianNote: string;
  /** 清點人異常說明：僅在按下「異常」後填寫 */
  inspectorNote: string;
};

type LiveLineHighlight = {
  at: number;
  label: string;
  tone: 'photo' | 'corrected' | 'updated';
};

function initDraftFromLine(line: HandoverLineItem): DraftLineEdit {
  return {
    existenceFact: line.state.existenceFact,
    physicalQuantity:
      line.state.existenceFact === 'missing' ? 0 : line.physicalQuantity,
    confirmedLocation:
      line.state.confirmedLocation || line.state.originalLocation,
    custodianNote: line.state.custodianNote || '',
    inspectorNote: line.state.inspectorNote || '',
  };
}

function fmtDateTime(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const formatted = formatTaipeiDateTime(iso);
  return formatted || String(iso);
}

export function HandoverFormClient({
  detail: initialDetail,
  currentEmployeeName,
  activeEmployees = [],
}: {
  detail: HandoverFormDetail;
  currentEmployeeName: string;
  activeEmployees?: Array<{
    id: string;
    employeeCode: string;
    name: string;
    departmentName: string;
  }>;
}) {
  const [detail, setDetail] = useState<HandoverFormDetail>(initialDetail);
  const prevBatchIdRef = useRef(initialDetail.id);
  useEffect(() => {
    if (prevBatchIdRef.current !== initialDetail.id) {
      prevBatchIdRef.current = initialDetail.id;
      setDetail(initialDetail);
    }
  }, [initialDetail]);

  const [showReassign, setShowReassign] = useState(false);
  const [reassignTargetId, setReassignTargetId] = useState('');

  // 保管人：哪些條目目前展開了「修改／不在原地佐證」面板
  const [custodianEditingIds, setCustodianEditingIds] = useState<Set<string>>(
    () => new Set()
  );

  // 清點人：哪些條目目前展開了「異常」說明輸入框
  const [inspectorAbnormalIds, setInspectorAbnormalIds] = useState<Set<string>>(
    () => new Set()
  );

  const [drafts, setDrafts] = useState<Record<string, DraftLineEdit>>(() => {
    const map: Record<string, DraftLineEdit> = {};
    for (const l of initialDetail.lines) {
      map[l.id] = initDraftFromLine(l);
    }
    return map;
  });

  // 即時更新高亮狀態與頂部動態通知（不干擾捲軸與正在編輯的欄位）
  const [lineHighlights, setLineHighlights] = useState<
    Record<string, LiveLineHighlight>
  >({});
  const [liveActivity, setLiveActivity] = useState<{
    summaryText: string;
    firstLineId: string | null;
    atText: string;
  } | null>(null);

  const [selectedLineIds, setSelectedLineIds] = useState<Set<string>>(new Set());
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  const isLocked = detail.status === 'locked';
  // 依系統真實身份判定：本單財產擁有者本人且非本單清點人為 custodian；管理員賦予之財產清點人為 inspector
  const activeRole: 'custodian' | 'inspector' =
    detail.canActAsCustodian && !detail.canActAsInspector
      ? 'custodian'
      : detail.canActAsInspector
        ? 'inspector'
        : 'custodian';

  // 自動清除超過 12 秒的柔和閃爍外框
  useEffect(() => {
    if (Object.keys(lineHighlights).length === 0) return;
    const timer = setInterval(() => {
      const cutoff = Date.now() - 12_000;
      setLineHighlights((prev) => {
        let changed = false;
        const next: Record<string, LiveLineHighlight> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (v.at >= cutoff) {
            next[k] = v;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 2_000);
    return () => clearInterval(timer);
  }, [lineHighlights]);

  // 處理 SSE 推送過來的局部增量更新（零整頁刷新，保護當前捲軸與輸入中草稿）
  const handleRealtimePatch = useCallback(
    (patch: InventoryRealtimePatchEvent) => {
      setDetail((prev) => {
        const prevLineMap = new Map(prev.lines.map((l) => [l.id, l]));
        const next = applyRealtimePatchToDetail(prev, patch);

        // 若某項次目前並未處於「使用者正在本地編輯中」，則同步預設草稿值以便下次點開即為最新資料
        if (patch.updatedLines && patch.updatedLines.length > 0) {
          setDrafts((prevDrafts) => {
            const nextDrafts = { ...prevDrafts };
            for (const ul of patch.updatedLines ?? []) {
              nextDrafts[ul.id] = {
                existenceFact: ul.state.existenceFact,
                physicalQuantity:
                  ul.state.existenceFact === 'missing'
                    ? 0
                    : ul.physicalQuantity,
                confirmedLocation:
                  ul.state.confirmedLocation || ul.state.originalLocation,
                custodianNote: ul.state.custodianNote || '',
                // 絕對保留清點人正在本地輸入到一半的異常說明文字！
                inspectorNote:
                  prevDrafts[ul.id]?.inspectorNote !== undefined &&
                  prevDrafts[ul.id]?.inspectorNote !==
                    (prevLineMap.get(ul.id)?.state.inspectorNote ?? '')
                    ? prevDrafts[ul.id]!.inspectorNote
                    : ul.state.inspectorNote || '',
              };
            }
            return nextDrafts;
          });
        }

        // 若為即時變更事件（非初次連線快照），標記該項次高亮並顯示即時動態條
        if (patch.kind !== 'snapshot') {
          const nowMs = Date.now();
          if (patch.changedLineIds.length > 0) {
            setLineHighlights((prevH) => {
              const nextH = { ...prevH };
              for (const lid of patch.changedLineIds) {
                const oldLine = prevLineMap.get(lid);
                const newLine = next.lines.find((x) => x.id === lid);
                const wasMissingCorrected =
                  oldLine?.state.existenceFact === 'missing' &&
                  newLine &&
                  newLine.state.existenceFact !== 'missing';

                nextH[lid] = {
                  at: nowMs,
                  tone:
                    patch.kind === 'photo_uploaded'
                      ? 'photo'
                      : wasMissingCorrected
                        ? 'corrected'
                        : 'updated',
                  label:
                    patch.kind === 'photo_uploaded'
                      ? '剛新增位置佐證照片'
                      : patch.kind === 'photo_removed'
                        ? '已更新佐證照片'
                        : wasMissingCorrected
                          ? '已即時修正不存在狀態'
                          : '剛剛即時更新',
                };
              }
              return nextH;
            });
          }

          setLiveActivity({
            summaryText: patch.summaryText,
            firstLineId: patch.changedLineIds[0] ?? null,
            atText: formatTaipeiDateTime(patch.at) || '剛剛',
          });
        }

        return next;
      });
    },
    []
  );

  const connState = useInventoryRealtimeStream({
    url: `/api/assets/inventory-forms/stream?batchId=${encodeURIComponent(detail.id)}`,
    enabled: true,
    onPatch: handleRealtimePatch,
  });

  // 本地直接上傳／移除照片後的即時回寫
  const handleLocalLinePhotoPatched = useCallback(
    (
      updatedLine: HandoverLineItem | undefined,
      updatedSummary: HandoverFormSummary | undefined
    ) => {
      if (!updatedLine) return;
      setDetail((prev) =>
        applyRealtimePatchToDetail(prev, {
          eventId: 'local',
          kind: 'snapshot',
          batchId: prev.id,
          formNumber: prev.formNumber,
          actorId: 'self',
          actorName: currentEmployeeName,
          actorRole: 'custodian',
          summaryText: '',
          at: new Date().toISOString(),
          changedLineIds: [updatedLine.id],
          changedAssetTags: [updatedLine.assetTag],
          summary: updatedSummary,
          updatedLines: [updatedLine],
        })
      );
    },
    [currentEmployeeName]
  );

  const getDraft = (line: HandoverLineItem): DraftLineEdit =>
    drafts[line.id] ?? initDraftFromLine(line);

  const updateDraft = (line: HandoverLineItem, patch: Partial<DraftLineEdit>) => {
    setDrafts((prev) => {
      const cur = prev[line.id] ?? initDraftFromLine(line);
      const next = { ...cur, ...patch };
      if (patch.existenceFact === 'missing') {
        next.physicalQuantity = 0;
      } else if (
        (patch.existenceFact === 'exists' ||
          patch.existenceFact === 'exists_damaged') &&
        cur.existenceFact === 'missing' &&
        next.physicalQuantity === 0
      ) {
        next.physicalQuantity = line.state.bookQuantity;
      }
      return { ...prev, [line.id]: next };
    });
  };

  // 保管人直接按「確認」（在原位置無問題、或由未尋獲直接修正回原位置確認無誤）
  const handleCustodianQuickConfirm = (line: HandoverLineItem) => {
    setFeedback(null);
    const wasMissing = line.state.existenceFact === 'missing';
    startTransition(async () => {
      const res = await updateAndConfirmHandoverLinesAction({
        batchId: detail.id,
        lineIds: [line.id],
        party: 'custodian',
        confirm: true,
        locationAction: 'agree_current',
        confirmedLocation: line.state.originalLocation,
        changeType: 'none',
        confirmedStatus: line.state.originalStatus,
        existenceFact: 'exists',
        physicalQuantity: line.state.bookQuantity,
        custodianNote: '',
      });
      if (!res.ok) {
        setFeedback({ ok: false, text: res.error });
        return;
      }
      if (res.detail) {
        setDetail(res.detail);
      }
      setCustodianEditingIds((prev) => {
        const next = new Set(prev);
        next.delete(line.id);
        return next;
      });
      setFeedback({
        ok: true,
        text: wasMissing
          ? `【${line.assetTag} ${line.state.assetName}】已由「未尋獲」即時修正為「物品存在（原位置實盤正常）」，並已同步至盤點人畫面！`
          : `【${line.assetTag} ${line.state.assetName}】已由保管人（${currentEmployeeName}）確認無誤！`,
      });
    });
  };

  // 保管人按「修改／不在原地佐證」後送出（含不在原地＋新位置／佐證照片、損壞、未尋獲、或由不存在修正回存在）
  const handleCustodianSubmitModification = (line: HandoverLineItem) => {
    const d = getDraft(line);
    setFeedback(null);
    const wasMissing = line.state.existenceFact === 'missing';
    startTransition(async () => {
      const res = await updateAndConfirmHandoverLinesAction({
        batchId: detail.id,
        lineIds: [line.id],
        party: 'custodian',
        confirm: true,
        locationAction: 'change_needed',
        confirmedLocation:
          d.confirmedLocation.trim() || line.state.originalLocation,
        changeType:
          d.existenceFact === 'exists_damaged'
            ? 'scrap_or_idle'
            : 'location_change',
        confirmedStatus: line.state.originalStatus,
        existenceFact: d.existenceFact,
        physicalQuantity: d.physicalQuantity,
        custodianNote: d.custodianNote.trim(),
      });
      if (!res.ok) {
        setFeedback({ ok: false, text: res.error });
        return;
      }
      if (res.detail) {
        setDetail(res.detail);
      }
      setCustodianEditingIds((prev) => {
        const next = new Set(prev);
        next.delete(line.id);
        return next;
      });
      setFeedback({
        ok: true,
        text:
          wasMissing && d.existenceFact !== 'missing'
            ? `【${line.assetTag} ${line.state.assetName}】已即時修正不存在狀態並回報實際位置，盤點人清單已同步更新！`
            : `【${line.assetTag} ${line.state.assetName}】已由保管人（${currentEmployeeName}）提交最新狀態與位置說明，盤點人清單已即時同步！`,
      });
    });
  };

  // 清點人直接按「確認」
  const handleInspectorQuickConfirm = (line: HandoverLineItem) => {
    setFeedback(null);
    startTransition(async () => {
      const res = await updateAndConfirmHandoverLinesAction({
        batchId: detail.id,
        lineIds: [line.id],
        party: 'inspector',
        confirm: true,
        inspectorNote: '',
      });
      if (!res.ok) {
        setFeedback({ ok: false, text: res.error });
        return;
      }
      if (res.detail) {
        setDetail(res.detail);
      }
      setInspectorAbnormalIds((prev) => {
        const next = new Set(prev);
        next.delete(line.id);
        return next;
      });
      setFeedback({
        ok: true,
        text: `【${line.assetTag} ${line.state.assetName}】已由清點人（${currentEmployeeName}）確認完成！`,
      });
    });
  };

  // 清點人按「異常」後填寫說明並送出
  const handleInspectorSubmitAbnormal = (line: HandoverLineItem) => {
    const d = getDraft(line);
    if (!d.inspectorNote.trim()) {
      setFeedback({
        ok: false,
        text: `請填寫【${line.assetTag} ${line.state.assetName}】的異常說明文字後再送出。`,
      });
      return;
    }
    setFeedback(null);
    startTransition(async () => {
      const res = await updateAndConfirmHandoverLinesAction({
        batchId: detail.id,
        lineIds: [line.id],
        party: 'inspector',
        confirm: true,
        inspectorNote: d.inspectorNote.trim(),
      });
      if (!res.ok) {
        setFeedback({ ok: false, text: res.error });
        return;
      }
      if (res.detail) {
        setDetail(res.detail);
      }
      setInspectorAbnormalIds((prev) => {
        const next = new Set(prev);
        next.delete(line.id);
        return next;
      });
      setFeedback({
        ok: true,
        text: `【${line.assetTag} ${line.state.assetName}】已由清點人（${currentEmployeeName}）記錄異常說明並完成點交確認！`,
      });
    });
  };

  const handleBatchConfirm = (party: 'custodian' | 'inspector') => {
    const targetIds =
      selectedLineIds.size > 0
        ? [...selectedLineIds]
        : detail.lines
            .filter((l) =>
              party === 'custodian'
                ? !l.state.custodianConfirmed
                : !l.state.inspectorConfirmed
            )
            .map((l) => l.id);

    if (targetIds.length === 0) {
      setFeedback({
        ok: false,
        text: '所有財產明細皆已完成該角色的確認，或請先勾選要批次確認的項目。',
      });
      return;
    }

    setFeedback(null);
    startTransition(async () => {
      let latestDetail: HandoverFormDetail | null = null;
      for (const lineId of targetIds) {
        const line = (latestDetail ?? detail).lines.find((l) => l.id === lineId);
        if (!line) continue;
        const res = await updateAndConfirmHandoverLinesAction(
          party === 'custodian'
            ? {
                batchId: detail.id,
                lineIds: [line.id],
                party: 'custodian',
                confirm: true,
                locationAction: 'agree_current',
                confirmedLocation: line.state.originalLocation,
                changeType: 'none',
                confirmedStatus: line.state.originalStatus,
                existenceFact: 'exists',
                physicalQuantity: line.state.bookQuantity,
                custodianNote: line.state.custodianNote,
              }
            : {
                batchId: detail.id,
                lineIds: [line.id],
                party: 'inspector',
                confirm: true,
                inspectorNote: line.state.inspectorNote,
              }
        );
        if (!res.ok) {
          if (latestDetail) setDetail(latestDetail);
          setFeedback({ ok: false, text: res.error });
          return;
        }
        if (res.detail) latestDetail = res.detail;
      }
      if (latestDetail) setDetail(latestDetail);
      const partyLabel = party === 'custodian' ? '保管人' : '清點人';
      setFeedback({
        ok: true,
        text: `已由${partyLabel}（${currentEmployeeName}）批次確認 ${targetIds.length} 條財產明細！`,
      });
      setSelectedLineIds(new Set());
    });
  };

  const handleCompleteForm = () => {
    setFeedback(null);
    startTransition(async () => {
      const res = await completeInventoryHandoverFormAction(detail.id);
      if (!res.ok) {
        setFeedback({ ok: false, text: res.error });
        return;
      }
      if ('detail' in res && res.detail) {
        setDetail(res.detail);
      }
      setFeedback({
        ok: true,
        text: `清點單 ${res.formNumber} 已因雙方每一條皆確認完成而正式結束結案，並已同步更新 ${res.updatedAssetCount} 筆財產保管清冊紀錄。`,
      });
    });
  };

  const handleVoidForm = async () => {
    const reason = await promptDialog({
      title: `作廢財產清點單 ${detail.formNumber}？`,
      message: `作廢後本單（保管人：${detail.custodianName}）將停用鎖定且不再寫回財產保管清冊。`,
      label: '作廢原因（必填）',
      maxLength: 200,
      required: true,
      confirmLabel: '確認作廢',
      tone: 'danger',
    });
    if (!reason) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await voidInventoryHandoverFormAction(detail.id, reason);
      if (!res.ok) {
        setFeedback({ ok: false, text: res.error });
        return;
      }
      if ('detail' in res && res.detail) {
        setDetail(res.detail);
      }
      setFeedback({ ok: true, text: `已作廢財產清點單 ${res.formNumber}。` });
    });
  };

  const handleConfirmReassign = () => {
    if (!reassignTargetId) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await reassignInventoryHandoverCustodianAction(
        detail.id,
        reassignTargetId
      );
      if (!res.ok) {
        setFeedback({ ok: false, text: res.error });
        return;
      }
      if ('detail' in res && res.detail) {
        setDetail(res.detail);
      }
      setShowReassign(false);
      setReassignTargetId('');
      setFeedback({
        ok: true,
        text: `已將清點單 ${res.formNumber} 改派給新保管人。`,
      });
    });
  };

  const toggleSelectLine = (id: string) => {
    setSelectedLineIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openCustodianEditorForLine = (line: HandoverLineItem) => {
    setDrafts((prev) => ({
      ...prev,
      [line.id]: prev[line.id] ?? initDraftFromLine(line),
    }));
    setCustodianEditingIds((prev) => {
      const next = new Set(prev);
      if (next.has(line.id)) next.delete(line.id);
      else next.add(line.id);
      return next;
    });
  };

  const jumpToLine = (lineId: string) => {
    if (typeof document === 'undefined') return;
    const el = document.getElementById(`inventory-line-${lineId}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const unconfirmedLines = detail.lines.filter(
    (l) => !l.state.custodianConfirmed || !l.state.inspectorConfirmed
  );

  return (
    <div className="space-y-6">
      {/* 1. 表單主資訊與進度總覽 */}
      <section className="card space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="mono-case rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-td-blue-dark">
                {detail.formNumber}
              </span>
              {detail.voided ? (
                <span className="badge-withdrawn">
                  已作廢{detail.voidReason ? `（${detail.voidReason}）` : ''}
                </span>
              ) : isLocked ? (
                <span className="badge-approved">已雙向確認結案</span>
              ) : detail.allLinesConfirmedByBoth ? (
                <span className="badge-pending">雙方確認完畢 · 可辦理結案</span>
              ) : (
                <span className="badge-returned">點交確認中</span>
              )}

              {/* 零輪詢 SSE 即時同步連線狀態燈號 */}
              <span
                title="採用伺服器事件推播（SSE），被盤點人上傳照片或修正狀態時將即時局部更新至本畫面，不重新整理頁面、不影響您輸入中的內容"
                className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-semibold ${
                  connState === 'live'
                    ? 'border-emerald-200 bg-emerald-50/80 text-emerald-800'
                    : 'border-amber-200 bg-amber-50/80 text-amber-800'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    connState === 'live'
                      ? 'bg-emerald-500 animate-pulse'
                      : 'bg-amber-500'
                  }`}
                />
                {connState === 'live'
                  ? '即時同步連線中'
                  : connState === 'reconnecting'
                    ? '即時通道重連中…'
                    : '建立即時同步…'}
              </span>

              {detail.photoCount > 0 && (
                <span className="rounded border border-td-blue/25 bg-td-blue-light px-2 py-0.5 font-mono text-[11px] font-semibold text-td-blue">
                  佐證照片 {detail.photoCount} 張
                </span>
              )}

              {!isLocked && detail.canActAsInspector && (
                <>
                  {activeEmployees.length > 0 && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => setShowReassign((v) => !v)}
                      className="btn-secondary !min-h-7 !px-2.5 !py-1 text-xs"
                    >
                      改派保管人
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => void handleVoidForm()}
                    className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                  >
                    作廢清點單
                  </button>
                </>
              )}
            </div>
            <h2 className="text-lg font-bold text-slate-900">{detail.label}</h2>
            {showReassign && !isLocked && detail.canActAsInspector && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 p-2.5 text-xs">
                <label
                  htmlFor="detail-reassign-select"
                  className="font-semibold text-slate-800"
                >
                  改派新保管人：
                </label>
                <select
                  id="detail-reassign-select"
                  value={reassignTargetId}
                  onChange={(e) => setReassignTargetId(e.target.value)}
                  className="base-select rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
                >
                  <option value="">請選擇在職保管人…</option>
                  {activeEmployees
                    .filter((e) => e.id !== detail.custodianEmployeeId)
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.employeeCode} {e.name}（{e.departmentName}）
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  disabled={pending || !reassignTargetId}
                  onClick={handleConfirmReassign}
                  className="btn-primary !min-h-7 !px-3 !py-1 text-xs disabled:opacity-50"
                >
                  確認改派
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setShowReassign(false);
                    setReassignTargetId('');
                  }}
                  className="btn-secondary !min-h-7 !px-2.5 !py-1 text-xs"
                >
                  取消
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2">
              <div className="text-[11px] text-emerald-800">保管人已確認</div>
              <div className="font-mono text-base font-extrabold tabular-nums text-emerald-900">
                {detail.custodianConfirmedLines} / {detail.totalLines}
              </div>
            </div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-2">
              <div className="text-[11px] text-indigo-800">清點人已確認</div>
              <div className="font-mono text-base font-extrabold tabular-nums text-indigo-900">
                {detail.inspectorConfirmedLines} / {detail.totalLines}
              </div>
            </div>
            <div className="rounded-xl border border-slate-300 bg-slate-100 px-3 py-2">
              <div className="text-[11px] text-slate-700">雙方皆已確認</div>
              <div className="font-mono text-base font-extrabold tabular-nums text-slate-900">
                {detail.bothConfirmedLines} / {detail.totalLines}
              </div>
            </div>
          </div>
        </div>

        <dl className="grid gap-3 rounded-xl border border-slate-200 bg-white p-3.5 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-slate-500">保管人（財產擁有者）：</dt>
            <dd className="mt-0.5 font-bold text-slate-900">
              {detail.custodianName}{' '}
              <span className="font-mono text-slate-500">
                ({detail.custodianEmployeeCode})
              </span>
              {detail.custodianDepartmentName
                ? ` · ${detail.custodianDepartmentName}`
                : ''}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">清點人：</dt>
            <dd className="mt-0.5 font-bold text-slate-900">
              {detail.inspectorName}{' '}
              <span className="font-mono text-slate-500">
                ({detail.inspectorEmployeeCode})
              </span>
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">指定清點／點交時間：</dt>
            <dd className="mt-0.5 font-bold text-indigo-700">
              {detail.scheduledAt
                ? detail.scheduledAt.replace('T', ' ')
                : '未指定'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">點交地點：</dt>
            <dd className="mt-0.5 font-semibold text-slate-800">
              {detail.meetingLocation || '原保管現場'}
            </dd>
          </div>
          {detail.instructions && (
            <div className="border-t border-slate-100 pt-2 text-slate-700 sm:col-span-2 lg:col-span-4">
              <span className="font-semibold text-slate-800">清點說明：</span>
              {detail.instructions}
            </div>
          )}
        </dl>

        {/* 即時推播動態提示條（不自動搶走捲軸，提供一鍵平滑定位至剛更新的項次） */}
        {liveActivity && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-300 bg-sky-50/90 px-3.5 py-2.5 text-xs text-sky-950">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-td-blue px-2 py-0.5 text-[11px] font-bold text-white">
                即時更新
              </span>
              <span className="font-semibold">{liveActivity.summaryText}</span>
              <span className="font-mono text-[11px] text-sky-700">
                ({liveActivity.atText})
              </span>
            </div>
            <div className="flex items-center gap-2">
              {liveActivity.firstLineId && (
                <button
                  type="button"
                  onClick={() => jumpToLine(liveActivity.firstLineId!)}
                  className="rounded-md border border-sky-400 bg-white px-2.5 py-1 text-xs font-bold text-td-blue transition hover:bg-td-blue-light"
                >
                  定位至該項次 ↓
                </button>
              )}
              <button
                type="button"
                onClick={() => setLiveActivity(null)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                關閉
              </button>
            </div>
          </div>
        )}

        {/* 批次快速操作與結案門檻控制列 */}
        {!isLocked && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {activeRole === 'custodian' && detail.canActAsCustodian && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => handleBatchConfirm('custodian')}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                >
                  保管人一鍵確認
                  {selectedLineIds.size > 0
                    ? `已勾選 (${selectedLineIds.size})`
                    : '全部未確認項目'}
                </button>
              )}

              {activeRole === 'inspector' && detail.canActAsInspector && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => handleBatchConfirm('inspector')}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
                >
                  清點人一鍵確認
                  {selectedLineIds.size > 0
                    ? `已勾選 (${selectedLineIds.size})`
                    : '全部未確認項目'}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={pending || !detail.allLinesConfirmedByBoth}
                onClick={handleCompleteForm}
                className={`rounded-xl px-4 py-2 text-xs font-extrabold shadow transition ${
                  detail.allLinesConfirmedByBoth
                    ? 'bg-emerald-700 text-white ring-2 ring-emerald-300 hover:bg-emerald-800'
                    : 'cursor-not-allowed bg-slate-200 text-slate-500'
                }`}
              >
                {detail.allLinesConfirmedByBoth
                  ? '雙方每一條皆已確認 — 正式結束此清點單（結案）'
                  : `尚有 ${unconfirmedLines.length} 條未完成雙方確認`}
              </button>
            </div>
          </div>
        )}

        {isLocked && (
          <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-950">
            此張財產清點單已於 <strong>{fmtDateTime(detail.lockedAt)}</strong>{' '}
            完成雙方每一條明細確認並正式結束結案。
          </div>
        )}

        {feedback && (
          <div
            className={`rounded-xl border px-4 py-2.5 text-xs font-semibold ${
              feedback.ok
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                : 'border-rose-300 bg-rose-50 text-rose-800'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </section>

      {/* 2. 物品清單：依身分顯示操作按鈕，且每一項次即時呈現佐證照片與修正狀態 */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">
            財產清點明細（共 {detail.totalLines} 條）
          </h3>
          {!isLocked && (
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() =>
                  setSelectedLineIds(new Set(detail.lines.map((l) => l.id)))
                }
                className="rounded border border-slate-200 bg-white px-2.5 py-1 text-slate-700 hover:bg-slate-50"
              >
                全選明細
              </button>
              <button
                type="button"
                onClick={() => setSelectedLineIds(new Set())}
                className="rounded border border-slate-200 bg-white px-2.5 py-1 text-slate-600 hover:bg-slate-50"
              >
                取消勾選
              </button>
            </div>
          )}
        </div>

        <div className="space-y-3">
          {detail.lines.map((line) => {
            const d = getDraft(line);
            const bothDone =
              line.state.custodianConfirmed && line.state.inspectorConfirmed;
            const isChecked = selectedLineIds.has(line.id);
            const isCustodianEditing = custodianEditingIds.has(line.id);
            const isInspectorAbnormal = inspectorAbnormalIds.has(line.id);
            const highlight = lineHighlights[line.id];
            const updatedAfterInspector = hasCustodianUpdateAfterInspector(line);

            const isNotAtOriginalSpot =
              line.state.locationAction === 'change_needed' &&
              line.state.existenceFact === 'exists';

            const custodianModified =
              line.state.locationAction === 'change_needed' ||
              line.state.existenceFact !== 'exists' ||
              Boolean(line.state.custodianNote) ||
              line.evidencePhotos.length > 0;

            const inspectorMarkedAbnormal = Boolean(line.state.inspectorNote);
            const hasDifferentConfirmedLocation =
              Boolean(line.state.confirmedLocation) &&
              line.state.confirmedLocation !== line.state.originalLocation;

            return (
              <div
                id={`inventory-line-${line.id}`}
                key={line.id}
                className={`card space-y-3 border-2 transition-all duration-300 ${
                  highlight
                    ? 'border-td-blue bg-sky-50/40 ring-2 ring-td-blue/25'
                    : bothDone
                      ? 'border-emerald-300 bg-emerald-50/15'
                      : line.state.custodianConfirmed ||
                          line.state.inspectorConfirmed
                        ? 'border-indigo-200 bg-white'
                        : 'border-slate-200 bg-white'
                }`}
              >
                {/* 單列主資訊 + 右側身分操作按鈕 */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    {!isLocked && (
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleSelectLine(line.id)}
                        className="mt-1 h-4 w-4"
                      />
                    )}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-xs font-bold text-white">
                          第 {line.lineNo} 條
                        </span>
                        <span className="mono-case text-sm font-extrabold text-indigo-950">
                          {line.assetTag}
                        </span>
                        <span className="text-sm font-bold text-slate-900">
                          {line.state.assetName}
                        </span>
                        {line.state.itemKind && (
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                            種類：{line.state.itemKind}
                          </span>
                        )}
                        <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-slate-700">
                          帳載數量：{line.state.bookQuantity}{' '}
                          {line.state.unit || '台'}
                        </span>
                        <span className="rounded bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-900">
                          原登記位置：{line.state.originalLocation}
                        </span>
                        {hasDifferentConfirmedLocation && (
                          <span className="rounded border border-td-blue/30 bg-td-blue-light px-2 py-0.5 text-[11px] font-bold text-td-blue">
                            實際所在位置：{line.state.confirmedLocation}
                          </span>
                        )}
                        {highlight && (
                          <span
                            className={`rounded px-2 py-0.5 text-[11px] font-bold text-white ${
                              highlight.tone === 'corrected'
                                ? 'bg-emerald-600'
                                : 'bg-td-blue'
                            }`}
                          >
                            {highlight.label}
                          </span>
                        )}
                      </div>

                      {line.state.description && (
                        <p className="text-xs text-slate-500">
                          規格／財產描述：{line.state.description}
                        </p>
                      )}

                      {/* 雙階確認狀態與不在原地／不存在即時修正標籤 */}
                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
                        {line.state.custodianConfirmed ? (
                          line.state.existenceFact === 'missing' ? (
                            <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-2.5 py-0.5 font-semibold text-rose-900">
                              保管人回報：{EXISTENCE_FACT_LABELS.missing}（實盤 0{' '}
                              {line.state.unit || '台'}）
                            </span>
                          ) : line.state.existenceFact === 'exists_damaged' ? (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-900">
                              保管人回報：{EXISTENCE_FACT_LABELS.exists_damaged}（實盤{' '}
                              {line.physicalQuantity} {line.state.unit || '台'}）
                            </span>
                          ) : isNotAtOriginalSpot ? (
                            <span className="inline-flex items-center gap-1 rounded bg-td-blue-light px-2.5 py-0.5 font-semibold text-td-blue">
                              物品存在・不在原地（實盤 {line.physicalQuantity}{' '}
                              {line.state.unit || '台'}
                              {hasDifferentConfirmedLocation
                                ? ` · 位置：${line.state.confirmedLocation}`
                                : ''}
                              ）
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2.5 py-0.5 font-semibold text-emerald-800">
                              保管人已確認（在原地・實盤正常）
                            </span>
                          )
                        ) : (
                          <span className="badge-withdrawn">待保管人確認</span>
                        )}

                        {line.state.inspectorConfirmed ? (
                          <span
                            className={`inline-flex items-center gap-1 rounded px-2.5 py-0.5 font-semibold ${
                              inspectorMarkedAbnormal
                                ? 'bg-rose-100 text-rose-900'
                                : 'bg-indigo-100 text-indigo-800'
                            }`}
                          >
                            {inspectorMarkedAbnormal
                              ? '清點人標記異常'
                              : '清點人已確認'}
                          </span>
                        ) : (
                          <span className="badge-withdrawn">待清點人確認</span>
                        )}

                        {updatedAfterInspector && (
                          <span className="rounded border border-amber-400 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                            保管人於複核後有新更新／新佐證（請清點人確認）
                          </span>
                        )}
                      </div>

                      {/* 保管人填寫的位置與說明 */}
                      {(line.state.custodianNote || hasDifferentConfirmedLocation) && (
                        <div className="mt-1 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-1.5 text-xs text-amber-950">
                          <span className="font-bold">
                            保管人（{detail.custodianName}）點交說明：
                          </span>
                          <span>
                            {line.state.custodianNote || '位置異動回報'}
                          </span>
                          {hasDifferentConfirmedLocation && (
                            <span className="ml-2 font-semibold text-td-blue">
                              （實際所在位置：{line.state.confirmedLocation}）
                            </span>
                          )}
                        </div>
                      )}

                      {/* 清點人填寫的異常說明：只有清點人看得到 */}
                      {activeRole === 'inspector' &&
                        line.state.inspectorNote && (
                          <div className="mt-1 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-1.5 text-xs text-rose-950">
                            <span className="font-bold">
                              清點人（{detail.inspectorName}）異常說明：
                            </span>
                            <span>{line.state.inspectorNote}</span>
                          </div>
                        )}

                      {/* 該項次之現場位置佐證照片：盤點人於清單該項次中直接即時可見（未展開編輯時亦直接顯示） */}
                      {line.evidencePhotos.length > 0 && !isCustodianEditing && (
                        <div className="pt-1">
                          <InventoryEvidencePhotos
                            batchId={detail.id}
                            lineId={line.id}
                            assetTag={line.assetTag}
                            assetName={line.state.assetName}
                            reportedLocation={
                              hasDifferentConfirmedLocation
                                ? line.state.confirmedLocation
                                : line.state.originalLocation
                            }
                            custodianNote={line.state.custodianNote}
                            photos={line.evidencePhotos}
                            canUpload={
                              !isLocked &&
                              activeRole === 'custodian' &&
                              detail.canActAsCustodian
                            }
                            disabled={pending || isLocked}
                            onLinePatched={handleLocalLinePhotoPatched}
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 右側操作按鈕區 */}
                  {!isLocked && (
                    <div className="flex flex-wrap items-center gap-2">
                      {activeRole === 'custodian' && detail.canActAsCustodian && (
                        <>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => handleCustodianQuickConfirm(line)}
                            className={`rounded-lg px-3.5 py-1.5 text-xs font-bold shadow-xs transition disabled:opacity-50 ${
                              line.state.custodianConfirmed && !custodianModified
                                ? 'border border-emerald-600 bg-emerald-50 text-emerald-800'
                                : 'bg-emerald-600 text-white hover:bg-emerald-700'
                            }`}
                          >
                            {line.state.existenceFact === 'missing'
                              ? '修正為在原地存在'
                              : '確認'}
                          </button>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => openCustodianEditorForLine(line)}
                            className={`rounded-lg px-3.5 py-1.5 text-xs font-bold shadow-xs transition disabled:opacity-50 ${
                              isCustodianEditing || custodianModified
                                ? 'bg-amber-600 text-white hover:bg-amber-700'
                                : 'border border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100'
                            }`}
                          >
                            {line.evidencePhotos.length > 0
                              ? `修改／照片 (${line.evidencePhotos.length})`
                              : '修改／不在原地佐證'}
                          </button>
                        </>
                      )}

                      {activeRole === 'inspector' && detail.canActAsInspector && (
                        <>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => handleInspectorQuickConfirm(line)}
                            className={`rounded-lg px-4 py-1.5 text-xs font-bold shadow-xs transition disabled:opacity-50 ${
                              line.state.inspectorConfirmed &&
                              !inspectorMarkedAbnormal &&
                              !updatedAfterInspector
                                ? 'border border-emerald-600 bg-emerald-50 text-emerald-800'
                                : 'bg-emerald-600 text-white hover:bg-emerald-700'
                            }`}
                          >
                            {updatedAfterInspector ? '重新確認' : '確認'}
                          </button>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              setInspectorAbnormalIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(line.id)) next.delete(line.id);
                                else next.add(line.id);
                                return next;
                              })
                            }
                            className={`rounded-lg px-4 py-1.5 text-xs font-bold shadow-xs transition disabled:opacity-50 ${
                              isInspectorAbnormal || inspectorMarkedAbnormal
                                ? 'bg-rose-600 text-white hover:bg-rose-700'
                                : 'border border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100'
                            }`}
                          >
                            異常
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* 保管人按下「修改／不在原地佐證」後展開：① 確認存在事實（含不在原地實盤存在／修正不存在） ＋ ② 實際所在位置、說明與佐證照片上傳 */}
                {!isLocked &&
                  activeRole === 'custodian' &&
                  detail.canActAsCustodian &&
                  isCustodianEditing && (
                    <div className="grid gap-4 border-t border-slate-100 pt-3 lg:grid-cols-12">
                      {/* ① 確認此物品之存在事實（完整支援不在原地存在、損壞、未尋獲，以及將未尋獲即時修正回存在） */}
                      <div className="space-y-2.5 rounded-xl border border-amber-200 bg-amber-50/40 p-3.5 lg:col-span-5">
                        <div className="text-xs font-bold text-slate-900">
                          ① 確認此物品之存在事實
                        </div>
                        <div className="space-y-1.5">
                          {CUSTODIAN_MODIFY_EXISTENCE_FACTS.map((fact) => (
                            <label
                              key={fact}
                              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs transition ${
                                d.existenceFact === fact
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
                                name={`exist-${line.id}`}
                                checked={d.existenceFact === fact}
                                onChange={() =>
                                  updateDraft(line, { existenceFact: fact })
                                }
                              />
                              <span>{CUSTODIAN_MODIFY_FACT_LABELS[fact]}</span>
                            </label>
                          ))}
                        </div>
                        <label className="block pt-1 text-xs font-semibold text-slate-700">
                          實盤數量（帳載 {line.state.bookQuantity}{' '}
                          {line.state.unit || '台'}）
                          <input
                            type="number"
                            min={0}
                            value={d.physicalQuantity}
                            onChange={(e) =>
                              updateDraft(line, {
                                physicalQuantity: Number(e.target.value) || 0,
                              })
                            }
                            className="field mt-1 w-full bg-white py-1 font-mono text-xs tabular-nums"
                          />
                        </label>
                      </div>

                      {/* ② 實際所在位置、點交說明與現場佐證照片上傳 */}
                      <div className="flex flex-col justify-between space-y-3 rounded-xl border border-amber-200 bg-amber-50/40 p-3.5 lg:col-span-7">
                        <div className="space-y-3">
                          <div className="text-xs font-bold text-slate-900">
                            ② 實際所在位置、點交說明與照片佐證
                          </div>
                          <label className="block text-[11px] font-semibold text-slate-700">
                            目前實際所在位置（若東西不在原登記位置，請填寫實際擺放處）
                            <input
                              type="text"
                              value={d.confirmedLocation}
                              onChange={(e) =>
                                updateDraft(line, {
                                  confirmedLocation: e.target.value,
                                })
                              }
                              placeholder={`原登記位置：${line.state.originalLocation}`}
                              className="field mt-1 w-full bg-white py-1.5 text-base md:text-xs"
                            />
                          </label>
                          <label className="block text-[11px] font-semibold text-emerald-950">
                            保管人（{detail.custodianName}）補充說明：
                            <input
                              type="text"
                              value={d.custodianNote}
                              onChange={(e) =>
                                updateDraft(line, {
                                  custodianNote: e.target.value,
                                })
                              }
                              placeholder="例如：借放 3F 實驗室測試中、出差隨身攜帶、已尋獲並拍照佐證…"
                              className="field mt-1 w-full bg-white py-1.5 text-base md:text-xs"
                            />
                          </label>

                          <div className="rounded-lg border border-slate-200 bg-white p-3">
                            <InventoryEvidencePhotos
                              batchId={detail.id}
                              lineId={line.id}
                              assetTag={line.assetTag}
                              assetName={line.state.assetName}
                              reportedLocation={d.confirmedLocation}
                              custodianNote={d.custodianNote}
                              photos={line.evidencePhotos}
                              canUpload
                              disabled={pending}
                              onLinePatched={handleLocalLinePhotoPatched}
                            />
                          </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-1">
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              setCustodianEditingIds((prev) => {
                                const next = new Set(prev);
                                next.delete(line.id);
                                return next;
                              })
                            }
                            className="btn-secondary text-xs"
                          >
                            收合面板
                          </button>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              handleCustodianSubmitModification(line)
                            }
                            className="rounded-lg bg-amber-600 px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-amber-700 disabled:opacity-50"
                          >
                            儲存修改並同步至盤點人
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                {/* 清點人按下「異常」後展開：清點人填寫異常說明文字 */}
                {!isLocked &&
                  activeRole === 'inspector' &&
                  detail.canActAsInspector &&
                  isInspectorAbnormal && (
                    <div className="space-y-3 border-t border-slate-100 pt-3">
                      <div className="space-y-2.5 rounded-xl border border-rose-200 bg-rose-50/50 p-3.5">
                        {line.state.custodianNote && (
                          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
                            <span className="font-bold text-slate-800">
                              保管人（{detail.custodianName}）填寫之說明（唯讀）：
                            </span>
                            <span>{line.state.custodianNote}</span>
                          </div>
                        )}
                        <label className="block text-xs font-bold text-rose-950">
                          清點人（{detail.inspectorName}）異常說明（保管人不會看到此說明）：
                          <input
                            type="text"
                            value={d.inspectorNote}
                            onChange={(e) =>
                              updateDraft(line, {
                                inspectorNote: e.target.value,
                              })
                            }
                            placeholder="請輸入清點異常說明文字（例如：現場未見實物、標籤脫落、位置與申報不符…）"
                            className="field mt-1.5 w-full bg-white py-1.5 text-base md:text-xs"
                          />
                        </label>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              setInspectorAbnormalIds((prev) => {
                                const next = new Set(prev);
                                next.delete(line.id);
                                return next;
                              })
                            }
                            className="btn-secondary text-xs"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => handleInspectorSubmitAbnormal(line)}
                            className="rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-rose-700 disabled:opacity-50"
                          >
                            送出異常說明
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. 底部結案把關區 */}
      {!isLocked && (
        <section className="card flex flex-wrap items-center justify-between gap-4 border-2 border-slate-300 bg-slate-50">
          <div className="space-y-1 text-xs">
            <div className="font-bold text-slate-900">
              清點單結案條件：雙方每一條都確認後，這張單才可以結束
            </div>
            {detail.allLinesConfirmedByBoth ? (
              <p className="font-semibold text-emerald-700">
                本單全部 {detail.totalLines} 條財產皆已由「保管人（
                {detail.custodianName}）」與「清點人（{detail.inspectorName}
                ）」雙方處理完畢，現在可以正式結束本單！
              </p>
            ) : (
              <p className="text-amber-800">
                目前尚有 <strong>{unconfirmedLines.length}</strong>{' '}
                條財產未完成雙方確認（
                {unconfirmedLines
                  .slice(0, 5)
                  .map((l) => l.assetTag)
                  .join('、')}
                {unconfirmedLines.length > 5 ? '…' : ''}
                ），請雙方於上方逐條確認完成後再按結束。
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={pending || !detail.allLinesConfirmedByBoth}
            onClick={handleCompleteForm}
            className={`rounded-xl px-5 py-2.5 text-xs font-extrabold shadow transition ${
              detail.allLinesConfirmedByBoth
                ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                : 'cursor-not-allowed bg-slate-200 text-slate-500'
            }`}
          >
            {detail.allLinesConfirmedByBoth
              ? '正式結束此張財產清點單（結案並同步清冊）'
              : '需雙方每一條都確認後才可結束'}
          </button>
        </section>
      )}
    </div>
  );
}
