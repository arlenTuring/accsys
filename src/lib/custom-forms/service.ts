import { and, count, eq, inArray, sql } from 'drizzle-orm';
import { resolveFlowInTx } from '@/lib/approval/flow/load';
import type { FlowContext, FlowDef, ResolvedStep } from '@/lib/approval/flow/types';
import { recordAudit } from '@/lib/audit/record';
import { isUuid } from '@/lib/authz/forms';
import { ACTIVE_ASSET_STATUSES, type AssetStatus } from '@/lib/asset-transfers/constants';
import {
  BUDGET_DISPATCH_REQUIRED_MESSAGE,
  hasBudgetDispatchTask,
  isBudgetRequestFormKey,
} from '@/lib/budget-codes/dispatch-authz';
import { isConfiguredFilingAgent } from '@/lib/filing-agents/queries';
import {
  assets,
  attachments,
  budgetCodes,
  departments,
  employeeAccessRoles,
  employeeJobRoles,
  employees,
  formDefinitions,
  formDefinitionVersions,
  formSubmissions,
  jobRoles,
  notifications,
  procurementCases,
  projects,
  suppliers,
} from '@/lib/db/schema';
import { ASSET_TRANSFER_FORM } from './migrated/asset-transfer';
import {
  BUDGET_PLAN_REQUEST_KEY,
  checkNewProjectCodeAvailability,
  type ReservedProjectCodeOption,
} from './migrated/budget';
import { HISTORICAL_YEAR_GROUPS } from '@/lib/projects/historical-projects-data';
import { ensureAssetTransferPublished } from './queries';
import { projectUsableBy } from '@/lib/projects/access';
import { taipeiToday } from '@/lib/taipei-date';
import { applyPaymentSchedule } from './payment';
import {
  abort,
  assertVersion,
  beforeFirstDecision,
  bumpForm,
  claimIdempotencyKey,
  decideCurrentStep,
  fail,
  insertResolvedSteps,
  lockForm,
  notify,
  replaceSteps,
  runInTransaction,
  storeIdempotentResult,
  type ActionResult,
  type Failure,
  type LockedForm,
  type Outbox,
  type Tx,
  type TxHooks,
} from '@/lib/workflow/tx';
import { applyAssetLinesIfApproved, prepareAssetLines, writeAssetLines } from './asset-register';
import { applyBudgetSubmissionIfApproved } from './budget-register';
import { parseDefinition } from './definition';
import { withApplicantConfirmation } from './on-behalf';
import { allFields, BUDGET_SCOPE_LABELS, sourceFieldOf, type FormSchema } from './schema';
import { carryRows, loadSource } from './source';
import { summarizeErrors, validateSubmission, type NormalizedSubmission, type TableValue } from './validate';

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
import { canFile, parseVisibility, type Visibility } from './visibility';

// Workflow of designer forms (form_type 'custom'). The department is always
// the applicant's own. On a 代為申請 form (schema.onBehalf) the employee who
// files (經辦, form_submissions.filed_by) may name someone else as the
// applicant; that applicant confirms first, and the filer may also edit,
// withdraw and resubmit and hears about the outcome. Edits and resubmits stay
// on the definition version the form was first submitted with.

export type Actor = { id: string } | null;
export type CreateInput = {
  data: unknown;
  idempotencyKey: string;
  fileCount: number;
  applicantEmployeeId?: unknown;
  /** ISS-060: 由一般表單草稿送出時帶入，寫入稽核以便回溯 */
  formDraftId?: string | null;
};
export type ReviseInput = { data: unknown; expectedVersion: number; newFileCount: number };
export type CreateResult = { ok: true; submissionId: string; formNumber: string; replayed?: boolean } | Failure;

const FORM = 'custom' as const;

type Version = {
  definitionId: string;
  key: string;
  name: string;
  numberPrefix: string;
  versionId: string;
  schema: FormSchema;
  flow: FlowDef;
  visibility: Visibility;
  legacyFormType?: string | null;
};

/** Stored versions were validated on publish; parsing again guards against hand-edited rows. */
function parseStored(schema: unknown, flow: unknown) {
  const parsed = parseDefinition(schema, flow);
  if (!parsed.ok) abort('unavailable', '表單定義有誤，請聯絡系統管理員');
  return parsed as Extract<typeof parsed, { ok: true }>;
}

