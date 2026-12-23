import type { ReactNode } from 'react';
import Link from 'next/link';
import { formatAssetTransferTypeLabel } from '@/lib/asset-transfers/constants';
import { isDisplayOnly, isInternalColumn, type FieldDef, type FormSchema, type TableColumn } from '@/lib/custom-forms/schema';
import type { TableValue } from '@/lib/custom-forms/validate';
import { centsToNumber } from '@/lib/money';
import {
  CURRENCY_LABELS,
  getTravelCategoryMeta,
  TRAVEL_COST_CATEGORIES,
} from '@/lib/travel-expenses/constants';
import { groupTravelCostRows } from '@/lib/travel-expenses/grouping';
import { FinanceCell } from './finance-cell';

const SPAN: Record<1 | 2 | 3 | 4, string> = {
  1: 'md:col-span-1 print:col-span-1',
  2: 'md:col-span-2 print:col-span-2',
  3: 'md:col-span-3 print:col-span-3',
  4: 'md:col-span-4 print:col-span-4',
};

/** Whole amounts without decimals (like the other forms), otherwise always two: 35.50, not 35.5. */
export function amountText(v: unknown): string {
  const n = Number(v);
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
const money = (v: unknown, currency = 'NT$') => (v === null || v === undefined || v === '' ? '—' : `${currency} ${amountText(v)}`);

/** Currency label of a money / table field: the picked code when it has a currency field, else NT$. */
const currencyOf = (field: FieldDef, data: Record<string, unknown> | undefined) => {
  const code = field.currencyField ? data?.[field.currencyField] : undefined;
  return typeof code === 'string' && code ? code : 'NT$';
};
const day = (v: unknown) => (typeof v === 'string' && v ? v.replaceAll('-', '/') : '—');

function cellText(col: TableColumn, v: unknown, row: Record<string, unknown>, labels: Record<string, string>): string {
  if (v === null || v === undefined || v === '') return '—';
  if (col.type === 'employee' || col.type === 'asset' || col.type === 'budget_code') return labels[String(v)] ?? '（資料已移除）';
  if (col.type === 'money') {
    const code = col.currencyColumn ? row[col.currencyColumn] : undefined;
    return typeof code === 'string' && code ? `${code} ${amountText(v)}` : amountText(v);
  }
  if (col.type === 'date') return day(v);
  if (col.type === 'select') {
    return col.options?.find((o) => o.value === v)?.label ?? formatAssetTransferTypeLabel(String(v));
  }
  return String(v);
}

/** One stored value as display text (unknown option codes fall back through canonical asset-transfer alias labels). */
export function fieldText(field: FieldDef, v: unknown, labels: Record<string, string>, data?: Record<string, unknown>): ReactNode {
  switch (field.type) {
    case 'money':
      return money(v, currencyOf(field, data));
    case 'date':
      return day(v);
    case 'datetime':
      return typeof v === 'string' && v ? v.replace('T', ' ').replaceAll('-', '/') : '—';
    case 'select':
    case 'radio':
      return (
        field.options.find((o) => o.value === v)?.label ??
        (v ? formatAssetTransferTypeLabel(String(v)) : '—')
      );
    case 'checkboxes': {
      const list = Array.isArray(v) ? v : [];
      return list.length
        ? list
            .map(
              (x) =>
                field.options.find((o) => o.value === x)?.label ??
                formatAssetTransferTypeLabel(String(x))
            )
            .join('、')
        : '—';
    }
    case 'boolean':
      return v === true ? field.trueLabel : field.falseLabel;
    case 'employee':
    case 'department':
    case 'budget_code':
    case 'project':
    case 'supplier':
    case 'asset':
      return typeof v === 'string' && v ? (labels[v] ?? '（資料已移除）') : '—';
    case 'source':
      return typeof v === 'string' && v ? (
        <Link href={`/f/_/${v}`} className="text-td-blue hover:underline print:no-underline">
          {labels[v] ?? '（資料已移除）'}
        </Link>
      ) : (
        '—'
      );
    case 'number':
      return v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 4 });
    default:
      return typeof v === 'string' && v ? v : '—';
  }
}

