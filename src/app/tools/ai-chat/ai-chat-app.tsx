'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { confirmDialog } from '@/app/components/dialog';
import {
  prewarmSpeechTranslations,
  speakTextWithFemaleVoice,
  stopActiveSpeech,
} from '@/lib/tts/speech';
import {
  createStreamingSentenceSpeaker,
  type StreamingSentenceSpeaker,
} from '@/lib/tts/streaming-speech';
import {
  startHandsFreeVadSession,
  type HandsFreeState,
  type HandsFreeVadHandle,
} from '@/lib/ai-chat/handsfree-vad-client';
import {
  startGeminiLiveCall,
  type LiveCallHandle,
  type LiveCallStatus,
} from '@/lib/ai-chat/live-call-client';
import { streamAssistantTurnClient } from '@/lib/ai-chat/sse-turn-client';
import {
  RealtimeCallDock,
  RealtimeModeControls,
  type ActiveVoiceMode,
} from './realtime-voice-bar';
import {
  bootstrapAssistantConversation,
  createConversationAction,
  getAiChatStatus,
  getAssistantInboxAction,
  loadOlderMessagesAction,
  presentFormChoicesAction,
  purgeStagedAiChatImageAction,
  refreshWelcomeAction,
} from '@/lib/ai-chat/actions';
import { attachStagedFilesToDraftAction, listPendingStagedAction } from '@/lib/ai-chat/actions-staged-invoice';
import type { AiMessageBlock } from '@/lib/ai-chat/blocks';
import type { OpenResourceEvent } from '@/lib/ai-chat/open-resource';
import {
  ConversationSidebar,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  loadSidebarCollapsedPref,
  loadSidebarWidthPref,
  saveSidebarCollapsedPref,
  saveSidebarWidthPref,
} from './conversation-sidebar';
import { ChatComposer } from './chat-composer';
import {
  AI_CHAT_IMAGE_MAX_BYTES,
  AI_CHAT_IMAGE_MAX_COUNT,
  type ClientImageAttachment,
  buildImageCandidates,
  canAttachToDraft,
  canSendToModel,
  formatBytes,
  ImageAttachmentStrip,
  invoiceReminderFromCheck,
  planAcceptedAttachments,
  statusAfterInvoiceCheck,
  useObjectUrlCleanup,
} from './image-attachments';
import { PhotoEditor } from './photo-editor';
import {
  type DocTab,
  loadDocTabsPref,
  openFromEvent,
  saveDocTabsPref,
  tabKey,
} from './document-tabs';
import { DraftPanel } from './draft-panel';
import { MessageBlocks } from './message-blocks';
import { SubmissionActionsProvider } from './submission-actions';
import { SubmissionPanel } from './submission-panel';
import {
  ClaudeThinkingFallback,
  TurnProgressList,
  upsertProgressStep,
} from './turn-progress';
import { formatSizeCompare, optimizeChatImage } from './optimize-chat-image';
import { SafeMarkdown } from './safe-markdown';
import type { ChatProgressStep } from '@/lib/ai-chat/progress';
import { useI18n } from '@/lib/i18n/context';
import { formatTaipeiDateTime } from '@/lib/taipei-date';

type UiMessage = {
  id: string;
  role: 'user' | 'model' | 'system';
  text: string;
  toolsUsed?: string[];
  blocks?: AiMessageBlock[];
  createdAt?: string;
};

const CONV_PREF = 'accsys.ai.activeConversation';
const BOUND_DRAFT_PREF = 'accsys.ai.boundDraft';
const SIDEBAR_PREF_USER = 'local';

function newClientId(): string {
  return crypto.randomUUID();
}

/** User wants chat photos copied onto the open draft (not only model tool calls). */
function wantsDraftAttach(text: string): boolean {
  return /夾帶|夾進|附加到草稿|放到草稿|附上草稿|附到草稿|加入附件|加進去|加進草稿/.test(text);
}

function stagedIdsFromMessageBlocks(msgs: UiMessage[]): string[] {
  const ids: string[] = [];
  for (const m of msgs) {
    if (m.role !== 'user' || !m.blocks) continue;
    for (const b of m.blocks) {
      if (
        b.kind === 'attachment_status' &&
        b.state === 'ready' &&
        typeof b.detail === 'string' &&
        b.detail.startsWith('staged:')
      ) {
        ids.push(b.detail.slice('staged:'.length));
      }
    }
  }
  return [...new Set(ids)];
}

/** Where a file left in the composer picks up after a reload. */
function restoredStatus(
  analysisStatus: string | null,
  hasTarget: boolean,
  invoice: ReturnType<typeof invoiceReminderFromCheck>
): ClientImageAttachment['status'] {
  if (analysisStatus === 'running') return 'checking';
  if (!invoice || !hasTarget) return 'scanned';
  // Checked but not on the draft yet: offer to add it again.
  return statusAfterInvoiceCheck(invoice) === 'ready' ? 'attach_failed' : 'needs_confirm';
}

