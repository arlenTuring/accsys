import { and, eq, inArray } from 'drizzle-orm';
import { resolveLauncherHref } from '@/lib/ai-chat/launcher-events';
import { getDb } from '@/lib/db';
import {
  employeePushPreferences,
  employees,
  notifications,
  systemVapidKeys,
  webPushSubscriptions,
} from '@/lib/db/schema';
import {
  buildVapidAuthorizationHeader,
  encryptWebPushPayload,
  generateVapidKeyPair,
  isAllowedWebPushEndpoint,
  type VapidKeyPair,
} from '@/lib/push/web-push-crypto';
import { decryptCredential, encryptCredential } from '@/lib/security/credential-crypto';

export type PushCategory = 'action_required' | 'general_update';

export type PushPreferenceSnapshot = {
  enabled: boolean;
  notifyActionRequired: boolean;
  notifyGeneralUpdates: boolean;
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
};

export type SubscribedDeviceSummary = {
  id: string;
  endpoint: string;
  deviceLabel: string;
  active: boolean;
  lastSuccessAt: string | null;
  updatedAt: string;
};

export const DEFAULT_PUSH_PREFERENCES: PushPreferenceSnapshot = {
  enabled: false,
  notifyActionRequired: true,
  notifyGeneralUpdates: false,
  quietHoursEnabled: true,
  quietStartHour: 20,
  quietEndHour: 8,
};

/** Computes current hour (0..23) in Asia/Taipei (UTC+8, no DST). */
export function currentTaipeiHour(now: Date = new Date()): number {
  const taipeiMs = now.getTime() + 8 * 3600_000;
  const hour = Math.floor(taipeiMs / 3600_000) % 24;
  return (hour + 24) % 24;
}

/** Checks whether `hour` (0..23) falls inside `[startHour, endHour)` (supports overnight wrap e.g. 20 -> 8). */
export function isWithinQuietHours(hour: number, startHour: number, endHour: number): boolean {
  if (startHour === endHour) return false;
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  return hour >= startHour || hour < endHour;
}

export function classifyPushCategory(type?: string): PushCategory {
  if (
    type === 'approval_requested' ||
    type === 'request_returned' ||
    type === 'seal_requested'
  ) {
    return 'action_required';
  }
  return 'general_update';
}

export function shouldDeliverPushForPreference(
  pref: PushPreferenceSnapshot | null | undefined,
  category: PushCategory,
  taipeiHour: number,
  options?: { bypassQuietHours?: boolean },
): { deliver: boolean; reason?: 'disabled_by_user' | 'category_muted' | 'quiet_hours' } {
  if (!pref || !pref.enabled) {
    return { deliver: false, reason: 'disabled_by_user' };
  }
  if (category === 'action_required' && !pref.notifyActionRequired) {
    return { deliver: false, reason: 'category_muted' };
  }
  if (category === 'general_update' && !pref.notifyGeneralUpdates) {
    return { deliver: false, reason: 'category_muted' };
  }
  if (
    !options?.bypassQuietHours &&
    pref.quietHoursEnabled &&
    isWithinQuietHours(taipeiHour, pref.quietStartHour, pref.quietEndHour)
  ) {
    return { deliver: false, reason: 'quiet_hours' };
  }
  return { deliver: true };
}

let cachedVapid: VapidKeyPair | null = null;

function vapidSubject(): string {
  const configured = process.env.WEB_PUSH_VAPID_SUBJECT?.trim();
  if (configured && (configured.startsWith('mailto:') || configured.startsWith('https://'))) {
    return configured;
  }
  return 'mailto:no-reply@turing-drive.com';
}

