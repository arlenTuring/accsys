'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { confirmDialog } from '@/app/components/dialog';
import { deleteDraftSurveyAction } from '@/lib/surveys/actions';

export function SurveyDeleteDraftButton(props: {
  surveyId: string;
  title: string;
  redirectAfter?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-1">
      <button
        type="button"
        className="rounded-md border border-rose-300 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-50 disabled:opacity-50"
        disabled={pending}
        onClick={async () => {
          const ok = await confirmDialog({
            title: '刪除草稿問卷？',
            message: `確定永久刪除草稿問卷「${props.title}」？刪除後題目與附件無法復原。`,
            confirmLabel: '確認刪除',
            tone: 'danger',
          });
          if (!ok) return;
          start(async () => {
            setError(null);
            const res = await deleteDraftSurveyAction(props.surveyId);
            if (!res.ok) {
              setError(String(res.error));
            } else if (props.redirectAfter) {
              router.push(props.redirectAfter);
              router.refresh();
            } else {
              router.refresh();
            }
          });
        }}
      >
        {pending ? '刪除中…' : '刪除草稿'}
      </button>
      {error && <p className="text-xs text-rose-700">{error}</p>}
    </div>
  );
}
