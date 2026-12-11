import { NextResponse } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';
import {
  synthesizeEnterpriseCloudTtsMp3,
  translateEnterpriseSpeechText,
} from '@/lib/tts/enterprise-translate';
import {
  adaptTextForSpeechLocaleSync,
  cleanTextForSpeech,
  needsSpeechTranslation,
  type SpeechLangCode,
} from '@/lib/tts/speech';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_TTS_TEXT_CHARS = 3000;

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

  // ISS-093 (複查加固): 語音朗讀合成端點須檢查 AI／懸浮小幫手／專案助手授權開關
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

  // SEC-15: Per-employee TTS rate limit
  const rate = await hitRateLimit(`tts_audio:${employee.id}`, RATE_LIMITS.ttsPerEmployee);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, error: 'rate_limited' }, { status: 429 });
  }

  const rawInput = typeof body.text === 'string' ? body.text : '';
  if (rawInput.length > MAX_TTS_TEXT_CHARS * 2) {
    return NextResponse.json({ ok: false, error: 'text_too_long' }, { status: 413 });
  }

  const rawText = cleanTextForSpeech(rawInput).slice(0, MAX_TTS_TEXT_CHARS);
  const targetLang: SpeechLangCode =
    body.targetLang === 'en-US' || body.targetLang === 'ja-JP' ? body.targetLang : 'zh-TW';

  if (!rawText) {
    return NextResponse.json({ ok: false, error: 'Empty text' }, { status: 400 });
  }

  try {
    // 1. SEC-10: Translate exclusively via enterprise GCP Cloud Translation v3 / Vertex AI
    let localizedText = rawText;
    if (needsSpeechTranslation(rawText, targetLang)) {
      const enterpriseTx = await translateEnterpriseSpeechText(rawText, targetLang);
      localizedText = enterpriseTx
        ? adaptTextForSpeechLocaleSync(enterpriseTx, targetLang)
        : adaptTextForSpeechLocaleSync(rawText, targetLang);
    } else {
      localizedText = adaptTextForSpeechLocaleSync(rawText, targetLang);
    }

    // 2. SEC-10: Synthesize via official Google Cloud Text-to-Speech v1 API (no consumer translate_tts)
    const mp3Buffer = await synthesizeEnterpriseCloudTtsMp3(localizedText, targetLang);
    if (!mp3Buffer) {
      // Client `speech.ts` gracefully falls back to on-device Web Speech API when Cloud TTS is unavailable
      return NextResponse.json(
        {
          ok: false,
          error: 'enterprise_tts_unavailable',
          fallbackToBrowserSpeech: true,
          text: localizedText,
        },
        { status: 503 }
      );
    }

    const audioBase64 = mp3Buffer.toString('base64');
    return NextResponse.json({
      ok: true,
      targetLang,
      text: localizedText,
      audioDataUrl: `data:audio/mpeg;base64,${audioBase64}`,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'TTS audio failed' },
      { status: 500 }
    );
  }
}
