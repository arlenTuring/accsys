import { describe, expect, it } from 'vitest';
import { parseFormSchema } from '@/lib/custom-forms/schema';
import { BUDGET_REQUEST_FORM } from '@/lib/custom-forms/migrated/budget';
import { BUSINESS_TRIP_FORM } from '@/lib/custom-forms/migrated/business-trip';
import { dateRange, factsFromData, factsLine } from './form-facts';

const schema = parseFormSchema(BUSINESS_TRIP_FORM.schema);
const budgetSchema = parseFormSchema(BUDGET_REQUEST_FORM.schema);

describe('factsFromData', () => {
  it('reads the fields that identify a business trip', () => {
    if (!schema.ok) throw new Error('schema');
    const f = factsFromData('business-trip', schema.schema, {
      purpose: '客戶訪談',
      location: '台中',
      tripStartAt: '2026-11-12T09:00',
      tripEndAt: '2026-11-12T18:00',
    });
    expect(f).toEqual({ what: '客戶訪談', where: '台中', when: '2026-11-12 09:00 ～ 2026-11-12 18:00' });
  });

  it('extracts human-readable categories and descriptions instead of raw budget codes for budget-request', () => {
    if (!budgetSchema.ok) throw new Error('budgetSchema');
    const f = factsFromData('budget-request', budgetSchema.schema, {
      fiscalYear: '116',
      budgetScope: 'department',
      items: {
        rows: [
          {
            code: '116-IS-SE17-03BF1',
            category: '雜項購置',
            itemCode: 'SE17',
            accountNumber: '6281',
            annualBudgetAmount: '144000.00',
            description: '116 年度零信任端點資安防護與車載網路滲透測試硬體設備購置預算',
          },
          {
            code: '116-IS-SE23-03BF2',
            category: '資訊服務費',
            itemCode: 'SE23',
            accountNumber: '69002301',
            annualBudgetAmount: '96000.00',
            description: '116 年度雲端 SIEM 資安威脅監控與自動化弱點掃描平台年度訂閱授權',
          },
        ],
      },
    });
    expect(f.what).toContain('【雜項購置、資訊服務費】');
    expect(f.what).toContain('零信任端點資安防護');
    expect(f.what).toMatch(/等 2 項$/);
    expect(f.what).not.toContain('116-IS-SE17-03BF1');
  });

  it('leaves out what is not there instead of guessing', () => {
    if (!schema.ok) throw new Error('schema');
    expect(factsFromData('business-trip', schema.schema, {})).toEqual({ what: null, where: null, when: null });
    expect(factsLine({ what: null, where: null, when: null, amount: null })).toBe('');
  });
});

describe('dateRange', () => {
  it('shows one date once', () => {
    expect(dateRange(['2026-10-14', '2026-10-14'])).toBe('2026-10-14');
    expect(dateRange(['2026-10-14', null])).toBe('2026-10-14');
    expect(dateRange([null])).toBeNull();
  });
});

describe('factsLine', () => {
  it('keeps the amount exact', () => {
    expect(factsLine({ what: '高鐵', where: null, when: '2026-10-14', amount: 1234567.5 })).toBe('高鐵 · 2026-10-14 · NT$ 1,234,567.5');
  });
});
