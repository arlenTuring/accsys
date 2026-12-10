import { describe, expect, it } from 'vitest';
import {
  buildEmailApprovalUrls,
  createEmailApprovalToken,
  verifyEmailApprovalToken,
} from './approval-token';
import {
  renderEmailDocumentAndActions,
  type EmailApprovalDocumentSummary,
} from './submission-detail-html';
import {
  DEFAULT_EMAIL_TEMPLATES,
  renderTemplateHtml,
  SAMPLE_APPROVAL_ACTIONS_HTML,
  SAMPLE_DOCUMENT_DETAILS_HTML,
} from './templates';

describe('email approval HMAC token & anti-misclick rendering', () => {
  const sampleInput = {
    formType: 'custom' as const,
    formId: '11111111-2222-3333-4444-555555555555',
    stepOrder: 2,
    version: 3,
    approverEmployeeId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  };

  it('creates and verifies a valid HMAC-SHA256 approval token', () => {
    const now = 1_700_000_000_000;
    const token = createEmailApprovalToken({ ...sampleInput, now, ttlMs: 60_000 });
    const res = verifyEmailApprovalToken(token, now + 30_000);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.payload.formType).toBe('custom');
      expect(res.payload.formId).toBe(sampleInput.formId);
      expect(res.payload.stepOrder).toBe(2);
      expect(res.payload.version).toBe(3);
      expect(res.payload.approverEmployeeId).toBe(sampleInput.approverEmployeeId);
    }
  });

  it('rejects expired tokens', () => {
    const now = 1_700_000_000_000;
    const token = createEmailApprovalToken({ ...sampleInput, now, ttlMs: 10_000 });
    const res = verifyEmailApprovalToken(token, now + 10_001);
    expect(res).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects tampered tokens', () => {
    const token = createEmailApprovalToken(sampleInput);
    const [payloadPart, sigPart] = token.split('.');
    const tamperedSig = sigPart.slice(0, -2) + (sigPart.endsWith('aa') ? 'bb' : 'aa');
    expect(verifyEmailApprovalToken(`${payloadPart}.${tamperedSig}`)).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });
  });

  it('renders full document details table and <details> anti-misclick collapsible approval buttons', () => {
    const summary: EmailApprovalDocumentSummary = {
      formType: 'custom',
      formId: sampleInput.formId,
      formLabel: '請購單',
      formNumber: 'PR-20261117-0088',
      caseNumber: 'PR-20261117-0088',
      status: 'pending_approval',
      version: 1,
      currentStepOrder: 2,
      currentStepLabel: '高階主管覆核（副總經理）',
      applicantEmployeeId: '99999999-8888-7777-6666-555555555555',
      applicantName: '賴昭宇',
      departmentName: '車輛開發部 (VD)',
      totalAmountText: 'NT$ 42,500',
      submittedAt: new Date('2026-11-17T02:00:00Z'),
      fields: [
        { label: '付款條件', value: '月結30天' },
        { label: '備註說明', value: '自駕小巴多感測器外參校正支架與線束採購' },
      ],
      tables: [
        {
          title: '請購項目',
          headers: [
            { label: '說明', align: 'left' },
            { label: '數量', align: 'right' },
            { label: '單價', align: 'right' },
            { label: '預估金額', align: 'right' },
          ],
          rows: [
            ['3D LiDAR 鋁合金支架組', '2', '14,500', '29,000'],
            ['車規防水航太接頭線束組', '3', '4,500', '13,500'],
          ],
          totalLabel: '合計',
          totalValue: 'NT$ 42,500',
        },
      ],
      steps: [
        {
          stepOrder: 1,
          stepLabel: '申請部門主管簽核',
          approverId: '99999999-8888-7777-6666-555555555555',
          approverName: '賴昭宇',
          status: 'approved',
          isCurrent: false,
          comment: null,
          actedAt: new Date(),
        },
        {
          stepOrder: 2,
          stepLabel: '高階主管覆核（副總經理）',
          approverId: sampleInput.approverEmployeeId,
          approverName: '沈大維',
          status: 'pending',
          isCurrent: true,
          comment: null,
          actedAt: null,
        },
      ],
      detailUrl: 'http://localhost:3001/f/_/11111111-2222-3333-4444-555555555555',
    };

    const rendered = renderEmailDocumentAndActions(summary, {
      appOrigin: 'http://localhost:3001',
      recipientEmployeeId: sampleInput.approverEmployeeId,
      includeApprovalActions: true,
    });

    // Document details HTML contains fields, line items table, and approval steps
    expect(rendered.documentDetailsHtml).toContain('單據欄位明細');
    expect(rendered.documentDetailsHtml).toContain('月結30天');
    expect(rendered.documentDetailsHtml).toContain('3D LiDAR 鋁合金支架組');
    expect(rendered.documentDetailsHtml).toContain('車規防水航太接頭線束組');
    expect(rendered.documentDetailsHtml).toContain('NT$ 42,500');
    expect(rendered.documentDetailsHtml).toContain('簽核流程進度');

    // Direct in-email approval buttons without icons or broken <details> tags
    expect(rendered.approvalActionsHtml).not.toContain('點此展開');
    expect(rendered.approvalActionsHtml).not.toContain('雙重防誤觸保護機制');
    expect(rendered.approvalActionsHtml).not.toContain('onclick=');
    expect(rendered.approvalActionsHtml).not.toContain('<details');
    expect(rendered.approvalActionsHtml).toContain('準許簽核');
    expect(rendered.approvalActionsHtml).toContain('簽核退回');
    expect(rendered.approveUrl).toContain('/email-approval?token=');
    expect(rendered.approveUrl).toContain('&intent=approve');
    expect(rendered.returnUrl).toContain('&intent=return');

    const urls = buildEmailApprovalUrls('http://localhost:3001', sampleInput);
    expect(urls.approveUrl).toContain('intent=approve');
  });

  it('embeds documentDetailsHtml and approvalActionsHtml into approval_requested HTML template WITHOUT double-escaping tags while still escaping user text', () => {
    const travelSummary: EmailApprovalDocumentSummary = {
      formType: 'travel_expense',
      formId: sampleInput.formId,
      formLabel: '出差報告暨旅費報支單',
      formNumber: '20261209TR0001',
      caseNumber: '20261209TR0001',
      status: 'pending_approval',
      version: 1,
      currentStepOrder: 1,
      currentStepLabel: '預算負責人',
      applicantEmployeeId: '99999999-8888-7777-6666-555555555555',
      applicantName: '李盈萱 <script>alert(1)</script>',
      departmentName: '管理部 (AD)',
      totalAmountText: 'NT$ 2,378',
      submittedAt: new Date('2026-12-09T11:00:00Z'),
      fields: [
        { label: '預算來源', value: '管理部：呂孟耿（旅費｜115-AD-TR）' },
        { label: '出差事由', value: '客戶拜訪 <img src=x onerror=alert(9)>' },
      ],
      tables: [],
      steps: [
        {
          stepOrder: 1,
          stepLabel: '預算負責人',
          approverId: sampleInput.approverEmployeeId,
          approverName: '呂孟耿',
          status: 'pending',
          isCurrent: true,
          comment: null,
          actedAt: null,
        },
      ],
      detailUrl: 'http://localhost:3001/travel-expenses/11111111-2222-3333-4444-555555555555',
    };

    const rendered = renderEmailDocumentAndActions(travelSummary, {
      appOrigin: 'http://localhost:3001',
      recipientEmployeeId: sampleInput.approverEmployeeId,
      includeApprovalActions: true,
    });

    const approvalTpl = DEFAULT_EMAIL_TEMPLATES.find((t) => t.id === 'approval_requested')!;
    const fullEmailHtml = renderTemplateHtml(approvalTpl.bodyHtmlTemplate, {
      recipientName: '呂孟耿',
      applicantName: travelSummary.applicantName,
      departmentName: travelSummary.departmentName,
      formLabel: travelSummary.formLabel,
      caseNumber: travelSummary.caseNumber,
      stepLabel: travelSummary.currentStepLabel ?? '預算負責人',
      message: '出差報告暨旅費報支單 20261209TR0001 待您簽核',
      companyName: '圖靈駕馭股份有限公司 (TURING DRIVE)',
      documentDetailsHtml: rendered.documentDetailsHtml,
      approvalActionsHtml: rendered.approvalActionsHtml,
    });

    // 1. Structural HTML blocks MUST remain real HTML elements, NEVER escaped as &lt;div style=...
    expect(fullEmailHtml).not.toContain('&lt;div style=');
    expect(fullEmailHtml).not.toContain('&lt;table');
    expect(fullEmailHtml).not.toContain('&lt;a href=');
    expect(fullEmailHtml).not.toContain('{{documentDetailsHtml}}');
    expect(fullEmailHtml).not.toContain('{{approvalActionsHtml}}');

    // 2. Quick-approval buttons ("準許簽核" / "簽核退回") MUST exist as real clickable <a href="..."> links
    expect(fullEmailHtml).toContain('郵件直接簽核作業');
    expect(fullEmailHtml).toContain('準許簽核');
    expect(fullEmailHtml).toContain('簽核退回');
    expect(fullEmailHtml).toMatch(
      /<a\s+href="http:\/\/localhost:3001\/email-approval\?token=[^"]+&amp;intent=approve(?:&amp;[^"]*)?"/
    );
    expect(fullEmailHtml).toMatch(
      /<a\s+href="http:\/\/localhost:3001\/email-approval\?token=[^"]+&amp;intent=return(?:&amp;[^"]*)?"/
    );

    // 3. Untrusted user text inside plain variables AND inside field values MUST still be XSS-escaped!
    expect(fullEmailHtml).not.toContain('<script>alert(1)</script>');
    expect(fullEmailHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(fullEmailHtml).not.toContain('<img src=x onerror=alert(9)>');
    expect(fullEmailHtml).toContain('&lt;img src=x onerror=alert(9)&gt;');

    // 4. Sample preview HTML in /admin/email-settings also renders real buttons without escaped <div
    const previewHtml = renderTemplateHtml(approvalTpl.bodyHtmlTemplate, {
      recipientName: '沈大維',
      applicantName: '阮振瑋',
      departmentName: '自動駕駛系統部 (ADS)',
      formLabel: '公出差旅申請單',
      caseNumber: '20261117BT0001',
      stepLabel: '第 2 關：高階主管覆核',
      message: '待您簽核',
      companyName: 'TURING DRIVE',
      documentDetailsHtml: SAMPLE_DOCUMENT_DETAILS_HTML,
      approvalActionsHtml: SAMPLE_APPROVAL_ACTIONS_HTML,
    });
    expect(previewHtml).not.toContain('&lt;div style=');
    expect(previewHtml).toContain('<a href="#preview-approve"');
    expect(previewHtml).toContain('<a href="#preview-return"');
  });
});
