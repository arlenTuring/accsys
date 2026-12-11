import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { readNoFollow, removeKey, writeNew } from '@/lib/attachments/storage';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { canReadForm, isFormType, isUuid } from '@/lib/authz/forms';
import { DEFAULT_COMPANY_CODE } from '@/lib/company/service';
import { getDb } from '@/lib/db';
import {
  attachmentSealPlacements,
  attachments,
  companyProfiles,
  companySeals,
  departments,
  employeeAccessRoles,
  employeeIdentities,
  employees,
  formDefinitions,
  formSubmissions,
  notifications,
  sealEditionDeliveries,
  sealFulfillmentTasks,
  sealStampedEditionFiles,
  sealStampedEditions,
} from '@/lib/db/schema';
import { isEmailDeliveryConfigured, sendEmail } from '@/lib/email/send';
import { FORM_LABELS, FORM_ROUTE_PREFIX, type FormType } from '@/lib/procurement/form-registry';
import {
  COMPANY_SEAL_TYPE_MAP,
  type CompanySealTypeCode,
} from '@/lib/signatures/constants';
import {
  stampDocumentToPdf,
  type ResolvedSealAsset,
  type SealPlacementBox,
} from '@/lib/signatures/pdf-stamp-engine';
import { notify, type Outbox, type Tx } from '@/lib/workflow/tx';
import { precomputeAiSealPlacementsForTask } from './ai-preplace';

const SEAL_DESIGNER_KEYS = new Set(['contract-seal', 'general-seal', 'invoice-seal']);
const SEAL_LEGACY_TYPES = new Set([
  'contract_seal_request',
  'general_seal_request',
  'invoice_seal_request',
]);

export type WorkbenchActor = {
  id: string;
  name?: string;
  role: string;
  roles?: readonly string[];
  permissions?: readonly string[];
} | null;

export function canExecuteSealWorkbench(actor: WorkbenchActor): boolean {
  if (!actor) return false;
  if (actor.role === 'admin' || actor.roles?.includes('admin')) return true;
  if (actor.role === 'seal_custodian' || actor.roles?.includes('seal_custodian')) return true;
  return Boolean(actor.permissions?.includes('seals.execute'));
}

export async function isSealApplicationFormInTx(
  tx: Tx,
  formType: FormType,
  formId: string,
): Promise<{ isSealForm: boolean; formTitle: string }> {
  if (SEAL_LEGACY_TYPES.has(formType)) {
    return { isSealForm: true, formTitle: FORM_LABELS[formType] };
  }
  if (formType === 'custom') {
    const [row] = await tx
      .select({
        key: formDefinitions.key,
        name: formDefinitions.name,
        legacyFormType: formDefinitions.legacyFormType,
      })
      .from(formSubmissions)
      .innerJoin(formDefinitions, eq(formDefinitions.id, formSubmissions.definitionId))
      .where(eq(formSubmissions.id, formId))
      .limit(1);
    if (
      row &&
      (SEAL_DESIGNER_KEYS.has(row.key) ||
        (row.legacyFormType && SEAL_LEGACY_TYPES.has(row.legacyFormType)))
    ) {
      return { isSealForm: true, formTitle: row.name };
    }
  }
  return { isSealForm: false, formTitle: FORM_LABELS[formType] ?? '申請單' };
}

/**
 * Invoked inside the approval transaction right when a form reaches `status = 'approved'`.
 * Creates the seal fulfillment task and notifies the designated company seal officer
 * (or all active `seal_custodian` holders).
 */
export async function enqueueSealFulfillmentOnApprovedInTx(
  tx: Tx,
  outbox: Outbox,
  input: {
    formType: FormType;
    formId: string;
    caseNumber: string;
    applicantEmployeeId: string;
    version: number;
  },
): Promise<string | null> {
  const check = await isSealApplicationFormInTx(tx, input.formType, input.formId);
  if (!check.isSealForm) return null;

  const [profile] = await tx
    .select({ sealOfficerEmployeeId: companyProfiles.sealOfficerEmployeeId })
    .from(companyProfiles)
    .where(eq(companyProfiles.code, DEFAULT_COMPANY_CODE))
    .limit(1);

  const custodianRows = await tx
    .select({ employeeId: employeeAccessRoles.employeeId })
    .from(employeeAccessRoles)
    .innerJoin(employees, eq(employees.id, employeeAccessRoles.employeeId))
    .where(
      and(
        eq(employeeAccessRoles.roleCode, 'seal_custodian'),
        eq(employees.accessEnabled, true),
      ),
    );

  const custodianIds = [...new Set(custodianRows.map((r) => r.employeeId))];

  // ISS-032: 預設用印負責人須仍在職啟用；否則改派首位在職 seal_custodian，皆無則群組待領（null）
  let preferredOfficerId = profile?.sealOfficerEmployeeId ?? null;
  if (preferredOfficerId) {
    const [officer] = await tx
      .select({ id: employees.id, accessEnabled: employees.accessEnabled })
      .from(employees)
      .where(eq(employees.id, preferredOfficerId))
      .limit(1);
    if (!officer?.accessEnabled) {
      preferredOfficerId = null;
    }
  }
  const assignedEmployeeId = preferredOfficerId ?? custodianIds[0] ?? null;

  const [task] = await tx
    .insert(sealFulfillmentTasks)
    .values({
      formType: input.formType,
      formId: input.formId,
      caseNumber: input.caseNumber,
      formTitle: check.formTitle,
      applicantEmployeeId: input.applicantEmployeeId,
      assignedEmployeeId,
      status: 'pending_stamp',
    })
    .onConflictDoUpdate({
      target: [sealFulfillmentTasks.formType, sealFulfillmentTasks.formId],
      set: {
        assignedEmployeeId,
        updatedAt: sql`now()`,
      },
    })
    .returning({ id: sealFulfillmentTasks.id });

  const recipients = new Set<string>();
  if (assignedEmployeeId) recipients.add(assignedEmployeeId);
  for (const id of custodianIds) recipients.add(id);

  for (const recipientId of recipients) {
    await notify(tx, outbox, {
      recipientEmployeeId: recipientId,
      type: 'seal_requested',
      formType: input.formType,
      formId: input.formId,
      caseNumber: input.caseNumber,
      version: input.version,
      message: `${check.formTitle} ${input.caseNumber} 已全數簽核通過，AI 已預先定位公司印鑑，請前往「用印工作台」檢查、調整並寄送給申請人`,
    });
  }

  return task?.id ?? null;
}