async function applicantOf(tx: Tx, employeeId: string, missing: { code: 'forbidden' | 'validation'; message: string } = { code: 'forbidden', message: '找不到您的員工資料' }) {
  const [emp] = await tx
    .select({ id: employees.id, departmentId: employees.departmentId, accessEnabled: employees.accessEnabled })
    .from(employees)
    .where(eq(employees.id, employeeId));
  if (!emp || !emp.accessEnabled) abort(missing.code, missing.message);
  const roles = await tx
    .select({ code: jobRoles.code })
    .from(employeeJobRoles)
    .innerJoin(jobRoles, eq(jobRoles.id, employeeJobRoles.jobRoleId))
    .where(eq(employeeJobRoles.employeeId, employeeId));
  return { departmentId: emp!.departmentId, jobRoles: roles.map((r) => r.code) };
}

/** The published version of a form the actor may file (unpublished and hidden forms look missing). */
async function publishedVersion(tx: Tx, key: unknown, applicant: { departmentId: string; jobRoles: string[] }): Promise<Version> {
  const missing = '找不到這張表單，或您沒有填寫權限';
  if (typeof key !== 'string' || key.length > 40) abort('not_found', missing);
  const [row] = await tx
    .select({
      definitionId: formDefinitions.id,
      key: formDefinitions.key,
      name: formDefinitions.name,
      numberPrefix: formDefinitions.numberPrefix,
      legacyFormType: formDefinitions.legacyFormType,
      visibility: formDefinitions.visibility,
      versionId: formDefinitionVersions.id,
      schema: formDefinitionVersions.schema,
      flow: formDefinitionVersions.flow,
    })
    .from(formDefinitions)
    .innerJoin(formDefinitionVersions, eq(formDefinitionVersions.id, formDefinitions.publishedVersionId))
    .where(and(eq(formDefinitions.key, key as string), eq(formDefinitions.status, 'published')));
  if (!row) abort('not_found', missing);
  const visibility = parseVisibility(row!.visibility);
  if (!visibility.ok || !canFile(visibility.value, applicant)) abort('not_found', missing);
  const { schema, flow } = parseStored(row!.schema, row!.flow);
  return { ...row!, schema, flow, visibility: visibility.value };
}

async function versionOfSubmission(tx: Tx, submissionId: string): Promise<Version> {
  const [row] = await tx
    .select({
      definitionId: formDefinitions.id,
      key: formDefinitions.key,
      name: formDefinitions.name,
      numberPrefix: formDefinitions.numberPrefix,
      versionId: formDefinitionVersions.id,
      schema: formDefinitionVersions.schema,
      flow: formDefinitionVersions.flow,
    })
    .from(formSubmissions)
    .innerJoin(formDefinitions, eq(formDefinitions.id, formSubmissions.definitionId))
    .innerJoin(formDefinitionVersions, eq(formDefinitionVersions.id, formSubmissions.versionId))
    .where(eq(formSubmissions.id, submissionId));
  const { schema, flow } = parseStored(row.schema, row.flow);
  return { ...row, schema, flow, visibility: {} };
}

function normalize(schema: FormSchema, data: unknown): NormalizedSubmission {
  const today = taipeiToday();
  const result = validateSubmission(schema, data, today);
  if (!result.ok) abort('validation', summarizeErrors(result.errors));
  const value = (result as Extract<typeof result, { ok: true }>).value;
  return schema.payment ? { ...value, data: applyPaymentSchedule(schema.payment, value.data, today) } : value;
}

/** Cases opened by forms that replace the procurement chain stay visible to finance tracking. */
const CASE_TYPE_OF_LEGACY: Record<string, 'standard' | 'standalone_expense'> = {
  purchase_request: 'standard',
  standalone_expense_request: 'standalone_expense',
};

