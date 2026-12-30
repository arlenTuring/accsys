import type { MyApplicationItem, PendingApprovalRichItem } from '@/lib/applications/my-applications';

/** What a keyword is compared with on a document of 我的簽核與單據; `texts` holds its form contents. */
export function applicationSearchFields(
  item: MyApplicationItem | PendingApprovalRichItem,
  texts: readonly string[] = []
): string[] {
  return [
    item.caseNumber,
    item.formLabel,
    item.categoryLabel,
    item.summary,
    item.currentNodeLabel ?? '',
    ...('applicantName' in item ? [item.applicantName] : item.pendingApproverNames),
    ...(item.progress?.steps.flatMap((s) => [s.label, s.name ?? '']) ?? []),
    ...texts,
  ];
}
