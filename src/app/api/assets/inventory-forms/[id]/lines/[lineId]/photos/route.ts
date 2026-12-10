import { NextResponse } from 'next/server';
import { getInventoryHandoverFormDetail } from '@/lib/assets/inventory-forms';
import { uploadInventoryLinePhoto } from '@/lib/assets/inventory-photos';
import { extractSummaryFromDetail, sanitizeHandoverLineForViewer } from '@/lib/assets/inventory-realtime';
import { getCurrentEmployee } from '@/lib/auth/current-employee';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; lineId: string }> }
) {
  const { checkFeatureEnabledForPath } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureEnabledForPath('/api/assets/inventory-forms');
  if (!gate.ok) {
    return NextResponse.json(
      { ok: false, error: gate.error },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const employee = await getCurrentEmployee();
  if (!employee) {
    return NextResponse.json(
      { ok: false, error: '請先登入系統' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const { id, lineId } = await params;
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { ok: false, error: '無法解析上傳的照片表單資料' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const file = formData.get('file');
  const res = await uploadInventoryLinePhoto(employee, {
    batchId: id,
    lineId,
    file,
  });

  if (!res.ok) {
    return NextResponse.json(
      { ok: false, error: res.error },
      { status: res.status ?? 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const detail = await getInventoryHandoverFormDetail(employee, id);
  const updatedLine = detail?.lines.find((l) => l.id === lineId);

  return NextResponse.json(
    {
      ok: true,
      photo: res.photo,
      summary: detail ? extractSummaryFromDetail(detail) : undefined,
      line:
        detail && updatedLine
          ? sanitizeHandoverLineForViewer(updatedLine, detail.canActAsInspector)
          : undefined,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