/** Referenced employees, departments, budget codes, projects, suppliers and assets must exist (and be active); scoped budget codes must match. */
async function assertRefs(tx: Tx, refs: NormalizedSubmission['refs'], applicantId: string) {
  const check = async (ids: string[], query: (l: string[]) => Promise<{ id: string }[]>, what: string) => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    const found = new Set((await query(unique)).map((r) => r.id));
    if (unique.some((id) => !found.has(id))) abort('validation', `選擇的${what}不存在或已停用`);
  };
  await check(refs.employees, (l) => tx.select({ id: employees.id }).from(employees).where(and(inArray(employees.id, l), eq(employees.accessEnabled, true))), '員工');
  await check(refs.departments, (l) => tx.select({ id: departments.id }).from(departments).where(and(inArray(departments.id, l), eq(departments.active, true))), '部門');
  await check(refs.budgetCodes, (l) => tx.select({ id: budgetCodes.id }).from(budgetCodes).where(inArray(budgetCodes.id, l)), '預算編號');
  // Restricted projects only for their members (same rule as the pickers and the assistant).
  await check(refs.projects, (l) => tx.select({ id: projects.id }).from(projects).where(and(inArray(projects.id, l), projectUsableBy(applicantId))), '專案（或您無權使用）');
  await check(
    refs.suppliers,
    (l) => tx.select({ id: suppliers.id }).from(suppliers).where(and(inArray(suppliers.id, l), eq(suppliers.isActive, true))),
    '廠商',
  );
  if (refs.assets.length > 0) {
    const ids = [...new Set(refs.assets)];
    const rows = await tx.select({ id: assets.id, tag: assets.tag, status: assets.status }).from(assets).where(inArray(assets.id, ids));
    if (rows.length !== ids.length) abort('validation', '選擇的財產不存在');
    const gone = rows.find((r) => !ACTIVE_ASSET_STATUSES.includes(r.status as AssetStatus));
    if (gone) abort('validation', `財產 ${gone.tag} 已不在財產清冊中`);
  }
  for (const group of refs.sameOwner) {
    const rows = await tx
      .select({ owner: budgetCodes.ownerEmployeeId })
      .from(budgetCodes)
      .where(inArray(budgetCodes.id, [...new Set(group.ids)]));
    const owners = new Set(rows.map((r) => r.owner ?? ''));
    if (owners.size > 1) abort('validation', `「${group.label}」各列的預算編號必須屬於同一位預算負責人`);
    if (owners.has('')) abort('validation', '選取的預算編號沒有指定預算負責人');
  }
  if (refs.budgetScopes.length > 0) {
    const rows = await tx
      .select({ id: budgetCodes.id, departmentId: budgetCodes.departmentId, projectKind: projects.kind })
      .from(budgetCodes)
      .leftJoin(projects, eq(projects.id, budgetCodes.projectId))
      .where(inArray(budgetCodes.id, [...new Set(refs.budgetScopes.map((r) => r.id))]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const { id, scope } of refs.budgetScopes) {
      const code = byId.get(id);
      if (!code || (scope === 'department' ? !code.departmentId : code.projectKind !== scope)) {
        abort('validation', `選取的預算來源無效（需為${BUDGET_SCOPE_LABELS[scope]}預算）`);
      }
    }
  }
}

function assertAttachments(schema: FormSchema, value: NormalizedSubmission, fileCount: number) {
  if (value.attachmentsRequired && fileCount === 0) abort('validation', '請上傳附件');
  const field = allFields(schema).find((f) => f.type === 'attachments');
  const max = field?.type === 'attachments' ? field.maxFiles : null;
  if (max !== null && fileCount > max) abort('validation', `附件最多 ${max} 個`);
}

function flowContext(
  parties: { applicantId: string; filerId: string; departmentId: string },
  key: string,
  value: NormalizedSubmission
): FlowContext {
  const rawTotal = value.promoted.totalAmount;
  const parsedTotal =
    rawTotal !== null && rawTotal !== '' && Number.isFinite(Number(rawTotal))
      ? Number(rawTotal)
      : null;
  return {
    applicantEmployeeId: parties.applicantId,
    filerEmployeeId: parties.filerId,
    departmentId: parties.departmentId,
    formKey: key,
    today: taipeiToday(),
    fields: value.flowFields,
    totalAmount: parsedTotal,
  };
}

/** The applicant named on create: the actor, or (代為申請 forms or authorized 經辦人) another employee. */
function parseRequestedApplicantId(actorId: string, requested: unknown): string {
  if (requested === undefined || requested === null || requested === '' || requested === actorId) return actorId;
  if (!isUuid(requested)) abort('validation', '請選擇申請人');
  return (requested as string).toLowerCase();
}

function confirmed(steps: ResolvedStep[], p: { applicantId: string; filerId: string; editorId: string }): ResolvedStep[] {
  const out = withApplicantConfirmation(steps, p);
  if (!out) abort('validation', '代為申請的表單需要申請人與經辦人以外的人簽核，但找不到適用的簽核人，請聯絡系統管理員');
  return out!;
}

/** The employee who filed the form (the applicant, unless filed on their behalf). */
async function filerOf(tx: Tx, form: LockedForm): Promise<string> {
  const [c] = await tx
    .select({ filedBy: formSubmissions.filedByEmployeeId, createdBy: procurementCases.createdByEmployeeId })
    .from(formSubmissions)
    .innerJoin(procurementCases, eq(procurementCases.id, formSubmissions.procurementCaseId))
    .where(eq(formSubmissions.id, form.id));
  return c.filedBy ?? c.createdBy;
}

