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
import { replacementFor } from '@/lib/custom-forms/legacy';
import { withdrawPurchaseOrder } from '@/lib/purchase-orders/actions';
import { getPurchaseOrderDetail } from '@/lib/purchase-orders/queries';
import { ApprovalActions } from './approval-actions';

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-md border border-slate-200/80 bg-[#FAFBFD] px-3 py-2">
      <dt className="text-xs font-semibold text-td-muted">{label}</dt>
      <dd className="mt-1 text-sm text-td-blue-dark">{children}</dd>
    </div>
  );
}

const th = 'border border-td-border bg-[#F8FAFC] px-2.5 py-2 text-xs font-semibold text-td-blue-dark';
const td = 'border border-td-border px-2.5 py-2 text-sm text-td-blue-dark';

export default async function PurchaseOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const detail = await getPurchaseOrderDetail(id);
  if (!detail) notFound();

  const [employee, attachments, acceptanceReplaced, paymentReplaced] = await Promise.all([
    getCurrentEmployee(),
    getAttachments('purchase_order', id),
    replacementFor('acceptance'),
    replacementFor('expense_request'),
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
        currentFormLabel="採購單"
      />

      <PrintDocumentBanner
        title="採購單（項次 B1）"
        formNumber={detail.caseNumber}
        statusLabel={STATUS_LABELS[detail.status] ?? detail.status}
        statusBadgeClass={STATUS_BADGE[detail.status] ?? 'badge-withdrawn'}
      />

      <section className="accsys-screen-doc-header flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="page-title">採購單</h1>
          <p className="mt-1 flex items-center gap-3">
            <Link href={`/cases/${detail.caseNumber}`} className="mono-case text-td-blue hover:underline">
              {detail.caseNumber}
            </Link>
            <span className="text-xs text-td-muted">項次 B1</span>
            <span className={STATUS_BADGE[detail.status] ?? 'badge-withdrawn'}>
              {STATUS_LABELS[detail.status] ?? detail.status}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          {detail.status === 'approved' && !acceptanceReplaced && (
            <Link href={`/acceptances/new?orderId=${detail.id}`} className="btn-primary">
              建立驗收單
            </Link>
          )}
          {detail.status === 'approved' && !paymentReplaced && (
            <Link href={`/expense-requests/new?orderId=${detail.id}`} className="btn-secondary">
              建立費用申請單
            </Link>
          )}
          <PrintButton label="列印採購單 / PDF" formType="purchase_order" formId={detail.id} />
          {canSelfEdit && (
            <Link href={`/purchase-orders/${detail.id}/edit`} className="btn-secondary">
              編輯
            </Link>
          )}
          {canWithdraw && (
            <WithdrawButton
              requestId={detail.id}
              onWithdraw={withdrawPurchaseOrder}
              redirectTo="/purchase-orders"
            />
          )}
        </div>
      </section>

      <section className="card">
        <div className="mb-3 border-b border-slate-100 pb-2 print:mb-1.5 print:pb-1">
          <h2 className="border-l-[3px] border-td-blue pl-2.5 text-sm font-semibold text-td-blue-dark print:text-xs">
            採購廠商與交易條件
          </h2>
        </div>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Item label="申請人">
            <span className="font-semibold">{detail.applicantName}</span>
          </Item>
          <Item label="申請單位">{detail.departmentName}</Item>
          <Item label="預計採購廠商">
            <span className="font-semibold">{detail.supplierName}</span>
          </Item>
          <Item label="採購總計">
            <span className="font-mono font-semibold tabular-nums">
              NT$ {detail.totalAmount.toLocaleString()}
            </span>
          </Item>
          <Item label="付款方式">{detail.paymentMethod}</Item>
          <Item label="付款條件">{detail.paymentTerms}</Item>
          <Item label="預計交貨天數">
            {detail.expectedDeliveryDays !== null ? `${detail.expectedDeliveryDays} 天` : '—'}
          </Item>
          <Item label="報價單家數">
            {detail.quoteCount} 家{detail.quoteCountReason ? `（${detail.quoteCountReason}）` : ''}
          </Item>
        </dl>
      </section>

      <section className="card">
        <div className="mb-3 border-b border-slate-100 pb-2 print:mb-1.5 print:pb-1">
          <h2 className="border-l-[3px] border-td-blue pl-2.5 text-sm font-semibold text-td-blue-dark print:text-xs">
            採購項目明細
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[38rem] border-collapse">
            <thead>
              <tr>
                <th className={`${th} w-12 text-center`}>項次</th>
                <th className={`${th} text-left`}>預算編號</th>
                <th className={`${th} text-left`}>項目</th>
                <th className={`${th} text-left`}>說明</th>
                <th className={`${th} text-right`}>數量</th>
                <th className={`${th} text-right`}>單價</th>
                <th className={`${th} text-right`}>總價</th>
              </tr>
            </thead>
            <tbody>
              {detail.items.map((i) => (
                <tr key={i.lineNo}>
                  <td className={`${td} text-center text-td-muted`}>{i.lineNo}</td>
                  <td className={`${td} mono-case`}>{i.budgetCode}</td>
                  <td className={td}>{i.itemCategory}</td>
                  <td className={`${td} whitespace-pre-wrap`}>{i.description}</td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{i.quantity}</td>
                  <td className={`${td} text-right font-mono tabular-nums`}>
                    {i.unitPrice.toLocaleString()}
                  </td>
                  <td className={`${td} text-right font-mono font-medium tabular-nums`}>
                    {i.totalPrice.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-[#F8FAFC]">
                <td colSpan={6} className={`${td} text-right font-semibold`}>
                  採購總計
                </td>
                <td className={`${td} text-right font-mono font-bold tabular-nums`}>
                  NT$ {detail.totalAmount.toLocaleString()}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <ApprovalTimeline formType="purchase_order" formId={detail.id} />

      <div className="print:hidden">
        <AttachmentsPanel
          formType="purchase_order"
          formId={id}
          attachments={attachments}
          extras={attachmentExtras}
        />
      </div>

      {detail.status === 'approved' && (acceptanceReplaced || paymentReplaced) && (
        <div className="space-y-1 text-sm text-td-muted print:hidden">
          {acceptanceReplaced && (
            <p>驗收單已改用新版表單，新版驗收單只能接續新版採購單。</p>
          )}
          {paymentReplaced && (
            <p>費用申請單(採購付款)已改用新版表單，新版只能接續新版驗收單或採購單。</p>
          )}
        </div>
      )}

      {isCurrentApprover && (
        <div className="print:hidden">
          <ApprovalActions orderId={detail.id} version={detail.version} />
        </div>
      )}
    </main>
  );
}
