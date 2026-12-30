import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { FormSchema } from '@/lib/custom-forms/schema';
import { ASSET_TRANSFER_FORM, ASSET_TRANSFER_GUIDE } from '@/lib/custom-forms/migrated/asset-transfer';

vi.mock('@/lib/auth/current-employee', () => ({ getCurrentEmployee: async () => null }));
vi.mock('@/lib/supabase/server', () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const KEY = ASSET_TRANSFER_FORM.key;
const schema = ASSET_TRANSFER_FORM.schema as unknown as FormSchema;
const noticeOf = (s: FormSchema) => {
  const f = s.sections.flatMap((x) => x.fields).find((x) => x.id === ASSET_TRANSFER_GUIDE.fieldId);
  if (f?.type !== 'notice') throw new Error('notice field missing');
  return f;
};

describe('fixed announcement quoted by the asset transfer form', () => {
  const tag = `fa${Date.now()}`;
  let admin: { id: string; role: string };
  let staff: { id: string; role: string };

  beforeAll(async () => {
    const sql = (await import('@/lib/db')).getSql();
    const [dept] = await sql`select id from departments where active limit 1`;
    const add = async (role: string) => {
      const [r] = await sql`insert into employees (employee_code, name, department_id, role) values (${`${tag}-${role}`}, '固定公告', ${dept.id}, ${role}) returning id`;
      return { id: r.id as string, role };
    };
    admin = await add('admin');
    staff = await add('staff');
  });

  it('keeps the built-in text until saved, then quotes the full text and follows edits', async () => {
    const { listFixedAnnouncements, quoteFixedAnnouncement, saveFixedAnnouncement, isFixedAnnouncement } = await import('@/lib/announcements/fixed');
    const { withdrawAnnouncement, listVisibleAnnouncements } = await import('@/lib/announcements/service');

    expect(noticeOf(await quoteFixedAnnouncement(KEY, schema)).text).toBe(ASSET_TRANSFER_GUIDE.body);
    expect((await listFixedAnnouncements())[0]).toMatchObject({ formKey: KEY, id: null, body: ASSET_TRANSFER_GUIDE.body });

    const first = { title: '說明一', body: '內容', expectedVersion: null };
    expect((await saveFixedAnnouncement(staff, KEY, first)).ok).toBe(false);
    expect((await saveFixedAnnouncement(admin, 'no-such-form', first)).ok).toBe(false);

    // Longer than a stored notice field may be: the whole text must still come through.
    const long = '長'.repeat(5000);
    const created = await saveFixedAnnouncement(admin, KEY, { ...first, body: long });
    if (!created.ok) throw new Error(created.error);
    expect(noticeOf(await quoteFixedAnnouncement(KEY, schema))).toMatchObject({ label: '說明一', text: long, announcement: { id: created.id, files: [] } });
    expect(await quoteFixedAnnouncement('purchase-order', schema)).toBe(schema);
    expect(await isFixedAnnouncement(created.id)).toBe(true);
    const visible = await listVisibleAnnouncements({ employeeId: staff.id, departmentId: null });
    expect(visible.some((a) => a.id === created.id)).toBe(true);

    // A second first-save, or one made from an old page, must not overwrite.
    expect((await saveFixedAnnouncement(admin, KEY, first)).ok).toBe(false);
    const edited = await saveFixedAnnouncement(admin, KEY, { title: '說明二', body: '新內容', expectedVersion: created.version });
    if (!edited.ok) throw new Error(edited.error);
    expect(edited.id).toBe(created.id);
    expect(noticeOf(await quoteFixedAnnouncement(KEY, schema))).toMatchObject({ label: '說明二', text: '新內容' });

    expect((await withdrawAnnouncement(admin, created.id, edited.version)).ok).toBe(false);
  });
});
