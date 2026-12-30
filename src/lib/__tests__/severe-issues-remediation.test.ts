import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionEmployee } from '@/lib/auth/sessions';
import type { FeatureFlagMap } from '@/lib/feature-flags/definitions';
import {
  createEmailApprovalToken,
  getCandidateSigningSecrets,
  verifyEmailApprovalToken,
} from '@/lib/email/approval-token';
import {
  buildEmailApprovalReturnLoginHref,
  evaluateEmailApprovalViewAccess,
} from '@/lib/email/approval-view-access';
import { isPublicPath } from '@/lib/auth/public-paths';
import { ASSET_TRANSFER_FORM } from '@/lib/custom-forms/migrated/asset-transfer';
import { parseDefinition } from '@/lib/custom-forms/definition';
import { resolveFlow } from '@/lib/approval/flow/resolve';
import type { OrgSnapshot } from '@/lib/approval/flow/types';

function makeFlags(overrides: Partial<FeatureFlagMap> = {}): FeatureFlagMap {
  return {
    project_assistant: true,
    ai_chat: true,
    global_floating_assistant: true,
    email_inline_approval: true,
    procurement_module: true,
    expense_claim_module: true,
    seal_request_module: true,
    budget_management_platform: true,
    asset_management_module: true,
    company_info_hub: true,
    tools_workspace: true,
    ...overrides,
  };
}

