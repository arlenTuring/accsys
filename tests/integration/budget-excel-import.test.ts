import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BudgetSubItem } from '@/lib/budget-codes/parse-budget-workbook';

const currentEmployee: { value: unknown } = { value: null };
vi.mock('@/lib/auth/current-employee', () => ({ getCurrentEmployee: async () => currentEmployee.value }));
vi.mock('@/lib/supabase/server', () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const loadSql = async () => (await import('@/lib/db')).getSql();
const MONTHS = Array.from({ length: 12 }, (_, i) => `116-${String(i + 1).padStart(2, '0')}(F)`);
const SUB_ITEM_COUNT = 40;

/** 公司正式 V1 雙軌預算表：一個科目，下半部有 40 筆子細項（原本約 12 筆就會被截斷）。 */
async function dualTableFile(deptCode: string): Promise<File> {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('部門預算');
  const same = (n: number) => Array<number>(12).fill(n);
  ws.addRows([
    ['台灣智慧駕駛股份有限公司'],
    ['2027年度部門預算'],
    [],
    ['部門代碼：', deptCode],
    ['部門名稱：', '匯入測試部'],
    ['部門負責人：', ''],
    [],
    ['預算項目', '預算項目', '預算編製現金流', ...Array(13).fill(null), '部門費用預算編製'],
    ['預算編號(*)：', '項目彙總', ...MONTHS, '116年度(F)', null, ...MONTHS, '116年度(F)'],
    [`116${deptCode}SE04`, '運費', ...same(4200), 50400, null, ...same(4000), 48000],
    ['合計', '合計', ...same(4200), 50400, null, ...same(4000), 48000],
    [],
    [null, '運費明細(If Any)', ...MONTHS, '116年度(F)'],
    ...Array.from({ length: SUB_ITEM_COUNT }, (_, i) => ['*部門主管填寫', `第 ${i + 1} 條物流路線`, ...same(105), 1260]),
    [null, '運費合計', ...same(4200), 50400],
  ]);
  const bytes = await wb.xlsx.writeBuffer();
  return new File([new Uint8Array(bytes)], '部門預算表.xlsx');
}

async function form(deptCode: string): Promise<FormData> {
  const fd = new FormData();
  fd.set('file', await dualTableFile(deptCode));
  return fd;
}

describe('雙軌預算 Excel 匯入', () => {
  const tag = String(Date.now()).slice(-6);
  const deptCode = `BX${tag}`;
  const formNumber = `BA-116-${deptCode}`;
  let sql: Awaited<ReturnType<typeof loadSql>>;
  let deptId: string;
  let financeId: string;
  let actor: { id: string; role: string; departmentId: string };

  beforeAll(async () => {
    sql = await loadSql();
    deptId = (await sql`insert into departments (code, name) values (${deptCode}, '匯入測試部') returning id`)[0].id;
    financeId = (
      await sql`insert into employees (employee_code, name, department_id, role) values (${`BX-FIN-${tag}`}, '匯入測試財會', ${deptId}, 'finance') returning id`
    )[0].id;
    await sql`update departments set manager_employee_id = ${financeId} where id = ${deptId}`;
    actor = { id: financeId, role: 'finance', departmentId: deptId };
    currentEmployee.value = actor;
    const { ensureBudgetFormsPublished } = await import('@/lib/custom-forms/queries');
    await ensureBudgetFormsPublished(financeId);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    currentEmployee.value = null;
    await sql`delete from form_submissions where form_number = ${formNumber}`;
    await sql`delete from procurement_cases where case_number = ${formNumber}`;
    await sql`delete from budget_codes where department_id = ${deptId}`;
  });

  it('資料庫寫入失敗時回報該分頁，不顯示為已同步；修復後重新匯入成功', async () => {
    const appClient = await import('@/lib/db/app-client');
    const { importBudgetCodesFromExcel } = await import('@/lib/budget-codes/actions');
    const real = appClient.createAppDb;
    const spy = vi.spyOn(appClient, 'createAppDb').mockImplementation(() => {
      const db = real();
      return {
        ...db,
        from: (table: string) => {
          const query = db.from(table);
          if (table === 'form_submissions') {
            query.insert = () => ({ then: (done: (v: unknown) => void) => done({ data: null, error: { message: 'boom' } }) }) as never;
          }
          return query;
        },
      };
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = await importBudgetCodesFromExcel(await form(deptCode));
    spy.mockRestore();
    logged.mockRestore();

    expect(failed).toMatchObject({ ok: true, summary: { successCount: 1, sheetErrors: [{ sheetName: '部門預算' }] } });
    expect(failed.ok && failed.summary.sheetSummaries).toBeUndefined();
    expect(await sql`select id from form_submissions where form_number = ${formNumber}`).toHaveLength(0);

    const retried = await importBudgetCodesFromExcel(await form(deptCode));
    expect(retried).toMatchObject({ ok: true, summary: { successCount: 1, sheetSummaries: [{ subItemsCount: SUB_ITEM_COUNT }] } });
    expect(retried.ok && retried.summary.sheetErrors).toBeUndefined();
  });

  it('線上簽核核准的預算沒有匯入單號，金額不同時仍須確認覆蓋', async () => {
    const { importBudgetCodesFromExcel } = await import('@/lib/budget-codes/actions');
    await sql`delete from form_submissions where form_number = ${formNumber}`;
    await sql`update budget_codes set annual_budget_amount = 99 where department_id = ${deptId}`;
    expect(await importBudgetCodesFromExcel(await form(deptCode))).toMatchObject({ ok: false, overwrites: [`預算編號 116${deptCode}SE04`] });
    await sql`update budget_codes set annual_budget_amount = 50400 where department_id = ${deptId}`;
    expect(await importBudgetCodesFromExcel(await form(deptCode))).toMatchObject({ ok: true });
  });

  it('40 筆子細項完整存入；重複匯入須確認覆蓋，且只更新同一張單', async () => {
    const { importBudgetCodesFromExcel } = await import('@/lib/budget-codes/actions');
    await sql`update budget_codes set annual_budget_amount = 1 where department_id = ${deptId}`;
    expect(await importBudgetCodesFromExcel(await form(deptCode))).toMatchObject({
      ok: false,
      overwrites: [`預算表 ${formNumber}`, `預算編號 116${deptCode}SE04`],
    });
    const [code] = await sql`select annual_budget_amount from budget_codes where department_id = ${deptId}`;
    expect(Number(code.annual_budget_amount)).toBe(1);

    const confirmed = await form(deptCode);
    confirmed.set('overwrite', 'true');
    expect(await importBudgetCodesFromExcel(confirmed)).toMatchObject({ ok: true });
    const rows = await sql`select data, status, total_amount from form_submissions where form_number = ${formNumber}`;
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].total_amount)).toBe(50400);
    const row = rows[0].data.items.rows.find((r: { itemCode: string }) => r.itemCode === 'SE04');
    expect(row).toMatchObject({ annualBudgetAmount: 50400, annualExpenseAmount: 48000, expenseM1: 4000 });
    expect(JSON.parse(row.subItemsJson)).toHaveLength(SUB_ITEM_COUNT);
  });

  it('已發佈的舊版表單會自動補上子細項欄位，線上送出後 40 筆仍可讀回', async () => {
    const { ensureBudgetFormsPublished } = await import('@/lib/custom-forms/queries');
    const { BUDGET_REQUEST_FORM } = await import('@/lib/custom-forms/migrated/budget');
    const { parseDefinition } = await import('@/lib/custom-forms/definition');
    const { validateSubmission } = await import('@/lib/custom-forms/validate');
    const { parseBudgetExcelForEditor } = await import('@/lib/budget-codes/actions');

    const published = async () =>
      (
        await sql`select v.id, v.schema, v.flow from form_definitions d join form_definition_versions v on v.id = d.published_version_id where d.key = 'budget-request'`
      )[0];
    // 還原成加入子細項之前發佈的樣子
    const before = await published();
    const old = JSON.parse(JSON.stringify(BUDGET_REQUEST_FORM.schema));
    for (const s of old.sections)
      for (const f of s.fields)
        if (f.type === 'table') f.columns = f.columns.filter((c: { id: string }) => !c.id.endsWith('Json') && c.id !== 'annualExpenseAmount');
    const [oldVersion] = await sql`
      insert into form_definition_versions (definition_id, version, schema, flow, published_by_employee_id)
      select definition_id, (select max(version) + 1 from form_definition_versions x where x.definition_id = v.definition_id),
        ${JSON.stringify(old)}::text::jsonb, flow, ${financeId}
      from form_definition_versions v where id = ${before.id} returning id, definition_id`;
    await sql`update form_definitions set published_version_id = ${oldVersion.id} where id = ${oldVersion.definition_id}`;
    await ensureBudgetFormsPublished(financeId);
    const after = await published();
    expect(after.id).not.toBe(oldVersion.id);
    await ensureBudgetFormsPublished(financeId);
    expect((await published()).id).toBe(after.id);

    const parsed = await parseBudgetExcelForEditor(await form(deptCode));
    if (!parsed.ok) throw new Error(parsed.error);
    const source = parsed.sheets[0].activeRows[0];
    const def = parseDefinition(after.schema, after.flow);
    if (!def.ok) throw new Error(def.errors.join('；'));
    const result = validateSubmission(
      def.schema,
      {
        fiscalYear: '116',
        budgetScope: 'department',
        targetDepartmentId: deptId,
        ownerEmployeeId: financeId,
        items: {
          rows: [
            {
              code: source.code,
              category: source.category,
              description: '物流',
              annualBudgetAmount: String(source.annualBudgetAmount),
              subItems: source.subItems,
              subItemsJson: JSON.stringify(source.subItems),
            },
          ],
          total: null,
        },
      },
      '2026-12-22'
    );
    if (!result.ok) throw new Error(JSON.stringify(result));
    const saved = (result.value.data.items as { rows: { subItemsJson: string }[] }).rows[0];
    const subItems = JSON.parse(saved.subItemsJson) as BudgetSubItem[];
    expect(subItems).toHaveLength(SUB_ITEM_COUNT);
    expect(subItems[39]).toMatchObject({ name: '第 40 條物流路線', annualAmount: 1260 });
  });

  it('預算模組關閉時，線上表單的 Excel 解析也會被擋下', async () => {
    const flags = await import('@/lib/feature-flags/assert-path');
    const spy = vi
      .spyOn(flags, 'checkFeatureFlagEnabled')
      .mockResolvedValue({ ok: false, flag: 'budget_management_platform', error: '模組目前已關閉' });
    const { parseBudgetExcelForEditor } = await import('@/lib/budget-codes/actions');
    expect(await parseBudgetExcelForEditor(await form(deptCode))).toEqual({ ok: false, error: '模組目前已關閉' });
    expect(spy).toHaveBeenCalledWith('budget_management_platform');
    spy.mockRestore();
  });
});
