import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { getApprovalTimeline } from '@/lib/approval/timeline';
import { writeNew } from '@/lib/attachments/storage';
import { canReadForm, type Actor } from '@/lib/authz/forms';
import { parseDefinition } from '@/lib/custom-forms/definition';
import { getDb } from '@/lib/db';
import {
  approvedDocumentSnapshots,
  departments,
  formDefinitions,
  formDefinitionVersions,
  formSubmissions,
  procurementCases,
} from '@/lib/db/schema';
import {
  formatTaipeiPdfTime,
  renderEnterpriseFormPdf,
} from '@/lib/pdf/form-document-pdf';
import { buildCustomFormPdfSections } from '@/lib/pdf/form-export-service';

export const APPROVED_PDF_RENDERER_VERSION = 'accsys-approved-pdf-v3';

export type ApprovedSnapshot = {
  id: string;
  sourceFormType: string;
  sourceFormId: string;
  sourceFormNumber: string;
  sourceFormKey: string | null;
  sourceVersion: number;
  approvalRoundKey: string;
  approvedAt: Date;
  contentHash: string;
  rendererVersion: string;
  storagePath: string;
  fileName: string;
  fileSizeBytes: number;
  generatedAt: Date;
};

async function loadCustomSubmission(formId: string) {
  const db = getDb();
  const [row] = await db
    .select({
      id: formSubmissions.id,
      formNumber: formSubmissions.formNumber,
      status: formSubmissions.status,
      version: formSubmissions.version,
      data: formSubmissions.data,
      applicantEmployeeId: formSubmissions.applicantEmployeeId,
      departmentId: formSubmissions.departmentId,
      procurementCaseId: formSubmissions.procurementCaseId,
      definitionId: formSubmissions.definitionId,
      versionId: formSubmissions.versionId,
      submittedAt: formSubmissions.submittedAt,
    })
    .from(formSubmissions)
    .where(eq(formSubmissions.id, formId))
    .limit(1);
  if (!row) return null;

  const [[def], [ver], [dept], [pCase]] = await Promise.all([
    db
      .select({ key: formDefinitions.key, name: formDefinitions.name })
      .from(formDefinitions)
      .where(eq(formDefinitions.id, row.definitionId))
      .limit(1),
    db
      .select({
        schema: formDefinitionVersions.schema,
        flow: formDefinitionVersions.flow,
      })
      .from(formDefinitionVersions)
      .where(eq(formDefinitionVersions.id, row.versionId))
      .limit(1),
    db
      .select({ name: departments.name })
      .from(departments)
      .where(eq(departments.id, row.departmentId))
      .limit(1),
    db
      .select({ caseNumber: procurementCases.caseNumber })
      .from(procurementCases)
      .where(eq(procurementCases.id, row.procurementCaseId))
      .limit(1),
  ]);

  const parsed = ver ? parseDefinition(ver.schema, ver.flow) : null;
  return {
    ...row,
    formKey: def?.key ?? null,
    formName: def?.name ?? '自訂表單',
    departmentName: dept?.name ?? null,
    caseNumber: pCase?.caseNumber ?? null,
    schema: parsed?.ok ? parsed.schema : null,
  };
}

/**
 * Generate or reuse an immutable PDF snapshot of an approved custom submission.
 * Never overwrites an existing snapshot binary on disk; bumping `APPROVED_PDF_RENDERER_VERSION`
 * namespaces `approvalRoundKey` so newly requested snapshots adopt the v3 enterprise layout
 * while previously linked v2 snapshots remain byte-for-byte intact.
 */
export async function getOrCreateApprovedPdfSnapshot(input: {
  actor: Actor;
  formType: 'custom';
  formId: string;
}): Promise<
  | { ok: true; snapshot: ApprovedSnapshot; reused: boolean }
  | { ok: false; error: string }
