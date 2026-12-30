import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import {
  getFeatureDefinition,
  resolveFeatureFlagForFormKey,
  resolveFeatureFlagForPath,
  type FeatureFlagKey,
} from './definitions';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { isFormClosed, isPathClosed } from '@/lib/authz/role-modules';
import { getMyFeatureFlags } from './my-flags';
import { getSystemFeatureFlags } from './service';

export async function checkFeatureFlagEnabled(
  flag: FeatureFlagKey | null
): Promise<{ ok: true } | { ok: false; flag: FeatureFlagKey; error: string }> {
  if (!flag) return { ok: true };
  const flags = await getSystemFeatureFlags();
  if (flags[flag]) return { ok: true };
  const def = getFeatureDefinition(flag);
  return {
    ok: false,
    flag,
    error: `「${def?.title ?? flag}」模組目前已關閉或未納入授權範圍，無法執行此操作`,
  };
}

export async function checkFeatureEnabledForPath(
  pathname: string
): Promise<{ ok: true } | { ok: false; flag: FeatureFlagKey; error: string }> {
  const path = (pathname || '').split('?')[0] || '';
  const flag = resolveFeatureFlagForPath(path);
  const system = await checkFeatureFlagEnabled(flag);
  if (!system.ok || !flag) return system;
  return isPathClosed((await getCurrentEmployee())?.roleClosures ?? [], path) ? closedForRole(flag) : system;
}

const closedForRole = (flag: FeatureFlagKey) => ({
  ok: false as const,
  flag,
  error: '您的權限角色未開放此功能，如需使用請洽系統管理員',
});

/** Starting a new form: the module must be on for the company and open for this person's role. */
export async function checkFormFilable(formKey: string, roleClosures?: string[][]): ReturnType<typeof checkFeatureFlagEnabled> {
  const system = await checkFeatureEnabledForFormKey(formKey);
  if (!system.ok) return system;
  const closures = roleClosures ?? (await getCurrentEmployee())?.roleClosures ?? [];
  if (closures.length === 0) return system;
  const category = await categoryKeyOfForm(formKey);
  return isFormClosed(closures, formKey, category)
    ? closedForRole(resolveFeatureFlagForFormKey(formKey, category) ?? 'procurement_module')
    : system;
}

async function categoryKeyOfForm(formKey: string): Promise<string | undefined> {
  const { eq } = await import('drizzle-orm');
  const { getDb } = await import('@/lib/db');
  const { formCategories, formDefinitions } = await import('@/lib/db/schema');
  const [row] = await getDb()
    .select({ categoryKey: formCategories.key })
    .from(formDefinitions)
    .leftJoin(formCategories, eq(formCategories.id, formDefinitions.categoryId))
    .where(eq(formDefinitions.key, formKey))
    .limit(1);
  return row?.categoryKey ?? undefined;
}

export async function checkFeatureEnabledForFormKey(
  formKey: string,
  categoryKey?: string
): Promise<{ ok: true } | { ok: false; flag: FeatureFlagKey; error: string }> {
  const direct = resolveFeatureFlagForFormKey(formKey, categoryKey);
  if (direct) return checkFeatureFlagEnabled(direct);
  if (!categoryKey && formKey) {
    try {
      const category = await categoryKeyOfForm(formKey);
      if (category) return checkFeatureFlagEnabled(resolveFeatureFlagForFormKey(formKey, category));
    } catch {
      // Ignore DB lookup fallback errors in unit tests without DB
    }
  }
  return { ok: true };
}

/**
 * ISS-104: 由自訂表單 submissionId 反查 formKey 與 categoryKey 並驗證所屬模組授權開關。
 */