async function assertOwner(tx: Tx, form: LockedForm, actorId: string, verb: string): Promise<string> {
  const filerId = await filerOf(tx, form);
  if (form.applicantEmployeeId !== actorId && filerId !== actorId) {
    const who = filerId === form.applicantEmployeeId ? '申請人' : '申請人或經辦人';
    abort('forbidden', `只有${who}可以${verb}這張${form.formLabel ?? '申請單'}`);
  }
  return filerId;
}

/** decideCurrentStep tells the applicant; a different filer hears about the outcome too. */
async function notifyFiler(tx: Tx, outbox: Outbox, form: LockedForm, reason?: string) {
  const filerId = await filerOf(tx, form);
  if (filerId === form.applicantEmployeeId) return;
  const [after] = await tx
    .select({ status: formSubmissions.status, version: formSubmissions.version })
    .from(formSubmissions)
    .where(eq(formSubmissions.id, form.id));
  if (after.status !== 'approved' && after.status !== 'returned') return;
  const returned = after.status === 'returned';
  const label = form.formLabel ?? '申請單';
  await notify(tx, outbox, {
    recipientEmployeeId: filerId,
    type: returned ? 'request_returned' : 'request_approved',
    formType: FORM,
    formId: form.id,
    caseNumber: form.caseNumber,
    version: after.version,
    message: returned ? `${label} ${form.caseNumber} 已被退回：${reason}` : `${label} ${form.caseNumber} 已完成簽核`,
  });
}

/** YYYYMMDD + prefix + daily serial per definition (4 digits, widening past 9999). */
async function nextFormNumber(tx: Tx, definitionId: string, prefix: string): Promise<string> {
  const period = taipeiToday().replaceAll('-', '');
  const [{ serial }] = await tx.execute<{ serial: number }>(sql`
    insert into form_number_counters (definition_id, period, last_serial) values (${definitionId}, ${period}, 1)
    on conflict (definition_id, period) do update set last_serial = form_number_counters.last_serial + 1
    returning last_serial as serial`);
  return `${period}${prefix}${String(serial).padStart(4, '0')}`;
}

const promotedColumns = (v: NormalizedSubmission) => ({
  data: v.data,
  totalAmount: v.promoted.totalAmount,
  budgetCodeId: v.promoted.budgetCodeId,
  projectId: v.promoted.projectId,
});

type Claimed = { ok: true; submissionId: string; formNumber: string };

