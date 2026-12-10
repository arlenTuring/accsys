'use server';

import { revalidatePath } from 'next/cache';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { scanAssetImportBytes } from '@/lib/assets/import-scan';
import { MAX_ASSET_FILE_BYTES, parseAssetWorkbook, type ParsedAssetRow } from '@/lib/assets/parse-asset-workbook';
import * as service from '@/lib/assets/service';
import * as handover from '@/lib/assets/inventory-forms';
import { checkFeatureFlagEnabled } from '@/lib/feature-flags/assert-path';
import { fail, type Failure } from '@/lib/workflow/tx';

async function assetGate(): Promise<Failure | null> {
  const gate = await checkFeatureFlagEnabled('asset_management_module');
  return gate.ok ? null : fail('forbidden', gate.error);
}

export async function upsertAsset(input: service.AssetInput): Promise<service.UpsertAssetResult> {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const result = await service.upsertAsset(await getCurrentEmployee(), input);
  if (result.ok) {
    revalidatePath('/assets');
    revalidatePath('/assets/mine');
  }
  return result;
}

export async function deactivateAssetAction(assetId: string) {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const result = await service.deactivateAsset(await getCurrentEmployee(), assetId);
  if (result.ok) {
    revalidatePath('/assets');
    revalidatePath('/assets/mine');
  }
  return result;
}

export async function deleteUnusedAssetAction(assetId: string) {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const result = await service.deleteUnusedAsset(await getCurrentEmployee(), assetId);
  if (result.ok) {
    revalidatePath('/assets');
    revalidatePath('/assets/mine');
  }
  return result;
}

export async function confirmAssetsByCustodianAction(
  input: service.CustodianConfirmInput
): Promise<{ ok: true; confirmedCount: number; confirmedAt: string } | Failure> {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const result = await service.confirmAssetsByCustodian(await getCurrentEmployee(), input);
  if (result.ok) {
    revalidatePath('/assets');
    revalidatePath('/assets/mine');
  }
  return result;
}

export async function confirmAssetsByReviewerAction(
  input: service.ReviewerConfirmInput
): Promise<{ ok: true; reviewedCount: number; reviewedAt: string } | Failure> {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const result = await service.confirmAssetsByReviewer(await getCurrentEmployee(), input);
  if (result.ok) {
    revalidatePath('/assets');
    revalidatePath('/assets/mine');
  }
  return result;
}

export async function createInventoryHandoverFormsAction(
  input: handover.CreateHandoverFormInput
) {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const result = await handover.createInventoryHandoverForms(await getCurrentEmployee(), input);
  if (result.ok) {
    revalidatePath('/assets');
    revalidatePath('/assets/mine');
    revalidatePath('/assets/inventory-forms');
    revalidatePath('/notifications');
  }
  return result;
}

export async function updateAndConfirmHandoverLinesAction(
  input: handover.UpdateHandoverLineInput
) {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const result = await handover.updateAndConfirmHandoverLines(await getCurrentEmployee(), input);
  if (result.ok) {
    revalidatePath('/assets');
    revalidatePath('/assets/mine');
    revalidatePath('/assets/inventory-forms');
    revalidatePath(`/assets/inventory-forms/${input.batchId}`);
  }
  return result;
}

export async function completeInventoryHandoverFormAction(batchId: string) {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const actor = await getCurrentEmployee();
  const result = await handover.completeInventoryHandoverForm(actor, batchId);
  if (result.ok) {
    revalidatePath('/assets');
    revalidatePath('/assets/mine');
    revalidatePath('/assets/inventory-forms');
    revalidatePath(`/assets/inventory-forms/${batchId}`);
    const detail = await handover.getInventoryHandoverFormDetail(actor, batchId);
    return { ...result, detail };
  }
  return result;
}

export async function voidInventoryHandoverFormAction(batchId: string, reason?: string) {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const actor = await getCurrentEmployee();
  const result = await handover.voidInventoryHandoverForm(actor, batchId, reason);
  if (result.ok) {
    revalidatePath('/assets');
    revalidatePath('/assets/mine');
    revalidatePath('/assets/inventory-forms');
    revalidatePath(`/assets/inventory-forms/${batchId}`);
    const detail = await handover.getInventoryHandoverFormDetail(actor, batchId);
    return { ...result, detail };
  }
  return result;
}

export async function reassignInventoryHandoverCustodianAction(
  batchId: string,
  newCustodianEmployeeId: string,
) {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const actor = await getCurrentEmployee();
  const result = await handover.reassignInventoryHandoverCustodian(
    actor,
    batchId,
    newCustodianEmployeeId,
  );
  if (result.ok) {
    revalidatePath('/assets');
    revalidatePath('/assets/mine');
    revalidatePath('/assets/inventory-forms');
    revalidatePath(`/assets/inventory-forms/${batchId}`);
    const detail = await handover.getInventoryHandoverFormDetail(actor, batchId);
    return { ...result, detail };
  }
  return result;
}

