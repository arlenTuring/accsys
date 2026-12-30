'use server';

export type { AiChatActionResult } from './turn';

import { and, eq } from 'drizzle-orm';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getServerLocale } from '@/lib/i18n/server';
import { translatePhrase } from '@/lib/i18n/messages';
import { getDb } from '@/lib/db';
import { attachments } from '@/lib/db/schema';
import { hitRateLimit } from '@/lib/rate-limit';
import { loadAiChatConfig } from './config';
import {
  appendMessage,
  archiveConversation,
  createConversation,
  getOwnedConversation,
  listConversations,
  listMessages,
  listRecentConversation,
  renameConversation,
  type ConversationRow,
} from './conversations';
import {
  abandonDraft,
  getDraftForOwner,
  listDraftLibrary,
  loadDraftFormContext,
  submitApplicationDraft,
  type ApplicationDraft,
} from './drafts';
import { loadFormFacts, loadReturnReason } from './form-facts';
import { loadAssistantInbox, loadAssistantInboxMore, type AssistantInbox, type InboxItem } from './inbox';
import { ackLauncherEvents, pollLauncherEvents, type LauncherEvent } from './launcher-events';
import { startResubmission } from './resubmit';
import { AI_CHAT_RATE_LIMITS } from './limits';
import { executeNudge, previewNudge } from './nudge';
import { type OpenResourceEvent } from './open-resource';
import { listRecentProjectsForEmployee, searchProjectsPaged } from './projects';
import { sanitizeBlocks, type AiMessageBlock } from './blocks';
import {
  IMAGE_MIME,
  publicError,
  runAssistantTurn,
  type AiChatActionResult,
  type AssistantTurnInput,
} from './turn';
import {
  buildWelcomeSummary,
  WELCOME_CLIENT_MESSAGE_ID_PREFIX,
  welcomeClientMessageId,
} from './welcome';
import { saveDraftFromPanel, summarizeDrafts, type PanelSaveResult } from './draft-work';
import {
  chooseFormCard,
  confirmChangeCard,
  offerTripCarryOver,
  pickProjectCard,
  refreshFieldFormCard,
  submitFieldFormCard,
  type CardActionResult,
} from './block-actions';
import type { FormSchema } from '@/lib/custom-forms/schema';
import { getFilableDefinitions, type PickerOptions } from '@/lib/custom-forms/queries';
import {
  checkAiAssistantFeatureEnabled,
  checkFeatureEnabledForFormKey,
} from '@/lib/feature-flags/assert-path';

export async function getAiChatStatus(): Promise<{
  ok: boolean;
  enabled: boolean;
  model: string;
  location: string;
  /** Opaque principal class for UI — never the raw SA email for end users. */
  principalKind: 'runtime' | 'impersonated' | 'unset';
  error?: string;
}> {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return { ok: false, enabled: false, model: '', location: '', principalKind: 'unset', error: 'unauthenticated' };
  }
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) {
    return { ok: false, enabled: false, model: '', location: '', principalKind: 'unset', error: gate.error };
  }
  const cfg = loadAiChatConfig();
  return {
    ok: true,
    enabled: cfg.enabled && Boolean(cfg.projectId),
    model: cfg.model,
    location: cfg.location,
    principalKind: cfg.impersonateServiceAccount ? 'impersonated' : cfg.enabled ? 'runtime' : 'unset',
  };
}

export async function getAssistantInboxAction(): Promise<
  | { ok: true; inbox: AssistantInbox }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const { allowed } = await hitRateLimit(
    `ai-chat:inbox:${employee.id}`,
    AI_CHAT_RATE_LIMITS.aiChatInboxPerEmployee
  );
  if (!allowed) return { ok: false, error: publicError('rate_limited') };
  const inbox = await loadAssistantInbox();
  return { ok: true, inbox };
}

export async function loadMoreInboxAction(input: {
  section: 'pending' | 'mine';
  offset: number;
}): Promise<{ ok: true; items: InboxItem[]; hasMore: boolean } | { ok: false; error: string }> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const res = await loadAssistantInboxMore(input.section, Math.max(0, input.offset), 8);
  if (res.loadError) return { ok: false, error: '待辦載入失敗，請稍後重試。' };
  return { ok: true, items: res.items, hasMore: res.hasMore };
}

async function cleanupDuplicateBlankConversations(
  employeeId: string
): Promise<Array<{ conv: ConversationRow; messagesCount: number }>> {
  const recentList = await listConversations({ ownerEmployeeId: employeeId, limit: 10 });
  const unusedBlanks: Array<{ conv: ConversationRow; messagesCount: number }> = [];

  for (const c of recentList.items) {
    if (c.title !== '新對話') continue;
    const page = await listMessages(c.id, employeeId, 5);
    const hasConversationTurn = page.messages.some(
      (m) => m.role === 'user' || m.role === 'model'
    );
    if (!hasConversationTurn) {
      unusedBlanks.push({ conv: c, messagesCount: page.messages.length });
    }
  }

  if (unusedBlanks.length > 1) {
    for (const dup of unusedBlanks.slice(1)) {
      await archiveConversation(employeeId, dup.conv.id).catch(() => false);
    }
  }

  return unusedBlanks;
}

async function getOrReuseBlankConversation(
  employeeId: string,
  opts?: { ensureWelcome?: boolean }
): Promise<ConversationRow> {
  const unusedBlanks = await cleanupDuplicateBlankConversations(employeeId);

  let target: ConversationRow;
  let hasMessages = false;

  if (unusedBlanks.length > 0) {
    target = unusedBlanks[0].conv;
    hasMessages = unusedBlanks[0].messagesCount > 0;
  } else {
    target = await createConversation(employeeId);
    hasMessages = false;
  }

  if (opts?.ensureWelcome && !hasMessages) {
    const summary = await buildWelcomeSummary(target.id);
    await appendMessage({
      conversationId: target.id,
      ownerEmployeeId: employeeId,
      role: 'system',
      contentText: summary.text,
      clientMessageId: welcomeClientMessageId(target.id),
      blocks: summary.blocks,
    });
  }

  return target;
}

export async function bootstrapAssistantConversation(input?: {
  conversationId?: string | null;
  forceNew?: boolean;
}): Promise<
  | {
      ok: true;
      conversationId: string | null;
      title: string;
      messages: Array<{
        id: string;
        role: 'user' | 'model' | 'system';
        text: string;
        toolsUsed: string[];
        blocks: AiMessageBlock[];
        createdAt: string;
      }>;
      hasOlder: boolean;
      welcomeInserted: boolean;
    }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };

  await cleanupDuplicateBlankConversations(employee.id);

  let conversation: ConversationRow | null = null;
  if (input?.forceNew) {
    conversation = await getOrReuseBlankConversation(employee.id, { ensureWelcome: false });
  } else if (input?.conversationId) {
    const owned = await getOwnedConversation(employee.id, input.conversationId);
    conversation = owned ?? (await listRecentConversation(employee.id));
  } else {
    conversation = await listRecentConversation(employee.id);
  }

  if (!conversation) {
    conversation = await createConversation(employee.id, 'AI 助手');
  }

  const [firstPage, liveSummary] = await Promise.all([
    listMessages(conversation.id, employee.id, 40),
    buildWelcomeSummary(conversation.id),
  ]);

  const historyMessages = firstPage.messages
    .filter(
      (m) =>
        !(
          typeof m.clientMessageId === 'string' &&
          m.clientMessageId.startsWith(WELCOME_CLIENT_MESSAGE_ID_PREFIX)
        ),
    )
    .map((m) => ({
      id: m.id,
      role: m.role,
      text: m.contentText,
      toolsUsed: m.toolsUsed,
      blocks: sanitizeBlocks(m.blocks, conversation.id),
      createdAt: m.createdAt.toISOString(),
    }));

  const liveBriefingMessage = {
    id: 'live-inbox-briefing',
    role: 'model' as const,
    text: liveSummary.text,
    toolsUsed: [] as string[],
    blocks: sanitizeBlocks(liveSummary.blocks, conversation.id),
    createdAt: liveSummary.fetchedAt,
  };

  return {
    ok: true,
    conversationId: conversation.id,
    title: conversation.title,
    messages: [...historyMessages, liveBriefingMessage],
    hasOlder: firstPage.hasOlder,
    welcomeInserted: true,
  };
}


