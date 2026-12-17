import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';
import { getServerI18n } from '@/lib/i18n/server';
import {
  canManageRegulations,
  getRegulationCategoryMeta,
  listRegulations,
  REGULATION_CATEGORIES,
} from '@/lib/regulations/service';

export const dynamic = 'force-dynamic';

export default async function RegulationsPage({
  searchParams,
}: {
  searchParams: Promise<{ cat?: string; q?: string }>;
}) {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login');
  await assertFeatureEnabledForPath('/regulations');

  const [{ t, tr }, sp] = await Promise.all([getServerI18n(), searchParams]);
  const activeCat = typeof sp.cat === 'string' && sp.cat.trim() ? sp.cat.trim() : 'all';
  const query = typeof sp.q === 'string' ? sp.q.trim() : '';

  const [allPublished, filtered, canManage] = await Promise.all([
    listRegulations({ manage: false }),
    listRegulations({
      category: activeCat === 'all' ? undefined : activeCat,
      query: query || undefined,
      manage: false,
    }),
    canManageRegulations(employee),
  ]);

  const countByCat = new Map<string, number>();
  for (const r of allPublished) {
    countByCat.set(r.category, (countByCat.get(r.category) ?? 0) + 1);
  }

  const categoryOrder = REGULATION_CATEGORIES.map((c) => c.key as string);
  const groupedSections = REGULATION_CATEGORIES.map((cat) => ({
    cat,
    items: filtered.filter((r) => r.category === cat.key),
  })).filter((section) => section.items.length > 0);

  const otherItems = filtered.filter((r) => !categoryOrder.includes(r.category));
  if (otherItems.length > 0) {
    groupedSections.push({
      cat: getRegulationCategoryMeta('general'),
      items: otherItems,
    });
  }

  return (
    <div className="min-h-full">
      {/* Compact Enterprise Workspace Topbar */}
      <div className="workspace-topbar">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-base font-semibold tracking-tight text-td-blue-dark">
            {t.regulationsPage.title}
          </h1>
          <span className="badge-withdrawn">共 {allPublished.length} 份規章</span>
          <span className="hidden text-xs text-td-muted sm:inline">
            {t.regulationsPage.subtitle}
          </span>
        </div>
        {canManage && (
          <Link href="/admin/regulations" className="btn-secondary !min-h-8 !px-3 !py-1 text-xs">
            {t.regulationsPage.manageBtn}
          </Link>
        )}
      </div>

      <main className="page-shell space-y-5">
        {/* Search & Architectural Category Filter Bar */}
        <section className="card space-y-3.5 !p-4">
          <form method="get" className="flex flex-wrap gap-2">
            {activeCat !== 'all' && <input type="hidden" name="cat" value={activeCat} />}
            <input
              type="text"
              name="q"
              defaultValue={query}
              placeholder={t.regulationsPage.searchPlaceholder}
              className="h-9 min-w-[16rem] flex-1 rounded-md border border-td-border-strong px-3 text-sm text-td-blue-dark focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/20"
            />
            <button type="submit" className="btn-primary text-xs">
              {t.regulationsPage.searchBtn}
            </button>
            {(query || activeCat !== 'all') && (
              <Link href="/regulations" className="btn-secondary text-xs">
                {t.regulationsPage.clearFilterBtn}
              </Link>
            )}
          </form>

          <div className="flex flex-wrap gap-1.5">
            <Link
              href={query ? `/regulations?q=${encodeURIComponent(query)}` : '/regulations'}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold transition ${
                activeCat === 'all'
                  ? 'border-td-blue bg-td-blue-light text-td-blue'
                  : 'border-td-border-strong bg-white text-td-blue-dark hover:bg-td-subtle'
              }`}
            >
              {t.regulationsPage.allCategories}
              <span className="font-mono text-xs text-td-muted">
                ({allPublished.length})
              </span>
            </Link>
            {REGULATION_CATEGORIES.map((cat) => {
              const count = countByCat.get(cat.key) ?? 0;
              const isActive = activeCat === cat.key;
              const href = query
                ? `/regulations?cat=${cat.key}&q=${encodeURIComponent(query)}`
                : `/regulations?cat=${cat.key}`;
              return (
                <Link
                  key={cat.key}
                  href={href}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold transition ${
                    isActive
                      ? 'border-td-blue bg-td-blue-light text-td-blue'
                      : 'border-td-border-strong bg-white text-td-blue-dark hover:bg-td-subtle'
                  }`}
                >
                  {tr(cat.label)}
                  <span className="font-mono text-xs text-td-muted">({count})</span>
                </Link>
              );
            })}
          </div>
        </section>

        {/* Grouped Category Sections */}
        {groupedSections.length === 0 ? (
          <div className="card p-8 text-center">
            <p className="text-sm text-td-muted">{t.regulationsPage.emptyMessage}</p>
          </div>
        ) : (
          <div className="space-y-7">
            {groupedSections.map(({ cat, items }) => (
              <section key={cat.key} className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-td-border pb-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="badge-pending">{tr(cat.label)}</span>
                    <h2 className="text-sm font-semibold text-td-blue-dark">
                      {cat.description}
                    </h2>
                  </div>
                  <span className="font-mono text-xs text-td-muted">
                    {t.regulationsPage.totalRegulationsCount(items.length)}
                  </span>
                </div>

                <ul className="grid gap-3.5 md:grid-cols-2">
                  {items.map((reg) => (
                    <li
                      key={reg.id}
                      className="card flex flex-col justify-between gap-3 !p-4 transition hover:border-td-hover"
                    >
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {reg.pinned && (
                              <span className="badge-returned">
                                {t.regulationsPage.coreRequiredBadge}
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-xs text-td-muted">
                            {t.regulationsPage.versionPrefix}
                            {reg.versionLabel}
                            {reg.effectiveDate
                              ? ` · ${t.regulationsPage.effectivePrefix} ${reg.effectiveDate}`
                              : ''}
                          </span>
                        </div>

                        <h3 className="text-base font-semibold text-td-blue-dark">
                          <Link
                            href={`/regulations/${reg.id}`}
                            className="hover:text-td-blue hover:underline"
                          >
                            {reg.title}
                          </Link>
                        </h3>

                        <p className="line-clamp-3 text-sm leading-relaxed text-td-muted">
                          {reg.summary || reg.body.slice(0, 160)}
                        </p>
                      </div>

                      <div className="space-y-2.5 border-t border-td-line pt-3">
                        {reg.relatedForms && reg.relatedForms.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-medium text-td-muted">
                              {t.regulationsPage.relatedFormsLabel}
                            </span>
                            {reg.relatedForms.map((f) => (
                              <span
                                key={f}
                                className="rounded border border-td-border bg-td-subtle px-2 py-0.5 text-xs font-medium text-td-blue-dark"
                              >
                                {tr(f)}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="text-td-muted">
                            {t.regulationsPage.ownerDeptPrefix}
                            {reg.ownerDepartment} · {t.regulationsPage.approverPrefix}
                            {tr(reg.approverTitle)}
                          </span>
                          <div className="flex items-center gap-3">
                            {reg.driveUrl && (
                              <a
                                href={reg.driveUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-medium text-td-muted hover:text-td-blue hover:underline"
                              >
                                {t.regulationsPage.originalPdfLink}
                              </a>
                            )}
                            <Link
                              href={`/regulations/${reg.id}`}
                              className="font-semibold text-td-blue hover:underline"
                            >
                              {t.regulationsPage.readFullLink}
                            </Link>
                          </div>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
