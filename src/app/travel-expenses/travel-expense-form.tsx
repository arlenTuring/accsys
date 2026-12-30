'use client';

import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Field, FieldRow, Req, inputCls, readOnlyCls } from '@/app/components/form-fields';
import { AddRowButton, TrashButton, cellInputCls, tdCls, thCls } from '@/app/components/line-item-table';
import { PendingFilesField } from '@/app/components/pending-files-field';
import { TwoTierBudgetSelect } from '@/app/components/two-tier-budget-select';
import { attachmentFieldLabel } from '@/lib/attachments/policy';
import { centsToNumber, toCents, type Cents } from '@/lib/money';
import { reviseTravelExpense, submitTravelExpense } from '@/lib/travel-expenses/actions';
import {
  getTravelCategoryMeta,
  MAX_TRAVEL_LINES,
  TRAVEL_COST_CATEGORIES,
  TRAVEL_CURRENCIES,
} from '@/lib/travel-expenses/constants';
import { TravelCostSummary } from '@/app/components/travel-cost-summary';
import { groupTravelCostRows } from '@/lib/travel-expenses/grouping';
import {
  isIsoDate,
  parseTravelExpenseInput,
  type TravelCostItemInput,
  type TravelExpenseInput,
  type TravelReportItemInput,
} from '@/lib/travel-expenses/validate';
import type { TravelBudgetOption } from '@/lib/travel-expenses/queries';

export type TravelExpenseFormMode =
  | { kind: 'create' }
  | { kind: 'update' | 'resubmit'; travelExpenseId: string; version: number; existingAttachmentCount: number };

const emptyReport = (tripDate = ''): TravelReportItemInput => ({ tripDate, location: '', itinerary: '', timeSlot: '' });
const emptyCost = (category = '車資', expenseDate = ''): TravelCostItemInput => ({
  expenseDate,
  category,
  fromStation: '',
  toStation: '',
  mileage: '',
  summary: '',
  currency: 'TWD',
  amount: '',
  exchangeRate: '',
});

