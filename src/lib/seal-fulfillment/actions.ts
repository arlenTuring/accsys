'use server';

import { revalidatePath } from 'next/cache';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { checkFeatureFlagEnabled } from '@/lib/feature-flags/assert-path';
import {
  executeStampAndDeliverEdition,
  rerunAiPreplacementForTask,
  saveWorkbenchDraftPlacements,
  type ExecuteStampAttachmentInput,
  type ExecuteStampInput,
} from './service';

export async function executeStampAndDeliverAction(input: ExecuteStampInput) {
  const gate = await checkFeatureFlagEnabled('seal_request_module');
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const actor = await getCurrentEmployee();
  const res = await executeStampAndDeliverEdition(actor, input);
  if (res.ok) {
    revalidatePath('/seal-workbench');
    revalidatePath(`/seal-workbench/${input.taskId}`);
    revalidatePath('/applications');
    revalidatePath('/notifications');
  }
  return res;
}

export async function saveSealWorkbenchDraftAction(input: {
  taskId: string;
  attachments: ExecuteStampAttachmentInput[];
  expectedLatestEditionNumber?: number;
}) {
  const gate = await checkFeatureFlagEnabled('seal_request_module');
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const actor = await getCurrentEmployee();
  const res = await saveWorkbenchDraftPlacements(actor, input);
  if (res.ok) {
    revalidatePath(`/seal-workbench/${input.taskId}`);
  }
  return res;
}

export async function rerunAiPreplacementAction(
  taskId: string,
  options?: { confirmOverwrite?: boolean },
) {
  const gate = await checkFeatureFlagEnabled('seal_request_module');
  if (!gate.ok) return { ok: false as const, error: gate.error };
  const actor = await getCurrentEmployee();
  const res = await rerunAiPreplacementForTask(actor, taskId, options);
  if (res.ok) {
    revalidatePath(`/seal-workbench/${taskId}`);
  }
  return res;
}
