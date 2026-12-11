import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { hasPermission } from '@/lib/authz/permissions';

export default async function MasterDataPage() {
  const employee = await getCurrentEmployee();

  if (!employee) {
    redirect('/login');
  }

  // ISS-029: 須具 master_data.manage 或財會預算／管理員權限，才轉往預算平台主檔頁
  const canAccess =
    employee.role === 'admin' ||
    hasPermission(employee.permissions, 'master_data.manage') ||
    hasPermission(employee.permissions, 'finance.budget');
  if (!canAccess) {
    redirect('/applications');
  }

  // 主檔資料已整合至「財會管理 → 預算管理平台 → 主檔管理」
  redirect('/budget-codes?tab=projects');
}
