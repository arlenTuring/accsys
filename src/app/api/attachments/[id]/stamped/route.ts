import { NextResponse } from 'next/server';
import { buildStampedAttachmentPdf } from '@/lib/signatures/attachment-placements';

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const result = await buildStampedAttachmentPdf(id);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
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
