import { NextResponse } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';
import { translateEnterpriseSpeechText } from '@/lib/tts/enterprise-translate';
import type { SpeechLangCode } from '@/lib/tts/speech';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_TRANSLATE_TEXT_CHARS = 3000;

export async function POST(request: Request) {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  let body: { text?: string; targetLang?: SpeechLangCode; source?: 'page' | 'floating' | 'project' };
  try {
    body = (await request.json()) as {
      text?: string;
      targetLang?: SpeechLangCode;
      source?: 'page' | 'floating' | 'project';
    };
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }

  // ISS-093 (複查加固): 語音翻譯端點須依來源或 AI／專案助手旗標驗證授權，避免旗標關閉後仍呼叫 Vertex AI
  const { getSystemFeatureFlags } = await import('@/lib/feature-flags/service');
  const flags = await getSystemFeatureFlags();
  const source = body.source ?? request.headers.get('x-ai-source');
  const allowed =
    source === 'floating'
      ? flags.global_floating_assistant
      : source === 'page'
        ? flags.ai_chat
        : source === 'project'
          ? flags.project_assistant
          : flags.ai_chat || flags.global_floating_assistant || flags.project_assistant;
  if (!allowed) {
    return NextResponse.json({ ok: false, error: 'feature_disabled' }, { status: 403 });
  }

  // SEC-15: Per-employee TTS/translation rate limit
  const rate = await hitRateLimit(`tts_translate:${employee.id}`, RATE_LIMITS.ttsPerEmployee);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429 });
  }

  const rawText = typeof body.text === 'string' ? body.text.trim() : '';
  if (rawText.length > MAX_TRANSLATE_TEXT_CHARS) {
    return NextResponse.json({ ok: false, error: 'text_too_long' }, { status: 413 });
  }

  const targetLang: SpeechLangCode =
    body.targetLang === 'en-US' || body.targetLang === 'ja-JP' ? body.targetLang : 'zh-TW';

  if (!rawText) {
    return NextResponse.json({ ok: true, text: '' });
  }

  try {
    // SEC-10: Strictly uses enterprise GCP Cloud Translation v3 / Vertex AI (never consumer GTX)
    const translated = await translateEnterpriseSpeechText(rawText, targetLang);
    if (translated) {
      return NextResponse.json({ ok: true, text: translated });
    }

    return NextResponse.json({ ok: false, error: 'Translation unavailable' }, { status: 503 });
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Translation failed' },
      { status: 500 }
    );
  }
}
