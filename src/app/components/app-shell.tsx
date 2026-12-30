'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AccsysWordmark } from '@/app/components/brand-logo';
import { CommandPalette } from '@/app/components/command-palette';
import { GlobalAssistant } from '@/app/components/global-assistant';
import { toggleOpenGroup, useOpenGroups } from '@/app/components/nav-groups';
import { PersonalSignatureSection } from '@/app/components/personal-signature-manager';
import { PushNotificationControls } from '@/app/components/push-notification-controls';
import { PwaInstallButton, PwaMobileInstallBanner } from '@/app/components/pwa-install-guide';
import mark from '@/app/components/turing-drive-mark.png';
import { AiChatApp } from '@/app/tools/ai-chat/ai-chat-app';
import {
  IconClose,
  IconGlobe,
  IconKey,
  IconLock,
  IconMenu,
  IconSearch,
  IconSidebarCollapse,
  NavRailIcon,
} from '@/app/components/ui-icons';
import {
  ADMIN_NAV_PERMISSIONS,
  FINANCE_NAV_PERMISSIONS,
  hasAnyPermission,
} from '@/lib/authz/permissions';
import { applyClosures, isPathClosed } from '@/lib/authz/role-modules';
import type { MyTaskCounts } from '@/lib/approvals/pending-count';
import { DEV_PERSONAS, isDevLoginEnabled } from '@/lib/auth/dev-personas';
import type { SidebarEmployeeProfile } from '@/lib/auth/sidebar-profile';
import {
  DEFAULT_FEATURE_FLAGS,
  getFeatureDefinition,
  resolveFeatureFlagForPath,
  type FeatureFlagMap,
} from '@/lib/feature-flags/definitions';
import {
  ADMIN_LINKS,
  BUDGET_PLATFORM_SUB_LINKS,
  COMPANY_INFO_LINKS,
  FINANCE_LINKS,
  isNewFormPage,
  isRecordPage,
  isUnder,
  linksFor,
  type FormCategory,
  type RecordLink,
} from '@/lib/forms/catalog';
import { LanguageSwitcher, useI18n } from '@/lib/i18n/context';

type AppShellProps = {
  profile: SidebarEmployeeProfile;
  pendingApprovalCount: number;
  taskCounts?: MyTaskCounts;
  categories: FormCategory[];
  featureFlags?: FeatureFlagMap;
  children: React.ReactNode;
};

type PrimaryNavKey = 'ai' | 'project' | 'tasks' | 'approvals' | 'company' | 'finance' | 'admin' | 'tools';

const SYSTEM_ROLE_LABELS: Record<string, string> = {
  staff: '一般員工',
  finance: '財會',
  seal_custodian: '用印管理員',
  admin: '系統管理員',
};

function resolveActiveSection(pathname: string): PrimaryNavKey {
  if (pathname === '/' || pathname.startsWith('/tools/ai-chat')) {
    return 'ai';
  }
  if (pathname.startsWith('/tools/project-assistant')) {
    return 'project';
  }
  if (
    isUnder(pathname, '/my-tasks') ||
    isUnder(pathname, '/seal-workbench') ||
    isUnder(pathname, '/f/budget-request') ||
    isUnder(pathname, '/f/budget-change')
  ) {
    return 'tasks';
  }
  if (isNewFormPage(pathname) || isUnder(pathname, '/forms')) {
    return 'approvals';
  }
  if (
    isUnder(pathname, '/applications') ||
    isUnder(pathname, '/approvals') ||
    isUnder(pathname, '/assets/mine') ||
    isUnder(pathname, '/asset-transfers') ||
    isUnder(pathname, '/f/asset-transfer') ||
    isRecordPage(pathname)
  ) {
    return 'tasks';
  }
  if (COMPANY_INFO_LINKS.some((l) => isUnder(pathname, l.href))) {
    return 'company';
  }
  if (
    FINANCE_LINKS.some((l) => isUnder(pathname, l.href)) ||
    isUnder(pathname, '/budget-codes') ||
    isUnder(pathname, '/assets')
  ) {
    return 'finance';
  }
  if (ADMIN_LINKS.some((l) => isUnder(pathname, l.href)) || isUnder(pathname, '/admin')) {
    return 'admin';
  }
  if (isUnder(pathname, '/tools')) {
    return 'tools';
  }
  return 'ai';
}

function CopyTagButton({ tag }: { tag: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard?.writeText(tag);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className="rounded border border-td-border-strong bg-white px-2 py-0.5 text-xs font-medium text-td-blue transition hover:bg-td-blue-light"
      title={t.shell.account.copyTagTitle}
    >
      {copied ? t.common.copied : t.common.copy}
    </button>
  );
}

