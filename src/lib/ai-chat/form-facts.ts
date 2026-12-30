import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import {
  approvalSteps,
  assets,
  budgetCodes,
  departments,
  employees,
  formDefinitions,
  formDefinitionVersions,
  formSubmissionAssetLines,
  formSubmissions,
  projects,
} from '@/lib/db/schema';
import { isUuid } from '@/lib/authz/forms';
import { formatAssetTransferTypeLabel } from '@/lib/asset-transfers/constants';
import { parseDefinition } from '@/lib/custom-forms/definition';
import { allFields, isInternalColumn, type FormSchema, type TableColumn } from '@/lib/custom-forms/schema';
import { FORM_LABELS, FORM_TABLE, type FormType } from '@/lib/procurement/form-registry';

/**
 * What a reminder says about a form, read from the form itself so it can never
 * disagree with the record. No model is involved: this keeps working when the
 * model does not.
 */

export type FormRef = { formType: string; formId: string };

export type FormFacts = {
  label: string;
  formNumber: string;
  applicantId: string | null;
  applicantName: string | null;
  filerId: string | null;
  status: string;
  what: string | null;
  when: string | null;
  where: string | null;
  amount: number | null;
};

type FieldMap = { what?: string[]; when?: string[]; where?: string[] };

const EXPENSE: FieldMap = { what: ['items', 'remark'], when: ['expectedPaymentDate'] };

/** Fields that identify each form to a person. Designer forms not listed fall back to `guessMap`. */
const FIELD_MAP: Record<string, FieldMap> = {
  'business-trip': { what: ['purpose'], when: ['tripStartAt', 'tripEndAt'], where: ['location'] },
  'travel-expense': { what: ['purpose'], when: ['tripStartDate', 'tripEndDate'] },
  'contract-seal': { what: ['subject'], when: ['expectedCompletionDate'], where: ['counterparty'] },
  'general-seal': { what: ['documentDescription', 'remark'], when: ['expectedCompletionDate'] },
  'invoice-seal': { what: ['customerName'] },
  'department-expense': EXPENSE,
  'minor-expense': EXPENSE,
  'project-expense': EXPENSE,
  'revenue-expense': EXPENSE,
  'expense-claim': EXPENSE,
  'procurement-payment': EXPENSE,
  'standalone-payment': EXPENSE,
  'asset-transfer': { what: ['items', 'remark'] },
  'purchase-request': { what: ['items'] },
  'purchase-order': { what: ['items'] },
  'budget-request': { what: ['items'] },
  'budget-plan-request': { what: ['planTitle', 'items'] },
  'budget-change': { what: ['reason'] },
  acceptance: { what: ['items'], when: ['acceptanceDate'] },
};

const WHAT_LABEL = /事由|目的|用途|主旨|標的|說明|名稱/;

function guessMap(schema: FormSchema): FieldMap {
  const fields = allFields(schema);
  const texts = fields.filter((f) => f.type === 'text' || f.type === 'textarea');
  const named = texts.find((f) => WHAT_LABEL.test(f.label)) ?? texts[0] ?? fields.find((f) => f.type === 'table');
  const dates = fields.filter((f) => f.type === 'date' || f.type === 'datetime').slice(0, 2);
  return { what: named ? [named.id] : [], when: dates.map((f) => f.id) };
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

const DESCRIPTIVE_COL_ID =
  /^(description|itemName|name|subject|purpose|summary|workContent|reason|remark|note)$/i;
const DESCRIPTIVE_COL_LABEL = /說明|品名|名稱|內容|事由|用途|原因|分析/;
const CODE_LIKE_COL_ID =
  /^(code|itemCode|accountNumber|propertyTag|unit|currency|taxType|rowOrigin)$/i;
const CATEGORY_COL_ID = /^(category|reason|type|transferType)$/i;
const CATEGORY_COL_LABEL = /會計科目|預算類別|科目|類別|項目|異動原因/;

function resolveSelectLabel(col: TableColumn, rawVal: unknown): string | null {
  const raw = textOf(rawVal);
  if (!raw) return null;
  if (col.type === 'select' && col.options) {
    const matched = col.options.find((o) => o.value === raw);
    if (matched) {
      // Strip technical prefixes like "SE17｜69002201 雜項購置" -> "雜項購置"
      const stripped = matched.label
        .replace(/^[A-Z0-9_-]+[｜|]\s*\d+\s*/i, '')
        .trim();
      return stripped || matched.label;
    }
  }
  // ISS-086: 資產異動原因／類型列舉代碼保險轉中文，避免流出 `custodian_change` 等原始代碼
  if (/^(reason|transferType)$/i.test(col.id)) {
    return formatAssetTransferTypeLabel(raw) || raw;
  }
  return raw;
}

function cleanProjectOrDeptName(name: string): string {
  return name.replace(/^\d+\.\s*\[[^\]]+\]\s*/, '').trim();
}

