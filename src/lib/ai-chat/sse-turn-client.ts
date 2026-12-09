import type { ChatProgressStep } from './progress';
import type { AiChatActionResult } from './turn';
import { getClientActiveLocale } from '@/lib/i18n/context';

export type StreamTurnRequestBody = {
  message: string;
  clientMessageId: string;
  conversationId: string;
  stagedAttachmentIds?: string[];
  targetDraftId?: string;
  replyToMessageId?: string;
  locale?: string;
  pagePath?: string | null;
  pageTitle?: string | null;
  source?: 'page' | 'floating';
};

export type StreamTurnCallbacks = {
  onStep?: (step: ChatProgressStep) => void;
  onTextDelta?: (delta: string, snapshot: string, round: number) => void;
  signal?: AbortSignal;
};

/**
 * Shared SSE turn client for both `/tools/ai-chat` and `GlobalAssistant`,
 * streaming thinking/tool timeline steps AND real-time token deltas (`text_delta`).
 */
export async function streamAssistantTurnClient(
  body: StreamTurnRequestBody,
  callbacks: StreamTurnCallbacks = {}
): Promise<AiChatActionResult> {
  const activeLocale = getClientActiveLocale(
    body.locale === 'en' || body.locale === 'ja' || body.locale === 'zh-Hant'
      ? body.locale
      : 'zh-Hant'
  );

  let res: Response;
  try {
    res = await fetch('/api/ai-chat/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-accsys-locale': activeLocale,
      },
      body: JSON.stringify({ ...body, locale: activeLocale }),
      credentials: 'same-origin',
      signal: callbacks.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, error: 'interrupted' };
    }
    return { ok: false, error: '連線中斷，請稍後再試。' };
  }

  if (!res.ok || !res.body) {
    let error = '傳送失敗，請稍後再試。';
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) error = j.error;
    } catch {
      /* keep */
    }
    return { ok: false, error };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let final: AiChatActionResult | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() ?? '';
      for (const chunk of chunks) {
        const line = chunk
          .split('\n')
          .map((l) => l.trim())
          .find((l) => l.startsWith('data:'));
        if (!line) continue;
        let payload: unknown;
        try {
          payload = JSON.parse(line.replace(/^data:\s*/, ''));
        } catch {
          continue;
        }
        if (!payload || typeof payload !== 'object') continue;
        const ev = payload as {
          type?: string;
          step?: ChatProgressStep;
          delta?: string;
          snapshot?: string;
          round?: number;
          result?: AiChatActionResult;
          error?: string;
        };
        if (ev.type === 'step' && ev.step) {
          callbacks.onStep?.(ev.step);
        } else if (
          ev.type === 'text_delta' &&
          typeof ev.delta === 'string' &&
          typeof ev.snapshot === 'string'
        ) {
          callbacks.onTextDelta?.(ev.delta, ev.snapshot, ev.round ?? 0);
        } else if (ev.type === 'result' && ev.result) {
          final = ev.result;
        } else if (ev.type === 'error' && typeof ev.error === 'string') {
          final = { ok: false, error: ev.error };
        }
      }
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, error: 'interrupted' };
    }
    return { ok: false, error: '串流連線中斷，請稍後再試。' };
  }

  return final ?? { ok: false, error: '沒有收到助手回覆，請再試一次。' };
}
