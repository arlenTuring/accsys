import { and, desc, eq, sql } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { isUuid } from '@/lib/authz/forms';
import {
  BUDGET_DISPATCH_REQUIRED_MESSAGE,
  hasBudgetDispatchTask,
  isBudgetRequestFormKey,
} from '@/lib/budget-codes/dispatch-authz';
import { getDb } from '@/lib/db';
import { formDrafts } from '@/lib/db/schema';

export type SavedFormDraft = {
  id: string;
  ownerEmployeeId: string;
  applicantEmployeeId: string | null;
  formType: string;
  formKey: string;
  formLabel: string;
  title: string;
  data: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
};

/** Extracts a concise summary title from arbitrary form values for display in draft lists. */
export function deriveDraftTitle(formLabel: string, data: Record<string, unknown>): string {
  const directKeys = [
    'purpose',
    'documentDescription',
    'counterpartyName',
    'buyerTitle',
    'reason',
    'title',
    'subject',
    'note',
  ];
  for (const k of directKeys) {
    const v = data[k];
    if (typeof v === 'string' && v.trim()) {
      return v.trim().slice(0, 80);
    }
  }
  // Check table rows for first non-empty description / itemName / summary (+ category badge when available)
  for (const val of Object.values(data)) {
    const rows =
      val && typeof val === 'object' && 'rows' in val && Array.isArray((val as { rows: unknown[] }).rows)
        ? (val as { rows: Record<string, unknown>[] }).rows
        : Array.isArray(val)
          ? (val as Record<string, unknown>[])
          : null;
    if (!rows || rows.length === 0) continue;
    const first = rows[0];
    if (!first || typeof first !== 'object') continue;
    const cats = [
      ...new Set(
        rows
          .map((r) => (typeof r?.category === 'string' ? r.category.trim() : ''))
          .filter(Boolean)
      ),
    ];
    const catPrefix =
      cats.length > 0
        ? `【${cats.slice(0, 2).join('、')}${cats.length > 2 ? '等' : ''}】`
        : '';
    for (const rk of ['description', 'itemName', 'summary', 'workContent', 'assetName', 'note']) {
      const rv = first[rk];
      if (typeof rv === 'string' && rv.trim()) {
        const suffix = rows.length > 1 ? ` 等 ${rows.length} 項` : '';
        return `${catPrefix}${rv.trim().slice(0, 52)}${suffix}`;
      }
    }
    if (catPrefix) {
      const suffix = rows.length > 1 ? ` 等 ${rows.length} 項` : '';
      return `${catPrefix}${formLabel}${suffix}`;
    }
  }
  return `${formLabel}（暫存草稿）`;
}

export async function saveFormDraftForOwner(input: {
  ownerEmployeeId: string;
  draftId?: string | null;
  applicantEmployeeId?: string | null;
  formType?: string;
  formKey: string;
  formLabel: string;
  title?: string;
  data: Record<string, unknown>;
  /** ISS-102 (複查加固): 選填樂觀並發時戳（毫秒），防止多分頁舊草稿靜默覆蓋最新編輯內容 */
  expectedUpdatedAtMs?: number | null;
}): Promise<
  | { ok: true; draft: SavedFormDraft }
  | { ok: false; error: string; conflict?: boolean; serverDraft?: SavedFormDraft }
> {
  const db = getDb();
  const cleanData =
    input.data && typeof input.data === 'object' && !Array.isArray(input.data)
      ? input.data
      : {};
  const computedTitle =
    (input.title?.trim() || deriveDraftTitle(input.formLabel, cleanData)).slice(0, 160);
  const applicantId =
    input.applicantEmployeeId && isUuid(input.applicantEmployeeId)
      ? input.applicantEmployeeId
      : input.ownerEmployeeId;

  if (isBudgetRequestFormKey(input.formKey)) {
    const dispatched = await hasBudgetDispatchTask(applicantId, db);
    if (!dispatched) {
      return { ok: false, error: BUDGET_DISPATCH_REQUIRED_MESSAGE };
    }
  }

  if (input.draftId && isUuid(input.draftId)) {
    let parsedExpectedTs: Date | null = null;
    if (input.expectedUpdatedAtMs !== undefined && input.expectedUpdatedAtMs !== null) {
      if (!Number.isFinite(input.expectedUpdatedAtMs) || input.expectedUpdatedAtMs <= 0) {
        return { ok: false, error: '草稿版本戳記格式無效，請重新載入頁面後再試' };
      }
      parsedExpectedTs = new Date(input.expectedUpdatedAtMs);
      const existing = await getFormDraftForOwner(input.draftId, input.ownerEmployeeId);
      if (!existing) {
        return { ok: false, error: '找不到此暫存草稿或已於其他視窗刪除' };
      }
      if (Math.abs(existing.updatedAt.getTime() - input.expectedUpdatedAtMs) > 50) {
        return {
          ok: false,
          conflict: true,
          error: '此草稿已在其他視窗或分頁更新，為保護已編輯內容請先重新載入最新草稿後再儲存',
          serverDraft: existing,
        };
      }
    }

    const updateWhere = parsedExpectedTs
      ? and(
          eq(formDrafts.id, input.draftId),
          eq(formDrafts.ownerEmployeeId, input.ownerEmployeeId),
          sql`ABS(EXTRACT(EPOCH FROM (${formDrafts.updatedAt} - ${parsedExpectedTs.toISOString()}::timestamptz)) * 1000) <= 50`,
        )
      : and(
          eq(formDrafts.id, input.draftId),
          eq(formDrafts.ownerEmployeeId, input.ownerEmployeeId),
        );

    const [updated] = await db
      .update(formDrafts)
      .set({
        applicantEmployeeId: applicantId,
        formLabel: input.formLabel,
        title: computedTitle,
        data: cleanData,
        updatedAt: sql`now()`,
      })
      .where(updateWhere)
      .returning();
    if (updated) {
      await recordAudit(db, {
        actorEmployeeId: input.ownerEmployeeId,
        action: 'form_draft.updated',
        entityType: 'form_draft',
        entityId: updated.id,
        details: {
          formKey: updated.formKey,
          formLabel: updated.formLabel,
          title: updated.title,
          applicantEmployeeId: updated.applicantEmployeeId,
        },
      });
      return { ok: true, draft: updated };
    }
    if (parsedExpectedTs) {
      const latest = await getFormDraftForOwner(input.draftId, input.ownerEmployeeId);
      if (latest) {
        return {
          ok: false,
          conflict: true,
          error: '此草稿已在其他視窗或分頁更新，為保護已編輯內容請先重新載入最新草稿後再儲存',
          serverDraft: latest,
        };
      }
      return { ok: false, error: '找不到此暫存草稿或已於其他視窗刪除' };
    }
  }

  const [inserted] = await db
    .insert(formDrafts)
    .values({
      ownerEmployeeId: input.ownerEmployeeId,
      applicantEmployeeId: applicantId,
      formType: input.formType || 'custom',
      formKey: input.formKey,
      formLabel: input.formLabel,
      title: computedTitle,
      data: cleanData,
    })
    .returning();

  await recordAudit(db, {
    actorEmployeeId: input.ownerEmployeeId,
    action: 'form_draft.created',
    entityType: 'form_draft',
    entityId: inserted.id,
    details: {
      formKey: inserted.formKey,
      formLabel: inserted.formLabel,
      title: inserted.title,
      applicantEmployeeId: inserted.applicantEmployeeId,
    },
  });

  return { ok: true, draft: inserted };
}