export async function stageAiChatImageAction(input: {
  conversationId: string;
  clientAttachmentId: string;
  fileName: string;
  mimeType: string;
  base64: string;
}): Promise<
  | {
      ok: true;
      stagedId: string;
      scanStatus: string;
      fileName: string;
      mimeType: string;
      fileSizeBytes: number;
      width: number | null;
      height: number | null;
    }
  | { ok: false; error: string; code?: string }
> {
  try {
    const gate = await checkAiAssistantFeatureEnabled();
    if (!gate.ok) return { ok: false, error: gate.error, code: 'forbidden' };
    const employee = await getCurrentEmployee();
    if (!employee) return { ok: false, error: publicError('unauthenticated') };
    const { stageAiChatImage } = await import('./staged-images');
    if (!IMAGE_MIME.has(input.mimeType)) {
      return { ok: false, error: '僅支援 JPEG、PNG、WebP、HEIC／HEIF、PDF。', code: 'unsupported_type' };
    }
    // Small-file fallback only; larger uploads use /api/ai-chat/staged-upload (multipart).
    if (typeof input.base64 !== 'string' || input.base64.length === 0 || input.base64.length > 700_000) {
      return { ok: false, error: '圖片內容無效或請改用較大檔上傳通道。', code: 'too_large' };
    }
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(atob(input.base64), (c) => c.charCodeAt(0));
    } catch {
      return { ok: false, error: '圖片解碼失敗。', code: 'decode_failed' };
    }
    const result = await stageAiChatImage({
      ownerEmployeeId: employee.id,
      conversationId: input.conversationId,
      clientAttachmentId: input.clientAttachmentId,
      fileName: input.fileName,
      bytes,
    });
    if (!result.ok) return { ok: false, error: result.error, code: result.code };
    return {
      ok: true,
      stagedId: result.staged.id,
      scanStatus: result.staged.scanStatus,
      fileName: result.staged.fileName,
      mimeType: result.staged.mimeType,
      fileSizeBytes: result.staged.fileSizeBytes,
      width: result.staged.width,
      height: result.staged.height,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'stage_failed';
    if (msg === 'conversation_forbidden') {
      return { ok: false, error: '無法上傳到此對話。', code: 'forbidden' };
    }
    console.error('[ai-chat] stageAiChatImageAction failed', msg);
    return { ok: false, error: '圖片上傳或檢查失敗，請稍後重試。', code: 'unavailable' };
  }
}

export async function purgeStagedAiChatImageAction(input: {
  stagedId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const { purgeStagedImage } = await import('./staged-images');
  await purgeStagedImage(employee.id, input.stagedId);
  return { ok: true };
}

export async function attachApprovedPdfAction(input: {
  sourceFormId: string;
  draftId: string;
  expectedVersion: number;
  /** Conversation of the picker card; the carry-over offer is posted there. */
  conversationId: string;
}): Promise<
  | {
      ok: true;
      snapshotId: string;
      draftVersion: number;
      created: boolean;
      previewHref: string;
      formNumber: string;
    }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  if (!(await getOwnedConversation(employee.id, input.conversationId))) return { ok: false, error: publicError('conversation_not_found') };
  const actor = { id: employee.id, role: employee.role };
  const { getOrCreateApprovedPdfSnapshot } = await import('./approved-pdf');
  const { attachApprovedSnapshotToDraft } = await import('./attach-approved');
  const snap = await getOrCreateApprovedPdfSnapshot({ actor, formType: 'custom', formId: input.sourceFormId });
  if (!snap.ok) return { ok: false, error: snap.error };
  try {
    // Adding a fixed PDF touches no field, so a newer draft version is safe to build on.
    let linked = await attachApprovedSnapshotToDraft({ actor, draftId: input.draftId, expectedVersion: input.expectedVersion, snapshotId: snap.snapshot.id });
    if (!linked.ok) {
      linked = await attachApprovedSnapshotToDraft({ actor, draftId: input.draftId, expectedVersion: linked.conflict.draft.version, snapshotId: snap.snapshot.id });
    }
    if (!linked.ok) return { ok: false, error: '草稿剛被更新，請再按一次。' };
    if (linked.created) {
      await offerTripCarryOver({
        draftId: input.draftId,
        ownerEmployeeId: employee.id,
        conversationId: input.conversationId,
        sourceFormId: input.sourceFormId,
        sourceFormNumber: snap.snapshot.sourceFormNumber,
      });
    }
    return {
      ok: true,
      snapshotId: snap.snapshot.id,
      draftVersion: linked.draft.version,
      created: linked.created,
      previewHref: `/api/ai-chat/approved-snapshots/${snap.snapshot.id}`,
      formNumber: snap.snapshot.sourceFormNumber,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'attach_failed';
    return { ok: false, error: msg === 'snapshot_not_found' ? '找不到核准快照。' : msg === 'draft_not_editable' ? '草稿已送出，無法再夾帶。' : '附加失敗。' };
  }
}

export async function sendAiChatMessage(input: AssistantTurnInput): Promise<AiChatActionResult> {
  const gate = await checkAiAssistantFeatureEnabled(input?.source ?? null);
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  return runAssistantTurn(employee, input);
}

export async function answerChoiceAction(input: {
  conversationId: string;
  blockId: string;
  optionId: string;
  optionValue: string;
  optionLabel: string;
}): Promise<
  | { ok: true; draftId?: string; openResources?: OpenResourceEvent[]; intent?: string; sendText?: string }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };

  const owned = await getOwnedConversation(employee.id, input.conversationId);
  if (!owned) return { ok: false, error: publicError('conversation_not_found') };

  // Welcome / structured intents — no draft creation.
  if (
    input.optionValue === 'view_pending' ||
    input.optionValue === 'view_mine' ||
    input.optionValue === 'view_announcements' ||
    input.optionValue === 'view_surveys' ||
    input.optionValue === 'open_draft_library' ||
    input.optionValue === 'create_form'
  ) {
    const locale = await getServerLocale();
    const prefix = locale === 'en' ? 'Selected: ' : locale === 'ja' ? '選択：' : '選擇：';
    await appendMessage({
      conversationId: input.conversationId,
      ownerEmployeeId: employee.id,
      role: 'user',
      contentText: `${prefix}${input.optionLabel}`,
      clientMessageId: crypto.randomUUID(),
    });
    return { ok: true, intent: input.optionValue };
  }

  // Form type: same create path as typed requests, plus a card for the key fields.
  const res = await chooseFormCard({ employeeId: employee.id, conversationId: input.conversationId, blockId: input.blockId, optionId: input.optionId });
  if (res.ok && res.draftId) return { ok: true, draftId: res.draftId, openResources: res.openResources };
  if (!res.ok && res.code !== 'invalid') return { ok: false, error: res.error };
  // Any other choice is an answer to the assistant: send it as the person's message.
  return { ok: true, sendText: input.optionLabel };
}

/** Field form card submitted (same fill service as typed requests). */
export async function submitFieldFormAction(input: { conversationId: string; blockId: string; values: Record<string, string> }): Promise<CardActionResult> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, code: 'not_found', error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, code: 'not_found', error: publicError('unauthenticated') };
  return submitFieldFormCard({ employeeId: employee.id, ...input });
}

