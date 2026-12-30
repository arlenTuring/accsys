import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { recordAudit } from '@/lib/audit/record';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { isUuid } from '@/lib/authz/forms';
import * as customService from '@/lib/custom-forms/service';
import { parseDefinition } from '@/lib/custom-forms/definition';
import { publishDefinition } from '@/lib/custom-forms/publish';
import {
  ensureAllCoreFormsSynced,
  getPickerOptions,
} from '@/lib/custom-forms/queries';
import { MIGRATION_BATCHES } from '@/lib/custom-forms/migrated';
import { UNIFIED_EXPENSE_CLAIM_FORM, UNIFIED_EXPENSE_CLAIM_KEY } from '@/lib/custom-forms/migrated/expense-claims';
import { hasBudgetDispatchTask, isBudgetRequestFormKey } from '@/lib/budget-codes/dispatch-authz';
import { closuresForEmployee } from '@/lib/authz/access';
import { checkFormFilable } from '@/lib/feature-flags/assert-path';
import { allFields, isDisplayOnly, type FormSchema } from '@/lib/custom-forms/schema';
import { validateSubmission } from '@/lib/custom-forms/validate';
import { canFile, parseVisibility } from '@/lib/custom-forms/visibility';
import { runInTransaction } from '@/lib/workflow/tx';
import { filterByKeyword } from '@/lib/case-tracking/keyword';
import { loadDraftTexts } from '@/lib/case-tracking/submission-texts';
import { getDb } from '@/lib/db';
import {
  aiApplicationDrafts,
  aiConversationDraftLinks,
  aiConversations,
  employeeJobRoles,
  employees,
  formDefinitionVersions,
  formDefinitions,
  formDrafts,
  formSubmissions,
  jobRoles,
} from '@/lib/db/schema';
import { taipeiToday } from '@/lib/taipei-date';
import { recordProjectUsage } from './projects';

export type ApplicationDraft = {
  id: string;
  conversationId: string;
  ownerEmployeeId: string;
  formDefinitionKey: string;
  formVersionId: string | null;
  title: string;
  data: Record<string, unknown>;
  version: number;
  status: 'draft' | 'submitted' | 'abandoned';
  submissionId: string | null;
  createIdempotencyKey: string | null;
  /** 補件: the returned submission this draft revises. */
  resubmitOfSubmissionId: string | null;
  resubmitBaseVersion: number | null;
  updatedAt: Date;
  /** ISS-037: ai = AI 草稿庫；form = 一般表單 form_drafts */
  source?: 'ai' | 'form';
  /** 一般草稿深連結用 */
  formOpenHref?: string;
};

export type DraftConflict = {
  code: 'version_conflict';
  draft: ApplicationDraft;
};

function asData(v: unknown): Record<string, unknown> {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  return {};
}

async function assertConversationOwner(conversationId: string, ownerEmployeeId: string) {
  const db = getDb();
  const [row] = await db
    .select({ id: aiConversations.id })
    .from(aiConversations)
    .where(and(eq(aiConversations.id, conversationId), eq(aiConversations.ownerEmployeeId, ownerEmployeeId)))
    .limit(1);
  if (!row) throw new Error('conversation_forbidden');
}

export async function getDraftForOwner(
  draftId: string,
  ownerEmployeeId: string
): Promise<ApplicationDraft | null> {
  if (!isUuid(draftId)) return null;
  const db = getDb();
  const [row] = await db
    .select()
    .from(aiApplicationDrafts)
    .where(and(eq(aiApplicationDrafts.id, draftId), eq(aiApplicationDrafts.ownerEmployeeId, ownerEmployeeId)))
    .limit(1);
  if (row) return mapDraft(row);

  // Fallback: if the draft was saved in general `form_drafts` (e.g. from /f/[key]/new),
  // automatically bridge it into `ai_application_drafts` with the same UUID so DraftPanel and AI tools can open it.
  try {
    const [formRow] = await db
      .select()
      .from(formDrafts)
      .where(and(eq(formDrafts.id, draftId), eq(formDrafts.ownerEmployeeId, ownerEmployeeId)))
      .limit(1);
    if (!formRow) return null;

    const published = await resolvePublishedForm(formRow.formKey, ownerEmployeeId);
    let [conv] = await db
      .select({ id: aiConversations.id })
      .from(aiConversations)
      .where(eq(aiConversations.ownerEmployeeId, ownerEmployeeId))
      .orderBy(desc(aiConversations.updatedAt))
      .limit(1);
    if (!conv) {
      const [createdConv] = await db
        .insert(aiConversations)
        .values({ ownerEmployeeId, title: 'AI 助手' })
        .returning({ id: aiConversations.id });
      conv = createdConv;
    }
    if (!conv) return mapFormDraftToLibraryItem(formRow);

    const [inserted] = await db
      .insert(aiApplicationDrafts)
      .values({
        id: formRow.id,
        conversationId: conv.id,
        ownerEmployeeId,
        formDefinitionKey: published?.key ?? formRow.formKey,
        formVersionId: published?.versionId ?? null,
        title: (formRow.title || formRow.formLabel || published?.name || formRow.formKey).slice(0, 160),
        data: asData(formRow.data),
        version: 1,
        status: 'draft',
      })
      .onConflictDoNothing()
      .returning();
    if (inserted) return mapDraft(inserted);
    const [reread] = await db
      .select()
      .from(aiApplicationDrafts)
      .where(and(eq(aiApplicationDrafts.id, draftId), eq(aiApplicationDrafts.ownerEmployeeId, ownerEmployeeId)))
      .limit(1);
    return reread ? mapDraft(reread) : mapFormDraftToLibraryItem(formRow);
  } catch {
    return null;
  }
}

