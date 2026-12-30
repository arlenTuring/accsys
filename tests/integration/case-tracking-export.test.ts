import ExcelJS from 'exceljs';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ employee: null as unknown }));
vi.mock('@/lib/auth/current-employee', async (original) => ({
  ...(await original<typeof import('@/lib/auth/current-employee')>()),
  getCurrentEmployee: async () => state.employee,
}));

const documents = vi.hoisted(() => vi.fn());
vi.mock('@/lib/case-tracking/all-documents', () => ({
  listCompanyDocuments: documents,
  describeCompanyDocuments: async (rows: unknown[]) => rows,
}));

import { GET } from '@/app/api/case-tracking/export/route';
import { findCaseDocuments } from '@/lib/case-tracking/find-documents';

const finance = {
  id: '20000000-0000-0000-0000-000000000003',
  name: '財務測試',
  employeeCode: 'T003',
  role: 'finance',
  roles: ['finance'],
  permissions: [],
};
const doc = (n: number, patch: Record<string, unknown> = {}) => ({
  id: String(n), formType: 'purchase_request', formLabel: '請購單', categoryKey: 'procurement', categoryLabel: '採購流程',
  caseNumber: `CP${n}`, procurementCaseNumber: null, applicantName: '王小明', departmentCode: 'AD', departmentName: '管理部',
  status: 'approved', totalAmount: 1200, dateIso: '2026-12-01', summary: '=1+1', progress: null,
  currentNodeLabel: null, pendingApproverNames: [], returnReason: null, ...patch,
});
const get = (query = '') => GET(new NextRequest(`http://localhost/api/case-tracking/export${query}`));
const rowsOf = async (res: Response) => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await res.arrayBuffer());
  return (book.worksheets[0].getSheetValues() as unknown[][]).slice(1).map((r) => r.slice(1));
};

describe('GET /api/case-tracking/export', () => {
  beforeEach(() => {
    state.employee = finance;
    documents.mockClear();
    documents.mockResolvedValue([
      ...Array.from({ length: 150 }, (_, i) => doc(i)),
      doc(900, { status: 'returned', departmentCode: 'RD', returnReason: '金額有誤' }),
    ]);
  });

  it('exports every filtered document, beyond the 100 rows of the page', async () => {
    const all = await rowsOf(await get());
    expect(all).toHaveLength(152);
    expect(all[0].slice(0, 4)).toEqual(['單號', '單據大類', '表單種類', '摘要事由']);
    // Text stays text, and amounts stay numbers.
    expect(all[1][3]).toBe('=1+1');
    expect(all[1][13]).toBe(1200);
    expect(await rowsOf(await get('?tab=approved&department=AD'))).toHaveLength(151);
    const returned = await rowsOf(await get('?tab=returned'));
    expect([returned.length, returned[1][0], returned[1][11]]).toEqual([2, 'CP900', '金額有誤']);
    expect(await rowsOf(await get('?dateFrom=2027-01-01&dateTo=2026-01-01'))).toHaveLength(1);
  });

  it('filters the whole company, not only the rows a page shows', async () => {
    const all = Array.from({ length: 1561 }, (_, i) => doc(i, { departmentCode: i >= 1476 ? 'RD' : 'AD' }));
    documents.mockResolvedValue(all);
    const unfiltered = await findCaseDocuments({}, 100);
    expect([unfiltered.total, unfiltered.items.length]).toEqual([1561, 100]);
    // The 85 documents of RD are the last ones, far beyond the first 100.
    const filtered = await findCaseDocuments({ department: 'RD' }, 100);
    expect([filtered.total, filtered.items.length]).toEqual([85, 85]);
  });

  it('is limited to people who may read all documents, and asks an admin to sign in again', async () => {
    state.employee = null;
    expect((await get()).status).toBe(401);
    state.employee = { ...finance, role: 'staff', roles: ['staff'] };
    expect((await get()).status).toBe(403);
    expect(documents).not.toHaveBeenCalled();
    state.employee = { ...finance, role: 'admin', roles: ['admin'], authenticatedAt: new Date(Date.now() - 3_600_000) };
    const res = await get('?tab=approved');
    expect(res.status).toBe(303);
    expect(decodeURIComponent(res.headers.get('location')!)).toContain('/case-tracking?tab=approved');
  });
});
