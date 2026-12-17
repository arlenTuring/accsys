'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { confirmDialog } from '@/app/components/dialog';
import { STATUS_BADGE, STATUS_LABELS } from '@/app/components/form-labels';
import { QuickPrintButton } from '@/app/components/print-button';
import { IconCheck, IconClose } from '@/app/components/ui-icons';
import { getApprovalDrawerDetailAction } from '@/app/applications/actions';
import type {
  MyApplicationCategoryKey,
  MyApplicationItem,
  PendingApprovalRichItem,
} from '@/lib/applications/my-applications';
import {
  quickApproveFormAction,
  quickReturnFormAction,
  quickWithdrawFormAction,
} from '@/lib/applications/quick-actions';
import type { EmailApprovalDocumentSummary } from '@/lib/email/submission-detail-html';
import { deleteFormDraftAction } from '@/lib/form-drafts/actions';
import { useI18n } from '@/lib/i18n/context';
import { sealAmountLabel } from '@/lib/seal-requests/constants';

type DrawerSelection =
  | { kind: 'pending'; item: PendingApprovalRichItem }
  | { kind: 'mine'; item: MyApplicationItem };

type SortState = {
  field: 'amount' | 'date';
  dir: 'asc' | 'desc';
} | null;

function SortHeaderButton({
  label,
  active,
  dir,
  align = 'left',
  onClick,
}: {
  label: string;
  active: boolean;
  dir?: 'asc' | 'desc';
  align?: 'left' | 'right';
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1 font-semibold transition hover:text-td-blue-dark ${
        align === 'right' ? 'ml-auto justify-end' : ''
      } ${active ? 'text-td-blue' : 'text-td-muted'}`}
    >
      <span>{label}</span>
      <span className="font-mono text-xs leading-none">
        {active ? (dir === 'desc' ? '↓' : '↑') : '↕'}
      </span>
    </button>
  );
}

/** Compact inline progress indicator for table cells (replaces multi-row step ball wall). */
function InlineStepSummary({
  progress,
  currentNodeLabel,
  pendingNames,
}: {
  progress: MyApplicationItem['progress'];
  currentNodeLabel?: string | null;
  pendingNames?: string[];
}) {
  const { tr } = useI18n();
  const steps = progress?.steps ?? [];
  if (steps.length === 0) {
    return <span className="text-xs text-td-muted">—</span>;
  }
  const total = progress?.total ?? steps.length;
  const done = progress?.done ?? 0;
  const currentStep = steps.find((s) => s.state === 'current');
  const returnedStep = steps.find((s) => s.state === 'returned');
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

  return (
    <div className="min-w-[9.5rem] space-y-1">
      <div className="flex items-center gap-2 text-xs">
        <span className="font-mono font-semibold tabular-nums text-td-blue-dark">
          {done}/{total}
        </span>
        <span className="truncate text-td-muted">
          {returnedStep
            ? `${returnedStep.name ? `${returnedStep.name} · ` : ''}${tr(returnedStep.label)}`
            : currentStep
              ? `${currentStep.name ? `${currentStep.name} · ` : ''}${tr(currentStep.label)}`
              : currentNodeLabel
                ? tr(currentNodeLabel)
                : pendingNames && pendingNames.length > 0
                  ? pendingNames.join('、')
                  : tr('已完成')}
        </span>
      </div>
      <div className="h-1.5 w-28 overflow-hidden rounded-full bg-td-line">
        <div
          className={`h-full rounded-full transition-all ${
            returnedStep
              ? 'bg-[#B45309]'
              : done >= total
                ? 'bg-[#047857]'
                : 'bg-td-blue'
          }`}
          style={{ width: `${returnedStep ? Math.max(pct, 25) : pct}%` }}
        />
      </div>
    </div>
  );
}

/** Vertical Approval Audit Stepper rendered cleanly inside the 520px Slide-Over Drawer. */
function DrawerVerticalStepper({
  progress,
}: {
  progress: MyApplicationItem['progress'];
}) {
  const { tr } = useI18n();
  const steps = progress?.steps ?? [];
  if (steps.length === 0) {
    return (
      <p className="rounded-md border border-td-line bg-td-subtle px-3.5 py-3 text-xs text-td-muted">
        {tr('尚無簽核關卡紀錄')}
      </p>
    );
  }

  return (
    <ol className="relative space-y-0">
      {steps.map((step, idx) => {
        const isLast = idx === steps.length - 1;
        const stateLabel =
          step.state === 'done'
            ? tr('已核准')
            : step.state === 'current'
              ? tr('目前關卡')
              : step.state === 'returned'
                ? tr('已退回')
                : tr('待簽核');

        return (
          <li key={step.key} className="relative flex gap-3 pb-4 last:pb-0">
            {!isLast && (
              <span
                className={`absolute left-[11px] top-6 h-[calc(100%-1rem)] w-px ${
                  step.state === 'done' ? 'bg-[#047857]/40' : 'bg-slate-200'
                }`}
                aria-hidden
              />
            )}
            <span
              className={`relative z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-mono font-semibold ${
                step.state === 'done'
                  ? 'bg-[#ECFDF5] text-[#047857] ring-1 ring-inset ring-[#A7F3D0]'
                  : step.state === 'current'
                    ? 'bg-td-blue text-white ring-4 ring-td-blue/15'
                    : step.state === 'returned'
                      ? 'bg-[#FFFBEB] text-[#B45309] ring-1 ring-inset ring-[#FDE68A]'
                      : 'bg-td-line text-td-muted ring-1 ring-inset ring-td-border'
              }`}
            >
              {step.state === 'done' ? (
                <IconCheck className="h-3.5 w-3.5" />
              ) : (
                idx + 1
              )}
            </span>

            <div className="min-w-0 flex-1 rounded-md border border-td-line bg-td-subtle px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-td-blue-dark">
                  {tr(step.label)}
                </span>
                <span
                  className={
                    step.state === 'done'
                      ? 'badge-approved'
                      : step.state === 'current'
                        ? 'badge-pending'
                        : step.state === 'returned'
                          ? 'badge-returned'
                          : 'badge-withdrawn'
                  }
                >
                  {stateLabel}
                </span>
              </div>
              {step.name && (
                <p className="mt-0.5 text-xs text-td-muted">
                  簽核人：<span className="font-medium text-td-blue-dark">{step.name}</span>
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function ApprovalMasterDetailHub({
  pendingApprovals,
  myItems,
  showApprovalsSection,
  showMyItemsSection,
  emptyToApproveLinkHref,
  totalMyCount,
}: {
  pendingApprovals: PendingApprovalRichItem[];
  myItems: MyApplicationItem[];
  showApprovalsSection: boolean;
  showMyItemsSection: boolean;
  emptyToApproveLinkHref?: string;
  totalMyCount: number;
}) {
  const router = useRouter();
  const { t, tr } = useI18n();
  const [selected, setSelected] = useState<DrawerSelection | null>(null);
  const [rowStatus, setRowStatus] = useState<
    Record<string, 'approving' | 'returning' | 'approved' | 'returned'>
  >({});
  const [checkedKeys, setCheckedKeys] = useState<string[]>([]);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [pendingSort, setPendingSort] = useState<SortState>(null);
  const [mySort, setMySort] = useState<SortState>(null);
  const [drawerReturnMode, setDrawerReturnMode] = useState(false);
  const [drawerReturnReason, setDrawerReturnReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyDraftId, setBusyDraftId] = useState<string | null>(null);
  const [withdrawingKey, setWithdrawingKey] = useState<string | null>(null);
  const [detailCache, setDetailCache] = useState<
    Record<string, EmailApprovalDocumentSummary | null>
  >({});
  const [loadingDetailKey, setLoadingDetailKey] = useState<string | null>(null);

  function itemKey(formType: string, id: string) {
    return `${formType}:${id}`;
  }

  function cycleSort(
    current: SortState,
    field: 'amount' | 'date',
    setter: (next: SortState) => void
  ) {
    if (!current || current.field !== field) {
      setter({ field, dir: 'desc' });
    } else if (current.dir === 'desc') {
      setter({ field, dir: 'asc' });
    } else {
      setter(null);
    }
  }

  const sortedPending = useMemo(() => {
    if (!pendingSort) return pendingApprovals;
    const copy = [...pendingApprovals];
    copy.sort((a, b) => {
      const av = a.totalAmount ?? -1;
      const bv = b.totalAmount ?? -1;
      return pendingSort.dir === 'desc' ? bv - av : av - bv;
    });
    return copy;
  }, [pendingApprovals, pendingSort]);

  const sortedMine = useMemo(() => {
    if (!mySort) return myItems;
    const copy = [...myItems];
    copy.sort((a, b) => {
      if (mySort.field === 'amount') {
        const av = a.totalAmount ?? -1;
        const bv = b.totalAmount ?? -1;
        return mySort.dir === 'desc' ? bv - av : av - bv;
      }
      const ad = a.dateLabel || '';
      const bd = b.dateLabel || '';
      return mySort.dir === 'desc' ? bd.localeCompare(ad) : ad.localeCompare(bd);
    });
    return copy;
  }, [myItems, mySort]);

  // Clean up stale checkedKeys if pendingApprovals changes
  const [prevSyncSource, setPrevSyncSource] = useState({ pendingApprovals, rowStatus });
  if (prevSyncSource.pendingApprovals !== pendingApprovals || prevSyncSource.rowStatus !== rowStatus) {
    setPrevSyncSource({ pendingApprovals, rowStatus });
    const valid = new Set(
      pendingApprovals
        .filter((p) => !rowStatus[itemKey(p.formType, p.id)])
        .map((p) => itemKey(p.formType, p.id))
    );
    setCheckedKeys((prev) => prev.filter((k) => valid.has(k)));
  }

  function openDrawer(next: DrawerSelection) {
    setSelected(next);
    setDrawerReturnMode(false);
    setDrawerReturnReason('');
    setActionError(null);

    const isDraftItem = next.kind === 'mine' && Boolean(next.item.draftId);
    if (isDraftItem) return;
    const key = itemKey(next.item.formType, next.item.id);
    if (key in detailCache || loadingDetailKey === key) return;
    setLoadingDetailKey(key);
    void getApprovalDrawerDetailAction(next.item.formType, next.item.id)
      .then((res) => {
        setDetailCache((prev) => ({ ...prev, [key]: res }));
      })
      .finally(() => {
        setLoadingDetailKey((curr) => (curr === key ? null : curr));
      });
  }

  // Drawer navigation indices & hotkeys (↑/K, ↓/J, Escape)
  const drawerListLength = selected
    ? selected.kind === 'pending'
      ? sortedPending.length
      : sortedMine.length
    : 0;
  const drawerActiveIdx = useMemo(() => {
    if (!selected) return -1;
    if (selected.kind === 'pending') {
      return sortedPending.findIndex(
        (x) => x.id === selected.item.id && x.formType === selected.item.formType
      );
    }
    return sortedMine.findIndex(
      (x) => x.id === selected.item.id && x.formType === selected.item.formType
    );
  }, [selected, sortedMine, sortedPending]);

  function stepDrawer(delta: -1 | 1) {
    if (!selected || drawerListLength <= 1 || drawerActiveIdx < 0) return;
    const nextIdx = (drawerActiveIdx + delta + drawerListLength) % drawerListLength;
    if (selected.kind === 'pending') {
      const target = sortedPending[nextIdx];
      if (target) openDrawer({ kind: 'pending', item: target });
    } else {
      const target = sortedMine[nextIdx];
      if (target) openDrawer({ kind: 'mine', item: target });
    }
  }

  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditingField =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (e.target as HTMLElement | null)?.isContentEditable;

      if (e.key === 'Escape') {
        setSelected(null);
        setDrawerReturnMode(false);
        setActionError(null);
        return;
      }
      if (isEditingField || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        stepDrawer(1);
      } else if (e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        stepDrawer(-1);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const selectablePendingKeys = useMemo(
    () =>
      sortedPending
        .filter((item) => !rowStatus[itemKey(item.formType, item.id)])
        .map((item) => itemKey(item.formType, item.id)),
    [rowStatus, sortedPending]
  );

  const allSelectableChecked =
    selectablePendingKeys.length > 0 &&
    selectablePendingKeys.every((k) => checkedKeys.includes(k));

  function toggleSelectAll() {
    if (allSelectableChecked) {
      setCheckedKeys([]);
    } else {
      setCheckedKeys(selectablePendingKeys);
    }
  }

  function toggleRowCheck(key: string) {
    setCheckedKeys((prev) =>
      prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]
    );
  }

  const checkedItems = useMemo(() => {
    const set = new Set(checkedKeys);
    return sortedPending.filter((item) => set.has(itemKey(item.formType, item.id)));
  }, [checkedKeys, sortedPending]);

  const checkedTwdTotal = useMemo(() => {
    let sum = 0;
    let hasTwd = false;
    for (const item of checkedItems) {
      if (
        item.totalAmount !== null &&
        item.totalAmount > 0 &&
        (!item.currency || item.currency === 'TWD')
      ) {
        sum += item.totalAmount;
        hasTwd = true;
      }
    }
    return hasTwd ? sum : null;
  }, [checkedItems]);

  async function handleBatchApprove() {
    if (checkedItems.length === 0 || batchProgress) return;
    const confirmed = await confirmDialog({
      title: `確認批次簽核 ${checkedItems.length} 筆單據？`,
      message:
        checkedTwdTotal !== null
          ? `系統將依序核准所選 ${checkedItems.length} 筆待簽核表單（新台幣合計 ${sealAmountLabel(checkedTwdTotal, 'TWD')}）。`
          : `系統將依序核准所選 ${checkedItems.length} 筆待簽核表單。`,
      confirmLabel: `確認批次核准 (${checkedItems.length})`,
    });
    if (!confirmed) return;

    setActionError(null);
    setBatchProgress({ done: 0, total: checkedItems.length });
    const errors: string[] = [];

    for (let i = 0; i < checkedItems.length; i++) {
      const item = checkedItems[i]!;
      const key = itemKey(item.formType, item.id);
      setRowStatus((prev) => ({ ...prev, [key]: 'approving' }));
      const res = await quickApproveFormAction(
        item.formType,
        item.id,
        item.version ?? undefined
      );
      if (res.ok) {
        setRowStatus((prev) => ({ ...prev, [key]: 'approved' }));
        setCheckedKeys((prev) => prev.filter((k) => k !== key));
      } else {
        setRowStatus((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        errors.push(`${item.caseNumber}：${res.error}`);
      }
      setBatchProgress({ done: i + 1, total: checkedItems.length });
    }

    setBatchProgress(null);
    if (errors.length > 0) {
      setActionError(errors.join('；'));
    }
    router.refresh();
  }

  async function handleQuickApprove(item: PendingApprovalRichItem) {
    const key = itemKey(item.formType, item.id);
    if (rowStatus[key]) return;
    setActionError(null);
    setRowStatus((prev) => ({ ...prev, [key]: 'approving' }));
    const res = await quickApproveFormAction(item.formType, item.id, item.version ?? undefined);
    if (!res.ok) {
      setRowStatus((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setActionError(res.error);
      return;
    }
    setRowStatus((prev) => ({ ...prev, [key]: 'approved' }));
    if (selected?.kind === 'pending' && selected.item.id === item.id) {
      setSelected(null);
    }
    router.refresh();
  }

  async function handleQuickReturn(item: PendingApprovalRichItem) {
    const key = itemKey(item.formType, item.id);
    if (rowStatus[key]) return;
    const trimmedReason = drawerReturnReason.trim();
    if (!trimmedReason) {
      setActionError('請填寫退回原因');
      return;
    }
    setActionError(null);
    setRowStatus((prev) => ({ ...prev, [key]: 'returning' }));
    const res = await quickReturnFormAction(
      item.formType,
      item.id,
      trimmedReason,
      item.version ?? undefined
    );
    if (!res.ok) {
      setRowStatus((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setActionError(res.error);
      return;
    }
    setRowStatus((prev) => ({ ...prev, [key]: 'returned' }));
    setDrawerReturnMode(false);
    setDrawerReturnReason('');
    setSelected(null);
    router.refresh();
  }

  async function handleDeleteDraft(item: MyApplicationItem) {
    if (!item.draftId || busyDraftId) return;
    setBusyDraftId(item.draftId);
    await deleteFormDraftAction(item.draftId);
    setBusyDraftId(null);
    if (selected?.kind === 'mine' && selected.item.id === item.id) {
      setSelected(null);
    }
    router.refresh();
  }

  async function handleWithdraw(item: MyApplicationItem) {
    const key = itemKey(item.formType, item.id);
    if (withdrawingKey) return;
    const confirmed = await confirmDialog({
      title: '作廢此申請單？',
      message:
        '作廢後單號與紀錄仍保留供稽核查閱，您可隨時透過「複製舊單」重新建立申請。',
      confirmLabel: '確認作廢',
      tone: 'danger',
    });
    if (!confirmed) return;

    setWithdrawingKey(key);
    setActionError(null);
    const res = await quickWithdrawFormAction(item.formType, item.id);
    setWithdrawingKey(null);
    if (!res.ok) {
      setActionError(res.error);
      return;
    }
    if (selected?.kind === 'mine' && selected.item.id === item.id) {
      setSelected(null);
    }
    router.refresh();
  }

  return (
    <div className={`space-y-5 ${checkedItems.length > 0 ? 'pb-16' : ''}`}>
      {actionError && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-700"
        >
          {actionError}
        </div>
      )}

      {/* Section 1: Pending My Approval — High-Density Enterprise Table */}
      {showApprovalsSection && (
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-td-blue-dark">
                {t.approvalsPage.toApproveSectionTitle}
              </h2>
              <span className={pendingApprovals.length > 0 ? 'badge-returned' : 'badge-withdrawn'}>
                {pendingApprovals.length} {t.common.itemsUnit}
              </span>
            </div>
            {pendingApprovals.length > 0 && (
              <>
                <span className="hidden text-xs text-td-muted md:inline">
                  勾選可批次簽核 · 點擊任一列開啟審核抽屜（↑/↓ 切換）
                </span>
                <span className="text-xs text-td-muted md:hidden">
                  點選卡片預覽明細，或直接單手簽核
                </span>
              </>
            )}
          </div>

          {pendingApprovals.length === 0 ? (
            <div className="card flex flex-wrap items-center justify-between gap-2 !py-4 text-xs text-td-muted">
              <span>{t.approvalsPage.emptyToApprove}</span>
              {emptyToApproveLinkHref && totalMyCount > 0 && (
                <Link
                  href={emptyToApproveLinkHref}
                  className="font-semibold text-td-blue hover:underline"
                >
                  {t.approvalsPage.showAllApplicationsLink(totalMyCount)}
                </Link>
              )}
            </div>
          ) : (
            <>
              {/* Mobile Compact Card List (< 768px) */}
              <div className="space-y-2.5 md:hidden">
                {selectablePendingKeys.length > 1 && (
                  <div className="flex items-center justify-between rounded-md border border-td-border bg-white px-3 py-2 text-xs">
                    <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-td-blue-dark">
                      <input
                        type="checkbox"
                        checked={allSelectableChecked}
                        disabled={Boolean(batchProgress)}
                        onChange={toggleSelectAll}
                        className="h-4 w-4 rounded border-td-border-strong text-td-blue focus:ring-td-blue/30"
                      />
                      <span>
                        {tr('全選批次簽核')} ({selectablePendingKeys.length})
                      </span>
                    </label>
                    <SortHeaderButton
                      label="金額排序"
                      align="right"
                      active={pendingSort?.field === 'amount'}
                      dir={pendingSort?.field === 'amount' ? pendingSort.dir : undefined}
                      onClick={() => cycleSort(pendingSort, 'amount', setPendingSort)}
                    />
                  </div>
                )}

                {sortedPending.map((item) => {
                  const key = itemKey(item.formType, item.id);
                  const st = rowStatus[key];
                  const isChecked = checkedKeys.includes(key);
                  const isSelected =
                    selected?.kind === 'pending' &&
                    selected.item.id === item.id &&
                    selected.item.formType === item.formType;

                  return (
                    <article
                      key={`mob-appr-${item.formType}-${item.id}`}
                      onClick={() => openDrawer({ kind: 'pending', item })}
                      className={`rounded-card border bg-white p-3.5 shadow-card transition active:bg-td-subtle/80 ${
                        isSelected || isChecked
                          ? 'border-td-blue ring-1 ring-td-blue/25'
                          : 'border-td-border'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <label
                            onClick={(e) => e.stopPropagation()}
                            className="-m-2.5 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center"
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={Boolean(st) || Boolean(batchProgress)}
                              onChange={() => toggleRowCheck(key)}
                              aria-label={`選取 ${item.caseNumber}`}
                              className="h-4 w-4 shrink-0 rounded border-td-border-strong text-td-blue focus:ring-td-blue/30 disabled:opacity-40"
                            />
                          </label>
                          <Link
                            href={item.href}
                            onClick={(e) => e.stopPropagation()}
                            className="mono-case truncate hover:underline"
                          >
                            {item.caseNumber}
                          </Link>
                          <span className="badge-returned shrink-0">
                            {t.approvalsPage.toApproveBadge}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-td-blue-dark">
                          {item.totalAmount !== null && item.totalAmount > 0
                            ? sealAmountLabel(item.totalAmount, item.currency)
                            : '—'}
                        </span>
                      </div>

                      <div className="mt-2 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                          <span className="font-semibold text-td-blue-dark">
                            {tr(item.formLabel)}
                          </span>
                          <span className="text-td-muted">·</span>
                          <span className="text-td-muted">
                            {item.applicantName}
                            {item.waitingFor ? ` · ${t.approvalsPage.waitingForPrefix(item.waitingFor)}` : ''}
                          </span>
                        </div>
                        <p className="line-clamp-2 text-sm leading-5 text-td-blue-dark">
                          {item.summary || '—'}
                        </p>
                      </div>

                      <div className="mt-2.5">
                        <InlineStepSummary
                          progress={item.progress}
                          currentNodeLabel={item.currentNodeLabel}
                        />
                      </div>

                      <div
                        className="mt-3 flex items-center gap-2 border-t border-td-line pt-2.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {st === 'approved' ? (
                          <span className="badge-approved">{t.approvalsPage.approvedDone}</span>
                        ) : st === 'returned' ? (
                          <span className="badge-returned">{t.approvalsPage.returnedDone}</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={Boolean(st) || Boolean(batchProgress)}
                              onClick={() => void handleQuickApprove(item)}
                              className="btn-quick-approve inline-flex min-h-11 flex-1 items-center justify-center rounded-md px-3 text-xs font-semibold transition disabled:opacity-50"
                            >
                              {st === 'approving'
                                ? t.approvalsPage.approving
                                : t.approvalsPage.quickApprove}
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(st) || Boolean(batchProgress)}
                              onClick={() => {
                                openDrawer({ kind: 'pending', item });
                                setDrawerReturnMode(true);
                              }}
                              className="inline-flex min-h-11 flex-1 items-center justify-center rounded-md border border-td-border-strong bg-white px-3 text-xs font-semibold text-td-blue-dark transition active:bg-td-subtle disabled:opacity-50"
                            >
                              {t.approvalsPage.returnBtn}
                            </button>
                          </>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>

              {/* Desktop High-Density Table (>= 768px) */}
              <div className="erp-table-wrap hidden md:block">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th className="w-10 text-center">
                      <input
                        type="checkbox"
                        checked={allSelectableChecked}
                        disabled={selectablePendingKeys.length === 0 || Boolean(batchProgress)}
                        onChange={toggleSelectAll}
                        aria-label={tr('全選待簽核單據')}
                        className="h-4 w-4 cursor-pointer rounded border-td-border-strong text-td-blue focus:ring-td-blue/30"
                      />
                    </th>
                    <th className="w-40">單號 / 類型</th>
                    <th>摘要事由</th>
                    <th className="w-28">申請人</th>
                    <th className="w-44">目前關卡</th>
                    <th className="w-32 text-right">
                      <SortHeaderButton
                        label="金額"
                        align="right"
                        active={pendingSort?.field === 'amount'}
                        dir={pendingSort?.field === 'amount' ? pendingSort.dir : undefined}
                        onClick={() => cycleSort(pendingSort, 'amount', setPendingSort)}
                      />
                    </th>
                    <th className="w-48 text-right">簽核操作</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedPending.map((item) => {
                    const key = itemKey(item.formType, item.id);
                    const st = rowStatus[key];
                    const isChecked = checkedKeys.includes(key);
                    const isSelected =
                      selected?.kind === 'pending' &&
                      selected.item.id === item.id &&
                      selected.item.formType === item.formType;

                    return (
                      <tr
                        key={`appr-${item.formType}-${item.id}`}
                        onClick={() => openDrawer({ kind: 'pending', item })}
                        className={`cursor-pointer ${
                          isSelected
                            ? '!bg-td-blue-light/55'
                            : isChecked
                              ? '!bg-td-blue-light/30'
                              : ''
                        }`}
                      >
                        <td className="text-center" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={Boolean(st) || Boolean(batchProgress)}
                            onChange={() => toggleRowCheck(key)}
                            aria-label={`選取 ${item.caseNumber}`}
                            className="h-4 w-4 cursor-pointer rounded border-td-border-strong text-td-blue focus:ring-td-blue/30 disabled:opacity-40"
                          />
                        </td>
                        <td>
                          <div className="flex flex-col gap-0.5">
                            <Link
                              href={item.href}
                              onClick={(e) => e.stopPropagation()}
                              className="mono-case hover:underline"
                            >
                              {item.caseNumber}
                            </Link>
                            <span className="truncate text-xs font-medium text-td-blue-dark">
                              {tr(item.formLabel)}
                            </span>
                          </div>
                        </td>
                        <td className="max-w-md">
                          <p className="line-clamp-1 text-sm text-td-blue-dark">
                            {item.summary || '—'}
                          </p>
                          {item.waitingFor && (
                            <span className="text-xs text-td-muted">
                              {t.approvalsPage.waitingForPrefix(item.waitingFor)}
                            </span>
                          )}
                        </td>
                        <td>
                          <span className="text-sm font-medium text-td-blue-dark">
                            {item.applicantName}
                          </span>
                        </td>
                        <td>
                          <InlineStepSummary
                            progress={item.progress}
                            currentNodeLabel={item.currentNodeLabel}
                          />
                        </td>
                        <td className="num-cell font-semibold">
                          {item.totalAmount !== null && item.totalAmount > 0
                            ? sealAmountLabel(item.totalAmount, item.currency)
                            : '—'}
                        </td>
                        <td className="whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1.5">
                            {st === 'approved' ? (
                              <span className="badge-approved">{t.approvalsPage.approvedDone}</span>
                            ) : st === 'returned' ? (
                              <span className="badge-returned">{t.approvalsPage.returnedDone}</span>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={Boolean(st) || Boolean(batchProgress)}
                                  onClick={() => void handleQuickApprove(item)}
                                  className="btn-quick-approve inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md px-2.5 text-xs font-semibold transition disabled:opacity-50"
                                >
                                  {st === 'approving'
                                    ? t.approvalsPage.approving
                                    : t.approvalsPage.quickApprove}
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(st) || Boolean(batchProgress)}
                                  onClick={() => {
                                    openDrawer({ kind: 'pending', item });
                                    setDrawerReturnMode(true);
                                  }}
                                  className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md border border-td-border-strong bg-white px-2.5 text-xs font-semibold text-td-blue-dark transition hover:border-td-hover hover:bg-td-subtle disabled:opacity-50"
                                >
                                  {t.approvalsPage.returnBtn}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* Section 2: My Applications — High-Density Enterprise Table */}
      {showMyItemsSection && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-td-blue-dark">
                {t.approvalsPage.myApplicationsSectionTitle}
              </h2>
              <span className="badge-withdrawn">
                {myItems.length} {t.common.itemsUnit}
              </span>
            </div>
            {myItems.length > 1 && (
              <div className="flex items-center gap-3 text-xs md:hidden">
                <SortHeaderButton
                  label="金額"
                  align="right"
                  active={mySort?.field === 'amount'}
                  dir={mySort?.field === 'amount' ? mySort.dir : undefined}
                  onClick={() => cycleSort(mySort, 'amount', setMySort)}
                />
                <SortHeaderButton
                  label="日期"
                  active={mySort?.field === 'date'}
                  dir={mySort?.field === 'date' ? mySort.dir : undefined}
                  onClick={() => cycleSort(mySort, 'date', setMySort)}
                />
              </div>
            )}
          </div>

          {myItems.length === 0 ? (
            <div className="card !py-8 text-center text-xs text-td-muted">
              {totalMyCount === 0
                ? t.approvalsPage.emptyMyApplicationsNone
                : t.approvalsPage.emptyMyApplicationsFiltered}
            </div>
          ) : (
            <>
              {/* Mobile Compact Card List (< 768px) */}
              <div className="space-y-2.5 md:hidden">
                {sortedMine.map((item) => {
                  const rawStatusLabel = STATUS_LABELS[item.status] ?? item.status;
                  const key = itemKey(item.formType, item.id);
                  const isSelected =
                    selected?.kind === 'mine' &&
                    selected.item.id === item.id &&
                    selected.item.formType === item.formType;

                  return (
                    <article
                      key={`mob-mine-${item.formType}-${item.id}`}
                      onClick={() => openDrawer({ kind: 'mine', item })}
                      className={`rounded-card border bg-white p-3.5 shadow-card transition active:bg-td-subtle/80 ${
                        isSelected
                          ? 'border-td-blue ring-1 ring-td-blue/25'
                          : 'border-td-border'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <Link
                            href={item.href}
                            onClick={(e) => e.stopPropagation()}
                            className="mono-case truncate hover:underline"
                          >
                            {item.caseNumber}
                          </Link>
                          <span className={`${STATUS_BADGE[item.status] ?? 'badge-withdrawn'} shrink-0`}>
                            {tr(rawStatusLabel)}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-td-blue-dark">
                          {item.totalAmount !== null && item.totalAmount > 0
                            ? sealAmountLabel(item.totalAmount, item.currency)
                            : '—'}
                        </span>
                      </div>

                      <div className="mt-2 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-td-blue-dark">
                            {tr(item.formLabel)}
                          </span>
                          <span className="font-mono tabular-nums text-td-muted">
                            {item.dateLabel}
                          </span>
                        </div>
                        <p className="line-clamp-2 text-sm leading-5 text-td-blue-dark">
                          {item.summary || '—'}
                        </p>
                        {item.status === 'returned' && (
                          <p className="rounded bg-[#FFFBEB] px-2 py-1 text-xs font-medium text-[#B45309]">
                            退回說明：{item.returnReason || t.approvalsPage.defaultReturnHint}
                          </p>
                        )}
                      </div>

                      <div className="mt-2.5">
                        <InlineStepSummary
                          progress={item.progress}
                          currentNodeLabel={item.currentNodeLabel}
                          pendingNames={item.pendingApproverNames}
                        />
                      </div>

                      <div
                        className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-td-line pt-2.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {item.status === 'draft' ? (
                          <>
                            <Link
                              href={item.href}
                              className="btn-primary flex-1 justify-center !min-h-9 !px-3 text-xs"
                            >
                              {tr('繼續編輯')}
                            </Link>
                            <button
                              type="button"
                              disabled={busyDraftId === item.draftId}
                              onClick={() => void handleDeleteDraft(item)}
                              className="inline-flex h-9 items-center justify-center rounded-md border border-red-200 bg-white px-3 text-xs font-medium text-red-700 active:bg-red-50 disabled:opacity-50"
                            >
                              {busyDraftId === item.draftId ? tr('刪除中…') : tr('刪除')}
                            </button>
                          </>
                        ) : (
                          <>
                            {item.status === 'returned' && item.editHref && (
                              <Link
                                href={item.editHref}
                                className="btn-primary flex-1 justify-center !min-h-9 !px-3 text-xs"
                              >
                                {t.approvalsPage.editAndResubmit}
                              </Link>
                            )}
                            {item.canSelfEditBeforeFirstApproval && item.editHref && (
                              <Link
                                href={item.editHref}
                                className="btn-secondary !min-h-9 !px-3 text-xs"
                              >
                                {tr('編輯')}
                              </Link>
                            )}
                            {(item.canWithdraw ?? item.canSelfEditBeforeFirstApproval) && (
                              <button
                                type="button"
                                disabled={withdrawingKey === key}
                                onClick={() => void handleWithdraw(item)}
                                className="inline-flex h-9 items-center rounded-md border border-red-200 bg-white px-3 text-xs font-medium text-red-700 active:bg-red-50 disabled:opacity-50"
                              >
                                {withdrawingKey === key ? tr('作廢中…') : tr('作廢')}
                              </button>
                            )}
                            {item.cloneHref && (
                              <Link
                                href={item.cloneHref}
                                className="inline-flex h-9 items-center rounded-md border border-td-border-strong bg-white px-3 text-xs font-medium text-td-blue-dark active:bg-td-subtle"
                              >
                                {tr('複製')}
                              </Link>
                            )}
                            <Link
                              href={item.href}
                              className="inline-flex h-9 items-center rounded-md border border-td-border-strong bg-td-subtle px-3 text-xs font-semibold text-td-blue-dark active:bg-td-line"
                            >
                              {tr('開啟單據')}
                            </Link>
                          </>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>

              {/* Desktop High-Density Table (>= 768px) */}
              <div className="erp-table-wrap hidden md:block">
              <table className="erp-table">
                <thead>
                  <tr>
                    <th className="w-40">單號 / 類型</th>
                    <th>摘要事由</th>
                    <th className="w-28">狀態</th>
                    <th className="w-44">簽核進度</th>
                    <th className="w-32 text-right">
                      <SortHeaderButton
                        label="金額"
                        align="right"
                        active={mySort?.field === 'amount'}
                        dir={mySort?.field === 'amount' ? mySort.dir : undefined}
                        onClick={() => cycleSort(mySort, 'amount', setMySort)}
                      />
                    </th>
                    <th className="w-28">
                      <SortHeaderButton
                        label="申請日期"
                        active={mySort?.field === 'date'}
                        dir={mySort?.field === 'date' ? mySort.dir : undefined}
                        onClick={() => cycleSort(mySort, 'date', setMySort)}
                      />
                    </th>
                    <th className="w-52 text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedMine.map((item) => {
                    const rawStatusLabel = STATUS_LABELS[item.status] ?? item.status;
                    const key = itemKey(item.formType, item.id);
                    const isSelected =
                      selected?.kind === 'mine' &&
                      selected.item.id === item.id &&
                      selected.item.formType === item.formType;

                    return (
                      <tr
                        key={`mine-${item.formType}-${item.id}`}
                        onClick={() => openDrawer({ kind: 'mine', item })}
                        className={`cursor-pointer ${
                          isSelected ? '!bg-td-blue-light/55' : ''
                        }`}
                      >
                        <td>
                          <div className="flex flex-col gap-0.5">
                            <Link
                              href={item.href}
                              onClick={(e) => e.stopPropagation()}
                              className="mono-case hover:underline"
                            >
                              {item.caseNumber}
                            </Link>
                            <span className="truncate text-xs font-medium text-td-blue-dark">
                              {tr(item.formLabel)}
                            </span>
                          </div>
                        </td>
                        <td className="max-w-md">
                          <p className="line-clamp-1 text-sm text-td-blue-dark">
                            {item.summary || '—'}
                          </p>
                          {item.status === 'returned' && (
                            <p className="mt-0.5 line-clamp-1 text-xs font-medium text-[#B45309]">
                              退回說明：{item.returnReason || t.approvalsPage.defaultReturnHint}
                            </p>
                          )}
                        </td>
                        <td>
                          <span className={STATUS_BADGE[item.status] ?? 'badge-withdrawn'}>
                            {tr(rawStatusLabel)}
                          </span>
                        </td>
                        <td>
                          <InlineStepSummary
                            progress={item.progress}
                            currentNodeLabel={item.currentNodeLabel}
                            pendingNames={item.pendingApproverNames}
                          />
                        </td>
                        <td className="num-cell font-semibold">
                          {item.totalAmount !== null && item.totalAmount > 0
                            ? sealAmountLabel(item.totalAmount, item.currency)
                            : '—'}
                        </td>
                        <td className="font-mono text-xs tabular-nums text-td-muted whitespace-nowrap">
                          {item.dateLabel}
                        </td>
                        <td className="whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1.5">
                            {item.status === 'draft' ? (
                              <>
                                <Link
                                  href={item.href}
                                  className="btn-primary shrink-0 whitespace-nowrap !min-h-8 !px-2.5 !py-1 text-xs"
                                >
                                  {tr('繼續編輯')}
                                </Link>
                                <button
                                  type="button"
                                  disabled={busyDraftId === item.draftId}
                                  onClick={() => void handleDeleteDraft(item)}
                                  className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md border border-red-200 bg-white px-2.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                                >
                                  {busyDraftId === item.draftId ? tr('刪除中…') : tr('刪除')}
                                </button>
                              </>
                            ) : (
                              <>
                                {item.status === 'returned' && item.editHref && (
                                  <Link
                                    href={item.editHref}
                                    className="btn-primary shrink-0 whitespace-nowrap !min-h-8 !px-2.5 !py-1 text-xs"
                                  >
                                    {t.approvalsPage.editAndResubmit}
                                  </Link>
                                )}
                                {item.canSelfEditBeforeFirstApproval && item.editHref && (
                                  <Link
                                    href={item.editHref}
                                    className="btn-secondary shrink-0 whitespace-nowrap !min-h-8 !px-2.5 !py-1 text-xs"
                                  >
                                    {tr('編輯')}
                                  </Link>
                                )}
                                {(item.canWithdraw ?? item.canSelfEditBeforeFirstApproval) && (
                                  <button
                                    type="button"
                                    disabled={withdrawingKey === key}
                                    onClick={() => void handleWithdraw(item)}
                                    className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md border border-red-200 bg-white px-2.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                                  >
                                    {withdrawingKey === key ? tr('作廢中…') : tr('作廢')}
                                  </button>
                                )}
                                <QuickPrintButton href={item.href} size="sm" />
                                {item.cloneHref && (
                                  <Link
                                    href={item.cloneHref}
                                    className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md border border-td-border-strong bg-white px-2.5 text-xs font-medium text-td-blue-dark hover:bg-td-subtle"
                                    title="複製此單據建立新申請"
                                  >
                                    {tr('複製')}
                                  </Link>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* Floating Batch Approval Bar */}
      {(checkedItems.length > 0 || batchProgress) && (
        <div className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] left-1/2 z-30 flex w-[calc(100vw-1.5rem)] max-w-2xl -translate-x-1/2 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-td-border bg-white px-3.5 py-2.5 shadow-xl md:bottom-5 md:w-[calc(100vw-2rem)] md:gap-3 md:px-4 md:py-3 print:hidden">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span className="badge-pending font-mono">
              {batchProgress
                ? `批次簽核中 ${batchProgress.done}/${batchProgress.total}`
                : `已選取 ${checkedItems.length} 筆`}
            </span>
            {checkedTwdTotal !== null && (
              <span className="font-mono font-semibold tabular-nums text-td-blue-dark">
                合計 {sealAmountLabel(checkedTwdTotal, 'TWD')}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={Boolean(batchProgress)}
              onClick={() => setCheckedKeys([])}
              className="btn-secondary !min-h-9 !px-3 !py-1 text-xs"
            >
              {tr('取消選取')}
            </button>
            <button
              type="button"
              disabled={Boolean(batchProgress) || checkedItems.length === 0}
              onClick={() => void handleBatchApprove()}
              className="btn btn-quick-approve !min-h-9 !px-3.5 !py-1 text-xs"
            >
              {batchProgress
                ? `${tr('處理中')} (${batchProgress.done}/${batchProgress.total})…`
                : `${tr('一鍵批次簽核')} (${checkedItems.length})`}
            </button>
          </div>
        </div>
      )}

      {/* Responsive Drawer: M3 Modal Bottom Sheet on Mobile (< md) / 520px Right Side-Sheet on Desktop (md+) */}
      {selected && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end md:flex-row md:justify-end print:hidden">
          <button
            type="button"
            aria-label="關閉審核抽屜"
            onClick={() => setSelected(null)}
            className="flex-1 bg-td-blue-dark/30 backdrop-blur-[1px]"
          />
          <aside
            role="dialog"
            aria-label="單據快速審閱抽屜"
            className="flex max-h-[88dvh] w-full flex-col rounded-t-2xl border-t border-td-border bg-white shadow-drawer md:h-full md:max-h-none md:max-w-[520px] md:rounded-none md:border-l md:border-t-0"
          >
            {/* M3 Drag Handle Indicator (Mobile Only) */}
            <div className="flex justify-center pb-1 pt-2.5 md:hidden" aria-hidden>
              <span className="h-1 w-9 rounded-full bg-td-border-strong" />
            </div>

            {/* Drawer Header */}
            <div className="flex items-start justify-between gap-3 border-b border-td-border px-4 py-3.5 sm:px-5 sm:py-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mono-case">{selected.item.caseNumber}</span>
                  {selected.kind === 'pending' ? (
                    <span className="badge-returned">{t.approvalsPage.toApproveBadge}</span>
                  ) : (
                    <span
                      className={STATUS_BADGE[selected.item.status] ?? 'badge-withdrawn'}
                    >
                      {tr(STATUS_LABELS[selected.item.status] ?? selected.item.status)}
                    </span>
                  )}
                  <span className="badge-withdrawn">{tr(selected.item.categoryLabel)}</span>
                </div>
                <h3 className="text-base font-semibold text-td-blue-dark">
                  {tr(selected.item.formLabel)}
                </h3>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {drawerListLength > 1 && drawerActiveIdx >= 0 && (
                  <div className="mr-1 inline-flex items-center gap-0.5 rounded-md border border-td-border-strong bg-td-subtle p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => stepDrawer(-1)}
                      title="上一筆 (↑ / K)"
                      aria-label="上一筆"
                      className="flex h-9 w-9 items-center justify-center rounded font-mono text-td-blue-dark hover:bg-white sm:h-7 sm:w-7"
                    >
                      ↑
                    </button>
                    <span className="px-1 font-mono text-xs tabular-nums text-td-muted">
                      {drawerActiveIdx + 1}/{drawerListLength}
                    </span>
                    <button
                      type="button"
                      onClick={() => stepDrawer(1)}
                      title="下一筆 (↓ / J)"
                      aria-label="下一筆"
                      className="flex h-9 w-9 items-center justify-center rounded font-mono text-td-blue-dark hover:bg-white sm:h-7 sm:w-7"
                    >
                      ↓
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  className="flex h-10 w-10 items-center justify-center rounded-md text-td-muted hover:bg-td-line hover:text-td-blue-dark sm:h-8 sm:w-8"
                  aria-label="關閉"
                >
                  <IconClose className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Drawer Scrollable Body */}
            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
              {/* Key Metadata Grid */}
              <dl className="grid grid-cols-2 gap-2.5">
                {selected.kind === 'pending' ? (
                  <>
                    <div className="rounded-md border border-td-line bg-td-subtle px-3 py-2.5">
                      <dt className="text-xs text-td-muted">申請人</dt>
                      <dd className="mt-0.5 text-sm font-semibold text-td-blue-dark">
                        {selected.item.applicantName}
                      </dd>
                    </div>
                    <div className="rounded-md border border-td-line bg-td-subtle px-3 py-2.5">
                      <dt className="text-xs text-td-muted">等候時間</dt>
                      <dd className="mt-0.5 text-sm font-medium text-td-blue-dark">
                        {selected.item.waitingFor || '剛送達'}
                      </dd>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="rounded-md border border-td-line bg-td-subtle px-3 py-2.5">
                      <dt className="text-xs text-td-muted">申請日期</dt>
                      <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-td-blue-dark">
                        {selected.item.dateLabel}
                      </dd>
                    </div>
                    <div className="rounded-md border border-td-line bg-td-subtle px-3 py-2.5">
                      <dt className="text-xs text-td-muted">目前待簽人</dt>
                      <dd className="mt-0.5 truncate text-sm font-medium text-td-blue-dark">
                        {selected.item.pendingApproverNames.length > 0
                          ? selected.item.pendingApproverNames.join('、')
                          : '—'}
                      </dd>
                    </div>
                  </>
                )}

                <div className="col-span-2 rounded-md border border-td-line bg-td-subtle px-3 py-2.5">
                  <dt className="text-xs text-td-muted">單據總金額</dt>
                  <dd className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-td-blue-dark">
                    {selected.item.totalAmount !== null && selected.item.totalAmount > 0
                      ? sealAmountLabel(selected.item.totalAmount, selected.item.currency)
                      : '非金額類單據'}
                  </dd>
                </div>
              </dl>

              {/* Summary */}
              {selected.item.summary && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-td-muted">單據摘要事由</h4>
                  <div className="rounded-md border border-td-border bg-white px-3.5 py-3 text-sm leading-6 text-td-blue-dark">
                    {selected.item.summary}
                  </div>
                </div>
              )}

              {/* Structured Fields & Line-Item Tables loaded on demand */}
              {(() => {
                const isDraftItem = selected.kind === 'mine' && Boolean(selected.item.draftId);
                if (isDraftItem) return null;
                const dKey = itemKey(selected.item.formType, selected.item.id);
                const detail = detailCache[dKey];
                const isLoading = loadingDetailKey === dKey && !(dKey in detailCache);

                if (isLoading) {
                  return (
                    <div className="rounded-md border border-td-border bg-td-subtle px-3.5 py-3 text-xs text-td-muted">
                      正在載入單據欄位與明細項目…
                    </div>
                  );
                }
                if (!detail) return null;

                const visibleFields = detail.fields.filter((f) => f.label !== '單據總金額');
                return (
                  <div className="space-y-4">
                    {visibleFields.length > 0 && (
                      <div className="overflow-hidden rounded-card border border-td-border bg-white">
                        <div className="border-b border-td-border bg-td-subtle px-3.5 py-2 text-xs font-semibold text-td-muted">
                          單據基本欄位
                        </div>
                        <div className="divide-y divide-td-line text-xs">
                          {visibleFields.map((f, idx) => (
                            <div key={`${f.label}-${idx}`} className="flex gap-3 px-3.5 py-2">
                              <span className="w-28 shrink-0 font-semibold text-td-muted">
                                {f.label}
                              </span>
                              <span className="whitespace-pre-wrap text-td-blue-dark">
                                {f.value}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {detail.tables.map((tbl, tIdx) => (
                      <div
                        key={`${tbl.title}-${tIdx}`}
                        className="overflow-hidden rounded-card border border-td-border bg-white"
                      >
                        <div className="border-b border-td-border bg-td-subtle px-3.5 py-2 text-xs font-semibold text-td-muted">
                          {tbl.title}（{tbl.rows.length} 筆）
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-td-border bg-td-subtle text-td-muted">
                                <th className="w-8 px-2.5 py-2 text-center font-semibold">#</th>
                                {tbl.headers.map((h, hIdx) => (
                                  <th
                                    key={`${h.label}-${hIdx}`}
                                    className={`whitespace-nowrap px-2.5 py-2 font-semibold ${
                                      h.align === 'right' ? 'text-right' : 'text-left'
                                    }`}
                                  >
                                    {h.label}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-td-line">
                              {tbl.rows.map((row, rIdx) => (
                                <tr key={rIdx} className="align-top">
                                  <td className="px-2.5 py-2 text-center font-mono text-td-muted">
                                    {rIdx + 1}
                                  </td>
                                  {row.map((cell, cIdx) => {
                                    const align = tbl.headers[cIdx]?.align ?? 'left';
                                    return (
                                      <td
                                        key={cIdx}
                                        className={`px-2.5 py-2 text-td-blue-dark ${
                                          align === 'right'
                                            ? 'whitespace-nowrap text-right font-mono tabular-nums'
                                            : 'min-w-[6rem] max-w-[16rem] break-words text-left'
                                        }`}
                                      >
                                        {cell}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                              {tbl.totalValue && (
                                <tr className="border-t border-td-border bg-td-subtle font-semibold text-td-blue-dark">
                                  <td colSpan={tbl.headers.length} className="px-2.5 py-2 text-right">
                                    {tbl.totalLabel ?? '合計'}
                                  </td>
                                  <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono tabular-nums">
                                    {tbl.totalValue}
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}

              {/* Return Reason Notice */}
              {selected.kind === 'mine' && selected.item.status === 'returned' && (
                <div className="rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-3 text-xs text-[#92400E]">
                  <p className="font-semibold">
                    {t.approvalsPage.returnReasonPrefix}
                    {selected.item.returnedByName ? `（${selected.item.returnedByName}）` : ''}
                  </p>
                  <p className="mt-1 leading-5">
                    {selected.item.returnReason || t.approvalsPage.defaultReturnHint}
                  </p>
                </div>
              )}

              {/* Vertical Stepper */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-td-muted">簽核流程關卡</h4>
                  {selected.item.progress && (
                    <span className="font-mono text-xs text-td-muted">
                      已完成 {selected.item.progress.done}/{selected.item.progress.total} 關
                    </span>
                  )}
                </div>
                <DrawerVerticalStepper progress={selected.item.progress} />
              </div>

              {/* Inline Return Reason Form inside Drawer */}
              {selected.kind === 'pending' && drawerReturnMode && (
                <div className="space-y-2.5 rounded-md border border-[#FDE68A] bg-[#FFFBEB] p-3.5">
                  <label className="block text-xs font-semibold text-[#92400E]">
                    <span>退回修改原因說明 <span className="text-rose-600">*</span></span>
                    <textarea
                      rows={3}
                      required
                      maxLength={1000}
                      value={drawerReturnReason}
                      onChange={(e) => {
                        setDrawerReturnReason(e.target.value);
                        if (actionError === '請填寫退回原因') setActionError(null);
                      }}
                      placeholder={t.approvalsPage.returnReasonPlaceholder}
                      className="mt-1.5 w-full rounded-md border border-td-border-strong bg-white px-3 py-2 text-base md:text-sm text-td-blue-dark focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/20"
                    />
                  </label>
                  {!drawerReturnReason.trim() && (
                    <p className="text-xs font-medium text-rose-700">
                      退回理由為必填欄位，請具體說明需補充或修正事項。
                    </p>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setDrawerReturnMode(false)}
                      className="btn-secondary !min-h-8 !px-3 !py-1 text-xs"
                    >
                      {t.common.cancel}
                    </button>
                    <button
                      type="button"
                      disabled={
                        !drawerReturnReason.trim() ||
                        Boolean(rowStatus[itemKey(selected.item.formType, selected.item.id)])
                      }
                      onClick={() => void handleQuickReturn(selected.item)}
                      className="btn-danger !min-h-8 !px-3 !py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {t.approvalsPage.confirmReturn}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Sticky Drawer Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-td-border bg-td-subtle px-4 pb-[max(0.875rem,env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:py-3.5">
              <div className="flex items-center gap-2">
                <Link href={selected.item.href} className="btn-secondary text-xs">
                  開啟完整單據頁
                </Link>
                <QuickPrintButton href={selected.item.href} size="sm" />
              </div>

              {selected.kind === 'pending' ? (
                <div className="flex items-center gap-2">
                  {!drawerReturnMode && (
                    <button
                      type="button"
                      onClick={() => setDrawerReturnMode(true)}
                      className="btn-secondary text-xs"
                    >
                      {t.approvalsPage.returnBtn}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(
                      rowStatus[itemKey(selected.item.formType, selected.item.id)]
                    )}
                    onClick={() => void handleQuickApprove(selected.item)}
                    className="btn btn-quick-approve text-xs"
                  >
                    {rowStatus[itemKey(selected.item.formType, selected.item.id)] === 'approving'
                      ? t.approvalsPage.approving
                      : t.approvalsPage.quickApprove}
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  {selected.item.cloneHref && (
                    <Link href={selected.item.cloneHref} className="btn-secondary text-xs">
                      {tr('複製舊單')}
                    </Link>
                  )}
                  {selected.item.status === 'returned' && selected.item.editHref && (
                    <Link href={selected.item.editHref} className="btn-primary text-xs">
                      {t.approvalsPage.editAndResubmit}
                    </Link>
                  )}
                  {selected.item.status === 'draft' && (
                    <Link href={selected.item.href} className="btn-primary text-xs">
                      {tr('繼續編輯草稿')}
                    </Link>
                  )}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

/** Kept exported for backward compatibility if referenced externally. */
export function CollapsibleSection({
  title,
  countText,
  headerActions,
  defaultOpen = true,
  children,
}: {
  variant?: 'section' | 'group';
  categoryKey?: MyApplicationCategoryKey;
  badgeText?: string;
  badgeClass?: string;
  title: string;
  countText: string;
  headerActions?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="card space-y-3 !p-4">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex items-center gap-2 text-left text-sm font-semibold text-td-blue-dark"
        >
          <span>{title}</span>
          <span className="badge-withdrawn">{countText}</span>
        </button>
        {headerActions}
      </div>
      {open && <div>{children}</div>}
    </section>
  );
}
