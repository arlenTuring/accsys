import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function PurchaseOrdersModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/purchase-orders');
  return children;
}