export async function confirmChangeAction(input: { conversationId: string; blockId: string; accept: boolean }): Promise<CardActionResult> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, code: 'not_found', error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, code: 'not_found', error: publicError('unauthenticated') };
  return confirmChangeCard({ employeeId: employee.id, ...input });
}

export async function refreshCardAction(input: { conversationId: string; blockId: string }): Promise<CardActionResult> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, code: 'not_found', error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, code: 'not_found', error: publicError('unauthenticated') };
  return refreshFieldFormCard({ employeeId: employee.id, ...input });
}

/** 「建立單據」: a card listing the forms this person may file (no typing needed). */
export async function presentFormChoicesAction(input: { conversationId: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  if (!(await getOwnedConversation(employee.id, input.conversationId))) return { ok: false, error: publicError('conversation_not_found') };
  const [forms, locale] = await Promise.all([getFilableDefinitions(), getServerLocale()]);
  const contentText =
    locale === 'en'
      ? 'Which type of form would you like to create?'
      : locale === 'ja'
        ? 'どの種類の申請書を作成しますか？'
        : '要建立哪一種單據？';
  const promptText =
    locale === 'en'
      ? 'Select Form Type'
      : locale === 'ja'
        ? '申請書の種類を選択'
        : '選擇表單類型';
  await appendMessage({
    conversationId: input.conversationId,
    ownerEmployeeId: employee.id,
    role: 'model',
    contentText,
    blocks: [
      {
        kind: 'choice',
        id: `forms_${crypto.randomUUID().slice(0, 8)}`,
        prompt: promptText,
        options: forms.slice(0, 20).map((f) => ({ id: f.key, label: translatePhrase(f.name, locale), value: f.key })),
        conversationId: input.conversationId,
        status: 'open',
      },
    ],
  });
  return { ok: true };
}

export async function searchProjectsAction(input: {
  query: string;
  offset?: number;
}): Promise<
  | { ok: true; projects: Array<{ id: string; code: string; name: string; kind: string | null }>; hasMore: boolean }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const { allowed } = await hitRateLimit(`ai-chat:proj:${employee.id}`, {
    limit: 60,
    windowSeconds: 600,
  });
  if (!allowed) return { ok: false, error: publicError('rate_limited') };
  const page = await searchProjectsPaged({
    query: input.query,
    employeeId: employee.id,
    offset: input.offset ?? 0,
    limit: 20,
  });
  return { ok: true, ...page };
}

export async function listRecentProjectsAction(): Promise<
  | { ok: true; projects: Awaited<ReturnType<typeof listRecentProjectsForEmployee>> }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const projects = await listRecentProjectsForEmployee(employee.id, 5);
  return { ok: true, projects };
}

export async function selectProjectAction(input: {
  conversationId: string;
  blockId: string;
  projectId: string;
}): Promise<CardActionResult> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, code: 'not_found', error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, code: 'not_found', error: publicError('unauthenticated') };
  return pickProjectCard({ employeeId: employee.id, ...input });
}

/** What the returned form already carries: stays on it, shown read-only next to new files. */
async function listAttachmentsForDraftPanel(submissionId: string) {
  const rows = await getDb()
    .select({
      id: attachments.id,
      fileName: attachments.fileName,
      mimeType: attachments.mimeType,
      fileSizeBytes: attachments.fileSizeBytes,
      createdAt: attachments.createdAt,
    })
    .from(attachments)
    .where(and(eq(attachments.formType, 'custom'), eq(attachments.formId, submissionId)));
  return rows.map((a) => ({
    id: a.id,
    fileName: a.fileName,
    mimeType: a.mimeType,
    fileSizeBytes: a.fileSizeBytes,
    sourceStagedId: null,
    attachedAt: a.createdAt.toISOString(),
    activeEditId: null,
    checkState: 'done' as const,
    checkSummary: '原單已有的附件，會保留',
    href: `/api/attachments/${a.id}/preview`,
  }));
}

