import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function LegacyPdfEditorModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/pdf-editor');
  return children;
}
