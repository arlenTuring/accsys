import Link from 'next/link';
import { notFound } from 'next/navigation';
import { STATUS_BADGE, STATUS_LABELS } from '@/app/components/form-labels';
import { IconCheck, IconLock } from '@/app/components/ui-icons';
import { getCaseOverview } from '@/lib/cases/queries';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';
import type { ProcurementFormType } from '@/lib/procurement/form-registry';

const STAGE_DESCRIPTIONS: Record<ProcurementFormType, string> = {
  purchase_request: '需求部門提出請購規格、預算代碼與預估金額',
  purchase_order: '請購核准後選定供應商、議價並建立正式採購單',
  acceptance: '貨品交付或勞務履約完成後辦理點收與驗收確認',
  expense_request: '檢附發票／收據憑證，向財會申請供應商貨款撥付',
};

const CREATE_STAGE_HREFS: Record<ProcurementFormType, string> = {
  purchase_request: '/requests/new',
  purchase_order: '/purchase-orders/new',
  acceptance: '/acceptances/new',
  expense_request: '/expense-requests/new',
};

export default async function CaseOverviewPage({
  params,
}: {
  params: Promise<{ caseNumber: string }>;
}) {
  const { caseNumber } = await params;
  await assertFeatureEnabledForPath(`/cases/${encodeURIComponent(caseNumber)}`);
  const overview = await getCaseOverview(caseNumber);
  if (!overview) notFound();

  const completedStages = overview.forms.filter(
    (f) => f.exists && !f.restricted && f.status === 'approved'
  ).length;
  const createdStages = overview.forms.filter((f) => f.exists).length;

  return (
    <div className="min-h-full">
      {/* Compact Enterprise Workspace Topbar */}
      <div className="workspace-topbar">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-base font-semibold tracking-tight text-td-blue-dark">
            採購案件四階段串聯總覽
          </h1>
          <span className="mono-case rounded border border-[#BFDBFE] bg-td-blue-light px-2 py-0.5">
            {overview.caseNumber}
          </span>
          <span className={completedStages === 4 ? 'badge-approved' : 'badge-pending'}>
            已核准 {completedStages} / 4 階段
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link href="/applications" className="btn-secondary !min-h-8 !px-3 !py-1 text-xs">
            返回簽核與單據
          </Link>
          <Link href="/forms" className="btn-primary !min-h-8 !px-3 !py-1 text-xs">
            前往表單中心
          </Link>
        </div>
      </div>

      <main className="page-shell space-y-5">
        {/* Horizontal 4-Stage Procurement Pipeline */}
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-td-blue-dark">
              採購生命週期進度（請購 → 採購 → 驗收 → 付款）
            </h2>
            <span className="text-xs text-td-muted">
              已建立 {createdStages} 張關聯單據
            </span>
          </div>

          <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {overview.forms.map((f, idx) => {
              const prevStage = idx > 0 ? overview.forms[idx - 1] : null;
              const canStartNext =
                !f.exists &&
                (!prevStage || (prevStage.exists && prevStage.status === 'approved'));
              const isApproved = !f.restricted && f.status === 'approved';
              const isPending = !f.restricted && f.status === 'pending_approval';
              const isReturned = !f.restricted && f.status === 'returned';

              return (
                <li
                  key={f.formType}
                  className={`flex flex-col justify-between gap-4 rounded-card border p-4 shadow-card transition-colors ${
                    isApproved
                      ? 'border-[#A7F3D0] bg-white'
                      : isPending
                        ? 'border-td-blue bg-white ring-1 ring-inset ring-td-blue/15'
                        : isReturned
                          ? 'border-[#FDE68A] bg-white'
                          : 'border-td-border bg-white'
                  }`}
                >
                  <div className="space-y-2.5">
                    {/* Stage Header */}
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-td-muted">
                        <span
                          className={`inline-flex h-5 w-5 items-center justify-center rounded text-xs font-semibold ${
                            isApproved
                              ? 'bg-[#ECFDF5] text-[#047857]'
                              : isPending
                                ? 'bg-td-blue text-white'
                                : 'bg-td-line text-td-muted'
                          }`}
                        >
                          {isApproved ? <IconCheck className="h-3.5 w-3.5" /> : idx + 1}
                        </span>
                        階段 {f.itemCode}
                      </span>

                      {f.restricted ? (
                        <span className="badge-withdrawn">
                          <IconLock className="h-3 w-3" />
                          無檢視權限
                        </span>
                      ) : f.exists ? (
                        <span className={STATUS_BADGE[f.status ?? ''] ?? 'badge-withdrawn'}>
                          {STATUS_LABELS[f.status ?? ''] ?? f.status}
                        </span>
                      ) : (
                        <span className="badge-withdrawn">尚未建立</span>
                      )}
                    </div>

                    <div>
                      <h3 className="text-base font-semibold text-td-blue-dark">
                        {f.label}
                      </h3>
                      <p className="mt-1 text-xs leading-5 text-td-muted">
                        {STAGE_DESCRIPTIONS[f.formType]}
                      </p>
                    </div>
                  </div>

                  {/* Stage Footer / Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-td-line pt-3">
                    {f.restricted ? (
                      <span className="text-xs text-td-muted">已建立單據（權限受限）</span>
                    ) : f.exists ? (
                      <>
                        {f.hasAttachments ? (
                          <span className="badge-approved">已檢附憑證</span>
                        ) : (
                          <span className="badge-returned">憑證待補</span>
                        )}
                        {f.href && (
                          <Link
                            href={f.href}
                            className="btn-secondary !min-h-8 !px-3 !py-1 text-xs"
                          >
                            開啟單據
                          </Link>
                        )}
                      </>
                    ) : canStartNext ? (
                      <>
                        <span className="text-xs font-medium text-td-blue">可接續辦理</span>
                        <Link
                          href={CREATE_STAGE_HREFS[f.formType]}
                          className="btn-primary !min-h-8 !px-3 !py-1 text-xs"
                        >
                          建立{f.label}
                        </Link>
                      </>
                    ) : (
                      <span className="text-xs text-td-muted">待前階段核准後開放</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        {/* Structured Stage Summary Table */}
        <section className="space-y-2.5">
          <h2 className="text-sm font-semibold text-td-blue-dark">單據關聯明細表</h2>
          <div className="erp-table-wrap">
            <table className="erp-table">
              <thead>
                <tr>
                  <th className="w-24">階段代碼</th>
                  <th className="w-48">表單名稱</th>
                  <th className="w-36">目前狀態</th>
                  <th className="w-36">附件／憑證狀態</th>
                  <th className="text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {overview.forms.map((f) => (
                  <tr key={`row-${f.formType}`}>
                    <td className="font-mono text-xs font-semibold text-td-muted">
                      {f.itemCode}
                    </td>
                    <td className="font-semibold text-td-blue-dark">{f.label}</td>
                    <td>
                      {f.restricted ? (
                        <span className="badge-withdrawn">已建立（無檢視權限）</span>
                      ) : f.exists ? (
                        <span className={STATUS_BADGE[f.status ?? ''] ?? 'badge-withdrawn'}>
                          {STATUS_LABELS[f.status ?? ''] ?? f.status}
                        </span>
                      ) : (
                        <span className="text-xs text-td-muted">尚未建立</span>
                      )}
                    </td>
                    <td>
                      {f.exists && !f.restricted ? (
                        f.hasAttachments ? (
                          <span className="badge-approved">已附憑證</span>
                        ) : (
                          <span className="badge-returned">憑證待補</span>
                        )
                      ) : (
                        <span className="text-xs text-td-muted">—</span>
                      )}
                    </td>
                    <td className="text-right">
                      {f.exists && !f.restricted && f.href ? (
                        <Link
                          href={f.href}
                          className="inline-flex h-8 items-center rounded-md border border-td-border-strong bg-white px-2.5 text-xs font-semibold text-td-blue-dark hover:bg-td-subtle"
                        >
                          檢視單據
                        </Link>
                      ) : (
                        <span className="text-xs text-td-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
