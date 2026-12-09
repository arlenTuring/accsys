'use client';

import { useEffect, useState } from 'react';
import type { Locale } from '@/lib/i18n/messages';
import type { HandsFreeState } from '@/lib/ai-chat/handsfree-vad-client';
import type { LiveCallStatus } from '@/lib/ai-chat/live-call-client';

export type ActiveVoiceMode = 'off' | 'handsfree' | 'gemini_live';

function formatCallDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const BAR_WEIGHTS = [0.42, 0.68, 0.92, 0.58, 1.0, 0.76, 0.95, 0.64, 0.86, 0.52];

export function RealtimeModeControls({
  locale,
  voiceMode,
  autoSpeakReplies,
  disabled,
  onToggleHandsFree,
  onToggleGeminiLive,
  onToggleAutoSpeak,
}: {
  locale: Locale;
  voiceMode: ActiveVoiceMode;
  autoSpeakReplies: boolean;
  disabled?: boolean;
  onToggleHandsFree: () => void;
  onToggleGeminiLive: () => void;
  onToggleAutoSpeak: () => void;
}) {
  const labels =
    locale === 'en'
      ? {
          autoSpeak: 'Auto Read',
          autoSpeakDesc: 'Automatically read streamed AI replies sentence by sentence',
          handsFree: 'Hands-Free Voice',
          handsFreeDesc: 'Continuous VAD voice conversation with streaming TTS & barge-in',
          liveCall: 'Live Call',
          liveCallDesc: 'Full-duplex real-time Gemini Live voice call with instant form sync',
        }
      : locale === 'ja'
        ? {
            autoSpeak: '自動読み上げ',
            autoSpeakDesc: 'ストリーミング回答を文単位でリアルタイム音声読み上げ',
            handsFree: 'ハンズフリー対話',
            handsFreeDesc: '発話終了の自動検知と割り込み発話に対応した連続音声対話',
            liveCall: 'Live 通話',
            liveCallDesc: 'Gemini Live 双方向リアルタイム音声通話（フォーム即時連動）',
          }
        : {
            autoSpeak: '自動朗讀',
            autoSpeakDesc: '文字串流回覆時同步分句語音朗讀',
            handsFree: '免持對話',
            handsFreeDesc: '路線 A：自動偵測停頓送出 ＋ 分句串流語音回覆 ＋ 開口即打斷',
            liveCall: 'Live 通話',
            liveCallDesc: '路線 B：Gemini Live 原生全雙工即時語音通話（同步操控右側表單）',
          };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        aria-pressed={autoSpeakReplies}
        title={labels.autoSpeakDesc}
        disabled={disabled}
        onClick={onToggleAutoSpeak}
        className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue disabled:opacity-50 ${
          autoSpeakReplies
            ? 'border-td-blue bg-td-blue-light text-td-blue'
            : 'border-[#CBD5E1] bg-white text-td-blue-dark hover:border-td-blue hover:text-td-blue'
        }`}
      >
        <svg
          viewBox="0 0 24 24"
          className="h-3.5 w-3.5 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M11 5L6 9H2v6h4l5 4V5z" />
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"
          />
        </svg>
        <span>{labels.autoSpeak}</span>
      </button>

      <button
        type="button"
        aria-pressed={voiceMode === 'handsfree'}
        title={labels.handsFreeDesc}
        disabled={disabled}
        onClick={onToggleHandsFree}
        className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue disabled:opacity-50 ${
          voiceMode === 'handsfree'
            ? 'border-td-blue bg-td-blue text-white shadow-xs'
            : 'border-[#CBD5E1] bg-white text-td-blue-dark hover:border-td-blue hover:text-td-blue'
        }`}
      >
        <svg
          viewBox="0 0 24 24"
          className="h-3.5 w-3.5 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3zm6-3a6 6 0 0 1-12 0M12 18v3m-3 0h6"
          />
        </svg>
        <span>{labels.handsFree}</span>
      </button>

      <button
        type="button"
        aria-pressed={voiceMode === 'gemini_live'}
        title={labels.liveCallDesc}
        disabled={disabled}
        onClick={onToggleGeminiLive}
        className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue disabled:opacity-50 ${
          voiceMode === 'gemini_live'
            ? 'border-emerald-700 bg-emerald-700 text-white shadow-xs'
            : 'border-td-blue bg-td-blue-light/70 text-td-blue hover:bg-td-blue hover:text-white'
        }`}
      >
        <svg
          viewBox="0 0 24 24"
          className="h-3.5 w-3.5 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M3 12h2m3-5v10m4-13v16m4-11v6m3-3h2"
          />
        </svg>
        <span>{labels.liveCall}</span>
      </button>
    </div>
  );
}

export function RealtimeCallDock({
  locale,
  voiceMode,
  liveStatus,
  handsFreeState,
  liveModelName,
  fallbackNotice,
  muted,
  micLevel,
  aiLevel,
  userTranscript,
  aiTranscript,
  onToggleMute,
  onSwitchMode,
  onHangup,
}: {
  locale: Locale;
  voiceMode: Exclude<ActiveVoiceMode, 'off'>;
  liveStatus: LiveCallStatus;
  handsFreeState: HandsFreeState;
  liveModelName?: string | null;
  fallbackNotice?: string | null;
  muted: boolean;
  micLevel: number;
  aiLevel: number;
  userTranscript: string;
  aiTranscript: string;
  onToggleMute: () => void;
  onSwitchMode: () => void;
  onHangup: () => void;
}) {
  const [elapsedState, setElapsedState] = useState<{ mode: ActiveVoiceMode; sec: number }>({
    mode: voiceMode,
    sec: 0,
  });

  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedState({
        mode: voiceMode,
        sec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [voiceMode]);

  const elapsedSec = elapsedState.mode === voiceMode ? elapsedState.sec : 0;

  const isLive = voiceMode === 'gemini_live';
  const activeEnergy = Math.max(micLevel, aiLevel);
  const aiSpeaking =
    (isLive && liveStatus === 'live_ai_speaking') ||
    (!isLive && handsFreeState === 'ai_speaking');
  const connecting =
    (isLive && liveStatus === 'connecting') ||
    (!isLive && handsFreeState === 'connecting');

  const statusText = (() => {
    if (muted) {
      return locale === 'en'
        ? 'Microphone muted'
        : locale === 'ja'
          ? 'マイクはミュート中です'
          : '麥克風已靜音';
    }
    if (connecting) {
      return locale === 'en'
        ? 'Connecting real-time audio session…'
        : locale === 'ja'
          ? 'リアルタイム音声セッションを接続中…'
          : '正在建立即時雙向語音連線…';
    }
    if (aiSpeaking) {
      return locale === 'en'
        ? 'AI speaking — speak anytime to interrupt'
        : locale === 'ja'
          ? 'AIが応答中（いつでも話しかけて割り込み可能）'
          : 'AI 正在語音回覆（您可隨時開口插話打斷）';
    }
    if (!isLive && handsFreeState === 'processing') {
      return locale === 'en'
        ? 'Processing request & syncing forms…'
        : locale === 'ja'
          ? 'リクエストを処理・フォームを同期中…'
          : '正在串流推理與同步表單…';
    }
    if (!isLive && handsFreeState === 'user_speaking') {
      return locale === 'en'
        ? 'Hearing you — pause briefly to send automatically'
        : locale === 'ja'
          ? '聞き取り中（一息つくと自動送信されます）'
          : '正在聆聽您的說話（停頓約 0.8 秒即自動送出）';
    }
    return locale === 'en'
      ? 'Listening — speak naturally to create forms, approve, or ask regulations'
      : locale === 'ja'
        ? '待機中 — 自然に話しかけて申請作成・承認・規程照会が行えます'
        : '全雙工聆聽中 — 請直接說話即可建單、改欄位、簽核或查詢公司規章';
  })();

  const modeBadge = isLive
    ? locale === 'en'
      ? 'Gemini Live Full-Duplex'
      : locale === 'ja'
        ? 'Gemini Live 双方向通話'
        : 'Gemini Live 原生全雙工通話'
    : locale === 'en'
      ? 'Hands-Free Streaming Duplex'
      : locale === 'ja'
        ? 'ハンズフリー連続音声対話'
        : '免持連續語音對話（串流 ＋ 即時朗讀）';

  const switchLabel = isLive
    ? locale === 'en'
      ? 'Switch to Hands-Free'
      : locale === 'ja'
        ? 'ハンズフリーへ切替'
        : '改用免持串流模式'
    : locale === 'en'
      ? 'Try Gemini Live'
      : locale === 'ja'
        ? 'Gemini Live へ切替'
        : '切換 Live 原生通話';

  const muteLabel =
    locale === 'en' ? 'Mute Mic' : locale === 'ja' ? 'マイク消音' : '麥克風靜音';
  const endLabel =
    locale === 'en' ? 'End Call' : locale === 'ja' ? '通話終了' : '結束通話';

  return (
    <div
      role="region"
      aria-label={modeBadge}
      className="mx-3 mt-3 rounded-xl border border-td-blue/30 bg-[#F8FAFC] px-3.5 py-2.5 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          {/* Live Equalizer Bars */}
          <div
            className="flex h-7 items-center gap-0.5 rounded-lg border border-td-blue/20 bg-white px-2"
            aria-hidden="true"
          >
            {BAR_WEIGHTS.map((w, idx) => {
              const dynamicPx = muted
                ? 4
                : Math.max(4, Math.min(20, Math.round(4 + activeEnergy * 18 * w)));
              return (
                <span
                  key={idx}
                  style={{ height: `${dynamicPx}px` }}
                  className={`w-1 rounded-full transition-all duration-75 ${
                    muted
                      ? 'bg-slate-300'
                      : aiSpeaking
                        ? 'bg-emerald-600'
                        : 'bg-td-blue'
                  }`}
                />
              );
            })}
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-semibold ${
                  isLive
                    ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-600/25'
                    : 'bg-td-blue-light text-td-blue ring-1 ring-td-blue/25'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    muted
                      ? 'bg-slate-400'
                      : isLive
                        ? 'animate-pulse bg-emerald-600'
                        : 'animate-pulse bg-td-blue'
                  }`}
                  aria-hidden="true"
                />
                {modeBadge}
              </span>
              {liveModelName && isLive && (
                <span className="hidden rounded border border-td-border bg-white px-1.5 py-0.5 font-mono text-[11px] text-td-muted sm:inline">
                  {liveModelName}
                </span>
              )}
              <span className="font-mono text-xs font-medium text-td-muted tabular-nums">
                {formatCallDuration(elapsedSec)}
              </span>
            </div>
            <p role="status" aria-live="polite" className="mt-0.5 truncate text-xs text-td-muted">
              {statusText}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-pressed={muted}
            onClick={onToggleMute}
            className={`inline-flex min-h-9 items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue ${
              muted
                ? 'border-amber-400 bg-amber-50 text-amber-800'
                : 'border-[#CBD5E1] bg-white text-td-blue-dark hover:border-td-blue hover:text-td-blue'
            }`}
          >
            <svg
              viewBox="0 0 24 24"
              className="h-3.5 w-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              {muted ? (
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3 3l18 18M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V6a3 3 0 0 0-5.94-.6M17 16.95A7 7 0 0 1 5 12m7 7v3m-3 0h6"
                />
              ) : (
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3zm6-3a6 6 0 0 1-12 0M12 18v3m-3 0h6"
                />
              )}
            </svg>
            <span>{muteLabel}</span>
          </button>

          <button
            type="button"
            onClick={onSwitchMode}
            className="hidden min-h-9 items-center rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-semibold text-td-blue-dark transition hover:border-td-blue hover:text-td-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue sm:inline-flex"
          >
            {switchLabel}
          </button>

          <button
            type="button"
            onClick={onHangup}
            className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-red-600 px-3 py-1 text-xs font-semibold text-white transition hover:bg-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
          >
            <svg
              viewBox="0 0 24 24"
              className="h-3.5 w-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
            <span>{endLabel}</span>
          </button>
        </div>
      </div>

      {fallbackNotice && (
        <p className="mt-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs text-amber-900">
          {fallbackNotice}
        </p>
      )}

      {(userTranscript || aiTranscript) && (
        <div className="mt-2 space-y-1 rounded-lg border border-td-border bg-white px-3 py-2 text-xs leading-relaxed">
          {userTranscript && (
            <p className="text-td-muted">
              <span className="font-semibold text-td-blue-dark">
                {locale === 'en' ? 'You: ' : locale === 'ja' ? 'あなた：' : '您：'}
              </span>
              {userTranscript}
            </p>
          )}
          {aiTranscript && (
            <p className="text-td-blue-dark">
              <span className="font-semibold text-td-blue">AI：</span>
              {aiTranscript}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
