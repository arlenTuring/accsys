import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { AnnouncementFiles } from '@/app/announcements/announcement-files';
import { listAnnouncementAttachments } from '@/lib/announcements/attachments';
import { listFixedAnnouncements } from '@/lib/announcements/fixed';
import { canManageAnnouncements } from '@/lib/announcements/service';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { FixedAnnouncementForm } from './fixed-announcement-form';

export default async function FixedAnnouncementPage({ params }: { params: Promise<{ formKey: string }> }) {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login');
  if (!(await canManageAnnouncements(employee))) redirect('/announcements');

  const { formKey } = await params;
  const fixed = (await listFixedAnnouncements()).find((f) => f.formKey === formKey);
  if (!fixed) notFound();
  const files = fixed.id ? await listAnnouncementAttachments(fixed.id) : [];

  return (
    <main className="page-shell space-y-6">
      <p className="text-sm">
        <Link href="/admin/announcements" className="underline">
          ← 公告管理
        </Link>
        <span className="mx-2 text-td-muted">·</span>
        <Link href={`/f/${formKey}/new`} className="underline">
          查看{fixed.formName}
        </Link>
      </p>
      <section>
        <p className="section-title">固定公告</p>
        <h1 className="page-title">{fixed.title}</h1>
        <p className="mt-1 text-sm text-td-muted">
          {fixed.formName}會引用標題、完整內文與附件，儲存後立即更新，也會列在同仁的公司公告。
        </p>
      </section>
      <div className="card space-y-4 p-4 sm:p-6">
        <FixedAnnouncementForm
          key={fixed.version ?? 0}
          formKey={formKey}
          title={fixed.title}
          body={fixed.body}
          version={fixed.version}
        />
        {fixed.id ? (
          <AnnouncementFiles announcementId={fixed.id} files={files} canManage />
        ) : (
          <p className="text-sm text-td-muted">先儲存一次，就可以上傳附件。</p>
        )}
      </div>
    </main>
  );
}
