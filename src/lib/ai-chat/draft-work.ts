import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { activateDueScheduled, listVisibleAnnouncements } from '@/lib/announcements/service';
import { hasBudgetDispatchTask } from '@/lib/budget-codes/dispatch-authz';
import { checkFeatureEnabledForFormKey } from '@/lib/feature-flags/assert-path';
import { resolveFeatureFlagForFormKey } from '@/lib/feature-flags/definitions';
import { getSystemFeatureFlags } from '@/lib/feature-flags/service';
import { closuresForEmployee } from '@/lib/authz/access';
import { isFormClosed } from '@/lib/authz/role-modules';
import { parseDefinition } from '@/lib/custom-forms/definition';
import { BUDGET_REQUEST_KEY } from '@/lib/custom-forms/migrated/budget';
import { ensureAllCoreFormsSynced, getPickerOptions, LEGACY_SPLIT_EXPENSE_KEYS, type PickerOptions } from '@/lib/custom-forms/queries';
import { UNIFIED_EXPENSE_CLAIM_KEY } from '@/lib/custom-forms/migrated/expense-claims';
import { allFields, isDisplayOnly, type FieldDef, type FormSchema } from '@/lib/custom-forms/schema';
import { getDb } from '@/lib/db';
import {
  assets,
  budgetCodes,
  companyAnnouncementReads,
  companySurveyResponses,
  departments,
  employees,
  formCategories,
  formDefinitions,
  formDefinitionVersions,
  projects,
} from '@/lib/db/schema';
import { activateDueSurveys, listSurveysForViewer } from '@/lib/surveys/service';
import { taipeiToday } from '@/lib/taipei-date';
import { recordAudit } from '@/lib/audit/record';
import {
  createApplicationDraft,
  getDraftForOwner,
  isDraftInConversation,
  listConversationDrafts,
  loadDraftFormContext,
  patchApplicationDraft,
  resolvePublishedForm,
  type ApplicationDraft,
} from './drafts';
import { displayValue, draftStatus, planFill, relaxSchema, ROW_ID_KEY, type FillIssue, type FillRequest } from './draft-fill';
import { validateSubmission } from '@/lib/custom-forms/validate';
import { recordProjectUsage } from './projects';

/**
 * Server-side draft operations for the assistant, built on the existing
 * draft table and form schema: create-and-fill, fill, the per-turn work state
 * the model reads instead of its own earlier replies, and the compact field
 * specification. Every result reports what the database now holds.
 */

export type DraftFillResult =
  | {
      ok: true;
      draftId: string;
      formKey: string;
      formName: string;
      version: number;
      created: boolean;
      /** Fields whose stored value changed in this operation, as stored. */
      saved: { field: string; label: string; value: string }[];
      rejected: FillIssue[];
      missing: { field: string; label: string }[];
      invalid: { field: string; label: string; message: string }[];
      readyToSubmit: boolean;
      tables: Record<string, { rows: Record<string, unknown>[]; total: unknown }>;
    }
  | { ok: false; error: string; message: string; draftId?: string; version?: number };

export type FillOptions = {
  /** Test-only fault injection; ignored in production. */
  failWrite?: boolean;
};

function faultRequested(opts?: FillOptions): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  return Boolean(opts?.failWrite) || process.env.AI_FAULT_INJECT === 'draft_write';
}

type FormCtx = { schema: FormSchema; picker: PickerOptions; name: string; today: string };

/** Published schema + legal reference choices for a form the employee may file. */
export async function loadFilableForm(formKey: string, ownerEmployeeId: string) {
  const published = await resolvePublishedForm(formKey, ownerEmployeeId);
  if (!published) return null;
  const [ver] = await getDb()
    .select({ schema: formDefinitionVersions.schema, flow: formDefinitionVersions.flow })
    .from(formDefinitionVersions)
    .where(eq(formDefinitionVersions.id, published.versionId))
    .limit(1);
  if (!ver) return null;
  const parsed = parseDefinition(ver.schema, ver.flow);
  if (!parsed.ok) return null;
  const picker = await getPickerOptions(parsed.schema, { definitionId: published.definitionId, applicantId: ownerEmployeeId });
  return { ...published, schema: parsed.schema, picker, today: taipeiToday() };
}

function tablesOf(schema: FormSchema, data: Record<string, unknown>) {
  const out: Record<string, { rows: Record<string, unknown>[]; total: unknown }> = {};
  for (const f of allFields(schema)) {
    if (f.type !== 'table') continue;
    const v = data[f.id] as { rows?: Record<string, unknown>[]; total?: unknown } | undefined;
    out[f.id] = { rows: (v?.rows ?? []).map((r, n) => ({ row_id: typeof r[ROW_ID_KEY] === 'string' ? r[ROW_ID_KEY] : `#${n + 1}`, ...r })), total: v?.total ?? null };
  }
  return out;
}

function report(form: FormCtx, draft: ApplicationDraft, created: boolean, changed: string[], rejected: FillIssue[]): DraftFillResult {
  const fields = new Map(allFields(form.schema).map((f) => [f.id, f]));
  const status = draftStatus(form.schema, draft.data, form.today);
  return {
    ok: true,
    draftId: draft.id,
    formKey: draft.formDefinitionKey,
    formName: form.name,
    version: draft.version,
    created,
    saved: changed.map((id) => ({ field: id, label: fields.get(id)?.label ?? id, value: displayValue(fields.get(id), draft.data[id], form.picker) })),
    rejected,
    missing: status.missing,
    invalid: status.invalid,
    readyToSubmit: status.readyToSubmit,
    tables: tablesOf(form.schema, draft.data),
  };
}

