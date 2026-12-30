'use client';

import { useMemo, useRef } from 'react';
import { inputCls, Req } from '@/app/components/form-fields';
import { TravelCostSummary } from '@/app/components/travel-cost-summary';
import { TrashButton } from '@/app/components/line-item-table';
import type { FieldDef } from '@/lib/custom-forms/schema';
import { isUntouchedRow, type TableValue } from '@/lib/custom-forms/validate';
import { BASE_CURRENCY } from '@/lib/exchange-rates';
import { centsToNumber, toCents, type Cents } from '@/lib/money';
import {
  getTravelCategoryMeta,
  MAX_TRAVEL_LINES,
  TRAVEL_COST_CATEGORIES,
  TRAVEL_CURRENCIES,
} from '@/lib/travel-expenses/constants';
import { groupTravelCostRows } from '@/lib/travel-expenses/grouping';
import { amountText } from './submission-fields';

type TableField = Extract<FieldDef, { type: 'table' }>;
type Row = Record<string, unknown>;

const cellInput = `${inputCls} !bg-white !px-2.5 !py-1.5 !text-sm`;
const cellSelect = `${inputCls} !bg-white !pl-2.5 !pr-7 !py-1.5 !text-sm`;

function parseAdvanceCents(raw: string): Cents {
  const trimmed = raw.replace(/,/g, '').trim();
  if (!trimmed) return 0 as Cents;
  try {
    const c = toCents(trimmed);
    return (c > 0 ? c : 0) as Cents;
  } catch {
    return 0 as Cents;
  }
}

