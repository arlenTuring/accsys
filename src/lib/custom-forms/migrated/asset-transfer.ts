import type { ApproverBlock, FlowDef } from '@/lib/approval/flow/types';
import {
  ASSET_REGISTER_LINK,
  ASSET_TRANSFER_TYPE_LABELS,
  ASSET_TRANSFER_TYPES,
  MAX_ASSET_TRANSFER_LINES,
  MAX_LOCATION_LENGTH,
} from '@/lib/asset-transfers/constants';
import type { MigratedForm } from './types';

// Batch 4: 資產異動申請單. Field ids follow the hard-coded form's input; the
// register link does what its service did (lock and check the assets, one
// pending form per asset, custodian coverage, write the register on approval).
// Flow: custodians, then their unit managers (manager of each custodian's
// department); when every unit manager is the applicant, 總經理 (or 董事長
// when the applicant is the 總經理) signs as well.

const INSTRUCTIONS = `1. 類型：保管人異動／借出（附外部證明）／合併（<8萬裝車不拆）／出售／報廢（保留待管理部處理）。
2. 請核對財產編號並於異動 7 工作日內送單；標籤損毀請洽總務補發。
3. 清冊：${ASSET_REGISTER_LINK.url}`;

/** 尚未在公告管理儲存固定公告前，表單顯示的預設說明。 */
export const ASSET_TRANSFER_GUIDE = { fieldId: 'instructions', title: '資產異動單填表說明', body: INSTRUCTIONS };

const typeOptions = ASSET_TRANSFER_TYPES.map((t) => ({ value: t, label: ASSET_TRANSFER_TYPE_LABELS[t] }));
const MANAGERS = ['original_manager', 'new_manager', 'other_manager'];
const otherFilled = { field: 'otherCustodianEmployeeId', op: 'filled' as const };
const NON_CUSTODIAN_TYPES = ['lend', 'merge', 'sell', 'scrap', 'other'] as const;
const requiresGmCondition = {
  any: NON_CUSTODIAN_TYPES.map((value) => ({ field: 'transferTypes', op: 'contains' as const, value })),
};

const approver = (id: string, label: string, source: ApproverBlock['source'], extra: Partial<ApproverBlock> = {}): ApproverBlock => ({
  id,
  type: 'approver',
  label,
  source,
  onUnresolved: 'block',
  ...extra,
});
const custodian = (id: string, label: string, fieldId: string) => approver(id, label, { kind: 'form_party', party: 'field_employee', fieldId });
const unitManager = (id: string, label: string, fieldId: string) => approver(id, label, { kind: 'department_manager', of: 'field', fieldId, levelsUp: 0 });
const onlyWithOther = (id: string, label: string, block: ApproverBlock): FlowDef['blocks'][number] => ({
  id,
  type: 'condition',
  label,
  branches: [{ id: `${id}_yes`, label: '有填其他保管人', when: otherFilled, blocks: [block] }],
  otherwise: { label: '沒有其他保管人', blocks: [] },
});

/**
 * 資產異動的兩種流程（第 36、37 條）：
 * 1. 保管人異動（移轉／調撥）：原保管人 → 原保管單位主管 → 新保管人 → 新保管單位主管（若有其他保管人則一併簽核），若單位主管皆為申請人則自動升級至總經理／董事長。
 * 2. 借出、合併、出售、報廢、其他（處分）：原保管人 → 新保管人 → 原保管單位主管 → 新保管單位主管 → 總經理（簽至總經理）。
 */
export const ASSET_TRANSFER_FLOW: FlowDef = {
  version: 1,
  options: { skipApplicant: true, skipFiler: true, collapseDuplicates: true, whenEmpty: 'block' },
  blocks: [
    {
      id: 'transfer_flow_mode',
      type: 'condition',
      label: '異動類型流程分流',
      branches: [
        {
          id: 'disposal_or_lend_flow',
          label: '借出／合併／出售／報廢／其他（需簽至總經理）',
          when: requiresGmCondition,
          blocks: [
            custodian('disposal_original_custodian', '原保管人', 'originalCustodianEmployeeId'),
            custodian('disposal_new_custodian', '新保管人', 'newCustodianEmployeeId'),
            onlyWithOther('disposal_has_other_custodian', '其他保管人', custodian('disposal_other_custodian', '其他保管人', 'otherCustodianEmployeeId')),
            unitManager('disposal_original_manager', '原保管單位主管', 'originalCustodianEmployeeId'),
            unitManager('disposal_new_manager', '新保管單位主管', 'newCustodianEmployeeId'),
            onlyWithOther('disposal_has_other_manager', '其他保管單位主管', unitManager('disposal_other_manager', '其他保管單位主管', 'otherCustodianEmployeeId')),
            // ISS-039: 處分類異動加入總務關；未設定 general_affairs 職務時 skip（請於組織設定綁定總務）
            approver('disposal_general_affairs', '總務', { kind: 'job_role', jobRole: 'general_affairs', scope: 'company' }, { onUnresolved: 'skip' }),
            approver('disposal_general_manager', '總經理', { kind: 'job_role', jobRole: 'general_manager', scope: 'company' }),
            approver('disposal_chairman', '董事長', { kind: 'job_role', jobRole: 'chairman', scope: 'company' }, {
              fallbackFor: ['disposal_original_manager', 'disposal_new_manager', 'disposal_other_manager', 'disposal_general_affairs', 'disposal_general_manager'],
            }),
          ],
        },
      ],
      otherwise: {
        label: '單純保管人異動（移轉／調撥）',
        blocks: [
          custodian('original_custodian', '原保管人', 'originalCustodianEmployeeId'),
          unitManager('original_manager', '原保管單位主管', 'originalCustodianEmployeeId'),
          custodian('new_custodian', '新保管人', 'newCustodianEmployeeId'),
          unitManager('new_manager', '新保管單位主管', 'newCustodianEmployeeId'),
          onlyWithOther('has_other_custodian', '其他保管人', custodian('other_custodian', '其他保管人', 'otherCustodianEmployeeId')),
          onlyWithOther('has_other_manager', '其他保管單位主管', unitManager('other_manager', '其他保管單位主管', 'otherCustodianEmployeeId')),
          // ISS-039: 規格總務關；組織需綁定 job_role=general_affairs，未綁定則 skip 以免鎖死流程
          approver('general_affairs', '總務', { kind: 'job_role', jobRole: 'general_affairs', scope: 'company' }, { onUnresolved: 'skip' }),
          approver('general_manager', '總經理', { kind: 'job_role', jobRole: 'general_manager', scope: 'company' }, { onUnresolved: 'skip', fallbackFor: [...MANAGERS, 'general_affairs'] }),
          approver('chairman', '董事長', { kind: 'job_role', jobRole: 'chairman', scope: 'company' }, { fallbackFor: [...MANAGERS, 'general_affairs', 'general_manager'] }),
        ],
      },
    },
  ],
};

