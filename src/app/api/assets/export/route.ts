import { NextResponse, type NextRequest } from 'next/server';
import { buildPropertyRegisterWorkbookBuffer } from '@/lib/assets/export-property-workbook';
import { getScopedAssetRegister } from '@/lib/assets/queries';
import { recordAudit } from '@/lib/audit/record';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { checkRecentAdminAuth } from '@/lib/auth/reauth';
import { getDb } from '@/lib/db';
import { notifyActiveAdminsOfSecurityEvent } from '@/lib/security/admin-alerts';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { checkFeatureEnabledForPath } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureEnabledForPath('/api/assets/export');
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: 403 });
  }
  const employee = await getCurrentEmployee();
  if (!employee) {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }

  const rawScope = request.nextUrl.searchParams.get('scope');
  const includeLeft = request.nextUrl.searchParams.get('includeLeft') === 'true';
  const stageFilter = request.nextUrl.searchParams.get('stage');
  const wantScope: 'mine' | 'department' | 'company' =
    rawScope === 'company' || rawScope === 'department' || rawScope === 'mine'
      ? rawScope
      : employee.role === 'finance' || employee.role === 'admin'
        ? 'company'
        : 'mine';

  if (
    wantScope === 'company' &&
    (employee.role === 'admin' || employee.roles?.includes('admin'))
  ) {
    const reauth = checkRecentAdminAuth(employee, {
      returnTo: '/assets',
      actionLabel: '匯出全公司財產清冊',
    });
    if (!reauth.ok) {
      const wantsJson = request.headers.get('accept')?.includes('application/json') ?? false;
      if (wantsJson) {
        return NextResponse.json(reauth, { status: 401, headers: { 'Cache-Control': 'no-store' } });
      }
      return NextResponse.redirect(new URL(reauth.reauthUrl, request.nextUrl.origin), 303);
    }
  }

  const { rows: allRows, scope } = await getScopedAssetRegister({ scope: wantScope });
  const rows = allRows.filter((r) => {
    if (!includeLeft && r.status !== 'in_custody' && r.status !== 'lent') return false;
    if (stageFilter && stageFilter !== 'all' && r.inventoryConfirmStage !== stageFilter) return false;
    return true;
  });

  const scopeLabel =
    scope === 'company' ? '全公司財產清冊' : scope === 'department' ? '轄下部門財產清冊' : '個人名下保管財產清冊';

  if (scope === 'company' || scope === 'department' || rows.length >= 20) {
    try {
      const db = getDb();
      const actorLabel = `${employee.name}（${employee.employeeCode}）`;
      await recordAudit(db, {
        actorEmployeeId: employee.id,
        action: 'assets.bulk_exported',
        entityType: 'assets',
        entityId: null,
        details: {
          scope,
          rowCount: rows.length,
          includeLeft,
        },
      }).catch(() => {});
      await notifyActiveAdminsOfSecurityEvent(db, {
        category: 'bulk_export',
        message: `【財產清冊大量匯出警示】${actorLabel} 已匯出「${scopeLabel}」Excel 檔案（共 ${rows.length} 筆財產資料）。`,
      }).catch(() => {});
    } catch {
      // Do not break export when running without DB in unit tests
    }
  }

  const buffer = await buildPropertyRegisterWorkbookBuffer(rows, {
    scopeLabel,
    exportedBy: employee.name,
  });

  const datePart = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const filename = `財產保管清冊-盤點表-${datePart}.xlsx`;

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="property-register-${datePart}.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-store',
    },
  });
}
