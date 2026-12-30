import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getMyFeatureFlags } from '@/lib/feature-flags/my-flags';

export default async function HomePage() {
  const [employee, featureFlags] = await Promise.all([
    getCurrentEmployee(),
    getMyFeatureFlags(),
  ]);
  if (!employee) redirect('/login');
  redirect(featureFlags.ai_chat ? '/tools/ai-chat' : '/applications');
}