/** Drafts of a conversation: those it created plus those linked into it from elsewhere. */
export async function listConversationDrafts(
  conversationId: string,
  ownerEmployeeId: string
): Promise<ApplicationDraft[]> {
  await assertConversationOwner(conversationId, ownerEmployeeId);
  const db = getDb();
  const rows = await db
    .select()
    .from(aiApplicationDrafts)
    .where(
      and(
        eq(aiApplicationDrafts.ownerEmployeeId, ownerEmployeeId),
        or(
          eq(aiApplicationDrafts.conversationId, conversationId),
          inArray(
            aiApplicationDrafts.id,
            db
              .select({ id: aiConversationDraftLinks.draftId })
              .from(aiConversationDraftLinks)
              .where(eq(aiConversationDraftLinks.conversationId, conversationId))
          )
        )
      )
    )
    .orderBy(desc(aiApplicationDrafts.updatedAt))
    .limit(10);
  return rows.map(mapDraft);
}

/** True when the owner's draft belongs to, or was linked into, this conversation. */
export async function isDraftInConversation(draftId: string, conversationId: string, ownerEmployeeId: string): Promise<boolean> {
  const draft = await getDraftForOwner(draftId, ownerEmployeeId);
  if (!draft) return false;
  if (draft.conversationId === conversationId) return true;
  const [link] = await getDb()
    .select({ id: aiConversationDraftLinks.draftId })
    .from(aiConversationDraftLinks)
    .where(and(eq(aiConversationDraftLinks.conversationId, conversationId), eq(aiConversationDraftLinks.draftId, draftId)))
    .limit(1);
  return Boolean(link);
}

/**
 * Continue the owner's draft in another of the owner's conversations. Both
 * must belong to the same employee; only open drafts can be linked. Audited.
 */
export async function bindDraftToConversation(input: {
  conversationId: string;
  draftId: string;
  ownerEmployeeId: string;
}): Promise<{ ok: true; draft: ApplicationDraft; linked: boolean } | { ok: false; error: 'not_found' | 'not_editable' }> {
  await assertConversationOwner(input.conversationId, input.ownerEmployeeId);
  const draft = await getDraftForOwner(input.draftId, input.ownerEmployeeId);
  if (!draft) return { ok: false, error: 'not_found' };
  if (draft.status !== 'draft') return { ok: false, error: 'not_editable' };
  if (draft.conversationId === input.conversationId) return { ok: true, draft, linked: false };
  const db = getDb();
  const inserted = await db
    .insert(aiConversationDraftLinks)
    .values({ conversationId: input.conversationId, draftId: input.draftId, ownerEmployeeId: input.ownerEmployeeId })
    .onConflictDoNothing()
    .returning({ id: aiConversationDraftLinks.draftId });
  if (inserted.length > 0) {
    await recordAudit(db, {
      actorEmployeeId: input.ownerEmployeeId,
      action: 'ai_draft.linked',
      entityType: 'ai_application_draft',
      entityId: input.draftId,
      details: { conversationId: input.conversationId, originConversationId: draft.conversationId },
    });
  }
  return { ok: true, draft, linked: inserted.length > 0 };
}

