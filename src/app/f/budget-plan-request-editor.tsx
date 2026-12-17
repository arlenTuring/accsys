'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { CHAIRMAN_THRESHOLD } from '@/lib/approval/chain';
import {
  DEPARTMENT_ACCOUNT_CATEGORIES,
  PROJECT_ACCOUNT_CATEGORIES,
  STANDARD_ACCOUNT_CATEGORIES,
  findStandardAccountCategory,
} from '@/lib/budget-codes/constants';
import {
  BUDGET_CODE_PATTERN_OPTIONS,
  BUDGET_CODE_SEPARATOR_OPTIONS,
  checkNewProjectCodeAvailability,
} from '@/lib/custom-forms/migrated/budget';
import type { PickerOptions } from '@/lib/custom-forms/queries';
import type { FieldDef } from '@/lib/custom-forms/schema';
import type { TableValue } from '@/lib/custom-forms/validate';
import { Req } from '@/app/components/form-fields';
import { amountText } from './submission-fields';

type TableField = Extract<FieldDef, { type: 'table' }>;
type Row = Record<string, unknown>;

export type PlanCodePattern =
  | 'YEAR_UNIT_ITEM'
  | 'YEAR_UNIT_ITEM_SEQ'
  | 'YEAR_UNIT_SEQ'
  | 'UNIT_YEAR_ITEM';

export type PlanCodeSeparatorKey = 'none' | 'hyphen' | 'underscore';

