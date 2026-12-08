'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { confirmDialog } from '@/app/components/dialog';
import type { BudgetCodeListItem } from '@/lib/budget-codes/queries';
import { PROJECT_KIND_LABELS, type ProjectKind } from '@/lib/expense-claims/editions';
import {
  deleteProject,
  setProjectActive,
  upsertProject,
} from '@/lib/projects/actions';
import type { ProjectListItem } from '@/lib/projects/queries';
import {
  deleteSupplierAction,
  toggleSupplierActiveAction,
  upsertSupplierAction,
} from './supplier-actions';
import type {
  DepartmentOption,
  EmployeeOption,
  SupplierMasterItem,
} from './budget-codes-manager';

function inferProjectWestYear(code: string, name?: string, createdAt?: string): number {
  const upper = (code || '').trim().toUpperCase();
  const roc3 = upper.match(/^(1[01]\d)/);
  if (roc3) return Number(roc3[1]) + 1911;

  const prefix2 = upper.match(/^(?:TD|RV)(\d{2})\d+/);
  if (prefix2) return 2000 + Number(prefix2[1]);

  const westInCode = upper.match(/(20[12]\d)/);
  if (westInCode) return Number(westInCode[1]);
  if (name) {
    const westInName = name.match(/(20[12]\d)/);
    if (westInName) return Number(westInName[1]);
  }

  if (upper === 'YW20' || upper === 'T09') return 2025;

  if (createdAt) {
    const d = new Date(createdAt);
    if (!Number.isNaN(d.getTime())) return d.getFullYear();
  }
  return 2026;
}

type MasterSubTab = 'projects' | 'budget_codes' | 'suppliers';

type ProjectSortKey =
  | 'newest'
  | 'oldest'
  | 'code_asc'
  | 'code_desc'
  | 'name_asc'
  | 'used_first'
  | 'unused_first';

