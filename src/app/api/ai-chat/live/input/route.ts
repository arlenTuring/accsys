import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { isSameOriginRequest } from '@/lib/auth/http';
import {
  sendLiveSessionInput,
  type LiveSessionInputPayload,
} from '@/lib/ai-chat/live-bidi';
import { getSystemFeatureFlags } from '@/lib/feature-flags/service';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** SEC-12: Maximum HTTP payload size (512 KB) for a single live audio/text frame. */
const MAX_LIVE_INPUT_BODY_BYTES = 512 * 1024;

function resolveExpectedOrigin(request: Request): string {
  const configured = process.env.APP_ORIGIN?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      // fall through
    }
  }
  return new URL(request.url).origin;
}

export async function POST(request: NextRequest) {
  // SEC-08 & SEC-12: Enforce same-origin request check
  if (!isSameOriginRequest(request, resolveExpectedOrigin(request))) {
    return NextResponse.json({ ok: false, error: 'forbidden_cross_origin' }, { status: 403 });
  }

  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_LIVE_INPUT_BODY_BYTES) {
      return NextResponse.json({ ok: false, error: 'payload_too_large' }, { status: 413 });
    }
  }

  const [employee, featureFlags] = await Promise.all([
    getCurrentEmployee(),
    getSystemFeatureFlags(),
  ]);
  if (!employee) {
    return NextResponse.json({ ok: false, error: 'unauthenticated' }, { status: 401 });
  }

  // SEC-12: Enforce AI feature flags (ai_chat or global_floating_assistant must be enabled)
  if (!featureFlags.ai_chat && !featureFlags.global_floating_assistant) {
    return NextResponse.json(
      { ok: false, error: 'feature_disabled' },
      { status: 403 }
    );
  }

  // SEC-12: Per-employee streaming chunk rate limit
  const rate = await hitRateLimit(
    `live_voice_input:${employee.id}`,
    RATE_LIMITS.liveVoiceInputPerEmployee
  );
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429 });
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_body' }, { status: 400 });
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_LIVE_INPUT_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: 'payload_too_large' }, { status: 413 });
  }

  let body: LiveSessionInputPayload;
  try {
    body = JSON.parse(rawText) as LiveSessionInputPayload;
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }

  if (!body || typeof body.sessionId !== 'string' || !body.sessionId || body.sessionId.length > 128) {
    return NextResponse.json({ ok: false, error: 'missing_session_id' }, { status: 400 });
  }

  const res = sendLiveSessionInput(employee.id, body);
  if (!res.ok) {
    const status = res.error === 'session_not_found' || res.error === 'session_closed' ? 404 : 400;
    return NextResponse.json(res, { status });
  }
  return NextResponse.json({ ok: true });
}
