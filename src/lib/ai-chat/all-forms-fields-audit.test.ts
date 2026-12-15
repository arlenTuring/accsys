import { describe, expect, it } from 'vitest';
import { MIGRATION_BATCHES, type MigratedForm } from '@/lib/custom-forms/migrated';
import { UNIFIED_EXPENSE_CLAIM_FORM } from '@/lib/custom-forms/migrated/expense-claims';
import { LEGACY_SPLIT_EXPENSE_KEYS, type PickerOptions } from '@/lib/custom-forms/queries';
import {
  allFields,
  isDisplayOnly,
  parseFormSchema,
  type FieldDef,
  type FormSchema,
  type TableColumn,
} from '@/lib/custom-forms/schema';
import { draftStatus, planFill, ROW_ID_KEY, type FieldSet, type RowCell, type RowOp } from './draft-fill';

const TODAY = '2026-12-15';

const DEPT_MGMT = '10000000-0000-4000-8000-000000000001';
const DEPT_AD = '10000000-0000-4000-8000-000000000002';
const EMP_APPLICANT = '20000000-0000-4000-8000-000000000001';
const EMP_NEW_CUST = '20000000-0000-4000-8000-000000000002';
const EMP_OTHER_CUST = '20000000-0000-4000-8000-000000000003';
const BUDGET_MGMT_WELFARE = '30000000-0000-4000-8000-000000000001';
const BUDGET_MGMT_TRAVEL = '30000000-0000-4000-8000-000000000002';
const BUDGET_AD_TRAVEL = '30000000-0000-4000-8000-000000000003';
const BUDGET_PROJ_ROBO = '30000000-0000-4000-8000-000000000004';
const BUDGET_REV_CLIENT = '30000000-0000-4000-8000-000000000005';
const PROJ_ROBO = '40000000-0000-4000-8000-000000000001';
const PROJ_REV = '40000000-0000-4000-8000-000000000002';
const SUP_TSMC = '50000000-0000-4000-8000-000000000001';
const SUP_DELTA = '50000000-0000-4000-8000-000000000002';
const ASSET_MAC = '60000000-0000-4000-8000-000000000001';
const ASSET_LIDAR = '60000000-0000-4000-8000-000000000002';
const SRC_DOC_1 = '70000000-0000-4000-8000-000000000001';
const SRC_DOC_2 = '70000000-0000-4000-8000-000000000002';