export async function countPendingSealTasks(actor: WorkbenchActor): Promise<number> {
  if (!canExecuteSealWorkbench(actor)) return 0;
  const rows = await getDb().execute<{ cnt: number }>(sql`
    select count(*)::int as cnt
    from seal_fulfillment_tasks
    where status = 'pending_stamp'
  `);
  return Number(rows[0]?.cnt ?? 0);
}

export type SealWorkbenchTaskListItem = {
  id: string;
  formType: string;
  formId: string;
  formHref: string;
  caseNumber: string;
  formTitle: string;
  subject: string;
  applicantId: string;
  applicantName: string;
  applicantCode: string;
  departmentName: string;
  assignedEmployeeId: string | null;
  assignedEmployeeName: string | null;
  status: 'pending_stamp' | 'stamped';
  latestEditionNumber: number;
  lastStampedAt: string | null;
  lastStampedByName: string | null;
  attachmentCount: number;
  createdAt: string;
};

async function resolveFormSubjectSummary(formType: string, formId: string): Promise<string> {
  const db = getDb();
  if (formType === 'contract_seal_request') {
    const [r] = await db.execute<{ subject: string | null; counterparty: string | null }>(sql`
      select subject, counterparty from contract_seal_requests where id = ${formId} limit 1
    `);
    return [r?.subject, r?.counterparty ? `（對象：${r.counterparty}）` : ''].filter(Boolean).join(' ');
  }
  if (formType === 'general_seal_request') {
    const [r] = await db.execute<{ document_description: string | null; remark: string | null }>(sql`
      select document_description, remark from general_seal_requests where id = ${formId} limit 1
    `);
    return [r?.document_description, r?.remark].filter(Boolean).join(' · ');
  }
  if (formType === 'invoice_seal_request') {
    const [r] = await db.execute<{ customer_name: string | null; total_amount: string | null }>(sql`
      select customer_name, total_amount::text from invoice_seal_requests where id = ${formId} limit 1
    `);
    return [r?.customer_name ? `買受人：${r.customer_name}` : '', r?.total_amount ? `NT$ ${Number(r.total_amount).toLocaleString()}` : ''].filter(Boolean).join(' · ');
  }
  if (formType === 'custom') {
    const [r] = await db.execute<{ data: Record<string, unknown> | null }>(sql`
      select data from form_submissions where id = ${formId} limit 1
    `);
    const d = r?.data ?? {};
    const subj =
      (typeof d.subject === 'string' ? d.subject : '') ||
      (typeof d.documentDescription === 'string' ? d.documentDescription : '') ||
      (typeof d.customerName === 'string' ? `買受人：${d.customerName}` : '') ||
      (typeof d.customerTitle === 'string' ? `買受人：${d.customerTitle}` : '');
    const cp =
      typeof d.counterparty === 'string' && d.counterparty
        ? `（對象：${d.counterparty}）`
        : typeof d.recipient === 'string' && d.recipient
          ? `（對象：${d.recipient}）`
          : '';
    return `${subj}${cp}`.trim();
  }
  return '';
}

export async function listSealWorkbenchTasks(
  actor: WorkbenchActor,
): Promise<SealWorkbenchTaskListItem[]> {
  if (!canExecuteSealWorkbench(actor)) return [];
  const db = getDb();
  const rows = await db.execute<{
    id: string;
    form_type: string;
    form_id: string;
    case_number: string;
    form_title: string;
    applicant_id: string;
    applicant_name: string;
    applicant_code: string;
    dept_name: string;
    assigned_id: string | null;
    assigned_name: string | null;
    status: 'pending_stamp' | 'stamped';
    latest_edition_number: number;
    last_stamped_at: Date | string | null;
    last_stamper_name: string | null;
    attachment_count: number;
    created_at: Date | string;
  }>(sql`
    select
      t.id,
      t.form_type,
      t.form_id,
      t.case_number,
      t.form_title,
      t.applicant_employee_id as applicant_id,
      app.name as applicant_name,
      app.employee_code as applicant_code,
      dept.name as dept_name,
      t.assigned_employee_id as assigned_id,
      asg.name as assigned_name,
      t.status,
      t.latest_edition_number,
      t.last_stamped_at,
      stm.name as last_stamper_name,
      (select count(*)::int from attachments a where a.form_type = t.form_type and a.form_id = t.form_id) as attachment_count,
      t.created_at
    from seal_fulfillment_tasks t
    join employees app on app.id = t.applicant_employee_id
    join departments dept on dept.id = app.department_id
    left join employees asg on asg.id = t.assigned_employee_id
    left join employees stm on stm.id = t.last_stamped_by_employee_id
    order by
      case when t.status = 'pending_stamp' then 0 else 1 end asc,
      coalesce(t.last_stamped_at, t.created_at) desc
    limit 100
  `);

  return Promise.all(
    rows.map(async (r) => {
      const prefix = FORM_ROUTE_PREFIX[r.form_type as FormType] ?? '/forms';
      const subject = await resolveFormSubjectSummary(r.form_type, r.form_id);
      return {
        id: r.id,
        formType: r.form_type,
        formId: r.form_id,
        formHref: `${prefix}/${r.form_id}`,
        caseNumber: r.case_number,
        formTitle: r.form_title,
        subject,
        applicantId: r.applicant_id,
        applicantName: r.applicant_name,
        applicantCode: r.applicant_code,
        departmentName: r.dept_name,
        assignedEmployeeId: r.assigned_id,
        assignedEmployeeName: r.assigned_name,
        status: r.status,
        latestEditionNumber: Number(r.latest_edition_number ?? 0),
        lastStampedAt: r.last_stamped_at ? new Date(r.last_stamped_at).toISOString() : null,
        lastStampedByName: r.last_stamper_name,
        attachmentCount: Number(r.attachment_count ?? 0),
        createdAt: new Date(r.created_at).toISOString(),
      };
    }),
  );
}

