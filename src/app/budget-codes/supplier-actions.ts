'use server';

import { revalidatePath } from 'next/cache';
import { checkFeatureFlagEnabled } from '@/lib/feature-flags/assert-path';
import {
  deleteSupplier,
  toggleSupplierActive,
  upsertSupplier,
  type SupplierInput,
} from '@/lib/suppliers/service';

function revalidateSupplierConsumers() {
  revalidatePath('/budget-codes');
  revalidatePath('/admin/master-data');
  revalidatePath('/f', 'layout');
  revalidatePath('/expense-claims', 'layout');
  revalidatePath('/purchase-orders', 'layout');
  revalidatePath('/acceptances', 'layout');
  revalidatePath('/expense-requests', 'layout');
}

export async function upsertSupplierAction(input: SupplierInput) {
  const gate = await checkFeatureFlagEnabled('budget_management_platform');
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const result = await upsertSupplier(input);
  if (result.ok) revalidateSupplierConsumers();
  return result;
}

export async function toggleSupplierActiveAction(input: {
  supplierId: string;
  isActive: boolean;
  expectedVersion?: number;
}) {
  const gate = await checkFeatureFlagEnabled('budget_management_platform');
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const result = await toggleSupplierActive(input);
  if (result.ok) revalidateSupplierConsumers();
  return result;
}

export async function deleteSupplierAction(supplierId: string) {
  const gate = await checkFeatureFlagEnabled('budget_management_platform');
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const result = await deleteSupplier(supplierId);
  if (result.ok) revalidateSupplierConsumers();
  return result;
}