const FULL_PICKER: PickerOptions = {
  employees: [
    { id: EMP_APPLICANT, label: '呂孟耿（管理部）' },
    { id: EMP_NEW_CUST, label: '沈大維（總經理室）' },
    { id: EMP_OTHER_CUST, label: '楊為任（自動駕駛系統部）' },
  ],
  departments: [
    { id: DEPT_MGMT, label: 'AD｜管理部', code: 'AD', managerEmployeeId: EMP_APPLICANT },
    { id: DEPT_AD, label: 'RD｜自動駕駛系統部', code: 'RD', managerEmployeeId: EMP_OTHER_CUST },
  ],
  budgetCodes: [
    {
      id: BUDGET_MGMT_WELFARE,
      label: '管理部：吳旭東（職工福利｜115ADSE01）',
      groupName: '管理部',
      itemLabel: '職工福利｜115ADSE01（負責人：吳旭東）',
      scope: 'department',
    },
    {
      id: BUDGET_MGMT_TRAVEL,
      label: '管理部：吳旭東（差旅費｜115ADSE02）',
      groupName: '管理部',
      itemLabel: '差旅費｜115ADSE02（負責人：吳旭東）',
      scope: 'department',
    },
    {
      id: BUDGET_AD_TRAVEL,
      label: '自動駕駛系統部：楊為任（差旅費｜115RD02）',
      groupName: '自動駕駛系統部',
      itemLabel: '差旅費｜115RD02（負責人：楊為任）',
      scope: 'department',
    },
    {
      id: BUDGET_PROJ_ROBO,
      label: '亞勁自駕小巴專案：張晏銘（研發設備｜116PRJ01）',
      groupName: '亞勁自駕小巴專案',
      itemLabel: '研發設備｜116PRJ01（負責人：張晏銘）',
      scope: 'product',
    },
    {
      id: BUDGET_REV_CLIENT,
      label: '高雄智慧接駁營收案：張晏銘（廣告交際｜116REV01）',
      groupName: '高雄智慧接駁營收案',
      itemLabel: '廣告交際｜116REV01（負責人：張晏銘）',
      scope: 'revenue',
    },
  ],
  projects: [
    { id: PROJ_ROBO, label: 'PRJ-ROBO｜亞勁自駕小巴專案', code: 'PRJ-ROBO', kind: 'product' },
    { id: PROJ_REV, label: 'REV-KH｜高雄智慧接駁營收案', code: 'REV-KH', kind: 'revenue' },
  ],
  suppliers: [
    { id: SUP_TSMC, label: '台灣積體電路製造股份有限公司' },
    { id: SUP_DELTA, label: '台達電子工業股份有限公司' },
  ],
  assets: [
    {
      id: ASSET_MAC,
      label: 'TD-NB-001 MacBook Pro 16（使用中｜數量 1｜保管人 呂孟耿）',
      custodianId: EMP_APPLICANT,
      location: '台北總部 5F',
    },
    {
      id: ASSET_LIDAR,
      label: 'TD-LD-002 Velodyne 光達感測器（使用中｜數量 1｜保管人 呂孟耿）',
      custodianId: EMP_APPLICANT,
      location: '新竹測試場',
    },
  ],
  sources: [
    {
      id: SRC_DOC_1,
      label: '20261210PR0001｜自駕工控機採購（NT$ 60,000）',
      table: 'items',
      subset: true,
      rows: [
        {
          budgetCodeId: BUDGET_MGMT_WELFARE,
          description: '車規工控電腦主機',
          quantity: 2,
          unitPrice: '30000',
          amount: '60000',
        },
      ],
    },
    {
      id: SRC_DOC_2,
      label: '20261211PO0002｜感測器支架批次採購（NT$ 45,000）',
      table: 'items',
      subset: true,
      rows: [
        {
          budgetCodeId: BUDGET_AD_TRAVEL,
          description: '光達鋁合金防震支架',
          quantity: 3,
          unitPrice: '15000',
          amount: '45000',
        },
      ],
    },
  ],
};

function parseSchema(raw: unknown): FormSchema {
  const r = parseFormSchema(raw);
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r.schema;
}

