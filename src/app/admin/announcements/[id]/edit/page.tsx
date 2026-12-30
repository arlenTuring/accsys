import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { AnnouncementFiles } from '@/app/announcements/announcement-files';
import { AnnouncementManageActions } from '@/app/announcements/[id]/manage-actions';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { listAnnouncementAttachments } from '@/lib/announcements/attachments';
import { formatAnnouncementDetailSubtitle } from '@/lib/announcements/labels';
import {
  activateDueScheduled,
  canManageAnnouncements,
  getAnnouncementForViewer,
} from '@/lib/announcements/service';

export default async function AdminAnnouncementEditPage({ params }: { params: Promise<{ id: string }> }) {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login');
  if (!(await canManageAnnouncements(employee))) redirect('/announcements');

  await activateDueScheduled();
  const { id } = await params;
  const row = await getAnnouncementForViewer({
    id,
    employeeId: employee.id,
    departmentId: employee.departmentId,
    manage: true,
  });
  if (!row) notFound();
  if (row.formKey) redirect(`/admin/announcements/fixed/${row.formKey}`);

  const files = await listAnnouncementAttachments(id);

  return (
    <main className="page-shell space-y-6">
      <p className="text-sm">
        <Link href="/admin/announcements" className="underline">
          ← 公告管理
        </Link>
        {row.status === 'published' || row.status === 'expired' ? (
          <>
            <span className="mx-2 text-td-muted">·</span>
            <Link href={`/announcements/${id}`} className="underline">
              預覽閱覽頁
            </Link>
          </>
        ) : null}
      </p>
      <article className="card space-y-4 p-4 sm:p-6">
        <header className="space-y-1">
          <p className="section-title">編輯公告</p>
          <p className="text-xs text-td-muted">
            {formatAnnouncementDetailSubtitle(row)}
          </p>
          <h1 className="page-title text-xl sm:text-2xl">{row.title}</h1>
        </header>
        <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">{row.body}</div>
        <AnnouncementFiles announcementId={id} files={files} canManage />
        <AnnouncementManageActions id={id} version={row.version} status={row.status} />
      </article>
    </main>
  );
}
