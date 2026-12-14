import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  sendLiveSessionInput,
  startLiveBidiSession,
  type LiveClientEvent,
} from '@/lib/ai-chat/live-bidi';
import { assertAiChatMessageRate } from '@/lib/ai-chat/limits';
import type { Locale } from '@/lib/i18n/messages';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type StartLiveBody = {
  conversationId?: string | null;
  targetDraftId?: string | null;
  locale?: Locale;
  source?: 'page' | 'floating';
};

export async function POST(request: Request) {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return new Response(JSON.stringify({ ok: false, error: '請先登入。' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: StartLiveBody = {};
  try {
    body = (await request.json()) as StartLiveBody;
  } catch {
    body = {};
  }

  const { getSystemFeatureFlags } = await import('@/lib/feature-flags/service');
  const featureFlags = await getSystemFeatureFlags();
  const requiresFloating = body.source === 'floating';
  if (requiresFloating ? !featureFlags.global_floating_assistant : !featureFlags.ai_chat) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: requiresFloating
          ? '全域懸浮小幫手目前為關閉狀態。'
          : 'AI 助手模組目前為關閉狀態。',
      }),
      { status: 403, headers: { 'Content-Type': 'application/json' } }
    );
  }

  try {
    await assertAiChatMessageRate(employee.id);
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: '操作過於頻繁，請稍後再試。' }),
      { status: 429, headers: { 'Content-Type': 'application/json' } }
    );
  }

  const headerLocale = request.headers.get('x-accsys-locale');
  const locale: Locale =
    body.locale === 'en' || body.locale === 'ja' || body.locale === 'zh-Hant'
      ? body.locale
      : headerLocale === 'en' || headerLocale === 'ja' || headerLocale === 'zh-Hant'
        ? headerLocale
        : 'zh-Hant';

  const encoder = new TextEncoder();
  let activeSessionId: string | null = null;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let streamClosed = false;

      // Immediately flush an SSE comment preamble so HTTP 200 headers and stream open
      // reach the browser in <10ms through reverse proxies (Nginx / HTTP2).
      try {
        controller.enqueue(encoder.encode(': live-stream-open\n\n'));
      } catch {
        streamClosed = true;
      }

      const send = (ev: LiveClientEvent) => {
        if (streamClosed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
        } catch {
          streamClosed = true;
        }
        if (ev.type === 'closed' || ev.type === 'fallback_handsfree') {
          closeStream();
        }
      };

      const heartbeat = setInterval(() => {
        send({ type: 'heartbeat', at: Date.now() });
      }, 15_000);

      function closeStream() {
        if (streamClosed) return;
        streamClosed = true;
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }

      request.signal.addEventListener(
        'abort',
        () => {
          if (activeSessionId) {
            sendLiveSessionInput(employee.id, { sessionId: activeSessionId, kind: 'close' });
          }
          closeStream();
        },
        { once: true }
      );

      const started = await startLiveBidiSession({
        employee,
        conversationId: body.conversationId,
        targetDraftId: body.targetDraftId,
        locale,
        emit: send,
        signal: request.signal,
      });

      if (!started.ok) {
        send({
          type: 'fallback_handsfree',
          reason: started.reason,
          conversationId: started.conversationId,
        });
        return;
      }

      activeSessionId = started.sessionId;
    },
    cancel() {
      if (activeSessionId) {
        sendLiveSessionInput(employee.id, { sessionId: activeSessionId, kind: 'close' });
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
