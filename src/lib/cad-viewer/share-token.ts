import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CadViewerViewPreset, SectionAxis, UpAxis } from './types';

export type CadShareSource =
  | { kind: 'attachment'; attachmentId: string }
  | { kind: 'sample' };

export type CadShareTokenPayload = {
  v: 1;
  source: CadShareSource;
  preset?: CadViewerViewPreset;
  createdByEmployeeId: string;
  /** Expiration timestamp in milliseconds (Epoch ms). */
  exp: number;
};

export type CadShareTokenEnv = Record<string, string | undefined>;

export type VerifyCadShareTokenResult =
  | { ok: true; payload: CadShareTokenPayload }
  | {
      ok: false;
      reason: 'malformed' | 'invalid_signature' | 'expired' | 'missing_secret';
    };

const MIN_SECRET_LENGTH = 32;
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Per-process random 256-bit key used strictly in non-production environments when no env secret is configured.
// Never uses a static hardcoded constant so tokens cannot be forged offline from source code.
const EPHEMERAL_NON_PROD_KEY = randomBytes(32).toString('base64url');

export const CAD_SHARE_SIGNING_PREFIX = 'cad-share:v1:';

export function getCadShareSigningSecrets(
  env: CadShareTokenEnv = process.env,
): string[] {
  const cadSecret = env.CAD_SHARE_SECRET?.trim();
  const previousCadSecret = env.CAD_SHARE_SECRET_PREVIOUS?.trim();
  const sessionSecret = env.SESSION_SECRET?.trim();
  const emailSecret = env.EMAIL_APPROVAL_SECRET?.trim();
  const isProd = env.NODE_ENV === 'production';

  // SEC-11: Reject copy-pasting SESSION_SECRET or EMAIL_APPROVAL_SECRET verbatim into CAD_SHARE_SECRET
  if (
    cadSecret &&
    ((sessionSecret && cadSecret === sessionSecret) ||
      (emailSecret && cadSecret === emailSecret))
  ) {
    return [];
  }

  const configured = [cadSecret, previousCadSecret].filter(
    (s): s is string =>
      Boolean(
        s &&
          s.length >= MIN_SECRET_LENGTH &&
          (!sessionSecret || s !== sessionSecret) &&
          (!emailSecret || s !== emailSecret)
      )
  );

  if (configured.length > 0) {
    return Array.from(new Set(configured));
  }

  // R-04: Production strictly forbids falling back to SESSION_SECRET (use CAD_SHARE_SECRET_PREVIOUS
  // for rotation). Non-production development/test may derive or use ephemeral per-process key.
  if (!isProd) {
    if (sessionSecret && sessionSecret.length >= MIN_SECRET_LENGTH) {
      const derived = Buffer.from(
        hkdfSync(
          'sha256',
          Buffer.from(sessionSecret, 'utf8'),
          Buffer.from('accsys-cad-share-salt-v1', 'utf8'),
          Buffer.from('accsys:cad-share:hmac-sha256:v1', 'utf8'),
          32
        )
      ).toString('base64url');
      return [derived];
    }
    return [EPHEMERAL_NON_PROD_KEY];
  }

  return [];
}

function sanitizePreset(
  raw: CadViewerViewPreset | undefined,
): CadViewerViewPreset | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: CadViewerViewPreset = {};
  if (raw.upAxis === 'Z' || raw.upAxis === 'Y') {
    out.upAxis = raw.upAxis as UpAxis;
  }
  if (typeof raw.orthographic === 'boolean') {
    out.orthographic = raw.orthographic;
  }
  if (typeof raw.showEdges === 'boolean') {
    out.showEdges = raw.showEdges;
  }
  if (typeof raw.wireframe === 'boolean') {
    out.wireframe = raw.wireframe;
  }
  if (typeof raw.sectionEnabled === 'boolean') {
    out.sectionEnabled = raw.sectionEnabled;
  }
  if (
    raw.sectionAxis === 'X' ||
    raw.sectionAxis === 'Y' ||
    raw.sectionAxis === 'Z'
  ) {
    out.sectionAxis = raw.sectionAxis as SectionAxis;
  }
  if (
    typeof raw.sectionPercent === 'number' &&
    Number.isFinite(raw.sectionPercent)
  ) {
    out.sectionPercent = Math.max(0, Math.min(100, Math.round(raw.sectionPercent)));
  }
  if (typeof raw.sectionInverted === 'boolean') {
    out.sectionInverted = raw.sectionInverted;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function isValidPayloadShape(p: unknown): p is CadShareTokenPayload {
  if (!p || typeof p !== 'object') return false;
  const rec = p as Record<string, unknown>;
  if (rec.v !== 1) return false;
  if (
    typeof rec.createdByEmployeeId !== 'string' ||
    !UUID_RE.test(rec.createdByEmployeeId)
  ) {
    return false;
  }
  if (typeof rec.exp !== 'number' || !Number.isFinite(rec.exp)) {
    return false;
  }
  const src = rec.source as Record<string, unknown> | undefined;
  if (!src || typeof src !== 'object') return false;
  if (src.kind === 'sample') {
    return true;
  }
  if (
    src.kind === 'attachment' &&
    typeof src.attachmentId === 'string' &&
    UUID_RE.test(src.attachmentId)
  ) {
    return true;
  }
  return false;
}

function signEncodedPayload(encodedPayload: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`${CAD_SHARE_SIGNING_PREFIX}${encodedPayload}`)
    .digest('base64url');
}

