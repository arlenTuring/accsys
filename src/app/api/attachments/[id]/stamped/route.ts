import { NextResponse } from 'next/server';
import { getSystemFeatureFlags } from '@/lib/feature-flags/service';
import { buildStampedAttachmentPdf } from '@/lib/signatures/attachment-placements';

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  // ISS-098: 用印模組關閉時，全面攔截已用印附件 PDF 合成與下載
  const featureFlags = await getSystemFeatureFlags();
  if (!featureFlags.seal_request_module) {
    return NextResponse.json(
      { error: 'feature_disabled', message: '用印申請模組目前已關閉或未納入授權範圍' },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
  const { id } = await context.params;
  const result = await buildStampedAttachmentPdf(id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }

  const encoded = encodeURIComponent(result.fileName);
  return new NextResponse(Buffer.from(result.bytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="stamped.pdf"; filename*=UTF-8''${encoded}`,
      'Cache-Control': 'private, no-store',
    },
  });
}
