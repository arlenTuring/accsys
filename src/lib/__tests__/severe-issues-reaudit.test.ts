import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEmailApprovalToken,
  verifyEmailApprovalToken,
} from '@/lib/email/approval-token';
import {
  buildEmailApprovalReturnLoginHref,
} from '@/lib/email/approval-view-access';
import {
  DEFAULT_FEATURE_FLAGS,
  resolveFeatureFlagForPath,
  type FeatureFlagMap,
} from '@/lib/feature-flags/definitions';
import type { SessionEmployee } from '@/lib/auth/sessions';

function makeFlags(overrides: Partial<FeatureFlagMap> = {}): FeatureFlagMap {
  return {
    ...DEFAULT_FEATURE_FLAGS,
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
    employeeCode: '0054',
    name: '複查測試員工',
    email: 'reaudit@turing-drive.com',
    title: '資深工程師',
    departmentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    departmentCode: 'RD',
    departmentName: '研發部',
    role: 'admin',
    roles: ['admin'],
    permissions: ['finance.budget', 'master_data.manage', 'forms.design', 'org.manage'],
    roleClosures: [],
    isGeneralManager: false,
    isChairman: false,
    sessionId: 'sess-reaudit-1',
    authenticatedAt: new Date('2026-12-08T00:00:00Z'),
    ...overrides,
  };
}