export function AiChatApp() {
  const { locale, t, tr } = useI18n();
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [title, setTitle] = useState('AI 助手');
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [hasOlder, setHasOlder] = useState(false);
  const [input, setInput] = useState('');
  /** When set, composer is editing this user message; send clears it. */
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  /** When set, composer is a reply aimed at this model message. */
  const [replyingTo, setReplyingTo] = useState<{ id: string; preview: string } | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<ClientImageAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [navPending, startNav] = useTransition();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_WIDTH_DEFAULT);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [drawerRefresh, setDrawerRefresh] = useState(0);
  /** Bumps when chat tools write a draft so the right panel reloads even if version looks unchanged. */
  const [draftSyncTick, setDraftSyncTick] = useState(0);
  const [docsCollapsed, setDocsCollapsed] = useState(false);
  const [docsWidth, setDocsWidth] = useState(420);
  const [tabs, setTabs] = useState<DocTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [boundDraft, setBoundDraft] = useState<{
    draftId: string;
    title: string;
    version?: number;
  } | null>(null);
  const [mobilePane, setMobilePane] = useState<'chat' | 'docs'>('chat');
  const [statusMeta, setStatusMeta] = useState<{ model: string; ok: boolean } | null>(null);
  const [inboxHint, setInboxHint] = useState<string | null>(null);
  const [turnSteps, setTurnSteps] = useState<ChatProgressStep[]>([]);
  const [streamingReplyText, setStreamingReplyText] = useState('');
  const [autoSpeakReplies, setAutoSpeakReplies] = useState(false);
  const [voiceMode, setVoiceMode] = useState<ActiveVoiceMode>('off');
  const [liveStatus, setLiveStatus] = useState<LiveCallStatus>('ended');
  const [handsFreeState, setHandsFreeState] = useState<HandsFreeState>('listening');
  const [liveModelName, setLiveModelName] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [callMuted, setCallMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [aiLevel, setAiLevel] = useState(0);
  const [liveUserTranscript, setLiveUserTranscript] = useState('');
  const [liveAiTranscript, setLiveAiTranscript] = useState('');
  const turnAbortRef = useRef<AbortController | null>(null);
  const sentenceSpeakerRef = useRef<StreamingSentenceSpeaker | null>(null);
  const handsFreeRef = useRef<HandsFreeVadHandle | null>(null);
  const liveCallRef = useRef<LiveCallHandle | null>(null);
  const onSendRef = useRef<(override?: string) => void>(() => {});
  const pendingRef = useRef(false);
  const bootGen = useRef(0);
  const docsDragRef = useRef<{ startX: number; startW: number } | null>(null);
  const sidebarDragRef = useRef<{ startX: number; startW: number } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const attachmentsRef = useRef(attachments);
  const conversationIdRef = useRef(conversationId);
  useLayoutEffect(() => {
    attachmentsRef.current = attachments;
    conversationIdRef.current = conversationId;
  }, [attachments, conversationId]);
  /** Bumps on conversation switch / logout so in-flight uploads cannot patch the wrong session. */
  const uploadEpochRef = useRef(0);
  const uploadInFlightRef = useRef(new Set<string>());
  const pendingPurgeRef = useRef<string[]>([]);
  const [purgeTick, setPurgeTick] = useState(0);
  /** First Enter arms send; second Enter sends. Enter never inserts a newline (use Shift+Enter). */

  useObjectUrlCleanup(attachments);

  const [prevConvId, setPrevConvId] = useState(conversationId);
  if (prevConvId !== conversationId) {
    setPrevConvId(conversationId);
    setAttachments([]);
  }

  useEffect(() => {
    uploadEpochRef.current += 1;
    uploadInFlightRef.current.clear();
  }, [conversationId]);

  useEffect(() => {
    const toPurge = pendingPurgeRef.current;
    pendingPurgeRef.current = [];
    for (const stagedId of toPurge) {
      void purgeStagedAiChatImageAction({ stagedId });
    }
  }, [purgeTick]);

  const patchAttachment = useCallback(
    (
      clientAttachmentId: string,
      patch: Partial<ClientImageAttachment>,
      opts?: { epoch: number; conversationId: string }
    ) => {
      if (opts) {
        if (opts.epoch !== uploadEpochRef.current) return;
        if (opts.conversationId !== conversationIdRef.current) return;
      }
      setAttachments((prev) => {
        if (!prev.some((a) => a.clientAttachmentId === clientAttachmentId)) return prev;
        return prev.map((a) => (a.clientAttachmentId === clientAttachmentId ? { ...a, ...patch } : a));
      });
    },
    []
  );

  const runUpload = useCallback(
    async (convId: string, meta: ClientImageAttachment, file: File, epoch: number) => {
      const id = meta.clientAttachmentId;
      if (uploadInFlightRef.current.has(id)) return;
      uploadInFlightRef.current.add(id);
      const gate = { epoch, conversationId: convId };
      patchAttachment(id, { status: 'uploading', error: undefined, progress: 0 }, gate);
      try {
        // Always the original file, multipart with progress. Scan and type checks happen on the server.
        const body = await new Promise<{
          http: number;
          ok?: boolean;
          error?: string;
          code?: string;
          staged?: { id: string; scanStatus: string };
        }>((resolve, reject) => {
          const fd = new FormData();
          fd.set('file', file, meta.fileName);
          fd.set('conversationId', convId);
          fd.set('clientAttachmentId', id);
          const xhr = new XMLHttpRequest();
          xhr.open('POST', '/api/ai-chat/staged-upload');
          xhr.upload.onprogress = (e) => {
            if (!e.lengthComputable) return;
            const pct = Math.round((e.loaded / e.total) * 100);
            patchAttachment(id, { progress: pct, status: pct >= 100 ? 'scanning' : 'uploading' }, gate);
          };
          xhr.onerror = () => reject(new Error('network'));
          xhr.onload = () => {
            let parsed: Record<string, unknown> = {};
            try {
              parsed = JSON.parse(xhr.responseText) as Record<string, unknown>;
            } catch {
              /* non-JSON error page */
            }
            resolve({ http: xhr.status, ...parsed });
          };
          xhr.send(fd);
        }).catch(() => null);
        if (!body) {
          patchAttachment(id, { status: 'failed', error: '連線中斷，檔案尚未上傳，請重試' }, gate);
          return;
        }
        if (body.http === 401) {
          patchAttachment(id, { status: 'failed', error: '登入已逾時，請重新登入後重試' }, gate);
          return;
        }
        if (!body.ok || !body.staged?.id) {
          const infected = body.code === 'infected';
          patchAttachment(
            id,
            {
              status: infected ? 'blocked' : 'failed',
              error: infected
                ? '檔案未通過安全掃描，已隔離，不能夾帶'
                : (body.error ?? (body.http === 413 ? '檔案超過大小上限' : '上傳或檢查失敗，請重試')),
              file: infected ? undefined : file,
            },
            gate
          );
          return;
        }
        patchAttachment(id, { status: 'scanned', stagedId: body.staged.id, error: undefined, file: undefined }, gate);
      } finally {
        uploadInFlightRef.current.delete(id);
      }
    },
    [patchAttachment]
  );

  /** Worker: pick up newly selected attachments without relying on setState updater side effects. */
  useEffect(() => {
    if (!conversationId) return;
    const convId = conversationId;
    const epoch = uploadEpochRef.current;
    for (const item of attachments) {
      if (item.status !== 'selected' || !item.file) continue;
      if (uploadInFlightRef.current.has(item.clientAttachmentId)) continue;
      void runUpload(convId, item, item.file, epoch);
    }
  }, [attachments, conversationId, runUpload]);

  const applyOpenResources = useCallback((events: OpenResourceEvent[]) => {
    if (!events.length) return;
    let sawDraftUpdate = false;
    setTabs((prev) => {
      let next = prev;
      let active = activeTabId;
      for (const ev of events) {
        const r = openFromEvent(next, ev);
        next = r.tabs;
        active = r.activeTabId;
        if (ev.resourceType === 'application_draft') {
          if (ev.operation === 'updated') {
            sawDraftUpdate = true;
            setBoundDraft((bd) =>
              bd && bd.draftId === ev.resourceId
                ? { ...bd, version: ev.version ?? bd.version, title: ev.title || bd.title }
                : bd
            );
          } else {
            setBoundDraft({
              draftId: ev.resourceId,
              title: ev.title,
              version: ev.version,
            });
          }
        }
        if (ev.operation === 'updated') {
          next = next.map((t) =>
            t.resourceType === ev.resourceType && t.resourceId === ev.resourceId
              ? { ...t, version: ev.version ?? t.version, title: ev.title || t.title }
              : t
          );
        }
      }
      setActiveTabId(active);
      setDocsCollapsed(false);
      setMobilePane('docs');
      saveDocTabsPref(next, active);
      return next;
    });
    if (sawDraftUpdate) setDraftSyncTick((n) => n + 1);
  }, [activeTabId]);

  const openDraftMeta = useCallback(
    (draftId: string, meta?: { title?: string; version?: number; formKey?: string; status?: string }) => {
      applyOpenResources([
        {
          type: 'open_resource',
          resourceType: 'application_draft',
          resourceId: draftId,
          title: meta?.title || '草稿',
          version: meta?.version,
          operation: 'opened',
          formKey: meta?.formKey,
          status: meta?.status,
        },
      ]);
    },
    [applyOpenResources]
  );

  /** openDraftMeta changes with the active tab; the mount effect must not run again for that. */
  const openDraftRef = useRef(openDraftMeta);
  useEffect(() => {
    openDraftRef.current = openDraftMeta;
  }, [openDraftMeta]);

  const [attachNotice, setAttachNotice] = useState<string | null>(null);
  const [editingPhoto, setEditingPhoto] = useState<ClientImageAttachment | null>(null);
  // Compression / upload / attach may run; AI checking must not lock the chat composer.
  const attachmentsBusy = attachments.some((a) =>
    ['processing', 'selected', 'uploading', 'scanning', 'attaching'].includes(a.status)
  );
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const lastMessageId = messages[messages.length - 1]?.id;

  const updateScrollToBottomState = useCallback(() => {
    const el = messagesRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollToBottom(distanceFromBottom > 120);
  }, []);

  const scrollToBottomFast = useCallback(() => {
    const el = messagesRef.current;
    if (!el) return;
    const startTop = el.scrollTop;
    const targetTop = el.scrollHeight - el.clientHeight;
    const distance = targetTop - startTop;
    if (distance <= 0) {
      setShowScrollToBottom(false);
      return;
    }
    const duration = 160;
    const startTime = performance.now();
    const step = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / duration);
      // Fast ease-out cubic
      const eased = 1 - Math.pow(1 - progress, 3);
      el.scrollTop = startTop + distance * eased;
      if (progress < 1) {
        requestAnimationFrame(step);
      } else {
        el.scrollTop = el.scrollHeight;
        setShowScrollToBottom(false);
      }
    };
    requestAnimationFrame(step);
  }, []);

  // Follow the newest message (sent, answered, or added by a card) — older pages loaded above do not move it.
  useEffect(() => {
    const el = messagesRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      setShowScrollToBottom(false);
    }
  }, [lastMessageId]);

  const loadConversation = useCallback(
    (opts?: { conversationId?: string | null; forceNew?: boolean }) => {
      const gen = ++bootGen.current;
      startNav(async () => {
        setError(null);
        const boot = await bootstrapAssistantConversation({
          conversationId: opts?.conversationId,
          forceNew: opts?.forceNew,
        });
        if (gen !== bootGen.current) return;
        if (!boot.ok) {
          setError(boot.error);
          return;
        }
        setConversationId(boot.conversationId);
        setTitle(boot.title);
        setMessages(
          boot.messages.map((m) => ({
            id: m.id,
            role: m.role,
            text: m.text,
            toolsUsed: m.toolsUsed,
            blocks: m.blocks,
            createdAt: m.createdAt,
          }))
        );
        setHasOlder(boot.hasOlder);
        setDrawerRefresh((n) => n + 1);
        if (!boot.conversationId) {
          try {
            sessionStorage.removeItem(CONV_PREF);
          } catch {
            /* ignore */
          }
          return;
        }
        try {
          sessionStorage.setItem(CONV_PREF, boot.conversationId);
        } catch {
          /* ignore */
        }
        // Files still waiting in the composer come back from the server after a reload (non-blocking).
        const loadedConvId = boot.conversationId;
        void listPendingStagedAction({ conversationId: loadedConvId })
          .then((pendingRes) => {
            if (!pendingRes?.ok || gen !== bootGen.current) return;
            setAttachments((prev) => {
              const have = new Set(prev.map((a) => a.stagedId));
              const restored = pendingRes.items
                .filter((i) => !have.has(i.id))
                .map((i): ClientImageAttachment => {
                  const invoice = invoiceReminderFromCheck(
                    i.analysisResult as Parameters<typeof invoiceReminderFromCheck>[0]
                  );
                  return {
                    clientAttachmentId: i.clientAttachmentId,
                    fileName: i.fileName,
                    mimeType: i.mimeType,
                    sizeBytes: i.fileSizeBytes,
                    previewUrl: `/api/ai-chat/staged/${i.id}?preview=1`,
                    stagedId: i.id,
                    invoice,
                    edited: i.activeEditId ? 1 : undefined,
                    target: i.targetDraftId ? { draftId: i.targetDraftId, title: '先前選定的草稿' } : undefined,
                    status: restoredStatus(i.analysisStatus, Boolean(i.targetDraftId), invoice),
                  };
                });
              return restored.length ? [...prev, ...restored] : prev;
            });
          })
          .catch(() => null);
      });
    },
    []
  );

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      let preferred: string | null = null;
      try {
        setSidebarCollapsed(loadSidebarCollapsedPref(SIDEBAR_PREF_USER));
        setSidebarWidth(loadSidebarWidthPref(SIDEBAR_PREF_USER));
        preferred = sessionStorage.getItem(CONV_PREF);
        const bound = sessionStorage.getItem(BOUND_DRAFT_PREF);
        if (bound) {
          const parsed = JSON.parse(bound) as { draftId: string; title: string; version?: number };
          if (parsed?.draftId) setBoundDraft(parsed);
        }
        const pref = loadDocTabsPref();
        if (pref.order.length) {
          const restored: DocTab[] = pref.order.map((o) => ({
            tabId: tabKey(o.resourceType, o.resourceId),
            resourceType: o.resourceType,
            resourceId: o.resourceId,
            title: o.title,
            loadState: 'loading',
            saveState: 'clean',
          }));
          setTabs(restored);
          setActiveTabId(pref.activeKey ?? restored[0]?.tabId ?? null);
        }
      } catch {
        /* ignore */
      }
      const params = new URLSearchParams(window.location.search);
      const fromUrl = params.get('c');
      const draftFromUrl = params.get('draft');
      loadConversation({ conversationId: fromUrl || preferred });
      // Arriving from a reminder / 我的申請草稿庫: open the named draft.
      try {
        const handed = sessionStorage.getItem('accsys.ai.openDraft');
        sessionStorage.removeItem('accsys.ai.openDraft');
        const draft = handed ? (JSON.parse(handed) as { draftId?: string; title?: string }) : null;
        if (draft?.draftId) openDraftRef.current(draft.draftId, { title: draft.title ?? '草稿' });
        else if (draftFromUrl && /^[0-9a-f-]{36}$/i.test(draftFromUrl)) {
          openDraftRef.current(draftFromUrl, { title: '草稿' });
        }
        const prefill = sessionStorage.getItem('accsys.ai.prefillPrompt');
        if (prefill) {
          sessionStorage.removeItem('accsys.ai.prefillPrompt');
          setInput(prefill);
        }
      } catch {
        /* ignore */
      }
      void getAiChatStatus().then((s) => setStatusMeta({ model: s.model, ok: s.ok && s.enabled }));
    });
    return () => cancelAnimationFrame(frame);
  }, [loadConversation]);

  useEffect(() => {
    try {
      if (boundDraft) sessionStorage.setItem(BOUND_DRAFT_PREF, JSON.stringify(boundDraft));
      else sessionStorage.removeItem(BOUND_DRAFT_PREF);
    } catch {
      /* ignore */
    }
  }, [boundDraft]);

  function handleIntent(intent: string) {
    if (intent === 'open_draft_library') {
      router.push('/applications/drafts');
      return;
    }
    if (intent === 'view_announcements') {
      router.push('/announcements');
      return;
    }
    if (intent === 'view_surveys') {
      router.push('/surveys');
      return;
    }
    if (intent === 'view_pending' || intent === 'view_mine') {
      startNav(async () => {
        const res = await getAssistantInboxAction();
        const errMsg =
          locale === 'en'
            ? 'Failed to load tasks. Please try again later.'
            : locale === 'ja'
              ? 'タスクの読み込みに失敗しました。後ほど再試行してください。'
              : '待辦載入失敗，請稍後重試。（不是「沒有待辦」）';
        if (!res.ok) {
          setInboxHint(errMsg);
          return;
        }
        const items = intent === 'view_pending' ? res.inbox.pendingApprovals : res.inbox.myInProgress;
        if (res.inbox.loadError) {
          setInboxHint(errMsg);
          return;
        }
        if (items.length === 0) {
          setInboxHint(
            intent === 'view_pending'
              ? locale === 'en'
                ? 'There are currently no pending approvals.'
                : locale === 'ja'
                  ? '現在、承認待ちの案件はありません。'
                  : '目前沒有待簽核事項。'
              : locale === 'en'
                ? 'There are currently no active submissions.'
                : locale === 'ja'
                  ? '現在、進行中の申請はありません。'
                  : '目前沒有進行中的送件。'
          );
          return;
        }
        const total = intent === 'view_pending' ? res.inbox.pendingTotal : res.inbox.mineTotal;
        const lines = items
          .slice(0, 8)
          .map((i) => {
            const who = intent === 'view_pending' && i.applicantName ? `${i.applicantName}｜` : '';
            const state = i.status === 'returned' ? `｜${tr('已退回')}` : '';
            return `· ${tr(i.label)}：${who}${i.summary || i.caseNumber}${state}`;
          })
          .join('\n');
        const more =
          total > items.length
            ? locale === 'en'
              ? `\n${total - items.length} more item(s). View all in ${intent === 'view_pending' ? 'To Approve' : 'My Applications'}.`
              : locale === 'ja'
                ? `\n他 ${total - items.length} 件あります。すべて見るには「${intent === 'view_pending' ? '承認待ち' : '自分の申請'}」ページを開いてください。`
                : `\n還有 ${total - items.length} 張，請到${intent === 'view_pending' ? '待簽核' : '我的申請'}頁查看全部。`
            : '';
        const header =
          locale === 'en'
            ? `${intent === 'view_pending' ? 'To Approve' : 'Submission Progress'} (${total} total):\n`
            : locale === 'ja'
              ? `${intent === 'view_pending' ? '承認待ち' : '申請進捗'}（計 ${total} 件）：\n`
              : `${intent === 'view_pending' ? '待簽核' : '送件進度'}（共 ${total} 張）：\n`;
        setInboxHint(`${header}${lines}${more}`);
      });
      return;
    }
    if (intent === 'create_form' && conversationId) {
      // A form-type card straight away: building a draft needs no typing.
      startNav(async () => {
        const res = await presentFormChoicesAction({ conversationId });
        if (!res.ok) setError(res.error);
        loadConversation({ conversationId });
      });
    }
  }

  async function closeTab(tabId: string) {
    const tab = tabs.find((t) => t.tabId === tabId);
    if (tab?.saveState === 'dirty' || tab?.saveState === 'error') {
      const ok = await confirmDialog({
        title: '關閉尚未儲存的文件？',
        message: '此文件尚未儲存或儲存失敗。關閉將可能遺失未存內容，仍要關閉？',
        confirmLabel: '仍要關閉',
        tone: 'danger',
      });
      if (!ok) return;
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.tabId !== tabId);
      const nextActive =
        activeTabId === tabId ? (next[next.length - 1]?.tabId ?? null) : activeTabId;
      setActiveTabId(nextActive);
      saveDocTabsPref(next, nextActive);
      if (next.length === 0) setMobilePane('chat');
      return next;
    });
  }

  function removeAttachment(clientAttachmentId: string) {
    const item = attachmentsRef.current.find((a) => a.clientAttachmentId === clientAttachmentId);
    uploadInFlightRef.current.delete(clientAttachmentId);
    setAttachments((prev) => prev.filter((a) => a.clientAttachmentId !== clientAttachmentId));
    if (item?.stagedId) {
      pendingPurgeRef.current.push(item.stagedId);
      setPurgeTick((n) => n + 1);
    }
  }

  function retryAttachment(clientAttachmentId: string) {
    if (!conversationId) return;
    const item = attachmentsRef.current.find((a) => a.clientAttachmentId === clientAttachmentId);
    if (!item?.file) return;
    uploadInFlightRef.current.delete(clientAttachmentId);
    patchAttachment(clientAttachmentId, { status: 'selected', error: undefined });
  }

  async function onFilesSelected(fileList: FileList | File[] | null) {
    if (!fileList?.length) return;
    if (!conversationId) {
      const created = await createConversationAction();
      if (!created.ok) {
        setError(created.error);
        return;
      }
      setConversationId(created.conversationId);
      setTitle(created.title);
      setDrawerRefresh((n) => n + 1);
      try {
        sessionStorage.setItem(CONV_PREF, created.conversationId);
      } catch {
        /* ignore */
      }
    }
    const picked = Array.from(fileList);
    const videoCount = picked.filter((f) => f.type.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(f.name)).length;
    const { candidates: rawCandidates, invalid } = buildImageCandidates(picked, newClientId);
    const processing = rawCandidates.map((c) => ({ ...c, status: 'processing' as const }));
    const { accepted: provisional, overLimit } = planAcceptedAttachments(
      attachmentsRef.current.length,
      processing
    );
    for (const unused of processing.slice(provisional.length)) {
      try {
        URL.revokeObjectURL(unused.previewUrl);
      } catch {
        /* ignore */
      }
    }
    if (provisional.length === 0) {
      setError(
        videoCount > 0 && invalid === videoCount
          ? '影片選取介面已就緒，但目前對話附件管線尚僅支援 JPEG/PNG/WebP/HEIC/PDF；影片上傳會接著接上。'
          : `無法加入選取的檔案（僅 JPEG/PNG/WebP/HEIC/PDF、單檔 ≤ ${formatBytes(AI_CHAT_IMAGE_MAX_BYTES)}、最多 ${AI_CHAT_IMAGE_MAX_COUNT} 個）。`
      );
      return;
    }
    setError(null);
    setAttachments((prev) => {
      const { accepted: take } = planAcceptedAttachments(prev.length, provisional);
      if (take.length === 0) return prev;
      const existing = new Set(prev.map((a) => a.clientAttachmentId));
      const unique = take.filter((a) => !existing.has(a.clientAttachmentId));
      return unique.length ? [...prev, ...unique] : prev;
    });
    if (invalid > 0 || overLimit > 0 || videoCount > 0) {
      const parts: string[] = [];
      if (videoCount > 0) parts.push('影片暫未接入附件管線，已略過');
      if (invalid > videoCount || overLimit > 0) {
        parts.push(
          `部分檔案未加入（僅 JPEG/PNG/WebP/HEIC/PDF、單檔 ≤ ${formatBytes(AI_CHAT_IMAGE_MAX_BYTES)}、最多 ${AI_CHAT_IMAGE_MAX_COUNT} 個）`
        );
      }
      if (parts.length) setError(parts.join('；') + '。');
    }

    // Compress immediately on pick (before upload / AI). Original File is kept in memory for size notes.
    for (const item of provisional) {
      void (async () => {
        const original = item.file;
        if (!original) {
          patchAttachment(item.clientAttachmentId, { status: 'selected' });
          return;
        }
        try {
          const opt = await optimizeChatImage(original);
          const working = opt.workingFile;
          const note = formatSizeCompare(opt.originalBytes, opt.workingBytes);
          // Refresh preview if working blob differs.
          let previewUrl = item.previewUrl;
          if (working !== original) {
            try {
              URL.revokeObjectURL(previewUrl);
            } catch {
              /* ignore */
            }
            previewUrl = URL.createObjectURL(working);
          }
          patchAttachment(item.clientAttachmentId, {
            status: 'selected',
            file: working,
            fileName: working.name || item.fileName,
            mimeType: working.type || item.mimeType,
            sizeBytes: working.size,
            originalSizeBytes: opt.originalBytes,
            workingSizeBytes: opt.workingBytes,
            sizeNote: note,
            previewUrl,
          });
        } catch {
          patchAttachment(item.clientAttachmentId, {
            status: 'selected',
            sizeNote: formatSizeCompare(original.size, original.size),
          });
        }
      })();
    }
  }

  function focusComposer(selectEnd = true) {
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      if (!selectEnd) return;
      const len = el.value.length;
      el.setSelectionRange(len, len);
    });
  }

  function beginEdit(message: UiMessage) {
    if (pending || message.role !== 'user') return;
    setReplyingTo(null);
    setEditingMessageId(message.id);
    setInput(message.text);
    setError(null);
    focusComposer(true);
  }

  function cancelEdit() {
    setEditingMessageId(null);
    setInput('');
  }

  function beginReplyToModel(message: UiMessage) {
    if (pending || message.role !== 'model') return;
    const preview = message.text.replace(/\s+/g, ' ').trim().slice(0, 80);
    setEditingMessageId(null);
    setReplyingTo({
      id: message.id,
      preview: preview ? `${preview}${message.text.trim().length > 80 ? '…' : ''}` : '（助手回覆）',
    });
    setError(null);
    focusComposer(false);
  }

  function cancelReply() {
    setReplyingTo(null);
  }

  function resendUserMessage(message: UiMessage) {
    if (pending || message.role !== 'user' || !message.text.trim()) return;
    setEditingMessageId(null);
    setReplyingTo(null);
    onSend(message.text);
  }

  const [pinnedMessageIds, setPinnedMessageIds] = useState<Set<string>>(() => new Set());
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);

  function extractCopyableMessageContent(message: UiMessage): string {
    const parts: string[] = [];
    if (message.text?.trim()) {
      parts.push(message.text.trim());
    }
    for (const b of message.blocks ?? []) {
      if (b.kind === 'text' && b.text?.trim() && !parts.includes(b.text.trim())) {
        parts.push(b.text.trim());
      } else if (b.kind === 'document_summary') {
        const lines = b.fields.map((f) => `${f.label}：${f.value}`);
        parts.push(`${b.title}\n${lines.join('\n')}`);
      } else if (b.kind === 'action_result' && b.message) {
        parts.push(b.message);
      } else if (b.kind === 'submission_card') {
        const cardLines = [
          `${b.formName}（${b.formNumber}）`,
          b.summary ? `摘要：${b.summary}` : '',
          `狀態：${b.status}`,
        ].filter(Boolean);
        parts.push(cardLines.join('\n'));
      } else if (b.kind === 'draft_reference') {
        parts.push(`草稿：${b.formName} (${b.formKey} v${b.version})`);
      }
    }
    return parts.join('\n\n').trim();
  }

  async function copyModelReply(message: UiMessage) {
    const copyText = extractCopyableMessageContent(message);
    if (!copyText) return;
    try {
      await navigator.clipboard.writeText(copyText);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = copyText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        setError('無法複製到剪貼簿，請手動選取文字。');
        document.body.removeChild(ta);
        return;
      }
      document.body.removeChild(ta);
    }
    setCopiedMessageId(message.id);
    window.setTimeout(() => {
      setCopiedMessageId((id) => (id === message.id ? null : id));
    }, 2000);
  }

  function togglePinMessage(messageId: string) {
    setPinnedMessageIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) {
        next.delete(messageId);
      } else {
        next.add(messageId);
      }
      return next;
    });
  }

  const extractSpeakableMessageContent = useCallback(
    (message: UiMessage): string => {
      if (message.text?.trim()) {
        return message.text.trim();
      }
      const parts: string[] = [];
      for (const b of message.blocks ?? []) {
        if (b.kind === 'text' && b.text?.trim()) {
          parts.push(b.text.trim());
        } else if (b.kind === 'document_summary') {
          const lines = b.fields.map((f) => `${tr(f.label)}：${f.value}`);
          parts.push(`${tr(b.title)}\n${lines.join('\n')}`);
        } else if (b.kind === 'action_result' && b.message) {
          parts.push(b.message);
        } else if (b.kind === 'submission_card') {
          parts.push(`${tr(b.formName)}（${b.formNumber}）${b.summary ? `：${b.summary}` : ''}`);
        }
      }
      return parts.join('\n').trim();
    },
    [tr]
  );

  useEffect(() => {
    stopActiveSpeech();
    sentenceSpeakerRef.current?.interrupt();
    const frame = requestAnimationFrame(() => setSpeakingMessageId(null));
    return () => cancelAnimationFrame(frame);
  }, [locale]);

  useEffect(() => {
    const modelTexts = messages
      .filter((m) => m.role === 'model')
      .map((m) => extractSpeakableMessageContent(m))
      .filter(Boolean);
    if (modelTexts.length > 0) {
      prewarmSpeechTranslations(modelTexts, locale);
    }
  }, [locale, messages, extractSpeakableMessageContent]);

  useLayoutEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  const stopAllRealtimeVoice = useCallback(() => {
    handsFreeRef.current?.stop();
    handsFreeRef.current = null;
    liveCallRef.current?.hangup();
    liveCallRef.current = null;
    sentenceSpeakerRef.current?.interrupt();
    sentenceSpeakerRef.current = null;
    setVoiceMode('off');
    setCallMuted(false);
    setMicLevel(0);
    setAiLevel(0);
    setLiveUserTranscript('');
    setLiveAiTranscript('');
    setFallbackNotice(null);
  }, []);

  useEffect(() => {
    return () => {
      handsFreeRef.current?.stop();
      liveCallRef.current?.hangup();
      sentenceSpeakerRef.current?.interrupt();
      turnAbortRef.current?.abort();
    };
  }, []);

  const startHandsFreeMode = useCallback(
    async (notice?: string) => {
      liveCallRef.current?.hangup();
      liveCallRef.current = null;
      handsFreeRef.current?.stop();
      handsFreeRef.current = null;
      setCallMuted(false);
      setFallbackNotice(notice ?? null);
      setLiveUserTranscript('');
      setLiveAiTranscript('');
      setVoiceMode('handsfree');
      setError(null);
      try {
        const handle = await startHandsFreeVadSession({
          locale,
          isAiBusyOrSpeaking: () =>
            pendingRef.current || Boolean(sentenceSpeakerRef.current?.isSpeaking()),
          onStateChange: (st) => setHandsFreeState(st),
          onMicLevel: (lvl) => setMicLevel(lvl),
          onInterimTranscript: (txt) => setLiveUserTranscript(txt),
          onBargeIn: () => {
            sentenceSpeakerRef.current?.interrupt();
            turnAbortRef.current?.abort();
            setStreamingReplyText('');
            setLiveAiTranscript('');
            setTurnSteps([]);
          },
          onUtteranceCommit: (spokenText) => {
            setLiveUserTranscript('');
            onSendRef.current(spokenText);
          },
          onError: (msg) => {
            setError(msg);
          },
        });
        handsFreeRef.current = handle;
      } catch {
        setVoiceMode('off');
        setError(
          locale === 'en'
            ? 'Microphone permission is required for hands-free voice conversation.'
            : locale === 'ja'
              ? 'ハンズフリー音声対話を利用するにはマイクの権限を許可してください。'
              : '無法開啟麥克風，請確認瀏覽器已允許麥克風權限。'
        );
      }
    },
    [locale]
  );

  const startGeminiLiveMode = useCallback(async () => {
    handsFreeRef.current?.stop();
    handsFreeRef.current = null;
    sentenceSpeakerRef.current?.interrupt();
    liveCallRef.current?.hangup();
    liveCallRef.current = null;
    setCallMuted(false);
    setFallbackNotice(null);
    setLiveUserTranscript('');
    setLiveAiTranscript('');
    setVoiceMode('gemini_live');
    setLiveStatus('connecting');
    setError(null);

    const activeTabNow = tabs.find((t) => t.tabId === activeTabId) ?? null;
    const targetDraftId =
      boundDraft?.draftId ??
      (activeTabNow?.resourceType === 'application_draft' ? activeTabNow.resourceId : null);

    try {
      const handle = await startGeminiLiveCall({
        conversationId: conversationIdRef.current,
        targetDraftId,
        locale,
        source: 'page',
        onStatusChange: (st, meta) => {
          setLiveStatus(st);
          if (meta?.model) setLiveModelName(meta.model);
          if (meta?.conversationId && meta.conversationId !== conversationIdRef.current) {
            setConversationId(meta.conversationId);
            setDrawerRefresh((n) => n + 1);
          }
          if (st === 'ended') {
            setVoiceMode((prev) => (prev === 'gemini_live' ? 'off' : prev));
          }
        },
        onMicLevel: (lvl) => setMicLevel(lvl),
        onAiLevel: (lvl) => setAiLevel(lvl),
        onInputTranscript: (txt) => setLiveUserTranscript(txt),
        onOutputTranscript: (txt) => setLiveAiTranscript(txt),
        onStep: (step) => setTurnSteps((prev) => upsertProgressStep(prev, step)),
        onUiPatch: (patch) => {
          if (patch.openResources.length) applyOpenResources(patch.openResources);
          setDraftSyncTick((n) => n + 1);
          setDrawerRefresh((n) => n + 1);
        },
        onTurnSaved: (saved) => {
          setMessages((prev) => {
            const next = [...prev];
            if (saved.userText) {
              next.push({
                id: saved.userMessageId ?? newClientId(),
                role: 'user',
                text: saved.userText,
              });
            }
            next.push({
              id: saved.modelMessageId ?? newClientId(),
              role: 'model',
              text: saved.replyText,
              toolsUsed: saved.toolsUsed,
              blocks: saved.blocks,
            });
            return next;
          });
          if (saved.openResources.length) applyOpenResources(saved.openResources);
          setDraftSyncTick((n) => n + 1);
          setDrawerRefresh((n) => n + 1);
          window.setTimeout(() => setTurnSteps([]), 2200);
        },
        onFallbackHandsFree: ({ conversationId: fallbackConvId }) => {
          liveCallRef.current = null;
          if (fallbackConvId && fallbackConvId !== conversationIdRef.current) {
            setConversationId(fallbackConvId);
            setDrawerRefresh((n) => n + 1);
          }
          const fallbackMsg =
            locale === 'en'
              ? 'Gemini Live native audio endpoint is unavailable in this environment — seamlessly switched to Hands-Free Streaming Duplex.'
              : locale === 'ja'
                ? 'この環境では Gemini Live ネイティブ音声エンドポイントが未設定のため、自動的にハンズフリー連続音声対話へ切り替えました。'
                : '此環境尚未開啟 Vertex Gemini Live 原生音訊端點，已自動無縫切換為「免持連續語音對話（逐字串流 ＋ 分句即時朗讀 ＋ 開口即打斷）」。';
          void startHandsFreeMode(fallbackMsg);
        },
        onError: (msg) => {
          setError(msg);
        },
      });
      liveCallRef.current = handle;
    } catch {
      setVoiceMode('off');
      setError(
        locale === 'en'
          ? 'Microphone permission is required for Live Voice Call.'
          : locale === 'ja'
            ? 'Live 通話を利用するにはマイクの権限を許可してください。'
            : '無法開啟麥克風進行即時通話，請確認瀏覽器已授權麥克風。'
      );
    }
  }, [activeTabId, applyOpenResources, boundDraft?.draftId, locale, startHandsFreeMode, tabs]);

  // Support launching directly into Live Voice Call via `/tools/ai-chat?live=1`
  const autoLaunchedLiveRef = useRef(false);
  useEffect(() => {
    if (autoLaunchedLiveRef.current || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const liveParam = params.get('live');
    if (liveParam === '1' || liveParam === 'handsfree') {
      autoLaunchedLiveRef.current = true;
      const url = new URL(window.location.href);
      url.searchParams.delete('live');
      window.history.replaceState({}, '', url.toString());
      const timer = window.setTimeout(() => {
        if (liveParam === 'handsfree') {
          void startHandsFreeMode();
        } else {
          void startGeminiLiveMode();
        }
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [startGeminiLiveMode, startHandsFreeMode]);

  const toggleCallMute = useCallback(() => {
    setCallMuted((prev) => {
      const next = !prev;
      handsFreeRef.current?.setMuted(next);
      liveCallRef.current?.setMuted(next);
      return next;
    });
  }, []);

  function toggleSpeakMessage(message: UiMessage) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (speakingMessageId === message.id) {
      stopActiveSpeech();
      setSpeakingMessageId(null);
      return;
    }
    const textToRead = extractSpeakableMessageContent(message);
    if (!textToRead) return;
    void speakTextWithFemaleVoice({
      text: textToRead,
      uiLocale: locale,
      onStart: () => setSpeakingMessageId(message.id),
      onEnd: () => setSpeakingMessageId((prev) => (prev === message.id ? null : prev)),
      onError: () => setSpeakingMessageId((prev) => (prev === message.id ? null : prev)),
    });
  }

  function formatMessageRelativeTime(iso?: string): string {
    const justNow = tr('剛剛');
    if (!iso) return justNow;
    // ISS-055 複查：避免 Date.now()／locale toLocale* 造成 SSR／CSR 不一致；改固定台北時區短格式。
    const label = formatTaipeiDateTime(iso, 'short');
    return label || justNow;
  }

  /** `override`: text from a choice card, sent exactly as if typed (attachments are not included). */
  function onSend(override?: string) {
    if (pending) return;
    const text = (override ?? input).trim();
    if (!text && attachments.length === 0) return;
    const blocking = attachments.filter((a) => !canSendToModel(a.status));
    if (blocking.length > 0) {
      const failed = blocking.filter((a) => a.status === 'failed');
      if (failed.length > 0) {
        setError(`有 ${failed.length} 張圖片失敗，請重試或移除後再傳送訊息。`);
      } else {
        setError('圖片仍在上傳與檢查中，就緒後即可傳送訊息。');
      }
      return;
    }
    // If user types or clicks a choice button while a Gemini Live call is actively connected (and no files attached),
    // inject directly into the live audio session so Gemini responds immediately in live voice!
    if (
      voiceMode === 'gemini_live' &&
      liveCallRef.current &&
      liveStatus !== 'connecting' &&
      liveStatus !== 'ended' &&
      attachments.length === 0 &&
      text
    ) {
      if (override === undefined) {
        setInput('');
        setReplyingTo(null);
        setEditingMessageId(null);
      }
      setLiveUserTranscript(text);
      void liveCallRef.current.sendTextInCall(text);
      return;
    }

    // Interrupt any active speech before starting the new turn
    stopActiveSpeech();
    setSpeakingMessageId(null);
    sentenceSpeakerRef.current?.interrupt();
    sentenceSpeakerRef.current = null;
    setStreamingReplyText('');

    const stagedAttachmentIds = attachments
      .filter((a) => canSendToModel(a.status) && a.stagedId)
      .map((a) => a.stagedId!);
    // Saying 「夾進草稿」 is the go-ahead for files still waiting for 確認並檢查.
    const attachableNow = attachments
      .filter((a) => a.stagedId && (canAttachToDraft(a.status) || a.status === 'scanned'))
      .map((a) => a.stagedId!);
    const draftTargetId =
      boundDraft?.draftId ??
      (activeTab?.resourceType === 'application_draft' ? activeTab.resourceId : null);
    const draftTargetVersion =
      boundDraft?.version ??
      (activeTab?.resourceType === 'application_draft' ? activeTab.version : undefined) ??
      1;
    const clientMessageId = newClientId();
    const replyToMessageId = override === undefined ? replyingTo?.id ?? null : null;
    const optimistic: UiMessage = {
      id: clientMessageId,
      role: 'user',
      text: text || `（上傳 ${attachments.length} 張圖片）`,
    };
    setMessages((prev) => [...prev, optimistic]);
    setError(null);
    setTurnSteps([]);
    const initialConversation = conversationId;
    const keptAttachments = attachments;
    const keptInput = override === undefined ? input : '';
    const keptReplyingTo = override === undefined ? replyingTo : null;
    const keptEditingId = override === undefined ? editingMessageId : null;
    if (override === undefined) {
      setReplyingTo(null);
      setEditingMessageId(null);
    }
    const attachIntent = wantsDraftAttach(text);
    start(async () => {
      let expectedConversation = initialConversation;
      if (!expectedConversation) {
        const created = await createConversationAction();
        if (!created.ok) {
          setError(created.error);
          setMessages((prev) => prev.filter((m) => m.id !== clientMessageId));
          setInput(keptInput);
          setReplyingTo(keptReplyingTo);
          setEditingMessageId(keptEditingId);
          return;
        }
        expectedConversation = created.conversationId;
        setConversationId(created.conversationId);
        setTitle(created.title);
        setDrawerRefresh((n) => n + 1);
        try {
          sessionStorage.setItem(CONV_PREF, created.conversationId);
        } catch {
          /* ignore */
        }
      }
      // Copy checked files onto the draft in the browser — do not wait for the model tool.
      let attachedOk = false;
      if (attachIntent) {
        if (!draftTargetId) {
          setError('請先開啟右側草稿，再夾帶檔案。');
        } else {
          const fromHistory = stagedIdsFromMessageBlocks(messages);
          const stagedIds = [...new Set([...attachableNow, ...fromHistory])];
          if (stagedIds.length === 0) {
            setError('沒有已檢查完成的檔案可夾入。請先上傳圖片並等就緒。');
          } else {
            const attached = await attachStagedFilesToDraftAction({
              draftId: draftTargetId,
              conversationId: expectedConversation!,
              expectedVersion: draftTargetVersion >= 1 ? draftTargetVersion : 1,
              stagedIds,
              confirmReminders: true,
              userNote: '對話要求加入附件（提醒不阻擋）',
            });
            if (attached.ok) {
              attachedOk = true;
              setBoundDraft((prev) =>
                prev && prev.draftId === attached.draft.id
                  ? { ...prev, version: attached.draft.version }
                  : prev
              );
              setTabs((prev) =>
                prev.map((t) =>
                  t.resourceType === 'application_draft' && t.resourceId === attached.draft.id
                    ? { ...t, version: attached.draft.version }
                    : t
                )
              );
              setDrawerRefresh((n) => n + 1);
              setMobilePane('docs');
            } else if (attached.error !== 'version_conflict') {
              setError(attached.message ?? attached.error);
            }
          }
        }
      }

      const turnAbort = new AbortController();
      turnAbortRef.current = turnAbort;
      const shouldSpeakStream = autoSpeakReplies || voiceMode === 'handsfree';
      const turnSpeaker = shouldSpeakStream
        ? createStreamingSentenceSpeaker({
            uiLocale: locale,
            onSpeakingChange: (speaking) => {
              handsFreeRef.current?.notifyAiSpeaking(speaking);
              setAiLevel(speaking ? 0.55 : 0);
            },
          })
        : null;
      sentenceSpeakerRef.current = turnSpeaker;

      const result = await streamAssistantTurnClient(
        {
          message: text,
          clientMessageId,
          conversationId: expectedConversation!,
          stagedAttachmentIds,
          // The draft the person is looking at; the server checks ownership and links it to this conversation.
          targetDraftId: draftTargetId ?? undefined,
          replyToMessageId: replyToMessageId ?? undefined,
          locale,
          source: 'page',
        },
        {
          signal: turnAbort.signal,
          onStep: (step) => setTurnSteps((prev) => upsertProgressStep(prev, step)),
          onTextDelta: (_delta, snapshot, round) => {
            setStreamingReplyText(snapshot);
            if (voiceMode === 'handsfree') {
              setLiveAiTranscript(snapshot.slice(-220));
            }
            turnSpeaker?.pushSnapshot(snapshot, round);
          },
        }
      );
      if (turnAbortRef.current === turnAbort) {
        turnAbortRef.current = null;
      }
      setStreamingReplyText('');
      setLiveAiTranscript('');
      if (bootGen.current && expectedConversation !== conversationId) {
        // Stale response for a previous conversation — ignore UI open side-effects.
      }
      if (!result.ok) {
        turnSpeaker?.interrupt();
        if (result.error === 'interrupted') {
          setTurnSteps([]);
          if (voiceMode === 'handsfree') setHandsFreeState('listening');
          return;
        }
        setError(result.error);
        setMessages((prev) => prev.filter((m) => m.id !== clientMessageId));
        setInput(keptInput);
        setAttachments(keptAttachments);
        setReplyingTo(keptReplyingTo);
        setEditingMessageId(keptEditingId);
        setTurnSteps([]);
        if (voiceMode === 'handsfree') setHandsFreeState('listening');
        return;
      }
      if (result.conversationId !== expectedConversation) return;
      turnSpeaker?.finish(result.reply);
      if (voiceMode === 'handsfree' && !turnSpeaker?.isSpeaking()) {
        setHandsFreeState('listening');
      }
      setInput('');
      setEditingMessageId(null);
      setReplyingTo(null);
      // Clear strip after attach / send so the composer stays usable.
      // Keep only unresolved business-reminder cards when attach did not complete.
      if (attachedOk) {
        setAttachments([]);
      } else {
        setAttachments((prev) => prev.filter((a) => a.status === 'needs_confirm'));
      }
      setMessages((prev) => {
        const withoutOptimistic = prev.filter((m) => m.id !== clientMessageId);
        return [
          ...withoutOptimistic,
          {
            id: result.userMessageId,
            role: 'user',
            text: optimistic.text,
            blocks: stagedAttachmentIds.map((id, i) => ({
              kind: 'attachment_status' as const,
              id: `staged_${id}`,
              fileName: keptAttachments.find((a) => a.stagedId === id)?.fileName ?? `檔案 ${i + 1}`,
              state: 'ready' as const,
              detail: `staged:${id}`,
            })),
          },
          {
            id: result.modelMessageId,
            role: 'model',
            text: result.reply,
            toolsUsed: result.toolsUsed,
            blocks: result.blocks,
          },
        ];
      });
      if (result.openResources.length) applyOpenResources(result.openResources);
      // Always poke the open draft panel after a chat turn — open_resource can be
      // missing when the model only describes/patches without emitting events,
      // and CustomForm must remount from DB data.
      setDraftSyncTick((n) => n + 1);
      setDrawerRefresh((n) => n + 1);
      // Keep the finished timeline briefly, then clear so the next turn starts fresh.
      window.setTimeout(() => setTurnSteps([]), 2500);
    });
  }

  useEffect(() => {
    onSendRef.current = onSend;
  });

  useEffect(() => {
    if (!streamingReplyText) return;
    const el = messagesRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 220) {
      el.scrollTop = el.scrollHeight;
    }
  }, [streamingReplyText]);

  const activeTab = tabs.find((t) => t.tabId === activeTabId) ?? null;
  const showDocs = tabs.length > 0 && !docsCollapsed;

  return (
    <SubmissionActionsProvider>
    <main className="flex h-screen w-full max-w-none flex-col overflow-hidden text-base">
      <div className="flex min-h-0 flex-1 flex-row gap-0">
        <ConversationSidebar
          collapsed={sidebarCollapsed}
          width={sidebarWidth}
          onCollapsedChange={(collapsed) => {
            setSidebarCollapsed(collapsed);
            saveSidebarCollapsedPref(SIDEBAR_PREF_USER, collapsed);
          }}
          mobileOpen={mobileDrawerOpen}
          onMobileOpenChange={setMobileDrawerOpen}
          activeId={conversationId}
          refreshKey={drawerRefresh}
          onSelect={(id) => {
            bootGen.current += 1;
            loadConversation({ conversationId: id });
          }}
          onDeleted={(deletedId) => {
            if (deletedId === conversationId) {
              try {
                sessionStorage.removeItem(CONV_PREF);
              } catch {
                /* ignore */
              }
              bootGen.current += 1;
              loadConversation({});
            }
          }}
          onNew={() => {
            if (pending || navPending) return;
            setMobileDrawerOpen(false);
            startNav(async () => {
              const res = await createConversationAction();
              if (!res.ok) {
                setError(res.error);
                return;
              }
              bootGen.current += 1;
              loadConversation({ conversationId: res.conversationId });
            });
          }}
        />
        {!sidebarCollapsed && (
          <div
            className="hidden w-1.5 shrink-0 cursor-col-resize bg-transparent hover:bg-td-blue/20 md:block"
            role="separator"
            aria-orientation="vertical"
            aria-label="調整對話清單寬度"
            title="拖曳調整左側寬度"
            onMouseDown={(e) => {
              e.preventDefault();
              sidebarDragRef.current = { startX: e.clientX, startW: sidebarWidth };
              const prevSelect = document.body.style.userSelect;
              document.body.style.userSelect = 'none';
              const onMove = (ev: MouseEvent) => {
                if (!sidebarDragRef.current) return;
                const next = sidebarDragRef.current.startW + (ev.clientX - sidebarDragRef.current.startX);
                setSidebarWidth(Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, next)));
              };
              const onUp = () => {
                sidebarDragRef.current = null;
                document.body.style.userSelect = prevSelect;
                setSidebarWidth((w) => {
                  saveSidebarWidthPref(SIDEBAR_PREF_USER, w);
                  return w;
                });
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
              };
              window.addEventListener('mousemove', onMove);
              window.addEventListener('mouseup', onUp);
            }}
          />
        )}

        <div className={`flex min-w-0 flex-1 flex-col px-3 pt-3 sm:px-4 ${showDocs ? '' : 'items-center'}`}>
      {/* No docs pane: keep the whole thread (title + messages + composer) centered like Codex/Gemini. */}
      <div className={`flex min-h-0 w-full flex-1 flex-col ${showDocs ? '' : 'max-w-[60rem]'}`}>
      <header className="mb-3 flex flex-wrap items-center gap-2 border-b border-td-border pb-3">
        <button
          type="button"
          className="btn-secondary text-base md:hidden"
          aria-expanded={mobileDrawerOpen}
          onClick={() => setMobileDrawerOpen(true)}
        >
          {t.aiChat.chatListTitle}
        </button>
        <h1 className="min-w-0 flex-1 truncate text-xl font-semibold text-td-blue-dark">
          {title === 'AI 助手' || title === '新對話' ? tr(title) : title}
        </h1>
        <RealtimeModeControls
          locale={locale}
          voiceMode={voiceMode}
          autoSpeakReplies={autoSpeakReplies}
          disabled={!statusMeta?.ok}
          onToggleAutoSpeak={() => {
            setAutoSpeakReplies((prev) => {
              const next = !prev;
              if (!next) {
                sentenceSpeakerRef.current?.interrupt();
                stopActiveSpeech();
              }
              return next;
            });
          }}
          onToggleHandsFree={() => {
            if (voiceMode === 'handsfree') {
              stopAllRealtimeVoice();
            } else {
              void startHandsFreeMode();
            }
          }}
          onToggleGeminiLive={() => {
            if (voiceMode === 'gemini_live') {
              stopAllRealtimeVoice();
            } else {
              void startGeminiLiveMode();
            }
          }}
        />
        {conversationId && (
          <button
            type="button"
            className="rounded-lg border border-td-border bg-white px-3 py-1.5 text-xs font-semibold text-td-blue transition hover:bg-slate-50"
            disabled={pending}
            title={t.aiChat.briefingTitle}
            onClick={() => {
              startNav(async () => {
                const res = await refreshWelcomeAction({ conversationId });
                if (res.ok) {
                  loadConversation({ conversationId });
                }
              });
            }}
          >
            {t.aiChat.briefingButton}
          </button>
        )}
        {docsCollapsed && tabs.length > 0 && (
          <button
            type="button"
            className="btn-secondary text-base"
            onClick={() => setDocsCollapsed(false)}
          >
            顯示文件
          </button>
        )}
      </header>

      <div className="mb-2 flex gap-2 md:hidden">
        <button
          type="button"
          className={mobilePane === 'chat' ? 'btn-primary' : 'btn-secondary'}
          onClick={() => setMobilePane('chat')}
        >
          對話
        </button>
        <button
          type="button"
          className={mobilePane === 'docs' ? 'btn-primary' : 'btn-secondary'}
          onClick={() => setMobilePane('docs')}
          disabled={tabs.length === 0}
        >
          文件{tabs.length ? `（${tabs.length}）` : ''}
        </button>
      </div>

      <div className="flex min-h-0 flex-1 gap-0">
        <section
          className={`flex min-w-0 flex-col ${showDocs ? 'w-full md:w-[min(100%,calc(100%-320px))] md:max-w-[var(--chat-max)]' : 'w-full'} ${
            mobilePane === 'chat' ? 'flex' : 'hidden md:flex'
          }`}
          // The docs pane only sits beside the chat from md up; on phones each pane is full width.
          style={showDocs ? ({ flex: '1 1 auto', '--chat-max': `calc(100% - ${docsWidth}px)` } as React.CSSProperties) : undefined}
        >
          <div className="mb-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-td-border bg-white">
            {voiceMode !== 'off' && (
              <RealtimeCallDock
                locale={locale}
                voiceMode={voiceMode}
                liveStatus={liveStatus}
                handsFreeState={handsFreeState}
                liveModelName={liveModelName}
                fallbackNotice={fallbackNotice}
                muted={callMuted}
                micLevel={micLevel}
                aiLevel={aiLevel}
                userTranscript={liveUserTranscript}
                aiTranscript={liveAiTranscript}
                onToggleMute={toggleCallMute}
                onSwitchMode={() => {
                  if (voiceMode === 'gemini_live') {
                    void startHandsFreeMode();
                  } else {
                    void startGeminiLiveMode();
                  }
                }}
                onHangup={stopAllRealtimeVoice}
              />
            )}
            {hasOlder && conversationId && messages[0] && (
              <button
                type="button"
                className="border-b border-td-border px-3 py-2 text-base text-td-blue underline"
                onClick={() => {
                  const first = messages[0]!;
                  startNav(async () => {
                    const res = await loadOlderMessagesAction({
                      conversationId,
                      beforeCreatedAt: first.createdAt || new Date().toISOString(),
                      beforeId: first.id,
                    });
                    if (!res.ok) {
                      setError(res.error);
                      return;
                    }
                    setHasOlder(res.hasOlder);
                    setMessages((prev) => [
                      ...res.messages.map((m) => ({
                        id: m.id,
                        role: m.role,
                        text: m.text,
                        toolsUsed: m.toolsUsed,
                        blocks: m.blocks,
                        createdAt: m.createdAt,
                      })),
                      ...prev,
                    ]);
                  });
                }}
              >
                載入更早訊息
              </button>
            )}
            <div
              ref={messagesRef}
              onScroll={updateScrollToBottomState}
              className="flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-6"
            >
              {messages.map((m) => {
                const isUser = m.role === 'user';
                const isModel = m.role === 'model';
                return (
                  <div
                    key={m.id}
                    className={
                      isUser
                        ? 'ml-auto flex w-fit max-w-[min(100%,45rem)] flex-col items-end gap-1'
                        : 'mr-auto flex w-full max-w-[60rem] flex-col items-start gap-1'
                    }
                  >
                    <article
                      className={
                        isUser
                          ? `w-fit max-w-full rounded-[1.75rem] px-4 py-2.5 text-base leading-relaxed text-td-blue-dark ${
                              editingMessageId === m.id ? 'bg-td-blue-light ring-1 ring-td-blue/40' : 'bg-slate-100'
                            }`
                          : `w-full space-y-2 rounded-lg text-base leading-relaxed text-td-blue-dark ${
                              replyingTo?.id === m.id ? 'bg-td-blue-light/40 ring-1 ring-td-blue/30 px-3 py-2' : ''
                            }`
                      }
                    >
                      <SafeMarkdown text={m.text} />
                      {m.toolsUsed && m.toolsUsed.length > 0 && (
                        <p className="text-sm text-td-muted">
                          {locale === 'en' ? 'Tools: ' : locale === 'ja' ? 'ツール：' : '工具：'}
                          {m.toolsUsed.map((tool) => tr(tool)).join(locale === 'en' ? ', ' : '、')}
                        </p>
                      )}
                      {m.blocks && conversationId && (
                        <MessageBlocks
                          blocks={m.blocks}
                          conversationId={conversationId}
                          boundDraftId={boundDraft?.draftId ?? (activeTab?.resourceType === 'application_draft' ? activeTab.resourceId : null)}
                          boundDraftVersion={boundDraft?.version ?? (activeTab?.resourceType === 'application_draft' ? (activeTab.version ?? 1) : null)}
                          onDraftOpened={openDraftMeta}
                          onOpenResources={applyOpenResources}
                          onIntent={handleIntent}
                          onRefresh={() => loadConversation({ conversationId })}
                          onSendText={(text) => onSend(text)}
                        />
                      )}
                    </article>
                    {isUser && (
                      <div className="flex flex-wrap items-center justify-end gap-1 px-1 text-slate-500">
                        <button
                          type="button"
                          disabled={!m.text.trim()}
                          onClick={() => void copyModelReply(m)}
                          title={copiedMessageId === m.id ? tr('已複製到剪貼簿') : tr('複製')}
                          aria-label={tr('複製')}
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition ${
                            copiedMessageId === m.id
                              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                              : 'hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40'
                          }`}
                        >
                          {copiedMessageId === m.id ? (
                            <>
                              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                              </svg>
                              <span>{tr('已複製')}</span>
                            </>
                          ) : (
                            <>
                              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.9">
                                <rect x="9" y="9" width="11" height="11" rx="2" />
                                <path strokeLinecap="round" strokeLinejoin="round" d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                              </svg>
                              <span>{tr('複製')}</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => beginEdit(m)}
                          title={tr('再編輯')}
                          aria-label={tr('再編輯')}
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition ${
                            editingMessageId === m.id
                              ? 'bg-indigo-100 text-indigo-800 ring-1 ring-indigo-300'
                              : 'hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40'
                          }`}
                        >
                          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.9">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 3.487a2.1 2.1 0 1 1 2.97 2.97L7.5 18.79 3 20l1.21-4.5L16.862 3.487Z" />
                          </svg>
                          <span>{tr('再編輯')}</span>
                        </button>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40"
                          disabled={pending || !m.text.trim()}
                          onClick={() => resendUserMessage(m)}
                        >
                          {tr('重送')}
                        </button>
                      </div>
                    )}
                    {isModel && (
                      <div className="flex flex-wrap items-center gap-1 px-0.5 pt-1 text-slate-500">
                        {/* 1. Copy button (Image 3 first icon) */}
                        <button
                          type="button"
                          disabled={!extractCopyableMessageContent(m)}
                          onClick={() => void copyModelReply(m)}
                          title={copiedMessageId === m.id ? tr('已複製到剪貼簿') : tr('複製產生的資料與回應')}
                          aria-label={tr('複製產生的資料與回應')}
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition ${
                            copiedMessageId === m.id
                              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                              : 'hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40'
                          }`}
                        >
                          {copiedMessageId === m.id ? (
                            <>
                              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                              </svg>
                              <span>{tr('已複製')}</span>
                            </>
                          ) : (
                            <>
                              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9">
                                <rect x="9" y="9" width="11" height="11" rx="2" />
                                <path strokeLinecap="round" strokeLinejoin="round" d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                              </svg>
                              <span>{tr('複製')}</span>
                            </>
                          )}
                        </button>

                        {/* 2. Expand / Reply inquiry button (Image 3 second icon) */}
                        <button
                          type="button"
                          disabled={pending}
                          aria-pressed={replyingTo?.id === m.id}
                          onClick={() => beginReplyToModel(m)}
                          title={tr('針對此內容接續回覆')}
                          aria-label={tr('接續回覆')}
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition ${
                            replyingTo?.id === m.id
                              ? 'bg-slate-200 text-slate-900'
                              : 'hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40'
                          }`}
                        >
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15 3h6v6M14 10l6.1-6.1M9 21H3v-6M10 14l-6.1 6.1" />
                          </svg>
                          <span>{replyingTo?.id === m.id ? tr('回覆中') : tr('接續回覆')}</span>
                        </button>

                        {/* 3. Pin / Bookmark button (Image 3 third icon) */}
                        <button
                          type="button"
                          onClick={() => togglePinMessage(m.id)}
                          title={pinnedMessageIds.has(m.id) ? tr('取消釘選') : tr('釘選此重要回應')}
                          aria-label={tr('釘選回應')}
                          className={`inline-flex items-center justify-center rounded-lg p-1.5 transition ${
                            pinnedMessageIds.has(m.id)
                              ? 'bg-amber-100 text-amber-700 ring-1 ring-amber-300'
                              : 'hover:bg-slate-100 hover:text-slate-800'
                          }`}
                        >
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill={pinnedMessageIds.has(m.id) ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.9">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M16 3l5 5-7 7-4-1-5 5-1-1 5-5-1-4 7-7z" />
                          </svg>
                        </button>

                        {/* 4. Read Aloud / Speaker button (Image 3 fourth icon) */}
                        <button
                          type="button"
                          onClick={() => toggleSpeakMessage(m)}
                          title={speakingMessageId === m.id ? tr('停止語音朗讀') : tr('語音朗讀此回應')}
                          aria-label={tr('語音朗讀')}
                          className={`inline-flex items-center justify-center rounded-lg p-1.5 transition ${
                            speakingMessageId === m.id
                              ? 'bg-indigo-100 text-indigo-700 ring-1 ring-indigo-300'
                              : 'hover:bg-slate-100 hover:text-slate-800'
                          }`}
                        >
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M11 5L6 9H2v6h4l5 4V5z" />
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14" />
                          </svg>
                        </button>

                        {/* 5. Timestamp (Image 3 right side) */}
                        <span className="ml-1.5 text-xs text-slate-400" suppressHydrationWarning>
                          {formatMessageRelativeTime(m.createdAt)}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
              {inboxHint && (
                <div className="mr-auto w-full max-w-[60rem] whitespace-pre-wrap text-base leading-relaxed text-td-blue-dark">
                  {inboxHint}
                </div>
              )}
              {turnSteps.length > 0 && <TurnProgressList steps={turnSteps} />}
              {streamingReplyText && (
                <div className="mr-auto flex w-full max-w-[60rem] flex-col items-start gap-1.5">
                  <article className="w-full space-y-2 rounded-lg text-base leading-relaxed text-td-blue-dark">
                    <SafeMarkdown text={streamingReplyText} />
                  </article>
                  <div className="flex items-center gap-2 text-xs text-td-muted">
                    <span className="inline-flex items-center gap-1.5 font-medium text-td-blue">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-td-blue" aria-hidden="true" />
                      {locale === 'en'
                        ? 'Streaming live…'
                        : locale === 'ja'
                          ? 'リアルタイム生成中…'
                          : '即時逐字生成中…'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        sentenceSpeakerRef.current?.interrupt();
                        turnAbortRef.current?.abort();
                        setStreamingReplyText('');
                        setTurnSteps([]);
                      }}
                      className="rounded border border-[#CBD5E1] bg-white px-2 py-0.5 text-xs font-medium text-td-blue-dark transition hover:border-td-blue hover:text-td-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue"
                    >
                      {locale === 'en' ? 'Stop' : locale === 'ja' ? '停止' : '停止回應'}
                    </button>
                  </div>
                </div>
              )}
              {pending && turnSteps.length === 0 && !streamingReplyText && <ClaudeThinkingFallback />}
            </div>

            <div className="relative border-t border-td-border p-3">
              {showScrollToBottom && (
                <button
                  type="button"
                  onClick={scrollToBottomFast}
                  aria-label={t.aiChat.scrollToBottom}
                  title={t.aiChat.scrollToBottom}
                  className="
                    absolute -top-11 left-1/2 z-20 flex h-9 w-9 -translate-x-1/2
                    items-center justify-center rounded-full border
                    border-slate-200/90 bg-white text-slate-800 shadow-md
                    transition duration-150 hover:scale-105
                    hover:border-slate-300 hover:bg-slate-50 active:scale-95
                  "
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="h-4.5 w-4.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    aria-hidden
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M12 5v14m0 0l-6-6m6 6l6-6"
                    />
                  </svg>
                </button>
              )}
              {boundDraft && (
                <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                  <button
                    type="button"
                    onClick={() =>
                      openDraftMeta(boundDraft.draftId, {
                        title: boundDraft.title,
                        version: boundDraft.version,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-full bg-td-blue-light/60 px-2.5 py-1 text-left font-medium text-td-blue-dark transition hover:bg-td-blue-light"
                    title="點擊於右側開啟此草稿詳情"
                  >
                    <span>AI 目標草稿：{boundDraft.title}</span>
                    <span className="rounded bg-white/90 px-1.5 py-0.5 text-xs font-semibold text-td-blue">
                      詳情
                    </span>
                  </button>
                  <button type="button" className="underline" onClick={() => setBoundDraft(null)}>
                    解除
                  </button>
                  {activeTab?.resourceType === 'application_draft' &&
                    activeTab.resourceId !== boundDraft.draftId && (
                      <button
                        type="button"
                        className="underline"
                        onClick={() =>
                          setBoundDraft({
                            draftId: activeTab.resourceId,
                            title: activeTab.title,
                            version: activeTab.version,
                          })
                        }
                      >
                        改以目前頁籤繼續
                      </button>
                    )}
                </div>
              )}
              {attachNotice && (
                <p role="status" className="mb-1 text-sm text-emerald-800">
                  {attachNotice}
                </p>
              )}
              <ImageAttachmentStrip
                items={attachments}
                conversationId={conversationId}
                draftId={boundDraft?.draftId ?? (activeTab?.resourceType === 'application_draft' ? activeTab.resourceId : null)}
                draftTitle={boundDraft?.title ?? (activeTab?.resourceType === 'application_draft' ? activeTab.title : null)}
                draftVersion={boundDraft?.version ?? (activeTab?.resourceType === 'application_draft' ? activeTab.version : null)}
                onRemove={removeAttachment}
                onRetry={retryAttachment}
                onPatch={patchAttachment}
                onEdit={setEditingPhoto}
                onAttachedToDraft={({ draftId, version, clientAttachmentIds, notice }) => {
                  // Only the files the server linked leave the strip; the rest stay visible.
                  setAttachments((prev) => prev.filter((a) => !clientAttachmentIds.includes(a.clientAttachmentId)));
                  setAttachNotice(notice);
                  setBoundDraft((prev) => (prev && prev.draftId === draftId ? { ...prev, version } : prev));
                  setTabs((prev) =>
                    prev.map((t) => (t.resourceType === 'application_draft' && t.resourceId === draftId ? { ...t, version } : t))
                  );
                  setDrawerRefresh((n) => n + 1);
                  setMobilePane('docs');
                }}
              />
              {error && <p className="mb-2 text-base text-amber-800">{error}</p>}
              {!statusMeta?.ok && (
                <p className="mb-2 text-sm text-td-muted">語言模型尚未就緒時仍可查看對話與草稿庫。</p>
              )}
              {editingMessageId && (
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-td-blue/25 bg-td-blue-light/50 px-3 py-1.5 text-sm text-td-blue-dark">
                  <span>正在編輯先前訊息，送出後會再問一次助手</span>
                  <button type="button" className="underline" onClick={cancelEdit}>
                    取消
                  </button>
                </div>
              )}
              {replyingTo && !editingMessageId && (
                <div className="mb-2 flex flex-wrap items-start justify-between gap-2 rounded-lg border border-td-blue/25 bg-td-blue-light/50 px-3 py-1.5 text-sm text-td-blue-dark">
                  <div className="min-w-0">
                    <p className="font-semibold">正在回覆助手訊息</p>
                    <p className="mt-0.5 truncate text-td-muted">{replyingTo.preview}</p>
                  </div>
                  <button type="button" className="shrink-0 underline" onClick={cancelReply}>
                    取消
                  </button>
                </div>
              )}
              <ChatComposer
                inputRef={inputRef}
                value={input}
                onChange={setInput}
                onSend={(overrideText) => onSend(overrideText)}
                onFilesSelected={(files) => void onFilesSelected(files)}
                disabled={pending || navPending}
                pending={pending}
                attachmentsBusy={attachmentsBusy}
                sendDisabled={
                  !conversationId ||
                  pending ||
                  attachmentsBusy ||
                  (attachments.length > 0 && attachments.every((a) => a.status === 'failed' || a.status === 'blocked'))
                }
                sendTitle={attachmentsBusy ? '請等待檔案處理完成' : undefined}
                placeholder={
                  replyingTo
                    ? t.aiChat.composerPlaceholder
                    : editingMessageId
                      ? t.aiChat.composerPlaceholder
                      : t.aiChat.composerPlaceholder
                }
                sendLabel={
                  pending
                    ? t.common.processing
                    : attachmentsBusy
                      ? t.common.processing
                      : t.aiChat.sendButton
                }
                modelLabel={statusMeta?.model ? String(statusMeta.model) : tr('AI 助手')}
              />
            </div>
          </div>
        </section>

        {editingPhoto?.stagedId && (
          <PhotoEditor
            target={{
              kind: 'staged',
              sourceId: editingPhoto.stagedId,
              fileName: editingPhoto.fileName,
              originalUrl: `/api/ai-chat/staged/${editingPhoto.stagedId}?original=1&preview=1`,
            }}
            onClose={() => setEditingPhoto(null)}
            onSaved={() => {
              // The AI result described the previous picture: back to waiting for 確認並檢查.
              patchAttachment(editingPhoto.clientAttachmentId, { status: 'scanned', invoice: null, edited: (editingPhoto.edited ?? 0) + 1, error: undefined });
              setEditingPhoto(null);
            }}
          />
        )}

        {showDocs && (
          <>
            <div
              className="hidden w-1 cursor-col-resize bg-td-border md:block"
              role="separator"
              aria-orientation="vertical"
              aria-label="調整文件區寬度"
              onMouseDown={(e) => {
                e.preventDefault();
                docsDragRef.current = { startX: e.clientX, startW: docsWidth };
                const prevSelect = document.body.style.userSelect;
                document.body.style.userSelect = 'none';
                const onMove = (ev: MouseEvent) => {
                  if (!docsDragRef.current) return;
                  const delta = docsDragRef.current.startX - ev.clientX;
                  setDocsWidth(Math.min(720, Math.max(280, docsDragRef.current.startW + delta)));
                };
                const onUp = () => {
                  docsDragRef.current = null;
                  document.body.style.userSelect = prevSelect;
                  window.removeEventListener('mousemove', onMove);
                  window.removeEventListener('mouseup', onUp);
                };
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', onUp);
              }}
            />
            <aside
              className={`w-full min-w-0 flex-col border border-td-border bg-white md:w-[var(--docs-w)] md:min-w-[280px] ${
                mobilePane === 'docs' ? 'flex' : 'hidden md:flex'
              }`}
              style={{ '--docs-w': `${docsWidth}px` } as React.CSSProperties}
              aria-label="文件工作區"
            >
              <div className="flex items-center gap-1 border-b border-td-border p-1" role="tablist">
                <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
                  {tabs.map((t) => (
                    <div key={t.tabId} className="flex shrink-0 items-center">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={t.tabId === activeTabId}
                        className={`max-w-[10rem] truncate rounded px-2 py-1 text-sm ${
                          t.tabId === activeTabId ? 'bg-td-blue-light font-semibold' : 'hover:bg-slate-50'
                        }`}
                        onClick={() => {
                          setActiveTabId(t.tabId);
                          saveDocTabsPref(tabs, t.tabId);
                        }}
                      >
                        {t.title}
                        {t.saveState === 'dirty' ? ' •' : ''}
                      </button>
                      <button
                        type="button"
                        className="px-1 text-td-muted"
                        aria-label={`關閉 ${t.title}`}
                        onClick={() => closeTab(t.tabId)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="shrink-0 rounded px-2 py-1 text-sm text-td-muted hover:bg-slate-50"
                  aria-label="收合文件區"
                  title="收合文件區"
                  onClick={() => setDocsCollapsed(true)}
                >
                  »
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {activeTab?.resourceType === 'application_draft' && conversationId && (
                  <DraftPanel
                    draftId={activeTab.resourceId}
                    conversationId={conversationId}
                    refreshKey={`${activeTab.version ?? 0}:${draftSyncTick}`}
                    allowRemoteRefresh={activeTab.saveState === 'clean'}
                    onDirtyChange={(dirty) =>
                      setTabs((prev) =>
                        prev.map((t) =>
                          t.tabId === activeTab.tabId
                            ? { ...t, saveState: dirty ? 'dirty' : 'clean' }
                            : t
                        )
                      )
                    }
                    onLoadState={(state, err) =>
                      setTabs((prev) =>
                        prev.map((t) =>
                          t.tabId === activeTab.tabId
                            ? {
                                ...t,
                                loadState: state,
                                errorMessage: err,
                              }
                            : t
                        )
                      )
                    }
                    onVersionChange={(draft) =>
                      setTabs((prev) =>
                        prev.map((t) =>
                          t.tabId === activeTab.tabId
                            ? { ...t, version: draft.version, saveState: 'clean' }
                            : t
                        )
                      )
                    }
                    onSubmitted={(info) => {
                      setBoundDraft(null);
                      applyOpenResources([
                        {
                          type: 'open_resource',
                          resourceType: 'form_submission',
                          resourceId: info.submissionId,
                          title: info.formNumber,
                          operation: 'submitted',
                          formKey: info.formKey,
                          status: 'submitted',
                        },
                      ]);
                      setTabs((prev) => prev.filter((t) => t.tabId !== activeTab.tabId));
                    }}
                  />
                )}
                {activeTab?.resourceType === 'form_submission' && (
                  <SubmissionPanel
                    submissionId={activeTab.resourceId}
                    focusApprove={activeTab.status === 'approve'}
                    conversationId={conversationId}
                    onDraftOpened={openDraftMeta}
                  />
                )}
              </div>
            </aside>
          </>
        )}
      </div>
      </div>
        </div>
      </div>
    </main>
    </SubmissionActionsProvider>
  );
}
