'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { parseBudgetExcelForEditor } from '@/lib/budget-codes/actions';
import {
  STANDARD_ACCOUNT_CATEGORIES,
  buildStandardBudgetCode,
  computeDefaultExpenseMonths,
  findStandardAccountCategory,
  getExpenseRuleLabel,
} from '@/lib/budget-codes/constants';
import type {
  BudgetSubItem,
  BudgetSubItemRole,
} from '@/lib/budget-codes/parse-budget-workbook';
import {
  followExpenseMonths,
  followPayrollSubItems,
  isPayrollLinked,
  missingPayrollItems,
  salaryMonths,
} from '@/lib/budget-codes/row-sync';
import type { PickerOptions } from '@/lib/custom-forms/queries';
import type { FieldDef } from '@/lib/custom-forms/schema';
import type { TableValue } from '@/lib/custom-forms/validate';
import { amountText } from './submission-fields';

type TableField = Extract<FieldDef, { type: 'table' }>;
type Row = Record<string, unknown>;

const MONTH_KEYS = [
  'm1',
  'm2',
  'm3',
  'm4',
  'm5',
  'm6',
  'm7',
  'm8',
  'm9',
  'm10',
  'm11',
  'm12',
] as const;

const EXPENSE_MONTH_KEYS = [
  'expenseM1',
  'expenseM2',
  'expenseM3',
  'expenseM4',
  'expenseM5',
  'expenseM6',
  'expenseM7',
  'expenseM8',
  'expenseM9',
  'expenseM10',
  'expenseM11',
  'expenseM12',
] as const;

function getRowSubItems(row: Row): BudgetSubItem[] {
  if (Array.isArray(row.subItems)) return row.subItems as BudgetSubItem[];
  if (typeof row.subItemsJson === 'string' && row.subItemsJson.trim()) {
    try {
      const parsed = JSON.parse(row.subItemsJson);
      if (Array.isArray(parsed)) return parsed as BudgetSubItem[];
    } catch {
      // ignore
    }
  }
  return [];
}

function getRowHeadcount(row: Row): number[] {
  if (Array.isArray(row.headcountMonths)) {
    return row.headcountMonths.map((v) => parseNum(v));
  }
  if (typeof row.headcountJson === 'string' && row.headcountJson.trim()) {
    try {
      const parsed = JSON.parse(row.headcountJson);
      if (Array.isArray(parsed)) return parsed.map((v) => parseNum(v));
    } catch {
      // ignore
    }
  }
  return [];
}

function parseNum(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/,/g, '').trim();
    if (!cleaned) return 0;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function getRowItemCode(row: Row): string {
  const std =
    findStandardAccountCategory(String(row.itemCode ?? '')) ??
    findStandardAccountCategory(String(row.category ?? ''));
  return std?.itemCode ?? String(row.itemCode || 'SE99');
}

const getRowCashMonths = (row: Row) =>
  MONTH_KEYS.map((mk) => parseNum(row[mk]));

/** 右表 1~12 月：以存檔欄位 expenseMonthsJson 為準（退回修改時只剩此欄），從未填寫過才用換算值 */
function getRowExpenseMonths(row: Row): number[] {
  if (typeof row.expenseMonthsJson === 'string' && row.expenseMonthsJson.trim()) {
    try {
      const parsed = JSON.parse(row.expenseMonthsJson);
      if (Array.isArray(parsed) && parsed.length === 12) {
        return parsed.map((v) => parseNum(v));
      }
    } catch {
      // ignore
    }
  }
  return computeDefaultExpenseMonths(getRowItemCode(row), getRowCashMonths(row));
}

function withExpenseMonths(row: Row, months: number[]): Row {
  const next: Row = { ...row };
  EXPENSE_MONTH_KEYS.forEach((ek, idx) => {
    next[ek] = months[idx] ? String(months[idx]) : '';
  });
  next.expenseMonthsJson = JSON.stringify(months);
  next.annualExpenseAmount = String(months.reduce((a, b) => a + b, 0));
  return next;
}

/** 左表或科目變更後連動右表；會計調整過的月份保留 */
function followExpense(prev: Row, next: Row): Row {
  return withExpenseMonths(
    next,
    followExpenseMonths(
      { itemCode: getRowItemCode(prev), cashMonths: getRowCashMonths(prev) },
      { itemCode: getRowItemCode(next), cashMonths: getRowCashMonths(next) },
      getRowExpenseMonths(prev)
    )
  );
}

function sumMonths(row: Row): { sum: number; hasAny: boolean } {
  let sum = 0;
  let hasAny = false;
  for (const k of MONTH_KEYS) {
    const raw = String(row[k] ?? '').replace(/,/g, '').trim();
    if (raw !== '') {
      const n = Number(raw);
      if (Number.isFinite(n)) {
        sum += n;
        hasAny = true;
      }
    }
  }
  return { sum, hasAny };
}

/** 判斷該列是否為使用者自行新增之會計科目（僅使用者新增之科目可更改會計科目與刪除；財會派發科目則鎖定） */
function isUserAddedRow(row: Row): boolean {
  return row.rowOrigin === 'user_added' || row.isUserAdded === true;
}

/** 取得該列標準化會計科目識別鍵（供跨年度科目對齊比對） */
function getSubjectMatchKey(row: Row): string {
  const std =
    findStandardAccountCategory(String(row.category ?? '')) ??
    findStandardAccountCategory(String(row.itemCode ?? ''));
  if (std) return std.itemCode;
  const cat = String(row.category ?? '').trim();
  if (cat) return `CAT:${cat}`;
  const code = String(row.code ?? '').trim();
  return `CODE:${code}`;
}

