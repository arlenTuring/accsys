import { and, eq, sql } from 'drizzle-orm';
import { getMyApprovalQueueAll } from '@/lib/approvals/queue';
import { listInventoryHandoverForms } from '@/lib/assets/inventory-forms';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getDb } from '@/lib/db';
import { ensureVirtualAndDemoDataPurged } from '@/lib/db/purge-virtual-demo';
import {
  formCategories,
  formDefinitions,
  formDefinitionVersions,
  formSubmissions,
  notifications,
} from '@/lib/db/schema';
import {
  resolveFeatureFlagForFormKey,
  type FeatureFlagMap,
} from '@/lib/feature-flags/definitions';
import { listPendingSurveysForEmployee } from '@/lib/surveys/service';

export type MyTaskCounts = {
  /** 待我簽核單據數（不含退回單與非表單待辦） */
  pendingApprovals?: number;
  /** 被退回需我修改補件的單據數 */
  returnedForms?: number;
  /** 簽核與單據追蹤：待我簽核 + 被退回需我修改補件的單據數 */
  approvalsAndReturned: number;
  /** 年度預算表填報：未讀的預算編列派發通知 + 進行中的預算申請/變更草稿數 */
  budgetTasks: number;
  /** 我的資產管理：待我確認的財產清點單張數 */
  assetHandovers: number;
  /** 我的專屬問卷：待我填寫的問卷數 */
  pendingSurveys: number;
  /** 公司用印工作台：簽核全數通過、待用印管理員蓋章寄出的單據數 */
  pendingSealTasks?: number;
  /** 全部待處理事項加總（用於最左側主導覽列徽章） */
  total: number;
};

async function countReturnedForEmployee(
  employeeId: string,
  featureFlags: FeatureFlagMap
): Promise<number> {
  const db = getDb();
  const legacyTables = (
    [
      [
        featureFlags.procurement_module,
        ['purchase_requests', 'purchase_orders', 'acceptances', 'expense_requests'],
      ],
      [
        featureFlags.expense_claim_module,
        ['travel_expenses', 'department_expenses', 'project_expenses', 'revenue_expenses', 'minor_expenses'],
      ],
      [
        featureFlags.seal_request_module,
        ['contract_seal_requests', 'general_seal_requests', 'invoice_seal_requests'],
      ],
      [featureFlags.asset_management_module, ['asset_transfers']],
    ] as const
  ).flatMap(([enabled, tables]) => (enabled ? tables : []));
  const [legacy, fs] = await Promise.all([
    legacyTables.length > 0
      ? db.execute<{ n: number }>(
          sql`select count(*)::int as n from (${sql.join(
            legacyTables.map(
              (table) =>
                sql`select 1 from ${sql.identifier(table)} where applicant_employee_id = ${employeeId} and status = 'returned'`
            ),
            sql` union all `
          )}) returned_forms`
        )
      : [],
    db
      .select({
        id: formSubmissions.id,
        formKey: formDefinitions.key,
        catKey: formCategories.key,
      })
      .from(formSubmissions)
      .innerJoin(formDefinitionVersions, eq(formDefinitionVersions.id, formSubmissions.versionId))
      .innerJoin(formDefinitions, eq(formDefinitions.id, formDefinitionVersions.definitionId))
      .leftJoin(formCategories, eq(formCategories.id, formDefinitions.categoryId))
      .where(
        and(
          eq(formSubmissions.applicantEmployeeId, employeeId),
          eq(formSubmissions.status, 'returned')
        )
      ),
  ]);

  const filteredFs = fs.filter((row) => {
    const flag = resolveFeatureFlagForFormKey(row.formKey, row.catKey ?? undefined);
    return !flag || Boolean(featureFlags[flag]);
  });

  return (legacy[0]?.n ?? 0) + filteredFs.length;
}

export async function getPendingApprovalCount(): Promise<number> {
  return (await getMyApprovalQueueAll()).length;
}

export async function getMyTaskCounts(): Promise<MyTaskCounts> {
  await ensureVirtualAndDemoDataPurged().catch(() => {});
  const employee = await getCurrentEmployee();
  if (!employee) {
    return {
      approvalsAndReturned: 0,
      budgetTasks: 0,
      assetHandovers: 0,
      pendingSurveys: 0,
      total: 0,
    };
  }

  const db = getDb();

  const { getSystemFeatureFlags } = await import('@/lib/feature-flags/service');
  const { countPendingSealTasks } = await import('@/lib/seal-fulfillment/service');
  const featureFlags = await getSystemFeatureFlags();
  const [
    approvalQueue,
    returnedCount,
    handoverForms,
    pendingSurveys,
    unreadBudgetNotices,
    pendingSealTasks,
  ] = await Promise.all([
    getMyApprovalQueueAll().catch(() => []),
    countReturnedForEmployee(employee.id, featureFlags).catch(() => 0),
    listInventoryHandoverForms(employee).catch(() => []),
    listPendingSurveysForEmployee({
      employeeId: employee.id,
      departmentId: employee.departmentId,
    }).catch(() => []),
    db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.recipientEmployeeId, employee.id),
          eq(notifications.formType, 'budget_dispatch'),
          eq(notifications.isRead, false)
        )
      )
      .catch(() => []),
    countPendingSealTasks(employee).catch(() => 0),
  ]);

  const openHandoverCount = handoverForms.filter(
    (f) =>
      f.status === 'open' &&
      f.custodianEmployeeId === employee.id &&
      f.custodianConfirmedLines < f.totalLines
  ).length;

  // ISS-057: getMyApprovalQueueAll 已依功能開關過濾；此處再過濾用印與其餘模組待辦
  const approvalsAndReturned = approvalQueue.length + returnedCount;
  const budgetTasks = featureFlags.budget_management_platform
    ? unreadBudgetNotices.length
    : 0;
  const assetHandovers = featureFlags.asset_management_module
    ? openHandoverCount
    : 0;
  const surveyCount = featureFlags.company_info_hub
    ? pendingSurveys.length
    : 0;
  const sealTasks = featureFlags.seal_request_module ? pendingSealTasks : 0;

  return {
    pendingApprovals: approvalQueue.length,
    returnedForms: returnedCount,
    approvalsAndReturned,
    budgetTasks,
    assetHandovers,
    pendingSurveys: surveyCount,
    pendingSealTasks: sealTasks,
    total: approvalsAndReturned + budgetTasks + assetHandovers + surveyCount + sealTasks,
  };
}