export async function getOrCreateSystemVapidKeys(): Promise<VapidKeyPair> {
  if (cachedVapid) return cachedVapid;

  const envPub = process.env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.WEB_PUSH_VAPID_PRIVATE_KEY_PEM?.trim();
  if (envPub && envPriv) {
    cachedVapid = { publicKey: envPub, privateKeyPem: envPriv };
    return cachedVapid;
  }

  const db = getDb();
  const existing = await db
    .select()
    .from(systemVapidKeys)
    .where(eq(systemVapidKeys.code, 'default'))
    .limit(1);

  if (existing[0]) {
    const privateKeyPem = decryptCredential(existing[0].encryptedPrivateKey, {
      purpose: 'web-push',
      aad: 'system-vapid:default',
    });
    if (privateKeyPem) {
      const pair: VapidKeyPair = {
        publicKey: existing[0].publicKey,
        privateKeyPem,
      };
      cachedVapid = pair;
      return pair;
    }
  }

  const generated = generateVapidKeyPair();
  const encryptedPrivateKey = encryptCredential(generated.privateKeyPem, {
    purpose: 'web-push',
    aad: 'system-vapid:default',
  });

  await db
    .insert(systemVapidKeys)
    .values({
      code: 'default',
      publicKey: generated.publicKey,
      encryptedPrivateKey,
    })
    .onConflictDoUpdate({
      target: systemVapidKeys.code,
      set: {
        publicKey: generated.publicKey,
        encryptedPrivateKey,
        updatedAt: new Date(),
      },
    });

  const reloaded = await db
    .select()
    .from(systemVapidKeys)
    .where(eq(systemVapidKeys.code, 'default'))
    .limit(1);

  const reloadedPriv = reloaded[0]
    ? decryptCredential(reloaded[0].encryptedPrivateKey, {
        purpose: 'web-push',
        aad: 'system-vapid:default',
      })
    : null;

  if (!reloaded[0] || !reloadedPriv) {
    throw new Error('Failed to initialize system VAPID keys');
  }

  const pair: VapidKeyPair = {
    publicKey: reloaded[0].publicKey,
    privateKeyPem: reloadedPriv,
  };
  cachedVapid = pair;
  return pair;
}

export async function getEmployeePushState(employeeId: string): Promise<{
  vapidPublicKey: string;
  preferences: PushPreferenceSnapshot;
  devices: SubscribedDeviceSummary[];
}> {
  const db = getDb();
  const [vapid, prefRows, deviceRows] = await Promise.all([
    getOrCreateSystemVapidKeys(),
    db
      .select()
      .from(employeePushPreferences)
      .where(eq(employeePushPreferences.employeeId, employeeId))
      .limit(1),
    db
      .select()
      .from(webPushSubscriptions)
      .where(
        and(
          eq(webPushSubscriptions.employeeId, employeeId),
          eq(webPushSubscriptions.active, true),
        ),
      ),
  ]);

  const prefRow = prefRows[0];
  const preferences: PushPreferenceSnapshot = prefRow
    ? {
        enabled: prefRow.enabled,
        notifyActionRequired: prefRow.notifyActionRequired,
        notifyGeneralUpdates: prefRow.notifyGeneralUpdates,
        quietHoursEnabled: prefRow.quietHoursEnabled,
        quietStartHour: prefRow.quietStartHour,
        quietEndHour: prefRow.quietEndHour,
      }
    : { ...DEFAULT_PUSH_PREFERENCES };

  return {
    vapidPublicKey: vapid.publicKey,
    preferences,
    devices: deviceRows.map((d) => ({
      id: d.id,
      endpoint: d.endpoint,
      deviceLabel: d.deviceLabel || '已啟用裝置',
      active: d.active,
      lastSuccessAt: d.lastSuccessAt ? d.lastSuccessAt.toISOString() : null,
      updatedAt: d.updatedAt.toISOString(),
    })),
  };
}

function sanitizeDeviceLabel(raw: string | undefined): string {
  const cleaned = (raw ?? '').replace(/[\u0000-\u001F\u007F<>]/g, '').trim();
  return cleaned.slice(0, 64) || '行動／桌面裝置';
}

