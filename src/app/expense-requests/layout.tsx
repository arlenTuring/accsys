import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function ExpenseRequestsModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/expense-requests');
  return children;
}