export async function createSubmission(actor: Actor, key: string, input: CreateInput, hooks?: TxHooks): Promise<CreateResult> {
  if (!actor) return fail('unauthenticated', '找不到您的員工資料，請聯絡系統管理員');
  if (key === ASSET_TRANSFER_FORM.key) {
    await ensureAssetTransferPublished(actor.id);
  }
  const operation = 'custom_form.create';
  return runInTransaction<Claimed & { replayed?: boolean }>(
    operation,
    async (tx, outbox) => {
      const { idempotencyKey, fileCount, ...rest } = input ?? ({} as CreateInput);
      const request = { key, ...rest };
      const claim = await claimIdempotencyKey<Claimed>(tx, { actorId: actor.id, operation, key: idempotencyKey, request });
      if ('replay' in claim) return { ...claim.replay, replayed: true };

      const filer = await applicantOf(tx, actor.id);
      const def = await publishedVersion(tx, key, filer);
      const applicantId = parseRequestedApplicantId(actor.id, rest.applicantEmployeeId);
      const applicant =
        applicantId === actor.id ? filer : await applicantOf(tx, applicantId, { code: 'validation', message: '選取的申請人無效或已停用' });
      if (applicantId !== actor.id && !def.schema.onBehalf) {
        const isAgent = await isConfiguredFilingAgent(tx, actor.id, applicantId, applicant.departmentId);
        if (!isAgent) abort('validation', '這張表單不能代為申請');
      }
      if (!canFile(def.visibility, applicant)) abort('validation', '選取的申請人沒有這張表單的填寫權限');
      // ISS-089 (merged R1 ISS-045): 年度預算申請單必須由財會派發 budget_dispatch 任務予該申請人後方可建立送出
      if (isBudgetRequestFormKey(def.key)) {
        const dispatched = await hasBudgetDispatchTask(applicantId, tx);
        if (!dispatched) {
          abort('forbidden', BUDGET_DISPATCH_REQUIRED_MESSAGE);
        }
      }
      const link = sourceFieldOf(def.schema);
      const raw = rest.data && typeof rest.data === 'object' ? (rest.data as Record<string, unknown>) : {};
      const source = link ? await loadSource(tx, def, link, raw[link.id], applicantId) : null;
      const value = normalize(def.schema, source ? carryRows(source, raw) : rest.data);
      assertAttachments(def.schema, value, typeof fileCount === 'number' ? fileCount : 0);
      await assertRefs(tx, value.refs, applicantId);
      await assertUniqueBudgetPlanProjectCodeInTx(tx, def.key, value.data);
      const assetLines = def.schema.assetRegister ? await prepareAssetLines(tx, def.schema.assetRegister, value.data) : null;
      const parties = { applicantId, filerId: actor.id, departmentId: applicant.departmentId };
      const steps = confirmed(await resolveFlowInTx(tx, def.flow, flowContext(parties, def.key, value)), { ...parties, editorId: actor.id });

      let caseId = source?.caseId;
      let caseNumber: string;
      if (caseId) {
        [{ caseNumber }] = await tx.select({ caseNumber: procurementCases.caseNumber }).from(procurementCases).where(eq(procurementCases.id, caseId));
      } else {
        [{ caseNumber }] = await tx.execute<{ caseNumber: string }>(sql`select next_case_number() as "caseNumber"`);
        [{ id: caseId }] = await tx
          .insert(procurementCases)
          .values({ caseNumber, createdByEmployeeId: actor.id, caseType: CASE_TYPE_OF_LEGACY[def.legacyFormType ?? ''] ?? 'custom' })
          .returning({ id: procurementCases.id });
      }
      const formNumber = await nextFormNumber(tx, def.definitionId, def.numberPrefix);
      const firstPending = steps.findIndex((s) => s.status === 'pending');
      const [row] = await tx
        .insert(formSubmissions)
        .values({
          procurementCaseId: caseId!,
          definitionId: def.definitionId,
          versionId: def.versionId,
          formNumber,
          sourceSubmissionId: source?.id ?? null,
          filedByEmployeeId: actor.id,
          applicantEmployeeId: applicantId,
          departmentId: applicant.departmentId,
          status: firstPending === -1 ? 'approved' : 'pending_approval',
          currentStepOrder: firstPending === -1 ? null : firstPending + 1,
          ...promotedColumns(value),
        })
        .returning({ id: formSubmissions.id });
      const first = await insertResolvedSteps(tx, FORM, row.id, steps);
      if (assetLines) {
        await writeAssetLines(tx, row.id, assetLines);
        await applyAssetLinesIfApproved(tx, row.id, actor.id);
      }
      await applyBudgetSubmissionIfApproved(tx, row.id, actor.id);
      if (!first) {
        const { enqueueSealFulfillmentOnApprovedInTx } = await import('@/lib/seal-fulfillment/service');
        const sealTaskId = await enqueueSealFulfillmentOnApprovedInTx(tx, outbox, {
          formType: FORM,
          formId: row.id,
          caseNumber: formNumber,
          applicantEmployeeId: applicantId,
          version: 1,
        });
        if (sealTaskId && outbox.length > 0) {
          outbox[outbox.length - 1]!.sealTaskIdToPreplace = sealTaskId;
        }
      }
      await notify(tx, outbox, {
        recipientEmployeeId: first ? first.approverEmployeeId : applicantId,
        type: first ? 'approval_requested' : 'request_approved',
        formType: FORM,
        formId: row.id,
        caseNumber: formNumber,
        version: 1,
        message: first ? `${def.name} ${formNumber} 待您簽核` : `${def.name} ${formNumber} 已完成簽核（無需人工簽核）`,
      });
      await recordAudit(tx, {
        actorEmployeeId: actor.id,
        action: `${FORM}.created`,
        entityType: FORM,
        entityId: row.id,
        details: {
          key: def.key,
          version: def.versionId,
          formNumber,
          caseNumber,
          source: source ? source.formNumber : undefined,
          autoApproved: !first,
          onBehalfOf: applicantId === actor.id ? undefined : applicantId,
          // ISS-060
          formDraftId:
            typeof rest.formDraftId === 'string' && isUuid(rest.formDraftId) ? rest.formDraftId : undefined,
        },
      });
      const result: Claimed = { ok: true, submissionId: row.id, formNumber };
      await storeIdempotentResult(tx, { actorId: actor.id, operation, key: idempotencyKey, result });
      return result;
    },
    hooks
  );
}

