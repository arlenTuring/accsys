import { describe, expect, it } from 'vitest';
import { loadAiChatConfig } from './config';
import {
  base64ToFloat32Pcm,
  downsampleFloat32ToInt16Pcm,
  int16PcmToBase64,
  parsePcmSampleRate,
} from './live-call-client';
import {
  encodeClientFrame,
  WebSocketFrameDecoder,
  WS_OPCODE_BINARY,
  WS_OPCODE_CONTINUATION,
  WS_OPCODE_PING,
  WS_OPCODE_TEXT,
} from './rfc6455-ws';
import { drainSsePayloads, mergeStreamedCandidateParts } from './vertex-client';
import { extractReadySentences } from '../tts/streaming-speech';

describe('loadAiChatConfig live duplex settings', () => {
  it('resolves liveLocation to us-central1 when primary location is global', () => {
    const cfg = loadAiChatConfig({
      APP_ORIGIN: 'http://localhost:3001',
      AI_CHAT_PROJECT_ID: 'demo-project',
      AI_CHAT_LOCATION: 'global',
    });
    expect(cfg.liveLocation).toBe('us-central1');
    expect(cfg.liveModel).toBe('gemini-live-2.5-flash-native-audio');
  });

  it('respects explicit AI_CHAT_LIVE_LOCATION and AI_CHAT_LIVE_MODEL overrides', () => {
    const cfg = loadAiChatConfig({
      APP_ORIGIN: 'http://localhost:3001',
      AI_CHAT_PROJECT_ID: 'demo-project',
      AI_CHAT_LIVE_LOCATION: 'asia-northeast1',
      AI_CHAT_LIVE_MODEL: 'gemini-2.5-flash-live-preview',
    });
    expect(cfg.liveLocation).toBe('asia-northeast1');
    expect(cfg.liveModel).toBe('gemini-2.5-flash-live-preview');
  });
});

describe('RFC 6455 WebSocket codec (Route B BidiGenerateContent)', () => {
  it('encodes masked client frames and decodes short + 16-bit payloads across split TCP chunks', () => {
    const decoder = new WebSocketFrameDecoder();
    const shortPayload = Buffer.from('{"setup":{"model":"gemini-live"}}', 'utf8');
    const longPayload = Buffer.from('A'.repeat(2048), 'utf8');

    const f1 = encodeClientFrame(WS_OPCODE_TEXT, shortPayload, Buffer.from([1, 2, 3, 4]));
    const f2 = encodeClientFrame(WS_OPCODE_BINARY, longPayload, Buffer.from([9, 8, 7, 6]));
    const combined = Buffer.concat([f1, f2]);

    // Feed 7 bytes at a time to simulate arbitrary TLS record boundaries
    const out: Array<{ opcode: number; payload: Buffer }> = [];
    for (let i = 0; i < combined.length; i += 7) {
      out.push(...decoder.push(combined.subarray(i, i + 7)));
    }

    expect(out).toHaveLength(2);
    expect(out[0]!.opcode).toBe(WS_OPCODE_TEXT);
    expect(out[0]!.payload.toString('utf8')).toBe(shortPayload.toString('utf8'));
    expect(out[1]!.opcode).toBe(WS_OPCODE_BINARY);
    expect(out[1]!.payload.length).toBe(2048);
    expect(out[1]!.payload.equals(longPayload)).toBe(true);
  });

  it('reassembles fragmented server frames even when a PING control frame arrives mid-fragment', () => {
    const decoder = new WebSocketFrameDecoder();
    const part1 = Buffer.from('{"serverContent":', 'utf8');
    const ping = Buffer.from('hb', 'utf8');
    const part2 = Buffer.from('{"turnComplete":true}}', 'utf8');

    // Unmasked server frame helper
    const serverFrame = (fin: boolean, opcode: number, body: Buffer) =>
      Buffer.concat([Buffer.from([(fin ? 0x80 : 0x00) | opcode, body.length]), body]);

    const stream = Buffer.concat([
      serverFrame(false, WS_OPCODE_TEXT, part1),
      serverFrame(true, WS_OPCODE_PING, ping),
      serverFrame(true, WS_OPCODE_CONTINUATION, part2),
    ]);

    const events = decoder.push(stream);
    expect(events).toHaveLength(2);
    expect(events[0]!.opcode).toBe(WS_OPCODE_PING);
    expect(events[0]!.payload.toString('utf8')).toBe('hb');
    expect(events[1]!.opcode).toBe(WS_OPCODE_TEXT);
    expect(events[1]!.payload.toString('utf8')).toBe(
      '{"serverContent":{"turnComplete":true}}'
    );
  });
});

