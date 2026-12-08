import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

function loadDotEnvFiles(): void {
  for (const file of ['.env.local', '.env']) {
    const full = resolve(process.cwd(), file);
    if (!existsSync(full)) continue;
    for (const line of readFileSync(full, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

loadDotEnvFiles();

import { fieldText, SubmissionFields } from '@/app/f/submission-fields';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  actionLabel,
  classifySystemOp,
  entityTypeLabel,
  roleLabel,
  summarizeSystemOp,
} from '@/lib/admin/system-logs/queries';
import { resolveLauncherHref } from '@/lib/ai-chat/launcher-events';
import {
  announcementAudienceLabel,
  announcementCategoryLabel,
  formatAnnouncementDetailSubtitle,
  formatAnnouncementListMeta,
  formatAttachmentScanStatusLabel,
} from '@/lib/announcements/labels';
import {
  formatAssetTransferTypeLabel,
  formatAssetTransferTypesLabel,
} from '@/lib/asset-transfers/constants';
import { PERSONA_EMAILS, getDevPersonaEmail } from '@/lib/auth/dev-persona-emails';
import { DEV_PERSONAS } from '@/lib/auth/dev-personas';
import { ensureStageTestAccounts } from '@/lib/auth/ensure-stage-test-accounts';
import { permissionsForRoles } from '@/lib/authz/access';
import type { FieldDef, FormSchema } from '@/lib/custom-forms/schema';
import { computeDashboardTaskMetrics } from '@/lib/dashboard/metrics';
import { getDb } from '@/lib/db';
import { canExecuteSealWorkbench } from '@/lib/seal-fulfillment/service';
import { formatTaipeiDateTime } from '@/lib/taipei-date';

const ROOT = process.cwd();
const readRel = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.next' || entry === '__tests__') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectSourceFiles(full, acc);
    } else if (
      (entry.endsWith('.ts') || entry.endsWith('.tsx')) &&
      !entry.endsWith('.test.ts') &&
      !entry.endsWith('.test.tsx') &&
      !entry.endsWith('.spec.ts')
    ) {
      acc.push(full);
    }
  }
  return acc;
}

