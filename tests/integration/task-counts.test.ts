import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { DEFAULT_FEATURE_FLAGS } from '@/lib/feature-flags/definitions';

const RD = '10000000-0000-0000-0000-000000000001';
const STAFF = { id: '20000000-0000-0000-0000-000000000001', departmentId: RD, role: 'staff', roles: ['staff'], permissions: [] };
const MGR = { ...STAFF, id: '20000000-0000-0000-0000-000000000002' };
const current = vi.hoisted(() => ({ employee: null as unknown }));
vi.mock('@/lib/auth/current-employee', () => ({ getCurrentEmployee: async () => current.employee }));
vi.mock('@/lib/feature-flags/service', () => ({
  getSystemFeatureFlags: async () => Object.fromEntries(Object.keys(DEFAULT_FEATURE_FLAGS).map((k) => [k, true])),
}));

import { getMyTaskCounts } from '@/lib/approvals/pending-count';
import * as svc from '@/lib/purchase-requests/service';

const counts = async (employee: unknown) => {
  current.employee = employee;
  const { pendingApprovals = 0, returnedForms = 0 } = await getMyTaskCounts();
  return { pendingApprovals, returnedForms };
};

it('counts what waits for the approver, then what came back to the applicant', async () => {
  // A failed count shows as 0 in the menu, so the numbers must really move.
  const before = { staff: await counts(STAFF), mgr: await counts(MGR) };
  const created = await svc.createPurchaseRequest(STAFF, {
    neededWithinDays: 7,
    items: [{ budgetCodeId: '40000000-0000-0000-0000-000000000001', description: '測試', quantity: 1, estimatedAmount: '1000.00' }],
    idempotencyKey: randomUUID(),
  });
  if (!created.ok) throw new Error(created.error);
  expect((await counts(MGR)).pendingApprovals).toBe(before.mgr.pendingApprovals + 1);
  expect((await counts(STAFF)).returnedForms).toBe(before.staff.returnedForms);

  expect((await svc.returnPurchaseRequestStep(MGR, created.requestId, '請補資料', 1)).ok).toBe(true);
  expect((await counts(MGR)).pendingApprovals).toBe(before.mgr.pendingApprovals);
  expect((await counts(STAFF)).returnedForms).toBe(before.staff.returnedForms + 1);
});
