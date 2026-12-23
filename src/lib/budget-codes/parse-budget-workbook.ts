import { loadWorkbook, readRows, type CellPrimitive, type SheetRow } from '@/lib/excel/read-rows';
import { checkZipArchive } from '@/lib/excel/zip-guard';
import {
  buildStandardBudgetCode,
  computeDefaultExpenseMonths,
  findStandardAccountCategory,
} from './constants';

export const MAX_BUDGET_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_BUDGET_ROWS = 5000;

export class WorkbookRejected extends Error {}

export type BudgetSubItemRole = 'manager' | 'hr' | 'accounting';

export type BudgetSubItem = {
  rowNumber: number;
  name: string;
  roleTag: string | null;
  ownerRole: BudgetSubItemRole;
  months: number[];
  annualAmount: number;
};

export type ParsedBudgetRow = {
  rowNumber: number;
  code: string;
  departmentCode: string | null;
  projectCode: string | null;
  category: string;
  fiscalYear: string;
  /** 左表：預算編製現金流（含稅）全年合計 — 用於預算新增申請書簽核與 budget_codes 扣抵主檔 */
  annualBudgetAmount: number | null;
  ownerEmployeeCode: string | null;
  /** 部門或專案負責人姓名（如「吳旭東」、「劉君怡」），供匯入時反查員工主檔 */
  ownerName?: string | null;
  /** 標準科目代碼（如 SE01 ~ SE99, PR01） */
  itemCode?: string;
  /** 會計科目編號（如 69000101） */
  accountNumber?: string;
  /** 原工作表上之項目彙總名稱（如「人事費(薪資、伙食、各項獎金)」） */
  sheetSummaryName?: string;
  /** 左表：預算編製現金流（含稅）1~12 月金額 */
  cashflowMonths?: number[];
  /** 右表：部門費用預算編製（未稅／權責）1~12 月金額 — 用於預算差異分析表與會計分類帳比對 */
  expenseMonths?: number[];
  /** 右表：部門費用預算編製（未稅／權責）全年合計 */
  annualExpenseAmount?: number | null;
  /** 下半部「XX明細(If Any)」子細項清單 */
  subItems?: BudgetSubItem[];
  /** 預計部門人數（1~12 月，附帶於 SE01 人事費） */
  headcountMonths?: number[];
  /** 自動彙整自子細項的編列說明文字 */
  description?: string;
  /** 預算編列幣別（如 新台幣(含稅)）與換算匯率 */
  currency?: string | null;
  exchangeRate?: number | null;
  /** 若工作簿內含歷年實際執行數或去年核定預算，一併解析供歷年匯入與檢視 */
  historicalActualAmount?: number | null;
  historicalFiscalYear?: string | null;
};

export type ParsedBudgetSheetDetail = {
  sheetName: string;
  scope: 'department' | 'project';
  fiscalYear: string;
  departmentCode: string | null;
  departmentName: string | null;
  projectCode: string | null;
  projectName: string | null;
  ownerEmployeeCode: string | null;
  ownerName: string | null;
  currency: string | null;
  exchangeRate: number | null;
  headcountMonths: number[];
  totalCashflowAmount: number;
  totalExpenseAmount: number;
  /** 該表全部科目列（含金額為 0 的標準科目，共 24 或 25 項，供預算表完整呈現） */
  allRows: ParsedBudgetRow[];
  /** 金額 > 0 的有效科目列（供寫入 budget_codes 主檔） */
  activeRows: ParsedBudgetRow[];
};

export type ParsedBudgetWorkbookDetail = {
  /** 供寫入 budget_codes 的有效預算編號列 */
  rows: ParsedBudgetRow[];
  /** 若為「部門預算／專案預算」雙軌明細工作簿，提供完整分頁結構供同步建立線上預算表與細項 */
  sheets: ParsedBudgetSheetDetail[];
};

function cell(row: CellPrimitive[], index: number): string {
  return String(row[index] ?? '').trim();
}

function cellOrNull(row: CellPrimitive[], index: number): string | null {
  const value = cell(row, index);
  return value === '' ? null : value;
}

function roundAmount(n: number): number {
  return Math.round(n);
}

function parseNumericCell(val: CellPrimitive): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return roundAmount(val);
  if (typeof val === 'string') {
    const cleaned = val.replace(/,/g, '').trim();
    if (cleaned === '' || cleaned === '-' || cleaned === '—' || cleaned.startsWith('#')) {
      return null;
    }
    const n = Number(cleaned);
    if (Number.isFinite(n)) return roundAmount(n);
  }
  return null;
}

const KNOWN_DEPT_CODES = [
  'CO',
  'CEO',
  'AD',
  'S&M',
  'PD',
  'VD',
  'D&C',
  'ADS',
  'RD',
  'RD01',
  'HR',
  'FA',
  'SALES',
];

