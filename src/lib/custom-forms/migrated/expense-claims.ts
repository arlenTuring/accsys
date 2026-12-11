import { standardFlow } from '@/lib/approval/flow/presets';
import {
  MAX_EXPENSE_CLAIM_LINES,
  NO_REMITTANCE,
  PAYEE_TYPE_LABELS,
  PAYEE_TYPES,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
} from '@/lib/expense-claims/constants';
import {
  EDITIONS,
  UNIFIED_CAPPED_CATEGORIES,
  UNIFIED_EXPENSE_CATEGORIES,
  UNIFIED_SMALL_PURCHASE_MAX_TWD,
  type ExpenseEdition,
} from '@/lib/expense-claims/editions';
import { centsToNumber, type Cents } from '@/lib/money';
import { TRAVEL_CURRENCIES } from '@/lib/travel-expenses/constants';
import type { MigratedForm } from './types';

// Batch 3: the four 費用申請單 editions. Category, currency, payee and payment
// codes are the ones the hard-coded forms store; field ids follow their columns.

const NOTICES = [
  '買受人：台灣智慧駕駛股份有限公司（統編 50773141）／國外 TURING DRIVE INC.，塗改無效。',
  '中文大寫用「零壹貳參肆伍陸柒捌玖」；每列填單一憑證並註記項次，憑證另紙黏貼勿遮蓋。',
];

const META: Record<ExpenseEdition, { key: string; prefix: string; sortOrder: number; description: string }> = {
  department: { key: 'department-expense', prefix: 'DE', sortOrder: 1, description: '部門預算報支' },
  minor: { key: 'minor-expense', prefix: 'ME', sortOrder: 2, description: '單筆 NT$10,000 以下' },
  project: { key: 'project-expense', prefix: 'PE', sortOrder: 3, description: '產品專案報支' },
  revenue: { key: 'revenue-expense', prefix: 'RE', sortOrder: 4, description: '客戶專案報支' },
};

/** One max rule per distinct ceiling, applied to the rows whose 項目 has it. */
function capRules(edition: ExpenseEdition) {
  const byMax = new Map<number, string[]>();
  for (const [category, cents] of Object.entries(EDITIONS[edition].categoryMaxCents)) {
    byMax.set(cents, [...(byMax.get(cents) ?? []), category]);
  }
  return [...byMax].map(([cents, categories]) => {
    const max = centsToNumber(cents as Cents);
    return {
      check: { kind: 'max', value: max },
      when: { column: 'category', in: categories },
      message: `單筆不可超過新臺幣 ${max.toLocaleString('en-US')} 元，超過請走請購流程`,
    };
  });
}