/** Right-pane browse for any filed form (詳情／簽核) across custom forms, legacy forms, and inventory handovers. */
export async function getSubmissionPanelAction(submissionId: string): Promise<
  | {
      ok: true;
      id: string;
      formKey: string;
      formName: string;
      formNumber: string;
      status: string;
      version: number;
      applicantName: string;
      departmentName: string;
      submittedAt: string | null;
      isCurrentApprover: boolean;
      canResubmit?: boolean;
      href: string;
      header: Array<{ label: string; value: string }>;
      fields: Array<{ label: string; value: string }>;
      timeline: Array<{
        key: string;
        label: string;
        name: string | null;
        state: string;
        actedAt: string | null;
        comment: string | null;
      }>;
    }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  if (!/^[0-9a-f-]{36}$/i.test(submissionId)) return { ok: false, error: '單據編號無效。' };
  const { getSubmissionDetail } = await import('@/lib/custom-forms/queries');
  const { allFields, isDisplayOnly } = await import('@/lib/custom-forms/schema');
  const { getApprovalTimeline } = await import('@/lib/approval/timeline');
  const detail = await getSubmissionDetail(submissionId);

  const stringify = (v: unknown): string => {
    if (v == null || v === '') return '—';
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map(stringify).filter((s) => s !== '—').join('、') || '—';
    if (typeof v === 'object' && v && 'rows' in v && Array.isArray((v as { rows: unknown }).rows)) {
      const rows = (v as { rows: Record<string, unknown>[] }).rows;
      if (!rows.length) return '—';
      return rows
        .slice(0, 8)
        .map((r, i) => {
          const parts = Object.values(r)
            .filter((x) => typeof x === 'string' || typeof x === 'number')
            .map(String)
            .slice(0, 4);
          return `${i + 1}. ${parts.join(' / ') || '（列）'}`;
        })
        .join('\n');
    }
    return JSON.stringify(v).slice(0, 200);
  };

  if (detail) {
    const headerFields = allFields(detail.schema).filter((f) => f.showInHeader && !isDisplayOnly(f) && f.id in detail.data);
    const bodyFields = allFields(detail.schema).filter(
      (f) => !f.showInHeader && !isDisplayOnly(f) && f.id in detail.data && f.type !== 'table'
    );
    const tableFields = allFields(detail.schema).filter((f) => f.type === 'table' && f.id in detail.data);

    const labeled = (raw: unknown) => {
      const ref = detail.labels[String(raw)];
      if (ref) return ref;
      return stringify(raw);
    };

    const timeline = await getApprovalTimeline('custom', submissionId, employee);
    return {
      ok: true,
      id: detail.id,
      formKey: detail.key,
      formName: detail.name,
      formNumber: detail.formNumber,
      status: detail.status,
      version: detail.version,
      applicantName: detail.applicantName,
      departmentName: detail.departmentName,
      submittedAt: detail.submittedAt ? detail.submittedAt.toISOString() : null,
      isCurrentApprover: detail.isCurrentApprover,
      canResubmit: detail.canResubmit,
      href: `/f/${detail.key}/${detail.id}`,
      header: [
        { label: '申請人', value: detail.applicantName },
        { label: '申請部門', value: detail.departmentName },
        ...headerFields.map((f) => ({ label: f.label, value: labeled(detail.data[f.id]) })),
      ],
      fields: [
        ...bodyFields.map((f) => ({ label: f.label, value: labeled(detail.data[f.id]) })),
        ...tableFields.map((f) => ({ label: f.label, value: stringify(detail.data[f.id]) })),
      ],
      timeline: (timeline?.nodes ?? []).map((n) => ({
        key: n.key,
        label: n.label,
        name: n.approverName,
        state: n.state,
        actedAt: n.actedAt,
        comment: n.comment,
      })),
    };
  }

  // Fallback 1: Check Asset Inventory Handover Forms (【財產清點單】)
  const { getInventoryHandoverFormDetail } = await import('@/lib/assets/inventory-forms');
  const invDetail = await getInventoryHandoverFormDetail({ id: employee.id, role: employee.role }, submissionId);
  if (invDetail) {
    const totalLines = invDetail.lines.length;
    const custodianConfirmed = invDetail.lines.filter((l) => l.state.custodianConfirmed).length;
    const inspectorConfirmed = invDetail.lines.filter((l) => l.state.inspectorConfirmed).length;
    const bothConfirmed = invDetail.lines.filter(
      (l) => l.state.custodianConfirmed && l.state.inspectorConfirmed
    ).length;
    const custodianDone = totalLines > 0 && custodianConfirmed >= totalLines;
    const isLocked = invDetail.status === 'locked';
    const isCurrentApprover =
      !isLocked &&
      (invDetail.custodianEmployeeId === employee.id || invDetail.inspectorEmployeeId === employee.id);

    return {
      ok: true,
      id: invDetail.id,
      formKey: 'inventory_handover',
      formName: '財產清點單',
      formNumber: invDetail.formNumber,
      status: isLocked ? 'approved' : 'pending_approval',
      version: 1,
      applicantName: invDetail.custodianName,
      departmentName: invDetail.custodianDepartmentName,
      submittedAt: invDetail.dispatchedAt || null,
      isCurrentApprover,
      canResubmit: false,
      href: `/assets/inventory-forms/${invDetail.id}`,
      header: [
        { label: '保管人', value: `${invDetail.custodianName}（${invDetail.custodianEmployeeCode}）` },
        { label: '所屬部門', value: invDetail.custodianDepartmentName },
        { label: '清點人', value: invDetail.inspectorName },
        ...(invDetail.scheduledAt ? [{ label: '點交時間', value: invDetail.scheduledAt.replace('T', ' ') }] : []),
        ...(invDetail.meetingLocation ? [{ label: '點交地點', value: invDetail.meetingLocation }] : []),
        { label: '清點進度', value: `已雙方確認 ${bothConfirmed}/${totalLines} 筆` },
      ],
      fields: invDetail.lines.map((l, idx) => ({
        label: `${idx + 1}. ${l.assetTag}｜${l.state.assetName}`,
        value: `存放位置：${l.state.confirmedLocation || l.state.originalLocation || '—'}｜狀態：${
          l.state.existenceFact === 'exists'
            ? '有此物'
            : l.state.existenceFact === 'missing'
              ? '無此物'
              : '損壞/待報廢'
        }｜保管人：${l.state.custodianConfirmed ? '已確認' : '待確認'}｜清點人：${
          l.state.inspectorConfirmed ? '已確認' : '待確認'
        }`,
      })),
      timeline: [
        {
          key: '1',
          label: '保管人清點確認',
          name: invDetail.custodianName,
          state: custodianDone ? 'approved' : 'current',
          actedAt: null,
          comment: `已確認 ${custodianConfirmed}/${totalLines} 筆`,
        },
        {
          key: '2',
          label: '清點人複核封存',
          name: invDetail.inspectorName,
          state: isLocked ? 'approved' : custodianDone ? 'current' : 'waiting',
          actedAt: invDetail.lockedAt
            ? typeof invDetail.lockedAt === 'string'
              ? invDetail.lockedAt
              : invDetail.lockedAt.toISOString()
            : null,
          comment: `已確認 ${inspectorConfirmed}/${totalLines} 筆`,
        },
      ],
    };
  }

  // Fallback 2: Check Legacy Dedicated Form Tables (FORM_TABLE)
  const { FORM_LABELS, FORM_ROUTE_PREFIX, FORM_TABLE, FORM_TYPES } = await import('@/lib/procurement/form-registry');
  const { canReadForm } = await import('@/lib/authz/forms');
  const { getFormApprovalSnapshot } = await import('./approval-snapshot');
  const { getDb } = await import('@/lib/db');
  const { sql } = await import('drizzle-orm');
  const db = getDb();

  let matchedType: Exclude<typeof FORM_TYPES[number], 'custom'> | null = null;
  let legacyRow: {
    row: Record<string, unknown>;
    applicant_name: string | null;
    department_name: string | null;
    case_number: string | null;
  } | null = null;

  for (const ft of FORM_TYPES) {
    if (ft === 'custom') continue;
    const [found] = await db.execute<{
      row: Record<string, unknown>;
      applicant_name: string | null;
      department_name: string | null;
      case_number: string | null;
    }>(sql`
      select to_jsonb(f) as row,
             e.name as applicant_name,
             d.name as department_name,
             pc.case_number
        from ${sql.identifier(FORM_TABLE[ft])} f
        left join employees e on e.id = f.applicant_employee_id
        left join departments d on d.id = e.department_id
        left join procurement_cases pc on pc.id = f.procurement_case_id
       where f.id = ${submissionId}
       limit 1`);
    if (found) {
      matchedType = ft;
      legacyRow = found;
      break;
    }
  }

  if (!matchedType || !legacyRow) {
    return { ok: false, error: '找不到單據或無權限閱讀。' };
  }
  if (!(await canReadForm(employee, matchedType, submissionId))) {
    return { ok: false, error: '找不到單據或無權限閱讀。' };
  }

  const [snap, timeline] = await Promise.all([
    getFormApprovalSnapshot(matchedType, submissionId),
    getApprovalTimeline(matchedType, submissionId, employee),
  ]);
  const r = legacyRow.row;
  const amount =
    r.total_amount != null && !Number.isNaN(Number(r.total_amount))
      ? `NT$ ${Number(r.total_amount).toLocaleString('en-US')}`
      : null;

  const fieldEntries: Array<{ label: string; value: string }> = [];
  const labelMap: Array<[string, string]> = [
    ['purpose', '事由／目的'],
    ['subject', '主旨'],
    ['description', '說明'],
    ['document_description', '文件說明'],
    ['counterparty_name', '對方單位／對象'],
    ['customer_name', '客戶名稱'],
    ['supplier_name', '供應商'],
    ['destination', '地點'],
    ['request_date', '申請日期'],
    ['application_date', '申請日期'],
    ['expected_payment_date', '預計付款日'],
    ['remark', '備註'],
    ['return_reason', '退回原因'],
  ];
  for (const [col, lbl] of labelMap) {
    const val = r[col];
    if (typeof val === 'string' && val.trim()) {
      fieldEntries.push({ label: lbl, value: val.trim() });
    }
  }

  return {
    ok: true,
    id: submissionId,
    formKey: matchedType,
    formName: FORM_LABELS[matchedType] ?? '單據',
    formNumber: legacyRow.case_number ?? String(r.case_number ?? r.form_number ?? submissionId.slice(0, 8)),
    status: String(r.status ?? snap?.status ?? 'pending_approval'),
    version: typeof r.version === 'number' ? r.version : (snap?.version ?? 1),
    applicantName: legacyRow.applicant_name ?? '—',
    departmentName: legacyRow.department_name ?? '—',
    submittedAt: typeof r.created_at === 'string' ? r.created_at : null,
    isCurrentApprover: Boolean(snap?.pendingApproverIds.includes(employee.id)),
    canResubmit: false,
    href: `${FORM_ROUTE_PREFIX[matchedType]}/${submissionId}`,
    header: [
      { label: '申請人', value: legacyRow.applicant_name ?? '—' },
      { label: '申請部門', value: legacyRow.department_name ?? '—' },
      ...(amount ? [{ label: '金額', value: amount }] : []),
    ],
    fields: fieldEntries,
    timeline: (timeline?.nodes ?? []).map((n) => ({
      key: n.key,
      label: n.label,
      name: n.approverName,
      state: n.state,
      actedAt: n.actedAt,
      comment: n.comment,
    })),
  };
}

