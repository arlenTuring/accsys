import { and, eq } from 'drizzle-orm';
import { isUuid } from '@/lib/authz/forms';
import { getDb } from '@/lib/db';
import { notifications } from '@/lib/db/schema';
import { BUDGET_REQUEST_KEY } from '@/lib/custom-forms/migrated/budget';

export const BUDGET_DISPATCH_FORM_TYPE = 'budget_dispatch';
export const BUDGET_DISPATCH_REQUIRED_MESSAGE =
  '尚未收到財會派發之年度預算編列任務，無法建立、暫存或送出預算申請單';

type QueryableDb = Pick<ReturnType<typeof getDb>, 'select'>;

/**
 * ISS-089 (merged R1 ISS-045):
 * 驗證指定員工（申請人）是否已收到財會透過 `dispatchBudgetCompilationNotices`
 * 派發之 `budget_dispatch` 年度預算編列任務通知。
 */
export async function hasBudgetDispatchTask(
  employeeId: string | null | undefined,
  dbOrTx: QueryableDb = getDb()
): Promise<boolean> {
  if (!employeeId || !isUuid(employeeId)) return false;
  const [notice] = await dbOrTx
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.recipientEmployeeId, employeeId),
        eq(notifications.formType, BUDGET_DISPATCH_FORM_TYPE)
      )
    )
    .limit(1);
  return Boolean(notice);
}

export function isBudgetRequestFormKey(formKey: string | null | undefined): boolean {
  return formKey === BUDGET_REQUEST_KEY;
}
