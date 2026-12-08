import type { MyTaskCounts } from '@/lib/approvals/pending-count';
import type { FeatureFlagMap } from '@/lib/feature-flags/definitions';

export type DashboardOtherTaskItem = {
  key: 'seal' | 'asset' | 'budget' | 'survey';
  label: string;
  count: number;
  href: string;
};

export type DashboardTaskMetrics = {
  /** 待我簽核單據數（嚴格對應首頁「待我簽核」KPI 卡片與下方「待我簽核單據」清單筆數） */
  pendingApprovalCount: number;
  /** 我的進行中申請單數（簽核中 + 退回待修改） */
  myInProgressCount: number;
  /** 被退回待我修改補件的申請單數 */
  returnedCount: number;
  /** 非表單簽核之其他專項待辦分項（用印蓋章、財產盤點、年度預算填報、內部問卷） */
  otherTaskBreakdown: DashboardOtherTaskItem[];
  /** 非表單簽核之其他專項待辦小計 */
  otherTaskCount: number;
  /** 全站綜合待辦總計（待我簽核 + 退回待修改 + 用印 + 盤點 + 預算 + 問卷，與側欄徽章對齊） */
  totalTodoCount: number;
  /** 頂部「我的待辦總計」按鈕點擊時最優先導向的有效待辦路由 */
  primaryTodoHref: string;
};

/**
 * ISS-076: 將首頁「待我簽核」KPI 卡片與全站「我的待辦總計」明確解耦，
 * 避免待簽單據為 0 筆、卻有其他類型待辦（用印／盤點／預算／問卷）時，同頁上下數字互相矛盾。
 * 二次複查加固：同步支援 `featureFlags` 模組授權開關過濾，確保與全站側欄 `AppShell` 待辦總計 100% 同源一致。
 */
export function computeDashboardTaskMetrics(input: {
  pendingQueueLength: number;
  returnedCount: number;
  myInProgressCount: number;
  taskCounts: MyTaskCounts;
  canExecuteSeals?: boolean;
  featureFlags?: Partial<FeatureFlagMap>;
}): DashboardTaskMetrics {
  const pendingApprovalCount = Math.max(0, Math.trunc(input.pendingQueueLength) || 0);
  const returnedCount = Math.max(0, Math.trunc(input.returnedCount) || 0);
  const myInProgressCount = Math.max(0, Math.trunc(input.myInProgressCount) || 0);
  const flags = input.featureFlags;

  const sealCount =
    input.canExecuteSeals === false || flags?.seal_request_module === false
      ? 0
      : Math.max(0, Math.trunc(input.taskCounts.pendingSealTasks ?? 0) || 0);
  const assetCount =
    flags?.asset_management_module === false
      ? 0
      : Math.max(0, Math.trunc(input.taskCounts.assetHandovers) || 0);
  const budgetCount =
    flags?.budget_management_platform === false
      ? 0
      : Math.max(0, Math.trunc(input.taskCounts.budgetTasks) || 0);
  const surveyCount =
    flags?.company_info_hub === false
      ? 0
      : Math.max(0, Math.trunc(input.taskCounts.pendingSurveys) || 0);

  const candidates: DashboardOtherTaskItem[] = [
    { key: 'seal', label: '待蓋章用印', count: sealCount, href: '/seal-workbench' },
    { key: 'asset', label: '待確認財產盤點', count: assetCount, href: '/assets/mine' },
    { key: 'budget', label: '待填年度預算', count: budgetCount, href: '/my-tasks/budget' },
    { key: 'survey', label: '待填內部問卷', count: surveyCount, href: '/surveys' },
  ];
  const otherTaskBreakdown = candidates.filter((item) => item.count > 0);
  const otherTaskCount = otherTaskBreakdown.reduce((sum, item) => sum + item.count, 0);

  const hasDisabledFormFlag =
    flags?.procurement_module === false ||
    flags?.expense_claim_module === false ||
    flags?.seal_request_module === false ||
    flags?.asset_management_module === false;
  const rawApprovalsAndReturned = Math.max(0, Math.trunc(input.taskCounts.approvalsAndReturned) || 0);
  const approvalsAndReturned = hasDisabledFormFlag
    ? pendingApprovalCount + returnedCount
    : Math.max(pendingApprovalCount + returnedCount, rawApprovalsAndReturned);
  const totalTodoCount = approvalsAndReturned + otherTaskCount;

  const primaryTodoHref =
    pendingApprovalCount > 0
      ? '/applications?status=to_approve'
      : returnedCount > 0
        ? '/applications?status=returned'
        : otherTaskBreakdown[0]?.href ?? '/applications';

  return {
    pendingApprovalCount,
    myInProgressCount,
    returnedCount,
    otherTaskBreakdown,
    otherTaskCount,
    totalTodoCount,
    primaryTodoHref,
  };
}
