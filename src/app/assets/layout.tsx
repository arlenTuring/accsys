import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function AssetsModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/assets');
  return children;
}
