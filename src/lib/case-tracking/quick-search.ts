import { getMyApplicationsAll, getMyPendingApprovalsEnriched } from '@/lib/applications/my-applications';
import { applicationSearchFields } from '@/lib/applications/search-fields';
import type { CurrentEmployee } from '@/lib/auth/current-employee';
import { canTrackAllCases, findCaseDocuments } from '@/lib/case-tracking/find-documents';
import { filterByKeyword, matchesKeyword, matchesSimilar, searchTerms } from '@/lib/case-tracking/keyword';
import { loadSubmissionTexts } from '@/lib/case-tracking/submission-texts';

export type QuickSearchHit = {
  id: string;
  caseNumber: string;
  formLabel: string;
  href: string;
  summary: string;
  /** The form contents that matched, such as the supplier or the budget source. */
  matched: string[];
};

const MAX_HITS = 8;

/** Documents for ⌘K: the whole company for people who may track all cases, otherwise one's own and those to approve. */
export async function quickSearchDocuments(
  employee: Pick<CurrentEmployee, 'role' | 'permissions'>,
  query: string
): Promise<{ hits: QuickSearchHit[]; total: number }> {
  const terms = searchTerms(query);
  if (terms.length === 0) return { hits: [], total: 0 };

  const { items: top, total } = canTrackAllCases(employee)
    ? await findCaseDocuments({ q: query }, MAX_HITS)
    : await findOwn(query);
  const texts = await loadSubmissionTexts(top.filter((d) => d.formType === 'custom').map((d) => d.id));
  return {
    total,
    hits: top.map((d) => {
      const contents = [...new Set(texts.get(d.id) ?? [])];
      const holding = (matches: typeof matchesKeyword) =>
        contents.filter((text) => terms.some((term) => matches([text], [term])));
      const exact = holding(matchesKeyword);
      return {
        id: d.id,
        caseNumber: d.caseNumber,
        formLabel: d.formLabel,
        href: d.href,
        summary: d.summary,
        matched: (exact.length > 0 ? exact : holding(matchesSimilar)).slice(0, 2),
      };
    }),
  };
}

async function findOwn(query: string) {
  const [toApprove, mine] = await Promise.all([getMyPendingApprovalsEnriched(), getMyApplicationsAll()]);
  const all = [...new Map([...toApprove, ...mine].map((d) => [d.id, d])).values()];
  const texts = await loadSubmissionTexts(all.filter((d) => d.formType === 'custom').map((d) => d.id));
  const { items } = filterByKeyword(all, query, (d) => applicationSearchFields(d, texts.get(d.id)));
  return { items: items.slice(0, MAX_HITS), total: items.length };
}
