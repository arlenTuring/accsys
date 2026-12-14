import Link from 'next/link';
import { PushNotificationControls } from '@/app/components/push-notification-controls';
import { resolveLauncherHref } from '@/lib/ai-chat/launcher-events';
import { getMyNotificationsPage } from '@/lib/notifications/queries';
import { formatTaipeiDateTime } from '@/lib/taipei-date';
import { MarkAllReadButton, MarkReadButton } from './notification-actions';

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string }>;
}) {
  const sp = (await searchParams) ?? {};
  const requestedPage = Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1);
  const { items: notifications, totalCount, unreadCount, page, totalPages } =
    await getMyNotificationsPage({ page: requestedPage, pageSize: 30 });

  return (
    <div className="min-h-full">
      <div className="workspace-topbar">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-base font-semibold tracking-tight text-td-blue-dark">
            個人通知中心
          </h1>
          <span className={unreadCount > 0 ? 'badge-returned' : 'badge-withdrawn'}>
            未讀 {unreadCount} 則
          </span>
          <span className="badge-withdrawn">共 {totalCount} 則</span>
        </div>

        <div className="flex items-center gap-2">
          <MarkAllReadButton unreadCount={unreadCount} />
          <Link href="/applications" className="btn-secondary !min-h-8 !px-3 !py-1 text-xs">
            返回簽核與單據
          </Link>
        </div>
      </div>

      <main className="page-shell max-w-4xl space-y-4">
        <PushNotificationControls variant="full" />

        {notifications.length === 0 ? (
          <div className="card !py-10 text-center text-xs text-td-muted">
            目前沒有任何通知紀錄。
          </div>
        ) : (
          <>
            {/* ISS-043 / ISS-088: 單一響應式 CSS Grid 清單（零重複 <Link> / <MarkReadButton> 節點，且時間採決定性 ASCII 避免 Hydration Mismatch） */}
            <div className="overflow-hidden rounded-card border border-td-border bg-white shadow-card">
              <div className="hidden border-b border-td-border bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-600 md:grid md:grid-cols-[84px_164px_1fr_116px_96px] md:items-center md:gap-3">
                <span>狀態</span>
                <span>關聯單號</span>
                <span>通知內容</span>
                <span>通知時間</span>
                <span className="text-right">操作</span>
              </div>

              <ul className="divide-y divide-td-border">
                {notifications.map((n) => {
                  const href = resolveLauncherHref(n.formType, n.formId, n.message);
                  const createdLabel = formatTaipeiDateTime(n.createdAt, 'short') || '—';
                  return (
                    <li
                      key={n.id}
                      className={`grid grid-cols-[auto_1fr_auto] items-center gap-x-2.5 gap-y-1.5 p-3.5 transition md:grid-cols-[84px_164px_1fr_116px_96px] md:gap-3 md:px-4 md:py-3 ${
                        n.isRead ? 'hover:bg-slate-50/70' : 'bg-td-blue-light/30 hover:bg-td-blue-light/45'
                      }`}
                    >
                      <div className="order-1 flex items-center">
                        {n.isRead ? (
                          <span className="badge-withdrawn shrink-0">已讀</span>
                        ) : (
                          <span className="badge-pending shrink-0">未讀</span>
                        )}
                      </div>

                      <div className="order-2 min-w-0">
                        <Link
                          id={`notif-case-${n.id}`}
                          href={href}
                          className="mono-case block truncate hover:underline"
                        >
                          {n.caseNumber || '—'}
                        </Link>
                      </div>

                      <div className="order-4 col-span-3 min-w-0 md:order-3 md:col-span-1">
                        <Link
                          href={href}
                          className={`block break-words text-sm leading-5 hover:text-td-blue ${
                            n.isRead ? 'text-td-muted' : 'font-medium text-td-blue-dark'
                          }`}
                        >
                          {n.message}
                        </Link>
                      </div>

                      <div className="order-5 col-span-3 font-mono text-xs tabular-nums text-td-muted md:order-4 md:col-span-1">
                        {createdLabel}
                      </div>

                      <div className="order-3 justify-self-end md:order-5">
                        {!n.isRead ? (
                          <MarkReadButton notificationId={n.id} describedById={`notif-case-${n.id}`} />
                        ) : (
                          <span className="hidden text-xs text-td-muted md:inline">—</span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>

            {totalPages > 1 && (
              <nav
                aria-label="通知分頁"
                className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-td-border bg-white px-4 py-2.5 text-xs"
              >
                <span className="text-td-muted">
                  第 <strong className="text-td-blue-dark">{page}</strong> / {totalPages} 頁（共 {totalCount} 則）
                </span>
                <div className="flex items-center gap-2">
                  {page > 1 ? (
                    <Link
                      href={`/notifications?page=${page - 1}`}
                      className="btn-secondary !min-h-7 !px-3 !py-1 text-xs"
                    >
                      ← 上一頁
                    </Link>
                  ) : (
                    <span className="rounded border border-slate-200 px-3 py-1 text-slate-400">
                      ← 上一頁
                    </span>
                  )}
                  {page < totalPages ? (
                    <Link
                      href={`/notifications?page=${page + 1}`}
                      className="btn-secondary !min-h-7 !px-3 !py-1 text-xs"
                    >
                      下一頁 →
                    </Link>
                  ) : (
                    <span className="rounded border border-slate-200 px-3 py-1 text-slate-400">
                      下一頁 →
                    </span>
                  )}
                </div>
              </nav>
            )}
          </>
        )}
      </main>
    </div>
  );
}
