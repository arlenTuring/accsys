'use client';

import { useEffect, useRef, useState } from 'react';
import type {
  HandoverFormDetail,
  HandoverFormSummary,
  HandoverLineItem,
  InventoryRealtimePatchEvent,
} from './inventory-form-constants';

export type RealtimeConnectionState = 'connecting' | 'live' | 'reconnecting';

/**
 * 判斷保管人是否在清點人複核確認之後，又即時更新了該項次（例如補傳不在原地佐證照片、或將「未尋獲」修正回「物品存在」）。
 */
export function hasCustodianUpdateAfterInspector(line: HandoverLineItem): boolean {
  const { inspectorConfirmed, inspectorConfirmedAt, custodianUpdatedAt } = line.state;
  if (!inspectorConfirmed || !inspectorConfirmedAt || !custodianUpdatedAt) {
    return false;
  }
  const inspMs = Date.parse(inspectorConfirmedAt);
  const custMs = Date.parse(custodianUpdatedAt);
  if (!Number.isFinite(inspMs) || !Number.isFinite(custMs)) return false;
  return custMs > inspMs + 400;
}

/**
 * 局部精準合併單張清點單（Detail）的增量事件，保留未變動項次之物件參考，避免整頁重刷與輸入框重置。
 */
export function applyRealtimePatchToDetail(
  current: HandoverFormDetail,
  patch: InventoryRealtimePatchEvent
): HandoverFormDetail {
  if (patch.batchId !== current.id) return current;

  let nextLines = current.lines;
  if (patch.updatedLines && patch.updatedLines.length > 0) {
    const byId = new Map(patch.updatedLines.map((l) => [l.id, l]));
    if (patch.kind === 'snapshot' && patch.updatedLines.length === current.lines.length) {
      nextLines = current.lines.map((oldLine) => byId.get(oldLine.id) ?? oldLine);
    } else {
      nextLines = current.lines.map((oldLine) => byId.get(oldLine.id) ?? oldLine);
    }
  }

  let custodianConfirmedLines = 0;
  let inspectorConfirmedLines = 0;
  let bothConfirmedLines = 0;
  let photoCount = 0;
  for (const l of nextLines) {
    if (l.state.custodianConfirmed) custodianConfirmedLines++;
    if (l.state.inspectorConfirmed) inspectorConfirmedLines++;
    if (l.state.custodianConfirmed && l.state.inspectorConfirmed) bothConfirmedLines++;
    photoCount += l.evidencePhotos.length;
  }

  const totalLines = nextLines.length;
  const summary = patch.summary;

  return {
    ...current,
    ...(summary
      ? {
          status: summary.status,
          custodianEmployeeId: summary.custodianEmployeeId,
          custodianEmployeeCode: summary.custodianEmployeeCode,
          custodianName: summary.custodianName,
          custodianDepartmentName: summary.custodianDepartmentName,
          lockedAt: summary.lockedAt,
          voided: summary.voided,
          voidedAt: summary.voidedAt,
          voidReason: summary.voidReason,
        }
      : {}),
    lines: nextLines,
    totalLines,
    custodianConfirmedLines,
    inspectorConfirmedLines,
    bothConfirmedLines,
    allLinesConfirmedByBoth: totalLines > 0 && bothConfirmedLines === totalLines,
    photoCount: summary?.photoCount ?? photoCount,
  };
}

/**
 * 局部精準合併清點單總覽列表（Summary[]）的增量事件。
 */
export function applyRealtimePatchToSummaries(
  current: HandoverFormSummary[],
  patch: InventoryRealtimePatchEvent
): HandoverFormSummary[] {
  if (!patch.summary) return current;
  const idx = current.findIndex((f) => f.id === patch.batchId);
  if (idx === -1) {
    if (patch.kind === 'form_dispatched') {
      return [patch.summary, ...current];
    }
    return current;
  }
  const next = [...current];
  next[idx] = patch.summary;
  return next;
}

/**
 * 零輪詢 SSE 即時同步訂閱 Hook：
 * 透過原生 EventSource 保持單一長連線，斷線時由瀏覽器自動退避重連並接收單次快照補齊，
 * 全程 0 定時輪詢、0 router.refresh()。
 */
export function useInventoryRealtimeStream({
  url,
  enabled = true,
  onPatch,
}: {
  url: string | null;
  enabled?: boolean;
  onPatch: (patch: InventoryRealtimePatchEvent) => void;
}): RealtimeConnectionState {
  const [connState, setConnState] = useState<RealtimeConnectionState>('connecting');
  const onPatchRef = useRef(onPatch);
  onPatchRef.current = onPatch;

  useEffect(() => {
    if (!enabled || !url || typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return;
    }

    let disposed = false;
    setConnState('connecting');

    const es = new EventSource(url, { withCredentials: true });

    const handleOpen = () => {
      if (!disposed) setConnState('live');
    };

    const handleError = () => {
      if (!disposed) setConnState('reconnecting');
    };

    const handlePatch = (ev: MessageEvent) => {
      if (disposed || typeof ev.data !== 'string') return;
      try {
        const parsed = JSON.parse(ev.data) as InventoryRealtimePatchEvent;
        if (parsed && typeof parsed === 'object' && typeof parsed.batchId === 'string') {
          setConnState('live');
          onPatchRef.current(parsed);
        }
      } catch {
        /* ignore malformed frame */
      }
    };

    es.addEventListener('open', handleOpen);
    es.addEventListener('error', handleError);
    es.addEventListener('inventory_patch', handlePatch as EventListener);

    return () => {
      disposed = true;
      es.removeEventListener('open', handleOpen);
      es.removeEventListener('error', handleError);
      es.removeEventListener('inventory_patch', handlePatch as EventListener);
      es.close();
    };
  }, [url, enabled]);

  return connState;
}
