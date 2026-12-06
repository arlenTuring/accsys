import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { canManageSurveys } from '@/lib/surveys/service';
import { CreateSurveyForm } from './create-survey-form';

export const dynamic = 'force-dynamic';

/**
 * ISS-050: GET 僅渲染建立表單，不寫入 DB；實際建立改由 Client 觸發 Server Action（POST）。
 */
export default async function AdminSurveyNewPage() {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login');
  if (!(await canManageSurveys(employee))) redirect('/surveys');

  return (
    <main className="page-shell space-y-4">
      <div>
        <p className="section-title">公司資訊</p>
        <h1 className="page-title">新增內部問卷</h1>
        <p className="page-subtitle">確認後才會建立草稿，避免預抓網址產生孤兒問卷。</p>
      </div>
      <CreateSurveyForm />
    </main>
  );
}
