'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ApprovalMasterDetailHub } from '@/app/applications/approval-hub-client';
import { SimilarResultsNote } from '@/app/components/similar-results-note';
import { IconSearch } from '@/app/components/ui-icons';
import type {
  MyApplicationCategoryKey,
  MyApplicationItem,
  PendingApprovalRichItem,
} from '@/lib/applications/my-applications';
import { filterByKeyword } from '@/lib/case-tracking/keyword';
import { useI18n } from '@/lib/i18n/context';

function buildFilterHref(
  basePath: string,
  params: { status?: string; cat?: string; q?: string }
) {
  const usp = new URLSearchParams();
  if (params.status && params.status !== 'all') usp.set('status', params.status);
  if (params.cat && params.cat !== 'all') usp.set('cat', params.cat);
  if (params.q && params.q.trim()) usp.set('q', params.q.trim());
  const qs = usp.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

const countBy = (keys: string[]) => {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
};

/** 狀態、群組與關鍵字篩選；關鍵字邊打邊過濾，不需重新載入頁面。 */
export function ApplicationsBrowser({
  basePath,
  activeStatus,
  activeCat,
  categories,
  pendingApprovals,
  myItems,
  texts,
}: {
  basePath: '/applications' | '/approvals';
  activeStatus: string;
  activeCat: string;
  categories: Array<{ key: MyApplicationCategoryKey; label: string }>;
  pendingApprovals: PendingApprovalRichItem[];
  myItems: MyApplicationItem[];
  /** 各單據的表單內容文字（廠商、預算來源…），以單據 id 為鍵。 */
  texts: Record<string, string[]>;
}) {
  const { t, tr } = useI18n();
  const initialQuery = useSearchParams().get('q') ?? '';
  const [text, setText] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const deferredQuery = useDeferredValue(query);

  // 網址跟著關鍵字走，重新整理或從單據返回時保留篩選
  useEffect(() => {
    const timer = setTimeout(() => {
      const href = buildFilterHref(basePath, { status: activeStatus, cat: activeCat, q: query });
      if (href !== window.location.pathname + window.location.search) window.history.replaceState(null, '', href);
    }, 300);
    return () => clearTimeout(timer);
  }, [basePath, activeStatus, activeCat, query]);

  const statusTabs = [
    { key: 'all', label: t.approvalsPage.tabs.all },
    { key: 'to_approve', label: t.approvalsPage.tabs.toApprove },
    { key: 'pending_approval', label: t.approvalsPage.tabs.pendingApproval },
    { key: 'returned', label: t.approvalsPage.tabs.returned },
    { key: 'approved', label: t.approvalsPage.tabs.approved },
    { key: 'withdrawn', label: tr('已撤回') },
  ] as const;

  const { items: matched, onlySimilar } = useMemo(
    () =>
      filterByKeyword([...pendingApprovals, ...myItems], deferredQuery, (item) => [
        item.caseNumber,
        item.formLabel,
        tr(item.formLabel),
        item.categoryLabel,
        item.summary,
        item.currentNodeLabel ?? '',
        ...('applicantName' in item ? [item.applicantName] : item.pendingApproverNames),
        ...(item.progress?.steps.flatMap((s) => [s.label, s.name ?? '']) ?? []),
        ...(texts[item.id] ?? []),
      ]),
    [pendingApprovals, myItems, deferredQuery, texts, tr]
  );

  const matchedSet = useMemo(() => new Set<unknown>(matched), [matched]);
  const matchedApprovals = useMemo(() => pendingApprovals.filter((i) => matchedSet.has(i)), [pendingApprovals, matchedSet]);
  const matchedMyItems = useMemo(() => myItems.filter((i) => matchedSet.has(i)), [myItems, matchedSet]);

  const countByStatus = countBy(matchedMyItems.map((i) => i.status));
  const countByCat = countBy(matched.map((i) => i.categoryKey));
  const toApproveCount = matchedApprovals.length;
  const totalCombinedCount = matched.length;

  const showApprovalsSection = activeStatus === 'all' || activeStatus === 'to_approve';
  const showMyItemsSection = activeStatus !== 'to_approve';
  const shownApprovals = useMemo(
    () => (showApprovalsSection ? matchedApprovals.filter((i) => activeCat === 'all' || i.categoryKey === activeCat) : []),
    [matchedApprovals, showApprovalsSection, activeCat]
  );
  const shownMyItems = useMemo(
    () =>
      showMyItemsSection
        ? matchedMyItems.filter(
            (i) =>
              (activeCat === 'all' || i.categoryKey === activeCat) &&
              (activeStatus === 'all' || i.status === activeStatus)
          )
        : [],
    [matchedMyItems, showMyItemsSection, activeCat, activeStatus]
  );

  return (
    <>
      {/* Unified Underline Tabs + Search & Category Filter Card */}
      <section className="overflow-hidden rounded-card border border-td-border bg-white shadow-card">
        <div className="flex flex-col border-b border-td-border lg:flex-row lg:items-center lg:justify-between lg:px-4">
          <nav
            aria-label="單據狀態篩選"
            className="no-scrollbar -mb-px flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-td-line px-3 lg:border-b-0 lg:px-0"
          >
            {statusTabs.map((tab) => {
              const count =
                tab.key === 'all'
                  ? totalCombinedCount
                  : tab.key === 'to_approve'
                    ? toApproveCount
                    : (countByStatus.get(tab.key) ?? 0);
              const isActive = activeStatus === tab.key;
              return (
                <Link
                  key={tab.key}
                  href={buildFilterHref(basePath, { status: tab.key, cat: activeCat, q: text })}
                  aria-current={isActive ? 'page' : undefined}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-semibold transition ${
                    isActive
                      ? 'border-td-blue text-td-blue'
                      : 'border-transparent text-td-muted hover:border-td-border-strong hover:text-td-blue-dark'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-xs tabular-nums ${
                      isActive
                        ? 'bg-td-blue-light text-td-blue'
                        : tab.key === 'to_approve' && count > 0
                          ? 'bg-[#FFFBEB] text-[#B45309] ring-1 ring-inset ring-[#FDE68A]'
                          : 'bg-td-line text-td-muted'
                    }`}
                  >
                    {count}
                  </span>
                </Link>
              );
            })}
          </nav>

          <form
            role="search"
            className="flex items-center gap-1.5 px-3 py-2 lg:px-0"
            onSubmit={(e) => e.preventDefault()}
          >
            <div className="relative min-w-0 flex-1 lg:flex-none">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-td-muted" />
              <input
                type="search"
                aria-label={t.common.search}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  // 注音、拼音組字中先不過濾，選好字再套用
                  if (!(e.nativeEvent as InputEvent).isComposing) setQuery(e.target.value);
                }}
                onCompositionEnd={(e) => setQuery(e.currentTarget.value)}
                placeholder={t.approvalsPage.searchPlaceholder}
                className="h-9 w-full rounded-md border border-td-border-strong bg-white pl-8 pr-2.5 text-base text-td-blue-dark placeholder:text-td-faint focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/20 md:h-8 md:text-xs lg:w-80"
              />
            </div>
            {(activeStatus !== 'all' || activeCat !== 'all' || text) && (
              <Link
                href={basePath}
                onClick={() => {
                  setText('');
                  setQuery('');
                }}
                className="shrink-0 px-1.5 text-xs font-medium text-td-muted hover:text-td-blue"
              >
                {t.common.reset}
              </Link>
            )}
          </form>
        </div>

        {/* Clean Rectangular Segmented Category Filter */}
        <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto bg-td-subtle px-3.5 py-2 sm:flex-wrap sm:px-4">
          <span className="mr-1 shrink-0 text-xs font-semibold text-td-muted">
            {t.approvalsPage.groupFilterLabel}
          </span>
          <Link
            href={buildFilterHref(basePath, { status: activeStatus, cat: 'all', q: text })}
            className={`shrink-0 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-semibold transition sm:py-0.5 ${
              activeCat === 'all'
                ? 'border-td-blue bg-td-blue-light text-td-blue'
                : 'border-td-border-strong bg-white text-td-blue-dark hover:bg-td-subtle'
            }`}
          >
            {t.approvalsPage.allGroups} ({totalCombinedCount})
          </Link>
          {categories.map(({ key: catKey, label }) => {
            const count = countByCat.get(catKey) ?? 0;
            if (count === 0 && activeCat !== catKey) return null;
            const isActive = activeCat === catKey;
            return (
              <Link
                key={catKey}
                href={buildFilterHref(basePath, { status: activeStatus, cat: catKey, q: text })}
                className={`shrink-0 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-semibold transition sm:py-0.5 ${
                  isActive
                    ? 'border-td-blue bg-td-blue-light text-td-blue'
                    : 'border-td-border-strong bg-white text-td-blue-dark hover:bg-td-subtle'
                }`}
              >
                {tr(label)} ({count})
              </Link>
            );
          })}
        </div>
      </section>

      {onlySimilar && <SimilarResultsNote query={query} />}

      <ApprovalMasterDetailHub
        pendingApprovals={shownApprovals}
        myItems={shownMyItems}
        showApprovalsSection={showApprovalsSection}
        showMyItemsSection={showMyItemsSection}
        emptyToApproveLinkHref={
          activeStatus === 'to_approve'
            ? buildFilterHref(basePath, { status: 'all', cat: activeCat, q: text })
            : undefined
        }
        totalMyCount={myItems.length}
      />
    </>
  );
}
