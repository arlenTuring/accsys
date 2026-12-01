'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { STATUS_BADGE, STATUS_LABELS } from '@/app/components/form-labels';
import { QuickPrintButton } from '@/app/components/print-button';
import { IconClose } from '@/app/components/ui-icons';
import { getTrackingDocumentDetailAction } from '@/app/case-tracking/actions';
import type { MyApplicationCategoryKey } from '@/lib/applications/my-applications';
import type { CompanyApprovalTrackingItem } from '@/lib/case-tracking/all-documents';
import type { EmailApprovalDocumentSummary } from '@/lib/email/submission-detail-html';
import { useI18n } from '@/lib/i18n/context';
import { sealAmountLabel } from '@/lib/seal-requests/constants';

type SortState = {
  field: 'amount' | 'date';
  dir: 'asc' | 'desc';
} | null;

function formatDateTime(d: Date | string | null | undefined): string {
  if (!d) return '—';
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

function CompactStepProgress({
  progress,
  currentNodeLabel,
  pendingNames,
}: {
  progress: CompanyApprovalTrackingItem['progress'];
  currentNodeLabel: string | null;
  pendingNames: string[];
}) {
  const { tr } = useI18n();
  const steps = progress?.steps ?? [];
  if (steps.length === 0) return <span className="text-xs text-td-muted">—</span>;
  const total = progress?.total ?? steps.length;
  const done = progress?.done ?? 0;
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const returnedStep = steps.find((s) => s.state === 'returned');

  return (
    <div className="min-w-[9.5rem] space-y-1">
      <div className="flex items-center gap-2 text-xs">
        <span className="font-mono font-semibold tabular-nums text-td-blue-dark">
          {done}/{total}
        </span>
        <span className="truncate text-td-muted">
          {pendingNames.length > 0
            ? `${pendingNames.join('、')}${currentNodeLabel ? ` · ${tr(currentNodeLabel)}` : ''}`
            : currentNodeLabel
              ? tr(currentNodeLabel)
              : tr('已完成')}
        </span>
      </div>
      <div className="h-1.5 w-28 overflow-hidden rounded-full bg-slate-100">
        <div
          className={`h-full rounded-full ${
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

function TrackingDetailDrawer({
  item,
  detail,
  loading,
  activeIdx,
  totalCount,
  onStep,
  onClose,
}: {
  item: CompanyApprovalTrackingItem;
  detail: EmailApprovalDocumentSummary | null;
  loading: boolean;
  activeIdx: number;
  totalCount: number;
  onStep: (delta: -1 | 1) => void;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const fields = detail?.fields ?? [];
  const tables = detail?.tables ?? [];
  const steps = detail?.steps ?? [];
  const rawStatusLabel = STATUS_LABELS[item.status] ?? item.status;

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end md:flex-row md:justify-end print:hidden">
      <button
        type="button"
        aria-label="關閉單據稽核抽屜"
        onClick={onClose}
        className="flex-1 bg-td-blue-dark/30 backdrop-blur-[1px]"
      />
      <aside
        role="dialog"
        aria-label="全公司單據明細與簽核軌跡"
        className="flex max-h-[88dvh] w-full flex-col rounded-t-2xl border-t border-td-border bg-white shadow-drawer md:h-full md:max-h-none md:max-w-[600px] md:rounded-none md:border-l md:border-t-0"
      >
        {/* M3 Drag Handle Indicator (Mobile Only) */}
        <div className="flex justify-center pb-1 pt-2.5 md:hidden" aria-hidden>
          <span className="h-1 w-9 rounded-full bg-slate-300" />
        </div>

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-td-border px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="mono-case">{item.caseNumber}</span>
              <span className={STATUS_BADGE[item.status] ?? 'badge-withdrawn'}>
                {tr(rawStatusLabel)}
              </span>
              <span className="badge-withdrawn">{tr(item.categoryLabel)}</span>
            </div>
            <h3 className="text-base font-semibold text-td-blue-dark">
              {tr(item.formLabel)}
            </h3>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {totalCount > 1 && activeIdx >= 0 && (
              <div className="mr-1 inline-flex items-center gap-0.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => onStep(-1)}
                  title="上一筆 (↑ / K)"
                  aria-label="上一筆"
                  className="rounded px-1.5 py-0.5 font-mono text-td-blue-dark hover:bg-white"
                >
                  ↑
                </button>
                <span className="px-1 font-mono text-[11px] tabular-nums text-td-muted">
                  {activeIdx + 1}/{totalCount}
                </span>
                <button
                  type="button"
                  onClick={() => onStep(1)}
                  title="下一筆 (↓ / J)"
                  aria-label="下一筆"
                  className="rounded px-1.5 py-0.5 font-mono text-td-blue-dark hover:bg-white"
                >
                  ↓
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-td-muted hover:bg-slate-100 hover:text-td-blue-dark"
              aria-label="關閉"
            >
              <IconClose className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Core Metadata */}
          <dl className="grid grid-cols-2 gap-2.5">
            <div className="rounded-md border border-slate-100 bg-[#F8FAFC] px-3 py-2">
              <dt className="text-xs text-td-muted">申請部門 / 申請人</dt>
              <dd className="mt-0.5 text-sm font-semibold text-td-blue-dark">
                {item.departmentName} · {item.applicantName}
              </dd>
            </div>
            <div className="rounded-md border border-slate-100 bg-[#F8FAFC] px-3 py-2">
              <dt className="text-xs text-td-muted">申請日期</dt>
              <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-td-blue-dark">
                {item.dateLabel}
              </dd>
            </div>
            <div className="col-span-2 rounded-md border border-slate-100 bg-[#F8FAFC] px-3 py-2">
              <dt className="text-xs text-td-muted">單據總金額</dt>
              <dd className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-td-blue-dark">
                {item.totalAmount !== null && item.totalAmount > 0
                  ? sealAmountLabel(item.totalAmount, item.currency)
                  : detail?.totalAmountText ?? '—'}
              </dd>
            </div>
          </dl>

          {loading ? (
            <div className="rounded-md border border-td-border bg-[#F8FAFC] p-4 text-xs text-td-muted">
              正在載入單據欄位明細與簽核軌跡…
            </div>
          ) : (
            <>
              {/* Fields */}
              <div className="overflow-hidden rounded-card border border-td-border bg-white">
                <div className="border-b border-td-border bg-[#F8FAFC] px-3.5 py-2 text-xs font-semibold text-td-muted">
                  單據欄位內文
                </div>
                <div className="divide-y divide-slate-100 text-xs">
                  {fields
                    .filter((f) => f.label !== '單據總金額')
                    .map((f, idx) => (
                      <div key={`${f.label}-${idx}`} className="flex gap-3 px-3.5 py-2">
                        <span className="w-28 shrink-0 font-semibold text-td-muted">
                          {f.label}
                        </span>
                        <span className="whitespace-pre-wrap text-td-blue-dark">
                          {f.value}
                        </span>
                      </div>
                    ))}
                  {fields.length === 0 && (
                    <div className="flex gap-3 px-3.5 py-2">
                      <span className="w-28 shrink-0 font-semibold text-td-muted">摘要事由</span>
                      <span className="whitespace-pre-wrap text-td-blue-dark">
                        {item.summary || '—'}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Line-Item Tables */}
              {tables.map((tbl, tIdx) => (
                <div
                  key={`${tbl.title}-${tIdx}`}
                  className="overflow-hidden rounded-card border border-td-border bg-white"
                >
                  <div className="border-b border-td-border bg-[#F8FAFC] px-3.5 py-2 text-xs font-semibold text-td-muted">
                    {tbl.title}（{tbl.rows.length} 筆）
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-td-border bg-[#F8FAFC] text-td-muted">
                          <th className="w-8 px-2.5 py-2 text-center font-semibold">#</th>
                          {tbl.headers.map((h, hIdx) => (
                            <th
                              key={`${h.label}-${hIdx}`}
                              className={`px-2.5 py-2 font-semibold ${
                                h.align === 'right' ? 'text-right' : 'text-left'
                              }`}
                            >
                              {h.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {tbl.rows.map((row, rIdx) => (
                          <tr key={rIdx}>
                            <td className="px-2.5 py-2 text-center font-mono text-td-muted">
                              {rIdx + 1}
                            </td>
                            {row.map((cell, cIdx) => {
                              const align = tbl.headers[cIdx]?.align ?? 'left';
                              return (
                                <td
                                  key={cIdx}
                                  className={`px-2.5 py-2 text-td-blue-dark ${
                                    align === 'right' ? 'text-right font-mono tabular-nums' : 'text-left'
                                  }`}
                                >
                                  {cell}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                        {tbl.totalValue && (
                          <tr className="border-t border-td-border bg-[#F8FAFC] font-semibold text-td-blue-dark">
                            <td colSpan={tbl.headers.length} className="px-2.5 py-2 text-right">
                              {tbl.totalLabel ?? '合計'}
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                              {tbl.totalValue}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}

              {/* Approval Audit Trail */}
              <div className="overflow-hidden rounded-card border border-td-border bg-white">
                <div className="border-b border-td-border bg-[#F8FAFC] px-3.5 py-2 text-xs font-semibold text-td-muted">
                  簽核稽核軌跡
                </div>
                {steps.length === 0 ? (
                  <div className="px-3.5 py-3 text-xs text-td-muted">尚無簽核紀錄</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-td-border bg-[#F8FAFC] text-left text-td-muted">
                          <th className="w-16 px-3 py-2 font-semibold">順序</th>
                          <th className="px-3 py-2 font-semibold">關卡</th>
                          <th className="px-3 py-2 font-semibold">簽核人</th>
                          <th className="px-3 py-2 font-semibold">狀態</th>
                          <th className="px-3 py-2 font-semibold">簽核時間</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {steps.map((st) => {
                          const isApproved =
                            st.status === 'approved' || st.status === 'auto_approved';
                          const isReturned = st.status === 'returned';
                          return (
                            <tr key={st.stepOrder}>
                              <td className="px-3 py-2 font-mono text-td-muted">
                                #{st.stepOrder}
                              </td>
                              <td className="px-3 py-2 font-semibold text-td-blue-dark">
                                {st.stepLabel}
                              </td>
                              <td className="px-3 py-2 text-td-blue-dark">{st.approverName}</td>
                              <td className="px-3 py-2">
                                {isApproved ? (
                                  <span className="badge-approved">已核准</span>
                                ) : isReturned ? (
                                  <span className="badge-returned">已退回</span>
                                ) : st.isCurrent ? (
                                  <span className="badge-pending">目前關卡</span>
                                ) : (
                                  <span className="badge-withdrawn">待簽核</span>
                                )}
                              </td>
                              <td className="px-3 py-2 font-mono tabular-nums text-td-muted">
                                {st.actedAt ? formatDateTime(st.actedAt) : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-td-border bg-[#F8FAFC] px-4 pb-[max(0.875rem,env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:py-3.5">
          <span className="hidden text-xs text-td-muted sm:inline">唯讀稽核模式（↑/↓ 切換單據）</span>
          <span className="text-xs text-td-muted sm:hidden">唯讀稽核模式</span>
          <div className="flex items-center gap-2">
            <QuickPrintButton href={item.href} size="sm" />
            <Link href={item.href} className="btn-primary !min-h-8 !px-3 !py-1 text-xs">
              開啟獨立單據頁
            </Link>
          </div>
        </div>
      </aside>
    </div>
  );
}

export function CaseTrackingClientList({
  items,
  groupedByCategory,
}: {
  items: CompanyApprovalTrackingItem[];
  groupedByCategory: Array<{
    categoryKey: MyApplicationCategoryKey;
    categoryLabel: string;
    items: CompanyApprovalTrackingItem[];
  }>;
}) {
  const { tr } = useI18n();
  const [viewMode, setViewMode] = useState<'flat' | 'grouped'>('flat');
  const [sortState, setSortState] = useState<SortState>(null);
  const [selectedItem, setSelectedItem] = useState<CompanyApprovalTrackingItem | null>(null);
  const [detailCache, setDetailCache] = useState<Record<string, EmailApprovalDocumentSummary>>({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);

  function cycleSort(field: 'amount' | 'date') {
    setSortState((prev) => {
      if (!prev || prev.field !== field) return { field, dir: 'desc' };
      if (prev.dir === 'desc') return { field, dir: 'asc' };
      return null;
    });
  }

  function applySort(rows: CompanyApprovalTrackingItem[]) {
    if (!sortState) return rows;
    const copy = [...rows];
    copy.sort((a, b) => {
      if (sortState.field === 'amount') {
        const av = a.totalAmount ?? -1;
        const bv = b.totalAmount ?? -1;
        return sortState.dir === 'desc' ? bv - av : av - bv;
      }
      const ad = a.dateLabel || '';
      const bd = b.dateLabel || '';
      return sortState.dir === 'desc' ? bd.localeCompare(ad) : ad.localeCompare(bd);
    });
    return copy;
  }

  const orderedFlatItems = useMemo(
    () => applySort(items),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, sortState]
  );

  const activeNavPool = useMemo(() => {
    if (viewMode === 'flat') return orderedFlatItems;
    return groupedByCategory.flatMap((g) => applySort(g.items));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupedByCategory, orderedFlatItems, sortState, viewMode]);

  const activeIdx = useMemo(() => {
    if (!selectedItem) return -1;
    return activeNavPool.findIndex(
      (x) => x.id === selectedItem.id && x.formType === selectedItem.formType
    );
  }, [activeNavPool, selectedItem]);

  async function openDetail(item: CompanyApprovalTrackingItem) {
    setSelectedItem(item);
    const key = `${item.formType}:${item.id}`;
    if (item.detail || detailCache[key]) return;
    setLoadingKey(key);
    try {
      const fetched = await getTrackingDocumentDetailAction(item.formType, item.id);
      if (fetched) {
        setDetailCache((prev) => ({ ...prev, [key]: fetched }));
      }
    } finally {
      setLoadingKey(null);
    }
  }

  function stepDrawer(delta: -1 | 1) {
    if (!selectedItem || activeNavPool.length <= 1 || activeIdx < 0) return;
    const nextIdx = (activeIdx + delta + activeNavPool.length) % activeNavPool.length;
    const target = activeNavPool[nextIdx];
    if (target) void openDetail(target);
  }

  useEffect(() => {
    if (!selectedItem) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditingField =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (e.target as HTMLElement | null)?.isContentEditable;

      if (e.key === 'Escape') {
        setSelectedItem(null);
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

  function renderTable(rows: CompanyApprovalTrackingItem[]) {
    const sortedRows = applySort(rows);
    return (
      <>
        {/* Mobile Audit Card List (< 768px) */}
        <div className="space-y-2.5 md:hidden">
          {sortedRows.map((item) => {
            const rawStatusLabel = STATUS_LABELS[item.status] ?? item.status;
            const isSelected =
              selectedItem?.id === item.id && selectedItem.formType === item.formType;

            return (
              <article
                key={`mob-trk-${item.formType}-${item.id}`}
                onClick={() => void openDetail(item)}
                className={`rounded-card border bg-white p-3.5 shadow-card transition active:bg-slate-50/80 ${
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
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-td-blue-dark">
                      {tr(item.formLabel)} · {item.applicantName}
                      <span className="font-normal text-td-muted">（{item.departmentName}）</span>
                    </span>
                    <span className="font-mono tabular-nums text-td-muted">{item.dateLabel}</span>
                  </div>
                  <p className="line-clamp-2 text-sm leading-5 text-td-blue-dark">
                    {item.summary || '—'}
                  </p>
                </div>

                <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                  <div className="min-w-0 flex-1">
                    <CompactStepProgress
                      progress={item.progress}
                      currentNodeLabel={item.currentNodeLabel}
                      pendingNames={item.pendingApproverNames}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void openDetail(item);
                    }}
                    className="inline-flex h-8 shrink-0 items-center rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs font-semibold text-td-blue-dark active:bg-slate-50"
                  >
                    稽核明細
                  </button>
                </div>
              </article>
            );
          })}
        </div>

        {/* Desktop High-Density Audit Table (>= 768px) */}
        <div className="erp-table-wrap hidden md:block">
        <table className="erp-table">
          <thead>
            <tr>
              <th className="w-40">單號 / 類型</th>
              <th>摘要事由</th>
              <th className="w-36">申請部門 / 申請人</th>
              <th className="w-28">狀態</th>
              <th className="w-44">簽核進度</th>
              <th className="w-32 text-right">
                <button
                  type="button"
                  onClick={() => cycleSort('amount')}
                  className={`ml-auto inline-flex items-center justify-end gap-1 font-semibold transition hover:text-td-blue-dark ${
                    sortState?.field === 'amount' ? 'text-td-blue' : 'text-td-muted'
                  }`}
                >
                  <span>金額</span>
                  <span className="font-mono text-[10px] leading-none">
                    {sortState?.field === 'amount'
                      ? sortState.dir === 'desc'
                        ? '↓'
                        : '↑'
                      : '↕'}
                  </span>
                </button>
              </th>
              <th className="w-28">
                <button
                  type="button"
                  onClick={() => cycleSort('date')}
                  className={`inline-flex items-center gap-1 font-semibold transition hover:text-td-blue-dark ${
                    sortState?.field === 'date' ? 'text-td-blue' : 'text-td-muted'
                  }`}
                >
                  <span>申請日期</span>
                  <span className="font-mono text-[10px] leading-none">
                    {sortState?.field === 'date'
                      ? sortState.dir === 'desc'
                        ? '↓'
                        : '↑'
                      : '↕'}
                  </span>
                </button>
              </th>
              <th className="w-36 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((item) => {
              const rawStatusLabel = STATUS_LABELS[item.status] ?? item.status;
              const isSelected =
                selectedItem?.id === item.id && selectedItem.formType === item.formType;

              return (
                <tr
                  key={`${item.formType}-${item.id}`}
                  onClick={() => void openDetail(item)}
                  className={`cursor-pointer ${isSelected ? '!bg-td-blue-light/55' : ''}`}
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
                  <td className="max-w-sm">
                    <p className="line-clamp-1 text-sm text-td-blue-dark">
                      {item.summary || '—'}
                    </p>
                    {item.procurementCaseNumber &&
                      item.procurementCaseNumber !== item.caseNumber && (
                        <Link
                          href={`/cases/${item.procurementCaseNumber}`}
                          onClick={(e) => e.stopPropagation()}
                          className="font-mono text-xs text-td-muted hover:text-td-blue hover:underline"
                        >
                          採購案號 {item.procurementCaseNumber}
                        </Link>
                      )}
                  </td>
                  <td>
                    <div className="flex flex-col text-xs">
                      <span className="font-semibold text-td-blue-dark">
                        {item.applicantName}
                      </span>
                      <span className="text-td-muted">{item.departmentName}</span>
                    </div>
                  </td>
                  <td>
                    <span className={STATUS_BADGE[item.status] ?? 'badge-withdrawn'}>
                      {tr(rawStatusLabel)}
                    </span>
                  </td>
                  <td>
                    <CompactStepProgress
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
                      <button
                        type="button"
                        onClick={() => void openDetail(item)}
                        className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs font-semibold text-td-blue-dark hover:bg-slate-50"
                      >
                        稽核明細
                      </button>
                      <QuickPrintButton href={item.href} size="sm" />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </>
    );
  }

  const activeDetailKey = selectedItem
    ? `${selectedItem.formType}:${selectedItem.id}`
    : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs font-medium text-td-muted">
          共 <strong className="font-mono font-semibold text-td-blue-dark">{items.length}</strong> 張單據
          <span className="hidden md:inline"> · 點擊任一列開啟右側單據稽核抽屜（↑/↓ 切換）</span>
          <span className="md:hidden"> · 點選卡片預覽稽核軌跡</span>
        </span>

        <div className="inline-flex rounded-md border border-[#CBD5E1] bg-white p-0.5">
          <button
            type="button"
            onClick={() => setViewMode('flat')}
            className={`rounded px-2.5 py-1 text-xs font-semibold transition ${
              viewMode === 'flat'
                ? 'bg-td-blue-light text-td-blue'
                : 'text-td-muted hover:text-td-blue-dark'
            }`}
          >
            時間排序總表
          </button>
          <button
            type="button"
            onClick={() => setViewMode('grouped')}
            className={`rounded px-2.5 py-1 text-xs font-semibold transition ${
              viewMode === 'grouped'
                ? 'bg-td-blue-light text-td-blue'
                : 'text-td-muted hover:text-td-blue-dark'
            }`}
          >
            依類別分組
          </button>
        </div>
      </div>

      {viewMode === 'flat' ? (
        renderTable(items)
      ) : (
        <div className="space-y-5">
          {groupedByCategory.map((group) => (
            <section key={group.categoryKey} className="space-y-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-td-blue-dark">
                  {group.categoryLabel}
                </h2>
                <span className="badge-withdrawn">{group.items.length} 筆</span>
              </div>
              {renderTable(group.items)}
            </section>
          ))}
        </div>
      )}

      {selectedItem && (
        <TrackingDetailDrawer
          item={selectedItem}
          detail={
            selectedItem.detail ??
            (activeDetailKey ? detailCache[activeDetailKey] ?? null : null)
          }
          loading={activeDetailKey !== null && loadingKey === activeDetailKey}
          activeIdx={activeIdx}
          totalCount={activeNavPool.length}
          onStep={stepDrawer}
          onClose={() => setSelectedItem(null)}
        />
      )}
    </div>
  );
}
