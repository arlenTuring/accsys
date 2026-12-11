import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { readNoFollow, writeNew } from '@/lib/attachments/storage';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { canReadForm, isUuid } from '@/lib/authz/forms';
import { DEFAULT_COMPANY_CODE, getCompanyProfileByCode } from '@/lib/company/service';
import { getDb } from '@/lib/db';
import {
  approvalSteps,
  attachmentSealPlacements,
  attachments,
  companySeals,
  procurementCases,
} from '@/lib/db/schema';
import { FORM_TABLE, type FormType } from '@/lib/procurement/form-registry';

function isFormType(value: string): value is FormType {
  return Object.prototype.hasOwnProperty.call(FORM_TABLE, value);
}
import {
  COMPANY_SEAL_TYPE_MAP,
  type CompanySealTypeCode,
} from '@/lib/signatures/constants';
import {
  stampDocumentToPdf,
  type ResolvedSealAsset,
  type SealPlacementBox,
} from '@/lib/signatures/pdf-stamp-engine';

/**
 * Public metadata of a company seal exposed to the placement designer UI.
 * Deliberately excludes `imageDataUrl` so raw seal images are never leaked
 * before final approval.
 */
export type SealCatalogEntry = {
  id: string;
  name: string;
  sealType: CompanySealTypeCode;
  sealTypeLabel: string;
  widthMm: number;
  heightMm: number;
};

export type AttachmentSealPlacementConfig = {
  attachmentId: string;
  formStatus: string;
  canEditPlacements: boolean;
  companyKeywords: string[];
  sealsCatalog: SealCatalogEntry[];
  placements: SealPlacementBox[];
  enablePerforation: boolean;
  perforationSealId: string | null;
  hasStampedOutput: boolean;
};

export type AttachmentSealSummary = {
  boxCount: number;
  enablePerforation: boolean;
  canDownloadStamped: boolean;
};

function sanitizePlacements(raw: unknown): SealPlacementBox[] {
  if (!Array.isArray(raw)) return [];
  const out: SealPlacementBox[] = [];
  for (const item of raw.slice(0, 80)) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const id = typeof o.id === 'string' && o.id ? o.id.slice(0, 64) : crypto.randomUUID();
    const sealId = typeof o.sealId === 'string' ? o.sealId : '';
    if (!isUuid(sealId)) continue;
    const sealName = typeof o.sealName === 'string' ? o.sealName.slice(0, 60) : '公司印章';
    const sealType = (
      typeof o.sealType === 'string' && o.sealType in COMPANY_SEAL_TYPE_MAP
        ? o.sealType
        : 'other'
    ) as CompanySealTypeCode;
    let clipSlice: SealPlacementBox['clipSlice'] | undefined;
    if (o.clipSlice && typeof o.clipSlice === 'object') {
      const c = o.clipSlice as Record<string, unknown>;
      const sc = Math.floor(Number(c.sliceCount) || 0);
      const si = Math.floor(Number(c.sliceIndex) || 0);
      if (sc >= 2 && sc <= 24 && si >= 0 && si < sc) {
        clipSlice = { sliceIndex: si, sliceCount: sc };
      }
    }
    const pageIndex = Math.max(0, Math.min(200, Math.floor(Number(o.pageIndex) || 0)));
    const xRatio = Math.max(0, Math.min(0.998, Number(o.xRatio) || 0));
    const yRatio = Math.max(0, Math.min(0.995, Number(o.yRatio) || 0));
    const widthMm = Math.max(clipSlice ? 1.5 : 5, Math.min(120, Number(o.widthMm) || 30));
    const heightMm = Math.max(5, Math.min(120, Number(o.heightMm) || 30));
    out.push({
      id,
      sealId,
      sealName,
      sealType,
      pageIndex,
      xRatio,
      yRatio,
      widthMm,
      heightMm,
      ...(clipSlice ? { clipSlice } : {}),
    });
  }
  return out;
}

