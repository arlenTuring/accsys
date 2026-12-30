import { and, eq } from 'drizzle-orm';
import { cache } from 'react';
import { getMyAcceptanceApprovalQueue } from '@/lib/acceptances/queries';
import { getMyAssetTransferApprovalQueue } from '@/lib/asset-transfers/queries';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getMyCustomApprovalQueue } from '@/lib/custom-forms/queries';
import { getDb } from '@/lib/db';
import { approvalSteps } from '@/lib/db/schema';
import { getMyExpenseClaimApprovalQueue } from '@/lib/expense-claims/queries';
import { getMyExpenseRequestApprovalQueue } from '@/lib/expense-requests/queries';
import { FORM_LABELS, FORM_ROUTE_PREFIX, type FormType } from '@/lib/procurement/form-registry';
import { getMyPurchaseOrderApprovalQueue } from '@/lib/purchase-orders/queries';
import { getMyApprovalQueue } from '@/lib/purchase-requests/queries';
import { getMySealApprovalQueue } from '@/lib/seal-requests/lists';
import { getMyTravelExpenseApprovalQueue } from '@/lib/travel-expenses/queries';

export type ApprovalQueueItem = {
  formType: FormType;
  id: string;
  caseNumber: string;
  applicantName: string;
  totalAmount: number | null;
  currency?: string;
  /** Form name shown in lists (designer forms use their own name). */
  label: string;
  href: string;
  /** Designer form URL key when formType is custom. */
  formKey?: string;
};

async function queryAllQueues() {
  const employee = await getCurrentEmployee();
  if (!employee) return [[], [], [], [], [], [], [], [], []] as const;
  // Most people have nothing waiting in the older form tables: ask once which kinds they have, then only those.
  const waiting = await getDb()
    .selectDistinct({ formType: approvalSteps.formType })
    .from(approvalSteps)
    .where(and(eq(approvalSteps.approverEmployeeId, employee.id), eq(approvalSteps.status, 'pending')));
  const kinds = new Set(waiting.map((w) => w.formType));
  const load = <T>(types: FormType[], queue: () => Promise<T[]>): Promise<T[]> =>
    types.some((t) => kinds.has(t)) ? queue() : Promise.resolve([]);
  return Promise.all([
    load(['purchase_request'], getMyApprovalQueue),
    load(['purchase_order'], getMyPurchaseOrderApprovalQueue),
    load(['acceptance'], getMyAcceptanceApprovalQueue),
    load(['expense_request'], getMyExpenseRequestApprovalQueue),
    load(['travel_expense'], getMyTravelExpenseApprovalQueue),
    load(
      ['department_expense', 'project_expense', 'revenue_expense', 'minor_expense'],
      getMyExpenseClaimApprovalQueue
    ),
    load(['contract_seal_request', 'general_seal_request', 'invoice_seal_request'], getMySealApprovalQueue),
    load(['asset_transfer'], getMyAssetTransferApprovalQueue),
    load(['custom'], getMyCustomApprovalQueue),
  ]);
}

/** Every form waiting for the current employee's decision, across all form types. */
export const getMyApprovalQueueAll = cache(async (): Promise<ApprovalQueueItem[]> => {
  const { getSystemFeatureFlags } = await import('@/lib/feature-flags/service');
  const { resolveFeatureFlagForFormKey } = await import('@/lib/feature-flags/definitions');
  const [
    featureFlags,
    [
      requests,
      orders,
      acceptances,
      expenseRequests,
      travelExpenses,
      expenseClaims,
      seals,
      assetTransfers,
      custom,
    ],
  ] = await Promise.all([getSystemFeatureFlags(), queryAllQueues()]);

  const items: (Omit<ApprovalQueueItem, 'label' | 'href'> & { label?: string })[] = [
    ...requests.map((q) => ({ ...q, formType: 'purchase_request' as const })),
    ...orders.map((q) => ({ ...q, formType: 'purchase_order' as const })),
    ...acceptances.map((q) => ({ ...q, formType: 'acceptance' as const })),
    ...expenseRequests.map((q) => ({ ...q, formType: 'expense_request' as const })),
    ...travelExpenses.map((q) => ({ ...q, formType: 'travel_expense' as const })),
    ...expenseClaims,
    ...seals,
    ...assetTransfers,
    ...custom,
  ];
  return items
    .map((q) => {
      const formKey = 'formKey' in q && typeof q.formKey === 'string' ? q.formKey : undefined;
      return {
        ...q,
        label: q.label ?? FORM_LABELS[q.formType],
        href: formKey ? `/f/${formKey}/${q.id}` : `${FORM_ROUTE_PREFIX[q.formType]}/${q.id}`,
        formKey,
      };
    })
    .filter((q) => {
      const flag = resolveFeatureFlagForFormKey(q.formKey ?? q.formType);
      return !flag || Boolean(featureFlags[flag]);
    });
});
