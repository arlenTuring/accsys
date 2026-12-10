import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { getDb } from '@/lib/db';
import type {
  HandoverFormDetail,
  HandoverFormSummary,
  HandoverLineItem,
  InventoryRealtimeEventKind,
} from './inventory-form-constants';

export const INVENTORY_PG_CHANNEL = 'accsys_asset_inventory';

export type InventoryRealtimeSignal = {
  eventId: string;
  kind: Exclude<InventoryRealtimeEventKind, 'snapshot'>;
  batchId: string;
  formNumber: string;
  actorId: string;
  actorName: string;
  actorRole: 'custodian' | 'inspector' | 'system';
  summaryText: string;
  at: string;
  changedLineIds: string[];
  changedAssetTags: string[];
};

type SignalSubscriber = (signal: InventoryRealtimeSignal) => void;

type RealtimeHubState = {
  subscribers: Set<SignalSubscriber>;
  seenEventIds: string[];
  seenSet: Set<string>;
  pgListenerSql: ReturnType<typeof postgres> | null;
  pgListenPromise: Promise<void> | null;
  stoppingPromise: Promise<void> | null;
};

const globalForInventoryRealtime = globalThis as unknown as {
  __accsysInventoryRealtimeHub?: RealtimeHubState;
};

function getHub(): RealtimeHubState {
  if (!globalForInventoryRealtime.__accsysInventoryRealtimeHub) {
    globalForInventoryRealtime.__accsysInventoryRealtimeHub = {
      subscribers: new Set(),
      seenEventIds: [],
      seenSet: new Set(),
      pgListenerSql: null,
      pgListenPromise: null,
      stoppingPromise: null,
    };
  }
  return globalForInventoryRealtime.__accsysInventoryRealtimeHub;
}

function markSeen(hub: RealtimeHubState, eventId: string): boolean {
  if (!eventId) return false;
  if (hub.seenSet.has(eventId)) return true;
  hub.seenSet.add(eventId);
  hub.seenEventIds.push(eventId);
  if (hub.seenEventIds.length > 600) {
    const oldest = hub.seenEventIds.shift();
    if (oldest) hub.seenSet.delete(oldest);
  }
  return false;
}

function dispatchToLocalSubscribers(signal: InventoryRealtimeSignal): void {
  const hub = getHub();
  if (markSeen(hub, signal.eventId)) return;
  for (const fn of [...hub.subscribers]) {
    try {
      fn(signal);
    } catch {
      /* isolate individual stream listener failures */
    }
  }
}

async function ensurePgListenerStarted(): Promise<void> {
  const hub = getHub();
  if (hub.pgListenerSql || hub.pgListenPromise) return;
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl || process.env.VITEST) return;

  hub.pgListenPromise = (async () => {
    try {
      if (hub.stoppingPromise) {
        await hub.stoppingPromise.catch(() => undefined);
      }
      if (hub.subscribers.size === 0) return;

      const listenerClient = postgres(dbUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        idle_timeout: 0,
        max_lifetime: null,
        onnotice: () => {},
        connection: { application_name: 'accsys-inventory-listen' },
      });
      hub.pgListenerSql = listenerClient;

      await listenerClient.listen(INVENTORY_PG_CHANNEL, (payload) => {
        try {
          const parsed = JSON.parse(payload) as Partial<InventoryRealtimeSignal>;
          if (
            parsed &&
            typeof parsed === 'object' &&
            typeof parsed.eventId === 'string' &&
            typeof parsed.batchId === 'string' &&
            typeof parsed.kind === 'string'
          ) {
            dispatchToLocalSubscribers({
              eventId: parsed.eventId,
              kind: parsed.kind as InventoryRealtimeSignal['kind'],
              batchId: parsed.batchId,
              formNumber: String(parsed.formNumber ?? ''),
              actorId: String(parsed.actorId ?? ''),
              actorName: String(parsed.actorName ?? ''),
              actorRole:
                parsed.actorRole === 'custodian' || parsed.actorRole === 'inspector'
                  ? parsed.actorRole
                  : 'system',
              summaryText: String(parsed.summaryText ?? ''),
              at: typeof parsed.at === 'string' ? parsed.at : new Date().toISOString(),
              changedLineIds: Array.isArray(parsed.changedLineIds)
                ? parsed.changedLineIds.map(String)
                : [],
              changedAssetTags: Array.isArray(parsed.changedAssetTags)
                ? parsed.changedAssetTags.map(String)
                : [],
            });
          }
        } catch {
          /* ignore malformed notify payload */
        }
      });
    } catch {
      // Fall back cleanly to local in-process event bus if dedicated LISTEN socket fails
      const stale = hub.pgListenerSql;
      hub.pgListenerSql = null;
      if (stale) {
        await stale.end({ timeout: 2 }).catch(() => undefined);
      }
    } finally {
      hub.pgListenPromise = null;
    }
  })();

  await hub.pgListenPromise;
}

