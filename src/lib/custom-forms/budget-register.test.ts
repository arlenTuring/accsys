import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Tx } from '@/lib/workflow/tx';

const mockRecordAudit = vi.fn();

vi.mock('@/lib/audit/record', () => ({
  recordAudit: (...args: unknown[]) => mockRecordAudit(...args),
}));

import { applyBudgetSubmissionIfApproved } from './budget-register';

const SUB_ID = '11111111-1111-4111-8111-111111111111';
const DEPT_ID = '22222222-2222-4222-8222-222222222222';
const PROJ_ID = '33333333-3333-4333-8333-333333333333';
const EMP_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';

function makeMockTx(submissionRow: Record<string, unknown> | null) {
  const insertedRows: Array<Record<string, unknown>> = [];
  const tx = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        innerJoin: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => (submissionRow ? [submissionRow] : [])),
          })),
        })),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn((vals: Record<string, unknown>) => {
        insertedRows.push(vals);
        return {
          onConflictDoUpdate: vi.fn(() => ({
            returning: vi.fn(async () => [{ id: `bc-${insertedRows.length}` }]),
          })),
        };
      }),
    })),
  };
  return { tx: tx as unknown as Tx, insertedRows };
}

describe('applyBudgetSubmissionIfApproved', () => {
  beforeEach(() => {
    mockRecordAudit.mockReset();
  });

  it('syncs approved department budget-plan-request rows into budget_codes with audit trail', async () => {
    const { tx, insertedRows } = makeMockTx({
      id: SUB_ID,
      formNumber: 'BP-202612-0001',
      status: 'approved',
      departmentId: DEPT_ID,
      applicantEmployeeId: EMP_ID,
      defKey: 'budget-plan-request',
      data: {
        budgetScope: 'department',
        fiscalYear: '116',
        targetDepartmentId: DEPT_ID,
        ownerEmployeeId: EMP_ID,
        items: {
          rows: [
            {
              code: '116ADSE17',
              itemCode: 'SE17',
              accountNumber: '69002201',
              category: '雜項購置',
              annualBudgetAmount: '60000',
            },
            {
              code: '116ADSE23',
              itemCode: 'SE23',
              accountNumber: '69002301',
              category: '資訊服務費',
              annualBudgetAmount: '90,000',
            },
          ],
        },
      },
    });

    await applyBudgetSubmissionIfApproved(tx, SUB_ID, ACTOR_ID);

    expect(insertedRows).toEqual([
      {
        code: '116ADSE17',
        departmentId: DEPT_ID,
        projectId: null,
        category: '雜項購置',
        ownerEmployeeId: EMP_ID,
        fiscalYear: '116',
        annualBudgetAmount: '60000.00',
        active: true,
      },
      {
        code: '116ADSE23',
        departmentId: DEPT_ID,
        projectId: null,
        category: '資訊服務費',
        ownerEmployeeId: EMP_ID,
        fiscalYear: '116',
        annualBudgetAmount: '90000.00',
        active: true,
      },
    ]);
    expect(mockRecordAudit).toHaveBeenCalledTimes(2);
    expect(mockRecordAudit.mock.calls[0]?.[1]).toMatchObject({
      actorEmployeeId: ACTOR_ID,
      action: 'budget_code.synced_from_approval',
      entityType: 'budget_code',
      details: {
        formNumber: 'BP-202612-0001',
        formKey: 'budget-plan-request',
        code: '116ADSE17',
        scope: 'department',
        annualBudgetAmount: '60000.00',
      },
    });
  });

  it('syncs approved project budget-plan-request rows with projectId and null departmentId', async () => {
    const { tx, insertedRows } = makeMockTx({
      id: SUB_ID,
      formNumber: 'BP-202612-0002',
      status: 'approved',
      departmentId: DEPT_ID,
      applicantEmployeeId: EMP_ID,
      defKey: 'budget-plan-request',
      data: {
        budgetScope: 'project',
        fiscalYear: '116',
        targetProjectId: PROJ_ID,
        ownerEmployeeId: EMP_ID,
        items: {
          rows: [
            {
              code: '116-115BD001-PR01',
              itemCode: 'PR01',
              category: '專案營收',
              annualBudgetAmount: 500000,
            },
          ],
        },
      },
    });

    await applyBudgetSubmissionIfApproved(tx, SUB_ID, ACTOR_ID);

    expect(insertedRows).toEqual([
      {
        code: '116-115BD001-PR01',
        departmentId: null,
        projectId: PROJ_ID,
        category: '專案營收',
        ownerEmployeeId: EMP_ID,
        fiscalYear: '116',
        annualBudgetAmount: '500000.00',
        active: true,
      },
    ]);
  });

  it('auto-creates a brand-new project record and syncs its budget_codes when an approved project budget-plan-request specifies newProjectCode', async () => {
    const { tx, insertedRows } = makeMockTx({
      id: SUB_ID,
      formNumber: 'BP-202612-0009',
      status: 'approved',
      departmentId: DEPT_ID,
      applicantEmployeeId: EMP_ID,
      defKey: 'budget-plan-request',
      data: {
        budgetScope: 'project',
        fiscalYear: '116',
        newProjectCode: '116rd009',
        newProjectName: '次世代自駕園區示範計畫',
        newProjectKind: 'revenue',
        ownerEmployeeId: EMP_ID,
        items: {
          rows: [
            {
              code: '116RD009PR01',
              itemCode: 'PR01',
              category: '專案營收',
              annualBudgetAmount: '1200000',
            },
            {
              code: '116RD009SE15',
              itemCode: 'SE15',
              category: '勞務費',
              annualBudgetAmount: '350000',
            },
          ],
        },
      },
    });

    await applyBudgetSubmissionIfApproved(tx, SUB_ID, ACTOR_ID);

    expect(insertedRows).toEqual([
      {
        code: '116RD009',
        name: '次世代自駕園區示範計畫',
        kind: 'revenue',
        restricted: false,
      },
      {
        code: '116RD009PR01',
        departmentId: null,
        projectId: 'bc-1',
        category: '專案營收',
        ownerEmployeeId: EMP_ID,
        fiscalYear: '116',
        annualBudgetAmount: '1200000.00',
        active: true,
      },
      {
        code: '116RD009SE15',
        departmentId: null,
        projectId: 'bc-1',
        category: '勞務費',
        ownerEmployeeId: EMP_ID,
        fiscalYear: '116',
        annualBudgetAmount: '350000.00',
        active: true,
      },
    ]);
    expect(mockRecordAudit).toHaveBeenCalledTimes(3);
    expect(mockRecordAudit.mock.calls[0]?.[1]).toMatchObject({
      action: 'project.created_from_budget_approval',
      entityType: 'project',
      details: {
        code: '116RD009',
        name: '次世代自駕園區示範計畫',
        kind: 'revenue',
      },
    });
  });

  it('does nothing when submission is not yet approved or is a non-budget form', async () => {
    const pending = makeMockTx({
      id: SUB_ID,
      formNumber: 'BP-202612-0003',
      status: 'in_progress',
      departmentId: DEPT_ID,
      applicantEmployeeId: EMP_ID,
      defKey: 'budget-plan-request',
      data: { budgetScope: 'department', items: { rows: [{ code: '116ADSE17', annualBudgetAmount: '1000' }] } },
    });
    await applyBudgetSubmissionIfApproved(pending.tx, SUB_ID, ACTOR_ID);
    expect(pending.insertedRows).toHaveLength(0);

    const nonBudget = makeMockTx({
      id: SUB_ID,
      formNumber: 'PR-202612-0001',
      status: 'approved',
      departmentId: DEPT_ID,
      applicantEmployeeId: EMP_ID,
      defKey: 'purchase-request',
      data: {},
    });
    await applyBudgetSubmissionIfApproved(nonBudget.tx, SUB_ID, ACTOR_ID);
    expect(nonBudget.insertedRows).toHaveLength(0);
  });
});
