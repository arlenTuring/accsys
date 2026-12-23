import { getAcceptanceDetail } from '@/lib/acceptances/queries';
import { getApprovalTimeline } from '@/lib/approval/timeline';
import { formatAssetTransferTypeLabel } from '@/lib/asset-transfers/constants';
import { getAssetTransferDetail } from '@/lib/asset-transfers/queries';
import { canReadForm, type Actor } from '@/lib/authz/forms';
import {
  DOCUMENT_TYPE_LABELS,
  LEGAL_REVIEW_DOCUMENT_TYPES,
  MOU_CHECK_LABELS,
  NDA_CHECK_LABELS,
  type ContractDocumentType,
} from '@/lib/contract-seals/constants';
import { getContractSealDetail } from '@/lib/contract-seals/queries';
import { getSubmissionDetail, referenceLabels, type SubmissionAssetLine } from '@/lib/custom-forms/queries';
import { allFields, isDisplayOnly, isInternalColumn, type FieldDef, type FormSchema, type TableColumn } from '@/lib/custom-forms/schema';
import { maskSensitive } from '@/lib/custom-forms/sensitive';
import { PAYEE_TYPE_LABELS, PAYMENT_METHOD_LABELS } from '@/lib/expense-claims/constants';
import { EDITIONS, type ExpenseEdition } from '@/lib/expense-claims/editions';
import { getExpenseClaimDetail } from '@/lib/expense-claims/queries';
import { getExpenseRequestDetail } from '@/lib/expense-requests/queries';
import { GENERAL_DOCUMENT_TYPE_LABELS } from '@/lib/general-seals/constants';
import { getGeneralSealDetail } from '@/lib/general-seals/queries';
import { INVOICE_SEAL_LABELS, INVOICE_TYPE_LABELS } from '@/lib/invoice-seals/constants';
import { getInvoiceSealDetail } from '@/lib/invoice-seals/queries';
import { centsToNumber, toCents } from '@/lib/money';
import type { FormType } from '@/lib/procurement/form-registry';
import { getPurchaseOrderDetail } from '@/lib/purchase-orders/queries';
import { getPurchaseRequestDetail } from '@/lib/purchase-requests/queries';
import { SEAL_TYPE_LABELS, URGENCY_LABELS } from '@/lib/seal-requests/constants';
import { CURRENCY_LABELS, TRAVEL_COST_CATEGORIES } from '@/lib/travel-expenses/constants';
import { groupTravelCostRows } from '@/lib/travel-expenses/grouping';
import { getTravelExpenseDetail } from '@/lib/travel-expenses/queries';
import {
  formatTaipeiPdfTime,
  renderEnterpriseFormPdf,
  type EnterpriseFormPdfInput,
  type FormPdfKeyValueItem,
  type FormPdfSection,
  type FormPdfTableBlock,
} from './form-document-pdf';

function formatAmount(v: unknown): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? '—');
  return Number.isInteger(n)
    ? n.toLocaleString('en-US')
    : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatDay(v: unknown): string {
  return typeof v === 'string' && v ? v.replaceAll('-', '/') : '—';
}

function currencyCodeOf(field: FieldDef, data: Record<string, unknown>): string {
  const code = 'currencyField' in field && field.currencyField ? data[field.currencyField] : undefined;
  return typeof code === 'string' && code ? code : 'NT$';
}

function formatCustomCellText(
  col: TableColumn,
  v: unknown,
  row: Record<string, unknown>,
  labels: Record<string, string>
): string {
  if (v === null || v === undefined || v === '') return '—';
  if (col.type === 'employee' || col.type === 'asset' || col.type === 'budget_code') {
    return labels[String(v)] ?? '（資料已移除）';
  }
  if (col.type === 'money') {
    const code = col.currencyColumn ? row[col.currencyColumn] : undefined;
    return typeof code === 'string' && code ? `${code} ${formatAmount(v)}` : formatAmount(v);
  }
  if (col.type === 'number') {
    const n = Number(v);
    return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 4 }) : String(v);
  }
  if (col.type === 'date') return formatDay(v);
  if (col.type === 'select') {
    return col.options?.find((o) => o.value === v)?.label ?? formatAssetTransferTypeLabel(String(v));
  }
  return String(v);
}

function formatCustomScalarValue(
  field: FieldDef,
  v: unknown,
  labels: Record<string, string>,
  data: Record<string, unknown>
): string | null {
  if (v === null || v === undefined || v === '') return null;
  switch (field.type) {
    case 'money':
      return `${currencyCodeOf(field, data)} ${formatAmount(v)}`;
    case 'date':
      return formatDay(v);
    case 'datetime':
      return String(v).replace('T', ' ');
    case 'select':
    case 'radio':
      return (
        field.options.find((o) => o.value === v)?.label ??
        formatAssetTransferTypeLabel(String(v))
      );
    case 'checkboxes': {
      const list = Array.isArray(v) ? v : [];
      if (list.length === 0) return null;
      return list
        .map(
          (x) =>
            field.options.find((o) => o.value === x)?.label ??
            formatAssetTransferTypeLabel(String(x))
        )
        .join('、');
    }
    case 'boolean':
      return v === true ? field.trueLabel : field.falseLabel;
    case 'employee':
    case 'department':
    case 'budget_code':
    case 'project':
    case 'supplier':
    case 'asset':
    case 'source':
      return labels[String(v)] ?? '（資料已移除）';
    case 'number': {
      const n = Number(v);
      return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 4 }) : String(v);
    }
    default:
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}