function expenseClaimForm(edition: ExpenseEdition): MigratedForm {
  const config = EDITIONS[edition];
  const meta = META[edition];
  const caps = capRules(edition);
  return {
    key: meta.key,
    name: config.label,
    description: meta.description,
    categoryKey: 'expense',
    numberPrefix: meta.prefix,
    sortOrder: meta.sortOrder,
    legacyFormType: config.formType,
    schema: {
      version: 1,
      sections: [
        {
          id: 'claim',
          title: '請款內容',
          description: '',
          fields: [
            {
              id: 'budgetCodeId',
              type: 'budget_code',
              label: '預算來源',
              help: '',
              required: true,
              width: 2,
              showInHeader: true,
              semantic: 'budget_code',
              budgetScope: config.budgetScope,
            },
            {
              id: 'items',
              type: 'table',
              label: '請款內容',
              help: '外幣請填匯率，自動換算新臺幣',
              required: true,
              width: 4,
              semantic: 'amount',
              minRows: 1,
              maxRows: MAX_EXPENSE_CLAIM_LINES,
              totalColumn: 'twdAmount',
              columns: [
                {
                  id: 'category',
                  label: '項目',
                  type: 'select',
                  required: true,
                  options: config.categories.map((c) => ({ value: c, label: c })),
                  default: config.categories[0],
                },
                { id: 'description', label: '內容或說明', type: 'text', required: true, maxLength: 500 },
                { id: 'quantity', label: '數量', type: 'number', required: true, decimals: 0, min: 1, default: '1' },
                {
                  id: 'currency',
                  label: '幣別',
                  type: 'select',
                  required: true,
                  options: TRAVEL_CURRENCIES.map((c) => ({ value: c.code, label: c.label })),
                  default: 'TWD',
                },
                { id: 'exchangeRate', label: '匯率', type: 'number', required: false, decimals: 6, rateFor: 'currency' },
                { id: 'amount', label: '金額', type: 'money', required: true, min: 0.01, currencyColumn: 'currency' },
                {
                  id: 'twdAmount',
                  label: '小計',
                  type: 'money',
                  required: false,
                  min: 0.01,
                  formula: { op: 'multiply', of: ['quantity', 'amount', 'exchangeRate'] },
                  ...(caps.length > 0 ? { rules: caps } : {}),
                },
              ],
            },
            { id: 'remark', type: 'textarea', label: '備註', width: 4, maxLength: 1000, rows: 3 },
          ],
        },
        {
          id: 'payment',
          title: '付款資訊',
          description: '',
          fields: [
            {
              id: 'payeeType',
              type: 'select',
              label: '付款對象',
              required: true,
              width: 2,
              options: PAYEE_TYPES.map((p) => ({ value: p, label: PAYEE_TYPE_LABELS[p] })),
              default: config.defaultPayee,
            },
            {
              id: 'payeeSupplierId',
              type: 'supplier',
              label: '付款廠商',
              required: true,
              width: 2,
              visibleWhen: { field: 'payeeType', op: 'eq', value: 'supplier' },
            },
            {
              id: 'expectedPaymentDate',
              type: 'date',
              label: '期望付款日',
              help: '代墊 15/30 日、廠商次月 25 日（5 工作日前截止）',
              required: true,
              width: 2,
              showInHeader: true,
              notBeforeToday: true,
            },
            {
              id: 'paymentMethod',
              type: 'select',
              label: '付款方式',
              required: true,
              width: 2,
              options: PAYMENT_METHODS.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] })),
              default: 'transfer',
            },
            {
              id: 'remittanceInfo',
              type: 'textarea',
              label: '匯款資訊',
              help: '填「銀行＋戶名＋帳號」；非匯款填「無」',
              required: true,
              width: 4,
              maxLength: 500,
              rows: 3,
              sensitive: true,
              rules: [
                {
                  when: { field: 'paymentMethod', op: 'eq', value: 'transfer' },
                  check: { kind: 'not_equal', value: NO_REMITTANCE },
                  message: '付款方式為匯款時，請填入「銀行名稱+銀行戶名+銀行帳號」',
                },
              ],
            },
          ],
        },
        {
          id: 'files',
          title: '附件',
          description: '',
          fields: [
            {
              id: 'attachments',
              type: 'attachments',
              label: '附件',
              help: '',
              required: true,
              width: 4,
            },
            { id: 'notices', type: 'notice', label: '注意事項', width: 4, text: NOTICES.map((n, i) => `${i + 1}. ${n}`).join('\n') },
            {
              id: 'reminder',
              type: 'notice',
              label: '提醒',
              width: 4,
              text: '核准後請列印並附原始憑證交會計。',
            },
          ],
        },
      ],
    },
    flow: standardFlow({ amountField: 'items', budgetField: 'budgetCodeId' }),
  };
}

export const EXPENSE_CLAIM_FORMS: MigratedForm[] = (['department', 'minor', 'project', 'revenue'] as const).map(expenseClaimForm);

export const UNIFIED_EXPENSE_CLAIM_KEY = 'expense-claim';

/**
 * 第 13、15 條：五合一整併後之通用《費用申請單》
 * - 整併舊版「部門版」、「部門小額版」、「產品專案版」、「營收專案版」與「免走採購費用申請單」。
 * - 預算來源不鎖定單一範圍，由兩層式級聯選單（部門／產品專案／營收專案 → 預算科目與負責人）動態決定簽核鏈之預算負責人。
 * - 採購／購置類項目（設備、材料、軟體、辦公用品、雜項購置等）單筆上限 NT$ 30,000（三萬元），超過三萬元才提示須先開立【1. 請購單】走採購流程；一般日常費用不限額。
 */
