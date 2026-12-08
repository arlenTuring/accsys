import type { ReactNode } from 'react';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';

export const dynamic = 'force-dynamic';

export default async function AiChatModuleLayout({ children }: { children: ReactNode }) {
  await assertFeatureEnabledForPath('/tools/ai-chat');
  return children;
}
