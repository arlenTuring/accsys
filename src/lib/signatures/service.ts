import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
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

function isValidPngDataUrl(raw: string, maxChars: number): boolean {
  if (!raw.startsWith(PNG_DATA_URL_PREFIX)) return false;
  if (raw.length <= PNG_DATA_URL_PREFIX.length || raw.length > maxChars) return false;
  return /^[A-Za-z0-9+/=\s]+$/.test(raw.slice(PNG_DATA_URL_PREFIX.length));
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
  if (!actor) return { ok: false, error: '請先登入後再操作' };

  const label = (input.label?.trim() || '預設簽名').slice(0, 40);
  const widthPx = Math.round(Number(input.widthPx));
  const heightPx = Math.round(Number(input.heightPx));
  if (!Number.isFinite(widthPx) || widthPx <= 0 || !Number.isFinite(heightPx) || heightPx <= 0) {
    return { ok: false, error: '簽章尺寸無效，請重新繪製' };
  }
  const imageDataUrl = input.imageDataUrl.trim();
  if (!isValidPngDataUrl(imageDataUrl, 600_000)) {
    return { ok: false, error: '簽章圖檔格式無效或檔案過大（上限約 400KB PNG）' };
  }

  return getDb().transaction(async (tx) => {
    const existing = await tx
      .select({ id: employeeSignatures.id })
      .from(employeeSignatures)
      .where(and(eq(employeeSignatures.employeeId, actor.id), eq(employeeSignatures.active, true)));

    if (existing.length >= MAX_SIGNATURES_PER_EMPLOYEE) {
      return {
        ok: false as const,
        error: `每人最多可儲存 ${MAX_SIGNATURES_PER_EMPLOYEE} 組簽章，請先刪除舊簽章`,
      };
    }

    const shouldBeDefault = input.makeDefault !== false || existing.length === 0;
    if (shouldBeDefault && existing.length > 0) {
      await tx
        .update(employeeSignatures)
        .set({ isDefault: false, updatedAt: sql`now()` })
        .where(eq(employeeSignatures.employeeId, actor.id));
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
  if (!actor) return { ok: false, error: '請先登入後再操作' };
  if (!/^[0-9a-f-]{36}$/i.test(signatureId)) return { ok: false, error: '無效的簽章編號' };

  return getDb().transaction(async (tx) => {
    const [target] = await tx
      .select({ id: employeeSignatures.id })
      .from(employeeSignatures)
      .where(
        and(
          eq(employeeSignatures.id, signatureId),
          eq(employeeSignatures.employeeId, actor.id),
          eq(employeeSignatures.active, true),
        ),
      );
    if (!target) return { ok: false as const, error: '找不到此簽章' };

    await tx
      .update(employeeSignatures)
      .set({ isDefault: false, updatedAt: sql`now()` })
      .where(eq(employeeSignatures.employeeId, actor.id));

    await tx
      .update(employeeSignatures)
      .set({ isDefault: true, updatedAt: sql`now()` })
      .where(eq(employeeSignatures.id, target.id));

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
  if (!actor) return { ok: false, error: '請先登入後再操作' };
  if (!/^[0-9a-f-]{36}$/i.test(signatureId)) return { ok: false, error: '無效的簽章編號' };

  return getDb().transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(employeeSignatures)
      .where(
        and(
          eq(employeeSignatures.id, signatureId),
          eq(employeeSignatures.employeeId, actor.id),
          eq(employeeSignatures.active, true),
        ),
      );
    if (!target) return { ok: false as const, error: '找不到此簽章' };

    await tx
      .update(employeeSignatures)
      .set({ active: false, isDefault: false, updatedAt: sql`now()` })
      .where(eq(employeeSignatures.id, target.id));

    if (target.isDefault) {
      const [nextDefault] = await tx
        .select({ id: employeeSignatures.id })
        .from(employeeSignatures)
        .where(
          and(eq(employeeSignatures.employeeId, actor.id), eq(employeeSignatures.active, true)),
        )
        .orderBy(desc(employeeSignatures.createdAt))
        .limit(1);
      if (nextDefault) {
        await tx
          .update(employeeSignatures)
          .set({ isDefault: true, updatedAt: sql`now()` })
          .where(eq(employeeSignatures.id, nextDefault.id));
      }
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
}): Promise<{ ok: true; seal: CompanySealItem } | { ok: false; error: string }> {
  const actor = await requireCompanyAdmin();
  if (!actor) return { ok: false, error: '需要主檔管理權限' };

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
  if (!isValidPngDataUrl(imageDataUrl, 1_200_000)) {
    return { ok: false, error: '印章影像格式無效或過大（請使用去背 PNG，上限約 850KB）' };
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
  active?: boolean;
  autoStampInternalForms?: boolean;
}): Promise<{ ok: true; seal: CompanySealItem } | { ok: false; error: string }> {
  const actor = await requireCompanyAdmin();
  if (!actor) return { ok: false, error: '需要主檔管理權限' };
  if (!/^[0-9a-f-]{36}$/i.test(input.sealId)) return { ok: false, error: '無效的印章編號' };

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
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await requireCompanyAdmin();
  if (!actor) return { ok: false, error: '需要主檔管理權限' };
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
