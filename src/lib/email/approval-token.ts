import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { FORM_TYPES, type FormType } from '@/lib/procurement/form-registry';

export type EmailApprovalTokenPayload = {
  formType: FormType;
  formId: string;
  stepOrder: number;
  version: number;
  approverEmployeeId: string;
  /** Expiration timestamp in milliseconds (Epoch ms) */
  exp: number;
};

export type EmailApprovalTokenEnv = Record<string, string | undefined>;

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MIN_SECRET_LENGTH = 32;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// SEC-11: Purpose-bound signing prefix prevents cross-feature token confusion
export const EMAIL_APPROVAL_SIGNING_PREFIX = 'email-approval:v1:';

function isValidTokenPayloadShape(p: Record<string, unknown>): p is EmailApprovalTokenPayload {
  return (
    typeof p.formType === 'string' &&
    FORM_TYPES.includes(p.formType as FormType) &&
    typeof p.formId === 'string' &&
    UUID_RE.test(p.formId) &&
    typeof p.stepOrder === 'number' &&
    Number.isInteger(p.stepOrder) &&
    p.stepOrder >= 1 &&
    typeof p.version === 'number' &&
    Number.isInteger(p.version) &&
    p.version >= 1 &&
    typeof p.approverEmployeeId === 'string' &&
    UUID_RE.test(p.approverEmployeeId) &&
    typeof p.exp === 'number' &&
    Number.isFinite(p.exp)
  );
}

// ISS-077: 移除所有硬編碼靜態公開金鑰。僅在 NODE_ENV === 'test' 且未傳入環境密鑰時，
// 使用每個測試行程隨機產生的 256-bit 記憶體暫存金鑰，杜絕透過原始碼常數離線偽造簽章。
const EPHEMERAL_TEST_HMAC_KEY = randomBytes(32).toString('base64url');

export function getCandidateSigningSecrets(env: EmailApprovalTokenEnv = process.env): string[] {
  const emailSecret = env.EMAIL_APPROVAL_SECRET?.trim();
  const previousEmailSecret = env.EMAIL_APPROVAL_SECRET_PREVIOUS?.trim();
  const sessionSecret = env.SESSION_SECRET?.trim();
  const cadSecret = env.CAD_SHARE_SECRET?.trim();
  const isProd = env.NODE_ENV === 'production';

  // SEC-11 & R-04: In production, require a dedicated >=32-char EMAIL_APPROVAL_SECRET
  // distinct from SESSION_SECRET and CAD_SHARE_SECRET; use EMAIL_APPROVAL_SECRET_PREVIOUS for rotation.
  const configured = [emailSecret, previousEmailSecret].filter(
    (s): s is string =>
      Boolean(
        s &&
          s.length >= MIN_SECRET_LENGTH &&
          (!cadSecret || s !== cadSecret) &&
          (!isProd || !sessionSecret || s !== sessionSecret),
      ),
  );

  if (configured.length > 0) {
    return Array.from(new Set(configured));
  }

  if (!isProd && sessionSecret && sessionSecret.length >= MIN_SECRET_LENGTH && sessionSecret !== cadSecret) {
    return [sessionSecret];
  }

  if (env.NODE_ENV === 'test' || (!isProd && !sessionSecret)) {
    return [EPHEMERAL_TEST_HMAC_KEY];
  }

  return [];
}

function getSigningSecret(env: EmailApprovalTokenEnv = process.env): string {
  const secret = getCandidateSigningSecrets(env)[0];
  if (!secret) {
    throw new Error(
      'EMAIL_APPROVAL_SECRET (min 32 characters, distinct from SESSION_SECRET and CAD_SHARE_SECRET) must be configured in production to sign email approval tokens'
    );
  }
  return secret;
}

function signData(encodedPayload: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`${EMAIL_APPROVAL_SIGNING_PREFIX}${encodedPayload}`)
    .digest('base64url');
}

export function createEmailApprovalToken(
  input: Omit<EmailApprovalTokenPayload, 'exp'> & {
    ttlMs?: number;
    now?: number;
    env?: EmailApprovalTokenEnv;
  }
): string {
  const now = input.now ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS;
  if (!Number.isFinite(now) || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error('Invalid timestamp or TTL for email approval token');
  }
  const payload: EmailApprovalTokenPayload = {
    formType: input.formType,
    formId: input.formId,
    stepOrder: input.stepOrder,
    version: input.version,
    approverEmployeeId: input.approverEmployeeId,
    exp: now + ttlMs,
  };
  if (!isValidTokenPayloadShape(payload as unknown as Record<string, unknown>)) {
    throw new Error('Invalid email approval token payload');
  }
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signData(encodedPayload, getSigningSecret(input.env));
  return `${encodedPayload}.${signature}`;
}

export type VerifyEmailApprovalTokenResult =
  | { ok: true; payload: EmailApprovalTokenPayload }
  | { ok: false; reason: 'invalid_format' | 'invalid_signature' | 'expired' };

export function verifyEmailApprovalToken(
  token: string | null | undefined,
  now = Date.now(),
  env: EmailApprovalTokenEnv = process.env
): VerifyEmailApprovalTokenResult {
  if (!token || typeof token !== 'string') {
    return { ok: false, reason: 'invalid_format' };
  }
  const parts = token.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: 'invalid_format' };
  }
  const [encodedPayload, providedSig] = parts;
  const candidateSecrets = getCandidateSigningSecrets(env);
  if (candidateSecrets.length === 0) {
    return { ok: false, reason: 'invalid_signature' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid_format' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, reason: 'invalid_format' };
  }
  const p = parsed as Record<string, unknown>;
  if (!isValidTokenPayloadShape(p)) {
    return { ok: false, reason: 'invalid_format' };
  }

  const a = Buffer.from(providedSig, 'utf8');
  const matchedSecret = candidateSecrets.some((secret) => {
    const expectedSig = signData(encodedPayload, secret);
    const b = Buffer.from(expectedSig, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  });

  if (!matchedSecret) {
    return { ok: false, reason: 'invalid_signature' };
  }

  if (p.exp <= now) {
    return { ok: false, reason: 'expired' };
  }

  return {
    ok: true,
    payload: {
      formType: p.formType,
      formId: p.formId,
      stepOrder: p.stepOrder,
      version: p.version,
      approverEmployeeId: p.approverEmployeeId,
      exp: p.exp,
    },
  };
}

export function buildEmailApprovalUrls(
  appOrigin: string,
  input: Omit<EmailApprovalTokenPayload, 'exp'>
): { token: string; approveUrl: string; returnUrl: string; actionEndpointUrl: string } {
  const cleanOrigin = appOrigin.replace(/\/$/, '');
  const token = createEmailApprovalToken(input);
  const encodedToken = encodeURIComponent(token);
  return {
    token,
    approveUrl: `${cleanOrigin}/email-approval?token=${encodedToken}&intent=approve&autoClose=1`,
    returnUrl: `${cleanOrigin}/email-approval?token=${encodedToken}&intent=return&autoClose=1`,
    actionEndpointUrl: `${cleanOrigin}/email-approval`,
  };
}
