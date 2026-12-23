import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const loadSql = async () => (await import('@/lib/db')).getSql();

describe('範例資料清理', () => {
  const tag = String(Date.now()).slice(-6);
  let sql: Awaited<ReturnType<typeof loadSql>>;
  let ownerId: string;

  beforeAll(async () => {
    sql = await loadSql();
    const [dept] = await sql`insert into departments (code, name) values (${`PG${tag}`}, '清理測試部') returning id`;
    ownerId = (
      await sql`insert into employees (employee_code, name, department_id) values (${`PG-${tag}`}, '清理測試員工', ${dept.id}) returning id`
    )[0].id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await sql`delete from form_drafts where owner_employee_id = ${ownerId}`;
  });

  it('每次服務啟動都會執行，不可刪除同仁填寫中的預算申請單草稿', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await sql`insert into form_drafts (form_key, form_label, owner_employee_id) values ('budget-request', '預算申請單', ${ownerId})`;
    const { ensureVirtualAndDemoDataPurged } = await import('@/lib/db/purge-virtual-demo');
    await ensureVirtualAndDemoDataPurged();
    expect(await sql`select id from form_drafts where owner_employee_id = ${ownerId}`).toHaveLength(1);
  });
});
