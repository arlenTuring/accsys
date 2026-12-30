import { getCurrentEmployee, type CurrentEmployee } from '@/lib/auth/current-employee';
import { applyClosures } from '@/lib/authz/role-modules';
import type { FeatureFlagMap } from './definitions';
import { getSystemFeatureFlags } from './service';

/**
 * Company-wide switches narrowed by the current person's 權限角色. For menus and
 * module entry points only: approval queues and existing records use the
 * company-wide switches, so closing a module for a role never blocks a flow.
 */
export async function getMyFeatureFlags(employee?: Pick<CurrentEmployee, 'roleClosures'>): Promise<FeatureFlagMap> {
  const [flags, me] = await Promise.all([getSystemFeatureFlags(), employee ?? getCurrentEmployee()]);
  return applyClosures(flags, me?.roleClosures ?? []);
}
