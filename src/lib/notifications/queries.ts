import { and, count, desc, eq } from 'drizzle-orm';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getDb } from '@/lib/db';
import { notifications } from '@/lib/db/schema';

export type NotificationRow = {
  id: string;
  type: string;
  formType: string;
  caseNumber: string;
  message: string;
  isRead: boolean;
  formId: string;
  createdAt: string;
};

export type NotificationPageResult = {
  items: NotificationRow[];
  totalCount: number;
  unreadCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

const DEFAULT_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 100;

function mapRow(n: {
  id: string;
  type: string;
  formType: string;
  caseNumber: string;
  message: string;
  isRead: boolean;
  formId: string;
  createdAt: Date | string;
}): NotificationRow {
  return {
    id: n.id,
    type: n.type,
    formType: n.formType,
    caseNumber: n.caseNumber,
    message: n.message,
    isRead: n.isRead,
    formId: n.formId,
    createdAt: n.createdAt instanceof Date ? n.createdAt.toISOString() : String(n.createdAt),
  };
}

export async function getMyNotifications(limit = MAX_PAGE_SIZE): Promise<NotificationRow[]> {
  const employee = await getCurrentEmployee();
  if (!employee) return [];
  const db = getDb();
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || DEFAULT_PAGE_SIZE, 1), 200);
  const rows = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      formType: notifications.formType,
      caseNumber: notifications.caseNumber,
      message: notifications.message,
      isRead: notifications.isRead,
      formId: notifications.formId,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(eq(notifications.recipientEmployeeId, employee.id))
    .orderBy(desc(notifications.createdAt))
    .limit(safeLimit);
  return rows.map(mapRow);
}

/** ISS-043: 伺服器端分頁查詢個人通知，避免無上限一次拉取全部歷史紀錄 */
export async function getMyNotificationsPage(input?: {
  page?: number;
  pageSize?: number;
}): Promise<NotificationPageResult> {
  const employee = await getCurrentEmployee();
  const pageSize = Math.min(
    Math.max(Math.trunc(input?.pageSize ?? DEFAULT_PAGE_SIZE) || DEFAULT_PAGE_SIZE, 10),
    MAX_PAGE_SIZE,
  );
  if (!employee) {
    return { items: [], totalCount: 0, unreadCount: 0, page: 1, pageSize, totalPages: 1 };
  }

  const db = getDb();
  const [[totalRes], [unreadRes]] = await Promise.all([
    db
      .select({ n: count() })
      .from(notifications)
      .where(eq(notifications.recipientEmployeeId, employee.id)),
    db
      .select({ n: count() })
      .from(notifications)
      .where(
        and(eq(notifications.recipientEmployeeId, employee.id), eq(notifications.isRead, false)),
      ),
  ]);

  const totalCount = totalRes?.n ?? 0;
  const unreadCount = unreadRes?.n ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const requestedPage = Math.max(1, Math.trunc(input?.page ?? 1) || 1);
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const rows = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      formType: notifications.formType,
      caseNumber: notifications.caseNumber,
      message: notifications.message,
      isRead: notifications.isRead,
      formId: notifications.formId,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(eq(notifications.recipientEmployeeId, employee.id))
    .orderBy(desc(notifications.createdAt))
    .limit(pageSize)
    .offset(offset);

  return {
    items: rows.map(mapRow),
    totalCount,
    unreadCount,
    page,
    pageSize,
    totalPages,
  };
}

export async function getUnreadNotificationCount(): Promise<number> {
  const employee = await getCurrentEmployee();
  if (!employee) return 0;
  const db = getDb();
  const [res] = await db
    .select({ n: count() })
    .from(notifications)
    .where(
      and(eq(notifications.recipientEmployeeId, employee.id), eq(notifications.isRead, false)),
    );
  return res?.n ?? 0;
}
