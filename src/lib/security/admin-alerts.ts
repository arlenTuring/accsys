import { randomUUID } from 'node:crypto';
import { and, eq, inArray, or } from 'drizzle-orm';
import { isUuid } from '@/lib/authz/forms';
import { type Db } from '@/lib/db';
import { employeeAccessRoles, employees, notifications } from '@/lib/db/schema';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Executor = Db | Tx;

export type SecurityAlertCategory =
  | 'qa_login'
  | 'role_change'
  | 'feature_flag_change'
  | 'email_config_change'
  | 'bulk_export';

const CATEGORY_CASE_PREFIX: Record<SecurityAlertCategory, string> = {
  qa_login: 'SEC-QA',
  role_change: 'SEC-ROLE',
  feature_flag_change: 'SEC-FLAG',
  email_config_change: 'SEC-MAIL',
  bulk_export: 'SEC-EXP',
};

export type SecurityAlertInput = {
  category: SecurityAlertCategory;
  message: string;
  /** Optional UUID entity reference; falls back to a fresh UUID when absent. */
  entityId?: string | null;
  /** Optional deterministic deduplication suffix; defaults to entityId or a fresh UUID. */
  dedupeKey?: string;
};

/**
 * R-07: Immediately notifies all active system administrators (`employees.role = 'admin'`
 * or assigned `admin` in `employee_access_roles`) on high-risk security events:
 * - QA break-glass logins
 * - Role / permission / account access changes
 * - Feature-flag / license changes
 * - Email system configuration changes
 * - Bulk property / form / system audit log exports
 */
export async function notifyActiveAdminsOfSecurityEvent(
  executor: Executor,
  input: SecurityAlertInput,
): Promise<{ notifiedCount: number; adminIds: string[] }> {
  const adminRoleRows = await executor
    .select({ employeeId: employeeAccessRoles.employeeId })
    .from(employeeAccessRoles)
    .where(eq(employeeAccessRoles.roleCode, 'admin'));
  const extraAdminIds = adminRoleRows.map((r) => r.employeeId);

  const activeAdmins = await executor
    .select({ id: employees.id })
    .from(employees)
    .where(
      and(
        eq(employees.accessEnabled, true),
        extraAdminIds.length > 0
          ? or(eq(employees.role, 'admin'), inArray(employees.id, extraAdminIds))
          : eq(employees.role, 'admin'),
      ),
    );

  if (activeAdmins.length === 0) {
    return { notifiedCount: 0, adminIds: [] };
  }

  const formId = input.entityId && isUuid(input.entityId) ? input.entityId : randomUUID();
  const dedupeToken = input.dedupeKey?.trim() || formId;
  const prefix = CATEGORY_CASE_PREFIX[input.category];
  const shortId = dedupeToken.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || formId.slice(0, 8);

  await executor
    .insert(notifications)
    .values(
      activeAdmins.map((admin) => ({
        recipientEmployeeId: admin.id,
        type: 'request_approved' as const,
        formType: 'security_alert',
        formId,
        caseNumber: `${prefix}-${shortId}`,
        message: input.message,
        eventKey: `security_alert:${input.category}:${dedupeToken}:${admin.id}`,
      })),
    )
    .onConflictDoNothing();

  return {
    notifiedCount: activeAdmins.length,
    adminIds: activeAdmins.map((a) => a.id),
  };
}