async function resolveFormContext(
  formType: FormType,
  formId: string,
  actor: { id: string; role: string; permissions: readonly string[] },
): Promise<{
  status: string;
  canEdit: boolean;
} | null> {
  const db = getDb();
  const [header] = await db.execute<{
    status: string;
    current_step_order: number | null;
    applicant_employee_id: string;
    procurement_case_id: string | null;
  }>(sql`
    select status,
           current_step_order,
           applicant_employee_id,
           ${formType === 'custom' ? sql`null::uuid as procurement_case_id` : sql`procurement_case_id`}
      from ${sql.identifier(FORM_TABLE[formType])}
     where id = ${formId}
  `);
  if (!header) return null;

  const isAdminOrMaster =
    actor.role === 'admin' || actor.permissions.includes('master_data.manage');
  const isApplicant = header.applicant_employee_id === actor.id;

  let isFiler = false;
  if (header.procurement_case_id) {
    const [c] = await db
      .select({ createdBy: procurementCases.createdByEmployeeId })
      .from(procurementCases)
      .where(eq(procurementCases.id, header.procurement_case_id))
      .limit(1);
    isFiler = c?.createdBy === actor.id;
  }

  let isCurrentApprover = false;
  if (header.status === 'pending_approval' && header.current_step_order !== null) {
    const [step] = await db
      .select({ approverEmployeeId: approvalSteps.approverEmployeeId })
      .from(approvalSteps)
      .where(
        and(
          eq(approvalSteps.formType, formType),
          eq(approvalSteps.formId, formId),
          eq(approvalSteps.stepOrder, header.current_step_order),
        ),
      )
      .limit(1);
    isCurrentApprover = step?.approverEmployeeId === actor.id;
  }

  // Before approval: applicant, filer, current approver, or admin can adjust seal positions.
  // After approval: admin / master_data.manage (or applicant if not yet stamped) can still set positions.
  const canEdit =
    header.status !== 'withdrawn' &&
    (isAdminOrMaster ||
      (header.status !== 'approved' && (isApplicant || isFiler || isCurrentApprover)) ||
      (header.status === 'approved' && (isApplicant || isFiler)));

  return { status: header.status, canEdit };
}

export async function getAttachmentSealPlacementConfig(
  attachmentId: string,
): Promise<{ ok: true; config: AttachmentSealPlacementConfig } | { ok: false; error: string }> {
  const actor = await getCurrentEmployee();
  if (!actor) return { ok: false, error: '請先登入' };
  if (!isUuid(attachmentId)) return { ok: false, error: '無效的附件編號' };

  const db = getDb();
  const [att] = await db
    .select()
    .from(attachments)
    .where(eq(attachments.id, attachmentId))
    .limit(1);
  if (!att || !isFormType(att.formType)) return { ok: false, error: '找不到此附件' };
  if (!(await canReadForm(actor, att.formType, att.formId))) {
    return { ok: false, error: '您沒有權限檢視此單據附件' };
  }

  const ctx = await resolveFormContext(att.formType, att.formId, actor);
  if (!ctx) return { ok: false, error: '找不到單據主檔' };

  const [sealRows, existingRows, companyProfile] = await Promise.all([
    db
      .select({
        id: companySeals.id,
        name: companySeals.name,
        sealType: companySeals.sealType,
        widthMm: companySeals.widthMm,
        heightMm: companySeals.heightMm,
      })
      .from(companySeals)
      .where(
        and(
          eq(companySeals.companyCode, DEFAULT_COMPANY_CODE),
          eq(companySeals.active, true),
        ),
      )
      .orderBy(asc(companySeals.sortOrder), asc(companySeals.createdAt)),
    db
      .select()
      .from(attachmentSealPlacements)
      .where(eq(attachmentSealPlacements.attachmentId, attachmentId))
      .limit(1),
    getCompanyProfileByCode(DEFAULT_COMPANY_CODE).catch(() => null),
  ]);

  const sealsCatalog: SealCatalogEntry[] = sealRows.map((r) => {
    const st = (
      r.sealType in COMPANY_SEAL_TYPE_MAP ? r.sealType : 'other'
    ) as CompanySealTypeCode;
    return {
      id: r.id,
      name: r.name,
      sealType: st,
      sealTypeLabel: COMPANY_SEAL_TYPE_MAP[st]?.label ?? r.sealType,
      widthMm: Number(r.widthMm),
      heightMm: Number(r.heightMm),
    };
  });

  const companyKeywords = [
    companyProfile?.legalName,
    companyProfile?.taxId,
    ...(companyProfile?.nameAliases ?? []),
  ].filter((v): v is string => Boolean(v && v.trim()));

  const existing = existingRows[0];
  const placements = existing ? sanitizePlacements(existing.placements) : [];

  return {
    ok: true,
    config: {
      attachmentId,
      formStatus: ctx.status,
      canEditPlacements: ctx.canEdit,
      companyKeywords,
      sealsCatalog,
      placements,
      enablePerforation: existing?.enablePerforation ?? false,
      perforationSealId: existing?.perforationSealId ?? null,
      hasStampedOutput:
        ctx.status === 'approved' &&
        (placements.length > 0 || Boolean(existing?.enablePerforation)),
    },
  };
}

