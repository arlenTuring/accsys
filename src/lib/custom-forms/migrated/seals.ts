import type { FlowDef } from '@/lib/approval/flow/types';
import {
  CONTRACT_DOCUMENT_TYPES,
  CONTRACT_SEAL_OPTIONS,
  LEGAL_REVIEW_DOCUMENT_TYPES,
  MOU_CHECKS,
  NDA_CHECKS,
  NDA_MOU_NOTES_URL,
} from '@/lib/contract-seals/constants';
import { GENERAL_DOCUMENT_TYPES, GENERAL_SEAL_OPTIONS } from '@/lib/general-seals/constants';
import { INVOICE_CURRENCIES, INVOICE_SEALS, INVOICE_TYPES, MAX_INVOICE_LINES } from '@/lib/invoice-seals/constants';
import { NORMAL_LEAD_DAYS, SEAL_URGENCIES } from '@/lib/seal-requests/constants';
import type { MigratedForm } from './types';

// Batch 1: the three 用印申請 forms as designer definitions. Option codes are
// the ones the hard-coded forms store, so reports can read both.

const opts = (list: readonly { code: string; label: string }[]) => list.map((o) => ({ value: o.code, label: o.label }));

const ATTACHMENT_LABEL = '附件';

function timingFields() {
  return [
    {
      id: 'urgency',
      type: 'radio',
      label: '文件用印時效性',
      required: true,
      width: 2,
      showInHeader: true,
      options: opts(SEAL_URGENCIES),
    },
    {
      id: 'expectedCompletionDate',
      type: 'date',
      label: '期望用印完成日',
      required: true,
      width: 2,
      showInHeader: true,
      notBeforeToday: true,
      rules: [
        {
          when: { field: 'urgency', op: 'eq', value: 'normal' },
          check: { kind: 'min_days_from_today', days: NORMAL_LEAD_DAYS },
          message: `一般件需 2~3 天作業，期望用印完成日請選今天起 ${NORMAL_LEAD_DAYS} 天以後；趕件請改選急件`,
        },
      ],
    },
    {
      id: 'urgentReason',
      type: 'textarea',
      label: '急件原因與完成時間',
      required: true,
      width: 4,
      maxLength: 1000,
      rows: 2,
      visibleWhen: { field: 'urgency', op: 'eq', value: 'urgent' },
    },
    { id: 'remark', type: 'textarea', label: '備註', width: 4, maxLength: 1000, rows: 2 },
  ];
}

function sealFields(options: readonly { code: string; label: string }[]) {
  return { id: 'seals', type: 'checkboxes', label: '印鑑名稱', required: true, width: 2, options: opts(options), minSelected: 1 };
}

function lendingFields() {
  return [
    { id: 'lendSeal', type: 'boolean', label: '出借印鑑', width: 2, trueLabel: '是', falseLabel: '否' },
    {
      id: 'lendSealNote',
      type: 'textarea',
      label: '出借印鑑說明',
      help: '原因、期間與歸還方式',
      required: true,
      width: 4,
      maxLength: 1000,
      rows: 2,
      visibleWhen: { field: 'lendSeal', op: 'eq', value: true },
    },
  ];
}

const reminder = (text: string) => ({ id: 'reminder', type: 'notice', label: '提醒', width: 4, text });

/** 用印申請單皆須簽至董事長（第 38 條）：申請單位主管 → 總經理 → 董事長。 */
export const SEAL_TO_CHAIRMAN_FLOW: FlowDef = {
  version: 1,
  options: { skipApplicant: true, skipFiler: true, collapseDuplicates: true, whenEmpty: 'auto_approve' },
  blocks: [
    { id: 'dept_manager', type: 'approver', label: '申請單位主管', source: { kind: 'department_manager', of: 'applicant', levelsUp: 0 }, onUnresolved: 'block' },
    { id: 'general_manager', type: 'approver', label: '總經理', source: { kind: 'job_role', jobRole: 'general_manager', scope: 'company' }, onUnresolved: 'block' },
    { id: 'chairman', type: 'approver', label: '董事長', source: { kind: 'job_role', jobRole: 'chairman', scope: 'company' }, onUnresolved: 'block' },
  ],
};

