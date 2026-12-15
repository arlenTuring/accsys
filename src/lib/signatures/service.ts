import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { scanBytes, scannerConfig, ScannerUnavailable } from '@/lib/attachments/scan';
import { recordAudit } from '@/lib/audit/record';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { checkRecentAdminAuth } from '@/lib/auth/reauth';
import { DEFAULT_COMPANY_CODE } from '@/lib/company/service';
import { getDb, type Db } from '@/lib/db';
import {
  approvalStepSignatures,
  attachmentSealPlacements,
  companySeals,
  employeeSignatures,
  sealFulfillmentTasks,
} from '@/lib/db/schema';
import type { FormType } from '@/lib/procurement/form-registry';
import {
  COMPANY_SEAL_TYPE_MAP,
  type CompanySealTypeCode,
} from '@/lib/signatures/constants';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0] | Db;

export type EmployeeSignatureItem = {
  id: string;
  label: string;
  imageDataUrl: string;
  widthPx: number;
  heightPx: number;
  isDefault: boolean;
  createdAt: string;
};

export type CompanySealItem = {
  id: string;
  companyCode: string;
  name: string;
  sealType: CompanySealTypeCode;
  sealTypeLabel: string;
  widthMm: number;
  heightMm: number;
  imageDataUrl: string;
  autoStampInternalForms: boolean;
  active: boolean;
  sortOrder: number;
  updatedAt: string;
};

const MAX_SIGNATURES_PER_EMPLOYEE = 6;
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const PNG_MAGIC_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const MAX_PNG_DIMENSION_PX = 2400;
const PNG_ALLOWED_DEPTHS_BY_COLOR_TYPE: Readonly<Record<number, ReadonlySet<number>>> = {
  0: new Set([1, 2, 4, 8, 16]), // Grayscale
  2: new Set([8, 16]), // Truecolor RGB
  3: new Set([1, 2, 4, 8]), // Indexed-color (requires PLTE before IDAT)
  4: new Set([8, 16]), // Grayscale + Alpha
  6: new Set([8, 16]), // Truecolor RGBA
};

export type VerifiedPngInfo =
  | { ok: true; widthPx: number; heightPx: number; byteLength: number }
  | { ok: false; reason: 'magic_mismatch' | 'invalid_ihdr' | 'invalid_dimensions' | 'corrupt_chunks' };

/**
 * ISS-097 (含複查加固): Strictly verifies PNG 8-byte magic signature, IHDR header dimensions (1..maxDimensionPx),
 * W3C/ISO PNG spec (colorType, bitDepth) valid pairings, PLTE presence before IDAT for indexed-color PNGs,
 * at least one non-empty IDAT chunk, and clean IEND termination without trailing bytes.
 */
