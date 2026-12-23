import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import {
  STANDARD_ACCOUNT_CATEGORIES,
  buildStandardBudgetCode,
  computeDefaultExpenseMonths,
  findStandardAccountCategory,
} from './constants';
import {
  parseBudgetWorkbook,
  parseBudgetWorkbookDetailed,
} from './parse-budget-workbook';
import { generateBudgetExcelTemplate } from './templates';
import { normalizeCascadingBudgetItem } from '@/app/components/two-tier-budget-select';

async function buildWorkbookBuffer(rows: (string | number | null)[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('預算編號').addRows(rows);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

const HEADER = ['預算編號', '部門代碼', '專案代碼', '類別', '年度', '年度預算金額', '負責人工號'];

describe('parseBudgetWorkbook & Budget Module (五、預算模組)', () => {
  it('parses a department-scoped row', async () => {
    const buffer = await buildWorkbookBuffer([
      HEADER,
      ['115ADSE01', 'AD', null, '人事費', '115', 5000000, '0009'],
    ]);
    expect(await parseBudgetWorkbook(buffer)).toEqual([
      {
        rowNumber: 2,
        code: '115ADSE01',
        departmentCode: 'AD',
        projectCode: null,
        category: '人事費',
        fiscalYear: '115',
        annualBudgetAmount: 5000000,
        ownerEmployeeCode: '0009',
      },
    ]);
  });

  it('parses a project-scoped row with no owner', async () => {
    const buffer = await buildWorkbookBuffer([
      HEADER,
      ['115BD001', null, '115BD001', '專案費用', '115', 300000, null],
    ]);
    expect(await parseBudgetWorkbook(buffer)).toEqual([
      {
        rowNumber: 2,
        code: '115BD001',
        departmentCode: null,
        projectCode: '115BD001',
        category: '專案費用',
        fiscalYear: '115',
        annualBudgetAmount: 300000,
        ownerEmployeeCode: null,
      },
    ]);
  });

  it('parses historical actual amounts when column 8 is present in flat workbook', async () => {
    const buffer = await buildWorkbookBuffer([
      [...HEADER, '歷年實際數(115年)'],
      ['116ADSE03', 'AD', null, '旅費', '116', 150000, '0009', 125000],
    ]);
    const rows = await parseBudgetWorkbook(buffer);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      code: '116ADSE03',
      fiscalYear: '116',
      annualBudgetAmount: 150000,
      historicalActualAmount: 125000,
      historicalFiscalYear: '115',
    });
  });

  it('sets annualBudgetAmount to null when the amount cell is not a number', async () => {
    const buffer = await buildWorkbookBuffer([
      HEADER,
      ['115ADSE02', 'AD', null, '租金支出', '115', 'oops', null],
    ]);
    expect((await parseBudgetWorkbook(buffer))[0].annualBudgetAmount).toBeNull();
  });

  it('skips rows with an empty budget code and keeps correct row numbers for the rest', async () => {
    const buffer = await buildWorkbookBuffer([
      HEADER,
      ['', 'AD', null, '人事費', '115', 1000, null],
      ['115ADSE03', 'AD', null, '旅費', '115', 40000, null],
    ]);
    const rows = await parseBudgetWorkbook(buffer);
    expect(rows).toHaveLength(1);
    expect(rows[0].code).toBe('115ADSE03');
    expect(rows[0].rowNumber).toBe(3);
  });

  it('uses the cached result of a formula amount cell', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('預算編號');
    sheet.addRow(HEADER);
    sheet.addRow(['115ADSE04', 'AD', null, '人事費', '115', null, null]);
    sheet.getCell('F2').value = { formula: 'SUM(1000,2000)', result: 3000 };
    const rows = await parseBudgetWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
    expect(rows[0].annualBudgetAmount).toBe(3000);
  });

  it('rejects a buffer that is not an xlsx file', async () => {
    await expect(parseBudgetWorkbook(Buffer.from('not an excel file'))).rejects.toThrow();
  });

  it('defines all 25 standard corporate account categories (SE01~SE23, SE99, PR01) and builds standard codes', () => {
    expect(STANDARD_ACCOUNT_CATEGORIES.length).toBe(25);
    expect(findStandardAccountCategory('SE03')?.categoryName).toBe('旅費');
    expect(findStandardAccountCategory('69000101')?.itemCode).toBe('SE01');
    expect(findStandardAccountCategory('資訊服務費')?.accountNumber).toBe('69002301');
    expect(buildStandardBudgetCode({ fiscalYear: '2027', unitCode: 'AD', itemCode: 'SE03' })).toBe('116ADSE03');
    expect(buildStandardBudgetCode({ fiscalYear: '116', unitCode: '115BD001', itemCode: 'PR01' })).toBe('115BD001PR01');
  });

  it('generates and round-trips multi-sheet corporate department/project/variance Excel templates', async () => {
    const deptTpl = await generateBudgetExcelTemplate({
      type: 'department',
      fiscalYear: '2027',
      departments: [{ code: 'AD', name: '管理部(AD)' }],
    });
    expect(deptTpl.filename).toBe('2027年度部門預算表-空白V1.xlsx');

    // Fill a monthly amount in the generated department sheet and parse it back
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(deptTpl.buffer as unknown as ArrayBuffer);
    const adSheet = wb.getWorksheet('管理部(AD)');
    expect(adSheet).toBeDefined();
    // Row 4 is SE01 薪資支出(應稅); set Jan (col 6) = 500000 and historical actual (col 5) = 480000
    adSheet!.getRow(4).getCell(5).value = 480000;
    adSheet!.getRow(4).getCell(6).value = 500000;
    adSheet!.getRow(4).getCell(18).value = 500000;

    const filledBuffer = Buffer.from(await wb.xlsx.writeBuffer());
    const parsedRows = await parseBudgetWorkbook(filledBuffer);
    expect(parsedRows.length).toBeGreaterThanOrEqual(1);
    expect(parsedRows[0]).toMatchObject({
      code: '116ADSE01',
      departmentCode: 'AD',
      category: '薪資支出(應稅)',
      fiscalYear: '116',
      annualBudgetAmount: 500000,
      historicalActualAmount: 480000,
      historicalFiscalYear: '115',
    });

    const projTpl = await generateBudgetExcelTemplate({ type: 'project', fiscalYear: '2027' });
    expect(projTpl.filename).toBe('2027年度營收.產品專案預算表-空白V1.xlsx');

    const varTpl = await generateBudgetExcelTemplate({ type: 'variance', fiscalYear: '2027' });
    expect(varTpl.filename).toBe('2027年度預算差異分析表-空白V1.xlsx');
  });

  it('normalizes budget items into two-tier cascading groupName and itemLabel (第 10 條)', () => {
    const parsedColon = normalizeCascadingBudgetItem({
      id: 'b1',
      label: '管理部：吳旭東（旅費｜116ADSE03）',
    });
    expect(parsedColon.groupName).toBe('管理部');
    expect(parsedColon.itemLabel).toBe('吳旭東（旅費｜116ADSE03）');

    const parsedPipe = normalizeCascadingBudgetItem({
      id: 'b2',
      label: '116ADSE01｜管理部｜薪資支出(應稅)',
    });
    expect(parsedPipe.groupName).toBe('管理部');
    expect(parsedPipe.itemLabel).toBe('薪資支出(應稅)（116ADSE01）');
  });

  it('parses corporate V1 dual-table (預算編製現金流 vs 部門費用預算編製) + lower sub-item details (XX明細 If Any) and ignores auxiliary sheets', async () => {
    const wb = new ExcelJS.Workbook();
    // Sheet 1: 各項費用定義與範例 (auxiliary sheet — must NOT be misparsed as flat budget rows)
    const defSheet = wb.addWorksheet('各項費用定義與範例');
    defSheet.addRow(['科目編號', '會計科目', '定義', '舉例']);
    defSheet.addRow(['69000101', '薪資支出(應稅)', '常態性員工薪資應稅部分', '本薪、獎金']);

    // Sheet 2: 匯率 (auxiliary sheet)
    const rateSheet = wb.addWorksheet('匯率');
    rateSheet.addRow(['外幣幣別', '代號', '換算匯率']);
    rateSheet.addRow(['新台幣', 'NTD', 1]);

    // Sheet 3: 部門預算 (Dual-table + sub-items)
    const deptSheet = wb.addWorksheet('部門預算');
    deptSheet.addRow(['台灣智慧駕駛股份有限公司']);
    deptSheet.addRow(['2027年度部門預算']);
    deptSheet.addRow([]);
    deptSheet.addRow([
      '部門代碼：',
      'AD',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      '預算編列幣別：',
      '新台幣(含稅)',
    ]);
    deptSheet.addRow([
      '部門名稱：',
      '管理部',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      '外幣轉換幣別：',
      '新台幣(NTD)',
    ]);
    deptSheet.addRow([
      '部門負責人：',
      '吳旭東',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      '外幣換算匯率：',
      1,
    ]);
    deptSheet.addRow([]);
    deptSheet.addRow([
      '預算項目',
      '預算項目',
      '預算編製現金流',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      '部門費用預算編製',
    ]);
    deptSheet.addRow([
      '預算編號(*)：',
      '項目彙總',
      '116-01(F)',
      '116-02(F)',
      '116-03(F)',
      '116-04(F)',
      '116-05(F)',
      '116-06(F)',
      '116-07(F)',
      '116-08(F)',
      '116-09(F)',
      '116-10(F)',
      '116-11(F)',
      '116-12(F)',
      '116年度(F)',
      null,
      '116-01(F)',
      '116-02(F)',
      '116-03(F)',
      '116-04(F)',
      '116-05(F)',
      '116-06(F)',
      '116-07(F)',
      '116-08(F)',
      '116-09(F)',
      '116-10(F)',
      '116-11(F)',
      '116-12(F)',
      '116年度(F)',
    ]);
    // SE01 人事費: same in cashflow and expense
    deptSheet.addRow([
      '116ADSE01',
      '人事費(薪資、伙食、各項獎金)',
      323500,
      545500,
      323500,
      325500,
      323500,
      403500,
      331500,
      388500,
      468500,
      396500,
      394500,
      396500,
      4621000,
      null,
      323500,
      545500,
      323500,
      325500,
      323500,
      403500,
      331500,
      388500,
      468500,
      396500,
      394500,
      396500,
      4621000,
    ]);
    // SE04 運費: cashflow 400/m (4800), expense 381/m (4572)
    deptSheet.addRow([
      '116ADSE04',
      '運費',
      400,
      400,
      400,
      400,
      400,
      400,
      400,
      400,
      400,
      400,
      400,
      400,
      4800,
      null,
      381,
      381,
      381,
      381,
      381,
      381,
      381,
      381,
      381,
      381,
      381,
      381,
      4572,
    ]);
    // SE03 旅費: 0
    deptSheet.addRow(['116ADSE03', '旅費']);
    // 合計 row
    deptSheet.addRow([
      '合計',
      '合計',
      323900,
      545900,
      323900,
      325900,
      323900,
      403900,
      331900,
      388900,
      468900,
      396900,
      394900,
      396900,
      4625800,
      null,
      323881,
      545881,
      323881,
      325881,
      323881,
      403881,
      331881,
      388881,
      468881,
      396881,
      394881,
      396881,
      4625572,
    ]);
    deptSheet.addRow([]);
    // Lower detail block for 人事費明細(If Any)
    deptSheet.addRow([
      null,
      '人事費明細(If Any)',
      '116-01(F)',
      '116-02(F)',
      '116-03(F)',
      '116-04(F)',
      '116-05(F)',
      '116-06(F)',
      '116-07(F)',
      '116-08(F)',
      '116-09(F)',
      '116-10(F)',
      '116-11(F)',
      '116-12(F)',
      '116年度(F)',
    ]);
    deptSheet.addRow([
      '*部門主管填寫',
      '在職人員薪資（含調薪計畫)',
      318000,
      318000,
      318000,
      318000,
      318000,
      326000,
      326000,
      381000,
      381000,
      389000,
      389000,
      389000,
      4171000,
    ]);
    deptSheet.addRow([
      null,
      '預計部門人數（在職+招募(預計8月1位MIS)）',
      5,
      5,
      5,
      5,
      5,
      5,
      5,
      6,
      6,
      6,
      6,
      6,
      6,
    ]);
    deptSheet.addRow(['*會計填寫', '薪資支出-勞務出資']);
    deptSheet.addRow([
      '*人資填寫',
      '工作獎金',
      0,
      227500,
      5500,
      7500,
      5500,
      77500,
      5500,
      7500,
      87500,
      7500,
      5500,
      7500,
      450000,
    ]);
    deptSheet.addRow([
      null,
      '人事費(薪資、伙食、各項獎金)合計',
      323500,
      545500,
      323500,
      325500,
      323500,
      403500,
      331500,
      388500,
      468500,
      396500,
      394500,
      396500,
      4621000,
    ]);

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const detailed = await parseBudgetWorkbookDetailed(buf);

    expect(detailed.rows).toHaveLength(2);
    expect(detailed.sheets).toHaveLength(1);
    const sheet = detailed.sheets[0]!;
    expect(sheet.departmentCode).toBe('AD');
    expect(sheet.departmentName).toBe('管理部');
    expect(sheet.ownerName).toBe('吳旭東');
    expect(sheet.fiscalYear).toBe('116');
    expect(sheet.headcountMonths).toEqual([5, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6]);
    expect(sheet.totalCashflowAmount).toBe(4625800);
    expect(sheet.totalExpenseAmount).toBe(4625572);
    expect(sheet.allRows).toHaveLength(3);

    const se01 = detailed.rows.find((r) => r.code === '116ADSE01')!;
    expect(se01.annualBudgetAmount).toBe(4621000);
    expect(se01.annualExpenseAmount).toBe(4621000);
    expect(se01.subItems).toHaveLength(3);
    expect(se01.subItems?.[0]).toMatchObject({
      name: '在職人員薪資（含調薪計畫)',
      ownerRole: 'manager',
      annualAmount: 4171000,
    });
    expect(se01.subItems?.[1]).toMatchObject({
      name: '薪資支出-勞務出資',
      ownerRole: 'accounting',
      annualAmount: 0,
    });
    expect(se01.subItems?.[2]).toMatchObject({
      name: '工作獎金',
      ownerRole: 'hr',
      annualAmount: 450000,
    });

    const se04 = detailed.rows.find((r) => r.code === '116ADSE04')!;
    expect(se04.annualBudgetAmount).toBe(4800);
    expect(se04.annualExpenseAmount).toBe(4572);
  });

  it('computes default untaxed expense months (ROUND(m/1.05, 0) vs 1:1 vs accounting accrual)', () => {
    // SE04 運費 is taxable_5pct: 400 / 1.05 = 380.95 -> 381
    expect(computeDefaultExpenseMonths('SE04', [400, 400])).toEqual([381, 381]);
    // SE01 人事費 is same_as_cashflow: 1:1
    expect(computeDefaultExpenseMonths('SE01', [323500])).toEqual([323500]);
    // SE11 各項折舊 is accounting_accrual: defaults to 0 until filled by accounting
    expect(computeDefaultExpenseMonths('SE11', [40000])).toEqual([0]);
  });

  it('parses the real /Users/arlen/Desktop/2027年度部門預算表-AD.xlsx when present on disk', async () => {
    const realPath = '/Users/arlen/Desktop/2027年度部門預算表-AD.xlsx';
    if (!existsSync(realPath)) return;

    const buf = readFileSync(realPath);
    const detailed = await parseBudgetWorkbookDetailed(buf);

    expect(detailed.sheets).toHaveLength(1);
    const adSheet = detailed.sheets[0]!;
    expect(adSheet.sheetName).toBe('部門預算');
    expect(adSheet.departmentCode).toBe('AD');
    expect(adSheet.departmentName).toBe('管理部');
    expect(adSheet.ownerName).toBe('吳旭東');
    expect(adSheet.fiscalYear).toBe('116');
    expect(adSheet.headcountMonths).toEqual([5, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6]);
    expect(adSheet.allRows).toHaveLength(24);
    expect(adSheet.activeRows).toHaveLength(19);
    expect(adSheet.totalCashflowAmount).toBe(9139360);
    expect(adSheet.totalExpenseAmount).toBe(8952213);

    // Check specific key items from Sheet 3
    const se23 = adSheet.allRows.find((r) => r.code === '116ADSE23')!;
    expect(se23.annualBudgetAmount).toBe(312000);
    expect(se23.annualExpenseAmount).toBe(312000);
    // Right table accrual months for SE23: July=242500, Oct=14500, Nov=32500
    expect(se23.expenseMonths?.[6]).toBe(242500);
    expect(se23.expenseMonths?.[9]).toBe(14500);
    expect(se23.expenseMonths?.[10]).toBe(32500);
    expect(se23.subItems).toHaveLength(5);
  });
});
