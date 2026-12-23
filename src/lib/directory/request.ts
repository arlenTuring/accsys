import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { AdminActor } from '@/lib/admin/accounts/service';
import { recordAudit } from '@/lib/audit/record';
import { actorHasAny } from '@/lib/authz/access';
import { getDb } from '@/lib/db';
import { directorySyncRuns } from '@/lib/db/schema';
import { getRequiredEnv } from '@/lib/env';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';

/** Watched by deploy/systemd/accsys-directory-sync.path on the host. */
const REQUEST_FILE = '.directory-sync-request';

export type SyncRequestResult = { ok: true; created: number } | { ok: false; code: string; error: string };

const fail = (code: string, error: string): SyncRequestResult => ({ ok: false, code, error });

/**
 * Asks the host to run the directory sync job now and waits for its result.
 * The web app never holds the Google credentials: it only leaves a request
 * file, and the host starts the same fixed job as the schedule.
 */
export async function requestDirectorySync(actor: AdminActor | null, options: { waitMs?: number; pollMs?: number } = {}): Promise<SyncRequestResult> {
  if (!actor || !(await actorHasAny(actor, ['org.directory', 'accounts.manage']))) return fail('forbidden', '只有系統管理員可以同步員工資料。');
  const limit = await hitRateLimit(`admin-action:${actor.id}`, RATE_LIMITS.adminActionPerEmployee);
  if (!limit.allowed) return fail('rate_limited', '操作過於頻繁，請稍後再試。');

  const db = getDb();
  const [{ since }] = await db.execute<{ since: string }>(sql`select clock_timestamp()::text as since`);
  await recordAudit(db, { actorEmployeeId: actor.id, action: 'directory.sync_requested', entityType: 'directory' });
  const file = path.join(getRequiredEnv('STORAGE_LOCAL_PATH'), REQUEST_FILE);
  await writeFile(file, '', { mode: 0o600 });

  const deadline = Date.now() + (options.waitMs ?? 45_000);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, options.pollMs ?? 1000));
    const [run] = await db
      .select({ status: directorySyncRuns.status, error: directorySyncRuns.error, summary: directorySyncRuns.summary })
      .from(directorySyncRuns)
      .where(and(eq(directorySyncRuns.source, 'directory'), sql`${directorySyncRuns.finishedAt} > ${since}::timestamptz`))
      .orderBy(desc(directorySyncRuns.finishedAt))
      .limit(1);
    if (!run) continue;
    if (run.status === 'succeeded') return { ok: true, created: Number((run.summary as { created?: number } | null)?.created ?? 0) };
    if (run.status === 'blocked') return fail('blocked', '同步被安全檢查阻擋，沒有變更任何資料，請查看下方執行紀錄。');
    return fail('failed', '同步失敗，Google 授權可能已失效，請查看下方執行紀錄。');
  }
  // The host deletes the request when it starts the job; still there means nothing is watching.
  const unclaimed = await rm(file).then(
    () => true,
    () => false
  );
  return unclaimed
    ? fail('unavailable', '伺服器沒有回應同步要求，請聯絡系統管理員檢查同步服務。')
    : fail('running', '同步仍在執行，請稍後重新整理頁面查看結果。');
}