export async function checkFeatureEnabledForCustomSubmission(
  submissionId: string
): Promise<{ ok: true } | { ok: false; flag: FeatureFlagKey; error: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(submissionId || '')) return { ok: true };
  try {
    const { eq } = await import('drizzle-orm');
    const { getDb } = await import('@/lib/db');
    const { formCategories, formDefinitions, formSubmissions } = await import('@/lib/db/schema');
    const [row] = await getDb()
      .select({
        formKey: formDefinitions.key,
        categoryKey: formCategories.key,
      })
      .from(formSubmissions)
      .innerJoin(formDefinitions, eq(formDefinitions.id, formSubmissions.definitionId))
      .leftJoin(formCategories, eq(formCategories.id, formDefinitions.categoryId))
      .where(eq(formSubmissions.id, submissionId))
      .limit(1);
    if (!row || typeof row.formKey !== 'string') return { ok: true };
    return checkFeatureEnabledForFormKey(row.formKey, row.categoryKey ?? undefined);
  } catch {
    return { ok: true };
  }
}

/**
 * ISS-104 (複查加固): 統一依 formType + formId 驗證目標單據所屬業務模組授權開關。
 * 涵蓋舊版表單（formType 直接映射）與新版自訂表單（formType === 'custom' 依 formId 反查）。
 */
export async function checkFeatureEnabledForFormTarget(
  formType?: string | null,
  formId?: string | null
): Promise<{ ok: true } | { ok: false; flag: FeatureFlagKey; error: string }> {
  const ft = (formType || '').trim();
  if (!ft) return { ok: true };
  if (ft === 'custom') {
    return formId ? checkFeatureEnabledForCustomSubmission(formId) : { ok: true };
  }
  return checkFeatureEnabledForFormKey(ft);
}

/**
 * ISS-104 / ISS-098 (複查加固): 由附件 attachmentId 反查所屬單據之業務模組授權開關。
 */
export async function checkFeatureEnabledForAttachmentId(
  attachmentId: string
): Promise<{ ok: true } | { ok: false; flag: FeatureFlagKey; error: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(attachmentId || '')) return { ok: true };
  try {
    const { eq } = await import('drizzle-orm');
    const { getDb } = await import('@/lib/db');
    const { attachments } = await import('@/lib/db/schema');
    const [att] = await getDb()
      .select({ formType: attachments.formType, formId: attachments.formId })
      .from(attachments)
      .where(eq(attachments.id, attachmentId))
      .limit(1);
    if (!att) return { ok: true };
    return checkFeatureEnabledForFormTarget(att.formType, att.formId);
  } catch {
    return { ok: true };
  }
}

/**
 * ISS-093 (併 ISS-051): AI 助手與全域懸浮小幫手來源感知旗標檢查。
 * - source === 'floating' -> 檢查 global_floating_assistant
 * - source === 'page'     -> 檢查 ai_chat
 * - 未指定來源之共用端點   -> 兩者皆關閉時攔截
 */
export async function checkAiAssistantFeatureEnabled(
  source?: string | null
): Promise<{ ok: true } | { ok: false; flag: FeatureFlagKey; error: string }> {
  const system = await getSystemFeatureFlags();
  const flags = system.ai_chat || system.global_floating_assistant ? await getMyFeatureFlags() : system;
  if (source === 'floating') {
    if (flags.global_floating_assistant) return { ok: true };
    return {
      ok: false,
      flag: 'global_floating_assistant',
      error: '全域懸浮小幫手目前為關閉狀態，無法執行此操作。',
    };
  }
  if (source === 'page') {
    if (flags.ai_chat) return { ok: true };
    return {
      ok: false,
      flag: 'ai_chat',
      error: 'AI 助手模組目前為關閉狀態，無法執行此操作。',
    };
  }
  if (flags.ai_chat || flags.global_floating_assistant) {
    return { ok: true };
  }
  return {
    ok: false,
    flag: 'ai_chat',
    error: 'AI 助手與懸浮小幫手模組目前已關閉或未納入授權範圍，無法執行此操作。',
  };
}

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
  if (!flags[flag] || isPathClosed((await getCurrentEmployee())?.roleClosures ?? [], path)) {
    redirect(`/feature-blocked?from=${encodeURIComponent(path)}`);
  }
}