export const CONTRACT_SEAL_FORM: MigratedForm = {
  key: 'contract-seal',
  name: '用印申請單(合約類)',
  description: '合約、NDA、LOI、MOU',
  categoryKey: 'seal',
  numberPrefix: 'SC',
  sortOrder: 1,
  legacyFormType: 'contract_seal_request',
  schema: {
    version: 1,
    onBehalf: true,
    sections: [
      {
        id: 'notes',
        title: '',
        description: '',
        fields: [
          {
            id: 'notice1',
            type: 'notice',
            label: '注意事項1',
            width: 2,
            text: '合約／協議書／意向書須附法顧確認信；NDA／MOU 請勾選下方須備事項。',
          },
          { id: 'notice2', type: 'notice', label: '注意事項2', width: 2, text: `NDA／MOU 注意事項：${NDA_MOU_NOTES_URL}` },
        ],
      },
      { id: 'timing', title: '用印時效', description: '', fields: timingFields() },
      {
        id: 'document',
        title: '用印文件',
        description: '',
        fields: [
          { id: 'documentType', type: 'radio', label: '文件類別', required: true, width: 2, showInHeader: true, options: opts(CONTRACT_DOCUMENT_TYPES) },
          sealFields(CONTRACT_SEAL_OPTIONS),
          {
            id: 'legalReview',
            type: 'checkboxes',
            label: '法律顧問審閱',
            help: '',
            required: true,
            width: 4,
            minSelected: 1,
            options: [{ value: 'confirmed', label: '已經管理部窗口轉法律顧問審閱，並於附件附上法律顧問確認完成信件' }],
            visibleWhen: { field: 'documentType', op: 'in', value: [...LEGAL_REVIEW_DOCUMENT_TYPES] },
          },
          { id: 'periodStart', type: 'date', label: '起始日', required: true, width: 1 },
          {
            id: 'periodEnd',
            type: 'date',
            label: '結束日',
            required: true,
            width: 1,
            rules: [{ check: { kind: 'compare', op: 'gte', field: 'periodStart' }, message: '結束日不可早於起始日' }],
          },
          {
            id: 'totalAmount',
            type: 'money',
            label: '總價',
            help: '新臺幣；無價金填 0',
            required: true,
            width: 2,
            showInHeader: true,
            semantic: 'amount',
          },
          { id: 'counterparty', type: 'text', label: '客戶/廠商名稱', required: true, width: 2, showInHeader: true, maxLength: 200 },
          { id: 'subject', type: 'text', label: '標的', required: true, width: 2, maxLength: 500 },
          {
            id: 'ndaChecks',
            type: 'checkboxes',
            label: '保密協議/NDA須備事項',
            help: '須全數勾選',
            required: true,
            width: 4,
            options: opts(NDA_CHECKS),
            minSelected: NDA_CHECKS.length,
            visibleWhen: { field: 'documentType', op: 'eq', value: 'nda' },
          },
          {
            id: 'mouChecks',
            type: 'checkboxes',
            label: '合作備忘錄/MOU須備事項',
            help: '須全數勾選',
            required: true,
            width: 4,
            options: opts(MOU_CHECKS),
            minSelected: MOU_CHECKS.length,
            visibleWhen: { field: 'documentType', op: 'eq', value: 'mou' },
          },
        ],
      },
      { id: 'lending', title: '出借印鑑', description: '', fields: lendingFields() },
      {
        id: 'files',
        title: '附件',
        description: '',
        fields: [
          { id: 'attachments', type: 'attachments', label: ATTACHMENT_LABEL, help: '上傳用印文件（合約／LOI 另附法顧確認信）', required: true, width: 4 },
          reminder('核准後列印連同原件用印，完成後交管理部歸檔。'),
        ],
      },
    ],
  },
  flow: SEAL_TO_CHAIRMAN_FLOW,
};

