import { NextResponse } from 'next/server';
import { contentDisposition, contentDispositionInline } from '@/lib/attachments/validate';
import { isFormType, isUuid } from '@/lib/authz/forms';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { checkFeatureEnabledForFormTarget } from '@/lib/feature-flags/assert-path';
import { exportFormDocumentPdf } from '@/lib/pdf/form-export-service';

export const dynamic = 'force-dynamic';

/**
 * Exports any readable ACCSYS form (across all 13 FormTypes) as an official A4 vector PDF.
 * - `GET /api/forms/export-pdf?formType=custom&formId=<uuid>` -> inline browser PDF preview
 * - `GET /api/forms/export-pdf?formType=custom&formId=<uuid>&download=1` -> direct `.pdf` file download
 */
export async function GET(req: Request) {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return new NextResponse('Unauthorized', { status: 401 });
  }

  const url = new URL(req.url);
  const formType = url.searchParams.get('formType');
  const formId = url.searchParams.get('formId');
  const download = url.searchParams.get('download') === '1';

  if (!isFormType(formType) || !isUuid(formId)) {
    return new NextResponse('Bad Request', { status: 400 });
  }

  const featureGate = await checkFeatureEnabledForFormTarget(formType, formId);
  if (!featureGate.ok) {
    return NextResponse.json(
      { ok: false, error: featureGate.error },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }

  const result = await exportFormDocumentPdf({
    actor: employee,
    formType,
    formId,
  });

  if (!result.ok) {
    return new NextResponse('Not found', {
      status: result.status,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  return new NextResponse(new Uint8Array(result.bytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': download
        ? contentDisposition(result.fileName)
        : contentDispositionInline(result.fileName),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}