export async function listDraftLibrary(input: {
  ownerEmployeeId: string;
  query?: string;
  status?: 'draft' | 'submitted' | 'abandoned' | 'all';
  limit?: number;
  offset?: number;
}): Promise<{ items: ApplicationDraft[]; total: number; onlySimilar?: boolean }> {
  const db = getDb();
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
  const offset = Math.max(input.offset ?? 0, 0);
  const clauses = [eq(aiApplicationDrafts.ownerEmployeeId, input.ownerEmployeeId)];
  if (input.status && input.status !== 'all') {
    clauses.push(eq(aiApplicationDrafts.status, input.status));
  } else {
    // Library default: active drafts + submitted (not abandoned)
    clauses.push(sql`${aiApplicationDrafts.status} in ('draft', 'submitted')`);
  }
  const where = and(...clauses);
  const includeFormDrafts =
    !input.status || input.status === 'all' || input.status === 'draft';
  if (input.query?.trim()) {
    // shortcut: 關鍵字比對各來源最新 500 份草稿，單人草稿超過時再改為資料庫檢索
    const [aiRows, formRows] = await Promise.all([
      db.select().from(aiApplicationDrafts).where(where).orderBy(desc(aiApplicationDrafts.updatedAt)).limit(500),
      includeFormDrafts
        ? db
            .select()
            .from(formDrafts)
            .where(eq(formDrafts.ownerEmployeeId, input.ownerEmployeeId))
            .orderBy(desc(formDrafts.updatedAt))
            .limit(500)
        : [],
    ]);
    const formLabels = new Map(formRows.map((r) => [r.id, r.formLabel]));
    const all = [
      ...aiRows.map((r) => ({ ...mapDraft(r), source: 'ai' as const })),
      ...formRows.map(mapFormDraftToLibraryItem),
    ].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    const texts = await loadDraftTexts(all.map((d) => ({ id: d.id, formKey: d.formDefinitionKey, data: d.data })));
    const found = filterByKeyword(all, input.query.slice(0, 80), (d) => [
      d.title,
      d.formDefinitionKey,
      formLabels.get(d.id) ?? '',
      ...(texts.get(d.id) ?? []),
    ]);
    return {
      items: found.items.slice(offset, offset + limit),
      total: found.items.length,
      onlySimilar: found.onlySimilar,
    };
  }
  const [countRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(aiApplicationDrafts)
    .where(where);
  const rows = await db
    .select()
    .from(aiApplicationDrafts)
    .where(where)
    .orderBy(desc(aiApplicationDrafts.updatedAt))
    .limit(limit)
    .offset(offset);

  // ISS-037: 合併一般表單 form_drafts（僅在預設／draft 狀態查詢時納入）
  let formItems: ApplicationDraft[] = [];
  if (includeFormDrafts) {
    const formRows = await db
      .select()
      .from(formDrafts)
      .where(eq(formDrafts.ownerEmployeeId, input.ownerEmployeeId))
      .orderBy(desc(formDrafts.updatedAt))
      .limit(limit);
    formItems = formRows.map(mapFormDraftToLibraryItem);
  }

  const aiItems = rows.map((r) => ({ ...mapDraft(r), source: 'ai' as const }));
  const merged = [...aiItems, ...formItems].sort(
    (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()
  );
  const page = merged.slice(0, limit);
  return {
    items: page,
    total: (countRow?.n ?? 0) + formItems.length,
  };
}

/** ISS-037: 將一般表單暫存草稿 (`form_drafts`) 正規化為草稿庫項目與續填連結 */
export function mapFormDraftToLibraryItem(r: typeof formDrafts.$inferSelect): ApplicationDraft {
  return {
    id: r.id,
    conversationId: '',
    ownerEmployeeId: r.ownerEmployeeId,
    formDefinitionKey: r.formKey,
    formVersionId: null,
    title: r.title || r.formLabel || r.formKey,
    data: (r.data ?? {}) as Record<string, unknown>,
    version: 1,
    status: 'draft' as const,
    submissionId: null,
    createIdempotencyKey: null,
    resubmitOfSubmissionId: null,
    resubmitBaseVersion: null,
    updatedAt: r.updatedAt,
    source: 'form' as const,
    formOpenHref: `/f/${r.formKey}/new?draft=${r.id}`,
  };
}

/** Explicit abandon only — closing a tab / archiving a conversation must not call this. */
export async function abandonDraft(draftId: string, ownerEmployeeId: string): Promise<ApplicationDraft | null> {
  if (!isUuid(draftId)) return null;
  const db = getDb();
  // ISS-102 (複查加固): 原子限定 status = 'draft'，防止與並發送出 (submitted) 競態時將已送出草稿覆蓋為 abandoned
  const [row] = await db
    .update(aiApplicationDrafts)
    .set({ status: 'abandoned', updatedAt: sql`now()` })
    .where(
      and(
        eq(aiApplicationDrafts.id, draftId),
        eq(aiApplicationDrafts.ownerEmployeeId, ownerEmployeeId),
        eq(aiApplicationDrafts.status, 'draft'),
      ),
    )
    .returning();
  if (!row) return null;
  await recordAudit(db, {
    actorEmployeeId: ownerEmployeeId,
    action: 'ai_draft.abandoned',
    entityType: 'ai_application_draft',
    entityId: row.id,
    details: {
      formDefinitionKey: row.formDefinitionKey,
      title: row.title,
      conversationId: row.conversationId,
    },
  });
  return mapDraft(row);
}

/** Duplicate an owned draft (data only; attachments are not copied). Same form + conversation. */
export async function duplicateApplicationDraft(input: {
  draftId: string;
  ownerEmployeeId: string;
  titleSuffix?: string;
}): Promise<ApplicationDraft | null> {
  const source = await getDraftForOwner(input.draftId, input.ownerEmployeeId);
  if (!source || source.status === 'abandoned') return null;
  const published = await resolvePublishedForm(source.formDefinitionKey, input.ownerEmployeeId);
  if (!published) return null;
  const db = getDb();
  const title = `${source.title}${input.titleSuffix ?? '（副本）'}`.slice(0, 160);
  const [row] = await db
    .insert(aiApplicationDrafts)
    .values({
      conversationId: source.conversationId,
      ownerEmployeeId: input.ownerEmployeeId,
      formDefinitionKey: source.formDefinitionKey,
      formVersionId: published.versionId,
      title,
      data: source.data,
      version: 1,
      status: 'draft',
      createIdempotencyKey: `dup:${source.id}:${Date.now()}`,
    })
    .returning();
  if (!row) return null;
  await db
    .insert(aiConversationDraftLinks)
    .values({ conversationId: source.conversationId, draftId: row.id, ownerEmployeeId: input.ownerEmployeeId })
    .onConflictDoNothing();
  await recordAudit(db, {
    actorEmployeeId: input.ownerEmployeeId,
    action: 'ai_draft.duplicated',
    entityType: 'ai_application_draft',
    entityId: row.id,
    details: { sourceDraftId: source.id },
  });
  return mapDraft(row);
}

export async function renameApplicationDraft(input: {
  draftId: string;
  ownerEmployeeId: string;
  title: string;
  expectedVersion: number;
}): Promise<ApplicationDraft | { conflict: ApplicationDraft } | null> {
  const title = input.title.trim().slice(0, 160);
  if (!title) return null;
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) return null;
  const existing = await getDraftForOwner(input.draftId, input.ownerEmployeeId);
  if (!existing || existing.status !== 'draft') return null;
  if (existing.version !== input.expectedVersion) return { conflict: existing };
  const db = getDb();
  const [row] = await db
    .update(aiApplicationDrafts)
    .set({ title, version: sql`${aiApplicationDrafts.version} + 1`, updatedAt: sql`now()` })
    .where(
      and(
        eq(aiApplicationDrafts.id, input.draftId),
        eq(aiApplicationDrafts.ownerEmployeeId, input.ownerEmployeeId),
        eq(aiApplicationDrafts.status, 'draft'),
        eq(aiApplicationDrafts.version, input.expectedVersion),
      ),
    )
    .returning();
  if (!row) {
    const latest = await getDraftForOwner(input.draftId, input.ownerEmployeeId);
    if (latest && latest.status === 'draft' && latest.version !== input.expectedVersion) {
      return { conflict: latest };
    }
    return null;
  }
  await recordAudit(db, {
    actorEmployeeId: input.ownerEmployeeId,
    action: 'ai_draft.renamed',
    entityType: 'ai_application_draft',
    entityId: row.id,
    details: {
      previousTitle: existing.title,
      newTitle: row.title,
      version: row.version,
    },
  });
  return mapDraft(row);
}

export function mapDraft(row: {
  id: string;
  conversationId: string;
  ownerEmployeeId: string;
  formDefinitionKey: string;
  formVersionId: string | null;
  title?: string | null;
  data: unknown;
  version: number;
  status: string;
  submissionId: string | null;
  createIdempotencyKey?: string | null;
  resubmitOfSubmissionId?: string | null;
  resubmitBaseVersion?: number | null;
  updatedAt: Date;
}): ApplicationDraft {
  return {
    id: row.id,
    conversationId: row.conversationId,
    ownerEmployeeId: row.ownerEmployeeId,
    formDefinitionKey: row.formDefinitionKey,
    formVersionId: row.formVersionId,
    title: row.title?.trim() || row.formDefinitionKey,
    data: asData(row.data),
    version: row.version,
    status: row.status as ApplicationDraft['status'],
    submissionId: row.submissionId,
    createIdempotencyKey: row.createIdempotencyKey ?? null,
    resubmitOfSubmissionId: row.resubmitOfSubmissionId ?? null,
    resubmitBaseVersion: row.resubmitBaseVersion ?? null,
    updatedAt: row.updatedAt,
  };
}

export const FORM_KEY_ALIASES: Record<string, string> = {
  'department-expense': UNIFIED_EXPENSE_CLAIM_KEY,
  'minor-expense': UNIFIED_EXPENSE_CLAIM_KEY,
  'project-expense': UNIFIED_EXPENSE_CLAIM_KEY,
  'revenue-expense': UNIFIED_EXPENSE_CLAIM_KEY,
  'expense-claim-dept': UNIFIED_EXPENSE_CLAIM_KEY,
  'expense-claim-sales': UNIFIED_EXPENSE_CLAIM_KEY,
  'expense-claim-project': UNIFIED_EXPENSE_CLAIM_KEY,
  'expense-claim-personal': UNIFIED_EXPENSE_CLAIM_KEY,
  'expense-reimbursement': UNIFIED_EXPENSE_CLAIM_KEY,
  'small-purchase': UNIFIED_EXPENSE_CLAIM_KEY,
  'general-procurement': 'purchase-request',
  'seal-request': 'contract-seal',
  'contract-seal-request': 'contract-seal',
  'general-seal-request': 'general-seal',
  'invoice-seal-request': 'invoice-seal',
  'budget-application': 'budget-plan-request',
  'budget-plan': 'budget-plan-request',
  'travel-reimbursement': 'travel-expense',
};

const ALL_MIGRATED_BY_KEY = new Map(
  [UNIFIED_EXPENSE_CLAIM_FORM, ...Object.values(MIGRATION_BATCHES).flatMap((b) => b.forms)].map((f) => [f.key, f])
);

/** Resolve published form key → version id the given employee may file (no request cookies). */
export async function resolvePublishedForm(
  formKey: string,
  ownerEmployeeId: string
): Promise<{
  key: string;
  name: string;
  versionId: string;
  definitionId: string;
} | null> {
  if (typeof formKey !== 'string' || formKey.length < 1 || formKey.length > 40) return null;
  if (typeof ownerEmployeeId !== 'string' || !ownerEmployeeId) return null;
  const resolvedKey = FORM_KEY_ALIASES[formKey.trim()] ?? formKey.trim();
  const db = getDb();
  const [emp] = await db
    .select({ id: employees.id, departmentId: employees.departmentId })
    .from(employees)
    .where(eq(employees.id, ownerEmployeeId))
    .limit(1);
  if (!emp) return null;

  await ensureAllCoreFormsSynced(ownerEmployeeId);

  // ISS-089 (merged R1 ISS-045): 未獲財會派發年度預算任務者，不得透過 AI 對話建立或填報年度預算表填報草稿
  if (isBudgetRequestFormKey(resolvedKey)) {
    const dispatched = await hasBudgetDispatchTask(ownerEmployeeId, db);
    if (!dispatched) return null;
  }

  let [row] = await db
    .select({
      definitionId: formDefinitions.id,
      versionId: formDefinitions.publishedVersionId,
      name: formDefinitions.name,
      key: formDefinitions.key,
      visibility: formDefinitions.visibility,
    })
    .from(formDefinitions)
    .where(and(eq(formDefinitions.key, resolvedKey), eq(formDefinitions.status, 'published')))
    .limit(1);

  if (!row?.versionId) {
    const migrated = ALL_MIGRATED_BY_KEY.get(resolvedKey);
    if (migrated) {
      await runInTransaction(`custom_form.ensure_${resolvedKey}`, async (tx) => {
        const r = await publishDefinition(tx, { ...migrated, actorId: ownerEmployeeId });
        return { ok: true as const, ...r };
      }).catch(() => null);
      [row] = await db
        .select({
          definitionId: formDefinitions.id,
          versionId: formDefinitions.publishedVersionId,
          name: formDefinitions.name,
          key: formDefinitions.key,
          visibility: formDefinitions.visibility,
        })
        .from(formDefinitions)
        .where(and(eq(formDefinitions.key, resolvedKey), eq(formDefinitions.status, 'published')))
        .limit(1);
    }
  }

  if (!row?.versionId) return null;
  const featureGate = await checkFormFilable(row.key, await closuresForEmployee(ownerEmployeeId));
  if (!featureGate.ok) return null;
  const roleRows = await db
    .select({ code: jobRoles.code })
    .from(employeeJobRoles)
    .innerJoin(jobRoles, eq(jobRoles.id, employeeJobRoles.jobRoleId))
    .where(eq(employeeJobRoles.employeeId, ownerEmployeeId));
  const visibility = parseVisibility(row.visibility);
  if (
    !visibility.ok ||
    !canFile(visibility.value, { departmentId: emp.departmentId, jobRoles: roleRows.map((r) => r.code) })
  ) {
    return null;
  }
  return { key: row.key, name: row.name, versionId: row.versionId, definitionId: row.definitionId };
}

export async function createApplicationDraft(input: {
  conversationId: string;
  ownerEmployeeId: string;
  formDefinitionKey: string;
  data?: Record<string, unknown>;
  /** Same key + owner reuses the draft (model/request retry). Different explicit creates use different keys. */
  createIdempotencyKey?: string | null;
  title?: string | null;
}): Promise<{ draft: ApplicationDraft; created: boolean }> {
  await assertConversationOwner(input.conversationId, input.ownerEmployeeId);
  const published = await resolvePublishedForm(input.formDefinitionKey, input.ownerEmployeeId);
  if (!published) throw new Error('form_not_filable');

  const db = getDb();
  const idem =
    typeof input.createIdempotencyKey === 'string' && input.createIdempotencyKey.trim()
      ? input.createIdempotencyKey.trim().slice(0, 120)
      : null;

  if (idem) {
    const [existing] = await db
      .select()
      .from(aiApplicationDrafts)
      .where(
        and(
          eq(aiApplicationDrafts.ownerEmployeeId, input.ownerEmployeeId),
          eq(aiApplicationDrafts.createIdempotencyKey, idem)
        )
      )
      .limit(1);
    if (existing) {
      if (existing.conversationId !== input.conversationId) {
        await db
          .insert(aiConversationDraftLinks)
          .values({
            conversationId: input.conversationId,
            draftId: existing.id,
            ownerEmployeeId: input.ownerEmployeeId,
          })
          .onConflictDoNothing();
      }
      return { draft: mapDraft(existing), created: false };
    }
  }

  let initialData = input.data ?? {};
  let initialTitle = input.title?.trim() || '';
  if (Object.keys(initialData).length === 0 && published.key === 'budget-request') {
    const [existingFormDraft] = await db
      .select()
      .from(formDrafts)
      .where(
        and(
          eq(formDrafts.ownerEmployeeId, input.ownerEmployeeId),
          eq(formDrafts.formKey, published.key)
        )
      )
      .orderBy(desc(formDrafts.updatedAt))
      .limit(1);
    if (existingFormDraft) {
      initialData = asData(existingFormDraft.data);
      if (!initialTitle && existingFormDraft.title) {
        initialTitle = existingFormDraft.title;
      }
    }
  }

  const title = (initialTitle || published.name || published.key).slice(0, 160);
  try {
    const [row] = await db
      .insert(aiApplicationDrafts)
      .values({
        conversationId: input.conversationId,
        ownerEmployeeId: input.ownerEmployeeId,
        formDefinitionKey: published.key,
        formVersionId: published.versionId,
        title,
        data: initialData,
        version: 1,
        status: 'draft',
        createIdempotencyKey: idem,
      })
      .returning();
    return { draft: mapDraft(row), created: true };
  } catch (err) {
    // Race on unique idempotency key — return the winner.
    if (idem) {
      const [existing] = await db
        .select()
        .from(aiApplicationDrafts)
        .where(
          and(
            eq(aiApplicationDrafts.ownerEmployeeId, input.ownerEmployeeId),
            eq(aiApplicationDrafts.createIdempotencyKey, idem)
          )
        )
        .limit(1);
      if (existing) {
        if (existing.conversationId !== input.conversationId) {
          await db
            .insert(aiConversationDraftLinks)
            .values({
              conversationId: input.conversationId,
              draftId: existing.id,
              ownerEmployeeId: input.ownerEmployeeId,
            })
            .onConflictDoNothing();
        }
        return { draft: mapDraft(existing), created: false };
      }
    }
    throw err;
  }
}

/** Compact field map for the model — ids, types, labels; never invent unknown ids. */
export function describeDraftFields(schema: FormSchema): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const f of allFields(schema)) {
    if (isDisplayOnly(f)) continue;
    if (f.type === 'table') {
      out.push({
        id: f.id,
        type: 'table',
        label: f.label,
        shape: '{ rows: [ { colId: value, ... } ], total: null }',
        columns: f.columns.map((c) => ({
          id: c.id,
          type: c.type,
          label: c.label,
          required: c.required,
          ...(c.options ? { options: c.options.map((o) => o.value) } : {}),
        })),
      });
    } else {
      out.push({
        id: f.id,
        type: f.type,
        label: f.label,
        required: 'required' in f ? Boolean(f.required) : false,
      });
    }
  }
  return out;
}

