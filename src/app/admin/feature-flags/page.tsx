import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  getFeatureFlagHistory,
  getSystemLicenseState,
} from '@/lib/feature-flags/service';
import { ensureLocalLicenseStudioRunning } from '@/lib/feature-flags/local-license-server';
import { FeatureFlagsClient } from './feature-flags-client';

export default async function AdminFeatureFlagsPage() {
  await ensureLocalLicenseStudioRunning();
  const employee = await getCurrentEmployee();
  if (!employee) {
    redirect('/login');
  }

  // ISS-017: 系統授權碼僅限系統管理員（含複數角色 admin）；不得以 ADMIN_NAV_PERMISSIONS（含 finance.cases）放行財會
  if (employee.role !== 'admin' && !employee.roles?.includes('admin')) {
    redirect('/applications');
  }

  const [licenseState, initialHistory] = await Promise.all([
    getSystemLicenseState(),
    getFeatureFlagHistory(15),
  ]);

  return (
    <main className="page-shell space-y-6">
      <FeatureFlagsClient
        initialLicense={licenseState.license}
        initialFlags={licenseState.flags}
        initialHistory={initialHistory}
      />
    </main>
  );
}