function orderPdfTableColumns(columns: TableColumn[]): TableColumn[] {
  const hasMonthly =
    columns.some((c) => c.id === 'm1') && columns.some((c) => c.id === 'annualBudgetAmount');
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
  const front = frontOrder.map((id) => byId.get(id)).filter((c): c is TableColumn => Boolean(c));
  const frontSet = new Set(front.map((c) => c.id));
  const rest = columns.filter((c) => !frontSet.has(c.id));
  return [...front, ...rest];
}

function buildTravelCostPdfBlocks(params: {
  rows: Record<string, unknown>[];
  configuredCategories?: readonly string[];
  totalAmount?: unknown;
  advanceAmount?: unknown;
}): FormPdfTableBlock[] {
  const { rows, configuredCategories, totalAmount, advanceAmount } = params;
  if (rows.length === 0) return [];

  const grouped = groupTravelCostRows(rows, {
    primaryCategories:
      configuredCategories && configuredCategories.length > 0
        ? configuredCategories
        : TRAVEL_COST_CATEGORIES,
  });

  const resolvedTotal =
    totalAmount !== undefined && totalAmount !== null && totalAmount !== ''
      ? Number(totalAmount)
      : grouped.grandTotalNumber;
  const resolvedAdvance = Number(advanceAmount ?? 0) || 0;
  const balance = resolvedTotal - resolvedAdvance;

  const summaryFooter: FormPdfTableBlock['footerRows'] = [
    {
      label: '差旅報支總額',
      value: `NT$ ${formatAmount(resolvedTotal)}`,
      emphasize: true,
    },
  ];
  if (resolvedAdvance > 0) {
    summaryFooter.push({
      label: `減：已預支金額（NT$ ${formatAmount(resolvedAdvance)}）｜${
        balance >= 0 ? '公司應補發' : '應退還公司'
      }`,
      value: `NT$ ${formatAmount(Math.abs(balance))}`,
    });
  }

  const blocks: FormPdfTableBlock[] = [
    {
      kind: 'table',
      title: '各類別費用統計總表',
      columns: [
        ...grouped.groups.map((g) => ({
          header: g.category,
          align: 'right' as const,
          weight: 1,
        })),
        {
          header: '報支總額 (NT$)',
          align: 'right' as const,
          weight: 1.25,
        },
      ],
      rows: [
        [
          ...grouped.groups.map((g) => formatAmount(g.subtotalNumber)),
          `NT$ ${formatAmount(resolvedTotal)}`,
        ],
      ],
    },
  ];

  grouped.activeSections.forEach((section, secIdx) => {
    const isLastSection = secIdx === grouped.activeSections.length - 1;
    const showRouteOrMileage =
      section.meta.hasRoute ||
      section.meta.hasMileage ||
      section.entries.some(
        (e) =>
          Boolean(String(e.row.fromStation ?? '').trim()) ||
          Boolean(String(e.row.toStation ?? '').trim()) ||
          (String(e.row.mileage ?? '').trim() !== '' && Number(e.row.mileage) > 0)
      );

    const sectionFooter: FormPdfTableBlock['footerRows'] = [
      {
        label: `${section.label}小計（${section.entries.length} 筆）`,
        value: `NT$ ${formatAmount(section.subtotalNumber)}`,
        emphasize: !isLastSection,
      },
      ...(isLastSection ? summaryFooter : []),
    ];

    blocks.push({
      kind: 'table',
      title: `【${section.label}】報支明細（${section.entries.length} 筆）`,
      columns: [
        { header: '#', align: 'center', weight: 0.42 },
        { header: '項目', align: 'center', weight: 0.85 },
        { header: '日期', align: 'center', weight: 0.95 },
        ...(showRouteOrMileage
          ? [{ header: '起訖站／里程', align: 'left' as const, weight: 1.4 }]
          : []),
        { header: '備註說明', align: 'left', weight: showRouteOrMileage ? 1.85 : 2.8 },
        { header: '原幣金額', align: 'right', weight: 1.15 },
        { header: '匯率', align: 'right', weight: 0.65 },
        { header: '新臺幣金額', align: 'right', weight: 1.2 },
      ],
      rows: section.entries.map((entry, idx) => {
        const r = entry.row;
        const fromSt = String(r.fromStation ?? '').trim();
        const toSt = String(r.toStation ?? '').trim();
        const routeParts = [fromSt, toSt].filter(Boolean).join(' → ');
        const mileageStr = String(r.mileage ?? '').trim();
        const mileagePart =
          mileageStr && Number(mileageStr) > 0 ? `（${Number(mileageStr)} km）` : '';
        const curCode = String(r.currency ?? 'TWD') || 'TWD';
        const currLabel = CURRENCY_LABELS[curCode] ?? curCode;
        const rowTwd =
          entry.twdCents !== null ? centsToNumber(entry.twdCents) : Number(r.twdAmount ?? 0);

        return [
          String(idx + 1),
          entry.category,
          formatDay(r.expenseDate),
          ...(showRouteOrMileage ? [`${routeParts || '—'}${mileagePart}`] : []),
          String(r.summary ?? '').trim() || '—',
          `${currLabel} ${formatAmount(r.amount)}`,
          curCode === 'TWD' ? '1' : String(Number(r.exchangeRate ?? 1)),
          formatAmount(rowTwd),
        ];
      }),
      footerRows: sectionFooter,
    });
  });

  return blocks;
}

