import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { resolveInlinePreviewBytes } from '@/lib/attachments/derivatives';
import { scanBytes, ScannerUnavailable, scannerConfig } from '@/lib/attachments/scan';
import {
  promote,
  quarantineKey,
  readNoFollow,
  removeKey,
  writeNew,
} from '@/lib/attachments/storage';
import {
  sanitizeFileName,
  sniffAllowedType,
  validateAttachmentFile,
} from '@/lib/attachments/validate';
import { isUuid } from '@/lib/authz/forms';
import { canMaintainRegister, type RegisterActor } from '@/lib/assets/service';
import { getDb } from '@/lib/db';
import {
  assetInventoryBatches,
  assetInventoryLinePhotos,
  assetInventoryLines,
  departments,
  employees,
} from '@/lib/db/schema';
import {
  HANDOVER_WORKBOOK_MARKER,
  MAX_INVENTORY_LINE_PHOTOS,
  type HandoverBatchMeta,
  type HandoverEvidencePhoto,
} from './inventory-form-constants';
import { publishInventoryRealtimeSignal } from './inventory-realtime';

const ALLOWED_PHOTO_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

export function isServablePhotoScan(
  scanStatus: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (scanStatus === 'clean') return true;
  return (
    scanStatus === 'unscanned' &&
    env.NODE_ENV !== 'production' &&
    env.ATTACHMENT_SCAN?.trim() !== 'clamav'
  );
}

export function buildInventoryPhotoUrls(
  batchId: string,
  lineId: string,
  photoId: string
): { previewUrl: string; downloadUrl: string } {
  const base = `/api/assets/inventory-forms/${batchId}/lines/${lineId}/photos/${photoId}`;
  return {
    previewUrl: `${base}?preview=1`,
    downloadUrl: base,
  };
}

function inventoryPhotoDerivativeKey(
  batchId: string,
  lineId: string,
  photoId: string
): string {
  return `derivatives/asset-inventory/${batchId}/${lineId}/${photoId}.jpg`;
}

function parseBatchMetaSimple(
  raw: string | null,
  fallbackCreatorId: string
): Pick<
  HandoverBatchMeta,
  'formNumber' | 'custodianEmployeeId' | 'custodianName' | 'custodianDepartmentName' | 'voided'
> {
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<HandoverBatchMeta>;
      if (parsed && typeof parsed === 'object') {
        return {
          formNumber: String(parsed.formNumber ?? 'INV-FORM'),
          custodianEmployeeId: String(parsed.custodianEmployeeId ?? ''),
          custodianName: String(parsed.custodianName ?? '保管人'),
          custodianDepartmentName: String(parsed.custodianDepartmentName ?? ''),
          voided: parsed.voided === true,
        };
      }
    } catch {
      /* ignore malformed meta */
    }
  }
  return {
    formNumber: 'INV-FORM',
    custodianEmployeeId: '',
    custodianName: '保管人',
    custodianDepartmentName: '',
    voided: false,
  };
}

/**
 * 批次讀取多張清點單之所有可檢視佐證照片（依 lineId 分組）。
 */
