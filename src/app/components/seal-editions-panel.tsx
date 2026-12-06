'use client';

import { useState } from 'react';
import Link from 'next/link';
import type {
  FormSealEditionsSummary,
  SealEditionFileView,
  SealEditionView,
} from '@/lib/seal-fulfillment/service';
import { formatTaipeiDateTime as formatTaipeiDateTimeBase } from '@/lib/taipei-date';

function formatTaipeiDateTime(iso: string): string {
  return formatTaipeiDateTimeBase(iso) || iso;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const KIND_LABELS: Record<string, string> = {
  applicant: '申請人',
  colleague: '公司同仁',
  external: '指定信箱',
};

export function SealEditionsPanel({
  summary,
  hideWorkbenchLink = false,
}: {
  summary: FormSealEditionsSummary;
  hideWorkbenchLink?: boolean;
}) {
  const [previewTarget, setPreviewTarget] = useState<{
    editionNumber: number;
    file: SealEditionFileView;
  } | null>(null);

  const latestEdition = summary.editions[0]?.editionNumber ?? 0;

  return (
    <section className="card space-y-4 print:hidden" aria-label="公司用印與版次紀錄">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-td-border pb-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-td-blue-dark">
              公司用印與版次寄送紀錄
            </h2>
            {summary.status === 'stamped' ? (
              <span className="badge-approved">
                已完成用印（共 {summary.editions.length} 個版次）
              </span>
            ) : (
              <span className="badge-pending">簽核通過 · 待用印作業</span>
            )}
          </div>
          <p className="text-xs text-td-muted">
            {summary.status === 'stamped'
              ? '以下完整保留每一次用印產出的獨立版次（v1、v2…）、蓋章人員、精確時間與收件對象，申請人與用印管理員雙邊即時同步。'
              : `單據已完成所有主管與董事長簽核，目前由公司用印管理員${
                  summary.assignedOfficerName ? `（${summary.assignedOfficerName}）` : ''
                }檢查 AI 預蓋位置並執行蓋章寄送。`}
          </p>
        </div>

        {summary.canOpenWorkbench && !hideWorkbenchLink && (
          <Link
            href={`/seal-workbench/${summary.taskId}`}
            className={summary.status === 'pending_stamp' ? 'btn-primary !py-1.5 text-xs' : 'btn-secondary !py-1.5 text-xs'}
          >
            {summary.status === 'pending_stamp'
              ? '前往用印工作台檢查並蓋章'
              : '開啟用印工作台（重新調整／產出新版次）'}
          </Link>
        )}
      </div>

      {summary.editions.length === 0 ? (
        <div className="rounded-lg border border-dashed border-td-border bg-[#F8FAFC] px-4 py-5 text-sm text-td-muted">
          尚未產出已用印版次。待用印管理員確認印鑑位置並送出後，正式蓋章 PDF 將自動顯示於此並通知申請人。
        </div>
      ) : (
        <ol className="space-y-3" aria-label="已用印版次清單">
          {summary.editions.map((ed: SealEditionView) => {
            const isLatest = ed.editionNumber === latestEdition;
            return (
              <li
                key={ed.id}
                className={`rounded-lg border p-3.5 transition ${
                  isLatest
                    ? 'border-emerald-200 bg-emerald-50/30'
                    : 'border-td-border bg-[#F8FAFC]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center rounded px-2 py-0.5 font-mono text-xs font-bold ${
                        isLatest
                          ? 'bg-emerald-700 text-white'
                          : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      第 {ed.editionNumber} 版 (v{ed.editionNumber})
                    </span>
                    {isLatest ? (
                      <span className="badge-approved">目前最新版次</span>
                    ) : (
                      <span className="badge-withdrawn">歷史留存版次</span>
                    )}
                    <span className="text-xs font-medium text-td-blue-dark">
                      蓋章人員：{ed.stampedByCode} {ed.stampedByName}
                    </span>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-td-muted">
                    用印時間：{formatTaipeiDateTime(ed.stampedAt)}
                  </span>
                </div>

                {ed.note && (
                  <p className="mt-2 rounded border border-slate-200/80 bg-white px-3 py-1.5 text-xs text-td-blue-dark">
                    <span className="font-semibold text-td-muted">版次說明：</span>
                    {ed.note}
                  </p>
                )}

                {/* Recipients synchronized record */}
                {ed.recipients.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="font-medium text-td-muted">寄送對象：</span>
                    {ed.recipients.map((r) => (
                      <span
                        key={r.id}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-xs text-td-blue-dark"
                        title={`寄送時間：${formatTaipeiDateTime(r.deliveredAt)}${r.recipientEmail ? ` · ${r.recipientEmail}` : ''}`}
                      >
                        <span className="text-[11px] text-td-muted">
                          [{KIND_LABELS[r.recipientKind] ?? '收件人'}]
                        </span>
                        <span className="font-medium">{r.recipientName}</span>
                        {r.recipientEmail && (
                          <span className="font-mono text-[11px] text-td-muted">
                            ({r.recipientEmail})
                          </span>
                        )}
                      </span>
                    ))}
                  </div>
                )}

                {/* Stamped PDF files for this specific edition */}
                <div className="mt-3 space-y-2">
                  {ed.files.map((f) => (
                    <div
                      key={f.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-td-border bg-white px-3 py-2 text-sm"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-td-blue-dark">
                          {f.stampedFileName}
                        </p>
                        <p className="text-xs text-td-muted">
                          原檔：{f.originalFileName} · {formatBytes(f.fileSizeBytes)} · 蓋印{' '}
                          {f.boxCount} 處{f.enablePerforation ? '＋跨頁騎縫章' : ''}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewTarget({ editionNumber: ed.editionNumber, file: f })
                          }
                          className="btn-secondary !px-3 !py-1.5 text-xs"
                        >
                          線上預覽 v{ed.editionNumber}
                        </button>
                        <a
                          href={f.downloadUrl}
                          className={
                            isLatest
                              ? 'btn-primary !px-3 !py-1.5 text-xs'
                              : 'btn-secondary !px-3 !py-1.5 text-xs'
                          }
                        >
                          下載 v{ed.editionNumber} PDF
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {previewTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs md:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={`預覽第 ${previewTarget.editionNumber} 版已用印文件`}
        >
          <div className="flex h-[90dvh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-td-border bg-white shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-td-border bg-[#F8FAFC] px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="badge-approved">
                    第 {previewTarget.editionNumber} 版 (v{previewTarget.editionNumber})
                  </span>
                  <h3 className="truncate text-sm font-semibold text-td-blue-dark">
                    {previewTarget.file.stampedFileName}
                  </h3>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <a
                  href={previewTarget.file.downloadUrl}
                  className="btn-primary !px-3 !py-1.5 text-xs"
                >
                  下載此版次 PDF
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewTarget(null)}
                  className="btn-secondary !px-3 !py-1.5 text-xs"
                >
                  關閉預覽
                </button>
              </div>
            </div>
            <iframe
              src={previewTarget.file.previewUrl}
              title={previewTarget.file.stampedFileName}
              className="h-full w-full flex-1 bg-slate-100"
            />
          </div>
        </div>
      )}
    </section>
  );
}
