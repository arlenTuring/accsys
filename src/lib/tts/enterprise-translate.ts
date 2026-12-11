import { getVertexAccessToken } from '@/lib/ai-chat/auth';
import { loadAiChatConfig } from '@/lib/ai-chat/config';
import type { SpeechLangCode } from './speech';

function buildVertexUrl(projectId: string, location: string, model: string): string {
  if (location === 'global') {
    return `https://aiplatform.googleapis.com/v1/projects/${projectId}/locations/global/publishers/google/models/${model}:generateContent`;
  }
  return `https://${location}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${location}/publishers/google/models/${model}:generateContent`;
}

/**
 * SEC-10: Official Google Cloud Translation v3 API authenticated with enterprise
 * GCP IAM / Vertex credentials (replaces unofficial consumer `translate_a/single?client=gtx`).
 */
export async function translateViaCloudTranslationV3(
  text: string,
  targetLang: SpeechLangCode
): Promise<string | null> {
  if (process.env.CLOUD_TRANSLATION_ENABLED === 'false') return null;
  const cfg = loadAiChatConfig();
  if (!cfg.enabled || !cfg.projectId) return null;

  const targetLanguageCode =
    targetLang === 'ja-JP' ? 'ja' : targetLang === 'en-US' ? 'en' : 'zh-TW';

  try {
    const { token } = await getVertexAccessToken(cfg);
    const url = `https://translation.googleapis.com/v3/projects/${encodeURIComponent(
      cfg.projectId
    )}/locations/global:translateText`;

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'x-goog-user-project': cfg.projectId,
      },
      body: JSON.stringify({
        contents: [text.slice(0, 3000)],
        mimeType: 'text/plain',
        targetLanguageCode,
      }),
      signal: AbortSignal.timeout(5_000),
      cache: 'no-store',
    });

    if (!res.ok) return null;
    const data = (await res.json()) as {
      translations?: Array<{ translatedText?: string }>;
    };
    const out = data.translations?.[0]?.translatedText?.trim() ?? '';
    return out || null;
  } catch {
    return null;
  }
}

/**
 * SEC-10: Enterprise Vertex AI Gemini translation fallback under GCP Data Governance SLA.
 */
export async function translateViaEnterpriseVertex(
  text: string,
  targetLang: SpeechLangCode
): Promise<string | null> {
  const cfg = loadAiChatConfig();
  if (!cfg.enabled || !cfg.projectId) return null;

  try {
    const { token } = await getVertexAccessToken(cfg);
    const url = buildVertexUrl(cfg.projectId, cfg.location, cfg.model);

    const langInstruction =
      targetLang === 'en-US'
        ? 'Translate the following text into natural spoken English (en-US). Romanize any Chinese person names. Output ONLY the translated English text without any explanation.'
        : targetLang === 'ja-JP'
          ? '以下のテキストを自然で丁寧な話し言葉の日本語（です・ます調）に翻訳してください。説明は一切省き、翻訳後の日本語テキストのみを出力してください。'
          : '請將以下文字翻譯為自然流暢的台灣繁體中文口語朗讀稿，移除所有日文假名，僅輸出翻譯後的繁體中文純文字，不要任何解釋。';

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'x-goog-user-project': cfg.projectId,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: `${langInstruction}\n\n---\n${text.slice(0, 3000)}` }],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 2048,
          thinkingConfig: { thinkingLevel: 'LOW' },
        },
      }),
      signal: AbortSignal.timeout(8_000),
      cache: 'no-store',
    });

    if (!res.ok) return null;

    const json = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    };

    const translated = (
      json.candidates?.[0]?.content?.parts
        ?.filter((p) => !p.thought)
        ?.map((p) => p.text ?? '')
        .join('') ?? ''
    ).trim();

    return translated || null;
  } catch {
    return null;
  }
}

export async function translateEnterpriseSpeechText(
  text: string,
  targetLang: SpeechLangCode
): Promise<string | null> {
  const cloudV3 = await translateViaCloudTranslationV3(text, targetLang);
  if (cloudV3) return cloudV3;
  return translateViaEnterpriseVertex(text, targetLang);
}

/**
 * SEC-10: Official Google Cloud Text-to-Speech v1 API authenticated with enterprise
 * GCP IAM credentials (replaces unofficial `translate.google.com/translate_tts`).
 */
export async function synthesizeEnterpriseCloudTtsMp3(
  text: string,
  targetLang: SpeechLangCode
): Promise<Buffer | null> {
  if (process.env.CLOUD_TTS_ENABLED === 'false') return null;
  const cfg = loadAiChatConfig();
  if (!cfg.enabled || !cfg.projectId) return null;

  const voiceSpec =
    targetLang === 'ja-JP'
      ? { languageCode: 'ja-JP', name: 'ja-JP-Neural2-B' }
      : targetLang === 'en-US'
        ? { languageCode: 'en-US', name: 'en-US-Neural2-F' }
        : { languageCode: 'cmn-TW', name: 'cmn-TW-Wavenet-A' };

  try {
    const { token } = await getVertexAccessToken(cfg);
    const res = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'x-goog-user-project': cfg.projectId,
      },
      body: JSON.stringify({
        input: { text: text.slice(0, 3000) },
        voice: {
          languageCode: voiceSpec.languageCode,
          name: voiceSpec.name,
          ssmlGender: 'FEMALE',
        },
        audioConfig: {
          audioEncoding: 'MP3',
          speakingRate: 1.0,
        },
      }),
      signal: AbortSignal.timeout(8_000),
      cache: 'no-store',
    });

    if (!res.ok) return null;
    const data = (await res.json()) as { audioContent?: string };
    if (!data.audioContent || typeof data.audioContent !== 'string') return null;
    const buf = Buffer.from(data.audioContent, 'base64');
    return buf.byteLength >= 256 ? buf : null;
  } catch {
    return null;
  }
}
