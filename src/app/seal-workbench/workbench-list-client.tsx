'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { SimilarResultsNote } from '@/app/components/similar-results-note';
import { filterByKeyword } from '@/lib/case-tracking/keyword';
import type { SealWorkbenchTaskListItem } from '@/lib/seal-fulfillment/service';
import { formatTaipeiDateTime } from '@/lib/taipei-date';

function fmtTime(iso: string | null): string {
  if (!iso) return '—';
  return formatTaipeiDateTime(iso, 'short') || iso;
}

export function WorkbenchListClient({
  tasks,
  texts,
  currentEmployeeId,
}: {
  tasks: SealWorkbenchTaskListItem[];
  /** 各單據的表單內容文字（廠商、預算來源…），以單據 id 為鍵。 */
  texts: Record<string, string[]>;
  currentEmployeeId: string;
}) {
  const [tab, setTab] = useState<'pending' | 'stamped' | 'all'>('pending');
  const [query, setQuery] = useState('');

  const pendingCount = useMemo(
    () => tasks.filter((t) => t.status === 'pending_stamp').length,
    [tasks],
  );
  const stampedCount = useMemo(
    () => tasks.filter((t) => t.status === 'stamped').length,
    [tasks],
  );

  const { items: filtered, onlySimilar } = useMemo(() => {
    const inTab = tasks.filter(
      (t) => tab === 'all' || t.status === (tab === 'pending' ? 'pending_stamp' : 'stamped')
    );
    return filterByKeyword(inTab, query, (t) => [
      t.caseNumber,
      t.formTitle,
      t.subject,
      t.applicantName,
      t.departmentName,
      ...(texts[t.formId] ?? []),
    ]);
  }, [tasks, texts, tab, query]);

  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-td-border pb-3">
        <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => setTab('pending')}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'pending'
                ? 'bg-td-blue text-white'
                : 'bg-td-subtle text-td-muted hover:text-td-blue-dark'
            }`}
          >
            待我檢查與蓋章（{pendingCount}）
          </button>
          <button
            type="button"
            onClick={() => setTab('stamped')}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'stamped'
                ? 'bg-td-blue text-white'
                : 'bg-td-subtle text-td-muted hover:text-td-blue-dark'
            }`}
          >
            已完成用印／版次管理（{stampedCount}）
          </button>
          <button
            type="button"
            onClick={() => setTab('all')}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'all'
                ? 'bg-td-blue text-white'
                : 'bg-td-subtle text-td-muted hover:text-td-blue-dark'
            }`}
          >
            全部（{tasks.length}）
          </button>
        </div>

        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜尋廠商、預算來源、單號、主旨、申請人…"
          className="w-full rounded-md border border-td-border px-3 py-1.5 text-base md:w-80 md:text-sm"
        />
      </div>

      {onlySimilar && <SimilarResultsNote query={query} />}
      {filtered.length === 0 ? (
        <div className="py-8 text-center text-sm text-td-muted">
          目前此分類沒有符合條件的用印單據。
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="erp-table w-full text-sm">
              <thead>
                <tr className="border-b border-td-border bg-td-subtle text-left text-xs text-td-muted">
                  <th className="px-3 py-2.5">單號／單據類別</th>
                  <th className="px-3 py-2.5">用印主旨與對象</th>
                  <th className="px-3 py-2.5">申請人</th>
                  <th className="px-3 py-2.5">用印狀態與版次</th>
                  <th className="px-3 py-2.5">最近處理時間</th>
                  <th className="px-3 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((t) => (
                  <tr key={t.id} className="border-b border-td-border hover:bg-td-subtle/70">
                    <td className="px-3 py-3 align-top">
                      <div className="mono-case font-semibold text-td-blue-dark">
                        {t.caseNumber}
                      </div>
                      <div className="text-xs text-td-muted">{t.formTitle}</div>
                    </td>
                    <td className="px-3 py-3 align-top">
                      <div className="font-medium text-td-blue-dark">
                        {t.subject || '（詳見申請單與附件）'}
                      </div>
                      <div className="mt-0.5 text-xs text-td-muted">
                        附件 {t.attachmentCount} 份
                        {t.assignedEmployeeId === currentEmployeeId && (
                          <span className="ml-2 rounded bg-td-blue-light px-1.5 py-0.5 text-xs font-medium text-td-blue">
                            指派給我
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3 align-top">
                      <div className="font-medium text-td-blue-dark">
                        {t.applicantCode} {t.applicantName}
                      </div>
                      <div className="text-xs text-td-muted">{t.departmentName}</div>
                    </td>
                    <td className="px-3 py-3 align-top">
                      {t.status === 'pending_stamp' ? (
                        <div className="space-y-1">
                          <span className="badge-pending">AI 已預蓋 · 待確認寄出</span>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <span className="badge-approved">
                            已用印寄出 · 最新 v{t.latestEditionNumber}
                          </span>
                          {t.lastStampedByName && (
                            <div className="text-xs text-td-muted">
                              蓋章人：{t.lastStampedByName}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 align-top font-mono text-xs tabular-nums text-td-muted">
                      {fmtTime(t.lastStampedAt ?? t.createdAt)}
                    </td>
                    <td className="px-3 py-3 text-right align-top whitespace-nowrap space-x-2">
                      <Link href={t.formHref} className="btn-ghost !px-2.5 !py-1.5 text-xs">
                        查看原單據
                      </Link>
                      <Link
                        href={`/seal-workbench/${t.id}`}
                        className={
                          t.status === 'pending_stamp'
                            ? 'btn-primary !px-3 !py-1.5 text-xs'
                            : 'btn-secondary !px-3 !py-1.5 text-xs'
                        }
                      >
                        {t.status === 'pending_stamp'
                          ? '檢查 AI 預蓋並用印'
                          : `重新調整／重送 (v${t.latestEditionNumber + 1})`}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="space-y-3 md:hidden">
            {filtered.map((t) => (
              <div
                key={t.id}
                className="rounded-lg border border-td-border bg-white p-3.5 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="mono-case text-xs font-semibold text-td-blue-dark">
                      {t.caseNumber}
                    </p>
                    <p className="text-xs text-td-muted">{t.formTitle}</p>
                  </div>
                  {t.status === 'pending_stamp' ? (
                    <span className="badge-pending">待確認用印</span>
                  ) : (
                    <span className="badge-approved">已用印 v{t.latestEditionNumber}</span>
                  )}
                </div>
                <p className="text-sm font-medium text-td-blue-dark">
                  {t.subject || '（詳見附件）'}
                </p>
                <p className="text-xs text-td-muted">
                  申請人：{t.applicantCode} {t.applicantName}（{t.departmentName}）· 附件{' '}
                  {t.attachmentCount} 份
                </p>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <Link href={t.formHref} className="btn-secondary !px-3 !py-1.5 text-xs">
                    原單據
                  </Link>
                  <Link
                    href={`/seal-workbench/${t.id}`}
                    className={
                      t.status === 'pending_stamp'
                        ? 'btn-primary !px-3 !py-1.5 text-xs'
                        : 'btn-secondary !px-3 !py-1.5 text-xs'
                    }
                  >
                    {t.status === 'pending_stamp'
                      ? '檢查並用印寄出'
                      : `調整重蓋 v${t.latestEditionNumber + 1}`}
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
