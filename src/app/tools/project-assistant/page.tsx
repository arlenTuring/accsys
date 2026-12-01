import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getSystemFeatureFlags } from '@/lib/feature-flags/service';
import {
  filterYearGroupsForViewer,
  HISTORICAL_YEAR_GROUPS,
} from '@/lib/projects/historical-projects-data';
import { IconLock } from '@/app/components/ui-icons';
import { ProjectAssistantClient } from './project-assistant-client';

export default async function ProjectAssistantPage() {
  const [employee, featureFlags] = await Promise.all([
    getCurrentEmployee(),
    getSystemFeatureFlags(),
  ]);

  if (!employee) {
    redirect('/login?returnTo=/tools/project-assistant');
  }

  if (!featureFlags.project_assistant) {
    return (
      <main className="page-shell flex min-h-[70vh] items-center justify-center">
        <div className="max-w-lg rounded-card border border-td-border bg-white p-8 text-center shadow-card space-y-4">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg border border-amber-200 bg-[#FFFBEB] text-[#B45309]">
            <IconLock className="h-5 w-5" />
          </div>
          <h1 className="text-base font-semibold text-td-blue-dark">
            「專案助手」功能目前為關閉狀態
          </h1>
          <p className="text-sm leading-relaxed text-td-muted">
            此功能預設為關閉。若您需要啟用專案知識庫與即時文件共編功能，請由系統管理員至「系統管理 → 功能授權」開啟。
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            {employee.role === 'admin' && (
              <Link href="/admin/feature-flags" className="btn btn-primary text-xs">
                前往功能授權開啟
              </Link>
            )}
            <Link href="/applications" className="btn btn-secondary text-xs">
              返回我的待辦
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const viewer = {
    name: employee.name,
    email: employee.email,
    role: employee.role,
    departmentCode: employee.departmentCode,
    departmentName: employee.departmentName,
    isGeneralManager: employee.isGeneralManager,
    isChairman: employee.isChairman,
  };

  // Strictly filter out any projects, folders, or files (including filenames)
  // that this account is not authorized to view BEFORE sending data to the client.
  const visibleGroups = filterYearGroupsForViewer(HISTORICAL_YEAR_GROUPS, viewer);

  return (
    <main className="flex h-full w-full flex-col overflow-hidden">
      <ProjectAssistantClient groups={visibleGroups} viewer={viewer} />
    </main>
  );
}