describe('Round 2 Batch B5 Re-Audit — 輕微等級問題二次深度複查加固驗證（7 題 × 3 新情境 = 21 測試情境）', () => {
  // =========================================================================
  // 1. ISS-099 Re-Audit: 系統日誌包裝函式實體類型、摘要內嵌列舉與 SQL 分類條件加固
  // =========================================================================
  describe('ISS-099 Re-Audit: 系統日誌包裝函式實體類型、摘要欄位中文化與 SQL 覆蓋對帳', () => {
    it('Re-Audit Scenario 1: 包裝函式 audit(...) 與樣板字串寫入之真實 entity_type 及 action 100% 命中繁中映射（零英文回退）', () => {
      // org/service.ts、form-builder/service.ts、access-roles/service.ts、signatures、attachments 實際寫入之 entityType
      const realEntityTypes = [
        'org_level',
        'department',
        'job_role',
        'employee_group',
        'approval_delegation',
        'filing_agent',
        'attachment',
        'attachment_seal_placement',
        'seal_task',
        'purchase_request',
        'purchase_order',
        'acceptance',
        'expense_request',
        'expense_claim',
        'employee_reimbursement',
        'vendor_payment',
        'withholding_settlement',
        'travel_expense',
        'contract_seal',
        'invoice_seal',
        'general_seal',
        'asset_transfer',
      ];
      for (const et of realEntityTypes) {
        const translated = entityTypeLabel(et);
        expect(translated, `entityType "${et}" 不應回退英文原碼`).not.toBe(et);
        expect(translated).toMatch(/[\u4e00-\u9fff]/);
      }

      // 掃描 org/service.ts、form-builder/service.ts、access-roles/service.ts 內所有 audit(...) 呼叫之 action 字面量
      const wrapperFiles = [
        'src/lib/admin/org/service.ts',
        'src/lib/form-builder/service.ts',
        'src/lib/admin/access-roles/service.ts',
      ];
      const auditCallActionRe = /\baudit\s*\([^;]*?'([a-z][a-z0-9_]*\.[a-zA-Z0-9_.]+)'/g;
      const discoveredWrapperActions = new Set<string>();
      for (const rel of wrapperFiles) {
        const src = readRel(rel);
        for (const match of src.matchAll(auditCallActionRe)) {
          discoveredWrapperActions.add(match[1]);
        }
      }
      expect(discoveredWrapperActions.size).toBeGreaterThanOrEqual(20);
      for (const act of discoveredWrapperActions) {
        const label = actionLabel(act);
        expect(label, `wrapper audit action "${act}" 未命中中文翻譯`).not.toBe(act);
        expect(label).toMatch(/[\u4e00-\u9fff]/);
      }

      // 樣板字串 `${FORM}.withdrawn`、`${FORM}.applied` 覆蓋所有內建與自訂表單
      for (const formKey of [
        'custom',
        'asset_transfer',
        'contract_seal',
        'invoice_seal',
        'general_seal',
      ]) {
        expect(actionLabel(`${formKey}.withdrawn`)).toContain('撤回表單申請');
        expect(actionLabel(`${formKey}.applied`)).toContain('核准後寫入清冊');
      }
    });

    it('Re-Audit Scenario 2: summarizeSystemOp 摘要內嵌規章分類、職務代碼、員工異動欄位與多角色標籤全面中文化', () => {
      const baseRow = {
        id: 1,
        occurred_at: new Date('2026-12-08T02:00:00Z'),
        entity_id: '00000000-0000-0000-0000-000000000001',
        actor_id: null,
        actor_name: '吳旭東',
        actor_code: '0065',
        actor_dept: '管理部',
        announcement_title: null,
        survey_title: null,
        form_name: null,
        form_key: null,
        regulation_title: null,
        target_emp_name: '汪怡伶',
        target_emp_code: '0075',
        target_dept_name: null,
      };

      // 1) 公司規章 details.category = 'hr' (舊版簡碼) 與 'hr_attendance' (正式鍵值) -> 皆轉為中文，不露出［hr］或［hr_attendance］
      const regSummary = summarizeSystemOp({
        ...baseRow,
        action: 'company_regulation.update',
        entity_type: 'company_regulation',
        details: { title: '出勤與休假管理辦法', category: 'hr' },
      });
      expect(regSummary.targetTitle).toBe('規章：［人事與差勤］出勤與休假管理辦法');
      expect(regSummary.targetTitle).not.toContain('[hr]');
      expect(regSummary.targetTitle).not.toContain('［hr］');

      const canonicalRegSummary = summarizeSystemOp({
        ...baseRow,
        action: 'company_regulation.create',
        entity_type: 'company_regulation',
        details: { title: '國內外出差旅費報支辦法', category: 'hr_attendance' },
      });
      expect(canonicalRegSummary.targetTitle).toBe('規章：［出勤與差旅］國內外出差旅費報支辦法');

      // 2) 組織職務指派 details.code = 'general_affairs' -> 轉為「總務」，不露出 general_affairs
      const jobRoleSummary = summarizeSystemOp({
        ...baseRow,
        action: 'org.job_role.holder_added',
        entity_type: 'job_role',
        details: { code: 'general_affairs', employeeId: 'emp-1' },
      });
      expect(jobRoleSummary.targetTitle).toBe('組織設定：總務');
      expect(jobRoleSummary.summary).toBe('指派職務持有人');

      // 3) 簽核代理設定與代填經辦無 details.name/code -> 回退實體中文名，不露出 approval_delegation / filing_agent
      const delegationSummary = summarizeSystemOp({
        ...baseRow,
        action: 'org.delegation.created',
        entity_type: 'approval_delegation',
        details: { principalEmployeeId: 'p1', delegateEmployeeId: 'p2' },
      });
      expect(delegationSummary.targetTitle).toBe('組織設定：簽核代理設定');

      const filingAgentSummary = summarizeSystemOp({
        ...baseRow,
        action: 'org.filing_agent.created',
        entity_type: 'filing_agent',
        details: { agentEmployeeId: 'p3' },
      });
      expect(filingAgentSummary.targetTitle).toBe('組織設定：代填經辦設定');

      // 4) 員工資料修改 details.changes 欄位鍵名中文化
      const empUpdateSummary = summarizeSystemOp({
        ...baseRow,
        action: 'employee.updated',
        entity_type: 'employee',
        details: {
          changes: [
            { field: 'departmentId', from: '產品部', to: '管理部' },
            { field: 'googleEmail', from: 'old@turing-drive.com', to: 'ellen@turing-drive.com' },
            { field: 'title', from: '專員', to: '資深專員' },
          ],
        },
      });
      expect(empUpdateSummary.summary).toContain('所屬部門: 產品部 → 管理部');
      expect(empUpdateSummary.summary).toContain('Google 信箱:');
      expect(empUpdateSummary.summary).toContain('職稱: 專員 → 資深專員');
      expect(empUpdateSummary.summary).not.toContain('departmentId');
      expect(empUpdateSummary.summary).not.toContain('googleEmail');

      // 5) roleLabel 涵蓋複數／簽核系統角色
      expect(roleLabel('seal_custodian')).toBe('用印負責人');
      expect(roleLabel('general_affairs')).toBe('總務');
      expect(roleLabel('general_manager')).toBe('總經理');
      expect(roleLabel('chairman')).toBe('董事長');
    });

    it('Re-Audit Scenario 3: listSystemOperationAuditLogs SQL 篩選涵蓋 seal_task / attachment / staged 且部門 JOIN 相容雙實體碼', () => {
      const queriesSrc = readRel('src/lib/admin/system-logs/queries.ts');
      // master 與 all 兩個 SQL 分支都必須包含 seal_task.%、attachment.%、staged.%
      expect(queriesSrc.match(/ae\.action like 'seal_task\.%'/g)?.length).toBe(2);
      expect(queriesSrc.match(/ae\.action like 'attachment\.%'/g)?.length).toBe(2);
      expect(queriesSrc.match(/ae\.action like 'staged\.%'/g)?.length).toBe(2);
      expect(queriesSrc).toContain("ae.entity_type in ('department', 'org_department')");

      // classifySystemOp 分類對齊
      expect(classifySystemOp('seal_task.draft_placements_saved')).toEqual({
        category: 'master',
        categoryLabel: '系統與主檔設定',
      });
      expect(classifySystemOp('attachment.confirm_despite_reminder')).toEqual({
        category: 'master',
        categoryLabel: '系統與主檔設定',
      });

      // UI 分頁徽章樣式同步支援 employee.roles_changed
      const pageSrc = readRel('src/app/admin/system-logs/page.tsx');
      expect(pageSrc).toContain(
        "action === 'employee.role_changed' || action === 'employee.roles_changed'"
      );
    });
  });

  // =========================================================================
  // 2. ISS-090 Re-Audit: 員工前台公告受眾、附件掃毒狀態與擴充分類全面中文化
  // =========================================================================
  describe('ISS-090 Re-Audit: 員工前台公告總覽受眾、附件掃毒狀態與擴充分類碼中文化', () => {
    it('Re-Audit Scenario 1: /announcements 前台頁面消除硬編碼英文 Dept (N) / Members (N)，且受眾標籤支援多語系與空值防禦', () => {
      const frontPageSrc = readRel('src/app/announcements/page.tsx');
      expect(frontPageSrc).not.toContain('`Dept (');
      expect(frontPageSrc).not.toContain('`Members (');
      expect(frontPageSrc).toContain('announcementAudienceLabel(a, locale)');

      expect(
        announcementAudienceLabel(
          { audienceType: 'department', audienceDepartmentIds: ['d1', 'd2', 'd3'] },
          'zh-TW'
        )
      ).toBe('部門 3 個');
      expect(
        announcementAudienceLabel(
          { audienceType: 'employee', audienceEmployeeIds: ['e1', 'e2'] },
          'zh-TW'
        )
      ).toBe('員工 2 人');
      expect(
        announcementAudienceLabel(
          { audienceType: 'department', audienceDepartmentIds: null },
          'zh-TW'
        )
      ).toBe('部門 0 個');
      expect(
        announcementAudienceLabel(
          { audienceType: 'department', audienceDepartmentIds: ['d1', 'd2'] },
          'en'
        )
      ).toBe('Departments (2)');
    });

    it('Re-Audit Scenario 2: 公告附件掃毒狀態 formatAttachmentScanStatusLabel 全面中文化且前台雙元件零裸露原始 scanStatus', () => {
      expect(formatAttachmentScanStatusLabel('pending')).toBe('掃描佇列中');
      expect(formatAttachmentScanStatusLabel('SCANNING')).toBe('病毒掃描中');
      expect(formatAttachmentScanStatusLabel('infected')).toBe('檢出威脅（已隔離）');
      expect(formatAttachmentScanStatusLabel('quarantined')).toBe('已隔離');
      expect(formatAttachmentScanStatusLabel('failed')).toBe('掃描失敗');
      expect(formatAttachmentScanStatusLabel('error')).toBe('掃描異常');
      expect(formatAttachmentScanStatusLabel('clean')).toBe('掃描通過');
      expect(formatAttachmentScanStatusLabel('unscanned')).toBe('未掃描');
      expect(formatAttachmentScanStatusLabel('')).toBe('未知狀態');

      const gridSrc = readRel('src/app/announcements/announcements-expandable-grid.tsx');
      const filesSrc = readRel('src/app/announcements/announcement-files.tsx');
      expect(gridSrc).toContain('formatAttachmentScanStatusLabel(f.scanStatus)');
      expect(gridSrc).not.toContain('({f.scanStatus})');
      expect(filesSrc).toContain('formatAttachmentScanStatusLabel(f.scanStatus)');
      expect(filesSrc).not.toContain('（{f.scanStatus}）');
    });

    it('Re-Audit Scenario 3: 擴充分類鍵（security / event）與排程置頂／過期重要／撤下一般複合狀態零英文殘留', () => {
      expect(announcementCategoryLabel('security')).toBe('資訊安全');
      expect(announcementCategoryLabel('event')).toBe('活動福委');

      expect(formatAnnouncementListMeta({ status: 'scheduled', priority: 'urgent' })).toBe(
        '預約發布 · 緊急'
      );
      expect(formatAnnouncementListMeta({ status: 'expired', priority: 'important' })).toBe(
        '已過期 · 重要'
      );
      expect(formatAnnouncementListMeta({ status: 'withdrawn', priority: 'normal' })).toBe(
        '已撤下'
      );

      const subtitle = formatAnnouncementDetailSubtitle({
        category: 'event',
        status: 'scheduled',
        priority: 'urgent',
        pinned: true,
        audienceType: 'department',
        audienceDepartmentIds: ['d1', 'd2'],
      });
      expect(subtitle).toBe('活動福委 · 預約發布 · 緊急 · 置頂 · 受眾：部門 2 個');
      expect(subtitle).not.toMatch(/[a-zA-Z]/);
    });
  });

  // =========================================================================
  // 3. ISS-086 Re-Audit: 資產異動歷史別名、大小寫正規化與自訂表單通用渲染器回退
  // =========================================================================
  describe('ISS-086 Re-Audit: 資產異動歷史別名正規化與自訂表單明細頁／通用欄位渲染中文化', () => {
    it('Re-Audit Scenario 1: 大小寫混排、前後空白、擴充歷史別名與中英混排去重均精準輸出繁體中文', () => {
      expect(formatAssetTransferTypeLabel('CUSTODIAN_CHANGE')).toBe('保管人異動');
      expect(formatAssetTransferTypeLabel('  Scrap  ')).toBe('報廢');
      expect(formatAssetTransferTypeLabel('department_change')).toBe('保管部門異動');
      expect(formatAssetTransferTypeLabel('return_from_loan')).toBe('借出歸還');
      expect(formatAssetTransferTypeLabel('disposal')).toBe('報廢處分');
      expect(formatAssetTransferTypeLabel('donate')).toBe('捐贈');
      expect(formatAssetTransferTypeLabel('loss')).toBe('遺失報損');

      // 中英混排陣列或逗號字串應自動正規化並去重為單一中文標籤
      expect(
        formatAssetTransferTypesLabel(['custodian_change', '保管人異動', 'SCRAP', ' location_change '])
      ).toBe('保管人異動、報廢、放置位置異動');
      expect(formatAssetTransferTypesLabel('CUSTODIAN_CHANGE, borrow，lend')).toBe(
        '保管人異動、借入、借出'
      );
    });

    it('Re-Audit Scenario 2: 自訂表單通用欄位渲染器 SubmissionFields / fieldText 遇升版前舊版異動代碼自動轉中文且不干擾一般選項', () => {
      const legacySelectField: FieldDef = {
        id: 'reason',
        label: '異動原因',
        type: 'select',
        required: true,
        help: '',
        width: 4,
        showInHeader: false,
        options: [{ value: 'other', label: '其他' }],
      };
      const legacyCheckboxesField: FieldDef = {
        id: 'transferTypes',
        label: '異動說明',
        type: 'checkboxes',
        required: true,
        help: '',
        width: 4,
        showInHeader: false,
        minSelected: 1,
        maxSelected: null,
        options: [{ value: 'other', label: '其他' }],
      };

      // 舊單儲存之 custodian_change / location_change / borrow 不在當前簡化 options 內，仍能回退為正體中文
      expect(fieldText(legacySelectField, 'custodian_change', {})).toBe('保管人異動');
      expect(
        fieldText(legacyCheckboxesField, ['custodian_change', 'location_change', 'other'], {})
      ).toBe('保管人異動、放置位置異動、其他');

      // 非資產欄位之未知自訂值維持原樣輸出，不受污染
      expect(fieldText(legacySelectField, 'CUSTOM_NON_ASSET_OPT', {})).toBe('CUSTOM_NON_ASSET_OPT');

      // 完整表格渲染 HTML 亦零殘留 custodian_change / borrow
      const schema: FormSchema = {
        version: 1,
        sections: [
          {
            id: 'sec1',
            title: '異動明細',
            description: '',
            fields: [
              {
                id: 'items',
                label: '資產清單',
                type: 'table',
                required: true,
                help: '',
                width: 4,
                showInHeader: false,
                minRows: 1,
                maxRows: 10,
                totalColumn: null,
                columns: [
                  {
                    id: 'reason',
                    label: '異動原因',
                    type: 'select',
                    required: true,
                    options: [{ value: 'other', label: '其他' }],
                  },
                ],
              },
            ],
          },
        ],
      };
      const html = renderToStaticMarkup(
        React.createElement(SubmissionFields, {
          schema,
          data: {
            items: {
              rows: [{ reason: 'custodian_change' }, { reason: 'borrow' }],
            },
          },
          labels: {},
        })
      );
      expect(html).toContain('保管人異動');
      expect(html).toContain('借入');
      expect(html).not.toContain('custodian_change');
      expect(html).not.toContain('>borrow<');
    });

    it('Re-Audit Scenario 3: 自訂單據頁 /f/[key]/[id] 與標準資產異動單頁 /asset-transfers/[id] 統一接線 formatAssetTransferTypeLabel', () => {
      const customDetailSrc = readRel('src/app/f/[key]/[id]/page.tsx');
      const legacyDetailSrc = readRel('src/app/asset-transfers/[id]/page.tsx');

      expect(customDetailSrc).toContain('formatAssetTransferTypeLabel(l.reason)');
      expect(customDetailSrc).not.toContain('ASSET_TRANSFER_TYPE_LABELS[l.reason');

      expect(legacyDetailSrc).toContain('formatAssetTransferTypeLabel(t)');
      expect(legacyDetailSrc).not.toContain('ASSET_TRANSFER_TYPE_LABELS[t');
    });
  });

  // =========================================================================
  // 4. ISS-076 Re-Audit: 功能開關連動、側欄 AppShell 同源對齊與異常數值韌性
  // =========================================================================
  describe('ISS-076 Re-Audit: 功能授權開關關閉時首頁與側欄待辦總計同源歸零且零死連結', () => {
    it('Re-Audit Scenario 1: 功能授權開關關閉時 computeDashboardTaskMetrics 自動排除已關閉模組待辦並降級導向有效路由', () => {
      const metrics = computeDashboardTaskMetrics({
        pendingQueueLength: 0,
        returnedCount: 0,
        myInProgressCount: 0,
        canExecuteSeals: true,
        taskCounts: {
          pendingApprovals: 0,
          returnedForms: 0,
          approvalsAndReturned: 2, // 舊快取含已關閉模組單據
          pendingSealTasks: 3,
          assetHandovers: 4,
          budgetTasks: 2,
          pendingSurveys: 5,
          total: 16,
        },
        featureFlags: {
          seal_request_module: false,
          asset_management_module: false,
          budget_management_platform: true,
          company_info_hub: false,
        },
      });

      expect(metrics.pendingApprovalCount).toBe(0);
      // 僅保留尚開啟之 budget_management_platform (2 項)，其餘已關閉模組不顯示膠囊亦不計入總數
      expect(metrics.otherTaskBreakdown).toEqual([
        { key: 'budget', label: '待填年度預算', count: 2, href: '/my-tasks/budget' },
      ]);
      expect(metrics.otherTaskCount).toBe(2);
      expect(metrics.totalTodoCount).toBe(2);
      expect(metrics.primaryTodoHref).toBe('/my-tasks/budget');
    });

    it('Re-Audit Scenario 2: AppShell 側欄總待辦徽章同時檢核 flags.seal_request_module && canExecuteSeals，與首頁 100% 對齊', () => {
      const appShellSrc = readRel('src/app/components/app-shell.tsx');
      expect(appShellSrc).toContain(
        'flags.seal_request_module && canExecuteSeals ? (rawCounts.pendingSealTasks ?? 0) : 0'
      );

      // 當無用印權限或關閉用印模組時，首頁 metrics 與 AppShell 公式得出完全相同的 total
      const rawCounts = {
        approvalsAndReturned: 1,
        pendingSealTasks: 4,
        budgetTasks: 2,
        assetHandovers: 0,
        pendingSurveys: 1,
        total: 8,
      };
      const dashboardNonCustodian = computeDashboardTaskMetrics({
        pendingQueueLength: 1,
        returnedCount: 0,
        myInProgressCount: 0,
        canExecuteSeals: false,
        taskCounts: rawCounts,
      });
      const appShellNonCustodianTotal =
        rawCounts.approvalsAndReturned +
        0 + // canExecuteSeals === false
        rawCounts.budgetTasks +
        rawCounts.assetHandovers +
        rawCounts.pendingSurveys;
      expect(dashboardNonCustodian.totalTodoCount).toBe(appShellNonCustodianTotal);
      expect(dashboardNonCustodian.totalTodoCount).toBe(4);
    });

    it('Re-Audit Scenario 3: /dashboard/page.tsx 依功能開關隱藏關閉模組公告／財會連結且 metrics 防禦負數與 NaN 輸入', () => {
      const dashboardSrc = readRel('src/app/dashboard/page.tsx');
      expect(dashboardSrc).toContain('const featureFlags = await getSystemFeatureFlags()');
      expect(dashboardSrc).toContain('resolveFeatureFlagForPath(l.href)');
      expect(dashboardSrc).toContain("featureFlags.company_info_hub ? '未讀通知與公告' : '未讀通知'");
      // 首頁公告僅取 published，不混入 scheduled 或 expired
      expect(dashboardSrc).toContain(".filter((a) => a.status === 'published')");
      expect(dashboardSrc).not.toContain("a.status === 'scheduled'");

      // 極端負數、NaN 與浮點數防禦
      const safeMetrics = computeDashboardTaskMetrics({
        pendingQueueLength: -5,
        returnedCount: Number.NaN,
        myInProgressCount: -2.9,
        canExecuteSeals: true,
        taskCounts: {
          approvalsAndReturned: -10,
          pendingSealTasks: -3,
          assetHandovers: Number.NaN,
          budgetTasks: 0,
          pendingSurveys: -1,
          total: -14,
        },
      });
      expect(safeMetrics.pendingApprovalCount).toBe(0);
      expect(safeMetrics.returnedCount).toBe(0);
      expect(safeMetrics.myInProgressCount).toBe(0);
      expect(safeMetrics.otherTaskCount).toBe(0);
      expect(safeMetrics.totalTodoCount).toBe(0);
      expect(safeMetrics.primaryTodoHref).toBe('/applications');
    });
  });

  // =========================================================================
  // 5. ISS-088 Re-Audit: 通知中心 Open Redirect 防護、按鈕 try/finally 復原與分頁夾擠
  // =========================================================================
  describe('ISS-088 Re-Audit: 個人通知中心惡意路徑攔截、非同步錯誤復原與分頁超界夾擠', () => {
    it('Re-Audit Scenario 1: resolveLauncherHref 嚴格攔截協定相對路徑 (//evil.com) 與路徑穿越 (/../admin)，回退安全路由', () => {
      // 惡意內嵌路徑不可造成 Open Redirect 或目錄穿越
      expect(
        resolveLauncherHref('unknown_type', '', '請點擊檢視詳情 (//evil.com/phish)')
      ).toBe('/notifications');
      expect(
        resolveLauncherHref('unknown_type', '', '異常路徑（/../admin/accounts）')
      ).toBe('/notifications');
      expect(
        resolveLauncherHref('unknown_type', '', '反斜線路徑 (/\\evil.com)')
      ).toBe('/notifications');

      // 合法內嵌路徑與標準表單／專項通知維持精準導向
      expect(
        resolveLauncherHref(
          'contract_seal',
          'form-1',
          '合約用印單已核准，請前往蓋章（/seal-workbench/task-abc-123）'
        )
      ).toBe('/seal-workbench/task-abc-123');
      expect(resolveLauncherHref('company_regulation', 'reg-88')).toBe('/regulations/reg-88');
      expect(resolveLauncherHref('budget_analysis', '')).toBe('/budget-codes/analysis');
    });

    it('Re-Audit Scenario 2: MarkReadButton 與 MarkAllReadButton 具備 try/finally 錯誤復原鎖與 WAI-ARIA aria-describedby 單號關聯（零重複字串）', () => {
      const actionsSrc = readRel('src/app/notifications/notification-actions.tsx');
      // 兩個按鈕都必須有 if (busy) return 與 try / finally { setBusy(false); }
      expect(actionsSrc.match(/if \(busy\) return;/g)?.length).toBe(2);
      expect(actionsSrc.match(/finally \{\s*setBusy\(false\);\s*\}/g)?.length).toBe(2);
      expect(actionsSrc).toContain('aria-describedby={describedById}');

      const pageSrc = readRel('src/app/notifications/page.tsx');
      expect(pageSrc).toContain('id={`notif-case-${n.id}`}');
      expect(pageSrc).toContain('<MarkReadButton notificationId={n.id} describedById={`notif-case-${n.id}`} />');
    });

    it('Re-Audit Scenario 3: getMyNotificationsPage 面對超界頁碼、負數頁碼與超大 pageSize 自動安全夾擠（Clamping）', async () => {
      const currentEmpMod = await import('@/lib/auth/current-employee');
      const spy = vi.spyOn(currentEmpMod, 'getCurrentEmployee');

      // 未登入時安全回傳空分頁且 pageSize 被夾擠於 10..100
      spy.mockResolvedValueOnce(null);
      const { getMyNotificationsPage } = await import('@/lib/notifications/queries');
      const unauthHigh = await getMyNotificationsPage({ page: 999, pageSize: 5000 });
      expect(unauthHigh).toEqual({
        items: [],
        totalCount: 0,
        unreadCount: 0,
        page: 1,
        pageSize: 100,
        totalPages: 1,
      });

      spy.mockResolvedValueOnce(null);
      const unauthLow = await getMyNotificationsPage({ page: -7, pageSize: -20 });
      expect(unauthLow.page).toBe(1);
      expect(unauthLow.pageSize).toBe(10);

      // 已登入（實庫 0017 阮振瑋）傳入超界頁碼 page=9999 時，回傳之 page 必被夾擠至 <= totalPages 且 >= 1
      const db = getDb();
      const [emp] = await db.execute<{
        id: string;
        employee_code: string;
        name: string;
        department_id: string;
      }>(sql`select id, employee_code, name, department_id from employees where employee_code = '0017' limit 1`);
      if (emp) {
        spy.mockResolvedValueOnce({
          id: emp.id,
          employeeCode: emp.employee_code,
          name: emp.name,
          email: 'wayne@turing-drive.com',
          departmentId: emp.department_id,
          departmentCode: 'ADS',
          departmentName: '自動駕駛系統部',
          title: '工程經理',
          role: 'staff',
          roles: ['staff'],
          permissions: [],
          isGeneralManager: false,
          isChairman: false,
          sessionId: 'test-sess-0017',
          authenticatedAt: new Date(),
        });
        const clamped = await getMyNotificationsPage({ page: 9999, pageSize: 15 });
        expect(clamped.page).toBeGreaterThanOrEqual(1);
        expect(clamped.page).toBeLessThanOrEqual(clamped.totalPages);
        expect(clamped.page).toBe(clamped.totalPages);
      }

      spy.mockRestore();
    });
  });

  // =========================================================================
  // 6. ISS-091 Re-Audit: 午夜 24:xx 邊界與全站 'use client' 日期格式化清零守護
  // =========================================================================
  describe('ISS-091 Re-Audit: formatTaipeiDateTime 午夜邊界與全站客戶端元件日期水合零殘留守護', () => {
    it('Re-Audit Scenario 1: formatTaipeiDateTime 全部 5 種樣式在台北午夜 00:00:05、跨年與空值／非法日期下 100% 決定性 ASCII 輸出', () => {
      // UTC 2026-12-31T16:00:05.000Z === 台北 2027-01-01 00:00:05（驗證跨年與午夜不輸出 24:00:05）
      const midnightIso = '2026-12-31T16:00:05.000Z';
      expect(formatTaipeiDateTime(midnightIso, 'datetime')).toBe('2027-01-01 00:00:05');
      expect(formatTaipeiDateTime(midnightIso, 'minute')).toBe('2027-01-01 00:00');
      expect(formatTaipeiDateTime(midnightIso, 'date')).toBe('2027-01-01');
      expect(formatTaipeiDateTime(midnightIso, 'short')).toBe('01/01 00:00');
      expect(formatTaipeiDateTime(midnightIso, 'time')).toBe('00:00:05');

      // null / undefined / 空字串 / Invalid Date 安全回傳空字串
      expect(formatTaipeiDateTime(null, 'minute')).toBe('');
      expect(formatTaipeiDateTime(undefined, 'datetime')).toBe('');
      expect(formatTaipeiDateTime('', 'date')).toBe('');
      expect(formatTaipeiDateTime('not-a-valid-date', 'datetime')).toBe('');
    });

    it('Re-Audit Scenario 2: 二次複查修復之 9 處追蹤／盤點／簽核面板／共筆／設計器與單據元件全面改用 formatTaipeiDateTime', () => {
      const hardenedFiles = [
        'src/app/case-tracking/case-tracking-client.tsx',
        'src/app/assets/mine/inventory-confirm-client.tsx',
        'src/app/tools/ai-chat/submission-panel.tsx',
        'src/app/tools/project-assistant/project-live-coauthor.tsx',
        'src/app/admin/form-builder/[id]/designer.tsx',
        'src/app/admin/form-builder/page.tsx',
        'src/app/asset-transfers/[id]/page.tsx',
        'src/app/components/approval-timeline.tsx',
        'src/app/f/submission-list.tsx',
      ];
      for (const rel of hardenedFiles) {
        const src = readRel(rel);
        expect(src, `${rel} 應引用 formatTaipeiDateTime`).toContain('formatTaipeiDateTime');
        expect(src, `${rel} 不應殘留 Intl.DateTimeFormat('zh-TW')`).not.toContain(
          "Intl.DateTimeFormat('zh-TW'"
        );
        expect(src, `${rel} 不應殘留對日期呼叫 toLocale(Date|Time)?String('zh-TW')`).not.toMatch(
          /(?:new Date\([^)]*\)|updatedAt|\bd\b)\.toLocale(?:Date|Time)?String\('zh-TW'/
        );
      }
    });

    it('Re-Audit Scenario 3: 全站 src/app 所有 "use client" 元件全域守護掃描 — 零處使用 Intl.DateTimeFormat("zh-TW") 或日期 toLocale*String("zh-TW")', () => {
      const appFiles = collectSourceFiles(join(ROOT, 'src/app'));
      const clientFiles = appFiles.filter((full) => {
        const head = readFileSync(full, 'utf8').slice(0, 120);
        return head.includes("'use client'") || head.includes('"use client"');
      });
      expect(clientFiles.length).toBeGreaterThanOrEqual(40);

      const offenders: string[] = [];
      for (const full of clientFiles) {
        const src = readFileSync(full, 'utf8');
        const hasZhDateTimeFormat = /Intl\.DateTimeFormat\(\s*['"]zh-TW['"]/.test(src);
        const hasZhDateToLocale =
          /new Date\([^)]*\)\.toLocale(?:Date|Time)?String\(\s*['"]zh-TW['"]/.test(src) ||
          /\.toLocale(?:Date|Time)String\(\s*['"]zh-TW['"]/.test(src);
        if (hasZhDateTimeFormat || hasZhDateToLocale) {
          offenders.push(full.replace(`${ROOT}/`, ''));
        }
      }
      expect(offenders).toEqual([]);
    });
  });

  // =========================================================================
  // 7. ISS-087 Re-Audit: 10 大測試人設全對帳、舊信箱衝突自癒與複數角色全鏈路實庫驗證
  // =========================================================================
  describe('ISS-087 Re-Audit: 10 大開發測試人設全對帳、舊信箱殘留自癒與 0075 用印／總務雙重授權實庫驗證', () => {
    it('Re-Audit Scenario 1: DEV_PERSONAS 10 大角色與 PERSONA_EMAILS 及 ensureStageTestAccounts 100% 一對一對齊', () => {
      expect(DEV_PERSONAS).toHaveLength(10);
      const ensureSrc = readRel('src/lib/auth/ensure-stage-test-accounts.ts');

      const seenCodes = new Set<string>();
      const seenEmails = new Set<string>();
      for (const persona of DEV_PERSONAS) {
        const email = getDevPersonaEmail(persona.id);
        expect(email, `persona "${persona.id}" 缺少信箱映射`).toBeTruthy();
        expect(email).toBe(PERSONA_EMAILS[persona.id]);
        expect(email).toMatch(/@turing-drive\.com$/);
        expect(seenCodes.has(persona.employeeCode)).toBe(false);
        expect(seenEmails.has(email!)).toBe(false);
        seenCodes.add(persona.employeeCode);
        seenEmails.add(email!);

        expect(ensureSrc).toContain(`'${persona.employeeCode}'`);
        expect(ensureSrc).toContain(`'${email}'`);
      }
    });

    it('Re-Audit Scenario 2: 模擬 0075 舊信箱殘留與 seal_custodian 被停用後，連續兩輪 ensureStageTestAccounts() 實庫自癒且零重複列', async () => {
      const db = getDb();

      // 模擬污染狀態：將 0075 信箱改為舊測試信箱、將 seal_custodian 標記為 active = false
      await db.execute(sql`
        update employees
        set google_email = 'legacy-ellen-stale@example.com'
        where employee_code = '0075'
      `);
      await db.execute(sql`
        update access_roles
        set active = false
        where code = 'seal_custodian'
      `);

      // 連續執行兩次驗證自癒與完全冪等
      await ensureStageTestAccounts();
      await ensureStageTestAccounts();

      const [ellen] = await db.execute<{
        google_email: string;
        role: string;
        access_enabled: boolean;
      }>(sql`
        select google_email, role, access_enabled
        from employees
        where employee_code = '0075'
        limit 1
      `);
      expect(ellen?.google_email).toBe('ellen@turing-drive.com');
      expect(ellen?.role).toBe('finance');
      expect(ellen?.access_enabled).toBe(true);

      const [sealRole] = await db.execute<{
        name: string;
        active: boolean;
        is_system: boolean;
        perms: string[];
      }>(sql`
        select
          ar.name,
          ar.active,
          ar.is_system,
          coalesce(array_agg(arp.permission order by arp.permission) filter (where arp.permission is not null), '{}') as perms
        from access_roles ar
        left join access_role_permissions arp on arp.role_id = ar.id
        where ar.code = 'seal_custodian'
        group by ar.id
      `);
      expect(sealRole?.name).toBe('用印管理員');
      expect(sealRole?.active).toBe(true);
      expect(sealRole?.is_system).toBe(true);
      expect(sealRole?.perms).toContain('seals.execute');
      expect(sealRole?.perms).not.toContain('forms.apply');
      expect(sealRole?.perms).not.toContain('accounts.manage');

      // employee_access_roles 不產生重複綁定列，且 0001 / 0002 不殘留 admin
      const roleBindings = await db.execute<{ role_code: string; cnt: number }>(sql`
        select ear.role_code, count(*)::int as cnt
        from employee_access_roles ear
        join employees e on e.id = ear.employee_id
        where e.employee_code = '0075'
        group by ear.role_code
        order by ear.role_code
      `);
      expect(roleBindings).toEqual([
        { role_code: 'finance', cnt: 1 },
        { role_code: 'seal_custodian', cnt: 1 },
      ]);

      const leakedExecAdmins = await db.execute<{ employee_code: string }>(sql`
        select e.employee_code
        from employee_access_roles ear
        join employees e on e.id = ear.employee_id
        where e.employee_code in ('0001', '0002') and ear.role_code = 'admin'
      `);
      expect(leakedExecAdmins).toHaveLength(0);
    });

    it('Re-Audit Scenario 3: 0075 汪怡伶實庫載入同時具備總務主要簽核職務、財會權限與用印工作台執行權（且無越權 admin）', async () => {
      const db = getDb();
      const [row] = await db.execute<{
        id: string;
        role: string;
        is_general_manager: boolean;
        is_chairman: boolean;
        roles: string[];
        db_perms: string[];
        is_primary_ga: boolean;
      }>(sql`
        select
          e.id,
          e.role,
          e.is_general_manager,
          e.is_chairman,
          coalesce(array_agg(distinct ear.role_code) filter (where ear.role_code is not null), '{}') as roles,
          coalesce(array_agg(distinct arp.permission) filter (where arp.permission is not null and ar.active = true), '{}') as db_perms,
          exists (
            select 1
            from employee_job_roles ejr
            join job_roles jr on jr.id = ejr.job_role_id
            where ejr.employee_id = e.id
              and jr.code = 'general_affairs'
              and jr.active = true
              and ejr.department_id is null
              and ejr.is_primary = true
          ) as is_primary_ga
        from employees e
        left join employee_access_roles ear on ear.employee_id = e.id
        left join access_roles ar on ar.code = ear.role_code
        left join access_role_permissions arp on arp.role_id = ar.id
        where e.employee_code = '0075'
        group by e.id
      `);

      expect(row).toBeDefined();
      expect(row.is_primary_ga).toBe(true);
      expect(row.is_general_manager).toBe(false);
      expect(row.is_chairman).toBe(false);
      expect(row.roles).toEqual(expect.arrayContaining(['finance', 'seal_custodian']));

      const effectivePerms = await permissionsForRoles(row.roles);
      expect(effectivePerms).toContain('seals.execute');
      expect(effectivePerms).toContain('finance.assets');
      expect(effectivePerms).toContain('forms.read_all');
      expect(effectivePerms).not.toContain('accounts.manage');
      expect(effectivePerms).not.toContain('org.access_roles');

      expect(
        canExecuteSealWorkbench({
          id: row.id,
          role: row.role,
          roles: row.roles,
          permissions: effectivePerms,
        })
      ).toBe(true);
    });
  });
});
