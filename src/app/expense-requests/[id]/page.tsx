import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ApprovalTimeline } from '@/app/components/approval-timeline';
import { AttachmentsPanel } from '@/app/components/attachments-panel';
import { DetailQueueNav } from '@/app/components/detail-queue-nav';
import { STATUS_BADGE, STATUS_LABELS } from '@/app/components/form-labels';
import { PrintButton, PrintDocumentBanner } from '@/app/components/print-button';
import { WithdrawButton } from '@/app/requests/[id]/withdraw-button';
import { loadAttachmentPanelExtras } from '@/lib/attachments/analysis-queries';
import { getAttachments } from '@/lib/attachments/queries';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { withdrawExpenseRequest } from '@/lib/expense-requests/actions';
import { getExpenseRequestDetail } from '@/lib/expense-requests/queries';
import { ApprovalActions } from './approval-actions';

function Item({
  label,
  children,
  wide,
}: {
  label: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <div
      className={`rounded-md border border-slate-200/80 bg-[#FAFBFD] px-3 py-2 ${
        wide ? 'sm:col-span-2' : ''
      }`}
    >
      <dt className="text-xs font-semibold text-td-muted">{label}</dt>
      <dd className="mt-1 text-sm text-td-blue-dark">{children}</dd>
    </div>
  );
}

const th = 'border border-td-border bg-[#F8FAFC] px-2.5 py-2 text-xs font-semibold text-td-blue-dark';
const td = 'border border-td-border px-2.5 py-2 text-sm text-td-blue-dark';

export default async function ExpenseRequestDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const detail = await getExpenseRequestDetail(id);
  if (!detail) notFound();

  const [employee, attachments] = await Promise.all([
    getCurrentEmployee(),
    getAttachments('expense_request', id),
  ]);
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
    <main className="page-shell space-y-5">
      <DetailQueueNav
        currentId={detail.id}
        currentCaseNumber={detail.caseNumber}
        currentFormLabel="費用申請單"
      />

      <PrintDocumentBanner
        title="費用申請單（項次 D1）"
        formNumber={detail.caseNumber}
        statusLabel={STATUS_LABELS[detail.status] ?? detail.status}
        statusBadgeClass={STATUS_BADGE[detail.status] ?? 'badge-withdrawn'}
      />

      <section className="accsys-screen-doc-header flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="page-title">費用申請單</h1>
          <p className="mt-1 flex items-center gap-3">
            <Link href={`/cases/${detail.caseNumber}`} className="mono-case text-td-blue hover:underline">
              {detail.caseNumber}
            </Link>
            <span className="text-xs text-td-muted">項次 D1</span>
            <span className={STATUS_BADGE[detail.status] ?? 'badge-withdrawn'}>
              {STATUS_LABELS[detail.status] ?? detail.status}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <PrintButton label="列印費用申請單 / PDF" formType="expense_request" formId={detail.id} />
          {canSelfEdit && detail.purchaseOrderPaymentTerms !== '（免走採購流程）' && (
            <Link href={`/expense-requests/${detail.id}/edit`} className="btn-secondary">
              編輯
            </Link>
          )}
          {canWithdraw && (
            <WithdrawButton
              requestId={detail.id}
              onWithdraw={withdrawExpenseRequest}
              redirectTo="/expense-requests"
            />
          )}
        </div>
      </section>

      <section className="card">
        <div className="mb-3 border-b border-slate-100 pb-2 print:mb-1.5 print:pb-1">
          <h2 className="border-l-[3px] border-td-blue pl-2.5 text-sm font-semibold text-td-blue-dark print:text-xs">
            請款與撥款摘要資訊
          </h2>
        </div>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Item label="申請人">
            <span className="font-semibold">{detail.applicantName}</span>
          </Item>
          <Item label="申請單位">{detail.departmentName}</Item>
          <Item label="付款對象">
            {detail.payeeType === 'supplier' ? '廠商' : '員工代墊'}｜
            <span className="font-semibold">{detail.payeeName}</span>
          </Item>
          <Item label="請款總計">
            <span className="font-mono font-semibold tabular-nums">
              NT$ {detail.totalAmount.toLocaleString()}
            </span>
          </Item>
          <Item label="付款方式">{detail.paymentMethod}</Item>
          <Item label="發票月份">{detail.invoiceMonth ?? '—'}</Item>
          <Item label="期望付款日">{detail.expectedPaymentDate?.replaceAll('-', '/') ?? '—'}</Item>
          <Item label="預計撥款批次日">{detail.paymentBatchDate?.replaceAll('-', '/') ?? '—'}</Item>
          {detail.payeeType === 'employee' && (
            <Item label="員工匯款銀行資訊" wide>
              {detail.bankName ?? '—'}｜{detail.bankAccount ?? '—'}｜{detail.accountName ?? '—'}
            </Item>
          )}
        </dl>
        {!detail.paymentTermsConsistent && (
          <p className="mt-4 rounded border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
            提醒：期望付款日與採購單付款條件「{detail.purchaseOrderPaymentTerms}」不一致，請確認。
          </p>
        )}
      </section>

      <section className="card">
        <div className="mb-3 border-b border-slate-100 pb-2 print:mb-1.5 print:pb-1">
          <h2 className="border-l-[3px] border-td-blue pl-2.5 text-sm font-semibold text-td-blue-dark print:text-xs">
            費用請款項目明細
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[26rem] border-collapse">
            <thead>
              <tr>
                <th className={`${th} w-12 text-center`}>項次</th>
                <th className={`${th} text-left`}>說明</th>
                <th className={`${th} w-40 text-right`}>金額</th>
              </tr>
            </thead>
            <tbody>
              {detail.items.map((i) => (
                <tr key={i.lineNo}>
                  <td className={`${td} text-center text-td-muted`}>{i.lineNo}</td>
                  <td className={`${td} whitespace-pre-wrap`}>{i.description}</td>
                  <td className={`${td} text-right font-mono font-medium tabular-nums`}>
                    {i.amount.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-[#F8FAFC]">
                <td colSpan={2} className={`${td} text-right font-semibold`}>
                  請款總計
                </td>
                <td className={`${td} text-right font-mono font-bold tabular-nums`}>
                  NT$ {detail.totalAmount.toLocaleString()}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <ApprovalTimeline formType="expense_request" formId={detail.id} />

      <div className="print:hidden">
        <AttachmentsPanel
          formType="expense_request"
          formId={id}
          attachments={attachments}
          extras={attachmentExtras}
        />
      </div>

      {isCurrentApprover && (
        <div className="print:hidden">
          <ApprovalActions expenseRequestId={detail.id} version={detail.version} />
        </div>
      )}
    </main>
  );
}