async function assertUniqueBudgetPlanProjectCodeInTx(
  tx: Tx,
  defKey: string,
  data: Record<string, unknown>,
  excludeSubmissionId?: string,
): Promise<void> {
  if (defKey !== BUDGET_PLAN_REQUEST_KEY || data.budgetScope !== 'project') return;

  const rawCode = typeof data.newProjectCode === 'string' ? data.newProjectCode : '';
  const norm = rawCode.trim().toUpperCase();

  const reserved: ReservedProjectCodeOption[] = [];
  if (norm) {
    const [dbHits, subHits] = await Promise.all([
      tx
        .select({ code: projects.code, name: projects.name })
        .from(projects)
        .where(sql`upper(trim(${projects.code})) = ${norm}`),
      tx
        .select({
          id: formSubmissions.id,
          formNumber: formSubmissions.formNumber,
          data: formSubmissions.data,
        })
        .from(formSubmissions)
        .innerJoin(formDefinitions, eq(formDefinitions.id, formSubmissions.definitionId))
        .where(
          and(
            eq(formDefinitions.key, BUDGET_PLAN_REQUEST_KEY),
            sql`${formSubmissions.status} not in ('rejected', 'withdrawn', 'cancelled')`,
            sql`upper(trim(coalesce(${formSubmissions.data}->>'newProjectCode', ''))) = ${norm}`,
          ),
        ),
    ]);

    for (const p of dbHits) {
      reserved.push({ code: p.code, name: p.name || p.code, source: 'project' });
    }
    for (const grp of HISTORICAL_YEAR_GROUPS) {
      for (const hp of grp.projects) {
        if (hp.code.trim().toUpperCase() === norm) {
          reserved.push({ code: hp.code, name: hp.name || hp.code, source: 'historical' });
        }
      }
    }
    for (const s of subHits) {
      if (excludeSubmissionId && s.id === excludeSubmissionId) continue;
      const sData = (s.data ?? {}) as Record<string, unknown>;
      if (sData.budgetScope !== 'project') continue;
      const sName = typeof sData.newProjectName === 'string' ? sData.newProjectName.trim() : '';
      reserved.push({
        code: norm,
        name: sName || s.formNumber,
        source: 'submission',
        formNumber: s.formNumber,
      });
    }
  }

  const check = checkNewProjectCodeAvailability(rawCode, reserved);
  if (!check.valid) {
    abort('validation', check.message);
  }
  data.newProjectCode = check.normalized;
}

async function lockOrFail(tx: Tx, id: string): Promise<LockedForm> {
  if (!isUuid(id)) abort('not_found', '找不到這張申請單');
  const form = await lockForm(tx, FORM, id);
  if (!form) abort('not_found', '找不到這張申請單');
  return form!;
}

export function approveSubmissionStep(actor: Actor, id: string, expectedVersion: number, hooks?: TxHooks): Promise<ActionResult> {
  if (!actor) return Promise.resolve(fail('unauthenticated', '找不到您的員工資料'));
  return runInTransaction(
    `${FORM}.approve`,
    async (tx, outbox) => {
      const form = await lockOrFail(tx, id);
      assertVersion(form, expectedVersion);
      await decideCurrentStep(tx, outbox, { formType: FORM, form, actorId: actor.id, decision: 'approve' });
      await applyAssetLinesIfApproved(tx, form.id, actor.id);
      await applyBudgetSubmissionIfApproved(tx, form.id, actor.id);
      await notifyFiler(tx, outbox, form);
      return { ok: true as const };
    },
    hooks
  );
}

export function returnSubmissionStep(actor: Actor, id: string, reason: string, expectedVersion: number): Promise<ActionResult> {
  if (!actor) return Promise.resolve(fail('unauthenticated', '找不到您的員工資料'));
  if (typeof reason !== 'string' || reason.trim() === '') return Promise.resolve(fail('validation', '請填寫退回原因'));
  if (reason.length > 1000) return Promise.resolve(fail('validation', '退回原因過長'));
  return runInTransaction(`${FORM}.return`, async (tx, outbox) => {
    const form = await lockOrFail(tx, id);
    assertVersion(form, expectedVersion);
    await decideCurrentStep(tx, outbox, { formType: FORM, form, actorId: actor.id, decision: 'return', reason: reason.trim() });
    await notifyFiler(tx, outbox, form, reason.trim());
    return { ok: true as const };
  });
}