function separatorCharOf(key: string): '' | '-' | '_' {
  if (key === 'hyphen' || key === '-') return '-';
  if (key === 'underscore' || key === '_') return '_';
  return '';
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

export function formatPlanBudgetCode(params: {
  pattern: PlanCodePattern;
  separatorKey: string;
  prefix: string;
  fiscalYear: string;
  unitCode: string;
  itemCode: string;
  seqIndex: number;
}): string {
  const rawFy = params.fiscalYear.trim() || '116';
  const rocYear =
    rawFy.length === 4 && Number(rawFy) > 1911
      ? String(Number(rawFy) - 1911)
      : rawFy;
  const unit = params.unitCode.trim().toUpperCase();
  const item = (params.itemCode.trim() || 'SE17').toUpperCase();
  const seqStr = String(params.seqIndex + 1).padStart(2, '0');
  if (!unit) return '';

  const sep = separatorCharOf(params.separatorKey);
  const pfx = params.prefix.trim().toUpperCase();

  const unitStartsWithSameYear =
    sep === '' &&
    params.pattern === 'YEAR_UNIT_ITEM' &&
    unit.startsWith(rocYear) &&
    /^\d{3}[A-Z]/i.test(unit);

  let core = '';
  switch (params.pattern) {
    case 'YEAR_UNIT_ITEM':
      core = unitStartsWithSameYear
        ? [unit, item].join(sep)
        : [rocYear, unit, item].filter(Boolean).join(sep);
      break;
    case 'YEAR_UNIT_ITEM_SEQ':
      core = [rocYear, unit, item, seqStr].filter(Boolean).join(sep);
      break;
    case 'YEAR_UNIT_SEQ':
      core = [rocYear, unit, seqStr].filter(Boolean).join(sep);
      break;
    case 'UNIT_YEAR_ITEM':
      core = [unit, rocYear, item].filter(Boolean).join(sep);
      break;
    default:
      core = [rocYear, unit, item].filter(Boolean).join(sep);
      break;
  }

  return pfx ? `${pfx}${sep}${core}` : core;
}

function recomputeRowsCodes(
  rows: Row[],
  cfg: {
    pattern: PlanCodePattern;
    separatorKey: string;
    prefix: string;
    fiscalYear: string;
    unitCode: string;
  }
): Row[] {
  return rows.map((r, idx) => {
    const itemCode = String(r.itemCode ?? 'SE17').trim() || 'SE17';
    const std = findStandardAccountCategory(itemCode);
    const nextCode = cfg.unitCode
      ? formatPlanBudgetCode({
          ...cfg,
          itemCode,
          seqIndex: idx,
        })
      : String(r.code ?? '');
    return {
      ...r,
      itemCode,
      accountNumber: String(r.accountNumber || std?.accountNumber || ''),
      code: nextCode,
    };
  });
}

const QUICK_CORE_DEPT_ITEMS = ['SE01', 'SE03', 'SE14', 'SE15', 'SE17', 'SE23'];
const QUICK_CORE_PROJ_ITEMS = ['PR01', 'SE03', 'SE15', 'SE17', 'SE23'];

export function BudgetPlanRequestEditor({
  field,
  values,
  setFieldValue,
  errors,
  options,
  applicantDepartmentId,
  applicantEmployeeId,
}: {
  field: TableField;
  values: Record<string, unknown>;
  setFieldValue: (fieldId: string, nextValue: unknown) => void;
  errors: Record<string, string>;
  options: PickerOptions;
  applicantDepartmentId?: string;
  applicantEmployeeId?: string;
}) {
  const [draggedIdx, setDraggedIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);

  const currentWestYear = new Date().getFullYear();
  const currentRocYearNum = currentWestYear - 1911;
  const currentRocYear = String(currentRocYearNum);
  const nextRocYear = String(currentRocYearNum + 1);

  const budgetScope =
    values.budgetScope === 'project' ? ('project' as const) : ('department' as const);
  const fiscalYear = String(values.fiscalYear ?? nextRocYear);
  const targetDepartmentId = String(values.targetDepartmentId ?? '');
  const newProjectCode = String(values.newProjectCode ?? '');
  const newProjectName = String(values.newProjectName ?? '');
  const newProjectKind =
    values.newProjectKind === 'revenue' ? ('revenue' as const) : ('product' as const);
  const ownerEmployeeId = String(values.ownerEmployeeId ?? '');
  const planTitle = String(values.planTitle ?? '');
  const codePattern = (String(values.codePattern || 'YEAR_UNIT_ITEM') as PlanCodePattern);
  const codeSeparator = (String(values.codeSeparator || 'none') as PlanCodeSeparatorKey);
  const codePrefix = String(values.codePrefix ?? '');
  const reason = String(values.reason ?? '');

  const tableVal = (values[field.id] as TableValue | undefined) ?? {
    rows: [],
    total: null,
  };
  const rows = useMemo(() => tableVal.rows ?? [], [tableVal.rows]);

  const selectedDept = useMemo(
    () => options.departments.find((d) => d.id === targetDepartmentId),
    [options.departments, targetDepartmentId]
  );

  const projectCodeCheck = useMemo(
    () => checkNewProjectCodeAvailability(newProjectCode, options.reservedProjectCodes ?? []),
    [newProjectCode, options.reservedProjectCodes]
  );

  const projectDisplayLabel = useMemo(() => {
    const code = newProjectCode.trim().toUpperCase();
    const name = newProjectName.trim();
    if (code && name) return `${code}｜${name}`;
    return code || name || '';
  }, [newProjectCode, newProjectName]);

  const unitCode = useMemo(() => {
    if (budgetScope === 'project') {
      return newProjectCode.trim().toUpperCase() || `${fiscalYear.trim() || nextRocYear}PROJ01`;
    }
    if (selectedDept?.code) return selectedDept.code;
    const m = selectedDept?.label.match(/^([A-Za-z0-9&-]+)[｜|]/);
    return m ? m[1]! : 'DEPT';
  }, [budgetScope, fiscalYear, newProjectCode, nextRocYear, selectedDept]);

  const unitDisplayName = useMemo(() => {
    if (budgetScope === 'project') {
      return projectDisplayLabel || '新專案';
    }
    return selectedDept?.label ?? '未選擇部門';
  }, [budgetScope, projectDisplayLabel, selectedDept]);

  const buildDefaultPlanTitle = (
    fy: string,
    scope: 'department' | 'project',
    deptLabel?: string,
    projLabel?: string
  ) => {
    const cleanFy = fy.trim() || nextRocYear;
    if (scope === 'project') {
      return `${cleanFy} 年度「${projLabel || '新專案'}」專案預算申請單`;
    }
    return `${cleanFy} 年度「${deptLabel || '指定部門'}」部門預算申請單`;
  };

  // 初始化預設部門／專案、預算負責人、申請名稱與第一筆標準會計科目列
  const initializedRef = useRef(false);
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;

    let effDeptId = targetDepartmentId;
    if (budgetScope === 'department' && !effDeptId) {
      const myDept =
        options.departments.find((d) => d.id === applicantDepartmentId) ??
        options.departments[0];
      if (myDept) {
        effDeptId = myDept.id;
        setFieldValue('targetDepartmentId', myDept.id);
        if (!ownerEmployeeId) {
          const mgrId = myDept.managerEmployeeId || applicantEmployeeId || '';
          if (mgrId) setFieldValue('ownerEmployeeId', mgrId);
        }
        if (!planTitle.trim()) {
          setFieldValue(
            'planTitle',
            buildDefaultPlanTitle(fiscalYear, 'department', myDept.label, undefined)
          );
        }
      }
    } else if (budgetScope === 'project') {
      if (!values.newProjectKind) {
        setFieldValue('newProjectKind', 'product');
      }
      if (!ownerEmployeeId && applicantEmployeeId) {
        setFieldValue('ownerEmployeeId', applicantEmployeeId);
      }
      if (!planTitle.trim()) {
        setFieldValue(
          'planTitle',
          buildDefaultPlanTitle(fiscalYear, 'project', undefined, projectDisplayLabel || undefined)
        );
      }
    }

    const initDept = options.departments.find((d) => d.id === effDeptId);
    const initUnitCode =
      budgetScope === 'project'
        ? newProjectCode.trim().toUpperCase() || `${fiscalYear.trim() || nextRocYear}PROJ01`
        : initDept?.code || 'AD';

    // 若初始列為空列（尚無 code 或 category），自動帶入第一筆標準會計科目（雜項購置 SE17）
    if (
      rows.length === 0 ||
      (rows.length === 1 &&
        !String(rows[0]?.code ?? '').trim() &&
        !String(rows[0]?.category ?? '').trim())
    ) {
      const defaultCat =
        findStandardAccountCategory('SE17') ?? STANDARD_ACCOUNT_CATEGORIES[1]!;
      const firstCode = formatPlanBudgetCode({
        pattern: codePattern,
        separatorKey: codeSeparator,
        prefix: codePrefix,
        fiscalYear,
        unitCode: initUnitCode,
        itemCode: defaultCat.itemCode,
        seqIndex: 0,
      });
      setFieldValue(field.id, {
        rows: [
          {
            code: firstCode,
            itemCode: defaultCat.itemCode,
            accountNumber: defaultCat.accountNumber,
            category: defaultCat.categoryName,
            annualBudgetAmount: '',
            description: defaultCat.description,
          },
        ],
        total: null,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 系統自動檢查 1：預算年度合法性（今年或未來年度皆可，拒絕過去年度）
  const fiscalYearCheck = useMemo(() => {
    const trimmed = fiscalYear.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) {
      return {
        valid: false,
        isCurrentYear: false,
        message: `請輸入有效民國年度（今年 ${currentRocYear}）`,
      };
    }
    const rawNum = Number(trimmed);
    const num = rawNum > 1911 ? rawNum - 1911 : rawNum;
    if (num < currentRocYearNum) {
      return {
        valid: false,
        isCurrentYear: false,
        message: `不可申請已過年度（僅開放 ${currentRocYear} 年起）`,
      };
    }
    return {
      valid: true,
      isCurrentYear: num === currentRocYearNum,
      message: `民國 ${num} 年度（西元 ${num + 1911} 年）`,
    };
  }, [fiscalYear, currentRocYear, currentRocYearNum]);

  // 依目前部門將該部門主管與同部門成員排在最前面，方便快速指定負責人
  const prioritizedEmployees = useMemo(() => {
    if (budgetScope !== 'department' || !selectedDept) {
      return { deptMembers: [], others: options.employees };
    }
    const deptNamePart = selectedDept.label.split(/[｜|]/)[1]?.trim() ?? '';
    const mgrId = selectedDept.managerEmployeeId ?? '';
    const inDept: typeof options.employees = [];
    const outDept: typeof options.employees = [];
    for (const emp of options.employees) {
      if (
        emp.id === mgrId ||
        (deptNamePart && emp.label.includes(`（${deptNamePart}）`))
      ) {
        inDept.push(emp);
      } else {
        outDept.push(emp);
      }
    }
    inDept.sort((a, b) => (a.id === mgrId ? -1 : b.id === mgrId ? 1 : 0));
    return { deptMembers: inDept, others: outDept, mgrId };
  }, [budgetScope, selectedDept, options.employees]);

  // 既有系統預算編號索引（用於友善提示是否已存在於預算主檔）
  const existingSystemCodes = useMemo(() => {
    const map = new Map<string, string>();
    for (const bc of options.budgetCodes) {
      const m = bc.label.match(/[｜|]([A-Za-z0-9_-]+)[）)]$/);
      if (m?.[1]) {
        map.set(m[1].toUpperCase(), bc.label);
      }
    }
    return map;
  }, [options.budgetCodes]);

  // 系統自動檢查 2：表內會計科目與展開後預算代碼重複定義檢查
  const duplicateCheck = useMemo(() => {
    const rowErrors: Record<number, string[]> = {};
    const existingCodeNotices: Record<number, string> = {};
    const seenCode = new Map<string, number>();
    const seenItemCode = new Map<string, number>();
    const seenCategory = new Map<string, number>();

    rows.forEach((row, idx) => {
      const errs: string[] = [];
      const rowNum = idx + 1;

      const normCode = String(row.code ?? '').trim().toUpperCase();
      if (normCode) {
        const prev = seenCode.get(normCode);
        if (prev !== undefined) {
          errs.push(`預算代碼「${String(row.code)}」與第 #${prev} 項次重複定義`);
        } else {
          seenCode.set(normCode, rowNum);
        }
        const sysMatch = existingSystemCodes.get(normCode);
        if (sysMatch) {
          existingCodeNotices[idx] = `主檔既有編號（核准後將更新額度）`;
        }
      }

      const normItem = String(row.itemCode ?? '').trim().toUpperCase();
      if (normItem && codePattern !== 'YEAR_UNIT_ITEM_SEQ' && codePattern !== 'YEAR_UNIT_SEQ') {
        const prev = seenItemCode.get(normItem);
        if (prev !== undefined) {
          errs.push(`標準科目代碼「${normItem}」與第 #${prev} 項次重複（若同科目需拆多筆，請將上方代碼結構改為含「項次序號」）`);
        } else {
          seenItemCode.set(normItem, rowNum);
        }
      }

      const normCat = String(row.category ?? '').trim().toLowerCase();
      if (normCat) {
        const prev = seenCategory.get(normCat);
        if (prev !== undefined) {
          errs.push(`科目名目「${String(row.category).trim()}」與第 #${prev} 項次重複定義`);
        } else {
          seenCategory.set(normCat, rowNum);
        }
      }

      if (errs.length > 0) {
        rowErrors[idx] = errs;
      }
    });

    const dupCount = Object.keys(rowErrors).length;
    const firstMsg = Object.values(rowErrors).flat()[0] ?? null;
    return {
      hasDuplicate: dupCount > 0,
      dupCount,
      rowErrors,
      existingCodeNotices,
      summaryMessage:
        dupCount > 0
          ? `系統檢查發現重複定義（共 ${dupCount} 個項次）：${firstMsg}。請調整科目或移除重複項次後再送出。`
          : null,
    };
  }, [rows, codePattern, existingSystemCodes]);

  const exampleCode = useMemo(() => {
    const sampleItem = budgetScope === 'project' ? 'PR01' : 'SE17';
    return (
      formatPlanBudgetCode({
        pattern: codePattern,
        separatorKey: codeSeparator,
        prefix: codePrefix,
        fiscalYear: fiscalYear || nextRocYear,
        unitCode: unitCode || (budgetScope === 'project' ? '115BD001' : 'AD'),
        itemCode: sampleItem,
        seqIndex: 0,
      }) || '116ADSE17'
    );
  }, [codePattern, codeSeparator, codePrefix, fiscalYear, nextRocYear, unitCode, budgetScope]);

  const availableAccountCategories = useMemo(
    () =>
      budgetScope === 'project'
        ? PROJECT_ACCOUNT_CATEGORIES
        : DEPARTMENT_ACCOUNT_CATEGORIES,
    [budgetScope]
  );

  const totalAmount = useMemo(
    () => rows.reduce((sum, r) => sum + parseNum(r.annualBudgetAmount), 0),
    [rows]
  );

  const updateTableRows = (nextRows: Row[]) => {
    const sum = nextRows.reduce((acc, r) => acc + parseNum(r.annualBudgetAmount), 0);
    setFieldValue(field.id, {
      rows: nextRows,
      total: sum > 0 ? String(sum) : null,
    });
  };

  const applyFormatAndRecompute = (overrides: {
    pattern?: PlanCodePattern;
    separatorKey?: string;
    prefix?: string;
    fiscalYear?: string;
    unitCode?: string;
    baseRows?: Row[];
  }) => {
    const nextCfg = {
      pattern: overrides.pattern ?? codePattern,
      separatorKey: overrides.separatorKey ?? codeSeparator,
      prefix: overrides.prefix ?? codePrefix,
      fiscalYear: overrides.fiscalYear ?? fiscalYear,
      unitCode: overrides.unitCode ?? unitCode,
    };
    const targetRows = overrides.baseRows ?? rows;
    if (targetRows.length > 0) {
      updateTableRows(recomputeRowsCodes(targetRows, nextCfg));
    }
  };

  const handleScopeSwitch = (nextScope: 'department' | 'project') => {
    if (nextScope === budgetScope) return;
    setFieldValue('budgetScope', nextScope);

    if (nextScope === 'department') {
      const dept =
        selectedDept ??
        options.departments.find((d) => d.id === applicantDepartmentId) ??
        options.departments[0];
      if (dept) {
        setFieldValue('targetDepartmentId', dept.id);
        if (dept.managerEmployeeId) {
          setFieldValue('ownerEmployeeId', dept.managerEmployeeId);
        }
        setFieldValue(
          'planTitle',
          buildDefaultPlanTitle(fiscalYear, 'department', dept.label, undefined)
        );
      }
      // 若原列表中有專案專屬 PR01，於切換部門預算時自動轉為第一個未使用的部門科目
      const cleanedRows = rows.map((r) => {
        if (String(r.itemCode) === 'PR01') {
          const fallback = findStandardAccountCategory('SE01')!;
          return {
            ...r,
            itemCode: fallback.itemCode,
            accountNumber: fallback.accountNumber,
            category: fallback.categoryName,
            description: fallback.description,
          };
        }
        return r;
      });
      applyFormatAndRecompute({
        unitCode: dept?.code ?? 'AD',
        baseRows: cleanedRows,
      });
    } else {
      if (!values.newProjectKind) {
        setFieldValue('newProjectKind', 'product');
      }
      if (applicantEmployeeId) {
        setFieldValue('ownerEmployeeId', applicantEmployeeId);
      }
      setFieldValue('targetDepartmentId', null);
      setFieldValue(
        'planTitle',
        buildDefaultPlanTitle(
          fiscalYear,
          'project',
          undefined,
          projectDisplayLabel || undefined
        )
      );
      applyFormatAndRecompute({
        unitCode:
          newProjectCode.trim().toUpperCase() ||
          `${fiscalYear.trim() || nextRocYear}PROJ01`,
      });
    }
  };

  const handleFiscalYearChange = (rawFy: string) => {
    const cleanFy = rawFy.replace(/[^\d]/g, '');
    setFieldValue('fiscalYear', cleanFy);
    if (cleanFy) {
      if (planTitle.trim()) {
        setFieldValue(
          'planTitle',
          planTitle.replace(/^\d+\s*年度/, `${cleanFy} 年度`)
        );
      } else {
        setFieldValue(
          'planTitle',
          buildDefaultPlanTitle(
            cleanFy,
            budgetScope,
            selectedDept?.label,
            projectDisplayLabel || undefined
          )
        );
      }
      applyFormatAndRecompute({ fiscalYear: cleanFy });
    }
  };

  const handleDepartmentChange = (deptId: string) => {
    setFieldValue('targetDepartmentId', deptId);
    const dept = options.departments.find((d) => d.id === deptId);
    if (dept) {
      if (dept.managerEmployeeId) {
        setFieldValue('ownerEmployeeId', dept.managerEmployeeId);
      }
      setFieldValue(
        'planTitle',
        buildDefaultPlanTitle(fiscalYear, 'department', dept.label, undefined)
      );
      applyFormatAndRecompute({ unitCode: dept.code || 'DEPT' });
    }
  };

  const syncProjectPlanTitleIfAuto = (nextCode: string, nextName: string) => {
    const c = nextCode.trim().toUpperCase();
    const n = nextName.trim();
    const label = c && n ? `${c}｜${n}` : c || n || '新專案';
    const isAutoTitle =
      !planTitle.trim() ||
      /^\d+\s*年度「.*」(?:專案|部門)預算申請單$/.test(planTitle.trim());
    if (isAutoTitle) {
      setFieldValue(
        'planTitle',
        buildDefaultPlanTitle(fiscalYear, 'project', undefined, label)
      );
    }
  };

  const handleNewProjectCodeChange = (rawCode: string) => {
    const cleaned = rawCode.replace(/\s+/g, '').toUpperCase();
    setFieldValue('newProjectCode', cleaned);
    syncProjectPlanTitleIfAuto(cleaned, newProjectName);
    applyFormatAndRecompute({
      unitCode: cleaned || `${fiscalYear.trim() || nextRocYear}PROJ01`,
    });
  };

  const handleNewProjectNameChange = (rawName: string) => {
    setFieldValue('newProjectName', rawName);
    syncProjectPlanTitleIfAuto(newProjectCode, rawName);
  };

  const addSubjectRow = () => {
    if (rows.length >= field.maxRows) return;
    const usedItemCodes = new Set(
      rows.map((r) => String(r.itemCode ?? '').toUpperCase())
    );
    const unusedStd =
      availableAccountCategories.find(
        (c) => !usedItemCodes.has(c.itemCode.toUpperCase())
      ) ?? availableAccountCategories[0]!;

    const nextRows = recomputeRowsCodes(
      [
        ...rows,
        {
          code: '',
          itemCode: unusedStd.itemCode,
          accountNumber: unusedStd.accountNumber,
          category: unusedStd.categoryName,
          annualBudgetAmount: '',
          description: unusedStd.description,
        },
      ],
      {
        pattern: codePattern,
        separatorKey: codeSeparator,
        prefix: codePrefix,
        fiscalYear,
        unitCode,
      }
    );
    updateTableRows(nextRows);
  };

  const loadPresetSubjects = (preset: 'core' | 'full') => {
    const targetCodes =
      preset === 'core'
        ? budgetScope === 'project'
          ? QUICK_CORE_PROJ_ITEMS
          : QUICK_CORE_DEPT_ITEMS
        : availableAccountCategories.map((c) => c.itemCode);

    const existingByItem = new Map(
      rows.map((r) => [String(r.itemCode ?? '').toUpperCase(), r])
    );

    const merged: Row[] = [...rows].filter((r) =>
      Boolean(String(r.category ?? '').trim() || parseNum(r.annualBudgetAmount) > 0)
    );
    for (const ic of targetCodes) {
      if (merged.length >= field.maxRows) break;
      if (existingByItem.has(ic.toUpperCase())) continue;
      const std = findStandardAccountCategory(ic);
      if (!std) continue;
      merged.push({
        code: '',
        itemCode: std.itemCode,
        accountNumber: std.accountNumber,
        category: std.categoryName,
        annualBudgetAmount: '',
        description: std.description,
      });
    }

    updateTableRows(
      recomputeRowsCodes(merged, {
        pattern: codePattern,
        separatorKey: codeSeparator,
        prefix: codePrefix,
        fiscalYear,
        unitCode,
      })
    );
  };

  const removeSubjectRow = (idx: number) => {
    if (rows.length <= 1) return;
    const filtered = rows.filter((_, i) => i !== idx);
    updateTableRows(
      recomputeRowsCodes(filtered, {
        pattern: codePattern,
        separatorKey: codeSeparator,
        prefix: codePrefix,
        fiscalYear,
        unitCode,
      })
    );
  };

  const moveRow = (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= rows.length) return;
    const next = [...rows];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(targetIdx, 0, moved);
    updateTableRows(
      recomputeRowsCodes(next, {
        pattern: codePattern,
        separatorKey: codeSeparator,
        prefix: codePrefix,
        fiscalYear,
        unitCode,
      })
    );
  };

  const handleRowDrop = (targetIdx: number) => {
    if (draggedIdx === null || draggedIdx === targetIdx) {
      setDraggedIdx(null);
      setDragOverIdx(null);
      return;
    }
    const next = [...rows];
    const [moved] = next.splice(draggedIdx, 1);
    if (moved) {
      next.splice(targetIdx, 0, moved);
      updateTableRows(
        recomputeRowsCodes(next, {
          pattern: codePattern,
          separatorKey: codeSeparator,
          prefix: codePrefix,
          fiscalYear,
          unitCode,
        })
      );
    }
    setDraggedIdx(null);
    setDragOverIdx(null);
  };

  const handleRowItemCodeChange = (rowIndex: number, nextItemCode: string) => {
    const std = findStandardAccountCategory(nextItemCode);
    const nextRows = rows.map((r, i) => {
      if (i !== rowIndex) return r;
      const newCode = formatPlanBudgetCode({
        pattern: codePattern,
        separatorKey: codeSeparator,
        prefix: codePrefix,
        fiscalYear,
        unitCode,
        itemCode: nextItemCode,
        seqIndex: i,
      });
      return {
        ...r,
        itemCode: nextItemCode,
        accountNumber: std?.accountNumber ?? String(r.accountNumber ?? ''),
        category: std?.categoryName ?? String(r.category ?? ''),
        description: std?.description ?? String(r.description ?? ''),
        code: newCode || String(r.code ?? ''),
      };
    });
    updateTableRows(nextRows);
  };

  const updateRowCell = (rowIndex: number, colId: string, rawVal: string) => {
    const val =
      colId === 'annualBudgetAmount'
        ? rawVal.replace(/[^\d.]/g, '')
        : rawVal;
    const nextRows = rows.map((r, i) =>
      i === rowIndex ? { ...r, [colId]: val } : r
    );
    updateTableRows(nextRows);
  };

  return (
    <div className="space-y-6">
      {/* ==================== 第一步區塊：選擇預算申請對象（部門／專案）與基本資料 ==================== */}
      <div className="rounded-xl border border-td-border bg-td-subtle p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-td-blue-dark">
            1. 預算申請對象
          </h3>
          <span className="badge-pending">部門／專案雙軌</span>
        </div>

        {/* 部門預算 vs 專案預算 雙軌切換卡片（對齊財務預算規劃單設計） */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => handleScopeSwitch('department')}
            className={`flex flex-col items-start rounded-xl border p-4 text-left transition focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
              budgetScope === 'department'
                ? 'border-td-blue bg-td-blue-light/70 ring-2 ring-td-blue/20'
                : 'border-td-border bg-white hover:border-td-border-strong hover:bg-td-subtle'
            }`}
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="text-sm font-bold text-td-blue-dark">
                指定部門預算
              </span>
              <span
                className={`rounded px-2 py-0.5 text-xs font-semibold ${
                  budgetScope === 'department'
                    ? 'bg-td-blue text-white'
                    : 'bg-td-line text-td-muted'
                }`}
              >
                部門預算
              </span>
            </div>
            <span className="mt-1.5 text-xs text-td-muted">
              部門年度或新增費用預算。
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleScopeSwitch('project')}
            className={`flex flex-col items-start rounded-xl border p-4 text-left transition focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
              budgetScope === 'project'
                ? 'border-td-blue bg-td-blue-light/70 ring-2 ring-td-blue/20'
                : 'border-td-border bg-white hover:border-td-border-strong hover:bg-td-subtle'
            }`}
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="text-sm font-bold text-td-blue-dark">
                建立新專案預算
              </span>
              <span
                className={`rounded px-2 py-0.5 text-xs font-semibold ${
                  budgetScope === 'project'
                    ? 'bg-td-blue text-white'
                    : 'bg-td-line text-td-muted'
                }`}
              >
                專案預算
              </span>
            </div>
            <span className="mt-1.5 text-xs text-td-muted">
              建立新專案代號並編列專屬預算（核准後自動建檔）。
            </span>
          </button>
        </div>

        {/* 年度、部門／新專案代號建立、預算負責人、申請單名稱 */}
        <div
          className={`grid grid-cols-1 gap-4 pt-1 ${
            budgetScope === 'project' ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3'
          }`}
        >
          {/* 預算年度 + 快速切換 */}
          <div>
            <label
              htmlFor="bp-fiscal-year"
              className="block text-xs font-semibold text-td-blue-dark"
            >
              預算年度 <Req />
            </label>
            <div className="mt-1.5 flex items-center gap-1.5">
              <input
                id="bp-fiscal-year"
                type="text"
                inputMode="numeric"
                value={fiscalYear}
                onChange={(e) => handleFiscalYearChange(e.target.value)}
                placeholder={`如 ${currentRocYear}、${nextRocYear}`}
                aria-required="true"
                aria-invalid={!fiscalYearCheck.valid || Boolean(errors.fiscalYear) || undefined}
                aria-describedby="bp-fiscal-year-status"
                className={`w-full rounded-lg border px-3 py-2 text-base font-bold font-mono md:text-sm ${
                  fiscalYearCheck.valid && !errors.fiscalYear
                    ? 'border-td-border-strong bg-white text-td-blue-dark'
                    : 'border-red-500 bg-red-50 text-red-900'
                }`}
              />
              {[
                { yr: currentRocYear, tag: '今年' },
                { yr: nextRocYear, tag: '明年' },
                { yr: String(currentRocYearNum + 2), tag: '後年' },
              ].map((q) => (
                <button
                  key={q.yr}
                  type="button"
                  onClick={() => handleFiscalYearChange(q.yr)}
                  className={`shrink-0 rounded-md border px-2 py-2 text-xs font-semibold whitespace-nowrap transition ${
                    fiscalYear.trim() === q.yr
                      ? 'border-td-blue bg-td-blue text-white'
                      : 'border-td-border-strong bg-white text-td-body hover:bg-td-line'
                  }`}
                >
                  {q.yr}({q.tag})
                </button>
              ))}
            </div>
            <p
              id="bp-fiscal-year-status"
              className={`mt-1 text-xs font-semibold ${
                fiscalYearCheck.valid ? 'text-emerald-700' : 'text-red-600'
              }`}
            >
              {errors.fiscalYear || fiscalYearCheck.message}
            </p>
          </div>

          {/* 部門選擇 或 建立全新專案代號＋專案名稱 */}
          {budgetScope === 'department' ? (
            <div>
              <label
                htmlFor="bp-target-dept"
                className="block text-xs font-semibold text-td-blue-dark"
              >
                選擇歸屬部門 <Req />
              </label>
              <select
                id="bp-target-dept"
                value={targetDepartmentId}
                onChange={(e) => handleDepartmentChange(e.target.value)}
                aria-required="true"
                aria-invalid={Boolean(errors.targetDepartmentId) || undefined}
                aria-describedby={errors.targetDepartmentId ? 'bp-target-dept-error' : undefined}
                className={`mt-1.5 w-full rounded-lg border bg-white px-3 py-2 text-base font-medium text-td-blue-dark md:text-sm ${
                  errors.targetDepartmentId ? 'border-red-500 bg-red-50' : 'border-td-border-strong'
                }`}
              >
                <option value="">請選擇部門</option>
                {options.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
              {errors.targetDepartmentId && (
                <p id="bp-target-dept-error" className="mt-1 text-xs text-red-600">{errors.targetDepartmentId}</p>
              )}
            </div>
          ) : (
            <>
              <div>
                <label
                  htmlFor="bp-new-proj-code"
                  className="block text-xs font-semibold text-td-blue-dark"
                >
                  建立專案代號 <Req />
                </label>
                <input
                  id="bp-new-proj-code"
                  type="text"
                  value={newProjectCode}
                  maxLength={32}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => handleNewProjectCodeChange(e.target.value)}
                  placeholder={`如 ${fiscalYear.trim() || nextRocYear}RD001、RV2701`}
                  aria-required="true"
                  aria-invalid={
                    Boolean(errors.newProjectCode) ||
                    (projectCodeCheck.status !== 'empty' && !projectCodeCheck.valid) ||
                    undefined
                  }
                  aria-describedby="bp-new-proj-code-status"
                  className={`mt-1.5 w-full rounded-lg border px-3 py-2 font-mono text-base font-bold uppercase md:text-sm ${
                    errors.newProjectCode ||
                    (projectCodeCheck.status !== 'empty' && !projectCodeCheck.valid)
                      ? 'border-red-500 bg-red-50 text-red-900 focus-visible:ring-red-500/40'
                      : projectCodeCheck.valid
                        ? 'border-emerald-500 bg-white text-td-blue-dark'
                        : 'border-td-border-strong bg-white text-td-blue-dark'
                  }`}
                />
                {errors.newProjectCode ||
                (projectCodeCheck.status !== 'empty' && !projectCodeCheck.valid) ? (
                  <p id="bp-new-proj-code-status" role="alert" className="mt-1 text-xs font-semibold text-red-600">
                    {projectCodeCheck.status !== 'empty' && !projectCodeCheck.valid
                      ? projectCodeCheck.message
                      : errors.newProjectCode}
                  </p>
                ) : projectCodeCheck.valid ? (
                  <p id="bp-new-proj-code-status" role="status" className="mt-1 text-xs font-semibold text-emerald-700">
                    {projectCodeCheck.message}
                  </p>
                ) : (
                  <p id="bp-new-proj-code-status" className="mt-1 text-xs text-td-muted">
                    不可與過往或現有專案代號重複
                  </p>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between gap-1.5">
                  <label
                    htmlFor="bp-new-proj-name"
                    className="block text-xs font-semibold text-td-blue-dark"
                  >
                    新專案名稱 <Req />
                  </label>
                  <div className="inline-flex rounded-md border border-td-border bg-white p-0.5 text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => setFieldValue('newProjectKind', 'product')}
                      className={`rounded px-1.5 py-0.5 transition ${
                        newProjectKind === 'product'
                          ? 'bg-td-blue text-white'
                          : 'text-td-muted hover:text-td-blue-dark'
                      }`}
                    >
                      產品研發
                    </button>
                    <button
                      type="button"
                      onClick={() => setFieldValue('newProjectKind', 'revenue')}
                      className={`rounded px-1.5 py-0.5 transition ${
                        newProjectKind === 'revenue'
                          ? 'bg-td-blue text-white'
                          : 'text-td-muted hover:text-td-blue-dark'
                      }`}
                    >
                      客戶營收
                    </button>
                  </div>
                </div>
                <input
                  id="bp-new-proj-name"
                  type="text"
                  value={newProjectName}
                  maxLength={120}
                  onChange={(e) => handleNewProjectNameChange(e.target.value)}
                  placeholder="輸入新專案名稱"
                  aria-required="true"
                  aria-invalid={Boolean(errors.newProjectName) || undefined}
                  aria-describedby={errors.newProjectName ? 'bp-new-proj-name-error' : undefined}
                  className={`mt-1.5 w-full rounded-lg border bg-white px-3 py-2 text-base font-medium text-td-blue-dark md:text-sm ${
                    errors.newProjectName ? 'border-red-500 bg-red-50' : 'border-td-border-strong'
                  }`}
                />
                {errors.newProjectName && (
                  <p id="bp-new-proj-name-error" className="mt-1 text-xs text-red-600">{errors.newProjectName}</p>
                )}
              </div>
            </>
          )}

          {/* 預算負責人 */}
          <div>
            <label
              htmlFor="bp-owner-emp"
              className="block text-xs font-semibold text-td-blue-dark"
            >
              預算負責人（納入簽核流程） <Req />
            </label>
            <select
              id="bp-owner-emp"
              value={ownerEmployeeId}
              onChange={(e) => setFieldValue('ownerEmployeeId', e.target.value)}
              aria-required="true"
              aria-invalid={Boolean(errors.ownerEmployeeId) || undefined}
              aria-describedby={errors.ownerEmployeeId ? 'bp-owner-emp-error' : undefined}
              className={`mt-1.5 w-full rounded-lg border bg-white px-3 py-2 text-base font-medium text-td-blue-dark md:text-sm ${
                errors.ownerEmployeeId ? 'border-red-500 bg-red-50' : 'border-td-border-strong'
              }`}
            >
              <option value="">請選擇預算負責人</option>
              {budgetScope === 'department' &&
              prioritizedEmployees.deptMembers.length > 0 ? (
                <>
                  <optgroup label={`${selectedDept?.label ?? '所選部門'} 成員`}>
                    {prioritizedEmployees.deptMembers.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.id === prioritizedEmployees.mgrId
                          ? `★ ${emp.label} — 部門主管【預設】`
                          : emp.label}
                      </option>
                    ))}
                  </optgroup>
                  {prioritizedEmployees.others.length > 0 && (
                    <optgroup label="其他部門人員">
                      {prioritizedEmployees.others.map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </>
              ) : (
                options.employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.label}
                  </option>
                ))
              )}
            </select>
            {errors.ownerEmployeeId && (
              <p id="bp-owner-emp-error" className="mt-1 text-xs text-red-600">{errors.ownerEmployeeId}</p>
            )}
          </div>

          {/* 預算申請名稱 */}
          <div className={budgetScope === 'project' ? 'sm:col-span-2 lg:col-span-3' : 'sm:col-span-2'}>
            <label
              htmlFor="bp-plan-title"
              className="block text-xs font-semibold text-td-blue-dark"
            >
              預算申請名稱 <Req />
            </label>
            <input
              id="bp-plan-title"
              type="text"
              value={planTitle}
              onChange={(e) => setFieldValue('planTitle', e.target.value)}
              placeholder={`例如：${fiscalYear || nextRocYear} 年度「${unitDisplayName}」預算申請單`}
              aria-required="true"
              aria-invalid={Boolean(errors.planTitle) || undefined}
              aria-describedby={errors.planTitle ? 'bp-plan-title-error' : undefined}
              className={`mt-1.5 w-full rounded-lg border bg-white px-3 py-2 text-base font-medium text-td-blue-dark md:text-sm ${
                errors.planTitle ? 'border-red-500 bg-red-50' : 'border-td-border-strong'
              }`}
            />
            {errors.planTitle && (
              <p id="bp-plan-title-error" className="mt-1 text-xs text-red-600">{errors.planTitle}</p>
            )}
          </div>

          {/* 申請事由與規劃說明 */}
          <div className={budgetScope === 'project' ? 'sm:col-span-2 lg:col-span-1' : 'sm:col-span-1'}>
            <label
              htmlFor="bp-reason"
              className="block text-xs font-semibold text-td-blue-dark"
            >
              申請事由（選填）
            </label>
            <input
              id="bp-reason"
              type="text"
              value={reason}
              onChange={(e) => setFieldValue('reason', e.target.value)}
              placeholder="選填說明"
              className="mt-1.5 w-full rounded-lg border border-td-border-strong bg-white px-3 py-2 text-base text-td-blue-dark md:text-sm"
            />
          </div>
        </div>
      </div>

      {/* ==================== 第二步區塊：定義預算代碼組成格式（與財務預算規劃單同構） ==================== */}
      <div className="rounded-xl border border-blue-200 bg-td-blue-light/40 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-td-blue-dark">
            2. 預算代碼格式
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-td-muted">範例：</span>
            <span className="rounded-md border border-blue-300 bg-white px-3 py-1 font-mono text-sm font-bold text-td-blue-dark">
              {exampleCode}
            </span>
            <span className="badge-approved">唯一值</span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 text-xs">
          <div>
            <label
              htmlFor="bp-code-pattern"
              className="block font-semibold text-td-blue-dark"
            >
              代碼組成結構
            </label>
            <select
              id="bp-code-pattern"
              value={codePattern}
              onChange={(e) => {
                const nextPattern = e.target.value as PlanCodePattern;
                setFieldValue('codePattern', nextPattern);
                applyFormatAndRecompute({ pattern: nextPattern });
              }}
              className="mt-1.5 w-full rounded-lg border border-td-border-strong bg-white px-3 py-2 text-base font-medium text-td-blue-dark md:text-xs"
            >
              {BUDGET_CODE_PATTERN_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="bp-code-sep"
              className="block font-semibold text-td-blue-dark"
            >
              區段分隔符號
            </label>
            <select
              id="bp-code-sep"
              value={codeSeparator}
              onChange={(e) => {
                const nextSep = e.target.value as PlanCodeSeparatorKey;
                setFieldValue('codeSeparator', nextSep);
                applyFormatAndRecompute({ separatorKey: nextSep });
              }}
              className="mt-1.5 w-full rounded-lg border border-td-border-strong bg-white px-3 py-2 text-base font-medium text-td-blue-dark md:text-xs"
            >
              {BUDGET_CODE_SEPARATOR_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="bp-code-prefix"
              className="block font-semibold text-td-blue-dark"
            >
              自訂代碼前綴（選填）
            </label>
            <input
              id="bp-code-prefix"
              type="text"
              value={codePrefix}
              onChange={(e) => {
                const nextPfx = e.target.value.replace(/\s+/g, '').toUpperCase();
                setFieldValue('codePrefix', nextPfx);
                applyFormatAndRecompute({ prefix: nextPfx });
              }}
              placeholder="留空或輸入如 BG"
              className="mt-1.5 w-full rounded-lg border border-td-border-strong bg-white px-3 py-2 font-mono text-base text-td-blue-dark md:text-xs"
            />
          </div>
        </div>
      </div>

      {/* ==================== 第三步區塊：會計科目的組合新增與預算編列明細 ==================== */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-td-border bg-td-subtle px-4 py-3">
          <div>
            <h3 className="text-sm font-bold text-td-blue-dark">
              3. 會計科目與預算編列
            </h3>
            <p className="mt-0.5 text-xs text-td-muted">
              可拖拉「<strong className="font-mono">⠿</strong>」排序。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => loadPresetSubjects('core')}
              className="btn-secondary !min-h-8 !px-3 !py-1.5 text-xs"
            >
              載入常用會計科目
            </button>
            <button
              type="button"
              onClick={() => loadPresetSubjects('full')}
              className="btn-ghost !min-h-8 border border-td-border bg-white !px-3 !py-1.5 text-xs"
            >
              載入全部標準科目（{availableAccountCategories.length} 項）
            </button>
            {rows.length < field.maxRows && (
              <button
                type="button"
                onClick={addSubjectRow}
                className="btn-primary !min-h-8 !px-3.5 !py-1.5 text-xs"
              >
                + 新增會計科目項次
              </button>
            )}
          </div>
        </div>

        {/* 系統即時重複定義檢核橫幅 */}
        {duplicateCheck.hasDuplicate ? (
          <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-800">
            {duplicateCheck.summaryMessage}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-xs font-semibold text-emerald-800">
            <span>
              系統自動檢查通過：目前共 {rows.length} 個會計科目項次，所有展開後預算代碼與科目定義皆唯一且無重複衝突。
            </span>
            <span className="font-mono text-sm text-td-blue-dark tabular-nums">
              申請預算總額：NT$ {amountText(totalAmount)}
            </span>
          </div>
        )}

        {/* 桌機版高密度會計科目組合編列表格 (md 以上顯示) */}
        <div className="hidden overflow-x-auto rounded-xl border border-td-border shadow-2xs md:block">
          <table className="w-full min-w-[880px] border-collapse text-xs">
            <thead>
              <tr className="border-b border-td-border bg-[#0F2D5C] text-left font-semibold text-white">
                <th className="w-20 border-r border-slate-600 px-2.5 py-2.5 text-center whitespace-nowrap">
                  拖拉／序號
                </th>
                <th className="w-44 border-r border-slate-600 px-3 py-2.5 whitespace-nowrap">
                  展開後唯一預算代碼 <Req />
                </th>
                <th className="w-56 border-r border-slate-600 px-3 py-2.5 whitespace-nowrap">
                  標準會計科目快選／代碼 <Req />
                </th>
                <th className="w-48 border-r border-slate-600 px-3 py-2.5 whitespace-nowrap">
                  預算項次名目（科目名稱） <Req />
                </th>
                <th className="w-40 border-r border-slate-600 bg-blue-950 px-3 py-2.5 text-right whitespace-nowrap">
                  申請年度預算金額 (NT$) <Req />
                </th>
                <th className="min-w-[200px] border-r border-slate-600 px-3 py-2.5 whitespace-nowrap">
                  科目定義與用途說明 <Req />
                </th>
                <th className="w-14 px-2 py-2.5 text-center whitespace-nowrap">
                  刪除
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-td-border bg-white">
              {rows.map((row, idx) => {
                const isDragged = draggedIdx === idx;
                const isDragOver = dragOverIdx === idx && draggedIdx !== idx;
                const rowDupErrors = duplicateCheck.rowErrors[idx] ?? [];
                const hasRowDup = rowDupErrors.length > 0;
                const existingNotice = duplicateCheck.existingCodeNotices[idx];

                const codeErr = errors[`${field.id}.${idx}.code`];
                const catErr = errors[`${field.id}.${idx}.category`];
                const amtErr = errors[`${field.id}.${idx}.annualBudgetAmount`];
                const descErr = errors[`${field.id}.${idx}.description`];

                return (
                  <tr
                    key={`bp-row-${idx}`}
                    draggable
                    onDragStart={() => setDraggedIdx(idx)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverIdx !== idx) setDragOverIdx(idx);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleRowDrop(idx);
                    }}
                    onDragEnd={() => {
                      setDraggedIdx(null);
                      setDragOverIdx(null);
                    }}
                    className={`transition ${
                      hasRowDup
                        ? 'bg-red-50/80 hover:bg-red-50'
                        : isDragged
                          ? 'bg-td-blue-light opacity-45'
                          : isDragOver
                            ? 'border-t-2 border-t-td-blue bg-td-blue-light/40'
                            : idx % 2 === 0
                              ? 'bg-white hover:bg-td-subtle/80'
                              : 'bg-td-subtle/40 hover:bg-td-subtle/80'
                    }`}
                  >
                    {/* 1. 拖拉與上下排序 */}
                    <td className="border-r border-td-border px-2 py-2 text-center font-mono text-td-muted">
                      <div className="flex items-center justify-center gap-1">
                        <span
                          className="cursor-grab select-none text-sm text-td-muted hover:text-td-blue active:cursor-grabbing"
                          title="按住滑鼠上下拖拉調整會計科目順序"
                        >
                          ⠿
                        </span>
                        <span className="font-bold text-td-body">
                          #{idx + 1}
                        </span>
                        <div className="ml-0.5 flex flex-col">
                          <button
                            type="button"
                            onClick={() => moveRow(idx, -1)}
                            disabled={idx === 0}
                            aria-label={`第 ${idx + 1} 列上移`}
                            className="leading-none text-xs text-td-muted hover:text-td-blue disabled:opacity-25"
                          >
                            ▲
                          </button>
                          <button
                            type="button"
                            onClick={() => moveRow(idx, 1)}
                            disabled={idx === rows.length - 1}
                            aria-label={`第 ${idx + 1} 列下移`}
                            className="leading-none text-xs text-td-muted hover:text-td-blue disabled:opacity-25"
                          >
                            ▼
                          </button>
                        </div>
                      </div>
                    </td>

                    {/* 2. 展開後唯一預算代碼 */}
                    <td
                      className={`border-r border-td-border p-2 align-middle ${
                        hasRowDup || codeErr ? 'bg-red-50/90' : 'bg-td-blue-light/20'
                      }`}
                    >
                      <input
                        type="text"
                        value={String(row.code ?? '')}
                        onChange={(e) =>
                          updateRowCell(idx, 'code', e.target.value.trim().toUpperCase())
                        }
                        aria-label={`第 ${idx + 1} 列 預算代碼`}
                        aria-required="true"
                        aria-invalid={hasRowDup || Boolean(codeErr) || undefined}
                        aria-describedby={hasRowDup || codeErr ? `bp-row-${idx}-code-error` : undefined}
                        className={`w-full rounded border px-2.5 py-1.5 font-mono text-xs font-bold ${
                          hasRowDup || codeErr
                            ? 'border-red-400 bg-white text-red-700'
                            : 'border-blue-200 bg-white text-td-blue-dark'
                        }`}
                      />
                      {existingNotice && !hasRowDup && (
                        <p className="mt-1 text-xs font-medium text-amber-700">
                          {existingNotice}
                        </p>
                      )}
                      {(hasRowDup || codeErr) && (
                        <p id={`bp-row-${idx}-code-error`} className="mt-1 text-xs font-semibold text-red-600">
                          {codeErr || rowDupErrors.join('；')}
                        </p>
                      )}
                    </td>

                    {/* 3. 標準會計科目快選 */}
                    <td className="border-r border-td-border p-2 align-middle">
                      <select
                        value={String(row.itemCode ?? 'SE17')}
                        onChange={(e) =>
                          handleRowItemCodeChange(idx, e.target.value)
                        }
                        aria-label={`第 ${idx + 1} 列 標準會計科目`}
                        aria-required="true"
                        aria-invalid={hasRowDup || undefined}
                        className={`w-full rounded border bg-white px-2 py-1.5 font-mono text-xs font-semibold ${
                          hasRowDup
                            ? 'border-red-400 text-red-700'
                            : 'border-td-border-strong text-td-blue'
                        }`}
                      >
                        {availableAccountCategories.map((c) => (
                          <option key={c.itemCode} value={c.itemCode}>
                            {c.itemCode}｜{c.accountNumber} {c.categoryName}
                          </option>
                        ))}
                      </select>
                    </td>

                    {/* 4. 預算項次名目（科目名稱） */}
                    <td className="border-r border-td-border p-2 align-middle">
                      <input
                        type="text"
                        value={String(row.category ?? '')}
                        onChange={(e) =>
                          updateRowCell(idx, 'category', e.target.value)
                        }
                        aria-label={`第 ${idx + 1} 列 科目名稱`}
                        aria-required="true"
                        aria-invalid={Boolean(catErr) || hasRowDup || undefined}
                        aria-describedby={catErr ? `bp-row-${idx}-cat-error` : undefined}
                        className={`w-full rounded border bg-white px-2.5 py-1.5 text-xs font-semibold ${
                          catErr || hasRowDup
                            ? 'border-red-400 text-red-900'
                            : 'border-td-border-strong text-td-blue-dark'
                        }`}
                      />
                      {catErr && (
                        <p id={`bp-row-${idx}-cat-error`} className="mt-1 text-xs text-red-600">{catErr}</p>
                      )}
                    </td>

                    {/* 5. 申請年度預算金額 */}
                    <td className="border-r border-td-border bg-td-blue-light/30 p-2 align-middle">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={String(row.annualBudgetAmount ?? '')}
                        onChange={(e) =>
                          updateRowCell(idx, 'annualBudgetAmount', e.target.value)
                        }
                        placeholder="請輸入金額"
                        aria-label={`第 ${idx + 1} 列 申請年度預算金額`}
                        aria-required="true"
                        aria-invalid={Boolean(amtErr) || undefined}
                        aria-describedby={amtErr ? `bp-row-${idx}-amt-error` : undefined}
                        className={`w-full rounded border bg-white px-2.5 py-1.5 text-right font-mono text-xs font-bold tabular-nums ${
                          amtErr
                            ? 'border-red-500 bg-red-50 text-red-900'
                            : 'border-blue-300 text-td-blue-dark'
                        }`}
                      />
                      {amtErr && (
                        <p id={`bp-row-${idx}-amt-error`} className="mt-1 text-right text-xs text-red-600">
                          {amtErr}
                        </p>
                      )}
                    </td>

                    {/* 6. 科目定義與用途說明 */}
                    <td className="border-r border-td-border p-2 align-middle">
                      <input
                        type="text"
                        value={String(row.description ?? '')}
                        onChange={(e) =>
                          updateRowCell(idx, 'description', e.target.value)
                        }
                        placeholder="請填寫該會計科目預算用途或細項說明"
                        aria-label={`第 ${idx + 1} 列 科目定義與用途說明`}
                        aria-required="true"
                        aria-invalid={Boolean(descErr) || undefined}
                        aria-describedby={descErr ? `bp-row-${idx}-desc-error` : undefined}
                        className={`w-full rounded border bg-white px-2.5 py-1.5 text-xs ${
                          descErr
                            ? 'border-red-500 bg-red-50'
                            : 'border-td-border-strong text-td-body'
                        }`}
                      />
                      {descErr && (
                        <p id={`bp-row-${idx}-desc-error`} className="mt-1 text-xs text-red-600">{descErr}</p>
                      )}
                    </td>

                    {/* 7. 刪除 */}
                    <td className="px-2 py-2 text-center align-middle">
                      <button
                        type="button"
                        onClick={() => removeSubjectRow(idx)}
                        disabled={rows.length <= 1}
                        aria-label={`刪除第 ${idx + 1} 列會計科目`}
                        className="rounded px-2 py-1 text-xs font-bold text-td-muted transition hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-td-border-strong bg-td-line font-bold text-td-blue-dark">
                <td colSpan={4} className="border-r border-td-border-strong px-3 py-2.5 text-right">
                  合計（共 {rows.length} 個會計科目項次）
                </td>
                <td className="border-r border-td-border-strong bg-blue-100/70 px-3 py-2.5 text-right font-mono text-sm tabular-nums text-td-blue-dark whitespace-nowrap">
                  NT$ {amountText(totalAmount)}
                </td>
                <td colSpan={2} className="px-3 py-2.5 text-xs font-normal text-td-muted">
                  {totalAmount > CHAIRMAN_THRESHOLD
                    ? `逾 NT$ ${amountText(CHAIRMAN_THRESHOLD)} 加簽董事長`
                    : '核准後自動建檔'}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* 手機版卡片清單 (< md 零水平捲動呈現) */}
        <div className="space-y-3 md:hidden">
          {rows.map((row, idx) => {
            const rowDupErrors = duplicateCheck.rowErrors[idx] ?? [];
            const hasRowDup = rowDupErrors.length > 0;
            const codeErr = errors[`${field.id}.${idx}.code`];
            const catErr = errors[`${field.id}.${idx}.category`];
            const amtErr = errors[`${field.id}.${idx}.annualBudgetAmount`];
            const descErr = errors[`${field.id}.${idx}.description`];

            return (
              <div
                key={`bp-mobile-${idx}`}
                className={`rounded-xl border p-3.5 space-y-3 ${
                  hasRowDup
                    ? 'border-red-300 bg-red-50/60'
                    : 'border-td-border bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2 border-b border-td-line pb-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-td-blue-light px-2 py-0.5 font-mono text-xs font-bold text-td-blue">
                      #{idx + 1}
                    </span>
                    <span className="font-mono text-xs font-bold text-td-blue-dark">
                      {String(row.code || '—')}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => moveRow(idx, -1)}
                      disabled={idx === 0}
                      className="rounded border border-td-border px-2 py-1 text-xs disabled:opacity-30"
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      onClick={() => moveRow(idx, 1)}
                      disabled={idx === rows.length - 1}
                      className="rounded border border-td-border px-2 py-1 text-xs disabled:opacity-30"
                    >
                      ▼
                    </button>
                    {rows.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeSubjectRow(idx)}
                        className="rounded border border-red-200 bg-red-50 px-2 py-1 text-xs font-semibold text-red-600"
                      >
                        刪除
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div>
                    <label
                      htmlFor={`bp-mobile-${idx}-item`}
                      className="block text-xs font-semibold text-td-muted"
                    >
                      標準會計科目快選 <Req />
                    </label>
                    <select
                      id={`bp-mobile-${idx}-item`}
                      value={String(row.itemCode ?? 'SE17')}
                      onChange={(e) =>
                        handleRowItemCodeChange(idx, e.target.value)
                      }
                      aria-required="true"
                      aria-invalid={hasRowDup || undefined}
                      className="mt-1 w-full rounded-lg border border-td-border-strong bg-white px-3 py-2 text-base font-medium text-td-blue-dark"
                    >
                      {availableAccountCategories.map((c) => (
                        <option key={c.itemCode} value={c.itemCode}>
                          {c.itemCode}｜{c.accountNumber} {c.categoryName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor={`bp-mobile-${idx}-code`}
                        className="block text-xs font-semibold text-td-muted"
                      >
                        展開後唯一預算代碼 <Req />
                      </label>
                      <input
                        id={`bp-mobile-${idx}-code`}
                        type="text"
                        value={String(row.code ?? '')}
                        onChange={(e) =>
                          updateRowCell(
                            idx,
                            'code',
                            e.target.value.trim().toUpperCase()
                          )
                        }
                        aria-required="true"
                        aria-invalid={hasRowDup || Boolean(codeErr) || undefined}
                        aria-describedby={hasRowDup || codeErr ? `bp-mobile-${idx}-code-error` : undefined}
                        className="mt-1 w-full rounded-lg border border-td-border-strong bg-white px-3 py-2 font-mono text-base font-bold text-td-blue-dark"
                      />
                      {(hasRowDup || codeErr) && (
                        <p id={`bp-mobile-${idx}-code-error`} className="mt-1 text-xs text-red-600">
                          {codeErr || rowDupErrors.join('；')}
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor={`bp-mobile-${idx}-cat`}
                        className="block text-xs font-semibold text-td-muted"
                      >
                        預算項次名目（科目名稱） <Req />
                      </label>
                      <input
                        id={`bp-mobile-${idx}-cat`}
                        type="text"
                        value={String(row.category ?? '')}
                        onChange={(e) =>
                          updateRowCell(idx, 'category', e.target.value)
                        }
                        aria-required="true"
                        aria-invalid={Boolean(catErr) || hasRowDup || undefined}
                        aria-describedby={catErr ? `bp-mobile-${idx}-cat-error` : undefined}
                        className="mt-1 w-full rounded-lg border border-td-border-strong bg-white px-3 py-2 text-base font-semibold text-td-blue-dark"
                      />
                      {catErr && (
                        <p id={`bp-mobile-${idx}-cat-error`} className="mt-1 text-xs text-red-600">{catErr}</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor={`bp-mobile-${idx}-amt`}
                      className="block text-xs font-semibold text-td-muted"
                    >
                      申請年度預算金額 (NT$) <Req />
                    </label>
                    <input
                      id={`bp-mobile-${idx}-amt`}
                      type="text"
                      inputMode="decimal"
                      value={String(row.annualBudgetAmount ?? '')}
                      onChange={(e) =>
                        updateRowCell(idx, 'annualBudgetAmount', e.target.value)
                      }
                      placeholder="請輸入金額"
                      aria-required="true"
                      aria-invalid={Boolean(amtErr) || undefined}
                      aria-describedby={amtErr ? `bp-mobile-${idx}-amt-error` : undefined}
                      className="mt-1 w-full rounded-lg border border-blue-300 bg-white px-3 py-2 text-right font-mono text-base font-bold tabular-nums text-td-blue-dark"
                    />
                    {amtErr && (
                      <p id={`bp-mobile-${idx}-amt-error`} className="mt-1 text-xs text-red-600">{amtErr}</p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor={`bp-mobile-${idx}-desc`}
                      className="block text-xs font-semibold text-td-muted"
                    >
                      科目定義與用途說明 <Req />
                    </label>
                    <input
                      id={`bp-mobile-${idx}-desc`}
                      type="text"
                      value={String(row.description ?? '')}
                      onChange={(e) =>
                        updateRowCell(idx, 'description', e.target.value)
                      }
                      placeholder="請填寫預算用途說明"
                      aria-required="true"
                      aria-invalid={Boolean(descErr) || undefined}
                      aria-describedby={descErr ? `bp-mobile-${idx}-desc-error` : undefined}
                      className="mt-1 w-full rounded-lg border border-td-border-strong bg-white px-3 py-2 text-base text-td-ink"
                    />
                    {descErr && (
                      <p id={`bp-mobile-${idx}-desc-error`} className="mt-1 text-xs text-red-600">{descErr}</p>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* 底部快捷新增科目列 */}
        {rows.length < field.maxRows && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-blue-300 bg-td-blue-light/40 px-4 py-3">
            <span className="text-xs text-td-muted">
              目前共編列 <strong className="text-td-blue-dark">{rows.length}</strong> 個會計科目項次 ·
              合計 <strong className="font-mono text-td-blue-dark tabular-nums">NT$ {amountText(totalAmount)}</strong>
            </span>
            <button
              type="button"
              onClick={addSubjectRow}
              className="btn-secondary !min-h-8 !border-td-blue !text-td-blue hover:!bg-td-blue hover:!text-white !px-3.5 !py-1.5 text-xs"
            >
              + 在底下新增一個會計科目項次
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