type LookupDirectory = {
  deptByName: Map<string, { code: string; ownerName: string | null }>;
  deptByCode: Map<string, { name: string; ownerName: string | null }>;
  projByName: Map<string, { code: string; ownerName: string | null; shortName: string | null }>;
  projByCode: Map<string, { name: string; ownerName: string | null; shortName: string | null }>;
};

/**
 * 解析工作簿內附帶的 `工作表1`（部門與專案負責人對照表），作為 VLOOKUP 的備援查詢字典
 */
function extractLookupDirectory(
  sheets: { name: string; rows: SheetRow[] }[]
): LookupDirectory {
  const dir: LookupDirectory = {
    deptByName: new Map(),
    deptByCode: new Map(),
    projByName: new Map(),
    projByCode: new Map(),
  };

  const refSheet = sheets.find((s) => s.name.trim() === '工作表1');
  if (!refSheet) return dir;

  for (const r of refSheet.rows.slice(1)) {
    const deptName = cell(r.cells, 0);
    const deptOwner = cellOrNull(r.cells, 1);
    const rawDeptCode = cell(r.cells, 2);
    const deptCode = rawDeptCode.toUpperCase() === 'PRODUCT' ? 'PD' : rawDeptCode;
    if (deptName && deptCode) {
      dir.deptByName.set(deptName, { code: deptCode, ownerName: deptOwner });
      dir.deptByCode.set(deptCode.toUpperCase(), { name: deptName, ownerName: deptOwner });
    }

    const projName = cell(r.cells, 4);
    const projOwner = cellOrNull(r.cells, 5);
    const projCode = cell(r.cells, 6);
    const projShort = cellOrNull(r.cells, 7);
    if (projName && projCode && /^\d{3}[A-Za-z0-9_-]+$/.test(projCode)) {
      const entry = { code: projCode, ownerName: projOwner, shortName: projShort };
      dir.projByName.set(projName, entry);
      if (projShort) dir.projByName.set(projShort, entry);
      dir.projByCode.set(projCode.toUpperCase(), {
        name: projName,
        ownerName: projOwner,
        shortName: projShort,
      });
    }
  }

  return dir;
}

function isAuxiliaryReferenceSheet(sheetName: string): boolean {
  const n = sheetName.trim();
  return (
    n.includes('定義與範例') ||
    n === '匯率' ||
    n === '折舊' ||
    n.includes('新增申請書') ||
    n.includes('明細分類帳') ||
    n === '工作表1' ||
    n.includes('總表') ||
    n.includes('對照表') ||
    n.includes('彙總') ||
    n.includes('說明')
  );
}

function inferSubItemRole(
  rawColA: string,
  subName: string,
  itemCode: string,
  prevRole: { roleTag: string | null; ownerRole: BudgetSubItemRole }
): { roleTag: string | null; ownerRole: BudgetSubItemRole } {
  const colA = rawColA.trim();
  if (colA) {
    if (colA.includes('人資填寫')) {
      return { roleTag: colA, ownerRole: 'hr' };
    }
    if (colA.includes('會計填寫')) {
      return { roleTag: colA, ownerRole: 'accounting' };
    }
    if (colA.includes('部門主管填寫')) {
      return { roleTag: colA, ownerRole: 'manager' };
    }
    // 例如 "*含稅金額超過84,000元(預計新增設備，右邊填細項)"、"*含稅金額未達84,000元"、"新增之資訊軟體(右邊填細項)"
    return { roleTag: colA, ownerRole: 'manager' };
  }

  // 當 A 欄留空時，根據該區塊與項目名稱判斷是否延續人資／會計區塊或回到部門主管填寫
  if (itemCode === 'SE01') {
    if (
      subName.includes('獎金') ||
      subName.includes('禮金') ||
      subName.includes('監察人') ||
      subName.includes('伙食')
    ) {
      return {
        roleTag: prevRole.ownerRole === 'hr' ? prevRole.roleTag ?? '*人資填寫' : '*人資填寫',
        ownerRole: 'hr',
      };
    }
    if (subName.includes('勞務出資')) {
      return { roleTag: '*會計填寫', ownerRole: 'accounting' };
    }
    return { roleTag: '*部門主管填寫', ownerRole: 'manager' };
  }

  if (itemCode === 'SE08' || itemCode === 'SE18') {
    if (
      subName.includes('勞保') ||
      subName.includes('健保') ||
      subName.includes('退休金')
    ) {
      return { roleTag: '*人資填寫', ownerRole: 'hr' };
    }
  }

  if (itemCode === 'SE09') {
    if (subName.includes('團體保險') || subName.includes('團保')) {
      return { roleTag: '*人資填寫', ownerRole: 'hr' };
    }
    return { roleTag: '*部門主管填寫', ownerRole: 'manager' };
  }

  if (itemCode === 'SE11') {
    if (
      subName === '電腦通訊設備' ||
      subName === '辦公設備' ||
      subName === '其他固定資產' ||
      subName === '輔助設備' ||
      subName === '租賃資產'
    ) {
      return { roleTag: '*會計填寫', ownerRole: 'accounting' };
    }
    return {
      roleTag: prevRole.roleTag?.includes('84,000')
        ? prevRole.roleTag
        : '*含稅金額超過84,000元(預計新增設備)',
      ownerRole: 'manager',
    };
  }

  if (itemCode === 'SE12') {
    if (subName === '電腦軟體' || subName === '專利權') {
      return { roleTag: '*會計填寫', ownerRole: 'accounting' };
    }
    return { roleTag: '預計新增專利權/軟體', ownerRole: 'manager' };
  }

  if (itemCode === 'SE23') {
    if (subName === '資訊軟體') {
      return { roleTag: '*會計填寫', ownerRole: 'accounting' };
    }
    return { roleTag: '新增之資訊軟體', ownerRole: 'manager' };
  }

  if (itemCode === 'SE17') {
    return {
      roleTag: '*含稅金額未達84,000元',
      ownerRole: 'manager',
    };
  }

  return { roleTag: '*部門主管填寫', ownerRole: 'manager' };
}

