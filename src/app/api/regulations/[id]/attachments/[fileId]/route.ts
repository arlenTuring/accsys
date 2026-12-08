import { NextResponse } from 'next/server';
import { contentDisposition, contentDispositionInline } from '@/lib/attachments/validate';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  readRegulationAttachmentFor,
  readRegulationAttachmentPreviewFor,
} from '@/lib/regulations/attachments';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string; fileId: string }> }
) {
  const { checkFeatureEnabledForPath } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureEnabledForPath('/api/regulations/attachments');
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }
  const employee = await getCurrentEmployee();
  const { id, fileId } = await context.params;
  const isPreview = new URL(req.url).searchParams.get('preview') === '1';

  if (isPreview) {
    const preview = await readRegulationAttachmentPreviewFor(employee, id, fileId);
    if (!preview.ok) {
      const message =
        preview.error === 'conversion_failed'
          ? '預覽服務無法轉換此 Office 檔案，請直接下載原檔查看。'
          : preview.error === 'unsupported_preview'
            ? '此格式無法站內預覽，請下載原檔查看。'
            : '無法讀取規章附件預覽。';
      return NextResponse.json(
        { error: preview.error, message },
        { status: preview.status, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    return new NextResponse(new Uint8Array(preview.bytes), {
      status: 200,
      headers: {
        'Content-Type': preview.mimeType,
        'Content-Length': String(preview.bytes.byteLength),
        'Content-Disposition': contentDispositionInline(preview.fileName),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
        'Cache-Control': 'private, no-store',
      },
    });
  }

  const res = await readRegulationAttachmentFor(employee, id, fileId);
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status, headers: { 'Cache-Control': 'no-store' } });
  }
  return new NextResponse(new Uint8Array(res.bytes), {
    status: 200,
    headers: {
      'Content-Type': res.mimeType,
      'Content-Length': String(res.bytes.byteLength),
      'Content-Disposition': contentDisposition(res.fileName),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}
