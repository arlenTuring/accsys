import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getServerLocale } from '@/lib/i18n/server';
import type { AiMessageBlock } from './blocks';
import { loadAssistantInbox } from './inbox';
import { cardsFromMyInProgress, cardsFromPendingApprovals } from './submission-cards';

export const WELCOME_CLIENT_MESSAGE_ID_PREFIX = 'welcome_summary:';

export function welcomeClientMessageId(conversationId: string): string {
  return `${WELCOME_CLIENT_MESSAGE_ID_PREFIX}${conversationId}`;
}

export type WelcomeSummary = {
  text: string;
  blocks: AiMessageBlock[];
  fetchedAt: string;
  pendingCount: number;
  inProgressCount: number;
  progressTodayCount: number;
  unreadAnnouncementCount: number;
  pendingSurveyCount: number;
  loadError: string | null;
};

/**
 * Live entry dashboard inside the unified AI conversation:
 * automatically loads the user's pending approvals (`待簽核簽單`) and
 * the real-time approval progress of forms they submitted (`送出的簽單進度`).
 */
export async function buildWelcomeSummary(conversationId: string): Promise<WelcomeSummary> {
  const [inbox, employee, locale] = await Promise.all([
    loadAssistantInbox(12),
    getCurrentEmployee(),
    getServerLocale(),
  ]);
  const fetchedAt = inbox.fetchedAt;
  const pendingCount = inbox.pendingTotal;
  const inProgressCount = inbox.mineTotal;

  if (inbox.loadError) {
    const errMsg =
      locale === 'en'
        ? 'Approval & submission status temporarily unavailable. Please try again shortly.'
        : locale === 'ja'
          ? '承認待ち・申請進捗を一時的に読み込めませんでした。しばらくしてから再試行してください。'
          : '待簽核與送件進度暫時無法載入，請稍後再試。';
    return {
      text: errMsg,
      blocks: [
        {
          kind: 'action_result',
          id: `welcome_err_${conversationId}`,
          action: 'welcome_summary',
          ok: false,
          message: errMsg,
        },
      ],
      fetchedAt,
      pendingCount: 0,
      inProgressCount: 0,
      progressTodayCount: 0,
      unreadAnnouncementCount: 0,
      pendingSurveyCount: 0,
      loadError: inbox.loadError,
    };
  }

  const progressTodayCount = inbox.progressToday;
  const pendingApprovalOnly = Math.max(0, inProgressCount - inbox.returnedTotal);
  const blocks: AiMessageBlock[] = [];
  let text: string;

  if (locale === 'en') {
    const greeting = employee ? `Hello, ${employee.name}.` : 'Hello.';
    if (pendingCount === 0 && inProgressCount === 0) {
      text = `${greeting} You currently have **0** pending approvals and **0** active submitted forms. Ask anything or create a form below.`;
    } else {
      const parts: string[] = [];
      if (pendingCount > 0) parts.push(`**${pendingCount}** waiting for your approval`);
      if (inProgressCount > 0) {
        parts.push(
          inbox.returnedTotal > 0
            ? `**${pendingApprovalOnly}** submitted in progress (**${inbox.returnedTotal}** returned)`
            : `**${inProgressCount}** submitted in progress`,
        );
      }
      text = `${greeting} Current status: ${parts.join(' · ')}.`;
    }

    if (inbox.pendingApprovals.length > 0) {
      blocks.push({
        kind: 'text',
        id: `welcome_hdr_pending_${conversationId}`,
        text: `**Pending Your Approval (${pendingCount})**`,
      });
      blocks.push(...cardsFromPendingApprovals(inbox.pendingApprovals));
    }
    if (inbox.myInProgress.length > 0) {
      blocks.push({
        kind: 'text',
        id: `welcome_hdr_mine_${conversationId}`,
        text: `**Your Submitted Forms Progress (${inProgressCount})**`,
      });
      blocks.push(...cardsFromMyInProgress(inbox.myInProgress));
    }
  } else if (locale === 'ja') {
    const greeting = employee ? `${employee.name}さん、こんにちは。` : 'こんにちは。';
    if (pendingCount === 0 && inProgressCount === 0) {
      text = `${greeting}現在、承認待ちの申請書および進行中の提出済み申請書はありません。下の入力欄からいつでも申請作成や照会が可能です。`;
    } else {
      const parts: string[] = [];
      if (pendingCount > 0) parts.push(`承認待ち **${pendingCount}** 件`);
      if (inProgressCount > 0) {
        parts.push(
          inbox.returnedTotal > 0
            ? `提出済み進行中 **${pendingApprovalOnly}** 件（差戻し **${inbox.returnedTotal}** 件）`
            : `提出済み進行中 **${inProgressCount}** 件`,
        );
      }
      text = `${greeting}現在のステータス：${parts.join(' · ')}`;
    }

    if (inbox.pendingApprovals.length > 0) {
      blocks.push({
        kind: 'text',
        id: `welcome_hdr_pending_${conversationId}`,
        text: `**あなたの承認待ち（${pendingCount} 件）**`,
      });
      blocks.push(...cardsFromPendingApprovals(inbox.pendingApprovals));
    }
    if (inbox.myInProgress.length > 0) {
      blocks.push({
        kind: 'text',
        id: `welcome_hdr_mine_${conversationId}`,
        text: `**提出した申請の承認進捗（${inProgressCount} 件）**`,
      });
      blocks.push(...cardsFromMyInProgress(inbox.myInProgress));
    }
  } else {
    const greeting = employee ? `${employee.name}，您好！` : '您好！';
    if (pendingCount === 0 && inProgressCount === 0) {
      text = `${greeting}目前沒有待您簽核或簽核進行中的單據，可直接在下方輸入或語音建立申請單。`;
    } else {
      const parts: string[] = [];
      if (pendingCount > 0) parts.push(`待您簽核 **${pendingCount}** 張`);
      if (inProgressCount > 0) {
        parts.push(
          inbox.returnedTotal > 0
            ? `您送出的單據簽核中 **${pendingApprovalOnly}** 張（已退回待修改 **${inbox.returnedTotal}** 張）`
            : `您送出的單據簽核中 **${inProgressCount}** 張`,
        );
      }
      text = `${greeting}目前簽單動態：${parts.join(' ｜ ')}`;
    }

    if (inbox.pendingApprovals.length > 0) {
      blocks.push({
        kind: 'text',
        id: `welcome_hdr_pending_${conversationId}`,
        text: `**待您簽核的簽單（共 ${pendingCount} 張）**`,
      });
      blocks.push(...cardsFromPendingApprovals(inbox.pendingApprovals));
    }
    if (inbox.myInProgress.length > 0) {
      blocks.push({
        kind: 'text',
        id: `welcome_hdr_mine_${conversationId}`,
        text: `**您送出的簽單進度（共 ${inProgressCount} 張）**`,
      });
      blocks.push(...cardsFromMyInProgress(inbox.myInProgress));
    }
  }

  return {
    text,
    blocks,
    fetchedAt,
    pendingCount,
    inProgressCount,
    progressTodayCount,
    unreadAnnouncementCount: 0,
    pendingSurveyCount: 0,
    loadError: null,
  };
}