export function parseVerifiedPngBytes(
  bytes: Uint8Array,
  options?: { maxDimensionPx?: number },
): VerifiedPngInfo {
  const maxDim = options?.maxDimensionPx ?? MAX_PNG_DIMENSION_PX;
  // Minimum valid PNG: 8 (magic) + 25 (IHDR) + 12 (IDAT header/crc) + 12 (IEND) = 57 bytes
  if (bytes.length < 45) {
    return { ok: false, reason: 'magic_mismatch' };
  }
  for (let i = 0; i < PNG_MAGIC_BYTES.length; i++) {
    if (bytes[i] !== PNG_MAGIC_BYTES[i]) {
      return { ok: false, reason: 'magic_mismatch' };
    }
  }

  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrLen = buf.readUInt32BE(8);
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  if (ihdrLen !== 13 || ihdrType !== 'IHDR' || buf.length < 33) {
    return { ok: false, reason: 'invalid_ihdr' };
  }

  const widthPx = buf.readUInt32BE(16);
  const heightPx = buf.readUInt32BE(20);
  if (widthPx < 1 || widthPx > maxDim || heightPx < 1 || heightPx > maxDim) {
    return { ok: false, reason: 'invalid_dimensions' };
  }

  const bitDepth = buf[24]!;
  const colorType = buf[25]!;
  const compression = buf[26]!;
  const filter = buf[27]!;
  const interlace = buf[28]!;
  const allowedDepths = PNG_ALLOWED_DEPTHS_BY_COLOR_TYPE[colorType];
  if (
    !allowedDepths ||
    !allowedDepths.has(bitDepth) ||
    compression !== 0 ||
    filter !== 0 ||
    (interlace !== 0 && interlace !== 1)
  ) {
    return { ok: false, reason: 'invalid_ihdr' };
  }

  // Walk PNG chunks from offset 8 to confirm framing integrity, PLTE/IDAT rules, and exact IEND end.
  let offset = 8;
  let hasPlte = false;
  let hasIdat = false;
  let sawIend = false;
  while (offset < buf.length) {
    if (offset + 12 > buf.length) {
      return { ok: false, reason: 'corrupt_chunks' };
    }
    const chunkLen = buf.readUInt32BE(offset);
    const chunkType = buf.subarray(offset + 4, offset + 8).toString('ascii');
    if (!/^[A-Za-z]{4}$/.test(chunkType)) {
      return { ok: false, reason: 'corrupt_chunks' };
    }
    const nextOffset = offset + 12 + chunkLen;
    if (nextOffset > buf.length || nextOffset < offset) {
      return { ok: false, reason: 'corrupt_chunks' };
    }
    if (chunkType === 'PLTE') {
      if (hasIdat || chunkLen < 3 || chunkLen > 768 || chunkLen % 3 !== 0) {
        return { ok: false, reason: 'corrupt_chunks' };
      }
      hasPlte = true;
    }
    if (chunkType === 'IDAT' && chunkLen > 0) {
      if (colorType === 3 && !hasPlte) {
        return { ok: false, reason: 'corrupt_chunks' };
      }
      hasIdat = true;
    }
    if (chunkType === 'IEND') {
      if (chunkLen !== 0 || nextOffset !== buf.length) {
        return { ok: false, reason: 'corrupt_chunks' };
      }
      sawIend = true;
      offset = nextOffset;
      break;
    }
    offset = nextOffset;
  }

  if (!hasIdat || !sawIend || offset !== buf.length) {
    return { ok: false, reason: 'corrupt_chunks' };
  }

  return { ok: true, widthPx, heightPx, byteLength: buf.length };
}

function decodePngDataUrlToBuffer(raw: string, maxChars: number): Buffer | null {
  if (!raw.startsWith(PNG_DATA_URL_PREFIX)) return null;
  if (raw.length <= PNG_DATA_URL_PREFIX.length || raw.length > maxChars) return null;
  const body = raw.slice(PNG_DATA_URL_PREFIX.length).replace(/\s+/g, '');
  if (!body || body.length % 4 !== 0) return null;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body)) {
    return null;
  }
  const buf = Buffer.from(body, 'base64');
  return buf.length > 0 ? buf : null;
}

export async function validateAndScanPngDataUrl(input: {
  rawDataUrl: string;
  maxChars: number;
  maxDimensionPx?: number;
  actorEmployeeId: string;
  auditEntity: 'employee_signature' | 'company_seal';
  invalidFormatMessage: string;
}): Promise<
  | { ok: true; png: { widthPx: number; heightPx: number; byteLength: number } }
  | { ok: false; error: string }