function allowedFieldIds(schema: FormSchema): Set<string> {
  return new Set(
    allFields(schema)
      .filter((f) => !isDisplayOnly(f))
      .map((f) => f.id)
  );
}

/**
 * Patch draft fields with optimistic version check.
 * Returns conflict when expectedVersion does not match.
 */
export async function patchApplicationDraft(input: {
  draftId: string;
  ownerEmployeeId: string;
  expectedVersion: number;
  /** Partial field map — merged into existing data (shallow). */
  patch: Record<string, unknown>;
  /** When true, replace data entirely (manual save from form). */
  replace?: boolean;
}): Promise<{ ok: true; draft: ApplicationDraft } | { ok: false; conflict: DraftConflict }> {
  const current = await getDraftForOwner(input.draftId, input.ownerEmployeeId);
  if (!current) throw new Error('draft_not_found');
  if (current.status !== 'draft') throw new Error('draft_not_editable');
  if (current.version !== input.expectedVersion) {
    return { ok: false, conflict: { code: 'version_conflict', draft: current } };
  }

  // Reject unknown field ids when we can load the schema (AI patches).
  if (!input.replace) {
    const ctx = await loadDraftFormContext(input.draftId, input.ownerEmployeeId);
    if (ctx) {
      const allowed = allowedFieldIds(ctx.schema);
      for (const key of Object.keys(input.patch)) {
        if (!allowed.has(key)) throw new Error(`unknown_field:${key}`);
      }
    }
  }

  const nextData = input.replace ? asData(input.patch) : { ...current.data, ...input.patch };
  const db = getDb();

  // ISS-089 (複查加固): 修改 AI 預算申請單草稿時，同步驗證草稿持有人及任何被指定之申請人（代填旁路防護）皆已收到財會預算派發通知
  if (isBudgetRequestFormKey(current.formDefinitionKey)) {
    const ownerDispatched = await hasBudgetDispatchTask(input.ownerEmployeeId, db);
    if (!ownerDispatched) {
      throw new Error('budget_dispatch_required');
    }
    const targetApplicant =
      typeof nextData.applicantEmployeeId === 'string' && nextData.applicantEmployeeId.trim()
        ? nextData.applicantEmployeeId.trim()
        : null;
    if (targetApplicant && targetApplicant !== input.ownerEmployeeId) {
      const targetDispatched = await hasBudgetDispatchTask(targetApplicant, db);
      if (!targetDispatched) {
        throw new Error('budget_dispatch_required');
      }
    }
  }

  const [row] = await db
    .update(aiApplicationDrafts)
    .set({
      data: nextData,
      version: sql`${aiApplicationDrafts.version} + 1`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(aiApplicationDrafts.id, input.draftId),
        eq(aiApplicationDrafts.ownerEmployeeId, input.ownerEmployeeId),
        eq(aiApplicationDrafts.version, input.expectedVersion),
        eq(aiApplicationDrafts.status, 'draft')
      )
    )
    .returning();

  if (!row) {
    const again = await getDraftForOwner(input.draftId, input.ownerEmployeeId);
    if (!again) throw new Error('draft_not_found');
    return { ok: false, conflict: { code: 'version_conflict', draft: again } };
  }

  const projectId = typeof nextData.projectId === 'string' ? nextData.projectId : null;
  if (projectId) {
    try {
      await recordProjectUsage(input.ownerEmployeeId, projectId);
    } catch {
      // usage is best-effort
    }
  }

  // Keep form_drafts synchronized when editing a form draft (such as budget-request) via AI Chat or DraftPanel
  try {
    const [existingFormDraft] = await db
      .select({ id: formDrafts.id })
      .from(formDrafts)
      .where(
        and(
          eq(formDrafts.ownerEmployeeId, input.ownerEmployeeId),
          eq(formDrafts.formKey, current.formDefinitionKey)
        )
      )
      .orderBy(desc(formDrafts.updatedAt))
      .limit(1);
    if (existingFormDraft) {
      await db
        .update(formDrafts)
        .set({
          data: nextData,
          updatedAt: sql`now()`,
        })
        .where(eq(formDrafts.id, existingFormDraft.id));
    }
  } catch {
    // sync to form_drafts is best-effort
  }

  return {
    ok: true,
    draft: mapDraft(row),
  };
}