function columnCellClass(col: TableColumn): string {
  if (col.type === 'money' || col.type === 'number') {
    return 'min-w-[5.25rem] print:min-w-0 whitespace-nowrap print:whitespace-normal text-right font-mono tabular-nums';
  }
  if (col.type === 'date') {
    return 'min-w-[6.5rem] print:min-w-0 whitespace-nowrap print:whitespace-normal';
  }
  if (col.type === 'select') {
    return 'min-w-[8.5rem] max-w-[14rem] print:min-w-0 print:max-w-none break-words';
  }
  if (col.type === 'employee' || col.type === 'asset' || col.type === 'budget_code') {
    return 'min-w-[9rem] max-w-[16rem] print:min-w-0 print:max-w-none break-words';
  }
  if (
    (col.maxLength !== undefined && col.maxLength <= 60) ||
    /^(code|itemCode|accountNumber|rowOrigin|unit|currency|taxType)$/i.test(col.id)
  ) {
    return 'min-w-[5.5rem] print:min-w-0 whitespace-nowrap print:whitespace-normal';
  }
  return 'min-w-[16rem] max-w-[26rem] print:min-w-0 print:max-w-none whitespace-pre-wrap break-words';
}

function orderDisplayColumns(columns: TableColumn[]): TableColumn[] {
  // For wide monthly budget tables (m1..m12), surface core summary columns on the left before the 12 monthly breakdown columns
  const hasMonthly = columns.some((c) => c.id === 'm1') && columns.some((c) => c.id === 'annualBudgetAmount');
  if (!hasMonthly) return columns;
  const frontOrder = [
    'code',
    'category',
    'description',
    'annualBudgetAmount',
    'prevApprovedBudget',
    'prevActualAmount',
  ];
  const byId = new Map(columns.map((c) => [c.id, c]));
  const front = frontOrder
    .map((id) => byId.get(id))
    .filter((c): c is TableColumn => Boolean(c));
  const frontSet = new Set(front.map((c) => c.id));
  const rest = columns.filter((c) => !frontSet.has(c.id));
  return [...front, ...rest];
}

function isTravelCostTableField(field: Extract<FieldDef, { type: 'table' }>): boolean {
  if (field.id !== 'costItems') return false;
  const colIds = new Set(field.columns.map((c) => c.id));
  return colIds.has('expenseDate') && colIds.has('category') && colIds.has('twdAmount');
}

