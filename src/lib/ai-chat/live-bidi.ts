import { randomUUID } from 'node:crypto';
import type { CurrentEmployee } from '@/lib/auth/current-employee';
import type { Locale } from '@/lib/i18n/messages';
import { translatePhrase } from '@/lib/i18n/messages';
import { getVertexAccessToken } from './auth';
import { sanitizeBlocks, type AiMessageBlock } from './blocks';
import { requireAiChatConfig, type AiChatConfig } from './config';
import {
  appendMessage,
  createConversation,
  getOwnedConversation,
  listMessages,
} from './conversations';
import { buildWorkState } from './draft-work';
import { bindDraftToConversation } from './drafts';
import {
  boundToolOutput,
  evaluateToolPolicy,
  formatActionableToolError,
  RepeatActionDetector,
} from './harness';
import { mergeOpenResources, type OpenResourceEvent } from './open-resource';
import type { ChatProgressStep } from './progress';
import { connectTlsWebSocket, type TlsWebSocketHandle } from './rfc6455-ws';
import {
  AI_CHAT_ALLOWED_TOOLS,
  AI_CHAT_TOOL_DECLARATIONS,
  executeAiChatTool,
  toolUiLabel,
  type AiToolContext,
} from './tools';
import { buildSystemInstructionForLocale } from './vertex-client';

const ALLOWED_TOOL_SET = new Set<string>(AI_CHAT_ALLOWED_TOOLS);
const IDLE_TIMEOUT_MS = 180_000; // 3 minutes idle
const MAX_SESSION_MS = 15 * 60_000; // 15 minutes max call duration
const SETUP_TIMEOUT_MS = 10_000;

export type LiveClientEvent =
  | {
      type: 'ready';
      sessionId: string;
      conversationId: string;
      model: string;
      mode: 'gemini_live_bidi';
    }
  | {
      type: 'audio';
      pcmBase64: string;
      mimeType: string;
    }
  | {
      type: 'input_transcript';
      delta: string;
      text: string;
    }
  | {
      type: 'output_transcript';
      delta: string;
      text: string;
    }
  | {
      type: 'interrupted';
    }
  | {
      type: 'step';
      step: ChatProgressStep;
    }
  | {
      type: 'ui_patch';
      blocks: AiMessageBlock[];
      openResources: OpenResourceEvent[];
      toolsUsed: string[];
    }
  | {
      type: 'turn_saved';
      conversationId: string;
      userMessageId?: string;
      modelMessageId?: string;
      userText: string;
      replyText: string;
      blocks: AiMessageBlock[];
      openResources: OpenResourceEvent[];
      toolsUsed: string[];
    }
  | {
      type: 'fallback_handsfree';
      reason: string;
      conversationId: string;
    }
  | {
      type: 'closed';
      reason: string;
    }
  | {
      type: 'heartbeat';
      at: number;
    };

type ActiveLiveSession = {
  sessionId: string;
  employeeId: string;
  conversationId: string;
  locale: Locale;
  model: string;
  ws: TlsWebSocketHandle;
  emit: (ev: LiveClientEvent) => void;
  closeSession: (reason: string) => void;
  touchActivity: () => void;
};

/** Global in-process registry (survives Next.js dev HMR module reloads). */
const globalForLive = globalThis as unknown as {
  __accsysLiveSessions?: Map<string, ActiveLiveSession>;
};
const activeSessions: Map<string, ActiveLiveSession> =
  globalForLive.__accsysLiveSessions ?? new Map<string, ActiveLiveSession>();
globalForLive.__accsysLiveSessions = activeSessions;

export function buildVertexBidiWsUrl(liveLocation: string, apiVersion: 'v1beta1' | 'v1' = 'v1beta1'): string {
  const loc = liveLocation === 'global' ? 'us-central1' : liveLocation;
  return `wss://${loc}-aiplatform.googleapis.com/ws/google.cloud.aiplatform.${apiVersion}.LlmBidiService/BidiGenerateContent`;
}

export function buildCandidateLiveModels(configuredModel: string): string[] {
  const candidates = [
    configuredModel,
    'gemini-live-2.5-flash-native-audio',
    'gemini-live-2.5-flash-preview-native-audio-09-2025',
    'gemini-2.0-flash-live-preview-04-09',
    'gemini-live-2.5-flash',
  ];
  return [...new Set(candidates.map((m) => m.trim()).filter(Boolean))];
}

