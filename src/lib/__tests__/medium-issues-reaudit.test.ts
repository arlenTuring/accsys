import { NextRequest } from 'next/server';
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
import { sanitizeAttemptedQaAccount } from '@/lib/auth/qa-test-login';
import {
  buildSafeOfficeTempNames,
  isOfficeConvertibleMime,
} from '@/lib/attachments/derivatives';
import { resolveGuideRoleTiers } from '@/lib/guide/resolve-role-tiers';
import {
  parseVerifiedPngBytes,
  type EmployeeSignatureItem,
} from '@/lib/signatures/service';
import { validateSupplierInput } from '@/lib/suppliers/service';
import {
  computeStrokesBoundingBox,
  deduplicateLocalSignaturesAgainstSystem,
  type SavedSignatureItem,
} from '@/app/tools/pdf-editor/handwriting-pad';
import type { FormSchema } from '@/lib/custom-forms/schema';

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

const EMP_A_ID = '11111111-1111-4111-8111-111111111111';
const EMP_B_ID = '22222222-2222-4222-8222-222222222222';
const EMP_C_ID = '12121212-1212-4212-8212-121212121212';
const EMP_D_ID = '13131313-1313-4313-8313-131313131313';
const SUPPLIER_1_ID = '33333333-3333-4333-8333-333333333333';
const SIG_1_ID = '44444444-4444-4444-8444-444444444444';
const SIG_2_ID = '55555555-5555-4555-8555-555555555555';
const TASK_1_ID = '66666666-6666-4666-8666-666666666666';
const ATT_1_ID = '77777777-7777-4777-8777-777777777777';
const SEAL_ACTIVE_ID = '88888888-8888-4888-8888-888888888888';
const SEAL_DISABLED_ID = '89898989-8989-4989-8989-898989898989';
const DRAFT_1_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_1_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FORM_1_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SUB_1_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function makeCurrentEmployee(overrides: Partial<CurrentEmployee> = {}): CurrentEmployee {
  return {
    id: EMP_A_ID,
    employeeCode: '0049',
    name: '張哲瑋',
    email: 'staff@turing-drive.com',
    title: '工程師',
    departmentId: 'dddd1111-1111-4111-8111-111111111111',
    departmentCode: 'RD-SEC',
    departmentName: '研發一課',
    role: 'staff',
    roles: ['staff'],
    permissions: [],
    roleClosures: [],
    isGeneralManager: false,
    isChairman: false,
    sessionId: 'sess-reaudit-1',
    authenticatedAt: new Date(),
    ...overrides,
  };
}

/** Builds a binary PNG buffer with customizable bitDepth, colorType, and optional PLTE chunk before IDAT. */
function buildCustomPngBuffer(opts?: {
  widthPx?: number;
  heightPx?: number;
  bitDepth?: number;
  colorType?: number;
  includePlteBeforeIdat?: boolean;
}): Buffer {
  const widthPx = opts?.widthPx ?? 320;
  const heightPx = opts?.heightPx ?? 120;
  const bitDepth = opts?.bitDepth ?? 8;
  const colorType = opts?.colorType ?? 6;
  const includePlte = opts?.includePlteBeforeIdat ?? false;

  const chunks: Buffer[] = [];
  chunks.push(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  const ihdr = Buffer.alloc(25, 0);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(widthPx >>> 0, 8);
  ihdr.writeUInt32BE(heightPx >>> 0, 12);
  ihdr[16] = bitDepth;
  ihdr[17] = colorType;
  ihdr[18] = 0;
  ihdr[19] = 0;
  ihdr[20] = 0;
  ihdr.writeUInt32BE(0x11223344, 21);
  chunks.push(ihdr);

  if (includePlte) {
    const plte = Buffer.alloc(15, 0);
    plte.writeUInt32BE(3, 0);
    plte.write('PLTE', 4, 'ascii');
    plte[8] = 0x0f;
    plte[9] = 0x2d;
    plte[10] = 0x5c;
    plte.writeUInt32BE(0x55667788, 11);
    chunks.push(plte);
  }

  const idat = Buffer.alloc(20, 0);
  idat.writeUInt32BE(8, 0);
  idat.write('IDAT', 4, 'ascii');
  Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05]).copy(idat, 8);
  idat.writeUInt32BE(0x87654321, 16);
  chunks.push(idat);

  const iend = Buffer.alloc(12, 0);
  iend.writeUInt32BE(0, 0);
  iend.write('IEND', 4, 'ascii');
  iend.writeUInt32BE(0xae426082, 8);
  chunks.push(iend);

  return Buffer.concat(chunks);
}

function buildCustomPngDataUrl(opts?: Parameters<typeof buildCustomPngBuffer>[0]): string {
  return `data:image/png;base64,${buildCustomPngBuffer(opts).toString('base64')}`;
}

/** Builds a 3-tier hierarchy snapshot where intermediate department M1 can be vacant or disabled. */
function makeEscalationOrgSnapshot(options?: {
  intermediateManagerMode?: 'vacant' | 'disabled' | 'active_low_limit';
}): OrgSnapshot {
  const mode = options?.intermediateManagerMode ?? 'vacant';

  return {
    departments: new Map([
      [
        'DEPT_SEC',
        {
          id: 'DEPT_SEC',
          name: '研發一課',
          parentId: 'DEPT_DIV',
          managerId: EMP_B_ID,
          levelCode: 'M2',
          active: true,
        },
      ],
      [
        'DEPT_DIV',
        {
          id: 'DEPT_DIV',
          name: '研發二部',
          parentId: 'DEPT_BU',
          managerId: mode === 'vacant' ? null : EMP_C_ID,
          levelCode: 'M1',
          active: true,
        },
      ],
      [
        'DEPT_BU',
        {
          id: 'DEPT_BU',
          name: '研發事業處',
          parentId: null,
          managerId: EMP_D_ID,
          levelCode: 'D0',
          active: true,
        },
      ],
    ]),
    levels: new Map([
      ['S1', { code: 'S1', name: '工程師', rank: 10, approvalLimit: 0 }],
      ['M2', { code: 'M2', name: '課級', rank: 40, approvalLimit: 50_000 }],
      ['M1', { code: 'M1', name: '部級', rank: 60, approvalLimit: 80_000 }],
      ['D0', { code: 'D0', name: '處級', rank: 80, approvalLimit: 300_000 }],
    ]),
    employees: new Map([
      [EMP_A_ID, { id: EMP_A_ID, name: '申請人小張', departmentId: 'DEPT_SEC', active: true }],
      [EMP_B_ID, { id: EMP_B_ID, name: '課長阿明', departmentId: 'DEPT_SEC', active: true }],
      ...(mode !== 'vacant'
        ? ([
            [
              EMP_C_ID,
              {
                id: EMP_C_ID,
                name: '中階經理',
                departmentId: 'DEPT_DIV',
                active: mode !== 'disabled',
              },
            ],
          ] as const)
        : []),
      [EMP_D_ID, { id: EMP_D_ID, name: '處長大華', departmentId: 'DEPT_BU', active: true }],
    ]),
    groups: new Map(),
    jobRoles: new Map(),
    jobRoleBindings: [],
    delegations: [],
    budgetOwners: new Map(),
    assetCustodians: new Map(),
  };
}