function TravelCostGroupedView({
  field,
  value,
  data,
}: {
  field: Extract<FieldDef, { type: 'table' }>;
  value: TableValue | undefined;
  data: Record<string, unknown>;
}) {
  const rows = value?.rows ?? [];
  if (rows.length === 0) return <p className="text-sm text-td-muted">—</p>;

  const catCol = field.columns.find((c) => c.id === 'category' && c.type === 'select');
  const configuredCats = (catCol?.options ?? []).map((o) => o.value.trim()).filter(Boolean);
  const grouped = groupTravelCostRows(rows, {
    primaryCategories: configuredCats.length > 0 ? configuredCats : TRAVEL_COST_CATEGORIES,
  });

  const totalNum =
    value?.total !== null && value?.total !== undefined && value?.total !== ''
      ? Number(value.total)
      : grouped.grandTotalNumber;
  const advanceNum = Number(data.advanceAmount ?? 0) || 0;
  const netBalance = totalNum - advanceNum;
  const totalTagColumns = Math.max(
    1,
    grouped.sections.reduce((acc, s) => acc + Math.max(1, s.tagGroups.length), 0)
  );
  const tagColWidthPct = `${(81 / totalTagColumns).toFixed(2)}%`;

  return (
    <div className="space-y-4">
      {/* 各類別費用統計總表（等寬欄位 + 兩大類別群組 + 6 個細項標籤 + 報支總額） */}
      <div className="rounded-lg border border-td-border bg-[#FAFBFD] p-3 print:p-2">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold text-td-blue-dark">各類別費用統計總表</span>
          <span className="text-xs text-td-muted">共 {rows.length} 筆報支明細</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[600px] table-fixed print:min-w-0 border-collapse bg-white text-sm">
            <colgroup>
              {grouped.sections.flatMap((sec) =>
                sec.tagGroups.map((g) => (
                  <col key={g.category} style={{ width: tagColWidthPct }} />
                ))
              )}
              <col style={{ width: '19%' }} />
            </colgroup>
            <thead>
              <tr className="bg-[#E6EEFF] text-xs font-semibold text-td-blue-dark">
                {grouped.sections.map((sec) => (
                  <th
                    key={sec.key}
                    colSpan={Math.max(1, sec.tagGroups.length)}
                    className="border border-td-border-strong border-r-2 border-r-[#94A3B8]/60 px-2.5 py-1.5 text-center whitespace-nowrap"
                  >
                    <span className="font-bold">{sec.label}</span>
                    <span className="ml-1.5 rounded bg-white/85 px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-td-blue-dark">
                      NT$ {amountText(sec.subtotalNumber)}
                    </span>
                  </th>
                ))}
                <th
                  rowSpan={2}
                  className="border border-td-border-strong bg-td-blue-light px-3 py-1.5 text-center font-bold text-td-blue-dark whitespace-nowrap align-middle"
                >
                  報支總額 (NT$)
                </th>
              </tr>
              <tr className="bg-[#F3F7FF] text-xs font-semibold text-td-blue-dark">
                {grouped.sections.flatMap((sec) =>
                  sec.tagGroups.map((g, tgIdx) => {
                    const isSectionEnd = tgIdx === sec.tagGroups.length - 1;
                    return (
                      <th
                        key={g.category}
                        className={`border border-td-border-strong ${
                          isSectionEnd ? 'border-r-2 border-r-[#94A3B8]/60' : ''
                        } px-2.5 py-1.5 text-center whitespace-nowrap`}
                      >
                        {g.category}
                      </th>
                    );
                  })
                )}
              </tr>
            </thead>
            <tbody>
              <tr>
                {grouped.sections.flatMap((sec) =>
                  sec.tagGroups.map((g, tgIdx) => {
                    const isSectionEnd = tgIdx === sec.tagGroups.length - 1;
                    return (
                      <td
                        key={g.category}
                        className={`border border-td-border-strong ${
                          isSectionEnd ? 'border-r-2 border-r-[#94A3B8]/60' : ''
                        } px-2.5 py-2 text-center font-mono tabular-nums whitespace-nowrap ${
                          g.subtotalCents > 0 ? 'font-semibold text-td-blue-dark' : 'text-td-muted'
                        }`}
                      >
                        {amountText(g.subtotalNumber)}
                      </td>
                    );
                  })
                )}
                <td className="border border-td-border-strong bg-td-blue-light/40 px-3 py-2 text-center font-mono font-bold tabular-nums text-td-blue-dark whitespace-nowrap">
                  NT$ {amountText(totalNum)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 合併為兩大費用類別之明細表與小計 */}
      <div className="space-y-3">
        {grouped.activeSections.map((section) => {
          const showRoute =
            section.meta.hasRoute ||
            section.entries.some(
              (e) =>
                Boolean(String(e.row.fromStation ?? '').trim()) ||
                Boolean(String(e.row.toStation ?? '').trim())
            );
          const showMileage = section.entries.some((e) => {
            const m = String(e.row.mileage ?? '').trim();
            return m !== '' && Number(m) > 0;
          });

          return (
            <div
              key={section.key}
              className="rounded-lg border border-td-border bg-white overflow-hidden break-inside-avoid"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-td-border/80 bg-td-subtle px-3.5 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-td-blue-dark">{section.label}</span>
                  <span className="rounded bg-td-blue-light px-1.5 py-0.5 text-xs font-semibold text-td-blue tabular-nums">
                    {section.entries.length} 筆
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {section.tagGroups
                      .filter((tg) => tg.entries.length > 0)
                      .map((tg) => (
                        <span
                          key={tg.category}
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium ${tg.meta.badgeCls}`}
                        >
                          <span>{tg.category}</span>
                          <span className="font-mono font-semibold tabular-nums">{tg.entries.length}</span>
                        </span>
                      ))}
                  </div>
                </div>
                <div className="text-xs">
                  <span className="text-td-muted">{section.label}小計：</span>
                  <span className="font-mono text-sm font-bold tabular-nums text-td-blue-dark">
                    NT$ {amountText(section.subtotalNumber)}
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] print:min-w-0 border-collapse text-sm">
                  <thead>
                    <tr className="bg-td-subtle text-xs text-td-muted">
                      <th className="w-9 border-b border-r border-td-border px-2 py-1.5 text-center font-semibold">#</th>
                      <th className="w-24 border-b border-r border-td-border px-2.5 py-1.5 text-center font-semibold whitespace-nowrap">項目</th>
                      <th className="w-28 border-b border-r border-td-border px-2.5 py-1.5 text-left font-semibold">日期</th>
                      {showRoute && (
                        <>
                          <th className="w-24 border-b border-r border-td-border px-2.5 py-1.5 text-left font-semibold">起站</th>
                          <th className="w-24 border-b border-r border-td-border px-2.5 py-1.5 text-left font-semibold">迄站</th>
                        </>
                      )}
                      {showMileage && (
                        <th className="w-20 border-b border-r border-td-border px-2.5 py-1.5 text-right font-semibold">里程</th>
                      )}
                      <th className="border-b border-r border-td-border px-2.5 py-1.5 text-left font-semibold">備註說明</th>
                      <th className="w-20 border-b border-r border-td-border px-2.5 py-1.5 text-center font-semibold">幣別</th>
                      <th className="w-24 border-b border-r border-td-border px-2.5 py-1.5 text-right font-semibold">原幣金額</th>
                      <th className="w-16 border-b border-r border-td-border px-2.5 py-1.5 text-right font-semibold">匯率</th>
                      <th className="w-28 border-b border-td-border px-2.5 py-1.5 text-right font-semibold">新臺幣金額</th>
                    </tr>
                  </thead>
                  <tbody>
                    {section.entries.map((entry, idx) => {
                      const r = entry.row;
                      const rowMeta = getTravelCategoryMeta(entry.category);
                      const curCode = String(r.currency ?? 'TWD') || 'TWD';
                      const curLabel = CURRENCY_LABELS[curCode] ?? curCode;
                      const rowTwd =
                        entry.twdCents !== null
                          ? centsToNumber(entry.twdCents)
                          : Number(r.twdAmount ?? 0);

                      return (
                        <tr key={idx} className="align-middle">
                          <td className="border-t border-r border-td-border px-2 py-1.5 text-center font-mono text-xs text-td-muted tabular-nums">
                            {idx + 1}
                          </td>
                          <td className="border-t border-r border-td-border px-2 py-1.5 text-center whitespace-nowrap">
                            <span
                              className={`inline-block rounded border px-1.5 py-0.5 text-xs font-medium ${rowMeta.badgeCls}`}
                            >
                              {entry.category}
                            </span>
                          </td>
                          <td className="border-t border-r border-td-border px-2.5 py-1.5 whitespace-nowrap">
                            {day(r.expenseDate)}
                          </td>
                          {showRoute && (
                            <>
                              <td className="border-t border-r border-td-border px-2.5 py-1.5">
                                {String(r.fromStation ?? '').trim() || '—'}
                              </td>
                              <td className="border-t border-r border-td-border px-2.5 py-1.5">
                                {String(r.toStation ?? '').trim() || '—'}
                              </td>
                            </>
                          )}
                          {showMileage && (
                            <td className="border-t border-r border-td-border px-2.5 py-1.5 text-right font-mono tabular-nums">
                              {String(r.mileage ?? '').trim() && Number(r.mileage) > 0
                                ? `${Number(r.mileage)} km`
                                : '—'}
                            </td>
                          )}
                          <td className="border-t border-r border-td-border px-2.5 py-1.5 whitespace-pre-wrap break-words">
                            {String(r.summary ?? '').trim() || '—'}
                          </td>
                          <td className="border-t border-r border-td-border px-2.5 py-1.5 text-center whitespace-nowrap">
                            {curLabel}
                          </td>
                          <td className="border-t border-r border-td-border px-2.5 py-1.5 text-right font-mono tabular-nums whitespace-nowrap">
                            {amountText(r.amount)}
                          </td>
                          <td className="border-t border-r border-td-border px-2.5 py-1.5 text-right font-mono tabular-nums whitespace-nowrap">
                            {curCode === 'TWD' ? '—' : Number(r.exchangeRate ?? 1)}
                          </td>
                          <td className="border-t border-td-border px-2.5 py-1.5 text-right font-mono font-medium tabular-nums text-td-blue-dark whitespace-nowrap">
                            {amountText(rowTwd)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-td-subtle font-semibold">
                      <td
                        colSpan={7 + (showRoute ? 2 : 0) + (showMileage ? 1 : 0)}
                        className="border-t border-r border-td-border px-3 py-1.5 text-right text-xs text-td-muted"
                      >
                        {section.label}小計（共 {section.entries.length} 筆）
                      </td>
                      <td className="border-t border-td-border px-2.5 py-1.5 text-right font-mono font-bold tabular-nums text-td-blue-dark whitespace-nowrap">
                        NT$ {amountText(section.subtotalNumber)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          );
        })}
      </div>

      {/* 底部最終總額與預支沖抵彙總 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-td-blue/25 bg-td-blue-light/50 px-4 py-2.5 break-inside-avoid">
        <span className="text-xs font-medium text-td-muted">
          共 {grouped.activeSections.length} 大費用類別、{rows.length} 筆明細
        </span>
        <div className="flex flex-wrap items-baseline gap-4">
          {advanceNum > 0 && (
            <span className="text-xs text-td-muted">
              已預支 <strong className="font-mono tabular-nums text-td-blue-dark">NT$ {amountText(advanceNum)}</strong>
              {' · '}
              {netBalance >= 0 ? (
                <strong className="text-td-blue">
                  扣除預支後應補發 <span className="font-mono tabular-nums">NT$ {amountText(netBalance)}</span>
                </strong>
              ) : (
                <strong className="text-amber-700">
                  扣除預支後應退還 <span className="font-mono tabular-nums">NT$ {amountText(Math.abs(netBalance))}</span>
                </strong>
              )}
            </span>
          )}
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-semibold text-td-blue-dark">差旅報支總額</span>
            <span className="font-mono text-base font-bold tabular-nums text-td-blue-dark">
              NT$ {amountText(totalNum)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function TableView({
  field,
  value,
  currency,
  labels,
  financeEdit,
}: {
  field: Extract<FieldDef, { type: 'table' }>;
  value: TableValue | undefined;
  currency: string;
  labels: Record<string, string>;
  financeEdit?: string;
}) {
  const rows = value?.rows ?? [];
  if (rows.length === 0) return <p className="text-sm text-td-muted">—</p>;
  const displayCols = orderDisplayColumns(field.columns.filter((c) => !isInternalColumn(c)));
  const totalIndex = field.totalColumn ? displayCols.findIndex((c) => c.id === field.totalColumn) : -1;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-max border-collapse text-sm">
        <thead>
          <tr className="bg-td-subtle text-xs text-td-muted">
            <th className="w-10 border border-td-border px-2.5 py-2 text-center font-semibold whitespace-nowrap">#</th>
            {displayCols.map((c) => (
              <th
                key={c.id}
                className={`border border-td-border px-2.5 py-2 font-semibold whitespace-nowrap ${
                  c.type === 'money' || c.type === 'number' ? 'text-right' : 'text-left'
                }`}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="align-middle">
              <td className="border border-td-border px-2.5 py-2 text-center whitespace-nowrap text-td-muted">{i + 1}</td>
              {displayCols.map((c) => (
                <td key={c.id} className={`border border-td-border px-2.5 py-2 ${columnCellClass(c)}`}>
                  {c.financeFill && financeEdit ? (
                    <FinanceCell submissionId={financeEdit} table={field.id} row={i} column={c.id} value={String(r[c.id] ?? '')} maxLength={c.maxLength ?? 500} />
                  ) : (
                    cellText(c, r[c.id], r, labels)
                  )}
                </td>
              ))}
            </tr>
          ))}
          {totalIndex >= 0 && (
            <tr className="bg-td-subtle font-semibold">
              <td colSpan={totalIndex + 1} className="border border-td-border px-3 py-2 text-right whitespace-nowrap">
                合計
              </td>
              <td className="border border-td-border px-2.5 py-2 text-right whitespace-nowrap tabular-nums">
                {displayCols[totalIndex].type === 'money' ? money(value?.total, currency) : String(value?.total ?? '—')}
              </td>
              {totalIndex < displayCols.length - 1 && <td colSpan={displayCols.length - totalIndex - 1} className="border border-td-border" />}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Read-only fields of a submission; fields that were hidden when it was submitted have no value and are skipped.
 * `financeEdit` (submission id): finance-filled columns become editable.
 */
export function SubmissionFields({
  schema,
  data,
  labels,
  financeEdit,
}: {
  schema: FormSchema;
  data: Record<string, unknown>;
  labels: Record<string, string>;
  financeEdit?: string;
}) {
  return (
    <>
      {schema.sections.map((section) => {
        const fields = section.fields.filter((f) => !isDisplayOnly(f) && f.id in data);
        if (fields.length === 0) return null;
        return (
          <section key={section.id} className="card">
            {section.title && (
              <div className="mb-3.5 border-b border-td-line pb-2 print:mb-1.5 print:pb-1">
                <h2 className="border-l-[3px] border-td-blue pl-2.5 text-sm font-semibold text-td-blue-dark print:text-xs">
                  {section.title}
                </h2>
              </div>
            )}
            <dl className="grid gap-3 md:grid-cols-4 print:grid-cols-4 print:gap-1.5">
              {fields.map((f) => (
                <div
                  key={f.id}
                  className={`${SPAN[f.type === 'table' ? 4 : f.width]} ${
                    f.type === 'table'
                      ? 'pt-1'
                      : 'rounded-md border border-td-border/80 bg-[#FAFBFD] px-3 py-2'
                  }`}
                >
                  <dt className="text-xs font-semibold text-td-muted">{f.label}</dt>
                  <dd
                    className={`mt-1 text-sm text-td-blue-dark ${
                      f.type === 'table'
                        ? ''
                        : f.type === 'money' || f.type === 'number'
                          ? 'font-mono font-semibold tabular-nums'
                          : 'whitespace-pre-wrap break-words'
                    }`}
                  >
                    {f.type === 'table' ? (
                      isTravelCostTableField(f) ? (
                        <TravelCostGroupedView
                          field={f}
                          value={data[f.id] as TableValue | undefined}
                          data={data}
                        />
                      ) : (
                        <TableView
                          field={f}
                          value={data[f.id] as TableValue | undefined}
                          currency={currencyOf(f, data)}
                          labels={labels}
                          financeEdit={financeEdit}
                        />
                      )
                    ) : (
                      fieldText(f, data[f.id], labels, data)
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        );
      })}
    </>
  );
}
