import type { ReactNode } from 'react';
import Link from 'next/link';
import { formatAssetTransferTypeLabel } from '@/lib/asset-transfers/constants';
import { isDisplayOnly, type FieldDef, type FormSchema, type TableColumn } from '@/lib/custom-forms/schema';
import type { TableValue } from '@/lib/custom-forms/validate';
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
    return 'min-w-[5.25rem] whitespace-nowrap text-right tabular-nums';
  }
  if (col.type === 'date') {
    return 'min-w-[6.5rem] whitespace-nowrap';
  }
  if (col.type === 'select') {
    return 'min-w-[8.5rem] max-w-[14rem] break-words';
  }
  if (col.type === 'employee' || col.type === 'asset' || col.type === 'budget_code') {
    return 'min-w-[9rem] max-w-[16rem] break-words';
  }
  if (
    (col.maxLength !== undefined && col.maxLength <= 60) ||
    /^(code|itemCode|accountNumber|rowOrigin|unit|currency|taxType)$/i.test(col.id)
  ) {
    return 'min-w-[5.5rem] whitespace-nowrap';
  }
  return 'min-w-[16rem] max-w-[26rem] whitespace-pre-wrap break-words';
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
  const displayCols = orderDisplayColumns(field.columns);
  const totalIndex = field.totalColumn ? displayCols.findIndex((c) => c.id === field.totalColumn) : -1;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-max border-collapse text-sm">
        <thead>
          <tr className="bg-slate-50 text-xs text-td-muted">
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
            <tr className="bg-slate-50 font-semibold">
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
            {section.title && <h2 className="mb-4 font-semibold text-td-blue-dark print:mb-1.5 print:text-xs">{section.title}</h2>}
            <dl className="grid gap-x-8 gap-y-4 md:grid-cols-4 print:grid-cols-4 print:gap-x-4 print:gap-y-1.5">
              {fields.map((f) => (
                <div key={f.id} className={SPAN[f.type === 'table' ? 4 : f.width]}>
                  <dt className="text-xs font-semibold text-td-muted">{f.label}</dt>
                  <dd className={`mt-1 text-sm text-td-blue-dark ${f.type === 'table' ? '' : 'whitespace-pre-wrap'}`}>
                    {f.type === 'table' ? (
                      <TableView
                        field={f}
                        value={data[f.id] as TableValue | undefined}
                        currency={currencyOf(f, data)}
                        labels={labels}
                        financeEdit={financeEdit}
                      />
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