function buildLiveVoiceSystemPrompt(
  locale: Locale,
  workState: string,
  recentHistorySummary: string
): string {
  const base = buildSystemInstructionForLocale(locale);
  const voiceGuidance =
    locale === 'en'
      ? [
          '[LIVE REAL-TIME VOICE CALL MODE]',
          'You are currently on a live, full-duplex voice call with the employee.',
          '1. Keep spoken answers concise, warm, natural, and conversational (typically 1 to 3 clear sentences). Do NOT read out raw UUIDs, JSON keys, or URLs aloud.',
          '2. Whenever the employee asks to create/edit an application draft, check approvals, approve/return a document, or look up company regulations/announcements, immediately call the corresponding tool so the right-side screen updates live while you speak a brief confirmation.',
        ].join('\n')
      : locale === 'ja'
        ? [
            '【リアルタイム双方向音声通話モード】',
            '現在、社員とリアルタイムの音声通話中です。',
            '1. 音声での回答は自然で簡潔な話し言葉（1〜3文程度）にしてください。UUIDやURL、記号をそのまま読み上げないでください。',
            '2. 申請書の下書き作成・修正、承認待ち確認、代理承認・差戻し、社内規程や社内報の照会を求められた場合は、直ちに対応するツールを呼び出して画面右側のパネルをリアルタイム更新し、音声で簡潔に結果をお伝えください。',
          ].join('\n')
        : [
            '【即時全雙工語音通話模式（Gemini Live）】',
            '你目前正在與這位同仁進行即時雙向語音通話（可隨時插話互動）。',
            '1. 口語回覆請保持自然、親切、精簡扼要（每次以 1 到 3 句重點口語說明為原則），絕對不要在語音中逐字唸出 UUID、網址路徑或排版符號。',
            '2. 當同仁口頭要求建立或修改申請單草稿、查詢待簽核／個人單據、代為核准／退回、或查詢公司規章與公告時，請立即呼叫對應工具，讓同仁畫面右側的表單面板或單據卡片即時同步彈出與更新，再用簡短口語告知已填入哪些欄位或還缺哪一項資訊。',
          ].join('\n');

  const blocks = [base, voiceGuidance, workState];
  if (recentHistorySummary) {
    blocks.push(`【本對話近期脈絡摘要】\n${recentHistorySummary}`);
  }
  return blocks.join('\n\n');
}

type BidiServerMessage = {
  setupComplete?: Record<string, unknown>;
  serverContent?: {
    modelTurn?: {
      parts?: Array<{
        text?: string;
        thought?: boolean;
        inlineData?: { mimeType?: string; data?: string };
      }>;
    };
    turnComplete?: boolean;
    interrupted?: boolean;
    inputTranscription?: { text?: string; finished?: boolean };
    outputTranscription?: { text?: string; finished?: boolean };
  };
  toolCall?: {
    functionCalls?: Array<{
      id?: string;
      name?: string;
      args?: Record<string, unknown>;
    }>;
  };
  toolCallCancellation?: {
    ids?: string[];
  };
  error?: { code?: number; message?: string };
};

