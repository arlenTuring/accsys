import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { listEmployeeSignatures } from '@/lib/signatures/service';
import { PdfEditorLoader } from './pdf-editor-loader';

export default async function ToolsPdfEditorPage() {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login?returnTo=/tools/pdf-editor');
  const systemSignatures = await listEmployeeSignatures(employee.id);
  return <PdfEditorLoader initialSystemSignatures={systemSignatures} />;
}
