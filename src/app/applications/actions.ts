'use server';

import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { canReadForm } from '@/lib/authz/forms';
import {
  loadEmailApprovalDocumentSummary,
  type EmailApprovalDocumentSummary,
} from '@/lib/email/submission-detail-html';
import type { FormType } from '@/lib/procurement/form-registry';

/**
 * Loads structured document fields and line-item tables for the Quick Review Drawer
 * in `/applications` and `/approvals`, gated by canonical `canReadForm` authorization.
 */
export async function getApprovalDrawerDetailAction(
  formType: FormType,
  formId: string
): Promise<EmailApprovalDocumentSummary | null> {
  const employee = await getCurrentEmployee();
  if (!employee) return null;

  const allowed = await canReadForm(employee, formType, formId);
  if (!allowed) return null;

  return loadEmailApprovalDocumentSummary(formType, formId);
}
