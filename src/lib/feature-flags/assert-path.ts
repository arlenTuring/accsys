import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { resolveFeatureFlagForPath } from './definitions';
import { getSystemFeatureFlags } from './service';

/**
 * ISS-018: 伺服器端於查詢業務資料前攔截已關閉模組之路徑。
 * 與 Client AppShell 遮罩互補，避免 RSC 仍查庫並序列化敏感資料。
 */
export async function assertFeatureEnabledForPath(pathname?: string): Promise<void> {
  let path = pathname?.split('?')[0] || '';
  if (!path) {
    try {
      const h = await headers();
      const raw =
        h.get('x-pathname') ||
        h.get('x-invoke-path') ||
        h.get('next-url') ||
        '';
      path = raw.split('?')[0] || '';
    } catch {
      path = '';
    }
  }
  if (!path) return;

  const flag = resolveFeatureFlagForPath(path);
  if (!flag) return;

  const flags = await getSystemFeatureFlags();
  if (!flags[flag]) {
    redirect(`/feature-blocked?from=${encodeURIComponent(path)}`);
  }
}
