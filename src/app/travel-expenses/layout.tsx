import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function TravelExpensesModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/travel-expenses');
  return children;
}
