import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ApprovalTimeline } from '@/app/components/approval-timeline';
import { AttachmentsPanel } from '@/app/components/attachments-panel';
import { DetailQueueNav } from '@/app/components/detail-queue-nav';
import { STATUS_BADGE, STATUS_LABELS } from '@/app/components/form-labels';
import { PrintButton, PrintDocumentBanner } from '@/app/components/print-button';
import { WithdrawButton } from '@/app/requests/[id]/withdraw-button';
import { withdrawAcceptance } from '@/lib/acceptances/actions';
import { getAcceptanceDetail } from '@/lib/acceptances/queries';
import { loadAttachmentPanelExtras } from '@/lib/attachments/analysis-queries';
import { getAttachments } from '@/lib/attachments/queries';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { ApprovalActions } from './approval-actions';
import { PropertyTagForm } from './property-tag-form';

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

export default async function AcceptanceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const detail = await getAcceptanceDetail(id);
  if (!detail) notFound();

  const [employee, attachments] = await Promise.all([
    getCurrentEmployee(),
    getAttachments('acceptance', id),
  ]);
  const attachmentExtras = await loadAttachmentPanelExtras(attachments.map((a) => a.id));
  const canEditPropertyTag = employee?.role === 'finance' || employee?.role === 'admin';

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
        currentFormLabel="驗收單"
      />

      <PrintDocumentBanner
        title="驗收單（項次 C1）"
        formNumber={detail.caseNumber}
        statusLabel={STATUS_LABELS[detail.status] ?? detail.status}
        statusBadgeClass={STATUS_BADGE[detail.status] ?? 'badge-withdrawn'}
      />

      <section className="accsys-screen-doc-header flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="page-title">驗收單</h1>
          <p className="mt-1 flex items-center gap-3">
            <Link href={`/cases/${detail.caseNumber}`} className="mono-case text-td-blue hover:underline">
              {detail.caseNumber}
            </Link>
            <span className="text-xs text-td-muted">項次 C1</span>
            <span className={STATUS_BADGE[detail.status] ?? 'badge-withdrawn'}>
              {STATUS_LABELS[detail.status] ?? detail.status}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <PrintButton label="列印驗收單 / PDF" formType="acceptance" formId={detail.id} />
          {canSelfEdit && (
            <Link href={`/acceptances/${detail.id}/edit`} className="btn-secondary">
              編輯
            </Link>
          )}
          {canWithdraw && (
            <WithdrawButton
              requestId={detail.id}
              onWithdraw={withdrawAcceptance}
              redirectTo="/acceptances"
            />
          )}
        </div>
      </section>

      <section className="card">
        <div className="mb-3 border-b border-slate-100 pb-2 print:mb-1.5 print:pb-1">
          <h2 className="border-l-[3px] border-td-blue pl-2.5 text-sm font-semibold text-td-blue-dark print:text-xs">
            驗收單摘要資訊
          </h2>
        </div>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Item label="申請人">
            <span className="font-semibold">{detail.applicantName}</span>
          </Item>
          <Item label="申請單位">{detail.departmentName}</Item>
          <Item label="承攬廠商">
            <span className="font-semibold">{detail.contractorSupplierName}</span>
          </Item>
          <Item label="驗收日期">{detail.acceptanceDate.replaceAll('-', '/')}</Item>
          <Item label="驗收總計">
            <span className="font-mono font-semibold tabular-nums">
              NT$ {detail.totalAmount.toLocaleString()}
            </span>
          </Item>
        </dl>
      </section>

      <section className="card">
        <div className="mb-3 border-b border-slate-100 pb-2 print:mb-1.5 print:pb-1">
          <h2 className="border-l-[3px] border-td-blue pl-2.5 text-sm font-semibold text-td-blue-dark print:text-xs">
            驗收項目與結果明細
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] border-collapse">
            <thead>
              <tr>
                <th className={`${th} w-12 text-center`}>項次</th>
                <th className={`${th} text-left`}>說明</th>
                <th className={`${th} text-right`}>數量</th>
                <th className={`${th} text-right`}>金額</th>
                <th className={`${th} text-center`}>結果</th>
                <th className={`${th} text-left`}>財產編號（財會填）</th>
              </tr>
            </thead>
            <tbody>
              {detail.items.map((i) => (
                <tr key={i.lineNo}>
                  <td className={`${td} text-center text-td-muted`}>{i.lineNo}</td>
                  <td className={`${td} whitespace-pre-wrap`}>{i.description}</td>
                  <td className={`${td} text-right font-mono tabular-nums`}>{i.quantity}</td>
                  <td className={`${td} text-right font-mono font-medium tabular-nums`}>
                    {i.amount.toLocaleString()}
                  </td>
                  <td
                    className={`${td} text-center font-semibold ${
                      i.passFail === 'fail' ? 'text-red-600' : 'text-[#047857]'
                    }`}
                  >
                    {i.passFail === 'pass' ? '合格 (Pass)' : '不合格 (Fail)'}
                  </td>
                  <td className={td}>
                    {canEditPropertyTag ? (
                      <>
                        <div className="print:hidden">
                          <PropertyTagForm itemId={i.itemId} initialValue={i.propertyTag} />
                        </div>
                        <span className="mono-case hidden print:inline">
                          {i.propertyTag ?? '—'}
                        </span>
                      </>
                    ) : (
                      <span className="mono-case">{i.propertyTag ?? '—'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-[#F8FAFC]">
                <td colSpan={3} className={`${td} text-right font-semibold`}>
                  驗收總計
                </td>
                <td className={`${td} text-right font-mono font-bold tabular-nums`}>
                  NT$ {detail.totalAmount.toLocaleString()}
                </td>
                <td colSpan={2} className={td} />
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <ApprovalTimeline formType="acceptance" formId={detail.id} />

      <div className="print:hidden">
        <AttachmentsPanel
          formType="acceptance"
          formId={id}
          attachments={attachments}
          extras={attachmentExtras}
        />
      </div>

      {isCurrentApprover && (
        <div className="print:hidden">
          <ApprovalActions acceptanceId={detail.id} version={detail.version} />
        </div>
      )}
    </main>
  );
}
