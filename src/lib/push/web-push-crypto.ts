import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto';

export type VapidKeyPair = {
  /** 87-char base64url uncompressed P-256 public key (`0x04 || X || Y`) for PushManager.subscribe */
  publicKey: string;
  /** PKCS#8 PEM private key (encrypted at rest before saving to DB) */
  privateKeyPem: string;
};

export type PushSubscriptionTarget = {
  endpoint: string;
  /** Base64url or base64 65-byte uncompressed P-256 subscriber public key */
  p256dh: string;
  /** Base64url or base64 16-byte subscriber auth secret */
  auth: string;
};

const ALLOWED_PUSH_HOST_SUFFIXES = [
  '.googleapis.com',
  'fcm.googleapis.com',
  '.push.apple.com',
  'web.push.apple.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
] as const;

function decodeBase64Flexible(input: string): Buffer {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

function toBase64Url(buf: Buffer): string {
  return buf.toString('base64url');
}

/**
 * SSRF guard: restricts outbound Web Push deliveries strictly to HTTPS endpoints
 * hosted by recognized browser push services (Apple APNs, Google FCM, Mozilla, WNS).
 */
export function isAllowedWebPushEndpoint(rawEndpoint: string): boolean {
  if (!rawEndpoint || rawEndpoint.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || /^[0-9.]+$/.test(host) || host.includes(':')) {
    return false;
  }
  return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) =>
    suffix.startsWith('.') ? host.endsWith(suffix) : host === suffix,
  );
}

/** Generates a fresh P-256 VAPID keypair (RFC 8292) using Node built-in crypto. */
export function generateVapidKeyPair(): VapidKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const xBuf = Buffer.from(jwk.x, 'base64url');
  const yBuf = Buffer.from(jwk.y, 'base64url');
  const uncompressed = Buffer.concat([Buffer.from([0x04]), xBuf, yBuf]);

  const privateKeyPem = privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }) as string;

  return {
    publicKey: toBase64Url(uncompressed),
    privateKeyPem,
  };
}

/** Converts an 87-char base64url uncompressed P-256 public key into a Node KeyObject (for verification/tests). */
export function vapidPublicKeyToKeyObject(publicKeyBase64Url: string) {
  const raw = decodeBase64Flexible(publicKeyBase64Url);
  if (raw.length !== 65 || raw[0] !== 0x04) {
    throw new Error('Invalid uncompressed P-256 VAPID public key');
  }
  const x = raw.subarray(1, 33).toString('base64url');
  const y = raw.subarray(33, 65).toString('base64url');
  return createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x, y },
    format: 'jwk',
  });
}

/** Builds an RFC 8292 `vapid t=<jwt>, k=<pubKey>` Authorization header (ES256). */
export function buildVapidAuthorizationHeader(params: {
  endpoint: string;
  subject: string;
  vapid: VapidKeyPair;
  nowEpochSeconds?: number;
}): string {
  const origin = new URL(params.endpoint).origin;
  const nowSec = params.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const exp = nowSec + 12 * 3600; // 12h validity (RFC 8292 max is 24h)

  const headerSegment = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8').toString(
    'base64url',
  );
  const payloadSegment = Buffer.from(
    JSON.stringify({
      aud: origin,
      exp,
      sub: params.subject,
    }),
    'utf8',
  ).toString('base64url');

  const signingInput = `${headerSegment}.${payloadSegment}`;
  const sig = sign('sha256', Buffer.from(signingInput, 'ascii'), {
    key: params.vapid.privateKeyPem,
    dsaEncoding: 'ieee-p1363',
  });

  const jwt = `${signingInput}.${toBase64Url(sig)}`;
  return `vapid t=${jwt}, k=${params.vapid.publicKey}`;
}

/**
 * Encrypts a UTF-8 Web Push payload according to RFC 8291 (`aes128gcm` content encoding).
 * Pure `node:crypto` implementation (zero external npm packages).
 */
export function encryptWebPushPayload(
  payloadUtf8: string,
  target: Pick<PushSubscriptionTarget, 'p256dh' | 'auth'>,
): Buffer {
  const uaPublic = decodeBase64Flexible(target.p256dh);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh public key (expected 65-byte uncompressed P-256 key)');
  }
  const authSecret = decodeBase64Flexible(target.auth);
  if (authSecret.length !== 16) {
    throw new Error('Invalid subscriber auth secret (expected 16 bytes)');
  }

  const payloadBytes = Buffer.from(payloadUtf8, 'utf8');
  if (payloadBytes.length > 3800) {
    throw new Error('Web Push payload exceeds safe 3800-byte budget');
  }

  // Ephemeral application-server P-256 keypair
  const asEcdh = createECDH('prime256v1');
  const asPublic = asEcdh.generateKeys(); // 65-byte uncompressed point
  const ecdhSecret = asEcdh.computeSecret(uaPublic); // 32 bytes

  // RFC 8291 §3.3 & §3.4: WebPush info + HKDF-SHA256 IKM derivation
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\x00', 'ascii'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  // RFC 8188 §2.2 & §2.3: Content-Encryption Key (16B) and Nonce (12B)
  const salt = randomBytes(16);
  const cekInfo = Buffer.from('Content-Encoding: aes128gcm\x00', 'ascii');
  const nonceInfo = Buffer.from('Content-Encoding: nonce\x00', 'ascii');
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, cekInfo, 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, nonceInfo, 12));

  // Single final record padded with 0x02 delimiter
  const recordPlaintext = Buffer.concat([payloadBytes, Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(recordPlaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // 86-byte aes128gcm header: salt(16) || rs(4, uint32BE=4096) || idlen(1, 65) || keyid(65)
  const header = Buffer.alloc(21 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, ciphertext, authTag]);
}

/**
 * User-Agent side RFC 8291 `aes128gcm` decryptor (used by unit tests to verify
 * full cryptographic interoperability with browser push decryptors).
 */
export function decryptWebPushPayloadForTest(params: {
  body: Buffer;
  uaPrivateKey: Buffer;
  uaPublicKey: Buffer;
  authSecret: Buffer;
}): string {
  const { body, uaPrivateKey, uaPublicKey, authSecret } = params;
  const salt = body.subarray(0, 16);
  const idLen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idLen);
  const encryptedWithTag = body.subarray(21 + idLen);
  const ciphertext = encryptedWithTag.subarray(0, encryptedWithTag.length - 16);
  const tag = encryptedWithTag.subarray(encryptedWithTag.length - 16);

  const uaEcdh = createECDH('prime256v1');
  uaEcdh.setPrivateKey(uaPrivateKey);
  const ecdhSecret = uaEcdh.computeSecret(asPublic);

  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\x00', 'ascii'),
    uaPublicKey,
    asPublic,
  ]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\x00', 'ascii'), 16),
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\x00', 'ascii'), 12),
  );

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  // Strip trailing zero padding up to the 0x02 record delimiter
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0x00) {
    end -= 1;
  }
  if (end < 0 || padded[end] !== 0x02) {
    throw new Error('Missing 0x02 aes128gcm record delimiter');
  }
  return padded.subarray(0, end).toString('utf8');
}
