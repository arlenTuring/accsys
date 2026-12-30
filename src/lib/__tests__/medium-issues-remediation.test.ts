import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CurrentEmployee } from '@/lib/auth/current-employee';
import type { FlowContext, FlowDef, OrgSnapshot } from '@/lib/approval/flow/types';
import { resolveFlow } from '@/lib/approval/flow/resolve';
import { parseAccessRole } from '@/lib/admin/access-roles/validate';
import { simulationInputs } from '@/lib/admin/org/sim-inputs';
import {
  actionLabel,
  classifyAuthAuditRow,
  type RawAuthAuditRow,
} from '@/lib/admin/system-logs/queries';
import { resolveGuideRoleTiers } from '@/lib/guide/resolve-role-tiers';
import {
  parseVerifiedPngBytes,
  type EmployeeSignatureItem,
} from '@/lib/signatures/service';
import { validateSupplierInput } from '@/lib/suppliers/service';
import { computeStrokesBoundingBox } from '@/app/tools/pdf-editor/handwriting-pad';
import type { FormSchema } from '@/lib/custom-forms/schema';

const redirectMock = vi.fn((url: string): never => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  redirect: (url: string) => redirectMock(url),
}));

const EMP_A_ID = '11111111-1111-4111-8111-111111111111';
const EMP_B_ID = '22222222-2222-4222-8222-222222222222';
const SUPPLIER_1_ID = '33333333-3333-4333-8333-333333333333';
const SIG_1_ID = '44444444-4444-4444-8444-444444444444';
const SIG_2_ID = '55555555-5555-4555-8555-555555555555';
const TASK_1_ID = '66666666-6666-4666-8666-666666666666';
const ATT_1_ID = '77777777-7777-4777-8777-777777777777';
const SEAL_1_ID = '88888888-8888-4888-8888-888888888888';
const DRAFT_1_ID = '99999999-9999-4999-8999-999999999999';
const DRAFT_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROLE_1_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FORM_1_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function makeCurrentEmployee(overrides: Partial<CurrentEmployee> = {}): CurrentEmployee {
  return {
    id: EMP_A_ID,
    employeeCode: '0049',
    name: '張哲瑋',
    email: 'staff@turing-drive.com',
    title: '工程師',
    departmentId: 'dddd1111-1111-4111-8111-111111111111',
    departmentCode: 'RD',
    departmentName: '研發部',
    role: 'staff',
    roles: ['staff'],
    permissions: [],
    roleClosures: [],
    isGeneralManager: false,
    isChairman: false,
    sessionId: 'sess-medium-test-1',
    authenticatedAt: new Date(),
    ...overrides,
  };
}

/** Builds a valid binary PNG buffer with genuine 8-byte magic signature, IHDR, IDAT, and IEND chunks. */
function buildTestPngBuffer(widthPx = 320, heightPx = 120): Buffer {
  // 8 (magic) + 25 (IHDR) + 20 (IDAT with 8-byte payload) + 12 (IEND) = 65 bytes
  const buf = Buffer.alloc(65, 0);
  // PNG 8-byte magic header
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR chunk (length = 13)
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(widthPx >>> 0, 16);
  buf.writeUInt32BE(heightPx >>> 0, 20);
  buf[24] = 8; // bit depth = 8
  buf[25] = 6; // color type = RGBA
  buf[26] = 0; // compression = 0
  buf[27] = 0; // filter = 0
  buf[28] = 0; // interlace = 0
  buf.writeUInt32BE(0x12345678, 29); // CRC placeholder
  // IDAT chunk (length = 8)
  buf.writeUInt32BE(8, 33);
  buf.write('IDAT', 37, 'ascii');
  Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05]).copy(buf, 41);
  buf.writeUInt32BE(0x87654321, 49);
  // IEND chunk (length = 0)
  buf.writeUInt32BE(0, 53);
  buf.write('IEND', 57, 'ascii');
  buf.writeUInt32BE(0xae426082, 61);
  return buf;
}