export const UNIFIED_EXPENSE_CLAIM_FORM: MigratedForm = {
  key: UNIFIED_EXPENSE_CLAIM_KEY,
  name: '費用申請單',
  description: '一般費用與三萬元以下小額購置報支',
  categoryKey: 'expense',
  numberPrefix: 'EC',
  sortOrder: 0,
  legacyFormType: 'expense_claim',
  schema: {
    version: 1,
    sections: [
      {
        id: 'claim',
        title: '請款內容',
        description: '',
        fields: [
          {
            id: 'budgetCodeId',
            type: 'budget_code',
            label: '預算來源',
            help: '',
            required: true,
            width: 2,
            showInHeader: true,
            semantic: 'budget_code',
          },
          {
            id: 'items',
            type: 'table',
            label: '請款內容',
            help: '外幣請填匯率，自動換算新臺幣',
            required: true,
            width: 4,
            semantic: 'amount',
            minRows: 1,
            maxRows: MAX_EXPENSE_CLAIM_LINES,
            totalColumn: 'twdAmount',
            columns: [
              {
                id: 'category',
                label: '項目',
                type: 'select',
                required: true,
                options: UNIFIED_EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c })),
                default: UNIFIED_EXPENSE_CATEGORIES[0],
              },
              { id: 'description', label: '內容或說明', type: 'text', required: true, maxLength: 500 },
              { id: 'quantity', label: '數量', type: 'number', required: true, decimals: 0, min: 1, default: '1' },
              {
                id: 'currency',
                label: '幣別',
                type: 'select',
                required: true,
                options: TRAVEL_CURRENCIES.map((c) => ({ value: c.code, label: c.label })),
                default: 'TWD',
              },
              { id: 'exchangeRate', label: '匯率', type: 'number', required: false, decimals: 6, rateFor: 'currency' },
              { id: 'amount', label: '金額', type: 'money', required: true, min: 0.01, currencyColumn: 'currency' },
              {
                id: 'twdAmount',
                label: '小計',
                type: 'money',
                required: false,
                min: 0.01,
                formula: { op: 'multiply', of: ['quantity', 'amount', 'exchangeRate'] },
                rules: [
                  {
                    check: { kind: 'max', value: UNIFIED_SMALL_PURCHASE_MAX_TWD },
                    when: { column: 'category', in: [...UNIFIED_CAPPED_CATEGORIES] },
                    message: `單筆不可超過新臺幣 ${UNIFIED_SMALL_PURCHASE_MAX_TWD.toLocaleString('en-US')} 元（三萬元），超過三萬元請走請購流程（先開立 1.請購單 → 2.採購單）`,
                  },
                ],
              },
            ],
          },
          { id: 'remark', type: 'textarea', label: '備註', width: 4, maxLength: 1000, rows: 3 },
        ],
      },
      {
        id: 'payment',
        title: '付款資訊',
        description: '',
        fields: [
          {
            id: 'payeeType',
            type: 'select',
            label: '付款對象',
            required: true,
            width: 2,
            options: PAYEE_TYPES.map((p) => ({ value: p, label: PAYEE_TYPE_LABELS[p] })),
            default: 'applicant',
          },
          {
            id: 'payeeSupplierId',
            type: 'supplier',
            label: '付款廠商',
            required: true,
            width: 2,
            visibleWhen: { field: 'payeeType', op: 'eq', value: 'supplier' },
          },
          {
            id: 'expectedPaymentDate',
            type: 'date',
            label: '期望付款日',
            help: '代墊 15/30 日、廠商次月 25 日（5 工作日前截止）',
            required: true,
            width: 2,
            showInHeader: true,
            notBeforeToday: true,
          },
          {
            id: 'paymentMethod',
            type: 'select',
            label: '付款方式',
            required: true,
            width: 2,
            options: PAYMENT_METHODS.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] })),
            default: 'transfer',
          },
          {
            id: 'remittanceInfo',
            type: 'textarea',
            label: '匯款資訊',
            help: '填「銀行＋戶名＋帳號」；非匯款填「無」',
            required: true,
            width: 4,
            maxLength: 500,
            rows: 3,
            sensitive: true,
            rules: [
              {
                when: { field: 'paymentMethod', op: 'eq', value: 'transfer' },
                check: { kind: 'not_equal', value: NO_REMITTANCE },
                message: '付款方式為匯款時，請填入「銀行名稱+銀行戶名+銀行帳號」',
              },
            ],
          },
        ],
      },
      {
        id: 'files',
        title: '附件',
        description: '',
        fields: [
          {
            id: 'attachments',
            type: 'attachments',
            label: '附件',
            help: '上傳發票、收據或憑證',
            required: true,
            width: 4,
          },
          { id: 'notices', type: 'notice', label: '注意事項', width: 4, text: NOTICES.map((n, i) => `${i + 1}. ${n}`).join('\n') },
          {
            id: 'reminder',
            type: 'notice',
            label: '提醒',
            width: 4,
            text: '核准後請列印並附原始憑證交會計。',
          },
        ],
      },
    ],
  },
  flow: standardFlow({ amountField: 'items', budgetField: 'budgetCodeId' }),
};

