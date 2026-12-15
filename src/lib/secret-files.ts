/**
 * Secrets may be mounted as files (Docker Compose secrets) instead of being
 * passed as environment values: `SESSION_SECRET_FILE=/run/secrets/session_secret`
 * fills `SESSION_SECRET` from that file at process start.
 */
import { readFileSync } from 'node:fs';

export const SECRET_NAMES = [
  'DATABASE_URL',
  'MIGRATION_DATABASE_URL',
  'SESSION_SECRET',
  'ACCSYS_LICENSE_SECRET',
  'EMAIL_APPROVAL_SECRET',
  'CAD_SHARE_SECRET',
  'CREDENTIAL_ENCRYPTION_KEY',
  'GOOGLE_CLIENT_SECRET',
  'SMTP_PASSWORD',
  'GWS_DIRECTORY_CLIENT_SECRET',
  'GWS_DIRECTORY_REFRESH_TOKEN',
  'GWS_DRIVE_CLIENT_SECRET',
  'GWS_DRIVE_REFRESH_TOKEN',
  'GOOGLE_SERVICE_ACCOUNT_KEY_JSON',
  'GMAIL_SERVICE_ACCOUNT_JSON',
  'GMAIL_SENDER_OAUTH_CLIENT_SECRET',
  'GMAIL_SENDER_OAUTH_REFRESH_TOKEN',
] as const;

type Env = Record<string, string | undefined>;

export class SecretFileError extends Error {}

export function loadSecretFiles(
  env: Env = process.env,
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): string[] {
  const loaded: string[] = [];
  for (const name of SECRET_NAMES) {
    const path = env[`${name}_FILE`]?.trim();
    if (!path) continue;
    if (env[name]?.trim()) {
      throw new SecretFileError(`${name} and ${name}_FILE are both set; keep only one`);
    }
    let value: string;
    try {
      value = read(path).replace(/\r?\n$/, '');
    } catch {
      throw new SecretFileError(`${name}_FILE cannot be read`);
    }
    if (!value.trim()) throw new SecretFileError(`${name}_FILE is empty`);
    env[name] = value;
    loaded.push(name);
  }
  return loaded;
}
