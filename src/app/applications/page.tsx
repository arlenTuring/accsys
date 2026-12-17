import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ApprovalMasterDetailHub } from '@/app/applications/approval-hub-client';
import { StageTestingAnd104Banner } from '@/app/applications/stage-testing-and-104-banner';
import { IconPlus, IconSearch } from '@/app/components/ui-icons';
import {
  APPLICATION_CATEGORY_LABELS,
  getMyApplicationsAll,
  getMyPendingApprovalsEnriched,
  type MyApplicationCategoryKey,
} from '@/lib/applications/my-applications';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getServerI18n } from '@/lib/i18n/server';

export const dynamic = 'force-dynamic';

const CATEGORY_KEYS: MyApplicationCategoryKey[] = [
  'procurement',
  'expense',
  'seal',
  'budget',
  'asset',
  'other',
];

function buildFilterHref(
  basePath: string,
  params: { status?: string; cat?: string; q?: string }
) {
  const usp = new URLSearchParams();
  if (params.status && params.status !== 'all') usp.set('status', params.status);
  if (params.cat && params.cat !== 'all') usp.set('cat', params.cat);
  if (params.q && params.q.trim()) usp.set('q', params.q.trim());
  const qs = usp.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export async function UnifiedApplicationsAndApprovalsView({
  basePath,
  searchParams,
}: {
  basePath: '/applications' | '/approvals';
  searchParams: Promise<{ status?: string; cat?: string; q?: string }>;
}) {
  const employee = await getCurrentEmployee();
  if (!employee) redirect(`/login?returnTo=${basePath}`);

  const [{ t, tr }, sp] = await Promise.all([getServerI18n(), searchParams]);
  const activeStatus = typeof sp.status === 'string' && sp.status.trim() ? sp.status.trim() : 'all';
  const activeCat = typeof sp.cat === 'string' && sp.cat.trim() ? sp.cat.trim() : 'all';
  const query = typeof sp.q === 'string' ? sp.q.trim() : '';

  const statusTabs = [
    { key: 'all', label: t.approvalsPage.tabs.all },
    { key: 'to_approve', label: t.approvalsPage.tabs.toApprove },
    { key: 'pending_approval', label: t.approvalsPage.tabs.pendingApproval },
    { key: 'returned', label: t.approvalsPage.tabs.returned },
    { key: 'approved', label: t.approvalsPage.tabs.approved },
    { key: 'withdrawn', label: tr('已撤回') },
  ] as const;

  const [pendingApprovals, myItems] = await Promise.all([
    getMyPendingApprovalsEnriched(),
    getMyApplicationsAll(),
  ]);

  const countByStatus = new Map<string, number>();
  const countByCat = new Map<string, number>();

  for (const item of myItems) {
    countByStatus.set(item.status, (countByStatus.get(item.status) ?? 0) + 1);
    countByCat.set(item.categoryKey, (countByCat.get(item.categoryKey) ?? 0) + 1);
  }
  for (const q of pendingApprovals) {
    countByCat.set(q.categoryKey, (countByCat.get(q.categoryKey) ?? 0) + 1);
  }

  const toApproveCount = pendingApprovals.length;
  const totalCombinedCount = toApproveCount + myItems.length;

  const showApprovalsSection = activeStatus === 'all' || activeStatus === 'to_approve';
  const filteredApprovals = showApprovalsSection
    ? pendingApprovals.filter((item) => {
        if (activeCat !== 'all' && item.categoryKey !== activeCat) return false;
        if (query) {
          const q = query.toLowerCase();
          const haystack = [
            item.caseNumber,
            item.formLabel,
            tr(item.formLabel),
            item.categoryLabel,
            item.applicantName,
            item.summary,
            item.currentNodeLabel ?? '',
            ...(item.progress?.steps.map((s) => `${s.label} ${s.name ?? ''}`) ?? []),
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      })
    : [];

  const showMyItemsSection = activeStatus !== 'to_approve';
  const filteredMyItems = showMyItemsSection
    ? myItems.filter((item) => {
        if (activeStatus !== 'all' && item.status !== activeStatus) return false;
        if (activeCat !== 'all' && item.categoryKey !== activeCat) return false;
        if (query) {
          const q = query.toLowerCase();
          const haystack = [
            item.caseNumber,
            item.formLabel,
            tr(item.formLabel),
            item.categoryLabel,
            item.summary,
            item.currentNodeLabel ?? '',
            ...item.pendingApproverNames,
            ...(item.progress?.steps.map((s) => `${s.label} ${s.name ?? ''}`) ?? []),
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      })
    : [];

  return (
    <div className="min-h-full">
      {/* Compact 48px Enterprise Workspace Topbar */}
      <header className="workspace-topbar">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-base font-semibold text-td-blue-dark">{t.approvalsPage.title}</h1>
          <span className="hidden text-xs text-td-muted sm:inline">
            {t.approvalsPage.subtitle}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/applications/drafts" className="btn-secondary !min-h-8 !px-3 !py-1 text-xs">
            {tr('我的草稿庫')}
          </Link>
          <Link href="/forms" className="btn-primary !min-h-8 !px-3 !py-1 text-xs">
            <IconPlus className="h-3.5 w-3.5" />
            {tr('新增申請單')}
          </Link>
        </div>
      </header>

      <main className="page-shell space-y-4">
        <StageTestingAnd104Banner
          currentEmployeeCode={employee.employeeCode}
          currentEmployeeName={employee.name}
        />

        {/* Unified Underline Tabs + Search & Category Filter Card */}
        <section className="overflow-hidden rounded-card border border-td-border bg-white shadow-card">
          <div className="flex flex-col border-b border-td-border lg:flex-row lg:items-center lg:justify-between lg:px-4">
            <nav
              aria-label="單據狀態篩選"
              className="no-scrollbar -mb-px flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-td-line px-3 lg:border-b-0 lg:px-0"
            >
              {statusTabs.map((tab) => {
                const count =
                  tab.key === 'all'
                    ? totalCombinedCount
                    : tab.key === 'to_approve'
                      ? toApproveCount
                      : (countByStatus.get(tab.key) ?? 0);
                const isActive = activeStatus === tab.key;
                return (
                  <Link
                    key={tab.key}
                    href={buildFilterHref(basePath, { status: tab.key, cat: activeCat, q: query })}
                    aria-current={isActive ? 'page' : undefined}
                    className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-semibold transition ${
                      isActive
                        ? 'border-td-blue text-td-blue'
                        : 'border-transparent text-td-muted hover:border-td-border-strong hover:text-td-blue-dark'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-xs tabular-nums ${
                        isActive
                          ? 'bg-td-blue-light text-td-blue'
                          : tab.key === 'to_approve' && count > 0
                            ? 'bg-[#FFFBEB] text-[#B45309] ring-1 ring-inset ring-[#FDE68A]'
                            : 'bg-td-line text-td-muted'
                      }`}
                    >
                      {count}
                    </span>
                  </Link>
                );
              })}
            </nav>

            <form method="get" className="flex items-center gap-1.5 px-3 py-2 lg:px-0">
              {activeStatus !== 'all' && <input type="hidden" name="status" value={activeStatus} />}
              {activeCat !== 'all' && <input type="hidden" name="cat" value={activeCat} />}
              <div className="relative min-w-0 flex-1 lg:flex-none">
                <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-td-muted" />
                <input
                  type="text"
                  name="q"
                  defaultValue={query}
                  placeholder={t.approvalsPage.searchPlaceholder}
                  className="h-9 w-full rounded-md border border-td-border-strong bg-white pl-8 pr-2.5 text-base text-td-blue-dark placeholder:text-td-faint focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/20 md:h-8 md:text-xs lg:w-60"
                />
              </div>
              <button type="submit" className="btn-secondary shrink-0 !min-h-9 !px-3 !py-1 text-xs md:!min-h-8">
                {t.common.search}
              </button>
              {(activeStatus !== 'all' || activeCat !== 'all' || query) && (
                <Link
                  href={basePath}
                  className="shrink-0 px-1.5 text-xs font-medium text-td-muted hover:text-td-blue"
                >
                  {t.common.reset}
                </Link>
              )}
            </form>
          </div>

          {/* Clean Rectangular Segmented Category Filter */}
          <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto bg-td-subtle px-3.5 py-2 sm:flex-wrap sm:px-4">
            <span className="mr-1 shrink-0 text-xs font-semibold text-td-muted">
              {t.approvalsPage.groupFilterLabel}
            </span>
            <Link
              href={buildFilterHref(basePath, { status: activeStatus, cat: 'all', q: query })}
              className={`shrink-0 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-semibold transition sm:py-0.5 ${
                activeCat === 'all'
                  ? 'border-td-blue bg-td-blue-light text-td-blue'
                  : 'border-td-border-strong bg-white text-td-blue-dark hover:bg-td-subtle'
              }`}
            >
              {t.approvalsPage.allGroups} ({totalCombinedCount})
            </Link>
            {CATEGORY_KEYS.map((catKey) => {
              const count = countByCat.get(catKey) ?? 0;
              if (count === 0 && activeCat !== catKey) return null;
              const isActive = activeCat === catKey;
              return (
                <Link
                  key={catKey}
                  href={buildFilterHref(basePath, { status: activeStatus, cat: catKey, q: query })}
                  className={`shrink-0 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-semibold transition sm:py-0.5 ${
                    isActive
                      ? 'border-td-blue bg-td-blue-light text-td-blue'
                      : 'border-td-border-strong bg-white text-td-blue-dark hover:bg-td-subtle'
                  }`}
                >
                  {tr(APPLICATION_CATEGORY_LABELS[catKey])} ({count})
                </Link>
              );
            })}
          </div>
        </section>

        <ApprovalMasterDetailHub
          pendingApprovals={filteredApprovals}
          myItems={filteredMyItems}
          showApprovalsSection={showApprovalsSection}
          showMyItemsSection={showMyItemsSection}
          emptyToApproveLinkHref={
            activeStatus === 'to_approve'
              ? buildFilterHref(basePath, { status: 'all', cat: activeCat, q: query })
              : undefined
          }
          totalMyCount={myItems.length}
        />
      </main>
    </div>
  );
}

export default async function MyApplicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; cat?: string; q?: string }>;
}) {
  return <UnifiedApplicationsAndApprovalsView basePath="/applications" searchParams={searchParams} />;
}