function firstRowText(schema: FormSchema, fieldId: string, value: unknown): string | null {
  const field = allFields(schema).find((f) => f.id === fieldId);
  if (field?.type !== 'table') return null;
  const rows = (value as { rows?: Record<string, unknown>[] } | null)?.rows ?? [];
  if (rows.length === 0) return null;

  // 1. Prefer semantic human-readable text columns over raw technical code columns
  const textCols = field.columns.filter((c) => c.type === 'text' && !isInternalColumn(c));
  const preferredCol =
    textCols.find(
      (c) =>
        (DESCRIPTIVE_COL_ID.test(c.id) || DESCRIPTIVE_COL_LABEL.test(c.label)) &&
        !CODE_LIKE_COL_ID.test(c.id) &&
        rows.some((r) => Boolean(textOf(r[c.id])))
    ) ??
    textCols.find(
      (c) => !CODE_LIKE_COL_ID.test(c.id) && rows.some((r) => Boolean(textOf(r[c.id])))
    ) ??
    textCols.find((c) => rows.some((r) => Boolean(textOf(r[c.id]))));

  const descRow = preferredCol
    ? rows.find((r) => Boolean(textOf(r[preferredCol.id])))
    : undefined;
  const descText = preferredCol && descRow ? textOf(descRow[preferredCol.id]) : null;

  // 2. Extract distinct category / reason badges from select columns when present
  const catCol = field.columns.find(
    (c) =>
      c.type === 'select' &&
      (CATEGORY_COL_ID.test(c.id) || CATEGORY_COL_LABEL.test(c.label))
  );
  const categories = catCol
    ? [
        ...new Set(
          rows
            .map((r) => resolveSelectLabel(catCol, r[catCol.id]))
            .filter((v): v is string => Boolean(v))
        ),
      ]
    : [];

  const catPrefix =
    categories.length > 0 && (!descText || !categories.includes(descText))
      ? `【${categories.slice(0, 2).join('、')}${categories.length > 2 ? '等' : ''}】`
      : '';

  const coreText = descText
    ? `${catPrefix}${clip(descText, catPrefix ? 46 : 56)}`
    : categories.length > 0
      ? categories.slice(0, 3).join('、')
      : null;

  if (!coreText) return null;
  return rows.length > 1 ? `${coreText} 等 ${rows.length} 項` : coreText;
}

const displayDate = (s: string) => s.replace('T', ' ');

/** One date, or start ～ end; the same value twice is a single day. */
export function dateRange(values: (string | null)[]): string | null {
  const parts = [...new Set(values.filter((v): v is string => Boolean(v)).map(displayDate))];
  return parts.length ? parts.join(' ～ ') : null;
}

