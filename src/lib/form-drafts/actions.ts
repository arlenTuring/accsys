'use server';

import { revalidatePath } from 'next/cache';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { filterByKeyword } from '@/lib/case-tracking/keyword';
import { loadDraftTexts } from '@/lib/case-tracking/submission-texts';
import {
  checkAiAssistantFeatureEnabled,
  checkFeatureEnabledForFormKey,
} from '@/lib/feature-flags/assert-path';
import {
  deleteFormDraftForOwner,
  duplicateFormDraftForOwner,
  getFormDraftForOwner,
  listFormDraftsForOwner,
  saveFormDraftForOwner,
  type SavedFormDraft,
} from './service';

export async function saveFormDraftAction(input: {
  draftId?: string | null;
  applicantEmployeeId?: string | null;
  formType?: string;
  formKey: string;
  formLabel: string;
  title?: string;
  data: Record<string, unknown>;
  expectedUpdatedAtMs?: number | null;
}): Promise<
  | { ok: true; draft: SavedFormDraft }
  | { ok: false; error: string; conflict?: boolean; serverDraft?: SavedFormDraft }
> {
  const gate = await checkFeatureEnabledForFormKey(input.formKey);
  if (!gate.ok) return { ok: false, error: gate.error };
  const employee = await getCurrentEmployee();
  if (!employee || (employee as { accessEnabled?: boolean }).accessEnabled === false) {
    return { ok: false, error: '請先登入後再暫存草稿' };
  }
  const result = await saveFormDraftForOwner({
    ...input,
    ownerEmployeeId: employee.id,
  });
  if (result.ok) {
    revalidatePath('/applications');
    revalidatePath('/applications/drafts');
    revalidatePath('/approvals');
    revalidatePath(`/f/${input.formKey}`);
    revalidatePath(`/f/${input.formKey}/new`);
  }
  return result;
}

export async function deleteFormDraftAction(
  draftId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const employee = await getCurrentEmployee();
  if (!employee || (employee as { accessEnabled?: boolean }).accessEnabled === false) {
    return { ok: false, error: '請先登入' };
  }
  const existing = await getFormDraftForOwner(draftId, employee.id);
  if (existing) {
    const gate = await checkFeatureEnabledForFormKey(existing.formKey);
    if (!gate.ok) return { ok: false, error: gate.error };
  }
  const deleted = await deleteFormDraftForOwner(draftId, employee.id);
  if (!deleted) {
    return { ok: false, error: '找不到此暫存草稿或已刪除' };
  }
  revalidatePath('/applications');
  revalidatePath('/applications/drafts');
  revalidatePath('/approvals');
  return { ok: true };
}

export async function duplicateFormDraftAction(
  draftId: string
): Promise<{ ok: true; draft: SavedFormDraft } | { ok: false; error: string }> {
  const employee = await getCurrentEmployee();
  if (!employee || (employee as { accessEnabled?: boolean }).accessEnabled === false) {
    return { ok: false, error: '請先登入' };
  }
  const existing = await getFormDraftForOwner(draftId, employee.id);
  if (existing) {
    const gate = await checkFeatureEnabledForFormKey(existing.formKey);
    if (!gate.ok) return { ok: false, error: gate.error };
  }
  const draft = await duplicateFormDraftForOwner(draftId, employee.id);
  if (!draft) {
    return { ok: false, error: '無法複製此暫存草稿' };
  }
  revalidatePath('/applications/drafts');
  revalidatePath(`/f/${draft.formKey}/new`);
  return { ok: true, draft };
}

export async function listApplicationsDraftLibraryAction(input?: {
  query?: string;
  status?: 'draft' | 'submitted' | 'all';
  offset?: number;
}): Promise<
  | {
      ok: true;
      items: Array<{
        id: string;
        title: string;
        formKey: string;
        status: string;
        version: number;
        updatedAt: string;
        conversationId: string;
        summary: string;
        source: 'ai' | 'form';
        openHref: string;
      }>;
      total: number;
      onlySimilar?: boolean;
    }
  | { ok: false; error: string }
> {
  const aiGate = await checkAiAssistantFeatureEnabled();
  if (aiGate.ok) {
    const { listDraftLibraryAction } = await import('@/lib/ai-chat/actions');
    return listDraftLibraryAction(input);
  }
  const employee = await getCurrentEmployee();
  if (!employee) {
    return { ok: false, error: '請先登入' };
  }
  if (input?.status === 'submitted') {
    return { ok: true, items: [], total: 0 };
  }
  const rows = await listFormDraftsForOwner(employee.id);
  const query = input?.query?.trim() ?? '';
  const texts = query ? await loadDraftTexts(rows) : new Map<string, string[]>();
  const { items: filtered, onlySimilar } = filterByKeyword(rows, query, (r) => [
    r.title,
    r.formKey,
    r.formLabel,
    ...(texts.get(r.id) ?? []),
  ]);
  const offset = Math.max(input?.offset ?? 0, 0);
  const page = filtered.slice(offset, offset + 20);
  const { mapFormDraftToLibraryItem } = await import('@/lib/ai-chat/drafts');
  return {
    ok: true,
    total: filtered.length,
    onlySimilar,
    items: page.map((r) => {
      const mapped = mapFormDraftToLibraryItem(r);
      return {
        id: mapped.id,
        title: mapped.title,
        formKey: mapped.formDefinitionKey,
        status: mapped.status,
        version: mapped.version,
        updatedAt: mapped.updatedAt.toISOString(),
        conversationId: '',
        summary: '一般表單暫存草稿',
        source: 'form' as const,
        openHref: mapped.formOpenHref ?? `/f/${r.formKey}/new?draft=${encodeURIComponent(r.id)}`,
      };
    }),
  };
}