export async function subscribeEmployeeDevice(
  employeeId: string,
  input: {
    endpoint: string;
    p256dh: string;
    auth: string;
    deviceLabel?: string;
  },
): Promise<void> {
  const endpoint = input.endpoint.trim();
  if (!isAllowedWebPushEndpoint(endpoint)) {
    throw new Error('不支援或非官方安全的推播服務端點（Push Endpoint）');
  }
  const p256dh = input.p256dh.trim();
  const auth = input.auth.trim();
  if (p256dh.length < 80 || p256dh.length > 140 || auth.length < 16 || auth.length > 64) {
    throw new Error('推播金鑰格式不正確');
  }

  const encryptedAuth = encryptCredential(auth, {
    purpose: 'web-push',
    aad: `push-sub:${employeeId}`,
  });
  const deviceLabel = sanitizeDeviceLabel(input.deviceLabel);

  await getDb().transaction(async (tx) => {
    await tx
      .insert(webPushSubscriptions)
      .values({
        employeeId,
        endpoint,
        p256dh,
        encryptedAuth,
        deviceLabel,
        active: true,
        failureCount: 0,
      })
      .onConflictDoUpdate({
        target: webPushSubscriptions.endpoint,
        set: {
          employeeId,
          p256dh,
          encryptedAuth,
          deviceLabel,
          active: true,
          failureCount: 0,
          updatedAt: new Date(),
        },
      });

    await tx
      .insert(employeePushPreferences)
      .values({
        employeeId,
        enabled: true,
        notifyActionRequired: true,
        notifyGeneralUpdates: false,
        quietHoursEnabled: true,
        quietStartHour: 20,
        quietEndHour: 8,
      })
      .onConflictDoUpdate({
        target: employeePushPreferences.employeeId,
        set: {
          enabled: true,
          updatedAt: new Date(),
        },
      });
  });
}

export async function unsubscribeEmployeeDevice(
  employeeId: string,
  endpoint: string,
  options?: { disableMasterIfLastDevice?: boolean },
): Promise<void> {
  const cleanEndpoint = endpoint.trim();
  await getDb().transaction(async (tx) => {
    if (cleanEndpoint) {
      await tx
        .delete(webPushSubscriptions)
        .where(
          and(
            eq(webPushSubscriptions.employeeId, employeeId),
            eq(webPushSubscriptions.endpoint, cleanEndpoint),
          ),
        );
    }
    if (options?.disableMasterIfLastDevice !== false) {
      const remaining = await tx
        .select({ id: webPushSubscriptions.id })
        .from(webPushSubscriptions)
        .where(
          and(
            eq(webPushSubscriptions.employeeId, employeeId),
            eq(webPushSubscriptions.active, true),
          ),
        )
        .limit(1);
      if (remaining.length === 0) {
        await tx
          .insert(employeePushPreferences)
          .values({
            employeeId,
            ...DEFAULT_PUSH_PREFERENCES,
            enabled: false,
          })
          .onConflictDoUpdate({
            target: employeePushPreferences.employeeId,
            set: {
              enabled: false,
              updatedAt: new Date(),
            },
          });
      }
    }
  });
}

/** Immediate 1-tap "turn off everything": disables master flag and wipes all push endpoints for this user. */
export async function disableAllEmployeePush(employeeId: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    await tx
      .delete(webPushSubscriptions)
      .where(eq(webPushSubscriptions.employeeId, employeeId));

    await tx
      .insert(employeePushPreferences)
      .values({
        employeeId,
        ...DEFAULT_PUSH_PREFERENCES,
        enabled: false,
      })
      .onConflictDoUpdate({
        target: employeePushPreferences.employeeId,
        set: {
          enabled: false,
          updatedAt: new Date(),
        },
      });
  });
}

export async function updateEmployeePushPreferences(
  employeeId: string,
  patch: Partial<PushPreferenceSnapshot>,
): Promise<PushPreferenceSnapshot> {
  const clampHour = (v: number | undefined, fallback: number) => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 23) return fallback;
    return v;
  };

  const db = getDb();
  const existing = await db
    .select()
    .from(employeePushPreferences)
    .where(eq(employeePushPreferences.employeeId, employeeId))
    .limit(1);

  const cur = existing[0] ?? DEFAULT_PUSH_PREFERENCES;
  const next: PushPreferenceSnapshot = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
    notifyActionRequired:
      typeof patch.notifyActionRequired === 'boolean'
        ? patch.notifyActionRequired
        : cur.notifyActionRequired,
    notifyGeneralUpdates:
      typeof patch.notifyGeneralUpdates === 'boolean'
        ? patch.notifyGeneralUpdates
        : cur.notifyGeneralUpdates,
    quietHoursEnabled:
      typeof patch.quietHoursEnabled === 'boolean'
        ? patch.quietHoursEnabled
        : cur.quietHoursEnabled,
    quietStartHour: clampHour(patch.quietStartHour, cur.quietStartHour),
    quietEndHour: clampHour(patch.quietEndHour, cur.quietEndHour),
  };

  await db
    .insert(employeePushPreferences)
    .values({
      employeeId,
      ...next,
    })
    .onConflictDoUpdate({
      target: employeePushPreferences.employeeId,
      set: {
        ...next,
        updatedAt: new Date(),
      },
    });

  return next;
}