/** Pure mapping from a submission's data to its identifying facts. Sensitive fields are never used. */
export function factsFromData(
  key: string,
  schema: FormSchema,
  data: Record<string, unknown>
): Pick<FormFacts, 'what' | 'when' | 'where'> {
  const map = FIELD_MAP[key] ?? guessMap(schema);
  const byId = new Map(allFields(schema).map((f) => [f.id, f]));
  const readable = (id: string) => {
    const f = byId.get(id);
    return f && !('sensitive' in f && f.sensitive) ? data[id] : undefined;
  };
  const first = (ids: string[] | undefined) => {
    for (const id of ids ?? []) {
      const v = readable(id);
      const plain = textOf(v);
      if (plain) return clip(plain, 72);
      const fromTable = firstRowText(schema, id, v);
      if (fromTable) return fromTable;
    }
    return null;
  };
  return {
    what: first(map.what),
    where: first(map.where),
    when: dateRange((map.when ?? []).map((id) => textOf(readable(id)))),
  };
}

/** `事由 · 地點 · 日期 · NT$ 金額`; absent facts are left out rather than guessed. */
export function factsLine(f: Pick<FormFacts, 'what' | 'when' | 'where' | 'amount'>): string {
  const money = f.amount === null ? null : `NT$ ${f.amount.toLocaleString('en-US')}`;
  return [f.what, f.where, f.when, money].filter(Boolean).join(' · ');
}

const toAmount = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const refKey = (r: FormRef) => `${r.formType}:${r.formId}`;

const CHANGE_TYPE_LABELS: Record<string, string> = {
  increase: '追加預算',
  decrease: '追減預算',
  reallocate: '預算流用',
};