export type SealEditionFileView = {
  id: string;
  attachmentId: string;
  originalFileName: string;
  stampedFileName: string;
  fileSizeBytes: number;
  boxCount: number;
  enablePerforation: boolean;
  previewUrl: string;
  downloadUrl: string;
};

export type SealEditionRecipientView = {
  id: string;
  recipientEmployeeId: string | null;
  recipientName: string;
  recipientEmail: string;
  recipientKind: 'applicant' | 'colleague' | 'external';
  deliveredAt: string;
};

export type SealEditionView = {
  id: string;
  editionNumber: number;
  stampedByEmployeeId: string;
  stampedByName: string;
  stampedByCode: string;
  stampedAt: string;
  note: string;
  files: SealEditionFileView[];
  recipients: SealEditionRecipientView[];
};

export type FormSealEditionsSummary = {
  taskId: string;
  status: 'pending_stamp' | 'stamped';
  caseNumber: string;
  formTitle: string;
  assignedOfficerName: string | null;
  canOpenWorkbench: boolean;
  editions: SealEditionView[];
};

export async function getFormSealEditionsView(
  actor: WorkbenchActor,
  formType: string,
  formId: string,
): Promise<FormSealEditionsSummary | null> {
  if (!actor || !isFormType(formType) || !isUuid(formId)) return null;
  if (!(await canReadForm(actor, formType, formId))) return null;

  const db = getDb();
  const [task] = await db
    .select({
      id: sealFulfillmentTasks.id,
      status: sealFulfillmentTasks.status,
      caseNumber: sealFulfillmentTasks.caseNumber,
      formTitle: sealFulfillmentTasks.formTitle,
      assignedOfficerName: employees.name,
    })
    .from(sealFulfillmentTasks)
    .leftJoin(employees, eq(employees.id, sealFulfillmentTasks.assignedEmployeeId))
    .where(and(eq(sealFulfillmentTasks.formType, formType), eq(sealFulfillmentTasks.formId, formId)))
    .limit(1);

  if (!task) return null;

  const editionRows = await db
    .select({
      id: sealStampedEditions.id,
      editionNumber: sealStampedEditions.editionNumber,
      stampedByEmployeeId: sealStampedEditions.stampedByEmployeeId,
      stampedByName: employees.name,
      stampedByCode: employees.employeeCode,
      stampedAt: sealStampedEditions.stampedAt,
      note: sealStampedEditions.note,
    })
    .from(sealStampedEditions)
    .innerJoin(employees, eq(employees.id, sealStampedEditions.stampedByEmployeeId))
    .where(eq(sealStampedEditions.taskId, task.id))
    .orderBy(desc(sealStampedEditions.editionNumber));

  const editionIds = editionRows.map((e) => e.id);
  const [fileRows, deliveryRows] =
    editionIds.length > 0
      ? await Promise.all([
          db
            .select()
            .from(sealStampedEditionFiles)
            .where(inArray(sealStampedEditionFiles.editionId, editionIds))
            .orderBy(asc(sealStampedEditionFiles.createdAt)),
          db
            .select()
            .from(sealEditionDeliveries)
            .where(inArray(sealEditionDeliveries.editionId, editionIds))
            .orderBy(asc(sealEditionDeliveries.deliveredAt)),
        ])
      : [[], []];

  const editions: SealEditionView[] = editionRows.map((ed) => ({
    id: ed.id,
    editionNumber: ed.editionNumber,
    stampedByEmployeeId: ed.stampedByEmployeeId,
    stampedByName: ed.stampedByName,
    stampedByCode: ed.stampedByCode,
    stampedAt: new Date(ed.stampedAt).toISOString(),
    note: ed.note,
    files: fileRows
      .filter((f) => f.editionId === ed.id)
      .map((f) => ({
        id: f.id,
        attachmentId: f.attachmentId,
        originalFileName: f.originalFileName,
        stampedFileName: f.stampedFileName,
        fileSizeBytes: Number(f.fileSizeBytes),
        boxCount: f.boxCount,
        enablePerforation: f.enablePerforation,
        previewUrl: `/api/seal-editions/${f.id}?disposition=inline`,
        downloadUrl: `/api/seal-editions/${f.id}`,
      })),
    recipients: deliveryRows
      .filter((d) => d.editionId === ed.id)
      .map((d) => ({
        id: d.id,
        recipientEmployeeId: d.recipientEmployeeId,
        recipientName: d.recipientName,
        recipientEmail: d.recipientEmail,
        recipientKind: d.recipientKind as SealEditionRecipientView['recipientKind'],
        deliveredAt: new Date(d.deliveredAt).toISOString(),
      })),
  }));

  return {
    taskId: task.id,
    status: task.status as 'pending_stamp' | 'stamped',
    caseNumber: task.caseNumber,
    formTitle: task.formTitle,
    assignedOfficerName: task.assignedOfficerName ?? null,
    canOpenWorkbench: canExecuteSealWorkbench(actor),
    editions,
  };
}

export type CustodianSealAssetView = {
  id: string;
  name: string;
  sealType: CompanySealTypeCode;
  sealTypeLabel: string;
  widthMm: number;
  heightMm: number;
  imageDataUrl: string;
};

export type WorkbenchAttachmentItem = {
  id: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  previewUrl: string;
  placements: SealPlacementBox[];
  aiSuggestedPlacements: SealPlacementBox[];
  aiReason: string | null;
  enablePerforation: boolean;
  perforationSealId: string | null;
  hasManualAdjustments?: boolean;
};

export type WorkbenchTaskDetail = {
  taskId: string;
  formType: string;
  formId: string;
  formHref: string;
  caseNumber: string;
  formTitle: string;
  subject: string;
  requestedSealLabels: string[];
  status: 'pending_stamp' | 'stamped';
  latestEditionNumber: number;
  applicant: {
    id: string;
    employeeCode: string;
    name: string;
    departmentName: string;
    email: string;
  };
  sealsCatalog: CustodianSealAssetView[];
  attachments: WorkbenchAttachmentItem[];
  colleagues: {
    id: string;
    employeeCode: string;
    name: string;
    departmentName: string;
    title: string | null;
    email: string;
  }[];
  editions: SealEditionView[];
};

