import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function AdminAnnouncementsModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/admin/announcements');
  return children;
}