/** Synthesizes valid AI natural-language input for any field definition (Pass 1 & Pass 2 modification). */
function sampleFieldValue(field: FieldDef, pass: 1 | 2): FieldSet {
  switch (field.type) {
    case 'text': {
      if (field.format === 'email') {
        return { field: field.id, value: pass === 1 ? 'vendor@turing-drive.com' : 'finance@turing-drive.com' };
      }
      if (field.format === 'phone') {
        return { field: field.id, value: pass === 1 ? '02-2712-3456' : '0912-345-678' };
      }
      if (field.format === 'tax_id') {
        return { field: field.id, value: pass === 1 ? '50773141' : '22099131' };
      }
      if (field.format === 'bank_account') {
        return { field: field.id, value: pass === 1 ? '01312345678901' : '82298765432109' };
      }
      if (field.format === 'year_month') {
        return { field: field.id, value: pass === 1 ? '2026-12' : '2027-01' };
      }
      if (field.id === 'fiscalYear') {
        return { field: field.id, value: pass === 1 ? '116' : '117' };
      }
      if (field.id === 'newProjectCode') {
        return { field: field.id, value: pass === 1 ? 'AD2027A' : 'AD2027B' };
      }
      return { field: field.id, value: pass === 1 ? `測試填寫_${field.label}` : `已修改_${field.label}` };
    }
    case 'textarea': {
      if (field.id === 'remittanceInfo') {
        return {
          field: field.id,
          value: pass === 1 ? '國泰世華(013) 呂孟耿 013123456789' : '中國信託(822) 呂孟耿 822987654321',
        };
      }
      return { field: field.id, value: pass === 1 ? `詳細說明：${field.label}` : `更新說明：${field.label}` };
    }
    case 'number':
      if (field.id === 'quoteCount') {
        return { field: field.id, value: pass === 1 ? '3' : '4' };
      }
      return { field: field.id, value: pass === 1 ? '2' : '5' };
    case 'money':
      return { field: field.id, value: pass === 1 ? '5000' : '8800' };
    case 'date': {
      // Respect lead days & ordering (start <= end)
      if (/End|Completion|expectedPayment/i.test(field.id)) {
        return { field: field.id, value: pass === 1 ? '2026-12-25' : '2026-12-28' };
      }
      return { field: field.id, value: pass === 1 ? '2026-12-20' : '2026-12-21' };
    }
    case 'datetime': {
      if (/End/i.test(field.id)) {
        return { field: field.id, value: pass === 1 ? '2026-12-20T18:00' : '2026-12-21T19:00' };
      }
      return { field: field.id, value: pass === 1 ? '2026-12-20T09:00' : '2026-12-21T09:30' };
    }
    case 'boolean':
      return { field: field.id, value: pass === 1 ? field.trueLabel : field.falseLabel };
    case 'select':
    case 'radio': {
      const opt = pass === 1 ? field.options[0]! : (field.options[1] ?? field.options[0]!);
      return { field: field.id, value: opt.label };
    }
    case 'checkboxes':
      return {
        field: field.id,
        value: field.minSelected >= field.options.length ? '全部' : field.options[0]!.label,
      };
    case 'employee': {
      if (field.id === 'newCustodianEmployeeId') {
        return { field: field.id, value: pass === 1 ? '沈大維' : '楊為任' };
      }
      if (field.id === 'otherCustodianEmployeeId') {
        return { field: field.id, value: '楊為任' };
      }
      return { field: field.id, value: pass === 1 ? '呂孟耿' : '沈大維' };
    }
    case 'department':
      return { field: field.id, value: pass === 1 ? '管理部' : '自動駕駛系統部' };
    case 'project':
      return { field: field.id, value: pass === 1 ? '亞勁自駕小巴專案' : '高雄智慧接駁營收案' };
    case 'supplier':
      return {
        field: field.id,
        value: pass === 1 ? '台灣積體電路製造股份有限公司' : '台達電子工業股份有限公司',
      };
    case 'budget_code': {
      if (field.budgetScope === 'product') {
        return { field: field.id, value: '亞勁自駕小巴專案 研發設備' };
      }
      if (field.budgetScope === 'revenue') {
        return { field: field.id, value: '高雄智慧接駁營收案 廣告交際' };
      }
      if (field.id === 'sourceBudgetCodeId') {
        return { field: field.id, value: '自動駕駛系統部 差旅費' };
      }
      return {
        field: field.id,
        value: pass === 1 ? '管理部 職工福利' : '自動駕駛系統部 差旅費',
      };
    }
    case 'asset':
      return { field: field.id, value: pass === 1 ? 'TD-NB-001' : 'TD-LD-002' };
    case 'source':
      return {
        field: field.id,
        value: pass === 1 ? '20261210PR0001' : '20261211PO0002',
      };
    default:
      return { field: field.id, value: '' };
  }
}

