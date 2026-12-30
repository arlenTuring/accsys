import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ApplicationsBrowser } from '@/app/applications/applications-browser';
import { StageTestingAnd104Banner } from '@/app/applications/stage-testing-and-104-banner';
import { IconPlus } from '@/app/components/ui-icons';
import {
  APPLICATION_CATEGORY_LABELS,
  getMyApplicationsAll,
  getMyPendingApprovalsEnriched,
  type MyApplicationCategoryKey,
} from '@/lib/applications/my-applications';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { loadSubmissionTexts } from '@/lib/case-tracking/submission-texts';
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

  const [pendingApprovals, myItems] = await Promise.all([
    getMyPendingApprovalsEnriched(),
    getMyApplicationsAll(),
  ]);

  // 廠商、預算來源等表單內容，供關鍵字即時過濾
  const texts = await loadSubmissionTexts(
    [...pendingApprovals, ...myItems].filter((d) => d.formType === 'custom').map((d) => d.id)
  );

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

        <ApplicationsBrowser
          basePath={basePath}
          activeStatus={activeStatus}
          activeCat={activeCat}
          categories={CATEGORY_KEYS.map((key) => ({ key, label: APPLICATION_CATEGORY_LABELS[key] }))}
          pendingApprovals={pendingApprovals}
          myItems={myItems}
          texts={Object.fromEntries(texts)}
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