/**
 * 解析公司正式 V1 格式工作表（如 `2027年度部門預算表-AD.xlsx` 第 3 頁 `部門預算`、`營收.產品預算`、`專案預算`）：
 * - 上半部左表 (`Cols C–O`)：預算編製現金流（含稅，116-01(F)~116-12(F) 及 116年度(F)）
 * - 上半部右表 (`Cols Q–AC`)：部門費用預算編製（未稅／權責，116-01(F)~116-12(F) 及 116年度(F)）
 * - 下半部明細表 (`Rows 37–225` / `Rows 44+`)：各科目 `XX明細(If Any)` 子細項、角色標記与預計部門人數
 */
function parseCorporateDualTableSheet(
  sheet: { name: string; rows: SheetRow[] },
  lookup: LookupDirectory
): ParsedBudgetSheetDetail[] {
  const results: ParsedBudgetSheetDetail[] = [];
  const rows = sheet.rows;

  // 找出所有雙軌總表標頭列（A 欄含「預算編號」、B 欄含「項目彙總」）
  const headerIndices: number[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const c0 = cell(rows[i]!.cells, 0);
    const c1 = cell(rows[i]!.cells, 1);
    const c2 = cell(rows[i]!.cells, 2);
    if (
      c0.includes('預算編號') &&
      c1.includes('項目彙總') &&
      (/\d{2,3}-01/.test(c2) || c2 === '1月' || c2 === '一月')
    ) {
      headerIndices.push(i);
    }
  }

  if (headerIndices.length === 0) return results;

  for (let bIdx = 0; bIdx < headerIndices.length; bIdx += 1) {
    const headerIdx = headerIndices[bIdx]!;
    const nextHeaderIdx = headerIndices[bIdx + 1] ?? rows.length;
    const prevBoundaryIdx = bIdx === 0 ? 0 : headerIndices[bIdx - 1]!;

    // 1. 解析表頭上方的 Metadata 區塊
    let fiscalYear = '116';
    let departmentCode: string | null = null;
    let departmentName: string | null = null;
    let projectCode: string | null = null;
    let projectName: string | null = null;
    let ownerEmployeeCode: string | null = null;
    let ownerName: string | null = null;
    let currency: string | null = '新台幣(含稅)';
    let exchangeRate: number | null = 1;

    const firstMonthHeader = cell(rows[headerIdx]!.cells, 2);
    const mHeaderMatch = firstMonthHeader.match(/^(\d{2,3})-01/);
    if (mHeaderMatch?.[1]) {
      fiscalYear = mHeaderMatch[1];
    }

    for (let i = prevBoundaryIdx; i < headerIdx; i += 1) {
      const r = rows[i]!;
      const c0 = cell(r.cells, 0);
      const c1 = cell(r.cells, 1);
      const line = r.cells.map((c) => String(c ?? '')).join(' ');

      const yearMatch =
        line.match(/(20\d{2})\s*年度/) ?? line.match(/(\d{3})\s*年度/);
      if (yearMatch?.[1]) {
        const y = Number(yearMatch[1]);
        fiscalYear = y > 1911 ? String(y - 1911) : String(y);
      }

      if (c0.includes('部門代碼')) {
        if (c1) departmentCode = c1.toUpperCase() === 'PRODUCT' ? 'PD' : c1;
      } else if (c0.includes('部門名稱')) {
        if (c1) departmentName = c1;
      } else if (c0.includes('專案代號') || c0.includes('專案代碼')) {
        if (c1) projectCode = c1;
      } else if (c0.includes('專案全名')) {
        if (c1) projectName = c1;
      } else if (c0.includes('專案簡稱') && !projectName) {
        if (c1) projectName = c1;
      } else if (c0.includes('部門負責人') || c0.includes('專案負責人')) {
        if (c1) ownerName = c1;
      } else if (c0.includes('負責人工號')) {
        if (c1) ownerEmployeeCode = c1;
      } else if (
        c0 &&
        c1 &&
        /^\d{3}[A-Za-z0-9_-]+$/.test(c1) &&
        !c0.includes('預算')
      ) {
        // 堆疊式專案預算區塊（如 `專案預算` 分頁 R1: ["高港自駕車", "112BD003"]）
        projectName = c0;
        projectCode = c1;
      }

      // 右上角幣別與匯率（通常在 N 欄與 O 欄，即 index 13, 14）
      for (let col = 2; col < r.cells.length - 1; col += 1) {
        const label = cell(r.cells, col);
        const val = r.cells[col + 1];
        if (label.includes('預算編列幣別') && val) {
          currency = String(val).trim();
        } else if (label.includes('外幣換算匯率')) {
          const parsedRate = parseNumericCell(val ?? null);
          if (parsedRate !== null && parsedRate > 0) exchangeRate = parsedRate;
        }
      }
    }

    // 利用 `工作表1` 字典補齊部門／專案代碼或負責人姓名
    if (!departmentCode && departmentName) {
      const hit = lookup.deptByName.get(departmentName);
      if (hit) {
        departmentCode = hit.code;
        if (!ownerName) ownerName = hit.ownerName;
      }
    }
    if (departmentCode && (!departmentName || !ownerName)) {
      const hit = lookup.deptByCode.get(departmentCode.toUpperCase());
      if (hit) {
        if (!departmentName) departmentName = hit.name;
        if (!ownerName) ownerName = hit.ownerName;
      }
    }
    if (!projectCode && projectName) {
      const hit = lookup.projByName.get(projectName);
      if (hit) {
        projectCode = hit.code;
        if (!ownerName) ownerName = hit.ownerName;
      }
    }
    if (projectCode && (!projectName || !ownerName)) {
      const hit = lookup.projByCode.get(projectCode.toUpperCase());
      if (hit) {
        if (!projectName) projectName = hit.name;
        if (!ownerName) ownerName = hit.ownerName;
      }
    }

    const scope: 'department' | 'project' = projectCode
      ? 'project'
      : 'department';
    const unitCode = (scope === 'project' ? projectCode : departmentCode) ?? '';
    if (!unitCode) continue;

    // 2. 找出上半部雙軌總表的結束列（遇到 A 欄或 B 欄為「合計」即結束上半部）
    let summaryEndIdx = headerIdx + 1;
    while (summaryEndIdx < nextHeaderIdx) {
      const r = rows[summaryEndIdx]!;
      const c0 = cell(r.cells, 0);
      const c1 = cell(r.cells, 1);
      if (c0 === '合計' || c1 === '合計' || c0.includes('總計') || c1.includes('總計')) {
        break;
      }
      // 若遇到下半部明細標題也停止
      if (c1.includes('明細') && /\d{2,3}-01/.test(cell(r.cells, 2))) {
        break;
      }
      summaryEndIdx += 1;
    }

    // 3. 先掃描下半部（summaryEndIdx 之後）的「XX明細(If Any)」子細項區塊與預計部門人數
    const subItemsByItemCode = new Map<string, BudgetSubItem[]>();
    const detailTotalsByItemCode = new Map<
      string,
      { months: number[]; annual: number }
    >();
    let headcountMonths: number[] = [];

    let cursor = summaryEndIdx + 1;
    while (cursor < nextHeaderIdx) {
      const r = rows[cursor]!;
      const bText = cell(r.cells, 1);
      const cText = cell(r.cells, 2);
      const isDetailHeader =
        bText.includes('明細') &&
        (/\d{2,3}-01/.test(cText) ||
          bText.toLowerCase().includes('if any') ||
          cText === '1月');

      if (!isDetailHeader) {
        cursor += 1;
        continue;
      }

      const stdForDetail = findStandardAccountCategory(bText);
      const detailItemCode = stdForDetail?.itemCode ?? '';
      let activeRole: { roleTag: string | null; ownerRole: BudgetSubItemRole } = {
        roleTag: '*部門主管填寫',
        ownerRole: 'manager',
      };
      const collectedSubItems: BudgetSubItem[] = [];

      cursor += 1;
      while (cursor < nextHeaderIdx) {
        const subRow = rows[cursor]!;
        const subA = cell(subRow.cells, 0);
        const subB = cell(subRow.cells, 1);
        const subC = cell(subRow.cells, 2);

        // 若遇到下一個「XX明細(If Any)」標題則回退並結束本區塊
        if (
          subB.includes('明細') &&
          (/\d{2,3}-01/.test(subC) || subB.toLowerCase().includes('if any'))
        ) {
          break;
        }

        // 若遇到「XX合計」列，記錄明細合計並結束本區塊
        if (subB.endsWith('合計') || subA === '合計') {
          if (detailItemCode) {
            const totMonths: number[] = [];
            for (let m = 0; m < 12; m += 1) {
              totMonths.push(parseNumericCell(subRow.cells[2 + m] ?? null) ?? 0);
            }
            const totSum = totMonths.reduce((a, b) => a + b, 0);
            const rawTotAnnual = parseNumericCell(subRow.cells[14] ?? null);
            detailTotalsByItemCode.set(detailItemCode, {
              months: totMonths,
              annual:
                rawTotAnnual !== null && rawTotAnnual > 0 ? rawTotAnnual : totSum,
            });
          }
          cursor += 1;
          break;
        }

        // 檢查是否為「預計部門人數」列（非金額列，不計入費用加總）
        if (subB.includes('預計部門人數')) {
          const hc: number[] = [];
          for (let m = 0; m < 12; m += 1) {
            hc.push(parseNumericCell(subRow.cells[2 + m] ?? null) ?? 0);
          }
          if (hc.some((v) => v > 0)) {
            headcountMonths = hc;
          }
          cursor += 1;
          continue;
        }

        activeRole = inferSubItemRole(subA, subB, detailItemCode, activeRole);

        const months: number[] = [];
        let monthSum = 0;
        let hasAnyMonth = false;
        for (let m = 0; m < 12; m += 1) {
          const v = parseNumericCell(subRow.cells[2 + m] ?? null);
          if (v !== null && v !== 0) {
            hasAnyMonth = true;
          }
          const numVal = v ?? 0;
          months.push(numVal);
          monthSum += numVal;
        }
        const rawAnnual = parseNumericCell(subRow.cells[14] ?? null);
        const annualAmount =
          rawAnnual !== null && rawAnnual !== 0 ? rawAnnual : monthSum;

        // 保留有填寫細項名稱或有金額的子項目
        if (subB !== '' || hasAnyMonth || annualAmount !== 0) {
          collectedSubItems.push({
            rowNumber: subRow.rowNumber,
            name: subB || activeRole.roleTag || '預算細項',
            roleTag: activeRole.roleTag,
            ownerRole: activeRole.ownerRole,
            months,
            annualAmount,
          });
        }

        cursor += 1;
      }

      if (detailItemCode && collectedSubItems.length > 0) {
        subItemsByItemCode.set(detailItemCode, collectedSubItems);
      }
    }

    // 4. 解析上半部雙軌總表（Rows headerIdx+1 .. summaryEndIdx-1）
    const rightHeader1 = cell(rows[headerIdx]!.cells, 16);
    const hasRightTable =
      /\d{2,3}-01/.test(rightHeader1) ||
      rightHeader1 === '1月' ||
      rightHeader1 === '一月';

    const allSheetRows: ParsedBudgetRow[] = [];
    const activeSheetRows: ParsedBudgetRow[] = [];

    for (let rIdx = headerIdx + 1; rIdx < summaryEndIdx; rIdx += 1) {
      const row = rows[rIdx]!;
      const rawCode = cell(row.cells, 0);
      const rawSummaryName = cell(row.cells, 1);
      if (!rawCode && !rawSummaryName) continue;
      if (rawCode.includes('合計') || rawSummaryName.includes('合計')) continue;

      const stdCat =
        findStandardAccountCategory(rawSummaryName) ??
        findStandardAccountCategory(rawCode);
      if (!stdCat && !rawCode) continue;

      const itemCode = stdCat?.itemCode ?? 'SE99';
      const category = stdCat?.categoryName ?? rawSummaryName;
      const sheetSummaryName =
        rawSummaryName || stdCat?.sheetSummaryName || category;

      // 修正部分空白專案範本公式誤參照 B11(0) 產生 "1160PR01" 的狀況
      const isTemplateZeroCodeBug =
        scope === 'project' &&
        /^11\d0(PR|SE)\d{2}$/i.test(rawCode) &&
        unitCode !== '0';

      const code =
        rawCode && !isTemplateZeroCodeBug
          ? rawCode
          : buildStandardBudgetCode({
              fiscalYear,
              unitCode,
              itemCode,
            });
      if (!code) continue;

      // 左表（Cols C–O，index 2..14）：預算編製現金流（含稅）
      let cashflowMonths: number[] = [];
      let cashflowSum = 0;
      for (let m = 0; m < 12; m += 1) {
        const v = parseNumericCell(row.cells[2 + m] ?? null) ?? 0;
        cashflowMonths.push(v);
        cashflowSum += v;
      }
      const rawCashflowAnnual = parseNumericCell(row.cells[14] ?? null);
      let annualCashflow =
        rawCashflowAnnual !== null && rawCashflowAnnual > 0
          ? rawCashflowAnnual
          : cashflowSum;

      // 若上半部因未重算公式而為 0，但下半部明細有金額，自動由下半部明細加總補齊
      const detailTotal = detailTotalsByItemCode.get(itemCode);
      const subItems = subItemsByItemCode.get(itemCode) ?? [];
      if (annualCashflow === 0) {
        if (detailTotal && detailTotal.annual > 0) {
          cashflowMonths = detailTotal.months;
          annualCashflow = detailTotal.annual;
        } else if (subItems.length > 0) {
          const subMonths = Array.from({ length: 12 }, (_, m) =>
            subItems.reduce((s, item) => s + (item.months[m] ?? 0), 0)
          );
          const subAnnual = subMonths.reduce((a, b) => a + b, 0);
          if (subAnnual > 0) {
            cashflowMonths = subMonths;
            annualCashflow = subAnnual;
          }
        }
      }

      // 右表（Cols Q–AC，index 16..28）：部門費用預算編製（未稅／權責）
      let expenseMonths: number[] = [];
      let expenseSum = 0;
      if (hasRightTable) {
        for (let m = 0; m < 12; m += 1) {
          const v = parseNumericCell(row.cells[16 + m] ?? null) ?? 0;
          expenseMonths.push(v);
          expenseSum += v;
        }
      }
      const rawExpenseAnnual = hasRightTable
        ? parseNumericCell(row.cells[28] ?? null)
        : null;
      let annualExpense =
        rawExpenseAnnual !== null && rawExpenseAnnual > 0
          ? rawExpenseAnnual
          : expenseSum;

      // 若右表未填且左表有金額（排除會計手動填寫之 SE11 折舊、SE12 攤提），依標準公式計算預設右表未稅金額
      if (
        annualExpense === 0 &&
        annualCashflow > 0 &&
        itemCode !== 'SE11' &&
        itemCode !== 'SE12'
      ) {
        expenseMonths = computeDefaultExpenseMonths(itemCode, cashflowMonths);
        annualExpense = expenseMonths.reduce((a, b) => a + b, 0);
      }

      // 由有金額之子細項自動組裝編列說明
      const activeSubItems = subItems.filter((s) => s.annualAmount > 0);
      const subItemsSummary =
        activeSubItems.length > 0
          ? activeSubItems
              .map(
                (s) => `${s.name} NT$${s.annualAmount.toLocaleString('en-US')}`
              )
              .join('；')
          : stdCat?.description ?? '';

      const parsedRow: ParsedBudgetRow = {
        rowNumber: row.rowNumber,
        code,
        departmentCode: scope === 'department' ? departmentCode : null,
        projectCode: scope === 'project' ? projectCode : null,
        category,
        fiscalYear,
        annualBudgetAmount: annualCashflow > 0 ? annualCashflow : null,
        ownerEmployeeCode,
        ownerName,
        itemCode,
        accountNumber: stdCat?.accountNumber,
        sheetSummaryName,
        cashflowMonths,
        expenseMonths,
        annualExpenseAmount: annualExpense > 0 ? annualExpense : 0,
        subItems,
        ...(itemCode === 'SE01' && headcountMonths.length === 12
          ? { headcountMonths }
          : {}),
        description: subItemsSummary,
        currency,
        exchangeRate,
      };

      allSheetRows.push(parsedRow);
      if (annualCashflow > 0 || annualExpense > 0) {
        activeSheetRows.push({
          ...parsedRow,
          annualBudgetAmount:
            annualCashflow > 0 ? annualCashflow : annualExpense,
        });
      }
    }

    if (allSheetRows.length > 0) {
      const totalCashflowAmount = allSheetRows.reduce(
        (s, r) => s + (r.annualBudgetAmount ?? 0),
        0
      );
      const totalExpenseAmount = allSheetRows.reduce(
        (s, r) => s + (r.annualExpenseAmount ?? 0),
        0
      );

      results.push({
        sheetName: sheet.name,
        scope,
        fiscalYear,
        departmentCode: scope === 'department' ? departmentCode : null,
        departmentName: scope === 'department' ? departmentName : null,
        projectCode: scope === 'project' ? projectCode : null,
        projectName: scope === 'project' ? projectName : null,
        ownerEmployeeCode,
        ownerName,
        currency,
        exchangeRate,
        headcountMonths,
        totalCashflowAmount,
        totalExpenseAmount,
        allRows: allSheetRows,
        activeRows: activeSheetRows,
      });
    }
  }

  return results;
}

