import { sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import {
  assetTransfers,
  departmentExpenses,
  expenseRequests,
  formSubmissions,
  minorExpenses,
  projectExpenses,
  purchaseOrderItems,
  purchaseRequestItems,
  revenueExpenses,
  travelExpenses,
} from '@/lib/db/schema';
import { createAppDb } from '@/lib/db/app-client';
import { isFinanceOrAdmin } from '@/lib/authz/forms';
import { getCurrentEmployee } from '@/lib/auth/current-employee';

export type BudgetCodeListItem = {
  id: string;
  code: string;
  departmentCode: string | null;
  departmentName: string | null;
  projectCode: string | null;
  projectName: string | null;
  category: string;
  fiscalYear: string;
  annualBudgetAmount: number | null;
  ownerEmployeeCode: string | null;
  ownerName: string | null;
  active?: boolean;
  /** 第 2 條：統計此預算代號被單據（請購、費用、資產異動、通用表單、草稿）引用的總次數；> 0 時僅可停用不可刪除。 */
  usageCount?: number;
};

/** 所有以外鍵引用預算編號的單據欄位；新增這類資料表時要一併加入。 */
const BUDGET_CODE_REFERENCES = [
  purchaseRequestItems.budgetCodeId,
  purchaseOrderItems.budgetCodeId,
  expenseRequests.budgetCodeId,
  travelExpenses.budgetCodeId,
  departmentExpenses.budgetCodeId,
  projectExpenses.budgetCodeId,
  revenueExpenses.budgetCodeId,
  minorExpenses.budgetCodeId,
  assetTransfers.useBudgetCodeId,
  formSubmissions.budgetCodeId,
];

/** 每個預算編號被單據引用的次數；查詢失敗時會丟出例外，不會當成 0 次。 */
export async function countBudgetCodeReferences(budgetCodeId?: string): Promise<Map<string, number>> {
  const refs = BUDGET_CODE_REFERENCES.map(
    (col) =>
      sql`select ${col} as budget_code_id from ${col.table} where ${
        budgetCodeId ? sql`${col} = ${budgetCodeId}::uuid` : sql`${col} is not null`
      }`
  );
  const rows = await getDb().execute<{ budget_code_id: string; cnt: number }>(sql`
    select budget_code_id::text as budget_code_id, count(*)::int as cnt
    from (${sql.join(refs, sql` union all `)}) refs
    group by budget_code_id
  `);
  return new Map(rows.map((r) => [r.budget_code_id, Number(r.cnt)]));
}

/** Everyone may pick active budget codes on forms; only finance/admin see the budget amounts and inactive codes in management. */
export async function getBudgetCodeList(opts?: {
  includeInactive?: boolean;
  includeUsage?: boolean;
}): Promise<BudgetCodeListItem[]> {
  const actor = await getCurrentEmployee();
  if (!actor) return [];
  const showAmounts = isFinanceOrAdmin(actor);
  const includeInactive = opts?.includeInactive === true;
  const includeUsage = opts?.includeUsage === true;
  const supabase = createAppDb();
  let query = supabase
    .from('budget_codes')
    .select(
      'id, code, category, fiscal_year, annual_budget_amount, active, department:departments(code, name), project:projects(code, name), owner:employees!owner_employee_id(employee_code, name)'
    );
  if (!includeInactive) {
    query = query.eq('active', true);
  }
  const { data } = await query
    .order('fiscal_year', { ascending: false })
    .order('code', { ascending: true });

  let usageByCodeId = new Map<string, number>();
  if (includeUsage && data && data.length > 0) {
    try {
      usageByCodeId = await countBudgetCodeReferences();
    } catch (err) {
      // 清單仍可顯示；deleteBudgetCode 會重新檢查，查詢失敗時不允許刪除
      console.error('[budget-codes] 無法統計預算編號引用次數', err);
    }
  }

  return (data ?? [])
    .filter((row) => includeInactive || (row as { active?: boolean }).active !== false)
    .map((row) => {
      const base: BudgetCodeListItem = {
        id: row.id,
        code: row.code,
        departmentCode: (row.department as unknown as { code: string; name: string } | null)?.code ?? null,
        departmentName: (row.department as unknown as { code: string; name: string } | null)?.name ?? null,
        projectCode: (row.project as unknown as { code: string; name: string } | null)?.code ?? null,
        projectName: (row.project as unknown as { code: string; name: string } | null)?.name ?? null,
        category: row.category,
        fiscalYear: row.fiscal_year,
        // numeric(14,2) arrives as a decimal string; preserve exact sign so negative values are never silently flipped.
        annualBudgetAmount:
          showAmounts && row.annual_budget_amount !== null ? Number(row.annual_budget_amount) : null,
        ownerEmployeeCode:
          (row.owner as unknown as { employee_code: string } | null)?.employee_code ?? null,
        ownerName: (row.owner as unknown as { name: string } | null)?.name ?? null,
      };
      if (includeInactive) {
        base.active = (row as { active?: boolean }).active !== false;
      }
      if (includeUsage) {
        base.usageCount = usageByCodeId.get(row.id) ?? 0;
      }
      return base;
    });
}