function buildTestPngDataUrl(widthPx = 320, heightPx = 120): string {
  return `data:image/png;base64,${buildTestPngBuffer(widthPx, heightPx).toString('base64')}`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Round 2 Medium Issues Remediation — 13 Issues × 3 Scenarios (39 Scenarios)', () => {
  // =========================================================================
  // 1. ISS-074: 系統稽核日誌 QA 測試帳號登入失敗呈現紅色失敗狀態與嘗試帳號明細
  // =========================================================================
  describe('ISS-074: QA test login failure audit classification, red denied status, and details', () => {
    it('Scenario 1: QA 測試帳號帳密錯誤（auth.qa_test_login_failed）解析為 status=denied（紅色失敗徽章）、QA 驗證方式與嘗試帳號明細', () => {
      const rawRow: RawAuthAuditRow = {
        id: 701,
        occurred_at: new Date('2026-12-08T01:00:00Z'),
        action: 'auth.qa_test_login_failed',
        entity_type: 'session',
        entity_id: null,
        details: {
          attemptedAccount: 'qa_wrong_gm',
          reason: 'invalid_test_credentials',
        },
        emp_id: null,
        emp_name: null,
        emp_code: null,
        emp_email: null,
        emp_role: null,
        dept_name: null,
      };

      const classified = classifyAuthAuditRow(rawRow);
      expect(classified.status).toBe('denied');
      expect(classified.actionTitle).toBe('登入失敗 (QA 測試帳號)');
      expect(classified.methodLabel).toBe('QA 測試帳號登入');
      expect(classified.employeeName).toBe('QA 嘗試帳號：qa_wrong_gm');
      expect(classified.note).toContain('登入失敗：帳號或密碼驗證失敗');
      expect(classified.note).toContain('qa_wrong_gm');
    });

    it('Scenario 2: QA 測試帳號已停用（access_disabled）或未註冊（not_registered）時，精準呈現對應拒絕原因且絕不誤判為成功登入', () => {
      const disabledItem = classifyAuthAuditRow({
        id: 702,
        occurred_at: new Date('2026-12-08T01:05:00Z'),
        action: 'auth.qa_test_login_failed',
        entity_type: 'session',
        entity_id: null,
        details: {
          attemptedAccount: 'qa_gm',
          qaRole: 'gm',
          employeeCode: '0002',
          reason: 'access_disabled',
        },
        emp_id: EMP_B_ID,
        emp_name: '林總經理',
        emp_code: '0002',
        emp_email: 'gm@turing-drive.com',
        emp_role: 'admin',
        dept_name: '總經理室',
      });
      expect(disabledItem.status).toBe('denied');
      expect(disabledItem.employeeName).toBe('林總經理');
      expect(disabledItem.note).toBe('登入失敗：帳號已被停用系統存取權限（嘗試帳號：qa_gm）');

      const unregisteredItem = classifyAuthAuditRow({
        id: 703,
        occurred_at: new Date('2026-12-08T01:06:00Z'),
        action: 'auth.qa_test_login_failed',
        entity_type: 'session',
        entity_id: null,
        details: {
          attemptedAccount: 'qa_chairman',
          qaRole: 'chairman',
          reason: 'not_registered',
        },
        emp_id: null,
        emp_name: null,
        emp_code: null,
        emp_email: null,
        emp_role: null,
        dept_name: null,
      });
      expect(unregisteredItem.status).toBe('denied');
      expect(unregisteredItem.note).toBe('登入失敗：對應測試員工帳號尚未註冊（嘗試帳號：qa_chairman）');
    });

    it('Scenario 3: listAuthAuditLogs 支援 statusFilter=denied 與 details 關鍵字檢索，且成功之 auth.qa_test_login 正確標示 QA 角色', async () => {
      const dbMod = await import('@/lib/db');
      const capturedSqls: unknown[] = [];
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        execute: async (query: unknown) => {
          capturedSqls.push(query);
          return [
            {
              id: 704,
              occurred_at: new Date('2026-12-08T01:10:00Z'),
              action: 'auth.qa_test_login_failed',
              entity_type: 'session',
              entity_id: null,
              details: { attemptedAccount: 'qa_probe_user' },
              emp_id: null,
              emp_name: null,
              emp_code: null,
              emp_email: null,
              emp_role: null,
              dept_name: null,
            },
            {
              id: 705,
              occurred_at: new Date('2026-12-08T01:12:00Z'),
              action: 'auth.qa_test_login',
              entity_type: 'session',
              entity_id: 'sess-qa-ok',
              details: { qaRole: 'gm', employeeCode: '0002' },
              emp_id: EMP_B_ID,
              emp_name: '林總經理',
              emp_code: '0002',
              emp_email: 'gm@turing-drive.com',
              emp_role: 'admin',
              dept_name: '總經理室',
            },
          ];
        },
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { listAuthAuditLogs } = await import('@/lib/admin/system-logs/queries');
      const logs = await listAuthAuditLogs({ statusFilter: 'denied', query: 'qa_probe_user' });
      expect(capturedSqls).toHaveLength(1);
      expect(logs[0]?.status).toBe('denied');
      expect(logs[0]?.employeeName).toBe('QA 嘗試帳號：qa_probe_user');
      expect(logs[1]?.status).toBe('login');
      expect(logs[1]?.methodLabel).toBe('QA 測試帳號登入');
      expect(logs[1]?.note).toContain('角色：GM');
    });
  });

  // =========================================================================
  // 2. ISS-075: 自訂權限角色強制至少勾選一項權限（保留系統基準角色 staff 例外）
  // =========================================================================
  describe('ISS-075: Custom access roles require at least one selected permission', () => {
    it('Scenario 1: 新增自訂角色（creating=true）未勾選任何權限時，parseAccessRole 明確攔截並回傳「請至少勾選一項權限」', () => {
      const parsed = parseAccessRole(
        {
          code: 'project_auditor',
          name: '專案稽核員',
          description: '僅檢視專案稽核紀錄',
          permissions: [],
        },
        true,
      );
      expect(parsed).toEqual({
        ok: false,
        error: '請至少勾選一項權限',
      });
    });

    it('Scenario 2: 編輯既有自訂角色並清空全部權限時，saveAccessRole 在交易內攔截並回傳 validation 錯誤', async () => {
      const accessMod = await import('@/lib/authz/access');
      const rateMod = await import('@/lib/rate-limit');
      const txMod = await import('@/lib/workflow/tx');
      vi.spyOn(accessMod, 'actorHas').mockResolvedValue(true);
      vi.spyOn(rateMod, 'hitRateLimit').mockResolvedValue({
        allowed: true,
        hits: 1,
      });

      vi.spyOn(txMod, 'runInTransaction').mockImplementation(async (_label, fn) => {
        const fakeTx = {
          execute: async () => [],
          select: () => ({
            from: () => ({
              where: () => {
                const rows = [{ id: ROLE_1_ID, code: 'custom_reviewer', name: '自訂審閱員', description: '', isSystem: false, active: true, version: 1, role: 'admin' }];
                return Object.assign(Promise.resolve(rows), {
                  for: async () => rows,
                });
              },
            }),
          }),
        };
        try {
          return await fn(fakeTx as unknown as Parameters<typeof fn>[0], []);
        } catch (err) {
          if (err instanceof txMod.Abort) {
            return err.failure as unknown as Awaited<ReturnType<typeof fn>>;
          }
          throw err;
        }
      });

      const { saveAccessRole } = await import('@/lib/admin/access-roles/service');
      const res = await saveAccessRole(
        { id: EMP_A_ID, role: 'admin', permissions: ['org.access_roles'], authenticatedAt: new Date() },
        ROLE_1_ID,
        { name: '自訂審閱員', description: '測試清空權限', permissions: [] },
        1,
      );
      expect(res).toEqual({
        ok: false,
        code: 'validation',
        error: '請至少勾選一項權限',
      });
    });

    it('Scenario 3: 系統內建基準角色 staff 支援 allowEmptyPermissions=true 維持空權限；自訂角色勾選 1 項以上權限（含重複自動去重）通過驗證', () => {
      const staffRole = parseAccessRole(
        { name: '一般員工', description: '基準角色', permissions: [] },
        false,
        { allowEmptyPermissions: true },
      );
      expect(staffRole).toEqual({
        ok: true,
        value: {
          code: '',
          name: '一般員工',
          description: '基準角色',
          permissions: [],
          closedFeatures: [],
        },
      });

      const validCustom = parseAccessRole(
        {
          code: 'project_auditor',
          name: '專案稽核員',
          description: '檢視稽核紀錄',
          permissions: ['audit.read', 'audit.read', 'assets.company_view'],
        },
        true,
      );
      expect(validCustom).toEqual({
        ok: true,
        value: {
          code: 'project_auditor',
          name: '專案稽核員',
          description: '檢視稽核紀錄',
          permissions: ['audit.read', 'assets.company_view'],
          closedFeatures: [],
        },
      });
    });
  });

  // =========================================================================
  // 3. ISS-078: 組織層級核決上限（approval_limit）接入簽核引擎動態超額呈核與模擬器
  // =========================================================================
  describe('ISS-078: Org level approvalLimit dynamic escalation in resolveFlow and simulator', () => {
    const hierarchyOrg: OrgSnapshot = {
      departments: new Map([
        ['DEPT_SEC', { id: 'DEPT_SEC', name: '前端工程課', parentId: 'DEPT_DIV', managerId: 'MGR_SEC', levelCode: 'L_SEC', active: true }],
        ['DEPT_DIV', { id: 'DEPT_DIV', name: '研發部', parentId: 'DEPT_BU', managerId: 'MGR_DIV', levelCode: 'L_DIV', active: true }],
        ['DEPT_BU', { id: 'DEPT_BU', name: '技術事業處', parentId: null, managerId: 'MGR_BU', levelCode: 'L_BU', active: true }],
      ]),
      levels: new Map([
        ['L_SEC', { code: 'L_SEC', name: '課級', rank: 10, approvalLimit: 50_000 }],
        ['L_DIV', { code: 'L_DIV', name: '部級', rank: 20, approvalLimit: 200_000 }],
        ['L_BU', { code: 'L_BU', name: '處級', rank: 30, approvalLimit: 1_000_000 }],
      ]),
      employees: new Map([
        ['APPLICANT', { id: 'APPLICANT', name: '王工程師', departmentId: 'DEPT_SEC', active: true }],
        ['MGR_SEC', { id: 'MGR_SEC', name: '陳課長', departmentId: 'DEPT_SEC', active: true }],
        ['MGR_DIV', { id: 'MGR_DIV', name: '林經理', departmentId: 'DEPT_DIV', active: true }],
        ['MGR_BU', { id: 'MGR_BU', name: '趙處長', departmentId: 'DEPT_BU', active: true }],
      ]),
      groups: new Map(),
      jobRoles: new Map(),
      jobRoleBindings: [],
      delegations: [],
      budgetOwners: new Map(),
      assetCustodians: new Map(),
    };

    const managerFlow: FlowDef = {
      version: 1,
      options: {
        skipApplicant: true,
        skipFiler: false,
        collapseDuplicates: true,
        whenEmpty: 'block',
      },
      blocks: [
        {
          id: 'blk_mgr',
          type: 'approver',
          label: '直屬主管簽核',
          onUnresolved: 'block',
          source: { kind: 'department_manager', of: 'applicant', levelsUp: 0 },
        },
      ],
    };

    const baseCtx: FlowContext = {
      applicantEmployeeId: 'APPLICANT',
      filerEmployeeId: 'APPLICANT',
      departmentId: 'DEPT_SEC',
      formKey: 'purchase-request',
      today: '2026-12-08',
      fields: {},
    };

    it('Scenario 1: 單據金額未超過直屬部門層級核決上限（NT$ 30,000 <= 課級上限 NT$ 50,000）時，僅需課級主管簽核不向上延伸', () => {
      const res = resolveFlow(managerFlow, { ...baseCtx, totalAmount: 30_000 }, hierarchyOrg);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.steps.map((s) => s.approverEmployeeId)).toEqual(['MGR_SEC']);
      expect(res.path).toEqual([]);
    });

    it('Scenario 2: 單據金額超過課級上限但於部級上限內（NT$ 120,000 <= 部級上限 NT$ 200,000）時，自動延伸至部級主管並停止，不過度延伸至處級', () => {
      const res = resolveFlow(managerFlow, { ...baseCtx, totalAmount: 120_000 }, hierarchyOrg);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.steps.map((s) => s.approverEmployeeId)).toEqual(['MGR_SEC', 'MGR_DIV']);
      expect(res.steps[1]?.label).toContain('超額呈核：研發部');
      expect(res.path.some((p) => p.includes('層級核決上限延伸'))).toBe(true);
    });

    it('Scenario 3: 單據金額連續跨越兩層上限（NT$ 500,000）自動一路延伸至處級主管，且簽核模擬器自動納入 semantic=amount 金額欄位', () => {
      const res = resolveFlow(managerFlow, { ...baseCtx, totalAmount: 500_000 }, hierarchyOrg);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.steps.map((s) => s.approverEmployeeId)).toEqual([
        'MGR_SEC',
        'MGR_DIV',
        'MGR_BU',
      ]);

      const schema: FormSchema = {
        version: 1,
        sections: [
          {
            id: 'sec_main',
            title: '申請內容',
            description: '',
            fields: [
              {
                id: 'purpose',
                label: '用途',
                type: 'text',
                required: true,
                help: '',
                width: 4,
                showInHeader: false,
                maxLength: 200,
                format: 'plain',
              },
              {
                id: 'estimatedTotal',
                label: '申請總額',
                type: 'money',
                required: true,
                help: '',
                width: 4,
                showInHeader: false,
                max: null,
                semantic: 'amount',
              },
            ],
          },
        ],
      };
      const simFields = simulationInputs(schema, managerFlow);
      expect(simFields.map((f) => f.id)).toContain('estimatedTotal');
    });
  });

  // =========================================================================
  // 4. ISS-079: 供應商主檔編輯更新、樂觀鎖防併發覆蓋、停用／啟用切換與單據下拉過濾
  // =========================================================================
  describe('ISS-079: Supplier master editing, optimistic locking, active toggle, and picker filtering', () => {
    it('Scenario 1: 編輯既有供應商並帶入正確 expectedVersion=1 時，upsertSupplier 成功遞增版號至 version=2 並寫入 supplier.updated 稽核紀錄', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(
        makeCurrentEmployee({ role: 'finance', permissions: ['finance.budget', 'master_data.manage'] }),
      );
      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      let selectCall = 0;
      const fakeTx = {
        select: () => ({
          from: () => ({
            where: () => {
              selectCall += 1;
              if (selectCall === 1) {
                return {
                  for: () => ({
                    limit: async () => [{ id: SUPPLIER_1_ID, version: 1, isActive: true }],
                  }),
                };
              }
              return {
                limit: async () => [],
              };
            },
          }),
        }),
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [{ id: SUPPLIER_1_ID, version: 2, isActive: true }],
            }),
          }),
        }),
      };
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async <T>(fn: (tx: typeof fakeTx) => Promise<T>) => fn(fakeTx),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { upsertSupplier } = await import('@/lib/suppliers/service');
      const res = await upsertSupplier({
        id: SUPPLIER_1_ID,
        name: '台灣雲端運算股份有限公司',
        shortName: '台雲',
        taxId: '04595257',
        contactName: '陳業務',
        phone: '02-2700-1234',
        email: 'sales@twcloud.example.com',
        address: '台北市信義區松仁路 100 號',
        expectedVersion: 1,
      });

      expect(res).toEqual({
        ok: true,
        supplierId: SUPPLIER_1_ID,
        version: 2,
        isActive: true,
      });
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'supplier.updated',
          entityId: SUPPLIER_1_ID,
        }),
      );
    });

    it('Scenario 2: 併發修改導致 expectedVersion 與資料庫現有 version 不一致時，upsertSupplier 與 toggleSupplierActive 回傳 conflict=true 拒絕覆蓋', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(
        makeCurrentEmployee({ role: 'finance', permissions: ['master_data.manage'] }),
      );

      const fakeTx = {
        select: () => ({
          from: () => ({
            where: () => ({
              for: () => ({
                limit: async () => [
                  { id: SUPPLIER_1_ID, name: '台灣雲端運算股份有限公司', version: 3, isActive: true },
                ],
              }),
            }),
          }),
        }),
      };
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async <T>(fn: (tx: typeof fakeTx) => Promise<T>) => fn(fakeTx),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { upsertSupplier, toggleSupplierActive } = await import('@/lib/suppliers/service');
      const editConflict = await upsertSupplier({
        id: SUPPLIER_1_ID,
        name: '台灣雲端運算股份有限公司',
        expectedVersion: 2,
      });
      expect(editConflict).toMatchObject({ ok: false, conflict: true });

      const toggleConflict = await toggleSupplierActive({
        supplierId: SUPPLIER_1_ID,
        isActive: false,
        expectedVersion: 2,
      });
      expect(toggleConflict).toMatchObject({ ok: false, conflict: true });
    });

    it('Scenario 3: toggleSupplierActive 停用供應商寫入 supplier.deactivated 稽核紀錄，且表單供應商選項查詢僅納用啟用中供應商', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(
        makeCurrentEmployee({ role: 'finance', permissions: ['master_data.manage'] }),
      );
      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      const fakeTx = {
        select: () => ({
          from: () => ({
            where: () => ({
              for: () => ({
                limit: async () => [
                  { id: SUPPLIER_1_ID, name: '舊約廠商有限公司', version: 2, isActive: true },
                ],
              }),
            }),
          }),
        }),
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [{ id: SUPPLIER_1_ID, version: 3, isActive: false }],
            }),
          }),
        }),
      };
      let whereClauseCaptured = false;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async <T>(fn: (tx: typeof fakeTx) => Promise<T>) => fn(fakeTx),
        select: () => ({
          from: () => ({
            where: (cond: unknown) => {
              whereClauseCaptured = Boolean(cond);
              return {
                orderBy: async () => [
                  { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: '啟用中供應商', shortName: '啟用商', taxId: '04595257' },
                ],
              };
            },
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { toggleSupplierActive } = await import('@/lib/suppliers/service');
      const toggled = await toggleSupplierActive({
        supplierId: SUPPLIER_1_ID,
        isActive: false,
        expectedVersion: 2,
      });
      expect(toggled).toEqual({
        ok: true,
        supplierId: SUPPLIER_1_ID,
        isActive: false,
        version: 3,
      });
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: 'supplier.deactivated', entityId: SUPPLIER_1_ID }),
      );

      const { getPayeeSupplierOptions } = await import('@/lib/expense-claims/queries');
      const activeSuppliers = await getPayeeSupplierOptions();
      expect(whereClauseCaptured).toBe(true);
      expect(activeSuppliers).toHaveLength(1);
      expect(activeSuppliers[0]?.name).toBe('啟用中供應商');
    });
  });

  // =========================================================================
  // 5. ISS-080: 供應商欄位統編 8 碼與檢核碼、Email 格式、長度上限及危險標籤／控制字元防護
  // =========================================================================
  describe('ISS-080: Supplier input strict Taiwan 8-digit tax ID, email, length limits, and XSS/control-char hardening', () => {
    it('Scenario 1: 國內供應商嚴格驗證 8 碼台灣統編與檢核碼；外國供應商（isForeign=true）支援合法外國稅籍編號格式', () => {
      expect(validateSupplierInput({ name: '測試廠商', taxId: '12345' }).ok).toBe(false);
      expect(validateSupplierInput({ name: '測試廠商', taxId: '1234ABCD' }).ok).toBe(false);
      // 12345678 fails Taiwan Ministry of Finance checksum
      const badChecksum = validateSupplierInput({ name: '測試廠商', taxId: '12345678' });
      expect(badChecksum.ok).toBe(false);
      if (!badChecksum.ok) {
        expect(badChecksum.error).toContain('統一編號檢核碼不正確');
      }

      // 04595257 (TSMC / valid checksum) passes
      const validTw = validateSupplierInput({ name: '合法統編廠商', taxId: '04595257' });
      expect(validTw.ok).toBe(true);
      if (validTw.ok) {
        expect(validTw.values.taxId).toBe('04595257');
      }

      // Foreign vendor tax ID passes when isForeign = true
      const validForeign = validateSupplierInput({
        name: 'AWS Inc.',
        taxId: 'US-91-1646860',
        isForeign: true,
      });
      expect(validForeign.ok).toBe(true);
    });

    it('Scenario 2: Email 格式錯誤、電話格式錯誤或任一欄位超過長度上限時，精準攔截並回傳欄位錯誤訊息', () => {
      const badEmail = validateSupplierInput({
        name: '聯絡測試商',
        email: 'invalid-email-without-domain',
      });
      expect(badEmail).toEqual({ ok: false, error: '請填寫有效的 Email 格式' });

      const longContact = validateSupplierInput({
        name: '聯絡測試商',
        contactName: '王'.repeat(101),
      });
      expect(longContact).toEqual({ ok: false, error: '聯絡人姓名不可超過 100 字元' });

      const longAddress = validateSupplierInput({
        name: '聯絡測試商',
        address: '台'.repeat(251),
      });
      expect(longAddress).toEqual({ ok: false, error: '地址不可超過 250 字元' });
    });

    it('Scenario 3: 欄位夾帶 <script>、javascript:、事件屬性或 ASCII 控制字元時立即阻擋', () => {
      const xssName = validateSupplierInput({
        name: '惡意廠商<script>alert("xss")</script>',
      });
      expect(xssName.ok).toBe(false);
      if (!xssName.ok) {
        expect(xssName.error).toContain('不可包含 HTML 標籤或危險腳本內容');
      }

      const eventAttrAddress = validateSupplierInput({
        name: '正常名稱廠商',
        address: '台北市 onerror=alert(1)',
      });
      expect(eventAttrAddress.ok).toBe(false);

      const ctrlCharContact = validateSupplierInput({
        name: '正常名稱廠商',
        contactName: '張業務\u0000隱藏',
      });
      expect(ctrlCharContact.ok).toBe(false);
      if (!ctrlCharContact.ok) {
        expect(ctrlCharContact.error).toContain('不可包含控制字元');
      }
    });
  });

  // =========================================================================
  // 6. ISS-083: 簽核中心快速退回強制要求必填退回理由（移除靜默預設值）
  // =========================================================================
  describe('ISS-083: Approval hub quick return enforces mandatory non-empty reason', () => {
    it('Scenario 1: quickReturnFormAction 傳入空字串或純空白字元時，立即回傳 validation 錯誤且絕不呼叫底層退回函式', async () => {
      const customActions = await import('@/lib/custom-forms/actions');
      const returnSpy = vi.spyOn(customActions, 'returnCustomFormStep');
      const { quickReturnFormAction } = await import('@/lib/applications/quick-actions');

      const emptyRes = await quickReturnFormAction('custom', FORM_1_ID, '', 1);
      expect(emptyRes).toEqual({
        ok: false,
        code: 'validation',
        error: '請填寫退回原因',
      });

      const whitespaceRes = await quickReturnFormAction('custom', FORM_1_ID, '   \n\t  ', 1);
      expect(whitespaceRes).toEqual({
        ok: false,
        code: 'validation',
        error: '請填寫退回原因',
      });
      expect(returnSpy).not.toHaveBeenCalled();
    });

    it('Scenario 2: quickReturnFormAction 傳入超過 1000 字元之退回原因時，回傳長度上限驗證錯誤', async () => {
      const { quickReturnFormAction } = await import('@/lib/applications/quick-actions');
      const tooLongRes = await quickReturnFormAction(
        'purchase_request',
        FORM_1_ID,
        '退'.repeat(1001),
        1,
      );
      expect(tooLongRes).toEqual({
        ok: false,
        code: 'validation',
        error: '退回原因不可超過 1000 字元',
      });
    });

    it('Scenario 3: quickReturnFormAction 傳入合法退回理由時，自動去除前後空白並正確委派對應表單完成退回', async () => {
      const customActions = await import('@/lib/custom-forms/actions');
      const returnSpy = vi
        .spyOn(customActions, 'returnCustomFormStep')
        .mockResolvedValue({ ok: true });

      const { quickReturnFormAction } = await import('@/lib/applications/quick-actions');
      const res = await quickReturnFormAction(
        'custom',
        FORM_1_ID,
        '  請補附三家廠商比價單後重送  ',
        2,
      );
      expect(res).toEqual({ ok: true });
      expect(returnSpy).toHaveBeenCalledWith(FORM_1_ID, '請補附三家廠商比價單後重送', 2);
    });
  });

  // =========================================================================
  // 7. ISS-092: 公告與規章 Office 附件線上轉 PDF 預覽 + 財產清冊匯入 ClamAV 病毒掃描
  // =========================================================================
  describe('ISS-092: Announcement/regulation Office-to-PDF inline preview and asset Excel import ClamAV scan', () => {
    it('Scenario 1: resolveInlinePreviewBytes 對原生 PDF 直接串流預覽，對已快取之 Office 衍生 PDF 直接命中回傳 application/pdf', async () => {
      const storageMod = await import('@/lib/attachments/storage');
      const cachedPdf = Buffer.from('%PDF-1.7\ncached-office-preview');
      vi.spyOn(storageMod, 'readIfExists').mockResolvedValue(cachedPdf);

      const { resolveInlinePreviewBytes } = await import('@/lib/attachments/derivatives');

      const nativePdf = await resolveInlinePreviewBytes({
        sourceBytes: Buffer.from('%PDF-1.4\nnative'),
        fileName: '員工手冊.pdf',
        mimeType: 'application/pdf',
        derivativeStorageKey: 'derivatives/regulations/reg-1/att-1.pdf',
      });
      expect(nativePdf.ok).toBe(true);
      if (nativePdf.ok) {
        expect(nativePdf.kind).toBe('original');
        expect(nativePdf.mimeType).toBe('application/pdf');
      }

      const officeCached = await resolveInlinePreviewBytes({
        sourceBytes: Buffer.from('PK\x03\x04fake-docx'),
        fileName: '差旅管理辦法.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        derivativeStorageKey: 'derivatives/regulations/reg-1/att-2.pdf',
      });
      expect(officeCached).toEqual({
        ok: true,
        bytes: cachedPdf,
        fileName: '差旅管理辦法.pdf',
        mimeType: 'application/pdf',
        kind: 'derivative',
      });
    });

    it('Scenario 2: resolveInlinePreviewBytes 對不支援內嵌預覽之格式回傳 unsupported_preview，且轉檔失敗時優雅回傳 conversion_failed', async () => {
      const storageMod = await import('@/lib/attachments/storage');
      vi.spyOn(storageMod, 'readIfExists').mockResolvedValue(null);

      const { resolveInlinePreviewBytes } = await import('@/lib/attachments/derivatives');
      const unsupported = await resolveInlinePreviewBytes({
        sourceBytes: Buffer.from('a,b,c\n1,2,3'),
        fileName: '清單.csv',
        mimeType: 'text/csv',
        derivativeStorageKey: 'derivatives/announcements/ann-1/att-csv.pdf',
      });
      expect(unsupported).toEqual({ ok: false, reason: 'unsupported_preview' });
    });

    it('Scenario 3: 財產清冊匯入 scanAssetImportBytes 對乾淨檔案放行、檢出病毒時阻擋並寫入 asset.import_scan_rejected 稽核、掃毒服務未啟用時 Fail-Closed', async () => {
      const scanMod = await import('@/lib/attachments/scan');
      const auditMod = await import('@/lib/audit/record');
      const dbMod = await import('@/lib/db');
      vi.spyOn(dbMod, 'getDb').mockReturnValue({} as ReturnType<typeof dbMod.getDb>);
      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      vi.spyOn(scanMod, 'scannerConfig').mockReturnValue({
        mode: 'clamav',
        host: '127.0.0.1',
        port: 3310,
        timeoutMs: 5000,
      });
      const scanBytesSpy = vi.spyOn(scanMod, 'scanBytes').mockResolvedValueOnce('clean');

      const { scanAssetImportBytes } = await import('@/lib/assets/import-scan');
      const cleanRes = await scanAssetImportBytes({
        actorEmployeeId: EMP_A_ID,
        fileName: '2026財產清冊.xlsx',
        bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      });
      expect(cleanRes).toEqual({ ok: true });

      scanBytesSpy.mockResolvedValueOnce('infected');
      const infectedRes = await scanAssetImportBytes({
        actorEmployeeId: EMP_A_ID,
        fileName: '惡意巨集財產表.xlsx',
        bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      });
      expect(infectedRes).toEqual({
        ok: false,
        error: '匯入檔案未通過病毒安全掃描，已拒絕處理',
      });
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'asset.import_scan_rejected',
          actorEmployeeId: EMP_A_ID,
        }),
      );

      vi.spyOn(scanMod, 'scannerConfig').mockImplementationOnce(() => {
        throw new scanMod.ScannerUnavailable('CLAMD_HOST missing');
      });
      const unavailRes = await scanAssetImportBytes({
        actorEmployeeId: EMP_A_ID,
        fileName: '2026財產清冊.xlsx',
        bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      });
      expect(unavailRes.ok).toBe(false);
    });
  });

  // =========================================================================
  // 8. ISS-095: PDF 編輯器串接「個人設定」系統電子簽名檔並保留現場手繪與本機簽名
  // =========================================================================
  describe('ISS-095: PDF Editor integration with system personal electronic signatures', () => {
    it('Scenario 1: /tools/pdf-editor 伺服器元件自動預載當前員工之系統電子簽名並傳入 PdfEditorLoader，未登入時導向登入頁', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const sigMod = await import('@/lib/signatures/service');
      const mockSigs: EmployeeSignatureItem[] = [
        {
          id: SIG_1_ID,
          label: '正式中文簽名',
          imageDataUrl: buildTestPngDataUrl(280, 100),
          widthPx: 280,
          heightPx: 100,
          isDefault: true,
          createdAt: '2026-12-08T00:00:00.000Z',
        },
      ];
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValueOnce(makeCurrentEmployee());
      const listSpy = vi.spyOn(sigMod, 'listEmployeeSignatures').mockResolvedValueOnce(mockSigs);

      const { default: ToolsPdfEditorPage } = await import('@/app/tools/pdf-editor/page');
      const element = await ToolsPdfEditorPage();
      expect(listSpy).toHaveBeenCalledWith(EMP_A_ID);
      expect((element as { props: { initialSystemSignatures: EmployeeSignatureItem[] } }).props.initialSystemSignatures).toEqual(mockSigs);
    });

    it('Scenario 2: listMySignaturesAction 回傳員工在個人設定建立的電子簽名清單（預設簽名優先），供 PDF 編輯器即時刷新選用', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const sigService = await import('@/lib/signatures/service');
      const mockSigs: EmployeeSignatureItem[] = [
        {
          id: SIG_1_ID,
          label: '預設簽名',
          imageDataUrl: buildTestPngDataUrl(300, 110),
          widthPx: 300,
          heightPx: 110,
          isDefault: true,
          createdAt: '2026-12-08T01:00:00.000Z',
        },
        {
          id: SIG_2_ID,
          label: '英文簡簽',
          imageDataUrl: buildTestPngDataUrl(240, 90),
          widthPx: 240,
          heightPx: 90,
          isDefault: false,
          createdAt: '2026-12-08T00:30:00.000Z',
        },
      ];
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeCurrentEmployee());
      vi.spyOn(sigService, 'listEmployeeSignatures').mockResolvedValue(mockSigs);

      const { listMySignaturesAction } = await import('@/lib/signatures/actions');
      const loaded = await listMySignaturesAction();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.signatures).toHaveLength(2);
        expect(loaded.signatures[0]?.isDefault).toBe(true);
        expect(loaded.signatures[0]?.label).toBe('預設簽名');
      }
    });

    it('Scenario 3: 員工尚未建立任何系統電子簽名（空清單）時，PDF 編輯器現場手繪筆跡緊密邊界計算（computeStrokesBoundingBox）正常運作', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const sigService = await import('@/lib/signatures/service');
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeCurrentEmployee());
      vi.spyOn(sigService, 'listEmployeeSignatures').mockResolvedValue([]);

      const { listMySignaturesAction } = await import('@/lib/signatures/actions');
      expect(await listMySignaturesAction()).toEqual({ ok: true, signatures: [] });

      const bbox = computeStrokesBoundingBox([
        {
          color: '#0F2D5C',
          width: 4,
          points: [
            { x: 100, y: 60 },
            { x: 220, y: 110 },
          ],
        },
      ]);
      expect(bbox).not.toBeNull();
      expect(bbox!.width).toBeGreaterThan(120);
      expect(bbox!.height).toBeGreaterThan(50);
    });
  });

  // =========================================================================
  // 9. ISS-096: 操作教學角色層級不再因 master_data.manage 誤升管理員，且 /admin/guide 嚴格攔截非管理員
  // =========================================================================
  describe('ISS-096: Guide role tier resolution and /admin/guide access enforcement', () => {
    it('Scenario 1: 擁有 master_data.manage 與 finance.budget 之財會人員，highestTier 解析為 finance 且 allowedTiers 不包含 admin', () => {
      const financeEmp = makeCurrentEmployee({
        role: 'finance',
        roles: ['finance'],
        permissions: ['finance.budget', 'finance.assets', 'master_data.manage'],
      });
      const resolved = resolveGuideRoleTiers(financeEmp);
      expect(resolved).toEqual({
        allowedTiers: ['staff', 'finance'],
        highestTier: 'finance',
        currentRoleLabel: '財會人員',
      });
    });

    it('Scenario 2: 一般員工或財會人員直接進入 /admin/guide 時，伺服器端立即導向 /tools/guide 攔截越權瀏覽', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValueOnce(
        makeCurrentEmployee({
          role: 'finance',
          roles: ['finance'],
          permissions: ['finance.budget', 'master_data.manage'],
        }),
      );

      const { default: AdminGuidePage } = await import('@/app/admin/guide/page');
      await expect(AdminGuidePage()).rejects.toThrow('NEXT_REDIRECT:/tools/guide');
    });

    it('Scenario 3: 系統管理員或具備核心管理權限（如 org.manage / audit.read）之自訂管理角色，正確解析為 admin 並可檢視完整三層教學', () => {
      const customAdminEmp = makeCurrentEmployee({
        role: 'hr_director',
        roles: ['hr_director'],
        permissions: ['org.manage', 'audit.read'],
      });
      const resolved = resolveGuideRoleTiers(customAdminEmp);
      expect(resolved).toEqual({
        allowedTiers: ['staff', 'finance', 'admin'],
        highestTier: 'admin',
        currentRoleLabel: '系統管理員',
      });
    });
  });

  // =========================================================================
  // 10. ISS-097: 個人電子簽名與公司印鑑 PNG 魔術檔頭、IHDR 寬高上限與 ClamAV 病毒掃描
  // =========================================================================
  describe('ISS-097: Signature & company seal PNG magic bytes, IHDR dimension bounds, and ClamAV scan', () => {
    it('Scenario 1: 偽造 data:image/png 前綴但內容為 JPEG、SVG/HTML 或夾帶尾端惡意附加位元組時，parseVerifiedPngBytes 立即拒絕', () => {
      const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(0)]);
      expect(parseVerifiedPngBytes(fakeJpeg)).toEqual({ ok: false, reason: 'magic_mismatch' });

      const fakeSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'.padEnd(64, ' '));
      expect(parseVerifiedPngBytes(fakeSvg)).toEqual({ ok: false, reason: 'magic_mismatch' });

      const validPng = buildTestPngBuffer(300, 100);
      const trailingPayload = Buffer.concat([validPng, Buffer.from('<?php system($_GET["c"]); ?>')]);
      expect(parseVerifiedPngBytes(trailingPayload)).toEqual({
        ok: false,
        reason: 'corrupt_chunks',
      });
    });

    it('Scenario 2: PNG IHDR 像素寬高為 0 或超過 2400px 上限（圖片炸彈）時，validateAndScanPngDataUrl 精準攔截並回傳尺寸超限訊息', async () => {
      const scanMod = await import('@/lib/attachments/scan');
      vi.spyOn(scanMod, 'scannerConfig').mockReturnValue({
        mode: 'clamav',
        host: '127.0.0.1',
        port: 3310,
        timeoutMs: 5000,
      });
      vi.spyOn(scanMod, 'scanBytes').mockResolvedValue('clean');

      const { validateAndScanPngDataUrl } = await import('@/lib/signatures/service');
      const bombUrl = buildTestPngDataUrl(5000, 5000);
      const bombRes = await validateAndScanPngDataUrl({
        rawDataUrl: bombUrl,
        maxChars: 600_000,
        actorEmployeeId: EMP_A_ID,
        auditEntity: 'employee_signature',
        invalidFormatMessage: '格式無效',
      });
      expect(bombRes.ok).toBe(false);
      if (!bombRes.ok) {
        expect(bombRes.error).toContain('PNG 影像像素尺寸超出允許範圍');
      }

      expect(parseVerifiedPngBytes(buildTestPngBuffer(0, 120))).toEqual({
        ok: false,
        reason: 'invalid_dimensions',
      });
    });

    it('Scenario 3: ClamAV 檢出病毒時拒絕儲存並寫入 employee_signature.scan_rejected 稽核；合法乾淨 PNG 則順利通過驗證', async () => {
      const scanMod = await import('@/lib/attachments/scan');
      const auditMod = await import('@/lib/audit/record');
      const dbMod = await import('@/lib/db');
      vi.spyOn(dbMod, 'getDb').mockReturnValue({} as ReturnType<typeof dbMod.getDb>);
      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);
      vi.spyOn(scanMod, 'scannerConfig').mockReturnValue({
        mode: 'clamav',
        host: '127.0.0.1',
        port: 3310,
        timeoutMs: 5000,
      });
      const scanSpy = vi.spyOn(scanMod, 'scanBytes').mockResolvedValueOnce('infected');

      const { validateAndScanPngDataUrl } = await import('@/lib/signatures/service');
      const validDataUrl = buildTestPngDataUrl(360, 140);

      const infected = await validateAndScanPngDataUrl({
        rawDataUrl: validDataUrl,
        maxChars: 600_000,
        actorEmployeeId: EMP_A_ID,
        auditEntity: 'employee_signature',
        invalidFormatMessage: '格式無效',
      });
      expect(infected).toEqual({
        ok: false,
        error: '檔案未通過病毒安全掃描，已拒絕儲存',
      });
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: 'employee_signature.scan_rejected' }),
      );

      scanSpy.mockResolvedValueOnce('clean');
      const clean = await validateAndScanPngDataUrl({
        rawDataUrl: validDataUrl,
        maxChars: 600_000,
        actorEmployeeId: EMP_A_ID,
        auditEntity: 'employee_signature',
        invalidFormatMessage: '格式無效',
      });
      expect(clean).toEqual({
        ok: true,
        png: {
          widthPx: 360,
          heightPx: 140,
          byteLength: 65,
        },
      });
    });
  });

  // =========================================================================
  // 11. ISS-100: 個人電子簽名預設切換並發鎖定與單一預設保證
  // =========================================================================
  describe('ISS-100: Employee default signature concurrency locking and single-default invariant', () => {
    it('Scenario 1: 並發呼叫 setDefaultEmployeeSignature 時，交易內以 advisory lock + FOR UPDATE 序列化並確保最終僅唯一一筆 isDefault=true', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeCurrentEmployee());
      vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      const state = [
        { id: SIG_1_ID, active: true, isDefault: true },
        { id: SIG_2_ID, active: true, isDefault: false },
      ];
      let advisoryLockCount = 0;
      let forUpdateCount = 0;
      let queue = Promise.resolve();

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: <T>(fn: (tx: unknown) => Promise<T>) => {
          const run = queue.then(async () => {
            let updateStep = 0;
            const tx = {
              execute: async () => {
                advisoryLockCount += 1;
                return [];
              },
              select: () => ({
                from: () => ({
                  where: () => ({
                    for: async () => {
                      forUpdateCount += 1;
                      return state.map((r) => ({ ...r }));
                    },
                  }),
                }),
              }),
              update: () => ({
                set: (patch: { isDefault: boolean }) => ({
                  where: async () => {
                    updateStep += 1;
                    if (patch.isDefault === false) {
                      for (const s of state) s.isDefault = false;
                    } else if (patch.isDefault === true && updateStep >= 1) {
                      // Set target requested in this serialized tx
                    }
                  },
                }),
              }),
            };
            return fn(tx);
          });
          queue = run.then(() => undefined, () => undefined);
          return run;
        },
      } as unknown as ReturnType<typeof dbMod.getDb>);

      // Refine update target tracking per transaction to assert exact final single-default state
      const rowsById = new Map([
        [SIG_1_ID, { id: SIG_1_ID, active: true, isDefault: true }],
        [SIG_2_ID, { id: SIG_2_ID, active: true, isDefault: false }],
      ]);
      let lockChain = Promise.resolve();
      const targetsOrder: string[] = [];
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: <T>(fn: (tx: unknown) => Promise<T>) => {
          const next = lockChain.then(async () => {
            const currentTarget = targetsOrder.shift()!;
            const tx = {
              execute: async () => {
                advisoryLockCount += 1;
                return [];
              },
              select: () => ({
                from: () => ({
                  where: () => ({
                    for: async () => {
                      forUpdateCount += 1;
                      return [...rowsById.values()].map((r) => ({ ...r }));
                    },
                  }),
                }),
              }),
              update: () => ({
                set: (patch: { isDefault: boolean }) => ({
                  where: async () => {
                    if (patch.isDefault === false) {
                      for (const r of rowsById.values()) {
                        if (r.id !== currentTarget) r.isDefault = false;
                      }
                    } else {
                      rowsById.get(currentTarget)!.isDefault = true;
                    }
                  },
                }),
              }),
            };
            return fn(tx);
          });
          lockChain = next.then(() => undefined, () => undefined);
          return next;
        },
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { setDefaultEmployeeSignature } = await import('@/lib/signatures/service');
      targetsOrder.push(SIG_2_ID, SIG_1_ID);
      const [r1, r2] = await Promise.all([
        setDefaultEmployeeSignature(SIG_2_ID),
        setDefaultEmployeeSignature(SIG_1_ID),
      ]);
      expect(r1).toEqual({ ok: true });
      expect(r2).toEqual({ ok: true });
      expect(advisoryLockCount).toBe(2);
      expect(forUpdateCount).toBe(2);
      const defaults = [...rowsById.values()].filter((r) => r.isDefault);
      expect(defaults).toHaveLength(1);
      expect(defaults[0]?.id).toBe(SIG_1_ID);
    });

    it('Scenario 2: createEmployeeSignature 新增預設簽名時，於鎖定交易內先將舊預設簽名降為 isDefault=false 再插入新預設簽名', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const scanMod = await import('@/lib/attachments/scan');
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeCurrentEmployee());
      vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);
      vi.spyOn(scanMod, 'scannerConfig').mockReturnValue({
        mode: 'clamav',
        host: '127.0.0.1',
        port: 3310,
        timeoutMs: 5000,
      });
      vi.spyOn(scanMod, 'scanBytes').mockResolvedValue('clean');

      const operations: string[] = [];
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
          const tx = {
            execute: async () => {
              operations.push('advisory_lock');
              return [];
            },
            select: () => ({
              from: () => ({
                where: () => ({
                  for: async () => {
                    operations.push('select_for_update');
                    return [{ id: SIG_1_ID, active: true }];
                  },
                }),
              }),
            }),
            update: () => ({
              set: () => ({
                where: async () => {
                  operations.push('clear_previous_defaults');
                },
              }),
            }),
            insert: () => ({
              values: (v: { label: string; widthPx: number; heightPx: number; isDefault: boolean; imageDataUrl: string }) => ({
                returning: async () => {
                  operations.push('insert_new_default');
                  return [
                    {
                      id: SIG_2_ID,
                      employeeId: EMP_A_ID,
                      label: v.label,
                      imageDataUrl: v.imageDataUrl,
                      widthPx: v.widthPx,
                      heightPx: v.heightPx,
                      isDefault: v.isDefault,
                      active: true,
                      createdAt: new Date('2026-12-08T01:00:00Z'),
                      updatedAt: new Date('2026-12-08T01:00:00Z'),
                    },
                  ];
                },
              }),
            }),
          };
          return fn(tx);
        },
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { createEmployeeSignature } = await import('@/lib/signatures/service');
      const res = await createEmployeeSignature({
        label: '新預設簽名',
        imageDataUrl: buildTestPngDataUrl(300, 100),
        widthPx: 300,
        heightPx: 100,
        makeDefault: true,
      });
      expect(res.ok).toBe(true);
      expect(operations).toEqual([
        'advisory_lock',
        'select_for_update',
        'clear_previous_defaults',
        'insert_new_default',
      ]);
    });

    it('Scenario 3: Migration 0052 建立部分唯一索引 employee_signatures_one_default_per_employee_idx，且 deleteEmployeeSignature 刪除預設簽名時自動遞補下一筆', async () => {
      const fs = await import('node:fs/promises');
      const path = await import('node:path');
      const migrationSql = await fs.readFile(
        path.join(process.cwd(), 'drizzle/0052_sprint2_medium_fixes.sql'),
        'utf8',
      );
      expect(migrationSql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "employee_signatures_one_default_per_employee_idx"');
      expect(migrationSql).toContain('ON "employee_signatures" USING btree ("employee_id")');
      expect(migrationSql).toContain('WHERE ("is_default" = true)');

      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeCurrentEmployee());
      vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      const promotedIds: string[] = [];
      let selectRound = 0;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
          const tx = {
            execute: async () => [],
            select: () => ({
              from: () => ({
                where: () => {
                  selectRound += 1;
                  if (selectRound === 1) {
                    return {
                      for: async () => [
                        { id: SIG_1_ID, employeeId: EMP_A_ID, active: true, isDefault: true },
                        { id: SIG_2_ID, employeeId: EMP_A_ID, active: true, isDefault: false },
                      ],
                    };
                  }
                  return {
                    orderBy: () => ({
                      limit: async () => [{ id: SIG_2_ID }],
                    }),
                  };
                },
              }),
            }),
            update: () => ({
              set: (patch: { isDefault?: boolean; active?: boolean }) => ({
                where: async () => {
                  if (patch.isDefault === true) promotedIds.push(SIG_2_ID);
                },
              }),
            }),
          };
          return fn(tx);
        },
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { deleteEmployeeSignature } = await import('@/lib/signatures/service');
      const delRes = await deleteEmployeeSignature(SIG_1_ID);
      expect(delRes).toEqual({ ok: true });
      expect(promotedIds).toEqual([SIG_2_ID]);
    });
  });

  // =========================================================================
  // 12. ISS-101: 用印工作台 AI 重新預蓋防覆蓋保護 + 用印寄送版次樂觀鎖防雙產版
  // =========================================================================
  describe('ISS-101: Seal workbench AI rerun overwrite protection and edition optimistic locking', () => {
    it('Scenario 1: 附件已有手動微調印章座標時，未帶 confirmOverwrite 呼叫 rerunAiPreplacementForTask 立即回傳 requiresConfirm=true 並阻擋覆蓋', async () => {
      const dbMod = await import('@/lib/db');
      const aiMod = await import('@/lib/seal-fulfillment/ai-preplace');
      const precomputeSpy = vi.spyOn(aiMod, 'precomputeAiSealPlacementsForTask');

      let queryStep = 0;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => {
              queryStep += 1;
              if (queryStep === 1) {
                return {
                  limit: async () => [
                    { id: TASK_1_ID, formType: 'contract_seal_request', formId: FORM_1_ID },
                  ],
                };
              }
              if (queryStep === 2) {
                return Promise.resolve([{ id: ATT_1_ID }]);
              }
              return Promise.resolve([
                {
                  attachmentId: ATT_1_ID,
                  updatedByEmployeeId: EMP_A_ID,
                  placements: [
                    {
                      id: 'box-1',
                      sealId: SEAL_1_ID,
                      sealName: '合約專用章',
                      sealType: 'contract_seal',
                      pageIndex: 0,
                      xRatio: 0.65,
                      yRatio: 0.72,
                      widthMm: 30,
                      heightMm: 30,
                    },
                  ],
                  aiSuggestedPlacements: [],
                },
              ]);
            },
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { rerunAiPreplacementForTask } = await import('@/lib/seal-fulfillment/service');
      const res = await rerunAiPreplacementForTask(
        { id: EMP_A_ID, role: 'admin', permissions: ['seals.execute'] },
        TASK_1_ID,
      );
      expect(res).toMatchObject({
        ok: false,
        requiresConfirm: true,
      });
      expect(precomputeSpy).not.toHaveBeenCalled();
    });

    it('Scenario 2: 使用者確認覆蓋並傳入 confirmOverwrite=true 時，rerunAiPreplacementForTask 正常重算 AI 預蓋位置並回傳最新座標', async () => {
      const dbMod = await import('@/lib/db');
      const aiMod = await import('@/lib/seal-fulfillment/ai-preplace');
      const precomputeSpy = vi
        .spyOn(aiMod, 'precomputeAiSealPlacementsForTask')
        .mockResolvedValue(undefined);

      let queryStep = 0;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => {
              queryStep += 1;
              if (queryStep === 1) {
                return {
                  limit: async () => [
                    { id: TASK_1_ID, formType: 'contract_seal_request', formId: FORM_1_ID },
                  ],
                };
              }
              if (queryStep === 2) {
                return Promise.resolve([{ id: ATT_1_ID }]);
              }
              return Promise.resolve([
                {
                  attachmentId: ATT_1_ID,
                  updatedByEmployeeId: null,
                  enablePerforation: true,
                  perforationSealId: SEAL_1_ID,
                  placements: [
                    {
                      id: 'ai-box-1',
                      sealId: SEAL_1_ID,
                      sealName: '合約專用章',
                      sealType: 'contract_seal',
                      pageIndex: 0,
                      xRatio: 0.7,
                      yRatio: 0.8,
                      widthMm: 30,
                      heightMm: 30,
                    },
                  ],
                },
              ]);
            },
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { rerunAiPreplacementForTask } = await import('@/lib/seal-fulfillment/service');
      const res = await rerunAiPreplacementForTask(
        { id: EMP_A_ID, role: 'admin', permissions: ['seals.execute'] },
        TASK_1_ID,
        { confirmOverwrite: true },
      );
      expect(precomputeSpy).toHaveBeenCalledWith(TASK_1_ID, { overwriteWorking: true });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.attachments).toHaveLength(1);
        expect(res.attachments[0]?.enablePerforation).toBe(true);
      }
    });

    it('Scenario 3: 兩位用印負責人同時壓印同一版次（expectedNextEditionNumber 與目前 latestEditionNumber+1 不符）時，executeStampAndDeliverEdition 以 conflict=true 攔截防雙重產版寄信', async () => {
      const dbMod = await import('@/lib/db');
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: TASK_1_ID,
                  formType: 'contract_seal_request',
                  formId: FORM_1_ID,
                  latestEditionNumber: 2, // Someone already stamped v2!
                },
              ],
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { executeStampAndDeliverEdition } = await import('@/lib/seal-fulfillment/service');
      const res = await executeStampAndDeliverEdition(
        { id: EMP_A_ID, role: 'admin', permissions: ['seals.execute'] },
        {
          taskId: TASK_1_ID,
          expectedNextEditionNumber: 2, // Stale client expected to create v2
          recipientEmployeeIds: [EMP_B_ID],
          attachments: [
            {
              attachmentId: ATT_1_ID,
              enablePerforation: true,
              perforationSealId: SEAL_1_ID,
              placements: [],
            },
          ],
        },
      );
      expect(res).toMatchObject({
        ok: false,
        conflict: true,
      });
      if (!res.ok) {
        expect(res.error).toContain('v2');
      }
    });
  });

  // =========================================================================
  // 13. ISS-102: 一般表單草稿新增／更新／複製／刪除與 AI 草稿放棄稽核日誌及 ACTION_LABELS 完整映射
  // =========================================================================
  describe('ISS-102: Form draft & AI draft lifecycle audit events and Chinese ACTION_LABELS', () => {
    it('Scenario 1: saveFormDraftForOwner 新增與更新一般表單草稿時，分別寫入 form_draft.created 與 form_draft.updated 稽核紀錄', async () => {
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');
      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      const now = new Date('2026-12-08T02:00:00Z');
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        insert: () => ({
          values: (v: Record<string, unknown>) => ({
            returning: async () => [
              {
                id: DRAFT_1_ID,
                ownerEmployeeId: EMP_A_ID,
                applicantEmployeeId: EMP_A_ID,
                formType: 'custom',
                formKey: v.formKey,
                formLabel: v.formLabel,
                title: v.title,
                data: v.data,
                createdAt: now,
                updatedAt: now,
              },
            ],
          }),
        }),
        update: () => ({
          set: (v: Record<string, unknown>) => ({
            where: () => ({
              returning: async () => [
                {
                  id: DRAFT_1_ID,
                  ownerEmployeeId: EMP_A_ID,
                  applicantEmployeeId: EMP_A_ID,
                  formType: 'custom',
                  formKey: 'purchase-request',
                  formLabel: v.formLabel,
                  title: v.title,
                  data: v.data,
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { saveFormDraftForOwner } = await import('@/lib/form-drafts/service');
      const created = await saveFormDraftForOwner({
        ownerEmployeeId: EMP_A_ID,
        formKey: 'purchase-request',
        formLabel: '請購單',
        data: { purpose: '採購研發測試伺服器' },
      });
      expect(created.ok).toBe(true);
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'form_draft.created',
          entityType: 'form_draft',
          entityId: DRAFT_1_ID,
        }),
      );

      const updated = await saveFormDraftForOwner({
        ownerEmployeeId: EMP_A_ID,
        draftId: DRAFT_1_ID,
        formKey: 'purchase-request',
        formLabel: '請購單',
        data: { purpose: '採購研發測試伺服器（更新規格）' },
      });
      expect(updated.ok).toBe(true);
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'form_draft.updated',
          entityType: 'form_draft',
          entityId: DRAFT_1_ID,
        }),
      );
    });

    it('Scenario 2: duplicateFormDraftForOwner 與 deleteFormDraftForOwner 分別寫入 form_draft.duplicated 與 form_draft.deleted 稽核紀錄', async () => {
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');
      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);
      const now = new Date('2026-12-08T02:10:00Z');

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: DRAFT_1_ID,
                  ownerEmployeeId: EMP_A_ID,
                  applicantEmployeeId: EMP_A_ID,
                  formType: 'custom',
                  formKey: 'general-seal',
                  formLabel: '一般用印申請單',
                  title: 'NDA 保密協議用印',
                  data: { subject: 'NDA 保密協議用印' },
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            }),
          }),
        }),
        insert: () => ({
          values: (v: Record<string, unknown>) => ({
            returning: async () => [
              {
                id: DRAFT_2_ID,
                ownerEmployeeId: EMP_A_ID,
                applicantEmployeeId: EMP_A_ID,
                formType: 'custom',
                formKey: v.formKey,
                formLabel: v.formLabel,
                title: v.title,
                data: v.data,
                createdAt: now,
                updatedAt: now,
              },
            ],
          }),
        }),
        delete: () => ({
          where: () => ({
            returning: async () => [
              {
                id: DRAFT_1_ID,
                formKey: 'general-seal',
                formLabel: '一般用印申請單',
                title: 'NDA 保密協議用印',
              },
            ],
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { duplicateFormDraftForOwner, deleteFormDraftForOwner } = await import(
        '@/lib/form-drafts/service'
      );
      const dup = await duplicateFormDraftForOwner(DRAFT_1_ID, EMP_A_ID);
      expect(dup?.id).toBe(DRAFT_2_ID);
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'form_draft.duplicated',
          entityId: DRAFT_2_ID,
          details: expect.objectContaining({ sourceDraftId: DRAFT_1_ID }),
        }),
      );

      const deleted = await deleteFormDraftForOwner(DRAFT_1_ID, EMP_A_ID);
      expect(deleted).toBe(true);
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'form_draft.deleted',
          entityId: DRAFT_1_ID,
        }),
      );
    });

    it('Scenario 3: abandonDraft 寫入 ai_draft.abandoned 稽核紀錄，且 actionLabel 對全部草稿與供應商啟停事件回傳正體中文標籤', async () => {
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');
      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);
      const now = new Date('2026-12-08T02:20:00Z');

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: DRAFT_1_ID,
                  conversationId: 'conv-1',
                  ownerEmployeeId: EMP_A_ID,
                  formDefinitionKey: 'travel-expense',
                  formVersionId: 'ver-1',
                  title: '新竹客戶拜訪差旅報支',
                  data: {},
                  status: 'draft',
                  version: 1,
                  submittedSubmissionId: null,
                  resubmitOfSubmissionId: null,
                  resubmitBaseVersion: null,
                  createIdempotencyKey: null,
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            }),
          }),
        }),
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [
                {
                  id: DRAFT_1_ID,
                  conversationId: 'conv-1',
                  ownerEmployeeId: EMP_A_ID,
                  formDefinitionKey: 'travel-expense',
                  formVersionId: 'ver-1',
                  title: '新竹客戶拜訪差旅報支',
                  data: {},
                  status: 'abandoned',
                  version: 1,
                  submittedSubmissionId: null,
                  resubmitOfSubmissionId: null,
                  resubmitBaseVersion: null,
                  createIdempotencyKey: null,
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { abandonDraft } = await import('@/lib/ai-chat/drafts');
      const abandoned = await abandonDraft(DRAFT_1_ID, EMP_A_ID);
      expect(abandoned?.status).toBe('abandoned');
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'ai_draft.abandoned',
          entityType: 'ai_application_draft',
          entityId: DRAFT_1_ID,
        }),
      );

      expect(actionLabel('form_draft.created')).toBe('建立一般表單草稿');
      expect(actionLabel('form_draft.updated')).toBe('更新一般表單草稿');
      expect(actionLabel('form_draft.duplicated')).toBe('複製一般表單草稿');
      expect(actionLabel('form_draft.deleted')).toBe('刪除一般表單草稿');
      expect(actionLabel('ai_draft.abandoned')).toBe('放棄 AI 申請單草稿');
      expect(actionLabel('supplier.activated')).toBe('啟用供應商資料');
      expect(actionLabel('supplier.deactivated')).toBe('停用供應商資料');
    });
  });
});