export function ProjectManager({
  projects,
  budgetCodes = [],
  departments = [],
  employees = [],
  suppliers = [],
}: {
  projects: ProjectListItem[];
  budgetCodes?: BudgetCodeListItem[];
  departments?: DepartmentOption[];
  employees?: EmployeeOption[];
  suppliers?: SupplierMasterItem[];
}) {
  const router = useRouter();
  void departments;
  void employees;
  const [subTab, setSubTab] = useState<MasterSubTab>('projects');
  const [localProjects, setLocalProjects] = useState<ProjectListItem[]>(projects);
  const [prevProjects, setPrevProjects] = useState(projects);
  if (prevProjects !== projects) {
    setPrevProjects(projects);
    setLocalProjects(projects);
  }

  // Top form state (create or edit)
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ProjectKind>('product');

  // Inline row editing state
  const [inlineEditId, setInlineEditId] = useState<string | null>(null);
  const [inlineCode, setInlineCode] = useState('');
  const [inlineName, setInlineName] = useState('');
  const [inlineKind, setInlineKind] = useState<ProjectKind>('product');

  // Search, filter & sort state for projects
  const [searchKeyword, setSearchKeyword] = useState('');
  const [filterYear, setFilterYear] = useState<string>('ALL');
  const [filterKind, setFilterKind] = useState<'ALL' | ProjectKind>('ALL');
  const [filterUsageStatus, setFilterUsageStatus] = useState<
    'ALL' | 'USED' | 'UNUSED' | 'ACTIVE' | 'INACTIVE'
  >('ALL');
  const [sortBy, setSortBy] = useState<ProjectSortKey>('newest');

  // Search for secondary master data tabs
  const [bcKeyword, setBcKeyword] = useState('');
  const [supplierKeyword, setSupplierKeyword] = useState('');

  // Feedback & busy indicators
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const editingTarget = useMemo(
    () => localProjects.find((p) => p.id === editingProjectId) ?? null,
    [localProjects, editingProjectId]
  );

  const availableYears = useMemo(() => {
    const years = new Set<number>();
    for (const p of localProjects) {
      const y = p.year ?? inferProjectWestYear(p.code, p.name, p.created_at);
      years.add(y);
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [localProjects]);

  const stats = useMemo(() => {
    const total = localProjects.length;
    const activeCount = localProjects.filter((p) => p.active !== false).length;
    const inactiveCount = total - activeCount;
    const usedCount = localProjects.filter((p) => p.hasBudgetForms).length;
    const unusedCount = total - usedCount;
    return { total, activeCount, inactiveCount, usedCount, unusedCount };
  }, [localProjects]);

  const filteredAndSortedProjects = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase();
    const filtered = localProjects.filter((p) => {
      const pYear = p.year ?? inferProjectWestYear(p.code, p.name, p.created_at);
      const pRoc = p.rocYear ?? pYear - 1911;
      if (filterYear !== 'ALL' && String(pYear) !== filterYear) return false;
      if (filterKind !== 'ALL' && p.kind !== filterKind) return false;
      const isActive = p.active !== false;
      const isUsed = Boolean(p.hasBudgetForms);
      if (filterUsageStatus === 'USED' && !isUsed) return false;
      if (filterUsageStatus === 'UNUSED' && isUsed) return false;
      if (filterUsageStatus === 'ACTIVE' && !isActive) return false;
      if (filterUsageStatus === 'INACTIVE' && isActive) return false;

      if (kw) {
        const hay = `${p.code} ${p.name} ${p.department ?? ''} ${p.period ?? ''} ${pYear} ${pRoc}年`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      const yA = a.year ?? inferProjectWestYear(a.code, a.name, a.created_at);
      const yB = b.year ?? inferProjectWestYear(b.code, b.name, b.created_at);
      const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tB = b.created_at ? new Date(b.created_at).getTime() : 0;

      if (sortBy === 'newest') {
        if (yA !== yB) return yB - yA;
        if (tA && tB && Math.abs(tA - tB) > 10_000) return tB - tA;
        return b.code.localeCompare(a.code, 'zh-Hant-TW', { numeric: true });
      }
      if (sortBy === 'oldest') {
        if (yA !== yB) return yA - yB;
        if (tA && tB && Math.abs(tA - tB) > 10_000) return tA - tB;
        return a.code.localeCompare(b.code, 'zh-Hant-TW', { numeric: true });
      }
      if (sortBy === 'code_asc') {
        return a.code.localeCompare(b.code, 'zh-Hant-TW', { numeric: true });
      }
      if (sortBy === 'code_desc') {
        return b.code.localeCompare(a.code, 'zh-Hant-TW', { numeric: true });
      }
      if (sortBy === 'name_asc') {
        return a.name.localeCompare(b.name, 'zh-Hant-TW', { numeric: true });
      }
      if (sortBy === 'used_first') {
        const uA = a.hasBudgetForms ? 1 : 0;
        const uB = b.hasBudgetForms ? 1 : 0;
        if (uA !== uB) return uB - uA;
        if (yA !== yB) return yB - yA;
        return b.code.localeCompare(a.code, 'zh-Hant-TW', { numeric: true });
      }
      if (sortBy === 'unused_first') {
        const uA = a.hasBudgetForms ? 1 : 0;
        const uB = b.hasBudgetForms ? 1 : 0;
        if (uA !== uB) return uA - uB;
        if (yA !== yB) return yB - yA;
        return b.code.localeCompare(a.code, 'zh-Hant-TW', { numeric: true });
      }
      return 0;
    });
  }, [
    localProjects,
    searchKeyword,
    filterYear,
    filterKind,
    filterUsageStatus,
    sortBy,
  ]);

  const toggleSortColumn = (col: 'year' | 'code' | 'name' | 'usage') => {
    if (col === 'year') {
      setSortBy((prev) => (prev === 'newest' ? 'oldest' : 'newest'));
    } else if (col === 'code') {
      setSortBy((prev) => (prev === 'code_asc' ? 'code_desc' : 'code_asc'));
    } else if (col === 'name') {
      setSortBy('name_asc');
    } else if (col === 'usage') {
      setSortBy((prev) => (prev === 'used_first' ? 'unused_first' : 'used_first'));
    }
  };

  const resetTopForm = () => {
    setEditingProjectId(null);
    setCode('');
    setName('');
    setKind('product');
    setError(null);
  };

  const startEditProject = (p: ProjectListItem) => {
    setError(null);
    setSuccessMsg(null);
    setEditingProjectId(p.id);
    setCode(p.code);
    setName(p.name);
    setKind(p.kind);
    setInlineEditId(p.id);
    setInlineCode(p.code);
    setInlineName(p.name);
    setInlineKind(p.kind);
  };

  const cancelEdit = () => {
    setEditingProjectId(null);
    setInlineEditId(null);
    setCode('');
    setName('');
    setKind('product');
    setError(null);
  };

  const onSubmitTopForm = async () => {
    setError(null);
    setSuccessMsg(null);
    const trimmedCode = code.trim();
    const trimmedName = name.trim();
    if (!trimmedCode) {
      setError('請輸入專案代碼（如 TD2601）');
      return;
    }
    if (!trimmedName) {
      setError('請輸入專案名稱');
      return;
    }

    setSaving(true);
    const isEditing = Boolean(editingProjectId);
    const result = await upsertProject({
      id: editingProjectId,
      code: trimmedCode,
      name: trimmedName,
      kind,
      mode: isEditing ? 'update' : 'create',
      expectedSnapshot:
        isEditing && editingTarget
          ? { code: editingTarget.code, name: editingTarget.name, kind: editingTarget.kind }
          : null,
    });
    setSaving(false);

    if (result.ok) {
      const nowIso = new Date().toISOString();
      const inferredYear = inferProjectWestYear(trimmedCode, trimmedName, nowIso);
      if (isEditing && editingProjectId) {
        setLocalProjects((prev) =>
          prev.map((item) =>
            item.id === editingProjectId
              ? {
                  ...item,
                  code: trimmedCode,
                  name: trimmedName,
                  kind,
                  year: inferredYear,
                  rocYear: inferredYear - 1911,
                }
              : item
          )
        );
        setSuccessMsg(`已儲存專案「${trimmedCode}｜${trimmedName}」的修改`);
      } else {
        setLocalProjects((prev) => [
          {
            id: result.projectId,
            code: trimmedCode,
            name: trimmedName,
            kind,
            year: inferredYear,
            rocYear: inferredYear - 1911,
            period: `${inferredYear - 1911} 年度（${inferredYear}）`,
            active: true,
            budgetCodeCount: 0,
            budgetFormCount: 0,
            hasBudgetForms: false,
            created_at: nowIso,
          },
          ...prev.filter((item) => item.id !== result.projectId),
        ]);
        setSortBy('newest');
        setSuccessMsg(`已成功新增專案「${trimmedCode}｜${trimmedName}」（已排在清單最前面）`);
      }
      resetTopForm();
      setInlineEditId(null);
      router.refresh();
    } else {
      setError(result.error);
    }
  };

  const onSaveInlineEdit = async (p: ProjectListItem) => {
    setError(null);
    setSuccessMsg(null);
    const trimmedCode = inlineCode.trim();
    const trimmedName = inlineName.trim();
    if (!trimmedCode) {
      setError('專案代碼為必填');
      return;
    }
    if (!trimmedName) {
      setError('專案名稱為必填');
      return;
    }

    setSaving(true);
    const result = await upsertProject({
      id: p.id,
      code: trimmedCode,
      name: trimmedName,
      kind: inlineKind,
      mode: 'update',
      expectedSnapshot: { code: p.code, name: p.name, kind: p.kind },
    });
    setSaving(false);

    if (result.ok) {
      const inferredYear = inferProjectWestYear(trimmedCode, trimmedName, p.created_at);
      setLocalProjects((prev) =>
        prev.map((item) =>
          item.id === p.id
            ? {
                ...item,
                code: trimmedCode,
                name: trimmedName,
                kind: inlineKind,
                year: inferredYear,
                rocYear: inferredYear - 1911,
              }
            : item
        )
      );
      setSuccessMsg(`已更新專案「${trimmedCode}｜${trimmedName}」`);
      setInlineEditId(null);
      if (editingProjectId === p.id) {
        resetTopForm();
      }
      router.refresh();
    } else {
      setError(result.error);
    }
  };

  const onToggleProjectActive = async (p: ProjectListItem) => {
    setError(null);
    setSuccessMsg(null);
    const currentlyActive = p.active !== false;
    const nextActive = !currentlyActive;

    if (!nextActive) {
      const confirmed = await confirmDialog({
        title: `是否停用專案「${p.code}」？`,
        message: [
          `專案代碼：${p.code}`,
          `專案名稱：${p.name}`,
          `專案類型：${PROJECT_KIND_LABELS[p.kind] ?? p.kind}`,
          p.hasBudgetForms
            ? `使用狀態：已有使用紀錄（含 ${p.budgetCodeCount ?? 0} 筆預算科目／單據）`
            : '使用狀態：尚未建立預算單',
          '',
          '停用後，此專案及其預算代號將不會出現在新增預算單與費用申請單的選單中，但歷史紀錄完整保留（隨時可重新啟用）。',
        ].join('\n'),
        confirmLabel: '確認停用專案',
        cancelLabel: '取消',
        tone: 'danger',
      });
      if (!confirmed) return;
    }

    setTogglingId(p.id);
    const result = await setProjectActive(p.id, nextActive);
    setTogglingId(null);

    if (result.ok) {
      setLocalProjects((prev) =>
        prev.map((item) => (item.id === p.id ? { ...item, active: nextActive } : item))
      );
      setSuccessMsg(
        nextActive
          ? `已重新啟用專案「${p.code}｜${p.name}」`
          : `已停用專案「${p.code}｜${p.name}」`
      );
      router.refresh();
    } else {
      setError(result.error);
    }
  };

  const onDeleteProject = async (p: ProjectListItem) => {
    setError(null);
    setSuccessMsg(null);

    if (p.hasBudgetForms) {
      setError(
        `專案「${p.code}（${p.name}）」已經有建立預算單或使用紀錄（含 ${p.budgetCodeCount ?? 0} 筆預算科目），不可刪除，請選擇「停用」！`
      );
      return;
    }

    const confirmed = await confirmDialog({
      title: `是否刪除未使用專案「${p.code}」？`,
      message: [
        `專案代碼：${p.code}`,
        `專案名稱：${p.name}`,
        `專案類型：${PROJECT_KIND_LABELS[p.kind] ?? p.kind}`,
        `所屬年度：${p.rocYear ? `${p.rocYear} 年（${p.year}）` : p.year ?? '—'}`,
        '使用狀態：尚未建立任何預算單或費用單據（未使用）',
        '',
        '刪除後無法復原，確定要刪除此專案嗎？',
      ].join('\n'),
      confirmLabel: '確認刪除',
      cancelLabel: '取消',
      tone: 'danger',
    });
    if (!confirmed) return;

    setDeletingId(p.id);
    const result = await deleteProject(p.id);
    setDeletingId(null);

    if (result.ok) {
      setLocalProjects((prev) => prev.filter((item) => item.id !== p.id));
      if (editingProjectId === p.id || inlineEditId === p.id) {
        cancelEdit();
      }
      setSuccessMsg(`已刪除專案「${p.code}｜${p.name}」`);
      router.refresh();
    } else {
      setError(result.error);
    }
  };

  const filteredBudgetCodes = useMemo(() => {
    const kw = bcKeyword.trim().toLowerCase();
    if (!kw) return budgetCodes;
    return budgetCodes.filter((b) =>
      `${b.code} ${b.departmentCode ?? ''} ${b.departmentName ?? ''} ${b.projectCode ?? ''} ${b.projectName ?? ''} ${b.category} ${b.fiscalYear} ${b.ownerName ?? ''}`
        .toLowerCase()
        .includes(kw)
    );
  }, [budgetCodes, bcKeyword]);

  const filteredSuppliers = useMemo(() => {
    const kw = supplierKeyword.trim().toLowerCase();
    if (!kw) return suppliers;
    return suppliers.filter((s) =>
      `${s.name} ${s.shortName ?? ''} ${s.taxId ?? ''} ${s.phone ?? ''} ${s.email ?? ''} ${s.contactName ?? ''}`
        .toLowerCase()
        .includes(kw)
    );
  }, [suppliers, supplierKeyword]);

  return (
    <div className="space-y-5">
      {/* 財會系統・主檔管理頂部分類切換列 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSubTab('projects')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              subTab === 'projects'
                ? 'bg-td-blue text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            專案主檔管理（{localProjects.length}）
          </button>
          <button
            type="button"
            onClick={() => setSubTab('budget_codes')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              subTab === 'budget_codes'
                ? 'bg-td-blue text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            預算編號主檔（{budgetCodes.length}）
          </button>
          <button
            type="button"
            onClick={() => setSubTab('suppliers')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              subTab === 'suppliers'
                ? 'bg-td-blue text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            🏭 供應商主檔（{suppliers.length}）
          </button>
        </div>
        <span className="text-xs text-slate-500">
          財會管理 · 預算管理平台主檔中心
        </span>
      </div>

      {/* ==================== 分頁 1：專案主檔管理（含歷年與當期專案清單） ==================== */}
      {subTab === 'projects' && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-semibold text-td-blue-dark">
                專案主檔管理（含歷年與當期專案清單）
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                預設以「
                <span className="font-semibold text-slate-800">
                  最新的在前面、舊的在後面
                </span>
                」排序，支援搜尋、排序與建立新專案。
                <span className="font-semibold text-amber-800">
                  有使用到（已建立預算單或單據）的專案可選擇「停用」
                </span>
                ；
                <span className="font-semibold text-red-700">
                  沒使用到的專案可直接按下「刪除」進行刪除
                </span>
                。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => setFilterUsageStatus('ALL')}
                className={`rounded-full px-3 py-1 font-medium transition ${
                  filterUsageStatus === 'ALL'
                    ? 'bg-slate-800 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                全部專案 {stats.total}
              </button>
              <button
                type="button"
                onClick={() => setFilterUsageStatus('USED')}
                className={`rounded-full px-3 py-1 font-medium transition ${
                  filterUsageStatus === 'USED'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                }`}
              >
                有使用到（可停用） {stats.usedCount}
              </button>
              <button
                type="button"
                onClick={() => setFilterUsageStatus('UNUSED')}
                className={`rounded-full px-3 py-1 font-medium transition ${
                  filterUsageStatus === 'UNUSED'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                }`}
              >
                沒使用到（可刪除） {stats.unusedCount}
              </button>
              {stats.inactiveCount > 0 && (
                <button
                  type="button"
                  onClick={() => setFilterUsageStatus('INACTIVE')}
                  className={`rounded-full px-3 py-1 font-medium transition ${
                    filterUsageStatus === 'INACTIVE'
                      ? 'bg-amber-700 text-white'
                      : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                  }`}
                >
                  已停用 {stats.inactiveCount}
                </button>
              )}
            </div>
          </div>

          {error && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                className="text-xs font-medium text-red-600 underline hover:text-red-800"
              >
                關閉
              </button>
            </div>
          )}

          {successMsg && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              <span>{successMsg}</span>
              <button
                type="button"
                onClick={() => setSuccessMsg(null)}
                className="text-xs font-medium text-emerald-700 underline hover:text-emerald-900"
              >
                關閉
              </button>
            </div>
          )}

          {/* 新增／修改專案表單區 */}
          <div
            className={`rounded-xl border p-4 text-sm transition ${
              editingTarget
                ? 'border-blue-300 bg-blue-50/50'
                : 'border-slate-200 bg-slate-50'
            }`}
          >
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">
                {editingTarget ? (
                  <span className="text-blue-800">
                    正在修改專案：{editingTarget.code}（{editingTarget.name}）
                  </span>
                ) : (
                  '➕ 建立新專案（建立後自動排在清單最前面）'
                )}
              </span>
              {editingTarget && (
                <button
                  type="button"
                  onClick={cancelEdit}
                  className="text-xs font-medium text-slate-600 underline hover:text-slate-900"
                >
                  取消修改，切換回新增模式
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-3">
              <input
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void onSubmitTopForm();
                  }
                }}
                placeholder="專案代碼（如 TD2602、116BD001）"
                aria-label="專案代碼"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
              />
              <input
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void onSubmitTopForm();
                  }
                }}
                placeholder="專案名稱"
                aria-label="專案名稱"
                className="min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5"
              />
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as ProjectKind)}
                aria-label="專案類型"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5"
              >
                {Object.entries(PROJECT_KIND_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={onSubmitTopForm}
                disabled={saving}
                className="rounded-lg bg-blue-600 px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
              >
                {saving
                  ? '儲存中…'
                  : editingTarget
                    ? '儲存專案修改'
                    : '新增專案'}
              </button>
              {editingTarget && (
                <button
                  type="button"
                  onClick={cancelEdit}
                  disabled={saving}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
                >
                  取消
                </button>
              )}
            </div>
          </div>

          {/* 搜尋、篩選與排序工具列 */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="flex flex-wrap items-center gap-2.5 text-sm">
              <input
                type="search"
                value={searchKeyword}
                onChange={(e) => setSearchKeyword(e.target.value)}
                placeholder="搜尋專案代碼、專案名稱、部門或年度…"
                className="w-64 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
              />
              <select
                value={filterYear}
                onChange={(e) => setFilterYear(e.target.value)}
                aria-label="篩選專案年度"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
              >
                <option value="ALL">全部年度（最新 → 歷年）</option>
                {availableYears.map((y) => (
                  <option key={y} value={String(y)}>
                    {y - 1911} 年度（西元 {y} 年）
                  </option>
                ))}
              </select>
              <select
                value={filterKind}
                onChange={(e) =>
                  setFilterKind(e.target.value as 'ALL' | ProjectKind)
                }
                aria-label="篩選專案類型"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
              >
                <option value="ALL">全部專案類型</option>
                {Object.entries(PROJECT_KIND_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                value={filterUsageStatus}
                onChange={(e) =>
                  setFilterUsageStatus(
                    e.target.value as
                      | 'ALL'
                      | 'USED'
                      | 'UNUSED'
                      | 'ACTIVE'
                      | 'INACTIVE'
                  )
                }
                aria-label="篩選使用與啟用狀態"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
              >
                <option value="ALL">全部狀態（含歷史與已停用）</option>
                <option value="USED">有使用到（已建立預算·僅可停用）</option>
                <option value="UNUSED">沒使用到（無預算單·可直接刪除）</option>
                <option value="ACTIVE">僅啟用中專案</option>
                <option value="INACTIVE">僅已停用專案</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-sm">
              <label className="text-xs font-semibold text-slate-600">
                排序方式：
              </label>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as ProjectSortKey)}
                aria-label="排序方式"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800"
              >
                <option value="newest">
                  最新在前面、舊的在後面（預設：新 → 舊）
                </option>
                <option value="oldest">舊的在前面、最新在後面（舊 → 新）</option>
                <option value="code_desc">專案代碼（Z → A）</option>
                <option value="code_asc">專案代碼（A → Z）</option>
                <option value="name_asc">專案名稱（A → Z）</option>
                <option value="used_first">有使用到的專案排前面</option>
                <option value="unused_first">沒使用到（可刪除）排前面</option>
              </select>
              <span className="ml-1 text-xs text-slate-500">
                顯示 {filteredAndSortedProjects.length} / {localProjects.length}{' '}
                筆
              </span>
            </div>
          </div>

          {/* 專案主檔表格 */}
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-600">
                <tr className="border-b text-left">
                  <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSortColumn('year')}
                      className="inline-flex items-center gap-1 hover:text-td-blue-dark"
                      title="點擊切換最新在前面／最舊在前面"
                    >
                      年度
                      <span>
                        {sortBy === 'newest'
                          ? '↓新→舊'
                          : sortBy === 'oldest'
                            ? '↑舊→新'
                            : '↕'}
                      </span>
                    </button>
                  </th>
                  <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSortColumn('code')}
                      className="inline-flex items-center gap-1 hover:text-td-blue-dark"
                      title="點擊依專案代碼排序"
                    >
                      專案代碼
                      <span>
                        {sortBy === 'code_asc'
                          ? '↑'
                          : sortBy === 'code_desc'
                            ? '↓'
                            : '↕'}
                      </span>
                    </button>
                  </th>
                  <th className="px-3.5 py-2.5 font-semibold">
                    <button
                      type="button"
                      onClick={() => toggleSortColumn('name')}
                      className="inline-flex items-center gap-1 hover:text-td-blue-dark"
                      title="點擊依專案名稱排序"
                    >
                      專案名稱（含歷年專案資訊）
                      <span>{sortBy === 'name_asc' ? '↑' : '↕'}</span>
                    </button>
                  </th>
                  <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">
                    專案類型
                  </th>
                  <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSortColumn('usage')}
                      className="inline-flex items-center gap-1 hover:text-td-blue-dark"
                      title="點擊切換有使用到／沒使用到排序"
                    >
                      使用與預算狀態
                      <span>
                        {sortBy === 'used_first'
                          ? '↓已用'
                          : sortBy === 'unused_first'
                            ? '↑未用'
                            : '↕'}
                      </span>
                    </button>
                  </th>
                  <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">
                    啟用狀態
                  </th>
                  <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">
                    操作（修改／停用／刪除）
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAndSortedProjects.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-8 text-center text-sm text-slate-500"
                    >
                      查無符合篩選條件的專案主檔資料
                    </td>
                  </tr>
                ) : (
                  filteredAndSortedProjects.map((p) => {
                    const isActive = p.active !== false;
                    const isRowEditing = inlineEditId === p.id;
                    const hasBudget = Boolean(p.hasBudgetForms);
                    const westYear =
                      p.year ??
                      inferProjectWestYear(p.code, p.name, p.created_at);
                    const rocYear = p.rocYear ?? westYear - 1911;

                    return (
                      <tr
                        key={p.id}
                        className={`transition hover:bg-slate-50/80 ${
                          !isActive ? 'bg-slate-50/60 text-slate-400' : ''
                        } ${isRowEditing ? 'bg-blue-50/40' : ''}`}
                      >
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex flex-col rounded px-2 py-0.5 text-xs font-semibold ${
                              westYear >= 2026
                                ? 'bg-blue-50 text-blue-800'
                                : westYear === 2025
                                  ? 'bg-sky-50 text-sky-800'
                                  : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            <span>{rocYear} 年</span>
                            <span className="text-[10px] font-normal opacity-75">
                              {westYear}
                            </span>
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 font-mono font-medium text-slate-900 whitespace-nowrap">
                          {isRowEditing ? (
                            <input
                              value={inlineCode}
                              onChange={(e) => {
                                setInlineCode(e.target.value);
                                setCode(e.target.value);
                              }}
                              className="w-36 rounded border border-blue-400 bg-white px-2 py-1 font-mono text-sm text-slate-900"
                            />
                          ) : (
                            <span
                              className={
                                !isActive ? 'line-through text-slate-400' : ''
                              }
                            >
                              {p.code}
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-800">
                          {isRowEditing ? (
                            <input
                              value={inlineName}
                              onChange={(e) => {
                                setInlineName(e.target.value);
                                setName(e.target.value);
                              }}
                              className="w-full min-w-[220px] rounded border border-blue-400 bg-white px-2 py-1 text-sm text-slate-900"
                            />
                          ) : (
                            <div>
                              <div
                                className={
                                  !isActive
                                    ? 'text-slate-400'
                                    : 'font-medium text-slate-900'
                                }
                              >
                                {p.name}
                              </div>
                              {(p.department || p.period) && (
                                <div className="mt-0.5 text-xs text-slate-500">
                                  {p.department ? `${p.department}` : ''}
                                  {p.department && p.period ? ' · ' : ''}
                                  {p.period ? `${p.period}` : ''}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          {isRowEditing ? (
                            <select
                              value={inlineKind}
                              onChange={(e) => {
                                const nextKind = e.target.value as ProjectKind;
                                setInlineKind(nextKind);
                                setKind(nextKind);
                              }}
                              className="rounded border border-blue-400 bg-white px-2 py-1 text-xs text-slate-900"
                            >
                              {Object.entries(PROJECT_KIND_LABELS).map(
                                ([value, label]) => (
                                  <option key={value} value={value}>
                                    {label}
                                  </option>
                                )
                              )}
                            </select>
                          ) : (
                            <span
                              className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                p.kind === 'revenue'
                                  ? 'bg-purple-50 text-purple-700'
                                  : 'bg-blue-50 text-blue-700'
                              }`}
                            >
                              {PROJECT_KIND_LABELS[p.kind] ?? p.kind}
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          {hasBudget ? (
                            <span
                              className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700"
                              title="此專案已有使用到（已建立預算單、預算科目或費用單據），不可刪除，可選擇停用"
                            >
                              已使用
                              {(p.budgetCodeCount ?? 0) > 0
                                ? `（${p.budgetCodeCount} 筆預算科目）`
                                : ''}
                            </span>
                          ) : (
                            <span
                              className="inline-block rounded-full bg-emerald-50/70 px-2.5 py-0.5 text-xs font-medium text-emerald-800"
                              title="此專案尚未建立任何預算單或費用單據，可直接按下刪除"
                            >
                              未使用（可刪除）
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          {isActive ? (
                            <span className="inline-block rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                              啟用中
                            </span>
                          ) : (
                            <span className="inline-block rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                              已停用
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          {isRowEditing ? (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => onSaveInlineEdit(p)}
                                disabled={saving}
                                className="rounded bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                              >
                                {saving ? '儲存中…' : '儲存'}
                              </button>
                              <button
                                type="button"
                                onClick={cancelEdit}
                                disabled={saving}
                                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => startEditProject(p)}
                                className="text-xs font-medium text-blue-600 underline hover:text-blue-800"
                              >
                                修改
                              </button>
                              <button
                                type="button"
                                onClick={() => onToggleProjectActive(p)}
                                disabled={togglingId === p.id}
                                className={`text-xs font-medium underline disabled:opacity-50 ${
                                  isActive
                                    ? 'text-amber-700 hover:text-amber-900'
                                    : 'text-emerald-700 hover:text-emerald-900'
                                }`}
                              >
                                {togglingId === p.id
                                  ? '處理中…'
                                  : isActive
                                    ? '停用'
                                    : '啟用'}
                              </button>
                              {hasBudget ? (
                                <span
                                  className="cursor-not-allowed text-xs text-slate-400"
                                  title="有使用到（已建立預算單）的專案不可刪除，請使用「停用」功能"
                                >
                                  已使用·僅可停用
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onDeleteProject(p)}
                                  disabled={deletingId === p.id}
                                  className="rounded border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                                  title="此專案尚未被預算單或單據使用，可直接刪除"
                                >
                                  {deletingId === p.id ? '刪除中…' : '刪除'}
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* ==================== 分頁 2：預算編號主檔清單 ==================== */}
      {subTab === 'budget_codes' && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-semibold text-td-blue-dark">
                預算編號主檔一覽（共 {budgetCodes.length} 筆）
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                全公司各部門與各專案之年度預算編號、會計科目與負責人主檔清冊。
              </p>
            </div>
            <input
              type="search"
              value={bcKeyword}
              onChange={(e) => setBcKeyword(e.target.value)}
              placeholder="搜尋預算編號、部門／專案或科目…"
              className="w-72 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
            />
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-600">
                <tr className="border-b text-left">
                  <th className="px-3.5 py-2.5 font-semibold">年度</th>
                  <th className="px-3.5 py-2.5 font-semibold">預算編號</th>
                  <th className="px-3.5 py-2.5 font-semibold">歸屬部門／專案</th>
                  <th className="px-3.5 py-2.5 font-semibold">會計科目類別</th>
                  <th className="px-3.5 py-2.5 font-semibold">預算負責人</th>
                  <th className="px-3.5 py-2.5 font-semibold">狀態</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredBudgetCodes.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50/80">
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      {b.fiscalYear} 年
                    </td>
                    <td className="px-3.5 py-2.5 font-mono font-medium text-slate-900">
                      {b.code}
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-800">
                      {b.departmentCode
                        ? `部門：${b.departmentCode} ${b.departmentName ?? ''}`
                        : b.projectCode
                          ? `專案：${b.projectCode} ${b.projectName ?? ''}`
                          : '—'}
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-700">{b.category}</td>
                    <td className="px-3.5 py-2.5 text-slate-700">
                      {b.ownerName ?? '—'}
                    </td>
                    <td className="px-3.5 py-2.5">
                      {b.active !== false ? (
                        <span className="inline-block rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                          啟用中
                        </span>
                      ) : (
                        <span className="inline-block rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                          已停用
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* ==================== 分頁 3：供應商主檔清單 ==================== */}
      {subTab === 'suppliers' && (
        <SupplierMasterPanel
          suppliers={filteredSuppliers}
          totalCount={suppliers.length}
          supplierKeyword={supplierKeyword}
          onKeywordChange={setSupplierKeyword}
        />
      )}
    </div>
  );
}

/** ISS-029 / ISS-079 / ISS-080: 供應商主檔新增／編輯／啟用停用／刪除面板 */
function SupplierMasterPanel({
  suppliers,
  totalCount,
  supplierKeyword,
  onKeywordChange,
}: {
  suppliers: SupplierMasterItem[];
  totalCount: number;
  supplierKeyword: string;
  onKeywordChange: (v: string) => void;
}) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [shortName, setShortName] = useState('');
  const [taxId, setTaxId] = useState('');
  const [isForeign, setIsForeign] = useState(false);
  const [contactName, setContactName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    shortName: string;
    taxId: string;
    isForeign: boolean;
    contactName: string;
    phone: string;
    email: string;
    address: string;
    isActive: boolean;
    version: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [msgTone, setMsgTone] = useState<'ok' | 'err'>('ok');

  const visibleSuppliers = useMemo(() => {
    if (statusFilter === 'active') return suppliers.filter((s) => s.isActive !== false);
    if (statusFilter === 'inactive') return suppliers.filter((s) => s.isActive === false);
    return suppliers;
  }, [suppliers, statusFilter]);

  async function handleCreate() {
    setBusy(true);
    setMsg(null);
    const res = await upsertSupplierAction({
      name,
      shortName,
      taxId,
      isForeign,
      contactName,
      phone,
      email,
      address,
    });
    setBusy(false);
    if (!res.ok) {
      setMsgTone('err');
      setMsg(res.error);
      return;
    }
    setName('');
    setShortName('');
    setTaxId('');
    setIsForeign(false);
    setContactName('');
    setPhone('');
    setEmail('');
    setAddress('');
    setMsgTone('ok');
    setMsg('已新增供應商');
    router.refresh();
  }

  function startEdit(s: SupplierMasterItem) {
    const rawTax = s.taxId ?? '';
    const looksForeign = Boolean(rawTax && !/^\d{8}$/.test(rawTax.trim()));
    setEditing({
      id: s.id,
      name: s.name,
      shortName: s.shortName ?? '',
      taxId: rawTax,
      isForeign: looksForeign,
      contactName: s.contactName ?? '',
      phone: s.phone ?? '',
      email: s.email ?? '',
      address: s.address ?? '',
      isActive: s.isActive !== false,
      version: s.version ?? 1,
    });
    setMsg(null);
  }

  async function handleSaveEdit() {
    if (!editing) return;
    setBusy(true);
    setMsg(null);
    const res = await upsertSupplierAction({
      id: editing.id,
      name: editing.name,
      shortName: editing.shortName,
      taxId: editing.taxId,
      isForeign: editing.isForeign,
      contactName: editing.contactName,
      phone: editing.phone,
      email: editing.email,
      address: editing.address,
      isActive: editing.isActive,
      expectedVersion: editing.version,
    });
    setBusy(false);
    if (!res.ok) {
      setMsgTone('err');
      setMsg(res.error);
      return;
    }
    setEditing(null);
    setMsgTone('ok');
    setMsg('已更新供應商資料');
    router.refresh();
  }

  async function handleToggleActive(s: SupplierMasterItem) {
    const currentlyActive = s.isActive !== false;
    const nextActive = !currentlyActive;
    const ok = await confirmDialog({
      title: nextActive ? '啟用供應商' : '停用供應商',
      message: nextActive
        ? `確定重新啟用「${s.name}」？啟用後將重新出現於新增單據的廠商下拉選單。`
        : `確定停用「${s.name}」？停用後將不再出現於新增單據的廠商下拉選單，但既有歷史單據與稽核紀錄不受影響。`,
      confirmLabel: nextActive ? '確認啟用' : '確認停用',
    });
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    const res = await toggleSupplierActiveAction({
      supplierId: s.id,
      isActive: nextActive,
      expectedVersion: s.version,
    });
    setBusy(false);
    if (!res.ok) {
      setMsgTone('err');
      setMsg(res.error);
      return;
    }
    setMsgTone('ok');
    setMsg(nextActive ? `已啟用「${s.name}」` : `已停用「${s.name}」`);
    router.refresh();
  }

  async function handleDelete(id: string, label: string) {
    const ok = await confirmDialog({
      title: '刪除供應商',
      message: `確定刪除「${label}」？若仍被單據引用將失敗（建議改用「停用」保留帳務完整性）。`,
      confirmLabel: '刪除',
    });
    if (!ok) return;
    setBusy(true);
    const res = await deleteSupplierAction(id);
    setBusy(false);
    setMsgTone(res.ok ? 'ok' : 'err');
    setMsg(res.ok ? '已刪除' : res.error);
    if (res.ok) router.refresh();
  }

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-base font-semibold text-td-blue-dark">
            供應商主檔一覽（共 {totalCount} 家）
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            採購單、驗收單與費用申請單往來廠商主檔清冊（支援新增／編輯／停用／刪除）。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="供應商狀態篩選"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
          >
            <option value="all">全部狀態</option>
            <option value="active">啟用中</option>
            <option value="inactive">已停用</option>
          </select>
          <input
            type="search"
            value={supplierKeyword}
            onChange={(e) => onKeywordChange(e.target.value)}
            placeholder="搜尋供應商名稱、統編或聯絡人…"
            className="w-64 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
      </div>

      <div className="grid gap-2 rounded-lg border border-dashed border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-6">
        <input
          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm sm:col-span-2"
          placeholder="供應商名稱 *"
          maxLength={200}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
          placeholder="簡稱"
          maxLength={100}
          value={shortName}
          onChange={(e) => setShortName(e.target.value)}
        />
        <input
          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-mono"
          placeholder={isForeign ? '外國稅籍編號' : '統一編號（8 碼）'}
          maxLength={isForeign ? 30 : 8}
          value={taxId}
          onChange={(e) => setTaxId(e.target.value)}
        />
        <input
          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
          placeholder="聯絡人"
          maxLength={100}
          value={contactName}
          onChange={(e) => setContactName(e.target.value)}
        />
        <input
          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-mono"
          placeholder="電話"
          maxLength={50}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        <input
          type="email"
          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm sm:col-span-2"
          placeholder="Email"
          maxLength={200}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <input
          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm sm:col-span-2"
          placeholder="地址（選填）"
          maxLength={250}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
        <label className="inline-flex items-center gap-1.5 px-1 text-xs text-slate-600">
          <input
            type="checkbox"
            checked={isForeign}
            onChange={(e) => setIsForeign(e.target.checked)}
          />
          外國廠商
        </label>
        <button
          type="button"
          disabled={busy || !name.trim()}
          onClick={() => void handleCreate()}
          className="btn-primary text-xs"
        >
          新增供應商
        </button>
      </div>

      {msg ? (
        <p
          role="status"
          className={`rounded-lg border px-3 py-2 text-xs font-medium ${
            msgTone === 'err'
              ? 'border-rose-200 bg-rose-50 text-rose-700'
              : 'border-emerald-200 bg-emerald-50 text-emerald-700'
          }`}
        >
          {msg}
        </p>
      ) : null}

      {editing ? (
        <div
          role="dialog"
          aria-modal="false"
          aria-label="編輯供應商資料"
          className="space-y-3 rounded-xl border border-td-blue/30 bg-blue-50/40 p-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-td-blue-dark">
              編輯供應商資料（版次 v{editing.version}）
            </h3>
            <button
              type="button"
              disabled={busy}
              onClick={() => setEditing(null)}
              className="text-xs text-slate-500 hover:text-slate-700"
            >
              取消
            </button>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <label className="space-y-1 text-xs text-slate-700">
              <span>供應商名稱 *</span>
              <input
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                maxLength={200}
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs text-slate-700">
              <span>簡稱</span>
              <input
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                maxLength={100}
                value={editing.shortName}
                onChange={(e) => setEditing({ ...editing, shortName: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs text-slate-700">
              <span className="flex items-center justify-between">
                <span>{editing.isForeign ? '外國稅籍編號' : '統一編號（8 碼）'}</span>
                <span className="inline-flex items-center gap-1 font-normal text-slate-500">
                  <input
                    type="checkbox"
                    checked={editing.isForeign}
                    onChange={(e) => setEditing({ ...editing, isForeign: e.target.checked })}
                  />
                  外國廠商
                </span>
              </span>
              <input
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono"
                maxLength={editing.isForeign ? 30 : 8}
                value={editing.taxId}
                onChange={(e) => setEditing({ ...editing, taxId: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs text-slate-700">
              <span>聯絡人</span>
              <input
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                maxLength={100}
                value={editing.contactName}
                onChange={(e) => setEditing({ ...editing, contactName: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs text-slate-700">
              <span>聯絡電話</span>
              <input
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono"
                maxLength={50}
                value={editing.phone}
                onChange={(e) => setEditing({ ...editing, phone: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs text-slate-700">
              <span>Email</span>
              <input
                type="email"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                maxLength={200}
                value={editing.email}
                onChange={(e) => setEditing({ ...editing, email: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs text-slate-700 sm:col-span-2">
              <span>地址</span>
              <input
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                maxLength={250}
                value={editing.address}
                onChange={(e) => setEditing({ ...editing, address: e.target.value })}
              />
            </label>
            <div className="flex items-end justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditing(null)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy || !editing.name.trim()}
                onClick={() => void handleSaveEdit()}
                className="btn-primary text-xs"
              >
                儲存修改
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600">
            <tr className="border-b text-left">
              <th className="px-3.5 py-2.5 font-semibold">供應商名稱</th>
              <th className="px-3.5 py-2.5 font-semibold">簡稱</th>
              <th className="px-3.5 py-2.5 font-semibold">統一編號</th>
              <th className="px-3.5 py-2.5 font-semibold">聯絡人</th>
              <th className="px-3.5 py-2.5 font-semibold">聯絡電話</th>
              <th className="px-3.5 py-2.5 font-semibold">Email</th>
              <th className="px-3.5 py-2.5 font-semibold">狀態</th>
              <th className="px-3.5 py-2.5 font-semibold">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visibleSuppliers.map((s) => {
              const active = s.isActive !== false;
              return (
                <tr
                  key={s.id}
                  className={`hover:bg-slate-50/80 ${active ? '' : 'bg-slate-50/50 text-slate-500'}`}
                >
                  <td className="px-3.5 py-2.5 font-medium text-slate-900">{s.name}</td>
                  <td className="px-3.5 py-2.5 text-slate-700">{s.shortName || '—'}</td>
                  <td className="px-3.5 py-2.5 font-mono text-slate-700">{s.taxId || '—'}</td>
                  <td className="px-3.5 py-2.5 text-slate-700">{s.contactName || '—'}</td>
                  <td className="px-3.5 py-2.5 font-mono text-slate-700">{s.phone || '—'}</td>
                  <td className="px-3.5 py-2.5 text-slate-700">{s.email || '—'}</td>
                  <td className="px-3.5 py-2.5">
                    {active ? (
                      <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                        啟用中
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 ring-1 ring-inset ring-slate-500/20">
                        已停用
                      </span>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        disabled={busy}
                        className="text-xs font-semibold text-td-blue hover:underline"
                        onClick={() => startEdit(s)}
                      >
                        編輯
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        className={`text-xs font-semibold hover:underline ${
                          active ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                        onClick={() => void handleToggleActive(s)}
                      >
                        {active ? '停用' : '啟用'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        className="text-xs font-semibold text-rose-700 hover:underline"
                        onClick={() => void handleDelete(s.id, s.name)}
                      >
                        刪除
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