> {
  const bytes = decodePngDataUrlToBuffer(input.rawDataUrl, input.maxChars);
  if (!bytes) {
    return { ok: false, error: input.invalidFormatMessage };
  }

  let scanner;
  try {
    scanner = scannerConfig();
  } catch (err) {
    if (err instanceof ScannerUnavailable) {
      return { ok: false, error: '影像安全掃描服務未設定，暫時無法上傳，請聯絡系統管理員' };
    }
    throw err;
  }

  const verdict = await scanBytes(bytes, scanner);
  if (verdict === 'infected') {
    try {
      await recordAudit(getDb(), {
        actorEmployeeId: input.actorEmployeeId,
        action:
          input.auditEntity === 'employee_signature'
            ? 'employee_signature.scan_rejected'
            : 'company_seal.scan_rejected',
        entityType: input.auditEntity,
        entityId: input.actorEmployeeId,
        details: { reason: 'infected', byteLength: bytes.length },
      });
    } catch {
      /* do not mask virus rejection if audit write fails */
    }
    return { ok: false, error: '檔案未通過病毒安全掃描，已拒絕儲存' };
  }
  if (verdict !== 'clean' && verdict !== 'unscanned') {
    return { ok: false, error: '影像安全掃描失敗，請稍後再試或聯絡系統管理員' };
  }

  const png = parseVerifiedPngBytes(bytes, { maxDimensionPx: input.maxDimensionPx });
  if (!png.ok) {
    if (png.reason === 'invalid_dimensions') {
      return {
        ok: false,
        error: `PNG 影像像素尺寸超出允許範圍（寬高須介於 1 至 ${input.maxDimensionPx ?? MAX_PNG_DIMENSION_PX} px）`,
      };
    }
    return { ok: false, error: input.invalidFormatMessage };
  }

  return {
    ok: true,
    png: {
      widthPx: png.widthPx,
      heightPx: png.heightPx,
      byteLength: png.byteLength,
    },
  };
}