export function createCadShareToken(input: {
  source: CadShareSource;
  createdByEmployeeId: string;
  preset?: CadViewerViewPreset;
  ttlMs?: number;
  now?: number;
  env?: CadShareTokenEnv;
}): { token: string; exp: number } {
  const secrets = getCadShareSigningSecrets(input.env);
  const primarySecret = secrets[0];
  if (!primarySecret) {
    throw new Error(
      'CAD_SHARE_SECRET (min 32 chars, distinct from SESSION_SECRET and EMAIL_APPROVAL_SECRET) must be configured in production',
    );
  }
  if (!UUID_RE.test(input.createdByEmployeeId)) {
    throw new Error('Invalid creator employee ID');
  }
  if (
    input.source.kind === 'attachment' &&
    !UUID_RE.test(input.source.attachmentId)
  ) {
    throw new Error('Invalid attachment ID');
  }

  const now = input.now ?? Date.now();
  const rawTtl = input.ttlMs ?? DEFAULT_TTL_MS;
  if (!Number.isFinite(now) || !Number.isFinite(rawTtl) || rawTtl <= 0) {
    throw new Error('Invalid timestamp or TTL for CAD share token');
  }
  const clampedTtl = Math.min(rawTtl, MAX_TTL_MS);
  const exp = Math.round(now + clampedTtl);

  const payload: CadShareTokenPayload = {
    v: 1,
    source:
      input.source.kind === 'attachment'
        ? { kind: 'attachment', attachmentId: input.source.attachmentId }
        : { kind: 'sample' },
    preset: sanitizePreset(input.preset),
    createdByEmployeeId: input.createdByEmployeeId,
    exp,
  };

  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  const sig = signEncodedPayload(encoded, primarySecret);
  return {
    token: `${encoded}.${sig}`,
    exp,
  };
}

export function verifyCadShareToken(
  token: string,
  options?: { now?: number; env?: CadShareTokenEnv },
): VerifyCadShareTokenResult {
  if (typeof token !== 'string' || token.length < 24 || token.length > 4096) {
    return { ok: false, reason: 'malformed' };
  }
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) {
    return { ok: false, reason: 'malformed' };
  }

  const secrets = getCadShareSigningSecrets(options?.env);
  if (secrets.length === 0) {
    return { ok: false, reason: 'missing_secret' };
  }

  const encodedPayload = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(encodedPayload) || !/^[A-Za-z0-9_-]+$/.test(providedSig)) {
    return { ok: false, reason: 'malformed' };
  }

  const providedBuf = Buffer.from(providedSig, 'utf8');
  let sigMatched = false;
  for (const secret of secrets) {
    const expectedSig = signEncodedPayload(encodedPayload, secret);
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (
      expectedBuf.length === providedBuf.length &&
      timingSafeEqual(expectedBuf, providedBuf)
    ) {
      sigMatched = true;
      break;
    }
  }

  if (!sigMatched) {
    return { ok: false, reason: 'invalid_signature' };
  }

  let parsed: unknown;
  try {
    const jsonStr = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    parsed = JSON.parse(jsonStr);
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (!isValidPayloadShape(parsed)) {
    return { ok: false, reason: 'malformed' };
  }

  const now = options?.now ?? Date.now();
  if (parsed.exp <= now) {
    return { ok: false, reason: 'expired' };
  }

  return {
    ok: true,
    payload: {
      ...parsed,
      preset: sanitizePreset(parsed.preset),
    },
  };
}
