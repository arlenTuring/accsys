import { CHAIRMAN_THRESHOLD } from '@/lib/approval/chain';
import { standardFlow } from '@/lib/approval/flow/presets';
import type { FlowDef } from '@/lib/approval/flow/types';
import { STANDARD_ACCOUNT_CATEGORIES } from '@/lib/budget-codes/constants';
import type { MigratedForm } from './types';

// Batch 7: 預算申請單與預算變更申請單（第 1 條：預算申請和預算變更的簽核要 e 化）
// 支援部門預算與專案預算之新增編列（核准後自動建立或更新預算編號）與額度變更／追加減（核准後自動調整年度預算金額）。

export const BUDGET_REQUEST_KEY = 'budget-request';
export const BUDGET_CHANGE_KEY = 'budget-change';
export const BUDGET_PLAN_REQUEST_KEY = 'budget-plan-request';

export const BUDGET_SCOPES_OPTIONS = [
  { value: 'department', label: '部門預算表（2027 年度部門預算表）' },
  { value: 'project', label: '專案預算表（2027 年度營收.產品專案預算表）' },
] as const;

export const BUDGET_PLAN_SCOPE_OPTIONS = [
  { value: 'department', label: '部門預算（指定單一部門）' },
  { value: 'project', label: '專案預算（建立新專案）' },
] as const;

export const NEW_PROJECT_KIND_OPTIONS = [
  { value: 'product', label: '產品／研發專案' },
  { value: 'revenue', label: '客戶營收專案' },
] as const;

export type ReservedProjectCodeOption = {
  code: string;
  name: string;
  source: 'project' | 'historical' | 'submission';
  formNumber?: string;
};

export type NewProjectCodeCheckResult = {
  valid: boolean;
  status: 'empty' | 'format' | 'duplicate' | 'ok';
  normalized: string;
  message: string;
  conflict?: ReservedProjectCodeOption;
};

/**
 * 即時與後端共用的新專案代號唯一性與格式檢查：
 * 禁止與現有專案主檔、歷年專案紀錄（2020..2026）或簽核中／已核准之專案預算申請單重複。
 */
export function checkNewProjectCodeAvailability(
  rawCode: string,
  reserved: readonly ReservedProjectCodeOption[],
): NewProjectCodeCheckResult {
  const normalized = rawCode.trim().toUpperCase();
  if (!normalized) {
    return {
      valid: false,
      status: 'empty',
      normalized: '',
      message: '請輸入新專案代號（不可與過往專案重複）',
    };
  }
  if (normalized.length < 2) {
    return {
      valid: false,
      status: 'format',
      normalized,
      message: '專案代號至少需 2 碼英數字',
    };
  }
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(normalized)) {
    return {
      valid: false,
      status: 'format',
      normalized,
      message: '專案代號僅限英數字、連字號(-)或底線(_)，不可含空白或特殊符號',
    };
  }

  const conflict = reserved.find((r) => r.code.trim().toUpperCase() === normalized);
  if (conflict) {
    if (conflict.source === 'submission') {
      return {
        valid: false,
        status: 'duplicate',
        normalized,
        conflict,
        message: `專案代號重複：「${normalized}」已有預算申請單使用中（${conflict.formNumber || conflict.name}），請更換代號`,
      };
    }
    return {
      valid: false,
      status: 'duplicate',
      normalized,
      conflict,
      message: `專案代號重複：「${normalized}」已存在於過往／現有專案（${conflict.name}），請更換代號`,
    };
  }

  return {
    valid: true,
    status: 'ok',
    normalized,
    message: `代號「${normalized}」可用，未與過往專案重複`,
  };
}

export const BUDGET_CODE_PATTERN_OPTIONS = [
  { value: 'YEAR_UNIT_ITEM', label: '年度 + 單位代碼 + 會計科目代碼（如 116ADSE17）' },
  { value: 'YEAR_UNIT_ITEM_SEQ', label: '年度 + 單位代碼 + 會計科目代碼 + 項次序號（如 116ADSE1701）' },
  { value: 'YEAR_UNIT_SEQ', label: '年度 + 單位代碼 + 項次序號（如 116AD01）' },
  { value: 'UNIT_YEAR_ITEM', label: '單位代碼 + 年度 + 會計科目代碼（如 AD116SE17）' },
] as const;

