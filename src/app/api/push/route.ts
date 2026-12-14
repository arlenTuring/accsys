import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { noStore } from '@/lib/auth/http';
import {
  disableAllEmployeePush,
  getEmployeePushState,
  sendTestPushToEmployee,
  subscribeEmployeeDevice,
  unsubscribeEmployeeDevice,
  updateEmployeePushPreferences,
} from '@/lib/push/service';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

export async function GET() {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return noStore(NextResponse.json({ ok: false, error: 'unauthenticated' }, { status: 401 }));
  }

  const state = await getEmployeePushState(employee.id);
  return noStore(
    NextResponse.json({
      ok: true,
      ...state,
    }),
  );
}

export async function POST(request: NextRequest) {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return noStore(NextResponse.json({ ok: false, error: 'unauthenticated' }, { status: 401 }));
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return noStore(NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 }));
  }

  const action = typeof body.action === 'string' ? body.action : '';

  try {
    if (action === 'subscribe') {
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
      const p256dh = typeof body.p256dh === 'string' ? body.p256dh : '';
      const auth = typeof body.auth === 'string' ? body.auth : '';
      const deviceLabel = typeof body.deviceLabel === 'string' ? body.deviceLabel : undefined;

      await subscribeEmployeeDevice(employee.id, {
        endpoint,
        p256dh,
        auth,
        deviceLabel,
      });
      const state = await getEmployeePushState(employee.id);
      return noStore(NextResponse.json({ ok: true, ...state }));
    }

    if (action === 'unsubscribe') {
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
      await unsubscribeEmployeeDevice(employee.id, endpoint);
      const state = await getEmployeePushState(employee.id);
      return noStore(NextResponse.json({ ok: true, ...state }));
    }

    if (action === 'disable_all') {
      await disableAllEmployeePush(employee.id);
      const state = await getEmployeePushState(employee.id);
      return noStore(NextResponse.json({ ok: true, ...state }));
    }

    if (action === 'test') {
      const rl = await hitRateLimit(
        `push-test:${employee.id}`,
        RATE_LIMITS.pushTestPerEmployee,
      );
      if (!rl.allowed) {
        return noStore(
          NextResponse.json(
            { ok: false, error: '測試推播發送過於頻繁，請稍候再試。' },
            { status: 429 },
          ),
        );
      }
      const result = await sendTestPushToEmployee(employee.id);
      return noStore(NextResponse.json({ ok: true, ...result }));
    }

    return noStore(NextResponse.json({ ok: false, error: 'unknown_action' }, { status: 400 }));
  } catch (err) {
    return noStore(
      NextResponse.json(
        {
          ok: false,
          error: err instanceof Error ? err.message : '推播設定更新失敗',
        },
        { status: 400 },
      ),
    );
  }
}

export async function PATCH(request: NextRequest) {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return noStore(NextResponse.json({ ok: false, error: 'unauthenticated' }, { status: 401 }));
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return noStore(NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 }));
  }

  await updateEmployeePushPreferences(employee.id, {
    enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
    notifyActionRequired:
      typeof body.notifyActionRequired === 'boolean' ? body.notifyActionRequired : undefined,
    notifyGeneralUpdates:
      typeof body.notifyGeneralUpdates === 'boolean' ? body.notifyGeneralUpdates : undefined,
    quietHoursEnabled:
      typeof body.quietHoursEnabled === 'boolean' ? body.quietHoursEnabled : undefined,
    quietStartHour: typeof body.quietStartHour === 'number' ? body.quietStartHour : undefined,
    quietEndHour: typeof body.quietEndHour === 'number' ? body.quietEndHour : undefined,
  });

  const state = await getEmployeePushState(employee.id);
  return noStore(NextResponse.json({ ok: true, ...state }));
}