export async function saveAttachmentSealPlacement(input: {
  attachmentId: string;
  placements: SealPlacementBox[];
  enablePerforation: boolean;
  perforationSealId: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await getCurrentEmployee();
  if (!actor) return { ok: false, error: '請先登入' };
  if (!isUuid(input.attachmentId)) return { ok: false, error: '無效的附件編號' };

  const db = getDb();
  const [att] = await db
    .select()
    .from(attachments)
    .where(eq(attachments.id, input.attachmentId))
    .limit(1);
  if (!att || !isFormType(att.formType)) return { ok: false, error: '找不到此附件' };
  if (!(await canReadForm(actor, att.formType, att.formId))) {
    return { ok: false, error: '無權限存取此單據' };
  }

  const ctx = await resolveFormContext(att.formType, att.formId, actor);
  if (!ctx || !ctx.canEdit) {
    return { ok: false, error: '目前單據狀態或您的身分無法修改用印位置' };
  }

  const cleanPlacements = sanitizePlacements(input.placements);
  const enablePerforation = Boolean(input.enablePerforation);
  const perforationSealId =
    enablePerforation && input.perforationSealId && isUuid(input.perforationSealId)
      ? input.perforationSealId
      : null;

  if (enablePerforation && !perforationSealId) {
    return { ok: false, error: '啟用騎縫章時請選擇要使用的印章' };
  }

  await db.transaction(async (tx) => {
    await tx
      .insert(attachmentSealPlacements)
      .values({
        attachmentId: att.id,
        formType: att.formType,
        formId: att.formId,
        placements: cleanPlacements,
        enablePerforation,
        perforationSealId,
        stampedStoragePath: null,
        stampedAt: null,
        updatedByEmployeeId: actor.id,
      })
      .onConflictDoUpdate({
        target: [attachmentSealPlacements.attachmentId],
        set: {
          placements: cleanPlacements,
          enablePerforation,
          perforationSealId,
          stampedStoragePath: null,
          stampedAt: null,
          updatedByEmployeeId: actor.id,
          updatedAt: sql`now()`,
        },
      });

    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'attachment_seal_placement.saved',
      entityType: att.formType,
      entityId: att.formId,
      details: {
        attachmentId: att.id,
        boxCount: cleanPlacements.length,
        enablePerforation,
      },
    });
  });

  return { ok: true };
}