/** update: before the first person decides; resubmit: after a return. Same definition version either way. */
export function reviseSubmission(actor: Actor, id: string, mode: 'update' | 'resubmit', input: ReviseInput, hooks?: TxHooks): Promise<ActionResult> {
  if (!actor) return Promise.resolve(fail('unauthenticated', '找不到您的員工資料'));
  if (mode !== 'update' && mode !== 'resubmit') return Promise.resolve(fail('validation', '操作不正確'));
  return runInTransaction<{ ok: true }>(
    `${FORM}.${mode}`,
    async (tx, outbox) => {
      const form = await lockOrFail(tx, id);
      const filerId = await assertOwner(tx, form, actor.id, mode === 'update' ? '修改' : '重新送出');
      if (mode === 'update') {
        if (!beforeFirstDecision(form)) abort('conflict', `只有尚未有人簽核的${form.formLabel ?? '申請單'}可以修改`);
      } else if (form.status !== 'returned') {
        abort('conflict', `只有被退回的${form.formLabel ?? '申請單'}可以重新送出`);
      }
      assertVersion(form, input?.expectedVersion);

      const applicant = await applicantOf(tx, form.applicantEmployeeId, {
        code: 'validation',
        message: '申請人的帳號已停用，無法修改或重新送出',
      });
      const def = await versionOfSubmission(tx, id);
      // ISS-089 (複查加固): 修改或退回重送預算申請單時，同步確認申請人具備財會預算派發任務資格
      if (isBudgetRequestFormKey(def.key)) {
        const dispatched = await hasBudgetDispatchTask(form.applicantEmployeeId, tx);
        if (!dispatched) {
          abort(
            'forbidden',
            '此「預算申請單」僅限收到財會預算填報派發通知的負責人填寫、修改與重送；請從「我的任務 -> 預算填報任務」進入處理'
          );
        }
      }
      const link = sourceFieldOf(def.schema);
      let data = input?.data;
      if (link) {
        const [own] = await tx.select({ sourceId: formSubmissions.sourceSubmissionId }).from(formSubmissions).where(eq(formSubmissions.id, id));
        const raw = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
        const source = await loadSource(tx, def, link, own.sourceId, form.applicantEmployeeId, id);
        data = carryRows(source, { ...raw, [link.id]: source.id });
      }
      const value = normalize(def.schema, data);
      const [{ n }] = await tx
        .select({ n: count() })
        .from(attachments)
        .where(and(eq(attachments.formType, FORM), eq(attachments.formId, id)));
      assertAttachments(def.schema, value, n + (typeof input?.newFileCount === 'number' ? input.newFileCount : 0));
      await assertRefs(tx, value.refs, form.applicantEmployeeId);
      await assertUniqueBudgetPlanProjectCodeInTx(tx, def.key, value.data, id);
      if (def.schema.assetRegister) await writeAssetLines(tx, id, await prepareAssetLines(tx, def.schema.assetRegister, value.data, id));
      const parties = { applicantId: form.applicantEmployeeId, filerId, departmentId: applicant.departmentId };
      const steps = confirmed(await resolveFlowInTx(tx, def.flow, flowContext(parties, def.key, value)), { ...parties, editorId: actor.id });

      const [previous] = await tx
        .select({ data: formSubmissions.data, departmentId: formSubmissions.departmentId })
        .from(formSubmissions)
        .where(eq(formSubmissions.id, id));
      await tx
        .update(formSubmissions)
        .set({ ...promotedColumns(value), departmentId: applicant.departmentId })
        .where(eq(formSubmissions.id, id));
      await replaceSteps(tx, outbox, {
        formType: FORM,
        form,
        chain: { resolved: steps },
        actorId: actor.id,
        action: `${FORM}.${mode === 'update' ? 'updated' : 'resubmitted'}`,
        previousItems: [previous],
        message: `${def.name} ${form.caseNumber} 已${mode === 'update' ? '修改' : '重新送出'}，待您簽核`,
      });
      await applyAssetLinesIfApproved(tx, id, actor.id);
      await applyBudgetSubmissionIfApproved(tx, id, actor.id);
      return { ok: true as const };
    },
    hooks
  );
}

export type FinanceCellInput = { table: string; row: number; column: string; value: string };