export const BUDGET_CODE_SEPARATOR_OPTIONS = [
  { value: 'none', label: '無分隔符（如 116ADSE17）' },
  { value: 'hyphen', label: '連字號 -（如 116-AD-SE17）' },
  { value: 'underscore', label: '底線 _（如 116_AD_SE17）' },
] as const;

export const BUDGET_STANDARD_ITEM_CODE_OPTIONS = STANDARD_ACCOUNT_CATEGORIES.map((c) => ({
  value: c.itemCode,
  label: `${c.itemCode}｜${c.accountNumber} ${c.categoryName}`,
}));

export const BUDGET_CHANGE_TYPES = [
  { value: 'increase', label: '追加預算（調增）' },
  { value: 'decrease', label: '追減預算（調減）' },
  { value: 'reallocate', label: '預算流用／變更' },
] as const;

export const BUDGET_CATEGORIES = [
  ...STANDARD_ACCOUNT_CATEGORIES.map((c) => ({
    value: c.categoryName,
    label: `${c.itemCode}｜${c.accountNumber} ${c.categoryName}`,
  })),
  { value: '人事費(薪資、伙食、各項獎金)', label: 'SE01｜69000101 人事費(薪資、伙食、各項獎金)' },
  { value: '水電費', label: 'SE20｜69001001 水電費' },
  { value: '設備', label: '設備' },
  { value: '差旅費', label: '差旅費' },
  { value: '材料費', label: '材料費' },
  { value: '其他', label: '其他' },
] as const;

/**
 * 預算申請單簽核流程：申請單位主管 → 預算負責人（表單指定之預算負責人） → 總經理 → 超過 10 萬送董事長
 */
export const BUDGET_REQUEST_FLOW: FlowDef = {
  version: 1,
  options: { skipApplicant: true, skipFiler: true, collapseDuplicates: true, whenEmpty: 'auto_approve' },
  blocks: [
    {
      id: 'dept_manager',
      type: 'approver',
      label: '申請單位主管',
      source: { kind: 'department_manager', of: 'applicant', levelsUp: 0 },
      onUnresolved: 'block',
    },
    {
      id: 'budget_owner',
      type: 'approver',
      label: '預算負責人',
      source: { kind: 'form_party', party: 'field_employee', fieldId: 'ownerEmployeeId' },
      onUnresolved: 'block',
    },
    {
      id: 'general_manager',
      type: 'approver',
      label: '總經理',
      source: { kind: 'job_role', jobRole: 'general_manager', scope: 'company' },
      onUnresolved: 'block',
    },
    {
      id: 'amount_check',
      type: 'condition',
      label: '金額',
      branches: [
        {
          id: 'over_threshold',
          label: `合計超過 ${CHAIRMAN_THRESHOLD.toLocaleString('en-US')} 元`,
          when: { field: 'items', op: 'gt', value: CHAIRMAN_THRESHOLD },
          blocks: [
            {
              id: 'chairman',
              type: 'approver',
              label: '董事長',
              source: { kind: 'job_role', jobRole: 'chairman', scope: 'company' },
              onUnresolved: 'block',
            },
          ],
        },
      ],
      otherwise: { label: '其他', blocks: [] },
    },
  ],
};

