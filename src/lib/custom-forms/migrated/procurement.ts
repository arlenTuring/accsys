import { standardFlow } from '@/lib/approval/flow/presets';
import type { Condition } from '@/lib/approval/flow/types';
import type { MigratedForm } from './types';

// Batch 5: the procurement chain. Each form after the 請購單 continues the
// applicant's own approved form of the previous step (關聯單據) and joins its
// case; a case holds at most one form of each kind (withdrawn ones count).
// Flow: the standard chain (申請單位主管 → 預算負責人 → 總經理 → 董事長 above
// NT$100,000); the budget owner is the owner of the rows' budget codes, which
// must all have the same owner.

export const PURCHASE_REQUEST_KEY = 'purchase-request';
export const PURCHASE_ORDER_KEY = 'purchase-order';

export const PAYMENT_TERMS = ['預付款', '貨到付款', '月結30天', '月結45天', '月結60天', '其他'] as const;

const MAX_LINES = 100;
const MAX_DAYS = 3650;
const MAX_QUANTITY = 1_000_000;

const budgetColumn = { id: 'budgetCodeId', label: '預算編號', type: 'budget_code', required: true, sameOwner: true };
const descriptionColumn = { id: 'description', label: '說明', type: 'text', required: true, maxLength: 500 };
const quantityColumn = {
  id: 'quantity',
  label: '數量',
  type: 'number',
  required: true,
  decimals: 0,
  min: 1,
  rules: [{ check: { kind: 'max', value: MAX_QUANTITY }, message: `數量不可超過 ${MAX_QUANTITY.toLocaleString('en-US')}` }],
};

export const PURCHASE_REQUEST_FORM: MigratedForm = {
  key: PURCHASE_REQUEST_KEY,
  name: '請購單',
  description: '逾三萬元採購請購，核准後可分批開立採購單',
  categoryKey: 'procurement',
  numberPrefix: 'PR',
  sortOrder: 1,
  legacyFormType: 'purchase_request',
  schema: {
    version: 1,
    sections: [
      {
        id: 'main',
        title: '請購內容',
        description: '',
        fields: [
          {
            id: 'neededWithinDays',
            type: 'number',
            label: '預計需求天數',
            help: '',
            width: 1,
            min: 0,
            max: MAX_DAYS,
            decimals: 0,
            default: 30,
            showInHeader: true,
          },
          {
            id: 'items',
            type: 'table',
            label: '請購明細',
            help: '須屬同一預算負責人；未稅 ≥ 8萬非隨車出售選「設備」類',
            required: true,
            width: 4,
            semantic: 'amount',
            minRows: 1,
            maxRows: MAX_LINES,
            totalColumn: 'estimatedAmount',
            columns: [
              budgetColumn,
              descriptionColumn,
              quantityColumn,
              { id: 'unitPrice', label: '單價', type: 'money', required: true, min: 0.01 },
              {
                id: 'estimatedAmount',
                label: '預估費用',
                type: 'money',
                required: false,
                formula: { op: 'multiply', of: ['quantity', 'unitPrice'] },
              },
            ],
          },
        ],
      },
    ],
  },
  flow: standardFlow({ amountField: 'items', budgetField: 'items.budgetCodeId' }),
};

/** 報價單家數門檻: 3 at NT$100,000 or more, 2 at NT$30,000 or more, otherwise 1. */
const BELOW_QUOTE_THRESHOLD: Condition = {
  any: [
    { all: [{ field: 'items', op: 'gte', value: 100_000 }, { field: 'quoteCount', op: 'lt', value: 3 }] },
    { all: [{ field: 'items', op: 'gte', value: 30_000 }, { field: 'quoteCount', op: 'lt', value: 2 }] },
    { field: 'quoteCount', op: 'lt', value: 1 },
  ],
};

