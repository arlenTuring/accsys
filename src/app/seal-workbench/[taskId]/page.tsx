import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  canExecuteSealWorkbench,
  getSealWorkbenchTaskDetail,
} from '@/lib/seal-fulfillment/service';
import { SealWorkbenchEditor } from './seal-workbench-editor';

export default async function SealWorkbenchTaskPage({
  params,
}: {
  params: Promise<{ taskId: string }>;
}) {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login');
  if (!canExecuteSealWorkbench(employee)) {
    redirect('/applications');
  }

  const { taskId } = await params;
  const detail = await getSealWorkbenchTaskDetail(employee, taskId);
  if (!detail) notFound();

  return (
    <main className="page-shell space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-td-muted">
            <Link href="/seal-workbench" className="font-medium text-td-blue hover:underline">
              ← 返回公司用印工作台
            </Link>
            <span>/</span>
            <span className="mono-case font-semibold text-td-blue-dark">{detail.caseNumber}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="page-title !text-xl">
              {detail.formTitle} · 用印檢核與寄送
            </h1>
            {detail.status === 'pending_stamp' ? (
              <span className="badge-pending">待檢查 AI 預蓋並寄出（第 1 版）</span>
            ) : (
              <span className="badge-approved">
                已完成 v{detail.latestEditionNumber} 用印（調整後重送將產出 v{detail.latestEditionNumber + 1}）
              </span>
            )}
          </div>
        </div>
        <Link href={detail.formHref} className="btn-secondary text-xs">
          開啟原始簽核單據 →
        </Link>
      </div>

      <SealWorkbenchEditor detail={detail} />
    </main>
  );
}