export async function importAssetsFromExcel(formData: FormData): Promise<{ ok: true; summary: service.ImportSummary } | Failure> {
  const blocked = await assetGate();
  if (blocked) return blocked;
  const actor = await getCurrentEmployee();
  if (!actor || !service.canMaintainRegister(actor)) return fail('forbidden', '只有財會或管理員可以維護財產清冊');
  const file = formData.get('file');
  if (!(file instanceof File)) return fail('validation', '請選擇檔案');
  if (file.size > MAX_ASSET_FILE_BYTES) return fail('validation', 'Excel 檔案不可超過 5 MB');
  const rawBuffer = Buffer.from(await file.arrayBuffer());
  const scan = await scanAssetImportBytes({
    actorEmployeeId: actor.id,
    fileName: file.name,
    bytes: rawBuffer,
  });
  if (!scan.ok) return fail('validation', scan.error);
  let rows: ParsedAssetRow[];
  try {
    rows = await parseAssetWorkbook(rawBuffer);
  } catch {
    return fail('validation', '無法解析此 Excel 檔案，請確認格式是否正確');
  }

  const errors: { row: number; reason: string }[] = [];
  const valid: service.ImportRow[] = [];
  for (const r of rows) {
    if (r.quantity === null) errors.push({ row: r.rowNumber, reason: '數量需為正整數' });
    else if (r.status === 'invalid') errors.push({ row: r.rowNumber, reason: '狀態需為 保管中／出借中／已併入／已出售／已報廢' });
    else if (r.custodianEmployeeCode === '') errors.push({ row: r.rowNumber, reason: '請填寫保管人工號' });
    else valid.push({ ...r, quantity: r.quantity, status: r.status });
  }
  const result = await service.importAssets(actor, valid);
  if (!result.ok) return result;
  revalidatePath('/assets');
  return {
    ok: true,
    summary: { ...result.summary, errors: [...errors, ...result.summary.errors].sort((a, b) => a.row - b.row) },
  };
}

export async function previewPropertyRegisterImport(formData: FormData) {
  const gate = await checkFeatureFlagEnabled('asset_management_module');
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const actor = await getCurrentEmployee();
  if (!actor || !service.canMaintainRegister(actor)) return { ok: false as const, error: '只有財會或管理員可以匯入財產清冊' };
  const file = formData.get('file');
  if (!(file instanceof File)) return { ok: false as const, error: '請選擇檔案' };
  const { MAX_PROPERTY_FILE_BYTES } = await import('@/lib/assets/parse-property-workbook');
  if (file.size > MAX_PROPERTY_FILE_BYTES) return { ok: false as const, error: '檔案過大' };
  const rawBuffer = Buffer.from(await file.arrayBuffer());
  const scan = await scanAssetImportBytes({
    actorEmployeeId: actor.id,
    fileName: file.name,
    bytes: rawBuffer,
  });
  if (!scan.ok) return scan;
  try {
    const { buildPropertyImportPreview } = await import('@/lib/assets/property-import');
    const preview = await buildPropertyImportPreview(rawBuffer);
    // Do not send every row to the client — summary + unresolved + sample failures.
    return {
      ok: true as const,
      preview: {
        sheetName: preview.sheetName,
        counts: preview.counts,
        unresolvedCustodians: preview.unresolvedCustodians,
        unresolvedDepartments: preview.unresolvedDepartments,
        issueCount: preview.issues.length,
        sampleIssues: preview.issues.slice(0, 20),
        sampleFails: preview.rows
          .filter((r) => r.action === 'fail' || r.action === 'skip')
          .slice(0, 30)
          .map((r) => ({ row: r.rowNumber, tag: r.tag, action: r.action, reason: r.reason })),
      },
      fileName: file.name,
    };
  } catch (err) {
    return {
      ok: false as const,
      error: err instanceof Error ? err.message : '無法解析此 Excel',
    };
  }
}

export async function confirmPropertyRegisterImport(formData: FormData) {
  const gate = await checkFeatureFlagEnabled('asset_management_module');
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const actor = await getCurrentEmployee();
  if (!actor || !service.canMaintainRegister(actor)) return { ok: false as const, error: '只有財會或管理員可以匯入財產清冊' };
  const file = formData.get('file');
  const idempotencyKey = String(formData.get('idempotencyKey') ?? '');
  if (!(file instanceof File)) return { ok: false as const, error: '請選擇檔案' };
  if (!/^[0-9a-f-]{36}$/i.test(idempotencyKey)) return { ok: false as const, error: '缺少匯入識別' };
  const rawBuffer = Buffer.from(await file.arrayBuffer());
  const scan = await scanAssetImportBytes({
    actorEmployeeId: actor.id,
    fileName: file.name,
    bytes: rawBuffer,
  });
  if (!scan.ok) return scan;
  const { confirmPropertyImport } = await import('@/lib/assets/property-import');
  const res = await confirmPropertyImport({
    actor,
    buffer: rawBuffer,
    idempotencyKey,
    sourceWorkbook: file.name,
  });
  if (!res.ok) return res;
  revalidatePath('/assets');
  revalidatePath('/assets/mine');
  revalidatePath('/assets/import');
  return res;
}