function extractUnitAndYearFromSheet(
  sheetName: string,
  rows: SheetRow[]
): {
  departmentCode: string | null;
  projectCode: string | null;
  fiscalYear: string;
  ownerEmployeeCode: string | null;
} {
  let departmentCode: string | null = null;
  let projectCode: string | null = null;
  let fiscalYear = '116';
  let ownerEmployeeCode: string | null = null;

  for (const r of rows.slice(0, 6)) {
    const line = r.cells.map((c) => String(c ?? '')).join(' ');
    const deptMatch = line.match(/部門代碼[：:]\s*([A-Za-z0-9&-]+)/);
    if (deptMatch) departmentCode = deptMatch[1]!.trim();
    const projMatch = line.match(/專案代碼[：:]\s*([A-Za-z0-9_-]+)/);
    if (projMatch) projectCode = projMatch[1]!.trim();
    const yearMatch =
      line.match(/預算年度[：:]\s*(\d{3,4})/) ?? line.match(/(20\d{2})\s*年度/);
    if (yearMatch) {
      const y = Number(yearMatch[1]);
      fiscalYear = y > 1911 ? String(y - 1911) : String(y);
    }
    const ownerMatch = line.match(/負責人工號[：:]\s*([A-Za-z0-9_-]+)/);
    if (ownerMatch && ownerMatch[1]!.trim()) {
      ownerEmployeeCode = ownerMatch[1]!.trim();
    }
  }

  if (!departmentCode && !projectCode) {
    const parenMatch = sheetName.match(/\(([A-Za-z0-9&-]+)\)/);
    if (parenMatch) {
      const token = parenMatch[1]!.trim();
      if (
        KNOWN_DEPT_CODES.includes(token.toUpperCase()) ||
        /^[A-Z&]{2,5}$/.test(token)
      ) {
        departmentCode = token;
      } else {
        projectCode = token;
      }
    } else {
      const projPrefix = sheetName.match(/^(\d{3}[A-Za-z0-9_-]+)/);
      if (projPrefix) {
        projectCode = projPrefix[1]!.trim();
      } else if (KNOWN_DEPT_CODES.includes(sheetName.trim().toUpperCase())) {
        departmentCode = sheetName.trim().toUpperCase();
      }
    }
  }

  return { departmentCode, projectCode, fiscalYear, ownerEmployeeCode };
}

