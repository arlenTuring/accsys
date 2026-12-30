import { NextResponse } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  readAnnouncementAttachmentFor,
  readAnnouncementAttachmentPreviewFor,
} from '@/lib/announcements/attachments';
import { isFixedAnnouncement } from '@/lib/announcements/fixed';
import { contentDisposition, contentDispositionInline } from '@/lib/attachments/validate';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; fileId: string }> }
) {
  const { checkFeatureEnabledForPath } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureEnabledForPath('/api/announcements/attachments');
  const { id, fileId } = await params;
  // 固定公告的附件也顯示在表單裡，公告功能關閉時仍要能開
  if (!gate.ok && !(await isFixedAnnouncement(id))) {
    return NextResponse.json({ error: gate.error }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }
  const employee = await getCurrentEmployee();
  const isPreview = new URL(request.url).searchParams.get('preview') === '1';

  if (isPreview) {
    const preview = await readAnnouncementAttachmentPreviewFor({
      actor: employee,
      announcementId: id,
      attachmentId: fileId,
    });
    if (!preview.ok) {
      const message =
        preview.reason === 'conversion_failed'
          ? '預覽服務無法轉換此 Office 檔案，請直接下載原檔查看。'
          : preview.reason === 'unsupported_preview'
            ? '此格式無法站內預覽，請下載原檔查看。'
            : '無法讀取附件預覽。';
      return NextResponse.json(
        { error: preview.reason ?? 'not_available', message },
        { status: preview.status, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    return new NextResponse(new Uint8Array(preview.bytes), {
      headers: {
        'Content-Type': preview.mimeType,
        'Content-Length': String(preview.bytes.length),
        'Content-Disposition': contentDispositionInline(preview.fileName),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
        'Cache-Control': 'private, no-store',
      },
    });
  }

  const result = await readAnnouncementAttachmentFor({
    actor: employee,
    announcementId: id,
    attachmentId: fileId,
  });
  if (!result.ok) {
    const error = result.status === 409 ? 'not_available' : 'not_found';
    return NextResponse.json({ error }, { status: result.status, headers: { 'Cache-Control': 'no-store' } });
  }
  return new NextResponse(new Uint8Array(result.bytes), {
    headers: {
      'Content-Type': result.mimeType,
      'Content-Length': String(result.bytes.length),
      'Content-Disposition': contentDisposition(result.fileName),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    },
  });
}