async function tryOpenModelBidiSocket(params: {
  cfg: AiChatConfig;
  token: string;
  model: string;
  apiVersion: 'v1beta1' | 'v1';
  systemPrompt: string;
  signal?: AbortSignal;
  onServerMessage: (msg: BidiServerMessage) => void;
  onDisconnected: (reason: string) => void;
}): Promise<TlsWebSocketHandle> {
  const wsUrl = buildVertexBidiWsUrl(params.cfg.liveLocation, params.apiVersion);
  const modelUri = `projects/${params.cfg.projectId}/locations/${params.cfg.liveLocation}/publishers/google/models/${params.model}`;

  return new Promise<TlsWebSocketHandle>((resolve, reject) => {
    let setupResolved = false;
    let handleRef: TlsWebSocketHandle | null = null;

    const setupTimer = setTimeout(() => {
      if (!setupResolved) {
        setupResolved = true;
        handleRef?.close(1000, 'setup_timeout');
        reject(new Error(`live_setup_timeout:${params.model}`));
      }
    }, SETUP_TIMEOUT_MS);

    connectTlsWebSocket({
      url: wsUrl,
      headers: {
        Authorization: `Bearer ${params.token}`,
        'x-goog-user-project': params.cfg.projectId,
      },
      handshakeTimeoutMs: 8_000,
      signal: params.signal,
      onMessage: (rawText) => {
        let parsed: BidiServerMessage;
        try {
          parsed = JSON.parse(rawText) as BidiServerMessage;
        } catch {
          return;
        }
        if (parsed.error && !setupResolved) {
          setupResolved = true;
          clearTimeout(setupTimer);
          handleRef?.close(1000, 'setup_error');
          reject(
            new Error(
              `live_setup_error:${params.model}:${parsed.error.message ?? parsed.error.code ?? 'unknown'}`
            )
          );
          return;
        }
        if (parsed.setupComplete && !setupResolved) {
          setupResolved = true;
          clearTimeout(setupTimer);
          if (handleRef) resolve(handleRef);
          return;
        }
        if (setupResolved) {
          params.onServerMessage(parsed);
        }
      },
      onClose: (code, reason) => {
        clearTimeout(setupTimer);
        if (!setupResolved) {
          setupResolved = true;
          reject(new Error(`live_closed_before_setup:${params.model}:${code}:${reason}`));
        } else {
          params.onDisconnected(reason || `closed_${code}`);
        }
      },
      onError: (err) => {
        clearTimeout(setupTimer);
        if (!setupResolved) {
          setupResolved = true;
          reject(err);
        }
      },
    })
      .then((ws) => {
        handleRef = ws;
        ws.sendJson({
          setup: {
            model: modelUri,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: 'Aoede',
                  },
                },
              },
            },
            systemInstruction: {
              parts: [{ text: params.systemPrompt }],
            },
            tools: [{ functionDeclarations: AI_CHAT_TOOL_DECLARATIONS }],
            inputAudioTranscription: {},
            outputAudioTranscription: {},
          },
        });
      })
      .catch((err) => {
        clearTimeout(setupTimer);
        if (!setupResolved) {
          setupResolved = true;
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
  });
}