function maybeStopPgListener(): void {
  const hub = getHub();
  if (hub.subscribers.size > 0 || !hub.pgListenerSql) return;
  const client = hub.pgListenerSql;
  hub.pgListenerSql = null;
  hub.stoppingPromise = client
    .end({ timeout: 2 })
    .catch(() => undefined)
    .finally(() => {
      hub.stoppingPromise = null;
    });
}

/**
 * 訂閱財產盤點即時變更訊號（零輪詢：由寫入端主動觸發 In-Memory + PostgreSQL LISTEN/NOTIFY）。
 */
export function subscribeInventoryRealtime(listener: SignalSubscriber): () => void {
  const hub = getHub();
  hub.subscribers.add(listener);
  void ensurePgListenerStarted();

  return () => {
    hub.subscribers.delete(listener);
    if (hub.subscribers.size === 0) {
      maybeStopPgListener();
    }
  };
}

/**
 * 發送財產盤點即時變更訊號（同時推進本機 Event Hub 與 PostgreSQL NOTIFY 跨程序通道）。
 */
export async function publishInventoryRealtimeSignal(
  input: Omit<InventoryRealtimeSignal, 'eventId' | 'at'> & {
    eventId?: string;
    at?: string;
  }
): Promise<InventoryRealtimeSignal> {
  const signal: InventoryRealtimeSignal = {
    eventId: input.eventId ?? randomUUID(),
    kind: input.kind,
    batchId: input.batchId,
    formNumber: input.formNumber,
    actorId: input.actorId,
    actorName: input.actorName,
    actorRole: input.actorRole,
    summaryText: input.summaryText.slice(0, 240),
    at: input.at ?? new Date().toISOString(),
    changedLineIds: input.changedLineIds.slice(0, 50),
    changedAssetTags: input.changedAssetTags.slice(0, 30),
  };

  // 1. 同程序 SSE 連線零延遲即時派送
  dispatchToLocalSubscribers(signal);

  // 2. 跨程序／多容器 PostgreSQL NOTIFY 廣播（payload 控制於 8KB 內）
  if (process.env.DATABASE_URL?.trim() && !process.env.VITEST) {
    try {
      const payload = JSON.stringify(signal);
      await getDb().execute(
        sql`select pg_notify(${INVENTORY_PG_CHANNEL}, ${payload})`
      );
    } catch {
      /* non-fatal: local subscribers already notified */
    }
  }

  return signal;
}

/**
 * 依檢視者權限淨化明細資料（例如純保管人不可讀取清點人私密異常說明 inspectorNote）。
 */
export function sanitizeHandoverLineForViewer(
  line: HandoverLineItem,
  canViewInspectorNote: boolean
): HandoverLineItem {
  if (canViewInspectorNote) return line;
  return {
    ...line,
    state: {
      ...line.state,
      inspectorNote: '',
    },
  };
}

export function extractSummaryFromDetail(detail: HandoverFormDetail): HandoverFormSummary {
  return {
    id: detail.id,
    formNumber: detail.formNumber,
    label: detail.label,
    status: detail.status,
    custodianEmployeeId: detail.custodianEmployeeId,
    custodianEmployeeCode: detail.custodianEmployeeCode,
    custodianName: detail.custodianName,
    custodianDepartmentName: detail.custodianDepartmentName,
    inspectorEmployeeId: detail.inspectorEmployeeId,
    inspectorEmployeeCode: detail.inspectorEmployeeCode,
    inspectorName: detail.inspectorName,
    scheduledAt: detail.scheduledAt,
    meetingLocation: detail.meetingLocation,
    instructions: detail.instructions,
    dispatchedAt: detail.dispatchedAt,
    lockedAt: detail.lockedAt,
    totalLines: detail.totalLines,
    custodianConfirmedLines: detail.custodianConfirmedLines,
    inspectorConfirmedLines: detail.inspectorConfirmedLines,
    bothConfirmedLines: detail.bothConfirmedLines,
    allLinesConfirmedByBoth: detail.allLinesConfirmedByBoth,
    photoCount: detail.photoCount,
    voided: detail.voided,
    voidedAt: detail.voidedAt,
    voidReason: detail.voidReason,
  };
}
