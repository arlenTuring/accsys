'use server';

import { revalidatePath } from 'next/cache';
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
  setDefaultEmployeeSignature,
  updateCompanySeal,
} from '@/lib/signatures/service';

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
  return getAttachmentSealPlacementConfig(attachmentId);
}

export async function saveAttachmentSealPlacementAction(input: {
  attachmentId: string;
  placements: SealPlacementBox[];
  enablePerforation: boolean;
  perforationSealId: string | null;
}) {
  const result = await saveAttachmentSealPlacement(input);
  if (result.ok) {
    revalidatePath('/', 'layout');
  }
  return result;
}