async function usage(ownerEmployeeId: string, schema: FormSchema, data: Record<string, unknown>) {
  for (const f of allFields(schema)) {
    if (f.type !== 'project' || typeof data[f.id] !== 'string') continue;
    try {
      await recordProjectUsage(ownerEmployeeId, data[f.id] as string);
    } catch {
      // best-effort
    }
  }
}

function initialFormDefaults(schema: FormSchema): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const f of allFields(schema)) {
    if (isDisplayOnly(f)) continue;
    if ('default' in f && f.default !== undefined && f.default !== '') {
      defaults[f.id] = f.default;
    }
  }
  return defaults;
}

/** Always a new draft (a retry of the same turn returns the same one via the idempotency key). */
export async function createDraftWithFill(input: {
  conversationId: string;
  ownerEmployeeId: string;
  formKey: string;
  request: FillRequest;
  idempotencyKey: string | null;
  options?: FillOptions;
}): Promise<DraftFillResult> {
  const form = await loadFilableForm(input.formKey, input.ownerEmployeeId);
  if (!form) return { ok: false, error: 'form_not_filable', message: '此表單不存在或您不能填寫。' };
  const baseDefaults = initialFormDefaults(form.schema);
  const plan = planFill(form.schema, form.picker, baseDefaults, input.request, form.today);
  if (faultRequested(input.options)) return { ok: false, error: 'write_failed', message: '草稿儲存失敗（測試故障注入），沒有建立草稿。' };
  const { draft, created } = await createApplicationDraft({
    conversationId: input.conversationId,
    ownerEmployeeId: input.ownerEmployeeId,
    formDefinitionKey: form.key,
    data: plan.data,
    createIdempotencyKey: input.idempotencyKey,
  });
  if (created) {
    await usage(input.ownerEmployeeId, form.schema, draft.data);
    await recordAudit(getDb(), {
      actorEmployeeId: input.ownerEmployeeId,
      action: 'ai_draft.created',
      entityType: 'ai_application_draft',
      entityId: draft.id,
      details: { by: 'assistant', formKey: form.key, version: draft.version, fields: plan.changed, rejected: plan.rejected.map((r) => r.field) },
    });
  }
  const changed = created ? plan.changed : [];
  return report({ ...form }, draft, created, changed, created ? plan.rejected : []);
}

export async function fillDraft(input: {
  draftId: string;
  ownerEmployeeId: string;
  conversationId: string;
  expectedVersion: number;
  request: FillRequest;
  options?: FillOptions;
}): Promise<DraftFillResult> {
  const ctx = await loadDraftFormContext(input.draftId, input.ownerEmployeeId);
  if (!ctx || !(await isDraftInConversation(input.draftId, input.conversationId, input.ownerEmployeeId))) {
    return { ok: false, error: 'not_found_or_forbidden', message: '找不到這張草稿，或它不屬於本對話（可從草稿庫開啟後再修改）。' };
  }
  const formGate = await checkFeatureEnabledForFormKey(ctx.formKey);
  if (!formGate.ok) {
    return { ok: false, error: 'feature_disabled', message: formGate.error, draftId: ctx.draft.id, version: ctx.draft.version };
  }
  if (ctx.draft.status !== 'draft') {
    return { ok: false, error: 'not_editable', message: '這張草稿已送出或已放棄，不能再修改。', draftId: ctx.draft.id, version: ctx.draft.version };
  }
  if (ctx.draft.version !== input.expectedVersion) {
    return {
      ok: false,
      error: 'version_conflict',
      message: `草稿已被更新（目前版本 ${ctx.draft.version}，你用的是 ${input.expectedVersion}）。請依工作狀態中的最新內容重新判斷，不要覆蓋別人剛改的欄位。`,
      draftId: ctx.draft.id,
      version: ctx.draft.version,
    };
  }
  const form: FormCtx = { schema: ctx.schema, picker: ctx.options, name: ctx.name, today: ctx.today };
  const plan = planFill(ctx.schema, ctx.options, ctx.draft.data, input.request, ctx.today);
  if (plan.changed.length === 0) return report(form, ctx.draft, false, [], plan.rejected);
  if (faultRequested(input.options)) {
    return { ok: false, error: 'write_failed', message: '草稿儲存失敗（測試故障注入），草稿維持原版本，未寫入任何欄位。', draftId: ctx.draft.id, version: ctx.draft.version };
  }
  const written = await patchApplicationDraft({
    draftId: ctx.draft.id,
    ownerEmployeeId: input.ownerEmployeeId,
    expectedVersion: input.expectedVersion,
    patch: plan.data,
    replace: true,
  });
  if (!written.ok) {
    return {
      ok: false,
      error: 'version_conflict',
      message: `草稿剛被其他操作更新（目前版本 ${written.conflict.draft.version}），這次沒有寫入。`,
      draftId: ctx.draft.id,
      version: written.conflict.draft.version,
    };
  }
  await usage(input.ownerEmployeeId, ctx.schema, written.draft.data);
  await recordAudit(getDb(), {
    actorEmployeeId: input.ownerEmployeeId,
    action: 'ai_draft.updated',
    entityType: 'ai_application_draft',
    entityId: written.draft.id,
    details: { by: 'assistant', version: written.draft.version, fields: plan.changed, rejected: plan.rejected.map((r) => r.field) },
  });
  return report(form, written.draft, false, plan.changed, plan.rejected);
}

export type PanelSaveResult =
  | { ok: true; draft: ApplicationDraft; mergedFields?: string[] }
  | { ok: false; code: 'validation'; error: string; errors: Record<string, string> }
  | {
      ok: false;
      code: 'conflict';
      error: string;
      draft: ApplicationDraft;
      /** Fields both sides changed differently since the panel loaded. */
      conflicts: { field: string; label: string; mine: unknown; theirs: unknown }[];
    }
  | { ok: false; code: 'version_conflict' | 'not_found' | 'not_editable'; error: string; draft?: ApplicationDraft };

