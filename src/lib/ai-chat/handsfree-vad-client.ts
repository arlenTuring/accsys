import type { Locale } from '@/lib/i18n/messages';

type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((ev: {
    results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
  }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function pickRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m));
}

export type HandsFreeState = 'connecting' | 'listening' | 'user_speaking' | 'processing' | 'ai_speaking';

export type HandsFreeVadOptions = {
  locale: Locale;
  /** Returns true while TTS or streaming turn is currently active (enables Barge-in threshold). */
  isAiBusyOrSpeaking: () => boolean;
  onStateChange?: (state: HandsFreeState) => void;
  onMicLevel?: (level: number) => void;
  onInterimTranscript?: (text: string) => void;
  /** Fired when the user starts speaking over AI TTS / streaming turn so the caller stops TTS & aborts turn. */
  onBargeIn?: () => void;
  /** Fired automatically after the user finishes an utterance and pauses (~800ms silence). */
  onUtteranceCommit: (text: string) => void;
  onError?: (message: string) => void;
};

export type HandsFreeVadHandle = {
  setMuted: (muted: boolean) => void;
  notifyAiSpeaking: (speaking: boolean) => void;
  stop: () => void;
};

/**
 * Route A — Hands-Free Continuous Voice Duplex Controller:
 * - Always-on echo-cancelled microphone with Web Audio RMS Voice Activity Detection (VAD)
 * - Automatic speech-pause turn submission (no manual start/stop button pressing)
 * - Instant Barge-in: speaking over AI TTS immediately halts playback and captures the new utterance
 * - Dual recognition engine: low-latency Web Speech API live captions with automatic MediaRecorder + Vertex `/api/ai-chat/transcribe` fallback
 */
