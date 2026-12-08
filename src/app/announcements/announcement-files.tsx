'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState, useTransition } from 'react';
import { AttachmentViewer, type ViewerItem } from '@/app/components/attachment-viewer';
import {
  removeAnnouncementAttachmentAction,
  uploadAnnouncementAttachmentAction,
} from '@/lib/announcements/actions';
import { formatAttachmentScanStatusLabel } from '@/lib/announcements/labels';
import { formatBytesLabel } from '@/lib/attachments/policy';

export type AnnouncementFileItem = {
  id: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  scanStatus: string;
};

export function AnnouncementFiles(props: {
  announcementId: string;
  files: AnnouncementFileItem[];
  canManage: boolean;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);

  const readyFiles = useMemo(
    () => props.files.filter((f) => f.scanStatus === 'clean' || f.scanStatus === 'unscanned'),
    [props.files],
  );

  const viewerItems: ViewerItem[] = useMemo(
    () =>
      readyFiles.map((f) => ({
        id: f.id,
        fileName: f.fileName,
        mimeType: f.mimeType,
        fileSizeBytes: f.fileSizeBytes,
        previewUrl: `/api/announcements/${props.announcementId}/attachments/${f.id}?preview=1`,
        downloadUrl: `/api/announcements/${props.announcementId}/attachments/${f.id}`,
      })),
    [props.announcementId, readyFiles],
  );

  if (!props.canManage && props.files.length === 0) return null;

  return (
    <section className="space-y-2 border-t border-td-border pt-4">
      <h2 className="text-sm font-semibold text-td-blue-dark">公告附件</h2>
      {props.files.length === 0 ? (
        <p className="text-sm text-td-muted">尚無附件</p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {props.files.map((f) => {
            const ready = f.scanStatus === 'clean' || f.scanStatus === 'unscanned';
            const readyIdx = ready ? readyFiles.findIndex((rf) => rf.id === f.id) : -1;
            return (
              <li
                key={f.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-td-border bg-white px-3 py-2"
              >
                <div className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-td-blue-dark">{f.fileName}</span>
                  <span className="ml-2 text-xs text-td-muted">
                    ({formatBytesLabel(f.fileSizeBytes)})
                  </span>
                  {!ready && (
                    <span className="ml-2 text-xs text-amber-800">
                      （{formatAttachmentScanStatusLabel(f.scanStatus)}）
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {ready && readyIdx >= 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setViewerIndex(readyIdx)}
                        className="btn-secondary !px-2.5 !py-1 text-xs"
                      >
                        線上預覽
                      </button>
                      <a
                        className="text-xs font-semibold text-td-blue hover:underline"
                        href={`/api/announcements/${props.announcementId}/attachments/${f.id}`}
                      >
                        下載原檔
                      </a>
                    </>
                  )}
                  {props.canManage && (
                    <button
                      type="button"
                      className="text-xs text-red-700 hover:underline"
                      disabled={pending}
                      onClick={() =>
                        start(async () => {
                          setError(null);
                          const res = await removeAnnouncementAttachmentAction(
                            props.announcementId,
                            f.id,
                          );
                          if (!res.ok) setError(res.error);
                          else router.refresh();
                        })
                      }
                    >
                      移除
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {props.canManage && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <input
            ref={inputRef}
            type="file"
            className="hidden"
            disabled={pending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              start(async () => {
                setError(null);
                const fd = new FormData();
                fd.set('file', file);
                const res = await uploadAnnouncementAttachmentAction(props.announcementId, fd);
                if (!res.ok) setError(res.error);
                else router.refresh();
              });
            }}
          />
          <button
            type="button"
            className="btn-secondary text-xs"
            disabled={pending}
            onClick={() => inputRef.current?.click()}
          >
            {pending ? '處理中…' : '上傳附件'}
          </button>
        </div>
      )}
      {error && <p className="text-sm text-amber-800">{error}</p>}

      <AttachmentViewer
        items={viewerItems}
        initialIndex={viewerIndex ?? 0}
        open={viewerIndex !== null}
        onClose={() => setViewerIndex(null)}
      />
    </section>
  );
}