export async function startLiveBidiSession(params: {
  employee: CurrentEmployee;
  conversationId?: string | null;
  targetDraftId?: string | null;
  locale: Locale;
  emit: (event: LiveClientEvent) => void;
  signal?: AbortSignal;
}): Promise<{ ok: true; sessionId: string; conversationId: string; model: string } | { ok: false; conversationId: string; reason: string }> {
  const { employee, locale, emit } = params;

  // Ensure a valid owned conversation exists so every spoken turn & created draft persists cleanly
  let conversationId = params.conversationId ?? null;
  if (conversationId) {
    const owned = await getOwnedConversation(employee.id, conversationId);
    if (!owned) conversationId = null;
  }
  if (!conversationId) {
    const created = await createConversation(employee.id, '即時語音對話');
    conversationId = created.id;
  }

  // Close any previous live session belonging to the same employee
  for (const [id, existing] of activeSessions.entries()) {
    if (existing.employeeId === employee.id) {
      existing.closeSession('replaced_by_new_call');
      activeSessions.delete(id);
    }
  }

  let cfg: AiChatConfig;
  let token: string;
  try {
    cfg = requireAiChatConfig();
    const auth = await getVertexAccessToken(cfg);
    token = auth.token;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'missing_vertex_credentials';
    return { ok: false, conversationId, reason: msg };
  }

  let focusDraftId: string | null = null;
  if (params.targetDraftId && /^[0-9a-f-]{36}$/i.test(params.targetDraftId)) {
    const bound = await bindDraftToConversation({
      conversationId,
      draftId: params.targetDraftId,
      ownerEmployeeId: employee.id,
    });
    if (bound.ok) focusDraftId = bound.draft.id;
  }

  const [workState, priorMessagesResult] = await Promise.all([
    buildWorkState({
      conversationId,
      ownerEmployeeId: employee.id,
      focusDraftId,
      userMessage: '',
    }),
    listMessages(conversationId, employee.id, 8),
  ]);

  const recentHistorySummary = priorMessagesResult.messages
    .filter((m) => (m.role === 'user' || m.role === 'model') && m.contentText.trim())
    .slice(-6)
    .map((m) => `${m.role === 'user' ? '員工' : 'AI'}：${m.contentText.replace(/\s+/g, ' ').slice(0, 220)}`)
    .join('\n');

  const systemPrompt = buildLiveVoiceSystemPrompt(locale, workState, recentHistorySummary);
  const sessionId = randomUUID();

  // Mutable per-turn accumulators inside this live call
  let userTranscriptBuf = '';
  let modelTranscriptBuf = '';
  let modelTextFallbackBuf = '';
  let turnBlocks: AiMessageBlock[] = [];
  let turnOpenResources: OpenResourceEvent[] = [];
  let turnToolsUsed: string[] = [];
  const turnToolsSet = new Set<string>();
  let repeatDetector = new RepeatActionDetector(3);
  let persistingChain: Promise<void> = Promise.resolve();
  let sessionClosed = false;

  let wsHandle: TlsWebSocketHandle | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let maxDurationTimer: ReturnType<typeof setTimeout> | null = null;

  const closeSession = (reason: string) => {
    if (sessionClosed) return;
    sessionClosed = true;
    if (idleTimer) clearTimeout(idleTimer);
    if (maxDurationTimer) clearTimeout(maxDurationTimer);
    activeSessions.delete(sessionId);
    wsHandle?.close(1000, reason);
    try {
      emit({ type: 'closed', reason });
    } catch {
      /* stream already closed */
    }
  };

  const resetIdleTimer = () => {
    if (sessionClosed) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => closeSession('idle_timeout'), IDLE_TIMEOUT_MS);
  };

  const flushCompletedTurnToDb = () => {
    const uText = userTranscriptBuf.trim();
    const mText = (modelTranscriptBuf.trim() || modelTextFallbackBuf.trim()).replace(/\*\*/g, '');
    const blocksSnapshot = [...turnBlocks];
    const openSnapshot = [...turnOpenResources];
    const toolsSnapshot = [...turnToolsUsed];

    userTranscriptBuf = '';
    modelTranscriptBuf = '';
    modelTextFallbackBuf = '';
    turnBlocks = [];
    turnOpenResources = [];
    turnToolsUsed = [];
    turnToolsSet.clear();

    if (!uText && !mText && blocksSnapshot.length === 0) return;

    const targetConvId = conversationId!;
    persistingChain = persistingChain
      .then(async () => {
        let userMsgId: string | undefined;
        let modelMsgId: string | undefined;
        if (uText) {
          const u = await appendMessage({
            conversationId: targetConvId,
            ownerEmployeeId: employee.id,
            role: 'user',
            contentText: uText,
            clientMessageId: `live_u_${randomUUID()}`,
          });
          userMsgId = u.id;
        }
        if (mText || blocksSnapshot.length > 0) {
          const safeBlocks = sanitizeBlocks(blocksSnapshot, targetConvId);
          const mergedOpen = mergeOpenResources(openSnapshot);
          const fallbackLabel =
            locale === 'en'
              ? '(Voice response completed)'
              : locale === 'ja'
                ? '（音声で回答しました）'
                : '（已透過即時語音回覆）';
          const m = await appendMessage({
            conversationId: targetConvId,
            ownerEmployeeId: employee.id,
            role: 'model',
            contentText: mText || fallbackLabel,
            toolsUsed: toolsSnapshot,
            blocks: safeBlocks,
          });
          modelMsgId = m.id;
          emit({
            type: 'turn_saved',
            conversationId: targetConvId,
            userMessageId: userMsgId,
            modelMessageId: modelMsgId,
            userText: uText,
            replyText: mText || fallbackLabel,
            blocks: safeBlocks,
            openResources: mergedOpen,
            toolsUsed: toolsSnapshot,
          });
        }
      })
      .catch((err) => {
        console.error('[ai-chat/live] failed to persist voice turn', err);
      });
  };

  const handleToolCalls = async (
    calls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>
  ) => {
    const validCalls = calls.filter(
      (c): c is { id?: string; name: string; args?: Record<string, unknown> } =>
        Boolean(c && typeof c.name === 'string' && c.name)
    );
    if (validCalls.length === 0 || !wsHandle || wsHandle.isClosed) return;

    const toolCtx: AiToolContext = {
      conversationId: conversationId!,
      ownerEmployeeId: employee.id,
      turnId: `live_${randomUUID()}`,
      recentStagedIds: [],
      actor: employee,
      locale,
    };

    const functionResponses: Array<Record<string, unknown>> = [];
    let taintedInBatch = false;

    for (let i = 0; i < validCalls.length; i++) {
      const fc = validCalls[i]!;
      const args = fc.args ?? {};
      const stepId = `live_tool_${Date.now()}_${i}`;
      const startedAt = Date.now();
      const label = toolUiLabel(fc.name, locale);

      const repeat = repeatDetector.recordAndCheck(fc.name, args);
      if (repeat.repeated) {
        const errResp = formatActionableToolError({
          toolName: fc.name,
          errorCode: 'repeated_tool_call',
          reason: `重複呼叫 ${fc.name} 已自動攔截。`,
          stateChanged: false,
        });
        functionResponses.push({
          ...(fc.id ? { id: fc.id } : {}),
          name: fc.name,
          response: errResp,
        });
        continue;
      }

      const policy = evaluateToolPolicy(fc.name, args, ALLOWED_TOOL_SET, {
        taintedByUntrustedOutput: taintedInBatch,
      });
      if (policy.decision === 'deny') {
        const denyResp = formatActionableToolError({
          toolName: fc.name,
          errorCode: 'policy_denied',
          reason: policy.reason ?? '違反安全政策',
          stateChanged: false,
        });
        functionResponses.push({
          ...(fc.id ? { id: fc.id } : {}),
          name: fc.name,
          response: denyResp,
        });
        continue;
      }

      emit({
        type: 'step',
        step: {
          id: stepId,
          kind: 'tool',
          label,
          status: 'running',
          startedAt,
        },
      });

      const result = await executeAiChatTool(fc.name, args, toolCtx);
      let resp = (result.response ?? {}) as Record<string, unknown>;
      if (!result.ok && !resp.recovery) {
        resp = {
          ...resp,
          ...formatActionableToolError({
            toolName: fc.name,
            errorCode: typeof resp.error === 'string' ? resp.error : 'tool_execution_failed',
            reason:
              typeof resp.message === 'string'
                ? resp.message
                : translatePhrase('工具執行失敗', locale),
            stateChanged: false,
          }),
        };
      }
      const bounded = await boundToolOutput(fc.name, resp);
      if (bounded.promptInjectionDetected) {
        taintedInBatch = true;
      }
      resp = bounded.response;

      emit({
        type: 'step',
        step: {
          id: stepId,
          kind: 'tool',
          label: result.label || label,
          status: result.ok ? 'done' : 'error',
          detail:
            typeof resp.message === 'string'
              ? resp.message.slice(0, 200)
              : undefined,
          startedAt,
          endedAt: Date.now(),
        },
      });

      if (result.ok && !turnToolsSet.has(result.label)) {
        turnToolsSet.add(result.label);
        turnToolsUsed.push(result.label);
      }
      if (result.blocks?.length) {
        turnBlocks.push(...result.blocks);
      }
      if (result.openResources?.length) {
        turnOpenResources.push(...result.openResources);
      }

      // Immediately stream UI patches (right-side DraftPanel / Submission cards) BEFORE model even finishes speaking!
      if (result.blocks?.length || result.openResources?.length) {
        emit({
          type: 'ui_patch',
          blocks: sanitizeBlocks(turnBlocks, conversationId!),
          openResources: mergeOpenResources(turnOpenResources),
          toolsUsed: [...turnToolsUsed],
        });
      }

      functionResponses.push({
        ...(fc.id ? { id: fc.id } : {}),
        name: fc.name,
        response: resp,
      });
    }

    if (!wsHandle.isClosed && functionResponses.length > 0) {
      wsHandle.sendJson({
        toolResponse: {
          functionResponses,
        },
      });
    }
  };

  const onServerMessage = (msg: BidiServerMessage) => {
    resetIdleTimer();

    if (msg.toolCall?.functionCalls?.length) {
      void handleToolCalls(msg.toolCall.functionCalls);
    }

    const sc = msg.serverContent;
    if (!sc) return;

    if (sc.interrupted) {
      emit({ type: 'interrupted' });
    }

    if (typeof sc.inputTranscription?.text === 'string' && sc.inputTranscription.text) {
      const delta = sc.inputTranscription.text;
      userTranscriptBuf += delta;
      emit({
        type: 'input_transcript',
        delta,
        text: userTranscriptBuf.trim(),
      });
    }

    if (typeof sc.outputTranscription?.text === 'string' && sc.outputTranscription.text) {
      const delta = sc.outputTranscription.text.replace(/\*\*/g, '');
      modelTranscriptBuf += delta;
      emit({
        type: 'output_transcript',
        delta,
        text: modelTranscriptBuf.trim(),
      });
    }

    if (sc.modelTurn?.parts?.length) {
      for (const part of sc.modelTurn.parts) {
        if (
          part.inlineData?.data &&
          typeof part.inlineData.mimeType === 'string' &&
          part.inlineData.mimeType.startsWith('audio/pcm')
        ) {
          emit({
            type: 'audio',
            pcmBase64: part.inlineData.data,
            mimeType: part.inlineData.mimeType,
          });
        } else if (!part.thought && typeof part.text === 'string' && part.text) {
          const clean = part.text.replace(/\*\*/g, '');
          modelTextFallbackBuf += clean;
          if (!modelTranscriptBuf) {
            emit({
              type: 'output_transcript',
              delta: clean,
              text: modelTextFallbackBuf.trim(),
            });
          }
        }
      }
    }

    if (sc.turnComplete) {
      repeatDetector = new RepeatActionDetector(3);
      flushCompletedTurnToDb();
    }
  };

  const candidates = buildCandidateLiveModels(cfg.liveModel);
  const errors: string[] = [];
  let connectedModel: string | null = null;

  for (const candidateModel of candidates) {
    if (params.signal?.aborted) break;
    try {
      wsHandle = await tryOpenModelBidiSocket({
        cfg,
        token,
        model: candidateModel,
        apiVersion: 'v1beta1',
        systemPrompt,
        signal: params.signal,
        onServerMessage,
        onDisconnected: (reason) => closeSession(reason),
      });
      connectedModel = candidateModel;
      break;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      errors.push(errMsg);
      // If auth/network itself failed (e.g. 401/403), do not spam retries across 4 model names
      if (/ws_http_401|ws_http_403|ENOTFOUND|ECONNREFUSED/.test(errMsg)) {
        break;
      }
    }
  }

  if (!wsHandle || !connectedModel) {
    return {
      ok: false,
      conversationId,
      reason: errors[0] ?? 'live_bidi_unavailable',
    };
  }

  resetIdleTimer();
  maxDurationTimer = setTimeout(() => closeSession('max_duration_reached'), MAX_SESSION_MS);

  activeSessions.set(sessionId, {
    sessionId,
    employeeId: employee.id,
    conversationId,
    locale,
    model: connectedModel,
    ws: wsHandle,
    emit,
    closeSession,
    touchActivity: resetIdleTimer,
  });

  emit({
    type: 'ready',
    sessionId,
    conversationId,
    model: connectedModel,
    mode: 'gemini_live_bidi',
  });

  return {
    ok: true,
    sessionId,
    conversationId,
    model: connectedModel,
  };
}

