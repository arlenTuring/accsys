/**
 * R-06 & R-08: Credential encryption migration & key rotation utility.
 *
 * Modes:
 *   1. `--encrypt-local-secrets`
 *      Encrypts any plaintext `deploy/secrets/gmail-service-account.json` and
 *      plaintext `serviceAccountJson` inside `deploy/secrets/email-system-config.json`
 *      into AES-256-GCM (`enc:v1:...`, mode 0600), verifies round-trip decryption
 *      before unlinking the plaintext `gmail-service-account.json`.
 *
 *   2. `--reencrypt-db`
 *      During `CREDENTIAL_ENCRYPTION_KEY` rotation (with old key in
 *      `CREDENTIAL_ENCRYPTION_KEY_PREVIOUS` and new key in `CREDENTIAL_ENCRYPTION_KEY`),
 *      decrypts and re-encrypts all encrypted columns in:
 *        - `employee_oauth_tokens`
 *        - `system_email_settings`
 *        - `web_push_vapid_keys`
 *        - `web_push_subscriptions`
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sql } from 'drizzle-orm';
import { getDb } from '../src/lib/db';
import {
  decryptCredential,
  encryptCredential,
  isEncryptedCredential,
  type CredentialCryptoEnv,
} from '../src/lib/security/credential-crypto';
import { loadSecretFiles } from '../src/lib/secret-files';

const EMAIL_SETTINGS_AAD = 'system_email_settings:default';

export function encryptLocalGmailSecrets(
  rootDir = process.cwd(),
  env: CredentialCryptoEnv = process.env,
): { migratedSaFile: boolean; migratedEmailConfig: boolean } {
  const plaintextSaPath = join(rootDir, 'deploy/secrets/gmail-service-account.json');
  const encryptedSaPath = join(rootDir, 'deploy/secrets/gmail-service-account.enc');
  const emailConfigPath = join(rootDir, 'deploy/secrets/email-system-config.json');

  let migratedSaFile = false;
  let migratedEmailConfig = false;

  if (existsSync(plaintextSaPath)) {
    const raw = readFileSync(plaintextSaPath, 'utf8').trim();
    const plaintext = isEncryptedCredential(raw)
      ? decryptCredential(raw, { purpose: 'gmail-service-account', aad: EMAIL_SETTINGS_AAD, env })
      : raw;
    if (!plaintext) {
      throw new Error('Unable to parse or decrypt deploy/secrets/gmail-service-account.json');
    }
    const parsed = JSON.parse(plaintext) as Record<string, unknown>;
    if (parsed.type !== 'service_account' || typeof parsed.private_key !== 'string') {
      throw new Error('deploy/secrets/gmail-service-account.json is not a valid service_account JSON');
    }
    const normalized = JSON.stringify(parsed);
    const encrypted = encryptCredential(normalized, {
      purpose: 'gmail-service-account',
      aad: EMAIL_SETTINGS_AAD,
      env,
    });
    const verified = decryptCredential(encrypted, {
      purpose: 'gmail-service-account',
      aad: EMAIL_SETTINGS_AAD,
      env,
    });
    if (verified !== normalized) {
      throw new Error('Round-trip decryption verification failed; keeping plaintext file untouched');
    }
    mkdirSync(dirname(encryptedSaPath), { recursive: true, mode: 0o700 });
    writeFileSync(encryptedSaPath, `${encrypted}\n`, { encoding: 'utf8', mode: 0o600 });
    chmodSync(encryptedSaPath, 0o600);
    unlinkSync(plaintextSaPath);
    migratedSaFile = true;
  }

  if (existsSync(emailConfigPath)) {
    const cfgRaw = readFileSync(emailConfigPath, 'utf8').trim();
    if (cfgRaw) {
      const cfg = JSON.parse(cfgRaw) as Record<string, unknown>;
      if (typeof cfg.serviceAccountJson === 'string' && cfg.serviceAccountJson.trim()) {
        const saVal = cfg.serviceAccountJson.trim();
        const plainSa = isEncryptedCredential(saVal)
          ? decryptCredential(saVal, { purpose: 'gmail-service-account', aad: EMAIL_SETTINGS_AAD, env })
          : saVal;
        if (plainSa) {
          const reencrypted = encryptCredential(plainSa, {
            purpose: 'gmail-service-account',
            aad: EMAIL_SETTINGS_AAD,
            env,
          });
          if (!isEncryptedCredential(saVal) || saVal !== reencrypted) {
            cfg.serviceAccountJson = reencrypted;
            writeFileSync(emailConfigPath, `${JSON.stringify(cfg, null, 2)}\n`, {
              encoding: 'utf8',
              mode: 0o600,
            });
            chmodSync(emailConfigPath, 0o600);
            migratedEmailConfig = true;
          }
        }
      }
    }
  }

  return { migratedSaFile, migratedEmailConfig };
}

export async function reencryptDatabaseCredentials(
  env: CredentialCryptoEnv = process.env,
): Promise<{
  oauthRows: number;
  emailConfigRows: number;
  vapidRows: number;
  pushSubscriptionRows: number;
}> {
  if (!env.CREDENTIAL_ENCRYPTION_KEY || env.CREDENTIAL_ENCRYPTION_KEY.trim().length < 32) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY (min 32 chars) is required for DB re-encryption');
  }
  const db = getDb();
  let oauthRows = 0;
  let emailConfigRows = 0;
  let vapidRows = 0;
  let pushSubscriptionRows = 0;

  // 1. employee_oauth_tokens
  const tokens = await db.execute<{
    email: string;
    encrypted_access_token: string | null;
    encrypted_refresh_token: string | null;
  }>(sql`SELECT email, encrypted_access_token, encrypted_refresh_token FROM employee_oauth_tokens`);
  for (const row of tokens) {
    const aad = `employee_oauth_tokens:${row.email.toLowerCase()}`;
    const nextAccess = row.encrypted_access_token
      ? (() => {
          const pt = decryptCredential(row.encrypted_access_token, {
            purpose: 'oauth-token',
            aad,
            env,
          });
          if (!pt) throw new Error(`Failed to decrypt access_token for ${row.email}`);
          return encryptCredential(pt, { purpose: 'oauth-token', aad, env });
        })()
      : null;
    const nextRefresh = row.encrypted_refresh_token
      ? (() => {
          const pt = decryptCredential(row.encrypted_refresh_token, {
            purpose: 'oauth-token',
            aad,
            env,
          });
          if (!pt) throw new Error(`Failed to decrypt refresh_token for ${row.email}`);
          return encryptCredential(pt, { purpose: 'oauth-token', aad, env });
        })()
      : null;
    await db.execute(sql`
      UPDATE employee_oauth_tokens
      SET encrypted_access_token = ${nextAccess},
          encrypted_refresh_token = ${nextRefresh},
          updated_at = now()
      WHERE email = ${row.email}
    `);
    oauthRows += 1;
  }

  // 2. system_email_settings
  const emailSettings = await db.execute<{
    code: string;
    config: Record<string, unknown>;
  }>(sql`SELECT code, config FROM system_email_settings`);
  for (const row of emailSettings) {
    const rawSa = row.config?.serviceAccountJson;
    if (typeof rawSa === 'string' && rawSa.trim()) {
      const pt = isEncryptedCredential(rawSa)
        ? decryptCredential(rawSa, {
            purpose: 'gmail-service-account',
            aad: EMAIL_SETTINGS_AAD,
            env,
          })
        : rawSa;
      if (!pt) throw new Error(`Failed to decrypt system_email_settings (${row.code})`);
      const nextCfg = {
        ...row.config,
        serviceAccountJson: encryptCredential(pt, {
          purpose: 'gmail-service-account',
          aad: EMAIL_SETTINGS_AAD,
          env,
        }),
      };
      await db.execute(sql`
        UPDATE system_email_settings
        SET config = ${JSON.stringify(nextCfg)}::jsonb,
            updated_at = now()
        WHERE code = ${row.code}
      `);
      emailConfigRows += 1;
    }
  }

  // 3. system_vapid_keys (if present)
  const [{ hasVapid }] = await db.execute<{ hasVapid: string | null }>(
    sql`SELECT to_regclass('public.system_vapid_keys')::text AS "hasVapid"`,
  );
  if (hasVapid) {
    const vapidList = await db.execute<{
      code: string;
      encrypted_private_key: string;
    }>(sql`SELECT code, encrypted_private_key FROM system_vapid_keys`);
    for (const row of vapidList) {
      const aad = `system-vapid:${row.code}`;
      const pt = decryptCredential(row.encrypted_private_key, { purpose: 'web-push', aad, env });
      if (!pt) throw new Error(`Failed to decrypt system_vapid_keys (${row.code})`);
      const reenc = encryptCredential(pt, { purpose: 'web-push', aad, env });
      await db.execute(sql`
        UPDATE system_vapid_keys
        SET encrypted_private_key = ${reenc},
            updated_at = now()
        WHERE code = ${row.code}
      `);
      vapidRows += 1;
    }
  }

  // 4. web_push_subscriptions (if present)
  const [{ hasSubs }] = await db.execute<{ hasSubs: string | null }>(
    sql`SELECT to_regclass('public.web_push_subscriptions')::text AS "hasSubs"`,
  );
  if (hasSubs) {
    const subs = await db.execute<{
      id: string;
      employee_id: string;
      encrypted_auth: string;
    }>(sql`SELECT id, employee_id, encrypted_auth FROM web_push_subscriptions`);
    for (const row of subs) {
      const aad = `push-sub:${row.employee_id}`;
      const pt = decryptCredential(row.encrypted_auth, { purpose: 'web-push', aad, env });
      if (!pt) throw new Error(`Failed to decrypt web_push_subscriptions (${row.id})`);
      const reenc = encryptCredential(pt, { purpose: 'web-push', aad, env });
      await db.execute(sql`
        UPDATE web_push_subscriptions
        SET encrypted_auth = ${reenc},
            updated_at = now()
        WHERE id = ${row.id}
      `);
      pushSubscriptionRows += 1;
    }
  }

  return { oauthRows, emailConfigRows, vapidRows, pushSubscriptionRows };
}

async function cli() {
  loadSecretFiles(process.env);
  const args = new Set(process.argv.slice(2));
  if (!args.has('--encrypt-local-secrets') && !args.has('--reencrypt-db')) {
    console.error('Usage: npx tsx scripts/rotate-credential-encryption.ts [--encrypt-local-secrets] [--reencrypt-db]');
    process.exit(1);
  }
  if (args.has('--encrypt-local-secrets')) {
    const res = encryptLocalGmailSecrets(process.cwd(), process.env);
    console.log('✓ Local Gmail secrets encrypted:', res);
  }
  if (args.has('--reencrypt-db')) {
    const res = await reencryptDatabaseCredentials(process.env);
    console.log('✓ Database encrypted credentials rotated:', res);
  }
  process.exit(0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void cli();
}