function parseClipSlice(raw: unknown): SealPlacementBox['clipSlice'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const c = raw as Record<string, unknown>;
  const sliceCount = Math.floor(Number(c.sliceCount) || 0);
  const sliceIndex = Math.floor(Number(c.sliceIndex) || 0);
  if (sliceCount < 2 || sliceCount > 24 || sliceIndex < 0 || sliceIndex >= sliceCount) {
    return undefined;
  }
  return { sliceIndex, sliceCount };
}

function sanitizeBoxes(raw: unknown): SealPlacementBox[] {
  if (!Array.isArray(raw)) return [];
  const out: SealPlacementBox[] = [];
  for (const item of raw.slice(0, 80)) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const sealId = typeof o.sealId === 'string' ? o.sealId : '';
    if (!isUuid(sealId)) continue;
    const sealType = (
      typeof o.sealType === 'string' && o.sealType in COMPANY_SEAL_TYPE_MAP
        ? o.sealType
        : 'other'
    ) as CompanySealTypeCode;
    const clipSlice = parseClipSlice(o.clipSlice);
    out.push({
      id: typeof o.id === 'string' && o.id ? o.id.slice(0, 64) : crypto.randomUUID(),
      sealId,
      sealName: typeof o.sealName === 'string' ? o.sealName.slice(0, 60) : '公司印章',
      sealType,
      pageIndex: Math.max(0, Math.min(200, Math.floor(Number(o.pageIndex) || 0))),
      xRatio: Math.max(0, Math.min(0.998, Number(o.xRatio) || 0)),
      yRatio: Math.max(0, Math.min(0.995, Number(o.yRatio) || 0)),
      widthMm: Math.max(clipSlice ? 1.5 : 5, Math.min(120, Number(o.widthMm) || 30)),
      heightMm: Math.max(5, Math.min(120, Number(o.heightMm) || 30)),
      ...(clipSlice ? { clipSlice } : {}),
    });
  }
  return out;
}

const REQUESTED_SEAL_CODE_LABELS: Record<string, string> = {
  perforation: '騎縫章',
  contract_seal: '合約專用章',
  registration_seal: '公司變更登記大章',
  invoice_seal: '統一發票專用章',
  bank_seal: '銀行印鑑章',
  customs_seal: '進出口報關章',
  signature: '代表人簽名／小章',
  e_signature: '電子簽章／小章',
};

export async function getSealWorkbenchTaskDetail(
  actor: WorkbenchActor,
  taskId: string,
): Promise<WorkbenchTaskDetail | null> {
  if (!canExecuteSealWorkbench(actor) || !isUuid(taskId)) return null;

  const db = getDb();
  const [task] = await db
    .select()
    .from(sealFulfillmentTasks)
    .where(eq(sealFulfillmentTasks.id, taskId))
    .limit(1);
  if (!task) return null;

  // Ensure AI pre-placement has run at least once
  if (!task.aiPreplacedAt) {
    await precomputeAiSealPlacementsForTask(task.id).catch(() => {});
  }

  const [applicantRows, sealRows, attRows, colleagueRows] = await Promise.all([
    db
      .select({
        id: employees.id,
        employeeCode: employees.employeeCode,
        name: employees.name,
        departmentName: departments.name,
        googleEmail: employees.googleEmail,
        boundEmail: employeeIdentities.email,
      })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .leftJoin(
        employeeIdentities,
        and(eq(employeeIdentities.employeeId, employees.id), isNull(employeeIdentities.revokedAt)),
      )
      .where(eq(employees.id, task.applicantEmployeeId))
      .limit(1),
    db
      .select()
      .from(companySeals)
      .where(and(eq(companySeals.companyCode, DEFAULT_COMPANY_CODE), eq(companySeals.active, true)))
      .orderBy(asc(companySeals.sortOrder), asc(companySeals.createdAt)),
    db
      .select()
      .from(attachments)
      .where(and(eq(attachments.formType, task.formType), eq(attachments.formId, task.formId)))
      .orderBy(asc(attachments.createdAt)),
    db
      .select({
        id: employees.id,
        employeeCode: employees.employeeCode,
        name: employees.name,
        departmentName: departments.name,
        title: employees.title,
        googleEmail: employees.googleEmail,
        boundEmail: employeeIdentities.email,
      })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .leftJoin(
        employeeIdentities,
        and(eq(employeeIdentities.employeeId, employees.id), isNull(employeeIdentities.revokedAt)),
      )
      .where(eq(employees.accessEnabled, true))
      .orderBy(asc(employees.employeeCode)),
  ]);

  const applicantRow = applicantRows[0];
  if (!applicantRow) return null;

  const attIds = attRows.map((a) => a.id);
  const placementRows =
    attIds.length > 0
      ? await db
          .select()
          .from(attachmentSealPlacements)
          .where(inArray(attachmentSealPlacements.attachmentId, attIds))
      : [];
  const placementByAtt = new Map(placementRows.map((p) => [p.attachmentId, p]));

  const { readRequestedSealCodes } = await import('./ai-preplace');
  const reqMeta = await readRequestedSealCodes(task.formType as FormType, task.formId);
  const subject = await resolveFormSubjectSummary(task.formType, task.formId);
  const editionsSummary = await getFormSealEditionsView(actor, task.formType, task.formId);
  const prefix = FORM_ROUTE_PREFIX[task.formType as FormType] ?? '/forms';

  return {
    taskId: task.id,
    formType: task.formType,
    formId: task.formId,
    formHref: `${prefix}/${task.formId}`,
    caseNumber: task.caseNumber,
    formTitle: task.formTitle,
    subject,
    requestedSealLabels: reqMeta.requestedCodes.map(
      (c) => REQUESTED_SEAL_CODE_LABELS[c] ?? c,
    ),
    status: task.status as 'pending_stamp' | 'stamped',
    latestEditionNumber: task.latestEditionNumber,
    applicant: {
      id: applicantRow.id,
      employeeCode: applicantRow.employeeCode,
      name: applicantRow.name,
      departmentName: applicantRow.departmentName,
      email: applicantRow.boundEmail ?? applicantRow.googleEmail ?? '',
    },
    sealsCatalog: sealRows.map((s) => ({
      id: s.id,
      name: s.name,
      sealType: s.sealType as CompanySealTypeCode,
      sealTypeLabel: COMPANY_SEAL_TYPE_MAP[s.sealType as CompanySealTypeCode]?.label ?? s.sealType,
      widthMm: Number(s.widthMm) || 30,
      heightMm: Number(s.heightMm) || 30,
      imageDataUrl: s.imageDataUrl,
    })),
    attachments: attRows
      .filter(
        (a) =>
          a.mimeType === 'application/pdf' || /^image\/(png|jpe?g)$/.test(a.mimeType),
      )
      .map((a) => {
        const p = placementByAtt.get(a.id);
        const curBoxes = sanitizeBoxes(p?.placements);
        const aiBoxes = sanitizeBoxes(p?.aiSuggestedPlacements);
        const hasManualAdjustments =
          Boolean(p?.updatedByEmployeeId) ||
          ((curBoxes.length > 0 || aiBoxes.length > 0) &&
            JSON.stringify(
              curBoxes.map((b) => [b.sealId, b.pageIndex, b.xRatio, b.yRatio, b.widthMm, b.heightMm]),
            ) !==
              JSON.stringify(
                aiBoxes.map((b) => [b.sealId, b.pageIndex, b.xRatio, b.yRatio, b.widthMm, b.heightMm]),
              ));
        return {
          id: a.id,
          fileName: a.fileName,
          mimeType: a.mimeType,
          fileSizeBytes: Number(a.fileSizeBytes),
          previewUrl: `/api/attachments/${a.id}/preview`,
          placements: curBoxes,
          aiSuggestedPlacements: aiBoxes,
          aiReason: p?.aiReason ?? null,
          enablePerforation: Boolean(p?.enablePerforation),
          perforationSealId: p?.perforationSealId ?? null,
          hasManualAdjustments,
        };
      }),
    colleagues: colleagueRows.map((c) => ({
      id: c.id,
      employeeCode: c.employeeCode,
      name: c.name,
      departmentName: c.departmentName,
      title: c.title,
      email: c.boundEmail ?? c.googleEmail ?? '',
    })),
    editions: editionsSummary?.editions ?? [],
  };
}

