import { redirect } from 'next/navigation';
import { listAccessRoles, listRoleForms } from '@/lib/admin/access-roles/queries';
import { hasPermission } from '@/lib/authz/permissions';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getSystemFeatureFlags } from '@/lib/feature-flags/service';
import { AccessRolesManager } from '../access-roles-manager';

export const dynamic = 'force-dynamic';

export default async function AccountsAccessRolesPage() {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login?returnTo=/admin/accounts/roles');
  if (!hasPermission(employee.permissions, 'org.access_roles')) redirect('/admin/accounts');

  const [roles, forms, companyFlags] = await Promise.all([listAccessRoles(), listRoleForms(), getSystemFeatureFlags()]);
  return <AccessRolesManager roles={roles} forms={forms} companyFlags={companyFlags} />;
}
