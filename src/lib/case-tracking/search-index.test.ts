import { beforeEach, expect, it, vi } from 'vitest';
import type { CompanyDocumentRow } from '@/lib/case-tracking/all-documents';

const describeRows = vi.hoisted(() => vi.fn());
const contents = vi.hoisted(() => new Map<string, string[]>());
vi.mock('@/lib/case-tracking/all-documents', () => ({ describeCompanyDocuments: describeRows }));
vi.mock('@/lib/case-tracking/submission-texts', () => ({
  loadSubmissionTexts: async (ids: string[]) => new Map(ids.map((id) => [id, contents.get(id) ?? []])),
}));

const row = (id: string, status: string, rowVersion: string | undefined = '1') =>
  ({
    id, status, rowVersion, formType: 'custom', caseNumber: id, procurementCaseNumber: null, formLabel: '採購單',
    categoryLabel: '採購流程', applicantName: '王小明', departmentName: '管理部', departmentCode: 'AD',
  }) as CompanyDocumentRow;
const read = () => describeRows.mock.calls.map(([rows]) => rows.map((r: CompanyDocumentRow) => r.id));

let caseSearchFields: typeof import('./search-index').caseSearchFields;
beforeEach(async () => {
  vi.resetModules();
  vi.useRealTimers();
  ({ caseSearchFields } = await import('./search-index'));
  contents.clear();
  contents.set('done', ['臺灣大哥大']);
  contents.set('open', ['中華電信']);
  describeRows.mockReset();
  describeRows.mockImplementation(async (rows: CompanyDocumentRow[]) =>
    rows.map((r) => ({ ...r, summary: '', progress: null, currentNodeLabel: null, pendingApproverNames: [] }))
  );
});

it('keeps finished documents, and reads open ones every time', async () => {
  const rows = [row('done', 'approved'), row('open', 'pending_approval'), row('old', 'approved', '')];
  expect((await caseSearchFields(rows)).get('done')).toContain('台灣大哥大');
  describeRows.mockClear();
  contents.set('open', ['遠傳']);
  const again = await caseSearchFields(rows);
  expect(again.get('done')).toContain('台灣大哥大');
  expect(again.get('open')).toContain('遠傳');
  expect(read()).toEqual([['open', 'old']]);
});

it('reads a finished document again once its row changed or the entry is old', async () => {
  await caseSearchFields([row('done', 'approved', '1')]);
  contents.set('done', ['新廠商']);
  expect((await caseSearchFields([row('done', 'approved', '2')])).get('done')).toContain('新廠商');
  contents.set('done', ['更名廠商']);
  vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
  expect((await caseSearchFields([row('done', 'approved', '2')])).get('done')).toContain('更名廠商');
});

it('is filled once when many people search together, and recovers from a failed read', async () => {
  describeRows.mockRejectedValueOnce(new Error('connection lost'));
  await expect(caseSearchFields([row('done', 'approved')])).rejects.toThrow('connection lost');
  describeRows.mockClear();
  const all = await Promise.all(Array.from({ length: 50 }, () => caseSearchFields([row('done', 'approved')])));
  expect(all.every((m) => m.get('done')?.includes('台灣大哥大'))).toBe(true);
  expect(read().filter((ids) => ids.length > 0)).toEqual([['done']]);
});