describe('Round 2 Severe Issues Re-Audit (11 Severe Issues × 3 New Adversarial Scenarios = 33 Scenarios)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. ISS-077 複查：HMAC Token Payload 嚴格型別／UUID 邊界、雙金鑰輪替與畸形簽章防禦
  // =========================================================================
  describe('ISS-077 Re-Audit: Token payload boundary, dual-key rotation & malformed signature defense', () => {
    const PRIMARY_SECRET = 'Primary-Hmac-Secret-2026-Rotation-Key-Alpha!';
    const SECONDARY_SECRET = 'Secondary-Session-Secret-2026-Rotation-Beta!';
    const VALID_PAYLOAD = {
      formType: 'custom' as const,
      formId: '22222222-2222-4222-8222-222222222222',
      stepOrder: 1,
      version: 1,
      approverEmployeeId: '33333333-3333-4333-8333-333333333333',
    };

    it('Re-Audit Scenario A: 有效金鑰簽章但夾帶非 UUID formId 或非法 stepOrder/version (0、負數、小數) 之畸形 Payload 一律以 invalid_format 攔截', () => {
      const env = { NODE_ENV: 'production', EMAIL_APPROVAL_SECRET: PRIMARY_SECRET };
      const now = 1_765_500_000_000;

      const malformedPayloads = [
        { ...VALID_PAYLOAD, formId: 'not-a-valid-uuid', exp: now + 60_000 },
        { ...VALID_PAYLOAD, approverEmployeeId: 'SELECT * FROM employees', exp: now + 60_000 },
        { ...VALID_PAYLOAD, stepOrder: 0, exp: now + 60_000 },
        { ...VALID_PAYLOAD, stepOrder: 1.5, exp: now + 60_000 },
        { ...VALID_PAYLOAD, version: -1, exp: now + 60_000 },
      ];

      for (const bad of malformedPayloads) {
        const encoded = Buffer.from(JSON.stringify(bad), 'utf8').toString('base64url');
        const sig = createHmac('sha256', PRIMARY_SECRET).update(encoded).digest('base64url');
        expect(verifyEmailApprovalToken(`${encoded}.${sig}`, now, env)).toEqual({
          ok: false,
          reason: 'invalid_format',
        });
      }

      expect(() =>
        createEmailApprovalToken({ ...VALID_PAYLOAD, ttlMs: 0, env })
      ).toThrow(/Invalid timestamp or TTL/);
      expect(() =>
        createEmailApprovalToken({ ...VALID_PAYLOAD, formId: 'bad-id', env })
      ).toThrow(/Invalid email approval token payload/);
    });

    it('Re-Audit Scenario B: 雙金鑰平滑輪替（Key Rotation）——透過 EMAIL_APPROVAL_SECRET_PREVIOUS 輪替 EMAIL_APPROVAL_SECRET 後，舊金鑰簽發之未過期信件仍可驗章，第三方金鑰與 SESSION_SECRET 則拒絕', () => {
      const beforeRotationEnv = {
        NODE_ENV: 'production',
        EMAIL_APPROVAL_SECRET: SECONDARY_SECRET,
      };
      const afterRotationEnv = {
        NODE_ENV: 'production',
        EMAIL_APPROVAL_SECRET: PRIMARY_SECRET,
        EMAIL_APPROVAL_SECRET_PREVIOUS: SECONDARY_SECRET,
      };
      const now = 1_765_500_000_000;

      const legacyValidToken = createEmailApprovalToken({
        ...VALID_PAYLOAD,
        now,
        ttlMs: 120_000,
        env: beforeRotationEnv,
      });
      const newPrimaryToken = createEmailApprovalToken({
        ...VALID_PAYLOAD,
        now,
        ttlMs: 120_000,
        env: afterRotationEnv,
      });

      expect(legacyValidToken).not.toBe(newPrimaryToken);
      expect(verifyEmailApprovalToken(legacyValidToken, now + 10_000, afterRotationEnv).ok).toBe(true);
      expect(verifyEmailApprovalToken(newPrimaryToken, now + 10_000, afterRotationEnv).ok).toBe(true);

      const unknownEnv = {
        NODE_ENV: 'production',
        EMAIL_APPROVAL_SECRET: 'Completely-Different-Secret-Key-Gamma-999!',
      };
      expect(verifyEmailApprovalToken(legacyValidToken, now + 10_000, unknownEnv)).toEqual({
        ok: false,
        reason: 'invalid_signature',
      });
    });

    it('Re-Audit Scenario C: 多點分段 (a.b.c)、Unicode 寬字元簽章與截斷簽章攻擊時安全回傳錯誤且不拋出 timingSafeEqual 例外', () => {
      const env = { NODE_ENV: 'production', EMAIL_APPROVAL_SECRET: PRIMARY_SECRET };
      const token = createEmailApprovalToken({ ...VALID_PAYLOAD, env });
      const [payloadPart, sigPart] = token.split('.');

      expect(verifyEmailApprovalToken(`${payloadPart}.${sigPart}.extra`, Date.now(), env)).toEqual({
        ok: false,
        reason: 'invalid_format',
      });
      expect(verifyEmailApprovalToken(`${payloadPart}.短簽章`, Date.now(), env)).toEqual({
        ok: false,
        reason: 'invalid_signature',
      });
      expect(
        verifyEmailApprovalToken(`${payloadPart}.${sigPart!.slice(0, 10)}`, Date.now(), env)
      ).toEqual({
        ok: false,
        reason: 'invalid_signature',
      });
    });
  });

  // =========================================================================
  // 2. ISS-085 複查：/email-approval 與 POST /api/email-approval 零姓名／帳號狀態探測外洩
  // =========================================================================
  describe('ISS-085 Re-Audit: Zero approver-name & account-state enumeration on email approval page & action', () => {
    const designatedApprover = {
      id: '33333333-3333-4333-8333-333333333333',
      employeeCode: '0012',
      name: '王機密處長',
      departmentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      googleEmail: 'director@turing-drive.com',
      accessEnabled: true,
    };

    it('Re-Audit Scenario A: 未登入訪客開啟 /email-approval 時，回應畫面不顯示指定簽核人真實姓名，亦不查詢單據摘要', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const summaryMod = await import('@/lib/email/submission-detail-html');

      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(makeFlags());
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(null);
      const summarySpy = vi.spyOn(summaryMod, 'loadEmailApprovalDocumentSummary');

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
        formType: 'purchase_order',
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
      const html = JSON.stringify(jsx);
      expect(html).toContain('請先登入以檢視並處理簽核單據');
      expect(html).not.toContain('王機密處長');
      expect(html).not.toContain('director@turing-drive.com');
    });

    it('Re-Audit Scenario B: 未登入呼叫 submitEmailApprovalDecision 一律先攔截要求登入（不洩漏簽核人是否停用）；他人登入代簽時錯誤訊息不外洩簽核人姓名', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');

      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(makeFlags());
      const token = createEmailApprovalToken({
        formType: 'purchase_order',
        formId: '22222222-2222-4222-8222-222222222222',
        stepOrder: 1,
        version: 1,
        approverEmployeeId: designatedApprover.id,
      });

      // 1) 未登入：完全不查 DB 簽核人狀態即回傳統一登入提示
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(null);
      const dbSpy = vi.spyOn(dbMod, 'getDb');

      const { submitEmailApprovalDecision } = await import('@/app/email-approval/actions');
      const unauthRes = await submitEmailApprovalDecision({
        token,
        decision: 'approve',
      });
      expect(unauthRes.ok).toBe(false);
      if (!unauthRes.ok) {
        expect(unauthRes.error).toContain('請先以簽核人身分登入');
        expect(unauthRes.error).not.toContain('王機密處長');
      }
      expect(dbSpy).not.toHaveBeenCalled();

      // 2) 他人登入代簽：阻擋且不外洩指定簽核人「王機密處長」姓名
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(
        makeEmployee({ id: '99999999-9999-4999-8999-999999999999', name: '張一般專員' })
      );
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [designatedApprover],
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const mismatchRes = await submitEmailApprovalDecision({
        token,
        decision: 'approve',
      });
      expect(mismatchRes.ok).toBe(false);
      if (!mismatchRes.ok) {
        expect(mismatchRes.error).toContain('已拒絕代簽');
        expect(mismatchRes.error).not.toContain('王機密處長');
      }
    });

    it('Re-Audit Scenario C: buildEmailApprovalReturnLoginHref 過濾非法 intent/autoClose 注入值並截斷超長 reason', () => {
      const longReason = '退'.repeat(800);
      const href = buildEmailApprovalReturnLoginHref({
        token: '  tok-clean  ',
        intent: 'javascript:alert(1)',
        autoClose: 'evil',
        reason: longReason,
      });

      const decoded = decodeURIComponent(href.replace('/login?returnTo=', ''));
      const url = new URL(decoded, 'https://accsys.local');
      expect(url.searchParams.get('token')).toBe('tok-clean');
      expect(url.searchParams.get('intent')).toBeNull();
      expect(url.searchParams.get('autoClose')).toBeNull();
      expect(url.searchParams.get('reason')?.length).toBe(500);
    });
  });

  // =========================================================================
  // 3. ISS-103 複查：子路由 /api/teaching-ai/tts 驗證、限流、去 * CORS 與雲端錯誤遮罩
  // =========================================================================
  describe('ISS-103 Re-Audit: /api/teaching-ai/tts sub-route auth, feature gate, rate limit & GCP error masking', () => {
    it('Re-Audit Scenario A: 未登入呼叫 GET 與 POST /api/teaching-ai/tts 一律回傳 401 且不含 Access-Control-Allow-Origin: *', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(null);

      const { GET, POST } = await import('@/app/api/teaching-ai/tts/route');
      const getRes = await GET();
      expect(getRes.status).toBe(401);
      expect(getRes.headers.get('access-control-allow-origin')).toBeNull();

      const postRes = await POST(
        new Request('http://localhost:3000/api/teaching-ai/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: '未授權語音測試' }),
        })
      );
      expect(postRes.status).toBe(401);
      expect(postRes.headers.get('access-control-allow-origin')).toBeNull();
    });

    it('Re-Audit Scenario B: 已登入員工於 ai_chat 關閉時呼叫 /api/teaching-ai/tts 回傳 403；開啟但超限時回傳 429', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');
      const rlMod = await import('@/lib/rate-limit');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(makeFlags({ ai_chat: false }));

      const { GET, POST } = await import('@/app/api/teaching-ai/tts/route');
      expect((await GET()).status).toBe(403);

      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(makeFlags({ ai_chat: true }));
      vi.spyOn(rlMod, 'hitRateLimit').mockResolvedValue({
        allowed: false,
        hits: 21,
      });

      const rateLimitedRes = await POST(
        new Request('http://localhost:3000/api/teaching-ai/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: '高頻語音請求' }),
        })
      );
      expect(rateLimitedRes.status).toBe(429);
    });

    it('Re-Audit Scenario C: 當雲端 TTS 上游發生錯誤並夾帶機敏 GCP projectId 時，/api/teaching-ai/tts 遮罩錯誤內文不外洩專案資訊', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');
      const rlMod = await import('@/lib/rate-limit');
      const cfgMod = await import('@/lib/ai-chat/config');
      const vertexAuthMod = await import('@/lib/ai-chat/auth');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(makeFlags({ ai_chat: true }));
      vi.spyOn(rlMod, 'hitRateLimit').mockResolvedValue({
        allowed: true,
        hits: 1,
      });
      vi.spyOn(cfgMod, 'requireAiChatConfig').mockReturnValue({
        enabled: true,
        projectId: 'confidential-gcp-prod-98765',
        location: 'asia-east1',
        model: 'gemini-2.5-flash',
        maxOutputTokens: 1024,
        temperature: 0.2,
      } as unknown as ReturnType<typeof cfgMod.requireAiChatConfig>);
      vi.spyOn(vertexAuthMod, 'getVertexAccessToken').mockRejectedValue(
        new Error('IAM permission denied on projects/confidential-gcp-prod-98765/serviceAccounts/sa@internal')
      );

      const { POST } = await import('@/app/api/teaching-ai/tts/route');
      const res = await POST(
        new Request('http://localhost:3000/api/teaching-ai/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: '測試錯誤遮罩', voiceName: 'Gacrux' }),
        })
      );

      expect(res.status).toBe(500);
      const rawBody = await res.text();
      expect(rawBody).not.toContain('confidential-gcp-prod-98765');
      expect(rawBody).not.toContain('serviceAccounts');
    });
  });

  // =========================================================================
  // 4. ISS-104 複查：郵件簽核跨模組旁路、發票提醒強制夾帶與附件下載／上傳工作階段攔截
  // =========================================================================
  describe('ISS-104 Re-Audit: Cross-module bypass blocking across email approval, reminder confirm & attachment APIs', () => {
    it('Re-Audit Scenario A: email_inline_approval 開啟但 procurement_module 關閉時，透過郵件簽核採購單被跨模組守衛攔截', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const authMod = await import('@/lib/auth/current-employee');
      const approverId = '33333333-3333-4333-8333-333333333333';

      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ email_inline_approval: true, procurement_module: false })
      );
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee({ id: approverId }));

      const token = createEmailApprovalToken({
        formType: 'purchase_order',
        formId: '22222222-2222-4222-8222-222222222222',
        stepOrder: 1,
        version: 1,
        approverEmployeeId: approverId,
      });

      const { submitEmailApprovalDecision } = await import('@/app/email-approval/actions');
      const res = await submitEmailApprovalDecision({ token, decision: 'approve' });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('採購流程模組');
      }
    });

    it('Re-Audit Scenario B: expense_claim_module 關閉時，直呼 confirmAttachDespiteReminderAction 與 POST /api/attachments/upload-sessions 均被拒絕', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const authMod = await import('@/lib/auth/current-employee');

      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ expense_claim_module: false })
      );
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());

      const { confirmAttachDespiteReminderAction } = await import(
        '@/lib/attachments/actions-confirm'
      );
      const confirmRes = await confirmAttachDespiteReminderAction({
        attachmentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        formType: 'travel_expense',
        formId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        reminderCode: 'tax_id_mismatch',
        reminderSummary: '統編不符',
        expectedContentSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      });
      expect(confirmRes.ok).toBe(false);
      if (!confirmRes.ok) {
        expect(confirmRes.error).toContain('費用報支與出差旅費模組');
      }

      const { POST } = await import('@/app/api/attachments/upload-sessions/route');
      const uploadRes = await POST(
        new Request('http://localhost:3000/api/attachments/upload-sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            purpose: 'form',
            formType: 'department_expense',
            formId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            clientUploadId: 'up-1',
            fileName: 'receipt.pdf',
            declaredSizeBytes: 2048,
          }),
        })
      );
      expect(uploadRes.status).toBe(403);
    });

    it('Re-Audit Scenario C: procurement_module 關閉時，直呼 GET /api/attachments/[id] 與 /preview 讀取請購單附件均回傳 403', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const dbMod = await import('@/lib/db');
      const attId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ procurement_module: false })
      );
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  formType: 'purchase_request',
                  formId: '22222222-2222-4222-8222-222222222222',
                },
              ],
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { GET: getDownload } = await import('@/app/api/attachments/[id]/route');
      const { GET: getPreview } = await import('@/app/api/attachments/[id]/preview/route');

      const dlRes = await getDownload(new Request(`http://localhost/api/attachments/${attId}`), {
        params: Promise.resolve({ id: attId }),
      });
      expect(dlRes.status).toBe(403);

      const pvRes = await getPreview(
        new Request(`http://localhost/api/attachments/${attId}/preview`),
        { params: Promise.resolve({ id: attId }) }
      );
      expect(pvRes.status).toBe(403);
    });
  });

  // =========================================================================
  // 5. ISS-093 複查：/api/tts/* 與 /api/ai-chat/* 來源感知 (page vs floating) 精準封鎖
  // =========================================================================
  describe('ISS-093 Re-Audit: Source-aware AI gates across /api/tts/*, /api/ai-chat/* & upload-sessions', () => {
    it('Re-Audit Scenario A: AI 助手、懸浮小幫手與專案助手全關閉時，POST /api/tts/translate 與 /api/tts/audio 均回傳 403', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({
          ai_chat: false,
          global_floating_assistant: false,
          project_assistant: false,
        })
      );

      const { POST: postTranslate } = await import('@/app/api/tts/translate/route');
      const { POST: postAudio } = await import('@/app/api/tts/audio/route');

      const trRes = await postTranslate(
        new Request('http://localhost/api/tts/translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'Hello world', targetLang: 'zh-TW' }),
        })
      );
      expect(trRes.status).toBe(403);

      const auRes = await postAudio(
        new Request('http://localhost/api/tts/audio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: '語音測試', targetLang: 'zh-TW' }),
        })
      );
      expect(auRes.status).toBe(403);
    });

    it('Re-Audit Scenario B: ai_chat=false 但 global_floating_assistant=true 時，帶 source=page 呼叫 /api/ai-chat/transcribe、/staged-upload、/file-edits 與 /api/tts/translate 一律回傳 403', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ ai_chat: false, global_floating_assistant: true })
      );

      const { POST: postTranscribe } = await import('@/app/api/ai-chat/transcribe/route');
      const { POST: postStagedUpload } = await import('@/app/api/ai-chat/staged-upload/route');
      const { POST: postFileEdits } = await import('@/app/api/ai-chat/file-edits/route');
      const { POST: postTranslate } = await import('@/app/api/tts/translate/route');

      expect(
        (
          await postTranscribe(
            new Request('http://localhost/api/ai-chat/transcribe?source=page', { method: 'POST' })
          )
        ).status
      ).toBe(403);

      expect(
        (
          await postStagedUpload(
            new Request('http://localhost/api/ai-chat/staged-upload', {
              method: 'POST',
              headers: { 'x-ai-source': 'page' },
            })
          )
        ).status
      ).toBe(403);

      expect(
        (
          await postFileEdits(
            new Request('http://localhost/api/ai-chat/file-edits?source=page', { method: 'POST' })
          )
        ).status
      ).toBe(403);

      expect(
        (
          await postTranslate(
            new Request('http://localhost/api/tts/translate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text: 'test', source: 'page' }),
            })
          )
        ).status
      ).toBe(403);
    });

    it('Re-Audit Scenario C: ai_chat=true 但 global_floating_assistant=false 時，懸浮視窗帶 source=floating 呼叫 upload-sessions 與 staged-upload 一律回傳 403', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ ai_chat: true, global_floating_assistant: false })
      );

      const { POST: postUploadSession } = await import('@/app/api/attachments/upload-sessions/route');
      const { POST: postStagedUpload } = await import('@/app/api/ai-chat/staged-upload/route');

      const usRes = await postUploadSession(
        new Request('http://localhost/api/attachments/upload-sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            purpose: 'ai_chat',
            source: 'floating',
            clientUploadId: 'cid-1',
            fileName: 'invoice.png',
            declaredSizeBytes: 1024,
          }),
        })
      );
      expect(usRes.status).toBe(403);

      const suRes = await postStagedUpload(
        new Request('http://localhost/api/ai-chat/staged-upload?source=floating', {
          method: 'POST',
        })
      );
      expect(suRes.status).toBe(403);
    });
  });

  // =========================================================================
  // 6. ISS-094 複查：project_assistant 關閉時 /api/mcp/workspace 與共編子路由全面封鎖
  // =========================================================================
  describe('ISS-094 Re-Audit: /api/mcp/workspace & coauthor sub-routes locked down when project_assistant is off', () => {
    it('Re-Audit Scenario A: 未登入狀態存取 GET 與 POST /api/mcp/workspace 一律回傳 401，禁止無 Session 觸發雲端文件工具', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(null);
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ project_assistant: true })
      );

      const { GET, POST } = await import('@/app/api/mcp/workspace/route');
      expect((await GET()).status).toBe(401);

      const postReq = new NextRequest('http://localhost:3000/api/mcp/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'docs_update_doc', arguments: { documentId: 'doc-123', requests: [] } },
        }),
      });
      expect((await POST(postReq)).status).toBe(401);
    });

    it('Re-Audit Scenario B: project_assistant=false 時，已登入管理員呼叫 GET/POST /api/mcp/workspace 均回傳 403，且路徑映射為 project_assistant', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');
      const writerMod = await import('@/lib/projects/drive-doc-writer');

      expect(resolveFeatureFlagForPath('/api/mcp/workspace')).toBe('project_assistant');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ project_assistant: false })
      );
      const tokenSpy = vi.spyOn(writerMod, 'getCandidateDriveWriteTokens');

      const { GET, POST } = await import('@/app/api/mcp/workspace/route');
      expect((await GET()).status).toBe(403);

      const postReq = new NextRequest('http://localhost:3000/api/mcp/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'sheets_write_rows', arguments: { spreadsheetId: 'sheet-123', rows: [['a']] } },
        }),
      });
      const postRes = await POST(postReq);
      expect(postRes.status).toBe(403);
      expect(tokenSpy).not.toHaveBeenCalled();
    });

    it('Re-Audit Scenario C: project_assistant=false 時，GET /api/projects/coauthor/paragraphs 與 POST /api/projects/drive-location 均回傳 403 且零觸發 Drive Token', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const featureMod = await import('@/lib/feature-flags/service');
      const writerMod = await import('@/lib/projects/drive-doc-writer');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ project_assistant: false })
      );
      const tokenSpy = vi.spyOn(writerMod, 'getCandidateDriveWriteTokens');

      const { GET: getParagraphs } = await import('@/app/api/projects/coauthor/paragraphs/route');
      const { POST: postDriveLoc } = await import('@/app/api/projects/drive-location/route');

      const pRes = await getParagraphs(
        new NextRequest('http://localhost:3000/api/projects/coauthor/paragraphs?driveFileId=1AbCdEfGhIjKlMnOpQrSt')
      );
      expect(pRes.status).toBe(403);

      const dRes = await postDriveLoc(
        new NextRequest('http://localhost:3000/api/projects/drive-location', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create_folder', folderName: '繞過測試' }),
        })
      );
      expect(dRes.status).toBe(403);
      expect(tokenSpy).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 7. ISS-098 複查：seal_request_module 關閉時用印座標 Server Actions、版次與附件 API 全面攔截
  // =========================================================================
  describe('ISS-098 Re-Audit: Seal placement actions, edition downloads & seal attachment APIs blocked', () => {
    it('Re-Audit Scenario A: seal_request_module=false 時，getAttachmentSealPlacementAction 與 saveAttachmentSealPlacementAction 立即阻擋讀寫', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const placementMod = await import('@/lib/signatures/attachment-placements');

      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ seal_request_module: false })
      );
      const getSpy = vi.spyOn(placementMod, 'getAttachmentSealPlacementConfig');
      const saveSpy = vi.spyOn(placementMod, 'saveAttachmentSealPlacement');

      const {
        getAttachmentSealPlacementAction,
        saveAttachmentSealPlacementAction,
      } = await import('@/lib/signatures/actions');

      const getRes = await getAttachmentSealPlacementAction(
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      );
      expect(getRes.ok).toBe(false);
      const saveRes = await saveAttachmentSealPlacementAction({
        attachmentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        placements: [],
        enablePerforation: false,
        perforationSealId: null,
      });
      expect(saveRes.ok).toBe(false);
      expect(getSpy).not.toHaveBeenCalled();
      expect(saveSpy).not.toHaveBeenCalled();
    });

    it('Re-Audit Scenario B: seal_request_module=false 時，GET /api/seal-editions/[fileId] 與用印單附件 GET /api/attachments/[id] 均回傳 403', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const dbMod = await import('@/lib/db');
      const fileId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ seal_request_module: false })
      );
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [
                {
                  formType: 'contract_seal_request',
                  formId: '22222222-2222-4222-8222-222222222222',
                },
              ],
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { GET: getEdition } = await import('@/app/api/seal-editions/[fileId]/route');
      const edRes = await getEdition(new Request(`http://localhost/api/seal-editions/${fileId}`), {
        params: Promise.resolve({ fileId }),
      });
      expect(edRes.status).toBe(403);

      const { GET: getAttachment } = await import('@/app/api/attachments/[id]/route');
      const attRes = await getAttachment(new Request(`http://localhost/api/attachments/${fileId}`), {
        params: Promise.resolve({ id: fileId }),
      });
      expect(attRes.status).toBe(403);
      expect(attRes.headers.get('cache-control')).toContain('no-store');
    });

    it('Re-Audit Scenario C: seal_request_module=true 但未登入訪客請求 GET /api/attachments/[id]/stamped 時，於查詢資料庫與合成前立即回傳 401 與 private, no-store', async () => {
      const featureMod = await import('@/lib/feature-flags/service');
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');

      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(
        makeFlags({ seal_request_module: true })
      );
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(null);
      const getDbSpy = vi.spyOn(dbMod, 'getDb');

      const { GET } = await import('@/app/api/attachments/[id]/stamped/route');
      const res = await GET(new Request('http://localhost/api/attachments/123/stamped'), {
        params: Promise.resolve({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
      });

      expect(res.status).toBe(401);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(getDbSpy).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 8. ISS-089 複查：AI 草稿竄改代填申請人旁路與退回重送派發資格驗證
  // =========================================================================
  describe('ISS-089 Re-Audit: Budget-request AI draft proxy-applicant tampering & reviseSubmission dispatch guard', () => {
    const DISPATCHED_EMP = '11111111-1111-4111-8111-111111111111';
    const UNDISPATCHED_EMP = '77777777-7777-4777-8777-777777777777';

    it('Re-Audit Scenario A: 已受派發員工於 patchApplicationDraft 將 budget-request 草稿之 applicantEmployeeId 改為未受派發員工時，立即拋出 budget_dispatch_required', async () => {
      const dbMod = await import('@/lib/db');
      const dispatchMod = await import('@/lib/budget-codes/dispatch-authz');
      const draftsMod = await import('@/lib/ai-chat/drafts');

      const draftRowA = {
        id: 'dddd1111-1111-4111-8111-111111111111',
        conversationId: 'cccc1111-1111-4111-8111-111111111111',
        ownerEmployeeId: DISPATCHED_EMP,
        formDefinitionKey: 'budget-request',
        formVersionId: null,
        title: '115 年度部門預算',
        data: { fiscalYear: '115' },
        status: 'draft',
        version: 1,
        submissionId: null,
        resubmitOfSubmissionId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () =>
              Object.assign(Promise.resolve([draftRowA]), {
                limit: async () => [draftRowA],
              }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      vi.spyOn(dispatchMod, 'hasBudgetDispatchTask').mockImplementation(
        async (empId) => empId === DISPATCHED_EMP
      );

      await expect(
        draftsMod.patchApplicationDraft({
          draftId: 'dddd1111-1111-4111-8111-111111111111',
          ownerEmployeeId: DISPATCHED_EMP,
          expectedVersion: 1,
          replace: true,
          patch: {
            fiscalYear: '115',
            applicantEmployeeId: UNDISPATCHED_EMP,
          },
        })
      ).rejects.toThrow('budget_dispatch_required');
    });

    it('Re-Audit Scenario B: 未受派發員工嘗試透過 patchApplicationDraft 修改歷史殘留之 budget-request AI 草稿時遭到阻擋', async () => {
      const dbMod = await import('@/lib/db');
      const dispatchMod = await import('@/lib/budget-codes/dispatch-authz');
      const draftsMod = await import('@/lib/ai-chat/drafts');

      const draftRowB = {
        id: 'dddd2222-2222-4222-8222-222222222222',
        conversationId: 'cccc2222-2222-4222-8222-222222222222',
        ownerEmployeeId: UNDISPATCHED_EMP,
        formDefinitionKey: 'budget-request',
        formVersionId: null,
        title: '未派發草稿',
        data: {},
        status: 'draft',
        version: 1,
        submissionId: null,
        resubmitOfSubmissionId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            where: () =>
              Object.assign(Promise.resolve([draftRowB]), {
                limit: async () => [draftRowB],
              }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      vi.spyOn(dispatchMod, 'hasBudgetDispatchTask').mockResolvedValue(false);

      await expect(
        draftsMod.patchApplicationDraft({
          draftId: 'dddd2222-2222-4222-8222-222222222222',
          ownerEmployeeId: UNDISPATCHED_EMP,
          expectedVersion: 1,
          replace: true,
          patch: { fiscalYear: '115' },
        })
      ).rejects.toThrow('budget_dispatch_required');
    });

    it('Re-Audit Scenario C: 未受派發申請人嘗試呼叫 reviseSubmission (update / resubmit) 修改或重送 budget-request 時於交易內回傳 forbidden', async () => {
      const txMod = await import('@/lib/workflow/tx');
      const dispatchMod = await import('@/lib/budget-codes/dispatch-authz');
      const { BUDGET_REQUEST_FORM } = await import('@/lib/custom-forms/migrated/budget');

      vi.spyOn(dispatchMod, 'hasBudgetDispatchTask').mockResolvedValue(false);
      vi.spyOn(txMod, 'lockForm').mockResolvedValue({
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        applicantEmployeeId: UNDISPATCHED_EMP,
        status: 'returned',
        currentStepOrder: null,
        version: 2,
        procurementCaseId: 'pppppppp-pppp-4ppp-8ppp-pppppppppppp',
        caseNumber: '20261208BG0001',
        departmentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        budgetOwnerEmployeeId: null,
        firstHumanStepOrder: 1,
        formLabel: '預算申請單',
      });

      vi.spyOn(txMod, 'runInTransaction').mockImplementation((async (_op, fn) => {
        const rows = [
          {
            createdBy: UNDISPATCHED_EMP,
            id: UNDISPATCHED_EMP,
            departmentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            accessEnabled: true,
            code: 'staff',
            definitionId: 'def11111-1111-4111-8111-111111111111',
            key: 'budget-request',
            name: '預算申請單',
            numberPrefix: 'BG',
            versionId: 'vvvvvvvv-vvvv-4vvv-8vvv-vvvvvvvvvvvv',
            schema: BUDGET_REQUEST_FORM.schema,
            flow: BUDGET_REQUEST_FORM.flow,
          },
        ];
        const makeTxChain = () => {
          const chain: Record<string, unknown> = {};
          chain.from = () => chain;
          chain.innerJoin = () => chain;
          chain.leftJoin = () => chain;
          chain.where = () =>
            Object.assign(Promise.resolve(rows), {
              limit: async () => rows,
            });
          return chain;
        };
        const fakeTx = {
          select: () => makeTxChain(),
        };
        try {
          return await fn(fakeTx as unknown as Parameters<typeof fn>[0], []);
        } catch (e) {
          const err = e as { code?: string; message?: string };
          return { ok: false, code: err.code ?? 'forbidden', error: err.message ?? String(e) };
        }
      }) as typeof txMod.runInTransaction);

      const { reviseSubmission } = await import('@/lib/custom-forms/service');
      const res = await reviseSubmission(
        { id: UNDISPATCHED_EMP },
        'ffffffff-ffff-4fff-8fff-ffffffffffff',
        'resubmit',
        { data: {}, expectedVersion: 2, newFileCount: 0 }
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('forbidden');
        expect(res.error).toContain('預算申請單');
      }
    });
  });

  // =========================================================================
  // 9. ISS-081 複查：模擬器 getSimulatorData 自動觸發升級、清除殘留 draftFlow 與多異動分支驗證
  // =========================================================================
  describe('ISS-081 Re-Audit: Org simulator auto-upgrade, stale draftFlow cleanup & multi-branch asset flow', () => {
    it('Re-Audit Scenario A: getSimulatorData() 載入 /admin/org/simulator 前自動確保 asset-transfer 完成總務節點升級', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const accessMod = await import('@/lib/authz/access');
      const customQueriesMod = await import('@/lib/custom-forms/queries');
      const dbMod = await import('@/lib/db');
      const { ASSET_TRANSFER_FORM } = await import('@/lib/custom-forms/migrated/asset-transfer');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(accessMod, 'actorHas').mockResolvedValue(true);
      const ensureSpy = vi
        .spyOn(customQueriesMod, 'ensureAssetTransferPublished')
        .mockResolvedValue(undefined);
      vi.spyOn(customQueriesMod, 'getPickerOptions').mockResolvedValue({
        departments: [],
        employees: [{ id: '11111111-1111-4111-8111-111111111111', label: '汪怡伶（管理部）' }],
        suppliers: [],
        projects: [],
        budgetCodes: [],
        jobRoles: [],
        orgLevels: [],
      } as unknown as Awaited<ReturnType<typeof customQueriesMod.getPickerOptions>>);

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            innerJoin: () => ({
              where: () => ({
                orderBy: async () => [
                  {
                    key: ASSET_TRANSFER_FORM.key,
                    name: ASSET_TRANSFER_FORM.name,
                    schema: ASSET_TRANSFER_FORM.schema,
                    flow: ASSET_TRANSFER_FORM.flow,
                  },
                ],
              }),
            }),
          }),
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { getSimulatorData } = await import('@/lib/admin/org/queries');
      const sim = await getSimulatorData();
      expect(ensureSpy).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111');
      expect(sim?.forms.some((f) => f.key === 'asset-transfer')).toBe(true);
    });

    it('Re-Audit Scenario B: form_definitions 若殘留不含總務節點之舊版 draftFlow，ensureAssetTransferPublished 會自動清除過時草稿流程', async () => {
      const dbMod = await import('@/lib/db');
      const { ASSET_TRANSFER_FORM } = await import('@/lib/custom-forms/migrated/asset-transfer');

      let clearedDraftSet: Record<string, unknown> | null = null;
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => ({
          from: () => ({
            leftJoin: () => ({
              where: async () => [
                {
                  id: 'def-asset-1',
                  status: 'published',
                  publishedVersionId: 'ver-asset-2',
                  draftFlow: {
                    version: 1,
                    nodes: [{ id: 'original_dept_mgr', label: '原保管部門主管' }],
                  },
                  schema: ASSET_TRANSFER_FORM.schema,
                  flow: ASSET_TRANSFER_FORM.flow,
                },
              ],
            }),
          }),
        }),
        update: () => ({
          set: (vals: Record<string, unknown>) => {
            clearedDraftSet = vals;
            return {
              where: async () => [],
            };
          },
        }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { ensureAssetTransferPublished } = await import('@/lib/custom-forms/queries');
      await ensureAssetTransferPublished('11111111-1111-4111-8111-111111111111');

      expect(clearedDraftSet).not.toBeNull();
      expect(clearedDraftSet).toMatchObject({ draftSchema: null, draftFlow: null });
    });

    it('Re-Audit Scenario C: ASSET_TRANSFER_FLOW 多分支驗證——三方保管人移轉必經 general_affairs 且不觸發處分分支；借出 lend 與報廢＋移轉必經 disposal_general_affairs 完整鏈', async () => {
      const { ASSET_TRANSFER_FORM } = await import('@/lib/custom-forms/migrated/asset-transfer');
      const { parseDefinition } = await import('@/lib/custom-forms/definition');
      const { resolveFlow } = await import('@/lib/approval/flow/resolve');

      const parsed = parseDefinition(ASSET_TRANSFER_FORM.schema, ASSET_TRANSFER_FORM.flow);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const orgSnap = {
        departments: new Map([
          ['DEPT_A', { id: 'DEPT_A', name: '研發部', parentId: null, managerId: 'MGR_A', levelCode: null, active: true }],
          ['DEPT_B', { id: 'DEPT_B', name: '產品部', parentId: null, managerId: 'MGR_B', levelCode: null, active: true }],
          ['DEPT_C', { id: 'DEPT_C', name: '設計部', parentId: null, managerId: 'MGR_C', levelCode: null, active: true }],
          ['DEPT_AD', { id: 'DEPT_AD', name: '管理部', parentId: null, managerId: 'MGR_AD', levelCode: null, active: true }],
        ]),
        employees: new Map([
          ['EMP_ORIG', { id: 'EMP_ORIG', name: '原保管人', departmentId: 'DEPT_A', active: true }],
          ['EMP_NEW', { id: 'EMP_NEW', name: '新保管人', departmentId: 'DEPT_B', active: true }],
          ['EMP_OTHER', { id: 'EMP_OTHER', name: '其他保管人', departmentId: 'DEPT_C', active: true }],
          ['MGR_A', { id: 'MGR_A', name: '研發主管', departmentId: 'DEPT_A', active: true }],
          ['MGR_B', { id: 'MGR_B', name: '產品主管', departmentId: 'DEPT_B', active: true }],
          ['MGR_C', { id: 'MGR_C', name: '設計主管', departmentId: 'DEPT_C', active: true }],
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

      // 分支 1：三方保管人移轉 ['custodian_change']（含 otherCustodianEmployeeId）-> 走 other_custodian -> other_manager -> general_affairs，不誤觸處分分支
      const threePartyResolved = resolveFlow(
        parsed.flow,
        {
          applicantEmployeeId: 'EMP_ORIG',
          filerEmployeeId: 'EMP_ORIG',
          departmentId: 'DEPT_A',
          formKey: 'asset-transfer',
          today: '2026-12-08',
          fields: {
            transferTypes: ['custodian_change'],
            originalCustodianEmployeeId: 'EMP_ORIG',
            newCustodianEmployeeId: 'EMP_NEW',
            otherCustodianEmployeeId: 'EMP_OTHER',
          },
        },
        orgSnap
      );
      expect(threePartyResolved.ok).toBe(true);
      if (threePartyResolved.ok) {
        const pendingThreeParty = threePartyResolved.steps
          .filter((s) => s.status === 'pending')
          .map((s) => s.blockId);
        expect(pendingThreeParty).toEqual([
          'original_manager',
          'new_custodian',
          'new_manager',
          'other_custodian',
          'other_manager',
          'general_affairs',
        ]);
        expect(pendingThreeParty).not.toContain('disposal_general_affairs');
      }

      // 分支 2：外部借出 ['lend']（未變更保管人，newCustodianEmployeeId 填原保管人）+ 複合報廢 ['custodian_change', 'scrap'] -> 均必經 disposal_general_affairs 再送總經理
      const lendResolved = resolveFlow(
        parsed.flow,
        {
          applicantEmployeeId: 'EMP_ORIG',
          filerEmployeeId: 'EMP_ORIG',
          departmentId: 'DEPT_A',
          formKey: 'asset-transfer',
          today: '2026-12-08',
          fields: {
            transferTypes: ['lend'],
            originalCustodianEmployeeId: 'EMP_ORIG',
            newCustodianEmployeeId: 'EMP_ORIG',
            otherCustodianEmployeeId: null,
          },
        },
        orgSnap
      );
      expect(lendResolved.ok).toBe(true);
      if (lendResolved.ok) {
        const pendingLend = lendResolved.steps
          .filter((s) => s.status === 'pending')
          .map((s) => s.blockId);
        expect(pendingLend).toEqual([
          'disposal_original_manager',
          'disposal_general_affairs',
          'disposal_general_manager',
        ]);
      }

      const comboResolved = resolveFlow(
        parsed.flow,
        {
          applicantEmployeeId: 'EMP_ORIG',
          filerEmployeeId: 'EMP_ORIG',
          departmentId: 'DEPT_A',
          formKey: 'asset-transfer',
          today: '2026-12-08',
          fields: {
            transferTypes: ['custodian_change', 'scrap'],
            originalCustodianEmployeeId: 'EMP_ORIG',
            newCustodianEmployeeId: 'EMP_NEW',
            otherCustodianEmployeeId: null,
          },
        },
        orgSnap
      );
      expect(comboResolved.ok).toBe(true);
      if (comboResolved.ok) {
        const pendingCombo = comboResolved.steps
          .filter((s) => s.status === 'pending')
          .map((s) => s.blockId);
        expect(pendingCombo).toContain('disposal_general_affairs');
        expect(pendingCombo).toContain('disposal_general_manager');
      }
    });
  });

  // =========================================================================
  // 10. ISS-082 複查：供應商簡稱 shortName／統編 taxId／匯款戶名引用保護與非法 UUID 防護
  // =========================================================================
  describe('ISS-082 Re-Audit: Supplier shortName, taxId, account_name reference checks & non-UUID upsert guard', () => {
    const SUPPLIER_ID = '55555555-5555-4555-8555-555555555555';

    it('Re-Audit Scenario A: 電子簽核單據僅以供應商簡稱 shortName 或統編 taxId 紀錄時，deleteSupplier 擴充 JSONPath 精準檢出並阻擋刪除', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      let deleteExecuted = false;
      let capturedSqlChunk = '';

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async (cb: (tx: unknown) => Promise<unknown>) =>
          cb({
            select: () => ({
              from: () => ({
                where: () => ({
                  for: () => ({
                    limit: async () => [
                      {
                        id: SUPPLIER_ID,
                        name: '中華電信股份有限公司',
                        shortName: '中華電信',
                        taxId: '96979933',
                      },
                    ],
                  }),
                }),
              }),
            }),
            execute: async (queryObj: unknown) => {
              capturedSqlChunk = JSON.stringify(queryObj);
              return [{ source: '電子簽核單據', cnt: 2 }];
            },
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
      expect(capturedSqlChunk).toContain('$short');
      expect(capturedSqlChunk).toContain('$tax');
      if (!res.ok) {
        expect(res.error).toContain('中華電信股份有限公司');
        expect(res.error).toContain('電子簽核單據 2 筆');
      }
    });

    it('Re-Audit Scenario B: 舊版費用請款單以匯款戶名 account_name 或歷史已送出 AI 草稿引用供應商時，deleteSupplier 拒絕硬刪除', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      let capturedSqlChunk = '';

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        transaction: async (cb: (tx: unknown) => Promise<unknown>) =>
          cb({
            select: () => ({
              from: () => ({
                where: () => ({
                  for: () => ({
                    limit: async () => [
                      {
                        id: SUPPLIER_ID,
                        name: '台灣電力股份有限公司',
                        shortName: '台電',
                        taxId: '03795904',
                      },
                    ],
                  }),
                }),
              }),
            }),
            execute: async (queryObj: unknown) => {
              capturedSqlChunk = JSON.stringify(queryObj);
              return [
                { source: '費用請款單', cnt: 1 },
                { source: 'AI 填單草稿', cnt: 1 },
              ];
            },
            delete: () => ({ where: async () => [] }),
          }),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { deleteSupplier } = await import('@/lib/suppliers/service');
      const res = await deleteSupplier(SUPPLIER_ID);

      expect(res.ok).toBe(false);
      expect(capturedSqlChunk).toContain('account_name');
      if (!res.ok) {
        expect(res.error).toContain('費用請款單 1 筆');
        expect(res.error).toContain('AI 填單草稿 1 筆');
      }
    });

    it('Re-Audit Scenario C: upsertSupplier 傳入非 UUID 之 id 時優雅回傳錯誤，不觸發資料庫 22P02 UUID 轉型例外', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      const selectSpy = vi.fn();
      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: selectSpy,
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { upsertSupplier } = await import('@/lib/suppliers/service');
      const res = await upsertSupplier({
        id: 'not-a-valid-uuid-string',
        name: '測試更新廠商',
      });

      expect(res).toEqual({ ok: false, error: '找不到此供應商' });
      expect(selectSpy).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 11. ISS-084 複查：簽核中心 /applications 列表第 1 關後 canWithdraw 解耦與用印撤回通知清理
  // =========================================================================
  describe('ISS-084 Re-Audit: Approval Hub list canWithdraw decoupling & seal withdrawal notification cleanup', () => {
    it('Re-Audit Scenario A: 簽核中心 getMyApplicationsAll 中，第 1 關已核准進入第 2 關 (progress.done=1) 之單據隱藏編輯但保持 canWithdraw=true', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const snapMod = await import('@/lib/ai-chat/approval-snapshot');
      const factsMod = await import('@/lib/ai-chat/form-facts');
      const customMod = await import('@/lib/custom-forms/queries');
      const featureMod = await import('@/lib/feature-flags/service');

      const applicant = makeEmployee();
      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(applicant);
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(makeFlags());
      vi.spyOn(factsMod, 'loadFormFacts').mockResolvedValue(new Map());
      vi.spyOn(customMod, 'getMySubmissions').mockResolvedValue([
        {
          id: 'aaaaaaaa-1111-4111-8111-111111111111',
          key: 'purchase-request',
          name: '請購單',
          formNumber: '20261208PR0088',
          status: 'pending_approval',
          totalAmount: 50000,
          createdAt: new Date('2026-12-08T00:00:00Z'),
        },
      ] as unknown as Awaited<ReturnType<typeof customMod.getMySubmissions>>);
      vi.spyOn(snapMod, 'enrichWithSnapshots').mockImplementation((async (
        items: Record<string, unknown>[]
      ) =>
        items.map((item) => ({
          ...item,
          snapshot: {
            formType: 'custom',
            formId: String(item.id),
            status: 'pending_approval',
            statusLabel: '簽核中',
            version: 2,
            currentStepOrder: 2,
            currentNodeLabel: '財會覆核',
            pendingApproverIds: ['33333333-3333-4333-8333-333333333333'],
            pendingApproverNames: ['林財會'],
            waitingSinceIso: new Date().toISOString(),
            progress: { done: 1, total: 3 },
            steps: [],
          },
        }))) as unknown as typeof snapMod.enrichWithSnapshots);

      const makeEmptyChain = () => {
        const chain = Object.assign(Promise.resolve([]), {}) as unknown as Record<string, unknown>;
        chain.from = () => chain;
        chain.innerJoin = () => chain;
        chain.leftJoin = () => chain;
        chain.where = () => chain;
        chain.groupBy = () => chain;
        chain.orderBy = () => chain;
        chain.limit = () => chain;
        return chain;
      };

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => makeEmptyChain(),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { getMyApplicationsAll } = await import('@/lib/applications/my-applications');
      const items = await getMyApplicationsAll();
      const step2Item = items.find((i) => i.id === 'aaaaaaaa-1111-4111-8111-111111111111');

      expect(step2Item).toBeDefined();
      expect(step2Item?.canSelfEditBeforeFirstApproval).toBe(false);
      expect(step2Item?.editHref).toBeUndefined();
      expect(step2Item?.canWithdraw).toBe(true);
    });

    it('Re-Audit Scenario B: 簽核中心列表中，已退回 (returned) 單據之 canWithdraw=true；已核准 (approved) 或已撤回 (withdrawn) 單據之 canWithdraw=false', async () => {
      const authMod = await import('@/lib/auth/current-employee');
      const dbMod = await import('@/lib/db');
      const snapMod = await import('@/lib/ai-chat/approval-snapshot');
      const factsMod = await import('@/lib/ai-chat/form-facts');
      const customMod = await import('@/lib/custom-forms/queries');
      const featureMod = await import('@/lib/feature-flags/service');

      vi.spyOn(authMod, 'getCurrentEmployee').mockResolvedValue(makeEmployee());
      vi.spyOn(featureMod, 'getSystemFeatureFlags').mockResolvedValue(makeFlags());
      vi.spyOn(factsMod, 'loadFormFacts').mockResolvedValue(new Map());
      vi.spyOn(customMod, 'getMySubmissions').mockResolvedValue([
        {
          id: 'bbbbbbbb-1111-4111-8111-111111111111',
          key: 'purchase-request',
          name: '請購單',
          formNumber: '20261208PR0089',
          status: 'returned',
          totalAmount: 10000,
          createdAt: new Date(),
        },
        {
          id: 'cccccccc-1111-4111-8111-111111111111',
          key: 'purchase-request',
          name: '請購單',
          formNumber: '20261208PR0090',
          status: 'approved',
          totalAmount: 20000,
          createdAt: new Date(),
        },
        {
          id: 'dddddddd-1111-4111-8111-111111111111',
          key: 'purchase-request',
          name: '請購單',
          formNumber: '20261208PR0091',
          status: 'withdrawn',
          totalAmount: 30000,
          createdAt: new Date(),
        },
      ] as unknown as Awaited<ReturnType<typeof customMod.getMySubmissions>>);
      vi.spyOn(snapMod, 'enrichWithSnapshots').mockImplementation((async (
        items: Record<string, unknown>[]
      ) =>
        items.map((item) => ({
          ...item,
          snapshot: null,
        }))) as unknown as typeof snapMod.enrichWithSnapshots);

      const makeEmptyChain = () => {
        const chain = Object.assign(Promise.resolve([]), {}) as unknown as Record<string, unknown>;
        chain.from = () => chain;
        chain.innerJoin = () => chain;
        chain.leftJoin = () => chain;
        chain.where = () => chain;
        chain.groupBy = () => chain;
        chain.orderBy = () => chain;
        chain.limit = () => chain;
        return chain;
      };

      vi.spyOn(dbMod, 'getDb').mockReturnValue({
        select: () => makeEmptyChain(),
      } as unknown as ReturnType<typeof dbMod.getDb>);

      const { getMyApplicationsAll } = await import('@/lib/applications/my-applications');
      const items = await getMyApplicationsAll();

      expect(items.find((i) => i.status === 'returned')?.canWithdraw).toBe(true);
      expect(items.find((i) => i.status === 'approved')?.canWithdraw).toBe(false);
      expect(items.find((i) => i.status === 'withdrawn')?.canWithdraw).toBe(false);
    });

    it('Re-Audit Scenario C: 用印申請單於第 2 關執行 withdrawSealRequest 時，同步更新 withdrawn 狀態並將未讀待簽核通知標記為 isRead=true', async () => {
      const txMod = await import('@/lib/workflow/tx');
      const auditMod = await import('@/lib/audit/record');

      const applicantId = '11111111-1111-4111-8111-111111111111';
      const sealFormId = 'eeeeeeee-2222-4222-8222-222222222222';
      let bumpedValues: Record<string, unknown> | null = null;
      let notificationUpdatedValues: Record<string, unknown> | null = null;

      vi.spyOn(txMod, 'lockForm').mockResolvedValue({
        id: sealFormId,
        applicantEmployeeId: applicantId,
        status: 'pending_approval',
        currentStepOrder: 2,
        version: 2,
        procurementCaseId: 'pppppppp-2222-4222-8222-222222222222',
        caseNumber: '20261208CS0005',
        departmentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        budgetOwnerEmployeeId: null,
        firstHumanStepOrder: 1,
        formLabel: '合約用印申請單',
      });
      vi.spyOn(txMod, 'bumpForm').mockImplementation(async (_tx, _ft, _id, patch) => {
        bumpedValues = patch;
        return 3;
      });
      vi.spyOn(auditMod, 'recordAudit').mockResolvedValue(undefined);
      vi.spyOn(txMod, 'runInTransaction').mockImplementation((async (_op, fn) => {
        const fakeTx = {
          select: () => ({
            from: () => ({
              where: async () => [{ createdBy: applicantId }],
            }),
          }),
          update: () => ({
            set: (vals: Record<string, unknown>) => {
              notificationUpdatedValues = vals;
              return {
                where: async () => [],
              };
            },
          }),
        };
        return fn(fakeTx as unknown as Parameters<typeof fn>[0], []);
      }) as typeof txMod.runInTransaction);

      const { withdrawSealRequest } = await import('@/lib/seal-requests/service');
      const res = await withdrawSealRequest(
        'contract_seal_request',
        { id: applicantId, departmentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' },
        sealFormId
      );

      expect(res).toEqual({ ok: true });
      expect(bumpedValues).toEqual({ status: 'withdrawn', currentStepOrder: null });
      expect(notificationUpdatedValues).toEqual({ isRead: true });
    });
  });
});
