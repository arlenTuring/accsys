import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  getInventoryHandoverFormDetail,
  listInventoryHandoverForms,
} from '@/lib/assets/inventory-forms';
import type { InventoryRealtimePatchEvent } from '@/lib/assets/inventory-form-constants';
import {
  extractSummaryFromDetail,
  sanitizeHandoverLineForViewer,
  subscribeInventoryRealtime,
} from '@/lib/assets/inventory-realtime';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { isUuid } from '@/lib/authz/forms';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * 財產盤點零輪詢即時推播串流（Server-Sent Events）：
 * - ?batchId=<uuid>：鎖定監聽單張盤點單（盤點人打開 /assets/inventory-forms/[id] 時即時同步每一項次之照片、位置與不存在修正）
 * - ?scope=list（或 ?batchIds=id1,id2）：監聽登入者有權檢視之所有盤點單（/assets/inventory-forms 列表與 /assets/mine 清單即時同步）
 *
 * 僅在伺服器端實際發生變更（PostgreSQL LISTEN/NOTIFY 或本機寫入訊號）時主動推送增量 Patch，
 * 絕不執行定時資料庫輪詢，前端亦無需 router.refresh() 整頁重刷。
 */
export async function GET(request: Request) {
  const { checkFeatureEnabledForPath } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureEnabledForPath('/api/assets/inventory-forms');
  if (!gate.ok) {
    return NextResponse.json(
      { ok: false, error: gate.error },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const employee = await getCurrentEmployee();
  if (!employee) {
    return NextResponse.json(
      { ok: false, error: '請先登入系統' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const url = new URL(request.url);
  const singleBatchId = url.searchParams.get('batchId')?.trim() || null;
  const filterBatchIdsRaw = url.searchParams.get('batchIds')?.trim() || '';
  const watchedBatchIdSet = new Set(
    filterBatchIdsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(isUuid)
  );

  if (singleBatchId) {
    if (!isUuid(singleBatchId)) {
      return NextResponse.json(
        { ok: false, error: '清點單識別碼格式不正確' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const initialDetail = await getInventoryHandoverFormDetail(
      employee,
      singleBatchId
    );
    if (!initialDetail) {
      return NextResponse.json(
        { ok: false, error: '找不到此張財產清點單或無檢視權限' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }

  const encoder = new TextEncoder();
  let cleanupFn: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;

      const sendPatch = (patch: InventoryRealtimePatchEvent) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(
              `id: ${patch.eventId}\nevent: inventory_patch\ndata: ${JSON.stringify(patch)}\n\n`
            )
          );
        } catch {
          closeStream();
        }
      };

      const sendComment = (comment: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ${comment}\n\n`));
        } catch {
          closeStream();
        }
      };

      const heartbeat = setInterval(() => {
        sendComment(`keepalive ${Date.now()}`);
      }, 20_000);

      let unsubscribe: (() => void) | null = null;

      function closeStream() {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        try {
          controller.close();
        } catch {
          /* stream already closed */
        }
      }

      cleanupFn = closeStream;
      request.signal.addEventListener('abort', closeStream, { once: true });

      // 1. 先註冊即時監聽，避免訂閱與初次快照之間漏接任何一毫秒的事件
      unsubscribe = subscribeInventoryRealtime((signal) => {
        if (closed) return;
        if (singleBatchId && signal.batchId !== singleBatchId) return;
        if (
          !singleBatchId &&
          watchedBatchIdSet.size > 0 &&
          signal.kind !== 'form_dispatched' &&
          !watchedBatchIdSet.has(signal.batchId)
        ) {
          return;
        }

        void (async () => {
          try {
            const latest = await getInventoryHandoverFormDetail(
              employee,
              signal.batchId
            );
            if (!latest || closed) return;

            const changedIdSet = new Set(signal.changedLineIds);
            const rawLines =
              changedIdSet.size > 0 &&
              (signal.kind === 'lines_updated' ||
                signal.kind === 'photo_uploaded' ||
                signal.kind === 'photo_removed')
                ? latest.lines.filter((l) => changedIdSet.has(l.id))
                : latest.lines;

            const updatedLines = rawLines.map((l) =>
              sanitizeHandoverLineForViewer(l, latest.canActAsInspector)
            );

            sendPatch({
              eventId: signal.eventId,
              kind: signal.kind,
              batchId: latest.id,
              formNumber: latest.formNumber,
              actorId: signal.actorId,
              actorName: signal.actorName,
              actorRole: signal.actorRole,
              summaryText: signal.summaryText,
              at: signal.at,
              changedLineIds: signal.changedLineIds,
              changedAssetTags: signal.changedAssetTags,
              summary: extractSummaryFromDetail(latest),
              updatedLines,
            });
          } catch {
            /* ignore transient read error on closed/deleted batch */
          }
        })();
      });

      // 2. 連線建立（或斷線自動重連）時送出一次目前最新狀態快照，確保零漏接、零整頁重整
      sendComment('connected');
      if (singleBatchId) {
        const snapshot = await getInventoryHandoverFormDetail(
          employee,
          singleBatchId
        );
        if (snapshot && !closed) {
          sendPatch({
            eventId: randomUUID(),
            kind: 'snapshot',
            batchId: snapshot.id,
            formNumber: snapshot.formNumber,
            actorId: 'system',
            actorName: '系統同步',
            actorRole: 'system',
            summaryText: '即時同步已連線',
            at: new Date().toISOString(),
            changedLineIds: [],
            changedAssetTags: [],
            summary: extractSummaryFromDetail(snapshot),
            updatedLines: snapshot.lines.map((l) =>
              sanitizeHandoverLineForViewer(l, snapshot.canActAsInspector)
            ),
          });
        }
      } else if (watchedBatchIdSet.size > 0) {
        for (const bId of watchedBatchIdSet) {
          if (closed) break;
          const snapshot = await getInventoryHandoverFormDetail(employee, bId);
          if (snapshot && !closed) {
            sendPatch({
              eventId: randomUUID(),
              kind: 'snapshot',
              batchId: snapshot.id,
              formNumber: snapshot.formNumber,
              actorId: 'system',
              actorName: '系統同步',
              actorRole: 'system',
              summaryText: '即時同步已連線',
              at: new Date().toISOString(),
              changedLineIds: [],
              changedAssetTags: [],
              summary: extractSummaryFromDetail(snapshot),
              updatedLines: snapshot.lines.map((l) =>
                sanitizeHandoverLineForViewer(l, snapshot.canActAsInspector)
              ),
            });
          }
        }
      } else if (url.searchParams.get('scope') === 'list') {
        const summaries = await listInventoryHandoverForms(employee);
        for (const s of summaries) {
          if (closed) break;
          sendPatch({
            eventId: randomUUID(),
            kind: 'snapshot',
            batchId: s.id,
            formNumber: s.formNumber,
            actorId: 'system',
            actorName: '系統同步',
            actorRole: 'system',
            summaryText: '即時同步已連線',
            at: new Date().toISOString(),
            changedLineIds: [],
            changedAssetTags: [],
            summary: s,
            updatedLines: [],
          });
        }
      }
    },
    cancel() {
      if (cleanupFn) cleanupFn();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