export type ExecuteStampAttachmentInput = {
  attachmentId: string;
  placements: unknown[];
  enablePerforation: boolean;
  perforationSealId: string | null;
};

export type ExecuteStampInput = {
  taskId: string;
  attachments: ExecuteStampAttachmentInput[];
  recipientEmployeeIds: string[];
  extraRecipients?: { name: string; email: string }[];
  note?: string;
  /** ISS-101: Optimistic concurrency guard against two custodians simultaneously stamping the same edition. */
  expectedNextEditionNumber?: number;
};

export async function executeStampAndDeliverEdition(
  actorInput?: WorkbenchActor,
  input?: ExecuteStampInput,
): Promise<
  | { ok: true; editionId: string; editionNumber: number }
  | { ok: false; error: string; conflict?: boolean }
> {
  const actor = actorInput ?? (await getCurrentEmployee());
  if (!actor || !canExecuteSealWorkbench(actor)) {
    return { ok: false, error: '您沒有公司用印作業權限（seals.execute）' };
  }
  if (!input || !isUuid(input.taskId)) {
    return { ok: false, error: '無效的用印任務編號' };
  }

  // ISS-038: 空收件人明確阻擋（在查詢 DB 前即阻擋，勿靜默補申請人）
  const requestedEmpIds = [...new Set((input.recipientEmployeeIds ?? []).filter(isUuid))];
  const hasExternal = (input.extraRecipients ?? []).some(
    (r) => typeof r?.email === 'string' && r.email.trim().includes('@'),
  );
  if (requestedEmpIds.length === 0 && !hasExternal) {
    return { ok: false, error: '請至少選擇一位收件人或填寫外部收件 Email' };
  }

  const db = getDb();
  const [task] = await db
    .select()
    .from(sealFulfillmentTasks)
    .where(eq(sealFulfillmentTasks.id, input.taskId))
    .limit(1);
  if (!task) return { ok: false, error: '找不到此用印任務' };

  if (
    typeof input.expectedNextEditionNumber === 'number' &&
    Number.isInteger(input.expectedNextEditionNumber) &&
    task.latestEditionNumber + 1 !== input.expectedNextEditionNumber
  ) {
    return {
      ok: false,
      conflict: true,
      error: `此用印任務剛由其他負責人產出新版次（目前最新為 v${task.latestEditionNumber}），請重新整理確認後再試`,
    };
  }

  const attRows = await db
    .select()
    .from(attachments)
    .where(and(eq(attachments.formType, task.formType), eq(attachments.formId, task.formId)))
    .orderBy(asc(attachments.createdAt));

  const stampableAtts = attRows.filter(
    (a) => a.mimeType === 'application/pdf' || /^image\/(png|jpe?g)$/.test(a.mimeType),
  );
  if (stampableAtts.length === 0) {
    return { ok: false, error: '此申請單沒有可蓋章的 PDF 或圖片附件' };
  }

  const sealRows = await db
    .select()
    .from(companySeals)
    .where(and(eq(companySeals.companyCode, DEFAULT_COMPANY_CODE), eq(companySeals.active, true)));
  const sealMap = new Map<string, ResolvedSealAsset>(
    sealRows.map((s) => [
      s.id,
      {
        id: s.id,
        name: s.name,
        sealType: s.sealType as CompanySealTypeCode,
        widthMm: Number(s.widthMm) || 30,
        heightMm: Number(s.heightMm) || 30,
        imageDataUrl: s.imageDataUrl,
      },
    ]),
  );

  const configByAttId = new Map(
    (input.attachments ?? []).map((c) => [c.attachmentId, c]),
  );

  // Validate at least one ACTIVE seal or active perforation seal is placed across attachments,
  // and reject any placement referencing a deactivated/deleted company seal (ISS-101 複查加固).
  let totalSealActions = 0;
  for (const att of stampableAtts) {
    const cfg = configByAttId.get(att.id);
    const boxes = sanitizeBoxes(cfg?.placements);
    for (const box of boxes) {
      if (!sealMap.has(box.sealId)) {
        return {
          ok: false,
          error: '所選用的公司印鑑已停用或不存在，請重新整理工作台並改選有效印鑑後再執行用印',
        };
      }
    }
    if (cfg?.enablePerforation) {
      if (!cfg.perforationSealId || !sealMap.has(cfg.perforationSealId)) {
        return {
          ok: false,
          error: '所選用的騎縫章印鑑已停用或未選擇，請改選有效印鑑後再執行用印',
        };
      }
      totalSealActions += 1;
    }
    totalSealActions += boxes.length;
  }
  if (totalSealActions === 0) {
    return { ok: false, error: '請至少放置一顆公司印章或啟用騎縫章後再執行用印寄送' };
  }

  const empRecipientRows =
    requestedEmpIds.length > 0
      ? await db
          .select({
            id: employees.id,
            name: employees.name,
            googleEmail: employees.googleEmail,
            boundEmail: employeeIdentities.email,
          })
          .from(employees)
          .leftJoin(
            employeeIdentities,
            and(
              eq(employeeIdentities.employeeId, employees.id),
              isNull(employeeIdentities.revokedAt),
            ),
          )
          .where(inArray(employees.id, requestedEmpIds))
      : [];

  const [stamperRow] = await db
    .select({ name: employees.name, employeeCode: employees.employeeCode })
    .from(employees)
    .where(eq(employees.id, actor.id))
    .limit(1);
  const stamperName = stamperRow?.name ?? actor.name ?? '用印管理員';

  const editionNumber = task.latestEditionNumber + 1;
  const note = (input.note ?? '').trim().slice(0, 500);

  // Stamp all files before opening DB transaction (no heavy I/O inside transaction)
  const stampedArtifacts: {
    attachmentId: string;
    originalFileName: string;
    stampedFileName: string;
    storagePath: string;
    bytes: Uint8Array;
    sha256: string;
    boxes: SealPlacementBox[];
    enablePerforation: boolean;
    perforationSealId: string | null;
  }[] = [];

  for (const att of stampableAtts) {
    const cfg = configByAttId.get(att.id);
    const boxes = sanitizeBoxes(cfg?.placements);
    const enablePerforation = Boolean(cfg?.enablePerforation);
    const perforationSealId =
      enablePerforation && cfg?.perforationSealId && sealMap.has(cfg.perforationSealId)
        ? cfg.perforationSealId
        : null;

    const sourceBytes = await readNoFollow(att.storagePath);
    const stampedBytes = await stampDocumentToPdf({
      sourceBytes: new Uint8Array(sourceBytes),
      sourceMimeType: att.mimeType,
      placements: boxes,
      sealsById: sealMap,
      enablePerforation: Boolean(perforationSealId),
      perforationSealId,
    });

    const sha256 = createHash('sha256').update(stampedBytes).digest('hex');
    const baseName = att.fileName.replace(/\.[^.]+$/, '');
    const stampedFileName = `${baseName}_已用印_v${editionNumber}.pdf`;
    const storagePath = `seal-editions/${task.id}/v${editionNumber}-${att.id}-${Date.now()}.pdf`;
    await writeNew(storagePath, Buffer.from(stampedBytes));

    stampedArtifacts.push({
      attachmentId: att.id,
      originalFileName: att.fileName,
      stampedFileName,
      storagePath,
      bytes: stampedBytes,
      sha256,
      boxes,
      enablePerforation: Boolean(perforationSealId),
      perforationSealId,
    });
  }

  const snapshot = stampedArtifacts.map((a) => ({
    attachmentId: a.attachmentId,
    originalFileName: a.originalFileName,
    placements: a.boxes,
    enablePerforation: a.enablePerforation,
    perforationSealId: a.perforationSealId,
  }));

  const txResult = await db.transaction(
    async (
      tx,
    ): Promise<
      | { conflict: true; latestEditionNumber: number }
      | { conflict: false; id: string; editionNumber: number }
    > => {
      const [lockedTask] = await tx
        .select()
        .from(sealFulfillmentTasks)
        .where(eq(sealFulfillmentTasks.id, task.id))
        .for('update');
      const currentLatest = lockedTask?.latestEditionNumber ?? 0;
      const actualEdition = currentLatest + 1;
      const expectedEdition =
        typeof input.expectedNextEditionNumber === 'number' &&
        Number.isInteger(input.expectedNextEditionNumber)
          ? input.expectedNextEditionNumber
          : editionNumber;
      if (actualEdition !== expectedEdition) {
        return { conflict: true, latestEditionNumber: currentLatest };
      }

      const [ed] = await tx
        .insert(sealStampedEditions)
        .values({
          taskId: task.id,
          formType: task.formType,
          formId: task.formId,
          caseNumber: task.caseNumber,
          editionNumber: actualEdition,
          stampedByEmployeeId: actor.id,
          note:
            note ||
            (actualEdition === 1
              ? '初版確認用印並寄送'
              : `重新調整印鑑並寄送（第 ${actualEdition} 版）`),
          placementsSnapshot: snapshot,
        })
        .returning({ id: sealStampedEditions.id, editionNumber: sealStampedEditions.editionNumber });

    for (const art of stampedArtifacts) {
      await tx.insert(sealStampedEditionFiles).values({
        editionId: ed!.id,
        attachmentId: art.attachmentId,
        originalFileName: art.originalFileName,
        stampedFileName: art.stampedFileName.replace(
          `_v${editionNumber}.pdf`,
          `_v${ed!.editionNumber}.pdf`,
        ),
        storagePath: art.storagePath,
        fileSizeBytes: art.bytes.byteLength,
        sha256: art.sha256,
        boxCount: art.boxes.length,
        enablePerforation: art.enablePerforation,
      });

      await tx
        .insert(attachmentSealPlacements)
        .values({
          attachmentId: art.attachmentId,
          formType: task.formType,
          formId: task.formId,
          placements: art.boxes,
          enablePerforation: art.enablePerforation,
          perforationSealId: art.perforationSealId,
          stampedStoragePath: art.storagePath,
          stampedAt: sql`now()`,
          updatedByEmployeeId: actor.id,
        })
        .onConflictDoUpdate({
          target: attachmentSealPlacements.attachmentId,
          set: {
            placements: art.boxes,
            enablePerforation: art.enablePerforation,
            perforationSealId: art.perforationSealId,
            stampedStoragePath: art.storagePath,
            stampedAt: sql`now()`,
            updatedByEmployeeId: actor.id,
            updatedAt: sql`now()`,
          },
        });
    }

    for (const emp of empRecipientRows) {
      const kind = emp.id === task.applicantEmployeeId ? 'applicant' : 'colleague';
      await tx.insert(sealEditionDeliveries).values({
        editionId: ed!.id,
        recipientEmployeeId: emp.id,
        recipientName: emp.name,
        recipientEmail: emp.boundEmail ?? emp.googleEmail ?? '',
        recipientKind: kind,
      });

      const msg =
        ed!.editionNumber === 1
          ? `【已完成用印 v1】${task.formTitle} ${task.caseNumber} 已由用印管理員 ${stamperName} 完成蓋章並寄送給您，可於單據頁面預覽與下載正式用印 PDF。`
          : `【更新用印版次 v${ed!.editionNumber}】${task.formTitle} ${task.caseNumber} 已由用印管理員 ${stamperName} 重新調整蓋章並重送（目前共 ${ed!.editionNumber} 個版次可供檢視與下載）${note ? `：${note}` : ''}`;

      await tx
        .insert(notifications)
        .values({
          recipientEmployeeId: emp.id,
          type: 'seal_delivered',
          formType: task.formType,
          formId: task.formId,
          caseNumber: task.caseNumber,
          message: msg,
          eventKey: `${task.formType}:${task.formId}:seal_v${ed!.editionNumber}:${emp.id}`,
        })
        .onConflictDoNothing();
    }

    for (const ext of (input.extraRecipients ?? []).slice(0, 10)) {
      const email = (ext.email ?? '').trim();
      if (!email || !email.includes('@')) continue;
      await tx.insert(sealEditionDeliveries).values({
        editionId: ed!.id,
        recipientEmployeeId: null,
        recipientName: (ext.name ?? '').trim() || email,
        recipientEmail: email,
        recipientKind: 'external',
      });
    }

    // Mark pending 'seal_requested' notifications read for this actor
    await tx
      .update(notifications)
      .set({ isRead: true })
      .where(
        and(
          eq(notifications.recipientEmployeeId, actor.id),
          eq(notifications.formType, task.formType),
          eq(notifications.formId, task.formId),
          eq(notifications.type, 'seal_requested'),
          eq(notifications.isRead, false),
        ),
      );

    await tx
      .update(sealFulfillmentTasks)
      .set({
        status: 'stamped',
        latestEditionNumber: ed!.editionNumber,
        lastStampedAt: sql`now()`,
        lastStampedByEmployeeId: actor.id,
        updatedAt: sql`now()`,
      })
      .where(eq(sealFulfillmentTasks.id, task.id));

    await recordAudit(tx, {
      actorEmployeeId: actor.id,
      action: 'seal_fulfillment.edition_delivered',
      entityType: task.formType,
      entityId: task.formId,
      details: {
        taskId: task.id,
        caseNumber: task.caseNumber,
        editionNumber: ed!.editionNumber,
        note,
        recipientEmployeeIds: empRecipientRows.map((r) => r.id),
        fileCount: stampedArtifacts.length,
      },
    });

    return { conflict: false, id: ed!.id, editionNumber: ed!.editionNumber };
  });

  if (txResult.conflict) {
    await Promise.all(
      stampedArtifacts.map((a) => removeKey(a.storagePath).catch(() => {})),
    );
    return {
      ok: false,
      conflict: true,
      error: `此用印任務剛由其他負責人產出新版次（目前最新為 v${txResult.latestEditionNumber}），請重新整理確認後再試`,
    };
  }
  const editionId = txResult;

  // Best-effort email delivery with stamped PDF attachments
  if (await isEmailDeliveryConfigured().catch(() => false)) {
    const emailTargets: { email: string; name: string }[] = [];
    for (const emp of empRecipientRows) {
      const em = emp.boundEmail ?? emp.googleEmail;
      if (em) emailTargets.push({ email: em, name: emp.name });
    }
    for (const ext of (input.extraRecipients ?? []).slice(0, 10)) {
      if (ext.email?.includes('@')) {
        emailTargets.push({ email: ext.email.trim(), name: ext.name?.trim() || ext.email.trim() });
      }
    }
    const pdfAttachments = stampedArtifacts.map((a) => ({
      filename: a.stampedFileName.replace(
        `_v${editionNumber}.pdf`,
        `_v${editionId.editionNumber}.pdf`,
      ),
      contentType: 'application/pdf',
      content: Buffer.from(a.bytes),
    }));
    const prefix = FORM_ROUTE_PREFIX[task.formType as FormType] ?? '/forms';
    const appOrigin = process.env.APP_ORIGIN || 'http://localhost:3000';
    for (const target of emailTargets) {
      await sendEmail({
        to: target.email,
        subject: `【已完成用印 v${editionId.editionNumber}】${task.formTitle} ${task.caseNumber}`,
        text: `${target.name} 您好：\n\n單據「${task.formTitle}（${task.caseNumber}）」已由用印管理員 ${stamperName} 完成第 v${editionId.editionNumber} 版公司用印。\n${note ? `用印說明：${note}\n` : ''}\n已蓋章之正式 PDF 已隨信附上，您亦可登入 ACCSYS 查看所有用印版次紀錄：\n${appOrigin}${prefix}/${task.formId}`,
        attachments: pdfAttachments,
      }).catch(() => {});
    }
  }

  return { ok: true, editionId: editionId.id, editionNumber: editionId.editionNumber };
}

