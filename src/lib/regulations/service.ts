import { and, asc, count, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { notifyAiKnowledgeUpdated } from '@/lib/ai-chat/knowledge-sync';
import { recordAudit } from '@/lib/audit/record';
import { actorHas } from '@/lib/authz/access';
import { getDb } from '@/lib/db';
import {
  aiMessages,
  companyRegulationAttachments,
  companyRegulations,
  companyRegulationVersions,
  employees,
} from '@/lib/db/schema';
import {
  DEFAULT_COMPANY_REGULATIONS,
  getRegulationCategoryMeta,
  REGULATION_CATEGORIES,
  type RegulationCategoryKey,
} from '@/lib/regulations/seed-data';

export { REGULATION_CATEGORIES, getRegulationCategoryMeta, type RegulationCategoryKey };

export type RegulationActor = { id: string; role: string; permissions?: readonly string[] } | null;
export type RegulationStatus = 'draft' | 'published' | 'archived';

export type RegulationInput = {
  code: string;
  title: string;
  category?: string;
  versionLabel?: string;
  effectiveDate?: string;
  ownerDepartment?: string;
  approverTitle?: string;
  summary?: string;
  body: string;
  relatedForms?: string[];
  driveFileId?: string | null;
  driveUrl?: string | null;
  driveFileName?: string | null;
  status?: RegulationStatus;
  pinned?: boolean;
  sortOrder?: number;
  /** ISS-056 複查：樂觀鎖，對應 revisionNumber */
  expectedRevisionNumber?: number;
};

let bootstrappedPromise: Promise<void> | null = null;

/**
 * Ensures the `company_regulations` and `company_regulation_attachments` tables exist
 * and seeds the initial Turing Drive regulations imported from Google Drive if empty.
 */
export async function ensureRegulationsReady(): Promise<void> {
  if (!bootstrappedPromise) {
    bootstrappedPromise = (async () => {
      const db = getDb();
      let existing: Array<{ id: string }> = [];
      try {
        existing = await db
          .select({ id: companyRegulations.id })
          .from(companyRegulations)
          .limit(1);
      } catch {
        // Fallback for unmigrated local/test databases where accsys_app is not restricted
        await db.execute(sql`
          CREATE TABLE IF NOT EXISTS "company_regulations" (
            "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
            "code" text NOT NULL,
            "title" text NOT NULL,
            "category" text NOT NULL DEFAULT 'general',
            "version_label" text NOT NULL DEFAULT '1.0',
            "effective_date" text NOT NULL DEFAULT '',
            "owner_department" text NOT NULL DEFAULT '管理部',
            "approver_title" text NOT NULL DEFAULT '董事長',
            "summary" text NOT NULL DEFAULT '',
            "body" text NOT NULL,
            "related_forms" jsonb NOT NULL DEFAULT '[]'::jsonb,
            "drive_file_id" text,
            "drive_url" text,
            "drive_file_name" text,
            "status" text NOT NULL DEFAULT 'published',
            "pinned" boolean NOT NULL DEFAULT false,
            "sort_order" integer NOT NULL DEFAULT 0,
            "revision_number" integer NOT NULL DEFAULT 1,
            "created_by_employee_id" uuid,
            "updated_by_employee_id" uuid,
            "published_at" timestamp with time zone DEFAULT now(),
            "created_at" timestamp with time zone DEFAULT now() NOT NULL,
            "updated_at" timestamp with time zone DEFAULT now() NOT NULL
          )
        `);
        await db.execute(sql`
          CREATE INDEX IF NOT EXISTS "company_regulations_status_cat_idx"
            ON "company_regulations" ("status", "category", "sort_order")
        `);
        await db.execute(sql`
          CREATE TABLE IF NOT EXISTS "company_regulation_attachments" (
            "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
            "regulation_id" uuid NOT NULL REFERENCES "public"."company_regulations"("id") ON DELETE cascade,
            "uploaded_by_employee_id" uuid,
            "storage_path" text NOT NULL UNIQUE,
            "file_name" text NOT NULL,
            "mime_type" text NOT NULL,
            "file_size_bytes" bigint NOT NULL,
            "sha256" text,
            "scan_status" text NOT NULL DEFAULT 'clean',
            "scanned_at" timestamp with time zone,
            "created_at" timestamp with time zone DEFAULT now() NOT NULL
          )
        `);
        await db.execute(sql`
          CREATE INDEX IF NOT EXISTS "company_regulation_attachments_reg_idx"
            ON "company_regulation_attachments" ("regulation_id", "created_at")
        `);
        existing = await db
          .select({ id: companyRegulations.id })
          .from(companyRegulations)
          .limit(1);
      }

      // ISS-059: 獨立歷史版本表已由 migration 0051 建立；僅在測試／未遷移環境無表時嘗試 fallback
      try {
        await db
          .select({ id: companyRegulationVersions.id })
          .from(companyRegulationVersions)
          .limit(1);
      } catch {
        await db.execute(sql`
          CREATE TABLE IF NOT EXISTS "company_regulation_versions" (
            "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
            "regulation_id" uuid NOT NULL REFERENCES "public"."company_regulations"("id") ON DELETE cascade,
            "revision_number" integer NOT NULL,
            "version_label" text NOT NULL DEFAULT '',
            "effective_date" text NOT NULL DEFAULT '',
            "status" text NOT NULL DEFAULT 'published',
            "title" text NOT NULL,
            "summary" text NOT NULL DEFAULT '',
            "body" text NOT NULL,
            "snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
            "created_by_employee_id" uuid,
            "created_at" timestamp with time zone DEFAULT now() NOT NULL
          )
        `);
        await db.execute(sql`
          CREATE INDEX IF NOT EXISTS "company_regulation_versions_reg_rev_idx"
            ON "company_regulation_versions" ("regulation_id", "revision_number" DESC)
        `);
      }

      if (existing.length === 0) {
        await seedDefaultRegulationsInternal();
      }
    })().catch((err) => {
      bootstrappedPromise = null;
      throw err;
    });
  }
  await bootstrappedPromise;
}

async function seedDefaultRegulationsInternal(): Promise<number> {
  const db = getDb();
  let inserted = 0;
  for (const item of DEFAULT_COMPANY_REGULATIONS) {
    const existing = await db
      .select({ id: companyRegulations.id })
      .from(companyRegulations)
      .where(eq(companyRegulations.code, item.code))
      .limit(1);
    if (existing.length > 0) continue;
    await db.insert(companyRegulations).values({
      code: item.code,
      title: item.title,
      category: item.category,
      versionLabel: item.versionLabel,
      effectiveDate: item.effectiveDate,
      ownerDepartment: item.ownerDepartment,
      approverTitle: item.approverTitle,
      summary: item.summary,
      body: item.body,
      relatedForms: item.relatedForms,
      driveFileId: item.driveFileId,
      driveUrl: item.driveUrl,
      driveFileName: item.driveFileName,
      status: 'published',
      pinned: item.pinned,
      sortOrder: item.sortOrder,
      revisionNumber: 1,
      publishedAt: new Date(),
    });
    inserted += 1;
  }
  if (inserted > 0) {
    notifyAiKnowledgeUpdated('regulations', 'seed_google_drive_regulations');
  }
  return inserted;
}

export async function canManageRegulations(actor: RegulationActor): Promise<boolean> {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  if (await actorHas(actor, 'company.regulations')) return true;
  return actorHas(actor, 'company.announcements');
}

/**
 * ISS-049: 超長或含 script 時拒絕；其餘僅清控制字元（不做靜默截斷）。
 */
export function sanitizeRegulationText(raw: string, max: number): string {
  const cleaned = (raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  if (cleaned.length > max) {
    throw new Error(`內容最多 ${max} 字（目前 ${cleaned.length} 字）`);
  }
  if (/<\s*script\b/i.test(cleaned)) {
    throw new Error('內容不可含 script 標籤');
  }
  return cleaned;
}

function trySanitizeRegulationText(
  raw: string,
  max: number
): { ok: true; value: string } | { ok: false; error: string } {
  try {
    return { ok: true, value: sanitizeRegulationText(raw, max) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '內容格式不正確' };
  }
}

export async function listRegulations(input?: {
  category?: string;
  query?: string;
  manage?: boolean;
}) {
  await ensureRegulationsReady();
  const db = getDb();
  const rows = await db
    .select()
    .from(companyRegulations)
    .where(input?.manage ? undefined : eq(companyRegulations.status, 'published'))
    .orderBy(
      desc(companyRegulations.pinned),
      asc(companyRegulations.sortOrder),
      asc(companyRegulations.code),
      desc(companyRegulations.updatedAt)
    )
    .limit(200);

  const cat = input?.category?.trim();
  const q = input?.query?.trim().toLowerCase();

  return rows.filter((r) => {
    if (cat && cat !== 'all' && r.category !== cat) return false;
    if (!q) return true;
    const haystack = [
      r.code,
      r.title,
      r.summary,
      r.ownerDepartment,
      r.body,
      ...(r.relatedForms ?? []),
    ]
      .join(' ')
      .toLowerCase();
    return q.split(/\s+/).every((token) => haystack.includes(token));
  });
}

export async function getRegulationById(input: { id: string; manage?: boolean }) {
  await ensureRegulationsReady();
  if (!/^[0-9a-f-]{36}$/i.test(input.id)) return null;
  const db = getDb();
  const [row] = await db
    .select()
    .from(companyRegulations)
    .where(eq(companyRegulations.id, input.id))
    .limit(1);
  if (!row) return null;
  if (!input.manage && row.status !== 'published') return null;
  return row;
}

export async function createRegulation(actor: RegulationActor, input: RegulationInput) {
  await ensureRegulationsReady();
  if (!(await canManageRegulations(actor)) || !actor) {
    return { ok: false as const, error: '沒有管理公司規章的權限' };
  }
  const titleR = trySanitizeRegulationText(input.title, 200);
  if (!titleR.ok) return { ok: false as const, error: titleR.error };
  const codeR = trySanitizeRegulationText(input.code || 'TD-REG-NEW', 50);
  if (!codeR.ok) return { ok: false as const, error: codeR.error };
  const bodyR = trySanitizeRegulationText(input.body, 200000);
  if (!bodyR.ok) return { ok: false as const, error: bodyR.error };
  const title = titleR.value;
  const code = codeR.value;
  const body = bodyR.value;
  if (!title || !body) {
    return { ok: false as const, error: '請填寫規章名稱與完整條文內容' };
  }

  const status: RegulationStatus =
    input.status === 'draft' || input.status === 'archived' ? input.status : 'published';
  const relatedForms = (input.relatedForms ?? [])
    .map((s) => {
      const r = trySanitizeRegulationText(s, 80);
      return r.ok ? r.value : '';
    })
    .filter(Boolean);

  const catR = trySanitizeRegulationText(input.category || 'hr_attendance', 60);
  if (!catR.ok) return { ok: false as const, error: catR.error };
  const verR = trySanitizeRegulationText(input.versionLabel || '1.0', 30);
  if (!verR.ok) return { ok: false as const, error: verR.error };
  const effR = trySanitizeRegulationText(input.effectiveDate || '', 40);
  if (!effR.ok) return { ok: false as const, error: effR.error };
  const ownerR = trySanitizeRegulationText(input.ownerDepartment || '管理部', 80);
  if (!ownerR.ok) return { ok: false as const, error: ownerR.error };
  const apprR = trySanitizeRegulationText(input.approverTitle || '董事長', 60);
  if (!apprR.ok) return { ok: false as const, error: apprR.error };
  const sumR = trySanitizeRegulationText(input.summary || body.slice(0, 180), 600);
  if (!sumR.ok) return { ok: false as const, error: sumR.error };

  const db = getDb();
  const [inserted] = await db
    .insert(companyRegulations)
    .values({
      code,
      title,
      category: catR.value,
      versionLabel: verR.value,
      effectiveDate: effR.value,
      ownerDepartment: ownerR.value,
      approverTitle: apprR.value,
      summary: sumR.value,
      body,
      relatedForms,
      driveFileId: input.driveFileId
        ? (trySanitizeRegulationText(input.driveFileId, 120).ok
            ? (trySanitizeRegulationText(input.driveFileId, 120) as { ok: true; value: string }).value
            : null)
        : null,
      driveUrl: input.driveUrl
        ? (trySanitizeRegulationText(input.driveUrl, 500).ok
            ? (trySanitizeRegulationText(input.driveUrl, 500) as { ok: true; value: string }).value
            : null)
        : null,
      driveFileName: input.driveFileName
        ? (trySanitizeRegulationText(input.driveFileName, 200).ok
            ? (trySanitizeRegulationText(input.driveFileName, 200) as { ok: true; value: string }).value
            : null)
        : null,
      status,
      pinned: Boolean(input.pinned),
      sortOrder: Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 50,
      revisionNumber: 1,
      createdByEmployeeId: actor.id,
      updatedByEmployeeId: actor.id,
      publishedAt: status === 'published' ? new Date() : null,
    })
    .returning();

  await db.insert(companyRegulationVersions).values({
    regulationId: inserted.id,
    revisionNumber: inserted.revisionNumber,
    versionLabel: inserted.versionLabel,
    effectiveDate: inserted.effectiveDate ?? '',
    status: inserted.status,
    title: inserted.title,
    summary: inserted.summary ?? '',
    body: inserted.body,
    snapshot: {
      code: inserted.code,
      title: inserted.title,
      status: inserted.status,
      versionLabel: inserted.versionLabel,
      effectiveDate: inserted.effectiveDate,
      summary: inserted.summary,
      category: inserted.category,
      ownerDepartment: inserted.ownerDepartment,
      approverTitle: inserted.approverTitle,
      relatedForms: inserted.relatedForms,
      revisionNumber: inserted.revisionNumber,
    },
    createdByEmployeeId: actor.id,
  });

  await recordAudit(db, {
    actorEmployeeId: actor.id,
    action: 'company_regulation.create',
    entityType: 'company_regulation',
    entityId: inserted.id,
    details: { code: inserted.code, title: inserted.title, status: inserted.status },
  });

  notifyAiKnowledgeUpdated('regulations', `create:${inserted.code}`);
  return { ok: true as const, regulation: inserted };
}

export type RegulationVersionItem = {
  id: string;
  revisionNumber: number;
  versionLabel: string;
  effectiveDate: string;
  status: string;
  title: string;
  summary: string;
  body: string;
  snapshot: Record<string, unknown>;
  createdAt: Date;
  authorName: string | null;
};

export async function listRegulationVersions(regulationId: string): Promise<RegulationVersionItem[]> {
  await ensureRegulationsReady();
  if (!/^[0-9a-f-]{36}$/i.test(regulationId)) return [];
  const db = getDb();
  const rows = await db
    .select({
      id: companyRegulationVersions.id,
      revisionNumber: companyRegulationVersions.revisionNumber,
      versionLabel: companyRegulationVersions.versionLabel,
      effectiveDate: companyRegulationVersions.effectiveDate,
      status: companyRegulationVersions.status,
      title: companyRegulationVersions.title,
      summary: companyRegulationVersions.summary,
      body: companyRegulationVersions.body,
      snapshot: companyRegulationVersions.snapshot,
      createdAt: companyRegulationVersions.createdAt,
      authorName: employees.name,
    })
    .from(companyRegulationVersions)
    .leftJoin(employees, eq(employees.id, companyRegulationVersions.createdByEmployeeId))
    .where(eq(companyRegulationVersions.regulationId, regulationId))
    .orderBy(desc(companyRegulationVersions.revisionNumber), desc(companyRegulationVersions.createdAt))
    .limit(100);
  return rows;
}

export async function updateRegulation(
  actor: RegulationActor,
  id: string,
  input: RegulationInput
) {
  await ensureRegulationsReady();
  if (!(await canManageRegulations(actor)) || !actor) {
    return { ok: false as const, error: '沒有管理公司規章的權限' };
  }
  const existing = await getRegulationById({ id, manage: true });
  if (!existing) {
    return { ok: false as const, error: '找不到該筆規章' };
  }
  // ISS-056 複查：樂觀鎖
  if (
    input.expectedRevisionNumber != null &&
    Number.isFinite(input.expectedRevisionNumber) &&
    existing.revisionNumber !== Number(input.expectedRevisionNumber)
  ) {
    return {
      ok: false as const,
      error: `規章已被其他人更新（目前版次序 ${existing.revisionNumber}），請重新整理後再儲存`,
    };
  }

  const titleR = trySanitizeRegulationText(input.title, 200);
  if (!titleR.ok) return { ok: false as const, error: titleR.error };
  const codeR = trySanitizeRegulationText(input.code || existing.code, 50);
  if (!codeR.ok) return { ok: false as const, error: codeR.error };
  const bodyR = trySanitizeRegulationText(input.body, 200000);
  if (!bodyR.ok) return { ok: false as const, error: bodyR.error };
  const title = titleR.value;
  const code = codeR.value;
  const body = bodyR.value;
  if (!title || !body) {
    return { ok: false as const, error: '請填寫規章名稱與完整條文內容' };
  }

  const status: RegulationStatus =
    input.status === 'draft' || input.status === 'archived' || input.status === 'published'
      ? input.status
      : (existing.status as RegulationStatus);
  const relatedForms = (input.relatedForms ?? existing.relatedForms ?? [])
    .map((s) => {
      const r = trySanitizeRegulationText(s, 80);
      return r.ok ? r.value : '';
    })
    .filter(Boolean);

  const catR = trySanitizeRegulationText(input.category || existing.category, 60);
  if (!catR.ok) return { ok: false as const, error: catR.error };
  const verR = trySanitizeRegulationText(input.versionLabel || existing.versionLabel, 30);
  if (!verR.ok) return { ok: false as const, error: verR.error };
  const effR = trySanitizeRegulationText(input.effectiveDate ?? existing.effectiveDate, 40);
  if (!effR.ok) return { ok: false as const, error: effR.error };
  const ownerR = trySanitizeRegulationText(input.ownerDepartment || existing.ownerDepartment, 80);
  if (!ownerR.ok) return { ok: false as const, error: ownerR.error };
  const apprR = trySanitizeRegulationText(input.approverTitle || existing.approverTitle, 60);
  if (!apprR.ok) return { ok: false as const, error: apprR.error };
  const sumR = trySanitizeRegulationText(input.summary ?? existing.summary, 600);
  if (!sumR.ok) return { ok: false as const, error: sumR.error };

  const db = getDb();
  const [updated] = await db
    .update(companyRegulations)
    .set({
      code,
      title,
      category: catR.value,
      versionLabel: verR.value,
      effectiveDate: effR.value,
      ownerDepartment: ownerR.value,
      approverTitle: apprR.value,
      summary: sumR.value,
      body,
      relatedForms,
      driveFileId:
        input.driveFileId !== undefined
          ? input.driveFileId
            ? trySanitizeRegulationText(input.driveFileId, 120).ok
              ? (trySanitizeRegulationText(input.driveFileId, 120) as { ok: true; value: string }).value
              : null
            : null
          : existing.driveFileId,
      driveUrl:
        input.driveUrl !== undefined
          ? input.driveUrl
            ? trySanitizeRegulationText(input.driveUrl, 500).ok
              ? (trySanitizeRegulationText(input.driveUrl, 500) as { ok: true; value: string }).value
              : null
            : null
          : existing.driveUrl,
      driveFileName:
        input.driveFileName !== undefined
          ? input.driveFileName
            ? trySanitizeRegulationText(input.driveFileName, 200).ok
              ? (trySanitizeRegulationText(input.driveFileName, 200) as { ok: true; value: string }).value
              : null
            : null
          : existing.driveFileName,
      status,
      pinned: input.pinned !== undefined ? Boolean(input.pinned) : existing.pinned,
      sortOrder:
        input.sortOrder !== undefined && Number.isFinite(input.sortOrder)
          ? Number(input.sortOrder)
          : existing.sortOrder,
      revisionNumber: existing.revisionNumber + 1,
      updatedByEmployeeId: actor.id,
      publishedAt:
        status === 'published' && !existing.publishedAt ? new Date() : existing.publishedAt,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(companyRegulations.id, id),
        eq(companyRegulations.revisionNumber, existing.revisionNumber)
      )
    )
    .returning();

  if (!updated) {
    return {
      ok: false as const,
      error: '規章已被其他人同時更新，請重新整理後再儲存',
    };
  }

  const beforeSnapshot = {
    code: existing.code,
    title: existing.title,
    status: existing.status,
    versionLabel: existing.versionLabel,
    effectiveDate: existing.effectiveDate,
    body: existing.body,
    summary: existing.summary,
    category: existing.category,
    ownerDepartment: existing.ownerDepartment,
    approverTitle: existing.approverTitle,
    relatedForms: existing.relatedForms,
    revisionNumber: existing.revisionNumber,
  };

  const afterSnapshot = {
    code: updated.code,
    title: updated.title,
    status: updated.status,
    versionLabel: updated.versionLabel,
    effectiveDate: updated.effectiveDate,
    summary: updated.summary,
    category: updated.category,
    ownerDepartment: updated.ownerDepartment,
    approverTitle: updated.approverTitle,
    relatedForms: updated.relatedForms,
    revisionNumber: updated.revisionNumber,
  };

  // ISS-059: 確保進版前快照與進版後新版本皆存在於獨立 versions 表，並於稽核 details 保留完整 before／after
  const [hasPrevRev] = await db
    .select({ id: companyRegulationVersions.id })
    .from(companyRegulationVersions)
    .where(
      and(
        eq(companyRegulationVersions.regulationId, id),
        eq(companyRegulationVersions.revisionNumber, existing.revisionNumber)
      )
    )
    .limit(1);

  if (!hasPrevRev) {
    await db.insert(companyRegulationVersions).values({
      regulationId: id,
      revisionNumber: existing.revisionNumber,
      versionLabel: existing.versionLabel,
      effectiveDate: existing.effectiveDate ?? '',
      status: existing.status,
      title: existing.title,
      summary: existing.summary ?? '',
      body: existing.body,
      snapshot: beforeSnapshot,
      createdByEmployeeId: existing.updatedByEmployeeId ?? existing.createdByEmployeeId ?? actor.id,
    });
  }

  await db.insert(companyRegulationVersions).values({
    regulationId: id,
    revisionNumber: updated.revisionNumber,
    versionLabel: updated.versionLabel,
    effectiveDate: updated.effectiveDate ?? '',
    status: updated.status,
    title: updated.title,
    summary: updated.summary ?? '',
    body: updated.body,
    snapshot: afterSnapshot,
    createdByEmployeeId: actor.id,
  });

  await recordAudit(db, {
    actorEmployeeId: actor.id,
    action: 'company_regulation.update',
    entityType: 'company_regulation',
    entityId: id,
    details: {
      before: beforeSnapshot,
      after: {
        code: updated.code,
        title: updated.title,
        status: updated.status,
        versionLabel: updated.versionLabel,
        effectiveDate: updated.effectiveDate,
        body: updated.body,
        summary: updated.summary,
        revisionNumber: updated.revisionNumber,
      },
    },
  });

  notifyAiKnowledgeUpdated('regulations', `update:${updated.code}`);
  return { ok: true as const, regulation: updated };
}

export async function deleteRegulation(actor: RegulationActor, id: string) {
  await ensureRegulationsReady();
  if (!(await canManageRegulations(actor)) || !actor) {
    return { ok: false as const, error: '沒有管理公司規章的權限' };
  }
  const existing = await getRegulationById({ id, manage: true });
  if (!existing) return { ok: false as const, error: '找不到該筆規章' };

  const db = getDb();
  const [{ attachmentCount }] = await db
    .select({ attachmentCount: count() })
    .from(companyRegulationAttachments)
    .where(eq(companyRegulationAttachments.regulationId, id));
  const [aiCited] = await db
    .select({ id: aiMessages.id })
    .from(aiMessages)
    .where(
      or(
        ilike(aiMessages.contentText, `%${id}%`),
        ilike(aiMessages.contentText, `%${existing.code}%`)
      )
    )
    .limit(1);

  // ISS-050: 已發布／曾發布／已夾帶附件／已被 AI 對話引用／已有多次進版紀錄之規章一律改為封存，禁止硬刪滅失歷史
  if (
    existing.status === 'published' ||
    existing.publishedAt ||
    existing.revisionNumber > 1 ||
    attachmentCount > 0 ||
    Boolean(aiCited)
  ) {
    await db
      .update(companyRegulations)
      .set({
        status: 'archived',
        updatedByEmployeeId: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(companyRegulations.id, id));
    await recordAudit(db, {
      actorEmployeeId: actor.id,
      action: 'company_regulation.archive',
      entityType: 'company_regulation',
      entityId: id,
      details: {
        code: existing.code,
        title: existing.title,
        fromStatus: existing.status,
        reason:
          existing.status === 'published' || existing.publishedAt
            ? 'published_history'
            : attachmentCount > 0
              ? 'has_attachments'
              : aiCited
                ? 'ai_cited'
                : 'multi_revision',
      },
    });
    notifyAiKnowledgeUpdated('regulations', `archive:${existing.code}`);
    return { ok: true as const, archived: true as const };
  }

  await db.delete(companyRegulations).where(eq(companyRegulations.id, id));

  await recordAudit(db, {
    actorEmployeeId: actor.id,
    action: 'company_regulation.delete',
    entityType: 'company_regulation',
    entityId: id,
    details: { code: existing.code, title: existing.title },
  });

  notifyAiKnowledgeUpdated('regulations', `delete:${existing.code}`);
  return { ok: true as const, archived: false as const };
}

export async function syncDefaultRegulationsActionHelper(actor: RegulationActor) {
  await ensureRegulationsReady();
  if (!(await canManageRegulations(actor)) || !actor) {
    return { ok: false as const, error: '沒有管理公司規章的權限' };
  }
  const inserted = await seedDefaultRegulationsInternal();
  notifyAiKnowledgeUpdated('regulations', 'manual_sync_google_drive');
  return { ok: true as const, inserted, totalDefaults: DEFAULT_COMPANY_REGULATIONS.length };
}

/**
 * Paragraph-level semantic/keyword retrieval for the AI assistant.
 * Extracts only the matching clauses/paragraphs so the AI gets exact policy numbers
 * and rules without bloating the context window.
 */
export async function searchRegulationsForAi(input: {
  query?: string;
  category?: string;
  limit?: number;
}) {
  await ensureRegulationsReady();
  const rows = await listRegulations({
    category: input.category,
    manage: false,
  });

  const rawQuery = (input.query ?? '').trim();
  const limit = Math.min(Math.max(input.limit ?? 5, 1), 10);

  if (!rawQuery) {
    return rows.slice(0, limit).map((r) => ({
      id: r.id,
      title: r.title,
      category: r.category,
      categoryLabel: getRegulationCategoryMeta(r.category).label,
      versionLabel: r.versionLabel,
      effectiveDate: r.effectiveDate,
      summary: r.summary,
      relatedForms: r.relatedForms,
      matchedExcerpts: [r.body.slice(0, 600)],
      href: `/regulations/${r.id}`,
      driveUrl: r.driveUrl,
    }));
  }

  // Split query into keywords + 2-char CJK bigrams for fuzzy Chinese matching
  const tokens = new Set<string>();
  for (const part of rawQuery
    .toLowerCase()
    .split(/[\s,，、。？?！!／/（）()]+/)
    .filter(Boolean)) {
    tokens.add(part);
    if (part.length >= 2 && /[\u4e00-\u9fff]/.test(part)) {
      for (let i = 0; i <= part.length - 2; i++) {
        tokens.add(part.slice(i, i + 2));
      }
    }
  }

  const scored = rows.map((r) => {
    const titleLower = r.title.toLowerCase();
    const summaryLower = r.summary.toLowerCase();
    const bodyLower = r.body.toLowerCase();
    const formsLower = (r.relatedForms ?? []).join(' ').toLowerCase();

    let score = 0;
    for (const tk of tokens) {
      const weight = tk.length >= 3 ? 3 : 1;
      if (titleLower.includes(tk)) score += 8 * weight;
      if (formsLower.includes(tk)) score += 6 * weight;
      if (summaryLower.includes(tk)) score += 4 * weight;
      if (bodyLower.includes(tk)) score += 2 * weight;
    }

    // Extract top matching paragraphs from body
    const paragraphs = r.body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    const paraScored = paragraphs
      .map((p) => {
        const pLower = p.toLowerCase();
        let pScore = 0;
        for (const tk of tokens) {
          if (pLower.includes(tk)) pScore += tk.length >= 3 ? 3 : 1;
        }
        return { p, pScore };
      })
      .sort((a, b) => b.pScore - a.pScore);

    const bestParas = paraScored
      .filter((x) => x.pScore > 0)
      .slice(0, 3)
      .map((x) => x.p);

    return {
      row: r,
      score,
      excerpts: bestParas.length > 0 ? bestParas : [r.body.slice(0, 600)],
    };
  });

  const filtered = scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  const finalItems = filtered.length > 0 ? filtered : scored.slice(0, Math.min(3, limit));

  return finalItems.map(({ row: r, excerpts }) => ({
    id: r.id,
    title: r.title,
    category: r.category,
    categoryLabel: getRegulationCategoryMeta(r.category).label,
    versionLabel: r.versionLabel,
    effectiveDate: r.effectiveDate,
    ownerDepartment: r.ownerDepartment,
    summary: r.summary,
    relatedForms: r.relatedForms,
    matchedExcerpts: excerpts,
    href: `/regulations/${r.id}`,
    driveUrl: r.driveUrl,
  }));
}
