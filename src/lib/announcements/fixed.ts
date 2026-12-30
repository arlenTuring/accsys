import { and, eq, isNotNull } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { listAnnouncementAttachments } from '@/lib/announcements/attachments';
import {
  canManageAnnouncements,
  sanitizeAnnouncementText,
  updateAnnouncement,
  type AnnouncementActor,
} from '@/lib/announcements/service';
import { ASSET_TRANSFER_FORM, ASSET_TRANSFER_GUIDE } from '@/lib/custom-forms/migrated/asset-transfer';
import type { FormSchema } from '@/lib/custom-forms/schema';
import { getDb } from '@/lib/db';
import { companyAnnouncements, companyAnnouncementVersions } from '@/lib/db/schema';

// 固定公告：每張表單一則，常駐發布、不能撤下，表單的說明欄直接引用全文與附件。
const FIXED_ANNOUNCEMENTS = [
  { formKey: ASSET_TRANSFER_FORM.key, formName: ASSET_TRANSFER_FORM.name, ...ASSET_TRANSFER_GUIDE },
];

export type FixedAnnouncementInput = { title: string; body: string; expectedVersion: number | null };

/** 還沒儲存過的固定公告沒有 id，內容是表單原本的預設說明。 */
export async function listFixedAnnouncements() {
  const rows = await getDb().select().from(companyAnnouncements).where(isNotNull(companyAnnouncements.formKey));
  return FIXED_ANNOUNCEMENTS.map((f) => {
    const row = rows.find((r) => r.formKey === f.formKey);
    return {
      formKey: f.formKey,
      formName: f.formName,
      id: row?.id ?? null,
      version: row?.version ?? null,
      title: row?.title ?? f.title,
      body: row?.body ?? f.body,
    };
  });
}

export async function isFixedAnnouncement(id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const [row] = await getDb()
    .select({ id: companyAnnouncements.id })
    .from(companyAnnouncements)
    .where(and(eq(companyAnnouncements.id, id), isNotNull(companyAnnouncements.formKey)))
    .limit(1);
  return !!row;
}

export async function saveFixedAnnouncement(
  actor: AnnouncementActor,
  formKey: string,
  input: FixedAnnouncementInput
): Promise<{ ok: true; id: string; version: number } | { ok: false; error: string }> {
  if (!actor || !(await canManageAnnouncements(actor))) return { ok: false, error: '沒有公告管理權限' };
  if (!FIXED_ANNOUNCEMENTS.some((f) => f.formKey === formKey)) return { ok: false, error: '找不到這則固定公告' };
  const conflict = { ok: false as const, error: '這則公告剛被其他人修改，請重新整理後再編輯' };

  const [existing] = await getDb()
    .select({ id: companyAnnouncements.id, version: companyAnnouncements.version })
    .from(companyAnnouncements)
    .where(eq(companyAnnouncements.formKey, formKey))
    .limit(1);
  if (existing) {
    if (existing.version !== input.expectedVersion) return conflict;
    const r = await updateAnnouncement(actor, existing.id, {
      title: input.title,
      body: input.body,
      expectedVersion: existing.version,
    });
    if (r.ok) return { ok: true, id: existing.id, version: r.announcement.version };
    return r.error === 'version_conflict' ? conflict : { ok: false, error: r.error };
  }

  const title = sanitizeAnnouncementText(input.title, 200);
  if (!title.ok) return title;
  const body = sanitizeAnnouncementText(input.body, 50000);
  if (!body.ok) return body;
  if (!title.value || !body.value) return { ok: false, error: '標題與內文不可空白' };

  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .insert(companyAnnouncements)
      .values({
        title: title.value,
        body: body.value,
        category: '表單說明',
        status: 'published',
        publishedAt: new Date(),
        formKey,
        createdByEmployeeId: actor.id,
        updatedByEmployeeId: actor.id,
      })
      .onConflictDoNothing({ target: companyAnnouncements.formKey })
      .returning();
    if (!row) return conflict;
    await tx.insert(companyAnnouncementVersions).values({
      announcementId: row.id,
      version: row.version,
      title: row.title,
      body: row.body,
      snapshot: { status: row.status, audienceType: row.audienceType },
      createdByEmployeeId: actor.id,
    });
    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'announcement.create',
      entityType: 'company_announcement',
      entityId: row.id,
      details: { title: row.title, status: row.status, formKey },
    });
    return { ok: true as const, id: row.id, version: row.version };
  });
}

/** 以固定公告的標題、全文與附件取代表單說明欄；沒有固定公告時表單維持原樣。 */
export async function quoteFixedAnnouncement(key: string, schema: FormSchema): Promise<FormSchema> {
  const fixed = FIXED_ANNOUNCEMENTS.find((f) => f.formKey === key);
  if (!fixed) return schema;
  const [row] = await getDb()
    .select({ id: companyAnnouncements.id, title: companyAnnouncements.title, body: companyAnnouncements.body })
    .from(companyAnnouncements)
    .where(eq(companyAnnouncements.formKey, key))
    .limit(1);
  if (!row) return schema;
  const files = await listAnnouncementAttachments(row.id);
  return {
    ...schema,
    sections: schema.sections.map((s) => ({
      ...s,
      fields: s.fields.map((f) =>
        f.type === 'notice' && f.id === fixed.fieldId
          ? { ...f, label: row.title, text: row.body, announcement: { id: row.id, files } }
          : f
      ),
    })),
  };
}