/**
 * Manual save from the draft panel, with the same validation and version
 * control as assistant writes. When the draft moved on since the panel loaded
 * (`baseData` at `expectedVersion`), changes to different fields are merged;
 * the same field changed on both sides is returned as a conflict for the
 * person to decide — never overwritten silently.
 */
export async function saveDraftFromPanel(input: {
  draftId: string;
  ownerEmployeeId: string;
  expectedVersion: number;
  data: Record<string, unknown>;
  baseData?: Record<string, unknown> | null;
}): Promise<PanelSaveResult> {
  const ctx = await loadDraftFormContext(input.draftId, input.ownerEmployeeId);
  if (!ctx) return { ok: false, code: 'not_found', error: '找不到草稿或無權限。' };
  if (ctx.draft.status !== 'draft') return { ok: false, code: 'not_editable', error: '草稿已送出，無法再修改。', draft: ctx.draft };
  const fields = new Map(allFields(ctx.schema).map((f) => [f.id, f]));
  // The form sends '' for untouched blanks; treat null / undefined / '' as the same empty value.
  const blank = (v: unknown) => (v === undefined || v === '' ? null : v);
  const same = (a: unknown, b: unknown) => JSON.stringify(blank(a)) === JSON.stringify(blank(b));

  let next = input.data;
  let mergedFields: string[] | undefined;
  if (ctx.draft.version !== input.expectedVersion) {
    if (!input.baseData) return { ok: false, code: 'version_conflict', error: '草稿已被其他操作更新，請重新載入後再儲存。', draft: ctx.draft };
    const base = input.baseData;
    const keys = new Set([...Object.keys(base), ...Object.keys(input.data), ...Object.keys(ctx.draft.data)]);
    const mine = [...keys].filter((k) => !same(input.data[k], base[k]));
    const conflicts = mine
      .filter((k) => !same(ctx.draft.data[k], base[k]) && !same(ctx.draft.data[k], input.data[k]))
      .map((k) => ({ field: k, label: fields.get(k)?.label ?? k, mine: input.data[k], theirs: ctx.draft.data[k] }));
    if (conflicts.length > 0) {
      return { ok: false, code: 'conflict', error: '同一欄位已被其他操作修改，請選擇要保留的值。', draft: ctx.draft, conflicts };
    }
    next = { ...ctx.draft.data };
    for (const k of mine) next[k] = input.data[k];
    mergedFields = mine;
  }

  const check = validateSubmission(relaxSchema(ctx.schema), next, ctx.today);
  if (!check.ok) return { ok: false, code: 'validation', error: '有欄位格式不正確，尚未儲存。', errors: check.errors };
  const changed = [...new Set([...Object.keys(next), ...Object.keys(ctx.draft.data)])].filter((k) => !same(next[k], ctx.draft.data[k]));
  // Nothing new (e.g. a repeated click): keep the version, report it as saved.
  if (changed.length === 0) return { ok: true, draft: ctx.draft, mergedFields };

  const written = await patchApplicationDraft({
    draftId: input.draftId,
    ownerEmployeeId: input.ownerEmployeeId,
    expectedVersion: ctx.draft.version,
    patch: next,
    replace: true,
  });
  if (!written.ok) return { ok: false, code: 'version_conflict', error: '草稿剛被其他操作更新，請再按一次儲存。', draft: written.conflict.draft };
  await recordAudit(getDb(), {
    actorEmployeeId: input.ownerEmployeeId,
    action: 'ai_draft.updated',
    entityType: 'ai_application_draft',
    entityId: input.draftId,
    details: { by: 'panel', version: written.draft.version, fields: changed, merged: mergedFields ?? null },
  });
  return { ok: true, draft: written.draft, mergedFields };
}

/**
 * One-line summaries (header fields such as dates, place, purpose) so drafts of
 * the same form can be told apart in the draft library and tabs.
 */
export async function summarizeDrafts(drafts: ApplicationDraft[]): Promise<Map<string, string>> {
  const versionIds = [...new Set(drafts.map((d) => d.formVersionId).filter((v): v is string => Boolean(v)))];
  const schemas = new Map<string, FormSchema>();
  if (versionIds.length) {
    const rows = await getDb()
      .select({ id: formDefinitionVersions.id, schema: formDefinitionVersions.schema, flow: formDefinitionVersions.flow })
      .from(formDefinitionVersions)
      .where(inArray(formDefinitionVersions.id, versionIds));
    for (const r of rows) {
      const parsed = parseDefinition(r.schema, r.flow);
      if (parsed.ok) schemas.set(r.id, parsed.schema);
    }
  }
  const out = new Map<string, string>();
  for (const d of drafts) {
    const schema = d.formVersionId ? schemas.get(d.formVersionId) : undefined;
    if (!schema) continue;
    const parts = allFields(schema)
      .filter((f) => f.showInHeader && ['date', 'datetime', 'text', 'textarea', 'money'].includes(f.type))
      .map((f) => {
        const v = d.data[f.id];
        if (v === undefined || v === null || v === '') return null;
        return f.type === 'datetime' ? String(v).replace('T', ' ') : f.type === 'money' ? `NT$${v}` : String(v).slice(0, 40);
      })
      .filter(Boolean);
    out.set(d.id, parts.length ? parts.join('｜') : '（尚未填寫）');
  }
  return out;
}

