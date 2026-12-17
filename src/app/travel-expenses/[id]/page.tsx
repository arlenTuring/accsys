import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AttachmentsPanel } from '@/app/components/attachments-panel';
import { WithdrawButton } from '@/app/requests/[id]/withdraw-button';
import { parseUploadFailed } from '@/lib/attachments/batch';
import { loadAttachmentPanelExtras } from '@/lib/attachments/analysis-queries';
import { getAttachments } from '@/lib/attachments/queries';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { approveTravelExpenseStep, returnTravelExpenseStep, withdrawTravelExpense } from '@/lib/travel-expenses/actions';
import {
  CURRENCY_LABELS,
  getTravelCategoryMeta,
  TRAVEL_COST_CATEGORIES,
} from '@/lib/travel-expenses/constants';
import { groupTravelCostRows } from '@/lib/travel-expenses/grouping';
import { getTravelExpenseDetail } from '@/lib/travel-expenses/queries';
import { ROLE_LABELS, STATUS_BADGE, STATUS_LABELS } from '@/app/components/form-labels';
import { ApprovalActions } from '@/app/components/approval-actions';
import { ApprovalTimeline } from '@/app/components/approval-timeline';
import { DetailQueueNav } from '@/app/components/detail-queue-nav';
import { PrintButton, PrintDocumentBanner } from '@/app/components/print-button';
import { getDetailQueueNavigation } from '@/lib/applications/my-applications';

const money = (v: string | number) => Number(v).toLocaleString('zh-TW', { maximumFractionDigits: 2 });
const day = (iso: string) => iso.replaceAll('-', '/');

function Item({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'sm:col-span-2' : undefined}>
      <dt className="text-xs font-semibold text-td-muted">{label}</dt>
      <dd className="mt-1 whitespace-pre-wrap text-sm text-td-blue-dark">{children}</dd>
    </div>
  );
}

const th = 'border border-td-border bg-td-subtle px-2 py-2 text-center text-xs font-semibold text-td-blue-dark';
const td = 'border border-td-border px-2 py-2 text-sm';