export async function getFormDraftForOwner(
  draftId: string,
  ownerEmployeeId: string
): Promise<SavedFormDraft | null> {
  if (!isUuid(draftId)) return null;
  const db = getDb();
  const [row] = await db
    .select()
    .from(formDrafts)
    .where(and(eq(formDrafts.id, draftId), eq(formDrafts.ownerEmployeeId, ownerEmployeeId)))
    .limit(1);
  return row ?? null;
}

export async function listFormDraftsForOwner(
  ownerEmployeeId: string,
  formKey?: string
): Promise<SavedFormDraft[]> {
  const db = getDb();
  const cond = formKey
    ? and(eq(formDrafts.ownerEmployeeId, ownerEmployeeId), eq(formDrafts.formKey, formKey))
    : eq(formDrafts.ownerEmployeeId, ownerEmployeeId);
  return db.select().from(formDrafts).where(cond).orderBy(desc(formDrafts.updatedAt)).limit(50);
}

export async function deleteFormDraftForOwner(
  draftId: string,
  ownerEmployeeId: string
): Promise<boolean> {
  if (!isUuid(draftId)) return false;
  const db = getDb();
  const deleted = await db
    .delete(formDrafts)
    .where(and(eq(formDrafts.id, draftId), eq(formDrafts.ownerEmployeeId, ownerEmployeeId)))
    .returning({
      id: formDrafts.id,
      formKey: formDrafts.formKey,
      formLabel: formDrafts.formLabel,
      title: formDrafts.title,
    });
  if (deleted.length > 0) {
    const [removed] = deleted;
    await recordAudit(db, {
      actorEmployeeId: ownerEmployeeId,
      action: 'form_draft.deleted',
      entityType: 'form_draft',
      entityId: removed.id,
      details: {
        formKey: removed.formKey,
        formLabel: removed.formLabel,
        title: removed.title,
      },
    });
    return true;
  }
  return false;
}

/** ISS-037 複查：複製一般表單草稿（不含附件） */
export async function duplicateFormDraftForOwner(
  draftId: string,
  ownerEmployeeId: string
): Promise<SavedFormDraft | null> {
  if (!isUuid(draftId)) return null;
  const source = await getFormDraftForOwner(draftId, ownerEmployeeId);
  if (!source) return null;
  const db = getDb();
  if (isBudgetRequestFormKey(source.formKey)) {
    const targetApplicantId = source.applicantEmployeeId ?? ownerEmployeeId;
    if (!(await hasBudgetDispatchTask(targetApplicantId, db))) {
      return null;
    }
  }
  const [row] = await db
    .insert(formDrafts)
    .values({
      ownerEmployeeId,
      applicantEmployeeId: source.applicantEmployeeId,
      formType: source.formType,
      formKey: source.formKey,
      formLabel: source.formLabel,
      title: `${source.title || source.formLabel}（副本）`.slice(0, 160),
      data: source.data,
    })
    .returning();
  if (!row) return null;
  await recordAudit(db, {
    actorEmployeeId: ownerEmployeeId,
    action: 'form_draft.duplicated',
    entityType: 'form_draft',
    entityId: row.id,
    details: {
      sourceDraftId: source.id,
      formKey: row.formKey,
      formLabel: row.formLabel,
      title: row.title,
    },
  });
  return row;
}