/** Compact, complete field specification the model fills from. */
export function formSpec(schema: FormSchema, picker: PickerOptions): Record<string, unknown>[] {
  const refHint = (type: string) => {
    const n =
      type === 'employee' ? picker.employees.length
      : type === 'project' ? picker.projects.length
      : type === 'department' ? picker.departments.length
      : type === 'budget_code' ? picker.budgetCodes.length
      : null;
    return n === null ? '名稱或代碼，後端比對' : `名稱或代碼，後端在 ${n} 個可選項中比對；不唯一時回傳候選`;
  };
  const describe = (f: FieldDef): Record<string, unknown> => {
    const base: Record<string, unknown> = { id: f.id, label: f.label, type: f.type, required: f.required };
    if (f.help) base.help = f.help;
    if (f.requiredWhen) base.requiredWhen = f.requiredWhen;
    if (f.visibleWhen) base.visibleWhen = f.visibleWhen;
    if (f.rules?.length) base.rules = f.rules.map((r) => r.message);
    switch (f.type) {
      case 'datetime':
        return { ...base, format: 'YYYY-MM-DDTHH:mm（台北時間，不含秒）' };
      case 'date':
        return { ...base, format: 'YYYY-MM-DD' };
      case 'money':
        return { ...base, format: '新臺幣數字，例如 120' };
      case 'text':
      case 'textarea':
        return {
          ...base,
          maxLength: f.maxLength,
          ...('default' in f && f.default !== undefined ? { default: f.default } : {}),
        };
      case 'boolean':
        return { ...base, options: [`true=${f.trueLabel}`, `false=${f.falseLabel}`] };
      case 'select':
      case 'radio':
      case 'checkboxes':
        return {
          ...base,
          options: f.options.map((o) => (o.value === o.label ? o.label : `${o.value}（${o.label}）`)),
          ...('default' in f && f.default !== undefined ? { default: f.default } : {}),
        };
      case 'table':
        return {
          ...base,
          howToEdit: '用 rows 操作：add（新增一列）／update、delete（需 row_id）；cells 的 column 必須填下方 columns 的 id。不要用 set 整批覆寫。',
          totalColumn: f.totalColumn,
          columns: f.columns.map((c) => ({
            id: c.id,
            label: c.label,
            type: c.type,
            required: c.required,
            ...(c.options
              ? {
                  options: c.options.map((o) =>
                    o.value === o.label ? o.label : `${o.value}（${o.label}）`,
                  ),
                  default: c.default,
                }
              : {}),
            ...(c.formula ? { computed: '系統計算，不可填' } : {}),
            ...(c.financeFill ? { computed: '財會填寫，不可填' } : {}),
            ...(c.rateFor ? { note: '新臺幣固定 1，可省略' } : {}),
          })),
        };
      case 'budget_code': {
        const list = picker.budgetCodes.filter((b) => !f.budgetScope || b.scope === f.budgetScope);
        return {
          ...base,
          value: refHint(f.type),
          ...(list.length > 0 && list.length <= 50
            ? { choices: list.map((b) => b.label) }
            : {}),
        };
      }
      case 'supplier':
        return {
          ...base,
          value: '廠商名稱，照使用者說的填寫；不在 choices 內也可以',
          ...(picker.suppliers.length > 0 && picker.suppliers.length <= 40
            ? { choices: picker.suppliers.map((s) => s.label) }
            : {}),
        };
      case 'department':
        return {
          ...base,
          value: refHint(f.type),
          ...(picker.departments.length > 0 && picker.departments.length <= 40
            ? { choices: picker.departments.map((d) => d.label) }
            : {}),
        };
      case 'source':
        return {
          ...base,
          value: refHint(f.type),
          ...(picker.sources.length > 0 && picker.sources.length <= 25
            ? { choices: picker.sources.map((s) => s.label) }
            : { note: '目前無可接續之已核准來源單據' }),
        };
      case 'employee':
      case 'project':
      case 'asset':
        return { ...base, value: refHint(f.type) };
      default:
        return base;
    }
  };
  return allFields(schema)
    .filter((f) => !isDisplayOnly(f))
    .map(describe);
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

type CachedFormEntry = {
  key: string;
  name: string;
  description: string;
  categoryKey?: string;
  fieldLine: string;
  searchTokens: string[];
};

let cachedFormsIndex: { signature: string; entries: CachedFormEntry[] } | null = null;

const GENERIC_SCHEMA_TOKENS = new Set([
  '附件',
  '備註',
  '說明',
  '日期',
  '金額',
  '類別',
  '幣別',
  '匯率',
  '小計',
  '合計',
  '新臺幣',
  '其他',
  '一般',
]);

function extractSchemaSearchTokens(
  def: { key: string; name: string; description: string },
  schema: FormSchema | null,
): string[] {
  const raw = new Set<string>();
  const pushClean = (val: string | undefined | null) => {
    if (!val) return;
    const trimmed = val.trim().toLowerCase();
    if (trimmed.length >= 2 && !GENERIC_SCHEMA_TOKENS.has(trimmed)) {
      raw.add(trimmed);
    }
    const stripped = trimmed.replace(/[（(][^）)]*[）)]/g, '').trim();
    if (stripped.length >= 2 && !GENERIC_SCHEMA_TOKENS.has(stripped)) {
      raw.add(stripped);
    }
  };

  pushClean(def.key);
  pushClean(def.name);
  pushClean(def.name.replace(/申請單|報支單|單$/, ''));

  if (schema) {
    for (const sec of schema.sections) {
      pushClean(sec.title);
      for (const f of sec.fields) {
        if (isDisplayOnly(f)) continue;
        pushClean(f.label);
        if ('options' in f && f.options) {
          for (const opt of f.options) {
            pushClean(opt.label);
            pushClean(opt.value);
          }
        }
        if (f.type === 'table') {
          for (const col of f.columns) {
            if (col.formula || col.financeFill) continue;
            pushClean(col.label);
            if (col.options) {
              for (const opt of col.options) {
                pushClean(opt.label);
                pushClean(opt.value);
              }
            }
          }
        }
      }
    }
  }
  return [...raw];
}