function mapSignatureRow(row: typeof employeeSignatures.$inferSelect): EmployeeSignatureItem {
  return {
    id: row.id,
    label: row.label,
    imageDataUrl: row.imageDataUrl,
    widthPx: row.widthPx,
    heightPx: row.heightPx,
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapCompanySealRow(row: typeof companySeals.$inferSelect): CompanySealItem {
  const sealType = (
    row.sealType in COMPANY_SEAL_TYPE_MAP ? row.sealType : 'other'
  ) as CompanySealTypeCode;
  return {
    id: row.id,
    companyCode: row.companyCode,
    name: row.name,
    sealType,
    sealTypeLabel: COMPANY_SEAL_TYPE_MAP[sealType]?.label ?? row.sealType,
    widthMm: Number(row.widthMm),
    heightMm: Number(row.heightMm),
    imageDataUrl: row.imageDataUrl,
    autoStampInternalForms: row.autoStampInternalForms,
    active: row.active,
    sortOrder: row.sortOrder,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listEmployeeSignatures(
  employeeId: string,
): Promise<EmployeeSignatureItem[]> {
  const rows = await getDb()
    .select()
    .from(employeeSignatures)
    .where(and(eq(employeeSignatures.employeeId, employeeId), eq(employeeSignatures.active, true)))
    .orderBy(desc(employeeSignatures.isDefault), desc(employeeSignatures.createdAt));
  return rows.map(mapSignatureRow);
}

export async function createEmployeeSignature(input: {
  label?: string;
  imageDataUrl: string;
  widthPx: number;
  heightPx: number;
  makeDefault?: boolean;
}): Promise<{ ok: true; signature: EmployeeSignatureItem } | { ok: false; error: string }> {
  const actor = await getCurrentEmployee();
  if (!actor || (actor as { accessEnabled?: boolean }).accessEnabled === false) {
    return { ok: false, error: '請先登入後再操作' };
  }

  const label = (input.label?.trim() || '預設簽名').slice(0, 40);
  const requestedWidthPx = Math.round(Number(input.widthPx));
  const requestedHeightPx = Math.round(Number(input.heightPx));
  if (
    !Number.isFinite(requestedWidthPx) ||
    requestedWidthPx <= 0 ||
    !Number.isFinite(requestedHeightPx) ||
    requestedHeightPx <= 0
  ) {
    return { ok: false, error: '簽章尺寸無效，請重新繪製' };
  }
  const imageDataUrl = input.imageDataUrl.trim();
  const verified = await validateAndScanPngDataUrl({
    rawDataUrl: imageDataUrl,
    maxChars: 600_000,
    maxDimensionPx: MAX_PNG_DIMENSION_PX,
    actorEmployeeId: actor.id,
    auditEntity: 'employee_signature',
    invalidFormatMessage: '簽章圖檔格式無效或檔案過大（請使用真實 PNG 圖檔，上限約 400KB）',
  });
  if (!verified.ok) {
    return verified;
  }
  // ISS-097 (複查加固): 一律採用伺服器實測解碼之 PNG IHDR 真實寬高，阻擋前端傳入偽造超大 widthPx / heightPx 破壞簽核排版
  const widthPx = verified.png.widthPx;
  const heightPx = verified.png.heightPx;

  return getDb().transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`employee-signatures:${actor.id}`}, 0))`,
    );
    const lockedRows = await tx
      .select({
        id: employeeSignatures.id,
        active: employeeSignatures.active,
        isDefault: employeeSignatures.isDefault,
      })
      .from(employeeSignatures)
      .where(eq(employeeSignatures.employeeId, actor.id))
      .for('update');
    const existing = lockedRows.filter((r) => r.active);

    if (existing.length >= MAX_SIGNATURES_PER_EMPLOYEE) {
      return {
        ok: false as const,
        error: `每人最多可儲存 ${MAX_SIGNATURES_PER_EMPLOYEE} 組簽章，請先刪除舊簽章`,
      };
    }

    const hasExistingDefault = existing.some((r) => r.isDefault);
    const shouldBeDefault = input.makeDefault !== false || existing.length === 0 || !hasExistingDefault;
    if (shouldBeDefault && lockedRows.length > 0) {
      await tx
        .update(employeeSignatures)
        .set({ isDefault: false, updatedAt: sql`now()` })
        .where(and(eq(employeeSignatures.employeeId, actor.id), eq(employeeSignatures.isDefault, true)));
    }

    const [created] = await tx
      .insert(employeeSignatures)
      .values({
        employeeId: actor.id,
        label,
        imageDataUrl,
        widthPx,
        heightPx,
        isDefault: shouldBeDefault,
        active: true,
      })
      .returning();

    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'employee_signature.created',
      entityType: 'employee_signature',
      entityId: created!.id,
      details: { label, widthPx, heightPx, isDefault: shouldBeDefault },
    });

    return { ok: true as const, signature: mapSignatureRow(created!) };
  });
}

export async function setDefaultEmployeeSignature(
  signatureId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await getCurrentEmployee();
  if (!actor || (actor as { accessEnabled?: boolean }).accessEnabled === false) {
    return { ok: false, error: '請先登入後再操作' };
  }
  if (!/^[0-9a-f-]{36}$/i.test(signatureId)) return { ok: false, error: '無效的簽章編號' };

  return getDb().transaction(async (tx) => {
    // ISS-100: Serialize concurrent default-switch requests per employee via advisory + row-level FOR UPDATE lock.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`employee-signatures:${actor.id}`}, 0))`,
    );
    const lockedRows = await tx
      .select({
        id: employeeSignatures.id,
        active: employeeSignatures.active,
        isDefault: employeeSignatures.isDefault,
      })
      .from(employeeSignatures)
      .where(eq(employeeSignatures.employeeId, actor.id))
      .for('update');

    const target = lockedRows.find((r) => r.id === signatureId && r.active);
    if (!target) return { ok: false as const, error: '找不到此簽章' };

    await tx
      .update(employeeSignatures)
      .set({ isDefault: false, updatedAt: sql`now()` })
      .where(
        and(
          eq(employeeSignatures.employeeId, actor.id),
          eq(employeeSignatures.isDefault, true),
          ne(employeeSignatures.id, target.id),
        ),
      );

    if (!target.isDefault) {
      await tx
        .update(employeeSignatures)
        .set({ isDefault: true, updatedAt: sql`now()` })
        .where(
          and(
            eq(employeeSignatures.id, target.id),
            eq(employeeSignatures.employeeId, actor.id),
            eq(employeeSignatures.active, true),
          ),
        );
    }

    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'employee_signature.set_default',
      entityType: 'employee_signature',
      entityId: target.id,
    });

    return { ok: true as const };
  });
}

