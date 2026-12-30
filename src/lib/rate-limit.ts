import { sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';

export type RateLimitRule = { limit: number; windowSeconds: number };

export const RATE_LIMITS = {
  /** The whole company signs in from one public IP: these must hold everyone at once. */
  loginStartPerIp: { limit: 200, windowSeconds: 600 },
  loginCallbackPerIp: { limit: 200, windowSeconds: 600 },
  qaLoginPerIp: { limit: 15, windowSeconds: 600 },
  /** SEC-07: Per-persona/account lockout (5 attempts per 15 min) regardless of IP rotation or missing proxy headers. */
  qaLoginPerAccount: { limit: 5, windowSeconds: 900 },
  /** SEC-07: Separate ceiling when client IP header is absent so 15 requests cannot DoS all users while per-account lockout still enforces 5 tries. */
  qaLoginUnknownIpFallback: { limit: 60, windowSeconds: 600 },
  adminActionPerEmployee: { limit: 60, windowSeconds: 600 },
  orgAdminActionPerEmployee: { limit: 300, windowSeconds: 600 },
  formBuilderActionPerEmployee: { limit: 300, windowSeconds: 600 },
  teachingAiPerEmployee: { limit: 20, windowSeconds: 60 },
  /** SEC-12: Live bidirectional voice input streaming chunks per employee (real-time PCM chunks). */
  liveVoiceInputPerEmployee: { limit: 1200, windowSeconds: 60 },
  /** SEC-15: Speech-to-text transcription requests per employee. */
  transcribePerEmployee: { limit: 30, windowSeconds: 60 },
  /** SEC-15: Text-to-speech & translation requests per employee. */
  ttsPerEmployee: { limit: 40, windowSeconds: 60 },
  /** SEC-15: Staged upload session creation per employee. */
  uploadSessionPerEmployee: { limit: 40, windowSeconds: 600 },
  /** Previews of files picked in a form; each one may start a LibreOffice conversion. */
  attachmentPreviewPerEmployee: { limit: 40, windowSeconds: 600 },
  /** R-09 / SEC-15: Asset inventory evidence photo uploads per employee (40 per 10 min). */
  inventoryPhotoUploadPerEmployee: { limit: 40, windowSeconds: 600 },
  /** Web Push test notification dispatch per employee (10 per 5 min). */
  pushTestPerEmployee: { limit: 10, windowSeconds: 300 },
} satisfies Record<string, RateLimitRule>;

/**
 * Counts one hit for `key` in the current fixed window (stored in PostgreSQL so
 * every app process shares it) and reports whether the limit is exceeded.
 * Windows expire on their own; nothing is locked permanently.
 */
export async function hitRateLimit(key: string, rule: RateLimitRule): Promise<{ allowed: boolean; hits: number }> {
  const db = getDb();
  const rows = await db.execute<{ hits: number }>(sql`
    insert into rate_limit_buckets (bucket_key, window_start, hits)
    values (${key}, date_bin(make_interval(secs => ${rule.windowSeconds}), now(), timestamptz 'epoch'), 1)
    on conflict (bucket_key, window_start) do update set hits = rate_limit_buckets.hits + 1
    returning hits`);
  const hits = Number(rows[0]?.hits ?? 0);
  if (Math.random() < 0.01) {
    await db.execute(sql`delete from rate_limit_buckets where window_start < now() - interval '1 day'`);
  }
  return { allowed: hits <= rule.limit, hits };
}

/**
 * Checks the current hit count in the active fixed window without incrementing it.
 * Used for per-account brute-force lockout checks so successful password logins
 * do not consume the failed-attempt lockout quota.
 */
export async function peekRateLimit(key: string, rule: RateLimitRule): Promise<{ allowed: boolean; hits: number }> {
  const db = getDb();
  const rows = await db.execute<{ hits: number }>(sql`
    select hits
      from rate_limit_buckets
     where bucket_key = ${key}
       and window_start = date_bin(make_interval(secs => ${rule.windowSeconds}), now(), timestamptz 'epoch')
     limit 1`);
  const hits = Number(rows[0]?.hits ?? 0);
  return { allowed: hits < rule.limit, hits };
}
