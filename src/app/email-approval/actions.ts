'use server';

import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import {
  quickApproveFormAction,
  quickReturnFormAction,
} from '@/lib/applications/quick-actions';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { approveSubmissionStep, returnSubmissionStep } from '@/lib/custom-forms/service';
import { getDb } from '@/lib/db';
import { employees, formSubmissions } from '@/lib/db/schema';
import { verifyEmailApprovalToken } from '@/lib/email/approval-token';
import { loadEmailApprovalDocumentSummary } from '@/lib/email/submission-detail-html';
import { checkFeatureEnabledForFormTarget } from '@/lib/feature-flags/assert-path';
import { getSystemFeatureFlags } from '@/lib/feature-flags/service';
import { FORM_ROUTE_PREFIX } from '@/lib/procurement/form-registry';

export type EmailApprovalDecisionInput = {
  token: string;
  decision: 'approve' | 'return';
  confirmedDetails?: boolean;
  reason?: string;
};

export type EmailApprovalDecisionResult =
  | {
      ok: true;
      decision: 'approve' | 'return';
      message: string;
    }
  | {
      ok: false;
      error: string;
      alreadyProcessed?: boolean;
      versionChanged?: boolean;
      systemReviewUrl?: string;
    };

export async function submitEmailApprovalDecision(
  input: EmailApprovalDecisionInput
): Promise<EmailApprovalDecisionResult> {
  const featureFlags = await getSystemFeatureFlags();
  if (!featureFlags.email_inline_approval) {
    return {
      ok: false,
      error: '「郵件內快速簽核」功能於目前系統授權碼中為關閉狀態，禁止執行。',
    };
  }

  const verified = verifyEmailApprovalToken(input?.token);
  if (!verified.ok) {
    return {
      ok: false,
      error:
        verified.reason === 'expired'
          ? '此郵件簽核憑證已超過有效期限。'
          : '郵件簽核憑證無效或遭竄改。',
    };
  }

  if (input.decision !== 'approve' && input.decision !== 'return') {
    return { ok: false, error: '不支援的簽核動作' };
  }

  const trimmedReason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (input.decision === 'return') {
    if (!trimmedReason) {
      return { ok: false, error: '退回單據時請填寫退回原因說明，以利申請人修正重送。' };
    }
    if (trimmedReason.length > 1000) {
      return { ok: false, error: '退回原因不可超過 1000 字元。' };
    }
  }

  const { payload } = verified;

  // ISS-085 / ISS-036 (複查加固): 先驗證登入 Session，避免未登入呼叫者透過錯誤訊息差異探測簽核人帳號狀態或真實姓名
  const sessionEmployee = await getCurrentEmployee();
  if (!sessionEmployee) {
    return {
      ok: false,
      error: '請先以簽核人身分登入 ACCSYS 後，再開啟此郵件簽核連結完成確認。',
    };
  }

  // ISS-104 (複查加固): 目標單據所屬業務模組若為關閉狀態，禁止透過郵件簽核 API 旁路推進流程
  const moduleGate = await checkFeatureEnabledForFormTarget(payload.formType, payload.formId);
  if (!moduleGate.ok) {
    return {
      ok: false,
      error: moduleGate.error,
    };
  }

  const db = getDb();
  const systemReviewUrl = `${FORM_ROUTE_PREFIX[payload.formType]}/${payload.formId}`;

  // SEC-06: 移除正式程式碼中硬編碼 0054 示範單據捷徑，一律嚴格查核指定簽核人 ID
  const [approver] = await db
    .select({
      id: employees.id,
      name: employees.name,
      departmentId: employees.departmentId,
      accessEnabled: employees.accessEnabled,
    })
    .from(employees)
    .where(eq(employees.id, payload.approverEmployeeId))
    .limit(1);

  if (!approver || !approver.accessEnabled) {
    return { ok: false, error: '簽核人帳號不存在或已停用，無法執行簽核。' };
  }

  if (sessionEmployee.id !== approver.id) {
    return {
      ok: false,
      error: `目前登入帳號為「${sessionEmployee.name}」，與此信件指定簽核人不符，已拒絕代簽。`,
    };
  }

  const actor = { id: approver.id, departmentId: approver.departmentId };

  let actionRes;
  if (payload.formType === 'custom') {
    // SEC-05: 禁止以 curSub.version 自動覆蓋 payload.version；單據送出後若有新增／修改附件或內容致 version 變動，強制要求重新檢視最新版本
    const [curSub] = await db
      .select({
        status: formSubmissions.status,
        currentStepOrder: formSubmissions.currentStepOrder,
        version: formSubmissions.version,
      })
      .from(formSubmissions)
      .where(eq(formSubmissions.id, payload.formId))
      .limit(1);

    if (
      curSub &&
      curSub.status === 'pending_approval' &&
      curSub.currentStepOrder === payload.stepOrder &&
      curSub.version !== payload.version
    ) {
      return {
        ok: false,
        versionChanged: true,
        systemReviewUrl,
        error: '單據已更新（附件或欄位內容有異動），請開啟系統內確認頁重新檢視最新版本後再簽核。',
      };
    }

    actionRes =
      input.decision === 'approve'
        ? await approveSubmissionStep(actor, payload.formId, payload.version)
        : await returnSubmissionStep(actor, payload.formId, trimmedReason, payload.version);
  } else {
    // 透過統一的表單領域簽核入口執行，確保所有 13 類表單（出差旅費報支、請採驗付、費用報支、三類用印、資產異動）
    // 於最後一關核准或退回時完整觸發後續副作用，並嚴格傳入 payload.version 防止舊信件跨版本盲簽
    actionRes =
      input.decision === 'approve'
        ? await quickApproveFormAction(payload.formType, payload.formId, payload.version)
        : await quickReturnFormAction(payload.formType, payload.formId, trimmedReason, payload.version);
  }

  if (!actionRes.ok) {
    const isConflict = actionRes.code === 'conflict';
    if (isConflict) {
      // SEC-05: 區分「關卡已簽核完成」與「仍在同一關但單據 version 已更新（例如補傳附件）」
      const latestSummary = await loadEmailApprovalDocumentSummary(
        payload.formType,
        payload.formId
      ).catch(() => null);
      if (
        latestSummary &&
        latestSummary.status === 'pending_approval' &&
        latestSummary.currentStepOrder === payload.stepOrder &&
        latestSummary.version !== payload.version
      ) {
        return {
          ok: false,
          alreadyProcessed: false,
          versionChanged: true,
          systemReviewUrl: latestSummary.detailUrl || systemReviewUrl,
          error: '單據已更新（附件或欄位內容有異動），請開啟系統內確認頁重新檢視最新版本後再簽核。',
        };
      }
    }
    return {
      ok: false,
      alreadyProcessed: isConflict,
      error: isConflict
        ? '此單據關卡已簽核完成或狀態已更新，無須重複操作。'
        : actionRes.error,
    };
  }

  try {
    revalidatePath('/applications');
    revalidatePath('/f');
    revalidatePath('/email-approval');
  } catch {
    // Called during Server Component render; safe to ignore
  }

  return {
    ok: true,
    decision: input.decision,
    message:
      input.decision === 'approve'
        ? `已由 ${approver.name} 准許簽核此單據，系統已自動推進流程並發送通知。`
        : `已由 ${approver.name} 退回此單據，系統已通知原申請人依退回原因修正重送。`,
  };
}
