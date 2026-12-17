'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

type Result = { ok: true } | { ok: false; error: string };

/** Approve / return panel for the current approver; the server actions re-check everything. */
export function ApprovalActions({
  formId,
  version,
  onApprove,
  onReturn,
}: {
  formId: string;
  version: number;
  onApprove: (id: string, expectedVersion: number) => Promise<Result>;
  onReturn: (id: string, reason: string, expectedVersion: number) => Promise<Result>;
  nextHref?: string | null;
  nextLabel?: string | null;
}) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<Result>) => {
    setBusy(true);
    setError(null);
    const result = await action();
    setBusy(false);
    if (result.ok) router.refresh();
    else setError(result.error);
  };

  return (
    <section
      id="approval-decision-box"
      className="card border-td-blue/30 bg-td-blue-light/40 max-sm:sticky max-sm:bottom-0 max-sm:z-20 max-sm:-mx-3.5 max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:border-t max-sm:border-td-border max-sm:bg-white/95 max-sm:p-3 max-sm:shadow-[0_-4px_16px_rgba(15,37,68,0.08)] max-sm:backdrop-blur print:hidden"
    >
      <h2 className="mb-2 text-xs font-semibold text-td-blue-dark sm:mb-3 sm:text-sm">您是目前的簽核人</h2>
      {error && <p className="mb-2.5 rounded bg-red-50 px-3 py-2 text-xs text-red-700 sm:text-sm">{error}</p>}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3">
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="退回原因（退回時必填，核准免填）"
          aria-label="退回原因"
          className="order-1 sm:order-2 flex-1 rounded-md border border-td-border-strong bg-white px-3 py-2 text-base text-td-blue-dark placeholder:text-td-faint focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/20 sm:text-sm"
        />
        <div className="order-2 grid grid-cols-2 gap-2.5 sm:contents">
          <button
            type="button"
            onClick={() => run(() => onApprove(formId, version))}
            disabled={busy}
            className="btn min-h-11 bg-status-approved text-white hover:bg-emerald-700 disabled:opacity-50 sm:order-1 sm:min-h-9"
          >
            核准
          </button>
          <button
            type="button"
            onClick={() =>
              reason.trim() === ''
                ? setError('請填寫退回原因')
                : run(() => onReturn(formId, reason, version))
            }
            disabled={busy}
            className="btn min-h-11 border border-red-200 bg-white text-red-700 hover:bg-red-50 sm:order-3 sm:min-h-9"
          >
            退回
          </button>
        </div>
      </div>
    </section>
  );
}
