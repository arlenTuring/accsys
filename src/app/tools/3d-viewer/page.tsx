import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { CadViewerLoader } from './cad-viewer-loader';

function firstParam(val: string | string[] | undefined): string | null {
  if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  if (Array.isArray(val) && typeof val[0] === 'string' && val[0].trim().length > 0) {
    return val[0].trim();
  }
  return null;
}

export default async function ToolsCadViewerPage(props?: {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const resolvedParams = props?.searchParams ? await props.searchParams : {};
  const attachmentId = firstParam(resolvedParams.attachmentId);
  const shareToken = firstParam(resolvedParams.share);

  const employee = await getCurrentEmployee();
  if (!employee) {
    const qs = new URLSearchParams();
    if (attachmentId) qs.set('attachmentId', attachmentId);
    if (shareToken) qs.set('share', shareToken);
    const returnPath =
      qs.size > 0 ? `/tools/3d-viewer?${qs.toString()}` : '/tools/3d-viewer';
    redirect(`/login?returnTo=${encodeURIComponent(returnPath)}`);
  }

  return (
    <CadViewerLoader
      initialAttachmentId={attachmentId}
      initialShareToken={shareToken}
    />
  );
}
