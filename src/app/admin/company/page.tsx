import { asc, eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { DEFAULT_COMPANY_CODE, getCompanyProfileByCode } from '@/lib/company/service';
import { getDb } from '@/lib/db';
import { departments, employees } from '@/lib/db/schema';
import { listCompanySeals } from '@/lib/signatures/service';
import { CompanyForm } from './company-form';
import { CompanySealsManager } from './company-seals-manager';

export default async function CompanyAdminPage() {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login');
  if (!employee.permissions.includes('master_data.manage') && employee.role !== 'admin') {
    redirect('/dashboard');
  }

  const db = getDb();
  const [profile, seals, activeEmployees] = await Promise.all([
    getCompanyProfileByCode(DEFAULT_COMPANY_CODE),
    listCompanySeals(DEFAULT_COMPANY_CODE).catch(() => []),
    db
      .select({
        id: employees.id,
        employeeCode: employees.employeeCode,
        name: employees.name,
        departmentName: departments.name,
        title: employees.title,
      })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(eq(employees.accessEnabled, true))
      .orderBy(asc(employees.employeeCode)),
  ]);

  return (
    <main className="page-shell space-y-6">
      <section>
        <p className="section-title">系統管理</p>
        <h1 className="page-title">公司資訊與印鑑庫</h1>
        <p className="page-subtitle">
          設定公司基本主檔、指定審核通過後的「公司用印負責人」，以及維護公司大章、負責人小章、合約章、發票章與騎縫章。
        </p>
      </section>
      <CompanyForm
        employees={activeEmployees}
        initial={
          profile
            ? {
                legalName: profile.legalName,
                taxId: profile.taxId,
                address: profile.address ?? '',
                nameAliases: profile.nameAliases.join('\n'),
                sealOfficerEmployeeId: profile.sealOfficerEmployeeId ?? '',
                active: profile.active,
                version: profile.version,
              }
            : null
        }
      />
      <CompanySealsManager initialSeals={seals} />
    </main>
  );
}
