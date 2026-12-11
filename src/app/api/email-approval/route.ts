import { NextResponse, type NextRequest } from 'next/server';
import { submitEmailApprovalDecision } from '@/app/email-approval/actions';
import { isSameOriginRequest } from '@/lib/auth/http';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
};

function resolveExpectedOrigin(request: NextRequest): string {
  const configured = process.env.APP_ORIGIN?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      // fall back to request origin
    }
  }
  return request.nextUrl.origin;
}

export async function POST(request: NextRequest) {
  // SEC-08: 僅接受同網域請求，移除跨站憑證反射 CORS 標頭
  if (!isSameOriginRequest(request, resolveExpectedOrigin(request))) {
    return NextResponse.json(
      { ok: false, error: 'forbidden_cross_origin' },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const { checkFeatureEnabledForPath } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureEnabledForPath('/api/email-approval');
  if (!gate.ok) {
    return NextResponse.json(
      { ok: false, error: gate.error },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }
  try {
    let token = '';
    let decision: 'approve' | 'return' = 'approve';
    let reason: string | undefined;

    const contentType = request.headers.get('content-type') || '';
    if (
      contentType.includes('multipart/form-data') ||
      contentType.includes('application/x-www-form-urlencoded')
    ) {
      const formData = await request.formData();
      token = String(formData.get('token') ?? '');
      decision = formData.get('decision') === 'return' ? 'return' : 'approve';
      const rawReason = formData.get('reason');
      reason = typeof rawReason === 'string' ? rawReason : undefined;
    } else {
      const body = (await request.json().catch(() => ({}))) as {
        token?: string;
        decision?: 'approve' | 'return';
        reason?: string;
      };
      token = typeof body.token === 'string' ? body.token : '';
      decision = body.decision === 'return' ? 'return' : 'approve';
      reason = typeof body.reason === 'string' ? body.reason : undefined;
    }

    const result = await submitEmailApprovalDecision({
      token,
      decision,
      confirmedDetails: true,
      reason,
    });

    return NextResponse.json(result, {
      status: result.ok ? 200 : result.versionChanged ? 409 : 400,
      headers: NO_STORE_HEADERS,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : '簽核 API 發生未預期錯誤',
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
