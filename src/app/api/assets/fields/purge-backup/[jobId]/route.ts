import { NextResponse } from 'next/server';
import { getPurgeJobBackupPath, readFieldPurgeBackup } from '@/lib/assets/fields/purge-backup';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { checkRecentAdminAuth } from '@/lib/auth/reauth';
import { actorHas } from '@/lib/authz/access';
import { getDb } from '@/lib/db';
import { notifyActiveAdminsOfSecurityEvent } from '@/lib/security/admin-alerts';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const { checkFeatureEnabledForPath } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureEnabledForPath('/api/assets/fields/purge-backup');
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }
  const { jobId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const employee = await getCurrentEmployee();
  if (!employee) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  const allowed =
    (await actorHas(employee, 'finance.assets_fields_purge')) ||
    employee.role === 'admin' ||
    (await actorHas(employee, 'finance.assets_fields'));
  if (!allowed) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }
  const reauth = checkRecentAdminAuth(employee, {
    returnTo: '/assets/fields',
    actionLabel: '下載財產欄位刪除備份檔',
  });
  if (!reauth.ok) {
    const wantsJson = request.headers.get('accept')?.includes('application/json') ?? false;
    if (wantsJson) {
      return NextResponse.json(reauth, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }
    return NextResponse.redirect(new URL(reauth.reauthUrl, new URL(request.url).origin), 303);
  }

  const backupPath = await getPurgeJobBackupPath(jobId);
  if (!backupPath) {
    return NextResponse.json({ error: 'not_found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const doc = await readFieldPurgeBackup(backupPath);
  if (!doc) {
    return NextResponse.json({ error: 'not_found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    await notifyActiveAdminsOfSecurityEvent(getDb(), {
      category: 'bulk_export',
      entityId: jobId,
      dedupeKey: `purge_backup:${jobId}:${Date.now()}`,
      message: `【財產欄位清除備份匯出警示】${employee.name}（${employee.employeeCode}）已下載財產欄位清除備份檔（Job ${jobId.slice(0, 8)}）。`,
    }).catch(() => {});
  } catch {
    // ignore in DB-less unit test contexts
  }
  const body = `${JSON.stringify(doc, null, 2)}\n`;
  return new NextResponse(body, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="asset-field-purge-${jobId.slice(0, 8)}.json"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
