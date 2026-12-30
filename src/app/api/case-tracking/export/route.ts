import { NextResponse, type NextRequest } from 'next/server';
import { recordAudit } from '@/lib/audit/record';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { checkRecentAdminAuth } from '@/lib/auth/reauth';
import { buildCaseTrackingWorkbook } from '@/lib/case-tracking/export-workbook';
import { canTrackAllCases, findCaseDocuments } from '@/lib/case-tracking/find-documents';
import { getDb } from '@/lib/db';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';
import { notifyActiveAdminsOfSecurityEvent } from '@/lib/security/admin-alerts';

export const dynamic = 'force-dynamic';

const refuse = (status: number, error: string) =>
  NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'private, no-store' } });

/** The documents 簽核追蹤 shows for the same query string, all of them, as an Excel file. */
export async function GET(request: NextRequest) {
  const employee = await getCurrentEmployee();
  if (!employee) return refuse(401, '請重新登入後再試');
  if (!canTrackAllCases(employee)) return refuse(403, '沒有查閱全公司單據的權限');

  if (employee.role === 'admin' || employee.roles?.includes('admin')) {
    const reauth = checkRecentAdminAuth(employee, {
      returnTo: `/case-tracking${request.nextUrl.search}`,
      actionLabel: '匯出簽核追蹤清單',
    });
    if (!reauth.ok) return NextResponse.redirect(new URL(reauth.reauthUrl, request.nextUrl.origin), 303);
  }

  const rate = await hitRateLimit(`case-tracking-export:${employee.id}`, RATE_LIMITS.adminActionPerEmployee);
  if (!rate.allowed) return refuse(429, '匯出次數過於頻繁，請稍後再試');

  const { items, filters } = await findCaseDocuments(Object.fromEntries(request.nextUrl.searchParams));
  const buffer = await buildCaseTrackingWorkbook(items);

  const db = getDb();
  await recordAudit(db, {
    actorEmployeeId: employee.id,
    action: 'case_tracking.exported',
    entityType: 'form_submissions',
    entityId: null,
    details: { rowCount: items.length, ...filters },
  });
  await notifyActiveAdminsOfSecurityEvent(db, {
    category: 'bulk_export',
    message: `【簽核追蹤匯出警示】${employee.name}（${employee.employeeCode}） 已匯出簽核追蹤清單 Excel（共 ${items.length} 筆單據）。`,
  }).catch(() => {});

  const datePart = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date()).replaceAll('-', '');
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="case-tracking-${datePart}.xlsx"; filename*=UTF-8''${encodeURIComponent(`簽核追蹤-${datePart}.xlsx`)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
