import { computeDefaultExpenseMonths } from './constants';
import type { BudgetSubItem } from './parse-budget-workbook';

/** 線上預算表編輯時的連動規則：只更新仍等於系統換算值的月份，人工填寫過的數字一律保留。 */

/** Excel 匯入值可能帶小數或進位差，差距小於 1 元視為相同。 */
const sameAmount = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 1;

type RowAmounts = { itemCode: string; cashMonths: readonly number[] };

/** 右表（部門費用・未稅）隨左表現金流連動；會計依權責月份調整過的月份不覆蓋。 */
export function followExpenseMonths(
  prev: RowAmounts,
  next: RowAmounts,
  prevExpenseMonths: readonly number[]
): number[] {
  const before = computeDefaultExpenseMonths(prev.itemCode, prev.cashMonths);
  const after = computeDefaultExpenseMonths(next.itemCode, next.cashMonths);
  return after.map((v, i) => (sameAmount(prevExpenseMonths[i], before[i]!) ? v : (prevExpenseMonths[i] ?? v)));
}

const emptyItem = (name: string, ownerRole: 'manager' | 'hr'): BudgetSubItem => ({
  rowNumber: 1,
  name,
  roleTag: ownerRole === 'hr' ? '*人資填寫' : '*部門主管填寫',
  ownerRole,
  months: Array<number>(12).fill(0),
  annualAmount: 0,
});

const SALARY_NAME = '在職人員薪資';

/** 公司預算表中，依在職薪資計算的標準細項；比率寫在名稱裡，改名稱中的 % 即改比率。 */
const PAYROLL_ITEMS: Record<string, BudgetSubItem[]> = {
  SE01: [emptyItem(`${SALARY_NAME}（含調薪計畫)`, 'manager')],
  SE08: [emptyItem('預計勞保費總額 (7%)', 'hr'), emptyItem('預計健保費總額 (9%)', 'hr')],
  SE18: [emptyItem('預計退休金總額 (6%)', 'hr')],
};

function payrollPercent(name: string): number | null {
  const m = name.match(/[(（]\s*(\d+(?:\.\d+)?)\s*[%％]\s*[)）]/);
  return m ? Number(m[1]) : null;
}

const withMonths = (item: BudgetSubItem, months: number[]): BudgetSubItem => ({
  ...item,
  months,
  annualAmount: months.reduce((a, b) => a + b, 0),
});

const percentOf = (salary: number, percent: number) => Math.round((salary * percent) / 100);

/** 人事費（SE01）細項中的在職薪資 1~12 月；沒有這個細項時回傳 null。 */
export function salaryMonths(se01SubItems: readonly BudgetSubItem[]): number[] | null {
  const items = se01SubItems.filter((s) => s.name.startsWith(SALARY_NAME));
  if (items.length === 0) return null;
  return Array.from({ length: 12 }, (_, i) => items.reduce((sum, s) => sum + (Number(s.months[i]) || 0), 0));
}

export function isPayrollLinked(itemCode: string): boolean {
  return itemCode === 'SE08' || itemCode === 'SE18';
}

/** 在職薪資改變時，更新勞健保／退休金細項；人工改過的月份不覆蓋。 */
export function followPayrollSubItems(
  subItems: readonly BudgetSubItem[],
  prevSalary: readonly number[],
  nextSalary: readonly number[]
): BudgetSubItem[] {
  return subItems.map((s) => {
    const pct = payrollPercent(s.name);
    if (pct === null) return s;
    return withMonths(
      s,
      nextSalary.map((v, i) =>
        sameAmount(s.months[i], percentOf(prevSalary[i] ?? 0, pct)) ? percentOf(v, pct) : (s.months[i] ?? 0)
      )
    );
  });
}

/** 此科目尚未建立的標準薪資連動細項（SE01 在職薪資、SE08 勞健保、SE18 退休金）；已有則回傳空陣列。 */
export function missingPayrollItems(
  itemCode: string,
  subItems: readonly BudgetSubItem[],
  salary: readonly number[] | null
): BudgetSubItem[] {
  const template = PAYROLL_ITEMS[itemCode] ?? [];
  if (itemCode === 'SE01') return salaryMonths(subItems) ? [] : template;
  if (!salary || subItems.some((s) => payrollPercent(s.name) !== null)) return [];
  return template.map((s) => withMonths(s, salary.map((v) => percentOf(v, payrollPercent(s.name)!))));
}
