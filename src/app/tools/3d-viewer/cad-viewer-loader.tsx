'use client';

import dynamic from 'next/dynamic';

const CadViewerApp = dynamic(
  () => import('./cad-viewer-app').then((m) => m.CadViewerApp),
  {
    ssr: false,
    loading: () => (
      <main className="page-shell">
        <div className="card max-w-md">
          <p className="font-semibold text-td-blue-dark">載入 3D 模型檢視器…</p>
          <p className="mt-2 text-sm text-td-muted">
            本機瀏覽器解析，檔案不上傳。
          </p>
        </div>
      </main>
    ),
  },
);

export function CadViewerLoader({
  initialAttachmentId = null,
  initialShareToken = null,
}: {
  initialAttachmentId?: string | null;
  initialShareToken?: string | null;
}) {
  return (
    <CadViewerApp
      initialAttachmentId={initialAttachmentId}
      initialShareToken={initialShareToken}
    />
  );
}
