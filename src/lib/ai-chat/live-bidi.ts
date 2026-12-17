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
import { calendarContext, getLiveVoiceFormSchemasSummary } from './draft-work';
import { bindDraftToConversation, listConversationDrafts, listDraftLibrary } from './drafts';
import { WELCOME_CLIENT_MESSAGE_ID_PREFIX } from './welcome';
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
  reconnecting: boolean;
  emit: (ev: LiveClientEvent) => void;
  closeSession: (reason: string) => void;
  touchActivity: () => void;
};

/**
 * Ensures every `FunctionResponse.response` sent over Vertex BidiGenerateContent
 * is a valid, bounded JSON Object (`google.protobuf.Struct`) with zero `undefined`
 * or oversized nested blobs that could cause Vertex to close the WebSocket.
 */
function sanitizeForVertexStruct(raw: unknown): Record<string, unknown> {
  try {
    const clean = JSON.parse(JSON.stringify(raw ?? {})) as unknown;
    const obj: Record<string, unknown> =
      clean && typeof clean === 'object' && !Array.isArray(clean)
        ? (clean as Record<string, unknown>)
        : { result: clean };
    const serialized = JSON.stringify(obj);
    if (serialized.length <= 18_000) return obj;
    // Trim overly large tables/arrays while keeping ok/draftId/version/saved/rejected/missing intact
    const compact: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'tables' || k === 'spec') continue;
      compact[k] = v;
    }
    const compactStr = JSON.stringify(compact);
    if (compactStr.length <= 18_000) return compact;
    return {
      ok: Boolean(obj.ok),
      summary: compactStr.slice(0, 14_000),
      truncated: true,
    };
  } catch {
    return { ok: false, error: 'serialization_failed' };
  }
}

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
  const candidates = [configuredModel, 'gemini-live-2.5-flash-native-audio'];
  return [...new Set(candidates.map((m) => m.trim()).filter(Boolean))];
}

export function isVoiceGoodbyeUtterance(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  return /(?:再見|掰掰|拜拜|先這樣(?:就好|吧|了)?|結束通話|結束對話|關閉對話|關閉語音|掛斷(?:電話|通話)?|不用了.*?(?:謝謝|感謝|再見|掰掰|拜拜)|(?:謝謝|感謝).*?(?:再見|掰掰|拜拜)|沒事了.*?(?:謝謝|再見|掰掰|拜拜)|\b(?:bye(?:\s*-?\s*bye)?|goodbye|hang\s*up|end\s*call)\b)/i.test(
    clean
  );
}

export function isModelFarewellReply(modelText: string): boolean {
  const clean = modelText.trim();
  if (!clean || clean.length > 90) return false;
  if (/[？?]/.test(clean)) return false;
  return /^(?:好的|好|沒問題|不客氣|感謝您的使用|謝謝您)?[，,、！!。\s]*(?:那我們先這樣|先這樣)?[，,、！!。\s]*(?:再見|掰掰|拜拜|祝您有美好的一天|祝您順心|祝您工作順利|有需要隨時(?:再)?(?:找我|呼叫我|跟我說))/i.test(
    clean
  );
}

function wantsOpenDraftFromText(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  return /(?:開啟|打開|查看|檢視|載入|繼續填|繼續編輯|叫出|切換到).*?(?:草稿|費用|報支|請購|採購|驗收|用印|差旅|公出|預算|資產|申請單)/i.test(
    clean
  );
}

function claimsOpenedDraftInReply(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  return (
    /(?:已|已經)(?:幫您|為您|替您)?(?:開啟|打開|載入|切換).*?(?:草稿|申請單|報支單|請購單|採購單|驗收單|用印)/i.test(
      clean
    ) ||
    /(?:開啟|打開)(?:了|這張).*?(?:草稿|申請單|報支單).*?(?:還缺少|尚缺|需要幫您填入)/i.test(clean)
  );
}

