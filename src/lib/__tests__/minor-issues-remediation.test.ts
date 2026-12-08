import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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
import {
  ACTION_LABELS,
  ENTITY_TYPE_LABELS,
  actionLabel,
  entityTypeLabel,
} from '@/lib/admin/system-logs/queries';
import {
  ANNOUNCEMENT_CATEGORY_LABELS,
  ANNOUNCEMENT_PRIORITY_LABELS,
  ANNOUNCEMENT_STATUS_LABELS,
  formatAnnouncementDetailSubtitle,
  formatAnnouncementListMeta,
} from '@/lib/announcements/labels';
import {
  ASSET_TRANSFER_TYPE_LABELS,
  ASSET_TRANSFER_TYPES,
  formatAssetTransferTypeLabel,
  formatAssetTransferTypesLabel,
} from '@/lib/asset-transfers/constants';
import { resolveLauncherHref } from '@/lib/ai-chat/launcher-events';
import { getDevPersonaEmail } from '@/lib/auth/dev-persona-emails';
import { DEV_PERSONAS } from '@/lib/auth/dev-personas';
import { ensureStageTestAccounts } from '@/lib/auth/ensure-stage-test-accounts';
import { computeDashboardTaskMetrics } from '@/lib/dashboard/metrics';
import { getDb } from '@/lib/db';
import { canExecuteSealWorkbench } from '@/lib/seal-fulfillment/service';
import { RegulationVersionHistory } from '@/app/regulations/regulation-version-history';

const ROOT = process.cwd();
const readRel = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function collectProductionSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.next' || entry === '__tests__') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectProductionSourceFiles(full, acc);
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

