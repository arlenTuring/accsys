import { NextResponse } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  sendLiveSessionInput,
  type LiveSessionInputPayload,
} from '@/lib/ai-chat/live-bidi';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return NextResponse.json({ ok: false, error: 'unauthenticated' }, { status: 401 });
  }

  let body: LiveSessionInputPayload;
  try {
    body = (await request.json()) as LiveSessionInputPayload;
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }

  if (!body || typeof body.sessionId !== 'string' || !body.sessionId) {
    return NextResponse.json({ ok: false, error: 'missing_session_id' }, { status: 400 });
  }

  const res = sendLiveSessionInput(employee.id, body);
  if (!res.ok) {
    const status = res.error === 'session_not_found' || res.error === 'session_closed' ? 404 : 400;
    return NextResponse.json(res, { status });
  }
  return NextResponse.json({ ok: true });
}
