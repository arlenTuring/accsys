'use client';

import { useState } from 'react';
import { confirmDialog } from '@/app/components/dialog';
import { createLevelAction, deleteLevelAction, updateLevelAction } from '@/lib/admin/org/actions';
import type { OrgLevelRow } from '@/lib/admin/org/queries';
import { ActionMessage, InUseNote, Section, dangerBtn, smallBtn, smallInput, useOrgAction } from '../org-ui';

type LevelEditState = { name: string; rank: string; approvalLimit: string };

export function LevelsManager({ levels, inUse }: { levels: OrgLevelRow[]; inUse: Record<string, string[]> }) {
  const { pending, msg, run } = useOrgAction();
  const [edits, setEdits] = useState<Record<string, LevelEditState>>({});
  const [draft, setDraft] = useState({ code: '', name: '', rank: '', approvalLimit: '' });

  const initialFor = (l: OrgLevelRow): LevelEditState => ({
    name: l.name,
    rank: String(l.rank),
    approvalLimit: l.approvalLimit != null ? String(l.approvalLimit) : '',
  });
  const value = (l: OrgLevelRow) => edits[l.id] ?? initialFor(l);
  const change = (l: OrgLevelRow, patch: Partial<LevelEditState>) =>
    setEdits((e) => ({ ...e, [l.id]: { ...value(l), ...patch } }));
  const dirty = (l: OrgLevelRow) => {
    const v = edits[l.id];
    const init = initialFor(l);
    return (
      !!v &&
      (v.name !== init.name || v.rank !== init.rank || v.approvalLimit !== init.approvalLimit)
    );
  };
  const forget = (id: string) =>
    setEdits((e) => {
      const next = { ...e };
      delete next[id];
      return next;
    });

  return (
    <div className="space-y-4">
      <ActionMessage msg={msg} />
      <Section
        title="組織層級"
        description="數字越大層級越高；可選填各層級核決金額上限（NT$，留空表示無上限）；代號建立後不可改。"
      >
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-td-muted">
            <tr>
              <th className="py-1">代號</th>
              <th>名稱</th>
              <th className="w-24">高低</th>
              <th className="w-40 text-right pr-2">核決金額上限 (NT$)</th>
              <th>部門數</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {levels.map((l) => {
              const v = value(l);
              return (
                <tr key={l.id} className="border-t border-td-border">
                  <td className="py-2">
                    <span className="mono-case">{l.code}</span>
                  </td>
                  <td className="py-2 pr-2">
                    <input aria-label={`${l.code} 名稱`} className={smallInput} value={v.name} maxLength={30} onChange={(e) => change(l, { name: e.target.value })} />
                  </td>
                  <td className="py-2 pr-2">
                    <input aria-label={`${l.code} 高低`} className={smallInput} type="number" min={1} max={1000} value={v.rank} onChange={(e) => change(l, { rank: e.target.value })} />
                  </td>
                  <td className="py-2 pr-2">
                    <input
                      aria-label={`${l.code} 核決金額上限`}
                      className={`${smallInput} text-right tabular-nums font-mono`}
                      type="number"
                      min={0}
                      placeholder="無上限"
                      value={v.approvalLimit}
                      onChange={(e) => change(l, { approvalLimit: e.target.value })}
                    />
                  </td>
                  <td className="py-2">
                    {l.departmentCount} <InUseNote forms={inUse[l.code]} />
                  </td>
                  <td className="space-x-1 py-2 text-right">
                    {dirty(l) && (
                      <button type="button" className={smallBtn} disabled={pending} onClick={() => run(() => updateLevelAction(l.id, v), '層級已更新', () => forget(l.id))}>
                        儲存
                      </button>
                    )}
                    <button
                      type="button"
                      className={dangerBtn}
                      disabled={pending}
                      onClick={async () => {
                        if (await confirmDialog({ title: `刪除層級「${l.name}」？`, confirmLabel: '刪除', tone: 'danger' })) run(() => deleteLevelAction(l.id), '層級已刪除');
                      }}
                    >
                      刪除
                    </button>
                  </td>
                </tr>
              );
            })}
            {levels.length === 0 && (
              <tr>
                <td colSpan={6} className="py-6 text-center text-td-muted">
                  尚未設定組織層級
                </td>
              </tr>
            )}
          </tbody>
        </table>

        <form
          className="grid gap-2 border-t border-dashed border-td-border pt-4 sm:grid-cols-[1fr_1fr_7rem_11rem_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => createLevelAction(draft), '層級已新增', () => setDraft({ code: '', name: '', rank: '', approvalLimit: '' }));
          }}
        >
          <input aria-label="新層級代號" className={smallInput} placeholder="代號，例如 division" value={draft.code} maxLength={40} onChange={(e) => setDraft({ ...draft, code: e.target.value })} />
          <input aria-label="新層級名稱" className={smallInput} placeholder="名稱，例如 處" value={draft.name} maxLength={30} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input aria-label="新層級高低" className={smallInput} type="number" min={1} max={1000} placeholder="高低" value={draft.rank} onChange={(e) => setDraft({ ...draft, rank: e.target.value })} />
          <input aria-label="新層級核決金額上限" className={`${smallInput} text-right tabular-nums font-mono`} type="number" min={0} placeholder="核決上限（選填）" value={draft.approvalLimit} onChange={(e) => setDraft({ ...draft, approvalLimit: e.target.value })} />
          <button type="submit" className="btn-secondary !py-1.5" disabled={pending}>
            新增層級
          </button>
        </form>
      </Section>
    </div>
  );
}