describe('Round 2 Batch B5 — 輕微等級問題修復驗證（7 題 × 3 情境 = 21 測試情境）', () => {
  // =========================================================================
  // 1. ISS-099: 系統日誌 (/admin/system-logs) 稽核動作代碼與實體類型中文化
  // =========================================================================
  describe('ISS-099: 系統日誌稽核動作代碼與實體類型全面中文化', () => {
    it('Scenario 1: 回報之 7 項漏譯稽核動作與同家族組織／預算／盤點／掃毒攔截動作均輸出繁體中文標籤', () => {
      const requiredActions = [
        // 報告明確列出之 7 項漏譯代碼
        'org.department.moved',
        'org.job_role.holder_added',
        'org.job_role.holder_removed',
        'budget_code.dispatch_sent',
        'asset_inventory_line.custodian_confirmed',
        'asset_inventory_line.inspector_confirmed',
        'ai_draft.files_removed_all',
        // 同步補齊之同家族稽核動作代碼
        'org.department.activated',
        'org.department.deactivated',
        'org.job_role.primary_set',
        'org.job_role.activated',
        'org.job_role.deactivated',
        'org.group.activated',
        'org.group.deactivated',
        'org.group.members_set',
        'budget_code.enabled',
        'budget_code.disabled',
        'budget_code.import_scan_rejected',
        'employee.import_scan_rejected',
        'asset.import_scan_rejected',
      ];

      for (const code of requiredActions) {
        const label = actionLabel(code);
        expect(ACTION_LABELS[code], `ACTION_LABELS 應包含 ${code}`).toBeDefined();
        expect(label, `${code} 不得原樣輸出英文代碼`).not.toBe(code);
        expect(label, `${code} 應包含中文字元`).toMatch(/[\u4e00-\u9fff]/);
      }
    });

    it('Scenario 2: 全專案靜態掃描所有 recordAudit*({ action: "..." }) 字面量 100% 命中中文映射且無英文點分碼回退', () => {
      const files = collectProductionSourceFiles(join(ROOT, 'src'));
      const discoveredActions = new Set<string>();
      const auditCallRegex =
        /recordAudit(?:Event)?\s*\([\s\S]{0,260}?action\s*:\s*'([a-z][a-z0-9_]*\.[a-zA-Z0-9_.]+)'/g;

      for (const file of files) {
        const content = readFileSync(file, 'utf8');
        for (const match of content.matchAll(auditCallRegex)) {
          if (match[1]) discoveredActions.add(match[1]);
        }
      }

      expect(discoveredActions.size).toBeGreaterThan(80);

      const untranslated: string[] = [];
      for (const code of discoveredActions) {
        const label = actionLabel(code);
        if (label === code || !/[\u4e00-\u9fff]/.test(label)) {
          untranslated.push(code);
        }
      }
      expect(untranslated, `發現未中文化之稽核動作代碼: ${untranslated.join(', ')}`).toEqual([]);
    });

    it('Scenario 3: 實體類型備援標籤 entityTypeLabel 與系統操作查詢分類涵蓋全部後台稽核實體', () => {
      const entityTypes = [
        'org_department',
        'org_job_role',
        'org_group',
        'budget_code',
        'budget_code_import',
        'employee_import',
        'asset_import_batch',
        'asset_inventory_batch',
        'asset_inventory_line',
        'ai_application_draft',
        'system_feature_flags',
        'email_settings',
        'seal_fulfillment',
      ];

      for (const et of entityTypes) {
        const label = entityTypeLabel(et);
        expect(ENTITY_TYPE_LABELS[et], `ENTITY_TYPE_LABELS 應包含 ${et}`).toBeDefined();
        expect(label).not.toBe(et);
        expect(label).toMatch(/[\u4e00-\u9fff]/);
      }

      const queriesSrc = readRel('src/lib/admin/system-logs/queries.ts');
      expect(queriesSrc).toContain("'employee.import_scan_rejected'");
    });
  });

  // =========================================================================
  // 2. ISS-090: 公告管理後台清單、編輯頁與前台明細頁列舉值中文化
  // =========================================================================
  describe('ISS-090: 公告管理清單與編輯／明細頁副標題列舉值全面中文化', () => {
    it('Scenario 1: 後台公告列表狀態與優先級組合 formatAnnouncementListMeta 輸出純繁體中文', () => {
      expect(formatAnnouncementListMeta({ status: 'published', priority: 'important' })).toBe(
        '已發布 · 重要',
      );
      expect(formatAnnouncementListMeta({ status: 'published', priority: 'urgent' })).toBe(
        '已發布 · 緊急',
      );
      expect(formatAnnouncementListMeta({ status: 'scheduled', priority: 'normal' })).toBe(
        '預約發布',
      );
      expect(formatAnnouncementListMeta({ status: 'scheduled', priority: 'important' })).toBe(
        '預約發布 · 重要',
      );
      expect(formatAnnouncementListMeta({ status: 'withdrawn', priority: 'normal' })).toBe(
        '已撤下',
      );
      expect(formatAnnouncementListMeta({ status: 'draft', priority: 'important' })).toBe(
        '草稿 · 重要',
      );
      expect(formatAnnouncementListMeta({ status: 'expired', priority: 'urgent' })).toBe(
        '已過期 · 緊急',
      );
    });

    it('Scenario 2: 編輯頁與前台明細頁五維副標題 formatAnnouncementDetailSubtitle 涵蓋分類、狀態、優先級、置頂與三種受眾', () => {
      expect(
        formatAnnouncementDetailSubtitle({
          category: 'general',
          status: 'published',
          priority: 'important',
          pinned: true,
          audienceType: 'company',
        }),
      ).toBe('一般行政 · 已發布 · 重要 · 置頂 · 受眾：全公司');

      expect(
        formatAnnouncementDetailSubtitle({
          category: 'hr',
          status: 'scheduled',
          priority: 'urgent',
          pinned: false,
          audienceType: 'department',
          audienceDepartmentIds: ['d1', 'd2', 'd3'],
        }),
      ).toBe('人資福委 · 預約發布 · 緊急 · 受眾：部門 3 個');

      expect(
        formatAnnouncementDetailSubtitle({
          category: 'it',
          status: 'withdrawn',
          priority: 'normal',
          pinned: false,
          audienceType: 'employees',
          audienceEmployeeIds: ['e1', 'e2', 'e3', 'e4', 'e5'],
        }),
      ).toBe('資訊安全 · 已撤下 · 一般 · 受眾：員工 5 人');

      // 確認字典完整涵蓋 finance / facility / policy 等分類
      expect(ANNOUNCEMENT_CATEGORY_LABELS.finance).toBe('財會稅務');
      expect(ANNOUNCEMENT_CATEGORY_LABELS.facility).toBe('總務廠務');
      expect(ANNOUNCEMENT_CATEGORY_LABELS.policy).toBe('制度規章');
      expect(Object.keys(ANNOUNCEMENT_STATUS_LABELS)).toEqual(
        expect.arrayContaining(['draft', 'scheduled', 'published', 'expired', 'withdrawn']),
      );
      expect(Object.keys(ANNOUNCEMENT_PRIORITY_LABELS)).toEqual(
        expect.arrayContaining(['normal', 'important', 'urgent']),
      );
    });

    it('Scenario 3: 後台列表、後台編輯頁與員工明細頁均已接線中文化 helper 且無裸英文列舉插值', () => {
      const adminListSrc = readRel('src/app/admin/announcements/page.tsx');
      const adminEditSrc = readRel('src/app/admin/announcements/[id]/edit/page.tsx');
      const detailSrc = readRel('src/app/announcements/[id]/page.tsx');

      expect(adminListSrc).toContain('formatAnnouncementListMeta');
      expect(adminListSrc).not.toMatch(/\{STATUS_LABEL\[a\.status\][^}]*\}\s*·\s*\{a\.priority\}/);

      expect(adminEditSrc).toContain('formatAnnouncementDetailSubtitle(row)');
      expect(adminEditSrc).not.toMatch(/\{row\.category\}\s*·\s*\{row\.status\}/);

      expect(detailSrc).toContain('formatAnnouncementDetailSubtitle(row)');
      expect(detailSrc).not.toMatch(/\{row\.category\}\s*·\s*\{row\.status\}/);

      // 未知未來擴充碼安全回退不崩潰
      expect(formatAnnouncementListMeta({ status: 'custom_state', priority: 'custom_prio' })).toBe(
        'custom_state · custom_prio',
      );
    });
  });

  // =========================================================================
  // 3. ISS-086: 簽核追蹤 (/case-tracking)、AI 單據摘要與郵件簽核之資產異動類型中文化
  // =========================================================================
  describe('ISS-086: 資產異動申請單異動類型列舉代碼於案件追蹤與郵件簽核全面中文化', () => {
    it('Scenario 1: 單一與複數異動類型轉換涵蓋全部 8 種標準列舉碼與空白邊界', () => {
      for (const code of ASSET_TRANSFER_TYPES) {
        const label = formatAssetTransferTypeLabel(code);
        expect(label).toBe(ASSET_TRANSFER_TYPE_LABELS[code]);
        expect(label).toMatch(/[\u4e00-\u9fff]/);
      }

      expect(formatAssetTransferTypeLabel('custodian_change')).toBe('保管人異動');
      expect(formatAssetTransferTypeLabel('  borrow  ')).toBe('借入');
      expect(formatAssetTransferTypeLabel('scrap')).toBe('報廢');
      expect(formatAssetTransferTypeLabel(null)).toBe('');
      expect(formatAssetTransferTypesLabel(['custodian_change', 'location_change'])).toBe(
        '保管人異動、放置位置異動',
      );
      expect(formatAssetTransferTypesLabel([])).toBe('');
    });

    it('Scenario 2: 案件追蹤 all-documents.ts 與 form-facts.ts 已核准明細及簽核中草稿雙路徑均轉為中文【保管人異動】', () => {
      const formFactsSrc = readRel('src/lib/ai-chat/form-facts.ts');
      const allDocsSrc = readRel('src/lib/case-tracking/all-documents.ts');

      expect(formFactsSrc).toContain('formatAssetTransferTypeLabel(first.reason)');
      expect(formFactsSrc).toContain('formatAssetTransferTypeLabel(rawReason)');
      expect(formFactsSrc).not.toContain('`【${first.reason}】');

      expect(allDocsSrc).toContain('formatAssetTransferTypesLabel(a.transferTypes)');
      expect(allDocsSrc).not.toContain("a.transferTypes?.join('、')");
    });

    it('Scenario 3: 郵件內簽核與通知信 HTML 產生器 submission-detail-html.ts 自訂明細、舊表表頭與舊表明細三處均轉為中文', () => {
      const emailHtmlSrc = readRel('src/lib/email/submission-detail-html.ts');

      expect(emailHtmlSrc).toContain('formatAssetTransferTypeLabel(line.reason)');
      expect(emailHtmlSrc).toContain('formatAssetTransferTypesLabel(rawRow.transfer_types.map(String))');
      expect(emailHtmlSrc).toContain('formatAssetTransferTypeLabel(it.reason)');
    });
  });

  // =========================================================================
  // 4. ISS-076: /dashboard 首頁第一張 KPI 卡片「待我簽核」語意與清單筆數對齊
  // =========================================================================
  describe('ISS-076: 首頁「待我簽核」KPI 卡片與下方「待我簽核單據」清單筆數嚴格一致', () => {
    it('Scenario 1: 0 張待簽單據但有 4 項其他專項待辦時（重現 0065 吳旭東情境），「待我簽核」嚴格顯示 0 且不與下方空清單矛盾', () => {
      const metrics = computeDashboardTaskMetrics({
        pendingQueueLength: 0,
        returnedCount: 0,
        myInProgressCount: 1,
        canExecuteSeals: true,
        taskCounts: {
          pendingApprovals: 0,
          returnedForms: 0,
          approvalsAndReturned: 0,
          pendingSealTasks: 2,
          assetHandovers: 1,
          budgetTasks: 1,
          pendingSurveys: 0,
          total: 4,
        },
      });

      expect(metrics.pendingApprovalCount).toBe(0);
      expect(metrics.otherTaskCount).toBe(4);
      expect(metrics.totalTodoCount).toBe(4);
      expect(metrics.primaryTodoHref).toBe('/seal-workbench');
      expect(metrics.otherTaskBreakdown).toEqual([
        { key: 'seal', label: '待蓋章用印', count: 2, href: '/seal-workbench' },
        { key: 'asset', label: '待確認財產盤點', count: 1, href: '/assets/mine' },
        { key: 'budget', label: '待填年度預算', count: 1, href: '/my-tasks/budget' },
      ]);
    });

    it('Scenario 2: 同時有待簽單據、退回補件單與專項待辦時精準分流且所有導向路由皆真實存在', () => {
      const metrics = computeDashboardTaskMetrics({
        pendingQueueLength: 3,
        returnedCount: 2,
        myInProgressCount: 5,
        canExecuteSeals: true,
        taskCounts: {
          pendingApprovals: 3,
          returnedForms: 2,
          approvalsAndReturned: 5,
          pendingSealTasks: 0,
          assetHandovers: 0,
          budgetTasks: 2,
          pendingSurveys: 1,
          total: 8,
        },
      });

      expect(metrics.pendingApprovalCount).toBe(3);
      expect(metrics.returnedCount).toBe(2);
      expect(metrics.otherTaskCount).toBe(3);
      expect(metrics.totalTodoCount).toBe(8);
      expect(metrics.primaryTodoHref).toBe('/applications?status=to_approve');

      // 驗證所有可能導向的路由在 src/app 下皆有對應 page.tsx（絕不指向不存在的 /my-tasks 根路由）
      for (const item of metrics.otherTaskBreakdown) {
        expect(item.href).not.toBe('/my-tasks');
        const routeFile = join(ROOT, 'src/app', item.href.replace(/^\//, ''), 'page.tsx');
        expect(statSync(routeFile).isFile(), `${routeFile} 應存在`).toBe(true);
      }
    });

    it('Scenario 3: 無用印執行權限員工自動排除用印待辦，且 dashboard/page.tsx 上下區塊均綁定 metrics.pendingApprovalCount', () => {
      const staffMetrics = computeDashboardTaskMetrics({
        pendingQueueLength: 0,
        returnedCount: 1,
        myInProgressCount: 1,
        canExecuteSeals: false,
        taskCounts: {
          approvalsAndReturned: 1,
          pendingSealTasks: 3,
          assetHandovers: 0,
          budgetTasks: 0,
          pendingSurveys: 0,
          total: 4,
        },
      });

      expect(staffMetrics.pendingApprovalCount).toBe(0);
      expect(staffMetrics.otherTaskCount).toBe(0);
      expect(staffMetrics.totalTodoCount).toBe(1);
      expect(staffMetrics.primaryTodoHref).toBe('/applications?status=returned');

      const dashboardSrc = readRel('src/app/dashboard/page.tsx');
      expect(dashboardSrc).toContain('computeDashboardTaskMetrics');
      expect(dashboardSrc).toContain('{metrics.pendingApprovalCount}');
      expect(dashboardSrc).toContain('查看全部 ({metrics.pendingApprovalCount}) →');
      expect(dashboardSrc).toContain('我的待辦總計 ({metrics.totalTodoCount})');
    });
  });

  // =========================================================================
  // 5. ISS-088: 個人通知中心 (/notifications) 消除雙份重複 DOM 與 Hydration Mismatch
  // =========================================================================
  describe('ISS-088: 個人通知中心單一響應式 DOM 結構與零 Hydration Mismatch', () => {
    it('Scenario 1: SSR 實際渲染 NotificationsPage 驗證每列僅渲染單份單號連結與單顆「標示已讀」按鈕（零雙份 DOM）', async () => {
      vi.resetModules();
      vi.doMock('next/navigation', () => ({
        useRouter: () => ({
          refresh: vi.fn(),
          push: vi.fn(),
          replace: vi.fn(),
          prefetch: vi.fn(),
        }),
      }));
      vi.doMock('@/lib/notifications/queries', () => ({
        getMyNotificationsPage: async () => ({
          items: [
            {
              id: 'notif-unread-1',
              type: 'seal_delivered',
              formType: 'custom',
              caseNumber: '20261207SG0001',
              message: '您的一般用印申請單已完成第 v1 版用印寄送',
              isRead: false,
              formId: '75e8071a-f1aa-4c98-9365-c2d3e98a9d32',
              createdAt: '2026-12-07T07:17:27.000Z',
            },
            {
              id: 'notif-read-2',
              type: 'request_returned',
              formType: 'budget_dispatch',
              caseNumber: 'BUDGET-2027-ADS',
              message: '2027 年度部門預算表已派發，請前往填報',
              isRead: true,
              formId: '00000000-0000-0000-0000-000000000099',
              createdAt: '2026-12-06T16:05:00.000Z',
            },
          ],
          totalCount: 2,
          unreadCount: 1,
          page: 1,
          pageSize: 30,
          totalPages: 1,
        }),
      }));

      try {
        const mod = await import('@/app/notifications/page');
        const element = await mod.default({ searchParams: Promise.resolve({ page: '1' }) });
        const html = renderToStaticMarkup(element);

        // 驗證每筆單號在 HTML 中只出現 1 次（修復前因 md:hidden + hidden md:block 出現 2 次）
        const countOccurrences = (haystack: string, needle: string) =>
          haystack.split(needle).length - 1;
        expect(countOccurrences(html, '20261207SG0001')).toBe(1);
        expect(countOccurrences(html, 'BUDGET-2027-ADS')).toBe(1);

        // 1 筆未讀 + 1 筆已讀 -> 列表內「標示已讀」單筆按鈕文字僅出現 1 次（頂部另有「全部標示已讀 (1)」）
        const singleReadBtnMatches = html.match(/>標示已讀</g) ?? [];
        expect(singleReadBtnMatches).toHaveLength(1);

        // 跨日界 UTC 2026-12-06T16:05:00Z -> 台北 12/07 00:05 決定性 ASCII 時間
        expect(html).toContain('12/07 15:17');
        expect(html).toContain('12/07 00:05');
        expect(html).not.toMatch(/上午|下午/);
      } finally {
        vi.doUnmock('@/lib/notifications/queries');
        vi.doUnmock('next/navigation');
      }
    });

    it('Scenario 2: notifications/page.tsx 原始碼移除雙份 md:hidden / hidden md:block 連結與按鈕且路由解析穩定', () => {
      const notifSrc = readRel('src/app/notifications/page.tsx');
      const markReadBtnUsages = notifSrc.match(/<MarkReadButton\s+notificationId=/g) ?? [];
      expect(markReadBtnUsages).toHaveLength(1);
      expect(notifSrc).toContain('formatTaipeiDateTime(n.createdAt');

      // 驗證各類通知跳轉路由完全決定性
      expect(
        resolveLauncherHref(
          'custom',
          '75e8071a-f1aa-4c98-9365-c2d3e98a9d32',
          '請至用印工作台處理（/seal-workbench/c5ee8021-8263-43e5-8a17-3b33f5b5f429）',
        ),
      ).toBe('/seal-workbench/c5ee8021-8263-43e5-8a17-3b33f5b5f429');
      expect(resolveLauncherHref('budget_dispatch', '')).toBe('/my-tasks/budget');
      expect(resolveLauncherHref('company_regulation', '53be9c74-9603-4c7f-bb94-7a3b4cd2fe94')).toBe(
        '/regulations/53be9c74-9603-4c7f-bb94-7a3b4cd2fe94',
      );
    });

    it('Scenario 3: 根佈局 layout.tsx 啟用 formatDetection 全關閉保護，防止 iOS Safari 自動注入 tel:/date 連結破壞 Hydration', () => {
      const layoutSrc = readRel('src/app/layout.tsx');
      expect(layoutSrc).toContain('formatDetection');
      expect(layoutSrc).toContain('telephone: false');
      expect(layoutSrc).toContain('date: false');
      expect(layoutSrc).toContain('email: false');
      expect(layoutSrc).toContain('address: false');
    });
  });

  // =========================================================================
  // 6. ISS-091: RegulationVersionHistory 及問卷／後台元件消除 toLocaleString Hydration Mismatch
  // =========================================================================
  describe('ISS-091: 公司規章歷史版本與問卷／後台時間欄全面改用決定性 formatTaipeiDateTime', () => {
    it('Scenario 1: RegulationVersionHistory SSR 渲染多版次紀錄輸出純 ASCII 台北時間（零「上午／下午」ICU 差異）', () => {
      const html = renderToStaticMarkup(
        React.createElement(RegulationVersionHistory, {
          versions: [
            {
              id: 'ver-2',
              revisionNumber: 2,
              versionLabel: '2.0',
              title: '出勤管理辦法',
              summary: '第二版摘要',
              body: '第二版修訂條文內容',
              effectiveDate: '2026-12-01',
              status: 'published',
              snapshot: {},
              authorName: '吳旭東',
              createdAt: new Date('2026-12-06T16:05:09.000Z'), // 台北時間 2026-12-07 00:05:09
            },
            {
              id: 'ver-1',
              revisionNumber: 1,
              versionLabel: '1.0',
              title: '出勤管理辦法',
              summary: '第一版摘要',
              body: '第一版初始條文內容',
              effectiveDate: '2026-01-01',
              status: 'published',
              snapshot: {},
              authorName: '吳旭東',
              createdAt: new Date('2026-06-15T06:30:00.000Z'), // 台北時間 2026-06-15 14:30:00
            },
          ],
        }),
      );

      expect(html).toContain('2026-12-07 00:05:09');
      expect(html).toContain('2026-06-15 14:30:00');
      expect(html).toContain('目前最新');
      expect(html).toContain('共 2 版紀錄');
      expect(html).not.toMatch(/上午|下午/);
    });

    it('Scenario 2: 規章版次、問卷前台／後台與盤點／帳號／信箱／表單發佈／預算任務共 8 處元件零殘留日期 toLocaleString("zh-TW")', () => {
      const targetFiles = [
        'src/app/regulations/regulation-version-history.tsx',
        'src/app/admin/surveys/page.tsx',
        'src/app/surveys/page.tsx',
        'src/app/assets/inventory-forms/[id]/handover-form-client.tsx',
        'src/app/admin/accounts/accounts-manager.tsx',
        'src/app/admin/email-settings/email-settings-client.tsx',
        'src/app/admin/form-builder/[id]/publish-panel.tsx',
        'src/app/my-tasks/budget/page.tsx',
      ];

      for (const rel of targetFiles) {
        const src = readRel(rel);
        expect(src, `${rel} 應匯入 formatTaipeiDateTime`).toContain('formatTaipeiDateTime');
        expect(src, `${rel} 不應殘留對日期呼叫 toLocaleString('zh-TW')`).not.toMatch(
          /\.toLocale(?:Date)?String\(\s*['"]zh-TW['"]/,
        );
      }
    });

    it('Scenario 3: RegulationVersionHistory 空陣列與無效日期輸入安全降級不拋錯', () => {
      const emptyHtml = renderToStaticMarkup(
        React.createElement(RegulationVersionHistory, { versions: [] }),
      );
      expect(emptyHtml).toBe('');

      const invalidDateHtml = renderToStaticMarkup(
        React.createElement(RegulationVersionHistory, {
          versions: [
            {
              id: 'ver-invalid',
              revisionNumber: 1,
              versionLabel: '1.0',
              title: '測試規章',
              summary: '',
              body: '內容',
              effectiveDate: '2026-01-01',
              status: 'published',
              snapshot: {},
              authorName: null,
              createdAt: new Date('invalid-date-input'),
            },
          ],
        }),
      );
      expect(invalidDateHtml).toContain('系統匯入');
      expect(invalidDateHtml).toContain('—');
    });
  });

  // =========================================================================
  // 7. ISS-087: 本機開發角色切換器 general_affairs (0075 汪怡伶) 補綁 seal_custodian 複數角色
  // =========================================================================
  describe('ISS-087: 開發測試人設 general_affairs (0075 汪怡伶) 具備 seal_custodian 複數角色並可開啟用印工作台', () => {
    it('Scenario 1: PostgreSQL 16 實庫執行 ensureStageTestAccounts() 後，0075 汪怡伶同時持有 general_affairs 簽核職務、seal_custodian 角色與 seals.execute 權限', async () => {
      await ensureStageTestAccounts();
      const db = getDb();

      const rows = await db.execute<{
        id: string;
        employee_code: string;
        name: string;
        primary_role: string;
        roles: string[];
        permissions: string[];
        job_roles: string[];
      }>(sql`
        select
          e.id,
          e.employee_code,
          e.name,
          e.role as primary_role,
          coalesce(
            array_agg(distinct ear.role_code) filter (where ear.role_code is not null),
            array[]::text[]
          ) as roles,
          coalesce(
            array_agg(distinct arp.permission) filter (where arp.permission is not null),
            array[]::text[]
          ) as permissions,
          coalesce(
            array_agg(distinct jr.code) filter (where jr.code is not null and ejr.is_primary = true),
            array[]::text[]
          ) as job_roles
        from employees e
        left join employee_access_roles ear on ear.employee_id = e.id
        left join access_roles ar on ar.code = ear.role_code and ar.active = true
        left join access_role_permissions arp on arp.role_id = ar.id
        left join employee_job_roles ejr on ejr.employee_id = e.id
        left join job_roles jr on jr.id = ejr.job_role_id and jr.active = true
        where e.employee_code = '0075'
        group by e.id, e.employee_code, e.name, e.role
      `);

      expect(rows).toHaveLength(1);
      const ellen = rows[0]!;
      expect(ellen.name).toBe('汪怡伶');
      expect(ellen.roles).toEqual(expect.arrayContaining(['finance', 'seal_custodian']));
      expect(ellen.permissions).toContain('seals.execute');
      expect(ellen.job_roles).toContain('general_affairs');

      expect(
        canExecuteSealWorkbench({
          id: ellen.id,
          name: ellen.name,
          role: ellen.primary_role,
          roles: ellen.roles,
          permissions: ellen.permissions,
        }),
      ).toBe(true);
    });

    it('Scenario 2: 權限最小化隔離驗證——0009 許雲茹（純財會）、0002 沈大維（總經理）與 0001 陳維隆（董事長）不誤獲 seal_custodian 或 admin', async () => {
      await ensureStageTestAccounts();
      const db = getDb();

      const rows = await db.execute<{
        id: string;
        employee_code: string;
        primary_role: string;
        roles: string[];
        permissions: string[];
      }>(sql`
        select
          e.id,
          e.employee_code,
          e.role as primary_role,
          coalesce(
            array_agg(distinct ear.role_code) filter (where ear.role_code is not null),
            array[]::text[]
          ) as roles,
          coalesce(
            array_agg(distinct arp.permission) filter (where arp.permission is not null),
            array[]::text[]
          ) as permissions
        from employees e
        left join employee_access_roles ear on ear.employee_id = e.id
        left join access_roles ar on ar.code = ear.role_code and ar.active = true
        left join access_role_permissions arp on arp.role_id = ar.id
        where e.employee_code in ('0001', '0002', '0009')
        group by e.id, e.employee_code, e.role
        order by e.employee_code asc
      `);

      expect(rows).toHaveLength(3);
      for (const emp of rows) {
        expect(emp.roles, `${emp.employee_code} 不應持有 admin`).not.toContain('admin');
        expect(emp.roles, `${emp.employee_code} 不應誤綁 seal_custodian`).not.toContain(
          'seal_custodian',
        );
        expect(
          canExecuteSealWorkbench({
            id: emp.id,
            role: emp.primary_role,
            roles: emp.roles,
            permissions: emp.permissions,
          }),
        ).toBe(false);
      }
    });

    it('Scenario 3: DEV_PERSONAS 10 大測試人設完整性與 db/seed-local-dev.sql 種子腳本同步驗證', () => {
      expect(DEV_PERSONAS).toHaveLength(10);
      const ga = DEV_PERSONAS.find((p) => p.id === 'general_affairs');
      expect(ga).toBeDefined();
      expect(ga?.employeeCode).toBe('0075');
      expect(getDevPersonaEmail('general_affairs')).toBe('ellen@turing-drive.com');
      expect(ga?.description).toContain('seal_custodian');
      expect(ga?.description).toContain('/seal-workbench');
      expect(ga?.description).not.toMatch(/用印申請.*審核/);
      expect(ga?.highlights.some((h) => h.includes('seal_custodian'))).toBe(true);

      const seedSql = readRel('db/seed-local-dev.sql');
      expect(seedSql).toContain("'seal_custodian'");
      expect(seedSql).toContain("'seals.execute'");
      expect(seedSql).toMatch(/select id,\s*'seal_custodian'\s*from employees where employee_code = '0075'/i);
    });
  });
});