export const GENERAL_SEAL_FORM: MigratedForm = {
  key: 'general-seal',
  name: '用印申請單(非合約類)',
  description: '報價單、公文、銀行文件',
  categoryKey: 'seal',
  numberPrefix: 'SG',
  sortOrder: 2,
  legacyFormType: 'general_seal_request',
  schema: {
    version: 1,
    onBehalf: true,
    sections: [
      { id: 'timing', title: '用印時效', description: '', fields: timingFields() },
      {
        id: 'document',
        title: '用印文件',
        description: '',
        fields: [
          { id: 'documentType', type: 'radio', label: '文件類別', required: true, width: 2, showInHeader: true, options: opts(GENERAL_DOCUMENT_TYPES) },
          sealFields(GENERAL_SEAL_OPTIONS),
          { id: 'documentDescription', type: 'textarea', label: '文件說明', required: true, width: 4, maxLength: 1000, rows: 3 },
        ],
      },
      { id: 'lending', title: '出借印鑑', description: '', fields: lendingFields() },
      {
        id: 'files',
        title: '附件',
        description: '',
        fields: [
          { id: 'attachments', type: 'attachments', label: ATTACHMENT_LABEL, help: '', required: true, width: 4 },
          reminder('核准後列印連同原件交付用印。'),
        ],
      },
    ],
  },
  flow: SEAL_TO_CHAIRMAN_FLOW,
};

export const INVOICE_SEAL_FORM: MigratedForm = {
  key: 'invoice-seal',
  name: '用印申請單(開立發票/Invoice)',
  description: '客戶發票／Invoice',
  categoryKey: 'seal',
  numberPrefix: 'SI',
  sortOrder: 3,
  legacyFormType: 'invoice_seal_request',
  schema: {
    version: 1,
    onBehalf: true,
    sections: [
      {
        id: 'invoice',
        title: '發票資料',
        description: '',
        fields: [
          { id: 'invoiceType', type: 'radio', label: '發票形式', required: true, width: 2, showInHeader: true, options: opts(INVOICE_TYPES) },
          { id: 'seal', type: 'radio', label: '印鑑名稱', required: true, width: 2, options: opts(INVOICE_SEALS) },
          { id: 'customerName', type: 'text', label: '客戶名稱', required: true, width: 2, showInHeader: true, maxLength: 200 },
          {
            id: 'customerTaxId',
            type: 'text',
            label: '客戶統編',
            help: '三聯式必填',
            width: 2,
            format: 'tax_id',
            maxLength: 8,
            requiredWhen: { field: 'invoiceType', op: 'eq', value: 'triplicate' },
          },
          { id: 'customerAddress', type: 'text', label: '客戶地址', required: true, width: 2, maxLength: 300 },
          { id: 'customerPhone', type: 'text', label: '客戶電話', required: true, width: 2, maxLength: 50 },
        ],
      },
      {
        id: 'items',
        title: '開立資訊',
        description: '',
        fields: [
          {
            id: 'currency',
            type: 'select',
            label: '幣別',
            required: true,
            width: 1,
            options: INVOICE_CURRENCIES.map((c) => ({ value: c.code, label: `${c.code} ${c.label}` })),
          },
          {
            id: 'lines',
            type: 'table',
            label: '開立明細',
            help: '',
            required: true,
            width: 4,
            minRows: 1,
            maxRows: MAX_INVOICE_LINES,
            totalColumn: 'amount',
            currencyField: 'currency',
            columns: [
              { id: 'itemName', label: '品名', type: 'text', required: true },
              { id: 'quantity', label: '數量', type: 'number', required: true, decimals: 0, min: 1 },
              { id: 'unitPrice', label: '未稅單價', type: 'money', required: true, min: 0.01 },
              { id: 'amount', label: '未稅金額', type: 'money', formula: { op: 'multiply', of: ['quantity', 'unitPrice'] } },
            ],
          },
          {
            id: 'totalWithTax',
            type: 'money',
            label: '含稅總計',
            help: '臺灣公司填含稅總額',
            required: true,
            width: 2,
            showInHeader: true,
            currencyField: 'currency',
            rules: [{ check: { kind: 'compare', op: 'gte', field: 'lines' }, message: '含稅總計不可小於未稅金額合計' }],
          },
        ],
      },
      {
        id: 'files',
        title: '附件',
        description: '',
        fields: [
          { id: 'attachments', type: 'attachments', label: '開立依據', help: '合約或報價單', required: true, width: 4 },
          reminder('核准後列印連同開立依據交會計。'),
        ],
      },
    ],
  },
  flow: SEAL_TO_CHAIRMAN_FLOW,
};

export const SEAL_FORMS: MigratedForm[] = [CONTRACT_SEAL_FORM, GENERAL_SEAL_FORM, INVOICE_SEAL_FORM];