/** Universal approve action from AI Chat card or right-side SubmissionPanel (custom, legacy, or inventory handover). */
export async function approveSubmissionFromChatAction(
  submissionId: string,
  expectedVersion?: number
): Promise<{ ok: true; message?: string } | { ok: false; error: string }> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  if (!/^[0-9a-f-]{36}$/i.test(submissionId)) return { ok: false, error: '單據編號無效。' };

  // 1. Check custom form
  const { getSubmissionDetail } = await import('@/lib/custom-forms/queries');
  const customDetail = await getSubmissionDetail(submissionId);
  if (customDetail) {
    if (!customDetail.isCurrentApprover) {
      return { ok: false, error: '您目前不是這張單的簽核人。' };
    }
    const { approveCustomFormStep } = await import('@/lib/custom-forms/actions');
    const res = await approveCustomFormStep(submissionId, expectedVersion ?? customDetail.version);
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, message: `已核准 ${customDetail.formNumber}（${customDetail.name}）。` };
  }

  // 2. Check Asset Inventory Handover Form (【財產清點單】)
  const {
    getInventoryHandoverFormDetail,
    updateAndConfirmHandoverLines,
    completeInventoryHandoverForm,
  } = await import('@/lib/assets/inventory-forms');
  const invDetail = await getInventoryHandoverFormDetail({ id: employee.id, role: employee.role }, submissionId);
  if (invDetail) {
    if (invDetail.status === 'locked') {
      return { ok: false, error: '此財產清點單已結案封存。' };
    }
    const { checkFeatureFlagEnabled } = await import('@/lib/feature-flags/assert-path');
    const assetGate = await checkFeatureFlagEnabled('asset_management_module');
    if (!assetGate.ok) return { ok: false, error: assetGate.error };
    const actor = { id: employee.id, role: employee.role };
    const lineIds = invDetail.lines.map((l) => l.id);
    const party: 'custodian' | 'inspector' =
      invDetail.custodianEmployeeId === employee.id && !invDetail.canActAsInspector
        ? 'custodian'
        : invDetail.canActAsCustodian && invDetail.custodianConfirmedLines < invDetail.totalLines
          ? 'custodian'
          : 'inspector';
    const confirmRes = await updateAndConfirmHandoverLines(actor, {
      batchId: invDetail.id,
      lineIds,
      party,
      confirm: true,
    });
    if (!confirmRes.ok) return { ok: false, error: confirmRes.error };
    if (invDetail.canActAsInspector && invDetail.custodianConfirmedLines >= invDetail.totalLines) {
      await completeInventoryHandoverForm(actor, invDetail.id).catch(() => null);
    }
    return { ok: true, message: `已確認財產清點單 ${invDetail.formNumber}。` };
  }

  // 3. Check Legacy Forms (FORM_TABLE)
  const panel = await getSubmissionPanelAction(submissionId);
  if (!panel.ok) return { ok: false, error: panel.error };
  if (!panel.isCurrentApprover) return { ok: false, error: '您目前不是這張單的簽核人。' };
  const ver = expectedVersion ?? panel.version;
  const ft = panel.formKey;

  let res: { ok: true } | { ok: false; error: string };
  switch (ft) {
    case 'purchase_request': {
      const { approvePurchaseRequestStep } = await import('@/lib/purchase-requests/actions');
      res = await approvePurchaseRequestStep(submissionId, ver);
      break;
    }
    case 'purchase_order': {
      const { approvePurchaseOrderStep } = await import('@/lib/purchase-orders/actions');
      res = await approvePurchaseOrderStep(submissionId, ver);
      break;
    }
    case 'acceptance': {
      const { approveAcceptanceStep } = await import('@/lib/acceptances/actions');
      res = await approveAcceptanceStep(submissionId, ver);
      break;
    }
    case 'expense_request': {
      const { approveExpenseRequestStep } = await import('@/lib/expense-requests/actions');
      res = await approveExpenseRequestStep(submissionId, ver);
      break;
    }
    case 'travel_expense': {
      const { approveTravelExpenseStep } = await import('@/lib/travel-expenses/actions');
      res = await approveTravelExpenseStep(submissionId, ver);
      break;
    }
    case 'department_expense':
    case 'project_expense':
    case 'revenue_expense':
    case 'minor_expense': {
      const { approveExpenseClaimStep } = await import('@/lib/expense-claims/actions');
      const edition = ft.replace('_expense', '') as 'department' | 'project' | 'revenue' | 'minor';
      res = await approveExpenseClaimStep(edition, submissionId, ver);
      break;
    }
    case 'contract_seal_request': {
      const { approveContractSealStep } = await import('@/lib/contract-seals/actions');
      res = await approveContractSealStep(submissionId, ver);
      break;
    }
    case 'general_seal_request': {
      const { approveGeneralSealStep } = await import('@/lib/general-seals/actions');
      res = await approveGeneralSealStep(submissionId, ver);
      break;
    }
    case 'invoice_seal_request': {
      const { approveInvoiceSealStep } = await import('@/lib/invoice-seals/actions');
      res = await approveInvoiceSealStep(submissionId, ver);
      break;
    }
    case 'asset_transfer': {
      const { approveAssetTransferStep } = await import('@/lib/asset-transfers/actions');
      res = await approveAssetTransferStep(submissionId, ver);
      break;
    }
    default:
      return { ok: false, error: '不支援此單據類型的快速簽核。' };
  }
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, message: `已核准 ${panel.formNumber}（${panel.formName}）。` };
}

/** Universal return action from AI Chat card or right-side SubmissionPanel (custom or legacy). */
export async function returnSubmissionFromChatAction(
  submissionId: string,
  reason: string,
  expectedVersion?: number
): Promise<{ ok: true; message?: string } | { ok: false; error: string }> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  if (!/^[0-9a-f-]{36}$/i.test(submissionId)) return { ok: false, error: '單據編號無效。' };
  // ISS-083 (複查加固): AI 對話卡片與右側審單面板退回一律強制要求填寫 1–1000 字退回原因，禁止靜默代入「（未填寫退回原因）」
  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  if (!trimmedReason) {
    return { ok: false, error: '請填寫退回原因' };
  }
  if (trimmedReason.length > 1000) {
    return { ok: false, error: '退回原因不可超過 1000 字元' };
  }

  // 1. Check custom form
  const { getSubmissionDetail } = await import('@/lib/custom-forms/queries');
  const customDetail = await getSubmissionDetail(submissionId);
  if (customDetail) {
    if (!customDetail.isCurrentApprover) {
      return { ok: false, error: '您目前不是這張單的簽核人。' };
    }
    const { returnCustomFormStep } = await import('@/lib/custom-forms/actions');
    const res = await returnCustomFormStep(submissionId, trimmedReason, expectedVersion ?? customDetail.version);
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, message: `已退回 ${customDetail.formNumber}（${customDetail.name}）。` };
  }

  // 2. Check Legacy Forms (FORM_TABLE)
  const panel = await getSubmissionPanelAction(submissionId);
  if (!panel.ok) return { ok: false, error: panel.error };
  if (!panel.isCurrentApprover) return { ok: false, error: '您目前不是這張單的簽核人。' };
  const ver = expectedVersion ?? panel.version;
  const ft = panel.formKey;

  let res: { ok: true } | { ok: false; error: string };
  switch (ft) {
    case 'purchase_request': {
      const { returnPurchaseRequestStep } = await import('@/lib/purchase-requests/actions');
      res = await returnPurchaseRequestStep(submissionId, trimmedReason, ver);
      break;
    }
    case 'purchase_order': {
      const { returnPurchaseOrderStep } = await import('@/lib/purchase-orders/actions');
      res = await returnPurchaseOrderStep(submissionId, trimmedReason, ver);
      break;
    }
    case 'acceptance': {
      const { returnAcceptanceStep } = await import('@/lib/acceptances/actions');
      res = await returnAcceptanceStep(submissionId, trimmedReason, ver);
      break;
    }
    case 'expense_request': {
      const { returnExpenseRequestStep } = await import('@/lib/expense-requests/actions');
      res = await returnExpenseRequestStep(submissionId, trimmedReason, ver);
      break;
    }
    case 'travel_expense': {
      const { returnTravelExpenseStep } = await import('@/lib/travel-expenses/actions');
      res = await returnTravelExpenseStep(submissionId, trimmedReason, ver);
      break;
    }
    case 'department_expense':
    case 'project_expense':
    case 'revenue_expense':
    case 'minor_expense': {
      const { returnExpenseClaimStep } = await import('@/lib/expense-claims/actions');
      const edition = ft.replace('_expense', '') as 'department' | 'project' | 'revenue' | 'minor';
      res = await returnExpenseClaimStep(edition, submissionId, trimmedReason, ver);
      break;
    }
    case 'contract_seal_request': {
      const { returnContractSealStep } = await import('@/lib/contract-seals/actions');
      res = await returnContractSealStep(submissionId, trimmedReason, ver);
      break;
    }
    case 'general_seal_request': {
      const { returnGeneralSealStep } = await import('@/lib/general-seals/actions');
      res = await returnGeneralSealStep(submissionId, trimmedReason, ver);
      break;
    }
    case 'invoice_seal_request': {
      const { returnInvoiceSealStep } = await import('@/lib/invoice-seals/actions');
      res = await returnInvoiceSealStep(submissionId, trimmedReason, ver);
      break;
    }
    case 'asset_transfer': {
      const { returnAssetTransferStep } = await import('@/lib/asset-transfers/actions');
      res = await returnAssetTransferStep(submissionId, trimmedReason, ver);
      break;
    }
    default:
      return { ok: false, error: '此單據類型不支援退回操作。' };
  }
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, message: `已退回 ${panel.formNumber}（${panel.formName}）。` };
}

