import { describe, expect, it } from 'vitest';
import { TRAVEL_COST_CATEGORIES } from './constants';
import { groupTravelCostRows } from './grouping';

describe('groupTravelCostRows', () => {
  it('lists all 6 primary categories in order with 0 subtotals for unused blocks and exact subtotals + grand total', () => {
    expect(TRAVEL_COST_CATEGORIES).toEqual([
      '機票費',
      '交通費',
      '車資',
      '日支費',
      '住宿費',
      '雜費',
    ]);

    const rows = [
      {
        expenseDate: '2026-12-01',
        category: '交通費',
        fromStation: '台北',
        toStation: '左營',
        summary: '高鐵去程',
        currency: 'TWD',
        amount: '1490',
        exchangeRate: '',
      },
      {
        expenseDate: '2026-12-02',
        category: '住宿費',
        summary: '商務飯店 1 晚',
        currency: 'TWD',
        amount: '2500',
        exchangeRate: '',
      },
      {
        expenseDate: '2026-12-02',
        category: '交通費',
        fromStation: '左營',
        toStation: '台北',
        summary: '高鐵回程',
        currency: 'TWD',
        amount: '1490',
        exchangeRate: '',
      },
      {
        expenseDate: '2026-12-02',
        category: '車資',
        mileage: '18.5',
        summary: '高鐵站至場域計程車',
        currency: 'TWD',
        amount: '420',
        exchangeRate: '',
      },
      {
        expenseDate: '2026-12-02',
        category: '日支費',
        summary: '出差日支津貼',
        currency: 'USD',
        amount: '50',
        exchangeRate: '32.5',
      },
    ];

    const grouped = groupTravelCostRows(rows);
    expect(grouped.groups.map((g) => g.category)).toEqual([
      '機票費',
      '交通費',
      '車資',
      '日支費',
      '住宿費',
      '雜費',
    ]);

    const subtotals = Object.fromEntries(
      grouped.groups.map((g) => [g.category, g.subtotalNumber])
    );
    expect(subtotals).toEqual({
      機票費: 0,
      交通費: 2980,
      車資: 420,
      日支費: 1625,
      住宿費: 2500,
      雜費: 0,
    });

    expect(grouped.activeGroups.map((g) => g.category)).toEqual([
      '交通費',
      '車資',
      '日支費',
      '住宿費',
    ]);

    // Consolidated into 2 macro-sections while preserving row entry order (originalIndex)
    expect(grouped.sections.map((s) => [s.key, s.label, s.subtotalNumber, s.itemCount])).toEqual([
      ['transport', '交通費用', 2980 + 420, 3],
      ['daily_lodging_misc', '日支、住宿與雜費', 1625 + 2500, 2],
    ]);
    expect(grouped.sections[0]!.tagGroups.map((tg) => tg.category)).toEqual([
      '機票費',
      '交通費',
      '車資',
    ]);
    expect(grouped.sections[1]!.tagGroups.map((tg) => tg.category)).toEqual([
      '日支費',
      '住宿費',
      '雜費',
    ]);
    expect(grouped.sections[0]!.entries.map((e) => [e.originalIndex, e.category])).toEqual([
      [0, '交通費'],
      [2, '交通費'],
      [3, '車資'],
    ]);
    expect(grouped.sections[1]!.entries.map((e) => [e.originalIndex, e.category])).toEqual([
      [1, '住宿費'],
      [4, '日支費'],
    ]);

    expect(grouped.grandTotalNumber).toBe(2980 + 420 + 1625 + 2500);
  });

  it('preserves backward-compatible legacy categories (膳雜費, 其他) without losing totals', () => {
    const rows = [
      {
        expenseDate: '2026-10-05',
        category: '交通費',
        summary: '高鐵',
        currency: 'TWD',
        amount: '1490',
        twdAmount: '1490.00',
      },
      {
        expenseDate: '2026-10-05',
        category: '膳雜費',
        summary: '舊單膳雜費',
        currency: 'TWD',
        amount: '600',
        twdAmount: '600.00',
      },
    ];

    const grouped = groupTravelCostRows(rows);
    expect(grouped.groups.map((g) => g.category)).toEqual([
      '機票費',
      '交通費',
      '車資',
      '日支費',
      '住宿費',
      '雜費',
      '膳雜費',
    ]);
    expect(grouped.activeGroups.map((g) => [g.category, g.subtotalNumber])).toEqual([
      ['交通費', 1490],
      ['膳雜費', 600],
    ]);
    expect(grouped.grandTotalNumber).toBe(2090);
  });

  it('aligns touchedIndex with non-untouched rows for exact validation cell error mapping', () => {
    const rows = [
      { category: '交通費', currency: 'TWD', expenseDate: '', summary: '', amount: '' },
      { category: '住宿費', currency: 'TWD', expenseDate: '2026-12-01', summary: '飯店', amount: '2200' },
      { category: '機票費', currency: 'TWD', expenseDate: '2026-12-01', summary: '立榮航空', amount: '3600' },
    ];

    const grouped = groupTravelCostRows(rows, {
      isUntouched: (r) => !r.expenseDate && !r.summary && !r.amount,
    });

    const transportEntry = grouped.groups.find((g) => g.category === '交通費')!.entries[0]!;
    const hotelEntry = grouped.groups.find((g) => g.category === '住宿費')!.entries[0]!;
    const flightEntry = grouped.groups.find((g) => g.category === '機票費')!.entries[0]!;

    expect(transportEntry.originalIndex).toBe(0);
    expect(transportEntry.touchedIndex).toBeNull();
    expect(hotelEntry.originalIndex).toBe(1);
    expect(hotelEntry.touchedIndex).toBe(0);
    expect(flightEntry.originalIndex).toBe(2);
    expect(flightEntry.touchedIndex).toBe(1);
    expect(grouped.grandTotalNumber).toBe(5800);
  });
});
