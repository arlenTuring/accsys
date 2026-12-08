import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function SealRequestsModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/seal-requests');
  return children;
}