function buildLiveVoiceSystemPrompt(
  locale: Locale,
  workState: string,
  formSchemasSummary: string,
  recentHistorySummary: string
): string {
  const base = buildSystemInstructionForLocale(locale);
  const voiceGuidance =
    locale === 'en'
      ? [
          '[LIVE REAL-TIME VOICE CALL MODE]',
          'You are currently on a live, full-duplex voice call with the employee.',
          '1. Keep spoken answers concise, warm, natural, and conversational (typically 1 to 3 clear sentences). Do NOT read out raw UUIDs, JSON keys, or URLs aloud.',
          '2. Do NOT proactively fetch or recite pending approvals, unfinished drafts, or to-do lists when the call starts or on a simple greeting — wait until the employee explicitly asks.',
          '3. Whenever the employee asks to open/view an existing draft or create/edit an application draft, immediately call `describe_application_draft` or `create_application_draft` / `update_application_draft` so the screen opens and updates the document live. Never say you opened a draft without calling the tool.',
          '4. When the employee says goodbye ("bye", "goodbye", "end call", "再見", "掰掰"), reply with a brief polite farewell and call `end_voice_call` to close the voice session automatically.',
        ].join('\n')
      : locale === 'ja'
        ? [
            '【リアルタイム双方向音声通話モード】',
            '現在、社員とリアルタイムの音声通話中です。',
            '1. 音声での回答は自然で簡潔な話し言葉（1〜3文程度）にしてください。UUIDやURL、記号をそのまま読み上げないでください。',
            '2. 通話開始時や挨拶の段階では、未処理の承認案件や下書きを自発的に読み上げないでください（ユーザーが尋ねた時のみ照会してください）。',
            '3. 下書きを開く・確認する・編集するよう求められた場合は、必ず `describe_application_draft` または `create_application_draft` / `update_application_draft` を呼び出して画面上にフォームを開いてください。ツールを呼ばずに「開きました」と言わないでください。',
            '4. ユーザーが「さようなら」「バイバイ」「通話終了」など終了の挨拶をした場合は、簡潔に挨拶して `end_voice_call` を呼び出し、通話を自動終了してください。',
          ].join('\n')
        : [
            '【即時全雙工語音通話模式（Gemini Live）】',
            '你目前正在與這位同仁進行即時雙向語音通話（可隨時插話互動）。',
            '1. 請一律使用台灣繁體中文（Traditional Chinese, zh-TW）進行自然、親切、精簡扼要的口語回覆（每次以 1 到 3 句重點口語說明為原則），絕對不要在語音中逐字唸出 UUID、網址路徑或排版符號。',
            '2. 重要：剛開啟語音或同仁只打招呼（如「你好」、「喂」）時，請只用簡短一句話親切問候（例如：「您好，請問需要什麼協助？」），絕對不要在開頭主動去拿或播報待簽核單據、未完成草稿或待辦事項，以免造成語音卡頓；只有當同仁主動開口要求查詢待辦、待簽核或要求開啟草稿時，才呼叫對應工具。',
            '3. 當同仁口頭要求「開啟／打開／查看／繼續填寫某張草稿」（例如「開啟費用申請單草稿」）時，必須立即呼叫 `describe_application_draft` 工具（可傳 `form_key` 如 `expense-claim` 或 `query`），讓多單據畫面真正載入並打開該張草稿，絕對不可不呼叫工具就口頭宣稱「已經幫您開啟」。',
            '4. 當同仁說出「再見」、「掰掰」、「拜拜」、「先這樣」、「結束通話」、「關閉對話」或「不用了謝謝」等結束語句時，請簡短禮貌道別並立即呼叫 `end_voice_call` 工具，讓系統自動關閉整個語音對話。',
          ].join('\n');

  const blocks = [base, voiceGuidance, workState];
  if (formSchemasSummary) {
    blocks.push(formSchemasSummary);
  }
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
  goAway?: { timeLeft?: string };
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

  const buildFreshPrompt = async () => {
    const [formsSummary, priorMsgs, convDrafts, libDrafts] = await Promise.all([
      getLiveVoiceFormSchemasSummary(employee.id).catch(() => ''),
      listMessages(conversationId!, employee.id, 8).catch(() => ({ messages: [], hasOlder: false })),
      listConversationDrafts(conversationId!, employee.id).catch(() => []),
      listDraftLibrary({ ownerEmployeeId: employee.id, status: 'draft', limit: 6 }).catch(() => ({
        items: [],
        total: 0,
      })),
    ]);

    const seenDraftIds = new Set<string>();
    const activeDrafts = [...convDrafts, ...libDrafts.items].filter((d) => {
      if (d.status !== 'draft' || seenDraftIds.has(d.id)) return false;
      seenDraftIds.add(d.id);
      return true;
    });

    const draftIndexLines =
      activeDrafts.length > 0
        ? [
            '【系統草稿索引（僅供使用者主動要求開啟或編輯草稿時查表使用；語音開頭請勿主動播報）】',
            ...activeDrafts.slice(0, 6).map(
              (d, idx) =>
                `${idx === 0 && d.id === focusDraftId ? '▶ 畫面目前焦點草稿' : '・可用草稿'} draft_id="${d.id}"｜form_key="${d.formDefinitionKey}"｜標題="${d.title}"｜version=${d.version}（當使用者要求開啟、檢視或繼續填寫此草稿時，必須呼叫 describe_application_draft 工具傳入此 draft_id 才能在畫面上打開表單）`
            ),
          ].join('\n')
        : '【系統草稿索引】目前無未完成草稿。';

    const lightweightState = [
      '【系統工作狀態｜輕量即時語音模式】',
      calendarContext(),
      `當前登入員工（本人／申請人）：${employee.name}（工號：${employee.employeeCode}｜部門：${employee.departmentName}${employee.title ? `｜職稱：${employee.title}` : ''}）`,
      draftIndexLines,
    ].join('\n');

    const hist = priorMsgs.messages
      .filter(
        (m) =>
          (m.role === 'user' || m.role === 'model') &&
          m.contentText.trim() &&
          !(
            typeof m.clientMessageId === 'string' &&
            m.clientMessageId.startsWith(WELCOME_CLIENT_MESSAGE_ID_PREFIX)
          )
      )
      .slice(-4)
      .map((m) => `${m.role === 'user' ? '員工' : 'AI'}：${m.contentText.replace(/\s+/g, ' ').slice(0, 180)}`)
      .join('\n');
    return buildLiveVoiceSystemPrompt(locale, lightweightState, formsSummary, hist);
  };

  const systemPrompt = await buildFreshPrompt();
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
  let pendingGoodbyeHangup = false;
  let reconnectAttempts = 0;

  let wsHandle: TlsWebSocketHandle | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let maxDurationTimer: ReturnType<typeof setTimeout> | null = null;
  let wsPingTimer: ReturnType<typeof setInterval> | null = null;

  const closeSession = (reason: string) => {
    if (sessionClosed) return;
    sessionClosed = true;
    if (idleTimer) clearTimeout(idleTimer);
    if (maxDurationTimer) clearTimeout(maxDurationTimer);
    if (wsPingTimer) clearInterval(wsPingTimer);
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
    const shouldHangup =
      pendingGoodbyeHangup || isVoiceGoodbyeUtterance(uText) || isModelFarewellReply(mText);

    userTranscriptBuf = '';
    modelTranscriptBuf = '';
    modelTextFallbackBuf = '';
    turnBlocks = [];
    turnOpenResources = [];
    turnToolsUsed = [];
    turnToolsSet.clear();

    if (!mText && blocksSnapshot.length === 0 && !shouldHangup) return;

    const targetConvId = conversationId!;
    persistingChain = persistingChain
      .then(async () => {
        // Guarantee: if user asked to open a draft or AI claimed it opened a draft without emitting open_resource,
        // deterministically resolve and open the matching draft on the server!
        if (
          openSnapshot.length === 0 &&
          !shouldHangup &&
          (wantsOpenDraftFromText(uText) || claimsOpenedDraftInReply(mText))
        ) {
          try {
            const autoOpened = await executeAiChatTool(
              'describe_application_draft',
              { query: uText || mText },
              {
                conversationId: targetConvId,
                ownerEmployeeId: employee.id,
                actor: employee,
                locale,
              }
            );
            if (autoOpened.ok) {
              if (autoOpened.blocks?.length) blocksSnapshot.push(...autoOpened.blocks);
              if (autoOpened.openResources?.length) openSnapshot.push(...autoOpened.openResources);
              if (autoOpened.label && !toolsSnapshot.includes(autoOpened.label)) {
                toolsSnapshot.push(autoOpened.label);
              }
              emit({
                type: 'ui_patch',
                blocks: sanitizeBlocks(blocksSnapshot, targetConvId),
                openResources: mergeOpenResources(openSnapshot),
                toolsUsed: [...toolsSnapshot],
              });
            }
          } catch {
            /* ignore fallback auto-open error */
          }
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
          emit({
            type: 'turn_saved',
            conversationId: targetConvId,
            modelMessageId: m.id,
            userText: uText,
            replyText: mText || fallbackLabel,
            blocks: safeBlocks,
            openResources: mergedOpen,
            toolsUsed: toolsSnapshot,
          });
        }

        if (shouldHangup) {
          closeSession('user_goodbye');
        }
      })
      .catch((err) => {
        console.error('[ai-chat/live] failed to persist voice turn', err);
        if (shouldHangup) {
          closeSession('user_goodbye');
        }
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

      let resp: Record<string, unknown>;
      try {
        const result = await executeAiChatTool(fc.name, args, toolCtx);
        resp = (result.response ?? {}) as Record<string, unknown>;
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

        if (fc.name === 'end_voice_call' && result.ok) {
          pendingGoodbyeHangup = true;
          setTimeout(() => {
            if (!sessionClosed) {
              flushCompletedTurnToDb();
              closeSession('user_goodbye');
            }
          }, 3200);
        }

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

        if (result.blocks?.length || result.openResources?.length) {
          emit({
            type: 'ui_patch',
            blocks: sanitizeBlocks(turnBlocks, conversationId!),
            openResources: mergeOpenResources(turnOpenResources),
            toolsUsed: [...turnToolsUsed],
          });
        }
      } catch (toolErr) {
        const errMsg = toolErr instanceof Error ? toolErr.message : 'tool_exception';
        console.error('[ai-chat/live] tool execution exception', fc.name, errMsg);
        resp = formatActionableToolError({
          toolName: fc.name,
          errorCode: 'tool_exception',
          reason: translatePhrase('工具執行失敗', locale),
          stateChanged: false,
        });
        emit({
          type: 'step',
          step: {
            id: stepId,
            kind: 'tool',
            label,
            status: 'error',
            startedAt,
            endedAt: Date.now(),
          },
        });
      }

      functionResponses.push({
        ...(fc.id ? { id: fc.id } : {}),
        name: fc.name,
        response: sanitizeForVertexStruct(resp),
      });
    }

    if (wsHandle && !wsHandle.isClosed && functionResponses.length > 0) {
      wsHandle.sendJson({
        toolResponse: {
          functionResponses,
        },
      });
    }
  };

  const onServerMessage = (msg: BidiServerMessage) => {
    resetIdleTimer();

    if (msg.error || msg.goAway) {
      console.warn('[ai-chat/live] upstream Vertex event:', msg.error ?? msg.goAway);
      if (msg.goAway) {
        void reconnectUpstream('vertex_go_away');
      }
    }

    if (msg.toolCall?.functionCalls?.length) {
      void handleToolCalls(msg.toolCall.functionCalls).catch((err) => {
        console.error('[ai-chat/live] unhandled tool batch error', err);
      });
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
      reconnectAttempts = 0;
      repeatDetector = new RepeatActionDetector(3);
      flushCompletedTurnToDb();
    }
  };

  let connectedModel: string | null = null;
  let reconnectingNow = false;

  const reconnectUpstream = async (reason: string) => {
    if (sessionClosed || reconnectingNow || params.signal?.aborted || !connectedModel) return;
    const rec = activeSessions.get(sessionId);
    if (!rec) return;
    if (reconnectAttempts >= 4) {
      closeSession(reason);
      return;
    }
    reconnectingNow = true;
    rec.reconnecting = true;
    reconnectAttempts += 1;
    flushCompletedTurnToDb();

    const oldWs = wsHandle;
    try {
      oldWs?.close(1000, 'reconnecting');
    } catch {
      /* ignore */
    }

    try {
      const [freshAuth, freshPrompt] = await Promise.all([
        getVertexAccessToken(cfg),
        buildFreshPrompt(),
      ]);
      if (sessionClosed || params.signal?.aborted) return;
      const nextWs = await tryOpenModelBidiSocket({
        cfg,
        token: freshAuth.token,
        model: connectedModel,
        apiVersion: 'v1beta1',
        systemPrompt: freshPrompt,
        signal: params.signal,
        onServerMessage,
        onDisconnected: (discReason) => {
          if (!sessionClosed && wsHandle === nextWs) {
            void reconnectUpstream(discReason);
          }
        },
      });
      wsHandle = nextWs;
      rec.ws = nextWs;
      rec.reconnecting = false;
      reconnectingNow = false;
    } catch (err) {
      console.error('[ai-chat/live] upstream reconnect failed', reason, err);
      reconnectingNow = false;
      closeSession(reason);
    }
  };

  const candidates = buildCandidateLiveModels(cfg.liveModel);
  const errors: string[] = [];

  for (const candidateModel of candidates) {
    if (params.signal?.aborted) break;
    try {
      let openedSocket: TlsWebSocketHandle | null = null;
      openedSocket = await tryOpenModelBidiSocket({
        cfg,
        token,
        model: candidateModel,
        apiVersion: 'v1beta1',
        systemPrompt,
        signal: params.signal,
        onServerMessage,
        onDisconnected: (reason) => {
          if (!sessionClosed && wsHandle === openedSocket) {
            void reconnectUpstream(reason);
          }
        },
      });
      wsHandle = openedSocket;
      connectedModel = candidateModel;
      break;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      errors.push(errMsg);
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
  wsPingTimer = setInterval(() => {
    if (!sessionClosed && wsHandle && !wsHandle.isClosed) {
      wsHandle.ping();
    }
  }, 20_000);

  activeSessions.set(sessionId, {
    sessionId,
    employeeId: employee.id,
    conversationId,
    locale,
    model: connectedModel,
    ws: wsHandle,
    reconnecting: false,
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

  session.touchActivity();

  if (payload.kind === 'close') {
    session.closeSession('client_hangup');
    return { ok: true };
  }

  if (session.reconnecting) {
    // Transparently absorb real-time audio chunks during the ~1s upstream reconnect window
    return { ok: true };
  }

  if (session.ws.isClosed) {
    activeSessions.delete(payload.sessionId);
    return { ok: false, error: 'session_closed' };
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