const deptManagerFlow: FlowDef = {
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

const baseFlowCtx: FlowContext = {
  applicantEmployeeId: EMP_A_ID,
  filerEmployeeId: EMP_A_ID,
  departmentId: 'DEPT_SEC',
  formKey: 'purchase-request',
  today: '2026-12-08',
  fields: {},
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Round 2 Medium Issues Re-Audit — 13 Issues × 3 New Adversarial Scenarios (39 Scenarios)', () => {
  // =========================================================================
  // 1. ISS-074 (複查): 控制字元／BiDi／HTML 日誌偽造清洗、頻率限制失敗稽核與異常輸入韌性
  // =========================================================================
  describe('ISS-074 Re-Audit: QA login failure log-forgery sanitization and rate-limit audit recording', () => {
    it('Re-Audit Scenario 1: sanitizeAttemptedQaAccount 與 classifyAuthAuditRow 剝除控制字元、BiDi 覆寫碼與 HTML 尖括號並截斷超長帳號，阻絕稽核日誌偽造', () => {
      const malicious = `qa_gm\r\n[FAKE_OK]\u202E<script>alert(1)</script>${'X'.repeat(120)}`;
      const cleaned = sanitizeAttemptedQaAccount(malicious);

      expect(cleaned).not.toContain('\r');
      expect(cleaned).not.toContain('\n');
      expect(cleaned).not.toContain('\u202E');
      expect(cleaned).not.toContain('<');
      expect(cleaned).not.toContain('>');
      expect(cleaned.length).toBeLessThanOrEqual(80);

      const rawRow: RawAuthAuditRow = {
        id: 1701,
        occurred_at: new Date('2026-12-08T03:00:00Z'),
        action: 'auth.qa_test_login_failed',
        entity_type: 'session',
        entity_id: null,
        details: {
          attemptedAccount: malicious,
          reason: 'invalid_test_credentials',
        },
        emp_id: null,
        emp_code: null,
        emp_name: null,
        emp_email: null,
        emp_role: null,
        dept_name: null,
      };
      const entry = classifyAuthAuditRow(rawRow);
      expect(entry.status).toBe('denied');
      expect(entry.employeeName).not.toContain('<script>');
      expect(entry.note).not.toContain('\n');
      expect(entry.note).not.toContain('\u202E');
    });

    it('Re-Audit Scenario 2: /auth/qa-login 觸發暴力破解頻率限制時，仍強制寫入 auth.qa_test_login_failed (reason=rate_limited) 並轉譯為紅色失敗原因', async () => {
      const qaMod = await import('@/lib/auth/qa-test-login');
      const authCfgMod = await import('@/lib/auth/config');
      const rateMod = await import('@/lib/rate-limit');
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');

      vi.spyOn(qaMod, 'isQaTestLoginEnabled').mockReturnValueOnce(true);
      vi.spyOn(authCfgMod, 'getAuthConfig').mockReturnValue({
        appOrigin: 'http://localhost:3000',
        trustProxyHeaders: false,
      } as unknown as ReturnType<typeof authCfgMod.getAuthConfig>);
      vi.spyOn(rateMod, 'hitRateLimit').mockResolvedValueOnce({
        allowed: false,
        hits: 11,
      });
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
      } as unknown as ReturnType<typeof dbMod.getDb>);
      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      const { POST } = await import('@/app/auth/qa-login/route');
      const form = new FormData();
      form.set('username', 'qa_brute_target<img src=x>');
      form.set('password', 'bad-pass');
      const req = new NextRequest('http://localhost:3000/auth/qa-login', {
        method: 'POST',
        body: form,
        headers: { origin: 'http://localhost:3000' },
      });

      const res = await POST(req);
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toContain('error=rate_limited');
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'auth.qa_test_login_failed',
          details: expect.objectContaining({
            attemptedAccount: 'qa_brute_targetimg src=x',
            reason: 'rate_limited',
          }),
        }),
      );

      const classified = classifyAuthAuditRow({
        id: 1702,
        occurred_at: new Date(),
        action: 'auth.qa_test_login_failed',
        entity_type: 'session',
        entity_id: null,
        details: { attemptedAccount: 'qa_brute_target', reason: 'rate_limited' },
        emp_id: null,
        emp_code: null,
        emp_name: null,
        emp_email: null,
        emp_role: null,
        dept_name: null,
      });
      expect(classified.status).toBe('denied');
      expect(classified.note).toContain('登入嘗試次數過多（觸發頻率限制）');
    });

    it('Re-Audit Scenario 3: details.attemptedAccount 為非字串物件或未知失敗原因時，classifyAuthAuditRow 安全解析且絕不出現 [object Object]', () => {
      const malformedRow = classifyAuthAuditRow({
        id: 1703,
        occurred_at: new Date(),
        action: 'auth.qa_test_login_failed',
        entity_type: 'session',
        entity_id: null,
        details: {
          attemptedAccount: { nested: 'evil' },
          reason: 'rate_limited',
        },
        emp_id: null,
        emp_code: null,
        emp_name: null,
        emp_email: null,
        emp_role: null,
        dept_name: null,
      });
      expect(malformedRow.status).toBe('denied');
      expect(malformedRow.employeeName).toBe('未知 QA 測試帳號');
      expect(malformedRow.employeeName).not.toContain('[object Object]');
      expect(malformedRow.note).not.toContain('[object Object]');
    });
  });

  // =========================================================================
  // 2. ISS-075 (複查): 非陣列 permissions 繞過防禦、控制字元／HTML 注入攔截與系統管理員名稱防偽冒
  // =========================================================================
  describe('ISS-075 Re-Audit: Non-array permissions rejection, control/HTML injection block, and admin name spoofing guard', () => {
    it('Re-Audit Scenario 1: permissions 傳入字串、數字或物件等非陣列真值時，parseAccessRole 明確以「權限清單格式不正確」拒絕而非靜默轉為空陣列', () => {
      expect(
        parseAccessRole(
          {
            code: 'custom_buyer',
            name: '採購覆核員',
            description: '負責採購覆核',
            permissions: 'audit.read' as unknown as string[],
          },
          true,
        ),
      ).toEqual({ ok: false, error: '權限清單格式不正確' });

      expect(
        parseAccessRole(
          {
            code: 'custom_buyer',
            name: '採購覆核員',
            description: '',
            permissions: { 0: 'audit.read' } as unknown as string[],
          },
          false,
        ),
      ).toEqual({ ok: false, error: '權限清單格式不正確' });
    });

    it('Re-Audit Scenario 2: 角色名稱或說明夾帶控制字元或 HTML 標籤時，parseAccessRole 立即攔截', () => {
      const htmlName = parseAccessRole(
        {
          code: 'fin_auditor',
          name: '財會稽核<img src=x>',
          description: '正常說明',
          permissions: ['audit.read'],
        },
        true,
      );
      expect(htmlName.ok).toBe(false);
      if (!htmlName.ok) {
        expect(htmlName.error).toContain('不可包含控制字元或 HTML 標籤');
      }

      const ctrlDesc = parseAccessRole(
        {
          code: 'fin_auditor',
          name: '財會稽核專員',
          description: '正常說明\u0007隱藏控制碼',
          permissions: ['audit.read'],
        },
        true,
      );
      expect(ctrlDesc.ok).toBe(false);
      if (!ctrlDesc.ok) {
        expect(ctrlDesc.error).toContain('不可包含控制字元或 HTML 標籤');
      }
    });

    it('Re-Audit Scenario 3: 自訂角色試圖於新增或編輯改名偽冒「系統管理員 / System Admin / Administrator」時雙向攔截，但真正系統角色自身不受影響', async () => {
      expect(
        parseAccessRole(
          {
            code: 'fake_sys_admin',
            name: ' 系統管理員 ',
            description: '偽冒角色',
            permissions: ['audit.read'],
          },
          true,
        ),
      ).toEqual({
        ok: false,
        error: '自訂角色名稱不可冒用「系統管理員」保留名稱',
      });

      const accessMod = await import('@/lib/authz/access');
      const rateMod = await import('@/lib/rate-limit');
      const txMod = await import('@/lib/workflow/tx');
      vi.spyOn(accessMod, 'actorHas').mockResolvedValue(true);
      vi.spyOn(rateMod, 'hitRateLimit').mockResolvedValue({ allowed: true, hits: 1 });
      vi.spyOn(txMod, 'runInTransaction').mockImplementation(async (_label, fn) => {
        const fakeTx = {
          execute: async () => [],
          select: () => ({
            from: () => ({
              where: () => {
                const rows = [
                  {
                    id: ROLE_1_ID,
                    code: 'custom_reviewer',
                    name: '自訂審閱員',
                    description: '',
                    isSystem: false,
                    active: true,
                    version: 1,
                    role: 'admin',
                  },
                ];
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
      const spoofUpdate = await saveAccessRole(
        { id: EMP_A_ID, role: 'admin', permissions: ['org.access_roles'], authenticatedAt: new Date() },
        ROLE_1_ID,
        { name: 'System Admin', description: '改名偽冒', permissions: ['audit.read'] },
        1,
      );
      expect(spoofUpdate).toEqual({
        ok: false,
        code: 'validation',
        error: '自訂角色名稱不可冒用「系統管理員」保留名稱',
      });
    });
  });

  // =========================================================================
  // 3. ISS-078 (複查): 貨幣字串／表格物件／明細列金額萃取與空缺中階主管跨層向上升級不中斷
  // =========================================================================
  describe('ISS-078 Re-Audit: Formatted currency/table/line-item amount extraction and escalation past vacant intermediate managers', () => {
    it('Re-Audit Scenario 1: 表單金額為千分位貨幣字串（NT$ 120,000）、自訂表格物件（{ total: "150,000", rows }）或僅有 items 明細小計時，皆精準觸發核決上限向上升級', () => {
      const snapshot = makeEscalationOrgSnapshot({ intermediateManagerMode: 'active_low_limit' });

      // A: Formatted currency string in fields.totalAmount ("NT$ 120,000" > M2 50k & M1 80k -> escalates to D0 300k)
      const resCurrency = resolveFlow(
        deptManagerFlow,
        { ...baseFlowCtx, fields: { totalAmount: 'NT$ 120,000' } },
        snapshot,
      );
      expect(resCurrency.ok).toBe(true);
      if (resCurrency.ok) {
        expect(resCurrency.steps.map((s) => s.approverEmployeeId)).toEqual([
          EMP_B_ID,
          EMP_C_ID,
          EMP_D_ID,
        ]);
      }

      // B: Custom table object `{ total: "150,000", rows: [...] }` in fields.amount
      const resTableObj = resolveFlow(
        deptManagerFlow,
        {
          ...baseFlowCtx,
          fields: {
            amount: {
              total: '150,000',
              rows: [{ item: '雲端主機年約', subtotal: '150,000' }],
            },
          },
        },
        snapshot,
      );
      expect(resTableObj.ok).toBe(true);
      if (resTableObj.ok) {
        expect(resTableObj.steps.map((s) => s.approverEmployeeId)).toEqual([
          EMP_B_ID,
          EMP_C_ID,
          EMP_D_ID,
        ]);
      }

      // C: Line-item fallback when top-level total field is omitted (45,000 + 42,000 = 87,000 > 80,000)
      const resItems = resolveFlow(
        deptManagerFlow,
        {
          ...baseFlowCtx,
          fields: {
            items: [
              { description: '伺服器記憶體', subtotal: '45,000' },
              { description: '企業硬碟陣列', subtotal: 42_000 },
            ],
          },
        },
        snapshot,
      );
      expect(resItems.ok).toBe(true);
      if (resItems.ok) {
        expect(resItems.steps.map((s) => s.approverEmployeeId)).toEqual([
          EMP_B_ID,
          EMP_C_ID,
          EMP_D_ID,
        ]);
      }
    });

    it('Re-Audit Scenario 2: 中階部門主管空缺（managerId=null）或已停用（active=false）時，department_manager 與 org_chain 皆跨越空缺層持續向上升級至處長', () => {
      const orgChainFlow: FlowDef = {
        ...deptManagerFlow,
        blocks: [
          {
            id: 'blk_chain',
            type: 'approver',
            label: '逐級主管簽核',
            onUnresolved: 'block',
            source: {
              kind: 'org_chain',
              of: 'applicant',
              includeStartDepartment: true,
              rules: [],
              defaultToLevel: 'M2',
            },
          },
        ],
      };

      for (const mode of ['vacant', 'disabled'] as const) {
        const snapshot = makeEscalationOrgSnapshot({ intermediateManagerMode: mode });

        const resMgr = resolveFlow(
          deptManagerFlow,
          { ...baseFlowCtx, totalAmount: 120_000 },
          snapshot,
        );
        expect(resMgr.ok).toBe(true);
        if (resMgr.ok) {
          expect(resMgr.steps.map((s) => s.approverEmployeeId)).toEqual([EMP_B_ID, EMP_D_ID]);
        }

        const resChain = resolveFlow(
          orgChainFlow,
          { ...baseFlowCtx, fields: { totalAmount: 'NT$ 180,000' } },
          snapshot,
        );
        expect(resChain.ok).toBe(true);
        if (resChain.ok) {
          expect(resChain.steps.map((s) => s.approverEmployeeId)).toEqual([EMP_B_ID, EMP_D_ID]);
        }
      }
    });

    it('Re-Audit Scenario 3: 申請單金額欄位為空字串、非數值文字或負數時，resolveFlow 安全忽略不拋錯亦不誤觸發升級，且模擬器對純表格表單運作正常', () => {
      const snapshot = makeEscalationOrgSnapshot({ intermediateManagerMode: 'active_low_limit' });

      for (const harmless of ['', '無金額', '-500', null, undefined]) {
        const res = resolveFlow(
          deptManagerFlow,
          { ...baseFlowCtx, fields: { totalAmount: harmless } },
          snapshot,
        );
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.steps.map((s) => s.approverEmployeeId)).toEqual([EMP_B_ID]);
        }
      }

      const tableOnlySchema: FormSchema = {
        version: 1,
        sections: [
          {
            id: 'sec_items',
            title: '採購明細',
            description: '',
            fields: [
              {
                id: 'items',
                label: '品項明細',
                type: 'table',
                required: true,
                help: '',
                width: 4,
                showInHeader: false,
                minRows: 1,
                maxRows: 20,
                totalColumn: 'subtotal',
                columns: [
                  { id: 'itemName', label: '品名', type: 'text', required: true },
                  { id: 'subtotal', label: '小計金額', type: 'number', required: true },
                ],
              },
            ],
          },
        ],
      };
      expect(() => simulationInputs(tableOnlySchema, deptManagerFlow)).not.toThrow();
    });
  });

  // =========================================================================
  // 4. ISS-079 (複查): 供應商編輯／停用之 expectedVersion 型別強制防繞過、非 UUID 防呆與權限守衛
  // =========================================================================
  describe('ISS-079 Re-Audit: Supplier expectedVersion strict integer enforcement, UUID guard, and authz block', () => {
    it('Re-Audit Scenario 1: upsertSupplier 與 toggleSupplierActive 傳入 0、負數、小數或 NaN 之 expectedVersion 時拒絕繞過樂觀鎖', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');

      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(
        makeCurrentEmployee({ role: 'admin', permissions: ['master_data.manage'] }),
      );
      const updateSpy = vi.fn();
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
          const tx = {
            select: () => ({
              from: () => ({
                where: () => ({
                  for: () => ({
                    limit: async () => [{ id: SUPPLIER_1_ID, version: 2, isActive: true, name: '測試商' }],
                  }),
                }),
              }),
            }),
            update: updateSpy,
          };
          return fn(tx);
        },
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { upsertSupplier, toggleSupplierActive } = await import('@/lib/suppliers/service');

      for (const badVer of [0, -2, 1.5, Number.NaN]) {
        const resUpsert = await upsertSupplier({
          id: SUPPLIER_1_ID,
          name: '樂觀鎖驗證供應商',
          expectedVersion: badVer,
        });
        expect(resUpsert).toEqual({
          ok: false,
          conflict: true,
          error: '版本號格式不正確，請重新整理頁面後再試',
        });

        const resToggle = await toggleSupplierActive({
          supplierId: SUPPLIER_1_ID,
          isActive: false,
          expectedVersion: badVer,
        });
        expect(resToggle).toEqual({
          ok: false,
          conflict: true,
          error: '版本號格式不正確，請重新整理頁面後再試',
        });
      }
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('Re-Audit Scenario 2: upsertSupplier 與 toggleSupplierActive 傳入非 UUID 之 id 時於進入資料庫交易前立即攔截，避免 PostgreSQL 22P02 例外', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');

      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(
        makeCurrentEmployee({ role: 'admin', permissions: ['master_data.manage'] }),
      );
      const txSpy = vi.fn();
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: txSpy,
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { upsertSupplier, toggleSupplierActive } = await import('@/lib/suppliers/service');

      expect(
        await upsertSupplier({ id: 'not-a-uuid', name: '合法名稱', expectedVersion: 1 }),
      ).toEqual({ ok: false, error: '找不到此供應商' });

      expect(
        await toggleSupplierActive({ supplierId: '12345', isActive: false, expectedVersion: 1 }),
      ).toEqual({ ok: false, error: '找不到此供應商' });

      expect(txSpy).not.toHaveBeenCalled();
    });

    it('Re-Audit Scenario 3: 無主檔或預算維護權限之一般員工呼叫 upsertSupplier 或 toggleSupplierActive 時立即拒絕', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');

      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(
        makeCurrentEmployee({ role: 'staff', permissions: [] }),
      );
      const txSpy = vi.fn();
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: txSpy,
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { upsertSupplier, toggleSupplierActive } = await import('@/lib/suppliers/service');

      expect(await upsertSupplier({ name: '越權供應商' })).toEqual({
        ok: false,
        error: '沒有主檔或預算維護權限',
      });
      expect(await toggleSupplierActive({ supplierId: SUPPLIER_1_ID, isActive: false })).toEqual({
        ok: false,
        error: '沒有主檔或預算維護權限',
      });
      expect(txSpy).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 5. ISS-080 (複查): 全形統編正規化防繞過、無數字符號電話／純標點外國稅號攔截與連續句點 Email 防禦
  // =========================================================================
  describe('ISS-080 Re-Audit: Full-width Taiwan tax ID normalization, digitless phone/foreign-tax rejection, and dot-malformed Email block', () => {
    it('Re-Audit Scenario 1: 全形 8 碼數字統編自動轉為半形並強制套用台灣統編權重檢核（攔截全形假統編繞過檢查之破口）', () => {
      const validFullWidth = validateSupplierInput({
        name: '台積電供應夥伴股份有限公司',
        taxId: '０４５９５２５７',
      });
      expect(validFullWidth.ok).toBe(true);
      if (validFullWidth.ok) {
        expect(validFullWidth.values.taxId).toBe('04595257');
      }

      const invalidFullWidth = validateSupplierInput({
        name: '偽造全形統編商行',
        taxId: '１２３４５６７８',
      });
      expect(invalidFullWidth.ok).toBe(false);
      if (!invalidFullWidth.ok) {
        expect(invalidFullWidth.error).toContain('統一編號檢核碼不正確');
      }
    });

    it('Re-Audit Scenario 2: 無任何數字或少於 3 碼數字之符號電話、以及勾選外國廠商但僅填純標點之稅籍編號一律攔截', () => {
      for (const badPhone of ['---()+++', '12---']) {
        const res = validateSupplierInput({
          name: '符號電話廠商',
          phone: badPhone,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error).toContain('聯絡電話格式不正確');
        }
      }

      const punctuationForeignId = validateSupplierInput({
        name: '標點境外稅號廠商',
        isForeign: true,
        taxId: '---///',
      });
      expect(punctuationForeignId.ok).toBe(false);
      if (!punctuationForeignId.ok) {
        expect(punctuationForeignId.error).toContain('外國廠商稅籍編號');
      }
    });

    it('Re-Audit Scenario 3: 連續雙句點、句點開頭或網域連字號開頭之畸形 Email 一律被 EMAIL_RE 精準攔截', () => {
      for (const badEmail of [
        'finance..ap@vendor.example.com',
        '.leading@vendor.example.com',
        'trailing.@vendor.example.com',
        'ap@-invalid-domain.com',
      ]) {
        const res = validateSupplierInput({
          name: '異常信箱廠商',
          email: badEmail,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error).toContain('有效的 Email 格式');
        }
      }
    });
  });

  // =========================================================================
  // 6. ISS-083 (複查): 工作流底層引擎強制退回原因、1000 字上限與 AI 助理對話退回移除靜默預設字串
  // =========================================================================
  describe('ISS-083 Re-Audit: Core workflow engine return-reason enforcement, 1000-char cap, and AI chat return bypass removal', () => {
    it('Re-Audit Scenario 1: 直接呼叫工作流底層 decideCurrentStep(..., decision="return") 但未帶退回原因時，底層交易引擎立即以「請填寫退回原因」拋錯阻擋', async () => {
      const { decideCurrentStep } = await import('@/lib/workflow/tx');
      const mockTx = {
        select: () => ({
          from: () => ({
            where: () => ({
              for: async () => [
                {
                  id: 1,
                  stepOrder: 1,
                  approverEmployeeId: EMP_B_ID,
                  status: 'pending',
                },
              ],
            }),
          }),
        }),
      };

      await expect(
        decideCurrentStep(
          mockTx as unknown as Parameters<typeof decideCurrentStep>[0],
          [],
          {
            formType: 'purchase_request',
            form: {
              id: FORM_1_ID,
              applicantEmployeeId: EMP_A_ID,
              status: 'pending_approval',
              currentStepOrder: 1,
              caseNumber: 'PR-20261208-001',
            } as unknown as Parameters<typeof decideCurrentStep>[2]['form'],
            actorId: EMP_B_ID,
            decision: 'return',
            reason: '   \n\t  ',
          },
        ),
      ).rejects.toThrow('請填寫退回原因');
    });

    it('Re-Audit Scenario 2: 退回原因超過 1000 字時，底層 decideCurrentStep 與 Email 外部簽核端點雙雙拒絕超長輸入', async () => {
      const { decideCurrentStep } = await import('@/lib/workflow/tx');
      const empMod = await import('@/lib/auth/current-employee');
      const flagMod = await import('@/lib/feature-flags/assert-path');

      const mockTx = {
        select: () => ({
          from: () => ({
            where: () => ({
              for: async () => [
                {
                  id: 1,
                  stepOrder: 1,
                  approverEmployeeId: EMP_B_ID,
                  status: 'pending',
                },
              ],
            }),
          }),
        }),
      };
      const tooLong = '退'.repeat(1001);

      await expect(
        decideCurrentStep(
          mockTx as unknown as Parameters<typeof decideCurrentStep>[0],
          [],
          {
            formType: 'purchase_request',
            form: {
              id: FORM_1_ID,
              applicantEmployeeId: EMP_A_ID,
              status: 'pending_approval',
              currentStepOrder: 1,
            } as unknown as Parameters<typeof decideCurrentStep>[2]['form'],
            actorId: EMP_B_ID,
            decision: 'return',
            reason: tooLong,
          },
        ),
      ).rejects.toThrow('退回原因不可超過 1000 字元');

      const flagSvcMod = await import('@/lib/feature-flags/service');
      const tokenMod = await import('@/lib/email/approval-token');
      vi.spyOn(flagMod, 'checkFeatureFlagEnabled').mockResolvedValue({ ok: true });
      vi.spyOn(flagSvcMod, 'getSystemFeatureFlags').mockResolvedValue({
        email_inline_approval: true,
      } as Awaited<ReturnType<typeof flagSvcMod.getSystemFeatureFlags>>);
      vi.spyOn(tokenMod, 'verifyEmailApprovalToken').mockReturnValueOnce({
        ok: true,
        payload: {
          formType: 'custom',
          formId: SUB_1_ID,
          approverEmployeeId: EMP_B_ID,
          stepOrder: 1,
          version: 1,
          exp: Date.now() + 60_000,
        },
      });
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeCurrentEmployee({ id: EMP_B_ID }));

      const { submitEmailApprovalDecision } = await import('@/app/email-approval/actions');
      const emailRes = await submitEmailApprovalDecision({
        token: 'signed-valid-token',
        decision: 'return',
        reason: tooLong,
      });
      expect(emailRes.ok).toBe(false);
      if (!emailRes.ok) {
        expect(emailRes.error).toContain('1000 字');
      }
    });

    it('Re-Audit Scenario 3: AI 助理對話退回（returnSubmissionFromChatAction）移除「（未填寫退回原因）」靜默補字旁路，空白或超長原因一律攔截', async () => {
      const flagMod = await import('@/lib/feature-flags/assert-path');
      const empMod = await import('@/lib/auth/current-employee');
      const customMod = await import('@/lib/custom-forms/service');

      vi.spyOn(flagMod, 'checkAiAssistantFeatureEnabled').mockResolvedValue({ ok: true });
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(
        makeCurrentEmployee({ id: EMP_B_ID }),
      );
      const returnSpy = vi.spyOn(customMod, 'returnSubmissionStep');

      const { returnSubmissionFromChatAction } = await import('@/lib/ai-chat/actions');

      const emptyRes = await returnSubmissionFromChatAction(SUB_1_ID, '   ');
      expect(emptyRes).toEqual({ ok: false, error: '請填寫退回原因' });

      const overLimitRes = await returnSubmissionFromChatAction(SUB_1_ID, '超'.repeat(1005));
      expect(overLimitRes).toEqual({ ok: false, error: '退回原因不可超過 1000 字元' });

      expect(returnSpy).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 7. ISS-092 (複查): 預算編號與員工名冊 Excel 匯入 ClamAV 掃毒覆蓋 + 超長中文檔名 Office 轉 PDF 副檔名保留
  // =========================================================================
  describe('ISS-092 Re-Audit: Cross-module Excel import ClamAV coverage and long Chinese filename Office-to-PDF extension preservation', () => {
    it('Re-Audit Scenario 1: 預算編號 Excel 匯入（importBudgetCodesFromExcel）於解析前先過 ClamAV，檢出病毒時立即阻擋且不進入 Excel 解析器', async () => {
      const flagMod = await import('@/lib/feature-flags/assert-path');
      const empMod = await import('@/lib/auth/current-employee');
      const scanMod = await import('@/lib/attachments/scan');
      const auditMod = await import('@/lib/audit/record');
      const dbMod = await import('@/lib/db');
      const parseMod = await import('@/lib/budget-codes/parse-budget-workbook');

      vi.spyOn(flagMod, 'checkFeatureFlagEnabled').mockResolvedValue({ ok: true });
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(
        makeCurrentEmployee({ role: 'admin', permissions: ['finance.budget'] }),
      );
      vi.spyOn(dbMod, 'getDb').mockReturnValue({} as ReturnType<typeof dbMod.getDb>);
      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);
      vi.spyOn(scanMod, 'scannerConfig').mockReturnValue({
        mode: 'clamav',
        host: '127.0.0.1',
        port: 3310,
        timeoutMs: 5000,
      });
      vi.spyOn(scanMod, 'scanBytes').mockResolvedValueOnce('infected');
      const parseSpy = vi.spyOn(parseMod, 'parseBudgetWorkbook');

      const fd = new FormData();
      fd.set(
        'file',
        new File([Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR')], '2027預算匯入.xlsx', {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
      );

      const { importBudgetCodesFromExcel } = await import('@/lib/budget-codes/actions');
      const res = await importBudgetCodesFromExcel(fd);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('未通過病毒安全掃描');
      }
      expect(parseSpy).not.toHaveBeenCalled();
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'budget_code.import_scan_rejected',
          entityType: 'budget_code_import',
        }),
      );
    });

    it('Re-Audit Scenario 2: 員工名冊 Excel 預覽匯入（previewEmployeeImportAction）遇到 ClamAV 異常時採 fail-closed 阻擋解析', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const scanMod = await import('@/lib/attachments/scan');
      const auditMod = await import('@/lib/audit/record');
      const dbMod = await import('@/lib/db');
      const parseMod = await import('@/lib/admin/employees/import');

      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(
        makeCurrentEmployee({ role: 'admin', permissions: ['org.directory'] }),
      );
      vi.spyOn(dbMod, 'getDb').mockReturnValue({} as ReturnType<typeof dbMod.getDb>);
      vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);
      vi.spyOn(scanMod, 'scannerConfig').mockReturnValue({
        mode: 'clamav',
        host: '127.0.0.1',
        port: 3310,
        timeoutMs: 5000,
      });
      vi.spyOn(scanMod, 'scanBytes').mockResolvedValueOnce('scan_failed');
      const parseSpy = vi.spyOn(parseMod, 'parseEmployeeWorkbook');

      const fd = new FormData();
      fd.set(
        'file',
        new File([Buffer.from('PK\x03\x04fake-xlsx')], '新進員工名冊.xlsx', {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
      );

      const { previewEmployeeImportAction } = await import('@/lib/admin/employees/actions');
      const res = await previewEmployeeImportAction(fd);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.detail).toContain('安全掃描失敗');
      }
      expect(parseSpy).not.toHaveBeenCalled();
    });

    it('Re-Audit Scenario 3: 超過 95 字或含多句點之超長中文 Office 檔名轉 PDF 暫存時完整保留 .xlsx 副檔名，且支援舊版 .doc/.xls/.ppt 與 ODF 格式', () => {
      const veryLongName = `${'年度集團跨國子公司固定資產盤點與折舊攤提明細總表_v1.2.3_核定版_'.repeat(3)}.xlsx`;
      expect(veryLongName.length).toBeGreaterThan(95);

      const { inputFileName, outputPdfName } = buildSafeOfficeTempNames(veryLongName);
      expect(inputFileName.endsWith('.xlsx')).toBe(true);
      expect(inputFileName.length).toBeLessThanOrEqual(66);
      expect(outputPdfName.endsWith('.pdf')).toBe(true);
      expect(outputPdfName.slice(0, -4)).toBe(inputFileName.slice(0, -5));

      expect(isOfficeConvertibleMime('application/msword')).toBe(true);
      expect(isOfficeConvertibleMime('application/vnd.ms-excel')).toBe(true);
      expect(isOfficeConvertibleMime('application/vnd.ms-powerpoint')).toBe(true);
      expect(isOfficeConvertibleMime('application/vnd.oasis.opendocument.spreadsheet')).toBe(true);
      expect(isOfficeConvertibleMime('image/png')).toBe(false);
    });
  });

  // =========================================================================
  // 8. ISS-095 (複查): PDF 編輯器本機與雲端簽名去重、單點筆跡零維度保護與額度滿載降級相容
  // =========================================================================
  describe('ISS-095 Re-Audit: PDF editor cloud/local signature deduplication and single-dot bounding-box safety', () => {
    it('Re-Audit Scenario 1: 本機暫存簽名已同步存在於伺服器 employee_signatures 時，deduplicateLocalSignaturesAgainstSystem 自動去重避免雙重卡片', () => {
      const sharedPng = buildCustomPngDataUrl({ widthPx: 260, heightPx: 90 });
      const localOnlyPng = buildCustomPngDataUrl({ widthPx: 180, heightPx: 70 });

      const systemSigs: EmployeeSignatureItem[] = [
        {
          id: SIG_1_ID,
          label: '預設簽名',
          imageDataUrl: sharedPng,
          widthPx: 260,
          heightPx: 90,
          isDefault: true,
          createdAt: '2026-12-08T02:00:00.000Z',
        },
      ];
      const localPresets: SavedSignatureItem[] = [
        {
          id: 'loc-dup',
          dataUrl: sharedPng,
          widthPx: 260,
          heightPx: 90,
          createdAt: '2026-12-08T01:00:00.000Z',
        },
        {
          id: 'loc-unique',
          dataUrl: localOnlyPng,
          widthPx: 180,
          heightPx: 70,
          createdAt: '2026-12-08T01:30:00.000Z',
        },
      ];

      const deduped = deduplicateLocalSignaturesAgainstSystem(localPresets, systemSigs);
      expect(deduped).toHaveLength(1);
      expect(deduped[0]?.id).toBe('loc-unique');
    });

    it('Re-Audit Scenario 2: 手寫簽名板僅點擊單一座標點或貼近畫布負邊界時，computeStrokesBoundingBox 仍產出正整數寬高不產生 0×0 除以零錯誤', () => {
      const singleDot = computeStrokesBoundingBox(
        [{ color: '#000000', width: 3, points: [{ x: 2, y: 1 }] }],
        12,
      );
      expect(singleDot).not.toBeNull();
      expect(singleDot!.minX).toBe(0);
      expect(singleDot!.minY).toBe(0);
      expect(singleDot!.width).toBeGreaterThan(0);
      expect(singleDot!.height).toBeGreaterThan(0);
    });

    it('Re-Audit Scenario 3: 伺服器端 5 組簽名額度已滿時，未重複之本機簽名仍完整保留作為降級備援且過濾掉損毀非 PNG 項目', () => {
      const serverPngs: EmployeeSignatureItem[] = [1, 2, 3, 4, 5].map((n) => ({
        id: `00000000-0000-4000-8000-00000000000${n}`,
        label: `系統簽名 ${n}`,
        imageDataUrl: buildCustomPngDataUrl({ widthPx: 200 + n, heightPx: 80 }),
        widthPx: 200 + n,
        heightPx: 80,
        isDefault: n === 1,
        createdAt: '2026-12-08T02:00:00.000Z',
      }));
      const extraLocalPng = buildCustomPngDataUrl({ widthPx: 310, heightPx: 95 });

      const deduped = deduplicateLocalSignaturesAgainstSystem(
        [
          {
            id: 'bad-svg',
            dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=',
            widthPx: 100,
            heightPx: 50,
            createdAt: '2026-12-08T01:00:00.000Z',
          },
          {
            id: 'loc-6',
            dataUrl: extraLocalPng,
            widthPx: 310,
            heightPx: 95,
            createdAt: '2026-12-08T01:10:00.000Z',
          },
        ],
        serverPngs,
      );
      expect(deduped).toHaveLength(1);
      expect(deduped[0]?.id).toBe('loc-6');
    });
  });

  // =========================================================================
  // 9. ISS-096 (複查): 財務細分權限（finance.assets_fields / finance.cases）精準映射至財會層級且不誤擴權一般使用者
  // =========================================================================
  describe('ISS-096 Re-Audit: Granular finance sub-role tier mapping without over-broadening staff users', () => {
    it('Re-Audit Scenario 1: 僅持有資產欄位維護權限（finance.assets_fields）之自訂資產管理角色，正確對應至 finance 教學層級而非降級為一般使用者', () => {
      const assetSpecialist = makeCurrentEmployee({
        role: 'asset_specialist',
        roles: ['asset_specialist'],
        permissions: ['finance.assets_fields'],
      });
      expect(resolveGuideRoleTiers(assetSpecialist)).toEqual({
        allowedTiers: ['staff', 'finance'],
        highestTier: 'finance',
        currentRoleLabel: '財會人員',
      });
    });

    it('Re-Audit Scenario 2: 僅持有財務結案權限（finance.cases）之出納核銷角色，正確對應至 finance 教學層級且不包含 admin', () => {
      const caseCloser = makeCurrentEmployee({
        role: 'cashier_closer',
        roles: ['cashier_closer'],
        permissions: ['finance.cases'],
      });
      const resolved = resolveGuideRoleTiers(caseCloser);
      expect(resolved.highestTier).toBe('finance');
      expect(resolved.allowedTiers).toEqual(['staff', 'finance']);
      expect(resolved.allowedTiers).not.toContain('admin');
    });

    it('Re-Audit Scenario 3: 僅持有非財會、非管理後台權限（如 seals.execute / assets.company_view）之一般同仁，嚴格維持 staff 層級不誤升為財會人員', () => {
      const generalUser = makeCurrentEmployee({
        role: 'section_lead',
        roles: ['section_lead'],
        permissions: ['seals.execute', 'assets.company_view'],
      });
      expect(resolveGuideRoleTiers(generalUser)).toEqual({
        allowedTiers: ['staff'],
        highestTier: 'staff',
        currentRoleLabel: '一般使用者',
      });
    });
  });

  // =========================================================================
  // 10. ISS-097 (複查): W3C PNG (colorType, bitDepth) 規格與 PLTE 調色盤校驗、伺服器 IHDR 寬高防偽造、公司印鑑更新掃毒閉環
  // =========================================================================
  describe('ISS-097 Re-Audit: W3C PNG colorType/bitDepth & PLTE enforcement, server IHDR dimension override, and updateCompanySeal scan gate', () => {
    it('Re-Audit Scenario 1: 非法 W3C PNG 色彩深度組合（RGBA + 4-bit）或缺少 PLTE 調色盤之索引色 PNG（colorType=3），parseVerifiedPngBytes 立即拒絕', () => {
      const illegalRgbaDepth4 = buildCustomPngBuffer({ colorType: 6, bitDepth: 4 });
      expect(parseVerifiedPngBytes(illegalRgbaDepth4)).toEqual({
        ok: false,
        reason: 'invalid_ihdr',
      });

      const indexedWithoutPlte = buildCustomPngBuffer({
        colorType: 3,
        bitDepth: 8,
        includePlteBeforeIdat: false,
      });
      expect(parseVerifiedPngBytes(indexedWithoutPlte)).toEqual({
        ok: false,
        reason: 'corrupt_chunks',
      });

      const indexedWithPlte = buildCustomPngBuffer({
        colorType: 3,
        bitDepth: 8,
        includePlteBeforeIdat: true,
      });
      expect(parseVerifiedPngBytes(indexedWithPlte)).toEqual({
        ok: true,
        widthPx: 320,
        heightPx: 120,
        byteLength: indexedWithPlte.byteLength,
      });
    });

    it('Re-Audit Scenario 2: 客戶端偽造極端 widthPx/heightPx（如 9999×1）上傳 320×120 PNG 時，createEmployeeSignature 強制採用伺服器 IHDR 實測尺寸寫入資料庫', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const scanMod = await import('@/lib/attachments/scan');
      const auditMod = await import('@/lib/audit/record');
      const dbMod = await import('@/lib/db');

      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeCurrentEmployee());
      vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);
      vi.spyOn(scanMod, 'scannerConfig').mockReturnValue({
        mode: 'clamav',
        host: '127.0.0.1',
        port: 3310,
        timeoutMs: 5000,
      });
      vi.spyOn(scanMod, 'scanBytes').mockResolvedValue('clean');

      let insertedValues: Record<string, unknown> | null = null;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
          const tx = {
            execute: async () => [],
            select: () => ({
              from: () => ({
                where: () => ({
                  for: async () => [],
                }),
              }),
            }),
            update: () => ({
              set: () => ({
                where: async () => [],
              }),
            }),
            insert: () => ({
              values: (vals: Record<string, unknown>) => {
                insertedValues = vals;
                return {
                  returning: async () => [
                    {
                      id: SIG_1_ID,
                      label: vals.label,
                      imageDataUrl: vals.imageDataUrl,
                      widthPx: vals.widthPx,
                      heightPx: vals.heightPx,
                      isDefault: true,
                      createdAt: new Date('2026-12-08T03:00:00Z'),
                    },
                  ],
                };
              },
            }),
          };
          return fn(tx);
        },
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { createEmployeeSignature } = await import('@/lib/signatures/service');
      const res = await createEmployeeSignature({
        label: '防尺寸偽造簽名',
        imageDataUrl: buildCustomPngDataUrl({ widthPx: 320, heightPx: 120 }),
        widthPx: 9999,
        heightPx: 1,
      });

      expect(res.ok).toBe(true);
      expect(insertedValues).toMatchObject({
        widthPx: 320,
        heightPx: 120,
      });
    });

    it('Re-Audit Scenario 3: updateCompanySeal 支援更換印鑑圖檔時同樣強制通過 PNG 魔術檔頭與 ClamAV 掃毒閘門，阻絕先建後換旁路', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');

      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(
        makeCurrentEmployee({ role: 'admin', permissions: ['master_data.manage'] }),
      );
      const txSpy = vi.fn();
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: txSpy,
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { updateCompanySeal } = await import('@/lib/signatures/service');
      const forgedDataUrl = `data:image/png;base64,${Buffer.from('<html>not-a-png</html>').toString('base64')}`;

      const res = await updateCompanySeal({
        sealId: SEAL_ACTIVE_ID,
        name: '圖靈公司大章',
        imageDataUrl: forgedDataUrl,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('印章影像格式無效');
      }
      expect(txSpy).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 11. ISS-100 (複查): 刪除簽名檔之無預設自癒遞補、刪除唯一簽名邊界與停用帳號全端點攔截
  // =========================================================================
  describe('ISS-100 Re-Audit: Self-healing default signature promotion, last-signature deletion safety, and disabled-account block', () => {
    it('Re-Audit Scenario 1: 歷史異常導致兩筆簽名皆為 isDefault=false 時，刪除其中一筆仍自動自癒將剩餘最新有效簽名升格為唯一預設簽名', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');

      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeCurrentEmployee());
      vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      const patches: Array<{ isDefault?: boolean; active?: boolean }> = [];
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
          const tx = {
            execute: async () => [],
            select: () => ({
              from: () => ({
                where: () => ({
                  for: async () => [
                    {
                      id: SIG_1_ID,
                      employeeId: EMP_A_ID,
                      active: true,
                      isDefault: false,
                      createdAt: new Date('2026-12-08T01:00:00Z'),
                    },
                    {
                      id: SIG_2_ID,
                      employeeId: EMP_A_ID,
                      active: true,
                      isDefault: false,
                      createdAt: new Date('2026-12-08T02:00:00Z'),
                    },
                  ],
                }),
              }),
            }),
            update: () => ({
              set: (patch: { isDefault?: boolean; active?: boolean }) => ({
                where: async () => {
                  patches.push(patch);
                },
              }),
            }),
          };
          return fn(tx);
        },
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { deleteEmployeeSignature } = await import('@/lib/signatures/service');
      const res = await deleteEmployeeSignature(SIG_1_ID);
      expect(res).toEqual({ ok: true });
      expect(patches).toEqual([
        expect.objectContaining({ active: false, isDefault: false }),
        expect.objectContaining({ isDefault: true }),
      ]);
    });

    it('Re-Audit Scenario 2: 員工刪除最後唯一一筆簽名檔時，乾淨軟刪除且不發出多餘遞補 UPDATE', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');

      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(makeCurrentEmployee());
      vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      const patches: Array<{ isDefault?: boolean; active?: boolean }> = [];
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
          const tx = {
            execute: async () => [],
            select: () => ({
              from: () => ({
                where: () => ({
                  for: async () => [
                    {
                      id: SIG_1_ID,
                      employeeId: EMP_A_ID,
                      active: true,
                      isDefault: true,
                      createdAt: new Date('2026-12-08T01:00:00Z'),
                    },
                  ],
                }),
              }),
            }),
            update: () => ({
              set: (patch: { isDefault?: boolean; active?: boolean }) => ({
                where: async () => {
                  patches.push(patch);
                },
              }),
            }),
          };
          return fn(tx);
        },
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { deleteEmployeeSignature } = await import('@/lib/signatures/service');
      const res = await deleteEmployeeSignature(SIG_1_ID);
      expect(res).toEqual({ ok: true });
      expect(patches).toHaveLength(1);
      expect(patches[0]).toMatchObject({ active: false, isDefault: false });
    });

    it('Re-Audit Scenario 3: 已停用員工帳號（accessEnabled=false）呼叫建立、切換預設或刪除簽名時，全數在開啟交易前立即攔截', async () => {
      const empMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');

      const disabledEmp = Object.assign(makeCurrentEmployee(), { accessEnabled: false });
      vi.spyOn(empMod, 'getCurrentEmployee').mockResolvedValue(disabledEmp);
      const txSpy = vi.fn();
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: txSpy,
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const {
        createEmployeeSignature,
        setDefaultEmployeeSignature,
        deleteEmployeeSignature,
      } = await import('@/lib/signatures/service');

      expect(
        await createEmployeeSignature({
          label: '停用測試',
          imageDataUrl: buildCustomPngDataUrl(),
          widthPx: 320,
          heightPx: 120,
        }),
      ).toEqual({ ok: false, error: '請先登入後再操作' });

      expect(await setDefaultEmployeeSignature(SIG_1_ID)).toEqual({
        ok: false,
        error: '請先登入後再操作',
      });

      expect(await deleteEmployeeSignature(SIG_1_ID)).toEqual({
        ok: false,
        error: '請先登入後再操作',
      });

      expect(txSpy).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 12. ISS-101 (複查): 停用公司印鑑阻擋產版、使用者全刪 AI 預蓋框防覆蓋保護與草稿儲存版次樂觀鎖
  // =========================================================================
  describe('ISS-101 Re-Audit: Deactivated company seal execution block, cleared-box manual edit protection, and draft edition optimistic lock', () => {
    it('Re-Audit Scenario 1: 草稿引用已被停用之公司印鑑或騎縫章時，executeStampAndDeliverEdition 立即拒絕執行用印，防止產出空白未蓋章正式版次', async () => {
      const dbMod = await import('@/lib/db');

      let selectRound = 0;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => {
              selectRound += 1;
              if (selectRound === 1) {
                return {
                  limit: async () => [
                    {
                      id: TASK_1_ID,
                      formType: 'contract_seal_request',
                      formId: FORM_1_ID,
                      latestEditionNumber: 0,
                      applicantEmployeeId: EMP_A_ID,
                      custodianEmployeeId: EMP_B_ID,
                    },
                  ],
                };
              }
              if (selectRound === 2) {
                return {
                  orderBy: async () => [
                    {
                      id: ATT_1_ID,
                      originalFilename: '採購主約.pdf',
                      mimeType: 'application/pdf',
                      storageKey: 'att/contract.pdf',
                      derivativePdfKey: null,
                      derivativeStatus: null,
                    },
                  ],
                };
              }
              return Promise.resolve([
                {
                  id: SEAL_ACTIVE_ID,
                  name: '公司大章',
                  sealType: 'company_seal',
                  active: true,
                  imageDataUrl: buildCustomPngDataUrl({ widthPx: 200, heightPx: 200 }),
                },
              ]);
            },
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { executeStampAndDeliverEdition } = await import('@/lib/seal-fulfillment/service');
      const res = await executeStampAndDeliverEdition(
        { id: EMP_B_ID, role: 'admin', permissions: ['seals.execute'] },
        {
          taskId: TASK_1_ID,
          recipientEmployeeIds: [EMP_A_ID],
          attachments: [
            {
              attachmentId: ATT_1_ID,
              enablePerforation: false,
              perforationSealId: null,
              placements: [
                {
                  id: 'box-disabled-seal',
                  sealId: SEAL_DISABLED_ID,
                  sealName: '已停用舊合約章',
                  sealType: 'contract_seal',
                  pageIndex: 0,
                  xRatio: 0.7,
                  yRatio: 0.75,
                  widthMm: 30,
                  heightMm: 30,
                },
              ],
            },
          ],
        },
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('所選用的公司印鑑已停用或不存在');
      }
    });

    it('Re-Audit Scenario 2: 使用者刻意清空 AI 原本建議的印章框（placements=[] vs aiSuggestedPlacements=[box]）時，未確認前呼叫 rerunAiPreplacementForTask 仍回傳 requiresConfirm=true', async () => {
      const dbMod = await import('@/lib/db');
      const aiMod = await import('@/lib/seal-fulfillment/ai-preplace');
      const precomputeSpy = vi.spyOn(aiMod, 'precomputeAiSealPlacementsForTask');

      let step = 0;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => {
              step += 1;
              if (step === 1) {
                return {
                  limit: async () => [
                    { id: TASK_1_ID, formType: 'contract_seal_request', formId: FORM_1_ID },
                  ],
                };
              }
              if (step === 2) {
                return Promise.resolve([{ id: ATT_1_ID }]);
              }
              return Promise.resolve([
                {
                  attachmentId: ATT_1_ID,
                  updatedByEmployeeId: null,
                  placements: [],
                  aiSuggestedPlacements: [
                    {
                      id: 'ai-box-1',
                      sealId: SEAL_ACTIVE_ID,
                      sealName: '公司大章',
                      sealType: 'company_seal',
                      pageIndex: 0,
                      xRatio: 0.65,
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
        { id: EMP_B_ID, role: 'admin', permissions: ['seals.execute'] },
        TASK_1_ID,
      );
      expect(res).toMatchObject({ ok: false, requiresConfirm: true });
      expect(precomputeSpy).not.toHaveBeenCalled();
    });

    it('Re-Audit Scenario 3: 其他用印管理人已產出 v2 版次時，舊分頁以 expectedLatestEditionNumber=1 儲存草稿立即回傳 conflict=true 阻擋覆寫', async () => {
      const dbMod = await import('@/lib/db');
      const insertSpy = vi.fn();

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: TASK_1_ID,
                  formType: 'contract_seal_request',
                  formId: FORM_1_ID,
                  latestEditionNumber: 2,
                },
              ],
            }),
          }),
        }),
        insert: insertSpy,
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { saveWorkbenchDraftPlacements } = await import('@/lib/seal-fulfillment/service');
      const res = await saveWorkbenchDraftPlacements(
        { id: EMP_B_ID, role: 'admin', permissions: ['seals.execute'] },
        {
          taskId: TASK_1_ID,
          expectedLatestEditionNumber: 1,
          attachments: [
            {
              attachmentId: ATT_1_ID,
              placements: [],
              enablePerforation: false,
              perforationSealId: null,
            },
          ],
        },
      );
      expect(res).toMatchObject({ ok: false, conflict: true });
      expect(insertSpy).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 13. ISS-102 (複查): 一般表單草稿 expectedUpdatedAtMs 樂觀並發、AI 草稿原子放棄防覆蓋已送出單據與改名稽核轉譯
  // =========================================================================
  describe('ISS-102 Re-Audit: Form draft expectedUpdatedAtMs optimistic concurrency, atomic AI draft abandon, and rename audit trail', () => {
    it('Re-Audit Scenario 1: saveFormDraftForOwner 傳入過期 expectedUpdatedAtMs 時攔截跨分頁覆蓋並回傳最新 serverDraft，傳入非法時戳亦立即拒絕', async () => {
      const dbMod = await import('@/lib/db');
      const serverUpdatedAt = new Date('2026-12-08T03:10:00.000Z');
      const updateSpy = vi.fn();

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
                  formKey: 'general_expense',
                  formLabel: '一般費用報支單',
                  title: '最新分頁已修改標題',
                  data: { purpose: '最新分頁內容' },
                  createdAt: new Date('2026-12-08T02:00:00.000Z'),
                  updatedAt: serverUpdatedAt,
                },
              ],
            }),
          }),
        }),
        update: updateSpy,
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { saveFormDraftForOwner } = await import('@/lib/form-drafts/service');

      const badTs = await saveFormDraftForOwner({
        ownerEmployeeId: EMP_A_ID,
        draftId: DRAFT_1_ID,
        formKey: 'general_expense',
        formLabel: '一般費用報支單',
        data: { purpose: '測試' },
        expectedUpdatedAtMs: -100,
      });
      expect(badTs).toEqual({
        ok: false,
        error: '草稿版本戳記格式無效，請重新載入頁面後再試',
      });

      const staleRes = await saveFormDraftForOwner({
        ownerEmployeeId: EMP_A_ID,
        draftId: DRAFT_1_ID,
        formKey: 'general_expense',
        formLabel: '一般費用報支單',
        data: { purpose: '舊分頁過期內容' },
        expectedUpdatedAtMs: serverUpdatedAt.getTime() - 5000,
      });
      expect(staleRes).toMatchObject({
        ok: false,
        conflict: true,
        serverDraft: expect.objectContaining({ title: '最新分頁已修改標題' }),
      });
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('Re-Audit Scenario 2: AI 草稿於並發送出已轉為 submitted 時，abandonDraft 原子 WHERE status="draft" 更新 0 筆並回傳 null，絕不覆蓋已送出單據亦不誤寫放棄稽核', async () => {
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');

      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [],
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { abandonDraft } = await import('@/lib/ai-chat/drafts');
      const res = await abandonDraft(DRAFT_1_ID, EMP_A_ID);
      expect(res).toBeNull();
      expect(auditSpy).not.toHaveBeenCalled();
    });

    it('Re-Audit Scenario 3: renameApplicationDraft 成功改名時寫入 ai_draft.renamed 稽核軌跡，且系統操作日誌 actionLabel 完整轉譯新增之草稿與掃毒稽核動作', async () => {
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');

      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  id: DRAFT_1_ID,
                  conversationId: FORM_1_ID,
                  ownerEmployeeId: EMP_A_ID,
                  formDefinitionKey: 'general_expense',
                  formVersionId: SUB_1_ID,
                  title: '原草稿名稱',
                  data: {},
                  version: 2,
                  status: 'draft',
                  submissionId: null,
                  createIdempotencyKey: null,
                  resubmitOfSubmissionId: null,
                  resubmitBaseVersion: null,
                  updatedAt: new Date('2026-12-08T03:00:00Z'),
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
                  conversationId: FORM_1_ID,
                  ownerEmployeeId: EMP_A_ID,
                  formDefinitionKey: 'general_expense',
                  formVersionId: SUB_1_ID,
                  title: 'Q4 差旅核銷草稿',
                  data: {},
                  version: 3,
                  status: 'draft',
                  submissionId: null,
                  createIdempotencyKey: null,
                  resubmitOfSubmissionId: null,
                  resubmitBaseVersion: null,
                  updatedAt: new Date('2026-12-08T03:05:00Z'),
                },
              ],
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { renameApplicationDraft } = await import('@/lib/ai-chat/drafts');
      const renamed = await renameApplicationDraft({
        draftId: DRAFT_1_ID,
        ownerEmployeeId: EMP_A_ID,
        title: 'Q4 差旅核銷草稿',
        expectedVersion: 2,
      });
      expect(renamed).toMatchObject({ title: 'Q4 差旅核銷草稿', version: 3 });
      expect(auditSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'ai_draft.renamed',
          entityType: 'ai_application_draft',
          entityId: DRAFT_1_ID,
        }),
      );

      expect(actionLabel('ai_draft.renamed')).toBe('AI 重新命名申請單草稿');
      expect(actionLabel('ai_draft.duplicated')).toBe('AI 複製既有單據為草稿');
      expect(actionLabel('attachment_seal_placement.saved')).toBe('儲存附件用印位置設定');
      expect(actionLabel('budget_code.import_scan_rejected')).toBe('攔截異常預算匯入檔案');
      expect(actionLabel('employee.import_scan_rejected')).toBe('攔截異常員工匯入檔案');
    });
  });
});
