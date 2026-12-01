'use client';

import { useState } from 'react';
import { IconUsers } from '@/app/components/ui-icons';
import { DEV_PERSONAS, isDevLoginEnabled } from '@/lib/auth/dev-personas';

export function StageTestingAnd104Banner({
  currentEmployeeCode,
  currentEmployeeName,
}: {
  currentEmployeeCode?: string;
  currentEmployeeName?: string;
}) {
  const [expandedStages, setExpandedStages] = useState(false);
  const devEnabled = isDevLoginEnabled();

  if (!devEnabled) {
    return null;
  }

  return (
    <section>
      <div className="rounded-card border border-td-border bg-white px-3.5 py-2 shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="badge-withdrawn">
              <IconUsers className="h-3.5 w-3.5" />
              測試環境角色切換
            </span>
            <span className="text-td-muted">
              目前登入：
              <strong className="ml-1 font-semibold text-td-blue-dark">
                {currentEmployeeName ?? '使用者'}
                {currentEmployeeCode ? ` (${currentEmployeeCode})` : ''}
              </strong>
            </span>
          </div>
          <button
            type="button"
            onClick={() => setExpandedStages((v) => !v)}
            aria-expanded={expandedStages}
            className="btn-secondary !min-h-7 !px-2.5 !py-1 text-xs"
          >
            {expandedStages ? '收合角色清單' : `切換簽核角色 (${DEV_PERSONAS.length})`}
          </button>
        </div>

        {expandedStages && (
          <div className="mt-2.5 grid gap-2 border-t border-slate-100 pt-2.5 sm:grid-cols-2 lg:grid-cols-5">
            {DEV_PERSONAS.map((p) => {
              const isCurrent = currentEmployeeCode === p.employeeCode;
              return (
                <a
                  key={p.id}
                  href={`/auth/dev?as=${p.id}&returnTo=/applications`}
                  className={`flex flex-col justify-between rounded-md border p-2.5 text-xs transition ${
                    isCurrent
                      ? 'border-td-blue bg-td-blue-light/60 ring-1 ring-td-blue/30'
                      : 'border-td-border bg-white hover:border-[#94A3B8] hover:bg-slate-50'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-medium text-td-muted">
                        {p.stageBadge}
                      </span>
                      {isCurrent && (
                        <span className="badge-pending">目前身分</span>
                      )}
                    </div>
                    <p className="mt-1.5 font-semibold text-td-blue-dark">
                      {p.name}{' '}
                      <span className="font-mono text-xs font-normal text-td-muted">
                        ({p.employeeCode})
                      </span>
                    </p>
                    <p className="text-xs text-td-muted">
                      {p.department} · {p.title}
                    </p>
                  </div>
                </a>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