export function TravelCostGroupedEditor({
  field,
  value,
  onChange,
  errors,
  advanceAmount = '0',
  tripStartDate = '',
}: {
  field: TableField;
  value: TableValue;
  onChange: (next: TableValue) => void;
  errors: Record<string, string>;
  advanceAmount?: string;
  tripStartDate?: string;
  tripEndDate?: string;
}) {
  const rowsRef = useRef<HTMLDivElement>(null);

  const configuredCategories = useMemo(() => {
    const catCol = field.columns.find((c) => c.id === 'category' && c.type === 'select');
    const opts = (catCol?.options ?? []).map((o) => o.value.trim()).filter(Boolean);
    return opts.length > 0 ? opts : [...TRAVEL_COST_CATEGORIES];
  }, [field.columns]);

  const currencyOptions = useMemo(() => {
    const curCol = field.columns.find((c) => c.id === 'currency' && c.type === 'select');
    const opts = curCol?.options ?? [];
    return opts.length > 0
      ? opts
      : TRAVEL_CURRENCIES.map((c) => ({ value: c.code, label: c.label }));
  }, [field.columns]);

  const rows = useMemo(() => value.rows ?? [], [value.rows]);
  const maxRows = field.maxRows || MAX_TRAVEL_LINES;

  const grouped = useMemo(
    () =>
      groupTravelCostRows(rows, {
        primaryCategories: configuredCategories,
        isUntouched: (r) => isUntouchedRow(field.columns, r),
      }),
    [rows, configuredCategories, field.columns]
  );

  const advanceCents = parseAdvanceCents(advanceAmount);
  const netBalanceNumber = centsToNumber((grouped.grandTotalCents - advanceCents) as Cents);
  const createBlankRowForCategory = (category: string): Row => ({
    expenseDate: tripStartDate || '',
    category,
    fromStation: '',
    toStation: '',
    mileage: '',
    summary: '',
    currency: BASE_CURRENCY,
    amount: '',
    exchangeRate: '',
  });

  const scrollToRows = () => {
    requestAnimationFrame(() => rowsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  };

  const addRowToCategory = (category: string) => {
    if (rows.length >= maxRows) return;
    const fresh = createBlankRowForCategory(category);

    // If the table only holds the initial untouched default row in another category, replace it cleanly
    if (
      rows.length === 1 &&
      isUntouchedRow(field.columns, rows[0]) &&
      String(rows[0].category ?? '') !== category
    ) {
      onChange({ ...value, rows: [fresh] });
    } else {
      onChange({ ...value, rows: [...rows, fresh] });
    }
    scrollToRows();
  };

  const updateRowAt = (originalIndex: number, patch: Partial<Row>) => {
    onChange({
      ...value,
      rows: rows.map((r, idx) => (idx === originalIndex ? { ...r, ...patch } : r)),
    });
  };

  const removeRowAt = (originalIndex: number) => {
    const nextRows = rows.filter((_, idx) => idx !== originalIndex);
    onChange({ ...value, rows: nextRows });
  };

  const cellErr = (touchedIndex: number | null, colId: string): string | undefined => {
    if (touchedIndex === null) return undefined;
    return errors[`${field.id}.${touchedIndex}.${colId}`];
  };

  return (
    <div className="w-full max-w-full min-w-0 space-y-4">
      <div className="max-w-full overflow-hidden rounded-lg border border-td-border bg-[#FAFBFD] p-3 sm:p-3.5">
        <TravelCostSummary
          grouped={grouped}
          onPick={(category, hasRows) => (hasRows ? scrollToRows() : addRowToCategory(category))}
        />

        {advanceCents > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center justify-end gap-x-4 gap-y-1 border-t border-td-border/80 pt-2 text-xs">
            <span className="text-td-muted">
              報支總額：<strong className="font-mono tabular-nums text-td-blue-dark">NT$ {amountText(grouped.grandTotalNumber)}</strong>
            </span>
            <span className="text-td-muted">
              減：預支金額 <strong className="font-mono tabular-nums text-td-blue-dark">NT$ {amountText(centsToNumber(advanceCents))}</strong>
            </span>
            {netBalanceNumber >= 0 ? (
              <span className="font-semibold text-td-blue">
                公司應補發：<span className="font-mono tabular-nums">NT$ {amountText(netBalanceNumber)}</span>
              </span>
            ) : (
              <span className="font-semibold text-amber-700">
                應退還公司：<span className="font-mono tabular-nums">NT$ {amountText(Math.abs(netBalanceNumber))}</span>
              </span>
            )}
          </div>
        )}
      </div>

      <div ref={rowsRef} className="max-w-full overflow-hidden rounded-lg border border-td-border bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2.5 bg-td-subtle px-3.5 py-3 sm:px-4">
          <span className="text-sm font-bold text-td-blue-dark">報支明細</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {configuredCategories.map((category) => (
              <button
                key={category}
                type="button"
                onClick={() => addRowToCategory(category)}
                disabled={rows.length >= maxRows}
                className="btn-secondary !px-2.5 !py-1 !text-xs whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50"
              >
                + {category}
              </button>
            ))}
          </div>
        </div>
        {grouped.entries.length > 0 && (
          <div className="w-full max-w-full overflow-x-auto p-2.5 sm:p-3">
            <table className="w-full min-w-[900px] border-collapse text-sm">
              <thead>
                <tr className="bg-td-subtle text-xs text-td-muted">
                  <th className="w-9 border border-td-border px-2 py-2 text-center font-semibold">#</th>
                  <th className="w-28 min-w-[6.75rem] border border-td-border px-2.5 py-2 text-left font-semibold whitespace-nowrap">
                    類別<Req />
                  </th>
                  <th className="w-44 min-w-[10.75rem] border border-td-border px-2.5 py-2 text-left font-semibold whitespace-nowrap">
                    日期<Req />
                  </th>
                  <th className="w-24 min-w-[5.75rem] border border-td-border px-2.5 py-2 text-left font-semibold whitespace-nowrap">
                    起站／起點
                  </th>
                  <th className="w-24 min-w-[5.75rem] border border-td-border px-2.5 py-2 text-left font-semibold whitespace-nowrap">
                    迄站／迄點
                  </th>
                  <th className="w-24 min-w-[5.5rem] border border-td-border px-2.5 py-2 text-right font-semibold whitespace-nowrap">
                      里程 (km)
                    </th>
                  <th className="min-w-[13rem] border border-td-border px-2.5 py-2 text-left font-semibold">
                    備註說明<Req />
                  </th>
                  <th className="w-28 min-w-[7rem] border border-td-border px-2.5 py-2 text-left font-semibold whitespace-nowrap">
                    幣別<Req />
                  </th>
                  <th className="w-28 min-w-[6.75rem] border border-td-border px-2.5 py-2 text-right font-semibold whitespace-nowrap">
                    原幣金額<Req />
                  </th>
                  <th className="w-20 min-w-[5rem] border border-td-border px-2.5 py-2 text-right font-semibold whitespace-nowrap">
                    匯率
                  </th>
                  <th className="w-28 min-w-[7.25rem] border border-td-border px-2.5 py-2 text-right font-semibold whitespace-nowrap">
                    新臺幣金額
                  </th>
                  <th className="w-11 border border-td-border px-2 py-2 text-center font-semibold whitespace-nowrap">
                    刪除
                  </th>
                </tr>
              </thead>
              <tbody>
                {grouped.entries.map((entry, localIdx) => {
                  const r = entry.row;
                  const rowCategory = entry.category;
                  const rowMeta = getTravelCategoryMeta(rowCategory);
                  const cur = String(r.currency ?? BASE_CURRENCY) || BASE_CURRENCY;
                  const isTwd = cur === BASE_CURRENCY;

                  const errCategory = cellErr(entry.touchedIndex, 'category');
                  const errDate = cellErr(entry.touchedIndex, 'expenseDate');
                  const errFrom = cellErr(entry.touchedIndex, 'fromStation');
                  const errTo = cellErr(entry.touchedIndex, 'toStation');
                  const errMileage = cellErr(entry.touchedIndex, 'mileage');
                  const errSummary = cellErr(entry.touchedIndex, 'summary');
                  const errAmount = cellErr(entry.touchedIndex, 'amount');
                  const errRate = cellErr(entry.touchedIndex, 'exchangeRate');
                  const errTwd = cellErr(entry.touchedIndex, 'twdAmount');

                  return (
                    <tr key={String(r.__rowId ?? entry.originalIndex)} className="align-top">
                      <td className="border border-td-border px-2 py-1.5 text-center align-middle font-mono text-xs text-td-muted tabular-nums">
                        {localIdx + 1}
                      </td>

                      <td className="border border-td-border px-2 py-1.5">
                        <select
                          value={rowCategory}
                          onChange={(e) => {
                            updateRowAt(entry.originalIndex, { category: e.target.value });
                          }}
                          className={`${cellSelect} ${rowMeta.selectCls} ${
                            errCategory ? '!border-red-500' : ''
                          }`}
                          aria-label={`明細第 ${localIdx + 1} 列類別`}
                          aria-required="true"
                          aria-invalid={Boolean(errCategory) || undefined}
                          aria-describedby={errCategory ? `travel-${entry.originalIndex}-category-error` : undefined}
                        >
                          {grouped.groups.map((g) => (
                            <option key={g.category} value={g.category}>
                              {g.category}
                            </option>
                          ))}
                        </select>
                        {errCategory && <p id={`travel-${entry.originalIndex}-category-error`} className="mt-0.5 text-xs text-red-600">{errCategory}</p>}
                      </td>

                      <td className="border border-td-border px-2 py-1.5">
                        <input
                          type="date"
                          value={String(r.expenseDate ?? '')}
                          onChange={(e) => updateRowAt(entry.originalIndex, { expenseDate: e.target.value })}
                          className={`${cellInput} ${errDate ? '!border-red-500' : ''}`}
                          aria-label={`明細第 ${localIdx + 1} 列日期`}
                          aria-required="true"
                          aria-invalid={Boolean(errDate) || undefined}
                          aria-describedby={errDate ? `travel-${entry.originalIndex}-date-error` : undefined}
                        />
                        {errDate && <p id={`travel-${entry.originalIndex}-date-error`} className="mt-0.5 text-xs text-red-600">{errDate}</p>}
                      </td>

                      <td className="border border-td-border px-2 py-1.5">
                        <input
                          type="text"
                          value={String(r.fromStation ?? '')}
                          onChange={(e) => updateRowAt(entry.originalIndex, { fromStation: e.target.value })}
                          placeholder="起站"
                          className={`${cellInput} ${errFrom ? '!border-red-500' : ''}`}
                          aria-label={`明細第 ${localIdx + 1} 列起站`}
                          aria-invalid={Boolean(errFrom) || undefined}
                          aria-describedby={errFrom ? `travel-${entry.originalIndex}-from-error` : undefined}
                        />
                        {errFrom && <p id={`travel-${entry.originalIndex}-from-error`} className="mt-0.5 text-xs text-red-600">{errFrom}</p>}
                      </td>
                      <td className="border border-td-border px-2 py-1.5">
                        <input
                          type="text"
                          value={String(r.toStation ?? '')}
                          onChange={(e) => updateRowAt(entry.originalIndex, { toStation: e.target.value })}
                          placeholder="迄站"
                          className={`${cellInput} ${errTo ? '!border-red-500' : ''}`}
                          aria-label={`明細第 ${localIdx + 1} 列迄站`}
                          aria-invalid={Boolean(errTo) || undefined}
                          aria-describedby={errTo ? `travel-${entry.originalIndex}-to-error` : undefined}
                        />
                        {errTo && <p id={`travel-${entry.originalIndex}-to-error`} className="mt-0.5 text-xs text-red-600">{errTo}</p>}
                      </td>

                      <td className="border border-td-border px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          step="0.1"
                          inputMode="decimal"
                          value={String(r.mileage ?? '')}
                          onChange={(e) => updateRowAt(entry.originalIndex, { mileage: e.target.value })}
                          placeholder="0"
                          title="私車公用油資補助里程 (km)"
                          className={`${cellInput} text-right font-mono tabular-nums ${
                            errMileage ? '!border-red-500' : ''
                          }`}
                          aria-label={`明細第 ${localIdx + 1} 列里程`}
                          aria-invalid={Boolean(errMileage) || undefined}
                          aria-describedby={errMileage ? `travel-${entry.originalIndex}-mileage-error` : undefined}
                        />
                        {errMileage && <p id={`travel-${entry.originalIndex}-mileage-error`} className="mt-0.5 text-xs text-red-600">{errMileage}</p>}
                      </td>

                      <td className="border border-td-border px-2 py-1.5">
                        <input
                          type="text"
                          value={String(r.summary ?? '')}
                          onChange={(e) => updateRowAt(entry.originalIndex, { summary: e.target.value })}
                          placeholder={rowMeta.summaryPlaceholder}
                          className={`${cellInput} ${errSummary ? '!border-red-500' : ''}`}
                          aria-label={`明細第 ${localIdx + 1} 列備註說明`}
                          aria-required="true"
                          aria-invalid={Boolean(errSummary) || undefined}
                          aria-describedby={errSummary ? `travel-${entry.originalIndex}-summary-error` : undefined}
                        />
                        {errSummary && <p id={`travel-${entry.originalIndex}-summary-error`} className="mt-0.5 text-xs text-red-600">{errSummary}</p>}
                      </td>

                      <td className="border border-td-border px-2 py-1.5">
                        <select
                          value={cur}
                          onChange={(e) =>
                            updateRowAt(entry.originalIndex, {
                              currency: e.target.value,
                              exchangeRate: e.target.value === BASE_CURRENCY ? '' : r.exchangeRate,
                            })
                          }
                          className={cellSelect}
                          aria-label={`明細第 ${localIdx + 1} 列幣別`}
                          aria-required="true"
                        >
                          {currencyOptions.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="border border-td-border px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          value={String(r.amount ?? '')}
                          onChange={(e) => updateRowAt(entry.originalIndex, { amount: e.target.value })}
                          placeholder="0"
                          className={`${cellInput} text-right font-mono tabular-nums ${errAmount ? '!border-red-500' : ''}`}
                          aria-label={`明細第 ${localIdx + 1} 列原幣金額`}
                          aria-required="true"
                          aria-invalid={Boolean(errAmount) || undefined}
                          aria-describedby={errAmount ? `travel-${entry.originalIndex}-amount-error` : undefined}
                        />
                        {errAmount && <p id={`travel-${entry.originalIndex}-amount-error`} className="mt-0.5 text-xs text-red-600">{errAmount}</p>}
                      </td>

                      <td className="border border-td-border px-2 py-1.5">
                        <input
                          type="number"
                          min="0"
                          step="0.0001"
                          inputMode="decimal"
                          value={isTwd ? '1' : String(r.exchangeRate ?? '')}
                          disabled={isTwd}
                          onChange={(e) => updateRowAt(entry.originalIndex, { exchangeRate: e.target.value })}
                          placeholder="匯率"
                          className={`${cellInput} text-right font-mono tabular-nums disabled:!bg-td-line disabled:text-td-muted ${
                            errRate ? '!border-red-500' : ''
                          }`}
                          aria-label={`明細第 ${localIdx + 1} 列匯率`}
                        />
                        {errRate && <p className="mt-0.5 text-xs text-red-600">{errRate}</p>}
                      </td>

                      <td className="border border-td-border bg-td-subtle/50 px-2.5 py-1.5 text-right align-middle font-mono text-sm font-semibold tabular-nums text-td-blue-dark whitespace-nowrap">
                        {entry.twdCents === null ? (
                          <span className="text-td-muted">—</span>
                        ) : (
                          `NT$ ${amountText(centsToNumber(entry.twdCents))}`
                        )}
                        {errTwd && <p className="mt-0.5 font-sans text-xs font-normal text-red-600">{errTwd}</p>}
                      </td>

                      <td className="border border-td-border px-2 py-1.5 text-center align-middle">
                        <TrashButton
                          onClick={() => removeRowAt(entry.originalIndex)}
                          disabled={false}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-td-blue/25 bg-td-blue-light/50 px-4 py-3">
        <div className="text-xs text-td-muted">
          共 <strong className="font-mono tabular-nums text-td-blue-dark">{grouped.itemCount}</strong> 筆
        </div>
        <div className="flex flex-wrap items-baseline gap-4">
          {advanceCents > 0 && (
            <span className="text-xs text-td-muted">
              已預支 <span className="font-mono font-semibold tabular-nums text-td-blue-dark">NT$ {amountText(centsToNumber(advanceCents))}</span>
              {' · '}
              {netBalanceNumber >= 0 ? (
                <span className="font-semibold text-td-blue">
                  應補發 <span className="font-mono tabular-nums">NT$ {amountText(netBalanceNumber)}</span>
                </span>
              ) : (
                <span className="font-semibold text-amber-700">
                  應退還 <span className="font-mono tabular-nums">NT$ {amountText(Math.abs(netBalanceNumber))}</span>
                </span>
              )}
            </span>
          )}
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-semibold text-td-blue-dark">差旅報支總額</span>
            <span className="font-mono text-lg font-bold tabular-nums text-td-blue-dark">
              NT$ {amountText(grouped.grandTotalNumber)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
