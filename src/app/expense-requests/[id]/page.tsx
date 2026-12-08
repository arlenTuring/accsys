import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getExpenseRequestDetail } from '@/lib/expense-requests/queries';
import { withdrawExpenseRequest } from '@/lib/expense-requests/actions';
import { loadAttachmentPanelExtras } from '@/lib/attachments/analysis-queries';
import { getAttachments } from '@/lib/attachments/queries';
import { ApprovalTimeline } from '@/app/components/approval-timeline';
import { AttachmentsPanel } from '@/app/components/attachments-panel';
import { DetailQueueNav } from '@/app/components/detail-queue-nav';
import { PrintButton } from '@/app/components/print-button';
import { ApprovalActions } from './approval-actions';
import { WithdrawButton } from '@/app/requests/[id]/withdraw-button';

const STATUS_LABELS: Record<string, string> = {
  pending_approval: '簽核中',
  approved: '已核准',
  returned: '已退回（待修改）',
  withdrawn: '已撤回',
};

export default async function ExpenseRequestDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const detail = await getExpenseRequestDetail(id);
  if (!detail) notFound();

  const employee = await getCurrentEmployee();
  const attachments = await getAttachments('expense_request', id);
  const attachmentExtras = await loadAttachmentPanelExtras(attachments.map((a) => a.id));

  const currentStep =
    detail.status === 'pending_approval' && detail.currentStepOrder !== null
      ? detail.steps.find((s) => s.stepOrder === detail.currentStepOrder)
      : undefined;
  const isCurrentApprover =
    !!employee && !!currentStep && currentStep.approverEmployeeId === employee.id;
  const isApplicant = !!employee && employee.id === detail.applicantEmployeeId;
  const canSelfEdit =
    isApplicant && detail.status === 'pending_approval' && detail.currentStepOrder === 1;
  const canWithdraw =
    isApplicant && (detail.status === 'pending_approval' || detail.status === 'returned');

  return (
    <main className="page-shell-narrow space-y-4">
      <DetailQueueNav
        currentId={detail.id}
        currentCaseNumber={detail.caseNumber}
        currentFormLabel="費用申請單"
      />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mb-1 text-2xl font-bold">費用申請單</h1>
          <p className="font-mono text-gray-600">
            <Link href={`/cases/${detail.caseNumber}`} className="underline">
              {detail.caseNumber}
            </Link>
            （項次 D1）
          </p>
        </div>
        <PrintButton label="列印費用申請單 / PDF" />
      </div>

      <section className="rounded border p-4 text-sm">
        <p>申請單位：{detail.departmentName}</p>
        <p>申請人：{detail.applicantName}</p>
        <p>
          付款對象：{detail.payeeType === 'supplier' ? '廠商' : '員工代墊'}｜{detail.payeeName}
        </p>
        <p>付款方式：{detail.paymentMethod}</p>
        {detail.payeeType === 'employee' && (
          <p>
            銀行資訊：{detail.bankName ?? '—'}｜{detail.bankAccount ?? '—'}｜{detail.accountName ?? '—'}
          </p>
        )}
        <p>發票月份：{detail.invoiceMonth ?? '—'}</p>
        <p>期望付款日：{detail.expectedPaymentDate ?? '—'}</p>
        <p>
          預計撥款批次日：{detail.paymentBatchDate ?? '—'}
          {!detail.paymentTermsConsistent && (
            <span className="ml-2 text-amber-600">
              （提醒：期望付款日與採購單付款條件「{detail.purchaseOrderPaymentTerms}」不一致，請確認）
            </span>
          )}
        </p>
        <p>狀態：{STATUS_LABELS[detail.status] ?? detail.status}</p>
        <p>總計：NT$ {detail.totalAmount.toLocaleString()}</p>
      </section>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[26rem] border text-sm">
        <thead>
          <tr className="bg-gray-100">
            <th className="border p-2">項次</th>
            <th className="border p-2">說明</th>
            <th className="border p-2">金額</th>
          </tr>
        </thead>
        <tbody>
          {detail.items.map((i) => (
            <tr key={i.lineNo}>
              <td className="border p-2 text-center">{i.lineNo}</td>
              <td className="border p-2">{i.description}</td>
              <td className="border p-2 text-right">{i.amount.toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
        </table>
      </div>

      <ApprovalTimeline formType="expense_request" formId={detail.id} />

      <AttachmentsPanel
        formType="expense_request"
        formId={id}
        attachments={attachments}
        extras={attachmentExtras}
      />

      {(canSelfEdit || canWithdraw) && (
        <section className="flex gap-3">
          {canSelfEdit && detail.purchaseOrderPaymentTerms !== '（免走採購流程）' && (
            <Link href={`/expense-requests/${detail.id}/edit`} className="rounded border px-4 py-2 text-sm">
              編輯
            </Link>
          )}
          {canWithdraw && <WithdrawButton requestId={detail.id} onWithdraw={withdrawExpenseRequest} redirectTo="/expense-requests" />}
        </section>
      )}

      {isCurrentApprover && <ApprovalActions expenseRequestId={detail.id} version={detail.version} />}
    </main>
  );
}