export async function loadDraftFormContext(draftId: string, ownerEmployeeId: string) {
  const draft = await getDraftForOwner(draftId, ownerEmployeeId);
  if (!draft) return null;

  const db = getDb();
  const published = await resolvePublishedForm(draft.formDefinitionKey, ownerEmployeeId);

  // Auto-rebase unsent AI drafts (non-resubmission) onto the latest published form version
  // whenever an admin updates/publishes the form in Form Designer, so newly added fields,
  // columns, and options are immediately available to both the AI Assistant and Draft Panel.
  let effectiveVersionId = draft.formVersionId;
  if (
    draft.status === 'draft' &&
    !draft.resubmitOfSubmissionId &&
    published?.versionId &&
    draft.formVersionId !== published.versionId
  ) {
    effectiveVersionId = published.versionId;
    draft.formVersionId = published.versionId;
    if (draft.source !== 'form') {
      await db
        .update(aiApplicationDrafts)
        .set({ formVersionId: published.versionId })
        .where(
          and(
            eq(aiApplicationDrafts.id, draft.id),
            eq(aiApplicationDrafts.ownerEmployeeId, ownerEmployeeId),
            eq(aiApplicationDrafts.status, 'draft'),
          ),
        )
        .catch(() => undefined);
    }
  }

  const versionMismatch =
    !draft.resubmitOfSubmissionId &&
    Boolean(effectiveVersionId && published?.versionId && effectiveVersionId !== published.versionId);

  let schemaFlow: { schema: unknown; flow: unknown; name: string; description: string | null } | null =
    null;
  if (effectiveVersionId) {
    const [ver] = await db
      .select({
        schema: formDefinitionVersions.schema,
        flow: formDefinitionVersions.flow,
        name: formDefinitions.name,
        description: formDefinitions.description,
      })
      .from(formDefinitionVersions)
      .innerJoin(formDefinitions, eq(formDefinitions.id, formDefinitionVersions.definitionId))
      .where(eq(formDefinitionVersions.id, effectiveVersionId))
      .limit(1);
    if (ver) schemaFlow = ver;
  }

  // Prefer the draft's pinned version; fall back to currently published definition.
  // Do not call getNewFormContext here — it requires request cookies and breaks
  // script / non-request callers; ownership was already checked above.
  let schema: FormSchema | null = null;
  let name = draft.formDefinitionKey;
  let description: string | null = null;
  let definitionId: string | null = published?.definitionId ?? null;

  if (schemaFlow) {
    const parsed = parseDefinition(schemaFlow.schema, schemaFlow.flow);
    if (parsed.ok) {
      schema = parsed.schema;
      name = schemaFlow.name;
      description = schemaFlow.description;
    }
  }

  if (!schema) {
    const [pub] = await db
      .select({
        definitionId: formDefinitions.id,
        name: formDefinitions.name,
        description: formDefinitions.description,
        schema: formDefinitionVersions.schema,
        flow: formDefinitionVersions.flow,
      })
      .from(formDefinitions)
      .innerJoin(formDefinitionVersions, eq(formDefinitionVersions.id, formDefinitions.publishedVersionId))
      .where(and(eq(formDefinitions.key, draft.formDefinitionKey), eq(formDefinitions.status, 'published')))
      .limit(1);
    if (!pub) return null;
    const parsed = parseDefinition(pub.schema, pub.flow);
    if (!parsed.ok) return null;
    schema = parsed.schema;
    name = pub.name;
    description = pub.description;
    definitionId = pub.definitionId;
  }

  if (!definitionId) {
    const [def] = await db
      .select({ id: formDefinitions.id })
      .from(formDefinitions)
      .where(eq(formDefinitions.key, draft.formDefinitionKey))
      .limit(1);
    definitionId = def?.id ?? null;
  }

  const options = definitionId
    ? await getPickerOptions(schema, { definitionId, applicantId: ownerEmployeeId })
    : {
        employees: [],
        departments: [],
        budgetCodes: [],
        projects: [],
        suppliers: [],
        assets: [],
        sources: [],
      };

  return {
    draft,
    formKey: draft.formDefinitionKey,
    name,
    description,
    schema,
    options,
    currentEmployeeId: ownerEmployeeId,
    publishedVersionId: published?.versionId ?? null,
    versionMismatch,
    today: taipeiToday(),
  };
}

