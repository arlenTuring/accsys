import type { MyApplicationCategoryKey } from '@/lib/applications/my-applications';
import type { CurrentEmployee } from '@/lib/auth/current-employee';
import { getAllCompanyApprovalDocuments } from '@/lib/case-tracking/all-documents';
import { filterByKeyword } from '@/lib/case-tracking/keyword';
import { loadSubmissionTexts } from '@/lib/case-tracking/submission-texts';

export const CATEGORY_KEYS: MyApplicationCategoryKey[] = [
  'procurement',
  'expense',
  'seal',
  'budget',
  'asset',
  'other',
];

/** 全公司單據查閱權: the 簽核追蹤 page and its Excel export. */
export function canTrackAllCases(employee: Pick<CurrentEmployee, 'role' | 'permissions'>): boolean {
  return (
    employee.role === 'admin' ||
    employee.role === 'finance' ||
    employee.permissions.includes('finance.cases') ||
    employee.permissions.includes('forms.read_all')
  );
}

export type CaseFilterParams = Partial<
  Record<'tab' | 'cat' | 'formLabel' | 'department' | 'dateFrom' | 'dateTo' | 'q', string>
>;

/** Applies the filters of 簽核追蹤. The page and the export share it, so both hold the same documents. */
export async function findCaseDocuments(params: CaseFilterParams) {
  const allDocuments = await getAllCompanyApprovalDocuments({ preloadDetailsLimit: 60 });

  const rawTab = params.tab?.trim() || 'all';
  const tab =
    rawTab === 'in_progress' || rawTab === 'pending_approval'
      ? 'pending_approval'
      : rawTab === 'completed' || rawTab === 'approved'
        ? 'approved'
        : rawTab === 'returned'
          ? 'returned'
          : rawTab === 'withdrawn'
            ? 'withdrawn'
            : 'all';

  const cat =
    params.cat && CATEGORY_KEYS.includes(params.cat as MyApplicationCategoryKey)
      ? (params.cat as MyApplicationCategoryKey)
      : 'all';

  const department = params.department?.trim() || '';
  const formLabel = params.formLabel?.trim() || '';
  const dateFrom = params.dateFrom?.trim() || '';
  const dateTo = params.dateTo?.trim() || '';
  const q = params.q?.trim() || '';
  // ISS-043: 日期顛倒明確提示，勿靜默顯示 0 筆
  const dateRangeError =
    dateFrom && dateTo && dateFrom > dateTo ? '起始日期不可晚於結束日期，請調整篩選條件。' : null;

  const formLabelSet = new Set<string>();
  for (const doc of allDocuments) {
    formLabelSet.add(doc.formLabel);
  }
  const formLabelOptions = Array.from(formLabelSet).sort((a, b) =>
    a.localeCompare(b, 'zh-Hant')
  );

  const inScope = allDocuments.filter((doc) => {
    if (dateRangeError) return false;
    if (department && doc.departmentCode !== department) return false;
    if (formLabel && doc.formLabel !== formLabel) return false;
    if (dateFrom && doc.dateIso < dateFrom) return false;
    if (dateTo && doc.dateIso > dateTo) return false;
    return true;
  });

  let baseFiltered = inScope;
  let onlySimilar = false;
  if (q) {
    const texts = await loadSubmissionTexts(inScope.filter((d) => d.formType === 'custom').map((d) => d.id));
    ({ items: baseFiltered, onlySimilar } = filterByKeyword(inScope, q, (doc) => [
      doc.caseNumber,
      doc.procurementCaseNumber ?? '',
      doc.formLabel,
      doc.categoryLabel,
      doc.applicantName,
      doc.departmentName,
      doc.departmentCode,
      doc.summary,
      doc.currentNodeLabel ?? '',
      ...doc.pendingApproverNames,
      ...(doc.progress?.steps.flatMap((s) => [s.label, s.name ?? '']) ?? []),
      ...(texts.get(doc.id) ?? doc.detail?.fields.map((f) => f.value) ?? []),
    ]));
  }

  const items = baseFiltered.filter((doc) => {
    if (tab !== 'all' && doc.status !== tab) return false;
    if (cat !== 'all' && doc.categoryKey !== cat) return false;
    return true;
  });

  return {
    filters: { tab, cat, department, formLabel, dateFrom, dateTo, q },
    dateRangeError,
    formLabelOptions,
    /** Everything but the status tab and the category applied; the counts on those are taken from it. */
    baseFiltered,
    /** All filters applied, without the row limit of the page. */
    items,
    onlySimilar,
  };
}
