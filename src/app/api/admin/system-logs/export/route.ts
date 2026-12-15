import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { actionLabel, entityTypeLabel, formatLogTime } from '@/lib/admin/system-logs/queries';
import { recordAudit } from '@/lib/audit/record';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { checkRecentAdminAuth } from '@/lib/auth/reauth';
import { hasPermission } from '@/lib/authz/permissions';
import { getDb } from '@/lib/db';
import { auditEvents, employees } from '@/lib/db/schema';
import { hitRateLimit, RATE_LIMITS } from '@/lib/rate-limit';
import { notifyActiveAdminsOfSecurityEvent } from '@/lib/security/admin-alerts';

export const dynamic = 'force-dynamic';

function csvCell(raw: unknown): string {
  const str = raw == null ? '' : String(raw).replace(/\r?\n/g, ' ');
  const safe = /^[=+\-@\t]/.test(str) ? `'${str}` : str;
  return `"${safe.replaceAll('"', '""')}"`;
}

export async function GET(request: NextRequest) {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return NextResponse.json(
      { error: 'unauthenticated' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (!hasPermission(employee.permissions, 'audit.read')) {
    return NextResponse.json(
      { error: 'forbidden' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const returnTo = `/admin/system-logs${request.nextUrl.search || ''}`;
  const reauth = checkRecentAdminAuth(employee, {
    returnTo,
    actionLabel: '匯出系統稽核日誌',
  });
  if (!reauth.ok) {
    const wantsJson = request.headers.get('accept')?.includes('application/json') ?? false;
    if (wantsJson) {
      return NextResponse.json(reauth, {
        status: 401,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    return NextResponse.redirect(new URL(reauth.reauthUrl, request.nextUrl.origin), 303);
  }

  const rl = await hitRateLimit(`system-logs-export:${employee.id}`, RATE_LIMITS.adminActionPerEmployee);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited' },
      {
        status: 429,
        headers: {
          'Cache-Control': 'no-store',
          'Retry-After': String(RATE_LIMITS.adminActionPerEmployee.windowSeconds),
        },
      },
    );
  }

  const dateFrom = request.nextUrl.searchParams.get('dateFrom')?.trim() || '';
  const dateTo = request.nextUrl.searchParams.get('dateTo')?.trim() || '';
  const conditions = [];
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
    conditions.push(gte(auditEvents.occurredAt, new Date(`${dateFrom}T00:00:00+08:00`)));
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
    conditions.push(lte(auditEvents.occurredAt, new Date(`${dateTo}T23:59:59.999+08:00`)));
  }

  const db = getDb();
  const rows = await db
    .select({
      id: auditEvents.id,
      occurredAt: auditEvents.occurredAt,
      actorType: auditEvents.actorType,
      actorName: employees.name,
      actorCode: employees.employeeCode,
      action: auditEvents.action,
      entityType: auditEvents.entityType,
      entityId: auditEvents.entityId,
      details: auditEvents.details,
    })
    .from(auditEvents)
    .leftJoin(employees, eq(employees.id, auditEvents.actorEmployeeId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(auditEvents.id))
    .limit(2000);

  const actorLabel = `${employee.name}（${employee.employeeCode}）`;
  await recordAudit(db, {
    actorEmployeeId: employee.id,
    action: 'system_logs.exported',
    entityType: 'audit_events',
    entityId: null,
    details: {
      rowCount: rows.length,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
    },
  }).catch(() => {});

  await notifyActiveAdminsOfSecurityEvent(db, {
    category: 'bulk_export',
    message: `【系統稽核日誌匯出警示】${actorLabel} 已匯出系統稽核日誌 CSV（共 ${rows.length} 筆）。`,
  }).catch(() => {});

  const header = ['紀錄編號', '時間(台北)', '執行人', '事件代碼', '事件說明', '實體類型', '實體ID', '明細JSON'];
  const lines = [
    header.map(csvCell).join(','),
    ...rows.map((r) =>
      [
        r.id,
        formatLogTime(r.occurredAt),
        r.actorName ? `${r.actorName} (${r.actorCode ?? ''})` : r.actorType,
        r.action,
        actionLabel(r.action),
        entityTypeLabel(r.entityType),
        r.entityId ?? '',
        JSON.stringify(r.details ?? {}),
      ]
        .map(csvCell)
        .join(','),
    ),
  ];
  const csvWithBom = `﻿${lines.join('\r\n')}\r\n`;
  const datePart = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const filename = `系統稽核日誌-${datePart}.csv`;

  return new NextResponse(csvWithBom, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="system-logs-${datePart}.csv"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