function buildCustomTableBlocks(
  field: Extract<FieldDef, { type: 'table' }>,
  rawVal: unknown,
  labels: Record<string, string>,
  data: Record<string, unknown>
): FormPdfTableBlock[] {
  const tableVal = rawVal as { rows?: Record<string, unknown>[]; total?: unknown } | undefined;
  const rows = tableVal?.rows ?? [];
  if (rows.length === 0) return [];

  // Special case: Travel expense costItems -> horizontal category summary + per-category grouped tables + grand total
  const colIds = new Set(field.columns.map((c) => c.id));
  if (
    field.id === 'costItems' &&
    colIds.has('expenseDate') &&
    colIds.has('category') &&
    colIds.has('twdAmount')
  ) {
    const catCol = field.columns.find((c) => c.id === 'category' && c.type === 'select');
    const configuredCategories = (catCol?.options ?? []).map((o) => o.value.trim()).filter(Boolean);
    return buildTravelCostPdfBlocks({
      rows,
      configuredCategories,
      totalAmount: tableVal?.total,
      advanceAmount: data.advanceAmount,
    });
  }

  const ordered = orderPdfTableColumns(field.columns.filter((c) => !isInternalColumn(c)));
  const currency = currencyCodeOf(field, data);

  // Special case: 18-column annual + m1..m12 budget sheet -> split into summary table + monthly grid so A4 portrait stays crisp
  const isMonthlyBudget =
    ordered.length > 10 &&
    ordered.some((c) => c.id === 'm1') &&
    ordered.some((c) => c.id === 'm12');

  const toPdfCol = (c: TableColumn) => ({
    header: c.label,
    align: (c.type === 'money' || c.type === 'number' ? 'right' : 'left') as 'left' | 'right',
  });

  const footerRows: FormPdfTableBlock['footerRows'] = [];
  if (tableVal?.total !== null && tableVal?.total !== undefined && tableVal.total !== '') {
    const totalCol = field.totalColumn ? ordered.find((c) => c.id === field.totalColumn) : undefined;
    const formattedTotal =
      !totalCol || totalCol.type === 'money'
        ? `${currency} ${formatAmount(tableVal.total)}`
        : formatAmount(tableVal.total);
    footerRows.push({
      label: `${field.label}合計`,
      value: formattedTotal,
      emphasize: true,
    });
  }

  if (isMonthlyBudget) {
    const summaryCols = ordered.filter((c) => !/^m([1-9]|1[0-2])$/.test(c.id));
    const monthCols = ordered.filter((c) => /^m([1-9]|1[0-2])$/.test(c.id));
    return [
      {
        kind: 'table',
        title: `${field.label}（年度預算彙總）`,
        columns: [{ header: '#', align: 'center', weight: 0.45 }, ...summaryCols.map(toPdfCol)],
        rows: rows.map((r, i) => [
          String(i + 1),
          ...summaryCols.map((c) => formatCustomCellText(c, r[c.id], r, labels)),
        ]),
        footerRows,
      },
      {
        kind: 'table',
        title: `${field.label}（1–12 月分攤明細）`,
        columns: [
          { header: '#', align: 'center', weight: 0.5 },
          ...monthCols.map((c) => ({ header: c.label, align: 'right' as const, weight: 1 })),
        ],
        rows: rows.map((r, i) => [
          String(i + 1),
          ...monthCols.map((c) => formatCustomCellText(c, r[c.id], r, labels)),
        ]),
      },
    ];
  }

  return [
    {
      kind: 'table',
      title: field.label,
      columns: [{ header: '#', align: 'center', weight: 0.48 }, ...ordered.map(toPdfCol)],
      rows: rows.map((r, i) => [
        String(i + 1),
        ...ordered.map((c) => formatCustomCellText(c, r[c.id], r, labels)),
      ]),
      footerRows,
    },
  ];
}

/**
 * Builds structured PDF sections (2-column / full-width descriptions grids + multi-column tables)
 * from a custom form schema and submission payload.
 */
