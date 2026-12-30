import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ queries: 0, steps: [] as unknown[], headers: [] as unknown[] }));

vi.mock('@/lib/db', () => ({
  getDb: () => {
    const chain = {
      from: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      orderBy: async () => {
        db.queries++;
        return db.steps;
      },
    };
    return {
      select: () => chain,
      execute: async () => {
        db.queries++;
        return db.headers;
      },
    };
  },
}));

import { enrichWithSnapshots } from './approval-snapshot';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const step = (n: number, stepOrder: number, status: string, over = {}) => ({
  formType: 'custom',
  formId: id(n),
  stepOrder,
  approverEmployeeId: `e${stepOrder}`,
  approverName: `主管${stepOrder}`,
  approverRole: 'x',
  stepLabel: `關卡${stepOrder}`,
  status,
  actedAt: null,
  ...over,
});
const header = (n: number, status: string, current: number | null) => ({
  id: id(n),
  status,
  current_step_order: current,
  created_at: '2026-12-01 00:00:00+00',
  submitted_at: '2026-12-02 00:00:00+00',
  case_number: `F${n}`,
  version: 1,
});

describe('enrichWithSnapshots', () => {
  beforeEach(() => {
    db.queries = 0;
  });

  it('查詢次數不隨單據數增加（曾因逐張查詢讓正式站記憶體用盡）', async () => {
    db.steps = [];
    db.headers = Array.from({ length: 1500 }, (_, n) => header(n, 'approved', null));
    const items = await enrichWithSnapshots(Array.from({ length: 1500 }, (_, n) => ({ formType: 'custom', id: id(n) })));
    expect(items.every((i) => i.snapshot?.status === 'approved')).toBe(true);
    expect(db.queries).toBe(2);
  });

  it('每張單只取得自己的關卡、目前簽核人與等待起點', async () => {
    db.headers = [header(1, 'pending_approval', 2), header(2, 'pending_approval', 1)];
    db.steps = [
      step(1, 1, 'approved', { actedAt: new Date('2026-12-05T00:00:00Z') }),
      step(2, 1, 'pending'),
      step(1, 2, 'pending'),
    ];
    const [first, second, unknown] = await enrichWithSnapshots([1, 2, 3].map((n) => ({ formType: 'custom', id: id(n) })));
    expect(first!.snapshot).toMatchObject({
      currentNodeLabel: '關卡2',
      pendingApproverNames: ['主管2'],
      waitingSinceIso: '2026-12-05T00:00:00.000Z',
      progress: { done: 1, total: 2 },
    });
    expect(second!.snapshot).toMatchObject({ pendingApproverNames: ['主管1'], waitingSinceIso: '2026-12-02T00:00:00.000Z', progress: { total: 1 } });
    expect(unknown!.snapshot).toBeNull();
  });
});
