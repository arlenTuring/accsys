import { createECDH, randomBytes, verify } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import manifest from '@/app/manifest';
import {
  classifyPushCategory,
  currentTaipeiHour,
  DEFAULT_PUSH_PREFERENCES,
  isWithinQuietHours,
  shouldDeliverPushForPreference,
} from '@/lib/push/service';
import {
  buildVapidAuthorizationHeader,
  decryptWebPushPayloadForTest,
  encryptWebPushPayload,
  generateVapidKeyPair,
  isAllowedWebPushEndpoint,
  vapidPublicKeyToKeyObject,
} from '@/lib/push/web-push-crypto';

describe('Web Push RFC 8291 (aes128gcm) & RFC 8292 (VAPID ES256)', () => {
  it('encrypts UTF-8 CJK push payload with RFC 8291 aes128gcm and decrypts cleanly on User-Agent side', () => {
    const uaEcdh = createECDH('prime256v1');
    const uaPublicKey = uaEcdh.generateKeys();
    const uaPrivateKey = uaEcdh.getPrivateKey();
    const authSecret = randomBytes(16);

    const originalJson = JSON.stringify({
      title: '【待簽核】PR-20261214-001',
      body: '自動駕駛系統部送出請購單（NT$ 128,000），輪到您簽核。',
      url: '/approvals',
      tag: 'accsys-PR-20261214-001',
      badgeCount: 3,
    });

    const encrypted = encryptWebPushPayload(originalJson, {
      p256dh: uaPublicKey.toString('base64url'),
      auth: authSecret.toString('base64url'),
    });

    // 86-byte header + plaintext + 1 delimiter + 16-byte GCM tag
    expect(encrypted.readUInt32BE(16)).toBe(4096);
    expect(encrypted.readUInt8(20)).toBe(65);

    const decrypted = decryptWebPushPayloadForTest({
      body: encrypted,
      uaPrivateKey,
      uaPublicKey,
      authSecret,
    });
    expect(decrypted).toBe(originalJson);
  });

  it('generates valid P-256 VAPID keys and signs verifiable ES256 Authorization headers for Apple & Google push gateways', () => {
    const vapid = generateVapidKeyPair();
    expect(vapid.publicKey.length).toBe(87);

    const endpoint = 'https://web.push.apple.com/QH7examplePushToken';
    const header = buildVapidAuthorizationHeader({
      endpoint,
      subject: 'mailto:no-reply@turing-drive.com',
      vapid,
      nowEpochSeconds: 1_800_000_000,
    });

    const match = /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(
      header,
    );
    expect(match).not.toBeNull();
    const [, signingInput, sigB64, pubB64] = match!;
    expect(pubB64).toBe(vapid.publicKey);

    const keyObj = vapidPublicKeyToKeyObject(pubB64);
    const isValid = verify(
      'sha256',
      Buffer.from(signingInput, 'ascii'),
      { key: keyObj, dsaEncoding: 'ieee-p1363' },
      Buffer.from(sigB64, 'base64url'),
    );
    expect(isValid).toBe(true);

    const claims = JSON.parse(
      Buffer.from(signingInput.split('.')[1], 'base64url').toString('utf8'),
    ) as { aud: string; exp: number; sub: string };
    expect(claims.aud).toBe('https://web.push.apple.com');
    expect(claims.sub).toBe('mailto:no-reply@turing-drive.com');
    expect(claims.exp).toBe(1_800_000_000 + 12 * 3600);
  });

  it('enforces strict SSRF allowlist on Web Push subscription endpoints', () => {
    expect(isAllowedWebPushEndpoint('https://fcm.googleapis.com/fcm/send/abc123')).toBe(true);
    expect(isAllowedWebPushEndpoint('https://web.push.apple.com/QD9xyz')).toBe(true);
    expect(
      isAllowedWebPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'),
    ).toBe(true);
    expect(isAllowedWebPushEndpoint('https://hk2p.notify.windows.com/w/?token=xyz')).toBe(true);

    // Block SSRF targets, plain HTTP, non-443 ports, and unknown hosts
    expect(isAllowedWebPushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isAllowedWebPushEndpoint('https://127.0.0.1/push')).toBe(false);
    expect(isAllowedWebPushEndpoint('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedWebPushEndpoint('https://fcm.googleapis.com:8443/fcm/send/abc')).toBe(false);
    expect(isAllowedWebPushEndpoint('https://attacker.example.com/push')).toBe(false);
  });
});

describe('Anti-spam user push preferences & Taipei quiet hours', () => {
  it('respects master opt-out switch, category filter, and overnight quiet hours (20:00–08:00 Taipei)', () => {
    // Default is disabled (strict opt-in)
    expect(
      shouldDeliverPushForPreference(DEFAULT_PUSH_PREFERENCES, 'action_required', 10),
    ).toEqual({ deliver: false, reason: 'disabled_by_user' });

    const enabledPref = {
      ...DEFAULT_PUSH_PREFERENCES,
      enabled: true,
    };

    // During Taipei work hours (10:00), actionable approvals deliver, FYI general updates stay muted
    expect(
      shouldDeliverPushForPreference(enabledPref, classifyPushCategory('approval_requested'), 10),
    ).toEqual({ deliver: true });
    expect(
      shouldDeliverPushForPreference(enabledPref, classifyPushCategory('request_returned'), 14),
    ).toEqual({ deliver: true });
    expect(
      shouldDeliverPushForPreference(enabledPref, classifyPushCategory('request_approved'), 10),
    ).toEqual({ deliver: false, reason: 'category_muted' });

    // During Taipei overnight quiet hours (20:00 -> 08:00), even actionable items stay silent on phone
    expect(isWithinQuietHours(20, 20, 8)).toBe(true);
    expect(isWithinQuietHours(23, 20, 8)).toBe(true);
    expect(isWithinQuietHours(2, 20, 8)).toBe(true);
    expect(isWithinQuietHours(7, 20, 8)).toBe(true);
    expect(isWithinQuietHours(8, 20, 8)).toBe(false);
    expect(isWithinQuietHours(19, 20, 8)).toBe(false);

    expect(
      shouldDeliverPushForPreference(enabledPref, 'action_required', 22),
    ).toEqual({ deliver: false, reason: 'quiet_hours' });
    expect(
      shouldDeliverPushForPreference(enabledPref, 'action_required', 3),
    ).toEqual({ deliver: false, reason: 'quiet_hours' });
  });

  it('computes Taipei hour (UTC+8) deterministically', () => {
    // 2026-12-14T13:30:00Z = 21:30 Taipei
    expect(currentTaipeiHour(new Date('2026-12-14T13:30:00Z'))).toBe(21);
  });
});

describe('PWA Web App Manifest & Icons', () => {
  it('exposes standalone display mode and verified square/maskable PNG icons', () => {
    const m = manifest();
    expect(m.display).toBe('standalone');
    expect(m.start_url).toBe('/tools/ai-chat');
    expect(m.icons?.length).toBeGreaterThanOrEqual(3);
    for (const icon of m.icons ?? []) {
      const rel = icon.src.replace(/^\//, '');
      expect(existsSync(path.join(process.cwd(), 'public', rel))).toBe(true);
    }
    expect(existsSync(path.join(process.cwd(), 'public', 'sw.js'))).toBe(true);
    expect(existsSync(path.join(process.cwd(), 'public', 'apple-touch-icon.png'))).toBe(true);
  });
});