export async function listInventoryPhotosByBatchIds(
  batchIds: string[]
): Promise<{
  byLineId: Map<string, HandoverEvidencePhoto[]>;
  countByBatchId: Map<string, number>;
}> {
  const byLineId = new Map<string, HandoverEvidencePhoto[]>();
  const countByBatchId = new Map<string, number>();
  const validBatchIds = [...new Set(batchIds.filter(isUuid))];
  if (validBatchIds.length === 0) return { byLineId, countByBatchId };

  const rows = await getDb()
    .select({
      id: assetInventoryLinePhotos.id,
      batchId: assetInventoryLinePhotos.batchId,
      lineId: assetInventoryLinePhotos.lineId,
      fileName: assetInventoryLinePhotos.fileName,
      mimeType: assetInventoryLinePhotos.mimeType,
      fileSizeBytes: assetInventoryLinePhotos.fileSizeBytes,
      scanStatus: assetInventoryLinePhotos.scanStatus,
      uploadedByEmployeeId: assetInventoryLinePhotos.uploadedByEmployeeId,
      uploadedByName: employees.name,
      createdAt: assetInventoryLinePhotos.createdAt,
    })
    .from(assetInventoryLinePhotos)
    .innerJoin(
      employees,
      eq(employees.id, assetInventoryLinePhotos.uploadedByEmployeeId)
    )
    .where(inArray(assetInventoryLinePhotos.batchId, validBatchIds))
    .orderBy(asc(assetInventoryLinePhotos.createdAt));

  for (const r of rows) {
    if (!isServablePhotoScan(r.scanStatus)) continue;
    const urls = buildInventoryPhotoUrls(r.batchId, r.lineId, r.id);
    const createdAtIso =
      r.createdAt instanceof Date
        ? r.createdAt.toISOString()
        : String(r.createdAt);
    const photo: HandoverEvidencePhoto = {
      id: r.id,
      batchId: r.batchId,
      lineId: r.lineId,
      fileName: r.fileName,
      mimeType: r.mimeType,
      fileSizeBytes: Number(r.fileSizeBytes),
      uploadedByEmployeeId: r.uploadedByEmployeeId,
      uploadedByName: r.uploadedByName,
      createdAt: createdAtIso,
      previewUrl: urls.previewUrl,
      downloadUrl: urls.downloadUrl,
    };

    const arr = byLineId.get(r.lineId) ?? [];
    arr.push(photo);
    byLineId.set(r.lineId, arr);
    countByBatchId.set(r.batchId, (countByBatchId.get(r.batchId) ?? 0) + 1);
  }

  return { byLineId, countByBatchId };
}

/**
 * 被盤點人（保管人）針對某項次上傳現場位置佐證照片：
 * - 通過檔案大小、圖片特徵碼（JPEG/PNG/WebP/HEIC/HEIF）與安全掃描
 * - 寫入後立即觸發即時推播（SSE），讓正在查看清單的盤點人毫秒級看到這張照片！
 */
export async function uploadInventoryLinePhoto(
  actor: RegisterActor,
  input: {
    batchId: string;
    lineId: string;
    file: unknown;
  }
): Promise<
  | { ok: true; photo: HandoverEvidencePhoto }
  | { ok: false; error: string; status?: number }
