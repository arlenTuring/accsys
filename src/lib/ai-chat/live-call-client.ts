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

  if ((audioCtx.state as string) !== 'running') {
    await audioCtx.resume().catch(() => undefined);
  }

  let closed = false;
  let muted = false;
  let sessionId: string | null = null;
  let activeConversationId: string | null = cb.conversationId ?? null;
  let streamAbortCtrl = new AbortController();
  let sseReconnectCount = 0;

  // Keep AudioContext running even if iOS Safari transitions to 'interrupted' or 'suspended'
  const ensureAudioRunning = () => {
    if (closed) return;
    if ((audioCtx.state as string) !== 'running') {
      void audioCtx.resume().catch(() => undefined);
    }
  };
  audioCtx.onstatechange = ensureAudioRunning;
  const audioWatchdog = window.setInterval(ensureAudioRunning, 1500);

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
    ensureAudioRunning();
    const samples = base64ToFloat32Pcm(pcmBase64);
    if (samples.length === 0) return;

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

    const now = audioCtx.currentTime;
    if (nextPlayTime < now) {
      nextPlayTime = now + 0.015;
    }
    const startAt = nextPlayTime;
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

  // Uplink batching buffer (2400 samples @ 16kHz = 150ms frames, coalesced with 4s timeout)
  const TARGET_CHUNK_SAMPLES = 2400;
  const ZERO_FRAME = new Int16Array(TARGET_CHUNK_SAMPLES);
  let pendingPcm = new Int16Array(0);
  let preRollFrame: Int16Array | null = null;
  let uplinkInFlight = false;
  const uplinkQueue: Int16Array[] = [];

  // Adaptive Noise-Gated End-of-Speech tracker:
  // Ensures ambient office noise or phone speaker bleed never traps Vertex VAD in an unclosed utterance.
  let noiseFloor = 0.004;
  let speechActive = false;
  let speechHangoverUntil = 0;
  let consecutiveBargeFrames = 0;
  let trailingZeroFramesLeft = 0;
  let lastKeepaliveSentAt = Date.now();

  let triggerSseReconnect: (() => void) | null = null;

  const enqueuePcmFrame = (frame: Int16Array) => {
    if (uplinkQueue.length >= 24) {
      // Drop oldest frame instead of newest speech so fresh speech never stalls behind old backlog
      uplinkQueue.shift();
    }
    uplinkQueue.push(frame);
  };

  const pumpUplink = async () => {
    if (uplinkInFlight || closed || !sessionId) return;
    uplinkInFlight = true;
    try {
      while (!closed && sessionId && uplinkQueue.length > 0) {
        const currentSid: string | null = sessionId;
        if (!currentSid) break;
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
        const reqAbort = new AbortController();
        const timer = window.setTimeout(() => reqAbort.abort(), 4000);
        try {
          const r = await fetch('/api/ai-chat/live/input', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId: currentSid,
              kind: 'audio',
              pcmBase64: b64,
              mimeType: 'audio/pcm;rate=16000',
            }),
            credentials: 'same-origin',
            signal: reqAbort.signal,
          });
          if (r.status === 404 && !closed && sessionId === currentSid) {
            // Upstream session expired/restarted; trigger transparent SSE reconnect
            triggerSseReconnect?.();
            break;
          }
        } catch {
          /* transient mobile packet timeout — continue pumping fresh speech */
        } finally {
          window.clearTimeout(timer);
        }
      }
    } finally {
      uplinkInFlight = false;
    }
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

    const now = Date.now();
    const aiCurrentlyPlaying = activeSources.size > 0;
    // Slightly higher threshold while AI loudspeaker is active so phone speaker bleed doesn't self-interrupt
    const speechThreshold = aiCurrentlyPlaying
      ? Math.max(0.036, Math.min(0.085, noiseFloor * 3.4))
      : Math.max(0.010, Math.min(0.032, noiseFloor * 2.1));

    if (rms >= speechThreshold) {
      if (aiCurrentlyPlaying) {
        consecutiveBargeFrames += 1;
        if (consecutiveBargeFrames >= 2) {
          flushPlaybackImmediately();
          speechActive = true;
          speechHangoverUntil = now + 650;
          trailingZeroFramesLeft = 9;
        }
      } else {
        consecutiveBargeFrames = 0;
        if (!speechActive && preRollFrame) {
          enqueuePcmFrame(preRollFrame);
          preRollFrame = null;
        }
        speechActive = true;
        speechHangoverUntil = now + 650;
        trailingZeroFramesLeft = 9; // 9 * 150ms = 1.35s pure digital silence after speech ends
      }
    } else {
      consecutiveBargeFrames = 0;
      if (!speechActive && !aiCurrentlyPlaying && rms > 0.0002) {
        // Gently adapt ambient noise floor during quiet room intervals (capped at 0.016)
        noiseFloor = Math.min(0.016, Math.max(0.002, noiseFloor * 0.94 + rms * 0.06));
      }
      if (speechActive && now > speechHangoverUntil) {
        speechActive = false;
      }
    }

    let offset = 0;
    while (combined.length - offset >= TARGET_CHUNK_SAMPLES) {
      const slice = combined.slice(offset, offset + TARGET_CHUNK_SAMPLES);
      offset += TARGET_CHUNK_SAMPLES;

      if (speechActive) {
        enqueuePcmFrame(slice);
        lastKeepaliveSentAt = now;
      } else if (trailingZeroFramesLeft > 0) {
        // Guarantee crisp digital-zero silence after user pauses so Vertex VAD always fires End-of-Speech
        trailingZeroFramesLeft -= 1;
        enqueuePcmFrame(ZERO_FRAME);
        lastKeepaliveSentAt = now;
        preRollFrame = slice;
      } else {
        // Keep 150ms pre-roll in memory so next utterance's first syllable is never clipped
        preRollFrame = slice;
        if (now - lastKeepaliveSentAt >= 12_000) {
          lastKeepaliveSentAt = now;
          enqueuePcmFrame(ZERO_FRAME);
        }
      }
    }
    pendingPcm = combined.slice(offset);
    if (uplinkQueue.length > 0) {
      void pumpUplink();
    }
  };

  // Wire microphone capture node (AudioWorklet primary, ScriptProcessor fallback)
  // Use 1e-5 (-100 dB) gain instead of 0 so iOS Safari / WebKit never culls the AudioWorklet subgraph!
  const micSource = audioCtx.createMediaStreamSource(micStream);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0.00001;
  silentGain.connect(audioCtx.destination);

  let captureNode: AudioNode | null = null;
  let workletPortRef: MessagePort | null = null;
  try {
    if (audioCtx.audioWorklet) {
      await audioCtx.audioWorklet.addModule('/pcm-capture-worklet.js');
      const worklet = new AudioWorkletNode(audioCtx, 'accsys-pcm-capture');
      workletPortRef = worklet.port;
      workletPortRef.onmessage = (ev: MessageEvent<Float32Array>) => {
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

  let sseHeartbeatTimer: number | null = null;

  const cleanupResources = (sendCloseToServer: boolean) => {
    if (closed) return;
    closed = true;
    window.clearInterval(audioWatchdog);
    if (sseHeartbeatTimer !== null) {
      window.clearInterval(sseHeartbeatTimer);
      sseHeartbeatTimer = null;
    }
    audioCtx.onstatechange = null;
    const sid = sessionId;
    sessionId = null;
    flushPlaybackImmediately();
    try {
      if (workletPortRef) workletPortRef.onmessage = null;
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
    streamAbortCtrl.abort();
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

  // Downstream SSE session to `/api/ai-chat/live/stream` with automatic network-drop recovery
  let sseConnecting = false;
  const openDownstreamStream = async () => {
    if (closed || sseConnecting) return;
    sseConnecting = true;
    streamAbortCtrl.abort();
    const myAbort = new AbortController();
    streamAbortCtrl = myAbort;
    let lastEventAt = Date.now();

    if (sseHeartbeatTimer !== null) window.clearInterval(sseHeartbeatTimer);
    sseHeartbeatTimer = window.setInterval(() => {
      if (closed) return;
      // Server emits heartbeat every 15s; >35s silence means mobile TCP connection stalled
      if (Date.now() - lastEventAt > 35_000) {
        triggerSseReconnect?.();
      }
    }, 5000);

    try {
      const res = await fetch('/api/ai-chat/live/stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-accsys-locale': activeLocale,
        },
        body: JSON.stringify({
          conversationId: activeConversationId,
          targetDraftId: cb.targetDraftId,
          locale: activeLocale,
          source: cb.source ?? 'page',
        }),
        credentials: 'same-origin',
        signal: myAbort.signal,
      });

      if (!res.ok || !res.body) {
        let msg = '無法啟動即時語音連線。';
        try {
          const j = (await res.json()) as { error?: string };
          if (j.error) msg = j.error;
        } catch {
          /* ignore */
        }
        sseConnecting = false;
        cleanupResources(false);
        cb.onError?.(msg);
        cb.onStatusChange?.('ended');
        return;
      }

      sseConnecting = false;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      while (!closed && !myAbort.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        lastEventAt = Date.now();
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
              activeConversationId = ev.conversationId;
              sseReconnectCount = 0;
              cb.onStatusChange?.('live_listening', {
                model: ev.model,
                conversationId: ev.conversationId,
              });
              if (uplinkQueue.length > 0) {
                void pumpUplink();
              }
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
              if (ev.reason === 'user_goodbye') {
                muted = true;
                sessionId = null;
                if (sseHeartbeatTimer !== null) {
                  window.clearInterval(sseHeartbeatTimer);
                  sseHeartbeatTimer = null;
                }
                const remainingSec = Math.max(0, nextPlayTime - audioCtx.currentTime);
                const waitMs =
                  activeSources.size > 0
                    ? Math.min(3500, Math.round(remainingSec * 1000) + 220)
                    : 150;
                window.setTimeout(() => {
                  cleanupResources(false);
                  cb.onStatusChange?.('ended');
                }, waitMs);
                return;
              }
              if (
                ev.reason === 'client_hangup' ||
                ev.reason === 'idle_timeout' ||
                ev.reason === 'max_duration_reached' ||
                ev.reason === 'replaced_by_new_call'
              ) {
                cleanupResources(false);
                cb.onStatusChange?.('ended');
                return;
              }
              // Unexpected server-side stream close -> auto-reconnect transparently
              triggerSseReconnect?.();
              return;
            }
            case 'heartbeat':
              break;
          }
        }
      }

      if (!closed && !myAbort.signal.aborted) {
        triggerSseReconnect?.();
      }
    } catch (err) {
      sseConnecting = false;
      if (closed || myAbort.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      triggerSseReconnect?.();
    }
  };

  triggerSseReconnect = () => {
    if (closed || sseConnecting) return;
    if (sseReconnectCount >= 3) {
      cleanupResources(false);
      cb.onError?.('即時語音通話連線中斷，請重新點擊通話按鈕。');
      cb.onStatusChange?.('ended');
      return;
    }
    sseReconnectCount += 1;
    sessionId = null;
    cb.onStatusChange?.('connecting');
    window.setTimeout(() => {
      if (!closed) void openDownstreamStream();
    }, 350);
  };

  void openDownstreamStream();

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
