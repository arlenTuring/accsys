import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SubmissionFields } from '@/app/f/submission-fields';
import { factsFromData } from '@/lib/ai-chat/form-facts';
import { buildCustomFormPdfSections } from '@/lib/pdf/form-export-service';
import { parseDefinition } from './definition';
import { BUDGET_REQUEST_FORM } from './migrated/budget';

describe('預算單的 JSON 欄位不給人看', () => {
  const def = parseDefinition(BUDGET_REQUEST_FORM.schema, BUDGET_REQUEST_FORM.flow);
  if (!def.ok) throw new Error(def.errors.join('；'));
  const schema = def.schema;
  const data = {
    items: {
      rows: [
        {
          category: '運費',
          annualBudgetAmount: '4800',
          annualExpenseAmount: '4572',
          expenseMonthsJson: '["RAW_JSON"]',
          subItemsJson: '[{"name":"RAW_JSON"}]',
          headcountJson: '["RAW_JSON"]',
        },
      ],
      total: '4800',
    },
  };

  it('明細頁、PDF 與 AI 摘要都不含原始 JSON，仍顯示部門費用合計', async () => {
    const page = renderToStaticMarkup(createElement(SubmissionFields, { schema, data, labels: {} }));
    const pdf = JSON.stringify(await buildCustomFormPdfSections({ schema, data, preloadedLabels: {} }));
    for (const out of [page, pdf]) {
      expect(out).not.toContain('RAW_JSON');
      expect(out).not.toContain('各項費用明細(If Any)');
      expect(out).toContain('4,572');
    }
    expect(JSON.stringify(factsFromData('budget-request', schema, data))).not.toContain('RAW_JSON');
  });
});
