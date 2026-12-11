import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getEmailSystemConfig, toPublicEmailConfig } from '@/lib/email/config';
import { EMAIL_CATEGORIES } from '@/lib/email/templates';
import { WORK_SCENARIOS } from '@/lib/email/work-scenarios';
import { EmailSettingsClient } from './email-settings-client';

export default async function AdminEmailSettingsPage() {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login?returnTo=/admin/email-settings');
  // ISS-017: 信箱金鑰／模板僅限系統管理員；不得以 ADMIN_NAV_PERMISSIONS 放行財會
  if (employee.role !== 'admin') {
    redirect('/applications');
  }

  const rawConfig = await getEmailSystemConfig();
  const publicConfig = toPublicEmailConfig(rawConfig);

  return (
    <main className="page-shell space-y-6">
      <section className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="section-title">系統管理</p>
          <h1 className="page-title">信箱與通知模板設定</h1>
          <p className="page-subtitle">
            Google Service Account 委派發信設定（<code>gmail.send</code>）。
          </p>
        </div>
      </section>

      <EmailSettingsClient
        initialConfig={publicConfig}
        categories={EMAIL_CATEGORIES}
        viewerEmail={employee.email}
        scenarios={WORK_SCENARIOS}
      />
    </main>
  );
}
