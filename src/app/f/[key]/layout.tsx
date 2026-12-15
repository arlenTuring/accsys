import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import {
  assertFeatureEnabledForPath,
  checkFeatureEnabledForFormKey,
} from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function DesignerFormKeyLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ key: string }>;
}) {
  const { key } = await params;
  const path = `/f/${encodeURIComponent(key)}`;
  await assertFeatureEnabledForPath(path);
  const formGate = await checkFeatureEnabledForFormKey(key);
  if (!formGate.ok) {
    redirect(`/feature-blocked?from=${encodeURIComponent(path)}`);
  }
  return children;
}
