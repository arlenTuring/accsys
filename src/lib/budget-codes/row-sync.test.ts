import { describe, expect, it } from 'vitest';
import { computeDefaultExpenseMonths } from './constants';
import type { BudgetSubItem } from './parse-budget-workbook';
import { followExpenseMonths, followPayrollSubItems, missingPayrollItems, salaryMonths } from './row-sync';

const same = (n: number) => Array<number>(12).fill(n);
const item = (name: string, months: number[]): BudgetSubItem => ({
  rowNumber: 1,
  name,
  roleTag: '*人資填寫',
  ownerRole: 'hr',
  months,
  annualAmount: months.reduce((a, b) => a + b, 0),
});

describe('followExpenseMonths', () => {
  // 資訊服務費：左表每月 26,000，右表由會計依認列月份填寫
  const accrual = [2500, 2500, 2500, 2500, 2500, 2500, 242500, 2500, 2500, 14500, 32500, 2500];

  it('改現金流時保留會計填寫的資訊服務費與折舊', () => {
    const cash = [30000, ...same(26000).slice(1)];
    expect(followExpenseMonths({ itemCode: 'SE23', cashMonths: same(26000) }, { itemCode: 'SE23', cashMonths: cash }, accrual)).toEqual(accrual);
    expect(followExpenseMonths({ itemCode: 'SE11', cashMonths: same(0) }, { itemCode: 'SE11', cashMonths: cash }, same(3333))).toEqual(same(3333));
  });

  it('沒人改過的月份照常換算，改過的月份保留', () => {
    const before = { itemCode: 'SE04', cashMonths: same(2100) };
    const after = { itemCode: 'SE04', cashMonths: same(4200) };
    const expense = computeDefaultExpenseMonths('SE04', before.cashMonths);
    expense[2] = 999;
    const expected = computeDefaultExpenseMonths('SE04', after.cashMonths);
    expected[2] = 999;
    expect(followExpenseMonths(before, after, expense)).toEqual(expected);
  });
});

describe('薪資連動', () => {
  it('在職薪資改變時更新勞保、健保，保留人工改過的月份與其他細項', () => {
    const health = item('預計健保費總額 (9%)', same(28620));
    health.months[5] = 30000;
    const next = followPayrollSubItems(
      [item('預計勞保費總額 (7%)', same(22260)), health, item('公司負擔補充保費', same(100))],
      same(318000),
      same(400000)
    );
    expect(next[0]).toMatchObject({ months: same(28000), annualAmount: 336000 });
    expect(next[1].months).toEqual([...same(36000).slice(0, 5), 30000, ...same(36000).slice(6)]);
    expect(next[2].months).toEqual(same(100));
  });

  it('只認在職薪資細項，沒有就不連動', () => {
    expect(salaryMonths([item('在職人員薪資（含調薪計畫)', same(10)), item('生日禮金', same(5))])).toEqual(same(10));
    expect(salaryMonths([item('生日禮金', same(5))])).toBeNull();
  });

  it('從空白開始填時可帶入標準細項，已存在就不重複', () => {
    const added = missingPayrollItems('SE08', [], same(318000));
    expect(added.map((s) => s.months[0])).toEqual([22260, 28620]);
    expect(missingPayrollItems('SE18', [], same(318000))[0].months[0]).toBe(19080);
    expect(missingPayrollItems('SE08', added, same(318000))).toEqual([]);
    expect(missingPayrollItems('SE18', [], null)).toEqual([]);
    expect(missingPayrollItems('SE01', [], null)).toHaveLength(1);
    expect(missingPayrollItems('SE04', [], same(1))).toEqual([]);
  });
});
