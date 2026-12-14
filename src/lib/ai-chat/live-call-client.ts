import type { AiMessageBlock } from './blocks';
import type { LiveClientEvent } from './live-bidi';
import type { OpenResourceEvent } from './open-resource';
import type { ChatProgressStep } from './progress';
import { getClientActiveLocale } from '@/lib/i18n/context';
import type { Locale } from '@/lib/i18n/messages';

/**
 * Anti-aliased downsampler from native Web Audio Float32 (`44.1kHz`/`48kHz`)
 * to 16kHz signed 16-bit little-endian PCM (`Int16Array`) for Vertex Gemini Live.
 */
export function downsampleFloat32ToInt16Pcm(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16000
): Int16Array {
  if (input.length === 0) return new Int16Array(0);
  if (inputSampleRate === targetSampleRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const clamped = Math.max(-1, Math.min(1, input[i]!));
      out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    }
    return out;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLength);

  let inputOffset = 0;
  for (let i = 0; i < outLength; i++) {
    const nextInputOffset = Math.min(input.length, Math.round((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = inputOffset; j < nextInputOffset; j++) {
      sum += input[j]!;
      count += 1;
    }
    const sample = count > 0 ? sum / count : input[Math.min(inputOffset, input.length - 1)]!;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    inputOffset = nextInputOffset;
  }
  return out;
}

export function int16PcmToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function base64ToFloat32Pcm(base64: string): Float32Array {
  const binary = atob(base64);
  const byteLen = binary.length - (binary.length % 2);
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = byteLen / 2;
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    const s16 = view.getInt16(i * 2, true);
    out[i] = s16 / 0x8000;
  }
  return out;
}

export function parsePcmSampleRate(mimeType: string | undefined, fallback = 24000): number {
  if (!mimeType) return fallback;
  const m = mimeType.match(/rate=(\d{4,6})/i);
  if (!m) return fallback;
  const parsed = Number(m[1]);
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000 ? parsed : fallback;
}

export type LiveCallStatus =
  | 'connecting'
  | 'live_listening'
  | 'live_ai_speaking'
  | 'fallback_handsfree'
  | 'ended';

export type LiveCallSessionCallbacks = {
  conversationId?: string | null;
  targetDraftId?: string | null;
  locale: Locale;
  source?: 'page' | 'floating';
  onStatusChange?: (status: LiveCallStatus, meta?: { model?: string; conversationId?: string }) => void;
  onMicLevel?: (level: number) => void;
  onAiLevel?: (level: number) => void;
  onInputTranscript?: (text: string) => void;
  onOutputTranscript?: (text: string) => void;
  onStep?: (step: ChatProgressStep) => void;
  onUiPatch?: (patch: {
    blocks: AiMessageBlock[];
    openResources: OpenResourceEvent[];
    toolsUsed: string[];
  }) => void;
  onTurnSaved?: (saved: {
    conversationId: string;
    userMessageId?: string;
    modelMessageId?: string;
    userText: string;
    replyText: string;
    blocks: AiMessageBlock[];
    openResources: OpenResourceEvent[];
    toolsUsed: string[];
  }) => void;
  /** Invoked when Vertex Gemini Live Bidi is unavailable in the current environment so caller can auto-engage Route A Hands-Free. */
  onFallbackHandsFree?: (info: { reason: string; conversationId: string }) => void;
  onError?: (error: string) => void;
};

export type LiveCallHandle = {
  setMuted: (muted: boolean) => void;
  sendTextInCall: (text: string) => Promise<void>;
  hangup: () => void;
};

/**
 * Route B — Vertex Gemini Live (`BidiGenerateContent`) Full-Duplex Native Audio Call Client:
 * - Captures 16kHz Int16 PCM microphone audio via AudioWorklet (`/pcm-capture-worklet.js`, ScriptProcessor fallback)
 * - Streams 100ms audio frames to `/api/ai-chat/live/input`
 * - Plays incoming 24kHz Int16 PCM audio chunks gaplessly on a Web Audio timeline
 * - Flushes scheduled audio buffers in < 5ms on `interrupted` (true native Barge-in!)
 */
