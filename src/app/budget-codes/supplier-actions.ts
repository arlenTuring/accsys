'use server';

import { revalidatePath } from 'next/cache';
import { deleteSupplier, upsertSupplier, type SupplierInput } from '@/lib/suppliers/service';

export async function upsertSupplierAction(input: SupplierInput) {
  const result = await upsertSupplier(input);
  if (result.ok) {
    revalidatePath('/budget-codes');
    revalidatePath('/admin/master-data');
  }
  return result;
}

export async function deleteSupplierAction(supplierId: string) {
  const result = await deleteSupplier(supplierId);
  if (result.ok) {
    revalidatePath('/budget-codes');
    revalidatePath('/admin/master-data');
  }
  return result;
}
