import { createHash, timingSafeEqual } from 'node:crypto';

export type QaTestRoleId = 'gm' | 'chairman';

export type QaTestPersonaPublic = {
  id: QaTestRoleId;
  username: string;
  employeeCode: string;
  name: string;
  title: string;
  department: string;
  stageLabel: string;
};

export const QA_TEST_PERSONAS: readonly QaTestPersonaPublic[] = [
  {
    id: 'gm',
    username: 'gm-test',
    employeeCode: '0002',
    name: '沈大維',
    title: '總經理／執行長',
    department: '總經理室',
    stageLabel: '總經理核決關卡',
  },
  {
    id: 'chairman',
    username: 'chairman-test',
    employeeCode: '0001',
    name: '陳維隆',
    title: '董事長',
    department: '董事長室',
    stageLabel: '董事長最終核決關卡',
  },
] as const;

const MIN_QA_PASSWORD_LENGTH = 10;
const UNSAFE_ACCOUNT_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF<>]/g;

/**
 * ISS-074 (複查加固): 清理登入失敗稽核紀錄中之 attemptedAccount，
 * 剔除控制字元、雙向文字覆寫碼（BiDi override）、零寬字元與 HTML 角括號，並限制長度上限 64 字元。
 */
export function sanitizeAttemptedQaAccount(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(UNSAFE_ACCOUNT_CHARS_RE, '').replace(/\s+/g, ' ').trim().slice(0, 64);
}

type Env = Record<string, string | undefined>;

function isFlagTrue(raw: string | undefined): boolean {
  const v = raw?.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes';
}

function configuredPassword(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  return trimmed.length >= MIN_QA_PASSWORD_LENGTH ? trimmed : null;
}

const PROD_QA_CONFIRMATION_TOKEN = 'I_ACCEPT_PROD_QA_RISK';

function parseAllowedQaIps(env: Env): string[] {
  const raw = env.QA_TEST_LOGIN_ALLOWED_IPS?.trim() ?? '';
  if (!raw) return [];
  return raw
    .split(',')
    .map((ip) => ip.trim())
    .filter(Boolean);
}

/**
 * SEC-07:
 * 1. In `NODE_ENV === 'production'`, QA password login is HARD-DISABLED by default
 *    even if `QA_TEST_LOGIN_ENABLED=true` is accidentally present in `.env`.
 *    Enabling UAT / break-glass QA login in production requires BOTH:
 *      - `QA_TEST_LOGIN_ALLOW_IN_PRODUCTION=I_ACCEPT_PROD_QA_RISK`
 *      - Non-empty `QA_TEST_LOGIN_ALLOWED_IPS` (explicit comma-separated IP allowlist,
 *        or `*` when authorized multi-network UAT testers are signing in)
 * 2. Requires at least one strong password (>= 10 chars) configured on the server.
 */
export function isQaTestLoginEnabled(env: Env = process.env): boolean {
  if (!isFlagTrue(env.QA_TEST_LOGIN_ENABLED)) return false;
  if (env.NODE_ENV === 'production') {
    const confirmed = env.QA_TEST_LOGIN_ALLOW_IN_PRODUCTION?.trim() === PROD_QA_CONFIRMATION_TOKEN;
    const allowedIps = parseAllowedQaIps(env);
    if (!confirmed || allowedIps.length === 0) {
      return false;
    }
  }
  return Boolean(
    configuredPassword(env.QA_GM_PASSWORD) || configuredPassword(env.QA_CHAIRMAN_PASSWORD),
  );
}

/**
 * SEC-07: Validates client IP against `QA_TEST_LOGIN_ALLOWED_IPS` when configured
 * (mandatory whenever production UAT / break-glass is active; `*` explicitly allows all source IPs).
 */
export function isQaTestLoginIpAllowed(clientIpAddr: string, env: Env = process.env): boolean {
  const allowedIps = parseAllowedQaIps(env);
  if (allowedIps.length === 0) {
    return env.NODE_ENV !== 'production';
  }
  if (allowedIps.includes('*')) {
    return true;
  }
  const normalized = clientIpAddr.trim();
  if (!normalized || normalized === 'unknown') return false;
  return allowedIps.includes(normalized);
}

/**
 * SEC-07: Normalizes all aliases of a QA persona (`gm-test`, `0002`, email, etc.)
 * into a single canonical rate-limit bucket key so attackers cannot multiply
 * attempts across aliases of the same executive account.
 */
export function resolveQaRateLimitAccountKey(rawUsername: string): string {
  const resolvedRole = resolveRoleFromIdentifier(rawUsername);
  if (resolvedRole) return `persona:${resolvedRole}`;
  const cleaned = sanitizeAttemptedQaAccount(rawUsername).toLowerCase();
  return `unknown:${cleaned || 'empty'}`;
}

export function getEnabledQaPersonas(env: Env = process.env): QaTestPersonaPublic[] {
  if (!isQaTestLoginEnabled(env)) return [];
  return QA_TEST_PERSONAS.filter((p) => {
    if (p.id === 'gm') return Boolean(configuredPassword(env.QA_GM_PASSWORD));
    return Boolean(configuredPassword(env.QA_CHAIRMAN_PASSWORD));
  });
}

function resolveRoleFromIdentifier(rawUsername: string): QaTestRoleId | null {
  const normalized = rawUsername.trim().toLowerCase();
  if (!normalized) return null;
  if (
    normalized === 'gm-test' ||
    normalized === 'gm' ||
    normalized === 'ceo-test' ||
    normalized === 'ceo' ||
    normalized === '0002' ||
    normalized === 'david_shen@turing-drive.com'
  ) {
    return 'gm';
  }
  if (
    normalized === 'chairman-test' ||
    normalized === 'chairman' ||
    normalized === '0001' ||
    normalized === 'wlc@turing-drive.com'
  ) {
    return 'chairman';
  }
  return null;
}

function constantTimeEquals(a: string, b: string): boolean {
  const digestA = createHash('sha256').update(a, 'utf8').digest();
  const digestB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(digestA, digestB);
}

/**
 * Verifies a QA test username + password in constant time.
 * Returns the matched target role & employeeCode, or null on any mismatch.
 */
export function verifyQaTestCredentials(
  username: string,
  password: string,
  env: Env = process.env,
): QaTestPersonaPublic | null {
  if (!isQaTestLoginEnabled(env)) return null;
  const candidatePassword = password.trim();
  if (!candidatePassword) return null;

  const role = resolveRoleFromIdentifier(username);
  const gmExpected = configuredPassword(env.QA_GM_PASSWORD);
  const chairmanExpected = configuredPassword(env.QA_CHAIRMAN_PASSWORD);

  // Always run both digest comparisons so unknown usernames take the same time.
  const gmMatch = gmExpected ? constantTimeEquals(candidatePassword, gmExpected) : false;
  const chairmanMatch = chairmanExpected
    ? constantTimeEquals(candidatePassword, chairmanExpected)
    : false;

  if (role === 'gm' && gmMatch) {
    return QA_TEST_PERSONAS[0];
  }
  if (role === 'chairman' && chairmanMatch) {
    return QA_TEST_PERSONAS[1];
  }
  return null;
}
