import Link from 'next/link';
import { redirect } from 'next/navigation';
import { STATUS_BADGE, STATUS_LABELS } from '@/app/components/form-labels';
import { IconPlus } from '@/app/components/ui-icons';
import {
  activateDueScheduled,
  listUnreadForEmployee,
  listVisibleAnnouncements,
} from '@/lib/announcements/service';
import { getMyApplicationsAll } from '@/lib/applications/my-applications';
import { getMyTaskCounts } from '@/lib/approvals/pending-count';
import { getMyApprovalQueueAll } from '@/lib/approvals/queue';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { computeDashboardTaskMetrics } from '@/lib/dashboard/metrics';
import { resolveFeatureFlagForPath } from '@/lib/feature-flags/definitions';
import { getSystemFeatureFlags } from '@/lib/feature-flags/service';
import { FINANCE_LINKS } from '@/lib/forms/catalog';
import { getFormCatalog } from '@/lib/forms/catalog-server';
import { getUnreadNotificationCount } from '@/lib/notifications/queries';
import { canExecuteSealWorkbench } from '@/lib/seal-fulfillment/service';
import { sealAmountLabel } from '@/lib/seal-requests/constants';
import { taipeiToday } from '@/lib/taipei-date';

const ROLE_LABELS: Record<string, string> = {
  staff: '一般員工',
  finance: '財會',
  admin: '系統管理員',
  // ISS-024
  seal_custodian: '用印負責人',
  general_manager: '總經理',
  chairman: '董事長',
  general_affairs: '總務',
};

const FINANCE_HINTS: Record<string, string> = {
  '/case-tracking': '檢視全公司簽核案件與稽核軌跡',
  '/budget-codes': '管理部門與專案年度預算編碼',
  '/assets': '清查資產保管人、放置地點與異動紀錄',
};

