'use server';

import { revalidatePath } from 'next/cache';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { checkFeatureFlagEnabled } from '@/lib/feature-flags/assert-path';
import * as service from '@/lib/expense-requests/service';
import { fail, type ActionResult, type Failure } from '@/lib/workflow/tx';

async function gate(): Promise<Failure | null> {
  const g = await checkFeatureFlagEnabled('procurement_module');
  return g.ok ? null : fail('forbidden', g.error);
}

export type { ActionResult };
export type NewExpenseRequest = service.CreateExpenseRequestInput;
export type NewStandaloneExpenseRequest = service.CreateStandaloneExpenseRequestInput;
export type ResubmitExpenseRequestInput = service.EditExpenseRequestInput;
export type CreateResult = service.CreateResult;

function refreshLists() {
  revalidatePath('/expense-requests');
  revalidatePath('/approvals');
}

export async function createExpenseRequest(input: service.CreateExpenseRequestInput): Promise<CreateResult> {
  const blocked = await gate();
  if (blocked) return blocked;
  const result = await service.createExpenseRequest(await getCurrentEmployee(), input);
  if (result.ok) refreshLists();
  return result;
}

export async function createStandaloneExpenseRequest(input: service.CreateStandaloneExpenseRequestInput): Promise<CreateResult> {
  const blocked = await gate();
  if (blocked) return blocked;
  const result = await service.createStandaloneExpenseRequest(await getCurrentEmployee(), input);
  if (result.ok) refreshLists();
  return result;
}

export async function approveExpenseRequestStep(id: string, expectedVersion: number): Promise<ActionResult> {
  const blocked = await gate();
  if (blocked) return blocked;
  const result = await service.approveExpenseRequestStep(await getCurrentEmployee(), id, expectedVersion);
  revalidatePath('/approvals');
  revalidatePath(`/expense-requests/${id}`);
  return result;
}

export async function returnExpenseRequestStep(id: string, reason: string, expectedVersion: number): Promise<ActionResult> {
  const blocked = await gate();
  if (blocked) return blocked;
  const result = await service.returnExpenseRequestStep(await getCurrentEmployee(), id, reason, expectedVersion);
  revalidatePath('/approvals');
  revalidatePath(`/expense-requests/${id}`);
  return result;
}

export async function updateExpenseRequest(id: string, input: service.EditExpenseRequestInput): Promise<ActionResult> {
  const blocked = await gate();
  if (blocked) return blocked;
  const result = await service.updateExpenseRequest(await getCurrentEmployee(), id, input);
  refreshLists();
  revalidatePath(`/expense-requests/${id}`);
  return result;
}

export async function resubmitExpenseRequest(id: string, input: service.EditExpenseRequestInput): Promise<ActionResult> {
  const blocked = await gate();
  if (blocked) return blocked;
  const result = await service.resubmitExpenseRequest(await getCurrentEmployee(), id, input);
  refreshLists();
  revalidatePath(`/expense-requests/${id}`);
  return result;
}

export async function withdrawExpenseRequest(id: string): Promise<ActionResult> {
  const blocked = await gate();
  if (blocked) return blocked;
  const result = await service.withdrawExpenseRequest(await getCurrentEmployee(), id);
  revalidatePath('/expense-requests');
  revalidatePath(`/expense-requests/${id}`);
  return result;
}
