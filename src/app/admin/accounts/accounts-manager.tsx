'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { confirmDialog, promptDialog } from '@/app/components/dialog';
import {
  approveLinkRequestAction,
  rejectLinkRequestAction,
  revokeIdentityAction,
  setEmployeeAccessAction,
  setEmployeeRolesAction,
} from '@/lib/admin/accounts/actions';
import type { AccountRow, LinkRequestRow } from '@/lib/admin/accounts/queries';
import type { AccountActionResult } from '@/lib/admin/accounts/service';
import { formatTaipeiDateTime } from '@/lib/taipei-date';
import { dangerBtn, smallBtn, smallInput } from '../org/org-ui';
import { ACCOUNT_ERRORS } from './messages';

const ERRORS = ACCOUNT_ERRORS;

export function AccountsManager({
  currentEmployeeId,
  requests,
  accounts,
  roles,
}: {
  currentEmployeeId: string;
  requests: LinkRequestRow[];
  accounts: AccountRow[];
  roles: { code: string; name: string; isSystem: boolean }[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ error: string } | null>(null);
  const [selection, setSelection] = useState<Record<string, string>>({});

  const run = (action: () => Promise<AccountActionResult>) => {
    setMessage(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) router.refresh();
      else setMessage({ error: result.error });
    });
  };

  const revoke = async (a: AccountRow) => {
    const ok = await confirmDialog({
      title: '撤銷 Google 綁定？',
      message: `撤銷 ${a.name} 的 Google 綁定並登出所有裝置；之後需重新申請綁定才能登入。`,
      confirmLabel: '撤銷綁定',
      tone: 'danger',
    });
    if (ok) run(() => revokeIdentityAction(a.id));
  };
  const disable = async (a: AccountRow) => {
    const reason = await promptDialog({
      title: `停用 ${a.name}？`,
      message: '停用後無法登入，並登出所有裝置。',
      label: '停用原因（必填）',
      maxLength: 200,
      required: true,
      confirmLabel: '停用',
      tone: 'danger',
    });
    if (reason) run(() => setEmployeeAccessAction(a.id, false, reason));
  };

  const unbound = accounts.filter((a) => !a.boundEmail && a.accessEnabled);

  return (
    <div className="space-y-6">
      {message && (
        <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {ERRORS[message.error] ?? '操作失敗。'}
          {message.error === 'reauth_required' && (
            <>
              {' '}
              <a className="font-semibold underline" href="/auth/google?returnTo=/admin/accounts">
                重新登入
              </a>
            </>
          )}
        </p>
      )}

      <section className="card space-y-3">
        <h2 className="text-base font-semibold text-td-blue-dark">待處理的 Google 帳號（{requests.length}）</h2>
        {requests.length === 0 ? (
          <p className="text-sm text-td-muted">目前沒有申請。</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-td-muted">
              <tr>
                <th className="py-1">Google 帳號</th>
                <th>狀態</th>
                <th>綁定到員工</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {requests.map((r) => {
                const chosen = selection[r.id] ?? r.suggestedEmployeeId ?? '';
                return (
                  <tr key={r.id} className="border-t border-td-border align-top">
                    <td className="py-2">
                      <div>{r.email}</div>
                      <div className="text-xs text-td-muted">
                        {r.displayName ?? '—'} · 嘗試 {r.attemptCount} 次 ·{' '}
                        {formatTaipeiDateTime(r.lastAttemptAt)}
                      </div>
                      {r.conflictReason && (
                        <div className="mt-1 text-xs font-medium text-red-700">
                          警告：此電子郵件已綁定到另一個 Google 帳號（可能是信箱被重新指派），請先確認本人身分。
                        </div>
                      )}
                    </td>
                    <td className="py-2">{r.status === 'pending' ? <span className="badge-pending">待核准</span> : <span className="badge-withdrawn">已拒絕</span>}</td>
                    <td className="py-2">
                      <select
                        className={smallInput}
                        aria-label={`${r.email} 綁定到員工`}
                        value={chosen}
                        onChange={(e) => setSelection((s) => ({ ...s, [r.id]: e.target.value }))}
                      >
                        <option value="">選擇員工…</option>
                        {unbound
                          .filter((a) => a.id !== currentEmployeeId)
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.employeeCode} {a.name}（{a.departmentName}）
                              {a.id === r.suggestedEmployeeId ? ' ← 員工資料信箱相同' : ''}
                            </option>
                          ))}
                      </select>
                    </td>
                    <td className="space-x-1.5 whitespace-nowrap py-2 pl-2 text-right">
                      <button type="button" disabled={pending || !chosen} onClick={() => run(() => approveLinkRequestAction(r.id, chosen))} className={smallBtn}>
                        核准綁定
                      </button>
                      {r.status === 'pending' && (
                        <button type="button" disabled={pending} onClick={() => run(() => rejectLinkRequestAction(r.id))} className={dangerBtn}>
                          拒絕
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="card space-y-3">
        <h2 className="text-base font-semibold text-td-blue-dark">員工帳號（{accounts.length}）</h2>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-td-muted">
            <tr>
              <th className="py-1">員工</th>
              <th>Google 綁定</th>
              <th>角色</th>
              <th>狀態</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {accounts.map((a) => {
              const self = a.id === currentEmployeeId;
              return (
                <tr key={a.id} className="border-t border-td-border">
                  <td className="py-2">
                    {a.employeeCode} {a.name}
                    <div className="text-xs text-td-muted">{a.departmentName}</div>
                  </td>
                  <td className="py-2">{a.boundEmail ?? <span className="text-td-muted">未綁定</span>}</td>
                  <td className="py-2">
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`${a.name} 的複數權限角色`}>
                      {roles.map((r) => {
                        const held = a.roles.includes(r.code);
                        const lockedSelfAdmin = self && r.code === 'admin' && held;
                        const toggle = () => {
                          if (r.code === 'staff') {
                            run(() => setEmployeeRolesAction(a.id, ['staff'], a.roles));
                            return;
                          }
                          const next = held
                            ? a.roles.filter((c) => c !== r.code)
                            : [...a.roles.filter((c) => c !== 'staff'), r.code];
                          run(() => setEmployeeRolesAction(a.id, next.length > 0 ? next : ['staff'], a.roles));
                        };
                        return (
                          <button
                            key={r.code}
                            type="button"
                            disabled={pending || lockedSelfAdmin || (self && r.code === 'staff' && a.roles.includes('admin'))}
                            onClick={toggle}
                            aria-pressed={held}
                            title={
                              lockedSelfAdmin
                                ? '不可移除自己的系統管理員角色'
                                : held
                                  ? `點擊取消「${r.name}」角色`
                                  : `點擊賦予「${r.name}」角色（支援複數角色並存）`
                            }
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium transition ${
                              held
                                ? r.code === 'admin'
                                  ? 'border border-blue-300 bg-td-blue-light text-td-blue'
                                  : r.code === 'finance'
                                    ? 'border border-emerald-300 bg-emerald-50 text-emerald-800'
                                    : r.code === 'seal_custodian'
                                      ? 'border border-rose-300 bg-rose-50 text-rose-800'
                                      : 'border border-td-border-strong bg-td-line text-td-blue-dark'
                                : 'border border-dashed border-td-border-strong bg-white text-td-muted hover:border-td-blue hover:text-td-blue'
                            } disabled:cursor-not-allowed disabled:opacity-60`}
                          >
                            <span>{held ? '✓' : '+'}</span>
                            <span>{r.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </td>
                  <td className="py-2">
                    {a.accessEnabled ? <span className="badge-approved">啟用</span> : <span className="text-red-700">停用（{a.disabledReason}）</span>}
                  </td>
                  <td className="space-x-1.5 whitespace-nowrap py-2 pl-2 text-right">
                    {!self && a.boundEmail && (
                      <button type="button" disabled={pending} onClick={() => revoke(a)} className={smallBtn}>
                        撤銷綁定
                      </button>
                    )}
                    {!self &&
                      (a.accessEnabled ? (
                        <button type="button" disabled={pending} onClick={() => disable(a)} className={dangerBtn}>
                          停用
                        </button>
                      ) : (
                        <button type="button" disabled={pending} onClick={() => run(() => setEmployeeAccessAction(a.id, true))} className={smallBtn}>
                          啟用
                        </button>
                      ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}