export default async function DashboardPage() {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login?error=not_registered');

  const featureFlags = await getSystemFeatureFlags();
  if (featureFlags.company_info_hub) {
    await activateDueScheduled();
  }

  const [pendingQueue, taskCounts, unread, myApplications, categories, announcements, unreadAnnouncements] =
    await Promise.all([
      getMyApprovalQueueAll(),
      getMyTaskCounts(),
      getUnreadNotificationCount(),
      getMyApplicationsAll(),
      getFormCatalog(),
      featureFlags.company_info_hub
        ? listVisibleAnnouncements({
            employeeId: employee.id,
            departmentId: employee.departmentId,
          })
        : Promise.resolve([]),
      featureFlags.company_info_hub
        ? listUnreadForEmployee({
            employeeId: employee.id,
            departmentId: employee.departmentId,
            limit: 20,
          })
        : Promise.resolve([]),
    ]);

  const roleLabelParts = [
    ROLE_LABELS[employee.role] ?? employee.role,
    ...((employee.roles ?? [])
      .filter((r) => r !== employee.role)
      .map((r) => ROLE_LABELS[r] ?? r)),
  ];
  const roleLabel = roleLabelParts.join('／');
  const myInProgressCount = myApplications.filter(
    (a) => a.status === 'pending_approval' || a.status === 'returned'
  ).length;
  const returnedCount = myApplications.filter((a) => a.status === 'returned').length;
  // ISS-076: 首頁「待我簽核」卡片嚴格對應待簽單據數（pendingQueue.length），全站綜合待辦另計於「我的待辦總計」並同步套用功能開關
  const metrics = computeDashboardTaskMetrics({
    pendingQueueLength: pendingQueue.length,
    returnedCount,
    myInProgressCount,
    taskCounts,
    canExecuteSeals: canExecuteSealWorkbench(employee),
    featureFlags,
  });
  const isFinance =
    employee.role === 'finance' ||
    employee.role === 'admin' ||
    employee.permissions.some(
      (p) =>
        p === 'finance.budget' ||
        p === 'finance.cases' ||
        p === 'finance.assets' ||
        p === 'forms.read_all'
    );
  const visibleFinanceLinks = FINANCE_LINKS.filter((l) => {
    const flag = resolveFeatureFlagForPath(l.href);
    return !flag || Boolean(featureFlags[flag]);
  });
  const unreadAnnouncementIds = new Set(unreadAnnouncements.map((a) => a.id));
  const homeAnnouncements = announcements
    .filter((a) => a.status === 'published')
    .slice(0, 5);

  return (
    <div className="min-h-full">
      {/* Compact 48px Enterprise Workspace Header */}
      <header className="workspace-topbar">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-base font-semibold text-td-blue-dark">營運工作台</h1>
          <span className="text-xs text-td-muted">
            {employee.name} · {employee.departmentName} · {employee.title ?? roleLabel}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Link href={metrics.primaryTodoHref} className="btn-secondary !min-h-8 !px-3 !py-1 text-xs">
            我的待辦總計 ({metrics.totalTodoCount})
          </Link>
          <Link href="/forms" className="btn-primary !min-h-8 !px-3 !py-1 text-xs">
            <IconPlus className="h-3.5 w-3.5" />
            新增申請單
          </Link>
        </div>
      </header>

      <main className="page-shell space-y-5">
        {/* Crisp 4-Column Executive KPI Strip */}
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Link
            href="/applications?status=to_approve"
            className="card flex items-center justify-between !p-4 transition hover:border-[#94A3B8]"
          >
            <div>
              <p className="text-xs font-medium text-td-muted">待我簽核</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-td-blue-dark">
                {metrics.pendingApprovalCount}
              </p>
            </div>
            <span className={metrics.pendingApprovalCount > 0 ? 'badge-returned' : 'badge-withdrawn'}>
              {metrics.pendingApprovalCount > 0 ? '需處理' : '無待簽'}
            </span>
          </Link>

          <Link
            href="/applications?status=pending_approval"
            className="card flex items-center justify-between !p-4 transition hover:border-[#94A3B8]"
          >
            <div>
              <p className="text-xs font-medium text-td-muted">我的進行中申請</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-td-blue-dark">
                {metrics.myInProgressCount}
              </p>
            </div>
            <span className="badge-pending">追蹤中</span>
          </Link>

          <Link
            href="/applications?status=returned"
            className="card flex items-center justify-between !p-4 transition hover:border-[#94A3B8]"
          >
            <div>
              <p className="text-xs font-medium text-td-muted">退回待修改</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-td-blue-dark">
                {metrics.returnedCount}
              </p>
            </div>
            <span className={metrics.returnedCount > 0 ? 'badge-returned' : 'badge-withdrawn'}>
              {metrics.returnedCount > 0 ? '待補件' : '正常'}
            </span>
          </Link>

          <Link
            href="/notifications"
            className="card flex items-center justify-between !p-4 transition hover:border-[#94A3B8]"
          >
            <div>
              <p className="text-xs font-medium text-td-muted">
                {featureFlags.company_info_hub ? '未讀通知與公告' : '未讀通知'}
              </p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-td-blue-dark">
                {unread + unreadAnnouncements.length}
              </p>
            </div>
            <span className="badge-withdrawn">訊息中心</span>
          </Link>
        </section>

        {metrics.otherTaskBreakdown.length > 0 && (
          <section className="card flex flex-wrap items-center justify-between gap-2 !px-4 !py-2.5 text-xs">
            <span className="font-medium text-td-muted">
              其他專項待辦（共 {metrics.otherTaskCount} 項，不計入「待我簽核」單據數）：
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {metrics.otherTaskBreakdown.map((item) => (
                <Link
                  key={item.key}
                  href={item.href}
                  className="inline-flex items-center gap-1.5 rounded border border-td-border bg-[#F8FAFC] px-2.5 py-1 font-medium text-td-blue-dark transition hover:border-td-blue hover:text-td-blue"
                >
                  <span>{item.label}</span>
                  <span className="font-mono font-semibold tabular-nums text-td-blue">{item.count}</span>
                </Link>
              ))}
            </div>
          </section>
        )}

        {/* Main 2-Column Workspace Grid */}
        <section className="grid gap-5 lg:grid-cols-[1.75fr_1fr]">
          <div className="space-y-5">
            {/* Pending Approvals Table — 嚴格對應上方「待我簽核」KPI 卡片筆數 */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-td-blue-dark">待我簽核單據</h2>
                <Link href="/applications?status=to_approve" className="text-xs font-semibold text-td-blue hover:underline">
                  查看全部 ({metrics.pendingApprovalCount}) →
                </Link>
              </div>
              {pendingQueue.length === 0 ? (
                <div className="card !py-6 text-center text-xs text-td-muted">
                  目前沒有待簽核單據（0 筆）。
                </div>
              ) : (
                <div className="erp-table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>單號</th>
                        <th>表單類型</th>
                        <th>申請人</th>
                        <th className="text-right">金額</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pendingQueue.slice(0, 5).map((item) => (
                        <tr key={`${item.formType}-${item.id}`}>
                          <td>
                            <Link href={item.href} className="mono-case hover:underline">
                              {item.caseNumber}
                            </Link>
                          </td>
                          <td className="font-medium">{item.label}</td>
                          <td>{item.applicantName}</td>
                          <td className="num-cell font-semibold">
                            {sealAmountLabel(item.totalAmount, item.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Recent Applications Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-td-blue-dark">近期送出申請</h2>
                <Link href="/applications" className="text-xs font-semibold text-td-blue hover:underline">
                  全部單據 ({myApplications.length}) →
                </Link>
              </div>
              {myApplications.length === 0 ? (
                <div className="card !py-6 text-center text-xs text-td-muted">
                  目前沒有已送出的申請表單。
                </div>
              ) : (
                <div className="erp-table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>單號</th>
                        <th>表單類型</th>
                        <th>狀態</th>
                        <th>目前關卡</th>
                        <th className="text-right">金額 / 日期</th>
                      </tr>
                    </thead>
                    <tbody>
                      {myApplications.slice(0, 6).map((r) => (
                        <tr key={`${r.formType}-${r.id}`}>
                          <td>
                            <Link href={r.href} className="mono-case hover:underline">
                              {r.caseNumber}
                            </Link>
                          </td>
                          <td className="font-medium">{r.formLabel}</td>
                          <td>
                            <span className={STATUS_BADGE[r.status] ?? 'badge-withdrawn'}>
                              {STATUS_LABELS[r.status] ?? r.status}
                            </span>
                          </td>
                          <td className="text-xs text-td-muted">
                            {r.currentNodeLabel || '—'}
                          </td>
                          <td className="num-cell text-xs">
                            {r.totalAmount === null
                              ? r.dateLabel
                              : sealAmountLabel(r.totalAmount, r.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Announcements & Quick Launch */}
          <aside className="space-y-5">
            {featureFlags.company_info_hub && (
              <div className="card space-y-3 !p-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-td-blue-dark">公司公告</h2>
                  <Link href="/announcements" className="text-xs font-semibold text-td-blue hover:underline">
                    全部公告 →
                  </Link>
                </div>
                {homeAnnouncements.length === 0 ? (
                  <p className="text-xs text-td-muted">目前沒有公告。</p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {homeAnnouncements.map((a) => {
                      const isUnread = unreadAnnouncementIds.has(a.id);
                      return (
                        <li key={a.id} className="py-2.5 first:pt-0 last:pb-0">
                          <div className="flex items-baseline justify-between gap-2">
                            <Link
                              href={`/announcements/${a.id}`}
                              className="truncate text-sm font-medium text-td-blue-dark hover:text-td-blue hover:underline"
                            >
                              {a.pinned ? '[置頂] ' : ''}
                              {a.title}
                            </Link>
                            {isUnread && <span className="badge-pending shrink-0">未讀</span>}
                          </div>
                          <p className="mt-0.5 font-mono text-xs tabular-nums text-td-muted">
                            {a.publishedAt
                              ? taipeiToday(a.publishedAt)
                              : a.publishAt
                                ? taipeiToday(a.publishAt)
                                : ''}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}

            {/* Quick Form Launch */}
            <div className="card space-y-3 !p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-td-blue-dark">常用申請入口</h2>
                <Link href="/forms" className="text-xs font-semibold text-td-blue hover:underline">
                  總覽 →
                </Link>
              </div>
              <div className="space-y-2.5">
                {categories.map((c) => (
                  <div key={c.id} className="space-y-1">
                    <p className="text-xs font-semibold text-td-muted">{c.title}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {c.forms.map((f) => (
                        <Link
                          key={f.href}
                          href={f.href}
                          className="rounded border border-td-border bg-[#F8FAFC] px-2.5 py-1 text-xs font-medium text-td-blue-dark transition hover:border-td-blue hover:bg-td-blue-light/50 hover:text-td-blue"
                        >
                          {f.title}
                        </Link>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {isFinance && visibleFinanceLinks.length > 0 && (
              <div className="card space-y-2 !p-4">
                <h2 className="text-sm font-semibold text-td-blue-dark">財會與資產管理</h2>
                <div className="divide-y divide-slate-100">
                  {visibleFinanceLinks.map((l) => (
                    <Link
                      key={l.href}
                      href={l.href}
                      className="flex items-center justify-between py-2 first:pt-1 last:pb-0 text-xs hover:text-td-blue"
                    >
                      <div>
                        <p className="font-semibold text-td-blue-dark">{l.label}</p>
                        <p className="text-td-muted">{FINANCE_HINTS[l.href]}</p>
                      </div>
                      <span className="text-td-blue">→</span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </aside>
        </section>
      </main>
    </div>
  );
}
