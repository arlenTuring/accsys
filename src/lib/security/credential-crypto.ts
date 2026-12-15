import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export type CredentialPurpose = 'oauth-token' | 'gmail-service-account' | 'web-push';
export type CredentialCryptoEnv = Record<string, string | undefined>;

const ENVELOPE_PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MIN_MASTER_KEY_LENGTH = 32;
const HKDF_SALT = Buffer.from('accsys-credential-crypto-salt-v1', 'utf8');

// Per-process ephemeral fallback key ONLY for non-production unit tests when no env secret is present.
const EPHEMERAL_NON_PROD_MASTER_KEY = randomBytes(32).toString('base64url');

function getPrimaryMasterKey(env: CredentialCryptoEnv = process.env): string | null {
  const primary = env.CREDENTIAL_ENCRYPTION_KEY?.trim();
  const sessionSecret = env.SESSION_SECRET?.trim();
  const isProd = env.NODE_ENV === 'production';

  if (
    primary &&
    primary.length >= MIN_MASTER_KEY_LENGTH &&
    (!isProd || !sessionSecret || primary !== sessionSecret)
  ) {
    return primary;
  }

  // R-04: Production strictly requires a dedicated CREDENTIAL_ENCRYPTION_KEY (>= 32 chars)
  // distinct from SESSION_SECRET. Non-production development/test may fall back cleanly.
  if (!isProd) {
    if (sessionSecret && sessionSecret.length >= MIN_MASTER_KEY_LENGTH) {
      return sessionSecret;
    }
    return EPHEMERAL_NON_PROD_MASTER_KEY;
  }

  return null;
}

function getCandidateMasterKeys(env: CredentialCryptoEnv = process.env): string[] {
  const primary = getPrimaryMasterKey(env);
  if (!primary) {
    // R-04: Never decrypt in production unless a valid dedicated CREDENTIAL_ENCRYPTION_KEY is configured
    return [];
  }
  const keys = [primary];
  const previous = env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS?.trim();
  if (previous && previous.length >= MIN_MASTER_KEY_LENGTH && !keys.includes(previous)) {
    keys.push(previous);
  }
  return keys;
}

function derivePurposeKey(masterSecret: string, purpose: CredentialPurpose): Buffer {
  const info = Buffer.from(`accsys:${purpose}:aes-256-gcm:v1`, 'utf8');
  return Buffer.from(hkdfSync('sha256', Buffer.from(masterSecret, 'utf8'), HKDF_SALT, info, 32));
}

export function isEncryptedCredential(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(ENVELOPE_PREFIX);
}

/**
 * Encrypts sensitive credentials (Google OAuth tokens, Gmail Service Account JSON)
 * with AES-256-GCM, per-purpose HKDF key derivation, 96-bit random IV, 128-bit auth tag,
 * and optional Additional Authenticated Data (AAD) binding.
 */
export function encryptCredential(
  plaintext: string,
  options: {
    purpose: CredentialPurpose;
    aad?: string;
    env?: CredentialCryptoEnv;
  }
): string {
  const masterKeys = getCandidateMasterKeys(options.env);
  const primaryMaster = masterKeys[0];
  if (!primaryMaster) {
    throw new Error(
      'CREDENTIAL_ENCRYPTION_KEY (min 32 characters) must be configured in production to encrypt credentials'
    );
  }

  const key = derivePurposeKey(primaryMaster, options.purpose);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  if (options.aad) {
    cipher.setAAD(Buffer.from(options.aad, 'utf8'));
  }

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${ENVELOPE_PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

/**
 * Decrypts an `enc:v1:<iv>.<tag>.<ciphertext>` envelope, supporting smooth key rotation
 * via `CREDENTIAL_ENCRYPTION_KEY_PREVIOUS`. Returns `null` on authentication failure,
 * wrong purpose, mismatched AAD, or malformed envelope.
 */
export function decryptCredential(
  envelope: string | null | undefined,
  options: {
    purpose: CredentialPurpose;
    aad?: string;
    env?: CredentialCryptoEnv;
  }
): string | null {
  if (!envelope || typeof envelope !== 'string' || !envelope.startsWith(ENVELOPE_PREFIX)) {
    return null;
  }

  const body = envelope.slice(ENVELOPE_PREFIX.length);
  const parts = body.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return null;
  }

  let iv: Buffer;
  let tag: Buffer;
  let ciphertext: Buffer;
  try {
    iv = Buffer.from(parts[0], 'base64url');
    tag = Buffer.from(parts[1], 'base64url');
    ciphertext = Buffer.from(parts[2], 'base64url');
  } catch {
    return null;
  }

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    return null;
  }

  const masterKeys = getCandidateMasterKeys(options.env);
  for (const master of masterKeys) {
    try {
      const key = derivePurposeKey(master, options.purpose);
      const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
      if (options.aad) {
        decipher.setAAD(Buffer.from(options.aad, 'utf8'));
      }
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      // Try next candidate master key (rotation)
    }
  }

  return null;
}