/**
 * Formal submit: validate draft, require matching published version, call createSubmission.
 * Idempotency key is derived from draft id + version so retries collapse.
 */
/** 補件: revise the returned submission in place, under its own number. */
async function resubmitDraft(draft: ApplicationDraft, actorId: string, newFileCount: number) {
  const submissionId = draft.resubmitOfSubmissionId!;
  const [before] = await getDb()
    .select({ formNumber: formSubmissions.formNumber })
    .from(formSubmissions)
    .where(eq(formSubmissions.id, submissionId))
    .limit(1);
  const done = await customService.reviseSubmission({ id: actorId }, submissionId, 'resubmit', {
    data: draft.data,
    expectedVersion: draft.resubmitBaseVersion ?? -1,
    newFileCount,
  });
  if (!done.ok) return { ok: false as const, message: done.error };
  return { ok: true as const, submissionId, formNumber: before?.formNumber ?? '', replayed: false };
}

export async function submitApplicationDraft(input: {
  draftId: string;
  ownerEmployeeId: string;
  expectedVersion: number;
  files?: File[];
}): Promise<
  | { ok: true; submissionId: string; formNumber: string; formKey: string; replayed?: boolean; copyFailures?: number }
  | { ok: false; error: string; code?: string; draft?: ApplicationDraft }