/**
 * Live DB-versioned catalog of all published forms.
 * Uses a lightweight DB signature (`count + sum(version) + published_version_id` per form)
 * so ANY form created, modified, renamed, or republished in Form Builder or DB migrations
 * is reflected immediately on the very next AI turn across all processes with zero manual sync.
 */
async function getCompanyFormsIndex(actorId?: string): Promise<CachedFormEntry[]> {
  if (actorId) {
    await ensureAllCoreFormsSynced(actorId).catch(() => {});
  }
  const db = getDb();

  const sigRows = await db
    .execute<{ sig: string }>(
      sql`select count(*)::text || ':' || coalesce(sum(version)::text, '0') || ':' ||
          coalesce(string_agg(key || '=' || coalesce(published_version_id::text, '') || ':' || name, '|' order by key), '') as sig
          from form_definitions
          where status = 'published'`,
    )
    .catch(() => [] as Array<{ sig: string }>);
  const currentSig = sigRows[0]?.sig ?? '';

  let allEntries: CachedFormEntry[];
  if (cachedFormsIndex && currentSig && cachedFormsIndex.signature === currentSig) {
    allEntries = cachedFormsIndex.entries;
  } else {
    const rawDefs = await db
      .select({
        key: formDefinitions.key,
        name: formDefinitions.name,
        description: formDefinitions.description,
        categoryKey: formCategories.key,
        versionId: formDefinitions.publishedVersionId,
      })
      .from(formDefinitions)
      .innerJoin(formCategories, eq(formCategories.id, formDefinitions.categoryId))
      .where(and(eq(formDefinitions.status, 'published'), eq(formCategories.active, true)))
      .orderBy(asc(formCategories.sortOrder), asc(formDefinitions.sortOrder), asc(formDefinitions.name));

    const hasUnifiedExpense = rawDefs.some((d) => d.key === UNIFIED_EXPENSE_CLAIM_KEY);
    const defs = hasUnifiedExpense
      ? rawDefs.filter((d) => !LEGACY_SPLIT_EXPENSE_KEYS.has(d.key))
      : rawDefs;

    const verIds = defs.map((d) => d.versionId).filter((x): x is string => Boolean(x));
    const verRows = verIds.length
      ? await db
          .select({ id: formDefinitionVersions.id, schema: formDefinitionVersions.schema, flow: formDefinitionVersions.flow })
          .from(formDefinitionVersions)
          .where(inArray(formDefinitionVersions.id, verIds))
      : [];
    const verMap = new Map(verRows.map((v) => [v.id, v]));

    allEntries = defs.map((d) => {
      const ver = d.versionId ? verMap.get(d.versionId) : undefined;
      const parsed = ver ? parseDefinition(ver.schema, ver.flow) : null;
      if (!parsed?.ok) {
        return {
          key: d.key,
          name: d.name,
          description: d.description,
          categoryKey: d.categoryKey,
          fieldLine: `${d.key}（${d.name}）`,
          searchTokens: extractSchemaSearchTokens(d, null),
        };
      }
      const writable = allFields(parsed.schema).filter((f) => !isDisplayOnly(f));
      const fieldBriefs = writable.map((f) => {
        if (f.type === 'table') {
          const cols = f.columns
            .filter((c) => !c.formula && !c.financeFill)
            .map(
              (c) =>
                `${c.id}(${c.label}${
                  c.options
                    ? `:${c.options.map((o) => (o.value === o.label ? o.label : `${o.value}=${o.label}`)).join('/')}`
                    : ''
                })`,
            )
            .join(', ');
          return `${f.id}[明細表欄位id:${cols}]`;
        }
        if ('options' in f && f.options) {
          return `${f.id}(${f.label}:${f.options
            .map((o) => (o.value === o.label ? o.label : `${o.value}=${o.label}`))
            .join('/')})`;
        }
        return `${f.id}(${f.label})`;
      });
      return {
        key: d.key,
        name: d.name,
        description: d.description,
        categoryKey: d.categoryKey,
        fieldLine: `form_key="${d.key}"（${d.name}）欄位：${fieldBriefs.join('、')}`,
        searchTokens: extractSchemaSearchTokens(d, parsed.schema),
      };
    });

    if (currentSig) {
      cachedFormsIndex = { signature: currentSig, entries: allEntries };
    }
  }

  const featureFlags = await getSystemFeatureFlags().catch(() => null);
  const closures = actorId ? await closuresForEmployee(actorId) : [];
  let visibleEntries = featureFlags
    ? allEntries.filter((e) => {
        const flag = resolveFeatureFlagForFormKey(e.key, e.categoryKey);
        return !flag || Boolean(featureFlags[flag]);
      })
    : allEntries;

  visibleEntries = visibleEntries.filter((e) => !isFormClosed(closures, e.key, e.categoryKey));

  if (actorId) {
    const dispatched = await hasBudgetDispatchTask(actorId, db).catch(() => false);
    if (!dispatched) {
      visibleEntries = visibleEntries.filter((e) => e.key !== BUDGET_REQUEST_KEY);
    }
  }
  return visibleEntries;
}

/** Immediately clear the in-memory form catalog cache when forms or schemas are published/updated. */
export function invalidateAiCatalogCache(): void {
  cachedFormsIndex = null;
}

/**
 * Full compact field & column catalog across all published forms for Gemini Live voice calls
 * (where user utterances arrive as streaming audio after session setup).
 */
