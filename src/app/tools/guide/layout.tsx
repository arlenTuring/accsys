import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function ToolsGuideModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/tools/guide');
  return children;
}