export type OutboundPushMessage = {
  recipientEmployeeId: string;
  title: string;
  body: string;
  type?: string;
  formType?: string;
  formId?: string;
  caseNumber?: string;
  url?: string;
};

async function sendRawEncryptedPush(params: {
  subscriptionId: string;
  employeeId: string;
  endpoint: string;
  p256dh: string;
  encryptedAuth: string;
  payloadJson: string;
  urgency: 'high' | 'normal';
  vapid: VapidKeyPair;
}): Promise<boolean> {
  if (!isAllowedWebPushEndpoint(params.endpoint)) {
    return false;
  }
  let authPlain: string | null;
  try {
    authPlain = decryptCredential(params.encryptedAuth, {
      purpose: 'web-push',
      aad: `push-sub:${params.employeeId}`,
    });
  } catch {
    return false;
  }
  if (!authPlain) {
    return false;
  }

  const encryptedBody = encryptWebPushPayload(params.payloadJson, {
    p256dh: params.p256dh,
    auth: authPlain,
  });
  const authorization = buildVapidAuthorizationHeader({
    endpoint: params.endpoint,
    subject: vapidSubject(),
    vapid: params.vapid,
  });

  const res = await fetch(params.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      'Content-Length': String(encryptedBody.length),
      TTL: '86400',
      Urgency: params.urgency,
    },
    body: new Uint8Array(encryptedBody),
    signal: AbortSignal.timeout(6000),
  });

  const db = getDb();
  if (res.status === 404 || res.status === 410) {
    // User uninstalled PWA or revoked browser push permission — prune immediately
    await db
      .delete(webPushSubscriptions)
      .where(eq(webPushSubscriptions.id, params.subscriptionId));
    return false;
  }

  if (!res.ok) {
    await db
      .update(webPushSubscriptions)
      .set({
        failureCount: 1,
        updatedAt: new Date(),
      })
      .where(eq(webPushSubscriptions.id, params.subscriptionId));
    return false;
  }

  await db
    .update(webPushSubscriptions)
    .set({
      failureCount: 0,
      lastSuccessAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(webPushSubscriptions.id, params.subscriptionId));
  return true;
}

/**
 * Best-effort post-commit Web Push dispatcher.
 * Enforces every user's master opt-out switch, category filter, and Taipei quiet hours.
 * Never throws so business transactions are never disrupted by push gateway errors.
 */
