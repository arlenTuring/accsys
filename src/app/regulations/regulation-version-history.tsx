'use client';

import { useState } from 'react';
import type { RegulationVersionItem } from '@/lib/regulations/service';
import { formatTaipeiDateTime } from '@/lib/taipei-date';

function formatRevisionTime(d: Date | string): string {
  return formatTaipeiDateTime(d) || '—';
}

export function RegulationVersionHistory({
  versions,
}: {
  versions: RegulationVersionItem[];
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (versions.length === 0) return null;

  const selectedIndex = selectedId ? versions.findIndex((v) => v.id === selectedId) : -1;
  const selected = selectedIndex >= 0 ? versions[selectedIndex] : null;
  const previous =
    selectedIndex >= 0 && selectedIndex + 1 < versions.length
      ? versions[selectedIndex + 1]
      : null;

  return (
    <section className="card space-y-4 p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-td-border pb-3">
        <div>
          <h2 className="text-sm font-bold text-td-blue-dark">規章修訂與歷史版本紀錄</h2>
          <p className="mt-0.5 text-xs text-td-muted">
            每次修訂皆保留完整條文快照與版次紀錄，點擊任一版次可檢視當時條文及與前一版差異對照。
          </p>
        </div>
        <span className="rounded bg-[#F8FAFC] px-2.5 py-1 text-xs font-medium text-td-muted tabular-nums font-mono">
          共 {versions.length} 版紀錄
        </span>
      </div>

      <div className="divide-y divide-td-border rounded-lg border border-td-border bg-white">
        {versions.map((ver, idx) => {
          const isOpen = ver.id === selectedId;
          const isCurrent = idx === 0;
          return (
            <div key={ver.id} className="px-4 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-td-blue-light px-2 py-0.5 text-xs font-semibold text-td-blue tabular-nums font-mono">
                    Rev #{ver.revisionNumber} · v{ver.versionLabel || '1.0'}
                  </span>
                  {isCurrent && (
                    <span className="badge-approved">目前最新</span>
                  )}
                  <span className="font-medium text-td-blue-dark">{ver.title}</span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-td-muted">
                  <span>生效日：{ver.effectiveDate || '—'}</span>
                  <span>修訂人：{ver.authorName || '系統匯入'}</span>
                  <span className="tabular-nums font-mono">{formatRevisionTime(ver.createdAt)}</span>
                  <button
                    type="button"
                    className="btn-secondary !px-2.5 !py-1 text-xs"
                    onClick={() => setSelectedId(isOpen ? null : ver.id)}
                  >
                    {isOpen ? '收合內容' : '檢視快照／對照'}
                  </button>
                </div>
              </div>

              {isOpen && selected && (
                <div className="mt-3 space-y-3 rounded-lg border border-td-border bg-[#F8FAFC] p-4">
                  {previous ? (
                    <div className="grid gap-3 md:grid-cols-2">
                      <div className="space-y-1.5">
                        <div className="text-xs font-semibold text-td-muted">
                          前一版（Rev #{previous.revisionNumber} · v{previous.versionLabel || '1.0'}）
                        </div>
                        <div className="max-h-72 overflow-y-auto rounded border border-td-border bg-white p-3 text-xs leading-relaxed text-slate-700 whitespace-pre-wrap">
                          {previous.body}
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <div className="text-xs font-semibold text-td-blue-dark">
                          此版本（Rev #{selected.revisionNumber} · v{selected.versionLabel || '1.0'}）
                        </div>
                        <div className="max-h-72 overflow-y-auto rounded border border-blue-200 bg-white p-3 text-xs leading-relaxed text-slate-800 whitespace-pre-wrap">
                          {selected.body}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-td-blue-dark">
                        初始版本條文快照（Rev #{selected.revisionNumber} · v{selected.versionLabel || '1.0'}）
                      </div>
                      <div className="max-h-72 overflow-y-auto rounded border border-td-border bg-white p-3 text-xs leading-relaxed text-slate-800 whitespace-pre-wrap">
                        {selected.body}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
