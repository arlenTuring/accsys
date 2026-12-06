import { IconCheck } from '@/app/components/ui-icons';
import {
  getApprovalTimeline,
  type TimelineNode,
  type TimelineNodeState,
} from '@/lib/approval/timeline';
import type { FormType } from '@/lib/procurement/form-registry';
import {
  SIGNATURE_PRINT_HEIGHT_MM,
  SIGNATURE_PRINT_MAX_WIDTH_MM,
} from '@/lib/signatures/constants';

const HEADLINE: Record<string, string> = {
  pending_approval: '簽核中',
  approved: '簽核完成',
  returned: '已退回',
  withdrawn: '已撤回',
};

const HEADLINE_BADGE: Record<string, string> = {
  pending_approval: 'badge-pending',
  approved: 'badge-approved',
  returned: 'badge-returned',
  withdrawn: 'badge-withdrawn',
};

const STATE: Record<
  TimelineNodeState,
  {
    text: string;
    cardClass: string;
    badgeClass: string;
    printTextClass: string;
  }
> = {
  approved: {
    text: '已核准',
    cardClass: 'border-[#A7F3D0] bg-[#ECFDF5]/45',
    badgeClass: 'badge-approved',
    printTextClass: 'text-[#047857]',
  },
  returned: {
    text: '已退回',
    cardClass: 'border-[#FDE68A] bg-[#FFFBEB]/70',
    badgeClass: 'badge-returned',
    printTextClass: 'text-[#B45309]',
  },
  current: {
    text: '目前關卡',
    cardClass: 'border-td-blue bg-td-blue-light/55 ring-1 ring-inset ring-td-blue/20',
    badgeClass: 'badge-pending',
    printTextClass: 'text-td-blue',
  },
  waiting: {
    text: '待簽核',
    cardClass: 'border-td-border bg-white',
    badgeClass: 'badge-withdrawn',
    printTextClass: 'text-td-muted',
  },
  auto_approved: {
    text: '系統代簽',
    cardClass: 'border-slate-200 bg-[#F8FAFC]',
    badgeClass: 'badge-withdrawn',
    printTextClass: 'text-slate-600',
  },
  skipped: {
    text: '略過',
    cardClass: 'border-slate-200 bg-[#F8FAFC] opacity-75',
    badgeClass: 'badge-withdrawn',
    printTextClass: 'text-td-muted',
  },
};

const timeFmt = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const when = (iso: string | null) => (iso ? timeFmt.format(new Date(iso)) : null);

function StepCard({
  stepTag,
  roleLabel,
  personName,
  state,
  time,
  detail,
  note,
  signatureDataUrl,
}: {
  stepTag: string;
  roleLabel: string;
  personName: string;
  state: TimelineNodeState | 'applicant';
  time: string | null;
  detail?: string | null;
  note?: string | null;
  signatureDataUrl?: string | null;
}) {
  const isApplicant = state === 'applicant';
  const s = isApplicant ? null : STATE[state];

  return (
    <li
      className={`flex flex-col justify-between gap-2 rounded-md border p-3 transition-colors ${
        s ? s.cardClass : 'border-slate-200 bg-[#F8FAFC]'
      }`}
    >
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[11px] font-semibold text-td-muted">{stepTag}</span>
          {isApplicant ? (
            <span className="badge-pending">送出申請</span>
          ) : (
            <span className={s!.badgeClass}>
              {state === 'approved' && <IconCheck className="h-3 w-3" />}
              {s!.text}
            </span>
          )}
        </div>

        <div>
          <p className="truncate text-xs text-td-muted" title={roleLabel}>
            {roleLabel}
          </p>
          <p className="mt-0.5 break-words text-sm font-semibold text-td-blue-dark">{personName}</p>
        </div>

        {signatureDataUrl && (
          <div className="flex h-10 items-center rounded border border-slate-200/80 bg-white/90 px-2 py-1">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={signatureDataUrl}
              alt={`${personName} 電子簽章`}
              className="max-h-full max-w-[7.5rem] object-contain mix-blend-multiply"
            />
          </div>
        )}
      </div>

      <div className="space-y-1 border-t border-slate-200/60 pt-1.5">
        <p className="font-mono text-[11px] tabular-nums text-td-muted">{time ?? '尚未簽核'}</p>
        {detail && (
          <p className="whitespace-pre-wrap break-words rounded bg-white/80 px-2 py-1 text-xs font-medium text-[#92400E] ring-1 ring-inset ring-[#FDE68A]">
            意見：{detail}
          </p>
        )}
        {note && <p className="break-words text-xs text-td-muted">{note}</p>}
      </div>
    </li>
  );
}