export const PURCHASE_ORDER_FORM: MigratedForm = {
  key: PURCHASE_ORDER_KEY,
  name: '採購單',
  description: '由核准請購單帶入明細，支援分批開立',
  categoryKey: 'procurement',
  numberPrefix: 'PO',
  sortOrder: 2,
  legacyFormType: 'purchase_order',
  schema: {
    version: 1,
    sections: [
      {
        id: 'source',
        title: '來源請購單',
        description: '',
        fields: [
          {
            id: 'purchaseRequestId',
            type: 'source',
            label: '來源請購單',
            help: '選擇已核准請購單（支援分批開立）',
            required: true,
            width: 2,
            showInHeader: true,
            sources: [
              {
                form: PURCHASE_REQUEST_KEY,
                allowMultiple: true,
                rows: {
                  table: 'items',
                  from: 'items',
                  columns: [
                    { to: 'budgetCodeId', from: 'budgetCodeId' },
                    { to: 'description', from: 'description' },
                    { to: 'quantity', from: 'quantity' },
                  ],
                  mode: 'subset',
                  adjustableColumns: ['quantity'],
                },
              },
            ],
          },
        ],
      },
      {
        id: 'items',
        title: '採購明細',
        description: '',
        fields: [
          {
            id: 'items',
            type: 'table',
            label: '採購明細',
            help: '可調整本次採購數量與單價',
            required: true,
            width: 4,
            semantic: 'amount',
            minRows: 1,
            maxRows: MAX_LINES,
            totalColumn: 'totalPrice',
            columns: [
              budgetColumn,
              descriptionColumn,
              quantityColumn,
              { id: 'unitPrice', label: '單價', type: 'money', required: true, min: 0.01 },
              { id: 'totalPrice', label: '小計', type: 'money', required: false, formula: { op: 'multiply', of: ['quantity', 'unitPrice'] } },
            ],
          },
        ],
      },
      {
        id: 'terms',
        title: '供應商與付款',
        description: '',
        fields: [
          { id: 'supplierId', type: 'supplier', label: '供應商', required: true, width: 2, showInHeader: true },
          { id: 'paymentMethod', type: 'text', label: '付款方式', required: true, width: 1, maxLength: 100, format: 'plain', default: '匯款' },
          {
            id: 'paymentTerms',
            type: 'select',
            label: '付款條件',
            help: '出貨前需付款請選「預付款」',
            required: true,
            width: 1,
            options: PAYMENT_TERMS.map((t) => ({ value: t, label: t })),
            default: '貨到付款',
          },
          { id: 'expectedDeliveryDays', type: 'number', label: '預計交期天數', width: 1, min: 0, max: MAX_DAYS, decimals: 0, default: 14 },
          {
            id: 'quoteCount',
            type: 'number',
            label: '報價單家數',
            help: '≥10萬需3家、≥3萬需2家，其餘1家',
            required: true,
            width: 1,
            min: 0,
            max: 100,
            decimals: 0,
            default: 1,
          },
          {
            id: 'quoteCountReason',
            type: 'textarea',
            label: '未檢附其他報價單原因',
            help: '未達門檻必填',
            width: 2,
            maxLength: 1000,
            rows: 3,
            requiredWhen: BELOW_QUOTE_THRESHOLD,
          },
        ],
      },
      {
        id: 'files',
        title: '附件',
        description: '',
        fields: [{ id: 'attachments', type: 'attachments', label: '合約或報價單 & 客供資料卡', required: false, width: 4, maxFiles: null }],
      },
    ],
  },
  flow: standardFlow({ amountField: 'items', budgetField: 'items.budgetCodeId' }),
};

export const ACCEPTANCE_KEY = 'acceptance';
export const PROCUREMENT_PAYMENT_KEY = 'procurement-payment';
export const STANDALONE_PAYMENT_KEY = 'standalone-payment';
/** 免走採購: the total must stay below this. */
export const STANDALONE_LIMIT = 10_000;
export const STANDALONE_LIMIT_MESSAGE = `免走採購流程的費用申請單總金額須低於 NT$ ${STANDALONE_LIMIT.toLocaleString('en-US')}，請改用一般採購流程建立`;

const attachmentsSection = (label: string) => ({
  id: 'files',
  title: '附件',
  description: '',
  fields: [{ id: 'attachments', type: 'attachments', label, required: false, width: 4, maxFiles: null }],
});

