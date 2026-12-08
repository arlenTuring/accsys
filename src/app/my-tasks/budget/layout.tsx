import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function MyTasksBudgetModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/my-tasks/budget');
  return children;
}