const PARTY_HINT = '部門主管自動納入簽核';

export const ASSET_TRANSFER_FORM: MigratedForm = {
  key: 'asset-transfer',
  name: '資產異動申請單',
  description: '保管異動、借出、出售或報廢',
  categoryKey: 'asset',
  numberPrefix: 'AT',
  sortOrder: 1,
  legacyFormType: 'asset_transfer',
  schema: {
    version: 1,
    assetRegister: {
      table: 'items',
      columns: { asset: 'assetId', reason: 'reason', newCustodian: 'newCustodianEmployeeId', newLocation: 'newLocation' },
      custodians: { original: 'originalCustodianEmployeeId', new: 'newCustodianEmployeeId', other: 'otherCustodianEmployeeId' },
    },
    sections: [
      {
        id: 'guide',
        title: '',
        description: '',
        fields: [{ id: ASSET_TRANSFER_GUIDE.fieldId, type: 'notice', label: ASSET_TRANSFER_GUIDE.title, width: 4, text: ASSET_TRANSFER_GUIDE.body }],
      },
      {
        id: 'usage',
        title: '使用單位',
        description: '',
        fields: [
          { id: 'useDepartmentId', type: 'department', label: '使用部門', required: true, width: 2, showInHeader: true },
          { id: 'useBudgetCodeId', type: 'budget_code', label: '使用專案/客戶名稱', required: true, width: 2 },
          {
            id: 'transferTypes',
            type: 'checkboxes',
            label: '異動說明 (可複選)',
            required: true,
            width: 2,
            showInHeader: true,
            options: typeOptions.map((o) => (o.value === 'other' ? { ...o, label: '其他（填備註）' } : o)),
            minSelected: 1,
            maxSelected: null,
          },
          {
            id: 'remark',
            type: 'textarea',
            label: '備註',
            help: '選「其他」必填',
            width: 2,
            maxLength: 1000,
            rows: 4,
            requiredWhen: { field: 'transferTypes', op: 'contains', value: 'other' },
          },
        ],
      },
      {
        id: 'assets',
        title: '申請資料',
        description: '',
        fields: [
          {
            id: 'items',
            type: 'table',
            label: '財產明細',
            required: true,
            width: 4,
            minRows: 1,
            maxRows: MAX_ASSET_TRANSFER_LINES,
            totalColumn: null,
            columns: [
              { id: 'assetId', label: '財產編號', type: 'asset', required: true, unique: true },
              { id: 'reason', label: '異動原因', type: 'select', required: true, options: typeOptions, pickFrom: { field: 'transferTypes', coverAll: true } },
              { id: 'newCustodianEmployeeId', label: '新保管人員', type: 'employee', required: true },
              { id: 'newLocation', label: '新保管地點', type: 'text', required: true, maxLength: MAX_LOCATION_LENGTH },
            ],
          },
        ],
      },
      {
        id: 'parties',
        title: '保管人',
        description: PARTY_HINT,
        fields: [
          { id: 'originalCustodianEmployeeId', type: 'employee', label: '原保管人', help: '', required: true, width: 1 },
          {
            id: 'newCustodianEmployeeId',
            type: 'employee',
            label: '新保管人',
            help: '未異動保管人請填原保管人',
            required: true,
            width: 1,
          },
          { id: 'otherCustodianEmployeeId', type: 'employee', label: '其他保管人', help: '', width: 2 },
        ],
      },
      {
        id: 'files',
        title: '資產照片與附件',
        description: '',
        fields: [
          {
            id: 'attachments',
            type: 'attachments',
            label: '資產照片與其他附件',
            help: '需拍到財產編號與完整外觀（外借另附證明）',
            required: true,
            width: 4,
          },
        ],
      },
    ],
  },
  flow: ASSET_TRANSFER_FLOW,
};
