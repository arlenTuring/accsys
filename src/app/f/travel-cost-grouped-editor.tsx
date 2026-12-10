'use client';

import { useMemo, useRef } from 'react';
import { inputCls, Req } from '@/app/components/form-fields';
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
  const blockRefs = useRef<Record<string, HTMLDivElement | null>>({});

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

  const rows = value.rows ?? [];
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
  const totalMeaningfulItems = grouped.groups.reduce((acc, g) => acc + g.itemCount, 0);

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
    requestAnimationFrame(() => {
      blockRefs.current[category]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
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
    <div className="space-y-4">
      {/* 1. 圖 1 風格：各類別費用統計總表（橫向一覽 + 報支總額） */}
      <div className="rounded-lg border border-td-border bg-[#FAFBFD] p-3.5">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-block h-3.5 w-1 rounded-full bg-td-blue" />
            <h3 className="text-xs font-semibold tracking-wide text-td-blue-dark">
              各類別費用統計總表（點擊類別可直接跳轉或新增明細）
            </h3>
          </div>
          <span className="text-xs text-td-muted">
            已填寫 <strong className="font-mono tabular-nums text-td-blue-dark">{totalMeaningfulItems}</strong> 筆費用明細
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse bg-white text-sm">
            <thead>
              <tr className="bg-[#EEF4FF] text-xs font-semibold text-td-blue-dark">
                {grouped.groups.map((g) => (
                  <th
                    key={g.category}
                    className="border border-[#CBD5E1] px-3 py-2 text-center whitespace-nowrap"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (g.entries.length === 0) {
                          addRowToCategory(g.category);
                        } else {
                          blockRefs.current[g.category]?.scrollIntoView({
                            behavior: 'smooth',
                            block: 'nearest',
                          });
                        }
                      }}
                      className="inline-flex items-center gap-1 hover:text-td-blue hover:underline"
                      title={g.entries.length === 0 ? `點擊新增「${g.category}」明細` : `跳至「${g.category}」區塊`}
                    >
                      <span>{g.category}</span>
                      {g.itemCount > 0 && (
                        <span className="rounded-full bg-td-blue/10 px-1.5 py-0.2 text-[10px] font-semibold text-td-blue tabular-nums">
                          {g.itemCount}
                        </span>
                      )}
                    </button>
                  </th>
                ))}
                <th className="border border-[#CBD5E1] bg-td-blue-light px-3.5 py-2 text-center font-bold text-td-blue-dark whitespace-nowrap">
                  報支總額 (NT$)
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                {grouped.groups.map((g) => (
                  <td
                    key={g.category}
                    className={`border border-[#CBD5E1] px-3 py-2.5 text-center font-mono tabular-nums whitespace-nowrap ${
                      g.subtotalCents > 0
                        ? 'font-semibold text-td-blue-dark'
                        : 'text-slate-400'
                    }`}
                  >
                    {amountText(g.subtotalNumber)}
                  </td>
                ))}
                <td className="border border-[#CBD5E1] bg-td-blue-light/40 px-3.5 py-2.5 text-center font-mono text-base font-bold tabular-nums text-td-blue-dark whitespace-nowrap">
                  NT$ {amountText(grouped.grandTotalNumber)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {advanceCents > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center justify-end gap-x-4 gap-y-1 border-t border-slate-200/80 pt-2 text-xs">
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

      {/* 2. 依各費用類別切開之獨立填報區塊 */}
      <div className="space-y-3">
        {grouped.groups.map((group) => {
          const { category, meta, entries, subtotalCents, subtotalNumber } = group;
          const hasEntries = entries.length > 0;

          return (
            <div
              key={category}
              ref={(el) => {
                blockRefs.current[category] = el;
              }}
              className={`rounded-lg border transition-colors ${
                hasEntries
                  ? 'border-td-border bg-white shadow-sm'
                  : 'border-slate-200/90 bg-slate-50/60 hover:border-slate-300'
              }`}
            >
              {/* 類別區塊標題與小計列 */}
              <div
                className={`flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 ${
                  hasEntries ? 'border-b border-slate-200/80 bg-[#F8FAFC]' : ''
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-td-blue-dark">{category}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                        hasEntries
                          ? 'bg-td-blue-light text-td-blue'
                          : 'bg-slate-200/70 text-slate-500'
                      }`}
                    >
                      {entries.length} 筆
                    </span>
                    <span className="text-xs text-td-muted">{meta.subtitle}</span>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="text-right text-xs">
                    <span className="text-td-muted">{category}小計：</span>
                    <span
                      className={`font-mono text-sm tabular-nums ${
                        subtotalCents > 0
                          ? 'font-bold text-td-blue-dark'
                          : 'font-medium text-slate-400'
                      }`}
                    >
                      NT$ {amountText(subtotalNumber)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => addRowToCategory(category)}
                    disabled={rows.length >= maxRows}
                    className="btn-secondary !px-2.5 !py-1 !text-xs disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    + 新增{category}
                  </button>
                </div>
              </div>

              {/* 該類別明細表格（無資料時自動自然收合，不撐高空白） */}
              {hasEntries && (
                <div className="overflow-x-auto p-3">
                  <table className="w-full min-w-[780px] border-collapse text-sm">
                    <thead>
                      <tr className="bg-slate-50 text-xs text-td-muted">
                        <th className="w-9 border border-td-border px-2 py-1.5 text-center font-semibold">#</th>
                        <th className="w-36 border border-td-border px-2.5 py-1.5 text-left font-semibold">
                          日期<Req />
                        </th>
                        {meta.hasRoute && (
                          <>
                            <th className="w-28 border border-td-border px-2.5 py-1.5 text-left font-semibold">
                              起站／起點
                            </th>
                            <th className="w-28 border border-td-border px-2.5 py-1.5 text-left font-semibold">
                              迄站／迄點
                            </th>
                          </>
                        )}
                        {meta.hasMileage && (
                          <th className="w-24 border border-td-border px-2.5 py-1.5 text-right font-semibold">
                            里程 (km)
                          </th>
                        )}
                        <th className="min-w-[13rem] border border-td-border px-2.5 py-1.5 text-left font-semibold">
                          備註說明<Req />
                        </th>
                        <th className="w-28 border border-td-border px-2.5 py-1.5 text-left font-semibold">
                          幣別<Req />
                        </th>
                        <th className="w-28 border border-td-border px-2.5 py-1.5 text-right font-semibold">
                          原幣金額<Req />
                        </th>
                        <th className="w-24 border border-td-border px-2.5 py-1.5 text-right font-semibold">
                          匯率
                        </th>
                        <th className="w-28 border border-td-border px-2.5 py-1.5 text-right font-semibold">
                          新臺幣金額
                        </th>
                        <th className="w-28 border border-td-border px-2 py-1.5 text-center font-semibold">
                          移至類別／刪除
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map((entry, localIdx) => {
                        const r = entry.row;
                        const cur = String(r.currency ?? BASE_CURRENCY) || BASE_CURRENCY;
                        const isTwd = cur === BASE_CURRENCY;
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
                            <td className="border border-td-border px-2 py-2 text-center font-mono text-xs text-td-muted tabular-nums">
                              {localIdx + 1}
                            </td>
                            <td className="border border-td-border px-2 py-1.5">
                              <input
                                type="date"
                                value={String(r.expenseDate ?? '')}
                                onChange={(e) => updateRowAt(entry.originalIndex, { expenseDate: e.target.value })}
                                className={`${cellInput} ${errDate ? '!border-red-500' : ''}`}
                                aria-label={`${category}第 ${localIdx + 1} 列日期`}
                              />
                              {errDate && <p className="mt-0.5 text-[11px] text-red-600">{errDate}</p>}
                            </td>

                            {meta.hasRoute && (
                              <>
                                <td className="border border-td-border px-2 py-1.5">
                                  <input
                                    type="text"
                                    value={String(r.fromStation ?? '')}
                                    onChange={(e) => updateRowAt(entry.originalIndex, { fromStation: e.target.value })}
                                    placeholder="起站"
                                    className={`${cellInput} ${errFrom ? '!border-red-500' : ''}`}
                                    aria-label={`${category}第 ${localIdx + 1} 列起站`}
                                  />
                                  {errFrom && <p className="mt-0.5 text-[11px] text-red-600">{errFrom}</p>}
                                </td>
                                <td className="border border-td-border px-2 py-1.5">
                                  <input
                                    type="text"
                                    value={String(r.toStation ?? '')}
                                    onChange={(e) => updateRowAt(entry.originalIndex, { toStation: e.target.value })}
                                    placeholder="迄站"
                                    className={`${cellInput} ${errTo ? '!border-red-500' : ''}`}
                                    aria-label={`${category}第 ${localIdx + 1} 列迄站`}
                                  />
                                  {errTo && <p className="mt-0.5 text-[11px] text-red-600">{errTo}</p>}
                                </td>
                              </>
                            )}

                            {meta.hasMileage && (
                              <td className="border border-td-border px-2 py-1.5">
                                <input
                                  type="number"
                                  min="0"
                                  step="0.1"
                                  inputMode="decimal"
                                  value={String(r.mileage ?? '')}
                                  onChange={(e) => updateRowAt(entry.originalIndex, { mileage: e.target.value })}
                                  placeholder="0"
                                  className={`${cellInput} text-right font-mono tabular-nums ${errMileage ? '!border-red-500' : ''}`}
                                  aria-label={`${category}第 ${localIdx + 1} 列里程`}
                                />
                                {errMileage && <p className="mt-0.5 text-[11px] text-red-600">{errMileage}</p>}
                              </td>
                            )}

                            <td className="border border-td-border px-2 py-1.5">
                              <input
                                type="text"
                                value={String(r.summary ?? '')}
                                onChange={(e) => updateRowAt(entry.originalIndex, { summary: e.target.value })}
                                placeholder={meta.summaryPlaceholder}
                                className={`${cellInput} ${errSummary ? '!border-red-500' : ''}`}
                                aria-label={`${category}第 ${localIdx + 1} 列備註說明`}
                              />
                              {errSummary && <p className="mt-0.5 text-[11px] text-red-600">{errSummary}</p>}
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
                                className={cellInput}
                                aria-label={`${category}第 ${localIdx + 1} 列幣別`}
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
                                aria-label={`${category}第 ${localIdx + 1} 列原幣金額`}
                              />
                              {errAmount && <p className="mt-0.5 text-[11px] text-red-600">{errAmount}</p>}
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
                                className={`${cellInput} text-right font-mono tabular-nums disabled:!bg-slate-100 disabled:text-slate-400 ${
                                  errRate ? '!border-red-500' : ''
                                }`}
                                aria-label={`${category}第 ${localIdx + 1} 列匯率`}
                              />
                              {errRate && <p className="mt-0.5 text-[11px] text-red-600">{errRate}</p>}
                            </td>

                            <td className="border border-td-border bg-slate-50/50 px-2.5 py-2 text-right font-mono text-sm font-semibold tabular-nums text-td-blue-dark whitespace-nowrap">
                              {entry.twdCents === null ? (
                                <span className="text-slate-400">—</span>
                              ) : (
                                `NT$ ${amountText(centsToNumber(entry.twdCents))}`
                              )}
                              {errTwd && <p className="mt-0.5 font-sans text-[11px] font-normal text-red-600">{errTwd}</p>}
                            </td>

                            <td className="border border-td-border px-2 py-1.5">
                              <div className="flex items-center justify-center gap-1">
                                <select
                                  value={category}
                                  onChange={(e) => {
                                    const nextCat = e.target.value;
                                    const nextMeta = getTravelCategoryMeta(nextCat);
                                    updateRowAt(entry.originalIndex, {
                                      category: nextCat,
                                      ...(nextMeta.hasRoute ? {} : { fromStation: '', toStation: '' }),
                                      ...(nextMeta.hasMileage ? {} : { mileage: '' }),
                                    });
                                  }}
                                  className="rounded border border-slate-200 bg-white px-1.5 py-1 text-xs text-td-muted hover:border-td-blue focus:border-td-blue focus:outline-none"
                                  title="變更此筆費用所屬類別"
                                  aria-label={`變更${category}第 ${localIdx + 1} 列類別`}
                                >
                                  {grouped.groups.map((g) => (
                                    <option key={g.category} value={g.category}>
                                      {g.category}
                                    </option>
                                  ))}
                                </select>
                                <TrashButton
                                  onClick={() => removeRowAt(entry.originalIndex)}
                                  disabled={false}
                                />
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-50 font-semibold">
                        <td
                          colSpan={
                            5 +
                            (meta.hasRoute ? 2 : 0) +
                            (meta.hasMileage ? 1 : 0)
                          }
                          className="border border-td-border px-3 py-2 text-right text-xs text-td-muted"
                        >
                          {category}小計（共 {entries.length} 筆）
                        </td>
                        <td className="border border-td-border px-2.5 py-2 text-right font-mono text-sm font-bold tabular-nums text-td-blue-dark whitespace-nowrap">
                          NT$ {amountText(subtotalNumber)}
                        </td>
                        <td className="border border-td-border bg-slate-50" />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 3. 底部總額結算橫幅 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-td-blue/25 bg-td-blue-light/50 px-4 py-3">
        <div className="text-xs text-td-muted">
          所有類別加總（共 <strong className="font-mono tabular-nums text-td-blue-dark">{totalMeaningfulItems}</strong> 筆報支項目）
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
