import Link from 'next/link';
import { redirect } from 'next/navigation';
import { and, desc, eq } from 'drizzle-orm';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  computeDefaultExpenseMonths,
  findStandardAccountCategory,
} from '@/lib/budget-codes/constants';
import type { BudgetSubItem } from '@/lib/budget-codes/parse-budget-workbook';
import { ensureEmployeeBudgetTasksAndHistory } from '@/lib/budget-codes/seed-budget-demo';
import { BUDGET_REQUEST_KEY } from '@/lib/custom-forms/migrated/budget';
import { getDb } from '@/lib/db';
import {
  departments,
  formDefinitions,
  formDrafts,
  formSubmissions,
  notifications,
  procurementCases,
  projects,
} from '@/lib/db/schema';
import {
  BudgetHistoryListClient,
  type HistoricalBudgetLine,
  type HistoricalBudgetRecord,
} from './budget-history-client';
import { formatTaipeiDateTime, taipeiToday } from '@/lib/taipei-date';

export const dynamic = 'force-dynamic';

function toNum(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/,/g, '').trim();
    if (!cleaned) return 0;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export default async function MyBudgetTasksPage() {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login?returnTo=/my-tasks/budget');

  // 確保當前登入帳號具備財會人員派發之 116 年度待填預算單範例與 115、114 歷年填寫紀錄
  await ensureEmployeeBudgetTasksAndHistory(employee);

  const db = getDb();

  const [
    allNotifications,
    allDrafts,
    deptRows,
    projectRows,
    budgetDefRows,
  ] = await Promise.all([
    db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.recipientEmployeeId, employee.id),
          eq(notifications.formType, 'budget_dispatch')
        )
      )
      .orderBy(desc(notifications.createdAt))
      .limit(30),
    db
      .select()
      .from(formDrafts)
      .where(eq(formDrafts.ownerEmployeeId, employee.id))
      .orderBy(desc(formDrafts.updatedAt)),
    db.select().from(departments),
    db.select().from(projects),
    db
      .select({ id: formDefinitions.id })
      .from(formDefinitions)
      .where(eq(formDefinitions.key, BUDGET_REQUEST_KEY))
      .limit(1),
  ]);

  const deptMap = new Map(deptRows.map((d) => [d.id, `${d.code}｜${d.name}`]));
  const projMap = new Map(
    projectRows.map((p) => [p.id, `${p.code}｜${p.name}`])
  );

  const budgetDrafts = allDrafts.filter((d) => d.formKey === BUDGET_REQUEST_KEY);

  // 查詢該員工歷年填報過的預算申請單紀錄
  const budgetDefId = budgetDefRows[0]?.id;
  const rawSubmissions = budgetDefId
    ? await db
        .select({
          id: formSubmissions.id,
          formNumber: formSubmissions.formNumber,
          status: formSubmissions.status,
          data: formSubmissions.data,
          totalAmount: formSubmissions.totalAmount,
          submittedAt: formSubmissions.submittedAt,
          createdAt: formSubmissions.createdAt,
          caseNumber: procurementCases.caseNumber,
        })
        .from(formSubmissions)
        .innerJoin(
          procurementCases,
          eq(procurementCases.id, formSubmissions.procurementCaseId)
        )
        .where(
          and(
            eq(formSubmissions.definitionId, budgetDefId),
            eq(formSubmissions.applicantEmployeeId, employee.id)
          )
        )
        .orderBy(desc(formSubmissions.submittedAt))
    : [];

  const historicalRecords: HistoricalBudgetRecord[] = rawSubmissions
    .map((sub) => {
      const data = (sub.data ?? {}) as Record<string, unknown>;
      const fy = String(data.fiscalYear ?? '115').trim();
      const scope: 'department' | 'project' =
        data.budgetScope === 'project' ? 'project' : 'department';
      const deptId = String(data.targetDepartmentId ?? '');
      const projId = String(data.targetProjectId ?? '');
      const unitLabel =
        scope === 'project'
          ? projMap.get(projId) || '專案年度預算'
          : deptMap.get(deptId) || '部門年度預算';

      const itemsObj = (data.items ?? {}) as { rows?: Record<string, unknown>[] };
      const rawRows = Array.isArray(itemsObj.rows) ? itemsObj.rows : [];

      const lines: HistoricalBudgetLine[] = rawRows.map((r) => {
        const months = [
          toNum(r.m1),
          toNum(r.m2),
          toNum(r.m3),
          toNum(r.m4),
          toNum(r.m5),
          toNum(r.m6),
          toNum(r.m7),
          toNum(r.m8),
          toNum(r.m9),
          toNum(r.m10),
          toNum(r.m11),
          toNum(r.m12),
        ];
        const monthSum = months.reduce((a, b) => a + b, 0);
        const annual = toNum(r.annualBudgetAmount) || monthSum;
        const std =
          findStandardAccountCategory(String(r.itemCode ?? '')) ??
          findStandardAccountCategory(String(r.category ?? ''));
        const itemCode = String(r.itemCode ?? std?.itemCode ?? 'SE99');
        let parsedExpJson: number[] | null = null;
        if (
          typeof r.expenseMonthsJson === 'string' &&
          r.expenseMonthsJson.trim()
        ) {
          try {
            const p = JSON.parse(r.expenseMonthsJson);
            if (Array.isArray(p) && p.length === 12) {
              parsedExpJson = p.map(toNum);
            }
          } catch {
            // ignore
          }
        }
        const hasExp =
          parsedExpJson !== null ||
          r.annualExpenseAmount !== undefined ||
          r.expenseM1 !== undefined;
        const rawExpMonths = parsedExpJson ?? [
          toNum(r.expenseM1),
          toNum(r.expenseM2),
          toNum(r.expenseM3),
          toNum(r.expenseM4),
          toNum(r.expenseM5),
          toNum(r.expenseM6),
          toNum(r.expenseM7),
          toNum(r.expenseM8),
          toNum(r.expenseM9),
          toNum(r.expenseM10),
          toNum(r.expenseM11),
          toNum(r.expenseM12),
        ];
        const expenseMonths = hasExp
          ? rawExpMonths
          : computeDefaultExpenseMonths(itemCode, months);
        const expSum = expenseMonths.reduce((a, b) => a + b, 0);
        const annualExpenseAmount = toNum(r.annualExpenseAmount) || expSum;

        let subItems: BudgetSubItem[] = [];
        if (Array.isArray(r.subItems)) {
          subItems = r.subItems as BudgetSubItem[];
        } else if (typeof r.subItemsJson === 'string' && r.subItemsJson.trim()) {
          try {
            const p = JSON.parse(r.subItemsJson);
            if (Array.isArray(p)) subItems = p as BudgetSubItem[];
          } catch {
            // ignore
          }
        }

        let headcountMonths: number[] = [];
        if (Array.isArray(r.headcountMonths)) {
          headcountMonths = r.headcountMonths.map(toNum);
        } else if (typeof r.headcountJson === 'string' && r.headcountJson.trim()) {
          try {
            const p = JSON.parse(r.headcountJson);
            if (Array.isArray(p)) headcountMonths = p.map(toNum);
          } catch {
            // ignore
          }
        }

        return {
          code: String(r.code ?? ''),
          category: String(r.category ?? ''),
          itemCode,
          accountNumber: String(r.accountNumber ?? std?.accountNumber ?? ''),
          prevApprovedBudget: toNum(r.prevApprovedBudget),
          prevActualAmount: toNum(r.prevActualAmount),
          months,
          annualBudgetAmount: annual,
          expenseMonths,
          annualExpenseAmount,
          subItems,
          headcountMonths,
          description: String(r.description ?? ''),
        };
      });

      const totalPrevApproved = lines.reduce(
        (s, l) => s + l.prevApprovedBudget,
        0
      );
      const totalPrevActual = lines.reduce(
        (s, l) => s + l.prevActualAmount,
        0
      );
      const totalAnnualBudget =
        lines.reduce((s, l) => s + l.annualBudgetAmount, 0) ||
        toNum(sub.totalAmount);
      const totalExpenseBudget = lines.reduce(
        (s, l) => s + (l.annualExpenseAmount ?? l.annualBudgetAmount),
        0
      );

      return {
        id: sub.id,
        formNumber: sub.formNumber,
        caseNumber: sub.caseNumber,
        fiscalYear: fy,
        budgetScope: scope,
        unitLabel,
        reason: String(data.reason ?? ''),
        status: sub.status,
        submittedDateLabel: taipeiToday(
          new Date(sub.submittedAt ?? sub.createdAt)
        ),
        totalPrevApproved,
        totalPrevActual,
        totalAnnualBudget,
        totalExpenseBudget,
        lines,
        detailHref: `/f/${BUDGET_REQUEST_KEY}/${sub.id}`,
      };
    })
    .sort((a, b) => Number(b.fiscalYear) - Number(a.fiscalYear));

  // 將財會派發通知與對應的自動儲存草稿進行配對
  const usedDraftIds = new Set<string>();
  const dispatchedTasks = allNotifications.map((n) => {
    const fyMatch = n.caseNumber.match(/BUDGET-(\d+)/);
    const fy = fyMatch ? fyMatch[1]! : '116';
    const isProjectTask =
      n.caseNumber.includes('PROJ') ||
      (n.message.includes('專案預算') && !n.message.includes('部門預算'));
    const targetScope: 'department' | 'project' = isProjectTask
      ? 'project'
      : 'department';

    const matchedDraft = budgetDrafts.find((d) => {
      if (usedDraftIds.has(d.id)) return false;
      const dData = (d.data ?? {}) as Record<string, unknown>;
      const dFy = String(dData.fiscalYear ?? '116');
      const dScope = dData.budgetScope === 'project' ? 'project' : 'department';
      return dFy === fy && dScope === targetScope;
    });

    if (matchedDraft) {
      usedDraftIds.add(matchedDraft.id);
    }

    const draftData = (matchedDraft?.data ?? {}) as Record<string, unknown>;
    const draftItems = (draftData.items ?? {}) as {
      rows?: Record<string, unknown>[];
      total?: number;
    };
    const draftRowsCount = Array.isArray(draftItems.rows)
      ? draftItems.rows.length
      : 0;
    const draftTotalAmount = toNum(draftItems.total);

    return {
      id: n.id,
      caseNumber: n.caseNumber,
      fiscalYear: fy,
      scope: targetScope,
      message: n.message,
      createdAt: n.createdAt,
      isRead: n.isRead,
      matchedDraft,
      draftRowsCount,
      draftTotalAmount,
    };
  });

  return (
    <main className="page-shell space-y-6">
      {/* 頁面頂部說明（無常駐新增按鈕，僅由財會派發觸發） */}
      <section className="flex flex-wrap items-start justify-between gap-4 border-b border-td-border pb-5">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-md bg-td-blue-light px-2.5 py-0.5 text-xs font-semibold text-td-blue">
              財會派發任務制 · 歷年預算歸檔
            </span>
          </div>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-td-blue-dark">
            年度預算表填報與歷年紀錄
          </h1>
          <p className="mt-1 text-sm text-td-muted">
            財會派發之年度預算填報與歷年紀錄。
          </p>
        </div>

        <div className="flex items-center gap-2.5 rounded-xl border border-td-border bg-td-subtle px-4 py-2.5 text-xs">
          <div>
            <span className="text-td-muted">待填報派發單：</span>
            <strong className="font-mono text-sm text-amber-700">
              {dispatchedTasks.length}
            </strong>
            <span className="ml-1 text-td-muted">張</span>
          </div>
          <span className="text-td-muted">|</span>
          <div>
            <span className="text-td-muted">歷年已填寫紀錄：</span>
            <strong className="font-mono text-sm text-td-blue-dark">
              {historicalRecords.length}
            </strong>
            <span className="ml-1 text-td-muted">筆</span>
          </div>
        </div>
      </section>

      {/* 區塊 1：財會人員派發給我的待填預算編列單（含線上即時自動儲存草稿接續） */}
      <section className="rounded-xl border border-td-border bg-white p-5 shadow-2xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-td-line pb-3">
          <div>
            <h2 className="text-base font-bold text-td-blue-dark">
              📨 待填預算編列單（{dispatchedTasks.length} 張）
            </h2>
          </div>
        </div>

        {dispatchedTasks.length === 0 ? (
          <div className="rounded-xl border border-dashed border-td-border bg-td-subtle px-4 py-7 text-center text-xs text-td-muted">
            目前無待填預算單。
          </div>
        ) : (
          <div className="grid gap-3.5">
            {dispatchedTasks.map((task) => {
              const westYear =
                Number(task.fiscalYear) < 1911
                  ? Number(task.fiscalYear) + 1911
                  : Number(task.fiscalYear);
              const hasDraft = Boolean(task.matchedDraft);
              const fillHref = task.matchedDraft
                ? `/f/${BUDGET_REQUEST_KEY}/new?draft=${task.matchedDraft.id}&year=${encodeURIComponent(
                    task.fiscalYear
                  )}&scope=${task.scope}`
                : `/f/${BUDGET_REQUEST_KEY}/new?year=${encodeURIComponent(
                    task.fiscalYear
                  )}&scope=${task.scope}`;

              return (
                <div
                  key={task.id}
                  className={`flex flex-wrap items-center justify-between gap-4 rounded-xl border p-4 transition ${
                    hasDraft
                      ? 'border-emerald-200 bg-emerald-50/40'
                      : 'border-amber-200/80 bg-amber-50/30'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-md bg-td-blue px-2.5 py-0.5 font-mono font-bold text-white">
                        {task.caseNumber}
                      </span>
                      <span className="rounded-md bg-white px-2 py-0.5 font-bold text-td-blue-dark ring-1 ring-td-border">
                        {task.fiscalYear} 年度（{westYear}）·{' '}
                        {task.scope === 'project'
                          ? '專案年度預算表'
                          : '部門年度預算表'}
                      </span>
                      {hasDraft ? (
                        <span className="badge-approved">
                          填寫中（已即時自動儲存 {task.draftRowsCount} 項科目 · 預估合計 NT${' '}
                          {task.draftTotalAmount.toLocaleString('en-US')}）
                        </span>
                      ) : (
                        <span className="badge-returned">
                          財會新派發 · 待開始填寫
                        </span>
                      )}
                      <span className="text-xs text-td-muted">
                        派發時間：
                        {formatTaipeiDateTime(task.createdAt)}
                      </span>
                    </div>

                    <p className="text-xs leading-relaxed text-td-body">
                      {task.message}
                    </p>

                    {task.matchedDraft && (
                      <p className="text-xs font-medium text-emerald-800">
                        自動儲存：{formatTaipeiDateTime(task.matchedDraft.updatedAt)}
                      </p>
                    )}
                  </div>

                  <div className="shrink-0">
                    <Link
                      href={fillHref}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2.5 text-xs font-bold text-white shadow-2xs transition ${
                        hasDraft
                          ? 'bg-emerald-600 hover:bg-emerald-700'
                          : 'bg-td-blue hover:opacity-90'
                      }`}
                    >
                      填寫預算計劃
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 區塊 2：歷年預算填寫紀錄（115 年度、114 年度等歷史紀錄與明細對照） */}
      <section className="rounded-xl border border-td-border bg-white p-5 shadow-2xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-td-line pb-3">
          <div>
            <h2 className="text-base font-bold text-td-blue-dark">
              📚 歷年預算填寫紀錄（共 {historicalRecords.length} 筆）
            </h2>
          </div>
        </div>

        <BudgetHistoryListClient records={historicalRecords} />
      </section>
    </main>
  );
}