/** 核准後由財會填寫: finance / admin set one cell of an approved submission (audited with the old value). */
export function setFinanceCell(actor: Actor, id: string, input: FinanceCellInput): Promise<ActionResult> {
  if (!actor) return Promise.resolve(fail('unauthenticated', '找不到您的員工資料'));
  return runInTransaction(`${FORM}.finance_fill`, async (tx) => {
    const [me] = await tx
      .select({ role: employees.role, accessEnabled: employees.accessEnabled })
      .from(employees)
      .where(eq(employees.id, actor.id));
    // ISS-034: 支援複數角色——查 employee_access_roles 聯集，勿只讀 employees.role
    const roleRows = await tx
      .select({ roleCode: employeeAccessRoles.roleCode })
      .from(employeeAccessRoles)
      .where(eq(employeeAccessRoles.employeeId, actor.id));
    const roleCodes = new Set(roleRows.map((r) => r.roleCode));
    if (me?.role) roleCodes.add(me.role);
    const canFinance = Boolean(me?.accessEnabled && (roleCodes.has('finance') || roleCodes.has('admin')));
    if (!canFinance) abort('forbidden', '只有財會或系統管理員可以填寫');
    const form = await lockOrFail(tx, id);
    if (form.status !== 'approved') abort('conflict', '申請單核准後才能填寫');
    const def = await versionOfSubmission(tx, id);
    const field = allFields(def.schema).find((f) => f.id === input?.table);
    const col = field?.type === 'table' ? field.columns.find((c) => c.id === input.column && c.financeFill) : undefined;
    if (!field || !col) abort('validation', '這個欄位不能由財會填寫');
    const [{ data }] = await tx.select({ data: formSubmissions.data }).from(formSubmissions).where(eq(formSubmissions.id, id));
    const stored = (data ?? {}) as Record<string, unknown>;
    const tableValue = stored[field!.id] as TableValue | undefined;
    const rows = Array.isArray(tableValue?.rows) ? tableValue!.rows : [];
    if (!Number.isInteger(input.row) || input.row < 0 || input.row >= rows.length) abort('validation', '找不到這一列');
    const value = typeof input.value === 'string' ? input.value.trim() : '';
    const max = col!.maxLength ?? 500;
    if (value.length > max) abort('validation', `「${col!.label}」最多 ${max} 字`);
    if (CONTROL_CHARS.test(value)) abort('validation', `「${col!.label}」含有不允許的字元`);
    const before = rows[input.row][col!.id] ?? null;
    const after = value === '' ? null : value;
    const nextRows = rows.map((r, i) => (i === input.row ? { ...r, [col!.id]: after } : r));
    await tx
      .update(formSubmissions)
      .set({ data: { ...stored, [field!.id]: { ...tableValue!, rows: nextRows } } })
      .where(eq(formSubmissions.id, id));
    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: `${FORM}.finance_filled`,
      entityType: FORM,
      entityId: id,
      details: { table: field!.id, row: input.row, column: col!.id, before, after },
    });

    // ISS-034: 驗收單財會填寫財產編號後，同步建立／更新財產清冊
    if (col!.id === 'propertyTag' && after) {
      const rowData = nextRows[input.row] ?? {};
      const assetName =
        (typeof rowData.name === 'string' && rowData.name.trim()) ||
        (typeof rowData.itemName === 'string' && rowData.itemName.trim()) ||
        (typeof rowData.description === 'string' && rowData.description.trim()) ||
        `驗收財產 ${after}`;
      const [existingAsset] = await tx
        .select({ id: assets.id })
        .from(assets)
        .where(eq(assets.tag, after))
        .limit(1);
      if (!existingAsset && form.applicantEmployeeId) {
        const [createdAsset] = await tx
          .insert(assets)
          .values({
            tag: after,
            name: assetName.slice(0, 200),
            quantity: 1,
            custodianEmployeeId: form.applicantEmployeeId,
            location: '',
            status: 'in_custody',
            remark: `由驗收／表單 ${id} 財會填寫財產編號自動建立`,
          })
          .returning({ id: assets.id });
        await recordAudit(tx, {
          actorEmployeeId: actor.id,
          action: 'asset.created',
          entityType: 'asset',
          entityId: createdAsset.id,
          details: { tag: after, name: assetName, source: 'finance_property_tag', formId: id },
        });
      }
    }

    return { ok: true as const };
  });
}

export function withdrawSubmission(actor: Actor, id: string): Promise<ActionResult> {
  if (!actor) return Promise.resolve(fail('unauthenticated', '找不到您的員工資料'));
  return runInTransaction(`${FORM}.withdraw`, async (tx) => {
    const form = await lockOrFail(tx, id);
    await assertOwner(tx, form, actor.id, '撤回');
    // ISS-035: 簽核中（尚未結案）皆可由申請人撤回；僅已結案／已撤回狀態不可撤回
    if (form.status !== 'pending_approval' && form.status !== 'returned') {
      abort(
        'conflict',
        `只有簽核中或已退回待修改的${form.formLabel ?? '申請單'}可以撤回（目前狀態：${form.status}）`
      );
    }
    await bumpForm(tx, FORM, form.id, { status: 'withdrawn', currentStepOrder: null });
    await tx
      .update(notifications)
      .set({ isRead: true })
      .where(
        and(
          eq(notifications.formType, FORM),
          eq(notifications.formId, form.id),
          eq(notifications.type, 'approval_requested'),
          eq(notifications.isRead, false)
        )
      );
    await recordAudit(tx, { actorEmployeeId: actor.id, action: `${FORM}.withdrawn`, entityType: FORM, entityId: form.id });
    return { ok: true as const };
  });
}