function EmployeeAccountPopover({
  profile,
  featureFlags,
}: {
  profile: SidebarEmployeeProfile;
  featureFlags: FeatureFlagMap;
}) {
  const { t, tr } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const initial = profile.name.slice(0, 1);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const displayRoles =
    profile.roles && profile.roles.length > 0
      ? profile.roles.filter((r, _, arr) => arr.length === 1 || r !== 'staff')
      : [profile.role];

  return (
    <div ref={rootRef} className="relative flex flex-col items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={`${profile.name} (${profile.email})`}
        aria-label={`${profile.name} (${profile.email})`}
        className={`relative flex h-11 w-11 md:h-9 md:w-9 items-center justify-center rounded-full text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
          open
            ? 'bg-td-blue text-white ring-2 ring-td-blue/25'
            : 'bg-td-blue-dark text-white hover:bg-td-mark-dark'
        }`}
      >
        {initial}
        <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#F1F4F8] bg-[#059669]" />
      </button>

      {open && (
        <>
          <div
            className="fixed inset-0 z-40 bg-slate-900/20 md:hidden"
            onClick={() => setOpen(false)}
            aria-hidden
          />
          <div className="fixed inset-x-3 top-14 z-50 max-h-[80dvh] overflow-y-auto rounded-xl border border-td-border bg-white text-td-blue-dark shadow-xl md:inset-x-auto md:bottom-4 md:left-[74px] md:top-auto md:max-h-[calc(100dvh-2rem)] md:w-[23rem]">
            {/* Header: GWS Account & Employee Identity */}
          <div className="border-b border-td-line bg-td-subtle p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-td-blue-dark text-sm font-semibold text-white">
                {initial}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="truncate text-sm font-semibold text-td-blue-dark">{profile.name}</p>
                  {displayRoles.map((code) => (
                    <span key={code} className="badge-pending">
                      {tr(SYSTEM_ROLE_LABELS[code] ?? code)}
                    </span>
                  ))}
                </div>
                <p className="mt-1 flex items-center gap-1.5 truncate text-xs text-td-muted">
                  <span className="rounded border border-td-border bg-white px-1.5 py-0.5 font-mono text-xs font-medium text-td-muted">
                    GWS
                  </span>
                  <span className="truncate font-mono text-xs">
                    {profile.email || t.shell.account.unboundGws}
                  </span>
                </p>
              </div>
            </div>
          </div>

          {/* Language Switcher Row */}
          <div className="flex items-center justify-between border-b border-td-line px-4 py-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-td-muted">
              <IconGlobe className="h-3.5 w-3.5" />
              {t.common.language}
            </span>
            <LanguageSwitcher variant="row" />
          </div>

          {/* Employee Details */}
          <dl className="grid grid-cols-2 gap-2 border-b border-td-line px-4 py-3 text-xs">
            <div className="rounded-md border border-td-line bg-td-subtle px-3 py-2">
              <dt className="text-xs text-td-muted">{t.shell.account.employeeCode}</dt>
              <dd className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-td-blue-dark">
                {profile.employeeCode}
              </dd>
            </div>
            <div className="rounded-md border border-td-line bg-td-subtle px-3 py-2">
              <dt className="text-xs text-td-muted">{t.shell.account.department}</dt>
              <dd className="mt-0.5 truncate font-semibold text-td-blue-dark">
                {profile.departmentName}
                <span className="ml-1 font-mono text-xs text-td-muted">
                  ({profile.departmentCode})
                </span>
              </dd>
            </div>
            <div className="rounded-md border border-td-line bg-td-subtle px-3 py-2">
              <dt className="text-xs text-td-muted">{t.shell.account.directManager}</dt>
              <dd className="mt-0.5 font-semibold text-td-blue-dark">
                {profile.managerName ? (
                  <>
                    {profile.managerName}
                    {profile.managerEmployeeCode && (
                      <span className="ml-1 font-mono text-xs text-td-muted">
                        ({profile.managerEmployeeCode})
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-td-muted">—</span>
                )}
              </dd>
            </div>
            <div className="rounded-md border border-td-line bg-td-subtle px-3 py-2">
              <dt className="text-xs text-td-muted">{t.shell.account.titleAndRole}</dt>
              <dd className="mt-0.5 truncate font-semibold text-td-blue-dark">
                {profile.title || displayRoles.map((c) => tr(SYSTEM_ROLE_LABELS[c] ?? c)).join(' · ')}
                {profile.isGeneralManager ? ` · ${t.shell.account.generalManager}` : ''}
                {profile.isChairman ? ` · ${t.shell.account.chairman}` : ''}
              </dd>
            </div>
          </dl>

          {/* Mobile / Desktop Web Push & Home-Screen App Controls */}
          <PushNotificationControls variant="compact" onNavigate={() => setOpen(false)} />

          {/* Electronic Handwritten Signature Section */}
          <PersonalSignatureSection initialSignatures={profile.signatures ?? []} />

          {/* Custody Assets Section */}
          {featureFlags.asset_management_module && (
            <div className="border-b border-td-line px-4 py-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-td-blue-dark">
                  {t.shell.account.custodyAssetsTitle} ({profile.custodyAssets.length})
                </span>
                {!isPathClosed(profile.roleClosures, '/asset-transfers/new') && (
                <Link
                  href="/asset-transfers/new"
                  onClick={() => setOpen(false)}
                  className="inline-flex items-center gap-1 rounded border border-td-blue/30 bg-td-blue-light/60 px-2 py-0.5 text-xs font-semibold text-td-blue transition hover:border-td-blue hover:bg-td-blue hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
                >
                  + {tr('資產異動申請單')}
                </Link>
                )}
              </div>

              {profile.custodyAssets.length === 0 ? (
                <p className="rounded-md bg-td-subtle px-3 py-2.5 text-center text-xs text-td-muted">
                  {t.shell.account.noCustodyAssets}
                </p>
              ) : (
                <ul className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                  {profile.custodyAssets.map((asset) => (
                    <li
                      key={asset.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-td-border/80 bg-td-subtle px-2.5 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <p className="truncate font-semibold text-td-blue-dark">{asset.name}</p>
                          <span className="badge-approved">
                            {tr(asset.statusLabel)}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-td-muted">
                          <span className="font-mono">{asset.tag}</span>
                          {asset.location && <span>· {asset.location}</span>}
                        </div>
                      </div>
                      <CopyTagButton tag={asset.tag} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Dev Persona Switcher */}
          {isDevLoginEnabled() && (
            <div className="border-t border-td-line bg-td-subtle px-4 py-2.5">
              <p className="mb-1.5 text-xs font-semibold text-td-muted">
                切換開發測試身分
              </p>
              <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto">
                {DEV_PERSONAS.map((p) => {
                  const active = profile.employeeCode === p.employeeCode;
                  return (
                    <a
                      key={p.id}
                      href={`/auth/dev?as=${p.id}&returnTo=/tools/ai-chat`}
                      className={`rounded border px-2 py-0.5 text-xs font-medium transition ${
                        active
                          ? 'border-td-blue bg-td-blue text-white'
                          : 'border-td-border-strong bg-white text-td-blue-dark hover:border-td-hover hover:bg-td-subtle'
                      }`}
                      title={`${p.stageBadge} — ${p.description}`}
                    >
                      {p.name} ({p.roleLabel})
                    </a>
                  );
                })}
              </div>
            </div>
          )}

          {/* Footer: Logout */}
          <div className="flex items-center justify-between border-t border-td-line bg-white px-4 py-2.5">
            {featureFlags.asset_management_module && !isPathClosed(profile.roleClosures, '/assets/mine') ? (
              <Link
                href="/assets/mine"
                onClick={() => setOpen(false)}
                className="text-xs font-medium text-td-muted hover:text-td-blue"
              >
                {t.shell.account.companyAssetShortcut}
              </Link>
            ) : (
              <span />
            )}
            <form action="/auth/logout" method="post">
              <button
                type="submit"
                className="rounded-md border border-red-200 bg-white px-3 py-1 text-xs font-semibold text-red-700 transition hover:bg-red-50"
              >
                {t.shell.account.logoutButton}
              </button>
            </form>
          </div>
          </div>
        </>
      )}
    </div>
  );
}

const TOOL_SUB_LINKS: RecordLink[] = [
  { label: '工具總覽', href: '/tools' },
  { label: '操作教學', href: '/tools/guide' },
  { label: 'PDF 編輯器', href: '/tools/pdf-editor' },
  { label: '3D 模型檢視器', href: '/tools/3d-viewer' },
];

export function AppShell({
  profile,
  pendingApprovalCount,
  taskCounts,
  categories,
  featureFlags,
  children,
}: AppShellProps) {
  const pathname = usePathname();
  const { locale, t, tr } = useI18n();
  const [secondaryCollapsed, setSecondaryCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [budgetMenuOpen, setBudgetMenuOpen] = useState(true);
  const [commandOpen, setCommandOpen] = useState(false);
  const openGroups = useOpenGroups(profile.id);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const systemFlags = featureFlags ?? DEFAULT_FEATURE_FLAGS;
  const closures = profile.roleClosures;
  const flags = applyClosures(systemFlags, closures);
  const isOpen = (l: { href: string }) => !isPathClosed(closures, l.href);
  const adminLinks = linksFor(ADMIN_LINKS, profile);
  const budgetLinks = BUDGET_PLATFORM_SUB_LINKS.filter(isOpen);
  const financeLinks = linksFor(FINANCE_LINKS, profile).filter((l) =>
    l.label === '預算管理平台' ? flags.budget_management_platform && budgetLinks.length > 0 : flags.asset_management_module
  );
  const companyLinks = flags.company_info_hub ? COMPANY_INFO_LINKS.filter(isOpen) : [];
  const homeHref = companyLinks[0]?.href ?? '/applications';

  const rawCounts = taskCounts ?? {
    approvalsAndReturned: pendingApprovalCount,
    budgetTasks: 0,
    assetHandovers: 0,
    pendingSurveys: 0,
    total: pendingApprovalCount,
  };
  const effectiveBudgetTasks = flags.budget_management_platform ? rawCounts.budgetTasks : 0;
  const effectiveAssetHandovers = flags.asset_management_module ? rawCounts.assetHandovers : 0;
  const effectivePendingSurveys = flags.company_info_hub ? rawCounts.pendingSurveys : 0;
  const canExecuteSeals =
    profile.role === 'admin' ||
    profile.roles?.includes('admin') ||
    profile.role === 'seal_custodian' ||
    profile.roles?.includes('seal_custodian') ||
    profile.permissions.includes('seals.execute');
  const effectiveSealTasks =
    flags.seal_request_module && canExecuteSeals ? (rawCounts.pendingSealTasks ?? 0) : 0;
  const counts: MyTaskCounts = {
    approvalsAndReturned: rawCounts.approvalsAndReturned,
    pendingSealTasks: effectiveSealTasks,
    budgetTasks: effectiveBudgetTasks,
    assetHandovers: effectiveAssetHandovers,
    pendingSurveys: effectivePendingSurveys,
    total:
      rawCounts.approvalsAndReturned +
      effectiveSealTasks +
      effectiveBudgetTasks +
      effectiveAssetHandovers +
      effectivePendingSurveys,
  };

  const showFinance = hasAnyPermission(profile.permissions, FINANCE_NAV_PERMISSIONS) && financeLinks.length > 0;
  const showAdmin = hasAnyPermission(profile.permissions, ADMIN_NAV_PERMISSIONS) && adminLinks.length > 0;

  const requiredFlag = resolveFeatureFlagForPath(pathname);
  const allFormsDisabledOnFormsHub =
    (pathname === '/forms' || pathname.startsWith('/forms/')) &&
    !flags.procurement_module &&
    !flags.expense_claim_module &&
    !flags.seal_request_module &&
    !flags.asset_management_module;
  const closedForRole = isPathClosed(closures, pathname);
  const blockedDef =
    requiredFlag && (!systemFlags[requiredFlag] || closedForRole)
      ? getFeatureDefinition(requiredFlag)
      : allFormsDisabledOnFormsHub
        ? getFeatureDefinition('procurement_module')
        : undefined;

  const blockedGuardView = blockedDef ? (
    <main className="page-shell flex min-h-[75vh] items-center justify-center p-6">
      <div className="max-w-md rounded-card border border-td-border bg-white p-7 text-center shadow-card space-y-4">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg bg-[#FFFBEB] text-[#B45309] ring-1 ring-inset ring-[#FDE68A]">
          <IconLock className="h-5 w-5" />
        </div>
        <div className="space-y-1.5">
          <span className="badge-returned">功能未開通</span>
          <h1 className="pt-1 text-base font-semibold text-td-blue-dark">
            「{blockedDef.title}」目前未開放存取
          </h1>
        </div>
        <p className="text-sm leading-6 text-td-muted">
          此路由（
          <code className="rounded bg-td-line px-1.5 py-0.5 font-mono text-xs text-td-blue-dark">
            {pathname}
          </code>
          {closedForRole
            ? '）未開放給您的權限角色，如需使用請洽系統管理員。'
            : '）在目前系統授權或功能開關中為關閉狀態。'}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          {profile.role === 'admin' && (
            <Link href="/admin/feature-flags" className="btn-primary text-xs">
              <IconKey className="h-3.5 w-3.5" />
              前往功能授權設定
            </Link>
          )}
          <Link href="/applications" className="btn-secondary text-xs">
            返回我的待辦
          </Link>
        </div>
      </div>
    </main>
  ) : null;

  const isFramelessRoute =
    pathname.startsWith('/tools/project-assistant/viewer') ||
    pathname.startsWith('/email-approval');

  const activeSection = resolveActiveSection(pathname);

  const primaryItems: Array<{
    key: PrimaryNavKey;
    label: string;
    shortLabel: string;
    href: string;
    badge?: number;
    visible: boolean;
  }> = [
    {
      key: 'ai',
      label: tr('AI 助手'),
      shortLabel: locale === 'en' ? 'AI' : locale === 'ja' ? 'AI' : 'AI 助手',
      href: '/tools/ai-chat',
      visible: flags.ai_chat,
    },
    {
      key: 'project',
      label: tr('專案助手'),
      shortLabel: locale === 'en' ? 'Projects' : locale === 'ja' ? '案件AI' : '專案助手',
      href: '/tools/project-assistant',
      visible: flags.project_assistant,
    },
    {
      key: 'tasks',
      label: tr('我的待辦'),
      shortLabel: locale === 'en' ? 'Tasks' : locale === 'ja' ? '待辦' : '我的待辦',
      href: '/applications',
      badge: counts.total,
      visible: true,
    },
    {
      key: 'approvals',
      label: tr('簽核管理'),
      shortLabel: locale === 'en' ? 'Forms' : locale === 'ja' ? '申請' : '簽核管理',
      href: '/forms',
      visible:
        flags.procurement_module ||
        flags.expense_claim_module ||
        flags.seal_request_module ||
        flags.asset_management_module,
    },
    {
      key: 'finance',
      label: tr('財會管理'),
      shortLabel: locale === 'en' ? 'Finance' : locale === 'ja' ? '財務' : '財會管理',
      href: financeLinks[0]?.label === '預算管理平台' ? budgetLinks[0].href : (financeLinks[0]?.href ?? '/assets'),
      visible: showFinance,
    },
    {
      key: 'admin',
      label: tr('系統管理'),
      shortLabel: locale === 'en' ? 'Admin' : locale === 'ja' ? '管理' : '系統管理',
      href: adminLinks.find((l) => l.href === '/admin/company')?.href ?? adminLinks[0]?.href ?? '/admin/company',
      visible: showAdmin,
    },
    {
      key: 'tools',
      label: tr('工具區'),
      shortLabel: locale === 'en' ? 'Tools' : locale === 'ja' ? '工具' : '工具區',
      href: '/tools',
      visible: flags.tools_workspace,
    },
  ];

  const hasSecondaryRail = activeSection !== 'ai' && activeSection !== 'project';

  function renderSecondaryContent() {
    switch (activeSection) {
      case 'tasks':
        return (
          <div className="space-y-5">
            <div className="space-y-1">
              <p className="px-2.5 pb-1 text-xs font-semibold text-td-muted">
                {tr('待辦與進度追蹤')}
              </p>
              <SecondaryNavLink
                href="/applications"
                label={tr('簽核與單據追蹤')}
                badge={counts.approvalsAndReturned}
                showZeroBadge
                active={
                  pathname === '/applications' ||
                  pathname === '/approvals' ||
                  (isRecordPage(pathname) &&
                    !isUnder(pathname, '/applications/drafts') &&
                    !isUnder(pathname, '/assets/mine') &&
                    !isUnder(pathname, '/f/budget-request') &&
                    !isUnder(pathname, '/f/budget-change'))
                }
              />
              <SecondaryNavLink
                href="/applications/drafts"
                label={tr('我的草稿庫')}
                active={isUnder(pathname, '/applications/drafts')}
              />
              {canExecuteSeals && (
                <SecondaryNavLink
                  href="/seal-workbench"
                  label={tr('公司用印工作台')}
                  badge={counts.pendingSealTasks ?? 0}
                  showZeroBadge
                  active={isUnder(pathname, '/seal-workbench')}
                />
              )}
            </div>

            {(flags.budget_management_platform ||
              flags.asset_management_module) && (
              <div className="space-y-1">
                <p className="px-2.5 pb-1 text-xs font-semibold text-td-muted">
                  {tr('互動填報與個人管理')}
                </p>
                {flags.budget_management_platform && isOpen({ href: '/my-tasks/budget' }) && (
                  <SecondaryNavLink
                    href="/my-tasks/budget"
                    label={tr('年度預算表填報')}
                    badge={counts.budgetTasks}
                    showZeroBadge
                    active={
                      isUnder(pathname, '/my-tasks/budget') ||
                      isUnder(pathname, '/f/budget-request') ||
                      isUnder(pathname, '/f/budget-change')
                    }
                  />
                )}
                {flags.asset_management_module && isOpen({ href: '/assets/mine' }) && (
                  <SecondaryNavLink
                    href="/assets/mine"
                    label={tr('我的資產管理')}
                    badge={counts.assetHandovers}
                    showZeroBadge
                    active={
                      isUnder(pathname, '/assets/mine') ||
                      (!isNewFormPage(pathname) &&
                        (isUnder(pathname, '/asset-transfers') ||
                          isUnder(pathname, '/f/asset-transfer')))
                    }
                  />
                )}
              </div>
            )}
          </div>
        );

      case 'approvals':
        return (
          <div className="space-y-1">
            <div className="space-y-1 pb-2">
              <p className="px-2.5 pb-1 text-xs font-semibold text-td-muted">
                {tr('表單申請入口')}
              </p>
              <SecondaryNavLink
                href="/forms"
                label={tr('申請表單總覽')}
                active={pathname === '/forms'}
              />
            </div>

            {categories
              .filter((cat) => {
                if (cat.id === 'asset' && !flags.asset_management_module) return false;
                if (cat.id === 'budget' && !flags.budget_management_platform) return false;
                if (cat.id === 'procurement' && !flags.procurement_module) return false;
                if (cat.id === 'expense' && !flags.expense_claim_module) return false;
                if (cat.id === 'seal' && !flags.seal_request_module) return false;
                return true;
              })
              .map((cat) => {
                const isGroupOpen = openGroups.includes(cat.id);
                const isFormActive = (f: (typeof cat.forms)[number]) =>
                  isUnder(pathname, f.href) ||
                  (f.legacyType === 'asset_transfer' && isUnder(pathname, '/asset-transfers/new'));
                return (
                  <div key={cat.id} className="space-y-1">
                    <button
                      type="button"
                      onClick={() => toggleOpenGroup(profile.id, cat.id)}
                      aria-expanded={isGroupOpen}
                      className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-sm font-semibold transition hover:bg-td-subtle ${
                        !isGroupOpen && cat.forms.some(isFormActive) ? 'text-td-blue' : 'text-td-blue-dark'
                      }`}
                    >
                      <span className="truncate">{tr(cat.title)}</span>
                      <GroupChevron open={isGroupOpen} />
                    </button>
                    {isGroupOpen && (
                      <div className="ml-2.5 space-y-0.5 border-l border-td-border pl-2">
                        {cat.forms.map((f) => (
                          <SecondaryNavLink
                            key={f.href}
                            href={f.href}
                            label={tr(f.title)}
                            active={isFormActive(f)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        );

      case 'company':
        return (
          <div className="space-y-1">
            <p className="px-2.5 pb-1 text-xs font-semibold text-td-muted">
              {tr('公司資訊')}
            </p>
            {companyLinks.map((l) => (
              <SecondaryNavLink
                key={l.href}
                href={l.href}
                label={tr(l.label)}
                active={isUnder(pathname, l.href)}
              />
            ))}
          </div>
        );

      case 'finance':
        return (
          <div className="space-y-1">
            <p className="px-2.5 pb-1 text-xs font-semibold text-td-muted">
              {tr('全公司財會與資產')}
            </p>
            {financeLinks.map((l) => {
              if (l.label === '預算管理平台') {
                const isBudgetActive = isUnder(pathname, '/budget-codes');
                return (
                  <div key={l.href} className="space-y-1">
                    <button
                      type="button"
                      onClick={() => setBudgetMenuOpen((v) => !v)}
                      aria-expanded={budgetMenuOpen}
                      className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-sm transition ${
                        isBudgetActive
                          ? 'bg-td-blue-light/60 font-semibold text-td-blue'
                          : 'text-td-blue-dark hover:bg-td-subtle'
                      }`}
                    >
                      <span className="truncate">{tr('預算管理平台')}</span>
                      <GroupChevron open={budgetMenuOpen} />
                    </button>

                    {budgetMenuOpen && (
                      <div className="ml-2.5 space-y-0.5 border-l border-td-border pl-2">
                        {budgetLinks.map((sub) => {
                          const isSubActive =
                            sub.href === '/budget-codes/projects'
                              ? pathname === '/budget-codes' ||
                                isUnder(pathname, sub.href)
                              : sub.href === '/budget-codes/overview'
                                ? pathname === '/budget-codes/overview' ||
                                  pathname === '/budget-codes/define' ||
                                  pathname === '/budget-codes/dispatch'
                                : isUnder(pathname, sub.href);
                          return (
                            <Link
                              key={sub.href}
                              href={sub.href}
                              aria-current={isSubActive ? 'page' : undefined}
                              className={`flex items-center justify-between rounded-md px-2.5 py-1.5 text-sm transition ${
                                isSubActive
                                  ? 'bg-td-blue-light font-semibold text-td-blue'
                                  : 'text-td-muted hover:bg-td-subtle hover:text-td-blue-dark'
                              }`}
                            >
                              <span className="truncate">{tr(sub.label)}</span>
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              }

              const isLinkActive =
                l.href === '/assets'
                  ? pathname === '/assets' ||
                    isUnder(pathname, '/assets/import') ||
                    isUnder(pathname, '/assets/fields')
                  : isUnder(pathname, l.href);
              return (
                <SecondaryNavLink
                  key={l.href}
                  href={l.href}
                  label={tr(l.label)}
                  active={isLinkActive}
                />
              );
            })}
          </div>
        );

      case 'admin':
        return (
          <div className="space-y-1">
            <p className="px-2.5 pb-1 text-xs font-semibold text-td-muted">
              {tr('系統管理設定')}
            </p>
            {adminLinks.filter((l) => {
              if (
                !flags.company_info_hub &&
                (l.href === '/admin/announcements' ||
                  l.href === '/admin/regulations' ||
                  l.href === '/admin/surveys')
              ) {
                return false;
              }
              return true;
            }).map((l) => (
              <SecondaryNavLink
                key={l.href}
                href={l.href}
                label={tr(l.label)}
                active={isUnder(pathname, l.href)}
              />
            ))}
          </div>
        );

      case 'tools':
        return (
          <div className="space-y-1">
            <p className="px-2.5 pb-1 text-xs font-semibold text-td-muted">
              {tr('實用工具箱')}
            </p>
            {TOOL_SUB_LINKS.filter(isOpen).map((l) => (
              <SecondaryNavLink
                key={l.href}
                href={l.href}
                label={tr(l.label)}
                active={l.href === '/tools' ? pathname === '/tools' : isUnder(pathname, l.href)}
              />
            ))}
          </div>
        );

      default:
        return null;
    }
  }

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-td-surface print:block print:h-auto print:w-full print:overflow-visible print:bg-white">
      {/* Column 1: M3 Canonical Navigation Rail */}
      {!isFramelessRoute && (
      <aside
        aria-label="主導覽列"
        className="contents print:hidden md:flex md:w-[72px] md:shrink-0 md:flex-col md:items-center md:justify-between md:border-r md:border-td-border md:bg-td-rail md:py-3 md:print:hidden"
      >
        <div className="hidden w-full flex-col items-center gap-2.5 px-1.5 md:flex">
          <Link
            href={homeHref}
            onClick={() => setSecondaryCollapsed(false)}
            title={flags.company_info_hub ? t.shell.companyInfoTooltip : 'ACCSYS'}
            aria-current={activeSection === 'company' && flags.company_info_hub ? 'page' : undefined}
            className="group flex flex-col items-center gap-1 focus-visible:outline-none"
          >
            <span
              className={`flex h-9 w-9 items-center justify-center rounded-lg bg-white p-1.5 transition group-focus-visible:ring-2 group-focus-visible:ring-td-blue/40 ${
                activeSection === 'company' && flags.company_info_hub
                  ? 'ring-2 ring-td-blue'
                  : 'ring-1 ring-td-border group-hover:ring-td-border-strong'
              }`}
            >
              <Image
                src={mark}
                alt="ACCSYS"
                className="h-full w-full object-contain"
                sizes="36px"
                loading="eager"
              />
            </span>
            {(activeSection === 'project' || (hasSecondaryRail && secondaryCollapsed)) && (
              <AccsysWordmark size="xs" />
            )}
          </Link>

          <div className="h-px w-8 bg-slate-200" />

          {/* Primary Module Destinations: full-rail hit target + M3 active indicator pill */}
          <nav className="flex w-full flex-col items-center gap-1.5">
            {primaryItems
              .filter((item) => item.visible)
              .map((item) => {
                const isActive = activeSection === item.key;
                return (
                  <Link
                    key={item.key}
                    href={item.href}
                    onClick={() => setSecondaryCollapsed(false)}
                    title={item.label}
                    aria-current={isActive ? 'page' : undefined}
                    className={`group relative flex w-full flex-col items-center justify-center rounded-lg py-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
                      isActive
                        ? 'text-td-blue'
                        : 'text-td-muted hover:text-td-blue-dark'
                    }`}
                  >
                    <span
                      className={`relative flex h-7 w-11 items-center justify-center rounded-full transition-colors ${
                        isActive
                          ? 'bg-td-blue/12 text-td-blue'
                          : 'group-hover:bg-white/80'
                      }`}
                    >
                      <NavRailIcon name={item.key} active={isActive} />
                      {item.badge != null && item.badge > 0 && (
                        <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-td-blue px-1 font-mono text-xs font-semibold leading-none tabular-nums text-white">
                          {item.badge > 99 ? '99+' : item.badge}
                        </span>
                      )}
                    </span>
                    <span className={`mt-1 text-xs leading-tight tracking-tight ${isActive ? 'font-semibold text-td-blue' : 'font-normal'}`}>
                      {item.shortLabel}
                    </span>
                  </Link>
                );
              })}
          </nav>
        </div>

        {/* Bottom Controls */}
        <div className="contents md:flex md:flex-col md:items-center md:gap-2.5">
          <PwaInstallButton variant="rail-icon" />
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            title={`${tr('快速搜尋與跳轉')} (⌘K)`}
            aria-label={`${tr('快速搜尋與跳轉')} (⌘K)`}
            className="hidden h-9 w-9 items-center justify-center rounded-xl border border-td-border/90 bg-white text-td-muted shadow-2xs transition hover:border-td-blue/60 hover:text-td-blue focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/35 md:flex"
          >
            <IconSearch className="h-4 w-4" />
          </button>
          <div className="hidden md:block">
            <LanguageSwitcher variant="rail" />
          </div>
          {/* Desktop left rail assistant widget (on mobile, AI Chat & Notifications live in the bottom thumb bar) */}
          {flags.global_floating_assistant && (
            <div className="hidden md:block md:print:hidden">
              <GlobalAssistant enabled={flags.global_floating_assistant} />
            </div>
          )}
          <div className="hidden md:block">
            <EmployeeAccountPopover profile={profile} featureFlags={flags} />
          </div>
        </div>
      </aside>
      )}

      {/* Column 2: Crisp White Context Navigation Pane */}
      {!isFramelessRoute && hasSecondaryRail && (
        <aside
          aria-label="次選單"
          className={`hidden shrink-0 flex-col border-r border-td-border bg-white transition-all duration-150 md:flex print:hidden ${
            secondaryCollapsed ? 'w-12' : 'w-56'
          }`}
        >
          <div className="flex h-12 items-center justify-between border-b border-td-border px-3">
            {!secondaryCollapsed && (
              <div className="min-w-0">
                <AccsysWordmark size="md" />
              </div>
            )}
            <button
              type="button"
              onClick={() => setSecondaryCollapsed((v) => !v)}
              title={secondaryCollapsed ? t.shell.expandSubmenu : t.shell.collapseSubmenu}
              aria-label={secondaryCollapsed ? t.shell.expandSubmenu : t.shell.collapseSubmenu}
              className="rounded-md p-1.5 text-td-muted transition-colors hover:bg-td-line hover:text-td-blue-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/35"
            >
              <IconSidebarCollapse collapsed={secondaryCollapsed} className="h-4 w-4" />
            </button>
          </div>

          {!secondaryCollapsed && (
            <div className="border-b border-td-line px-2.5 py-2">
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="flex w-full items-center justify-between gap-2 rounded-md border border-td-border-strong bg-td-subtle px-2.5 py-1.5 text-xs text-td-muted transition hover:border-td-hover hover:bg-white hover:text-td-blue-dark"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <IconSearch className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{tr('快捷搜尋')}</span>
                </span>
                <kbd className="shrink-0 rounded border border-td-border bg-white px-1 py-0.5 font-mono text-xs text-td-muted">
                  ⌘K
                </kbd>
              </button>
            </div>
          )}

          {!secondaryCollapsed && (
            <div className="flex-1 overflow-y-auto px-2.5 py-3">
              {renderSecondaryContent()}
            </div>
          )}
        </aside>
      )}

      {/* Column 3: Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden print:block print:overflow-visible">
        {/* Mobile Top Bar (supports iOS standalone status bar safe area) */}
        {!isFramelessRoute && (
        <header className="flex min-h-12 shrink-0 items-center justify-between border-b border-td-border bg-white px-3 pt-[env(safe-area-inset-top)] md:hidden print:hidden">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="flex h-11 w-11 items-center justify-center rounded-md border border-td-border-strong bg-white text-td-blue-dark hover:bg-td-subtle"
              aria-label={t.common.openMenu}
            >
              <IconMenu className="h-4 w-4" />
            </button>
            <Link
              href={homeHref}
              aria-label="ACCSYS"
              className="flex items-center gap-1.5"
            >
              <Image
                src={mark}
                alt=""
                className="h-5 w-7 shrink-0 object-contain mix-blend-multiply"
                sizes="28px"
                loading="eager"
              />
              <AccsysWordmark size="sm" />
            </Link>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label={tr('快速搜尋與跳轉')}
              className="flex h-11 w-11 items-center justify-center rounded-md border border-td-border-strong bg-white text-td-blue-dark hover:bg-td-subtle"
            >
              <IconSearch className="h-4 w-4" />
            </button>
            <LanguageSwitcher variant="rail" />
            <EmployeeAccountPopover profile={profile} featureFlags={flags} />
          </div>
        </header>
        )}

        {!isFramelessRoute && <PwaMobileInstallBanner />}

        {/* Mobile Drawer (opens from top-left menu) */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 flex md:hidden">
            <div className="flex h-full w-72 flex-col bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] shadow-xl">
              <div className="mb-3 flex items-center justify-between border-b border-td-line pb-3">
                <Link
                  href={flags.ai_chat ? '/tools/ai-chat' : '/applications'}
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="ACCSYS"
                  className="flex items-center gap-1.5 hover:opacity-85"
                >
                  <Image
                    src={mark}
                    alt=""
                    className="h-5 w-7 shrink-0 object-contain mix-blend-multiply"
                    sizes="28px"
                    loading="eager"
                  />
                  <AccsysWordmark size="sm" />
                </Link>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex h-11 w-11 items-center justify-center rounded-md text-td-muted hover:bg-td-line"
                  aria-label={t.common.closeMenu}
                >
                  <IconClose className="h-4 w-4" />
                </button>
              </div>
              <div className="mb-3 flex items-center justify-between border-b border-td-line pb-3">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-td-muted">
                  <IconGlobe className="h-3.5 w-3.5" />
                  {t.common.language}
                </span>
                <LanguageSwitcher variant="row" />
              </div>
              <div className="space-y-1 border-b border-td-line pb-3">
                {primaryItems
                  .filter((i) => i.visible)
                  .map((item) => (
                    <Link
                      key={item.key}
                      href={item.href}
                      onClick={() => setMobileMenuOpen(false)}
                      aria-current={activeSection === item.key ? 'page' : undefined}
                      className={`flex items-center justify-between rounded-md px-3 py-2 text-sm font-semibold ${
                        activeSection === item.key
                          ? 'bg-td-blue-light text-td-blue'
                          : 'text-td-blue-dark hover:bg-td-subtle'
                      }`}
                    >
                      <span>{item.label}</span>
                      {item.badge != null && item.badge > 0 && (
                        <span className="badge-pending">
                          {item.badge}
                        </span>
                      )}
                    </Link>
                  ))}
                <Link
                  href="/notifications"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-current={pathname.startsWith('/notifications') ? 'page' : undefined}
                  className={`flex items-center justify-between rounded-md px-3 py-2 text-sm font-semibold ${
                    pathname.startsWith('/notifications')
                      ? 'bg-td-blue-light text-td-blue'
                      : 'text-td-blue-dark hover:bg-td-subtle'
                  }`}
                >
                  <span>{tr('個人通知與推播設定')}</span>
                </Link>
              </div>
              <div
                className="mt-3 flex-1 overflow-y-auto"
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('a')) setMobileMenuOpen(false);
                }}
              >
                {renderSecondaryContent()}
              </div>
            </div>
            <button
              type="button"
              className="flex-1 bg-td-blue-dark/40"
              onClick={() => setMobileMenuOpen(false)}
              aria-label={t.common.closeMenu}
            />
          </div>
        )}

        {/* Main Viewport */}
        <div
          className={`flex-1 min-h-0 ${
            pathname.startsWith('/tools/ai-chat')
              ? 'overflow-hidden'
              : 'overflow-y-auto overscroll-y-contain'
          } print:overflow-visible`}
        >
          {flags.ai_chat && !blockedGuardView && <AiChatApp />}
          {blockedGuardView ??
            (pathname.startsWith('/tools/ai-chat') && flags.ai_chat ? null : children)}
        </div>

        {/* Mobile / PWA Bottom Thumb Navigation Bar (supports iOS Home Indicator safe area) */}
        {!isFramelessRoute && (
        <nav
          aria-label="手機底部快速導覽"
          className="shrink-0 border-t border-td-border bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden print:hidden"
        >
          <div className="grid min-h-[54px] grid-cols-5 items-center px-1">
            <Link
              href="/applications"
              aria-current={activeSection === 'tasks' && !pathname.startsWith('/notifications') ? 'page' : undefined}
              className={`relative flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-md transition active:scale-95 ${
                activeSection === 'tasks' && !pathname.startsWith('/notifications')
                  ? 'font-semibold text-td-blue'
                  : 'text-td-muted hover:text-td-blue-dark'
              }`}
            >
              <span
                className={`relative flex h-6 w-10 items-center justify-center rounded-full ${
                  activeSection === 'tasks' && !pathname.startsWith('/notifications')
                    ? 'bg-td-blue/12 text-td-blue'
                    : ''
                }`}
              >
                <NavRailIcon name="tasks" active={activeSection === 'tasks' && !pathname.startsWith('/notifications')} />
                {counts.total > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-td-blue px-1 font-mono text-xs font-semibold leading-none tabular-nums text-white">
                    {counts.total > 99 ? '99+' : counts.total}
                  </span>
                )}
              </span>
              <span className="text-xs leading-tight">
                {locale === 'en' ? 'Tasks' : locale === 'ja' ? '待辦' : '我的待辦'}
              </span>
            </Link>

            <Link
              href="/forms"
              aria-current={activeSection === 'approvals' ? 'page' : undefined}
              className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-md transition active:scale-95 ${
                activeSection === 'approvals'
                  ? 'font-semibold text-td-blue'
                  : 'text-td-muted hover:text-td-blue-dark'
              }`}
            >
              <span
                className={`flex h-6 w-10 items-center justify-center rounded-full ${
                  activeSection === 'approvals' ? 'bg-td-blue/12 text-td-blue' : ''
                }`}
              >
                <NavRailIcon name="approvals" active={activeSection === 'approvals'} />
              </span>
              <span className="text-xs leading-tight">
                {locale === 'en' ? 'Forms' : locale === 'ja' ? '申請' : '簽核管理'}
              </span>
            </Link>

            {flags.ai_chat ? (
              <Link
                href="/tools/ai-chat"
                aria-current={activeSection === 'ai' ? 'page' : undefined}
                className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-md transition active:scale-95 ${
                  activeSection === 'ai'
                    ? 'font-semibold text-td-blue'
                    : 'text-td-muted hover:text-td-blue-dark'
                }`}
              >
                <span
                  className={`flex h-6 w-10 items-center justify-center rounded-full ${
                    activeSection === 'ai' ? 'bg-td-blue/12 text-td-blue' : ''
                  }`}
                >
                  <NavRailIcon name="ai" active={activeSection === 'ai'} />
                </span>
                <span className="text-xs leading-tight">
                  {locale === 'en' ? 'AI' : locale === 'ja' ? 'AI' : 'AI 助手'}
                </span>
              </Link>
            ) : (
              <Link
                href="/tools"
                aria-current={activeSection === 'tools' ? 'page' : undefined}
                className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-md transition active:scale-95 ${
                  activeSection === 'tools'
                    ? 'font-semibold text-td-blue'
                    : 'text-td-muted hover:text-td-blue-dark'
                }`}
              >
                <span
                  className={`flex h-6 w-10 items-center justify-center rounded-full ${
                    activeSection === 'tools' ? 'bg-td-blue/12 text-td-blue' : ''
                  }`}
                >
                  <NavRailIcon name="tools" active={activeSection === 'tools'} />
                </span>
                <span className="text-xs leading-tight">
                  {locale === 'en' ? 'Tools' : locale === 'ja' ? 'ツール' : '工具區'}
                </span>
              </Link>
            )}

            <Link
              href="/notifications"
              aria-current={pathname.startsWith('/notifications') ? 'page' : undefined}
              className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-md transition active:scale-95 ${
                pathname.startsWith('/notifications')
                  ? 'font-semibold text-td-blue'
                  : 'text-td-muted hover:text-td-blue-dark'
              }`}
            >
              <span
                className={`flex h-6 w-10 items-center justify-center rounded-full ${
                  pathname.startsWith('/notifications') ? 'bg-td-blue/12 text-td-blue' : ''
                }`}
              >
                <svg
                  className="h-5 w-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={pathname.startsWith('/notifications') ? 2.1 : 1.75}
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M14.857 17.082a23.848 23.848 0 0 0 5.454-1.31A8.967 8.967 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.967 8.967 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0"
                  />
                </svg>
              </span>
              <span className="text-xs leading-tight">
                {locale === 'en' ? 'Alerts' : locale === 'ja' ? '通知' : '通知設定'}
              </span>
            </Link>

            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-expanded={mobileMenuOpen}
              className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-md transition active:scale-95 ${
                mobileMenuOpen ||
                activeSection === 'finance' ||
                activeSection === 'admin' ||
                activeSection === 'company' ||
                activeSection === 'project'
                  ? 'font-semibold text-td-blue'
                  : 'text-td-muted hover:text-td-blue-dark'
              }`}
            >
              <span
                className={`flex h-6 w-10 items-center justify-center rounded-full ${
                  mobileMenuOpen ||
                  activeSection === 'finance' ||
                  activeSection === 'admin' ||
                  activeSection === 'company' ||
                  activeSection === 'project'
                    ? 'bg-td-blue/12 text-td-blue'
                    : ''
                }`}
              >
                <IconMenu className="h-5 w-5" />
              </span>
              <span className="text-xs leading-tight">
                {locale === 'en' ? 'More' : locale === 'ja' ? 'メニュー' : '更多選單'}
              </span>
            </button>
          </div>
        </nav>
        )}
      </div>

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        categories={categories}
        featureFlags={flags}
        profile={profile}
        showFinance={showFinance}
        showAdmin={showAdmin}
      />
    </div>
  );
}

function GroupChevron({ open }: { open: boolean }) {
  return (
    <svg
      className={`h-4 w-4 shrink-0 text-td-muted transition-transform ${open ? 'rotate-180 text-td-blue' : ''}`}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={1.8}
      aria-hidden
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
    </svg>
  );
}

function SecondaryNavLink({
  href,
  label,
  badge,
  showZeroBadge,
  active,
  highlight,
}: {
  href: string;
  label: string;
  badge?: number;
  showZeroBadge?: boolean;
  active?: boolean;
  highlight?: boolean;
}) {
  const shouldRenderBadge =
    badge != null && (badge > 0 || (showZeroBadge && badge === 0));
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={`flex items-center justify-between rounded-md px-2.5 py-1.5 text-sm transition ${
        active
          ? 'bg-td-blue-light font-semibold text-td-blue'
          : highlight
            ? 'font-semibold text-td-blue hover:bg-td-subtle'
            : 'text-td-blue-dark hover:bg-td-subtle'
      }`}
    >
      <span className="truncate">{label}</span>
      {shouldRenderBadge && (
        <span
          className={`ml-2 rounded px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums ${
            badge > 0
              ? 'bg-td-blue-light text-[#1558B0] ring-1 ring-inset ring-[#BFDBFE]'
              : 'bg-td-line text-td-muted'
          }`}
        >
          {badge}
        </span>
      )}
    </Link>
  );
}