/** Lightweight approval progress for outline cards (including older stored blocks). */
export async function getSubmissionProgressAction(
  formType: string,
  formId: string
): Promise<
  | {
      ok: true;
      status: string;
      progress: {
        done: number;
        total: number;
        remaining: number;
        percent: number;
        currentLabel?: string;
        waitingNames?: string[];
        steps?: Array<{
          key: string;
          label: string;
          name: string | null;
          state: 'done' | 'current' | 'waiting' | 'returned';
        }>;
      };
    }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  if (!/^[0-9a-f-]{36}$/i.test(formId)) return { ok: false, error: '單據編號無效。' };

  if (formType === 'inventory_handover') {
    const { getInventoryHandoverFormDetail } = await import('@/lib/assets/inventory-forms');
    const inv = await getInventoryHandoverFormDetail({ id: employee.id, role: employee.role }, formId);
    if (!inv) return { ok: false, error: '找不到清點進度。' };
    const totalLines = inv.lines.length;
    const custDone = totalLines > 0 && inv.lines.every((l) => l.state.custodianConfirmed);
    const isLocked = inv.status === 'locked';
    const done = isLocked ? 2 : custDone ? 1 : 0;
    return {
      ok: true,
      status: isLocked ? 'approved' : 'pending_approval',
      progress: {
        done,
        total: 2,
        remaining: 2 - done,
        percent: Math.round((done / 2) * 100),
        currentLabel: isLocked ? undefined : custDone ? '清點人複核封存' : '保管人清點確認',
        waitingNames: isLocked ? undefined : [custDone ? inv.inspectorName : inv.custodianName],
        steps: [
          {
            key: '1',
            label: '保管人清點確認',
            name: inv.custodianName,
            state: custDone ? 'done' : 'current',
          },
          {
            key: '2',
            label: '清點人複核封存',
            name: inv.inspectorName,
            state: isLocked ? 'done' : custDone ? 'current' : 'waiting',
          },
        ],
      },
    };
  }

  const { getFormApprovalSnapshot } = await import('./approval-snapshot');
  const { FORM_TABLE } = await import('@/lib/procurement/form-registry');
  const resolvedType =
    formType === 'custom' || !(formType in FORM_TABLE)
      ? ('custom' as const)
      : (formType as keyof typeof FORM_TABLE);
  const snap = await getFormApprovalSnapshot(resolvedType, formId);
  if (!snap) return { ok: false, error: '找不到簽核進度。' };
  return {
    ok: true,
    status: snap.status,
    progress: {
      ...snap.progress,
      currentLabel: snap.currentNodeLabel ?? undefined,
      waitingNames: snap.pendingApproverNames.length ? snap.pendingApproverNames : undefined,
      steps: snap.progress.steps,
    },
  };
}

export async function getDraftPanelAction(draftId: string): Promise<
  | {
      ok: true;
      draft: ApplicationDraft;
      formKey: string;
      name: string;
      description: string | null;
      schema: FormSchema;
      options: PickerOptions;
      currentEmployeeId: string;
      versionMismatch: boolean;
      today: string;
      /** 補件: the returned form behind this draft. */
      resubmit: { formNumber: string; href: string; reason: string | null } | null;
      /** Chat→draft staged copies (shown in draft panel; submitted with the form). */
      files: Array<{
        id: string;
        fileName: string;
        mimeType: string;
        fileSizeBytes: number;
        sourceStagedId: string | null;
        attachedAt: string;
        activeEditId: string | null;
        checkState: 'none' | 'running' | 'done';
        checkSummary: string | null;
        /** Set on approved-document PDFs: a fixed copy, opened through this link. */
        href?: string;
      }>;
    }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const ctx = await loadDraftFormContext(draftId, employee.id);
  if (!ctx) return { ok: false, error: '找不到草稿或無權限。' };
  const formGate = await checkFeatureEnabledForFormKey(ctx.formKey);
  if (!formGate.ok) return { ok: false, error: formGate.error };
  const { listDraftFiles } = await import('./attach-staged');
  const files = await listDraftFiles(draftId, employee.id);
  const { listDraftSnapshots } = await import('./attach-approved');
  const snapshots = await listDraftSnapshots(draftId, employee.id);
  const resubmitOf = ctx.draft.resubmitOfSubmissionId;
  const kept = resubmitOf ? await listAttachmentsForDraftPanel(resubmitOf) : [];
  const facts = resubmitOf ? await loadFormFacts([{ formType: 'custom', formId: resubmitOf }]) : null;
  return {
    ok: true,
    resubmit: resubmitOf
      ? {
          formNumber: facts?.get(`custom:${resubmitOf}`)?.formNumber ?? '',
          href: `/f/${ctx.formKey}/${resubmitOf}`,
          reason: await loadReturnReason({ formType: 'custom', formId: resubmitOf }),
        }
      : null,
    draft: ctx.draft,
    formKey: ctx.formKey,
    name: ctx.name,
    description: ctx.description,
    schema: ctx.schema,
    options: ctx.options,
    currentEmployeeId: ctx.currentEmployeeId,
    versionMismatch: ctx.versionMismatch,
    today: ctx.today,
    files: [
      ...kept,
      ...snapshots.map((s) => ({
        id: s.snapshotId,
        fileName: s.fileName,
        mimeType: 'application/pdf',
        fileSizeBytes: s.fileSizeBytes,
        sourceStagedId: null,
        attachedAt: s.attachedAt.toISOString(),
        activeEditId: null,
        checkState: 'done' as const,
        checkSummary: `核准單 ${s.sourceFormNumber} 的固定版本`,
        href: `/api/ai-chat/approved-snapshots/${s.snapshotId}`,
      })),
      ...files.map((f) => ({
      id: f.id,
      fileName: f.fileName,
      mimeType: f.mimeType,
      fileSizeBytes: f.fileSizeBytes,
      sourceStagedId: f.sourceStagedId,
      attachedAt: f.attachedAt.toISOString(),
      activeEditId: f.activeEditId ?? null,
      checkState: f.checkState ?? 'none',
      checkSummary: f.checkSummary ?? null,
      })),
    ],
  };
}

