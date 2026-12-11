'use client';

import dynamic from 'next/dynamic';
import type { EmployeeSignatureItem } from '@/lib/signatures/service';

const PdfEditorApp = dynamic(
  () => import('./pdf-editor-app').then((m) => m.PdfEditorApp),
  {
    ssr: false,
    loading: () => (
      <main className="page-shell">
        <div className="card max-w-md">
          <p className="font-semibold text-td-blue-dark">載入 PDF 編輯器…</p>
        </div>
      </main>
    ),
  }
);

export function PdfEditorLoader({
  initialSystemSignatures = [],
}: {
  initialSystemSignatures?: EmployeeSignatureItem[];
}) {
  return <PdfEditorApp initialSystemSignatures={initialSystemSignatures} />;
}