export function BudgetRequestItemsEditor({
  field,
  value,
  onChange,
  errors,
  options,
  fiscalYear,
  budgetScope,
  targetDepartmentId,
  targetProjectId,
}: {
  field: TableField;
  value: TableValue;
  onChange: (v: TableValue) => void;
  errors: Record<string, string>;
  options: PickerOptions;
  fiscalYear: string;
  budgetScope: string;
  targetDepartmentId: string;
  targetProjectId: string;
}) {
  const [viewMode, setViewMode] = useState<
    'monthly' | 'expense' | 'variance' | 'all'
  >('monthly');
  /** 在編列主表每一格內顯示「去年填寫資料」輔助抄寫對照（可隨時按按鈕開啟／隱藏） */
  const [showPrevYearInCells, setShowPrevYearInCells] = useState<boolean>(true);
  const [evenDistAmount, setEvenDistAmount] = useState<Record<number, string>>(
    {}
  );
  const [expandedSubRows, setExpandedSubRows] = useState<
    Record<number, boolean>
  >({});
  const excelInputRef = useRef<HTMLInputElement>(null);
  const [importingExcel, setImportingExcel] = useState(false);
  const [importBanner, setImportBanner] = useState<{
    tone: 'ok' | 'err';
    text: string;
  } | null>(null);

  const selectedDept = useMemo(
    () => options.departments.find((d) => d.id === targetDepartmentId),
    [options.departments, targetDepartmentId]
  );
  const selectedProj = useMemo(
    () => options.projects.find((p) => p.id === targetProjectId),
    [options.projects, targetProjectId]
  );

  const unitCode = useMemo(() => {
    if (budgetScope === 'project') {
      if (selectedProj?.code) return selectedProj.code;
      const m = selectedProj?.label.match(/^([A-Za-z0-9_-]+)/);
      return m ? m[1]! : '';
    }
    if (selectedDept?.code) return selectedDept.code;
    const m = selectedDept?.label.match(/^([A-Za-z0-9&-]+)[｜|]/);
    return m ? m[1]! : '';
  }, [budgetScope, selectedDept, selectedProj]);

  const rocYear = useMemo(() => {
    const fy = (fiscalYear || '116').trim();
    const num = Number(fy);
    return Number.isFinite(num) && num > 1911
      ? String(num - 1911)
      : fy || '116';
  }, [fiscalYear]);

  const prevRocYear = useMemo(() => {
    const num = Number(rocYear);
    return Number.isFinite(num) ? String(num - 1) : '115';
  }, [rocYear]);

  const westYear = useMemo(() => {
    const num = Number(rocYear);
    return Number.isFinite(num) && num < 1911 ? String(num + 1911) : rocYear;
  }, [rocYear]);

  const prevWestYear = useMemo(() => {
    const num = Number(westYear);
    return Number.isFinite(num) ? String(num - 1) : '去年';
  }, [westYear]);

  const rows = useMemo(() => value?.rows ?? [], [value?.rows]);

  /** 產生與同表格式一致的預算編號（例如專案 112BD003 在 116 年度編列時統一產生 116112BD003SE01） */
  const formatConsistentBudgetCode = (
    yearStr: string,
    unitStr: string,
    itemCodeStr: string
  ) => {
    const cleanYear = yearStr.trim();
    const cleanUnit = unitStr.trim();
    const cleanItem = itemCodeStr.trim().toUpperCase();
    if (!cleanUnit || !cleanItem) return '';
    if (cleanUnit.startsWith(cleanYear)) {
      return `${cleanUnit}${cleanItem}`;
    }
    return `${cleanYear}${cleanUnit}${cleanItem}`;
  };

  const updateRows = (nextRows: Row[]) => {
    onChange({ ...value, rows: nextRows });
  };

  // 自動正規化舊版草稿中不一致的科目名稱與科目編號
  useEffect(() => {
    let changed = false;
    const normalized = rows.map((r) => {
      const catStr = String(r.category ?? '').trim();
      const accStr = String(r.accountNumber ?? '').trim();
      if (catStr === '研究發展費-認證測試' || accStr === '62880114') {
        changed = true;
        const std = findStandardAccountCategory('SE23')!;
        return {
          ...r,
          category: std.categoryName,
          itemCode: std.itemCode,
          accountNumber: std.accountNumber,
          code: unitCode
            ? formatConsistentBudgetCode(rocYear, unitCode, std.itemCode)
            : String(r.code ?? '').replace(/SE09$/, 'SE23'),
          rowOrigin: r.rowOrigin || 'finance_dispatch',
        };
      }
      if (catStr === '研究發展費-材料及零件' || accStr === '51880101') {
        changed = true;
        const std = findStandardAccountCategory('PR01')!;
        return {
          ...r,
          category: std.categoryName,
          itemCode: std.itemCode,
          accountNumber: std.accountNumber,
          rowOrigin: r.rowOrigin || 'finance_dispatch',
        };
      }
      const matchedByCat = findStandardAccountCategory(catStr);
      if (
        matchedByCat &&
        (r.itemCode !== matchedByCat.itemCode ||
          r.accountNumber !== matchedByCat.accountNumber)
      ) {
        changed = true;
        return {
          ...r,
          itemCode: matchedByCat.itemCode,
          accountNumber: matchedByCat.accountNumber,
          code: unitCode
            ? formatConsistentBudgetCode(
                rocYear,
                unitCode,
                matchedByCat.itemCode
              )
            : r.code,
          rowOrigin: r.rowOrigin || 'finance_dispatch',
        };
      }
      return r;
    });
    if (changed) {
      updateRows(normalized);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length, unitCode, rocYear]);

  // 取得去年（prevRocYear，如 115 年度）該部門或專案實際填寫送出的歷史預算明細列
  const prevYearHistoricalRows = useMemo((): Row[] => {
    const scopeKey = budgetScope === 'project' ? 'project' : 'department';
    const histList = options.historicalBudgetSubmissions ?? [];
    const matchedSubmission =
      histList.find(
        (h) =>
          h.fiscalYear === prevRocYear &&
          h.budgetScope === scopeKey &&
          (scopeKey === 'project'
            ? !targetProjectId || h.targetProjectId === targetProjectId
            : !targetDepartmentId || h.targetDepartmentId === targetDepartmentId)
      ) ??
      histList.find(
        (h) => h.fiscalYear === prevRocYear && h.budgetScope === scopeKey
      );

    if (matchedSubmission && matchedSubmission.rows.length > 0) {
      return matchedSubmission.rows;
    }

    // Fallback：若資料庫尚未查詢到歷史單據，則由目前列上的 prevApprovedBudget 加上示範之「去年有編、今年未編」科目組合成去年填寫資料
    const fallbackFromCurrent: Row[] = rows
      .filter((r) => parseNum(r.prevApprovedBudget) > 0)
      .map((r) => {
        const std =
          findStandardAccountCategory(String(r.category ?? '')) ??
          findStandardAccountCategory(String(r.itemCode ?? ''));
        const itemCode = String(std?.itemCode ?? r.itemCode ?? 'SE01');
        const effUnit = unitCode || (scopeKey === 'project' ? 'PROJ' : 'DEPT');
        const prevTotal = parseNum(r.prevApprovedBudget);
        const perM = Math.floor(prevTotal / 12);
        const rem = prevTotal - perM * 12;
        const mObj: Record<string, string> = {};
        MONTH_KEYS.forEach((mk, idx) => {
          mObj[mk] = String(idx === 11 ? perM + rem : perM);
        });
        return {
          code: buildStandardBudgetCode({
            fiscalYear: prevRocYear,
            unitCode: effUnit,
            itemCode,
          }),
          category: std?.categoryName ?? r.category,
          itemCode,
          accountNumber: std?.accountNumber ?? r.accountNumber,
          ...mObj,
          annualBudgetAmount: String(prevTotal),
          description: `${prevRocYear} 年度（${prevWestYear} 年）核定編列之${std?.categoryName ?? r.category}預算。`,
        };
      });

    const extraDroppedCat =
      scopeKey === 'project'
        ? findStandardAccountCategory('SE07')!
        : findStandardAccountCategory('SE06')!;
    const effUnit = unitCode || (scopeKey === 'project' ? 'PROJ' : 'DEPT');
    if (
      !fallbackFromCurrent.some((r) => r.itemCode === extraDroppedCat.itemCode)
    ) {
      fallbackFromCurrent.push({
        code: buildStandardBudgetCode({
          fiscalYear: prevRocYear,
          unitCode: effUnit,
          itemCode: extraDroppedCat.itemCode,
        }),
        category: extraDroppedCat.categoryName,
        itemCode: extraDroppedCat.itemCode,
        accountNumber: extraDroppedCat.accountNumber,
        m1: '15000',
        m2: '15000',
        m3: '15000',
        m4: '15000',
        m5: '15000',
        m6: '15000',
        m7: '15000',
        m8: '15000',
        m9: '15000',
        m10: '15000',
        m11: '15000',
        m12: '15000',
        annualBudgetAmount: '180000',
        description: `${prevRocYear} 年度原編列之${extraDroppedCat.categoryName}（${rocYear} 年度起調整不續編）。`,
      });
    }

    return fallbackFromCurrent;
  }, [
    budgetScope,
    options.historicalBudgetSubmissions,
    prevRocYear,
    prevWestYear,
    rocYear,
    rows,
    targetDepartmentId,
    targetProjectId,
    unitCode,
  ]);

  // 建立「去年科目索引 Map」以及「去年有編列、但今年沒有的多出科目清單（置於表格最下方）」
  const { prevByKey, droppedPrevYearRows } = useMemo(() => {
    const map = new Map<string, Row>();
    for (const pr of prevYearHistoricalRows) {
      map.set(getSubjectMatchKey(pr), pr);
    }
    const currentKeys = new Set(rows.map((r) => getSubjectMatchKey(r)));
    const dropped = prevYearHistoricalRows.filter(
      (pr) => !currentKeys.has(getSubjectMatchKey(pr))
    );
    return { prevByKey: map, droppedPrevYearRows: dropped };
  }, [prevYearHistoricalRows, rows]);

  const NON_NEGATIVE_COLS = new Set<string>([
    'prevApprovedBudget',
    'prevActualAmount',
    'annualBudgetAmount',
    'annualExpenseAmount',
    ...MONTH_KEYS,
    ...EXPENSE_MONTH_KEYS,
  ]);

  const blockMinusKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === '-' || e.key === '－') {
      e.preventDefault();
    }
  };

  const setCell = (rowIndex: number, colId: string, rawVal: string) => {
    const targetRow = rows[rowIndex];
    if (!targetRow) return;

    // 財會派發之科目列：鎖定會計科目（category、itemCode、accountNumber）與預算編號（code），不可更改
    const userAdded = isUserAddedRow(targetRow);
    if (
      !userAdded &&
      (colId === 'category' ||
        colId === 'code' ||
        colId === 'itemCode' ||
        colId === 'accountNumber')
    ) {
      return;
    }

    const sanitizedVal = NON_NEGATIVE_COLS.has(colId)
      ? rawVal.replace(/[-－]/g, '')
      : rawVal;

    const nextRows = rows.map((r, idx) => {
      if (idx !== rowIndex) return r;
      let updated: Row = { ...r, [colId]: sanitizedVal };

      // 當使用者在「自訂新增科目」選擇會計科目時，自動帶入科目代碼、8碼科目編號、標準預算編號與預設說明
      if (colId === 'category' && userAdded) {
        const std = findStandardAccountCategory(sanitizedVal);
        if (std) {
          updated.itemCode = std.itemCode;
          updated.accountNumber = std.accountNumber;
          const effUnit =
            unitCode || (budgetScope === 'project' ? 'PROJ' : 'DEPT');
          const baseCode = formatConsistentBudgetCode(
            rocYear,
            effUnit,
            std.itemCode
          );
          const codeTaken = rows.some(
            (other, oIdx) =>
              oIdx !== rowIndex && String(other.code ?? '') === baseCode
          );
          updated.code = codeTaken ? `${baseCode}-${rowIndex + 1}` : baseCode;
          // 同步檢查去年是否有此科目，若有則自動帶入去年核定與實際執行數
          const matchedPrev = prevByKey.get(std.itemCode);
          if (matchedPrev) {
            updated.prevApprovedBudget = String(
              matchedPrev.annualBudgetAmount ?? '0'
            );
            updated.prevActualAmount = String(
              matchedPrev.prevActualAmount ??
                matchedPrev.annualBudgetAmount ??
                '0'
            );
          } else {
            updated.prevApprovedBudget = '0';
            updated.prevActualAmount = '0';
          }
          if (!String(updated.description ?? '').trim()) {
            updated.description = std.description;
          }
          updated = followExpense(r, updated);
        }
      }

      // 當編輯左表 1~12 月任一月份金額時，自動加總至 annualBudgetAmount = SUM(m1..m12)，並連動計算右表未稅部門費用
      if ((MONTH_KEYS as readonly string[]).includes(colId)) {
        const { sum, hasAny } = sumMonths(updated);
        if (hasAny) {
          updated.annualBudgetAmount = sum > 0 ? String(sum) : '0';
        }
        updated = followExpense(r, updated);
      }

      // 當會計人員在右表（部門費用預算編製）直接微調 expenseM1..expenseM12 時，自動加總至 annualExpenseAmount
      if ((EXPENSE_MONTH_KEYS as readonly string[]).includes(colId)) {
        const expArr = getRowExpenseMonths(r);
        expArr[(EXPENSE_MONTH_KEYS as readonly string[]).indexOf(colId)] =
          parseNum(sanitizedVal);
        updated = { ...withExpenseMonths(updated, expArr), [colId]: sanitizedVal };
      }

      return updated;
    });
    updateRows(nextRows);
  };

  /** 由子細項清單自動重算父列之左表現金流 m1..m12、annualBudgetAmount、右表未稅費用與說明 */
  const withSubItems = (r: Row, nextSubItems: BudgetSubItem[]): Row => {
    const updated: Row = {
      ...r,
      subItems: nextSubItems,
      subItemsJson: nextSubItems.length > 0 ? JSON.stringify(nextSubItems) : '',
    };
    if (nextSubItems.length === 0) return updated;
    const monthSums = Array.from({ length: 12 }, (_, mIdx) =>
      nextSubItems.reduce((s, item) => s + (Number(item.months[mIdx]) || 0), 0)
    );
    MONTH_KEYS.forEach((mk, mIdx) => {
      updated[mk] = monthSums[mIdx]! > 0 ? String(monthSums[mIdx]) : '';
    });
    updated.annualBudgetAmount = String(monthSums.reduce((a, b) => a + b, 0));
    const activeSubs = nextSubItems.filter((s) => s.annualAmount > 0);
    if (activeSubs.length > 0) {
      updated.description = activeSubs
        .map((s) => `${s.name} NT$${s.annualAmount.toLocaleString('en-US')}`)
        .join('；')
        .slice(0, 480);
    }
    return followExpense(r, updated);
  };

  const syncRowFromSubItems = (
    rowIndex: number,
    nextSubItems: BudgetSubItem[]
  ) => {
    const target = rows[rowIndex];
    if (!target) return;
    // 在職薪資變更時，連動勞健保（SE08）與退休金（SE18）中以 % 計算的細項
    const isPayroll = getRowItemCode(target) === 'SE01';
    const prevSalary = isPayroll ? salaryMonths(getRowSubItems(target)) : null;
    const nextSalary = isPayroll ? salaryMonths(nextSubItems) : null;

    updateRows(
      rows.map((r, idx) => {
        if (idx === rowIndex) return withSubItems(r, nextSubItems);
        if (!prevSalary || !nextSalary || !isPayrollLinked(getRowItemCode(r))) {
          return r;
        }
        if (prevSalary.every((v, m) => v === nextSalary[m])) return r;
        const subs = getRowSubItems(r);
        if (subs.length === 0) return r;
        return withSubItems(
          r,
          followPayrollSubItems(subs, prevSalary, nextSalary)
        );
      })
    );
  };

  const toggleSubRowExpand = (rowIndex: number) => {
    setExpandedSubRows((prev) => ({
      ...prev,
      [rowIndex]: !prev[rowIndex],
    }));
  };

  /** 第一筆細項沿用該列已填的月份金額，避免一新增細項就把原本填的數字歸零 */
  const firstItemAmounts = (row: Row, currentSubs: BudgetSubItem[]) => {
    const months =
      currentSubs.length === 0
        ? getRowCashMonths(row)
        : Array<number>(12).fill(0);
    return { months, annualAmount: months.reduce((a, b) => a + b, 0) };
  };

  const addSubItemToRow = (rowIndex: number, role: BudgetSubItemRole = 'manager') => {
    const target = rows[rowIndex];
    if (!target) return;
    const currentSubs = getRowSubItems(target);
    const roleTag =
      role === 'hr'
        ? '*人資填寫'
        : role === 'accounting'
          ? '*會計填寫'
          : '*部門主管填寫';
    const nextSubs: BudgetSubItem[] = [
      ...currentSubs,
      {
        rowNumber: currentSubs.length + 1,
        name: `新增細項 ${currentSubs.length + 1}`,
        roleTag,
        ownerRole: role,
        ...firstItemAmounts(target, currentSubs),
      },
    ];
    setExpandedSubRows((prev) => ({ ...prev, [rowIndex]: true }));
    syncRowFromSubItems(rowIndex, nextSubs);
  };

  const addPayrollItems = (rowIndex: number, items: BudgetSubItem[]) => {
    const target = rows[rowIndex];
    if (!target) return;
    const currentSubs = getRowSubItems(target);
    const isSalary = getRowItemCode(target) === 'SE01';
    syncRowFromSubItems(rowIndex, [
      ...currentSubs,
      ...items.map((item, idx) => ({
        ...item,
        ...(isSalary ? firstItemAmounts(target, currentSubs) : {}),
        rowNumber: currentSubs.length + idx + 1,
      })),
    ]);
  };

  const updateSubItemMeta = (
    rowIndex: number,
    subIdx: number,
    patch: Partial<Pick<BudgetSubItem, 'name' | 'ownerRole' | 'roleTag'>>
  ) => {
    const target = rows[rowIndex];
    if (!target) return;
    const currentSubs = getRowSubItems(target);
    const nextSubs = currentSubs.map((s, idx) =>
      idx === subIdx ? { ...s, ...patch } : s
    );
    syncRowFromSubItems(rowIndex, nextSubs);
  };

  const updateSubItemMonth = (
    rowIndex: number,
    subIdx: number,
    monthIdx: number,
    rawVal: string
  ) => {
    const target = rows[rowIndex];
    if (!target) return;
    const val = parseNum(rawVal.replace(/[-－]/g, ''));
    const currentSubs = getRowSubItems(target);
    const nextSubs = currentSubs.map((s, idx) => {
      if (idx !== subIdx) return s;
      const nextMonths = s.months.map((m, mI) => (mI === monthIdx ? val : m));
      const nextAnnual = nextMonths.reduce((a, b) => a + b, 0);
      return {
        ...s,
        months: nextMonths,
        annualAmount: nextAnnual,
      };
    });
    syncRowFromSubItems(rowIndex, nextSubs);
  };

  const removeSubItemFromRow = (rowIndex: number, subIdx: number) => {
    const target = rows[rowIndex];
    if (!target) return;
    const currentSubs = getRowSubItems(target);
    const nextSubs = currentSubs.filter((_, idx) => idx !== subIdx);
    syncRowFromSubItems(rowIndex, nextSubs);
  };

  const updateHeadcountMonth = (
    rowIndex: number,
    monthIdx: number,
    rawVal: string
  ) => {
    const target = rows[rowIndex];
    if (!target) return;
    const currentHc = getRowHeadcount(target);
    const baseHc =
      currentHc.length === 12 ? [...currentHc] : Array(12).fill(0);
    baseHc[monthIdx] = Math.max(0, Math.round(parseNum(rawVal)));
    updateRows(
      rows.map((r, idx) =>
        idx === rowIndex
          ? { ...r, headcountMonths: baseHc, headcountJson: JSON.stringify(baseHc) }
          : r
      )
    );
  };

  /** 從 Excel 檔案（如 2027年度部門預算表-AD.xlsx）直接匯入雙軌 1~12 月與子細項明細至目前線上表單 */
  const handleExcelUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingExcel(true);
    setImportBanner(null);

    const fd = new FormData();
    fd.set('file', file);
    const res = await parseBudgetExcelForEditor(fd);
    setImportingExcel(false);
    if (excelInputRef.current) {
      excelInputRef.current.value = '';
    }

    if (!res.ok) {
      setImportBanner({ tone: 'err', text: res.error });
      return;
    }

    // 優先挑選與目前選擇之部門/專案相符的分頁，否則取第一個分頁
    const matchedSheet =
      res.sheets.find((s) =>
        budgetScope === 'project'
          ? s.projectCode === unitCode
          : s.departmentCode === unitCode
      ) ?? res.sheets[0];

    if (matchedSheet && matchedSheet.allRows.length > 0) {
      const importedExpanded: Record<number, boolean> = {};
      const nextRows: Row[] = matchedSheet.allRows.map((pr, idx) => {
        const std =
          findStandardAccountCategory(pr.itemCode ?? '') ??
          findStandardAccountCategory(pr.category);
        const itemCode = pr.itemCode ?? std?.itemCode ?? 'SE99';
        const matchedPrev = prevByKey.get(itemCode);
        const cm = pr.cashflowMonths ?? Array(12).fill(0);
        const em = pr.expenseMonths ?? Array(12).fill(0);
        const subs = pr.subItems ?? [];
        const hc = pr.headcountMonths ?? [];
        if (subs.length > 0) {
          importedExpanded[idx] = true;
        }
        return {
          code: pr.code,
          category: std?.categoryName ?? pr.category,
          sheetSummaryName: pr.sheetSummaryName ?? pr.category,
          itemCode,
          accountNumber: pr.accountNumber ?? std?.accountNumber ?? '',
          rowOrigin: 'excel_import',
          prevApprovedBudget: matchedPrev
            ? String(matchedPrev.annualBudgetAmount ?? '0')
            : '0',
          prevActualAmount:
            pr.historicalActualAmount != null
              ? String(pr.historicalActualAmount)
              : matchedPrev
                ? String(
                    matchedPrev.prevActualAmount ??
                      matchedPrev.annualBudgetAmount ??
                      '0'
                  )
                : '0',
          m1: cm[0] ? String(cm[0]) : '0',
          m2: cm[1] ? String(cm[1]) : '0',
          m3: cm[2] ? String(cm[2]) : '0',
          m4: cm[3] ? String(cm[3]) : '0',
          m5: cm[4] ? String(cm[4]) : '0',
          m6: cm[5] ? String(cm[5]) : '0',
          m7: cm[6] ? String(cm[6]) : '0',
          m8: cm[7] ? String(cm[7]) : '0',
          m9: cm[8] ? String(cm[8]) : '0',
          m10: cm[9] ? String(cm[9]) : '0',
          m11: cm[10] ? String(cm[10]) : '0',
          m12: cm[11] ? String(cm[11]) : '0',
          annualBudgetAmount: String(pr.annualBudgetAmount ?? 0),
          expenseM1: em[0] ? String(em[0]) : '0',
          expenseM2: em[1] ? String(em[1]) : '0',
          expenseM3: em[2] ? String(em[2]) : '0',
          expenseM4: em[3] ? String(em[3]) : '0',
          expenseM5: em[4] ? String(em[4]) : '0',
          expenseM6: em[5] ? String(em[5]) : '0',
          expenseM7: em[6] ? String(em[6]) : '0',
          expenseM8: em[7] ? String(em[7]) : '0',
          expenseM9: em[8] ? String(em[8]) : '0',
          expenseM10: em[9] ? String(em[9]) : '0',
          expenseM11: em[10] ? String(em[10]) : '0',
          expenseM12: em[11] ? String(em[11]) : '0',
          expenseMonthsJson: JSON.stringify(em),
          annualExpenseAmount: String(pr.annualExpenseAmount ?? 0),
          subItems: subs,
          subItemsJson:
            subs.length > 0 ? JSON.stringify(subs) : '',
          headcountMonths: hc,
          headcountJson: hc.length > 0 ? JSON.stringify(hc) : '',
          description: pr.description || std?.description || '由 Excel 預算表匯入',
        };
      });

      const subTotalCount = matchedSheet.allRows.reduce(
        (s, r) => s + (r.subItems?.length ?? 0),
        0
      );
      setExpandedSubRows(importedExpanded);
      onChange({
        rows: nextRows,
        total: String(matchedSheet.totalCashflowAmount),
      });
      setImportBanner({
        tone: 'ok',
        text: `✓ 已成功從《${file.name}（${matchedSheet.sheetName}）》載入 ${nextRows.length} 項科目與 ${subTotalCount} 筆子細項！左表：預算編製現金流（含稅）合計 NT$ ${matchedSheet.totalCashflowAmount.toLocaleString('en-US')}、右表：部門費用預算編製（未稅／權責）合計 NT$ ${matchedSheet.totalExpenseAmount.toLocaleString('en-US')}。`,
      });
      return;
    }

    if (res.rows.length > 0) {
      const nextRows: Row[] = res.rows.map((pr) => {
        const std = findStandardAccountCategory(pr.category);
        const amt = pr.annualBudgetAmount ?? 0;
        const perM = Math.floor(amt / 12);
        const m12 = amt - perM * 11;
        const cashMonths = [
          perM,
          perM,
          perM,
          perM,
          perM,
          perM,
          perM,
          perM,
          perM,
          perM,
          perM,
          m12,
        ];
        const expMonths = computeDefaultExpenseMonths(
          std?.itemCode ?? 'SE99',
          cashMonths
        );
        return {
          code: pr.code,
          category: std?.categoryName ?? pr.category,
          itemCode: std?.itemCode ?? 'SE99',
          accountNumber: std?.accountNumber ?? '',
          rowOrigin: 'excel_import',
          prevApprovedBudget: String(pr.historicalActualAmount ?? 0),
          prevActualAmount: String(pr.historicalActualAmount ?? 0),
          m1: String(perM),
          m2: String(perM),
          m3: String(perM),
          m4: String(perM),
          m5: String(perM),
          m6: String(perM),
          m7: String(perM),
          m8: String(perM),
          m9: String(perM),
          m10: String(perM),
          m11: String(perM),
          m12: String(m12),
          annualBudgetAmount: String(amt),
          expenseM1: String(expMonths[0] ?? 0),
          expenseM2: String(expMonths[1] ?? 0),
          expenseM3: String(expMonths[2] ?? 0),
          expenseM4: String(expMonths[3] ?? 0),
          expenseM5: String(expMonths[4] ?? 0),
          expenseM6: String(expMonths[5] ?? 0),
          expenseM7: String(expMonths[6] ?? 0),
          expenseM8: String(expMonths[7] ?? 0),
          expenseM9: String(expMonths[8] ?? 0),
          expenseM10: String(expMonths[9] ?? 0),
          expenseM11: String(expMonths[10] ?? 0),
          expenseM12: String(expMonths[11] ?? 0),
          annualExpenseAmount: String(expMonths.reduce((a, b) => a + b, 0)),
          description: pr.description || std?.description || '由 Excel 匯入',
        };
      });
      const total = nextRows.reduce(
        (s, r) => s + parseNum(r.annualBudgetAmount),
        0
      );
      onChange({ rows: nextRows, total: String(total) });
      setImportBanner({
        tone: 'ok',
        text: `✓ 已從《${file.name}》匯入 ${nextRows.length} 筆預算科目（合計 NT$ ${total.toLocaleString('en-US')}）。`,
      });
    } else {
      setImportBanner({
        tone: 'err',
        text: '此 Excel 檔案中未偵測到有效的預算科目資料列。',
      });
    }
  };

  /** 一鍵將某列去年的 1~12 月數字抄寫帶入今年的格子中 */
  const copyPrevYearRowToCurrent = (rowIndex: number, prevRow: Row) => {
    const nextRows = rows.map((r, idx) => {
      if (idx !== rowIndex) return r;
      const copy: Row = { ...r };
      let sum = 0;
      MONTH_KEYS.forEach((mk) => {
        const v = parseNum(prevRow[mk]);
        copy[mk] = String(v);
        sum += v;
      });
      copy.annualBudgetAmount = String(
        sum > 0 ? sum : parseNum(prevRow.annualBudgetAmount)
      );
      return followExpense(r, copy);
    });
    updateRows(nextRows);
  };

  const distributeEvenlyToMonths = (rowIndex: number) => {
    const row = rows[rowIndex];
    if (!row) return;
    const rawTarget =
      evenDistAmount[rowIndex] ?? String(row.annualBudgetAmount ?? '');
    const total = parseNum(rawTarget);
    if (total <= 0) return;
    const perMonth = Math.floor(total / 12);
    const remainder = Math.round((total - perMonth * 12) * 100) / 100;
    const nextRows = rows.map((r, idx) => {
      if (idx !== rowIndex) return r;
      const copy: Row = { ...r };
      MONTH_KEYS.forEach((mk, mIdx) => {
        copy[mk] = String(mIdx === 11 ? perMonth + remainder : perMonth);
      });
      copy.annualBudgetAmount = String(total);
      return followExpense(r, copy);
    });
    updateRows(nextRows);
  };

  const addUserSubjectRow = () => {
    const usedCategories = new Set(rows.map((r) => String(r.category ?? '')));
    const candidateCat =
      STANDARD_ACCOUNT_CATEGORIES.find(
        (c) =>
          (budgetScope === 'project' ? true : c.applicableTo !== 'project') &&
          !usedCategories.has(c.categoryName)
      ) ??
      STANDARD_ACCOUNT_CATEGORIES.find((c) => c.itemCode === 'SE05') ??
      STANDARD_ACCOUNT_CATEGORIES[1]!;

    const effUnit = unitCode || (budgetScope === 'project' ? 'PROJ' : 'DEPT');
    const baseCode = formatConsistentBudgetCode(
      rocYear,
      effUnit,
      candidateCat.itemCode
    );
    const codeTaken = rows.some((r) => String(r.code ?? '') === baseCode);
    const code = codeTaken ? `${baseCode}-${rows.length + 1}` : baseCode;

    const matchedPrev = prevByKey.get(candidateCat.itemCode);

    updateRows([
      ...rows,
      {
        code,
        category: candidateCat.categoryName,
        itemCode: candidateCat.itemCode,
        accountNumber: candidateCat.accountNumber,
        rowOrigin: 'user_added',
        isUserAdded: true,
        prevApprovedBudget: matchedPrev
          ? String(matchedPrev.annualBudgetAmount ?? '0')
          : '0',
        prevActualAmount: matchedPrev
          ? String(
              matchedPrev.prevActualAmount ??
                matchedPrev.annualBudgetAmount ??
                '0'
            )
          : '0',
        m1: '',
        m2: '',
        m3: '',
        m4: '',
        m5: '',
        m6: '',
        m7: '',
        m8: '',
        m9: '',
        m10: '',
        m11: '',
        m12: '',
        annualBudgetAmount: '',
        description: candidateCat.description,
      },
    ]);
  };

  const removeUserAddedRow = (rowIndex: number) => {
    const target = rows[rowIndex];
    if (!target || !isUserAddedRow(target)) return;
    if (rows.length <= 1) return;
    updateRows(rows.filter((_, idx) => idx !== rowIndex));
  };

  // Column totals for current year and previous year
  const totals = useMemo(() => {
    const monthTotals = MONTH_KEYS.map((mk) =>
      rows.reduce((s, r) => s + parseNum(r[mk]), 0)
    );
    const expenseByRow = rows.map(getRowExpenseMonths);
    const expenseMonthTotals = MONTH_KEYS.map((_, idx) =>
      expenseByRow.reduce((s, months) => s + months[idx]!, 0)
    );
    const prevMonthTotals = MONTH_KEYS.map((mk) =>
      prevYearHistoricalRows.reduce((s, r) => s + parseNum(r[mk]), 0)
    );
    const prevApprovedTotal = rows.reduce(
      (s, r) => s + parseNum(r.prevApprovedBudget),
      0
    );
    const prevActualTotal = rows.reduce(
      (s, r) => s + parseNum(r.prevActualAmount),
      0
    );
    const annualTotal = rows.reduce(
      (s, r) => s + parseNum(r.annualBudgetAmount),
      0
    );
    const expenseAnnualTotal = expenseMonthTotals.reduce((a, b) => a + b, 0);
    const prevSheetAnnualTotal = prevYearHistoricalRows.reduce(
      (s, r) => s + parseNum(r.annualBudgetAmount),
      0
    );
    return {
      monthTotals,
      expenseMonthTotals,
      prevMonthTotals,
      prevApprovedTotal,
      prevActualTotal,
      annualTotal,
      expenseAnnualTotal,
      prevSheetAnnualTotal,
    };
  }, [rows, prevYearHistoricalRows]);

  const showMonths =
    viewMode === 'monthly' || viewMode === 'expense' || viewMode === 'all';
  const isExpenseView = viewMode === 'expense';
  const showVariance = viewMode === 'variance' || viewMode === 'all';

  const salaryRow = rows.find((r) => getRowItemCode(r) === 'SE01');
  const salary = salaryRow ? salaryMonths(getRowSubItems(salaryRow)) : null;

  const categoryColumn = field.columns.find((c) => c.id === 'category');
  const categoryOptions = categoryColumn?.options ?? [];

  const totalColSpan =
    3 +
    (showVariance ? 3 : 0) +
    (showMonths ? 12 : 0) +
    1 +
    (showVariance ? 2 : 0) +
    1;

  return (
    <div className="space-y-4">
      {/* 年份標題、Excel 匯入與新增會計科目工具列 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-td-border bg-td-subtle px-4 py-3 text-xs">
        <div className="space-y-0.5">
          <span className="text-sm font-semibold text-td-blue-dark">
            {westYear} 年度（民國 {rocYear} 年）預算編列表
          </span>
          <p className="text-xs text-td-muted">
            支援左表「預算編製現金流（含稅・部門主管／簽核申請書基準）」、右表「部門費用預算編製（未稅／權責・會計差異分析基準）」與下半部「各項費用明細（主管／人資／會計三方分工）」。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={excelInputRef}
            type="file"
            accept=".xlsx"
            onChange={handleExcelUpload}
            className="hidden"
            aria-label="從 Excel 預算表匯入明細"
          />
          <button
            type="button"
            disabled={importingExcel}
            onClick={() => excelInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-td-blue bg-white px-3 py-1.5 text-xs font-semibold text-td-blue shadow-2xs transition hover:bg-td-blue-light disabled:opacity-50"
          >
            <span>
              {importingExcel
                ? '解析匯入中…'
                : '📤 從 Excel 預算表匯入明細（支援 2027 部門／專案預算表）'}
            </span>
          </button>

          {rows.length < field.maxRows && (
            <button
              type="button"
              onClick={addUserSubjectRow}
              className="btn-primary !min-h-8 !px-3 !py-1 text-xs"
            >
              + 新增會計科目
            </button>
          )}
        </div>
      </div>

      {importBanner && (
        <div
          role={importBanner.tone === 'err' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs font-semibold ${
            importBanner.tone === 'err'
              ? 'border-red-200 bg-red-50 text-red-700'
              : 'border-emerald-200 bg-emerald-50 text-emerald-900'
          }`}
        >
          <span>{importBanner.text}</span>
          <button
            type="button"
            onClick={() => setImportBanner(null)}
            className="shrink-0 underline"
          >
            關閉
          </button>
        </div>
      )}

      {/* 檢視模式切換 + 在每一格內顯示去年填寫資料輔助開關 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap rounded-lg border border-td-border bg-td-line p-1 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('monthly')}
              className={`rounded-md px-3 py-1.5 font-semibold transition ${
                viewMode === 'monthly'
                  ? 'bg-white text-td-blue-dark shadow-sm'
                  : 'text-td-muted hover:text-td-ink'
              }`}
            >
              💰 左表：預算編製現金流（含稅・申請簽核基準）
            </button>
            <button
              type="button"
              onClick={() => setViewMode('expense')}
              className={`rounded-md px-3 py-1.5 font-semibold transition ${
                viewMode === 'expense'
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : 'text-td-muted hover:text-td-ink'
              }`}
            >
              📊 右表：部門費用預算編製（未稅／權責・會計差異分析）
            </button>
            <button
              type="button"
              onClick={() => setViewMode('variance')}
              className={`rounded-md px-3 py-1.5 font-semibold transition ${
                viewMode === 'variance'
                  ? 'bg-white text-td-blue-dark shadow-sm'
                  : 'text-td-muted hover:text-td-ink'
              }`}
            >
              年度預算差異分析表（含 {prevWestYear} 歷年比較）
            </button>
            <button
              type="button"
              onClick={() => setViewMode('all')}
              className={`rounded-md px-3 py-1.5 font-semibold transition ${
                viewMode === 'all'
                  ? 'bg-white text-td-blue-dark shadow-sm'
                  : 'text-td-muted hover:text-td-ink'
              }`}
            >
              展開全部欄位
            </button>
          </div>

          {/* 切換在每一格內直接顯示去年填寫資料供抄寫 */}
          <button
            type="button"
            onClick={() => setShowPrevYearInCells((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition shadow-sm ${
              showPrevYearInCells
                ? 'border-amber-400 bg-amber-50 text-amber-900 ring-1 ring-amber-300'
                : 'border-td-border-strong bg-white text-td-body hover:bg-td-subtle'
            }`}
            title="於儲存格內顯示去年資料對照"
          >
            <span>
              {showPrevYearInCells ? '隱藏' : '顯示'}去年（{prevRocYear}年）對照
            </span>
          </button>
        </div>

        <div className="text-xs text-td-muted">
          共 <strong className="text-td-ink">{rows.length}</strong> 項科目 ·
          現金流總計(含稅)：
          <strong className="ml-1 text-sm tabular-nums text-td-blue-dark">
            NT$ {amountText(totals.annualTotal)}
          </strong>
          <span className="mx-1.5">｜</span>
          部門費用總計(未稅)：
          <strong className="ml-1 text-sm tabular-nums text-emerald-800">
            NT$ {amountText(totals.expenseAnnualTotal)}
          </strong>
        </div>
      </div>

      {/* 今年度線上預算編列主表格 */}
      <div className="overflow-x-auto rounded-xl border border-td-border-strong shadow-sm">
        <table className="w-full min-w-[72rem] border-collapse text-xs">
          <thead>
            <tr className="bg-[#0F2D5C] text-white">
              <th className="sticky left-0 z-10 w-14 border border-slate-600 bg-[#0F2D5C] px-2 py-2.5 text-center font-semibold whitespace-nowrap">
                #
              </th>
              <th className="min-w-[14rem] border border-slate-600 px-2.5 py-2.5 text-left font-semibold whitespace-nowrap">
                會計科目（代碼／編號／名稱）*
              </th>
              <th className="min-w-[15rem] border border-slate-600 px-2.5 py-2.5 text-left font-semibold whitespace-nowrap">
                預算編號 *
              </th>

              {showVariance && (
                <>
                  <th className="min-w-[7.5rem] border border-slate-600 bg-slate-800 px-2 py-2.5 text-right font-semibold whitespace-nowrap">
                    {prevWestYear}年核定預算(A)
                  </th>
                  <th className="min-w-[7.5rem] border border-slate-600 bg-slate-800 px-2 py-2.5 text-right font-semibold whitespace-nowrap">
                    {prevWestYear}年實際執行數(B)
                  </th>
                  <th className="min-w-[5.5rem] border border-slate-600 bg-slate-800 px-2 py-2.5 text-right font-semibold whitespace-nowrap">
                    達成率(B/A)
                  </th>
                </>
              )}

              {showMonths &&
                MONTH_KEYS.map((mk, mIdx) => (
                  <th
                    key={mk}
                    className="min-w-[5.75rem] border border-slate-600 px-1.5 py-2.5 text-right font-semibold whitespace-nowrap"
                  >
                    <div>{mIdx + 1}月</div>
                    {showPrevYearInCells && (
                      <div className="mt-0.5 text-xs font-normal text-amber-200">
                        含去年對照
                      </div>
                    )}
                  </th>
                ))}

              <th className="min-w-[10rem] border border-slate-600 bg-blue-950 px-2.5 py-2.5 text-right font-semibold whitespace-nowrap">
                <div>{westYear}年全年預算合計(C) *</div>
                {showPrevYearInCells && (
                  <div className="mt-0.5 text-xs font-normal text-amber-200">
                    含去年合計對照
                  </div>
                )}
              </th>

              {showVariance && (
                <>
                  <th className="min-w-[6.5rem] border border-slate-600 bg-slate-800 px-2 py-2.5 text-right font-semibold whitespace-nowrap">
                    與去年差異(C-B)
                  </th>
                  <th className="min-w-[6rem] border border-slate-600 bg-slate-800 px-2 py-2.5 text-right font-semibold whitespace-nowrap">
                    成長率((C-B)/B)
                  </th>
                </>
              )}

              <th className="min-w-[15rem] border border-slate-600 px-2.5 py-2.5 text-left font-semibold whitespace-nowrap">
                {showVariance
                  ? '差異原因分析與編列說明 *'
                  : '編列說明／細項備註 *'}
              </th>
            </tr>
          </thead>

          <tbody>
            {rows.map((row, i) => {
              const userAdded = isUserAddedRow(row);
              const std =
                findStandardAccountCategory(String(row.category ?? '')) ??
                findStandardAccountCategory(String(row.itemCode ?? ''));
              const itemCode = String(std?.itemCode ?? row.itemCode ?? '');
              const accountNo = String(
                std?.accountNumber ?? row.accountNumber ?? ''
              );
              const categoryName = String(
                std?.categoryName ?? row.category ?? '未指定科目'
              );

              // 對照去年是否有此會計科目
              const prevRow = prevByKey.get(getSubjectMatchKey(row)) ?? null;
              const hadInPrevYear = Boolean(prevRow);

              const prevA = parseNum(
                row.prevApprovedBudget || prevRow?.annualBudgetAmount
              );
              const prevB = parseNum(
                row.prevActualAmount ||
                  prevRow?.prevActualAmount ||
                  prevRow?.annualBudgetAmount
              );
              const currC = parseNum(row.annualBudgetAmount);
              const achieveRate =
                prevA > 0 ? `${((prevB / prevA) * 100).toFixed(1)}%` : '—';
              const diffCB = currC - prevB;
              const growthRateNum =
                prevB > 0 ? ((currC - prevB) / prevB) * 100 : null;
              const growthRateStr =
                growthRateNum !== null ? `${growthRateNum.toFixed(1)}%` : '—';
              const needsVarianceNote =
                growthRateNum !== null && Math.abs(growthRateNum) >= 10;

              const currentCodeUpper = String(row.code ?? '').trim().toUpperCase();
              const dupRowIdx = currentCodeUpper
                ? rows.findIndex(
                    (other, oIdx) =>
                      oIdx !== i &&
                      String(other.code ?? '').trim().toUpperCase() ===
                        currentCodeUpper
                  )
                : -1;
              const codeErr =
                errors[`${field.id}.${i}.code`] ||
                (dupRowIdx !== -1
                  ? `預算編號「${String(row.code ?? '').trim()}」與第 ${dupRowIdx + 1} 列重複（必須為唯一值）`
                  : undefined);
              const catErr = errors[`${field.id}.${i}.category`];
              const amtErr = errors[`${field.id}.${i}.annualBudgetAmount`];
              const descErr = errors[`${field.id}.${i}.description`];

              const subItems = getRowSubItems(row);
              const headcountMonths = getRowHeadcount(row);
              const isSubExpanded = Boolean(expandedSubRows[i]);
              const expenseMonths = getRowExpenseMonths(row);
              const effExpenseAnnual = expenseMonths.reduce((a, b) => a + b, 0);
              const payrollItems = missingPayrollItems(
                itemCode,
                subItems,
                salary
              );

              return (
                <Fragment key={i}>
                  <tr
                    className={
                      userAdded
                        ? 'bg-emerald-50/30 hover:bg-emerald-50/60'
                        : i % 2 === 0
                          ? 'bg-white hover:bg-td-blue-light/30'
                          : 'bg-td-subtle/60 hover:bg-td-blue-light/30'
                    }
                  >
                    {/* 第 1 欄 (#)：使用者自行新增之科目可直接在最前面第一格整筆刪除 */}
                    <td className="sticky left-0 z-10 border border-td-border bg-inherit px-1.5 py-2 text-center align-middle">
                      {userAdded ? (
                        <div className="flex flex-col items-center justify-center gap-1">
                          <span className="font-mono text-xs font-semibold text-emerald-800">
                            {i + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeUserAddedRow(i)}
                            className="inline-flex items-center gap-0.5 rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-xs font-bold text-red-600 whitespace-nowrap hover:bg-red-100"
                            title="直接刪除此筆自訂新增的會計科目"
                            aria-label={`刪除第 ${i + 1} 列`}
                          >
                            ✕ 刪除
                          </button>
                        </div>
                      ) : (
                        <span className="font-mono text-xs text-td-muted">
                          {i + 1}
                        </span>
                      )}
                    </td>

                    {/* 第 2 欄 (會計科目)：去除下方重複的「代碼 / 科目編號」小方框，保持單一清爽呈現 */}
                    <td className="border border-td-border p-2 align-middle">
                      {userAdded ? (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-block rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-bold text-emerald-800 whitespace-nowrap">
                              新增會計科目（可更改）
                            </span>
                          </div>
                          <select
                            value={String(row.category ?? '')}
                            onChange={(e) =>
                              setCell(i, 'category', e.target.value)
                            }
                            aria-label={`第 ${i + 1} 列 會計科目`}
                            className={`w-full rounded border px-2 py-1.5 text-xs font-semibold text-td-ink ${
                              catErr
                                ? 'border-red-500 bg-red-50'
                                : 'border-emerald-400 bg-white'
                            }`}
                          >
                            <option value="">請選擇會計科目</option>
                            {categoryOptions.map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <div
                          className="flex items-center justify-between gap-2 rounded-md border border-td-border bg-td-line/90 px-2.5 py-2"
                          title="財會派發之會計科目（代碼／編號／名稱）已鎖定，不可更改"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-xs font-semibold text-td-muted whitespace-nowrap">
                              {itemCode || '—'}｜{accountNo || '—'}
                            </div>
                            <div className="mt-0.5 font-bold text-xs text-td-ink">
                              {categoryName}
                            </div>
                            {isExpenseView && itemCode && (
                              <div className="mt-0.5 text-xs font-semibold text-emerald-800">
                                {getExpenseRuleLabel(itemCode)}
                              </div>
                            )}
                          </div>
                          <span className="shrink-0 rounded bg-slate-200/90 px-1.5 py-0.5 text-xs font-semibold text-td-muted whitespace-nowrap">
                            財會核發
                          </span>
                        </div>
                      )}
                      {catErr && (
                        <p className="mt-1 text-xs text-red-600">{catErr}</p>
                      )}
                    </td>

                    {/* 第 3 欄 (預算編號)：上下兩層對齊，下方「去年編號」與「整列帶入」強制單行不換行 */}
                    <td className="border border-td-border p-2 align-middle">
                      {userAdded ? (
                        <input
                          type="text"
                          value={String(row.code ?? '')}
                          onChange={(e) => setCell(i, 'code', e.target.value)}
                          placeholder={
                            unitCode
                              ? formatConsistentBudgetCode(
                                  rocYear,
                                  unitCode,
                                  itemCode || 'SE01'
                                )
                              : '如 116ADSE01'
                          }
                          aria-label={`第 ${i + 1} 列 預算編號`}
                          className={`w-full rounded border px-2.5 py-1.5 font-mono text-xs font-semibold text-td-blue-dark ${
                            codeErr
                              ? 'border-red-500 bg-red-50'
                              : 'border-emerald-400 bg-white'
                          }`}
                        />
                      ) : (
                        <div
                          className="rounded border border-td-border bg-td-line/90 px-2.5 py-1.5 font-mono text-xs font-bold text-td-ink whitespace-nowrap select-all"
                          title="財會派發之預算編號已鎖定，不可修改"
                        >
                          {String(row.code ?? '—')}
                        </div>
                      )}

                      <div className="mt-1.5 flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => toggleSubRowExpand(i)}
                          className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-semibold whitespace-nowrap transition ${
                            subItems.length > 0
                              ? 'border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100'
                              : 'border-td-border bg-white text-td-body hover:bg-td-subtle'
                          }`}
                          title="展開或收合此科目底下的「XX明細(If Any)」子細項（支援部門主管／人資／會計三方分工）"
                        >
                          <span>
                            {isSubExpanded
                              ? '▲ 收合細項'
                              : subItems.length > 0
                                ? `📋 細項明細 (${subItems.length}筆)`
                                : '＋ 展開細項明細'}
                          </span>
                        </button>
                      </div>

                      {showPrevYearInCells && (
                        <div className="mt-1.5 flex items-center justify-between gap-2 rounded border border-amber-200/80 bg-amber-50/90 px-2 py-1 text-xs text-amber-950 whitespace-nowrap">
                          <span className="font-mono whitespace-nowrap">
                            去年：{prevRow ? String(prevRow.code ?? '—') : '無'}
                          </span>
                          {prevRow && (
                            <button
                              type="button"
                              onClick={() =>
                                copyPrevYearRowToCurrent(i, prevRow)
                              }
                              className="shrink-0 rounded bg-td-blue px-2 py-0.5 text-xs font-bold text-white shadow-2xs transition whitespace-nowrap hover:bg-td-blue-hover"
                              title="將此科目去年的 1～12 月填寫數字全部抄入今年格子中"
                            >
                              整列帶入
                            </button>
                          )}
                        </div>
                      )}
                      {codeErr && (
                        <p className="mt-1 text-xs text-red-600">{codeErr}</p>
                      )}
                    </td>

                    {/* 歷年核定與實際執行數（若去年未編列則顯示「無」） */}
                    {showVariance && (
                      <>
                        <td className="border border-td-border p-1.5 align-middle">
                          <div className="rounded border border-td-border bg-td-line/90 px-2 py-1.5 text-right font-mono tabular-nums text-td-body whitespace-nowrap">
                            {!hadInPrevYear && prevA === 0
                              ? '無'
                              : amountText(prevA)}
                          </div>
                        </td>
                        <td className="border border-td-border p-1.5 align-middle">
                          <div className="rounded border border-td-border bg-td-line/90 px-2 py-1.5 text-right font-mono tabular-nums text-td-body whitespace-nowrap">
                            {!hadInPrevYear && prevB === 0
                              ? '無'
                              : amountText(prevB)}
                          </div>
                        </td>
                        <td className="border border-td-border px-2 py-2 text-right align-middle font-mono tabular-nums text-td-muted whitespace-nowrap">
                          {!hadInPrevYear && prevA === 0 ? '無' : achieveRate}
                        </td>
                      </>
                    )}

                    {/* 1~12 月分月金額（支援切換左表「現金流・含稅」與右表「部門費用・未稅/權責」） */}
                    {showMonths &&
                      MONTH_KEYS.map((mk, mIdx) => {
                        const prevMonthNum = prevRow
                          ? parseNum(prevRow[mk])
                          : null;
                        const expKey = EXPENSE_MONTH_KEYS[mIdx]!;
                        const cellVal = isExpenseView
                          ? row[expKey] !== undefined &&
                            parseNum(row[expKey]) === expenseMonths[mIdx]
                            ? String(row[expKey])
                            : String(expenseMonths[mIdx] || '')
                          : String(row[mk] ?? '');

                        return (
                          <td
                            key={mk}
                            className={`border border-td-border p-1.5 align-middle ${
                              isExpenseView &&
                              (itemCode === 'SE11' ||
                                itemCode === 'SE12' ||
                                itemCode === 'SE23')
                                ? 'bg-[#E2EFD9]/45'
                                : ''
                            }`}
                          >
                            {showPrevYearInCells && !isExpenseView && (
                              <div className="mb-1 flex items-center justify-between gap-1 rounded bg-amber-50/90 px-1.5 py-0.5 text-xs whitespace-nowrap">
                                <span className="text-amber-800/80">去年:</span>
                                {prevRow ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setCell(i, mk, String(prevMonthNum ?? 0))
                                    }
                                    className="font-mono font-semibold tabular-nums text-amber-950 hover:text-td-blue hover:underline"
                                    title="點擊可將去年該月數字直接填入下方格子"
                                  >
                                    {prevMonthNum && prevMonthNum > 0
                                      ? amountText(prevMonthNum)
                                      : '0'}
                                  </button>
                                ) : (
                                  <span className="font-medium text-td-muted">
                                    無
                                  </span>
                                )}
                              </div>
                            )}
                            {isExpenseView && (
                              <div className="mb-1 flex items-center justify-between gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs whitespace-nowrap text-td-muted">
                                <span>含稅:</span>
                                <span className="font-mono tabular-nums">
                                  {parseNum(row[mk]) > 0
                                    ? amountText(parseNum(row[mk]))
                                    : '0'}
                                </span>
                              </div>
                            )}
                            <input
                              type="text"
                              inputMode="decimal"
                              value={cellVal}
                              onKeyDown={blockMinusKey}
                              onChange={(e) =>
                                setCell(
                                  i,
                                  isExpenseView ? expKey : mk,
                                  e.target.value
                                )
                              }
                              placeholder="0"
                              aria-label={`第 ${i + 1} 列 ${mIdx + 1}月`}
                              className={`w-full rounded border bg-white px-1.5 py-1.5 text-right tabular-nums ${
                                isExpenseView
                                  ? 'border-emerald-300 text-emerald-950 focus:border-emerald-600'
                                  : 'border-td-border focus:border-td-blue'
                              }`}
                            />
                          </td>
                        );
                      })}

                    {/* 全年預算合計(C) */}
                    <td
                      className={`border border-td-border p-1.5 align-middle ${
                        isExpenseView
                          ? 'bg-emerald-50/50'
                          : 'bg-td-blue-light/40'
                      }`}
                    >
                      {showPrevYearInCells && !isExpenseView && (
                        <div className="mb-1 flex items-center justify-between gap-1 rounded bg-amber-50/90 px-1.5 py-0.5 text-xs whitespace-nowrap">
                          <span className="text-amber-800/80">去年合計:</span>
                          {prevRow ? (
                            <span className="font-mono font-bold tabular-nums text-amber-950">
                              {amountText(parseNum(prevRow.annualBudgetAmount))}
                            </span>
                          ) : (
                            <span className="font-medium text-td-muted">無</span>
                          )}
                        </div>
                      )}
                      {isExpenseView ? (
                        <div className="space-y-1">
                          <div className="rounded border border-emerald-300 bg-white px-2 py-1.5 text-right font-mono font-bold tabular-nums text-emerald-900">
                            {amountText(effExpenseAnnual)}
                          </div>
                          <div className="text-right font-mono text-xs text-td-muted">
                            含稅現金流:{' '}
                            {amountText(parseNum(row.annualBudgetAmount))}
                          </div>
                        </div>
                      ) : (
                        <>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={String(row.annualBudgetAmount ?? '')}
                            onKeyDown={blockMinusKey}
                            onChange={(e) => {
                              const clean = e.target.value.replace(/[-－]/g, '');
                              setCell(i, 'annualBudgetAmount', clean);
                              setEvenDistAmount((prev) => ({
                                ...prev,
                                [i]: clean,
                              }));
                            }}
                            placeholder="0"
                            aria-label={`第 ${i + 1} 列 年度預算金額`}
                            className={`w-full rounded border px-2 py-1.5 text-right font-bold tabular-nums text-td-blue-dark ${
                              amtErr
                                ? 'border-red-500 bg-red-50'
                                : 'border-blue-300 bg-white'
                            }`}
                          />
                          {effExpenseAnnual > 0 &&
                            effExpenseAnnual !==
                              parseNum(row.annualBudgetAmount) && (
                              <div className="mt-0.5 text-right font-mono text-xs text-emerald-800">
                                右表未稅: {amountText(effExpenseAnnual)}
                              </div>
                            )}
                          {showMonths &&
                            parseNum(row.annualBudgetAmount) > 0 && (
                              <button
                                type="button"
                                onClick={() => distributeEvenlyToMonths(i)}
                                className="mt-1 block w-full text-right text-xs font-medium text-td-blue whitespace-nowrap hover:underline"
                                title="將全年預算金額平均分攤至 1～12 月"
                              >
                                ⇄ 均攤至 12 個月
                              </button>
                            )}
                          {amtErr && (
                            <p className="mt-1 text-xs text-red-600">
                              {amtErr}
                            </p>
                          )}
                        </>
                      )}
                    </td>

                    {/* 與去年差異及成長率 */}
                    {showVariance && (
                      <>
                        <td
                          className={`border border-td-border px-2 py-2 text-right align-middle font-mono tabular-nums whitespace-nowrap ${
                            diffCB > 0
                              ? 'text-amber-700'
                              : diffCB < 0
                                ? 'text-emerald-700'
                                : 'text-td-muted'
                          }`}
                        >
                          {!hadInPrevYear && prevB === 0 && currC === 0
                            ? '無'
                            : prevB > 0 || currC > 0
                              ? `${diffCB > 0 ? '+' : ''}${amountText(diffCB)}`
                              : '—'}
                        </td>
                        <td
                          className={`border border-td-border px-2 py-2 text-right align-middle font-mono font-semibold tabular-nums whitespace-nowrap ${
                            needsVarianceNote
                              ? 'text-amber-700'
                              : 'text-td-muted'
                          }`}
                        >
                          {!hadInPrevYear && prevB === 0
                            ? '無（今年新增）'
                            : growthRateStr}
                          {needsVarianceNote && (
                            <span className="block text-xs font-normal text-amber-700">
                              ±10%以上請說明
                            </span>
                          )}
                        </td>
                      </>
                    )}

                    {/* 說明與差異分析（格內同步顯示去年填寫說明或「無」） */}
                    <td className="border border-td-border p-1.5 align-middle">
                      {showPrevYearInCells && (
                        <div
                          className="mb-1 truncate rounded bg-amber-50/90 px-1.5 py-0.5 text-xs text-amber-950"
                          title={
                            prevRow
                              ? String(prevRow.description ?? '—')
                              : '去年無此科目'
                          }
                        >
                          <span className="text-amber-800/80">去年說明: </span>
                          {prevRow ? (
                            <span>{String(prevRow.description ?? '—')}</span>
                          ) : (
                            <span className="text-td-muted">無</span>
                          )}
                        </div>
                      )}
                      <input
                        type="text"
                        value={String(row.description ?? '')}
                        onChange={(e) =>
                          setCell(i, 'description', e.target.value)
                        }
                        placeholder={
                          std?.description ||
                          '請填寫預算項目用途、細項說明或與去年差異達 ±10% 之原因'
                        }
                        aria-label={`第 ${i + 1} 列 用途說明`}
                        className={`w-full rounded border px-2 py-1.5 text-xs ${
                          descErr
                            ? 'border-red-500 bg-red-50'
                            : needsVarianceNote
                              ? 'border-amber-400 bg-amber-50/30'
                              : 'border-td-border-strong bg-white'
                        }`}
                      />
                      {descErr && (
                        <p className="mt-1 text-xs text-red-600">{descErr}</p>
                      )}
                    </td>
                  </tr>

                  {/* 下半部「XX明細 (If Any)」子細項與三方協作編輯器（對齊 Excel 第 37~225 列圖 2 結構） */}
                  {isSubExpanded && (
                    <tr className="bg-amber-50/30">
                      <td
                        colSpan={totalColSpan}
                        className="border-b-2 border-amber-300 px-5 py-3"
                      >
                        <div className="rounded-xl border border-amber-300 bg-white p-3.5 shadow-xs space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-td-line pb-2">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-bold text-td-blue-dark">
                                📋 {categoryName}明細 (If Any) — 預算編號{' '}
                                <code className="font-mono text-td-blue">
                                  {String(row.code ?? '')}
                                </code>
                              </span>
                              <span className="text-td-muted">
                                （細項金額修改後，將自動加總回上方左表「預算編製現金流」並連動換算右表「部門費用未稅金額」；會計調整過的月份會保留）
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              {payrollItems.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => addPayrollItems(i, payrollItems)}
                                  className="rounded border border-td-blue bg-td-blue-light px-2.5 py-1 font-semibold text-td-blue"
                                >
                                  {itemCode === 'SE01'
                                    ? '＋ 帶入「在職人員薪資」'
                                    : `＋ 依在職薪資帶入 ${payrollItems.map((p) => p.name).join('、')}`}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => addSubItemToRow(i, 'manager')}
                                className="rounded border border-slate-300 bg-white px-2.5 py-1 font-semibold text-td-body hover:bg-td-subtle"
                              >
                                ＋ 新增【👤 部門主管填寫】細項
                              </button>
                              <button
                                type="button"
                                onClick={() => addSubItemToRow(i, 'hr')}
                                className="rounded border border-emerald-400 bg-[#C5E0B3]/40 px-2.5 py-1 font-semibold text-emerald-950 hover:bg-[#C5E0B3]/70"
                              >
                                ＋ 新增【👥 人資填寫】細項
                              </button>
                              <button
                                type="button"
                                onClick={() => addSubItemToRow(i, 'accounting')}
                                className="rounded border border-amber-400 bg-[#FFF2CB] px-2.5 py-1 font-semibold text-amber-950 hover:bg-amber-200/70"
                              >
                                ＋ 新增【🧮 會計填寫】細項
                              </button>
                            </div>
                          </div>

                          <div className="overflow-x-auto">
                            <table className="w-full min-w-[960px] border-collapse text-xs">
                              <thead>
                                <tr className="border-b border-td-border bg-td-subtle text-left text-td-muted">
                                  <th className="w-40 border-r border-td-border px-2 py-1.5">
                                    負責填寫角色
                                  </th>
                                  <th className="w-56 border-r border-td-border px-2 py-1.5">
                                    細項項目名稱
                                  </th>
                                  {MONTH_KEYS.map((_, mIdx) => (
                                    <th
                                      key={mIdx}
                                      className="border-r border-td-border px-1.5 py-1.5 text-right whitespace-nowrap"
                                    >
                                      {mIdx + 1}月
                                    </th>
                                  ))}
                                  <th className="w-28 border-r border-td-border bg-amber-50 px-2 py-1.5 text-right font-bold text-amber-950">
                                    年度小計
                                  </th>
                                  <th className="w-12 px-1.5 py-1.5 text-center">
                                    刪
                                  </th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-td-line">
                                {/* SE01 人事費專屬：預計部門人數（在職+招募）非金額列 */}
                                {itemCode === 'SE01' && (
                                  <tr className="bg-slate-50">
                                    <td className="border-r border-td-border px-2 py-1.5 font-semibold text-td-blue">
                                      👤 *部門主管填寫（人數列）
                                    </td>
                                    <td className="border-r border-td-border px-2 py-1.5 font-semibold text-td-ink">
                                      預計部門人數（在職+招募・不計入金額）
                                    </td>
                                    {Array.from({ length: 12 }, (_, mIdx) => (
                                      <td
                                        key={mIdx}
                                        className="border-r border-td-border p-1"
                                      >
                                        <input
                                          type="number"
                                          min={0}
                                          value={headcountMonths[mIdx] ?? ''}
                                          onChange={(e) =>
                                            updateHeadcountMonth(
                                              i,
                                              mIdx,
                                              e.target.value
                                            )
                                          }
                                          placeholder="0"
                                          className="w-full rounded border border-blue-200 bg-white px-1 py-1 text-right font-mono font-bold text-td-blue"
                                        />
                                      </td>
                                    ))}
                                    <td className="border-r border-td-border bg-slate-100 px-2 py-1.5 text-right font-mono font-bold text-td-blue">
                                      {headcountMonths[11] ?? 0} 人
                                    </td>
                                    <td className="px-1.5 py-1.5 text-center text-td-muted">
                                      —
                                    </td>
                                  </tr>
                                )}

                                {subItems.length === 0 ? (
                                  <tr>
                                    <td
                                      colSpan={16}
                                      className="px-3 py-4 text-center text-td-muted"
                                    >
                                      目前此科目尚無子細項明細，可點擊右上角「＋
                                      新增細項」拆分填報。
                                      {isPayrollLinked(itemCode) && !salary
                                        ? '先在人事費填「在職人員薪資」細項，即可自動計算本科目。'
                                        : ''}
                                    </td>
                                  </tr>
                                ) : (
                                  subItems.map((sub, sIdx) => {
                                    const rowBg =
                                      sub.ownerRole === 'hr'
                                        ? 'bg-[#C5E0B3]/30'
                                        : sub.ownerRole === 'accounting'
                                          ? 'bg-[#FFF2CB]/65'
                                          : 'bg-white';
                                    return (
                                      <tr key={sIdx} className={rowBg}>
                                        <td className="border-r border-td-border p-1">
                                          <select
                                            value={sub.ownerRole}
                                            onChange={(e) => {
                                              const nextRole = e.target
                                                .value as BudgetSubItemRole;
                                              const nextTag =
                                                nextRole === 'hr'
                                                  ? '*人資填寫'
                                                  : nextRole === 'accounting'
                                                    ? '*會計填寫'
                                                    : '*部門主管填寫';
                                              updateSubItemMeta(i, sIdx, {
                                                ownerRole: nextRole,
                                                roleTag: nextTag,
                                              });
                                            }}
                                            className="w-full rounded border border-td-border bg-white px-1.5 py-1 text-xs font-semibold"
                                          >
                                            <option value="manager">
                                              👤 *部門主管填寫
                                            </option>
                                            <option value="hr">
                                              👥 *人資填寫(綠底)
                                            </option>
                                            <option value="accounting">
                                              🧮 *會計填寫(黃底)
                                            </option>
                                          </select>
                                        </td>
                                        <td className="border-r border-td-border p-1">
                                          <input
                                            type="text"
                                            value={sub.name}
                                            onChange={(e) =>
                                              updateSubItemMeta(i, sIdx, {
                                                name: e.target.value,
                                              })
                                            }
                                            className="w-full rounded border border-td-border bg-white px-2 py-1 text-xs font-medium text-td-ink"
                                          />
                                        </td>
                                        {Array.from(
                                          { length: 12 },
                                          (_, mIdx) => (
                                            <td
                                              key={mIdx}
                                              className="border-r border-td-border p-1"
                                            >
                                              <input
                                                type="text"
                                                inputMode="decimal"
                                                value={
                                                  sub.months[mIdx]
                                                    ? String(sub.months[mIdx])
                                                    : ''
                                                }
                                                onKeyDown={blockMinusKey}
                                                onChange={(e) =>
                                                  updateSubItemMonth(
                                                    i,
                                                    sIdx,
                                                    mIdx,
                                                    e.target.value
                                                  )
                                                }
                                                placeholder="0"
                                                className="w-full rounded border border-td-border bg-white px-1 py-1 text-right font-mono tabular-nums"
                                              />
                                            </td>
                                          )
                                        )}
                                        <td className="border-r border-td-border bg-amber-50/70 px-2 py-1.5 text-right font-mono font-bold tabular-nums text-amber-950">
                                          {amountText(sub.annualAmount)}
                                        </td>
                                        <td className="px-1 py-1 text-center">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              removeSubItemFromRow(i, sIdx)
                                            }
                                            className="rounded px-1.5 py-0.5 text-red-600 hover:bg-red-50"
                                            title="刪除此筆細項"
                                          >
                                            ✕
                                          </button>
                                        </td>
                                      </tr>
                                    );
                                  })
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}

            {/* 最下方：去年（115年）有編列、但今年（116年）沒有的多出科目，直接放在同一張表格最下面供參考對照 */}
            {showPrevYearInCells &&
              droppedPrevYearRows.map((prevRow, extraIdx) => {
                const std =
                  findStandardAccountCategory(String(prevRow.category ?? '')) ??
                  findStandardAccountCategory(String(prevRow.itemCode ?? ''));
                const itemCode = String(std?.itemCode ?? prevRow.itemCode ?? '');
                const accountNo = String(
                  std?.accountNumber ?? prevRow.accountNumber ?? ''
                );
                const categoryName = String(
                  std?.categoryName ?? prevRow.category ?? '去年編列科目'
                );
                const prevA = parseNum(
                  prevRow.annualBudgetAmount ?? prevRow.prevApprovedBudget
                );
                const prevB = parseNum(
                  prevRow.prevActualAmount ?? prevRow.annualBudgetAmount
                );
                const achieveRate =
                  prevA > 0 ? `${((prevB / prevA) * 100).toFixed(1)}%` : '—';

                return (
                  <Fragment key={`dropped-prev-${extraIdx}-${itemCode}`}>
                    {extraIdx === 0 && (
                      <tr className="bg-amber-100/90 text-amber-950">
                        <td
                          colSpan={totalColSpan}
                          className="border border-amber-300 px-3 py-1.5 text-xs font-bold"
                        >
                          ⬇ 以下為去年（{prevRocYear} 年／{prevWestYear}
                          ）有填寫、但今年（{rocYear}{' '}
                          年）減少／未編列之科目（置於最下方供對照）
                        </td>
                      </tr>
                    )}
                    <tr className="bg-amber-50/60 text-td-muted">
                      <td className="sticky left-0 z-10 border border-td-border bg-amber-50 px-1.5 py-2 text-center font-mono text-xs font-semibold text-amber-800 whitespace-nowrap">
                        去年
                      </td>
                      <td className="border border-td-border p-2 align-middle">
                        <div className="flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-100/60 px-2.5 py-2">
                          <div className="min-w-0">
                            <div className="font-mono text-xs font-semibold text-amber-800 whitespace-nowrap">
                              {itemCode || '—'}｜{accountNo || '—'}
                            </div>
                            <div className="mt-0.5 font-bold text-xs text-amber-950">
                              {categoryName}
                            </div>
                          </div>
                          <span className="shrink-0 rounded bg-amber-200 px-1.5 py-0.5 text-xs font-bold text-amber-900 whitespace-nowrap">
                            去年多出
                          </span>
                        </div>
                      </td>
                      <td className="border border-td-border p-2 align-middle font-mono text-xs text-amber-900">
                        <div className="rounded border border-dashed border-td-border bg-td-line/80 px-2.5 py-1.5 text-xs font-medium text-td-muted whitespace-nowrap">
                          今年：無
                        </div>
                        <div className="mt-1.5 flex items-center justify-between rounded border border-amber-200/80 bg-amber-100/70 px-2 py-1 text-xs text-amber-950 whitespace-nowrap">
                          <span>去年：{String(prevRow.code ?? '—')}</span>
                        </div>
                      </td>

                      {showVariance && (
                        <>
                          <td className="border border-td-border p-1.5 text-right align-middle font-mono tabular-nums text-amber-950 whitespace-nowrap">
                            {amountText(prevA)}
                          </td>
                          <td className="border border-td-border p-1.5 text-right align-middle font-mono tabular-nums text-amber-950 whitespace-nowrap">
                            {amountText(prevB)}
                          </td>
                          <td className="border border-td-border px-2 py-2 text-right align-middle font-mono tabular-nums whitespace-nowrap">
                            {achieveRate}
                          </td>
                        </>
                      )}

                      {showMonths &&
                        MONTH_KEYS.map((mk) => {
                          const mVal = parseNum(prevRow[mk]);
                          return (
                            <td
                              key={mk}
                              className="border border-td-border p-1.5 align-middle"
                            >
                              <div className="mb-1 flex items-center justify-between gap-1 rounded bg-amber-100/80 px-1.5 py-0.5 text-xs whitespace-nowrap">
                                <span className="text-amber-800/80">去年:</span>
                                <span className="font-mono font-semibold tabular-nums text-amber-950">
                                  {mVal > 0 ? amountText(mVal) : '0'}
                                </span>
                              </div>
                              <div className="rounded border border-dashed border-td-border bg-td-line/70 px-1.5 py-1.5 text-center text-xs text-td-muted whitespace-nowrap">
                                無
                              </div>
                            </td>
                          );
                        })}

                      <td className="border border-td-border bg-amber-100/40 p-1.5 align-middle">
                        <div className="mb-1 flex items-center justify-between gap-1 rounded bg-amber-100/80 px-1.5 py-0.5 text-xs whitespace-nowrap">
                          <span className="text-amber-800/80">去年合計:</span>
                          <span className="font-mono font-bold tabular-nums text-amber-950">
                            {amountText(prevA)}
                          </span>
                        </div>
                        <div className="rounded border border-dashed border-td-border bg-td-line/70 px-2 py-1.5 text-center text-xs font-medium text-td-muted whitespace-nowrap">
                          無（今年未編列）
                        </div>
                      </td>

                      {showVariance && (
                        <>
                          <td className="border border-td-border px-2 py-2 text-right align-middle font-mono tabular-nums text-emerald-700 whitespace-nowrap">
                            -{amountText(prevB)}
                          </td>
                          <td className="border border-td-border px-2 py-2 text-right align-middle font-mono tabular-nums text-emerald-700 whitespace-nowrap">
                            -100.0%
                          </td>
                        </>
                      )}

                      <td className="border border-td-border p-1.5 align-middle text-xs text-amber-900">
                        <div className="mb-1 truncate rounded bg-amber-100/80 px-1.5 py-0.5 text-xs text-amber-950">
                          <span className="text-amber-800/80">去年說明: </span>
                          {String(
                            prevRow.description ?? '去年編列項目，今年度未續編'
                          )}
                        </div>
                        <div className="rounded border border-dashed border-td-border bg-td-line/70 px-2 py-1.5 text-xs text-td-muted whitespace-nowrap">
                          無（今年未編列此科目）
                        </div>
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
          </tbody>

          <tfoot>
            <tr className="bg-td-line font-bold text-td-ink">
              <td
                colSpan={3}
                className="sticky left-0 z-10 border border-td-border-strong bg-td-line px-3 py-2.5 text-right whitespace-nowrap"
              >
                <div>合計（今年共 {rows.length} 項科目）</div>
                {showPrevYearInCells && (
                  <div className="mt-0.5 text-xs font-normal text-amber-900">
                    去年（{prevRocYear}年）填寫總計對照
                  </div>
                )}
              </td>
              {showVariance && (
                <>
                  <td className="border border-td-border-strong px-2 py-2.5 text-right tabular-nums whitespace-nowrap">
                    NT$ {amountText(totals.prevApprovedTotal)}
                  </td>
                  <td className="border border-td-border-strong px-2 py-2.5 text-right tabular-nums whitespace-nowrap">
                    NT$ {amountText(totals.prevActualTotal)}
                  </td>
                  <td className="border border-td-border-strong px-2 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                    {totals.prevApprovedTotal > 0
                      ? `${(
                          (totals.prevActualTotal / totals.prevApprovedTotal) *
                          100
                        ).toFixed(1)}%`
                      : '—'}
                  </td>
                </>
              )}
              {showMonths &&
                (isExpenseView
                  ? totals.expenseMonthTotals
                  : totals.monthTotals
                ).map((mSum, idx) => (
                  <td
                    key={MONTH_KEYS[idx]}
                    className="border border-td-border-strong px-1.5 py-2.5 text-right tabular-nums whitespace-nowrap"
                  >
                    <div>{mSum > 0 ? amountText(mSum) : '0'}</div>
                    {showPrevYearInCells && !isExpenseView && (
                      <div className="mt-0.5 font-mono text-xs font-normal text-amber-800">
                        去年: {amountText(totals.prevMonthTotals[idx] ?? 0)}
                      </div>
                    )}
                  </td>
                ))}
              <td
                className={`border border-td-border-strong px-2.5 py-2.5 text-right text-sm tabular-nums whitespace-nowrap ${
                  isExpenseView
                    ? 'bg-emerald-100/70 text-emerald-950'
                    : 'bg-blue-100/70 text-td-blue-dark'
                }`}
              >
                <div>
                  NT${' '}
                  {amountText(
                    isExpenseView ? totals.expenseAnnualTotal : totals.annualTotal
                  )}
                </div>
                {showPrevYearInCells && !isExpenseView && (
                  <div className="mt-0.5 font-mono text-xs font-normal text-amber-900">
                    去年: NT$ {amountText(totals.prevSheetAnnualTotal)}
                  </div>
                )}
              </td>
              {showVariance && (
                <>
                  <td className="border border-td-border-strong px-2 py-2.5 text-right tabular-nums whitespace-nowrap">
                    {totals.prevActualTotal > 0 || totals.annualTotal > 0
                      ? `${
                          totals.annualTotal - totals.prevActualTotal > 0
                            ? '+'
                            : ''
                        }${amountText(
                          totals.annualTotal - totals.prevActualTotal
                        )}`
                      : '—'}
                  </td>
                  <td className="border border-td-border-strong px-2 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                    {totals.prevActualTotal > 0
                      ? `${(
                          ((totals.annualTotal - totals.prevActualTotal) /
                            totals.prevActualTotal) *
                          100
                        ).toFixed(1)}%`
                      : '—'}
                  </td>
                </>
              )}
              <td className="border border-td-border-strong px-2.5 py-2.5" />
            </tr>
          </tfoot>
        </table>
      </div>

      {rows.length < field.maxRows && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={addUserSubjectRow}
            className="rounded-lg border border-td-blue bg-white px-3.5 py-1.5 text-xs font-semibold text-td-blue hover:bg-td-blue-light"
          >
            ＋ 新增會計科目
          </button>
          <span className="text-xs text-td-muted">
            財會核發科目僅填金額；自增科目可刪除。
          </span>
        </div>
      )}
    </div>
  );
}
