import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function AnnouncementsModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/announcements');
  return children;
}
