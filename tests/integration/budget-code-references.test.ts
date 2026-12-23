import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const FINANCE_ID = '20000000-0000-0000-0000-000000000003';
vi.mock('@/lib/auth/current-employee', () => ({
  getCurrentEmployee: async () => ({ id: FINANCE_ID, role: 'admin', permissions: ['finance.budget'] }),
}));
vi.mock('@/lib/supabase/server', () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const loadSql = async () => (await import('@/lib/db')).getSql();

describe('預算編號引用檢查與供應商地址', () => {
  const tag = `BREF-${Date.now()}`;
  let sql: Awaited<ReturnType<typeof loadSql>>;
  let deptId: string;
  let caseId: string;
  const newCode = async (suffix: string) =>
    (
      await sql`insert into budget_codes (code, department_id, category, fiscal_year, annual_budget_amount)
        values (${`${tag}-${suffix}`}, ${deptId}, '雜項購置', '116', 1000) returning id`
    )[0].id as string;
  const exists = async (id: string) => (await sql`select 1 from budget_codes where id = ${id}`).length === 1;

  beforeAll(async () => {
    sql = await loadSql();
    deptId = (await sql`select id from departments where code = 'T-FIN'`)[0].id;
    caseId = (
      await sql`insert into procurement_cases (case_number, created_by_employee_id, case_type) values (${tag}, ${FINANCE_ID}, 'department_expense') returning id`
    )[0].id;
  });

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    await sql`delete from department_expenses where procurement_case_id = ${caseId}`;
    await sql`delete from procurement_cases where id = ${caseId}`;
    await sql`delete from budget_codes where code like ${`${tag}%`}`;
    await sql`delete from suppliers where name like ${`${tag}%`}`;
  });

  it('外鍵引用清單涵蓋資料庫中所有指向 budget_codes 的資料表', async () => {
    const { countBudgetCodeReferences } = await import('@/lib/budget-codes/queries');
    const { getDb } = await import('@/lib/db');
    const tables = await sql<{ name: string }[]>`
      select conrelid::regclass::text as name from pg_constraint where contype = 'f' and confrelid = 'budget_codes'::regclass`;
    const db = getDb();
    const execute = vi.spyOn(Object.getPrototypeOf(Object.getPrototypeOf(db)), 'execute');
    await countBudgetCodeReferences();
    const { PgDialect } = await import('drizzle-orm/pg-core');
    const text = new PgDialect().sqlToQuery(execute.mock.calls[0][0] as never).sql;
    for (const t of tables) expect(text).toContain(`from "${t.name}"`);
  });

  it('費用申請用過的預算編號顯示引用次數，且不能刪除', async () => {
    const used = await newCode('USED');
    const unused = await newCode('UNUSED');
    await sql`insert into department_expenses
      (procurement_case_id, applicant_employee_id, department_id, budget_code_id, budget_owner_employee_id, payee_type, expected_payment_date, payment_method, remittance_info, total_amount)
      values (${caseId}, ${FINANCE_ID}, ${deptId}, ${used}, ${FINANCE_ID}, 'applicant', '2026-12-31', 'cash', '無', 100)`;

    const { getBudgetCodeList } = await import('@/lib/budget-codes/queries');
    const list = await getBudgetCodeList({ includeUsage: true });
    expect(list.find((b) => b.id === used)?.usageCount).toBe(1);
    expect(list.find((b) => b.id === unused)?.usageCount).toBe(0);

    const { deleteBudgetCode } = await import('@/lib/budget-codes/actions');
    const refused = await deleteBudgetCode(used);
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.error).toContain('引用，無法刪除');
    expect(await exists(used)).toBe(true);
    expect(await deleteBudgetCode(unused)).toEqual({ ok: true });
  });

  it('引用檢查查詢失敗時不刪除', async () => {
    const id = await newCode('FAIL');
    const dbModule = await import('@/lib/db');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(dbModule, 'getDb').mockImplementation(() => {
      throw new Error('boom');
    });
    const { deleteBudgetCode } = await import('@/lib/budget-codes/actions');
    const refused = await deleteBudgetCode(id);
    expect(!refused.ok && refused.error).toContain('沒有刪除');
    expect(await exists(id)).toBe(true);
  });

  it('供應商地址在新增與編輯時都會存入', async () => {
    const { upsertSupplier } = await import('@/lib/suppliers/service');
    const addressOf = async (id: string) => (await sql`select registered_address from suppliers where id = ${id}`)[0].registered_address;
    const created = await upsertSupplier({ name: `${tag} 供應商`, address: '台北市測試路 1 號' });
    if (!created.ok) throw new Error(created.error);
    expect(await addressOf(created.supplierId)).toBe('台北市測試路 1 號');
    const updated = await upsertSupplier({ id: created.supplierId, name: `${tag} 供應商`, address: '新北市測試路 2 號', expectedVersion: created.version });
    expect(updated.ok).toBe(true);
    expect(await addressOf(created.supplierId)).toBe('新北市測試路 2 號');
  });
});