export const ACCEPTANCE_FORM: MigratedForm = {
  key: ACCEPTANCE_KEY,
  name: '驗收單',
  description: '由核准採購單帶入明細（支援分批驗收）',
  categoryKey: 'procurement',
  numberPrefix: 'AC',
  sortOrder: 3,
  legacyFormType: 'acceptance',
  schema: {
    version: 1,
    sections: [
      {
        id: 'source',
        title: '來源採購單',
        description: '',
        fields: [
          {
            id: 'purchaseOrderId',
            type: 'source',
            label: '來源採購單',
            help: '選擇已核准採購單（支援分批驗收）',
            required: true,
            width: 2,
            showInHeader: true,
            sources: [
              {
                form: PURCHASE_ORDER_KEY,
                allowMultiple: true,
                rows: {
                  table: 'items',
                  from: 'items',
                  columns: [
                    { to: 'budgetCodeId', from: 'budgetCodeId' },
                    { to: 'description', from: 'description' },
                    { to: 'quantity', from: 'quantity' },
                    { to: 'amount', from: 'totalPrice' },
                  ],
                  mode: 'subset',
                  adjustableColumns: ['quantity'],
                },
              },
            ],
          },
        ],
      },
      {
        id: 'main',
        title: '驗收資料',
        description: '',
        fields: [
          { id: 'contractorSupplierId', type: 'supplier', label: '驗收廠商', required: true, width: 2, showInHeader: true },
          { id: 'acceptanceDate', type: 'date', label: '驗收日期', required: true, width: 1, notBeforeToday: false, showInHeader: true },
          {
            id: 'items',
            type: 'table',
            label: '驗收明細',
            help: '財產編號於核准後由財會填寫',
            required: true,
            width: 4,
            semantic: 'amount',
            minRows: 1,
            maxRows: MAX_LINES,
            totalColumn: 'amount',
            columns: [
              budgetColumn,
              descriptionColumn,
              quantityColumn,
              { id: 'amount', label: '金額', type: 'money', required: true },
              {
                id: 'passFail',
                label: '驗收結果',
                type: 'select',
                required: true,
                options: [
                  { value: 'pass', label: '合格' },
                  { value: 'fail', label: '不合格' },
                ],
                default: 'pass',
              },
              { id: 'propertyTag', label: '財產編號', type: 'text', required: false, maxLength: 100, financeFill: true },
            ],
          },
        ],
      },
      attachmentsSection('驗收照片與其他附件'),
    ],
  },
  flow: standardFlow({ amountField: 'items', budgetField: 'items.budgetCodeId' }),
};

const EMPLOYEE_PAYEE = { field: 'payeeType', op: 'eq', value: 'employee' } as const;

/** 付款對象 and the payment schedule fields shared by both payment forms. */
const payeeSection = {
  id: 'payee',
  title: '付款資訊',
  description: '',
  fields: [
    {
      id: 'payeeType',
      type: 'select',
      label: '付款對象',
      required: true,
      width: 1,
      options: [
        { value: 'supplier', label: '廠商' },
        { value: 'employee', label: '員工代墊（本人）' },
      ],
      default: 'supplier',
      showInHeader: true,
    },
    {
      id: 'payeeSupplierId',
      type: 'supplier',
      label: '付款廠商',
      required: true,
      width: 2,
      visibleWhen: { field: 'payeeType', op: 'eq', value: 'supplier' },
    },
    { id: 'bankName', type: 'text', label: '銀行名稱', required: false, width: 1, maxLength: 100, format: 'plain', visibleWhen: EMPLOYEE_PAYEE },
    {
      id: 'bankAccount',
      type: 'text',
      label: '銀行帳號',
      required: true,
      width: 1,
      maxLength: 30,
      format: 'bank_account',
      sensitive: true,
      visibleWhen: EMPLOYEE_PAYEE,
    },
    { id: 'accountName', type: 'text', label: '戶名', required: false, width: 1, maxLength: 100, format: 'plain', visibleWhen: EMPLOYEE_PAYEE },
    { id: 'paymentMethod', type: 'text', label: '付款方式', required: true, width: 1, maxLength: 100, format: 'plain', default: '匯款' },
    { id: 'invoiceMonth', type: 'text', label: '發票月份', help: 'YYYY-MM', required: false, width: 1, maxLength: 7, format: 'year_month' },
    {
      id: 'expectedPaymentDate',
      type: 'date',
      label: '期望付款日',
      help: '留空預設次月 25 日',
      required: false,
      width: 1,
      notBeforeToday: false,
    },
  ],
};

const paymentLink = { payeeType: 'payeeType', invoiceMonth: 'invoiceMonth', expectedPaymentDate: 'expectedPaymentDate' };