async function customFacts(ids: string[], out: Map<string, FormFacts>) {
  if (ids.length === 0) return;
  const db = getDb();
  const rows = await db
    .select({
      id: formSubmissions.id,
      formNumber: formSubmissions.formNumber,
      status: formSubmissions.status,
      data: formSubmissions.data,
      totalAmount: formSubmissions.totalAmount,
      applicantId: formSubmissions.applicantEmployeeId,
      filerId: formSubmissions.filedByEmployeeId,
      applicantName: employees.name,
      key: formDefinitions.key,
      name: formDefinitions.name,
      versionId: formSubmissions.versionId,
    })
    .from(formSubmissions)
    .innerJoin(formDefinitions, eq(formDefinitions.id, formSubmissions.definitionId))
    .innerJoin(employees, eq(employees.id, formSubmissions.applicantEmployeeId))
    .where(inArray(formSubmissions.id, ids));
  if (rows.length === 0) return;

  // Many forms share a few versions: read and parse each definition once, not once per form.
  const versions = await db
    .select({ id: formDefinitionVersions.id, schema: formDefinitionVersions.schema, flow: formDefinitionVersions.flow })
    .from(formDefinitionVersions)
    .where(inArray(formDefinitionVersions.id, [...new Set(rows.map((r) => r.versionId))]));
  const definitions = new Map(versions.map((v) => [v.id, parseDefinition(v.schema, v.flow)]));

  // Collect reference IDs needed to enrich budget-request, budget-change, and asset-transfer summaries
  const deptIds = new Set<string>();
  const projIds = new Set<string>();
  const budgetCodeIds = new Set<string>();
  const assetIds = new Set<string>();
  const assetTransferSubIds: string[] = [];

  for (const r of rows) {
    const data = ((r.data ?? {}) as Record<string, unknown>);
    if (r.key === 'budget-request' || r.key === 'budget-plan-request') {
      if (isUuid(data.targetDepartmentId)) deptIds.add(data.targetDepartmentId);
      if (isUuid(data.targetProjectId)) projIds.add(data.targetProjectId);
    } else if (r.key === 'budget-change') {
      if (isUuid(data.budgetCodeId)) budgetCodeIds.add(data.budgetCodeId);
    } else if (r.key === 'asset-transfer') {
      assetTransferSubIds.push(r.id);
      const itemsRows = (data.items as { rows?: Record<string, unknown>[] } | null)?.rows ?? [];
      for (const ir of itemsRows) {
        if (isUuid(ir.assetId)) assetIds.add(ir.assetId);
      }
    }
  }

  const [deptRows, projRows, bcRows, assetRows, appliedAssetLines] = await Promise.all([
    deptIds.size > 0
      ? db
          .select({ id: departments.id, code: departments.code, name: departments.name })
          .from(departments)
          .where(inArray(departments.id, [...deptIds]))
      : Promise.resolve([]),
    projIds.size > 0
      ? db
          .select({ id: projects.id, code: projects.code, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, [...projIds]))
      : Promise.resolve([]),
    budgetCodeIds.size > 0
      ? db
          .select({ id: budgetCodes.id, code: budgetCodes.code, category: budgetCodes.category })
          .from(budgetCodes)
          .where(inArray(budgetCodes.id, [...budgetCodeIds]))
      : Promise.resolve([]),
    assetIds.size > 0
      ? db
          .select({ id: assets.id, tag: assets.tag, name: assets.name })
          .from(assets)
          .where(inArray(assets.id, [...assetIds]))
      : Promise.resolve([]),
    assetTransferSubIds.length > 0
      ? db
          .select({
            submissionId: formSubmissionAssetLines.submissionId,
            assetTag: formSubmissionAssetLines.assetTag,
            assetName: formSubmissionAssetLines.assetName,
            newLocation: formSubmissionAssetLines.newLocation,
            reason: formSubmissionAssetLines.reason,
          })
          .from(formSubmissionAssetLines)
          .where(inArray(formSubmissionAssetLines.submissionId, assetTransferSubIds))
      : Promise.resolve([]),
  ]);

  const deptById = new Map(deptRows.map((d) => [d.id, d]));
  const projById = new Map(projRows.map((p) => [p.id, p]));
  const bcById = new Map(bcRows.map((b) => [b.id, b]));
  const assetById = new Map(assetRows.map((a) => [a.id, a]));
  const assetLinesBySub = new Map<string, typeof appliedAssetLines>();
  for (const line of appliedAssetLines) {
    const list = assetLinesBySub.get(line.submissionId) ?? [];
    list.push(line);
    assetLinesBySub.set(line.submissionId, list);
  }

  for (const r of rows) {
    const rawData = ((r.data ?? {}) as Record<string, unknown>);
    const parsed = definitions.get(r.versionId);
    const facts = parsed?.ok
      ? factsFromData(r.key, parsed.schema, rawData)
      : { what: null, when: null, where: null };

    if (r.key === 'budget-request' || r.key === 'budget-plan-request') {
      const fy = textOf(rawData.fiscalYear);
      const isProject = rawData.budgetScope === 'project';
      const targetProj = isUuid(rawData.targetProjectId) ? projById.get(rawData.targetProjectId) : undefined;
      const targetDept = isUuid(rawData.targetDepartmentId) ? deptById.get(rawData.targetDepartmentId) : undefined;
      const newProjCode = textOf(rawData.newProjectCode);
      const newProjName = textOf(rawData.newProjectName);
      const unitLabel = isProject
        ? targetProj
          ? cleanProjectOrDeptName(targetProj.name) || targetProj.code
          : newProjName || newProjCode || '專案預算'
        : targetDept
          ? cleanProjectOrDeptName(targetDept.name) || targetDept.code
          : '部門預算';
      const headerTag = [fy ? `${fy} 年度` : null, unitLabel].filter(Boolean).join('');

      let cleanWhat = facts.what;
      if (cleanWhat && fy) {
        // Avoid repeating "116 年度" twice when headerTag already states "116 年度營業行銷部"
        cleanWhat = cleanWhat.replace(new RegExp(`^(【[^】]+】)\\s*${fy}\\s*年度\\s*`), '$1');
      }
      facts.what = [headerTag, cleanWhat].filter(Boolean).join(' · ') || null;
    } else if (r.key === 'budget-change') {
      const changeLabel = CHANGE_TYPE_LABELS[String(rawData.changeType ?? '')] ?? '預算變更';
      const bc = isUuid(rawData.budgetCodeId) ? bcById.get(rawData.budgetCodeId) : undefined;
      const bcTag = bc ? `【${changeLabel}｜${bc.category}（${bc.code}）】` : `【${changeLabel}】`;
      facts.what = facts.what ? `${bcTag}${facts.what}` : bcTag;
    } else if (r.key === 'asset-transfer') {
      const applied = assetLinesBySub.get(r.id);
      if (applied && applied.length > 0) {
        const first = applied[0]!;
        const suffix = applied.length > 1 ? ` 等 ${applied.length} 項` : '';
        const reasonLabel = formatAssetTransferTypeLabel(first.reason) || first.reason;
        facts.what = `【${reasonLabel}】${first.assetTag} ${first.assetName} → ${first.newLocation}${suffix}`;
      } else {
        const itemsRows = (rawData.items as { rows?: Record<string, unknown>[] } | null)?.rows ?? [];
        const firstRow = itemsRows[0];
        const firstAsset = firstRow && isUuid(firstRow.assetId) ? assetById.get(firstRow.assetId) : undefined;
        if (firstAsset) {
          const suffix = itemsRows.length > 1 ? ` 等 ${itemsRows.length} 項` : '';
          const loc = firstRow ? textOf(firstRow.newLocation) : null;
          const rawReason = firstRow ? textOf(firstRow.reason) : null;
          const reasonTag = rawReason
            ? `【${formatAssetTransferTypeLabel(rawReason) || rawReason}】`
            : '';
          facts.what = `${reasonTag}${firstAsset.tag} ${firstAsset.name}${loc ? ` → ${loc}` : ''}${suffix}`;
        }
      }
    }

    out.set(refKey({ formType: 'custom', formId: r.id }), {
      label: r.name,
      formNumber: r.formNumber,
      applicantId: r.applicantId,
      applicantName: r.applicantName,
      filerId: r.filerId ?? r.applicantId,
      status: r.status,
      amount: toAmount(r.totalAmount),
      ...facts,
    });
  }
}

