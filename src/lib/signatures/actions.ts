'use server';

import { revalidatePath } from 'next/cache';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  getAttachmentSealPlacementConfig,
  saveAttachmentSealPlacement,
} from '@/lib/signatures/attachment-placements';
import type { SealPlacementBox } from '@/lib/signatures/pdf-stamp-engine';
import {
  createCompanySeal,
  createEmployeeSignature,
  deleteCompanySeal,
  deleteEmployeeSignature,
  listEmployeeSignatures,
  setDefaultEmployeeSignature,
  updateCompanySeal,
} from '@/lib/signatures/service';

export async function listMySignaturesAction() {
  const actor = await getCurrentEmployee();
  if (!actor) return { ok: false as const, error: '請先登入後再操作' };
  const signatures = await listEmployeeSignatures(actor.id);
  return { ok: true as const, signatures };
}

export async function createMySignatureAction(input: {
  label?: string;
  imageDataUrl: string;
  widthPx: number;
  heightPx: number;
  makeDefault?: boolean;
}) {
  const result = await createEmployeeSignature(input);
  if (result.ok) {
    revalidatePath('/', 'layout');
  }
  return result;
}

export async function setDefaultMySignatureAction(signatureId: string) {
  const result = await setDefaultEmployeeSignature(signatureId);
  if (result.ok) {
    revalidatePath('/', 'layout');
  }
  return result;
}

export async function deleteMySignatureAction(signatureId: string) {
  const result = await deleteEmployeeSignature(signatureId);
  if (result.ok) {
    revalidatePath('/', 'layout');
  }
  return result;
}

export async function createCompanySealAction(input: {
  name: string;
  sealType: string;
  widthMm: number;
  heightMm: number;
  imageDataUrl: string;
  autoStampInternalForms?: boolean;
}) {
  const result = await createCompanySeal(input);
  if (result.ok) {
    revalidatePath('/admin/company');
    revalidatePath('/', 'layout');
  }
  return result;
}

export async function updateCompanySealAction(input: {
  sealId: string;
  name?: string;
  widthMm?: number;
  heightMm?: number;
  active?: boolean;
  autoStampInternalForms?: boolean;
}) {
  const result = await updateCompanySeal(input);
  if (result.ok) {
    revalidatePath('/admin/company');
    revalidatePath('/', 'layout');
  }
  return result;
}

export async function deleteCompanySealAction(sealId: string) {
  const result = await deleteCompanySeal(sealId);
  if (result.ok) {
    revalidatePath('/admin/company');
    revalidatePath('/', 'layout');
  }
  return result;
}

export async function getAttachmentSealPlacementAction(attachmentId: string) {
  const { checkFeatureFlagEnabled } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureFlagEnabled('seal_request_module');
  if (!gate.ok) return { ok: false as const, error: gate.error };
  return getAttachmentSealPlacementConfig(attachmentId);
}

export async function saveAttachmentSealPlacementAction(input: {
  attachmentId: string;
  placements: SealPlacementBox[];
  enablePerforation: boolean;
  perforationSealId: string | null;
}) {
  const { checkFeatureFlagEnabled } = await import('@/lib/feature-flags/assert-path');
  const gate = await checkFeatureFlagEnabled('seal_request_module');
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const result = await saveAttachmentSealPlacement(input);
  if (result.ok) {
    revalidatePath('/', 'layout');
  }
  return result;
}