export const BUDGET_REQUEST_FORM: MigratedForm = {
  key: BUDGET_REQUEST_KEY,
  name: '預算申請單',
  description: '年度或新增部門／專案預算編列',
  categoryKey: 'procurement',
  numberPrefix: 'BA',
  sortOrder: 5,
  legacyFormType: 'budget_request',
  schema: {
    version: 1,
    onBehalf: true,
    sections: [
      {
        id: 'basic',
        title: '預算編列基本資料',
        description: '',
        fields: [
          {
            id: 'fiscalYear',
            type: 'text',
            label: '預算年度',
            help: '例：116',
            required: true,
            width: 1,
            maxLength: 20,
            format: 'plain',
            default: '116',
            showInHeader: true,
          },
          {
            id: 'budgetScope',
            type: 'radio',
            label: '預算歸屬類型',
            required: true,
            width: 1,
            showInHeader: true,
            options: [...BUDGET_SCOPES_OPTIONS],
            default: 'department',
          },
          {
            id: 'targetDepartmentId',
            type: 'department',
            label: '歸屬部門',
            required: false,
            requiredWhen: { field: 'budgetScope', op: 'eq', value: 'department' },
            visibleWhen: { field: 'budgetScope', op: 'eq', value: 'department' },
            width: 2,
            showInHeader: true,
          },
          {
            id: 'targetProjectId',
            type: 'project',
            label: '歸屬專案',
            required: false,
            requiredWhen: { field: 'budgetScope', op: 'eq', value: 'project' },
            visibleWhen: { field: 'budgetScope', op: 'eq', value: 'project' },
            width: 2,
            showInHeader: true,
            semantic: 'project',
          },
          {
            id: 'ownerEmployeeId',
            type: 'employee',
            label: '預算負責人',
            help: '自動納入簽核',
            required: true,
            width: 2,
            showInHeader: true,
          },
        ],
      },
      {
        id: 'itemsSection',
        title: '',
        description: '',
        fields: [
          {
            id: 'items',
            type: 'table',
            label: '預算編列明細',
            required: true,
            width: 4,
            semantic: 'amount',
            minRows: 1,
            maxRows: 50,
            totalColumn: 'annualBudgetAmount',
            columns: [
              { id: 'code', label: '預算編號', type: 'text', required: true, unique: true, maxLength: 50 },
              {
                id: 'category',
                label: '會計科目／預算類別',
                type: 'select',
                required: true,
                options: [...BUDGET_CATEGORIES],
                default: '雜項購置',
              },
              { id: 'itemCode', label: '科目代碼', type: 'text', required: false, maxLength: 20 },
              { id: 'accountNumber', label: '會計科目編號', type: 'text', required: false, maxLength: 20 },
              { id: 'prevApprovedBudget', label: '去年核定預算(A)', type: 'money', required: false, min: 0 },
              { id: 'prevActualAmount', label: '去年實際執行數(B)', type: 'money', required: false, min: 0 },
              { id: 'm1', label: '1月', type: 'money', required: false, min: 0 },
              { id: 'm2', label: '2月', type: 'money', required: false, min: 0 },
              { id: 'm3', label: '3月', type: 'money', required: false, min: 0 },
              { id: 'm4', label: '4月', type: 'money', required: false, min: 0 },
              { id: 'm5', label: '5月', type: 'money', required: false, min: 0 },
              { id: 'm6', label: '6月', type: 'money', required: false, min: 0 },
              { id: 'm7', label: '7月', type: 'money', required: false, min: 0 },
              { id: 'm8', label: '8月', type: 'money', required: false, min: 0 },
              { id: 'm9', label: '9月', type: 'money', required: false, min: 0 },
              { id: 'm10', label: '10月', type: 'money', required: false, min: 0 },
              { id: 'm11', label: '11月', type: 'money', required: false, min: 0 },
              { id: 'm12', label: '12月', type: 'money', required: false, min: 0 },
              { id: 'annualBudgetAmount', label: '全年預算合計(C)', type: 'money', required: true, min: 0 },
              { id: 'annualExpenseAmount', label: '部門費用預算合計(未稅/權責)', type: 'money', required: false, min: 0 },
              { id: 'expenseMonthsJson', label: '部門費用1-12月(未稅)', type: 'text', required: false, maxLength: 2000 },
              { id: 'subItemsJson', label: '各項費用明細(If Any)', type: 'text', required: false, maxLength: 10000 },
              { id: 'headcountJson', label: '預計部門人數(1-12月)', type: 'text', required: false, maxLength: 500 },
              { id: 'description', label: '編列說明／差異原因分析', type: 'text', required: true, maxLength: 500 },
              { id: 'rowOrigin', label: '科目來源', type: 'text', required: false, maxLength: 30 },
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
            label: '預算計畫書或相關附件',
            help: '',
            required: false,
            width: 4,
            maxFiles: 10,
          },
        ],
      },
    ],
  },
  flow: BUDGET_REQUEST_FLOW,
};

export const BUDGET_CHANGE_FORM: MigratedForm = {
  key: BUDGET_CHANGE_KEY,
  name: '預算變更申請單',
  description: '預算追加、追減或流用申請',
  categoryKey: 'procurement',
  numberPrefix: 'BC',
  sortOrder: 6,
  legacyFormType: 'budget_change',
  schema: {
    version: 1,
    onBehalf: true,
    sections: [
      {
        id: 'changeInfo',
        title: '預算變更內容',
        description: '',
        fields: [
          {
            id: 'budgetCodeId',
            type: 'budget_code',
            label: '變更目標預算編號',
            help: '',
            required: true,
            width: 2,
            showInHeader: true,
            semantic: 'budget_code',
          },
          {
            id: 'changeType',
            type: 'radio',
            label: '變更類型',
            required: true,
            width: 2,
            showInHeader: true,
            options: [...BUDGET_CHANGE_TYPES],
            default: 'increase',
          },
          {
            id: 'sourceBudgetCodeId',
            type: 'budget_code',
            label: '流用來源預算編號（轉出）',
            help: '流用時必填（核准後扣除此科目額度）',
            required: false,
            requiredWhen: { field: 'changeType', op: 'eq', value: 'reallocate' },
            visibleWhen: { field: 'changeType', op: 'eq', value: 'reallocate' },
            width: 2,
            showInHeader: true,
          },
          {
            id: 'currentBudgetAmount',
            type: 'money',
            label: '原核定預算金額',
            help: '',
            required: true,
            width: 1,
          },
          {
            id: 'changeAmount',
            type: 'money',
            label: '本次變更（追加／追減／流用）金額',
            help: '逾 10 萬加簽董事長',
            required: true,
            width: 1,
            showInHeader: true,
            semantic: 'amount',
          },
          {
            id: 'newBudgetAmount',
            type: 'money',
            label: '變更後預算總額',
            help: '',
            required: true,
            width: 2,
            showInHeader: true,
          },
          {
            id: 'reason',
            type: 'textarea',
            label: '變更原因與影響說明',
            required: true,
            width: 4,
            maxLength: 2000,
            rows: 3,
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
            label: '相關佐證附件',
            required: false,
            width: 4,
            maxFiles: 10,
          },
        ],
      },
    ],
  },
  flow: standardFlow({ amountField: 'changeAmount', budgetField: 'budgetCodeId' }),
};

export const BUDGET_PLAN_REQUEST_FORM: MigratedForm = {
  key: BUDGET_PLAN_REQUEST_KEY,
  name: '預算申請單',
  description: '新增或調整部門／專案預算',
  categoryKey: 'budget',
  numberPrefix: 'BP',
  sortOrder: 1,
  legacyFormType: 'budget_plan_request',
  schema: {
    version: 1,
    onBehalf: true,
    sections: [
      {
        id: 'basic',
        title: '預算範圍、年度與代碼組成格式',
        description: '',
        fields: [
          {
            id: 'budgetScope',
            type: 'radio',
            label: '預算歸屬類型',
            required: true,
            width: 2,
            showInHeader: true,
            options: [...BUDGET_PLAN_SCOPE_OPTIONS],
            default: 'department',
          },
          {
            id: 'fiscalYear',
            type: 'text',
            label: '預算年度',
            help: '民國年（如 116）',
            required: true,
            width: 2,
            maxLength: 20,
            format: 'plain',
            default: '116',
            showInHeader: true,
          },
          {
            id: 'targetDepartmentId',
            type: 'department',
            label: '歸屬部門',
            required: false,
            requiredWhen: { field: 'budgetScope', op: 'eq', value: 'department' },
            visibleWhen: { field: 'budgetScope', op: 'eq', value: 'department' },
            width: 2,
            showInHeader: true,
          },
          {
            id: 'newProjectCode',
            type: 'text',
            label: '建立專案代號',
            required: false,
            requiredWhen: { field: 'budgetScope', op: 'eq', value: 'project' },
            visibleWhen: { field: 'budgetScope', op: 'eq', value: 'project' },
            width: 1,
            maxLength: 32,
            format: 'plain',
            showInHeader: true,
          },
          {
            id: 'newProjectName',
            type: 'text',
            label: '新專案名稱',
            required: false,
            requiredWhen: { field: 'budgetScope', op: 'eq', value: 'project' },
            visibleWhen: { field: 'budgetScope', op: 'eq', value: 'project' },
            width: 2,
            maxLength: 120,
            showInHeader: true,
          },
          {
            id: 'newProjectKind',
            type: 'select',
            label: '專案性質',
            required: false,
            requiredWhen: { field: 'budgetScope', op: 'eq', value: 'project' },
            visibleWhen: { field: 'budgetScope', op: 'eq', value: 'project' },
            width: 1,
            options: [...NEW_PROJECT_KIND_OPTIONS],
            default: 'product',
            showInHeader: true,
          },
          {
            id: 'ownerEmployeeId',
            type: 'employee',
            label: '預算負責人',
            help: '自動納入簽核',
            required: true,
            width: 2,
            showInHeader: true,
          },
          {
            id: 'planTitle',
            type: 'text',
            label: '預算申請名稱',
            help: '',
            required: true,
            width: 4,
            maxLength: 200,
            showInHeader: true,
          },
          {
            id: 'codePattern',
            type: 'select',
            label: '代碼組成結構',
            required: true,
            width: 2,
            options: [...BUDGET_CODE_PATTERN_OPTIONS],
            default: 'YEAR_UNIT_ITEM',
          },
          {
            id: 'codeSeparator',
            type: 'select',
            label: '區段分隔符號',
            required: true,
            width: 1,
            options: [...BUDGET_CODE_SEPARATOR_OPTIONS],
            default: 'none',
          },
          {
            id: 'codePrefix',
            type: 'text',
            label: '自訂代碼前綴',
            required: false,
            width: 1,
            maxLength: 16,
            format: 'plain',
          },
          {
            id: 'reason',
            type: 'textarea',
            label: '申請事由與規劃說明',
            help: '',
            required: false,
            width: 4,
            maxLength: 2000,
            rows: 2,
          },
        ],
      },
      {
        id: 'itemsSection',
        title: '會計科目組合與預算編列明細',
        description: '',
        fields: [
          {
            id: 'items',
            type: 'table',
            label: '會計科目預算明細',
            required: true,
            width: 4,
            semantic: 'amount',
            minRows: 1,
            maxRows: 50,
            totalColumn: 'annualBudgetAmount',
            columns: [
              { id: 'code', label: '展開後唯一預算代碼', type: 'text', required: true, unique: true, maxLength: 50 },
              {
                id: 'itemCode',
                label: '標準科目代碼',
                type: 'select',
                required: true,
                options: [...BUDGET_STANDARD_ITEM_CODE_OPTIONS],
                default: 'SE17',
              },
              { id: 'accountNumber', label: '會計科目編號', type: 'text', required: false, maxLength: 20 },
              { id: 'category', label: '預算項次名目（科目名稱）', type: 'text', required: true, maxLength: 100 },
              { id: 'annualBudgetAmount', label: '申請年度預算金額', type: 'money', required: true, min: 1 },
              { id: 'description', label: '科目定義與用途說明', type: 'text', required: true, maxLength: 500 },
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
            label: '預算計畫書或相關佐證附件',
            help: '',
            required: false,
            width: 4,
            maxFiles: 10,
          },
        ],
      },
    ],
  },
  flow: BUDGET_REQUEST_FLOW,
};

export const BUDGET_FORMS: MigratedForm[] = [
  BUDGET_REQUEST_FORM,
  BUDGET_CHANGE_FORM,
  BUDGET_PLAN_REQUEST_FORM,
];
