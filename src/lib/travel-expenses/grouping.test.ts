import { describe, expect, it } from 'vitest';
import { currentTravelCategory, TRAVEL_COST_CATEGORIES } from './constants';
import { groupTravelCostRows } from './grouping';

const row = (category: string, amount: string, extra: Record<string, unknown> = {}) => ({
  expenseDate: '2026-12-01',
  category,
  summary: '測試',
  currency: 'TWD',
  amount,
  ...extra,
});

describe('groupTravelCostRows', () => {
  it('has one column per category, in the order of the form', () => {
    expect(TRAVEL_COST_CATEGORIES).toEqual(['機票', '住宿', '車資', '日支費', '膳雜費', '網路漫遊', '交際', '其他']);
    expect(groupTravelCostRows([]).groups.map((g) => g.category)).toEqual([...TRAVEL_COST_CATEGORIES]);
  });

  it('sums each category and keeps the rows in the order entered', () => {
    const grouped = groupTravelCostRows([
      row('車資', '1490'),
      row('住宿', '2500'),
      row('車資', '420'),
      row('日支費', '50', { currency: 'USD', exchangeRate: '32.5' }),
    ]);
    expect(Object.fromEntries(grouped.groups.map((g) => [g.category, g.subtotalNumber]))).toEqual({
      機票: 0, 住宿: 2500, 車資: 1910, 日支費: 1625, 膳雜費: 0, 網路漫遊: 0, 交際: 0, 其他: 0,
    });
    expect(grouped.entries.map((e) => e.category)).toEqual(['車資', '住宿', '車資', '日支費']);
    expect(grouped.grandTotalNumber).toBe(6035);
  });

  it('keeps the amounts of forms filed under retired categories', () => {
    const grouped = groupTravelCostRows([row('交通費', '1490'), row('機票', '600')]);
    expect(grouped.groups.at(-1)).toMatchObject({ category: '交通費', subtotalNumber: 1490 });
    expect(grouped.grandTotalNumber).toBe(2090);
  });

  it('numbers only filled rows, matching the validation error keys', () => {
    const grouped = groupTravelCostRows(
      [row('車資', '', { expenseDate: '', summary: '' }), row('住宿', '2200'), row('機票', '3600')],
      { isUntouched: (r) => !r.expenseDate && !r.summary && !r.amount }
    );
    expect(grouped.entries.map((e) => e.touchedIndex)).toEqual([null, 0, 1]);
    expect(grouped.itemCount).toBe(2);
  });
});

it('renames only categories with a single successor', () => {
  expect(['機票費', '住宿費', '交通費', '雜費', '車資'].map(currentTravelCategory)).toEqual(['機票', '住宿', '交通費', '雜費', '車資']);
});