export async function saveDraftAction(input: {
  draftId: string;
  expectedVersion: number;
  data: Record<string, unknown>;
  /** Draft data the panel loaded at expectedVersion; enables field-level merge. */
  baseData?: Record<string, unknown> | null;
}): Promise<PanelSaveResult> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, code: 'not_found', error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, code: 'not_found', error: publicError('unauthenticated') };
  const existing = await getDraftForOwner(input.draftId, employee.id);
  if (existing) {
    const formGate = await checkFeatureEnabledForFormKey(existing.formDefinitionKey);
    if (!formGate.ok) return { ok: false, code: 'not_found', error: formGate.error };
  }
  try {
    return await saveDraftFromPanel({ ...input, ownerEmployeeId: employee.id });
  } catch (err) {
    console.error('[ai-chat] save draft failed', err instanceof Error ? err.message : err);
    return { ok: false, code: 'version_conflict', error: '儲存失敗，請再試一次；您的輸入仍保留在畫面上。' };
  }
}

export async function submitDraftAction(input: {
  draftId: string;
  expectedVersion: number;
  /** Optional multipart-compatible file list from the draft panel. */
  files?: File[];
}): Promise<
  | {
      ok: true;
      submissionId: string;
      formNumber: string;
      formKey: string;
      href: string;
      replayed?: boolean;
      copyFailures?: number;
      warning?: string;
    }
  | { ok: false; error: string; code?: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error, code: 'forbidden' };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const existing = await getDraftForOwner(input.draftId, employee.id);
  if (existing) {
    const formGate = await checkFeatureEnabledForFormKey(existing.formDefinitionKey);
    if (!formGate.ok) return { ok: false, error: formGate.error, code: 'forbidden' };
  }

  const files = (input.files ?? []).filter((f) => f instanceof File && f.size > 0).slice(0, 20);

  const result = await submitApplicationDraft({
    draftId: input.draftId,
    ownerEmployeeId: employee.id,
    expectedVersion: input.expectedVersion,
    files,
  });
  if (!result.ok) return result;

  const warning =
    result.copyFailures && result.copyFailures > 0
      ? `單據已送出：${result.formNumber}，但有 ${result.copyFailures} 個附件沒有複製成功。可在草稿庫重試附件複製，或到單據頁補傳。`
      : undefined;

  const draft = await getDraftForOwner(input.draftId, employee.id);
  if (draft) {
    const { getFormApprovalSnapshot } = await import('./approval-snapshot');
    const { cardsFromMySubmissions } = await import('./submission-cards');
    const snap = await getFormApprovalSnapshot('custom', result.submissionId);
    const blocks = cardsFromMySubmissions([
      {
        formType: 'custom',
        formId: result.submissionId,
        formKey: result.formKey,
        formName: draft.title || result.formKey,
        formNumber: result.formNumber,
        status: snap?.status ?? 'pending_approval',
        summary: draft.title || result.formNumber,
        approvedAt: null,
        version: snap?.version ?? 1,
        href: `/f/${result.formKey}/${result.submissionId}`,
        totalAmount: null,
        currentNodeLabel: snap?.currentNodeLabel ?? null,
        pendingApproverNames: snap?.pendingApproverNames ?? [],
        snapshot: snap,
        canApprove: Boolean(snap?.pendingApproverIds.includes(employee.id)),
      },
    ]);
    await appendMessage({
      conversationId: draft.conversationId,
      ownerEmployeeId: employee.id,
      role: 'model',
      contentText: warning ?? `單據已送出：${result.formNumber}`,
      blocks,
    });
  }

  return {
    ok: true,
    submissionId: result.submissionId,
    formNumber: result.formNumber,
    formKey: result.formKey,
    href: `/f/${result.formKey}/${result.submissionId}`,
    replayed: result.replayed,
    copyFailures: result.copyFailures,
    warning,
  };
}

export async function repairDraftAttachmentCopyAction(input: { draftId: string }) {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false as const, error: '請先登入' };
  const { repairDraftAttachmentCopy } = await import('@/lib/ai-chat/drafts');
  return repairDraftAttachmentCopy({
    draftId: input.draftId,
    ownerEmployeeId: employee.id,
    ownerRole: employee.role,
  });
}

export async function duplicateDraftAction(input: { draftId: string }) {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false as const, error: '請先登入' };
  const { duplicateApplicationDraft } = await import('@/lib/ai-chat/drafts');
  const row = await duplicateApplicationDraft({ draftId: input.draftId, ownerEmployeeId: employee.id });
  if (!row) return { ok: false as const, error: '無法複製草稿' };
  return { ok: true as const, draft: row };
}

export async function previewNudgeAction(input: {
  formType: string;
  formId: string;
}): Promise<{ ok: true; preview: NonNullable<Awaited<ReturnType<typeof previewNudge>>> } | { ok: false; error: string }> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const preview = await previewNudge(input.formType, input.formId);
  if (!preview) return { ok: false, error: '找不到單據或無權限。' };
  return { ok: true, preview };
}

export async function confirmNudgeAction(input: {
  formType: string;
  formId: string;
  conversationId: string;
}): Promise<
  | { ok: true; status: string; recipientNames: string[]; businessDate: string; message: string }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };

  const result = await executeNudge({ formType: input.formType, formId: input.formId });
  if (!result.ok) return { ok: false, error: result.error };

  const message =
    result.status === 'already_today'
      ? `此單今日（${result.businessDate}）已催簽過。`
      : `已建立站內催簽通知（收件：${result.recipientNames.join('、') || '—'}）。`;

  await appendMessage({
    conversationId: input.conversationId,
    ownerEmployeeId: employee.id,
    role: 'model',
    contentText: message,
  });

  return {
    ok: true,
    status: result.status,
    recipientNames: result.recipientNames,
    businessDate: result.businessDate,
    message,
  };
}

export async function listConversationsAction(input?: {
  query?: string;
  cursorUpdatedAt?: string | null;
  cursorId?: string | null;
}): Promise<
  | {
      ok: true;
      items: Array<{ id: string; title: string; updatedAt: string }>;
      nextCursor: { updatedAt: string; id: string } | null;
    }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const page = await listConversations({
    ownerEmployeeId: employee.id,
    query: input?.query,
    cursorUpdatedAt: input?.cursorUpdatedAt,
    cursorId: input?.cursorId,
    limit: 20,
  });
  return {
    ok: true,
    items: page.items.map((c) => ({
      id: c.id,
      title: c.title,
      updatedAt: c.updatedAt.toISOString(),
    })),
    nextCursor: page.nextCursor,
  };
}

export async function createConversationAction(): Promise<
  | { ok: true; conversationId: string; title: string }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const conversation = await getOrReuseBlankConversation(employee.id, { ensureWelcome: true });
  return { ok: true, conversationId: conversation.id, title: conversation.title };
}

export async function renameConversationAction(input: {
  conversationId: string;
  title: string;
}): Promise<{ ok: true; title: string } | { ok: false; error: string }> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const row = await renameConversation(employee.id, input.conversationId, input.title);
  if (!row) return { ok: false, error: '無法重新命名。' };
  return { ok: true, title: row.title };
}

export async function archiveConversationAction(input: {
  conversationId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const ok = await archiveConversation(employee.id, input.conversationId);
  if (!ok) return { ok: false, error: publicError('conversation_not_found') };
  return { ok: true };
}

export async function loadOlderMessagesAction(input: {
  conversationId: string;
  beforeCreatedAt: string;
  beforeId: string;
}): Promise<
  | {
      ok: true;
      messages: Array<{
        id: string;
        role: 'user' | 'model' | 'system';
        text: string;
        toolsUsed: string[];
        blocks: AiMessageBlock[];
        createdAt: string;
      }>;
      hasOlder: boolean;
    }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const before = new Date(input.beforeCreatedAt);
  if (Number.isNaN(before.getTime())) return { ok: false, error: '無效的分頁游標。' };
  const page = await listMessages(input.conversationId, employee.id, 40, {
    beforeCreatedAt: before,
    beforeId: input.beforeId,
  });
  return {
    ok: true,
    messages: page.messages.map((m) => ({
      id: m.id,
      role: m.role,
      text: m.contentText,
      toolsUsed: m.toolsUsed,
      blocks: sanitizeBlocks(m.blocks, input.conversationId),
      createdAt: m.createdAt.toISOString(),
    })),
    hasOlder: page.hasOlder,
  };
}

