'use server';

import { eq } from 'drizzle-orm';
import { isCadAttachmentMime } from '@/lib/attachments/policy';
import { isServable } from '@/lib/attachments/service';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { canReadForm, isUuid } from '@/lib/authz/forms';
import { formDefinitions, formSubmissions, attachments } from '@/lib/db/schema';
import { getDb } from '@/lib/db';
import { checkFeatureEnabledForAttachmentId } from '@/lib/feature-flags/assert-path';
import {
  FORM_LABELS,
  FORM_ROUTE_PREFIX,
  type FormType,
} from '@/lib/procurement/form-registry';
import { createCadShareToken, verifyCadShareToken } from './share-token';
import type { CadViewerViewPreset } from './types';

export type ResolvedCadAttachmentSource = {
  attachmentId: string;
  fileName: string;
  fileSizeBytes: number;
  mimeType: string;
  downloadUrl: string;
  backHref: string | null;
  backLabel: string | null;
};

async function resolveBackNavigationLink(
  formType: string,
  formId: string,
): Promise<{ backHref: string | null; backLabel: string | null }> {
  if (formType === 'custom') {
    try {
      const db = getDb();
      const [sub] = await db
        .select({
          key: formDefinitions.key,
          name: formDefinitions.name,
          formNumber: formSubmissions.formNumber,
        })
        .from(formSubmissions)
        .innerJoin(
          formDefinitions,
          eq(formDefinitions.id, formSubmissions.definitionId),
        )
        .where(eq(formSubmissions.id, formId))
        .limit(1);
      if (sub?.key) {
        return {
          backHref: `/f/${encodeURIComponent(sub.key)}/${encodeURIComponent(formId)}`,
          backLabel: sub.formNumber
            ? `返回單據 ${sub.formNumber}`
            : `返回${sub.name || '原單據'}`,
        };
      }
    } catch {
      // Fall back to FORM_ROUTE_PREFIX below
    }
  }
  if (Object.prototype.hasOwnProperty.call(FORM_ROUTE_PREFIX, formType)) {
    const typed = formType as FormType;
    return {
      backHref: `${FORM_ROUTE_PREFIX[typed]}/${encodeURIComponent(formId)}`,
      backLabel: `返回${FORM_LABELS[typed]}`,
    };
  }
  return { backHref: null, backLabel: null };
}

export async function resolveCadViewerAttachmentMetaAction(
  attachmentId: string,
): Promise<
  | { ok: true; source: ResolvedCadAttachmentSource }
  | { ok: false; error: string }
> {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return { ok: false, error: '請先登入系統後再檢視內部 3D 附件。' };
  }
  if (!isUuid(attachmentId)) {
    return { ok: false, error: '無效的附件識別碼。' };
  }

  const gate = await checkFeatureEnabledForAttachmentId(attachmentId);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }

  const actor = { id: employee.id, role: employee.role };
  const [row] = await getDb()
    .select()
    .from(attachments)
    .where(eq(attachments.id, attachmentId))
    .limit(1);

  if (!row || !(await canReadForm(actor, row.formType, row.formId))) {
    return {
      ok: false,
      error: '找不到此 3D 附件，或您的帳號沒有檢視該單據的權限。',
    };
  }

  if (!isServable(row.scanStatus)) {
    return {
      ok: false,
      error:
        row.scanStatus === 'infected'
          ? '此附件未通過 ClamAV 安全掃描，系統已攔截禁止開啟。'
          : '此附件尚在安全掃描佇列或待重新掃描，通過後始可開啟 3D 檢視。',
    };
  }

  if (!isCadAttachmentMime(row.mimeType)) {
    return {
      ok: false,
      error: `此附件（${row.mimeType}）並非支援的 3D CAD 模型格式。`,
    };
  }

  const { backHref, backLabel } = await resolveBackNavigationLink(
    row.formType,
    row.formId,
  );

  return {
    ok: true,
    source: {
      attachmentId: row.id,
      fileName: row.fileName,
      fileSizeBytes: row.fileSizeBytes,
      mimeType: row.mimeType,
      downloadUrl: `/api/attachments/${encodeURIComponent(row.id)}`,
      backHref,
      backLabel,
    },
  };
}

