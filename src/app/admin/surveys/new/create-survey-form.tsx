'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createSurveyAction } from '@/lib/surveys/actions';

/** ISS-050: 僅在使用者確認後建立問卷草稿 */
export function CreateSurveyForm() {
  const router = useRouter();
  const [title, setTitle] = useState('未命名問卷');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onCreate() {
    setBusy(true);
    setError(null);
    const result = await createSurveyAction({
      title: title.trim() || '未命名問卷',
      description: '',
    });
    setBusy(false);
    if (!result.ok) {
      setError('error' in result ? String(result.error) : '建立失敗');
      return;
    }
    router.replace(`/admin/surveys/${result.survey.id}/edit`);
  }

  return (
    <section className="card max-w-lg space-y-3">
      <label className="block text-sm font-medium text-td-ink">
        問卷標題
        <input
          className="mt-1 w-full rounded-lg border border-td-border-strong px-3 py-2 text-sm"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
        />
      </label>
      {error ? <p className="text-sm text-rose-700">{error}</p> : null}
      <div className="flex gap-2">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void onCreate()}>
          {busy ? '建立中…' : '建立草稿並編輯'}
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={() => router.push('/admin/surveys')}
        >
          取消
        </button>
      </div>
    </section>
  );
}
