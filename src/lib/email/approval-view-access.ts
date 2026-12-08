export type EmailApprovalViewerActor = {
  id: string;
  employeeCode: string;
  name: string;
} | null;

export type EmailApprovalDesignatedApprover = {
  id: string;
  employeeCode: string;
  name: string;
  accessEnabled: boolean;
} | null;

export type EmailApprovalViewAccessDecision =
  | { allowed: true }
  | { allowed: false; reason: 'approver_invalid' }
  | { allowed: false; reason: 'unauthenticated'; approverName: string; loginHref: string }
  | {
      allowed: false;
      reason: 'identity_mismatch';
      approverName: string;
      sessionEmployeeName: string;
      sessionEmployeeCode: string;
      loginHref: string;
    };

export function buildEmailApprovalReturnLoginHref(params: {
  token?: string;
  intent?: string;
  reason?: string;
  autoClose?: string;
}): string {
  const qs = new URLSearchParams();
  if (params.token && params.token.trim()) qs.set('token', params.token.trim());
  if (params.intent === 'approve' || params.intent === 'return') {
    qs.set('intent', params.intent);
  }
  if (params.reason && params.reason.trim()) {
    qs.set('reason', params.reason.trim().slice(0, 500));
  }
  if (params.autoClose === '1' || params.autoClose === 'true') {
    qs.set('autoClose', params.autoClose);
  }
  const query = qs.toString();
  const returnTo = query ? `/email-approval?${query}` : '/email-approval';
  return `/login?returnTo=${encodeURIComponent(returnTo)}`;
}

/**
 * ISS-085: 嚴格限制郵件內簽核頁的單據載入時機。
 * 未登入訪客或非 Token 指定之原簽核人（如收到轉寄信件者）一律在查詢單據資料庫前攔截，
 * 絕不讀取或渲染申請人、金額、事由與品項明細。
 */
export function evaluateEmailApprovalViewAccess(input: {
  sessionEmployee: EmailApprovalViewerActor;
  approver: EmailApprovalDesignatedApprover;
  loginHref: string;
}): EmailApprovalViewAccessDecision {
  const { sessionEmployee, approver, loginHref } = input;
  if (!approver || !approver.accessEnabled) {
    return { allowed: false, reason: 'approver_invalid' };
  }
  if (!sessionEmployee) {
    return {
      allowed: false,
      reason: 'unauthenticated',
      approverName: approver.name,
      loginHref,
    };
  }
  if (sessionEmployee.id !== approver.id) {
    return {
      allowed: false,
      reason: 'identity_mismatch',
      approverName: approver.name,
      sessionEmployeeName: sessionEmployee.name,
      sessionEmployeeCode: sessionEmployee.employeeCode,
      loginHref,
    };
  }
  return { allowed: true };
}