export async function buildCustomFormPdfSections(input: {
  schema: FormSchema | null;
  data: Record<string, unknown>;
  preloadedLabels?: Record<string, string>;
  alwaysMaskSensitive?: boolean;
  assetLines?: SubmissionAssetLine[];
  assetAppliedAt?: Date | null;
}): Promise<FormPdfSection[]> {
  if (!input.schema) {
    return [
      {
        title: '表單內容',
        blocks: [
          {
            kind: 'kv',
            items: [{ label: '系統說明', value: '（表單定義無法讀取，內容未列出）', span: 2 }],
          },
        ],
      },
    ];
  }

  const fields = allFields(input.schema).filter((f) => !isDisplayOnly(f));
  const shown = input.alwaysMaskSensitive ? maskSensitive(input.schema, input.data) : input.data;
  const labels = input.preloadedLabels ?? (await referenceLabels(fields, shown));

  const sections: FormPdfSection[] = [];

  for (const sec of input.schema.sections) {
    const secFields = sec.fields.filter((f) => !isDisplayOnly(f) && f.id in shown);
    if (secFields.length === 0) continue;

    const blocks: FormPdfSection['blocks'] = [];
    let pendingKv: FormPdfKeyValueItem[] = [];

    const flushKv = () => {
      if (pendingKv.length > 0) {
        blocks.push({ kind: 'kv', items: pendingKv });
        pendingKv = [];
      }
    };

    for (const f of secFields) {
      if (f.type === 'attachments') continue;
      if (f.type === 'table') {
        flushKv();
        blocks.push(...buildCustomTableBlocks(f, shown[f.id], labels, shown));
        continue;
      }
      const val = formatCustomScalarValue(f, shown[f.id], labels, shown);
      if (val === null) continue;
      pendingKv.push({
        label: f.label,
        value: val,
        span: f.width >= 3 || f.type === 'textarea' ? 2 : 1,
        emphasize: f.type === 'money',
      });
    }
    flushKv();

    if (blocks.length > 0) {
      sections.push({
        title: sec.title?.trim() || '表單內容',
        blocks,
      });
    }
  }

  if (input.assetLines && input.assetLines.length > 0) {
    sections.push({
      title: '財產清冊異動明細',
      blocks: [
        {
          kind: 'note',
          text: input.assetAppliedAt
            ? `已於 ${formatTaipeiPdfTime(input.assetAppliedAt.toISOString())} 寫入財產清冊。`
            : '送出時之財產清冊資料；全部簽核完成後寫入財產清冊。',
        },
        {
          kind: 'table',
          columns: [
            { header: '#', align: 'center', weight: 0.45 },
            { header: '財產編號', align: 'left', weight: 1.15 },
            { header: '財產名稱', align: 'left', weight: 1.7 },
            { header: '數量', align: 'right', weight: 0.6 },
            { header: '原保管人', align: 'left', weight: 1.0 },
            { header: '原保管地點', align: 'left', weight: 1.2 },
            { header: '異動原因', align: 'left', weight: 1.0 },
            { header: '新保管人', align: 'left', weight: 1.0 },
            { header: '新保管地點', align: 'left', weight: 1.2 },
          ],
          rows: input.assetLines.map((l) => [
            String(l.lineNo),
            l.assetTag,
            l.assetName,
            String(l.quantity),
            l.originalCustodianName,
            l.originalLocation || '—',
            formatAssetTransferTypeLabel(l.reason) || '—',
            l.newCustodianName,
            l.newLocation || '—',
          ]),
        },
      ],
    });
  }

  return sections;
}

const EXPENSE_EDITION_BY_FORM_TYPE: Partial<Record<FormType, ExpenseEdition>> = {
  department_expense: 'department',
  project_expense: 'project',
  revenue_expense: 'revenue',
  minor_expense: 'minor',
};

/**
 * Generates an official A4 vector PDF for any readable form across all 13 ACCSYS FormTypes.
 */
