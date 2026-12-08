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
            正在初始化本機 WebGL 檢視引擎，所有 CAD 與 3D 檔案皆僅於您的瀏覽器記憶體內解析，本機開啟模式零上傳伺服器。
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
