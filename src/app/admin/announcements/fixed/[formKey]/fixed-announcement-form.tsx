'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { saveFixedAnnouncementAction } from '@/lib/announcements/actions';

export function FixedAnnouncementForm(props: { formKey: string; title: string; body: string; version: number | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState(props.title);
  const [body, setBody] = useState(props.body);
  const unchanged = props.version !== null && title === props.title && body === props.body;

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const res = await saveFixedAnnouncementAction(props.formKey, { title, body, expectedVersion: props.version });
          if (!res.ok) setError(res.error);
          else router.refresh();
        });
      }}
    >
      <label className="block space-y-1 text-sm">
        <span className="font-medium">標題</span>
        <input
          className="w-full rounded border px-3 py-2 text-sm"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          maxLength={200}
        />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">內文（純文字，網址會自動變成連結）</span>
        <textarea
          className="min-h-[14rem] w-full rounded border px-3 py-2 text-sm leading-6"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          required
          maxLength={50000}
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-amber-800">
          {error}
        </p>
      )}
      <button type="submit" className="btn-primary text-sm" disabled={pending || unchanged}>
        {pending ? '儲存中…' : unchanged ? '已儲存' : '儲存並套用到表單'}
      </button>
    </form>
  );
}
