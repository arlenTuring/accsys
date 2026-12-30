import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CaseTrackingClientList } from '@/app/case-tracking/case-tracking-client';
import { inputCls } from '@/app/components/form-fields';
import {
  APPLICATION_CATEGORY_LABELS,
  type MyApplicationCategoryKey,
} from '@/lib/applications/my-applications';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  getAllCompanyApprovalDocuments,
  type CompanyApprovalTrackingItem,
} from '@/lib/case-tracking/all-documents';
import { matchesKeyword, matchesSimilar, searchTerms } from '@/lib/case-tracking/keyword';
import { getDepartmentFilterOptions } from '@/lib/case-tracking/queries';
import { loadSubmissionTexts } from '@/lib/case-tracking/submission-texts';

export const dynamic = 'force-dynamic';

const CATEGORY_KEYS: MyApplicationCategoryKey[] = [
  'procurement',
  'expense',
  'seal',
  'budget',
  'asset',
  'other',
];

function buildQuery(params: Record<string, string | undefined>): string {
  const usp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value && value !== 'all') usp.set(key, value);
  }
  const qs = usp.toString();
  return qs ? `/case-tracking?${qs}` : '/case-tracking';
}

export default async function CaseTrackingPage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string;
    cat?: string;
    formLabel?: string;
    department?: string;
    dateFrom?: string;
    dateTo?: string;
    q?: string;
  }>;
}) {
  const raw = await searchParams;
  const params = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])
  ) as Awaited<typeof searchParams>;

  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login?returnTo=/case-tracking');

  // ISS-041: 僅全公司單據查閱權可進入；不得以 ADMIN_NAV_PERMISSIONS（如 org.directory）放行
  const canAccess =
    employee.role === 'admin' ||
    employee.role === 'finance' ||
    employee.permissions.includes('finance.cases') ||
    employee.permissions.includes('forms.read_all');
  if (!canAccess) redirect('/applications');

  const [allDocuments, departmentOptions] = await Promise.all([
    getAllCompanyApprovalDocuments({ preloadDetailsLimit: 60 }),
    getDepartmentFilterOptions(),
  ]);

  const rawTab = params.tab?.trim() || 'all';
  const activeTab =
    rawTab === 'in_progress' || rawTab === 'pending_approval'
      ? 'pending_approval'
      : rawTab === 'completed' || rawTab === 'approved'
        ? 'approved'
        : rawTab === 'returned'
          ? 'returned'
          : rawTab === 'withdrawn'
            ? 'withdrawn'
            : 'all';

  const activeCat =
    params.cat && CATEGORY_KEYS.includes(params.cat as MyApplicationCategoryKey)
      ? (params.cat as MyApplicationCategoryKey)
      : 'all';

  const activeDepartment = params.department?.trim() || '';
  const activeFormLabel = params.formLabel?.trim() || '';
  const dateFrom = params.dateFrom?.trim() || '';
  const dateTo = params.dateTo?.trim() || '';
  const keyword = params.q?.trim() || '';
  // ISS-043: 日期顛倒明確提示，勿靜默顯示 0 筆
  const dateRangeError =
    dateFrom && dateTo && dateFrom > dateTo ? '起始日期不可晚於結束日期，請調整篩選條件。' : null;

  const formLabelSet = new Set<string>();
  for (const doc of allDocuments) {
    formLabelSet.add(doc.formLabel);
  }
  const formLabelOptions = Array.from(formLabelSet).sort((a, b) =>
    a.localeCompare(b, 'zh-Hant')
  );

  const inScope = allDocuments.filter((doc) => {
    if (dateRangeError) return false;
    if (activeDepartment && doc.departmentCode !== activeDepartment) return false;
    if (activeFormLabel && doc.formLabel !== activeFormLabel) return false;
    if (dateFrom && doc.dateIso < dateFrom) return false;
    if (dateTo && doc.dateIso > dateTo) return false;
    return true;
  });

  let baseFiltered = inScope;
  let onlySimilar = false;
  if (keyword) {
    const terms = searchTerms(keyword);
    const texts = await loadSubmissionTexts(inScope.filter((d) => d.formType === 'custom').map((d) => d.id));
    const fieldsOf = new Map(
      inScope.map((doc) => [
        doc,
        [
          doc.caseNumber,
          doc.procurementCaseNumber ?? '',
          doc.formLabel,
          doc.categoryLabel,
          doc.applicantName,
          doc.departmentName,
          doc.departmentCode,
          doc.summary,
          doc.currentNodeLabel ?? '',
          ...doc.pendingApproverNames,
          ...(doc.progress?.steps.flatMap((s) => [s.label, s.name ?? '']) ?? []),
          ...(texts.get(doc.id) ?? doc.detail?.fields.map((f) => f.value) ?? []),
        ],
      ])
    );
    baseFiltered = inScope.filter((doc) => matchesKeyword(fieldsOf.get(doc)!, terms));
    if (baseFiltered.length === 0) {
      baseFiltered = inScope.filter((doc) => matchesSimilar(fieldsOf.get(doc)!, terms));
      onlySimilar = baseFiltered.length > 0;
    }
  }

  const catFilteredForStatus = baseFiltered.filter(
    (doc) => activeCat === 'all' || doc.categoryKey === activeCat
  );
  const totalCount = catFilteredForStatus.length;
  const pendingCount = catFilteredForStatus.filter(
    (d) => d.status === 'pending_approval'
  ).length;
  const returnedCount = catFilteredForStatus.filter((d) => d.status === 'returned').length;
  const approvedCount = catFilteredForStatus.filter((d) => d.status === 'approved').length;
  const withdrawnCount = catFilteredForStatus.filter(
    (d) => d.status === 'withdrawn'
  ).length;

  const tabFilteredForCat = baseFiltered.filter(
    (doc) => activeTab === 'all' || doc.status === activeTab
  );
  const countByCat = new Map<MyApplicationCategoryKey, number>();
  for (const doc of tabFilteredForCat) {
    countByCat.set(doc.categoryKey, (countByCat.get(doc.categoryKey) ?? 0) + 1);
  }

  const allVisibleItems = baseFiltered.filter((doc) => {
    if (activeTab !== 'all' && doc.status !== activeTab) return false;
    if (activeCat !== 'all' && doc.categoryKey !== activeCat) return false;
    return true;
  });
  // ISS-043: 伺服器端筆數上限，避免一次渲染全公司單據
  const PAGE_SIZE = 100;
  const visibleItems = allVisibleItems.slice(0, PAGE_SIZE);
  const truncated = allVisibleItems.length > PAGE_SIZE;

  const groupedByCategory = CATEGORY_KEYS.map((catKey) => ({
    categoryKey: catKey,
    categoryLabel: APPLICATION_CATEGORY_LABELS[catKey],
    items: visibleItems.filter((i) => i.categoryKey === catKey),
  })).filter((g) => g.items.length > 0);

  const filterParams = {
    cat: activeCat !== 'all' ? activeCat : undefined,
    department: activeDepartment || undefined,
    formLabel: activeFormLabel || undefined,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
    q: keyword || undefined,
  };

  const statusTabs = [
    { key: 'all', title: '全部單據', count: totalCount },
    { key: 'pending_approval', title: '簽核中', count: pendingCount },
    { key: 'returned', title: '已退回', count: returnedCount },
    { key: 'approved', title: '已核准', count: approvedCount },
    { key: 'withdrawn', title: '已作廢', count: withdrawnCount },
  ] as const;

  return (
    <div className="min-h-full">
      <header className="workspace-topbar">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-base font-semibold text-td-blue-dark">全公司簽核單據追蹤</h1>
          <span className="hidden text-xs text-td-muted sm:inline">
            全公司單據唯讀查閱
          </span>
        </div>
      </header>

      <main className="page-shell space-y-4">
        <section className="overflow-hidden rounded-card border border-td-border bg-white shadow-card">
          {/* Underline Status Tabs */}
          <div className="border-b border-td-border px-3 sm:px-4">
            <nav
              aria-label="單據狀態篩選"
              className="no-scrollbar -mb-px flex flex-nowrap items-center gap-1 overflow-x-auto"
            >
              {statusTabs.map((tItem) => {
                const isActive = activeTab === tItem.key;
                return (
                  <Link
                    key={tItem.key}
                    href={buildQuery({ ...filterParams, tab: tItem.key })}
                    aria-current={isActive ? 'page' : undefined}
                    className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-semibold transition ${
                      isActive
                        ? 'border-td-blue text-td-blue'
                        : 'border-transparent text-td-muted hover:border-td-border-strong hover:text-td-blue-dark'
                    }`}
                  >
                    <span>{tItem.title}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-xs tabular-nums ${
                        isActive ? 'bg-td-blue-light text-td-blue' : 'bg-td-line text-td-muted'
                      }`}
                    >
                      {tItem.count}
                    </span>
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Segmented Category Filter */}
          <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-td-line bg-td-subtle px-3.5 py-2 sm:flex-wrap sm:px-4">
            <span className="mr-1 shrink-0 text-xs font-semibold text-td-muted">單據大類</span>
            <Link
              href={buildQuery({ ...filterParams, tab: activeTab, cat: 'all' })}
              className={`shrink-0 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-semibold transition sm:py-0.5 ${
                activeCat === 'all'
                  ? 'border-td-blue bg-td-blue-light text-td-blue'
                  : 'border-td-border-strong bg-white text-td-blue-dark hover:bg-td-subtle'
              }`}
            >
              全部分類 ({tabFilteredForCat.length})
            </Link>
            {CATEGORY_KEYS.map((ck) => {
              const c = countByCat.get(ck) ?? 0;
              const isActive = activeCat === ck;
              return (
                <Link
                  key={ck}
                  href={buildQuery({ ...filterParams, tab: activeTab, cat: ck })}
                  className={`shrink-0 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-semibold transition sm:py-0.5 ${
                    isActive
                      ? 'border-td-blue bg-td-blue-light text-td-blue'
                      : 'border-td-border-strong bg-white text-td-blue-dark hover:bg-td-subtle'
                  }`}
                >
                  {APPLICATION_CATEGORY_LABELS[ck]} ({c})
                </Link>
              );
            })}
          </div>

          {/* Multi-criteria Filter Form (2-col compact grid on mobile, 4-col on desktop) */}
          <form method="get" action="/case-tracking" className="grid grid-cols-2 gap-2.5 p-3.5 text-xs sm:gap-3 sm:p-4 lg:grid-cols-4">
            {activeTab !== 'all' && <input type="hidden" name="tab" value={activeTab} />}
            {activeCat !== 'all' && <input type="hidden" name="cat" value={activeCat} />}

            <label className="flex flex-col gap-1">
              <span className="font-semibold text-td-muted">部門</span>
              <select name="department" defaultValue={activeDepartment} className={`${inputCls} md:!text-xs`}>
                <option value="">全部部門</option>
                {departmentOptions.map((d) => (
                  <option key={d.code} value={d.code}>
                    {d.name} ({d.code})
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold text-td-muted">表單種類</span>
              <select name="formLabel" defaultValue={activeFormLabel} className={`${inputCls} md:!text-xs`}>
                <option value="">全部表單種類</option>
                {formLabelOptions.map((fl) => (
                  <option key={fl} value={fl}>
                    {fl}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold text-td-muted">申請日期（起）</span>
              <input type="date" name="dateFrom" defaultValue={dateFrom} className={`${inputCls} md:!text-xs`} />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold text-td-muted">申請日期（迄）</span>
              <input type="date" name="dateTo" defaultValue={dateTo} className={`${inputCls} md:!text-xs`} />
            </label>

            <label className="col-span-2 flex flex-col gap-1 lg:col-span-4">
              <span className="font-semibold text-td-muted">關鍵字檢索</span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  name="q"
                  defaultValue={keyword}
                  placeholder="單號、人名、廠商、預算來源、事由…（空格可分開多個條件）"
                  className={`${inputCls} min-w-0 flex-1 md:!text-xs`}
                />
                <button type="submit" className="btn-primary !px-3.5 text-xs shrink-0">
                  套用篩選
                </button>
                {(activeDepartment || activeFormLabel || dateFrom || dateTo || keyword || activeCat !== 'all') && (
                  <Link href={buildQuery({ tab: activeTab })} className="btn-secondary !px-3 text-xs shrink-0">
                    重設
                  </Link>
                )}
              </div>
            </label>
          </form>
        </section>

        {dateRangeError ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            {dateRangeError}
          </div>
        ) : null}
        {onlySimilar ? (
          <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            找不到完全符合「{keyword}」的單據，以下是相近的結果。
          </p>
        ) : null}
        {truncated && !dateRangeError ? (
          <p className="text-xs text-td-muted">
            共 {allVisibleItems.length} 筆，僅顯示前 {PAGE_SIZE} 筆。
          </p>
        ) : null}
        {visibleItems.length === 0 ? (
          <div className="card py-10 text-center text-sm text-td-muted">
            目前沒有符合篩選條件的簽核單據
          </div>
        ) : (
          <CaseTrackingClientList
            items={visibleItems as CompanyApprovalTrackingItem[]}
            groupedByCategory={groupedByCategory}
          />
        )}
      </main>
    </div>
  );
}