const fmtMoney = (n: number) => n.toLocaleString('zh-TW', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const fmtDate = (iso: string) => iso.replaceAll('-', '/');

function isBlankCostRow(row: TravelCostItemInput): boolean {
  return (
    row.expenseDate.trim() === '' &&
    row.fromStation.trim() === '' &&
    row.toStation.trim() === '' &&
    row.mileage.trim() === '' &&
    row.summary.trim() === '' &&
    row.amount.trim() === '' &&
    row.exchangeRate.trim() === ''
  );
}

function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (d <= last && out.length < 50) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function TravelExpenseForm({
  applicantName,
  departmentName,
  formDate,
  budgetOptions,
  costCategories = TRAVEL_COST_CATEGORIES,
  mode,
  initial,
}: {
  applicantName: string;
  departmentName: string;
  formDate: string;
  budgetOptions: TravelBudgetOption[];
  costCategories?: readonly string[];
  mode: TravelExpenseFormMode;
  initial?: TravelExpenseInput;
}) {
  const router = useRouter();
  const rowsRef = useRef<HTMLDivElement>(null);

  const [budgetCodeId, setBudgetCodeId] = useState(initial?.budgetCodeId ?? budgetOptions[0]?.id ?? '');
  const [advanceAmount, setAdvanceAmount] = useState(initial?.advanceAmount ?? '0');
  const [tripStartDate, setTripStartDate] = useState(initial?.tripStartDate ?? '');
  const [tripEndDate, setTripEndDate] = useState(initial?.tripEndDate ?? '');
  const [purpose, setPurpose] = useState(initial?.purpose ?? '');
  const [tripOrderNo, setTripOrderNo] = useState(initial?.tripOrderNo ?? '');
  const [companions, setCompanions] = useState(initial?.companions ?? '');
  const [reportItems, setReportItems] = useState<TravelReportItemInput[]>(initial?.reportItems ?? [emptyReport()]);
  const [costItems, setCostItems] = useState<TravelCostItemInput[]>(initial?.costItems ?? [emptyCost()]);
  const [files, setFiles] = useState<File[]>([]);
  // One key per form instance: a double submit or retry cannot create a second form.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const existingAttachments = mode.kind === 'create' ? 0 : mode.existingAttachmentCount;

  const grouped = useMemo(
    () =>
      groupTravelCostRows(costItems, {
        primaryCategories: costCategories,
        isUntouched: isBlankCostRow,
      }),
    [costItems, costCategories]
  );

  const totalCents = grouped.grandTotalCents;
  const advanceCents = (() => {
    try {
      return advanceAmount.trim() === '' ? 0 : toCents(advanceAmount.trim());
    } catch {
      return 0;
    }
  })();
  const balance = centsToNumber((totalCents - advanceCents) as Cents);

  const setReport = (i: number, patch: Partial<TravelReportItemInput>) =>
    setReportItems((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const setCost = (i: number, patch: Partial<TravelCostItemInput>) =>
    setCostItems((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  const scrollToRows = () => {
    requestAnimationFrame(() => rowsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  };
  const addCostForCategory = (category: string) => {
    if (costItems.length >= MAX_TRAVEL_LINES) return;
    const fresh = emptyCost(category, tripStartDate || '');
    setCostItems((prev) => {
      if (prev.length === 1 && isBlankCostRow(prev[0]) && prev[0].category !== category) {
        return [fresh];
      }
      return [...prev, fresh];
    });
    scrollToRows();
  };

  const canFillDays = isIsoDate(tripStartDate) && isIsoDate(tripEndDate) && tripEndDate >= tripStartDate;
  const fillDays = () => {
    if (!canFillDays) return;
    setReportItems((prev) => {
      const filled = prev.filter((r) => r.location || r.itinerary || r.timeSlot);
      const have = new Set(filled.map((r) => r.tripDate));
      const added = daysBetween(tripStartDate, tripEndDate)
        .filter((d) => !have.has(d))
        .map((d) => emptyReport(d));
      return [...filled, ...added].sort((a, b) => a.tripDate.localeCompare(b.tripDate));
    });
  };

  const onSubmit = async () => {
    setError(null);
    const nonBlankCosts = costItems.filter((r) => !isBlankCostRow(r));
    const effectiveCostItems = nonBlankCosts.length > 0 ? nonBlankCosts : costItems;
    const input: TravelExpenseInput = {
      budgetCodeId,
      advanceAmount,
      tripStartDate,
      tripEndDate,
      purpose,
      tripOrderNo,
      companions,
      reportItems,
      costItems: effectiveCostItems,
    };
    if (!budgetCodeId) return setError('請選擇預算來源');
    const parsed = parseTravelExpenseInput(input);
    if (!parsed.ok) return setError(parsed.error);
    if (files.length + existingAttachments === 0) return setError('請上傳至少一個附件（報支單據、購票證明等）');

    const formData = new FormData();
    formData.set(
      'payload',
      JSON.stringify(mode.kind === 'create' ? { ...input, idempotencyKey } : { ...input, expectedVersion: mode.version })
    );
    for (const f of files) formData.append('files', f);

    setSubmitting(true);
    const result =
      mode.kind === 'create'
        ? await submitTravelExpense(formData)
        : await reviseTravelExpense(mode.travelExpenseId, mode.kind, formData);
    if (!result.ok) {
      setSubmitting(false);
      setError(result.error);
      return;
    }
    const failed = result.attachmentErrors.length;
    router.push(`/travel-expenses/${result.travelExpenseId}${failed > 0 ? `?uploadFailed=${failed}` : ''}`);
  };

  const submitLabel = mode.kind === 'create' ? '確認送出' : mode.kind === 'update' ? '儲存修改並重新送簽' : '重新送出';

  return (
    <div className="card !p-0">
      <h1 className="border-b border-td-border px-5 py-4 text-xl font-bold text-td-blue-dark">出差報告暨旅費報支單</h1>

      <div className="grid divide-y divide-td-line md:grid-cols-3 md:divide-x md:divide-y-0">
        <Field label="申請人" required>
          <input value={applicantName} readOnly className={readOnlyCls} />
        </Field>
        <Field label="部門" required>
          <input value={departmentName} readOnly className={readOnlyCls} />
        </Field>
        <Field label="填表日期" required>
          <input value={fmtDate(formDate)} readOnly className={readOnlyCls} />
        </Field>
      </div>

      <FieldRow cols={2}>
        <Field label="預算來源" required hint="專案(簡稱)/部門+預算負責人">
          {budgetOptions.length === 0 ? (
            <p className="rounded bg-amber-50 px-3 py-2 text-sm text-amber-700">目前沒有可用的預算來源，請聯絡財會建立預算編號。</p>
          ) : (
            <TwoTierBudgetSelect
              value={budgetCodeId}
              onChange={(val) => setBudgetCodeId(val)}
              options={budgetOptions}
              ariaLabel="預算來源"
            />
          )}
        </Field>
        <Field label="預支金額" hint="如於出差前已先向公司暫借旅費，請填入暫借之金額">
          <input
            type="number"
            min="0"
            step="1"
            inputMode="decimal"
            value={advanceAmount}
            onChange={(e) => setAdvanceAmount(e.target.value)}
            className={inputCls}
          />
        </Field>
      </FieldRow>

      <FieldRow cols={2}>
        <Field label="出差期間" required>
          <div className="flex items-center gap-2">
            <input
              type="date"
              value={tripStartDate}
              onChange={(e) => {
                setTripStartDate(e.target.value);
                if (!tripEndDate || e.target.value > tripEndDate) setTripEndDate(e.target.value);
              }}
              className={inputCls}
              aria-label="出差起始日"
            />
            <span className="text-td-muted">~</span>
            <input
              type="date"
              value={tripEndDate}
              min={tripStartDate || undefined}
              onChange={(e) => setTripEndDate(e.target.value)}
              className={inputCls}
              aria-label="出差結束日"
            />
          </div>
        </Field>
        <Field label="出差事由" required>
          <input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="請輸入文字" className={inputCls} />
        </Field>
      </FieldRow>

      <FieldRow cols={2}>
        <Field label="本人核准之公出差旅單編號" required>
          <input value={tripOrderNo} onChange={(e) => setTripOrderNo(e.target.value)} placeholder="請輸入文字" className={inputCls} />
        </Field>
        <Field label="同行者名字及核准之公出差旅單編號" required hint="若沒有同行者，請填入「無」">
          <textarea
            value={companions}
            onChange={(e) => setCompanions(e.target.value)}
            placeholder="請輸入文字"
            rows={3}
            className={`${inputCls} resize-y`}
          />
        </Field>
      </FieldRow>

      <section className="border-t border-dashed border-td-border px-5 py-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-td-blue-dark">出差報告</h2>
          {canFillDays && (
            <button type="button" onClick={fillDays} className="text-xs font-medium text-td-blue hover:underline">
              依出差期間帶入每日日期
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse">
            <thead>
              <tr>
                <th className={`${thCls} w-10`} />
                <th className={`${thCls} w-10`}>#</th>
                <th className={`${thCls} w-44`}>
                  日期<Req />
                </th>
                <th className={thCls}>
                  出差地<Req />
                </th>
                <th className={thCls}>
                  行程說明<Req />
                </th>
                <th className={`${thCls} w-44`}>
                  出差時間區段<Req />
                </th>
              </tr>
            </thead>
            <tbody>
              {reportItems.map((r, i) => (
                <tr key={i}>
                  <td className={`${tdCls} text-center`}>
                    <TrashButton
                      onClick={() => setReportItems((prev) => prev.filter((_, idx) => idx !== i))}
                      disabled={reportItems.length === 1}
                    />
                  </td>
                  <td className={`${tdCls} text-center text-sm text-td-muted`}>{i + 1}</td>
                  <td className={tdCls}>
                    <input
                      type="date"
                      value={r.tripDate}
                      min={tripStartDate || undefined}
                      max={tripEndDate || undefined}
                      onChange={(e) => setReport(i, { tripDate: e.target.value })}
                      className={cellInputCls}
                    />
                  </td>
                  <td className={tdCls}>
                    <input value={r.location} onChange={(e) => setReport(i, { location: e.target.value })} placeholder="請輸入文字" className={cellInputCls} />
                  </td>
                  <td className={tdCls}>
                    <input value={r.itinerary} onChange={(e) => setReport(i, { itinerary: e.target.value })} placeholder="請輸入文字" className={cellInputCls} />
                  </td>
                  <td className={tdCls}>
                    <input
                      value={r.timeSlot}
                      onChange={(e) => setReport(i, { timeSlot: e.target.value })}
                      placeholder="例：09:00-18:00"
                      className={cellInputCls}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <AddRowButton onClick={() => setReportItems((prev) => [...prev, emptyReport()])} disabled={reportItems.length >= 50} />
      </section>

      <section className="border-t border-dashed border-td-border px-5 py-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-td-blue-dark">出差旅費結算</h2>
          </div>
          <span className="text-xs text-td-muted">
            已填寫 <strong className="font-mono tabular-nums text-td-blue-dark">{grouped.itemCount}</strong> 筆費用明細
          </span>
        </div>

        <TravelCostSummary
          grouped={grouped}
          onPick={(category, hasRows) => (hasRows ? scrollToRows() : addCostForCategory(category))}
        />

        <div ref={rowsRef} className="rounded-lg border border-td-border bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-td-subtle px-4 py-3">
            <span className="text-sm font-bold text-td-blue-dark">報支明細</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {costCategories.map((category) => (
                <button
                  key={category}
                  type="button"
                  onClick={() => addCostForCategory(category)}
                  disabled={costItems.length >= MAX_TRAVEL_LINES}
                  className="btn-secondary !px-2.5 !py-1 !text-xs whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50"
                >
                  + {category}
                </button>
              ))}
            </div>
          </div>
          {grouped.entries.length > 0 && (
            <div className="overflow-x-auto p-3">
              <table className="w-full min-w-[820px] border-collapse">
                <thead>
                  <tr>
                    <th className={`${thCls} w-10`}>#</th>
                    <th className={`${thCls} w-28 whitespace-nowrap`}>
                      類別<Req />
                    </th>
                    <th className={`${thCls} w-36`}>
                      日期<Req />
                    </th>
                    <th className={`${thCls} w-24 whitespace-nowrap`}>起站／起點</th>
                    <th className={`${thCls} w-24 whitespace-nowrap`}>迄站／迄點</th>
                    <th className={`${thCls} w-24 whitespace-nowrap`}>里程 (km)</th>
                    <th className={thCls}>
                      備註說明<Req />
                    </th>
                    <th className={`${thCls} w-28`}>
                      幣別<Req />
                    </th>
                    <th className={`${thCls} w-28`}>
                      金額<Req />
                    </th>
                    <th className={`${thCls} w-24`}>匯率</th>
                    <th className={`${thCls} w-28 whitespace-nowrap`}>新臺幣金額</th>
                    <th className={`${thCls} w-12`}>刪除</th>
                  </tr>
                </thead>
                <tbody>
                  {grouped.entries.map((entry, localIdx) => {
                    const c = entry.row;
                    const i = entry.originalIndex;
                    const rowCat = entry.category;
                    const rowMeta = getTravelCategoryMeta(rowCat);
                    const isTwd = c.currency === 'TWD';
                    const twd = entry.twdCents;
                    return (
                      <tr key={i}>
                        <td className={`${tdCls} text-center font-mono text-xs text-td-muted tabular-nums`}>{localIdx + 1}</td>
                        <td className={tdCls}>
                          <select
                            value={rowCat}
                            onChange={(e) => {
                              setCost(i, { category: e.target.value });
                            }}
                            className={`${cellInputCls} !bg-white !pl-2.5 !pr-7 ${rowMeta.selectCls}`}
                          >
                            {grouped.groups.map((g) => (
                              <option key={g.category} value={g.category}>
                                {g.category}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className={tdCls}>
                          <input
                            type="date"
                            value={c.expenseDate}
                            onChange={(e) => setCost(i, { expenseDate: e.target.value })}
                            className={cellInputCls}
                          />
                        </td>
                        <td className={tdCls}>
                          <input
                            value={c.fromStation}
                            onChange={(e) => setCost(i, { fromStation: e.target.value })}
                            placeholder="起站"
                            className={cellInputCls}
                          />
                        </td>
                        <td className={tdCls}>
                          <input
                            value={c.toStation}
                            onChange={(e) => setCost(i, { toStation: e.target.value })}
                            placeholder="迄站"
                            className={cellInputCls}
                          />
                        </td>
                        <td className={tdCls}>
                          <input
                            type="number"
                            min="0"
                            step="0.1"
                            value={c.mileage}
                            onChange={(e) => setCost(i, { mileage: e.target.value })}
                            placeholder="0"
                            title="私車公用油資補助里程 (km)"
                            className={`${cellInputCls} text-right font-mono tabular-nums disabled:!bg-td-line disabled:text-td-muted`}
                          />
                        </td>
                        <td className={tdCls}>
                          <input
                            value={c.summary}
                            onChange={(e) => setCost(i, { summary: e.target.value })}
                            placeholder={rowMeta.summaryPlaceholder}
                            className={cellInputCls}
                          />
                        </td>
                        <td className={tdCls}>
                          <select
                            value={c.currency}
                            onChange={(e) =>
                              setCost(i, {
                                currency: e.target.value,
                                exchangeRate: e.target.value === 'TWD' ? '' : c.exchangeRate,
                              })
                            }
                            className={`${cellInputCls} !bg-white !pl-2.5 !pr-7`}
                          >
                            {TRAVEL_CURRENCIES.map((cur) => (
                              <option key={cur.code} value={cur.code}>
                                {cur.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className={tdCls}>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            inputMode="decimal"
                            value={c.amount}
                            onChange={(e) => setCost(i, { amount: e.target.value })}
                            placeholder="0"
                            className={`${cellInputCls} text-right font-mono tabular-nums`}
                          />
                        </td>
                        <td className={tdCls}>
                          <input
                            type="number"
                            min="0"
                            step="0.0001"
                            inputMode="decimal"
                            value={isTwd ? '1' : c.exchangeRate}
                            onChange={(e) => setCost(i, { exchangeRate: e.target.value })}
                            placeholder="例：32.15"
                            disabled={isTwd}
                            className={`${cellInputCls} text-right font-mono tabular-nums`}
                          />
                        </td>
                        <td className={`${tdCls} text-right font-mono text-sm font-semibold tabular-nums text-td-blue-dark whitespace-nowrap`}>
                          {twd === null ? <span className="text-td-muted">—</span> : `NT$ ${fmtMoney(centsToNumber(twd))}`}
                        </td>
                        <td className={`${tdCls} text-center`}>
                          <TrashButton
                            onClick={() => setCostItems((prev) => prev.filter((_, idx) => idx !== i))}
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
      </section>

      <FieldRow cols={2}>
        <Field label="報支總額 (NT$)" required>
          <input value={fmtMoney(centsToNumber(totalCents as Cents))} readOnly className={`${readOnlyCls} text-right font-mono font-bold tabular-nums`} />
          {advanceCents > 0 && (
            <p className="mt-2 text-xs text-td-muted">
              已預支 NT$ {fmtMoney(centsToNumber(advanceCents as Cents))}，
              {balance >= 0 ? (
                <span className="font-semibold text-td-blue-dark">公司應補發 NT$ {fmtMoney(balance)}</span>
              ) : (
                <span className="font-semibold text-status-returned">應退還公司 NT$ {fmtMoney(-balance)}</span>
              )}
            </p>
          )}
        </Field>
        <Field
          label={attachmentFieldLabel()}
          required
          hint="請上傳相關費用報支附件 (以悠遊卡等搭乘大眾交通工具者，請檢附購票證明；國外差旅請附上機票、登機證、購票證明/收據)"
        >
          <PendingFilesField files={files} onChange={setFiles} existingCount={existingAttachments} />
        </Field>
      </FieldRow>

      <div className="border-t border-dashed border-td-border px-5 py-5">
        <p className="text-sm font-semibold text-td-blue-dark">提醒</p>
        <p className="mt-2 text-sm text-td-blue-dark">完成線上簽核流程後，請印出核准之出差報告暨旅費報支單，連同原始附件繳交給會計做帳，謝謝。</p>
      </div>

      <div className="flex flex-col items-center gap-3 border-t border-dashed border-td-border px-5 py-8">
        {error && <p className="w-full max-w-xl rounded bg-red-50 px-3 py-2 text-center text-sm text-red-700">{error}</p>}
        <button
          type="button"
          onClick={onSubmit}
          disabled={submitting || budgetOptions.length === 0}
          className="btn-primary min-w-[160px] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? '送出中…' : submitLabel}
        </button>
      </div>
    </div>
  );
}