describe('Vertex AI SSE streaming helpers (Route A low-latency text streaming)', () => {
  it('drains complete SSE payloads and retains partial trailing lines', () => {
    const chunk1 =
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"您好，"}]}}]}\n\n' +
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"已經幫您';
    const r1 = drainSsePayloads(chunk1);
    expect(r1.events).toHaveLength(1);
    expect(r1.events[0]?.candidates?.[0]?.content?.parts?.[0]?.text).toBe('您好，');

    const r2 = drainSsePayloads(
      r1.rest + '填好差旅費用申請單。"}]}}]}\r\n\r\ndata: [DONE]\n\n'
    );
    expect(r2.events).toHaveLength(1);
    expect(r2.events[0]?.candidates?.[0]?.content?.parts?.[0]?.text).toBe(
      '已經幫您填好差旅費用申請單。'
    );
    expect(r2.rest).toBe('');
  });

  it('merges streamed text/thought deltas while preserving thoughtSignature and functionCalls', () => {
    const acc: Parameters<typeof mergeStreamedCandidateParts>[0] = [];

    mergeStreamedCandidateParts(acc, [{ thought: true, text: '先檢查報銷上限...' }]);
    mergeStreamedCandidateParts(acc, [
      { thought: true, text: '交通費合規。', thoughtSignature: 'sig-123' },
    ]);
    mergeStreamedCandidateParts(acc, [{ text: '您好，' }]);
    mergeStreamedCandidateParts(acc, [
      { text: '正在為您建立草稿。', thoughtSignature: 'sig-456' },
    ]);
    mergeStreamedCandidateParts(acc, [
      {
        functionCall: { name: 'create_form_draft', args: { formKey: 'expense' } },
        thoughtSignature: 'sig-fn',
      },
    ]);

    expect(acc).toHaveLength(3);
    expect(acc[0]).toEqual({
      thought: true,
      text: '先檢查報銷上限...交通費合規。',
      thoughtSignature: 'sig-123',
    });
    expect(acc[1]).toEqual({
      text: '您好，正在為您建立草稿。',
      thoughtSignature: 'sig-456',
    });
    expect(acc[2]).toEqual({
      functionCall: { name: 'create_form_draft', args: { formKey: 'expense' } },
      thoughtSignature: 'sig-fn',
    });
  });
});

describe('Sentence-buffered TTS splitter (Route A lookahead speech)', () => {
  it('emits sentences progressively without splitting decimal amounts or numbered prefixes', () => {
    const partial1 = '1. 您好，這筆高鐵差旅費 NT$ 1,490.50 已確認符合規定';
    const r1 = extractReadySentences(partial1, 0, false);
    expect(r1.sentences).toEqual([]);
    expect(r1.nextConsumedLength).toBe(0);

    const partial2 = `${partial1}。請問是否要立即送出審核？目前尚有待補發票`;
    const r2 = extractReadySentences(partial2, r1.nextConsumedLength, false);
    expect(r2.sentences).toEqual([
      '1. 您好，這筆高鐵差旅費 NT$ 1,490.50 已確認符合規定。',
      '請問是否要立即送出審核？',
    ]);

    const r3 = extractReadySentences(partial2, r2.nextConsumedLength, true);
    expect(r3.sentences).toEqual(['目前尚有待補發票']);
    expect(r3.nextConsumedLength).toBe(partial2.length);
  });
});

describe('PCM 16kHz/24kHz audio codec (Route B WebAudio bridge)', () => {
  it('downsamples 48kHz Float32 audio to 16kHz Int16 PCM and round-trips through Base64', () => {
    const input48k = new Float32Array(480); // 10ms @ 48kHz -> 160 samples @ 16kHz
    for (let i = 0; i < input48k.length; i++) {
      input48k[i] = Math.sin((2 * Math.PI * i) / 48);
    }

    const pcm16k = downsampleFloat32ToInt16Pcm(input48k, 48000, 16000);
    expect(pcm16k.length).toBe(160);

    const b64 = int16PcmToBase64(pcm16k);
    const decoded = base64ToFloat32Pcm(b64);
    expect(decoded.length).toBe(160);

    for (let i = 0; i < decoded.length; i++) {
      expect(Math.abs(decoded[i]! - pcm16k[i]! / 32768)).toBeLessThan(1e-3);
    }
  });

  it('parses dynamic PCM sample rates from Vertex inlineData mimeType', () => {
    expect(parsePcmSampleRate('audio/pcm;rate=24000')).toBe(24000);
    expect(parsePcmSampleRate('audio/L16; rate=16000')).toBe(16000);
    expect(parsePcmSampleRate(undefined, 24000)).toBe(24000);
  });
});
