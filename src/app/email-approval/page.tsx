import Link from 'next/link';
import { eq } from 'drizzle-orm';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getDb } from '@/lib/db';
import { employees } from '@/lib/db/schema';
import { verifyEmailApprovalToken } from '@/lib/email/approval-token';
import {
  buildEmailApprovalReturnLoginHref,
  evaluateEmailApprovalViewAccess,
} from '@/lib/email/approval-view-access';
import { loadEmailApprovalDocumentSummary } from '@/lib/email/submission-detail-html';
import { checkFeatureEnabledForFormTarget } from '@/lib/feature-flags/assert-path';
import { getSystemFeatureFlags } from '@/lib/feature-flags/service';
import { EmailApprovalClient } from './email-approval-client';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<{
  token?: string;
  intent?: string;
  reason?: string;
  autoClose?: string;
}>;

export default async function EmailApprovalPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const [params, featureFlags, sessionEmployee] = await Promise.all([
    searchParams,
    getSystemFeatureFlags(),
    getCurrentEmployee(),
  ]);

  if (!featureFlags.email_inline_approval) {
    return (
      <div className="min-h-screen bg-slate-900/55 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
          <div className="bg-slate-900 px-6 py-4 text-white">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              TURING DRIVE · ACCSYS 系統授權守衛
            </div>
            <h1 className="text-base font-semibold mt-0.5">
              郵件內快速簽核功能目前未開放
            </h1>
          </div>
          <div className="p-6 space-y-4 text-sm text-slate-600">
            <p className="leading-relaxed">
              此功能未啟用，請登入系統簽核。
            </p>
          </div>
        </div>
      </div>
    );
  }
  const rawToken = typeof params.token === 'string' ? params.token : '';
  const initialIntent: 'approve' | 'return' =
    params.intent === 'return' ? 'return' : 'approve';
  const initialReason = typeof params.reason === 'string' ? params.reason.trim() : '';
  const autoClose = params.autoClose === '1' || params.autoClose === 'true';

  const verified = verifyEmailApprovalToken(rawToken);
  if (!verified.ok) {
    return (
      <div className="min-h-screen bg-slate-900/55 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
          <div className="bg-slate-900 px-6 py-4 text-white">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              TURING DRIVE · ACCSYS 郵件簽核驗證
            </div>
            <h1 className="text-base font-semibold mt-0.5">
              簽核連結無效或已過期
            </h1>
          </div>
          <div className="p-6 space-y-4 text-sm text-slate-600">
            <p className="leading-relaxed">
              {verified.reason === 'expired'
                ? '簽核連結已逾 7 天效期。'
                : '簽核憑證驗證失敗。'}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const { payload } = verified;
  const db = getDb();

  // ISS-085: 先僅查詢簽核人帳號並核對目前登入者身分；通過身分核驗前絕不呼叫 loadEmailApprovalDocumentSummary()
  const [approver] = await db
    .select({
      id: employees.id,
      employeeCode: employees.employeeCode,
      name: employees.name,
      googleEmail: employees.googleEmail,
      accessEnabled: employees.accessEnabled,
    })
    .from(employees)
    .where(eq(employees.id, payload.approverEmployeeId))
    .limit(1);

  const loginHref = buildEmailApprovalReturnLoginHref({
    token: rawToken,
    intent: params.intent,
    reason: params.reason,
    autoClose: params.autoClose,
  });

  const access = evaluateEmailApprovalViewAccess({
    sessionEmployee,
    approver: approver ?? null,
    loginHref,
  });

  if (!access.allowed) {
    if (access.reason === 'unauthenticated') {
      return (
        <div className="min-h-screen bg-slate-900/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
            <div className="bg-slate-900 px-6 py-4 text-white">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                TURING DRIVE · ACCSYS 郵件簽核身分驗證
              </div>
              <h1 className="text-base font-semibold mt-0.5">
                請先登入以檢視並處理簽核單據
              </h1>
            </div>
            <div className="p-6 space-y-4 text-sm text-slate-600">
              <p className="leading-relaxed">
                請以指定簽核人身分登入後檢視與簽核。
              </p>
              <div className="pt-1">
                <a
                  href={access.loginHref}
                  className="btn-primary w-full inline-flex items-center justify-center py-2.5 text-sm font-semibold"
                >
                  前往登入並開啟簽核單據
                </a>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (access.reason === 'identity_mismatch') {
      return (
        <div className="min-h-screen bg-slate-900/55 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
            <div className="bg-slate-900 px-6 py-4 text-white">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                TURING DRIVE · ACCSYS 郵件簽核權限保護
              </div>
              <h1 className="text-base font-semibold mt-0.5">
                登入身分與此簽核連結指定簽核人不符
              </h1>
            </div>
            <div className="p-6 space-y-4 text-sm text-slate-600">
              <p className="leading-relaxed">
                目前登入為「{access.sessionEmployeeName}（{access.sessionEmployeeCode}）」，非指定簽核人「{access.approverName}」。
              </p>
              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <a
                  href={access.loginHref}
                  className="btn-primary flex-1 inline-flex items-center justify-center py-2.5 text-xs font-semibold"
                >
                  切換簽核人帳號登入
                </a>
                <Link
                  href="/applications"
                  className="btn-secondary flex-1 inline-flex items-center justify-center py-2.5 text-xs font-semibold"
                >
                  返回我的簽核中心
                </Link>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-slate-900/55 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
          <div className="bg-slate-900 px-6 py-4 text-white">
            <h1 className="text-lg font-bold">找不到單據或簽核人資料</h1>
          </div>
          <div className="p-6 space-y-4 text-sm text-slate-600">
            <p>找不到對應的簽核單據，或簽核人帳號已停用。請直接關閉此分頁返回信箱。</p>
          </div>
        </div>
      </div>
    );
  }

  // ISS-104 (複查加固): 目標單據所屬業務模組若已關閉，同步攔截郵件簽核頁載入單據摘要
  const targetModuleGate = await checkFeatureEnabledForFormTarget(payload.formType, payload.formId);
  if (!targetModuleGate.ok) {
    return (
      <div className="min-h-screen bg-slate-900/55 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
          <div className="bg-slate-900 px-6 py-4 text-white">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              TURING DRIVE · ACCSYS 系統授權守衛
            </div>
            <h1 className="text-base font-semibold mt-0.5">
              單據所屬功能模組目前未開放
            </h1>
          </div>
          <div className="p-6 space-y-4 text-sm text-slate-600">
            <p className="leading-relaxed">{targetModuleGate.error}</p>
          </div>
        </div>
      </div>
    );
  }

  const summary = await loadEmailApprovalDocumentSummary(payload.formType, payload.formId);
  if (!approver || !summary) {
    return (
      <div className="min-h-screen bg-slate-900/55 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
          <div className="bg-slate-900 px-6 py-4 text-white">
            <h1 className="text-lg font-bold">找不到單據或簽核人資料</h1>
          </div>
          <div className="p-6 space-y-4 text-sm text-slate-600">
            <p>找不到對應的簽核單據，或簽核人帳號已停用。請直接關閉此分頁返回信箱。</p>
          </div>
        </div>
      </div>
    );
  }

  const isStillPendingAtTokenStep =
    summary.status === 'pending_approval' &&
    summary.currentStepOrder === payload.stepOrder &&
    summary.version === payload.version;
  const isVersionChangedWhilePending =
    summary.status === 'pending_approval' &&
    summary.currentStepOrder === payload.stepOrder &&
    summary.version !== payload.version;

  // ISS-042: GET 僅顯示確認頁，絕不在頁面載入時執行簽核寫入（防防毒預掃描誤簽）
  return (
    <EmailApprovalClient
      token={rawToken}
      initialIntent={initialIntent}
      initialReason={initialReason}
      autoClose={autoClose}
      serverCompletedResult={null}
      approverName={approver.name}
      approverEmail={approver.googleEmail ?? ''}
      approverEmployeeNumber={approver.employeeCode}
      summary={summary}
      isStillPendingAtTokenStep={isStillPendingAtTokenStep}
      isVersionChangedWhilePending={isVersionChangedWhilePending}
      mismatchSessionName={null}
    />
  );
}