/**
 * 嘗試解析多工作表「部門預算表 / 專案預算表 / 預算差異分析表」格式
 * 支援：
 * 1. 公司正式 V1 雙軌（左表現金流 + 右表部門費用 + 下半部 XX明細(If Any)）格式
 * 2. 系統匯出之多工作表標準科目格式
 */
function parseStructuredMultiSheetWorkbook(
  sheets: { name: string; rows: SheetRow[] }[]
): { rows: ParsedBudgetRow[]; sheetDetails: ParsedBudgetSheetDetail[] } | null {
  const lookup = extractLookupDirectory(sheets);
  const corporateSheetDetails: ParsedBudgetSheetDetail[] = [];

  for (const sheet of sheets) {
    if (isAuxiliaryReferenceSheet(sheet.name)) continue;
    const dualParsed = parseCorporateDualTableSheet(sheet, lookup);
    if (dualParsed.length > 0) {
      corporateSheetDetails.push(...dualParsed);
    }
  }

  if (corporateSheetDetails.length > 0) {
    const activeRows = corporateSheetDetails.flatMap((d) => d.activeRows);
    return {
      rows: activeRows,
      sheetDetails: corporateSheetDetails,
    };
  }

  // Fallback：系統產出之「會計科目編號 | 會計科目名稱 | 預算編號 | 1月..12月 | 全年預算合計」格式
  const results: ParsedBudgetRow[] = [];

  for (const sheet of sheets) {
    if (isAuxiliaryReferenceSheet(sheet.name)) {
      continue;
    }

    const headerIdx = sheet.rows.findIndex((r) =>
      r.cells.some((c) => {
        const s = String(c ?? '').trim();
        return s.includes('會計科目') || s === '科目編號' || s === '科目代碼';
      })
    );
    if (headerIdx === -1) continue;

    const headerCells = sheet.rows[headerIdx]!.cells.map((c) =>
      String(c ?? '').trim()
    );
    const acctNoCol = headerCells.findIndex((h) => h.includes('科目編號'));
    const acctNameCol = headerCells.findIndex(
      (h) => h.includes('科目名稱') || h === '會計科目'
    );
    const budgetCodeCol = headerCells.findIndex(
      (h) => h.includes('預算編號') || h.includes('預算代號')
    );
    const itemCodeCol = headerCells.findIndex((h) => h.includes('科目代碼'));
    const totalBudgetCol = headerCells.findIndex(
      (h) =>
        h.includes('全年預算') ||
        h.includes('年度預算') ||
        h.includes('編列預算') ||
        h.includes('預算合計')
    );
    const histActualCol = headerCells.findIndex((h) => h.includes('實際'));
    const janCol = headerCells.findIndex((h) => h === '1月' || h === '一月');

    const meta = extractUnitAndYearFromSheet(sheet.name, sheet.rows);
    if (!meta.departmentCode && !meta.projectCode) continue;

    const unitCode = (meta.departmentCode ?? meta.projectCode)!;
    const prevRocYear = String(
      Math.max(100, (Number(meta.fiscalYear) || 116) - 1)
    );

    for (const row of sheet.rows.slice(headerIdx + 1)) {
      const acctNo = acctNoCol >= 0 ? cell(row.cells, acctNoCol) : '';
      const acctName = acctNameCol >= 0 ? cell(row.cells, acctNameCol) : '';
      const rawItemCode = itemCodeCol >= 0 ? cell(row.cells, itemCodeCol) : '';
      const rawBudgetCode =
        budgetCodeCol >= 0 ? cell(row.cells, budgetCodeCol) : '';

      if (
        acctNo.includes('合計') ||
        acctName.includes('合計') ||
        acctName.includes('總計')
      ) {
        continue;
      }

      const stdCat =
        findStandardAccountCategory(rawItemCode) ??
        findStandardAccountCategory(acctNo) ??
        findStandardAccountCategory(acctName);

      if (!stdCat && !rawBudgetCode) continue;

      const category = acctName || stdCat?.categoryName || '';
      const code =
        rawBudgetCode ||
        (stdCat
          ? buildStandardBudgetCode({
              fiscalYear: meta.fiscalYear,
              unitCode,
              itemCode: stdCat.itemCode,
            })
          : '');
      if (!code || !category) continue;

      let amount: number | null =
        totalBudgetCol >= 0
          ? parseNumericCell(row.cells[totalBudgetCol] ?? null)
          : null;

      if ((amount === null || amount === 0) && janCol >= 0) {
        let sum12 = 0;
        let hasMonthNumber = false;
        for (let m = 0; m < 12; m += 1) {
          const v = parseNumericCell(row.cells[janCol + m] ?? null);
          if (v !== null) {
            sum12 += v;
            hasMonthNumber = true;
          }
        }
        if (hasMonthNumber && sum12 > 0) amount = sum12;
      }

      const histActual =
        histActualCol >= 0
          ? parseNumericCell(row.cells[histActualCol] ?? null)
          : null;

      if (
        (amount === null || amount === 0) &&
        (histActual === null || histActual === 0)
      ) {
        continue;
      }

      if (amount !== null && amount !== 0) {
        results.push({
          rowNumber: row.rowNumber,
          code,
          departmentCode: meta.departmentCode,
          projectCode: meta.projectCode,
          category,
          fiscalYear: meta.fiscalYear,
          annualBudgetAmount: amount,
          ownerEmployeeCode: meta.ownerEmployeeCode,
          historicalActualAmount: histActual,
          historicalFiscalYear: prevRocYear,
        });
      }
    }
  }

  return results.length > 0 ? { rows: results, sheetDetails: [] } : null;
}