> {
  if (!actor) {
    return { ok: false, error: '請先登入系統', status: 401 };
  }
  if (!isUuid(input.batchId) || !isUuid(input.lineId)) {
    return { ok: false, error: '清點單或明細項次識別碼不正確', status: 400 };
  }
  if (!(input.file instanceof File)) {
    return { ok: false, error: '請選擇要上傳的佐證照片', status: 400 };
  }

  const sizeCheck = validateAttachmentFile({ sizeBytes: input.file.size });
  if (!sizeCheck.ok) {
    return { ok: false, error: sizeCheck.error, status: 400 };
  }

  let scanner;
  try {
    scanner = scannerConfig();
  } catch (err) {
    if (err instanceof ScannerUnavailable) {
      return {
        ok: false,
        error: '附件安全掃描服務未設定，暫時無法上傳照片，請聯絡系統管理員',
        status: 503,
      };
    }
    throw err;
  }

  const bytes = new Uint8Array(await input.file.arrayBuffer());
  if (bytes.length !== input.file.size || bytes.length === 0) {
    return { ok: false, error: '照片檔案內容不完整，請重新選擇', status: 400 };
  }

  const mime = sniffAllowedType(bytes);
  if (!mime || !ALLOWED_PHOTO_MIMES.has(mime)) {
    return {
      ok: false,
      error: '僅接受 JPEG、PNG、WebP 或 iPhone HEIC／HEIF 照片格式',
      status: 400,
    };
  }

  const db = getDb();
  const [batch] = await db
    .select()
    .from(assetInventoryBatches)
    .where(
      and(
        eq(assetInventoryBatches.id, input.batchId),
        eq(assetInventoryBatches.sourceWorkbook, HANDOVER_WORKBOOK_MARKER)
      )
    );
  if (!batch) {
    return { ok: false, error: '找不到此張財產清點單', status: 404 };
  }

  const meta = parseBatchMetaSimple(batch.sourceSheet, batch.createdByEmployeeId);
  if (batch.status === 'locked' || meta.voided) {
    return {
      ok: false,
      error: '此張財產清點單已結案或已作廢，無法再上傳佐證照片',
      status: 409,
    };
  }

  const isCustodian = meta.custodianEmployeeId === actor.id;
  if (!isCustodian) {
    return {
      ok: false,
      error: `只有本單之被盤點人（保管人：${meta.custodianName}）可上傳該項次之位置佐證照片`,
      status: 403,
    };
  }

  const [line] = await db
    .select()
    .from(assetInventoryLines)
    .where(
      and(
        eq(assetInventoryLines.id, input.lineId),
        eq(assetInventoryLines.batchId, batch.id)
      )
    );
  if (!line) {
    return { ok: false, error: '找不到此筆財產盤點項次', status: 404 };
  }

  const [uploader] = await db
    .select({ id: employees.id, name: employees.name })
    .from(employees)
    .where(eq(employees.id, actor.id));
  const uploaderName = uploader?.name ?? meta.custodianName;

  const photoId = randomUUID();
  const finalKey = `asset-inventory/${batch.id}/${line.id}/${randomUUID()}`;
  const fileName = sanitizeFileName(input.file.name || 'evidence.jpg', mime);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const now = new Date();
  const nowIso = now.toISOString();

  // 先寫入隔離區並執行安全掃描，通過後再寫入正式目錄與資料庫紀錄
  await writeNew(quarantineKey(photoId), bytes);
  const verdict = await scanBytes(bytes, scanner);

  if (verdict === 'infected') {
    await removeKey(quarantineKey(photoId)).catch(() => undefined);
    return { ok: false, error: '照片未通過安全掃描，已拒絕上傳', status: 400 };
  }
  if (verdict === 'scan_failed') {
    await removeKey(quarantineKey(photoId)).catch(() => undefined);
    return { ok: false, error: '照片安全掃描失敗，請稍後重試', status: 503 };
  }

  await promote(quarantineKey(photoId), finalKey);

  const txOutcome = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`inv-line-photos:${line.id}`}, 0))`
    );

    const existingPhotos = await tx
      .select({ id: assetInventoryLinePhotos.id })
      .from(assetInventoryLinePhotos)
      .where(eq(assetInventoryLinePhotos.lineId, line.id));

    if (existingPhotos.length >= MAX_INVENTORY_LINE_PHOTOS) {
      return {
        ok: false as const,
        error: `每一盤點項次最多可上傳 ${MAX_INVENTORY_LINE_PHOTOS} 張佐證照片（可先移除舊照片後再上傳）`,
      };
    }

    await tx.insert(assetInventoryLinePhotos).values({
      id: photoId,
      batchId: batch.id,
      lineId: line.id,
      uploadedByEmployeeId: actor.id,
      storagePath: finalKey,
      fileName,
      mimeType: mime,
      fileSizeBytes: bytes.length,
      sha256,
      scanStatus: verdict,
      scannedAt: verdict === 'unscanned' ? null : now,
      createdAt: now,
    });

    // 同步標記 custodianUpdatedAt，讓清點人即時看出保管人剛補充了佐證照片
    const currentAnswers = (line.answers ?? {}) as Record<string, unknown>;
    await tx
      .update(assetInventoryLines)
      .set({
        answers: {
          ...currentAnswers,
          custodianUpdatedAt: nowIso,
        },
        updatedAt: now,
      })
      .where(eq(assetInventoryLines.id, line.id));

    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'asset_inventory_line.photo_uploaded',
      entityType: 'asset_inventory_batch',
      entityId: batch.id,
      details: {
        formNumber: meta.formNumber,
        lineId: line.id,
        assetTag: line.assetTag,
        photoId,
        fileName,
        mimeType: mime,
        sizeBytes: bytes.length,
      },
    });

    return { ok: true as const };
  });

  if (!txOutcome.ok) {
    await removeKey(finalKey).catch(() => undefined);
    return { ok: false, error: txOutcome.error, status: 409 };
  }

  const urls = buildInventoryPhotoUrls(batch.id, line.id, photoId);
  const photo: HandoverEvidencePhoto = {
    id: photoId,
    batchId: batch.id,
    lineId: line.id,
    fileName,
    mimeType: mime,
    fileSizeBytes: bytes.length,
    uploadedByEmployeeId: actor.id,
    uploadedByName: uploaderName,
    createdAt: nowIso,
    previewUrl: urls.previewUrl,
    downloadUrl: urls.downloadUrl,
  };

  const assetName =
    typeof (line.answers as Record<string, unknown> | null)?.assetName === 'string'
      ? String((line.answers as Record<string, unknown>).assetName)
      : line.assetTag;

  await publishInventoryRealtimeSignal({
    kind: 'photo_uploaded',
    batchId: batch.id,
    formNumber: meta.formNumber,
    actorId: actor.id,
    actorName: uploaderName,
    actorRole: 'custodian',
    summaryText: `保管人 ${uploaderName} 於項次「${line.assetTag} ${assetName}」上傳了位置佐證照片`,
    changedLineIds: [line.id],
    changedAssetTags: [line.assetTag],
  });

  return { ok: true, photo };
}

/**
 * 被盤點人（保管人）於清點單結案前移除自己上傳的佐證照片，並即時同步更新盤點人畫面。
 */
export async function removeInventoryLinePhoto(
  actor: RegisterActor,
  input: {
    batchId: string;
    lineId: string;
    photoId: string;
  }
): Promise<{ ok: true } | { ok: false; error: string; status?: number }> {
  if (!actor) return { ok: false, error: '請先登入系統', status: 401 };
  if (
    !isUuid(input.batchId) ||
    !isUuid(input.lineId) ||
    !isUuid(input.photoId)
  ) {
    return { ok: false, error: '識別碼不正確', status: 400 };
  }

  const db = getDb();
  const [batch] = await db
    .select()
    .from(assetInventoryBatches)
    .where(
      and(
        eq(assetInventoryBatches.id, input.batchId),
        eq(assetInventoryBatches.sourceWorkbook, HANDOVER_WORKBOOK_MARKER)
      )
    );
  if (!batch) return { ok: false, error: '找不到此張財產清點單', status: 404 };

  const meta = parseBatchMetaSimple(batch.sourceSheet, batch.createdByEmployeeId);
  if (batch.status === 'locked' || meta.voided) {
    return { ok: false, error: '已結案或已作廢之清點單無法移除佐證照片', status: 409 };
  }

  if (meta.custodianEmployeeId !== actor.id) {
    return { ok: false, error: '只有本單之被盤點人（保管人）可以移除佐證照片', status: 403 };
  }

  const [photoRow] = await db
    .select()
    .from(assetInventoryLinePhotos)
    .where(
      and(
        eq(assetInventoryLinePhotos.id, input.photoId),
        eq(assetInventoryLinePhotos.batchId, batch.id),
        eq(assetInventoryLinePhotos.lineId, input.lineId)
      )
    );
  if (!photoRow) {
    return { ok: false, error: '找不到此張佐證照片', status: 404 };
  }

  const [line] = await db
    .select()
    .from(assetInventoryLines)
    .where(eq(assetInventoryLines.id, input.lineId));

  const now = new Date();
  const nowIso = now.toISOString();

  await db.transaction(async (tx) => {
    await tx
      .delete(assetInventoryLinePhotos)
      .where(eq(assetInventoryLinePhotos.id, photoRow.id));

    if (line) {
      const currentAnswers = (line.answers ?? {}) as Record<string, unknown>;
      await tx
        .update(assetInventoryLines)
        .set({
          answers: {
            ...currentAnswers,
            custodianUpdatedAt: nowIso,
          },
          updatedAt: now,
        })
        .where(eq(assetInventoryLines.id, line.id));
    }

    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'asset_inventory_line.photo_removed',
      entityType: 'asset_inventory_batch',
      entityId: batch.id,
      details: {
        formNumber: meta.formNumber,
        lineId: input.lineId,
        assetTag: line?.assetTag ?? '',
        photoId: photoRow.id,
        fileName: photoRow.fileName,
      },
    });
  });

  await removeKey(photoRow.storagePath).catch(() => undefined);
  await removeKey(quarantineKey(photoRow.id)).catch(() => undefined);
  await removeKey(
    inventoryPhotoDerivativeKey(batch.id, input.lineId, photoRow.id)
  ).catch(() => undefined);

  const [uploader] = await db
    .select({ name: employees.name })
    .from(employees)
    .where(eq(employees.id, actor.id));
  const actorName = uploader?.name ?? meta.custodianName;

  await publishInventoryRealtimeSignal({
    kind: 'photo_removed',
    batchId: batch.id,
    formNumber: meta.formNumber,
    actorId: actor.id,
    actorName,
    actorRole: 'custodian',
    summaryText: `保管人 ${actorName} 移除了項次「${line?.assetTag ?? ''}」的一張佐證照片`,
    changedLineIds: [input.lineId],
    changedAssetTags: line ? [line.assetTag] : [],
  });

  return { ok: true };
}

/**
 * 讀取佐證照片原檔或站內預覽圖（支援清點人、保管人、保管部門主管與財會／總務管理員權限檢核，並自動將 HEIC 轉為瀏覽器可顯示之 JPEG）。
 */
export async function readInventoryLinePhotoFor(input: {
  actor: RegisterActor;
  batchId: string;
  lineId: string;
  photoId: string;
  preview: boolean;
}): Promise<
  | { ok: true; bytes: Buffer; fileName: string; mimeType: string }
  | { ok: false; status: 401 | 403 | 404 | 409 }
> {
  const { actor, batchId, lineId, photoId, preview } = input;
  if (!actor) return { ok: false, status: 401 };
  if (!isUuid(batchId) || !isUuid(lineId) || !isUuid(photoId)) {
    return { ok: false, status: 404 };
  }

  const db = getDb();
  const [batch] = await db
    .select()
    .from(assetInventoryBatches)
    .where(
      and(
        eq(assetInventoryBatches.id, batchId),
        eq(assetInventoryBatches.sourceWorkbook, HANDOVER_WORKBOOK_MARKER)
      )
    );
  if (!batch) return { ok: false, status: 404 };

  const meta = parseBatchMetaSimple(batch.sourceSheet, batch.createdByEmployeeId);
  const isInspectorOrAdmin =
    canMaintainRegister(actor) || batch.createdByEmployeeId === actor.id;
  const isCustodian = meta.custodianEmployeeId === actor.id;

  if (!isInspectorOrAdmin && !isCustodian) {
    const managedDepts = await db
      .select({ name: departments.name })
      .from(departments)
      .where(
        and(
          eq(departments.managerEmployeeId, actor.id),
          eq(departments.active, true)
        )
      );
    const isDeptMgr = managedDepts.some(
      (d) => d.name === meta.custodianDepartmentName
    );
    if (!isDeptMgr) return { ok: false, status: 403 };
  }

  const [photoRow] = await db
    .select()
    .from(assetInventoryLinePhotos)
    .where(
      and(
        eq(assetInventoryLinePhotos.id, photoId),
        eq(assetInventoryLinePhotos.batchId, batchId),
        eq(assetInventoryLinePhotos.lineId, lineId)
      )
    );
  if (!photoRow) return { ok: false, status: 404 };
  if (!isServablePhotoScan(photoRow.scanStatus)) {
    return { ok: false, status: 409 };
  }

  let rawBytes: Buffer;
  try {
    rawBytes = await readNoFollow(photoRow.storagePath);
  } catch {
    return { ok: false, status: 404 };
  }

  if (sniffAllowedType(rawBytes) !== photoRow.mimeType) {
    return { ok: false, status: 409 };
  }

  if (!preview) {
    return {
      ok: true,
      bytes: rawBytes,
      fileName: photoRow.fileName,
      mimeType: photoRow.mimeType,
    };
  }

  const resolved = await resolveInlinePreviewBytes({
    sourceBytes: rawBytes,
    fileName: photoRow.fileName,
    mimeType: photoRow.mimeType,
    derivativeStorageKey: inventoryPhotoDerivativeKey(batchId, lineId, photoId),
  });
  if (!resolved.ok) {
    // 若 HEIC 轉檔套件未啟用，仍回傳原圖供支援 HEIC 的 Safari/iOS 直接顯示
    if (
      photoRow.mimeType === 'image/heic' ||
      photoRow.mimeType === 'image/heif'
    ) {
      return {
        ok: true,
        bytes: rawBytes,
        fileName: photoRow.fileName,
        mimeType: photoRow.mimeType,
      };
    }
    return { ok: false, status: 409 };
  }

  return {
    ok: true,
    bytes: resolved.bytes,
    fileName: resolved.fileName,
    mimeType: resolved.mimeType,
  };
}