> {
  const employee = await getCurrentEmployee();
  if (!employee || employee.id !== input.ownerEmployeeId) {
    return { ok: false, error: '請先登入。', code: 'unauthenticated' };
  }

  const draft = await getDraftForOwner(input.draftId, input.ownerEmployeeId);
  if (!draft) return { ok: false, error: '找不到草稿。', code: 'not_found' };
  if (draft.status === 'submitted' && draft.submissionId) {
    // Idempotent: already submitted.
    const db = getDb();
    const [sub] = await db
      .select({ formNumber: formSubmissions.formNumber })
      .from(formSubmissions)
      .where(eq(formSubmissions.id, draft.submissionId))
      .limit(1);
    return {
      ok: true,
      submissionId: draft.submissionId,
      formNumber: sub?.formNumber ?? '',
      formKey: draft.formDefinitionKey,
      replayed: true,
    };
  }
  if (draft.status !== 'draft') return { ok: false, error: '草稿無法送出。', code: 'conflict' };
  if (draft.version !== input.expectedVersion) {
    return { ok: false, error: '草稿已被更新，請重新確認後再送出。', code: 'version_conflict', draft };
  }

  if (!draft.resubmitOfSubmissionId) {
    const published = await resolvePublishedForm(draft.formDefinitionKey, input.ownerEmployeeId);
    if (!published) {
      return { ok: false, error: '此表單目前不可填寫或已下架。', code: 'form_unavailable' };
    }
    if (draft.formVersionId && draft.formVersionId !== published.versionId) {
      return {
        ok: false,
        error: '表單已發布新版本。請重新整理草稿後再確認送出。',
        code: 'form_version_changed',
        draft,
      };
    }
  }

  const ctx = await loadDraftFormContext(draft.id, input.ownerEmployeeId);
  if (!ctx) return { ok: false, error: '無法載入表單定義。', code: 'unavailable' };

  const check = validateSubmission(ctx.schema, draft.data, ctx.today);
  if (!check.ok) {
    return { ok: false, error: '請先修正草稿欄位錯誤後再送出。', code: 'validation' };
  }

  const files = input.files ?? [];
  const { listDraftSnapshots } = await import('./attach-approved');
  const { listDraftFiles } = await import('./attach-staged');
  const snaps = await listDraftSnapshots(draft.id, input.ownerEmployeeId);
  const draftFiles = await listDraftFiles(draft.id, input.ownerEmployeeId);

  // Files already on the draft count towards a required 附件 field: they are
  // copied onto the submission right after it exists.
  const newFiles = files.length + snaps.length + draftFiles.length;
  const result = draft.resubmitOfSubmissionId
    ? await resubmitDraft(draft, employee.id, newFiles)
    : await customService.createSubmission({ id: employee.id }, draft.formDefinitionKey, {
        data: draft.data,
        idempotencyKey: `ai-draft:${draft.id}:v${draft.version}`,
        fileCount: newFiles,
      });
  if (!result.ok) {
    // A double click on 重新送出: the first request won and already marked the draft.
    const now = await getDraftForOwner(draft.id, input.ownerEmployeeId);
    if (now?.status === 'submitted' && now.submissionId) {
      return { ok: true, submissionId: now.submissionId, formNumber: '', formKey: now.formDefinitionKey, replayed: true };
    }
    return { ok: false, error: 'error' in result ? result.error : result.message, code: 'submit_failed' };
  }
  try {
    revalidatePath('/approvals');
    revalidatePath('/f', 'layout');
  } catch {
    // No request scope (scripts): nothing to revalidate.
  }

  // Mark the draft first: once the formal submission exists the draft must not
  // look editable, even if copying attachments below fails.
  const db = getDb();
  await db
    .update(aiApplicationDrafts)
    .set({
      status: 'submitted',
      submissionId: result.submissionId,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(aiApplicationDrafts.id, draft.id),
        eq(aiApplicationDrafts.ownerEmployeeId, input.ownerEmployeeId)
      )
    );

  // Copy linked approved PDF snapshots + draft files onto the formal submission.
  // Working version only (active edit replaces the upload for the form; do not double-attach).
  let copyFailures = 0;
  if (!result.replayed) {
    copyFailures = await copyDraftAttachmentsToSubmission({
      ownerEmployeeId: input.ownerEmployeeId,
      ownerRole: employee.role,
      draftId: draft.id,
      submissionId: result.submissionId,
      extraFiles: files,
    });
  }

  return {
    ok: true,
    submissionId: result.submissionId,
    formNumber: result.formNumber ?? '',
    formKey: draft.formDefinitionKey,
    replayed: result.replayed,
    copyFailures,
  };
}