export async function startHandsFreeVadSession(
  options: HandsFreeVadOptions
): Promise<HandsFreeVadHandle> {
  options.onStateChange?.('connecting');

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });

  let stopped = false;
  let muted = false;
  let aiSpeaking = false;

  const AudioCtx =
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => undefined);
  }
  const source = audioCtx.createMediaStreamSource(stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.45;
  source.connect(analyser);
  const timeDomain = new Float32Array(analyser.fftSize);

  let rafId: number | null = null;
  let bargeInFrames = 0;
  let lastBargeInAt = 0;

  // Fallback MediaRecorder VAD state (used only when browser SpeechRecognition is unavailable)
  const Ctor = getSpeechRecognitionCtor();
  let recognition: SpeechRecognitionLike | null = null;
  let silenceCommitTimer: number | null = null;
  let accumulatedTranscript = '';
  let latestInterim = '';

  let activeRecorder: MediaRecorder | null = null;
  let recorderChunks: Blob[] = [];
  let speechOnsetFrames = 0;
  let silenceFrames = 0;
  let recordingSpeech = false;
  let transcribingInFlight = false;

  const clearSilenceTimer = () => {
    if (silenceCommitTimer !== null) {
      window.clearTimeout(silenceCommitTimer);
      silenceCommitTimer = null;
    }
  };

  const commitRecognizedText = () => {
    clearSilenceTimer();
    const full = `${accumulatedTranscript} ${latestInterim}`.replace(/\s+/g, ' ').trim();
    accumulatedTranscript = '';
    latestInterim = '';
    options.onInterimTranscript?.('');
    if (!full || stopped || muted) return;
    options.onStateChange?.('processing');
    // Restart recognition cleanly so buffer resets for the next turn
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        /* onend restarts it */
      }
    }
    options.onUtteranceCommit(full);
  };

  const scheduleSilenceCommit = (delayMs = 820) => {
    clearSilenceTimer();
    silenceCommitTimer = window.setTimeout(() => {
      commitRecognizedText();
    }, delayMs);
  };

  const startSpeechRecognitionLoop = () => {
    if (!Ctor || stopped) return;
    const rec = new Ctor();
    rec.lang =
      options.locale === 'ja' ? 'ja-JP' : options.locale === 'en' ? 'en-US' : 'cmn-Hant-TW';
    rec.continuous = true;
    rec.interimResults = true;

    rec.onresult = (ev) => {
      if (stopped || muted) return;
      // Ignore speaker bleed while AI is speaking unless VAD already triggered Barge-in
      if (aiSpeaking || options.isAiBusyOrSpeaking()) {
        return;
      }
      let finalSegs = '';
      let interimSegs = '';
      for (let i = 0; i < ev.results.length; i++) {
        const row = ev.results[i];
        const piece = row?.[0]?.transcript ?? '';
        if (row?.isFinal) finalSegs += piece;
        else interimSegs += piece;
      }
      accumulatedTranscript = finalSegs.trim();
      latestInterim = interimSegs.trim();
      const preview = `${accumulatedTranscript} ${latestInterim}`.replace(/\s+/g, ' ').trim();
      if (preview) {
        options.onStateChange?.('user_speaking');
        options.onInterimTranscript?.(preview);
        scheduleSilenceCommit(latestInterim ? 920 : 680);
      }
    };

    rec.onerror = (ev) => {
      if (stopped) return;
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        options.onError?.('瀏覽器未授權麥克風或語音辨識服務。');
      }
    };

    rec.onend = () => {
      if (stopped) return;
      // Auto-restart continuous listening seamlessly
      window.setTimeout(() => {
        if (stopped) return;
        try {
          rec.start();
        } catch {
          /* ignore rapid restart collision */
        }
      }, 140);
    };

    recognition = rec;
    try {
      rec.start();
    } catch {
      /* handled by onend */
    }
  };

  const startFallbackSegmentRecording = () => {
    if (recordingSpeech || transcribingInFlight || stopped || muted) return;
    const mimeType = pickRecorderMime();
    recorderChunks = [];
    const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) recorderChunks.push(ev.data);
    };
    rec.onstop = async () => {
      recordingSpeech = false;
      if (stopped || muted || recorderChunks.length === 0) return;
      const blob = new Blob(recorderChunks, { type: rec.mimeType || 'audio/webm' });
      recorderChunks = [];
      if (blob.size < 1200) {
        options.onStateChange?.('listening');
        return;
      }
      transcribingInFlight = true;
      options.onStateChange?.('processing');
      options.onInterimTranscript?.(
        options.locale === 'en'
          ? 'Transcribing speech…'
          : options.locale === 'ja'
            ? '音声を認識中…'
            : '語音辨識中…'
      );
      try {
        const fd = new FormData();
        fd.append('audio', blob, 'utterance.webm');
        const res = await fetch('/api/ai-chat/transcribe', {
          method: 'POST',
          body: fd,
          credentials: 'same-origin',
        });
        const data = (await res.json()) as { ok?: boolean; text?: string };
        options.onInterimTranscript?.('');
        const text = data?.ok && typeof data.text === 'string' ? data.text.trim() : '';
        if (text && !stopped && !muted) {
          options.onUtteranceCommit(text);
        } else if (!stopped) {
          options.onStateChange?.('listening');
        }
      } catch {
        options.onInterimTranscript?.('');
        if (!stopped) options.onStateChange?.('listening');
      } finally {
        transcribingInFlight = false;
      }
    };
    activeRecorder = rec;
    recordingSpeech = true;
    options.onStateChange?.('user_speaking');
    rec.start();
  };

  const tickMeterAndVad = () => {
    if (stopped) return;
    analyser.getFloatTimeDomainData(timeDomain);
    let sumSq = 0;
    for (let i = 0; i < timeDomain.length; i++) {
      const s = timeDomain[i]!;
      sumSq += s * s;
    }
    const rms = muted ? 0 : Math.sqrt(sumSq / timeDomain.length);
    const normalizedLevel = Math.min(1, rms * 7.5);
    options.onMicLevel?.(normalizedLevel);

    const busyOrSpeaking = aiSpeaking || options.isAiBusyOrSpeaking();

    // Instant Barge-In detection when user speaks over AI TTS
    if (!muted && busyOrSpeaking) {
      if (rms > 0.058) {
        bargeInFrames += 1;
        // ~12 frames at 60fps ≈ 200ms sustained human voice (ignores brief clicks)
        if (bargeInFrames >= 12 && Date.now() - lastBargeInAt > 900) {
          lastBargeInAt = Date.now();
          bargeInFrames = 0;
          aiSpeaking = false;
          options.onBargeIn?.();
          options.onStateChange?.('listening');
        }
      } else {
        bargeInFrames = Math.max(0, bargeInFrames - 1);
      }
    } else {
      bargeInFrames = 0;
    }

    // Fallback VAD segmentation when browser SpeechRecognition is not available
    if (!Ctor && !muted && !busyOrSpeaking && !transcribingInFlight) {
      if (!recordingSpeech) {
        if (rms > 0.025) {
          speechOnsetFrames += 1;
          if (speechOnsetFrames >= 7) {
            speechOnsetFrames = 0;
            silenceFrames = 0;
            startFallbackSegmentRecording();
          }
        } else {
          speechOnsetFrames = 0;
        }
      } else {
        if (rms < 0.016) {
          silenceFrames += 1;
          // ~42 frames at 60fps ≈ 700ms pause -> end utterance
          if (silenceFrames >= 42) {
            silenceFrames = 0;
            if (activeRecorder && activeRecorder.state !== 'inactive') {
              activeRecorder.stop();
            }
          }
        } else {
          silenceFrames = 0;
        }
      }
    }

    rafId = window.requestAnimationFrame(tickMeterAndVad);
  };

  if (Ctor) {
    startSpeechRecognitionLoop();
  }
  options.onStateChange?.('listening');
  rafId = window.requestAnimationFrame(tickMeterAndVad);

  return {
    setMuted(nextMuted: boolean) {
      muted = nextMuted;
      for (const track of stream.getAudioTracks()) {
        track.enabled = !nextMuted;
      }
      if (nextMuted) {
        clearSilenceTimer();
        accumulatedTranscript = '';
        latestInterim = '';
        options.onInterimTranscript?.('');
      }
    },
    notifyAiSpeaking(speaking: boolean) {
      aiSpeaking = speaking;
      if (stopped) return;
      if (speaking) {
        clearSilenceTimer();
        accumulatedTranscript = '';
        latestInterim = '';
        options.onStateChange?.('ai_speaking');
      } else {
        options.onStateChange?.('listening');
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearSilenceTimer();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (recognition) {
        try {
          recognition.onend = null;
          recognition.abort();
        } catch {
          /* ignore */
        }
      }
      if (activeRecorder && activeRecorder.state !== 'inactive') {
        try {
          activeRecorder.stop();
        } catch {
          /* ignore */
        }
      }
      for (const track of stream.getTracks()) {
        track.stop();
      }
      void audioCtx.close().catch(() => undefined);
      options.onMicLevel?.(0);
      options.onInterimTranscript?.('');
    },
  };
}