> {
  if (!(await canReadForm(input.actor, input.formType, input.formId))) {
    return { ok: false, error: '找不到單據或無權限。' };
  }
  const submission = await loadCustomSubmission(input.formId);
  if (!submission) return { ok: false, error: '找不到單據。' };
  if (submission.status !== 'approved') {
    return { ok: false, error: '僅已核准的單據可產生核准 PDF 快照。' };
  }

  const timeline = await getApprovalTimeline(input.formType, input.formId, input.actor);
  if (!timeline || timeline.formStatus !== 'approved') {
    return { ok: false, error: '核准歷程不完整，無法產生快照。' };
  }

  const approvedNodes = timeline.nodes.filter(
    (n) => n.state === 'approved' || n.state === 'auto_approved'
  );
  const lastActed =
    approvedNodes.map((n) => n.actedAt).filter(Boolean).sort().at(-1) ??
    submission.submittedAt?.toISOString();
  if (!lastActed) return { ok: false, error: '找不到核准時間。' };

  const approvalRoundKey = `final:${submission.version}:${lastActed}:${APPROVED_PDF_RENDERER_VERSION}`;
  const db = getDb();
  const [existing] = await db
    .select()
    .from(approvedDocumentSnapshots)
    .where(
      and(
        eq(approvedDocumentSnapshots.sourceFormType, input.formType),
        eq(approvedDocumentSnapshots.sourceFormId, input.formId),
        eq(approvedDocumentSnapshots.sourceVersion, submission.version),
        eq(approvedDocumentSnapshots.approvalRoundKey, approvalRoundKey)
      )
    )
    .limit(1);
  if (existing) {
    return { ok: true, reused: true, snapshot: mapSnapshot(existing) };
  }

  // Sensitive fields stay masked: this snapshot PDF is read by approvers of any downstream form it is attached to.
  const sections = await buildCustomFormPdfSections({
    schema: submission.schema,
    data: (submission.data as Record<string, unknown>) ?? {},
    alwaysMaskSensitive: true,
  });

  const pdfBytes = await renderEnterpriseFormPdf({
    documentBadgeTitle: '企業電子簽核核准憑證（不可變快照）',
    formName: submission.formName,
    formNumber: submission.formNumber,
    caseNumber: submission.caseNumber,
    status: 'approved',
    version: submission.version,
    applicantName: timeline.applicantName,
    applicantSignatureDataUrl: timeline.applicantSignatureDataUrl,
    departmentName: submission.departmentName,
    submittedAt: timeline.submittedAt,
    approvedAt: lastActed,
    generatedAtText: formatTaipeiPdfTime(new Date().toISOString()),
    sections,
    approvalNodes: timeline.nodes,
    previousRounds: timeline.previousRounds,
    approvedCompanySeals: timeline.approvedCompanySeals,
    attestationLines: [
      '本文件為核准當下之不可變 PDF 快照，來源單後續變更不會改寫此檔。',
      `列印姓名不等於數位簽章；雜湊僅供完整性核對。（表單版本 v${submission.version}，${APPROVED_PDF_RENDERER_VERSION}）`,
    ],
  });

  const contentHash = createHash('sha256').update(pdfBytes).digest('hex');
  const id = randomUUID();
  const storagePath = `approved-snapshots/${input.formType}/${input.formId}/${id}.pdf`;
  const fileName = `${submission.formNumber}-核准結果.pdf`;
  await writeNew(storagePath, pdfBytes);

  const [row] = await db
    .insert(approvedDocumentSnapshots)
    .values({
      id,
      sourceFormType: input.formType,
      sourceFormId: input.formId,
      sourceFormNumber: submission.formNumber,
      sourceFormKey: submission.formKey,
      sourceVersion: submission.version,
      approvalRoundKey,
      approvedAt: new Date(lastActed),
      contentHash,
      rendererVersion: APPROVED_PDF_RENDERER_VERSION,
      storagePath,
      fileName,
      fileSizeBytes: pdfBytes.length,
      generatedByEmployeeId: input.actor.id,
    })
    .returning();

  return { ok: true, reused: false, snapshot: mapSnapshot(row) };
}

function mapSnapshot(row: {
  id: string;
  sourceFormType: string;
  sourceFormId: string;
  sourceFormNumber: string;
  sourceFormKey: string | null;
  sourceVersion: number;
  approvalRoundKey: string;
  approvedAt: Date;
  contentHash: string;
  rendererVersion: string;
  storagePath: string;
  fileName: string;
  fileSizeBytes: number;
  generatedAt: Date;
}): ApprovedSnapshot {
  return {
    id: row.id,
    sourceFormType: row.sourceFormType,
    sourceFormId: row.sourceFormId,
    sourceFormNumber: row.sourceFormNumber,
    sourceFormKey: row.sourceFormKey,
    sourceVersion: row.sourceVersion,
    approvalRoundKey: row.approvalRoundKey,
    approvedAt: row.approvedAt,
    contentHash: row.contentHash,
    rendererVersion: row.rendererVersion,
    storagePath: row.storagePath,
    fileName: row.fileName,
    fileSizeBytes: row.fileSizeBytes,
    generatedAt: row.generatedAt,
  };
}

export async function readSnapshotBytes(
  snapshotId: string
): Promise<{ bytes: Buffer; fileName: string; contentHash: string } | null> {
  const db = getDb();
  const [row] = await db
    .select()
    .from(approvedDocumentSnapshots)
    .where(eq(approvedDocumentSnapshots.id, snapshotId))
    .limit(1);
  if (!row) return null;
  const { readNoFollow } = await import('@/lib/attachments/storage');
  const bytes = await readNoFollow(row.storagePath);
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== row.contentHash) throw new Error('snapshot_hash_mismatch');
  return { bytes, fileName: row.fileName, contentHash: row.contentHash };
}