/** Forms from before the designer: one table per type, so read what the row happens to have. */
async function legacyFacts(ref: FormRef, out: Map<string, FormFacts>) {
  const formType = ref.formType as FormType;
  if (!(formType in FORM_TABLE)) return;
  const [row] = await getDb().execute<{ row: Record<string, unknown>; applicant_name: string | null; case_number: string | null }>(sql`
    select to_jsonb(f) as row, e.name as applicant_name, pc.case_number
      from ${sql.identifier(FORM_TABLE[formType])} f
      left join employees e on e.id = f.applicant_employee_id
      left join procurement_cases pc on pc.id = f.procurement_case_id
     where f.id = ${ref.formId}
     limit 1`);
  if (!row) return;
  const r = row.row;
  out.set(refKey(ref), {
    label: FORM_LABELS[formType] ?? '單據',
    formNumber: row.case_number ?? '',
    applicantId: textOf(r.applicant_employee_id),
    applicantName: row.applicant_name,
    filerId: textOf(r.applicant_employee_id),
    status: String(r.status ?? ''),
    what: [r.purpose, r.subject, r.description, r.remark].map(textOf).find(Boolean) ?? null,
    when: null,
    where: null,
    amount: toAmount(r.total_amount),
  });
}

export async function loadFormFacts(refs: FormRef[]): Promise<Map<string, FormFacts>> {
  const out = new Map<string, FormFacts>();
  const unique = [...new Map(refs.map((r) => [refKey(r), r])).values()];
  await customFacts(unique.filter((r) => r.formType === 'custom').map((r) => r.formId), out);
  for (const r of unique.filter((x) => x.formType !== 'custom')) await legacyFacts(r, out);
  return out;
}

export const factsFor = (map: Map<string, FormFacts>, ref: FormRef) => map.get(refKey(ref)) ?? null;

/** The text the approver wrote when returning the form; null when none was recorded. */
export async function loadReturnReason(ref: FormRef): Promise<string | null> {
  const [row] = await getDb()
    .select({ comment: approvalSteps.comment })
    .from(approvalSteps)
    .where(and(eq(approvalSteps.formType, ref.formType), eq(approvalSteps.formId, ref.formId), eq(approvalSteps.status, 'returned')))
    .orderBy(desc(approvalSteps.actedAt))
    .limit(1);
  return textOf(row?.comment);
}