export async function listDraftLibraryAction(input?: {
  query?: string;
  status?: 'draft' | 'submitted' | 'abandoned' | 'all';
  offset?: number;
}): Promise<
  | {
      ok: true;
      items: Array<{
        id: string;
        title: string;
        formKey: string;
        status: string;
        version: number;
        updatedAt: string;
        conversationId: string;
        /** Header fields (dates, place, purpose…) to tell drafts apart. */
        summary: string;
        /** ISS-037 複查：區分 AI／一般表單草稿 */
        source: 'ai' | 'form';
        openHref: string;
      }>;
      total: number;
      onlySimilar?: boolean;
    }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const page = await listDraftLibrary({
    ownerEmployeeId: employee.id,
    query: input?.query,
    status: input?.status ?? 'draft',
    offset: input?.offset ?? 0,
    limit: 20,
  });
  const aiOnly = page.items.filter((d) => d.source !== 'form');
  const summaries = await summarizeDrafts(aiOnly);
  return {
    ok: true,
    total: page.total,
    onlySimilar: page.onlySimilar,
    items: page.items.map((d) => ({
      summary: summaries.get(d.id) ?? (d.source === 'form' ? '一般表單暫存草稿' : ''),
      id: d.id,
      title: d.title,
      formKey: d.formDefinitionKey,
      status: d.status,
      version: d.version,
      updatedAt: d.updatedAt.toISOString(),
      conversationId: d.conversationId,
      source: d.source === 'form' ? ('form' as const) : ('ai' as const),
      openHref:
        d.source === 'form' && d.formOpenHref
          ? d.formOpenHref
          : `/applications/drafts/${d.id}`,
    })),
  };
}

export async function abandonDraftAction(input: {
  draftId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const row = await abandonDraft(input.draftId, employee.id);
  if (!row) return { ok: false, error: '無法放棄草稿（不存在、無權限或已非草稿狀態）。' };
  return { ok: true };
}

/** Remove one or all draft file links (draft-owned copies only). */
export async function removeDraftFileAction(input: {
  conversationId: string;
  draftId: string;
  expectedVersion: number;
  fileId?: string;
  removeAll?: boolean;
}): Promise<
  | { ok: true; draft: ApplicationDraft; removedCount: number }
  | { ok: false; error: string; message: string; draft?: ApplicationDraft }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: 'forbidden', message: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: 'unauthenticated', message: '請先登入' };
  const { removeDraftFiles } = await import('@/lib/ai-chat/attach-staged');
  const { bindDraftToConversation } = await import('@/lib/ai-chat/drafts');
  const bound = await bindDraftToConversation({
    conversationId: input.conversationId,
    draftId: input.draftId,
    ownerEmployeeId: employee.id,
  });
  if (!bound.ok) return { ok: false, error: 'draft_forbidden', message: '無法操作此草稿' };

  let expectedVersion = input.expectedVersion;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await removeDraftFiles({
      actor: { id: employee.id, role: employee.role },
      conversationId: input.conversationId,
      draftId: input.draftId,
      expectedVersion,
      fileIds: input.fileId ? [input.fileId] : [],
      removeAll: !!input.removeAll,
    });
    if (res.ok) return { ok: true, draft: res.draft, removedCount: res.removedCount };
    if ('conflict' in res && res.conflict) {
      expectedVersion = res.conflict.draft.version;
      if (attempt === 0) continue;
      return {
        ok: false,
        error: 'version_conflict',
        message: '草稿版本衝突，請重新整理後再移除。',
        draft: res.conflict.draft,
      };
    }
    if ('error' in res) return { ok: false, error: res.error, message: res.message };
  }
  return { ok: false, error: 'remove_failed', message: '移除失敗' };
}

let docHeadingsPrewarmed = false;

export async function pollLauncherEventsAction(input: {
  scope: 'fresh' | 'delivered';
  after?: string | null;
}): Promise<
  | { ok: true; events: LauncherEvent[]; hasMore: boolean; nextAfter: string | null }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  if (!docHeadingsPrewarmed) {
    docHeadingsPrewarmed = true;
    void import('@/lib/projects/drive-doc-writer')
      .then(async ({ ensureGoogleDocSectionHeadings }) => {
        await ensureGoogleDocSectionHeadings({
          driveFileId: '1-b6tU7mBHC0VVAf9ROWz4n-JCYp-ynF87lVecnmQv4U',
          userEmail: employee.email,
        });
        await ensureGoogleDocSectionHeadings({
          driveFileId: '1dQVfqQeBzvu0ezosoMUM09j1jDIYp15fVsRAiO8N3gY',
          userEmail: employee.email,
        });
      })
      .catch(() => null);
  }
  const { allowed } = await hitRateLimit(`ai-chat:launcher:${employee.id}`, {
    limit: 120,
    windowSeconds: 600,
  });
  if (!allowed) return { ok: false, error: publicError('rate_limited') };
  const scope = input?.scope === 'delivered' ? 'delivered' : 'fresh';
  const page = await pollLauncherEvents({ actor: employee, scope, after: input?.after });
  return { ok: true, ...page };
}

/** 補件 from a reminder or right-side panel: opens (or reopens) a draft of the returned form. */
export async function startResubmissionAction(input: {
  submissionId: string;
  conversationId?: string;
}): Promise<
  | { ok: true; conversationId: string; draftId: string; title: string; formKey: string; version: number }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const result = await startResubmission({
    ownerEmployeeId: employee.id,
    submissionId: input.submissionId,
    conversationId: input.conversationId,
  });
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    conversationId: result.conversationId,
    draftId: result.draft.id,
    title: result.draft.title,
    formKey: result.draft.formDefinitionKey,
    version: result.draft.version,
  };
}

export async function ackLauncherEventsAction(input: {
  eventKeys: string[];
  state: 'viewed' | 'dismissed' | 'muted';
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  await ackLauncherEvents({
    employeeId: employee.id,
    eventKeys: input.eventKeys,
    state: input.state,
  });
  return { ok: true };
}

export async function listMentionEmployeesAction(): Promise<
  | {
      ok: true;
      employees: Array<{
        id: string;
        employeeCode: string;
        name: string;
        departmentId: string;
        departmentName: string;
        title: string | null;
      }>;
    }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const { listActiveEmployeesForMention } = await import('./mentions');
  const rows = await listActiveEmployeesForMention();
  return { ok: true, employees: rows };
}

export async function refreshWelcomeAction(input: {
  conversationId: string;
}): Promise<
  | { ok: true; text: string; blocks: AiMessageBlock[]; fetchedAt: string }
  | { ok: false; error: string }
> {
  const gate = await checkAiAssistantFeatureEnabled();
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false, error: publicError('unauthenticated') };
  const owned = await getOwnedConversation(employee.id, input.conversationId);
  if (!owned) return { ok: false, error: publicError('conversation_not_found') };
  const summary = await buildWelcomeSummary(input.conversationId);
  // Append a fresh system note (distinct client id) so history keeps prior welcome.
  await appendMessage({
    conversationId: input.conversationId,
    ownerEmployeeId: employee.id,
    role: 'system',
    contentText: summary.text,
    clientMessageId: `welcome_refresh:${input.conversationId}:${Date.now()}`,
    blocks: summary.blocks,
  });
  return {
    ok: true,
    text: summary.text,
    blocks: summary.blocks,
    fetchedAt: summary.fetchedAt,
  };
}
