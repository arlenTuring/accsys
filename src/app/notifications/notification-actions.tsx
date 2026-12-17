'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  markAllNotificationsRead,
  markNotificationRead,
} from '@/lib/notifications/actions';

export function MarkReadButton({
  notificationId,
  describedById,
}: {
  notificationId: string;
  describedById?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  return (
    <button
      type="button"
      disabled={busy}
      aria-describedby={describedById}
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        try {
          await markNotificationRead(notificationId);
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
      className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-md border border-td-border-strong bg-white px-2.5 text-xs font-semibold text-td-blue-dark transition hover:border-td-hover hover:bg-td-subtle disabled:opacity-50"
    >
      {busy ? '處理中…' : '標示已讀'}
    </button>
  );
}

export function MarkAllReadButton({ unreadCount }: { unreadCount: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  if (unreadCount <= 0) return null;

  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        try {
          await markAllNotificationsRead();
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
      className="btn-secondary !min-h-8 !px-3 !py-1 text-xs"
    >
      {busy ? '標示中…' : `全部標示已讀 (${unreadCount})`}
    </button>
  );
}
