import Link from 'next/link';
import { resolveLauncherHref } from '@/lib/ai-chat/launcher-events';
import { getMyNotifications } from '@/lib/notifications/queries';
import { MarkAllReadButton, MarkReadButton } from './notification-actions';

export default async function NotificationsPage() {
  const notifications = await getMyNotifications();
  const unreadCount = notifications.filter((n) => !n.isRead).length;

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
          <span className="badge-withdrawn">共 {notifications.length} 則</span>
        </div>

        <div className="flex items-center gap-2">
          <MarkAllReadButton unreadCount={unreadCount} />
          <Link href="/applications" className="btn-secondary !min-h-8 !px-3 !py-1 text-xs">
            返回簽核與單據
          </Link>
        </div>
      </div>

      <main className="page-shell max-w-4xl space-y-4">
        {notifications.length === 0 ? (
          <div className="card !py-10 text-center text-xs text-td-muted">
            目前沒有任何通知紀錄。
          </div>
        ) : (
          <>
            {/* Mobile Notification Card List (< 768px) */}
            <div className="space-y-2.5 md:hidden">
              {notifications.map((n) => {
                const href = resolveLauncherHref(n.formType, n.formId, n.message);
                return (
                  <article
                    key={`mob-notif-${n.id}`}
                    className={`rounded-card border p-3.5 shadow-card ${
                      n.isRead
                        ? 'border-td-border bg-white'
                        : 'border-td-blue/40 bg-td-blue-light/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        {n.isRead ? (
                          <span className="badge-withdrawn shrink-0">已讀</span>
                        ) : (
                          <span className="badge-pending shrink-0">未讀</span>
                        )}
                        <Link href={href} className="mono-case truncate hover:underline">
                          {n.caseNumber}
                        </Link>
                      </div>
                      {!n.isRead && <MarkReadButton notificationId={n.id} />}
                    </div>
                    <Link
                      href={href}
                      className={`mt-2 block text-sm leading-5 hover:text-td-blue ${
                        n.isRead ? 'text-td-muted' : 'font-medium text-td-blue-dark'
                      }`}
                    >
                      {n.message}
                    </Link>
                  </article>
                );
              })}
            </div>

            {/* Desktop Notification Table (>= 768px) */}
            <div className="erp-table-wrap hidden md:block">
            <table className="erp-table">
              <thead>
                <tr>
                  <th className="w-24">狀態</th>
                  <th className="w-40">關聯單號</th>
                  <th>通知內容</th>
                  <th className="w-28 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {notifications.map((n) => {
                  const href = resolveLauncherHref(n.formType, n.formId, n.message);
                  return (
                    <tr
                      key={n.id}
                      className={n.isRead ? '' : 'bg-td-blue-light/35'}
                    >
                      <td>
                        {n.isRead ? (
                          <span className="badge-withdrawn">已讀</span>
                        ) : (
                          <span className="badge-pending">未讀</span>
                        )}
                      </td>
                      <td>
                        <Link href={href} className="mono-case hover:underline">
                          {n.caseNumber}
                        </Link>
                      </td>
                      <td>
                        <Link
                          href={href}
                          className={`text-sm hover:text-td-blue ${
                            n.isRead ? 'text-td-muted' : 'font-medium text-td-blue-dark'
                          }`}
                        >
                          {n.message}
                        </Link>
                      </td>
                      <td className="text-right">
                        {!n.isRead ? (
                          <MarkReadButton notificationId={n.id} />
                        ) : (
                          <span className="text-xs text-td-muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
