import { desc, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import {
  attachmentAnalyses,
  attachmentConfirmations,
  attachmentSealPlacements,
  attachments,
} from '@/lib/db/schema';
import { invoiceStatusNeedsConfirm } from '@/lib/attachments/invoice-reminder';
import { FORM_TABLE, type FormType } from '@/lib/procurement/form-registry';

function isFormType(value: string): value is FormType {
  return Object.prototype.hasOwnProperty.call(FORM_TABLE, value);
}

export type AttachmentPanelExtra = {
  analysisSummary?: string | null;
  confirmationNote?: string | null;
  analysisId?: string | null;
  overallStatus?: string | null;
  contentSha256?: string | null;
  companyProfileVersion?: number | null;
  /** Show「仍要夾帶」when analysis needs business confirm and none recorded yet. */
  needsConfirm?: boolean;
  confirmedAt?: string | null;
  sealPlacement?: {
    boxCount: number;
    enablePerforation: boolean;
    isFormApproved: boolean;
  } | null;
};

export async function loadAttachmentPanelExtras(
  attachmentIds: string[]
): Promise<Record<string, AttachmentPanelExtra>> {
  if (attachmentIds.length === 0) return {};
  const db = getDb();
  const rows = await db
    .select({
      id: attachments.id,
      sha256: attachments.sha256,
      formType: attachments.formType,
      formId: attachments.formId,
    })
    .from(attachments)
    .where(inArray(attachments.id, attachmentIds));

  const [analyses, confirms, sealRows] = await Promise.all([
    db
      .select()
      .from(attachmentAnalyses)
      .where(inArray(attachmentAnalyses.attachmentId, attachmentIds))
      .orderBy(desc(attachmentAnalyses.createdAt)),
    db
      .select()
      .from(attachmentConfirmations)
      .where(inArray(attachmentConfirmations.attachmentId, attachmentIds))
      .orderBy(desc(attachmentConfirmations.confirmedAt)),
    db
      .select({
        attachmentId: attachmentSealPlacements.attachmentId,
        placements: attachmentSealPlacements.placements,
        enablePerforation: attachmentSealPlacements.enablePerforation,
      })
      .from(attachmentSealPlacements)
      .where(inArray(attachmentSealPlacements.attachmentId, attachmentIds))
      .catch(() => []),
  ]);

  let isFormApproved = false;
  const firstRow = rows[0];
  if (firstRow && isFormType(firstRow.formType)) {
    try {
      const [header] = await db.execute<{ status: string }>(sql`
        select status from ${sql.identifier(FORM_TABLE[firstRow.formType])} where id = ${firstRow.formId}
      `);
      isFormApproved = header?.status === 'approved';
    } catch {
      isFormApproved = false;
    }
  }

  const out: Record<string, AttachmentPanelExtra> = {};
  for (const id of attachmentIds) {
    const row = rows.find((x) => x.id === id);
    const a = analyses.find((x) => x.attachmentId === id);
    const c = confirms.find((x) => x.attachmentId === id);
    const s = sealRows.find((x) => x.attachmentId === id);
    const boxCount = s && Array.isArray(s.placements) ? s.placements.length : 0;
    const enablePerforation = Boolean(s?.enablePerforation);
    const result = (a?.result ?? {}) as {
      summary?: string;
      overallStatus?: string;
      companyProfileVersion?: number;
    };
    const overallStatus =
      a?.status === 'failed' ? 'analysis_failed' : result.overallStatus ?? a?.status ?? null;
    const needsConfirm = Boolean(
      overallStatus && invoiceStatusNeedsConfirm(overallStatus) && !c
    );
    out[id] = {
      analysisSummary: a
        ? a.status === 'failed'
          ? `分析失敗：${a.error ?? 'unknown'}`
          : result.summary ?? (a.status === 'running' ? 'AI 檢查進行中' : `狀態 ${a.status}`)
        : null,
      confirmationNote: c
        ? `${c.reminderSummary}（確認於 ${c.confirmedAt.toISOString()}）${
            c.userNote ? `；說明：${c.userNote}` : ''
          }`
        : null,
      analysisId: a?.id ?? null,
      overallStatus,
      contentSha256: row?.sha256 ?? null,
      companyProfileVersion: result.companyProfileVersion ?? c?.companyProfileVersion ?? null,
      needsConfirm,
      confirmedAt: c?.confirmedAt?.toISOString() ?? null,
      sealPlacement:
        boxCount > 0 || enablePerforation
          ? { boxCount, enablePerforation, isFormApproved }
          : null,
    };
  }
  return out;
}

export async function latestAnalysisFor(attachmentId: string) {
  const [row] = await getDb()
    .select()
    .from(attachmentAnalyses)
    .where(eq(attachmentAnalyses.attachmentId, attachmentId))
    .orderBy(desc(attachmentAnalyses.createdAt))
    .limit(1);
  return row ?? null;
}
