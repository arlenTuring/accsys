import { NextResponse } from 'next/server';
import { getInventoryHandoverFormDetail } from '@/lib/assets/inventory-forms';
import {
  readInventoryLinePhotoFor,
  removeInventoryLinePhoto,
} from '@/lib/assets/inventory-photos';
import { extractSummaryFromDetail, sanitizeHandoverLineForViewer } from '@/lib/assets/inventory-realtime';
import {
  contentDisposition,
  contentDispositionInline,
} from '@/lib/attachments/validate';
import { getCurrentEmployee } from '@/lib/auth/current-employee';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  request: Request,
  {
    params,
  }: {
    params: Promise<{ id: string; lineId: string; photoId: string }>;
  }
) {
  const { checkFeatureEnabledForPath } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureEnabledForPath('/api/assets/inventory-forms');
  if (!gate.ok) {
    return NextResponse.json(
      { error: gate.error },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const employee = await getCurrentEmployee();
  const { id, lineId, photoId } = await params;
  const isPreview = new URL(request.url).searchParams.get('preview') === '1';

  const result = await readInventoryLinePhotoFor({
    actor: employee,
    batchId: id,
    lineId,
    photoId,
    preview: isPreview,
  });

  if (!result.ok) {
    const error =
      result.status === 401
        ? 'unauthenticated'
        : result.status === 403
          ? 'forbidden'
          : result.status === 409
            ? 'not_available'
            : 'not_found';
    return NextResponse.json(
      { error },
      { status: result.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return new NextResponse(new Uint8Array(result.bytes), {
    headers: {
      'Content-Type': result.mimeType,
      'Content-Length': String(result.bytes.length),
      'Content-Disposition': isPreview
        ? contentDispositionInline(result.fileName)
        : contentDisposition(result.fileName),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': isPreview
        ? "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"
        : "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=300',
    },
  });
}

export async function DELETE(
  _request: Request,
  {
    params,
  }: {
    params: Promise<{ id: string; lineId: string; photoId: string }>;
  }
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
  const { id, lineId, photoId } = await params;

  const res = await removeInventoryLinePhoto(employee, {
    batchId: id,
    lineId,
    photoId,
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
      summary: detail ? extractSummaryFromDetail(detail) : undefined,
      line:
        detail && updatedLine
          ? sanitizeHandoverLineForViewer(updatedLine, detail.canActAsInspector)
          : undefined,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