export async function startGeminiLiveCall(
  cb: LiveCallSessionCallbacks
): Promise<LiveCallHandle> {
  cb.onStatusChange?.('connecting');
  const activeLocale = getClientActiveLocale(cb.locale);

  // CRITICAL for iOS Safari & Standalone PWA: instantiate and unlock AudioContext
  // SYNCHRONOUSLY inside the user's tap gesture BEFORE awaiting getUserMedia(),
  // otherwise iOS leaves AudioContext suspended/muted so Gemini Live output is silent.
  const AudioCtx =
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  try {
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => undefined);
    }
    const unlockBuf = audioCtx.createBuffer(1, 1, 22050);
    const unlockSrc = audioCtx.createBufferSource();
    unlockSrc.buffer = unlockBuf;
    unlockSrc.connect(audioCtx.destination);
    unlockSrc.start(0);
  } catch {
    /* ignore unlock probe errors */
  }

  let micStream: MediaStream;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  } catch (err) {
    void audioCtx.close().catch(() => undefined);
    throw err;
  }

  if (audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => undefined);
  }

  let closed = false;
  let muted = false;
  let sessionId: string | null = null;
  const abortCtrl = new AbortController();

  // Playback scheduler state (24kHz PCM -> AudioContext)
  const activeSources = new Set<AudioBufferSourceNode>();
  let nextPlayTime = 0;

  const flushPlaybackImmediately = () => {
    for (const src of activeSources) {
      try {
        src.onended = null;
        src.stop(0);
        src.disconnect();
      } catch {
        /* ignore */
      }
    }
    activeSources.clear();
    nextPlayTime = audioCtx.currentTime;
    cb.onAiLevel?.(0);
    if (!closed && sessionId) {
      cb.onStatusChange?.('live_listening');
    }
  };

  const schedulePcmPlayback = (pcmBase64: string, mimeType: string) => {
    if (closed) return;
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => undefined);
    }
    const samples = base64ToFloat32Pcm(pcmBase64);
    if (samples.length === 0) return;

    // Compute RMS energy of AI audio chunk for visualizer animation
    let sumSq = 0;
    for (let i = 0; i < samples.length; i += 4) {
      const s = samples[i]!;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, Math.ceil(samples.length / 4)));
    cb.onAiLevel?.(Math.min(1, rms * 5.5));

    const sampleRate = parsePcmSampleRate(mimeType, 24000);
    const buffer = audioCtx.createBuffer(1, samples.length, sampleRate);
    buffer.getChannelData(0).set(samples);

    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(audioCtx.destination);

    const startAt = Math.max(audioCtx.currentTime + 0.015, nextPlayTime);
    nextPlayTime = startAt + buffer.duration;
    activeSources.add(src);
    cb.onStatusChange?.('live_ai_speaking');

    src.onended = () => {
      activeSources.delete(src);
      if (activeSources.size === 0 && !closed) {
        cb.onAiLevel?.(0);
        cb.onStatusChange?.('live_listening');
      }
    };
    src.start(startAt);
  };

  // Uplink batching buffer (2400 samples @ 16kHz = 150ms frames, coalesced into 1 POST per batch)
  const TARGET_CHUNK_SAMPLES = 2400;
  let pendingPcm = new Int16Array(0);
  let uplinkInFlight = false;
  const uplinkQueue: Int16Array[] = [];

  const pumpUplink = async () => {
    if (uplinkInFlight || closed || !sessionId) return;
    uplinkInFlight = true;
    while (!closed && sessionId && uplinkQueue.length > 0) {
      // Merge up to 6 queued frames into ONE HTTP POST so mobile jitter never builds up a request queue
      const batch = uplinkQueue.splice(0, 6);
      let totalLen = 0;
      for (const arr of batch) totalLen += arr.length;
      const merged = new Int16Array(totalLen);
      let pos = 0;
      for (const arr of batch) {
        merged.set(arr, pos);
        pos += arr.length;
      }
      const b64 = int16PcmToBase64(merged);
      try {
        await fetch('/api/ai-chat/live/input', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            kind: 'audio',
            pcmBase64: b64,
            mimeType: 'audio/pcm;rate=16000',
          }),
          credentials: 'same-origin',
        });
      } catch {
        /* transient frame drop ok for real-time audio */
      }
    }
    uplinkInFlight = false;
  };

  const onRawFloatChunk = (floatChunk: Float32Array) => {
    if (closed) return;
    let sumSq = 0;
    for (let i = 0; i < floatChunk.length; i += 2) {
      const s = floatChunk[i]!;
      sumSq += s * s;
    }
    const rms = muted ? 0 : Math.sqrt(sumSq / Math.max(1, Math.ceil(floatChunk.length / 2)));
    cb.onMicLevel?.(Math.min(1, rms * 7.5));

    if (muted || !sessionId) return;

    const downsampled = downsampleFloat32ToInt16Pcm(floatChunk, audioCtx.sampleRate, 16000);
    if (downsampled.length === 0) return;

    const combined = new Int16Array(pendingPcm.length + downsampled.length);
    combined.set(pendingPcm, 0);
    combined.set(downsampled, pendingPcm.length);

    let offset = 0;
    while (combined.length - offset >= TARGET_CHUNK_SAMPLES) {
      const slice = combined.slice(offset, offset + TARGET_CHUNK_SAMPLES);
      if (uplinkQueue.length < 20) {
        uplinkQueue.push(slice);
      }
      offset += TARGET_CHUNK_SAMPLES;
    }
    pendingPcm = combined.slice(offset);
    if (uplinkQueue.length > 0) {
      void pumpUplink();
    }
  };

  // Wire microphone capture node (AudioWorklet primary, ScriptProcessor fallback)
  const micSource = audioCtx.createMediaStreamSource(micStream);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;
  silentGain.connect(audioCtx.destination);

  let captureNode: AudioNode | null = null;
  try {
    if (audioCtx.audioWorklet) {
      await audioCtx.audioWorklet.addModule('/pcm-capture-worklet.js');
      const worklet = new AudioWorkletNode(audioCtx, 'accsys-pcm-capture');
      worklet.port.onmessage = (ev: MessageEvent<Float32Array>) => {
        if (ev.data instanceof Float32Array) {
          onRawFloatChunk(ev.data);
        }
      };
      micSource.connect(worklet);
      worklet.connect(silentGain);
      captureNode = worklet;
    }
  } catch {
    captureNode = null;
  }

  if (!captureNode) {
    const scriptNode = audioCtx.createScriptProcessor(2048, 1, 1);
    scriptNode.onaudioprocess = (ev) => {
      const ch = ev.inputBuffer.getChannelData(0);
      onRawFloatChunk(new Float32Array(ch));
    };
    micSource.connect(scriptNode);
    scriptNode.connect(silentGain);
    captureNode = scriptNode;
  }

  const cleanupResources = (sendCloseToServer: boolean) => {
    if (closed) return;
    closed = true;
    const sid = sessionId;
    sessionId = null;
    flushPlaybackImmediately();
    try {
      captureNode?.disconnect();
      micSource.disconnect();
      silentGain.disconnect();
    } catch {
      /* ignore */
    }
    for (const t of micStream.getTracks()) {
      t.stop();
    }
    void audioCtx.close().catch(() => undefined);
    abortCtrl.abort();
    cb.onMicLevel?.(0);
    cb.onAiLevel?.(0);

    if (sendCloseToServer && sid) {
      void fetch('/api/ai-chat/live/input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, kind: 'close' }),
        credentials: 'same-origin',
      }).catch(() => undefined);
    }
  };

  // Start downstream SSE session to `/api/ai-chat/live/stream`
  void (async () => {
    try {
      const res = await fetch('/api/ai-chat/live/stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-accsys-locale': activeLocale,
        },
        body: JSON.stringify({
          conversationId: cb.conversationId,
          targetDraftId: cb.targetDraftId,
          locale: activeLocale,
          source: cb.source ?? 'page',
        }),
        credentials: 'same-origin',
        signal: abortCtrl.signal,
      });

      if (!res.ok || !res.body) {
        let msg = '無法啟動即時語音連線。';
        try {
          const j = (await res.json()) as { error?: string };
          if (j.error) msg = j.error;
        } catch {
          /* ignore */
        }
        cleanupResources(false);
        cb.onError?.(msg);
        cb.onStatusChange?.('ended');
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop() ?? '';

        for (const chunk of parts) {
          const line = chunk
            .split('\n')
            .map((l) => l.trim())
            .find((l) => l.startsWith('data:'));
          if (!line) continue;
          let ev: LiveClientEvent;
          try {
            ev = JSON.parse(line.replace(/^data:\s*/, '')) as LiveClientEvent;
          } catch {
            continue;
          }

          switch (ev.type) {
            case 'ready': {
              sessionId = ev.sessionId;
              cb.onStatusChange?.('live_listening', {
                model: ev.model,
                conversationId: ev.conversationId,
              });
              break;
            }
            case 'audio': {
              schedulePcmPlayback(ev.pcmBase64, ev.mimeType);
              break;
            }
            case 'interrupted': {
              flushPlaybackImmediately();
              cb.onOutputTranscript?.('');
              break;
            }
            case 'input_transcript': {
              cb.onInputTranscript?.(ev.text);
              break;
            }
            case 'output_transcript': {
              cb.onOutputTranscript?.(ev.text);
              break;
            }
            case 'step': {
              cb.onStep?.(ev.step);
              break;
            }
            case 'ui_patch': {
              cb.onUiPatch?.({
                blocks: ev.blocks,
                openResources: ev.openResources,
                toolsUsed: ev.toolsUsed,
              });
              break;
            }
            case 'turn_saved': {
              cb.onInputTranscript?.('');
              cb.onOutputTranscript?.('');
              cb.onTurnSaved?.(ev);
              break;
            }
            case 'fallback_handsfree': {
              cleanupResources(false);
              cb.onStatusChange?.('fallback_handsfree', {
                conversationId: ev.conversationId,
              });
              cb.onFallbackHandsFree?.({
                reason: ev.reason,
                conversationId: ev.conversationId,
              });
              return;
            }
            case 'closed': {
              cleanupResources(false);
              cb.onStatusChange?.('ended');
              return;
            }
            case 'heartbeat':
              break;
          }
        }
      }

      if (!closed) {
        cleanupResources(false);
        cb.onStatusChange?.('ended');
      }
    } catch (err) {
      if (closed || (err instanceof Error && err.name === 'AbortError')) return;
      cleanupResources(false);
      cb.onError?.('即時語音通話連線中斷。');
      cb.onStatusChange?.('ended');
    }
  })();

  return {
    setMuted(nextMuted: boolean) {
      muted = nextMuted;
      for (const t of micStream.getAudioTracks()) {
        t.enabled = !nextMuted;
      }
      if (nextMuted && sessionId) {
        void fetch('/api/ai-chat/live/input', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, kind: 'audio_stream_end' }),
          credentials: 'same-origin',
        }).catch(() => undefined);
      }
    },
    async sendTextInCall(text: string) {
      if (closed || !sessionId || !text.trim()) return;
      flushPlaybackImmediately();
      await fetch('/api/ai-chat/live/input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, kind: 'text', text: text.trim() }),
        credentials: 'same-origin',
      }).catch(() => undefined);
    },
    hangup() {
      cleanupResources(true);
      cb.onStatusChange?.('ended');
    },
  };
}