export async function saveWorkbenchDraftPlacements(
  actorInput: WorkbenchActor,
  input: {
    taskId: string;
    attachments: ExecuteStampAttachmentInput[];
    /** ISS-101 (複查加固): 避免舊分頁於他人已完成新版次用印後靜默覆寫印鑑座標草稿 */
    expectedLatestEditionNumber?: number;
  },
): Promise<{ ok: true } | { ok: false; error: string; conflict?: boolean }> {
  const actor = actorInput ?? (await getCurrentEmployee());
  if (!actor || !canExecuteSealWorkbench(actor)) {
    return { ok: false, error: '沒有用印管理權限' };
  }
  if (!isUuid(input.taskId)) return { ok: false, error: '無效的任務編號' };

  const db = getDb();
  const [task] = await db
    .select()
    .from(sealFulfillmentTasks)
    .where(eq(sealFulfillmentTasks.id, input.taskId))
    .limit(1);
  if (!task) return { ok: false, error: '找不到用印任務' };

  if (input.expectedLatestEditionNumber !== undefined) {
    if (
      !Number.isInteger(input.expectedLatestEditionNumber) ||
      input.expectedLatestEditionNumber < 0 ||
      task.latestEditionNumber !== input.expectedLatestEditionNumber
    ) {
      return {
        ok: false,
        conflict: true,
        error: `此用印任務剛由其他負責人產出新版次（目前最新為 v${task.latestEditionNumber}），請重新整理確認後再儲存草稿`,
      };
    }
  }

  let savedCount = 0;
  for (const cfg of input.attachments) {
    if (!isUuid(cfg.attachmentId)) continue;
    const boxes = sanitizeBoxes(cfg.placements);
    await db
      .insert(attachmentSealPlacements)
      .values({
        attachmentId: cfg.attachmentId,
        formType: task.formType,
        formId: task.formId,
        placements: boxes,
        enablePerforation: Boolean(cfg.enablePerforation),
        perforationSealId: cfg.perforationSealId && isUuid(cfg.perforationSealId) ? cfg.perforationSealId : null,
        updatedByEmployeeId: actor.id,
      })
      .onConflictDoUpdate({
        target: attachmentSealPlacements.attachmentId,
        set: {
          placements: boxes,
          enablePerforation: Boolean(cfg.enablePerforation),
          perforationSealId:
            cfg.perforationSealId && isUuid(cfg.perforationSealId) ? cfg.perforationSealId : null,
          updatedByEmployeeId: actor.id,
          updatedAt: sql`now()`,
        },
      });
    savedCount++;
  }
  if (savedCount > 0) {
    await recordAudit(db, {
      actorEmployeeId: actor.id,
      action: 'attachment_seal_placement.saved',
      entityType: task.formType,
      entityId: task.formId,
      details: {
        taskId: task.id,
        attachmentCount: savedCount,
        latestEditionNumber: task.latestEditionNumber,
      },
    }).catch(() => {});
  }
  return { ok: true };
}