export async function createCadViewerShareLinkAction(input: {
  attachmentId?: string | null;
  isSample?: boolean;
  ttlHours: number;
  preset?: CadViewerViewPreset;
}): Promise<
  | { ok: true; sharePath: string; expiresAtIso: string }
  | { ok: false; error: string }
> {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return { ok: false, error: '請先登入系統後再建立內部分享連結。' };
  }

  const clampedHours = Math.max(
    1,
    Math.min(24 * 30, Math.round(Number(input.ttlHours) || 168)),
  );
  const ttlMs = clampedHours * 60 * 60 * 1000;

  if (input.attachmentId) {
    const check = await resolveCadViewerAttachmentMetaAction(input.attachmentId);
    if (!check.ok) {
      return check;
    }
    try {
      const { token, exp } = createCadShareToken({
        source: { kind: 'attachment', attachmentId: check.source.attachmentId },
        createdByEmployeeId: employee.id,
        preset: input.preset,
        ttlMs,
      });
      return {
        ok: true,
        sharePath: `/tools/3d-viewer?share=${encodeURIComponent(token)}`,
        expiresAtIso: new Date(exp).toISOString(),
      };
    } catch {
      return {
        ok: false,
        error: '目前環境尚未設定簽章金鑰，無法簽發內部分享連結。',
      };
    }
  }

  if (input.isSample) {
    try {
      const { token, exp } = createCadShareToken({
        source: { kind: 'sample' },
        createdByEmployeeId: employee.id,
        preset: input.preset,
        ttlMs,
      });
      return {
        ok: true,
        sharePath: `/tools/3d-viewer?share=${encodeURIComponent(token)}`,
        expiresAtIso: new Date(exp).toISOString(),
      };
    } catch {
      return {
        ok: false,
        error: '目前環境尚未設定簽章金鑰，無法簽發內部分享連結。',
      };
    }
  }

  return {
    ok: false,
    error: '本機零上傳檔案未存放於伺服器；請改匯出「單檔離線互動 HTML」或將檔案附加至單據後再分享內部連結。',
  };
}

export async function resolveCadViewerShareTokenAction(
  token: string,
): Promise<
  | {
      ok: true;
      kind: 'attachment';
      source: ResolvedCadAttachmentSource;
      preset?: CadViewerViewPreset;
      expiresAtIso: string;
    }
  | {
      ok: true;
      kind: 'sample';
      preset?: CadViewerViewPreset;
      expiresAtIso: string;
    }
  | { ok: false; error: string }
> {
  const employee = await getCurrentEmployee();
  if (!employee) {
    return { ok: false, error: '請先登入系統後再開啟內部分享連結。' };
  }

  const verified = verifyCadShareToken(token);
  if (!verified.ok) {
    if (verified.reason === 'expired') {
      return {
        ok: false,
        error: '此 3D 內部檢視分享連結已逾時失效，請向原分享人重新索取或直接由原單據開啟。',
      };
    }
    return {
      ok: false,
      error: '此 3D 內部分享連結無效或簽章驗證未通過。',
    };
  }

  const { payload } = verified;
  const expiresAtIso = new Date(payload.exp).toISOString();

  if (payload.source.kind === 'sample') {
    return {
      ok: true,
      kind: 'sample',
      preset: payload.preset,
      expiresAtIso,
    };
  }

  const meta = await resolveCadViewerAttachmentMetaAction(
    payload.source.attachmentId,
  );
  if (!meta.ok) {
    return meta;
  }

  return {
    ok: true,
    kind: 'attachment',
    source: meta.source,
    preset: payload.preset,
    expiresAtIso,
  };
}