function makeEmployee(overrides: Partial<SessionEmployee> = {}): SessionEmployee {
  return {
    id: '11111111-1111-4111-8111-111111111111',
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
    sessionId: 'sess-test-1',
    authenticatedAt: new Date('2026-12-07T00:00:00Z'),
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Round 2 Severe Issues Remediation — 11 Issues × 3 Scenarios (33 Scenarios)', () => {
  // =========================================================================
  // 1. ISS-077: HMAC 郵件簽核 Token 移除寫死預設金鑰，嚴格要求正式環境密鑰
  // =========================================================================
  describe('ISS-077: Email approval HMAC token secret hardening', () => {
    const LEGACY_PUBLIC_FALLBACK_SECRET = 'accsys-dev-email-approval-secret-key-2026';
    const PROD_SECRET = 'prod-secure-hmac-signing-secret-2026-ultra-strong';
    const SAMPLE_PAYLOAD = {
      formType: 'custom' as const,
      formId: '22222222-2222-4222-8222-222222222222',
      stepOrder: 1,
      version: 1,
      approverEmployeeId: '33333333-3333-4333-8333-333333333333',
    };

    it('Scenario 1: 正式環境未設定 EMAIL_APPROVAL_SECRET / SESSION_SECRET 時，拒絕簽發且不退回任何寫死預設金鑰', () => {
      const unconfiguredProdEnv = {
        NODE_ENV: 'production',
        EMAIL_APPROVAL_SECRET: '',
        SESSION_SECRET: 'short',
      };
      expect(getCandidateSigningSecrets(unconfiguredProdEnv)).toEqual([]);
      expect(() =>
        createEmailApprovalToken({
          ...SAMPLE_PAYLOAD,
          env: unconfiguredProdEnv,
        })
      ).toThrow(/EMAIL_APPROVAL_SECRET/);

      const forgedEncoded = Buffer.from(
        JSON.stringify({ ...SAMPLE_PAYLOAD, exp: Date.now() + 60_000 }),
        'utf8'
      ).toString('base64url');
      const forgedSig = createHmac('sha256', LEGACY_PUBLIC_FALLBACK_SECRET)
        .update(forgedEncoded)
        .digest('base64url');
      const verifyRes = verifyEmailApprovalToken(
        `${forgedEncoded}.${forgedSig}`,
        Date.now(),
        unconfiguredProdEnv
      );
      expect(verifyRes).toEqual({ ok: false, reason: 'invalid_signature' });
    });

    it('Scenario 2: 以舊版寫死預設金鑰離線偽造之 Token 或遭竄改 approverEmployeeId 之 Token 一律驗章失敗', () => {
      const prodEnv = {
        NODE_ENV: 'production',
        EMAIL_APPROVAL_SECRET: PROD_SECRET,
      };
      const forgedEncoded = Buffer.from(
        JSON.stringify({ ...SAMPLE_PAYLOAD, exp: Date.now() + 300_000 }),
        'utf8'
      ).toString('base64url');
      const legacyForgedSig = createHmac('sha256', LEGACY_PUBLIC_FALLBACK_SECRET)
        .update(forgedEncoded)
        .digest('base64url');

      expect(
        verifyEmailApprovalToken(`${forgedEncoded}.${legacyForgedSig}`, Date.now(), prodEnv)
      ).toEqual({ ok: false, reason: 'invalid_signature' });

      const validToken = createEmailApprovalToken({ ...SAMPLE_PAYLOAD, env: prodEnv });
      const [, validSig] = validToken.split('.');
      const tamperedEncoded = Buffer.from(
        JSON.stringify({
          ...SAMPLE_PAYLOAD,
          approverEmployeeId: '99999999-9999-4999-8999-999999999999',
          exp: Date.now() + 300_000,
        }),
        'utf8'
      ).toString('base64url');

      expect(
        verifyEmailApprovalToken(`${tamperedEncoded}.${validSig}`, Date.now(), prodEnv)
      ).toEqual({ ok: false, reason: 'invalid_signature' });
    });

    it('Scenario 3: 正式環境合法金鑰簽發之 Token 正常通過驗章，且超過有效期限立即以 expired 攔截', () => {
      const prodEnv = {
        NODE_ENV: 'production',
        EMAIL_APPROVAL_SECRET: PROD_SECRET,
      };
      const now = 1_765_000_000_000;
      const token = createEmailApprovalToken({
        ...SAMPLE_PAYLOAD,
        now,
        ttlMs: 60_000,
        env: prodEnv,
      });

      const valid = verifyEmailApprovalToken(token, now + 30_000, prodEnv);
      expect(valid.ok).toBe(true);
      if (valid.ok) {
        expect(valid.payload.formId).toBe(SAMPLE_PAYLOAD.formId);
        expect(valid.payload.approverEmployeeId).toBe(SAMPLE_PAYLOAD.approverEmployeeId);
      }

      const expired = verifyEmailApprovalToken(token, now + 60_001, prodEnv);
      expect(expired).toEqual({ ok: false, reason: 'expired' });
    });
  });

  // =========================================================================
  // 2. ISS-085: /email-approval 未登入或非指定簽核人禁止載入與顯示單據機敏摘要
  // =========================================================================
  describe('ISS-085: /email-approval zero-leak identity gate prior to summary query', () => {
    const designatedApprover = {
      id: '33333333-3333-4333-8333-333333333333',
      employeeCode: '0012',
      name: '林部門主管',
      googleEmail: 'manager@turing-drive.com',
      accessEnabled: true,
    };

    it('Scenario 1: 未登入訪客點擊郵件簽核連結時，於查詢單據摘要前攔截並導向登入頁，零單據明細外洩', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const summaryMod = await import('@/lib/email/submission-detail-html');

      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(makeFlags());
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(null);
      const summarySpy = vi
        .spyOn(summaryMod, 'loadEmailApprovalDocumentSummary')
        .mockResolvedValue({
          formType: 'custom',
          formId: '22222222-2222-4222-8222-222222222222',
          formLabel: '採購單',
          formNumber: '20261207PO9999',
          caseNumber: '20261207PO9999',
          status: 'pending_approval',
          version: 1,
          currentStepOrder: 1,
          currentStepLabel: '部門主管',
          applicantEmployeeId: '11111111-1111-4111-8111-111111111111',
          applicantName: '機密申請人',
          departmentName: '機密研發部',
          totalAmountText: 'NT$ 9,999,999',
          submittedAt: new Date('2026-12-07T00:00:00Z'),
          fields: [],
        } as unknown as Awaited<ReturnType<typeof summaryMod.loadEmailApprovalDocumentSummary>>);

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [designatedApprover],
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const token = createEmailApprovalToken({
        formType: 'custom',
        formId: '22222222-2222-4222-8222-222222222222',
        stepOrder: 1,
        version: 1,
        approverEmployeeId: designatedApprover.id,
      });

      const { default: EmailApprovalPage } = await import('@/app/email-approval/page');
      const jsx = await EmailApprovalPage({
        searchParams: Promise.resolve({ token, intent: 'approve' }),
      });

      expect(summarySpy).not.toHaveBeenCalled();
      const serialized = JSON.stringify(jsx);
      expect(serialized).toContain('請先登入以檢視並處理簽核單據');
      expect(serialized).not.toContain('9,999,999');
      expect(serialized).not.toContain('機密申請人');
    });

    it('Scenario 2: 已登入其他員工開啟轉寄之簽核連結時，判定 identity_mismatch 並阻擋載入單據摘要', async () => {
      const loginHref = buildEmailApprovalReturnLoginHref({
        token: 'tok-xyz',
        intent: 'return',
        reason: '請補報價單',
      });
      const otherEmployee = makeEmployee({
        id: '88888888-8888-4888-8888-888888888888',
        employeeCode: '0088',
        name: '非簽核人員工',
      });

      const decision = evaluateEmailApprovalViewAccess({
        sessionEmployee: otherEmployee,
        approver: designatedApprover,
        loginHref,
      });

      expect(decision).toEqual({
        allowed: false,
        reason: 'identity_mismatch',
        approverName: '林部門主管',
        sessionEmployeeName: '非簽核人員工',
        sessionEmployeeCode: '0088',
        loginHref,
      });
      expect(decodeURIComponent(loginHref)).toContain('/email-approval?token=tok-xyz&intent=return');
    });

    it('Scenario 3: 指定簽核人本人登入且帳號啟用時通過檢視授權；若簽核人帳號已停用則阻擋存取', () => {
      const loginHref = buildEmailApprovalReturnLoginHref({ token: 'tok-ok' });
      const matchedEmployee = makeEmployee({
        id: designatedApprover.id,
        employeeCode: designatedApprover.employeeCode,
        name: designatedApprover.name,
      });

      expect(
        evaluateEmailApprovalViewAccess({
          sessionEmployee: matchedEmployee,
          approver: designatedApprover,
          loginHref,
        })
      ).toEqual({ allowed: true });

      expect(
        evaluateEmailApprovalViewAccess({
          sessionEmployee: matchedEmployee,
          approver: { ...designatedApprover, accessEnabled: false },
          loginHref,
        })
      ).toEqual({ allowed: false, reason: 'approver_invalid' });
    });
  });

  // =========================================================================
  // 3. ISS-103: /api/teaching-ai 移出公開路徑並補齊登入、功能開關、限流與雲端組態遮罩
  // =========================================================================
  describe('ISS-103: /api/teaching-ai authentication, feature flag, and config leak prevention', () => {
    it('Scenario 1: /api/teaching-ai 不再列於免登入公開路徑，未登入呼叫 GET / POST 一律回傳 401', async () => {
      expect(isPublicPath('/api/teaching-ai')).toBe(false);
      expect(isPublicPath('/api/teaching-ai/anything')).toBe(false);

      const authMod = await import('@/lib/auth/current-employee');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(null);

      const routeMod = await import('@/app/api/teaching-ai/route');
      const getRes = await routeMod.GET();
      expect(getRes.status).toBe(401);
      expect(getRes.headers.get('access-control-allow-origin')).toBeNull();
      expect(await getRes.json()).toEqual({ ok: false, error: 'unauthorized' });

      const postRes = await routeMod.POST(
        new Request('http://localhost/api/teaching-ai', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: '你好' }),
        })
      );
      expect(postRes.status).toBe(401);
    });

    it('Scenario 2: 已登入員工但系統關閉 ai_chat 功能開關時，GET / POST 一律回傳 403 feature_disabled', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ ai_chat: false })
      );

      const routeMod = await import('@/app/api/teaching-ai/route');
      const res = await routeMod.POST(
        new Request('http://localhost/api/teaching-ai', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: '測試問題' }),
        })
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ ok: false, error: 'feature_disabled' });
    });

    it('Scenario 3: 已登入且 ai_chat 開啟時：回應絕不外洩 GCP projectId / location，且超額請求回傳 429', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');
      const configMod = await import('@/lib/ai-chat/config');
      const rlMod = await import('@/lib/rate-limit');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ ai_chat: true })
      );
      vi.spyOn(configMod, 'requireAiChatConfig').mockReturnValue({
        projectId: 'secret-gcp-project-999',
        location: 'asia-east1',
        model: 'gemini-2.5-flash',
        credentialsPath: null,
      } as unknown as ReturnType<typeof configMod.requireAiChatConfig>);
      const rlSpy = vi
        .spyOn(rlMod, 'hitRateLimit')
        .mockResolvedValueOnce({ allowed: true, hits: 1 })
        .mockResolvedValueOnce({ allowed: false, hits: 31 });

      const routeMod = await import('@/app/api/teaching-ai/route');
      const okRes = await routeMod.GET();
      expect(okRes.status).toBe(200);
      const body = (await okRes.json()) as Record<string, unknown>;
      expect(body).toEqual({
        ok: true,
        model: 'gemini-2.5-flash',
        ttsModel: 'gemini-2.5-flash-preview-tts',
      });
      expect(JSON.stringify(body)).not.toContain('secret-gcp-project-999');
      expect('projectId' in body).toBe(false);
      expect('location' in body).toBe(false);

      const limitedRes = await routeMod.GET();
      expect(limitedRes.status).toBe(429);
      expect(await limitedRes.json()).toEqual({ ok: false, error: 'rate_limited' });
      expect(rlSpy).toHaveBeenCalledTimes(2);
    });
  });

  // =========================================================================
  // 4. ISS-104: 全模組 Server Actions 強制檢查對應 Feature Flag（防繞過 UI 直接寫入）
  // =========================================================================
  describe('ISS-104: Server Actions enforce module feature flags end-to-end', () => {
    it('Scenario 1: 採購與費用報支模組關閉時，submitCustomForm 與舊版 createPurchaseRequest / expense-claim 皆拒絕寫入', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({
          procurement_module: false,
          expense_claim_module: false,
        })
      );

      const { submitCustomForm } = await import('@/lib/custom-forms/actions');
      const { createPurchaseRequest } = await import('@/lib/purchase-requests/actions');

      const prCustomRes = await submitCustomForm('purchase-request', new FormData());
      expect(prCustomRes.ok).toBe(false);
      if (!prCustomRes.ok) {
        expect(prCustomRes.code).toBe('forbidden');
      }

      const expCustomRes = await submitCustomForm('expense-claim', new FormData());
      expect(expCustomRes.ok).toBe(false);
      if (!expCustomRes.ok) {
        expect(expCustomRes.code).toBe('forbidden');
      }

      const legacyPrRes = await createPurchaseRequest({
        idempotencyKey: 'idem-iss104-legacy-pr',
        items: [],
      } as unknown as Parameters<typeof createPurchaseRequest>[0]);
      expect(legacyPrRes.ok).toBe(false);
    });

    it('Scenario 2: 用印、資產與預算模組關閉時，executeStampAndDeliverAction、upsertAsset 與 deleteSupplierAction 全數攔截', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({
          seal_request_module: false,
          asset_management_module: false,
          budget_management_platform: false,
        })
      );

      const { executeStampAndDeliverAction } = await import('@/lib/seal-fulfillment/actions');
      const { upsertAsset } = await import('@/lib/assets/actions');
      const { deleteSupplierAction } = await import('@/app/budget-codes/supplier-actions');

      const sealRes = await executeStampAndDeliverAction({
        taskId: '22222222-2222-4222-8222-222222222222',
        attachments: [],
      } as unknown as Parameters<typeof executeStampAndDeliverAction>[0]);
      expect(sealRes.ok).toBe(false);

      const assetRes = await upsertAsset({
        tag: 'TD-TEST-001',
        name: '測試筆電',
      } as unknown as Parameters<typeof upsertAsset>[0]);
      expect(assetRes.ok).toBe(false);

      const supRes = await deleteSupplierAction('44444444-4444-4444-8444-444444444444');
      expect(supRes.ok).toBe(false);
    });

    it('Scenario 3: 模組關閉時連表單草稿暫存（saveFormDraftAction）與簽核推進（approveCustomFormStep）亦同步阻擋', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const dbMod = await import('@/lib/db');
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ procurement_module: false })
      );
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            innerJoin: () => ({
              leftJoin: () => ({
                where: () => ({
                  limit: async () => [{ formKey: 'purchase-order', categoryKey: 'procurement' }],
                }),
              }),
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { saveFormDraftAction } = await import('@/lib/form-drafts/actions');
      const { approveCustomFormStep } = await import('@/lib/custom-forms/actions');

      const draftRes = await saveFormDraftAction({
        formKey: 'purchase-order',
        formLabel: '採購單',
        data: {},
      });
      expect(draftRes.ok).toBe(false);

      const approveRes = await approveCustomFormStep(
        '22222222-2222-4222-8222-222222222222',
        1
      );
      expect(approveRes.ok).toBe(false);
    });
  });

  // =========================================================================
  // 5. ISS-093 (merged R1 ISS-051): AI 對話與懸浮小幫手雙關閉時全數攔截 Server Actions & API
  // =========================================================================
  describe('ISS-093: AI chat Server Actions and /api/ai-chat/* sub-routes feature flag enforcement', () => {
    it('Scenario 1: ai_chat 與 global_floating_assistant 皆關閉時，AI 對話與草稿 Server Actions 立即拒絕執行', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ ai_chat: false, global_floating_assistant: false })
      );

      const aiActions = await import('@/lib/ai-chat/actions');
      const createRes = await aiActions.createConversationAction();
      expect(createRes.ok).toBe(false);
      if (!createRes.ok) expect(createRes.error).toMatch(/關閉|未納入授權/);

      const listRes = await aiActions.listConversationsAction();
      expect(listRes.ok).toBe(false);
      if (!listRes.ok) expect(listRes.error).toMatch(/關閉|未納入授權/);

      const draftRes = await aiActions.listDraftLibraryAction();
      expect(draftRes.ok).toBe(false);
      if (!draftRes.ok) expect(draftRes.error).toMatch(/關閉|未納入授權/);
    });

    it('Scenario 2: ai_chat 與 global_floating_assistant 皆關閉時，/api/ai-chat/transcribe 與 /api/ai-chat/staged-upload 回傳 403', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ ai_chat: false, global_floating_assistant: false })
      );

      const transcribeRoute = await import('@/app/api/ai-chat/transcribe/route');
      const stagedRoute = await import('@/app/api/ai-chat/staged-upload/route');

      const r1 = await transcribeRoute.POST(
        new NextRequest('http://localhost/api/ai-chat/transcribe', { method: 'POST' })
      );
      expect(r1.status).toBe(403);

      const r2 = await stagedRoute.POST(
        new NextRequest('http://localhost/api/ai-chat/staged-upload', { method: 'POST' })
      );
      expect(r2.status).toBe(403);
    });

    it('Scenario 3: 僅開啟 global_floating_assistant（ai_chat 關閉）時，checkAiAssistantFeatureEnabled 放行懸浮小幫手共用 Action', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      const featureMod = await import('@/lib/feature-flags/service');
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ ai_chat: false, global_floating_assistant: true })
      );

      const { checkAiAssistantFeatureEnabled } = await import(
        '@/lib/feature-flags/assert-path'
      );
      const gate = await checkAiAssistantFeatureEnabled();
      expect(gate).toEqual({ ok: true });
    });
  });

  // =========================================================================
  // 6. ISS-094: PATCH /api/projects/coauthor 補齊 project_assistant 功能開關檢查
  // =========================================================================
  describe('ISS-094: PATCH /api/projects/coauthor project_assistant feature flag guard', () => {
    it('Scenario 1: 已登入員工在 project_assistant 關閉時呼叫 PATCH /api/projects/coauthor，回傳 403 feature_disabled', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ project_assistant: false })
      );

      const { PATCH } = await import('@/app/api/projects/coauthor/route');
      const res = await PATCH(
        new NextRequest('http://localhost/api/projects/coauthor', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'resolve_section_heading', driveFileId: 'doc-1' }),
        })
      );
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('feature_disabled');
    });

    it('Scenario 2: 未登入訪客呼叫 PATCH /api/projects/coauthor，無論開關狀態皆回傳 401 unauthorized', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(null);
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ project_assistant: true })
      );

      const { PATCH } = await import('@/app/api/projects/coauthor/route');
      const res = await PATCH(
        new NextRequest('http://localhost/api/projects/coauthor', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'resolve_section_heading' }),
        })
      );
      expect(res.status).toBe(401);
    });

    it('Scenario 3: 已登入員工且 project_assistant 開啟時，PATCH 正常通過授權守衛進入參數驗證（缺 driveFileId 回傳 400）', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ project_assistant: true })
      );

      const { PATCH } = await import('@/app/api/projects/coauthor/route');
      const res = await PATCH(
        new NextRequest('http://localhost/api/projects/coauthor', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'resolve_section_heading' }),
        })
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('missing_file_id');
    });
  });

  // =========================================================================
  // 7. ISS-098: GET /api/attachments/[id]/stamped 補齊 seal_request_module 功能開關檢查
  // =========================================================================
  describe('ISS-098: GET /api/attachments/[id]/stamped seal_request_module feature flag guard', () => {
    it('Scenario 1: seal_request_module 關閉時，請求已用印 PDF 下載立即回傳 403 且不觸發 PDF 合成', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const stampMod = await import('@/lib/signatures/attachment-placements');
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ seal_request_module: false })
      );
      const buildSpy = vi.spyOn(stampMod, 'buildStampedAttachmentPdf');

      const { GET } = await import('@/app/api/attachments/[id]/stamped/route');
      const res = await GET(new Request('http://localhost/api/attachments/att-1/stamped'), {
        params: Promise.resolve({ id: 'att-1' }),
      });

      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('feature_disabled');
      expect(buildSpy).not.toHaveBeenCalled();
    });

    it('Scenario 2: seal_request_module 開啟但附件無權限或不存在時，轉交 buildStampedAttachmentPdf 回傳對應錯誤碼（如 404）', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const stampMod = await import('@/lib/signatures/attachment-placements');
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ seal_request_module: true })
      );
      vi.spyOn(stampMod, 'buildStampedAttachmentPdf').mockResolvedValue({
        ok: false,
        status: 404,
        error: '找不到此附件',
      });

      const { GET } = await import('@/app/api/attachments/[id]/stamped/route');
      const res = await GET(new Request('http://localhost/api/attachments/att-404/stamped'), {
        params: Promise.resolve({ id: 'att-404' }),
      });
      expect(res.status).toBe(404);
    });

    it('Scenario 3: seal_request_module 開啟且附件合法完成用印時，回傳 200 application/pdf 二進位串流', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const stampMod = await import('@/lib/signatures/attachment-placements');
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ seal_request_module: true })
      );
      const fakePdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // %PDF
      vi.spyOn(stampMod, 'buildStampedAttachmentPdf').mockResolvedValue({
        ok: true,
        bytes: fakePdf,
        fileName: '合約用印完成.pdf',
      });

      const { GET } = await import('@/app/api/attachments/[id]/stamped/route');
      const res = await GET(new Request('http://localhost/api/attachments/att-ok/stamped'), {
        params: Promise.resolve({ id: 'att-ok' }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/pdf');
      expect(res.headers.get('content-disposition')).toContain(
        encodeURIComponent('合約用印完成.pdf')
      );
    });
  });

  // =========================================================================
  // 8. ISS-089 (merged R1 ISS-045): 未獲財會派發 budget_dispatch 任務者禁止建立草稿或送出預算申請單
  // =========================================================================
  describe('ISS-089: Budget request strict dispatch-only filing & draft protection', () => {
    it('Scenario 1: 未收到 budget_dispatch 派發通知之員工，呼叫 saveFormDraftForOwner 暫存 budget-request 草稿遭到拒絕', async () => {
      const dbMod = await import('@/lib/db');
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [], // no budget_dispatch notice
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { saveFormDraftForOwner } = await import('@/lib/form-drafts/service');
      const res = await saveFormDraftForOwner({
        ownerEmployeeId: '11111111-1111-4111-8111-111111111111',
        formKey: 'budget-request',
        formLabel: '預算申請單',
        data: { fiscalYear: '116', budgetScope: 'department' },
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('尚未收到財會派發之年度預算編列任務');
      }
    });

    it('Scenario 2: 未收到 budget_dispatch 之員工即使持有歷史殘留草稿，複製草稿（duplicateFormDraftForOwner）與 AI 建立草稿（resolvePublishedForm）均回傳 null', async () => {
      const dbMod = await import('@/lib/db');
      let selectCall = 0;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => {
                selectCall += 1;
                if (selectCall === 1) {
                  // getFormDraftForOwner returns leftover draft
                  return [
                    {
                      id: '55555555-5555-4555-8555-555555555555',
                      ownerEmployeeId: '11111111-1111-4111-8111-111111111111',
                      applicantEmployeeId: '11111111-1111-4111-8111-111111111111',
                      formType: 'custom',
                      formKey: 'budget-request',
                      formLabel: '預算申請單',
                      title: '舊草稿',
                      data: {},
                      createdAt: new Date(),
                      updatedAt: new Date(),
                    },
                  ];
                }
                if (selectCall === 3) {
                  // employees lookup inside resolvePublishedForm
                  return [
                    {
                      id: '11111111-1111-4111-8111-111111111111',
                      departmentId: 'dddd1111-1111-4111-8111-111111111111',
                    },
                  ];
                }
                // notifications lookup -> no budget_dispatch
                return [];
              },
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { duplicateFormDraftForOwner } = await import('@/lib/form-drafts/service');
      const dup = await duplicateFormDraftForOwner(
        '55555555-5555-4555-8555-555555555555',
        '11111111-1111-4111-8111-111111111111'
      );
      expect(dup).toBeNull();

      const { resolvePublishedForm } = await import('@/lib/ai-chat/drafts');
      const aiResolved = await resolvePublishedForm(
        'budget-request',
        '11111111-1111-4111-8111-111111111111'
      );
      expect(aiResolved).toBeNull();
    });

    it('Scenario 3: 已收到財會派發 budget_dispatch 通知之員工，hasBudgetDispatchTask 驗證通過並允許正常暫存草稿', async () => {
      const { hasBudgetDispatchTask } = await import('@/lib/budget-codes/dispatch-authz');
      const fakeDbWithNotice = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [{ id: '66666666-6666-4666-8666-666666666666' }],
            }),
          }),
        }),
      } as unknown as Parameters<typeof hasBudgetDispatchTask>[1];

      expect(
        await hasBudgetDispatchTask(
          '11111111-1111-4111-8111-111111111111',
          fakeDbWithNotice
        )
      ).toBe(true);
      expect(await hasBudgetDispatchTask('not-a-uuid', fakeDbWithNotice)).toBe(false);
    });
  });

  // =========================================================================
  // 9. ISS-081 (merged R1 ISS-039): asset-transfer 線上流程自動升級並包含總務（general_affairs）簽核關卡
  // =========================================================================
  describe('ISS-081: asset-transfer live flow upgrade and general_affairs approval step resolution', () => {
    const baseOrg: OrgSnapshot = {
      departments: new Map([
        ['DEPT_A', { id: 'DEPT_A', name: '研發部', parentId: null, managerId: 'MGR_A', levelCode: null, active: true }],
        ['DEPT_B', { id: 'DEPT_B', name: '產品部', parentId: null, managerId: 'MGR_B', levelCode: null, active: true }],
        ['DEPT_AD', { id: 'DEPT_AD', name: '管理部', parentId: null, managerId: 'MGR_AD', levelCode: null, active: true }],
      ]),
      employees: new Map([
        ['EMP_ORIG', { id: 'EMP_ORIG', name: '原保管人', departmentId: 'DEPT_A', active: true }],
        ['EMP_NEW', { id: 'EMP_NEW', name: '新保管人', departmentId: 'DEPT_B', active: true }],
        ['MGR_A', { id: 'MGR_A', name: '研發主管', departmentId: 'DEPT_A', active: true }],
        ['MGR_B', { id: 'MGR_B', name: '產品主管', departmentId: 'DEPT_B', active: true }],
        ['MGR_AD', { id: 'MGR_AD', name: '管理主管', departmentId: 'DEPT_AD', active: true }],
        ['GA_USER', { id: 'GA_USER', name: '汪怡伶（總務）', departmentId: 'DEPT_AD', active: true }],
        ['GM_USER', { id: 'GM_USER', name: '沈大維（總經理）', departmentId: 'DEPT_AD', active: true }],
        ['CH_USER', { id: 'CH_USER', name: '陳維隆（董事長）', departmentId: 'DEPT_AD', active: true }],
      ]),
      levels: new Map(),
      jobRoles: new Map([
        ['general_affairs', { name: '總務', active: true }],
        ['general_manager', { name: '總經理', active: true }],
        ['chairman', { name: '董事長', active: true }],
      ]),
      jobRoleBindings: [
        { jobRole: 'general_affairs', departmentId: null, employeeId: 'GA_USER', isPrimary: true },
        { jobRole: 'general_manager', departmentId: null, employeeId: 'GM_USER', isPrimary: true },
        { jobRole: 'chairman', departmentId: null, employeeId: 'CH_USER', isPrimary: true },
      ],
      groups: new Map(),
      delegations: [],
      budgetOwners: new Map(),
      assetCustodians: new Map(),
    };

    it('Scenario 1: 單純保管人異動（custodian_change）簽核鏈自動排入「總務（general_affairs）」關卡', () => {
      const parsed = parseDefinition(ASSET_TRANSFER_FORM.schema, ASSET_TRANSFER_FORM.flow);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const resolved = resolveFlow(
        parsed.flow,
        {
          applicantEmployeeId: 'EMP_ORIG',
          filerEmployeeId: 'EMP_ORIG',
          departmentId: 'DEPT_A',
          formKey: 'asset-transfer',
          today: '2026-12-07',
          fields: {
            transferTypes: ['custodian_change'],
            originalCustodianEmployeeId: 'EMP_ORIG',
            newCustodianEmployeeId: 'EMP_NEW',
            otherCustodianEmployeeId: null,
          },
        },
        baseOrg
      );

      expect(resolved.ok).toBe(true);
      if (!resolved.ok) return;
      const pending = resolved.steps.filter((s) => s.status === 'pending');
      expect(pending.map((s) => [s.blockId, s.approverEmployeeId])).toEqual([
        ['original_manager', 'MGR_A'],
        ['new_custodian', 'EMP_NEW'],
        ['new_manager', 'MGR_B'],
        ['general_affairs', 'GA_USER'],
      ]);
    });

    it('Scenario 2: 處分類資產異動（報廢 scrap／出售 sell）簽核鏈於單位主管後排入「總務（disposal_general_affairs）」再送「總經理」', () => {
      const parsed = parseDefinition(ASSET_TRANSFER_FORM.schema, ASSET_TRANSFER_FORM.flow);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const resolved = resolveFlow(
        parsed.flow,
        {
          applicantEmployeeId: 'EMP_ORIG',
          filerEmployeeId: 'EMP_ORIG',
          departmentId: 'DEPT_A',
          formKey: 'asset-transfer',
          today: '2026-12-07',
          fields: {
            transferTypes: ['scrap'],
            originalCustodianEmployeeId: 'EMP_ORIG',
            newCustodianEmployeeId: 'EMP_NEW',
            otherCustodianEmployeeId: null,
          },
        },
        baseOrg
      );

      expect(resolved.ok).toBe(true);
      if (!resolved.ok) return;
      const pending = resolved.steps.filter((s) => s.status === 'pending');
      expect(pending.map((s) => [s.blockId, s.approverEmployeeId])).toEqual([
        ['disposal_new_custodian', 'EMP_NEW'],
        ['disposal_original_manager', 'MGR_A'],
        ['disposal_new_manager', 'MGR_B'],
        ['disposal_general_affairs', 'GA_USER'],
        ['disposal_general_manager', 'GM_USER'],
      ]);
    });

    it('Scenario 3: 舊版線上定義（缺少 general_affairs 節點）觸發 ensureAssetTransferPublished 時自動偵測並發佈升級版本', async () => {
      const dbMod = await import('@/lib/db');
      const txMod = await import('@/lib/workflow/tx');

      const legacyFlowWithoutGa = {
        version: 1,
        options: { skipApplicant: true, skipFiler: true, collapseDuplicates: true, whenEmpty: 'block' },
        blocks: [
          {
            id: 'original_manager',
            type: 'approver',
            label: '原保管單位主管',
            target: { kind: 'department_manager', of: 'applicant', steps: 1 },
          },
        ],
      };

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            leftJoin: () => ({
              where: async () => [
                {
                  id: 'def-asset-transfer-1',
                  status: 'published',
                  publishedVersionId: 'ver-2-legacy',
                  schema: ASSET_TRANSFER_FORM.schema,
                  flow: legacyFlowWithoutGa,
                },
              ],
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      let upgradedFlowJson = '';
      const txSpy = vi
        .spyOn(txMod, 'runInTransaction')
        .mockImplementation(async (_op, fn) => {
          const fakeTx = {
            execute: async () => [{ next: 3 }],
            insert: () => ({
              values: (val: { flow: unknown }) => {
                upgradedFlowJson = JSON.stringify(val.flow);
                return {
                  returning: async () => [{ id: 'ver-3-upgraded' }],
                };
              },
            }),
            update: () => ({
              set: () => ({
                where: async () => [],
              }),
            }),
          };
          return fn(fakeTx as never, [] as never);
        });

      const { ensureAssetTransferPublished } = await import('@/lib/custom-forms/queries');
      await ensureAssetTransferPublished('11111111-1111-4111-8111-111111111111');

      expect(txSpy).toHaveBeenCalledTimes(1);
      expect(upgradedFlowJson).toContain('"general_affairs"');
      expect(upgradedFlowJson).toContain('"disposal_general_affairs"');
    });
  });

  // =========================================================================
  // 10. ISS-082: 刪除供應商前強制檢查舊版外鍵與新版 JSONB 單據／草稿引用
  // =========================================================================
  describe('ISS-082: Supplier deletion referential integrity across relational FKs and JSONB submissions/drafts', () => {
    const adminActor = makeEmployee({
      role: 'admin',
      roles: ['admin'],
      permissions: ['master_data.manage', 'finance.budget'],
    });
    const SUPPLIER_ID = '77777777-7777-4777-8777-777777777777';

    it('Scenario 1: 供應商已被新版電子簽核單據（form_submissions.data JSONB）引用時，阻擋硬刪除並回報引用筆數', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(adminActor);

      let deleteExecuted = false;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            select: () => ({
              from: () => ({
                where: () => ({
                  for: () => ({
                    limit: async () => [{ id: SUPPLIER_ID, name: '台灣精密零件股份有限公司', taxId: '12345678' }],
                  }),
                }),
              }),
            }),
            execute: async () => [{ source: '電子簽核單據', cnt: 2 }],
            delete: () => {
              deleteExecuted = true;
              return { where: async () => [] };
            },
          }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { deleteSupplier } = await import('@/lib/suppliers/service');
      const res = await deleteSupplier(SUPPLIER_ID);

      expect(res.ok).toBe(false);
      expect(deleteExecuted).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('台灣精密零件股份有限公司');
        expect(res.error).toContain('電子簽核單據 2 筆');
      }
    });

    it('Scenario 2: 供應商已被採購單外鍵或表單暫存草稿（form_drafts.data）引用時，同樣拒絕刪除', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(adminActor);

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            select: () => ({
              from: () => ({
                where: () => ({
                  for: () => ({
                    limit: async () => [{ id: SUPPLIER_ID, name: '雲端科技廠商', taxId: '87654321' }],
                  }),
                }),
              }),
            }),
            execute: async () => [
              { source: '採購單', cnt: 1 },
              { source: '表單草稿', cnt: 1 },
            ],
          }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { deleteSupplier } = await import('@/lib/suppliers/service');
      const res = await deleteSupplier(SUPPLIER_ID);

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('採購單 1 筆、表單草稿 1 筆');
      }
    });

    it('Scenario 3: 完全未被任何單據或草稿引用之獨立供應商可正常刪除並寫入 supplier.deleted 稽核紀錄', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const auditMod = await import('@/lib/audit/record');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(adminActor);
      const auditSpy = vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      let deleteExecuted = false;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            select: () => ({
              from: () => ({
                where: () => ({
                  for: () => ({
                    limit: async () => [{ id: SUPPLIER_ID, name: '測試空殼廠商', taxId: '11223344' }],
                  }),
                }),
              }),
            }),
            execute: async () => [],
            delete: () => ({
              where: async () => {
                deleteExecuted = true;
                return [];
              },
            }),
          }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { deleteSupplier } = await import('@/lib/suppliers/service');
      const res = await deleteSupplier(SUPPLIER_ID);

      expect(res).toEqual({ ok: true });
      expect(deleteExecuted).toBe(true);
      expect(auditSpy).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // 11. ISS-084 (merged R1 ISS-035): 第 1 關核准後（尚未結案前）仍顯示撤回按鈕並允許申請人撤回
  // =========================================================================
  describe('ISS-084: Applicant withdrawal decoupled from step-1 edit lock until final approval', () => {
    const APPLICANT_ID = '11111111-1111-4111-8111-111111111111';
    const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';

    it('Scenario 1: 第 1 關主管已核准、推進至第 2 關（currentStepOrder = 2）時，申請人仍可成功撤回且清除未讀簽核通知', async () => {
      const auditMod = await import('@/lib/audit/record');
      vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);

      let bumpSqlExecuted = false;
      let notificationsMarkedRead = false;

      const fakeTx = {
        execute: async () => {
          bumpSqlExecuted = true;
          return [{ version: 3 }];
        },
        update: () => ({
          set: (vals: Record<string, unknown>) => {
            notificationsMarkedRead = vals.isRead === true;
            return {
              where: async () => [],
            };
          },
        }),
      };

      const { withdrawForm } = await import('@/lib/workflow/tx');
      await withdrawForm(fakeTx as never, {
        formType: 'purchase_request',
        form: {
          id: 'form-step2-id',
          caseNumber: '20261207PR0008',
          procurementCaseId: 'case-1',
          applicantEmployeeId: APPLICANT_ID,
          departmentId: 'dddd1111-1111-4111-8111-111111111111',
          budgetOwnerEmployeeId: null,
          formLabel: '請購單',
          status: 'pending_approval',
          currentStepOrder: 2,
          firstHumanStepOrder: 1,
          version: 2,
        },
        actorId: APPLICANT_ID,
      });

      expect(bumpSqlExecuted).toBe(true);
      expect(notificationsMarkedRead).toBe(true);
    });

    it('Scenario 2: 詳情查詢與用印詳情權限計算：第 1 關核准後 canEdit/canSelfEdit 為 false，但 canWithdraw 維持 true', async () => {
      const { sealAccess } = await import('@/app/seal-requests/seal-detail-parts');
      const step2Access = sealAccess(
        {
          id: 'seal-1',
          caseNumber: '20261207SL0001',
          status: 'pending_approval',
          currentStepOrder: 2,
          applicantEmployeeId: APPLICANT_ID,
          filerEmployeeId: APPLICANT_ID,
          steps: [
            { stepOrder: 1, approverRole: 'department_manager', approverEmployeeId: 'mgr-1', approverName: '主管', status: 'approved', comment: null },
            { stepOrder: 2, approverRole: 'general_manager', approverEmployeeId: 'gm-1', approverName: '總經理', status: 'pending', comment: null },
          ],
        },
        APPLICANT_ID
      );

      expect(step2Access.canSelfEdit).toBe(false);
      expect(step2Access.canWithdraw).toBe(true);

      const returnedAccess = sealAccess(
        {
          id: 'seal-1',
          caseNumber: '20261207SL0001',
          status: 'returned',
          currentStepOrder: null,
          applicantEmployeeId: APPLICANT_ID,
          filerEmployeeId: APPLICANT_ID,
          steps: [],
        },
        APPLICANT_ID
      );
      expect(returnedAccess.canResubmit).toBe(true);
      expect(returnedAccess.canWithdraw).toBe(true);
    });

    it('Scenario 3: 單據已全數核准結案（approved）或由非申請人嘗試撤回時，後端嚴格拒絕撤回並隱藏撤回權限', async () => {
      const { withdrawForm } = await import('@/lib/workflow/tx');
      const { sealAccess } = await import('@/app/seal-requests/seal-detail-parts');

      const approvedAccess = sealAccess(
        {
          id: 'seal-done',
          caseNumber: '20261207SL0002',
          status: 'approved',
          currentStepOrder: null,
          applicantEmployeeId: APPLICANT_ID,
          filerEmployeeId: APPLICANT_ID,
          steps: [],
        },
        APPLICANT_ID
      );
      expect(approvedAccess.canWithdraw).toBe(false);

      await expect(
        withdrawForm({} as never, {
          formType: 'purchase_request',
          form: {
            id: 'form-approved-id',
            caseNumber: '20261207PR0009',
            procurementCaseId: 'case-1',
            applicantEmployeeId: APPLICANT_ID,
            departmentId: 'dddd1111-1111-4111-8111-111111111111',
            budgetOwnerEmployeeId: null,
            formLabel: '請購單',
            status: 'approved',
            currentStepOrder: null,
            firstHumanStepOrder: 1,
            version: 4,
          },
          actorId: APPLICANT_ID,
        })
      ).rejects.toThrow(/只有簽核中或已退回待修改/);

      await expect(
        withdrawForm({} as never, {
          formType: 'purchase_request',
          form: {
            id: 'form-other-id',
            caseNumber: '20261207PR0010',
            procurementCaseId: 'case-1',
            applicantEmployeeId: APPLICANT_ID,
            departmentId: 'dddd1111-1111-4111-8111-111111111111',
            budgetOwnerEmployeeId: null,
            formLabel: '請購單',
            status: 'pending_approval',
            currentStepOrder: 2,
            firstHumanStepOrder: 1,
            version: 2,
          },
          actorId: OTHER_USER_ID,
        })
      ).rejects.toThrow(/只有申請人可以撤回/);
    });
  });
});