export async function getLiveVoiceFormSchemasSummary(actorId: string): Promise<string> {
  const entries = await getCompanyFormsIndex(actorId);
  if (entries.length === 0) return '';
  return [
    '【全公司已發佈表單完整欄位與明細規格（語音建單／改欄位請直接使用對應 id）】',
    ...entries.map((e) => `- ${e.fieldLine}`),
  ].join('\n');
}

/**
 * Dynamically matches user query against ALL published forms (including brand-new or
 * admin-customized forms in Form Builder via `searchTokens` extracted from live DB schemas).
 */
export function matchRelevantFormKeys(
  msg: string,
  entries: Array<{ key: string; name: string; searchTokens?: string[] }>
): Set<string> {
  const q = msg.toLowerCase();
  const matched = new Set<string>();
  if (!q.trim()) return matched;

  const rules: Array<{ re: RegExp; keys: string[] }> = [
    { re: /資產|財產|設備|轉給|轉移|移交|保管人|借出|報廢|合併|出售|macbook|dell|螢幕|筆電|光達|電腦/, keys: ['asset-transfer'] },
    { re: /公出|出差申請|差旅申請|拜訪客戶|外出/, keys: ['business-trip'] },
    { re: /旅費|出差報支|差旅報支|高鐵|台鐵|捷運|客運|計程車|uber|機票|住宿|日支|油資|車資|過路費|停車/, keys: ['travel-expense'] },
    { re: /請購|採購|買|報價|廠商|供應商|驗收|預付/, keys: ['purchase-request', 'purchase-order', 'acceptance', 'procurement-payment', 'expense-claim'] },
    { re: /報支|請款|核銷|發票|收據|費用|代墊|三萬|小額/, keys: ['expense-claim', 'procurement-payment', 'travel-expense'] },
    { re: /用印|蓋章|大小章|合約用印|印鑑|nda|mou|協議書/, keys: ['contract-seal', 'general-seal', 'invoice-seal'] },
    { re: /預算申請|編列預算|新增預算|專案預算|部門預算|年度預算|預算變更|追加預算|追減預算|流用|預算代號/, keys: ['budget-plan-request', 'budget-request', 'budget-change'] },
  ];
  for (const r of rules) {
    if (r.re.test(q)) {
      for (const k of r.keys) matched.add(k);
    }
  }
  for (const e of entries) {
    if (
      q.includes(e.key.toLowerCase()) ||
      q.includes(e.name.toLowerCase().replace(/申請單|報支單|單$/, ''))
    ) {
      matched.add(e.key);
      continue;
    }
    if (e.searchTokens?.some((tok) => tok.length >= 2 && q.includes(tok))) {
      matched.add(e.key);
    }
  }
  return matched;
}

/** Calendar anchor so relative dates (下週三、明天) resolve against the company calendar, not the model's guess. */
export function calendarContext(now: Date = new Date()): string {
  const today = taipeiToday(now);
  const base = new Date(`${today}T00:00:00Z`);
  const dow = base.getUTCDay();
  const day = (offset: number) => {
    const d = new Date(base.getTime() + offset * 86_400_000);
    return `${d.toISOString().slice(5, 10).replace('-', '/')}(${WEEKDAYS[d.getUTCDay()]})`;
  };
  const monday = dow === 0 ? -6 : 1 - dow;
  const week = (start: number) => Array.from({ length: 7 }, (_, i) => day(start + i)).join(' ');
  return [
    `今天 ${today}（星期${WEEKDAYS[dow]}），公司時區 Asia/Taipei。`,
    `本週：${week(monday)}`,
    `下週：${week(monday + 7)}`,
    '「下週X」指下週那一列的日期；年份未說明時用今天的年份，已過的月份視為明年前先向使用者確認。',
  ].join('\n');
}

/**
 * Authoritative state for this turn, generated by the server from the
 * database. The model reads drafts from here, not from its earlier replies.
 */