export async function loadAttachmentSealSummaries(
  formType: string,
  formId: string,
  attachmentIds: string[],
): Promise<Record<string, AttachmentSealSummary>> {
  if (attachmentIds.length === 0 || !isFormType(formType)) return {};
  try {
    const db = getDb();
    const [rows, headerRows] = await Promise.all([
      db
        .select({
          attachmentId: attachmentSealPlacements.attachmentId,
          placements: attachmentSealPlacements.placements,
          enablePerforation: attachmentSealPlacements.enablePerforation,
        })
        .from(attachmentSealPlacements)
        .where(inArray(attachmentSealPlacements.attachmentId, attachmentIds)),
      db.execute<{ status: string }>(sql`
        select status from ${sql.identifier(FORM_TABLE[formType])} where id = ${formId}
      `),
    ]);
    const isApproved = headerRows[0]?.status === 'approved';
    const out: Record<string, AttachmentSealSummary> = {};
    for (const r of rows) {
      const boxCount = Array.isArray(r.placements) ? r.placements.length : 0;
      if (boxCount === 0 && !r.enablePerforation) continue;
      out[r.attachmentId] = {
        boxCount,
        enablePerforation: r.enablePerforation,
        canDownloadStamped: isApproved,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export async function buildStampedAttachmentPdf(
  attachmentId: string,
): Promise<
  | { ok: true; bytes: Uint8Array; fileName: string }
  | { ok: false; status: number; error: string }
> {
  const actor = await getCurrentEmployee();
  if (!actor) return { ok: false, status: 401, error: '請先登入' };
  if (!isUuid(attachmentId)) return { ok: false, status: 400, error: '無效的附件編號' };

  const db = getDb();
  const [att] = await db
    .select()
    .from(attachments)
    .where(eq(attachments.id, attachmentId))
    .limit(1);
  if (!att || !isFormType(att.formType)) {
    return { ok: false, status: 404, error: '找不到附件' };
  }
  if (!(await canReadForm(actor, att.formType, att.formId))) {
    return { ok: false, status: 403, error: '無權限讀取此附件' };
  }
  if (att.scanStatus === 'pending' || att.scanStatus === 'infected' || att.scanStatus === 'scan_failed') {
    return { ok: false, status: 409, error: '附件尚未通過安全掃描' };
  }

  const [header] = await db.execute<{ status: string }>(sql`
    select status from ${sql.identifier(FORM_TABLE[att.formType])} where id = ${att.formId}
  `);
  if (!header || header.status !== 'approved') {
    return {
      ok: false,
      status: 409,
      error: '此單據尚未完成最終簽核核准，核准通過後系統才會自動壓印正式印鑑',
    };
  }

  const [placementRow] = await db
    .select()
    .from(attachmentSealPlacements)
    .where(eq(attachmentSealPlacements.attachmentId, att.id))
    .limit(1);
  if (!placementRow) {
    return { ok: false, status: 404, error: '此附件尚未設定電子用印位置' };
  }

  const placements = sanitizePlacements(placementRow.placements);
  if (placements.length === 0 && !placementRow.enablePerforation) {
    return { ok: false, status: 400, error: '此附件未標註任何印章或騎縫章' };
  }

  const baseName = att.fileName.replace(/\.[^.]+$/, '');
  const outFileName = `【已用印】${baseName}.pdf`;

  if (placementRow.stampedStoragePath) {
    try {
      const cached = await readNoFollow(placementRow.stampedStoragePath);
      return { ok: true, bytes: new Uint8Array(cached), fileName: outFileName };
    } catch {
      // Regenerate if cache file missing
    }
  }

  const neededSealIds = new Set<string>(placements.map((p) => p.sealId));
  if (placementRow.enablePerforation && placementRow.perforationSealId) {
    neededSealIds.add(placementRow.perforationSealId);
  }

  const sealRows =
    neededSealIds.size > 0
      ? await db
          .select()
          .from(companySeals)
          .where(inArray(companySeals.id, [...neededSealIds]))
      : [];

  const sealsById = new Map<string, ResolvedSealAsset>();
  for (const s of sealRows) {
    sealsById.set(s.id, {
      id: s.id,
      widthMm: Number(s.widthMm),
      heightMm: Number(s.heightMm),
      imageDataUrl: s.imageDataUrl,
    });
  }

  const sourceBuf = await readNoFollow(att.storagePath);
  const stampedPdf = await stampDocumentToPdf({
    sourceBytes: new Uint8Array(sourceBuf),
    sourceMimeType: att.mimeType,
    placements,
    enablePerforation: placementRow.enablePerforation,
    perforationSealId: placementRow.perforationSealId,
    sealsById,
  });

  const digest = createHash('sha256').update(stampedPdf).digest('hex').slice(0, 16);
  const stampedPath = `stamped-attachments/${att.formType}/${att.formId}/${att.id}-${digest}.pdf`;
  await writeNew(stampedPath, stampedPdf);

  await db
    .update(attachmentSealPlacements)
    .set({
      stampedStoragePath: stampedPath,
      stampedAt: sql`now()`,
    })
    .where(eq(attachmentSealPlacements.id, placementRow.id));

  return { ok: true, bytes: stampedPdf, fileName: outFileName };
}
