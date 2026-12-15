import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { eq, isNull, and, or } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { employeeIdentities, employeeOauthTokens, employees } from '@/lib/db/schema';
import { googleApiFetch } from '@/lib/net/google-api-network';
import { decryptCredential, encryptCredential } from '@/lib/security/credential-crypto';

const LEGACY_TOKEN_STORE_PATH = join(process.cwd(), '.drive-oauth-tokens.json');
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

export type DecryptedOAuthTokenRecord = {
  email: string;
  employeeId?: string | null;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  updatedAt: string;
};

type EncryptedMemoryEntry = {
  email: string;
  employeeId?: string | null;
  encryptedAccessToken?: string | null;
  encryptedRefreshToken?: string | null;
  expiresAt?: number;
  updatedAt: string;
};

// In-process encrypted cache (stores ONLY AES-256-GCM ciphertexts, never plaintext tokens)
const encryptedMemoryCache = new Map<string, EncryptedMemoryEntry>();
let latestSavedEmail: string | undefined;
let tableEnsured = false;
let legacyMigrated = false;

async function ensureOauthTokenTable(): Promise<void> {
  if (tableEnsured) return;
  try {
    const { sql } = await import('drizzle-orm');
    const [existing] = await getDb().execute<{ reg: string | null }>(
      sql`select to_regclass('public.employee_oauth_tokens')::text as reg`
    );
    if (!existing?.reg) {
      await getDb().execute(sql`
        CREATE TABLE IF NOT EXISTS employee_oauth_tokens (
          email text PRIMARY KEY,
          employee_id uuid REFERENCES employees(id) ON DELETE CASCADE,
          encrypted_access_token text,
          encrypted_refresh_token text,
          expires_at timestamptz,
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
    }
  } catch {
    // Expected in hardened prod where accsys_app has no DDL privileges (created by migration 0055)
  } finally {
    tableEnsured = true;
  }
}

function decryptEntry(entry: EncryptedMemoryEntry): DecryptedOAuthTokenRecord {
  const accessToken = entry.encryptedAccessToken
    ? (decryptCredential(entry.encryptedAccessToken, {
        purpose: 'oauth-token',
        aad: entry.email,
      }) ?? undefined)
    : undefined;
  const refreshToken = entry.encryptedRefreshToken
    ? (decryptCredential(entry.encryptedRefreshToken, {
        purpose: 'oauth-token',
        aad: entry.email,
      }) ?? undefined)
    : undefined;

  return {
    email: entry.email,
    employeeId: entry.employeeId,
    accessToken,
    refreshToken,
    expiresAt: entry.expiresAt,
    updatedAt: entry.updatedAt,
  };
}

/**
 * Reads any legacy `.drive-oauth-tokens.json` once:
 * - In real runtime (`NODE_ENV !== 'test'`), encrypts into DB + memory and immediately unlinks the plaintext file.
 * - In `NODE_ENV === 'test'`, supports mocked `node:fs` fixtures read-only without deleting or writing files.
 */
async function maybeImportLegacyPlaintextStore(): Promise<Record<string, DecryptedOAuthTokenRecord>> {
  const isTest = process.env.NODE_ENV === 'test';
  if (!isTest && legacyMigrated) return {};
  try {
    if (!existsSync(LEGACY_TOKEN_STORE_PATH)) {
      legacyMigrated = true;
      return {};
    }
    const raw = readFileSync(LEGACY_TOKEN_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as {
      byEmail?: Record<
        string,
        {
          email?: string;
          accessToken?: string;
          refreshToken?: string;
          expiresAt?: number;
          updatedAt?: string;
        }
      >;
    };
    const byEmail = parsed?.byEmail && typeof parsed.byEmail === 'object' ? parsed.byEmail : {};
    const imported: Record<string, DecryptedOAuthTokenRecord> = {};

    for (const [rawKey, rec] of Object.entries(byEmail)) {
      const emailKey = (rec?.email || rawKey || '').trim().toLowerCase();
      if (!emailKey) continue;
      imported[emailKey] = {
        email: emailKey,
        accessToken: rec?.accessToken,
        refreshToken: rec?.refreshToken,
        expiresAt: rec?.expiresAt,
        updatedAt: rec?.updatedAt || new Date().toISOString(),
      };
      if (!isTest) {
        await saveEncryptedUserDriveOAuthTokens({
          email: emailKey,
          accessToken: rec?.accessToken,
          refreshToken: rec?.refreshToken,
          expiresAtMs: rec?.expiresAt,
        });
      }
    }

    if (!isTest) {
      legacyMigrated = true;
      try {
        unlinkSync(LEGACY_TOKEN_STORE_PATH);
      } catch {
        // ignore if already removed or read-only fs
      }
    }
    return imported;
  } catch {
    if (!isTest) legacyMigrated = true;
    return {};
  }
}

/**
 * SEC-02: Encrypts user Google OAuth access & refresh tokens with AES-256-GCM (`aad = email`)
 * and stores them in PostgreSQL (`employee_oauth_tokens`). Never writes plaintext tokens to disk.
 */
export async function saveEncryptedUserDriveOAuthTokens(input: {
  email: string;
  employeeId?: string | null;
  accessToken?: string;
  refreshToken?: string;
  expiresInSeconds?: number;
  expiresAtMs?: number;
}): Promise<void> {
  const emailKey = input.email.trim().toLowerCase();
  if (!emailKey) return;

  const existingDecrypted = await getEncryptedUserDriveOAuthToken(emailKey, { skipLegacyImport: true });
  const nextAccess = input.accessToken || existingDecrypted?.accessToken;
  const nextRefresh = input.refreshToken || existingDecrypted?.refreshToken;
  const nextExpiresAtMs =
    typeof input.expiresAtMs === 'number'
      ? input.expiresAtMs
      : typeof input.expiresInSeconds === 'number'
        ? Date.now() + input.expiresInSeconds * 1000 - 30_000
        : existingDecrypted?.expiresAt;

  let encryptedAccessToken: string | null = null;
  let encryptedRefreshToken: string | null = null;
  try {
    encryptedAccessToken = nextAccess
      ? encryptCredential(nextAccess, { purpose: 'oauth-token', aad: emailKey })
      : null;
    encryptedRefreshToken = nextRefresh
      ? encryptCredential(nextRefresh, { purpose: 'oauth-token', aad: emailKey })
      : null;
  } catch (err) {
    console.error('[oauth-token-store] credential encryption failed:', err instanceof Error ? err.message : err);
    return;
  }

  const nowIso = new Date().toISOString();
  encryptedMemoryCache.set(emailKey, {
    email: emailKey,
    employeeId: input.employeeId ?? existingDecrypted?.employeeId ?? null,
    encryptedAccessToken,
    encryptedRefreshToken,
    expiresAt: nextExpiresAtMs,
    updatedAt: nowIso,
  });
  latestSavedEmail = emailKey;

  if (!process.env.DATABASE_URL?.trim()) return;

  try {
    await ensureOauthTokenTable();
    const db = getDb();
    let resolvedEmployeeId = input.employeeId ?? existingDecrypted?.employeeId ?? null;
    if (!resolvedEmployeeId) {
      const [emp] = await db
        .select({ id: employees.id })
        .from(employees)
        .where(eq(employees.googleEmail, emailKey))
        .limit(1);
      resolvedEmployeeId = emp?.id ?? null;
    }

    await db
      .insert(employeeOauthTokens)
      .values({
        email: emailKey,
        employeeId: resolvedEmployeeId,
        encryptedAccessToken,
        encryptedRefreshToken,
        expiresAt: nextExpiresAtMs ? new Date(nextExpiresAtMs) : null,
        updatedAt: new Date(nowIso),
      })
      .onConflictDoUpdate({
        target: employeeOauthTokens.email,
        set: {
          employeeId: resolvedEmployeeId,
          encryptedAccessToken,
          encryptedRefreshToken,
          expiresAt: nextExpiresAtMs ? new Date(nextExpiresAtMs) : null,
          updatedAt: new Date(nowIso),
        },
      });
  } catch {
    // Non-fatal when running in DB-less unit test environments
  }
}

export async function getEncryptedUserDriveOAuthToken(
  email?: string,
  options?: { skipLegacyImport?: boolean }
): Promise<DecryptedOAuthTokenRecord | null> {
  if (!options?.skipLegacyImport) {
    const legacy = await maybeImportLegacyPlaintextStore();
    const target = email?.trim().toLowerCase();
    if (process.env.NODE_ENV === 'test' && target && legacy[target]) {
      return legacy[target];
    }
  }

  const emailKey = email?.trim().toLowerCase();
  if (!emailKey) return null;

  if (process.env.DATABASE_URL?.trim()) {
    try {
      await ensureOauthTokenTable();
      const [row] = await getDb()
        .select()
        .from(employeeOauthTokens)
        .where(eq(employeeOauthTokens.email, emailKey))
        .limit(1);
      if (row) {
        const entry: EncryptedMemoryEntry = {
          email: row.email,
          employeeId: row.employeeId,
          encryptedAccessToken: row.encryptedAccessToken,
          encryptedRefreshToken: row.encryptedRefreshToken,
          expiresAt: row.expiresAt ? row.expiresAt.getTime() : undefined,
          updatedAt: row.updatedAt.toISOString(),
        };
        encryptedMemoryCache.set(emailKey, entry);
        return decryptEntry(entry);
      }
    } catch {
      // Fallback to in-process encrypted cache
    }
  }

  const cached = encryptedMemoryCache.get(emailKey);
  return cached ? decryptEntry(cached) : null;
}

export function getLatestSavedOAuthEmail(): string | undefined {
  return latestSavedEmail;
}

export function clearOAuthTokenMemoryCacheForTests(): void {
  encryptedMemoryCache.clear();
  latestSavedEmail = undefined;
}

async function revokeTokenAtGoogle(token: string): Promise<boolean> {
  try {
    const res = await googleApiFetch(GOOGLE_REVOKE_ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(6_000),
      cache: 'no-store',
    });
    return res.ok || res.status === 400; // 400 invalid_token means already revoked/expired
  } catch {
    return false;
  }
}

/**
 * SEC-02: When an employee is disabled or their Google identity binding is revoked,
 * deletes all stored OAuth tokens for that employee/email and revokes them with Google.
 */
export async function revokeAndDeleteEmployeeDriveOAuthTokens(input: {
  employeeId?: string;
  email?: string | null;
}): Promise<{ deletedCount: number; googleRevokedCount: number }> {
  const candidateEmails = new Set<string>();
  if (input.email?.trim()) {
    candidateEmails.add(input.email.trim().toLowerCase());
  }

  const tokensToRevoke = new Set<string>();
  let deletedCount = 0;

  if (process.env.DATABASE_URL?.trim()) {
    try {
      await ensureOauthTokenTable();
      const db = getDb();

      if (input.employeeId) {
        const [emp] = await db
          .select({ googleEmail: employees.googleEmail })
          .from(employees)
          .where(eq(employees.id, input.employeeId))
          .limit(1);
        if (emp?.googleEmail) candidateEmails.add(emp.googleEmail.trim().toLowerCase());

        const identities = await db
          .select({ email: employeeIdentities.email })
          .from(employeeIdentities)
          .where(and(eq(employeeIdentities.employeeId, input.employeeId), isNull(employeeIdentities.revokedAt)));
        for (const idRow of identities) {
          if (idRow.email) candidateEmails.add(idRow.email.trim().toLowerCase());
        }
      }

      const conditions = [
        ...(input.employeeId ? [eq(employeeOauthTokens.employeeId, input.employeeId)] : []),
        ...Array.from(candidateEmails).map((em) => eq(employeeOauthTokens.email, em)),
      ];

      if (conditions.length > 0) {
        const rows = await db
          .delete(employeeOauthTokens)
          .where(conditions.length === 1 ? conditions[0]! : or(...conditions))
          .returning();

        for (const row of rows) {
          deletedCount += 1;
          candidateEmails.add(row.email);
          const dec = decryptEntry({
            email: row.email,
            employeeId: row.employeeId,
            encryptedAccessToken: row.encryptedAccessToken,
            encryptedRefreshToken: row.encryptedRefreshToken,
            updatedAt: row.updatedAt.toISOString(),
          });
          // Revoking a refresh_token at Google automatically revokes associated access_tokens
          if (dec.refreshToken) tokensToRevoke.add(dec.refreshToken);
          else if (dec.accessToken) tokensToRevoke.add(dec.accessToken);
        }
      }
    } catch {
      // Continue to clean up in-process encrypted cache and revoke any cached tokens
    }
  }

  for (const [emailKey, cached] of Array.from(encryptedMemoryCache.entries())) {
    if (
      candidateEmails.has(emailKey) ||
      (input.employeeId && cached.employeeId === input.employeeId)
    ) {
      const dec = decryptEntry(cached);
      if (dec.refreshToken) tokensToRevoke.add(dec.refreshToken);
      else if (dec.accessToken) tokensToRevoke.add(dec.accessToken);
      encryptedMemoryCache.delete(emailKey);
      if (deletedCount === 0) deletedCount += 1;
    }
  }

  let googleRevokedCount = 0;
  for (const tok of tokensToRevoke) {
    const ok = await revokeTokenAtGoogle(tok);
    if (ok) googleRevokedCount += 1;
  }

  return { deletedCount, googleRevokedCount };
}
