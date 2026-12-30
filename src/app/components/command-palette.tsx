'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { IconClose, IconSearch } from '@/app/components/ui-icons';
import type { SidebarEmployeeProfile } from '@/lib/auth/sidebar-profile';
import { isPathClosed } from '@/lib/authz/role-modules';
import type { QuickSearchHit } from '@/lib/case-tracking/quick-search';
import type { FeatureFlagMap } from '@/lib/feature-flags/definitions';
import {
  ADMIN_LINKS,
  BUDGET_PLATFORM_SUB_LINKS,
  COMPANY_INFO_LINKS,
  FINANCE_LINKS,
  linksFor,
  type FormCategory,
} from '@/lib/forms/catalog';
import { useI18n } from '@/lib/i18n/context';

export type CommandPaletteProps = {
  open: boolean;
  onClose: () => void;
  categories: FormCategory[];
  featureFlags: FeatureFlagMap;
  profile: Pick<SidebarEmployeeProfile, 'role' | 'roles' | 'permissions' | 'roleClosures'>;
  showFinance: boolean;
  showAdmin: boolean;
};

type CommandItem = {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  href: string;
  keywords: string;
  codeHint?: string;
};

export function CommandPalette({
  open,
  onClose,
  categories,
  featureFlags,
  profile,
  showFinance,
  showAdmin,
}: CommandPaletteProps) {
  const router = useRouter();
  const { tr } = useI18n();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [found, setFound] = useState<{ query: string; hits: QuickSearchHit[]; total: number } | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setFound(null);
    }
  }
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // Documents by supplier, budget source, purpose and the like, while typing.
  const searchText = open ? query.trim() : '';
  useEffect(() => {
    if (searchText.length < 2) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      let result = { hits: [] as QuickSearchHit[], total: 0 };
      try {
        const res = await fetch(`/api/quick-search?q=${encodeURIComponent(searchText)}`, { signal: abort.signal });
        if (res.ok) result = await res.json();
      } catch {
        // Offline: pages and actions can still be found.
      }
      if (abort.signal.aborted) return;
      setFound({ query: searchText, ...result });
      setActiveIndex(0);
    }, 300);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [searchText]);
  const searching = searchText.length >= 2 && found?.query !== searchText;

  const staticItems = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [];

    const workspaceGroup = tr('核心工作區');
    list.push(
      {
        id: 'ws-applications',
        group: workspaceGroup,
        title: tr('簽核與單據追蹤（我的待辦）'),
        subtitle: tr('處理待簽核表單、退回重送與個人申請紀錄'),
        href: '/applications',
        keywords: 'applications approvals todo 待辦 簽核 審核 單據 退回',
        codeHint: '/applications',
      },
      {
        id: 'ws-drafts',
        group: workspaceGroup,
        title: tr('我的草稿庫'),
        subtitle: tr('檢視與繼續編輯尚未送出的表單草稿'),
        href: '/applications/drafts',
        keywords: 'drafts 草稿 暫存',
        codeHint: '/applications/drafts',
      },
      {
        id: 'ws-notifications',
        group: workspaceGroup,
        title: tr('個人通知中心'),
        subtitle: tr('檢視簽核進度、退回提醒與系統通知'),
        href: '/notifications',
        keywords: 'notifications 通知 提醒 訊息',
        codeHint: '/notifications',
      }
    );

    if (
      featureFlags.procurement_module ||
      featureFlags.expense_claim_module ||
      featureFlags.seal_request_module
    ) {
      list.push({
        id: 'ws-forms',
        group: workspaceGroup,
        title: tr('申請表單總覽'),
        subtitle: tr('瀏覽所有可建立之採購、費用報支、用印與資產表單'),
        href: '/forms',
        keywords: 'forms 表單 申請 新增 開單',
        codeHint: '/forms',
      });
    }

    if (featureFlags.ai_chat) {
      list.push({
        id: 'ws-ai',
        group: workspaceGroup,
        title: tr('AI 助手'),
        subtitle: tr('企業規章查詢、報支試算與智慧開單輔助'),
        href: '/tools/ai-chat',
        keywords: 'ai chat assistant 助手 對話 問答',
        codeHint: '/tools/ai-chat',
      });
    }

    if (featureFlags.project_assistant) {
      list.push({
        id: 'ws-project',
        group: workspaceGroup,
        title: tr('專案助手'),
        subtitle: tr('Google Drive 專案文件協作、簡報與報表生成'),
        href: '/tools/project-assistant',
        keywords: 'project assistant drive 專案 文件 簡報 word ppt excel',
        codeHint: '/tools/project-assistant',
      });
    }

    if (featureFlags.tools_workspace) {
      list.push({
        id: 'ws-pdf',
        group: workspaceGroup,
        title: tr('PDF 編輯器（含手寫簽名塗鴉）'),
        subtitle: tr('合併、旋轉、文字標註與手寫簽名貼圖'),
        href: '/tools/pdf-editor',
        keywords: 'pdf editor 簽名 塗鴉 合併 工具',
        codeHint: '/tools/pdf-editor',
      });
      list.push({
        id: 'ws-3d-viewer',
        group: workspaceGroup,
        title: tr('3D 模型檢視器（3DXML / CAD）'),
        subtitle: tr('本機零上傳檢視 CATIA / SOLIDWORKS .3dxml、GLB、STL、OBJ 與 BOM 零件樹'),
        href: '/tools/3d-viewer',
        keywords: '3dxml cad catia solidworks glb gltf stl obj bom 3d viewer 模型 機構 工具',
        codeHint: '/tools/3d-viewer',
      });
    }

    if (featureFlags.budget_management_platform) {
      list.push({
        id: 'ws-my-budget',
        group: workspaceGroup,
        title: tr('年度預算表填報'),
        subtitle: tr('個人／部門年度預算編列與預算變更申請'),
        href: '/my-tasks/budget',
        keywords: 'budget 預算 填報 變更',
        codeHint: '/my-tasks/budget',
      });
    }

    if (featureFlags.asset_management_module) {
      list.push({
        id: 'ws-my-assets',
        group: workspaceGroup,
        title: tr('我的資產管理'),
        subtitle: tr('名下保管資產清單、盤點確認與移轉交接'),
        href: '/assets/mine',
        keywords: 'assets mine 資產 保管 設備 盤點',
        codeHint: '/assets/mine',
      });
    }

    if (featureFlags.company_info_hub) {
      const companyGroup = tr('公司資訊');
      for (const link of COMPANY_INFO_LINKS) {
        list.push({
          id: `co-${link.href}`,
          group: companyGroup,
          title: tr(link.label),
          href: link.href,
          keywords: `${link.label} company 公告 規章 問卷`,
          codeHint: link.href,
        });
      }
    }

    const formsGroup = tr('建立新申請單');
    for (const cat of categories) {
      if (cat.id === 'procurement' && !featureFlags.procurement_module) continue;
      if (cat.id === 'expense' && !featureFlags.expense_claim_module) continue;
      if (cat.id === 'seal' && !featureFlags.seal_request_module) continue;
      if (cat.id === 'budget' && !featureFlags.budget_management_platform) continue;
      if (cat.id === 'asset' && !featureFlags.asset_management_module) continue;

      for (const form of cat.forms) {
        list.push({
          id: `form-${form.href}`,
          group: formsGroup,
          title: `${tr('新增')} · ${tr(form.title)}`,
          subtitle: tr(form.description),
          href: form.href,
          keywords: `${cat.title} ${form.title} ${form.description} 新增 申請 開單 new`,
          codeHint: tr(cat.title),
        });
      }
    }

    if (showFinance) {
      const financeGroup = tr('財會與資產管理');
      if (featureFlags.budget_management_platform) {
        for (const sub of BUDGET_PLATFORM_SUB_LINKS) {
          list.push({
            id: `fin-budget-${sub.href}`,
            group: financeGroup,
            title: `${tr('預算平台')} · ${tr(sub.label)}`,
            href: sub.href,
            keywords: `budget finance 預算 財會 ${sub.label}`,
            codeHint: sub.href,
          });
        }
      }
      if (featureFlags.asset_management_module) {
        for (const link of linksFor(FINANCE_LINKS, profile).filter((l) => l.label !== '預算管理平台')) {
          list.push({
            id: `fin-${link.href}`,
            group: financeGroup,
            title: tr(link.label),
            href: link.href,
            keywords: `asset finance 財產 清冊 盤點 ${link.label}`,
            codeHint: link.href,
          });
        }
      }
    }

    if (showAdmin) {
      const adminGroup = tr('系統管理設定');
      for (const link of linksFor(ADMIN_LINKS, profile)) {
        if (
          !featureFlags.company_info_hub &&
          (link.href === '/admin/announcements' ||
            link.href === '/admin/regulations' ||
            link.href === '/admin/surveys')
        ) {
          continue;
        }
        list.push({
          id: `adm-${link.href}`,
          group: adminGroup,
          title: tr(link.label),
          href: link.href,
          keywords: `admin 管理 設定 追蹤 ${link.label} ${link.href}`,
          codeHint: link.href,
        });
      }
    }

    return list.filter((item) => !isPathClosed(profile.roleClosures, item.href));
  }, [categories, featureFlags, profile, showAdmin, showFinance, tr]);

  const filteredItems = useMemo<CommandItem[]>(() => {
    const trimmed = query.trim();
    if (!trimmed) return staticItems;

    const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    const matched = staticItems.filter((item) => {
      const hay = `${item.title} ${item.subtitle ?? ''} ${item.keywords} ${item.href}`.toLowerCase();
      return tokens.every((tk) => hay.includes(tk));
    });

    const dynamicActions: CommandItem[] = [];
    const looksLikeCaseToken = /^[A-Za-z0-9_-]{3,}$/.test(trimmed);
    const quickGroup = tr('案號與關鍵字直達');

    dynamicActions.push({
      id: `dyn-search-apps-${trimmed}`,
      group: quickGroup,
      title: `${tr('於「我的簽核與單據」搜尋')}「${trimmed}」`,
      subtitle: tr('依單號、申請人或關鍵字篩選個人相關表單'),
      href: `/applications?q=${encodeURIComponent(trimmed)}`,
      keywords: trimmed,
      codeHint: 'Enter',
    });

    if (looksLikeCaseToken && featureFlags.procurement_module) {
      dynamicActions.push({
        id: `dyn-case-overview-${trimmed}`,
        group: quickGroup,
        title: `${tr('開啟採購四階段串聯頁')}：${trimmed}`,
        subtitle: tr('檢視同一採購案號之請購 → 採購 → 驗收 → 付款進度'),
        href: `/cases/${encodeURIComponent(trimmed)}`,
        keywords: trimmed,
        codeHint: `/cases/${trimmed}`,
      });
    }

    if (linksFor(ADMIN_LINKS, profile).some((l) => l.href === '/case-tracking')) {
      dynamicActions.push({
        id: `dyn-case-tracking-${trimmed}`,
        group: quickGroup,
        title: `${tr('於「全公司簽核追蹤」查詢')}「${trimmed}」`,
        subtitle: tr('跨部門檢索全公司單據進度與卡關節點'),
        href: `/case-tracking?q=${encodeURIComponent(trimmed)}`,
        keywords: trimmed,
        codeHint: '/case-tracking',
      });
    }

    // The last results stay until the new ones arrive, so the list does not jump on every key.
    const documents = (trimmed.length >= 2 ? (found?.hits ?? []) : [])
      .filter((d) => !isPathClosed(profile.roleClosures, d.href))
      .map<CommandItem>((d) => ({
        id: `doc-${d.id}`,
        group: `${tr('符合的單據')}（${found!.total}）`,
        title: `${tr(d.formLabel)} · ${d.summary || d.caseNumber}`,
        subtitle: d.matched.join('｜') || undefined,
        href: d.href,
        keywords: '',
        codeHint: d.caseNumber,
      }));

    return [...matched, ...documents, ...dynamicActions];
  }, [featureFlags.procurement_module, found, profile, query, staticItems, tr]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-cmd-index="${activeIndex}"]`
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  if (!open) return null;

  const executeItem = (item: CommandItem | undefined) => {
    if (!item) return;
    onClose();
    router.push(item.href);
  };

  // Group items preserving order for clean section headers
  const groupedRender: Array<{ group: string; entries: Array<{ item: CommandItem; flatIdx: number }> }> = [];
  filteredItems.forEach((item, flatIdx) => {
    const last = groupedRender[groupedRender.length - 1];
    if (last && last.group === item.group) {
      last.entries.push({ item, flatIdx });
    } else {
      groupedRender.push({ group: item.group, entries: [{ item, flatIdx }] });
    }
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/35 px-2.5 pt-3 backdrop-blur-[1px] sm:px-4 sm:pt-[11vh] print:hidden"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={tr('全站快速跳轉面板')}
    >
      <div
        className="flex max-h-[82dvh] w-full max-w-[620px] flex-col overflow-hidden rounded-xl border border-td-border bg-white shadow-2xl sm:max-h-[74vh]"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Enter and the arrows belong to the input method while it is choosing characters.
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((prev) =>
              filteredItems.length === 0 ? 0 : (prev + 1) % filteredItems.length
            );
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((prev) =>
              filteredItems.length === 0
                ? 0
                : (prev - 1 + filteredItems.length) % filteredItems.length
            );
          } else if (e.key === 'Enter') {
            e.preventDefault();
            executeItem(filteredItems[activeIndex]);
          }
        }}
      >
        {/* Search Input Header */}
        <div className="flex items-center gap-2.5 border-b border-td-border bg-white px-4 py-3">
          <IconSearch className="h-4 w-4 shrink-0 text-td-muted" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            aria-label={tr('快捷搜尋')}
            placeholder={tr('快捷搜尋')}
            className="min-w-0 flex-1 bg-transparent text-base text-td-blue-dark placeholder:text-td-faint focus:outline-none sm:text-sm"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setActiveIndex(0);
                inputRef.current?.focus();
              }}
              className="rounded px-1.5 py-0.5 text-xs font-medium text-td-muted hover:bg-td-line hover:text-td-blue-dark"
            >
              {tr('清除')}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('關閉')}
            className="rounded-md p-1 text-td-muted transition hover:bg-td-line hover:text-td-blue-dark"
          >
            <IconClose className="h-4 w-4" />
          </button>
        </div>

        {/* Grouped Command List */}
        <div ref={listRef} className="flex-1 overflow-y-auto p-2">
          {searching && (
            <p role="status" className="px-2.5 py-1.5 text-xs text-td-muted">
              {tr('搜尋單據中…')}
            </p>
          )}
          {groupedRender.length === 0 ? (
            <div className="py-10 text-center text-sm text-td-muted">
              {tr('找不到符合的功能或表單')}
            </div>
          ) : (
            groupedRender.map((section) => (
              <div key={section.group} className="mb-2 last:mb-0">
                <p className="px-2.5 py-1.5 text-xs font-semibold text-td-muted">
                  {section.group}
                </p>
                <div className="space-y-0.5">
                  {section.entries.map(({ item, flatIdx }) => {
                    const active = flatIdx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-cmd-index={flatIdx}
                        onMouseEnter={() => setActiveIndex(flatIdx)}
                        onClick={() => executeItem(item)}
                        className={`flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors ${
                          active
                            ? 'bg-td-blue-light text-td-blue-dark'
                            : 'text-td-blue-dark hover:bg-td-subtle'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={`truncate text-sm ${
                                active ? 'font-semibold text-td-blue' : 'font-medium'
                              }`}
                            >
                              {item.title}
                            </span>
                          </div>
                          {item.subtitle && (
                            <p className="mt-0.5 truncate text-xs text-td-muted">
                              {item.subtitle}
                            </p>
                          )}
                        </div>
                        {item.codeHint && (
                          <span
                            className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-xs ${
                              active
                                ? 'border-td-blue/30 bg-white text-td-blue'
                                : 'border-td-border bg-td-subtle text-td-muted'
                            }`}
                          >
                            {item.codeHint}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Keyboard Shortcut Hints Footer (Desktop Only) */}
        <div className="hidden items-center justify-between border-t border-td-border bg-td-subtle px-4 py-2 text-xs text-td-muted sm:flex">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-td-border bg-white px-1.5 py-0.5 font-mono text-xs text-td-blue-dark">
                ↑↓
              </kbd>
              {tr('選擇')}
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-td-border bg-white px-1.5 py-0.5 font-mono text-xs text-td-blue-dark">
                ↵
              </kbd>
              {tr('前往')}
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-td-border bg-white px-1.5 py-0.5 font-mono text-xs text-td-blue-dark">
                Esc
              </kbd>
              {tr('關閉')}
            </span>
          </div>
          <span className="font-mono text-xs text-td-muted">⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