export async function deleteEmployeeSignature(
  signatureId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await getCurrentEmployee();
  if (!actor || (actor as { accessEnabled?: boolean }).accessEnabled === false) {
    return { ok: false, error: '請先登入後再操作' };
  }
  if (!/^[0-9a-f-]{36}$/i.test(signatureId)) return { ok: false, error: '無效的簽章編號' };

  return getDb().transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`employee-signatures:${actor.id}`}, 0))`,
    );
    const lockedRows = await tx
      .select()
      .from(employeeSignatures)
      .where(eq(employeeSignatures.employeeId, actor.id))
      .for('update');

    const target = lockedRows.find((r) => r.id === signatureId && r.active);
    if (!target) return { ok: false as const, error: '找不到此簽章' };

    await tx
      .update(employeeSignatures)
      .set({ active: false, isDefault: false, updatedAt: sql`now()` })
      .where(eq(employeeSignatures.id, target.id));

    // ISS-100 (複查加固): 只要刪除此筆後剩餘啟用中簽章沒有任何一筆為 isDefault=true（包含歷史無預設資料之自癒），直接由已鎖定列自動遞補最新一筆為預設
    const remainingActive = lockedRows
      .filter((r) => r.id !== target.id && r.active)
      .sort((a, b) => {
        const ta = a.createdAt instanceof Date ? a.createdAt.getTime() : 0;
        const tb = b.createdAt instanceof Date ? b.createdAt.getTime() : 0;
        return tb - ta;
      });
    const hasRemainingDefault = remainingActive.some((r) => r.isDefault);
    if ((target.isDefault || !hasRemainingDefault) && remainingActive.length > 0) {
      const nextDefault = remainingActive[0]!;
      await tx
        .update(employeeSignatures)
        .set({ isDefault: true, updatedAt: sql`now()` })
        .where(eq(employeeSignatures.id, nextDefault.id));
    }

    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'employee_signature.deleted',
      entityType: 'employee_signature',
      entityId: target.id,
    });

    return { ok: true as const };
  });
}

async function requireCompanyAdmin() {
  const employee = await getCurrentEmployee();
  if (!employee) return null;
  if (employee.role === 'admin' || employee.permissions.includes('master_data.manage')) {
    return employee;
  }
  return null;
}

export async function listCompanySeals(
  companyCode: string = DEFAULT_COMPANY_CODE,
  options?: { activeOnly?: boolean },
): Promise<CompanySealItem[]> {
  const conditions = [eq(companySeals.companyCode, companyCode)];
  if (options?.activeOnly) conditions.push(eq(companySeals.active, true));

  const rows = await getDb()
    .select()
    .from(companySeals)
    .where(and(...conditions))
    .orderBy(asc(companySeals.sortOrder), asc(companySeals.createdAt));

  return rows.map(mapCompanySealRow);
}

export async function listAutoStampInternalSeals(
  companyCode: string = DEFAULT_COMPANY_CODE,
): Promise<CompanySealItem[]> {
  const rows = await getDb()
    .select()
    .from(companySeals)
    .where(
      and(
        eq(companySeals.companyCode, companyCode),
        eq(companySeals.active, true),
        eq(companySeals.autoStampInternalForms, true),
      ),
    )
    .orderBy(asc(companySeals.sortOrder), asc(companySeals.createdAt));

  return rows.map(mapCompanySealRow);
}

export async function createCompanySeal(input: {
  companyCode?: string;
  name: string;
  sealType: string;
  widthMm: number;
  heightMm: number;
  imageDataUrl: string;
  autoStampInternalForms?: boolean;
}): Promise<
  | { ok: true; seal: CompanySealItem }
  | { ok: false; code?: 'reauth_required'; reauthUrl?: string; error: string }
> {
  const actor = await requireCompanyAdmin();
  if (!actor) return { ok: false, error: '需要主檔管理權限' };
  const reauth = checkRecentAdminAuth(actor, {
    returnTo: '/admin/company',
    actionLabel: '新增公司印鑑',
  });
  if (!reauth.ok) return reauth;

  const name = input.name.trim().slice(0, 60);
  if (!name) return { ok: false, error: '請填寫印章名稱' };

  if (!(input.sealType in COMPANY_SEAL_TYPE_MAP)) {
    return { ok: false, error: '請選擇有效的印鑑種類' };
  }
  const sealType = input.sealType as CompanySealTypeCode;

  const widthMm = Math.round(Number(input.widthMm) * 10) / 10;
  const heightMm = Math.round(Number(input.heightMm) * 10) / 10;
  if (
    !Number.isFinite(widthMm) ||
    widthMm < 5 ||
    widthMm > 120 ||
    !Number.isFinite(heightMm) ||
    heightMm < 5 ||
    heightMm > 120
  ) {
    return { ok: false, error: '印章物理尺寸須介於 5mm 至 120mm 之間' };
  }

  const imageDataUrl = input.imageDataUrl.trim();
  const verified = await validateAndScanPngDataUrl({
    rawDataUrl: imageDataUrl,
    maxChars: 1_200_000,
    maxDimensionPx: MAX_PNG_DIMENSION_PX,
    actorEmployeeId: actor.id,
    auditEntity: 'company_seal',
    invalidFormatMessage: '印章影像格式無效或過大（請使用真實去背 PNG，上限約 850KB）',
  });
  if (!verified.ok) {
    return verified;
  }

  const companyCode = (input.companyCode ?? DEFAULT_COMPANY_CODE).trim() || DEFAULT_COMPANY_CODE;
  const autoStampInternalForms = Boolean(input.autoStampInternalForms);

  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .insert(companySeals)
      .values({
        companyCode,
        name,
        sealType,
        widthMm: widthMm.toFixed(2),
        heightMm: heightMm.toFixed(2),
        imageDataUrl,
        autoStampInternalForms,
        active: true,
        createdByEmployeeId: actor.id,
      })
      .returning();

    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'company_seal.created',
      entityType: 'company_seal',
      entityId: row!.id,
      details: { name, sealType, widthMm, heightMm, autoStampInternalForms },
    });

    return { ok: true as const, seal: mapCompanySealRow(row!) };
  });
}

export async function updateCompanySeal(input: {
  sealId: string;
  name?: string;
  widthMm?: number;
  heightMm?: number;
  imageDataUrl?: string;
  active?: boolean;
  autoStampInternalForms?: boolean;
}): Promise<
  | { ok: true; seal: CompanySealItem }
  | { ok: false; code?: 'reauth_required'; reauthUrl?: string; error: string }
> {
  const actor = await requireCompanyAdmin();
  if (!actor) return { ok: false, error: '需要主檔管理權限' };
  const reauth = checkRecentAdminAuth(actor, {
    returnTo: '/admin/company',
    actionLabel: '修改公司印鑑',
  });
  if (!reauth.ok) return reauth;
  if (!/^[0-9a-f-]{36}$/i.test(input.sealId)) return { ok: false, error: '無效的印章編號' };

  let nextImageDataUrl: string | undefined;
  if (input.imageDataUrl !== undefined) {
    const trimmedUrl = input.imageDataUrl.trim();
    const verified = await validateAndScanPngDataUrl({
      rawDataUrl: trimmedUrl,
      maxChars: 1_200_000,
      maxDimensionPx: MAX_PNG_DIMENSION_PX,
      actorEmployeeId: actor.id,
      auditEntity: 'company_seal',
      invalidFormatMessage: '印章影像格式無效或過大（請使用真實去背 PNG，上限約 850KB）',
    });
    if (!verified.ok) return verified;
    nextImageDataUrl = trimmedUrl;
  }

  return getDb().transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(companySeals)
      .where(eq(companySeals.id, input.sealId));
    if (!existing) return { ok: false as const, error: '找不到此印章' };

    const name = input.name !== undefined ? input.name.trim().slice(0, 60) : existing.name;
    if (!name) return { ok: false as const, error: '印章名稱不可為空白' };

    const widthMm =
      input.widthMm !== undefined
        ? Math.round(Number(input.widthMm) * 10) / 10
        : Number(existing.widthMm);
    const heightMm =
      input.heightMm !== undefined
        ? Math.round(Number(input.heightMm) * 10) / 10
        : Number(existing.heightMm);
    if (
      !Number.isFinite(widthMm) ||
      widthMm < 5 ||
      widthMm > 120 ||
      !Number.isFinite(heightMm) ||
      heightMm < 5 ||
      heightMm > 120
    ) {
      return { ok: false as const, error: '印章物理尺寸須介於 5mm 至 120mm 之間' };
    }

    const active = input.active !== undefined ? Boolean(input.active) : existing.active;
    const autoStampInternalForms =
      input.autoStampInternalForms !== undefined
        ? Boolean(input.autoStampInternalForms)
        : existing.autoStampInternalForms;

    const [updated] = await tx
      .update(companySeals)
      .set({
        name,
        widthMm: widthMm.toFixed(2),
        heightMm: heightMm.toFixed(2),
        ...(nextImageDataUrl !== undefined ? { imageDataUrl: nextImageDataUrl } : {}),
        active,
        autoStampInternalForms,
        updatedAt: sql`now()`,
      })
      .where(eq(companySeals.id, existing.id))
      .returning();

    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'company_seal.updated',
      entityType: 'company_seal',
      entityId: updated!.id,
      details: { name, widthMm, heightMm, active, autoStampInternalForms },
    });

    return { ok: true as const, seal: mapCompanySealRow(updated!) };
  });
}

export async function deleteCompanySeal(
  sealId: string,
): Promise<{ ok: true } | { ok: false; code?: 'reauth_required'; reauthUrl?: string; error: string }> {
  const actor = await requireCompanyAdmin();
  if (!actor) return { ok: false, error: '需要主檔管理權限' };
  const reauth = checkRecentAdminAuth(actor, {
    returnTo: '/admin/company',
    actionLabel: '刪除公司印鑑',
  });
  if (!reauth.ok) return reauth;
  if (!/^[0-9a-f-]{36}$/i.test(sealId)) return { ok: false, error: '無效的印章編號' };

  return getDb().transaction(async (tx) => {
    // ISS-031: 已被附件蓋印座標／騎縫章或待用印任務引用時禁止硬刪除
    const [perforationRef] = await tx
      .select({ id: attachmentSealPlacements.id })
      .from(attachmentSealPlacements)
      .where(eq(attachmentSealPlacements.perforationSealId, sealId))
      .limit(1);
    if (perforationRef) {
      return {
        ok: false as const,
        error: '此印鑑已被附件騎縫章設定引用，請改為「停用」而非刪除。',
      };
    }
    const [placementJsonRef] = await tx
      .select({ id: attachmentSealPlacements.id })
      .from(attachmentSealPlacements)
      .where(
        sql`(${attachmentSealPlacements.placements}::text like ${'%' + sealId + '%'} or ${attachmentSealPlacements.aiSuggestedPlacements}::text like ${'%' + sealId + '%'})`,
      )
      .limit(1);
    if (placementJsonRef) {
      return {
        ok: false as const,
        error: '此印鑑已被附件蓋印座標引用，請改為「停用」而非刪除，以免影響既有用印設定。',
      };
    }
    const [openTask] = await tx
      .select({ id: sealFulfillmentTasks.id })
      .from(sealFulfillmentTasks)
      .where(eq(sealFulfillmentTasks.status, 'pending_stamp'))
      .limit(1);
    if (openTask) {
      return {
        ok: false as const,
        error: '目前仍有待用印任務，請先完成用印或改派後再刪除此印鑑；建議改用「停用」。',
      };
    }

    const [deleted] = await tx
      .delete(companySeals)
      .where(eq(companySeals.id, sealId))
      .returning({ id: companySeals.id, name: companySeals.name, sealType: companySeals.sealType });
    if (!deleted) return { ok: false as const, error: '找不到此印章' };

    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'company_seal.deleted',
      entityType: 'company_seal',
      entityId: deleted.id,
      details: { name: deleted.name, sealType: deleted.sealType },
    });

    return { ok: true as const };
  });
}

/**
 * Captures an immutable snapshot of `employeeId`'s active default handwritten
 * signature at the exact moment a form is submitted (`stepOrder = 0`) or an
 * approval step is approved (`stepOrder >= 1`).
 */
export async function snapshotEmployeeSignatureForStep(
  tx: Tx,
  input: {
    formType: FormType;
    formId: string;
    stepOrder: number;
    employeeId: string;
  },
): Promise<void> {
  const [sig] = await tx
    .select({
      id: employeeSignatures.id,
      imageDataUrl: employeeSignatures.imageDataUrl,
      widthPx: employeeSignatures.widthPx,
      heightPx: employeeSignatures.heightPx,
    })
    .from(employeeSignatures)
    .where(
      and(
        eq(employeeSignatures.employeeId, input.employeeId),
        eq(employeeSignatures.active, true),
      ),
    )
    .orderBy(desc(employeeSignatures.isDefault), desc(employeeSignatures.createdAt))
    .limit(1);

  if (!sig) return;

  await tx
    .insert(approvalStepSignatures)
    .values({
      formType: input.formType,
      formId: input.formId,
      stepOrder: input.stepOrder,
      signerEmployeeId: input.employeeId,
      signatureId: sig.id,
      imageDataUrl: sig.imageDataUrl,
      widthPx: sig.widthPx,
      heightPx: sig.heightPx,
    })
    .onConflictDoUpdate({
      target: [
        approvalStepSignatures.formType,
        approvalStepSignatures.formId,
        approvalStepSignatures.stepOrder,
      ],
      set: {
        signerEmployeeId: input.employeeId,
        signatureId: sig.id,
        imageDataUrl: sig.imageDataUrl,
        widthPx: sig.widthPx,
        heightPx: sig.heightPx,
        signedAt: sql`now()`,
      },
    });
}

export async function clearFormStepSignatures(
  tx: Tx,
  formType: FormType,
  formId: string,
): Promise<void> {
  await tx
    .delete(approvalStepSignatures)
    .where(
      and(
        eq(approvalStepSignatures.formType, formType),
        eq(approvalStepSignatures.formId, formId),
      ),
    );
}

export type ResolvedStepSignatureMap = {
  /** Keyed by stepOrder (0 = applicant, >=1 = step). */
  byStepOrder: Map<number, { imageDataUrl: string; widthPx: number; heightPx: number }>;
  /** Fallback active default signature keyed by employeeId (for pre-existing forms). */
  byEmployeeId: Map<string, { imageDataUrl: string; widthPx: number; heightPx: number }>;
};

export async function loadSignaturesForTimeline(
  formType: FormType,
  formId: string,
  employeeIds: string[],
): Promise<ResolvedStepSignatureMap> {
  const db = getDb();
  const uniqueEmpIds = [...new Set(employeeIds.filter(Boolean))];

  const [stepRows, empRows] = await Promise.all([
    db
      .select({
        stepOrder: approvalStepSignatures.stepOrder,
        imageDataUrl: approvalStepSignatures.imageDataUrl,
        widthPx: approvalStepSignatures.widthPx,
        heightPx: approvalStepSignatures.heightPx,
      })
      .from(approvalStepSignatures)
      .where(
        and(
          eq(approvalStepSignatures.formType, formType),
          eq(approvalStepSignatures.formId, formId),
        ),
      ),
    uniqueEmpIds.length > 0
      ? db
          .select({
            employeeId: employeeSignatures.employeeId,
            imageDataUrl: employeeSignatures.imageDataUrl,
            widthPx: employeeSignatures.widthPx,
            heightPx: employeeSignatures.heightPx,
            isDefault: employeeSignatures.isDefault,
          })
          .from(employeeSignatures)
          .where(
            and(
              inArray(employeeSignatures.employeeId, uniqueEmpIds),
              eq(employeeSignatures.active, true),
            ),
          )
          .orderBy(desc(employeeSignatures.isDefault), desc(employeeSignatures.createdAt))
      : Promise.resolve([]),
  ]);

  const byStepOrder = new Map<
    number,
    { imageDataUrl: string; widthPx: number; heightPx: number }
  >();
  for (const r of stepRows) {
    byStepOrder.set(r.stepOrder, {
      imageDataUrl: r.imageDataUrl,
      widthPx: r.widthPx,
      heightPx: r.heightPx,
    });
  }

  const byEmployeeId = new Map<
    string,
    { imageDataUrl: string; widthPx: number; heightPx: number }
  >();
  for (const r of empRows) {
    if (!byEmployeeId.has(r.employeeId)) {
      byEmployeeId.set(r.employeeId, {
        imageDataUrl: r.imageDataUrl,
        widthPx: r.widthPx,
        heightPx: r.heightPx,
      });
    }
  }

  return { byStepOrder, byEmployeeId };
}
