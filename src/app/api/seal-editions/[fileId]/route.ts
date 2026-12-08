import { and, eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { readNoFollow } from '@/lib/attachments/storage';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { canReadForm, isUuid } from '@/lib/authz/forms';
import { getDb } from '@/lib/db';
import {
  sealEditionDeliveries,
  sealStampedEditionFiles,
  sealStampedEditions,
} from '@/lib/db/schema';

export async function GET(
  req: Request,
  context: { params: Promise<{ fileId: string }> },
) {
  const { checkFeatureEnabledForPath } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureEnabledForPath('/api/seal-editions/download');
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: 403 });
  }
  const actor = await getCurrentEmployee();
  if (!actor) {
    return NextResponse.json({ error: '請先登入系統' }, { status: 401 });
  }

  const { fileId } = await context.params;
  if (!isUuid(fileId)) {
    return NextResponse.json({ error: '無效的版次檔案編號' }, { status: 404 });
  }

  const db = getDb();
  const [row] = await db
    .select({
      id: sealStampedEditionFiles.id,
      stampedFileName: sealStampedEditionFiles.stampedFileName,
      storagePath: sealStampedEditionFiles.storagePath,
      editionId: sealStampedEditionFiles.editionId,
      formType: sealStampedEditions.formType,
      formId: sealStampedEditions.formId,
    })
    .from(sealStampedEditionFiles)
    .innerJoin(sealStampedEditions, eq(sealStampedEditions.id, sealStampedEditionFiles.editionId))
    .where(eq(sealStampedEditionFiles.id, fileId))
    .limit(1);

  if (!row) {
    return NextResponse.json({ error: '找不到此用印版次檔案' }, { status: 404 });
  }

  // ISS-012: 表單參與者或版次寄送收件人皆可下載
  const canRead = await canReadForm(actor, row.formType, row.formId);
  let isRecipient = false;
  if (!canRead) {
    const [delivery] = await db
      .select({ id: sealEditionDeliveries.id })
      .from(sealEditionDeliveries)
      .where(
        and(
          eq(sealEditionDeliveries.editionId, row.editionId),
          eq(sealEditionDeliveries.recipientEmployeeId, actor.id)
        )
      )
      .limit(1);
    isRecipient = Boolean(delivery);
  }
  if (!canRead && !isRecipient) {
    return NextResponse.json({ error: '找不到此用印版次檔案' }, { status: 404 });
  }

  try {
    const bytes = await readNoFollow(row.storagePath);
    const url = new URL(req.url);
    const disp = url.searchParams.get('disposition') === 'inline' ? 'inline' : 'attachment';
    const encoded = encodeURIComponent(row.stampedFileName);
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${disp}; filename="stamped.pdf"; filename*=UTF-8''${encoded}`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch {
    return NextResponse.json({ error: '無法讀取已用印 PDF 檔案' }, { status: 500 });
  }
}