export type LiveSessionInputPayload =
  | {
      sessionId: string;
      kind: 'audio';
      pcmBase64: string;
      mimeType?: string;
    }
  | {
      sessionId: string;
      kind: 'audio_stream_end';
    }
  | {
      sessionId: string;
      kind: 'text';
      text: string;
    }
  | {
      sessionId: string;
      kind: 'close';
    };

export function sendLiveSessionInput(
  employeeId: string,
  payload: LiveSessionInputPayload
): { ok: true } | { ok: false; error: string } {
  const session = activeSessions.get(payload.sessionId);
  if (!session || session.employeeId !== employeeId) {
    return { ok: false, error: 'session_not_found' };
  }
  if (session.ws.isClosed) {
    activeSessions.delete(payload.sessionId);
    return { ok: false, error: 'session_closed' };
  }

  session.touchActivity();

  if (payload.kind === 'close') {
    session.closeSession('client_hangup');
    return { ok: true };
  }

  if (payload.kind === 'audio') {
    // SEC-12: Cap single base64 audio frame (~192 KB PCM) and restrict MIME type
    if (
      typeof payload.pcmBase64 !== 'string' ||
      !payload.pcmBase64 ||
      payload.pcmBase64.length > 256_000
    ) {
      return { ok: false, error: 'invalid_audio_chunk' };
    }
    const safeMime =
      typeof payload.mimeType === 'string' && /^audio\/[a-z0-9.+-]+(?:;\s*rate=\d{4,6})?$/i.test(payload.mimeType)
        ? payload.mimeType
        : 'audio/pcm;rate=16000';
    session.ws.sendJson({
      realtimeInput: {
        mediaChunks: [
          {
            mimeType: safeMime,
            data: payload.pcmBase64,
          },
        ],
      },
    });
    return { ok: true };
  }

  if (payload.kind === 'audio_stream_end') {
    session.ws.sendJson({
      realtimeInput: {
        audioStreamEnd: true,
      },
    });
    return { ok: true };
  }

  if (payload.kind === 'text') {
    const clean = payload.text.trim().slice(0, 4000);
    if (!clean) return { ok: false, error: 'empty_text' };
    session.ws.sendJson({
      clientContent: {
        turns: [
          {
            role: 'user',
            parts: [{ text: clean }],
          },
        ],
        turnComplete: true,
      },
    });
    return { ok: true };
  }

  return { ok: false, error: 'unsupported_input_kind' };
}
