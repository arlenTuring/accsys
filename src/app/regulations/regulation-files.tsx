'use client';

import { useMemo, useState } from 'react';
import { AttachmentViewer, type ViewerItem } from '@/app/components/attachment-viewer';

export type RegulationFileDisplayItem = {
  id: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
};

export function RegulationFilesList({
  regulationId,
  regulationTitle,
  driveUrl,
  driveFileName,
  files,
}: {
  regulationId: string;
  regulationTitle: string;
  driveUrl?: string | null;
  driveFileName?: string | null;
  files: RegulationFileDisplayItem[];
}) {
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);

  const viewerItems: ViewerItem[] = useMemo(
    () =>
      files.map((f) => ({
        id: f.id,
        fileName: f.fileName,
        mimeType: f.mimeType,
        fileSizeBytes: f.fileSizeBytes,
        previewUrl: `/api/regulations/${regulationId}/attachments/${f.id}?preview=1`,
        downloadUrl: `/api/regulations/${regulationId}/attachments/${f.id}`,
      })),
    [files, regulationId],
  );

  if (files.length === 0 && !driveUrl) return null;

  return (
    <section className="space-y-3 border-t border-td-border pt-5">
      <h2 className="text-sm font-bold text-td-blue-dark">規章附件與原始表單下載</h2>
      <ul className="grid gap-2 sm:grid-cols-2">
        {driveUrl && (
          <li className="flex items-center justify-between rounded-lg border border-td-border bg-slate-50 px-3.5 py-2.5 text-sm">
            <div className="truncate pr-2">
              <span className="font-semibold text-td-blue-dark">
                {driveFileName || `${regulationTitle}.pdf`}
              </span>
              <span className="ml-2 text-xs text-td-muted">（Google Drive 雲端正本）</span>
            </div>
            <a
              href={driveUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 font-semibold text-td-blue hover:underline"
            >
              開啟 ↗
            </a>
          </li>
        )}
        {files.map((f, idx) => (
          <li
            key={f.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-td-border bg-white px-3.5 py-2.5 text-sm"
          >
            <div className="min-w-0 flex-1 truncate pr-2">
              <span className="font-medium text-slate-800">{f.fileName}</span>
              <span className="ml-2 text-xs text-td-muted">
                ({Math.max(1, Math.round(f.fileSizeBytes / 1024))} KB)
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setViewerIndex(idx)}
                className="btn-secondary !px-2.5 !py-1 text-xs"
              >
                線上預覽
              </button>
              <a
                href={`/api/regulations/${regulationId}/attachments/${f.id}`}
                className="shrink-0 text-xs font-semibold text-td-blue hover:underline"
              >
                下載原檔
              </a>
            </div>
          </li>
        ))}
      </ul>

      <AttachmentViewer
        items={viewerItems}
        initialIndex={viewerIndex ?? 0}
        open={viewerIndex !== null}
        onClose={() => setViewerIndex(null)}
      />
    </section>
  );
}
