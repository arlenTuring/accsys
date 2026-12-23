'use server';

import { revalidatePath } from 'next/cache';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { MAX_EMPLOYEE_FILE_BYTES } from '@/lib/admin/employees/import';
import {
  applyDirectoryChanges,
  applyEmployeeImport,
  createEmployee,
  createEmployeeFromDirectory,
  previewEmployeeImport,
  updateEmployee,
  type DirectoryChangeItem,
  type EmployeeActionResult,
  type ImportPreviewResult,
} from '@/lib/admin/employees/service';
import { requestDirectorySync } from '@/lib/directory/request';

/** Runs the Google Workspace sync job now (it otherwise runs every 4 hours). */
export async function requestDirectorySyncAction() {
  const result = await requestDirectorySync(await getCurrentEmployee());
  if (result.ok) await done({ ok: true });
  return result;
}

// Thin wrappers: the actor always comes from the server-side session. Checks live in service.ts.

async function done(result: EmployeeActionResult): Promise<EmployeeActionResult> {
  if (result.ok) {
    revalidatePath('/admin/org/directory');
    revalidatePath('/admin/org/employees');
    revalidatePath('/admin/accounts');
  }
  return result;
}

async function uploaded(formData: FormData): Promise<{ buffer: Buffer; fileName: string } | null> {
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0 || file.size > MAX_EMPLOYEE_FILE_BYTES) return null;
  return { buffer: Buffer.from(await file.arrayBuffer()), fileName: file.name };
}

export async function createEmployeeAction(input: Record<string, unknown>) {
  return done(await createEmployee(await getCurrentEmployee(), input));
}

export async function updateEmployeeAction(input: { employeeId: string } & Record<string, unknown>) {
  return done(await updateEmployee(await getCurrentEmployee(), input));
}

export async function previewEmployeeImportAction(formData: FormData): Promise<ImportPreviewResult> {
  const actor = await getCurrentEmployee();
  const payload = await uploaded(formData);
  if (!payload) return { ok: false, error: 'invalid_input', detail: '請選擇 5 MB 以內的 Excel 檔案' };
  if (actor) {
    const { scanWorkbookImportBytes } = await import('@/lib/assets/import-scan');
    const scan = await scanWorkbookImportBytes({
      actorEmployeeId: actor.id,
      fileName: payload.fileName,
      bytes: payload.buffer,
      auditAction: 'employee.import_scan_rejected',
      auditEntityType: 'employee_import',
    });
    if (!scan.ok) return { ok: false, error: 'invalid_input', detail: scan.error };
  }
  return previewEmployeeImport(actor, payload.buffer);
}

export async function applyEmployeeImportAction(formData: FormData) {
  const actor = await getCurrentEmployee();
  const payload = await uploaded(formData);
  const sha256 = formData.get('sha256');
  let include: unknown;
  try {
    include = JSON.parse(String(formData.get('include') ?? '[]'));
  } catch {
    include = null;
  }
  if (!payload || typeof sha256 !== 'string' || !Array.isArray(include)) return { ok: false as const, error: 'invalid_input' as const };
  if (actor) {
    const { scanWorkbookImportBytes } = await import('@/lib/assets/import-scan');
    const scan = await scanWorkbookImportBytes({
      actorEmployeeId: actor.id,
      fileName: payload.fileName,
      bytes: payload.buffer,
      auditAction: 'employee.import_scan_rejected',
      auditEntityType: 'employee_import',
    });
    if (!scan.ok) return { ok: false as const, error: 'invalid_input' as const, detail: scan.error };
  }
  return done(await applyEmployeeImport(actor, { buffer: payload.buffer, sha256, include }));
}

export async function createEmployeeFromDirectoryAction(input: {
  directoryUserId: string;
  employeeCode: string;
  departmentId: string;
  role?: string;
}) {
  return done(await createEmployeeFromDirectory(await getCurrentEmployee(), input));
}

export async function applyDirectoryChangesAction(items: DirectoryChangeItem[]) {
  return done(await applyDirectoryChanges(await getCurrentEmployee(), { items }));
}