async function putWithRetry(
  actor: { id: string; role: string },
  submissionId: string,
  file: File,
  attempts = 3
): Promise<boolean> {
  const { uploadAttachmentFor } = await import('@/lib/attachments/service');
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await uploadAttachmentFor(actor, 'custom', submissionId, file);
      if (r.ok) return true;
      console.error('[ai-chat] copy attachment attempt failed', r.error);
    } catch (err) {
      console.error('[ai-chat] copy draft attachment failed', err instanceof Error ? err.message : err);
    }
    if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 200 * (i + 1)));
  }
  return false;
}

/** Copy draft-linked files onto a custom form submission. Returns failure count. */
export async function copyDraftAttachmentsToSubmission(input: {
  ownerEmployeeId: string;
  ownerRole: string;
  draftId: string;
  submissionId: string;
  extraFiles?: File[];
}): Promise<number> {
  const { listDraftSnapshots } = await import('./attach-approved');
  const { listDraftFiles, readDraftFileBytes } = await import('./attach-staged');
  const { readSnapshotBytes } = await import('./approved-pdf');
  const { readEditOutput } = await import('./file-edits');
  const actor = { id: input.ownerEmployeeId, role: input.ownerRole };
  let failures = 0;

  for (const f of input.extraFiles ?? []) {
    if (!(await putWithRetry(actor, input.submissionId, f))) failures += 1;
  }

  const snaps = await listDraftSnapshots(input.draftId, input.ownerEmployeeId);
  for (const s of snaps) {
    const file = await readSnapshotBytes(s.snapshotId);
    if (!file) {
      failures += 1;
      continue;
    }
    const ok = await putWithRetry(
      actor,
      input.submissionId,
      new File([new Uint8Array(file.bytes)], s.fileName, { type: 'application/pdf' })
    );
    if (!ok) failures += 1;
  }

  const draftFiles = await listDraftFiles(input.draftId, input.ownerEmployeeId);
  for (const meta of draftFiles) {
    const file = await readDraftFileBytes(input.draftId, meta.id);
    if (!file) {
      failures += 1;
      continue;
    }
    const edited = file.activeEditId ? await readEditOutput(file.activeEditId, input.ownerEmployeeId) : null;
    const working = edited
      ? {
          bytes: edited.bytes,
          mimeType: edited.mimeType,
          fileName: `${file.fileName.replace(/\.[^.]+$/, '')}.${edited.mimeType === 'image/png' ? 'png' : 'jpg'}`,
        }
      : { bytes: file.bytes, mimeType: file.mimeType, fileName: file.fileName };
    const ok = await putWithRetry(
      actor,
      input.submissionId,
      new File([new Uint8Array(working.bytes)], working.fileName, { type: working.mimeType })
    );
    if (!ok) failures += 1;
  }

  if (failures > 0) {
    const db = getDb();
    await recordAudit(db, {
      actorEmployeeId: input.ownerEmployeeId,
      action: 'ai_draft.attachment_copy_partial',
      entityType: 'form_submission',
      entityId: input.submissionId,
      details: { draftId: input.draftId, copyFailures: failures },
    });
  }
  return failures;
}

/**
 * Retry copying draft attachments onto an already-submitted form (repair after partial failure).
 */
export async function repairDraftAttachmentCopy(input: {
  draftId: string;
  ownerEmployeeId: string;
  ownerRole: string;
}): Promise<{ ok: true; copyFailures: number; submissionId: string } | { ok: false; error: string }> {
  const draft = await getDraftForOwner(input.draftId, input.ownerEmployeeId);
  if (!draft?.submissionId || draft.status !== 'submitted') {
    return { ok: false, error: '僅已送出且有單據的草稿可重試附件複製' };
  }
  const failures = await copyDraftAttachmentsToSubmission({
    ownerEmployeeId: input.ownerEmployeeId,
    ownerRole: input.ownerRole,
    draftId: draft.id,
    submissionId: draft.submissionId,
  });
  return { ok: true, copyFailures: failures, submissionId: draft.submissionId };
}