function Track({
  applicantName,
  applicantSignatureDataUrl,
  submittedAt,
  nodes,
}: {
  applicantName: string;
  applicantSignatureDataUrl?: string | null;
  submittedAt: string | null;
  nodes: TimelineNode[];
}) {
  return (
    <ol className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
      <StepCard
        stepTag="送件"
        roleLabel="申請人"
        personName={applicantName}
        state="applicant"
        time={when(submittedAt)}
        signatureDataUrl={applicantSignatureDataUrl}
      />
      {nodes.map((n, idx) => (
        <StepCard
          key={n.key}
          stepTag={`第 ${idx + 1} 關`}
          roleLabel={
            n.sourceLabel && n.sourceLabel !== n.label
              ? `${n.sourceLabel}・${n.label}`
              : n.label
          }
          personName={
            n.approverName
              ? n.delegatedFromName
                ? `${n.delegatedFromName}（${n.approverName} 代理）`
                : n.approverName
              : '（無簽核人）'
          }
          state={n.state}
          time={when(n.actedAt)}
          detail={n.state === 'returned' || n.state === 'approved' ? n.comment : null}
          note={n.systemNote}
          signatureDataUrl={n.signatureDataUrl}
        />
      ))}
    </ol>
  );
}

/** Enterprise segmented approval stepper + structured sign-off audit table (print-safe). */
export async function ApprovalTimeline({
  formType,
  formId,
}: {
  formType: FormType;
  formId: string;
}) {
  const data = await getApprovalTimeline(formType, formId);
  if (!data) return null;
  const th =
    'border border-td-border bg-[#F8FAFC] px-2.5 py-1.5 text-left text-xs font-semibold text-td-blue-dark';
  const td = 'border border-td-border px-2.5 py-1.5 text-xs text-td-blue-dark align-middle';

  const approvedCount = data.nodes.filter(
    (n) => n.state === 'approved' || n.state === 'auto_approved',
  ).length;

  const sigBoxStyle = {
    maxWidth: `${SIGNATURE_PRINT_MAX_WIDTH_MM}mm`,
    height: `${SIGNATURE_PRINT_HEIGHT_MM}mm`,
  };

  const approvedSeals = data.approvedCompanySeals ?? [];

  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-td-blue-dark">簽核流程與稽核紀錄</h2>
          <span className={HEADLINE_BADGE[data.formStatus] ?? 'badge-withdrawn'}>
            {HEADLINE[data.formStatus] ?? data.formStatus}
          </span>
        </div>
        {data.nodes.length > 0 && (
          <span className="font-mono text-xs tabular-nums text-td-muted">
            進度 {approvedCount}/{data.nodes.length} 關
          </span>
        )}
      </div>

      {data.nodes.length === 0 ? (
        <p className="text-sm text-td-muted">
          {data.formStatus === 'approved'
            ? '此表單不需簽核（已自動核准）。'
            : '目前沒有簽核關卡。'}
        </p>
      ) : (
        <>
          <div className="print:hidden">
            <Track
              applicantName={data.applicantName}
              applicantSignatureDataUrl={data.applicantSignatureDataUrl}
              submittedAt={data.submittedAt}
              nodes={data.nodes}
            />
          </div>

          {/* Detailed Approval Record Table (always included in print, also visible as structured sign-off record) */}
          <div className="overflow-x-auto print:mt-1.5">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={`${th} w-16 text-center`}>關卡</th>
                  <th className={th}>簽核單位／職責</th>
                  <th className={th}>簽核人員</th>
                  <th className={`${th} w-36 text-center`}>手寫簽章</th>
                  <th className={`${th} w-24 text-center`}>簽核結果</th>
                  <th className={`${th} w-36`}>簽核時間</th>
                  <th className={th}>簽核意見／備註</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className={`${td} text-center font-mono text-td-muted`}>送件</td>
                  <td className={td}>申請人送出</td>
                  <td className={`${td} font-semibold`}>{data.applicantName}</td>
                  <td className={`${td} text-center`}>
                    {data.applicantSignatureDataUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={data.applicantSignatureDataUrl}
                        alt={`${data.applicantName} 簽章`}
                        style={sigBoxStyle}
                        className="mx-auto block object-contain mix-blend-multiply"
                      />
                    ) : (
                      <span className="text-td-muted">—</span>
                    )}
                  </td>
                  <td className={`${td} text-center font-medium text-td-blue`}>送出申請</td>
                  <td className={`${td} font-mono tabular-nums text-td-muted`}>
                    {when(data.submittedAt) ?? '—'}
                  </td>
                  <td className={`${td} text-td-muted`}>—</td>
                </tr>
                {data.nodes.map((n, idx) => {
                  const s = STATE[n.state];
                  const roleTitle =
                    n.sourceLabel && n.sourceLabel !== n.label
                      ? `${n.sourceLabel}・${n.label}`
                      : n.label;
                  const personName = n.approverName
                    ? n.delegatedFromName
                      ? `${n.delegatedFromName}（由 ${n.approverName} 代理）`
                      : n.approverName
                    : '（無簽核人）';
                  const noteText =
                    [n.comment, n.systemNote].filter(Boolean).join(' · ') || '—';

                  return (
                    <tr key={n.key}>
                      <td className={`${td} text-center font-mono text-td-muted`}>
                        第 {idx + 1} 關
                      </td>
                      <td className={td}>{roleTitle}</td>
                      <td className={`${td} font-semibold`}>{personName}</td>
                      <td className={`${td} text-center`}>
                        {n.signatureDataUrl ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={n.signatureDataUrl}
                            alt={`${personName} 簽章`}
                            style={sigBoxStyle}
                            className="mx-auto block object-contain mix-blend-multiply"
                          />
                        ) : (
                          <span className="text-td-muted">—</span>
                        )}
                      </td>
                      <td className={`${td} text-center font-semibold ${s.printTextClass}`}>
                        {s.text}
                      </td>
                      <td className={`${td} font-mono tabular-nums text-td-muted`}>
                        {when(n.actedAt) ?? '—'}
                      </td>
                      <td className={`${td} whitespace-pre-wrap`}>{noteText}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Auto-stamped Company Seal Box when form is fully approved */}
      {data.formStatus === 'approved' && approvedSeals.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-td-border bg-white px-4 py-3 print:mt-2">
          <div>
            <p className="text-xs font-semibold text-td-blue-dark">公司核准用印欄</p>
            <p className="mt-0.5 text-[11px] text-td-muted">
              本單據已完成簽核核准，依公司印鑑設定按 1:1 實體公釐比例自動套印。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            {approvedSeals.map((seal) => (
              <div key={seal.id} className="flex flex-col items-center gap-1">
                <div
                  style={{
                    width: `${seal.widthMm}mm`,
                    height: `${seal.heightMm}mm`,
                  }}
                  className="flex items-center justify-center"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={seal.imageDataUrl}
                    alt={seal.name}
                    className="h-full w-full object-contain mix-blend-multiply"
                  />
                </div>
                <span className="font-mono text-[10px] text-td-muted">
                  {seal.name}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {data.previousRounds.length > 0 && (
        <details className="rounded-md border border-td-border bg-[#F8FAFC] px-4 py-3 print:hidden">
          <summary className="cursor-pointer text-xs font-semibold text-td-blue-dark">
            先前的送出紀錄（{data.previousRounds.length} 次）
          </summary>
          <div className="mt-3 space-y-4">
            {[...data.previousRounds].reverse().map((r) => (
              <div key={r.endedAt}>
                <p className="mb-2 font-mono text-xs text-td-muted">
                  {when(r.submittedAt) ?? '—'} 送出 · {when(r.endedAt)} 重新送出
                </p>
                <Track
                  applicantName={data.applicantName}
                  submittedAt={r.submittedAt}
                  nodes={r.nodes}
                />
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
