import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { loadSubmissionTexts } from '@/lib/case-tracking/submission-texts';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';
import {
  canExecuteSealWorkbench,
  listSealWorkbenchTasks,
} from '@/lib/seal-fulfillment/service';
import { WorkbenchListClient } from './workbench-list-client';

export default async function SealWorkbenchPage() {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login');
  // ISS-018／ISS-011: 關閉用印模組時伺服器端先攔截，不查詢用印任務
  await assertFeatureEnabledForPath('/seal-workbench');
  if (!canExecuteSealWorkbench(employee)) {
    redirect('/applications');
  }

  const tasks = await listSealWorkbenchTasks(employee);
  const texts = await loadSubmissionTexts(tasks.filter((t) => t.formType === 'custom').map((t) => t.formId));
  const pendingCount = tasks.filter((t) => t.status === 'pending_stamp').length;
  const stampedCount = tasks.filter((t) => t.status === 'stamped').length;

  return (
    <main className="page-shell space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="section-title">用印管理專區</p>
          <h1 className="page-title">公司用印工作台</h1>
          <p className="page-subtitle">
            核准單據自動匯入並預置印鑑，可微調位置、寄出或重蓋新版次。
          </p>
        </div>
        {employee.permissions.includes('master_data.manage') || employee.role === 'admin' ? (
          <Link href="/admin/company" className="btn-secondary text-xs">
            管理公司印鑑庫與預設負責人
          </Link>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="card p-4">
          <p className="text-xs font-medium text-td-muted">待用印寄出單據</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-td-blue">
            {pendingCount}
          </p>
        </div>
        <div className="card p-4">
          <p className="text-xs font-medium text-td-muted">已完成用印（可重蓋新版次）</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700">
            {stampedCount}
          </p>
        </div>
        <div className="card col-span-2 p-4 sm:col-span-1">
          <p className="text-xs font-medium text-td-muted">總用印案件數</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-td-blue-dark">
            {tasks.length}
          </p>
        </div>
      </div>

      <WorkbenchListClient tasks={tasks} texts={Object.fromEntries(texts)} currentEmployeeId={employee.id} />
    </main>
  );
}