/**
 * ISS-101: 重新執行 AI 預蓋位置前，若資料庫中已有手動微調／暫存之座標，
 * 且呼叫端未傳入 `confirmOverwrite: true`，一律攔截並要求二次確認，防止誤洗手動定位。
 */
export async function rerunAiPreplacementForTask(
  actorInput: WorkbenchActor,
  taskId: string,
  options?: { confirmOverwrite?: boolean },
): Promise<
  | {
      ok: true;
      attachments: {
        attachmentId: string;
        placements: SealPlacementBox[];
        enablePerforation: boolean;
        perforationSealId: string | null;
        aiReason: string | null;
      }[];
    }
  | { ok: false; error: string; requiresConfirm?: boolean }
> {
  const actor = actorInput ?? (await getCurrentEmployee());
  if (!actor || !canExecuteSealWorkbench(actor)) {
    return { ok: false, error: '沒有用印管理權限' };
  }
  if (!isUuid(taskId)) return { ok: false, error: '無效的任務編號' };

  const db = getDb();
  const [task] = await db
    .select()
    .from(sealFulfillmentTasks)
    .where(eq(sealFulfillmentTasks.id, taskId))
    .limit(1);
  if (!task) return { ok: false, error: '找不到用印任務' };

  const attRows = await db
    .select({ id: attachments.id })
    .from(attachments)
    .where(and(eq(attachments.formType, task.formType), eq(attachments.formId, task.formId)));
  const attIds = attRows.map((a) => a.id);

  if (!options?.confirmOverwrite && attIds.length > 0) {
    const existingRows = await db
      .select()
      .from(attachmentSealPlacements)
      .where(inArray(attachmentSealPlacements.attachmentId, attIds));
    const hasManual = existingRows.some((p) => {
      if (p.updatedByEmployeeId) return true;
      const cur = sanitizeBoxes(p.placements);
      const ai = sanitizeBoxes(p.aiSuggestedPlacements);
      if (cur.length === 0 && ai.length === 0) return false;
      const boxKey = (b: SealPlacementBox) => [
        b.sealId,
        b.pageIndex,
        b.xRatio,
        b.yRatio,
        b.widthMm,
        b.heightMm,
        b.clipSlice?.sliceIndex ?? null,
        b.clipSlice?.sliceCount ?? null,
      ];
      return JSON.stringify(cur.map(boxKey)) !== JSON.stringify(ai.map(boxKey));
    });
    if (hasManual) {
      return {
        ok: false,
        requiresConfirm: true,
        error: '目前已存有手動調整的印章位置，將覆蓋目前已手動調整的印章位置，請先確認後再執行',
      };
    }
  }

  await precomputeAiSealPlacementsForTask(taskId, { overwriteWorking: true });

  const refreshed =
    attIds.length > 0
      ? await db
          .select()
          .from(attachmentSealPlacements)
          .where(inArray(attachmentSealPlacements.attachmentId, attIds))
      : [];

  return {
    ok: true,
    attachments: refreshed.map((p) => ({
      attachmentId: p.attachmentId,
      placements: sanitizeBoxes(p.placements),
      enablePerforation: Boolean(p.enablePerforation),
      perforationSealId: p.perforationSealId ?? null,
      aiReason: p.aiReason ?? null,
    })),
  };
}
