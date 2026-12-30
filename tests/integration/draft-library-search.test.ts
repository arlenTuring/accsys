import { beforeAll, describe, expect, it, vi } from 'vitest';
import { PURCHASE_REQUEST_FORM } from '@/lib/custom-forms/migrated/procurement';
import type { FormSchema } from '@/lib/custom-forms/schema';

vi.mock('@/lib/auth/current-employee', () => ({ getCurrentEmployee: async () => null }));
vi.mock('@/lib/supabase/server', () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

describe('draft library keyword search', () => {
  const tag = `dl${Date.now()}`;
  let owner: string;
  let other: string;

  beforeAll(async () => {
    const sql = (await import('@/lib/db')).getSql();
    const { publishDefinition } = await import('@/lib/custom-forms/publish');
    const { runInTransaction } = await import('@/lib/workflow/tx');
    const [dept] = await sql`select id from departments where active limit 1`;
    const add = async (n: string) =>
      (await sql`insert into employees (employee_code, name, department_id, role) values (${`${tag}-${n}`}, '草稿人', ${dept.id}, 'admin') returning id`)[0].id as string;
    owner = await add('a');
    other = await add('b');
    const schema = structuredClone(PURCHASE_REQUEST_FORM.schema) as unknown as FormSchema;
    schema.sections[0].fields.push({ id: 'supplierId', type: 'supplier', label: '供應商', width: 2 } as never);
    const published = await runInTransaction('test.publish', async (tx) => ({
      ok: true as const,
      ...(await publishDefinition(tx, { ...PURCHASE_REQUEST_FORM, key: tag, legacyFormType: null, schema, actorId: owner } as never)),
    }));
    expect(published).toMatchObject({ ok: true });
    const draft = async (who: string, title: string, supplier: string) =>
      sql`insert into form_drafts (owner_employee_id, form_key, form_label, title, data) values (${who}, ${tag}, '採購單', ${title}, ${JSON.stringify({ supplierId: supplier })}::text::jsonb)`;
    await draft(owner, '甲', '台灣大哥大');
    await draft(owner, '乙', '遠傳電信');
    await draft(other, '別人的', '台灣大哥大');
  });

  it('finds the owner’s drafts by vendor, exactly or nearly', async () => {
    const { listDraftLibrary } = await import('@/lib/ai-chat/drafts');
    const run = async (query: string) => {
      const r = await listDraftLibrary({ ownerEmployeeId: owner, status: 'draft', query });
      return { titles: r.items.map((d) => d.title), total: r.total, onlySimilar: r.onlySimilar };
    };
    expect(await run('臺灣大')).toEqual({ titles: ['甲'], total: 1, onlySimilar: false });
    expect(await run('台哥大')).toEqual({ titles: ['甲'], total: 1, onlySimilar: true });
    expect((await run('採購單')).total).toBe(2);
    expect((await run('中華電信股份')).total).toBe(0);
  });
});