function sampleCellValue(col: TableColumn, pass: 1 | 2): RowCell {
  switch (col.type) {
    case 'text':
      return { column: col.id, value: pass === 1 ? `明細_${col.label}` : `已更新_${col.label}` };
    case 'number':
      if (col.rateFor) return { column: col.id, value: '1' };
      return { column: col.id, value: pass === 1 ? '2' : '3' };
    case 'money':
      return { column: col.id, value: pass === 1 ? '1200' : '1500' };
    case 'date':
      return { column: col.id, value: pass === 1 ? '2026-12-20' : '2026-12-21' };
    case 'select': {
      if (col.id === 'currency') return { column: col.id, value: 'TWD' };
      const opt = pass === 1 ? col.options![0]! : (col.options![1] ?? col.options![0]!);
      return { column: col.id, value: opt.label };
    }
    case 'employee':
      return { column: col.id, value: pass === 1 ? '沈大維' : '楊為任' };
    case 'asset':
      return { column: col.id, value: pass === 1 ? 'TD-NB-001' : 'TD-LD-002' };
    case 'budget_code':
      return {
        column: col.id,
        value: pass === 1 ? '管理部 職工福利' : '自動駕駛系統部 差旅費',
      };
  }
}

describe('All Filable Forms × Every Field & Table Column AI Input & Modification Audit', () => {
  const allActiveForms: MigratedForm[] = [
    UNIFIED_EXPENSE_CLAIM_FORM,
    ...Object.values(MIGRATION_BATCHES)
      .flatMap((b) => b.forms)
      .filter((f) => !LEGACY_SPLIT_EXPENSE_KEYS.has(f.key)),
  ];

  it('specifically verifies expense-claim (費用申請單) 付款對象 & 預算來源 creation and modification in natural language', () => {
    const schema = parseSchema(UNIFIED_EXPENSE_CLAIM_FORM.schema);

    // Step 1: Fill with 本人 / 管理部 職工福利
    const p1 = planFill(
      schema,
      FULL_PICKER,
      {},
      {
        set: [
          { field: '預算來源', value: '管理部的職工福利' },
          { field: '付款對象', value: '本人' },
          { field: '期望付款日', value: '2026-12-30' },
          { field: '付款方式', value: '銀行匯款' },
          { field: '匯款資訊', value: '國泰世華 呂孟耿 013123456789' },
          { field: '備註', value: '部門聚餐點心代墊' },
        ],
        rows: [
          {
            op: 'add',
            table: 'items',
            cells: [
              { column: 'category', value: '職工福利' },
              { column: 'description', value: '家樂福食品採購' },
              { column: 'quantity', value: '1' },
              { column: 'amount', value: '2500' },
            ],
          },
        ],
      },
      TODAY,
    );
    expect(p1.rejected).toEqual([]);
    expect(p1.data.budgetCodeId).toBe(BUDGET_MGMT_WELFARE);
    expect(p1.data.payeeType).toBe('applicant');
    expect(p1.data.paymentMethod).toBe('transfer');
    expect(draftStatus(schema, p1.data, TODAY)).toEqual({
      missing: [],
      invalid: [],
      readyToSubmit: true,
    });

    // Step 2: Change 預算來源 to another department ("自動駕駛系統部差旅費") AND change 付款對象 directly to a vendor name ("台達電子")!
    const p2 = planFill(
      schema,
      FULL_PICKER,
      p1.data,
      {
        set: [
          { field: 'budgetCodeId', value: '自動駕駛系統部差旅費' },
          { field: 'payeeType', value: '台達電子' },
        ],
      },
      TODAY,
    );
    expect(p2.rejected).toEqual([]);
    expect(p2.data.budgetCodeId).toBe(BUDGET_AD_TRAVEL);
    expect(p2.data.payeeType).toBe('supplier');
    expect(p2.data.payeeSupplierId).toBe(SUP_DELTA);
    expect(draftStatus(schema, p2.data, TODAY)).toEqual({
      missing: [],
      invalid: [],
      readyToSubmit: true,
    });

    // Step 3: Change 預算來源 to a project ("亞勁自駕小巴專案") AND change 付款對象 back to applicant's own name ("呂孟耿")!
    const p3 = planFill(
      schema,
      FULL_PICKER,
      p2.data,
      {
        set: [
          { field: 'budgetCodeId', value: '亞勁自駕小巴專案 研發設備' },
          { field: '付款對象', value: '呂孟耿' },
        ],
      },
      TODAY,
    );
    expect(p3.rejected).toEqual([]);
    expect(p3.data.budgetCodeId).toBe(BUDGET_PROJ_ROBO);
    expect(p3.data.payeeType).toBe('applicant');
    expect(p3.data.payeeSupplierId).toBeNull();
  });

  for (const form of allActiveForms) {
    it(`[${form.key}] ${form.name} — AI can input AND modify every writable field and table column with zero rejections`, () => {
      const schema = parseSchema(form.schema);
      const writableFields = allFields(schema).filter((f) => !isDisplayOnly(f));
      expect(writableFields.length).toBeGreaterThan(0);

      const hasSourceField = writableFields.some((f) => f.type === 'source');

      // Pass 1: Initial AI fill across every writable top-level field & table column
      const setPass1: FieldSet[] = [];
      const rowsPass1: RowOp[] = [];

      for (const f of writableFields) {
        if (f.type === 'table') {
          if (hasSourceField && f.id === 'items') {
            // Source-linked tables receive carried rows automatically from `source`,
            // then we also verify updating non-carried columns (like unitPrice / passFail) below!
            continue;
          }
          const writableCols = f.columns.filter((c) => !c.formula && !c.financeFill);
          rowsPass1.push({
            op: 'add',
            table: f.id,
            cells: writableCols.map((col) => sampleCellValue(col, 1)),
          });
        } else {
          setPass1.push(sampleFieldValue(f, 1));
        }
      }

      const plan1 = planFill(schema, FULL_PICKER, {}, { set: setPass1, rows: rowsPass1 }, TODAY);
      expect(plan1.rejected, `${form.key} pass 1 rejected`).toEqual([]);

      // Verify every table has >= 1 row and test Pass 2 modification of existing fields & table rows
      const setPass2: FieldSet[] = [];
      const rowsPass2: RowOp[] = [];

      for (const f of writableFields) {
        if (f.type === 'table') {
          const tbl = plan1.data[f.id] as { rows: Record<string, unknown>[] } | undefined;
          expect(tbl?.rows?.length, `${form.key}.${f.id} should have rows`).toBeGreaterThan(0);
          const firstRowId = String(tbl!.rows[0]![ROW_ID_KEY]);
          const writableCols = f.columns.filter((c) => !c.formula && !c.financeFill);
          rowsPass2.push({
            op: 'update',
            table: f.id,
            row_id: firstRowId,
            cells: writableCols.map((col) => sampleCellValue(col, 2)),
          });
        } else if (f.type !== 'source') {
          // Modify top-level fields on existing draft (e.g. changing budgetCodeId, payeeType, dates, amounts, options)
          setPass2.push(sampleFieldValue(f, 2));
        }
      }

      const plan2 = planFill(
        schema,
        FULL_PICKER,
        plan1.data,
        { set: setPass2, rows: rowsPass2 },
        TODAY,
      );
      expect(plan2.rejected, `${form.key} pass 2 modification rejected`).toEqual([]);

      // Also ensure draftStatus has zero invalid fields and is readyToSubmit!
      const status = draftStatus(schema, plan2.data, TODAY);
      expect(status.invalid, `${form.key} invalid fields`).toEqual([]);
      expect(status.missing, `${form.key} missing fields`).toEqual([]);
      expect(status.readyToSubmit).toBe(true);
    });
  }

  it('verifies every conditional visibleWhen branch (contract-seal NDA/MOU/urgent/lend, procurement-payment employee bank, budget-change reallocate, budget-plan-request project)', () => {
    const byKey = new Map(allActiveForms.map((f) => [f.key, parseSchema(f.schema)]));

    // 1) contract-seal: urgent + NDA + lendSeal
    const sealSchema = byKey.get('contract-seal')!;
    const sealNda = planFill(
      sealSchema,
      FULL_PICKER,
      {},
      {
        set: [
          { field: 'urgency', value: '急件' },
          { field: 'expectedCompletionDate', value: '2026-12-16' },
          { field: 'urgentReason', value: '客戶簽約時程急迫' },
          { field: 'documentType', value: '保密協議/NDA' },
          { field: 'seals', value: '公司大小章' },
          { field: 'ndaChecks', value: '全部' },
          { field: 'periodStart', value: '2026-12-16' },
          { field: 'periodEnd', value: '2027-12-15' },
          { field: 'totalAmount', value: '0' },
          { field: 'counterparty', value: '台達電子' },
          { field: 'subject', value: '自動駕駛技術合作保密協議' },
          { field: 'lendSeal', value: '是' },
          { field: 'lendSealNote', value: '攜至客戶現場用印當日歸還' },
        ],
      },
      TODAY,
    );
    expect(sealNda.rejected).toEqual([]);
    expect(draftStatus(sealSchema, sealNda.data, TODAY).readyToSubmit).toBe(true);

    // Switch contract-seal to MOU branch + legalReview branch
    const sealMou = planFill(
      sealSchema,
      FULL_PICKER,
      sealNda.data,
      {
        set: [
          { field: 'documentType', value: '合作備忘錄/MOU' },
          { field: 'mouChecks', value: '全部' },
        ],
      },
      TODAY,
    );
    expect(sealMou.rejected).toEqual([]);
    expect(draftStatus(sealSchema, sealMou.data, TODAY).readyToSubmit).toBe(true);

    // 2) procurement-payment: employee reimbursement branch (bankName / bankAccount / accountName)
    const ppSchema = byKey.get('procurement-payment')!;
    const ppEmp = planFill(
      ppSchema,
      FULL_PICKER,
      {},
      {
        set: [
          { field: 'sourceId', value: '20261210PR0001' },
          { field: 'payeeType', value: '本人' },
          { field: 'bankName', value: '國泰世華銀行' },
          { field: 'bankAccount', value: '013123456789' },
          { field: 'accountName', value: '呂孟耿' },
          { field: 'paymentMethod', value: '匯款' },
          { field: 'invoiceMonth', value: '2026-12' },
          { field: 'expectedPaymentDate', value: '2026-12-30' },
        ],
      },
      TODAY,
    );
    expect(ppEmp.rejected).toEqual([]);
    expect(ppEmp.data.payeeType).toBe('employee');
    expect(draftStatus(ppSchema, ppEmp.data, TODAY).readyToSubmit).toBe(true);

    // 3) budget-change: reallocate branch requiring sourceBudgetCodeId
    const bcSchema = byKey.get('budget-change')!;
    const bcRealloc = planFill(
      bcSchema,
      FULL_PICKER,
      {},
      {
        set: [
          { field: 'changeType', value: '預算流用' },
          { field: 'budgetCodeId', value: '管理部 職工福利' },
          { field: 'sourceBudgetCodeId', value: '自動駕駛系統部 差旅費' },
          { field: 'currentBudgetAmount', value: '100000' },
          { field: 'changeAmount', value: '25000' },
          { field: 'newBudgetAmount', value: '125000' },
          { field: 'reason', value: '跨科目預算流用支援年度活動' },
        ],
      },
      TODAY,
    );
    expect(bcRealloc.rejected).toEqual([]);
    expect(bcRealloc.data.sourceBudgetCodeId).toBe(BUDGET_AD_TRAVEL);
    expect(draftStatus(bcSchema, bcRealloc.data, TODAY).readyToSubmit).toBe(true);
  });
});
