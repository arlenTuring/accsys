import { beforeEach, expect, it, vi } from 'vitest';

const company = vi.hoisted(() => vi.fn());
const mine = vi.hoisted(() => vi.fn());
const toApprove = vi.hoisted(() => vi.fn());
const contents = vi.hoisted(() => new Map<string, string[]>());
vi.mock('@/lib/case-tracking/all-documents', () => ({
  listCompanyDocuments: company,
  describeCompanyDocuments: async (rows: unknown[]) => rows,
}));
vi.mock('@/lib/applications/my-applications', () => ({ getMyApplicationsAll: mine, getMyPendingApprovalsEnriched: toApprove }));
vi.mock('@/lib/case-tracking/submission-texts', () => ({
  loadSubmissionTexts: async (ids: string[]) => new Map(ids.map((id) => [id, contents.get(id) ?? []])),
}));

import { quickSearchDocuments } from './quick-search';

const doc = (id: string) => ({
  id, formType: 'custom', caseNumber: `NO-${id}`, formLabel: '採購單', categoryKey: 'procurement', categoryLabel: '採購流程',
  summary: '筆電', status: 'approved', dateIso: '2026-12-01', href: `/f/purchase-order/${id}`, applicantName: '王小明',
  departmentName: '管理部', departmentCode: 'AD', currentNodeLabel: null, pendingApproverNames: [], progress: null, detail: null,
});
const finance = { role: 'finance', permissions: [] };
const staff = { role: 'staff', permissions: [] };
const ids = async (who: typeof finance, q: string) => (await quickSearchDocuments(who, q)).hits.map((h) => h.id);

beforeEach(() => {
  vi.clearAllMocks();
  contents.clear();
  contents.set('mine', ['台灣大哥大股份有限公司', '管理部：呂孟耿（旅費｜115-AD-SE03）']);
  contents.set('other', ['台灣大哥大股份有限公司']);
  company.mockResolvedValue([doc('mine'), doc('other')]);
  mine.mockResolvedValue([doc('mine')]);
  toApprove.mockResolvedValue([doc('mine')]);
});

it('finds documents by supplier or budget source and says what matched', async () => {
  const bySupplier = await quickSearchDocuments(finance, '臺灣大哥大');
  expect(bySupplier).toMatchObject({ total: 2, hits: [{ id: 'mine', matched: ['台灣大哥大股份有限公司'] }, { id: 'other' }] });
  expect((await quickSearchDocuments(finance, '115-AD-SE03')).hits).toMatchObject([
    { id: 'mine', matched: ['管理部：呂孟耿（旅費｜115-AD-SE03）'] },
  ]);
  expect(await ids(finance, '台哥大')).toEqual(['mine', 'other']);
});

it('shows staff only their own documents and those waiting for them, each once', async () => {
  expect(await ids(staff, '台灣大哥大')).toEqual(['mine']);
  expect(company).not.toHaveBeenCalled();
});

it('lists at most eight, with the real total, and nothing for a blank query', async () => {
  company.mockResolvedValue(Array.from({ length: 30 }, (_, i) => doc(String(i))));
  const many = await quickSearchDocuments(finance, '筆電');
  expect([many.hits.length, many.total]).toEqual([8, 30]);
  expect(await quickSearchDocuments(finance, ' - ')).toEqual({ hits: [], total: 0 });
});
