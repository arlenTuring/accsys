import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function ToolsCadViewerModuleLayout({
  children,
}: {
  children: ReactNode;
}) {
  await assertFeatureEnabledForPath('/tools/3d-viewer');
  return children;
}
