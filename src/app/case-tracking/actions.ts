'use server';

import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  loadEmailApprovalDocumentSummary,
  type EmailApprovalDocumentSummary,
} from '@/lib/email/submission-detail-html';
import type { FormType } from '@/lib/procurement/form-registry';

export async function getTrackingDocumentDetailAction(
  formType: FormType,
  formId: string
): Promise<EmailApprovalDocumentSummary | null> {
  const employee = await getCurrentEmployee();
  if (!employee) return null;
  // ISS-041: 明細查詢與頁面相同，僅全公司單據查閱權
  const canAccess =
    employee.role === 'admin' ||
    employee.role === 'finance' ||
    employee.permissions.includes('finance.cases') ||
    employee.permissions.includes('forms.read_all');
  if (!canAccess) return null;

  return loadEmailApprovalDocumentSummary(formType, formId);
}
