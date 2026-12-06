'use server';

import { revalidatePath } from 'next/cache';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { precomputeAiSealPlacementsForTask } from './ai-preplace';
import {
  canExecuteSealWorkbench,
  executeStampAndDeliverEdition,
  saveWorkbenchDraftPlacements,
  type ExecuteStampAttachmentInput,
  type ExecuteStampInput,
} from './service';

export async function executeStampAndDeliverAction(input: ExecuteStampInput) {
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
}) {
  const actor = await getCurrentEmployee();
  const res = await saveWorkbenchDraftPlacements(actor, input);
  if (res.ok) {
    revalidatePath(`/seal-workbench/${input.taskId}`);
  }
  return res;
}

export async function rerunAiPreplacementAction(taskId: string) {
  const actor = await getCurrentEmployee();
  if (!canExecuteSealWorkbench(actor)) {
    return { ok: false as const, error: '沒有用印管理權限' };
  }
  await precomputeAiSealPlacementsForTask(taskId, { overwriteWorking: true });
  revalidatePath(`/seal-workbench/${taskId}`);
  return { ok: true as const };
}