export async function parseBudgetWorkbookDetailed(
  buffer: Buffer
): Promise<ParsedBudgetWorkbookDetail> {
  if (buffer.length > MAX_BUDGET_FILE_BYTES) {
    throw new WorkbookRejected('file_too_large');
  }
  const zip = checkZipArchive(buffer);
  if (!zip.ok) throw new WorkbookRejected(zip.reason);
  const workbook = await loadWorkbook(buffer);

  const firstSheetRows = readRows(workbook.worksheets[0]);
  const firstHeader =
    firstSheetRows[0]?.cells.map((c) => String(c ?? '').trim()) ?? [];
  const isFlatFormat =
    firstHeader[0]?.includes('預算編號') &&
    firstHeader.length >= 6 &&
    firstHeader[1]?.includes('部門') &&
    firstHeader[2]?.includes('專案');

  if (!isFlatFormat && workbook.worksheets.length >= 1) {
    const structured = parseStructuredMultiSheetWorkbook(
      workbook.worksheets.map((ws) => ({ name: ws.name, rows: readRows(ws) }))
    );
    if (structured) {
      if (structured.rows.length > MAX_BUDGET_ROWS) {
        throw new WorkbookRejected('too_many_rows');
      }
      return {
        rows: structured.rows,
        sheets: structured.sheetDetails,
      };
    }
  }

  // 7 欄標準平坦清單格式（預算編號 | 部門代碼 | 專案代碼 | 類別 | 年度 | 年度預算金額 | 負責人工號）
  const rows = firstSheetRows.slice(1);
  if (rows.length > MAX_BUDGET_ROWS) throw new WorkbookRejected('too_many_rows');

  const result: ParsedBudgetRow[] = [];
  for (const { rowNumber, cells } of rows) {
    const code = cell(cells, 0);
    if (code === '') continue;
    const rawAmount = cells[5];
    const fiscalYear = cell(cells, 4);
    const prevYearNum = Number(fiscalYear);
    const histActual = parseNumericCell(cells[7] ?? null);
    result.push({
      rowNumber,
      code,
      departmentCode: cellOrNull(cells, 1),
      projectCode: cellOrNull(cells, 2),
      category: cell(cells, 3),
      fiscalYear,
      annualBudgetAmount: typeof rawAmount === 'number' ? rawAmount : null,
      ownerEmployeeCode: cellOrNull(cells, 6),
      ...(histActual !== null
        ? {
            historicalActualAmount: histActual,
            historicalFiscalYear:
              Number.isFinite(prevYearNum) && prevYearNum > 1
                ? String(prevYearNum - 1)
                : null,
          }
        : {}),
    });
  }
  return { rows: result, sheets: [] };
}

export async function parseBudgetWorkbook(
  buffer: Buffer
): Promise<ParsedBudgetRow[]> {
  const detailed = await parseBudgetWorkbookDetailed(buffer);
  return detailed.rows;
}