export default async function TravelExpenseDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ uploadFailed?: string }>;
}) {
  const { id } = await params;
  const uploadFailed = parseUploadFailed((await searchParams).uploadFailed);
  const detail = await getTravelExpenseDetail(id);
  if (!detail) notFound();
  const [employee, attachments, queueNav] = await Promise.all([
    getCurrentEmployee(),
    getAttachments('travel_expense', id),
    getDetailQueueNavigation(id),
  ]);
  const attachmentExtras = await loadAttachmentPanelExtras(attachments.map((a) => a.id));

  const currentStep =
    detail.status === 'pending_approval' && detail.currentStepOrder !== null
      ? detail.steps.find((s) => s.stepOrder === detail.currentStepOrder)
      : undefined;
  const isCurrentApprover = !!employee && currentStep?.approverEmployeeId === employee.id;
  const isApplicant = employee?.id === detail.applicantEmployeeId;
  const canSelfEdit = isApplicant && detail.status === 'pending_approval' && detail.currentStepOrder === 1;
  const canResubmit = isApplicant && detail.status === 'returned';
  const canWithdraw = isApplicant && (detail.status === 'pending_approval' || detail.status === 'returned');
  const balance = Number(detail.totalAmount) - Number(detail.advanceAmount);
  const returnedStep = detail.status === 'returned' ? detail.steps.find((s) => s.status === 'returned') : undefined;
  const groupedCosts = groupTravelCostRows(
    detail.costItems.map((c) => ({ ...c })),
    { primaryCategories: TRAVEL_COST_CATEGORIES }
  );

  return (
    <main className="page-shell space-y-5">
      <DetailQueueNav
        currentId={detail.id}
        currentCaseNumber={detail.caseNumber}
        currentFormLabel="出差報告暨旅費報支單"
        preloadedNav={queueNav}
      />

      <PrintDocumentBanner
        title="出差報告暨旅費報支單"
        formNumber={detail.caseNumber}
        statusLabel={STATUS_LABELS[detail.status] ?? detail.status}
        statusBadgeClass={STATUS_BADGE[detail.status] ?? 'badge-withdrawn'}
      />

      <section className="accsys-screen-doc-header flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="page-title">出差報告暨旅費報支單</h1>
          <p className="mt-1 flex items-center gap-3">
            <span className="mono-case">{detail.caseNumber}</span>
            <span className={STATUS_BADGE[detail.status] ?? 'badge-withdrawn'}>{STATUS_LABELS[detail.status] ?? detail.status}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <PrintButton label="列印報支單 / PDF" formType="travel_expense" formId={detail.id} />
          {canSelfEdit && (
            <Link href={`/travel-expenses/${detail.id}/edit`} className="btn-secondary">
              編輯
            </Link>
          )}
          {canResubmit && (
            <Link href={`/travel-expenses/${detail.id}/edit`} className="btn-primary">
              修改並重新送出
            </Link>
          )}
          {canWithdraw && <WithdrawButton requestId={detail.id} onWithdraw={withdrawTravelExpense} redirectTo="/travel-expenses" />}
        </div>
      </section>

      {uploadFailed && (
        <p className="rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 print:hidden">
          表單已送出，但有 {uploadFailed} 個附件上傳失敗，請在下方「附件」區補傳。
        </p>
      )}
      {returnedStep && (
        <p className="rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {ROLE_LABELS[returnedStep.approverRole] ?? returnedStep.approverRole} {returnedStep.approverName} 退回：
          {returnedStep.comment ?? '—'}
        </p>
      )}

      <section className="card">
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
          <Item label="申請人">{detail.applicantName}</Item>
          <Item label="部門">{detail.departmentName}</Item>
          <Item label="填表日期">{day(detail.formDate)}</Item>
          <Item label="預算來源">{detail.budgetLabel}</Item>
          <Item label="預支金額">NT$ {money(detail.advanceAmount)}</Item>
          <Item label="出差期間">
            {day(detail.tripStartDate)} ~ {day(detail.tripEndDate)}
          </Item>
          <Item label="出差事由" wide>
            {detail.purpose}
          </Item>
          <Item label="本人核准之公出差旅單編號">{detail.tripOrderNo}</Item>
          <Item label="同行者名字及核准之公出差旅單編號" wide>
            {detail.companions}
          </Item>
        </dl>
      </section>

      <section className="card">
        <h2 className="mb-3 text-sm font-semibold text-td-blue-dark">出差報告</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse">
            <thead>
              <tr>
                <th className={`${th} w-10`}>#</th>
                <th className={`${th} w-32`}>日期</th>
                <th className={th}>出差地</th>
                <th className={th}>行程說明</th>
                <th className={`${th} w-40`}>出差時間區段</th>
              </tr>
            </thead>
            <tbody>
              {detail.reportItems.map((r) => (
                <tr key={r.lineNo}>
                  <td className={`${td} text-center text-td-muted`}>{r.lineNo}</td>
                  <td className={`${td} text-center`}>{day(r.tripDate)}</td>
                  <td className={td}>{r.location}</td>
                  <td className={`${td} whitespace-pre-wrap`}>{r.itinerary}</td>
                  <td className={td}>{r.timeSlot}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-td-blue-dark">出差旅費結算（交通費用／日支、住宿與雜費）</h2>
          <span className="text-xs text-td-muted">共 {detail.costItems.length} 筆報支明細</span>
        </div>

        {/* 各類別費用統計總表（兩大類別群組 + 6 個細項標籤 + 報支總額） */}
        <div className="rounded-lg border border-td-border bg-[#FAFBFD] p-3 print:p-2">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] print:min-w-0 border-collapse bg-white text-sm">
              <thead>
                <tr className="bg-[#E6EEFF] text-xs font-semibold text-td-blue-dark">
                  {groupedCosts.sections.map((sec) => (
                    <th
                      key={sec.key}
                      colSpan={Math.max(1, sec.tagGroups.length)}
                      className="border border-td-border-strong px-2.5 py-1.5 text-center whitespace-nowrap"
                    >
                      <span className="font-bold">{sec.label}</span>
                      <span className="ml-1.5 rounded bg-white/85 px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-td-blue-dark">
                        NT$ {money(sec.subtotalNumber)}
                      </span>
                    </th>
                  ))}
                  <th
                    rowSpan={2}
                    className="border border-td-border-strong bg-td-blue-light px-3 py-1.5 text-center font-bold text-td-blue-dark whitespace-nowrap align-middle"
                  >
                    報支總額 (NT$)
                  </th>
                </tr>
                <tr className="bg-[#F3F7FF] text-xs font-semibold text-td-blue-dark">
                  {groupedCosts.sections.flatMap((sec) =>
                    sec.tagGroups.map((g) => (
                      <th key={g.category} className="border border-td-border-strong px-2.5 py-1.5 text-center whitespace-nowrap">
                        {g.category}
                      </th>
                    ))
                  )}
                </tr>
              </thead>
              <tbody>
                <tr>
                  {groupedCosts.sections.flatMap((sec) =>
                    sec.tagGroups.map((g) => (
                      <td
                        key={g.category}
                        className={`border border-td-border-strong px-2.5 py-2 text-center font-mono tabular-nums whitespace-nowrap ${
                          g.subtotalCents > 0 ? 'font-semibold text-td-blue-dark' : 'text-td-muted'
                        }`}
                      >
                        {money(g.subtotalNumber)}
                      </td>
                    ))
                  )}
                  <td className="border border-td-border-strong bg-td-blue-light/40 px-3 py-2 text-center font-mono font-bold tabular-nums text-td-blue-dark whitespace-nowrap">
                    NT$ {money(detail.totalAmount)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* 合併為兩大費用類別之明細表與小計 */}
        <div className="space-y-3">
          {groupedCosts.activeSections.map((section) => {
            const showRoute =
              section.meta.hasRoute ||
              section.entries.some((e) => Boolean(e.row.fromStation) || Boolean(e.row.toStation));
            const showMileage = section.entries.some((e) => Boolean(e.row.mileage));

            return (
              <div
                key={section.key}
                className="rounded-lg border border-td-border bg-white overflow-hidden break-inside-avoid"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-td-border/80 bg-td-subtle px-3.5 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-td-blue-dark">{section.label}</span>
                    <span className="rounded bg-td-blue-light px-1.5 py-0.5 text-xs font-semibold text-td-blue tabular-nums">
                      {section.entries.length} 筆
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      {section.tagGroups
                        .filter((tg) => tg.entries.length > 0)
                        .map((tg) => (
                          <span
                            key={tg.category}
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium ${tg.meta.badgeCls}`}
                          >
                            <span>{tg.category}</span>
                            <span className="font-mono font-semibold tabular-nums">{tg.entries.length}</span>
                          </span>
                        ))}
                    </div>
                  </div>
                  <div className="text-xs">
                    <span className="text-td-muted">{section.label}小計：</span>
                    <span className="font-mono text-sm font-bold tabular-nums text-td-blue-dark">
                      NT$ {money(section.subtotalNumber)}
                    </span>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[660px] print:min-w-0 border-collapse">
                    <thead>
                      <tr>
                        <th className={`${th} w-10`}>#</th>
                        <th className={`${th} w-24 whitespace-nowrap`}>項目</th>
                        <th className={`${th} w-28`}>日期</th>
                        {showRoute && (
                          <>
                            <th className={`${th} w-24`}>起站</th>
                            <th className={`${th} w-24`}>迄站</th>
                          </>
                        )}
                        {showMileage && <th className={`${th} w-20`}>里程</th>}
                        <th className={th}>備註說明</th>
                        <th className={`${th} w-20`}>幣別</th>
                        <th className={`${th} w-24`}>金額</th>
                        <th className={`${th} w-20`}>匯率</th>
                        <th className={`${th} w-28`}>新臺幣金額</th>
                      </tr>
                    </thead>
                    <tbody>
                      {section.entries.map((entry, idx) => {
                        const c = entry.row;
                        const rowMeta = getTravelCategoryMeta(entry.category);
                        return (
                          <tr key={c.lineNo}>
                            <td className={`${td} text-center font-mono text-xs text-td-muted tabular-nums`}>{idx + 1}</td>
                            <td className={`${td} text-center whitespace-nowrap`}>
                              <span
                                className={`inline-block rounded border px-1.5 py-0.5 text-xs font-medium ${rowMeta.badgeCls}`}
                              >
                                {entry.category}
                              </span>
                            </td>
                            <td className={`${td} text-center whitespace-nowrap`}>{day(c.expenseDate)}</td>
                            {showRoute && (
                              <>
                                <td className={td}>{c.fromStation ?? '—'}</td>
                                <td className={td}>{c.toStation ?? '—'}</td>
                              </>
                            )}
                            {showMileage && (
                              <td className={`${td} text-right font-mono tabular-nums`}>
                                {c.mileage ? `${c.mileage} km` : '—'}
                              </td>
                            )}
                            <td className={td}>{c.summary}</td>
                            <td className={`${td} text-center`}>{CURRENCY_LABELS[c.currency] ?? c.currency}</td>
                            <td className={`${td} text-right font-mono tabular-nums`}>{money(c.amount)}</td>
                            <td className={`${td} text-right font-mono tabular-nums`}>
                              {c.currency === 'TWD' ? '—' : Number(c.exchangeRate)}
                            </td>
                            <td className={`${td} text-right font-mono font-medium tabular-nums`}>{money(c.twdAmount)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="bg-td-subtle">
                        <td
                          colSpan={7 + (showRoute ? 2 : 0) + (showMileage ? 1 : 0)}
                          className={`${td} text-right text-xs font-semibold text-td-muted`}
                        >
                          {section.label}小計（共 {section.entries.length} 筆）
                        </td>
                        <td className={`${td} text-right font-mono font-bold tabular-nums text-td-blue-dark`}>
                          NT$ {money(section.subtotalNumber)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            );
          })}
        </div>

        {/* 最終總額與預支沖抵彙總 */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-td-blue/25 bg-td-blue-light/50 px-4 py-3 break-inside-avoid">
          <span className="text-xs font-medium text-td-muted">
            共 {groupedCosts.activeSections.length} 大費用類別、{detail.costItems.length} 筆明細
          </span>
          <div className="flex flex-wrap items-baseline gap-4">
            {Number(detail.advanceAmount) > 0 && (
              <span className="text-xs text-td-muted">
                已預支 <strong className="font-mono tabular-nums text-td-blue-dark">NT$ {money(detail.advanceAmount)}</strong>
                {' · '}
                <strong className={balance >= 0 ? 'text-td-blue' : 'text-amber-700'}>
                  {balance >= 0 ? '扣除預支後，公司應補發' : '扣除預支後，應退還公司'}{' '}
                  <span className="font-mono tabular-nums">NT$ {money(Math.abs(balance))}</span>
                </strong>
              </span>
            )}
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-semibold text-td-blue-dark">差旅報支總額</span>
              <span className="font-mono text-base font-bold tabular-nums text-td-blue-dark">
                NT$ {money(detail.totalAmount)}
              </span>
            </div>
          </div>
        </div>
      </section>

      <ApprovalTimeline formType="travel_expense" formId={detail.id} />

      <div className="print:hidden">
        <AttachmentsPanel
          formType="travel_expense"
          formId={id}
          attachments={attachments}
          extras={attachmentExtras}
        />
      </div>

      <p className="rounded-card border border-td-border bg-white/80 px-5 py-4 text-sm text-td-blue-dark">
        <span className="font-semibold">提醒：</span>
        完成線上簽核流程後，請印出核准之出差報告暨旅費報支單，連同原始附件繳交給會計做帳，謝謝。
      </p>

      {isCurrentApprover && (
        <ApprovalActions
          formId={detail.id}
          version={detail.version}
          onApprove={approveTravelExpenseStep}
          onReturn={returnTravelExpenseStep}
          nextHref={queueNav.nextItem?.href ?? null}
          nextLabel={
            queueNav.nextItem
              ? `${queueNav.nextItem.formLabel} ${queueNav.nextItem.caseNumber}`
              : null
          }
        />
      )}
    </main>
  );
}