export const PROCUREMENT_PAYMENT_FORM: MigratedForm = {
  key: PROCUREMENT_PAYMENT_KEY,
  name: '費用申請單(採購付款)',
  description: '依核准驗收單或預付採購單分批請款',
  categoryKey: 'procurement',
  numberPrefix: 'PP',
  sortOrder: 4,
  legacyFormType: 'expense_request',
  schema: {
    version: 1,
    sections: [
      {
        id: 'source',
        title: '來源單據',
        description: '',
        fields: [
          {
            id: 'sourceId',
            type: 'source',
            label: '來源單據',
            help: '選已核准驗收單，或預付款採購單（支援分批請款）',
            required: true,
            width: 2,
            showInHeader: true,
            sources: [
              {
                form: ACCEPTANCE_KEY,
                allowMultiple: true,
                rows: {
                  table: 'items',
                  from: 'items',
                  columns: [
                    { to: 'budgetCodeId', from: 'budgetCodeId' },
                    { to: 'description', from: 'description' },
                    { to: 'quantity', from: 'quantity' },
                    { to: 'amount', from: 'amount' },
                  ],
                  filter: { column: 'passFail', value: 'pass' },
                  mode: 'subset',
                  adjustableColumns: ['quantity', 'amount'],
                },
              },
              {
                form: PURCHASE_ORDER_KEY,
                when: { field: 'paymentTerms', op: 'eq', value: '預付款' },
                unlessCaseHas: ACCEPTANCE_KEY,
                allowMultiple: true,
                rows: {
                  table: 'items',
                  from: 'items',
                  columns: [
                    { to: 'budgetCodeId', from: 'budgetCodeId' },
                    { to: 'description', from: 'description' },
                    { to: 'quantity', from: 'quantity' },
                    { to: 'amount', from: 'totalPrice' },
                  ],
                  mode: 'subset',
                  adjustableColumns: ['quantity', 'amount'],
                },
              },
            ],
          },
        ],
      },
      {
        id: 'items',
        title: '付款明細',
        description: '',
        fields: [
          {
            id: 'items',
            type: 'table',
            label: '付款明細',
            help: '',
            required: true,
            width: 4,
            semantic: 'amount',
            minRows: 1,
            maxRows: MAX_LINES,
            totalColumn: 'amount',
            columns: [
              budgetColumn,
              descriptionColumn,
              { id: 'quantity', label: '數量', type: 'number', required: false, decimals: 0, min: 1, default: '1' },
              { id: 'amount', label: '金額', type: 'money', required: true },
            ],
          },
        ],
      },
      payeeSection,
      attachmentsSection('發票與其他附件'),
    ],
    payment: paymentLink,
  },
  flow: standardFlow({ amountField: 'items', budgetField: 'items.budgetCodeId' }),
};

export const STANDALONE_PAYMENT_FORM: MigratedForm = {
  key: STANDALONE_PAYMENT_KEY,
  name: '費用申請單(免走採購)',
  description: `NT$${STANDALONE_LIMIT.toLocaleString('en-US')} 以下免採購請款`,
  categoryKey: 'expense',
  numberPrefix: 'SE',
  sortOrder: 6,
  legacyFormType: 'standalone_expense_request',
  schema: {
    version: 1,
    sections: [
      {
        id: 'main',
        title: '費用明細',
        description: '',
        fields: [
          {
            id: 'budgetCodeId',
            type: 'budget_code',
            label: '預算編號',
            help: '',
            required: true,
            width: 2,
            semantic: 'budget_code',
            showInHeader: true,
          },
          {
            id: 'items',
            type: 'table',
            label: '費用明細',
            help: `總額須低於 NT$${STANDALONE_LIMIT.toLocaleString('en-US')}`,
            required: true,
            width: 4,
            semantic: 'amount',
            minRows: 1,
            maxRows: 50,
            totalColumn: 'amount',
            maxTotal: { value: STANDALONE_LIMIT - 0.01, message: STANDALONE_LIMIT_MESSAGE },
            columns: [
              descriptionColumn,
              { id: 'quantity', label: '數量', type: 'number', required: true, decimals: 0, min: 1, default: '1' },
              { id: 'amount', label: '金額', type: 'money', required: true, min: 0.01 },
            ],
          },
        ],
      },
      payeeSection,
      attachmentsSection('發票與其他附件'),
    ],
    payment: paymentLink,
  },
  flow: standardFlow({ amountField: 'items', budgetField: 'budgetCodeId' }),
};

export const PROCUREMENT_FORMS: MigratedForm[] = [
  PURCHASE_REQUEST_FORM,
  PURCHASE_ORDER_FORM,
  ACCEPTANCE_FORM,
  PROCUREMENT_PAYMENT_FORM,
  STANDALONE_PAYMENT_FORM,
];