export async function exportFormDocumentPdf(input: {
  actor: Actor;
  formType: FormType;
  formId: string;
}): Promise<{ ok: true; bytes: Uint8Array; fileName: string } | { ok: false; status: 404 | 400; error: string }> {
  if (!(await canReadForm(input.actor, input.formType, input.formId))) {
    return { ok: false, status: 404, error: 'not_found' };
  }

  const timeline = await getApprovalTimeline(input.formType, input.formId, input.actor);
  if (!timeline) {
    return { ok: false, status: 404, error: 'timeline_not_found' };
  }

  const approvedNodes = timeline.nodes.filter(
    (n) => n.state === 'approved' || n.state === 'auto_approved'
  );
  const lastApprovedAt =
    timeline.formStatus === 'approved'
      ? approvedNodes.map((n) => n.actedAt).filter(Boolean).sort().at(-1) ?? timeline.submittedAt
      : null;

  const generatedAtText = formatTaipeiPdfTime(new Date().toISOString());

  let pdfInput: EnterpriseFormPdfInput | null = null;

  switch (input.formType) {
    case 'custom': {
      const detail = await getSubmissionDetail(input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      const sections = await buildCustomFormPdfSections({
        schema: detail.schema,
        data: detail.data,
        preloadedLabels: detail.labels,
        alwaysMaskSensitive: false,
        assetLines: detail.assetRegister?.lines,
        assetAppliedAt: detail.assetRegister?.appliedAt ?? null,
      });
      const extraMeta: Array<{ label: string; value: string }> = [];
      if (detail.paymentBatch) {
        extraMeta.push({
          label: '預計撥款批次日',
          value: formatDay(detail.paymentBatch.batchDate),
        });
      }
      pdfInput = {
        formName: detail.name,
        formNumber: detail.formNumber,
        caseNumber: detail.caseNumber,
        status: detail.status,
        version: detail.version,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        filerName: detail.filerName ?? null,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        extraMetaItems: extraMeta,
        sections,
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }

    case 'travel_expense': {
      const detail = await getTravelExpenseDetail(input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      const travelCostBlocks = buildTravelCostPdfBlocks({
        rows: detail.costItems.map((c) => ({ ...c })),
        configuredCategories: TRAVEL_COST_CATEGORIES,
        totalAmount: detail.totalAmount,
        advanceAmount: detail.advanceAmount,
      });
      pdfInput = {
        formName: '出差報告暨旅費報支單',
        formNumber: detail.caseNumber,
        status: detail.status,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        sections: [
          {
            title: '申請摘要與出差資訊',
            blocks: [
              {
                kind: 'kv',
                items: [
                  { label: '填表日期', value: formatDay(detail.formDate) },
                  { label: '出差期間', value: `${formatDay(detail.tripStartDate)} ~ ${formatDay(detail.tripEndDate)}` },
                  { label: '預算來源', value: detail.budgetLabel },
                  { label: '預支金額', value: `NT$ ${formatAmount(detail.advanceAmount)}`, emphasize: true },
                  { label: '核准公出差旅單號', value: detail.tripOrderNo || '—' },
                  { label: '同行者及公出單號', value: detail.companions || '—', span: 2 },
                  { label: '出差事由', value: detail.purpose || '—', span: 2 },
                ],
              },
            ],
          },
          {
            title: '出差報告明細',
            blocks: [
              {
                kind: 'table',
                columns: [
                  { header: '#', align: 'center', weight: 0.45 },
                  { header: '日期', align: 'center', weight: 1.1 },
                  { header: '出差地', align: 'left', weight: 1.5 },
                  { header: '行程說明', align: 'left', weight: 2.8 },
                  { header: '時間區段', align: 'left', weight: 1.2 },
                ],
                rows: detail.reportItems.map((r) => [
                  String(r.lineNo),
                  formatDay(r.tripDate),
                  r.location,
                  r.itinerary,
                  r.timeSlot,
                ]),
              },
            ],
          },
          {
            title: '出差旅費結算（依費用類別分塊統計）',
            blocks: travelCostBlocks,
          },
        ],
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }

    case 'department_expense':
    case 'project_expense':
    case 'revenue_expense':
    case 'minor_expense': {
      const edition = EXPENSE_EDITION_BY_FORM_TYPE[input.formType]!;
      const detail = await getExpenseClaimDetail(edition, input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      const config = EDITIONS[edition];
      const payee =
        detail.payeeType === 'supplier'
          ? `${PAYEE_TYPE_LABELS.supplier}：${detail.payeeSupplierName ?? '—'}`
          : `${PAYEE_TYPE_LABELS.applicant}（${detail.applicantName}）`;
      pdfInput = {
        formName: config.label,
        formNumber: detail.caseNumber,
        status: detail.status,
        version: detail.version,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        sections: [
          {
            title: '申請與付款資訊',
            blocks: [
              {
                kind: 'kv',
                items: [
                  { label: '申請日期', value: formatDay(detail.applicationDate) },
                  { label: '預算來源', value: detail.budgetLabel },
                  { label: '付款對象', value: payee },
                  { label: '期望付款日', value: formatDay(detail.expectedPaymentDate) },
                  {
                    label: '付款方式',
                    value: PAYMENT_METHOD_LABELS[detail.paymentMethod] ?? detail.paymentMethod,
                  },
                  { label: '匯款資訊', value: detail.remittanceInfo || '—' },
                  ...(detail.remark ? [{ label: '備註', value: detail.remark, span: 2 as const }] : []),
                ],
              },
            ],
          },
          {
            title: '請款項目明細',
            blocks: [
              {
                kind: 'table',
                columns: [
                  { header: '#', align: 'center', weight: 0.45 },
                  { header: '項目類別', align: 'left', weight: 1.3 },
                  { header: '內容或說明', align: 'left', weight: 2.5 },
                  { header: '數量', align: 'right', weight: 0.65 },
                  { header: '幣別', align: 'center', weight: 0.75 },
                  { header: '匯率', align: 'right', weight: 0.7 },
                  { header: '原幣金額', align: 'right', weight: 1.15 },
                  { header: '新臺幣小計', align: 'right', weight: 1.2 },
                ],
                rows: detail.items.map((i) => {
                  const unitTwd = Number(i.amount) * Number(i.exchangeRate || 1);
                  const qty =
                    unitTwd > 0 ? Math.max(1, Math.round(Number(i.twdAmount) / unitTwd)) : 1;
                  return [
                    String(i.lineNo),
                    i.category,
                    i.description,
                    String(qty),
                    CURRENCY_LABELS[i.currency] ?? i.currency,
                    String(Number(i.exchangeRate)),
                    formatAmount(i.amount),
                    formatAmount(i.twdAmount),
                  ];
                }),
                footerRows: [
                  {
                    label: '請款總金額',
                    value: `NT$ ${formatAmount(detail.totalAmount)}`,
                    emphasize: true,
                  },
                ],
              },
            ],
          },
        ],
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }

    case 'purchase_request': {
      const detail = await getPurchaseRequestDetail(input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      pdfInput = {
        formName: '請購申請單',
        formNumber: detail.caseNumber,
        status: detail.status,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        sections: [
          {
            title: '請購摘要',
            blocks: [
              {
                kind: 'kv',
                items: [
                  { label: '預計需求天數', value: detail.neededWithinDays !== null ? `${detail.neededWithinDays} 天` : '—' },
                  { label: '請購預估總計', value: `NT$ ${formatAmount(detail.totalAmount)}`, emphasize: true },
                ],
              },
            ],
          },
          {
            title: '請購項目明細',
            blocks: [
              {
                kind: 'table',
                columns: [
                  { header: '#', align: 'center', weight: 0.45 },
                  { header: '預算編號', align: 'left', weight: 1.2 },
                  { header: '項目類別', align: 'left', weight: 1.2 },
                  { header: '規格／說明', align: 'left', weight: 2.5 },
                  { header: '數量', align: 'right', weight: 0.7 },
                  { header: '預估單價', align: 'right', weight: 1.1 },
                  { header: '預估小計', align: 'right', weight: 1.2 },
                ],
                rows: detail.items.map((it) => {
                  const unitPrice =
                    it.quantity > 0
                      ? Math.round((it.estimatedAmount / it.quantity) * 100) / 100
                      : it.estimatedAmount;
                  return [
                    String(it.lineNo),
                    it.budgetCode,
                    it.itemCategory,
                    it.description,
                    String(it.quantity),
                    formatAmount(unitPrice),
                    formatAmount(it.estimatedAmount),
                  ];
                }),
                footerRows: [
                  {
                    label: '請購總計',
                    value: `NT$ ${formatAmount(detail.totalAmount)}`,
                    emphasize: true,
                  },
                ],
              },
            ],
          },
        ],
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }

    case 'purchase_order': {
      const detail = await getPurchaseOrderDetail(input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      pdfInput = {
        formName: '採購單',
        formNumber: detail.caseNumber,
        status: detail.status,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        sections: [
          {
            title: '採購廠商與交易條件',
            blocks: [
              {
                kind: 'kv',
                items: [
                  { label: '採購廠商', value: detail.supplierName },
                  { label: '付款方式', value: detail.paymentMethod },
                  { label: '付款條件', value: detail.paymentTerms },
                  {
                    label: '預計交貨天數',
                    value: detail.expectedDeliveryDays !== null ? `${detail.expectedDeliveryDays} 天` : '—',
                  },
                  {
                    label: '報價單家數',
                    value: detail.quoteCountReason
                      ? `${detail.quoteCount} 家（${detail.quoteCountReason}）`
                      : `${detail.quoteCount} 家`,
                  },
                  { label: '採購總金額', value: `NT$ ${formatAmount(detail.totalAmount)}`, emphasize: true },
                ],
              },
            ],
          },
          {
            title: '採購項目明細',
            blocks: [
              {
                kind: 'table',
                columns: [
                  { header: '#', align: 'center', weight: 0.45 },
                  { header: '預算編號', align: 'left', weight: 1.2 },
                  { header: '項目類別', align: 'left', weight: 1.2 },
                  { header: '品名與規格說明', align: 'left', weight: 2.5 },
                  { header: '數量', align: 'right', weight: 0.7 },
                  { header: '單價', align: 'right', weight: 1.1 },
                  { header: '總價', align: 'right', weight: 1.2 },
                ],
                rows: detail.items.map((it) => [
                  String(it.lineNo),
                  it.budgetCode,
                  it.itemCategory,
                  it.description,
                  String(it.quantity),
                  formatAmount(it.unitPrice),
                  formatAmount(it.totalPrice),
                ]),
                footerRows: [
                  {
                    label: '採購總計',
                    value: `NT$ ${formatAmount(detail.totalAmount)}`,
                    emphasize: true,
                  },
                ],
              },
            ],
          },
        ],
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }

    case 'acceptance': {
      const detail = await getAcceptanceDetail(input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      pdfInput = {
        formName: '驗收單',
        formNumber: detail.caseNumber,
        status: detail.status,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        sections: [
          {
            title: '驗收基本資訊',
            blocks: [
              {
                kind: 'kv',
                items: [
                  { label: '承攬廠商', value: detail.contractorSupplierName },
                  { label: '驗收日期', value: formatDay(detail.acceptanceDate) },
                  { label: '驗收總計', value: `NT$ ${formatAmount(detail.totalAmount)}`, emphasize: true },
                ],
              },
            ],
          },
          {
            title: '驗收項目與結果明細',
            blocks: [
              {
                kind: 'table',
                columns: [
                  { header: '#', align: 'center', weight: 0.45 },
                  { header: '驗收項目說明', align: 'left', weight: 2.8 },
                  { header: '數量', align: 'right', weight: 0.7 },
                  { header: '金額', align: 'right', weight: 1.2 },
                  { header: '驗收結果', align: 'center', weight: 0.9 },
                  { header: '財產編號', align: 'left', weight: 1.4 },
                ],
                rows: detail.items.map((it) => [
                  String(it.lineNo),
                  it.description,
                  String(it.quantity),
                  formatAmount(it.amount),
                  it.passFail === 'pass' ? '合格 (Pass)' : '不合格 (Fail)',
                  it.propertyTag || '—',
                ]),
                footerRows: [
                  {
                    label: '驗收總金額',
                    value: `NT$ ${formatAmount(detail.totalAmount)}`,
                    emphasize: true,
                  },
                ],
              },
            ],
          },
        ],
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }

    case 'expense_request': {
      const detail = await getExpenseRequestDetail(input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      pdfInput = {
        formName: '費用申請單',
        formNumber: detail.caseNumber,
        status: detail.status,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        sections: [
          {
            title: '請款與撥款資訊',
            blocks: [
              {
                kind: 'kv',
                items: [
                  {
                    label: '付款對象',
                    value: `${detail.payeeType === 'supplier' ? '廠商' : '員工代墊'}｜${detail.payeeName}`,
                  },
                  { label: '付款方式', value: detail.paymentMethod },
                  { label: '發票月份', value: detail.invoiceMonth || '—' },
                  { label: '期望付款日', value: formatDay(detail.expectedPaymentDate) },
                  { label: '預計撥款批次日', value: formatDay(detail.paymentBatchDate) },
                  { label: '請款總計', value: `NT$ ${formatAmount(detail.totalAmount)}`, emphasize: true },
                  ...(detail.payeeType === 'employee'
                    ? [
                        {
                          label: '員工匯款帳戶',
                          value: `${detail.bankName ?? '—'}｜${detail.bankAccount ?? '—'}｜${detail.accountName ?? '—'}`,
                          span: 2 as const,
                        },
                      ]
                    : []),
                ],
              },
            ],
          },
          {
            title: '費用請款明細',
            blocks: [
              {
                kind: 'table',
                columns: [
                  { header: '#', align: 'center', weight: 0.45 },
                  { header: '請款內容說明', align: 'left', weight: 3.6 },
                  { header: '金額 (NT$)', align: 'right', weight: 1.3 },
                ],
                rows: detail.items.map((it) => [
                  String(it.lineNo),
                  it.description,
                  formatAmount(it.amount),
                ]),
                footerRows: [
                  {
                    label: '請款總計',
                    value: `NT$ ${formatAmount(detail.totalAmount)}`,
                    emphasize: true,
                  },
                ],
              },
            ],
          },
        ],
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }

    case 'asset_transfer': {
      const detail = await getAssetTransferDetail(input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      const p = detail.parties;
      pdfInput = {
        formName: '資產異動申請單',
        formNumber: detail.caseNumber,
        status: detail.status,
        version: detail.version,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        sections: [
          {
            title: '資產異動申請資訊',
            blocks: [
              {
                kind: 'kv',
                items: [
                  { label: '申請日期', value: formatDay(detail.applicationDate) },
                  { label: '使用部門', value: detail.useDepartmentName },
                  { label: '使用專案／客戶', value: detail.useBudgetLabel },
                  {
                    label: '異動類型',
                    value: detail.transferTypes.map((t) => formatAssetTransferTypeLabel(t) || t).join('、'),
                  },
                  { label: '原保管人／主管', value: `${p.originalCustodian.name} ／ ${p.originalManager.name}` },
                  { label: '新保管人／主管', value: `${p.newCustodian.name} ／ ${p.newManager.name}` },
                  ...(detail.remark ? [{ label: '備註', value: detail.remark, span: 2 as const }] : []),
                ],
              },
            ],
          },
          {
            title: '異動財產明細',
            blocks: [
              {
                kind: 'table',
                columns: [
                  { header: '#', align: 'center', weight: 0.45 },
                  { header: '財產編號', align: 'left', weight: 1.15 },
                  { header: '財產名稱', align: 'left', weight: 1.7 },
                  { header: '數量', align: 'right', weight: 0.55 },
                  { header: '原保管人', align: 'left', weight: 0.95 },
                  { header: '原保管地點', align: 'left', weight: 1.2 },
                  { header: '異動原因', align: 'left', weight: 0.95 },
                  { header: '新保管人', align: 'left', weight: 0.95 },
                  { header: '新保管地點', align: 'left', weight: 1.2 },
                ],
                rows: detail.items.map((it) => [
                  String(it.lineNo),
                  it.assetTag,
                  it.assetName,
                  String(it.quantity),
                  it.originalCustodianName,
                  it.originalLocation || '—',
                  formatAssetTransferTypeLabel(it.reason) || it.reason,
                  it.newCustodianName,
                  it.newLocation || '—',
                ]),
              },
            ],
          },
        ],
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }

    case 'contract_seal_request': {
      const detail = await getContractSealDetail(input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      const needsLegal = LEGAL_REVIEW_DOCUMENT_TYPES.includes(
        detail.documentType as ContractDocumentType
      );
      pdfInput = {
        formName: '用印申請單(合約類)',
        formNumber: detail.caseNumber,
        status: detail.status,
        version: detail.version,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        filerName:
          detail.filerEmployeeId !== detail.applicantEmployeeId ? detail.filerName : null,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        sections: [
          {
            title: '合約用印申請內容',
            blocks: [
              {
                kind: 'kv',
                items: [
                  { label: '申請日期', value: formatDay(detail.applicationDate) },
                  { label: '用印時效性', value: URGENCY_LABELS[detail.urgency] ?? detail.urgency },
                  { label: '期望完成日', value: formatDay(detail.expectedCompletionDate) },
                  {
                    label: '文件類別',
                    value: DOCUMENT_TYPE_LABELS[detail.documentType] ?? detail.documentType,
                  },
                  {
                    label: '印鑑名稱',
                    value: detail.seals.map((s) => SEAL_TYPE_LABELS[s] ?? s).join('、'),
                    span: 2,
                  },
                  { label: '客戶／廠商名稱', value: detail.counterparty },
                  { label: '合約總價', value: `NT$ ${formatAmount(detail.totalAmount)}`, emphasize: true },
                  {
                    label: '合約起訖日',
                    value: `${formatDay(detail.periodStart)} ~ ${formatDay(detail.periodEnd)}`,
                  },
                  { label: '出借印鑑', value: detail.lendSeal ? '是' : '否' },
                  { label: '合約標的', value: detail.subject || '—', span: 2 },
                  ...(detail.lendSealNote
                    ? [{ label: '出借印鑑說明', value: detail.lendSealNote, span: 2 as const }]
                    : []),
                  ...(detail.remark ? [{ label: '備註', value: detail.remark, span: 2 as const }] : []),
                ],
              },
            ],
          },
          {
            title: '審約確認檢核',
            blocks: [
              {
                kind: 'kv',
                items: [
                  {
                    label: '法律顧問審閱',
                    value: needsLegal ? '已附上法律顧問確認完成信件' : 'NDA / MOU 無需經法律顧問',
                    span: 2,
                  },
                  ...(detail.ndaChecks.length > 0
                    ? [
                        {
                          label: 'NDA 須備事項',
                          value: detail.ndaChecks.map((c) => NDA_CHECK_LABELS[c] ?? c).join('；'),
                          span: 2 as const,
                        },
                      ]
                    : []),
                  ...(detail.mouChecks.length > 0
                    ? [
                        {
                          label: 'MOU 須備事項',
                          value: detail.mouChecks.map((c) => MOU_CHECK_LABELS[c] ?? c).join('；'),
                          span: 2 as const,
                        },
                      ]
                    : []),
                ],
              },
            ],
          },
        ],
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }

    case 'general_seal_request': {
      const detail = await getGeneralSealDetail(input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      pdfInput = {
        formName: '用印申請單(非合約類)',
        formNumber: detail.caseNumber,
        status: detail.status,
        version: detail.version,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        filerName:
          detail.filerEmployeeId !== detail.applicantEmployeeId ? detail.filerName : null,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        sections: [
          {
            title: '非合約類用印申請內容',
            blocks: [
              {
                kind: 'kv',
                items: [
                  { label: '申請日期', value: formatDay(detail.applicationDate) },
                  { label: '用印時效性', value: URGENCY_LABELS[detail.urgency] ?? detail.urgency },
                  { label: '期望完成日', value: formatDay(detail.expectedCompletionDate) },
                  {
                    label: '文件類別',
                    value: GENERAL_DOCUMENT_TYPE_LABELS[detail.documentType] ?? detail.documentType,
                  },
                  {
                    label: '印鑑名稱',
                    value: detail.seals.map((s) => SEAL_TYPE_LABELS[s] ?? s).join('、'),
                    span: 2,
                  },
                  { label: '文件說明', value: detail.documentDescription || '—', span: 2 },
                  { label: '出借印鑑', value: detail.lendSeal ? '是' : '否' },
                  ...(detail.lendSealNote
                    ? [{ label: '出借印鑑說明', value: detail.lendSealNote, span: 2 as const }]
                    : []),
                  ...(detail.remark ? [{ label: '備註', value: detail.remark, span: 2 as const }] : []),
                ],
              },
            ],
          },
        ],
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }

    case 'invoice_seal_request': {
      const detail = await getInvoiceSealDetail(input.formId);
      if (!detail) return { ok: false, status: 404, error: 'not_found' };
      const fmtDecimal = (d: string) =>
        centsToNumber(toCents(d)).toLocaleString('en-US', { maximumFractionDigits: 2 });
      pdfInput = {
        formName: '用印申請單(開立發票/Invoice)',
        formNumber: detail.caseNumber,
        status: detail.status,
        version: detail.version,
        applicantName: detail.applicantName,
        applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
        departmentName: detail.departmentName,
        filerName:
          detail.filerEmployeeId !== detail.applicantEmployeeId ? detail.filerName : null,
        submittedAt: timeline.submittedAt,
        approvedAt: lastApprovedAt,
        generatedAtText,
        sections: [
          {
            title: '開立發票與客戶資訊',
            blocks: [
              {
                kind: 'kv',
                items: [
                  { label: '申請日期', value: formatDay(detail.applicationDate) },
                  { label: '發票形式', value: INVOICE_TYPE_LABELS[detail.invoiceType] ?? detail.invoiceType },
                  { label: '印鑑名稱', value: INVOICE_SEAL_LABELS[detail.seal] ?? detail.seal },
                  { label: '客戶名稱', value: detail.customerName },
                  {
                    label: '客戶統編',
                    value: detail.customerTaxId === '0' ? '0（個人或國外客戶）' : detail.customerTaxId,
                  },
                  { label: '客戶電話', value: detail.customerPhone || '—' },
                  { label: '客戶地址', value: detail.customerAddress || '—', span: 2 },
                ],
              },
            ],
          },
          {
            title: '開立品項明細',
            blocks: [
              {
                kind: 'table',
                columns: [
                  { header: '#', align: 'center', weight: 0.45 },
                  { header: '品名', align: 'left', weight: 2.6 },
                  { header: '數量', align: 'right', weight: 0.8 },
                  { header: '幣別', align: 'center', weight: 0.7 },
                  { header: '未稅單價', align: 'right', weight: 1.2 },
                  { header: '未稅金額', align: 'right', weight: 1.25 },
                ],
                rows: detail.items.map((it) => [
                  String(it.lineNo),
                  it.itemName,
                  it.quantity.toLocaleString('en-US'),
                  it.currency,
                  fmtDecimal(it.unitPrice),
                  fmtDecimal(it.amount),
                ]),
                footerRows: [
                  {
                    label: '未稅金額合計',
                    value: `${detail.currency} ${fmtDecimal(detail.untaxedTotal)}`,
                  },
                  {
                    label: '含稅總計',
                    value: `${detail.currency} ${fmtDecimal(detail.totalAmount)}`,
                    emphasize: true,
                  },
                ],
              },
            ],
          },
        ],
        approvalNodes: timeline.nodes,
        previousRounds: timeline.previousRounds,
        approvedCompanySeals: timeline.approvedCompanySeals,
      };
      break;
    }
  }

  if (!pdfInput) {
    return { ok: false, status: 400, error: 'unsupported_form_type' };
  }

  const bytes = await renderEnterpriseFormPdf(pdfInput);
  const safeName = `${pdfInput.formNumber}-${pdfInput.formName.replace(/[\\/:*?"<>|]/g, '_')}.pdf`;
  return { ok: true, bytes, fileName: safeName };
}