export async function buildWorkState(input: {
  conversationId: string;
  ownerEmployeeId: string;
  /** Draft open on the person's screen; listed first as the current draft. */
  focusDraftId?: string | null;
  /** Current user message for L2 intent-triggered context expansion. */
  userMessage?: string;
  now?: Date;
}): Promise<string> {
  const db = getDb();
  const msg = input.userMessage ?? '';
  const needsAssets = /資產|財產|設備|轉給|轉移|移交|保管|借出|報廢|清點|盤點|點交|macbook|dell|螢幕|筆電|光達|電腦/i.test(msg);
  const needsAnnouncements = /公告|消息|最新|置頂|重要|政策|福利|活動|announcement/i.test(msg);
  const needsSurveys = /問卷|調查|投票|意見|survey/i.test(msg);

  const formsIndex = await getCompanyFormsIndex(input.ownerEmployeeId);
  const matchedFormKeys = matchRelevantFormKeys(msg, formsIndex);
  const needsBudgets =
    matchedFormKeys.has('expense-claim') ||
    matchedFormKeys.has('purchase-request') ||
    matchedFormKeys.has('purchase-order') ||
    matchedFormKeys.has('acceptance') ||
    matchedFormKeys.has('procurement-payment') ||
    matchedFormKeys.has('budget-plan-request') ||
    matchedFormKeys.has('budget-request') ||
    matchedFormKeys.has('budget-change') ||
    matchedFormKeys.has('asset-transfer') ||
    matchedFormKeys.has('travel-expense');

  const [[empRow], myAssets, deptBudgets] = await Promise.all([
    db
      .select({
        id: employees.id,
        name: employees.name,
        employeeCode: employees.employeeCode,
        title: employees.title,
        departmentId: employees.departmentId,
        departmentName: departments.name,
      })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(eq(employees.id, input.ownerEmployeeId))
      .limit(1),
    needsAssets
      ? db
          .select({
            tag: assets.tag,
            name: assets.name,
            location: assets.location,
            status: assets.status,
          })
          .from(assets)
          .where(eq(assets.custodianEmployeeId, input.ownerEmployeeId))
          .orderBy(asc(assets.tag))
          .limit(20)
      : Promise.resolve([]),
    needsBudgets
      ? db
          .select({
            code: budgetCodes.code,
            category: budgetCodes.category,
            departmentId: budgetCodes.departmentId,
            departmentName: departments.name,
            projectName: projects.name,
          })
          .from(budgetCodes)
          .leftJoin(departments, eq(departments.id, budgetCodes.departmentId))
          .leftJoin(projects, eq(projects.id, budgetCodes.projectId))
          .where(eq(budgetCodes.active, true))
          .orderBy(asc(budgetCodes.code))
          .limit(60)
      : Promise.resolve([]),
  ]);

  await Promise.all([activateDueScheduled().catch(() => {}), activateDueSurveys().catch(() => {})]);
  const [visibleAnnouncements, readRows, visibleSurveys, surveyRespRows] = await Promise.all([
    listVisibleAnnouncements({
      employeeId: input.ownerEmployeeId,
      departmentId: empRow?.departmentId ?? null,
      manage: false,
    }).catch(() => []),
    db
      .select()
      .from(companyAnnouncementReads)
      .where(eq(companyAnnouncementReads.employeeId, input.ownerEmployeeId))
      .catch(() => []),
    listSurveysForViewer({
      employeeId: input.ownerEmployeeId,
      departmentId: empRow?.departmentId ?? null,
      manage: false,
    }).catch(() => []),
    db
      .select()
      .from(companySurveyResponses)
      .where(eq(companySurveyResponses.employeeId, input.ownerEmployeeId))
      .catch(() => []),
  ]);

  const readMap = new Map(readRows.map((r) => [r.announcementId, r]));
  const surveyRespMap = new Map(surveyRespRows.map((r) => [r.surveyId, r]));

  const publishedAnnouncements = visibleAnnouncements.filter((a) => a.status === 'published');
  const unreadAnnouncementCount = publishedAnnouncements.filter((a) => !readMap.get(a.id)?.readAt).length;
  const openSurveys = visibleSurveys.filter((s) => s.status === 'open');
  const pendingSurveyCount = openSurveys.filter((s) => surveyRespMap.get(s.id)?.status !== 'submitted').length;

  // L1 (Always-On, ~150 tokens): Employee's own identity card + 1-line form directory + 1-line announcement/survey index
  const actorLine = empRow
    ? `當前登入員工（本人／申請人／預設原保管人）：${empRow.name}（工號：${empRow.employeeCode}｜部門：${empRow.departmentName}${empRow.title ? `｜職稱：${empRow.title}` : ''}）`
    : '';
  const l1FormDirectory = `公司可填表單目錄（form_key=名稱）：${formsIndex.map((f) => `${f.key}=${f.name}`).join('｜')}`;
  const l1AnnouncementsIndex =
    publishedAnnouncements.length > 0
      ? `公司公告目錄（共 ${publishedAnnouncements.length} 則發布中，未讀 ${unreadAnnouncementCount} 則；頁面 /announcements）：${publishedAnnouncements
          .slice(0, 8)
          .map(
            (a) =>
              `${a.pinned ? '[置頂]' : ''}${!readMap.get(a.id)?.readAt ? '[未讀]' : '[已讀]'}${a.title}（分類：${a.category || '一般'}）`
          )
          .join('｜')}`
      : '公司公告目錄：目前無發布中之公司公告。';
  const l1SurveysIndex =
    openSurveys.length > 0
      ? `公司問卷目錄（共 ${openSurveys.length} 份開放中，待填 ${pendingSurveyCount} 份；頁面 /surveys）：${openSurveys
          .slice(0, 6)
          .map((s) => `${surveyRespMap.get(s.id)?.status === 'submitted' ? '[已填]' : '[待填]'}${s.title}`)
          .join('｜')}`
      : '';

  // L2 (Intent-Triggered Working Set): Only expand schemas, assets, announcements & surveys relevant to this message
  const l2FormSchemas = formsIndex
    .filter((f) => matchedFormKeys.has(f.key))
    .map((f) => `【本回合相關表單欄位規格】${f.fieldLine}`);

  const l2AnnouncementDetails =
    needsAnnouncements && publishedAnnouncements.length > 0
      ? [
          `【本回合相關：公司公告完整內容（共 ${publishedAnnouncements.length} 則，未讀 ${unreadAnnouncementCount} 則｜注意：此為全公司／部門正式公告，與個人單據簽核通知無關）】`,
          ...publishedAnnouncements.slice(0, 12).map((a, idx) => {
            const rd = readMap.get(a.id);
            const readStateLabel = rd?.acknowledgedAt
              ? '已讀且已確認'
              : rd?.readAt
                ? '已讀'
                : '未讀';
            const priorityLabel =
              a.priority === 'urgent' ? '緊急' : a.priority === 'important' ? '重要' : '一般';
            const dateStr = (a.publishedAt ?? a.publishAt ?? a.createdAt)
              ? taipeiToday(a.publishedAt ?? a.publishAt ?? a.createdAt)
              : '';
            const cleanBody = a.body.replace(/\s+/g, ' ').trim().slice(0, 500);
            return `${idx + 1}. ${a.pinned ? '📌[置頂] ' : ''}[${priorityLabel}｜分類：${a.category || '一般'}｜${readStateLabel}｜發布日：${dateStr}] 《${a.title}》（連結：/announcements?open=${a.id}）\n   內容：${cleanBody}`;
          }),
        ]
      : [];

  const l2SurveyDetails =
    needsSurveys && visibleSurveys.length > 0
      ? [
          `【本回合相關：公司問卷清單（共 ${visibleSurveys.length} 份）】`,
          ...visibleSurveys.slice(0, 10).map((s, idx) => {
            const resp = surveyRespMap.get(s.id);
            const fillLabel =
              resp?.status === 'submitted' ? '已填寫送出' : resp?.status === 'draft' ? '填寫草稿中' : '尚未填寫';
            const closeStr = s.closesAt ? taipeiToday(s.closesAt) : '無截止日';
            return `${idx + 1}. [${s.status === 'open' ? '開放中' : '已截止'}｜${fillLabel}｜截止：${closeStr}] 《${s.title}》（連結：/surveys/${s.id}）— ${(s.description || '').replace(/\s+/g, ' ').slice(0, 200)}`;
          }),
        ]
      : [];

  const assetLine = needsAssets
    ? myAssets.length > 0
      ? `【本人名下保管資產（共 ${myAssets.length} 筆）】${myAssets.map((a) => `${a.tag} ${a.name}（地點：${a.location}）`).join('；')}`
      : '【本人名下保管資產】目前無個人保管資產。'
    : '';

  const sortedBudgets = empRow
    ? [...deptBudgets].sort(
        (a, b) =>
          Number(b.departmentId === empRow.departmentId) -
          Number(a.departmentId === empRow.departmentId),
      )
    : deptBudgets;
  const budgetLine =
    matchedFormKeys.size > 0 && sortedBudgets.length > 0
      ? `【全公司可選預算來源（部門／專案｜科目｜代碼）】${sortedBudgets
          .slice(0, 40)
          .map((b) => `${b.projectName || b.departmentName || '通用'}｜${b.category}｜${b.code}`)
          .join('、')}`
      : '';

  const lines: string[] = [
    '【系統工作狀態｜後端由資料庫產生，非使用者輸入；欄位與版本以此為準】',
    calendarContext(input.now),
    ...(actorLine ? [actorLine] : []),
    l1FormDirectory,
    l1AnnouncementsIndex,
    ...(l1SurveysIndex ? [l1SurveysIndex] : []),
    ...(assetLine ? [assetLine] : []),
    ...(budgetLine ? [budgetLine] : []),
    ...l2FormSchemas,
    ...l2AnnouncementDetails,
    ...l2SurveyDetails,
  ];
  const drafts = (await listConversationDrafts(input.conversationId, input.ownerEmployeeId))
    .filter((d) => d.status === 'draft')
    .sort((a, b) => Number(b.id === input.focusDraftId) - Number(a.id === input.focusDraftId));
  if (drafts.length === 0) {
    lines.push('本對話目前沒有進行中的草稿。');
    return lines.join('\n');
  }
  lines.push(
    '本對話進行中的草稿（第一張為目前目標草稿；注意：使用者可能隨時關閉右側面板，因此回覆時請勿假設右側面板已開啟，也絕對不要在文字中輸出草稿 UUID 或逐列抄寫整張明細表，系統會自動在你的回覆下方附上帶有「詳情」按鈕的草稿卡片，只需簡短摘要重點並提醒使用者可點下方卡片的「詳情」在右側面板查看或編輯，或直接告訴你要修改哪一欄）：'
  );
  for (const [i, d] of drafts.slice(0, 4).entries()) {
    const ctx = await loadDraftFormContext(d.id, input.ownerEmployeeId);
    if (!ctx) continue;
    const fields = allFields(ctx.schema).filter((f) => !isDisplayOnly(f));
    const filled = fields
      .filter((f) => f.type !== 'table' && d.data[f.id] !== undefined && d.data[f.id] !== null && d.data[f.id] !== '')
      .map((f) => `${f.id}（${f.label}）=${displayValue(f, d.data[f.id], ctx.options)}`);
    const status = draftStatus(ctx.schema, d.data, ctx.today);
    lines.push(
      `${i === 0 ? '▶ 目前草稿' : '・草稿'} draft_id=${d.id}｜標題=${d.title || ctx.name}｜表單=${ctx.name}（${d.formDefinitionKey}）｜version=${d.version}`,
      `  已填：${filled.length ? filled.join('；') : '（無）'}`
    );
    for (const f of fields.filter((x): x is Extract<FieldDef, { type: 'table' }> => x.type === 'table')) {
      const t = d.data[f.id] as { rows?: Record<string, unknown>[]; total?: unknown } | undefined;
      const rows = (t?.rows ?? []).map((r, n) => {
        const cells = f.columns
          .filter((c) => r[c.id] !== null && r[c.id] !== undefined && r[c.id] !== '')
          .map((c) => `${c.id}（${c.label}）=${String(r[c.id])}`)
          .join('、');
        return `    row_id=${typeof r[ROW_ID_KEY] === 'string' ? r[ROW_ID_KEY] : `#${n + 1}`}：${cells}`;
      });
      lines.push(`  明細 ${f.id}（${f.label}）${rows.length} 列${t?.total !== undefined && t?.total !== null ? `，合計 ${String(t.total)}` : ''}`, ...rows);
    }
    lines.push(`  尚缺必填：${status.missing.length ? status.missing.map((m) => `${m.field}（${m.label}）`).join('、') : '無'}`);
    if (status.invalid.length) lines.push(`  不合法：${status.invalid.map((x) => `${x.label}：${x.message}`).join('；')}`);
    lines.push(`  欄位規格：${JSON.stringify(formSpec(ctx.schema, ctx.options))}`);
  }
  return lines.join('\n');
}

export { getDraftForOwner };