export async function deliverWebPushNotifications(
  messages: OutboundPushMessage[],
  options?: { bypassQuietHours?: boolean },
): Promise<{ attempted: number; delivered: number }> {
  if (messages.length === 0) return { attempted: 0, delivered: 0 };

  try {
    const db = getDb();
    if (!db || typeof db.select !== 'function') {
      return { attempted: 0, delivered: 0 };
    }
    const recipientIds = [...new Set(messages.map((m) => m.recipientEmployeeId))];

    const [activeEmployees, prefRows, subRows] = await Promise.all([
      db
        .select({ id: employees.id })
        .from(employees)
        .where(and(inArray(employees.id, recipientIds), eq(employees.accessEnabled, true))),
      db
        .select()
        .from(employeePushPreferences)
        .where(inArray(employeePushPreferences.employeeId, recipientIds)),
      db
        .select()
        .from(webPushSubscriptions)
        .where(
          and(
            inArray(webPushSubscriptions.employeeId, recipientIds),
            eq(webPushSubscriptions.active, true),
          ),
        ),
    ]);

    if (subRows.length === 0) return { attempted: 0, delivered: 0 };

    const activeEmpSet = new Set(activeEmployees.map((e) => e.id));
    const prefByEmp = new Map(
      prefRows.map((p) => [
        p.employeeId,
        {
          enabled: p.enabled,
          notifyActionRequired: p.notifyActionRequired,
          notifyGeneralUpdates: p.notifyGeneralUpdates,
          quietHoursEnabled: p.quietHoursEnabled,
          quietStartHour: p.quietStartHour,
          quietEndHour: p.quietEndHour,
        } satisfies PushPreferenceSnapshot,
      ]),
    );
    const subsByEmp = new Map<string, typeof subRows>();
    for (const s of subRows) {
      const list = subsByEmp.get(s.employeeId) ?? [];
      list.push(s);
      subsByEmp.set(s.employeeId, list);
    }

    const vapid = await getOrCreateSystemVapidKeys();
    const taipeiHour = currentTaipeiHour();

    // Count unread notifications per recipient for app icon badge
    const unreadRows = await db
      .select({
        employeeId: notifications.recipientEmployeeId,
      })
      .from(notifications)
      .where(
        and(
          inArray(notifications.recipientEmployeeId, recipientIds),
          eq(notifications.isRead, false),
        ),
      );
    const unreadCountByEmp = new Map<string, number>();
    for (const r of unreadRows) {
      unreadCountByEmp.set(r.employeeId, (unreadCountByEmp.get(r.employeeId) ?? 0) + 1);
    }

    const tasks: Promise<boolean>[] = [];
    for (const msg of messages) {
      if (!activeEmpSet.has(msg.recipientEmployeeId)) continue;
      const subs = subsByEmp.get(msg.recipientEmployeeId);
      if (!subs || subs.length === 0) continue;

      const category = classifyPushCategory(msg.type);
      const pref = prefByEmp.get(msg.recipientEmployeeId);
      const decision = shouldDeliverPushForPreference(pref, category, taipeiHour, options);
      if (!decision.deliver) continue;

      const targetUrl =
        msg.url ||
        (msg.formType && msg.formId
          ? resolveLauncherHref(msg.formType, msg.formId, msg.body)
          : '/approvals');

      const payloadJson = JSON.stringify({
        title: msg.title.slice(0, 120),
        body: msg.body.slice(0, 240),
        url: targetUrl,
        tag: msg.caseNumber ? `accsys-${msg.caseNumber}` : 'accsys-notification',
        badgeCount: unreadCountByEmp.get(msg.recipientEmployeeId) ?? 1,
      });

      const urgency = category === 'action_required' ? 'high' : 'normal';
      for (const sub of subs) {
        tasks.push(
          sendRawEncryptedPush({
            subscriptionId: sub.id,
            employeeId: sub.employeeId,
            endpoint: sub.endpoint,
            p256dh: sub.p256dh,
            encryptedAuth: sub.encryptedAuth,
            payloadJson,
            urgency,
            vapid,
          }).catch(() => false),
        );
      }
    }

    if (tasks.length === 0) return { attempted: 0, delivered: 0 };
    const outcomes = await Promise.all(tasks);
    return {
      attempted: tasks.length,
      delivered: outcomes.filter(Boolean).length,
    };
  } catch (err) {
    console.error('[web-push] dispatch failed (non-fatal):', err instanceof Error ? err.message : err);
    return { attempted: 0, delivered: 0 };
  }
}

export async function sendTestPushToEmployee(
  employeeId: string,
): Promise<{ attempted: number; delivered: number }> {
  const db = getDb();
  const subs = await db
    .select()
    .from(webPushSubscriptions)
    .where(
      and(
        eq(webPushSubscriptions.employeeId, employeeId),
        eq(webPushSubscriptions.active, true),
      ),
    );
  if (subs.length === 0) {
    return { attempted: 0, delivered: 0 };
  }
  const vapid = await getOrCreateSystemVapidKeys();
  const payloadJson = JSON.stringify({
    title: '【ACCSYS 推播測試】通知連線正常',
    body: '您的手機／桌面裝置已可即時接收簽核待辦提醒；若不想被打擾，隨時可於個人頭像或通知中心一鍵關閉。',
    url: '/notifications',
    tag: 'accsys-test-push',
    badgeCount: 1,
  });
  const outcomes = await Promise.all(
    subs.map((sub) =>
      sendRawEncryptedPush({
        subscriptionId: sub.id,
        employeeId: sub.employeeId,
        endpoint: sub.endpoint,
        p256dh: sub.p256dh,
        encryptedAuth: sub.encryptedAuth,
        payloadJson,
        urgency: 'high',
        vapid,
      }).catch(() => false),
    ),
  );
  return {
    attempted: subs.length,
    delivered: outcomes.filter(Boolean).length,
  };
}
