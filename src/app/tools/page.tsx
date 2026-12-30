import type { ReactNode } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { isPathClosed } from '@/lib/authz/role-modules';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';
import { getServerI18n } from '@/lib/i18n/server';
import { TOOL_CATALOG } from './catalog';

function ToolCardIcon({ id }: { id: string }): ReactNode {
  switch (id) {
    case 'staff-guide':
      return (
        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25" />
        </svg>
      );
    case 'pdf-editor':
      return (
        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
        </svg>
      );
    case 'cad-3d-viewer':
    default:
      return (
        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M21 7.5l-9-5.25L3 7.5m18 0l-9 5.25m9-5.25v9l-9 5.25M3 7.5l9 5.25M3 7.5v9l9 5.25m0-9v9" />
        </svg>
      );
  }
}

export default async function ToolsHubPage() {
  await assertFeatureEnabledForPath('/tools');
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login?returnTo=/tools');
  const { t } = await getServerI18n();
  const activeTools = TOOL_CATALOG.filter((tool) => tool.status === 'ready' && !isPathClosed(employee.roleClosures ?? [], tool.href));

  return (
    <div className="min-h-full">
      <header className="workspace-topbar">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h1 className="text-base font-semibold text-td-blue-dark">{t.toolsPage.title}</h1>
          <span className="text-xs text-td-muted">{t.toolsPage.subtitle}</span>
        </div>
      </header>

      <main className="page-shell">
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {activeTools.map((tool) => {
            const title =
              tool.id === 'pdf-editor'
                ? t.toolsPage.pdfEditorTitle
                : tool.id === 'cad-3d-viewer'
                  ? t.toolsPage.cadViewerTitle
                  : tool.title;
            const desc =
              tool.id === 'pdf-editor'
                ? t.toolsPage.pdfEditorDesc
                : tool.id === 'cad-3d-viewer'
                  ? t.toolsPage.cadViewerDesc
                  : tool.description;
            const badge = tool.badge || t.toolsPage.statusReady;

            return (
              <Link
                key={tool.id}
                href={tool.href}
                className="group relative flex items-start gap-3.5 rounded-card border border-td-border bg-white p-4 shadow-card transition-colors duration-150 hover:border-td-blue hover:bg-td-blue-light/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 sm:p-5"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-td-subtle text-td-blue-dark ring-1 ring-inset ring-td-border transition-colors duration-150 group-hover:bg-td-blue group-hover:text-white group-hover:ring-td-blue">
                  <ToolCardIcon id={tool.id} />
                </span>

                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-sm font-semibold leading-5 text-td-blue-dark transition-colors group-hover:text-td-blue sm:text-base">
                      {title}
                    </h2>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="badge-approved">{badge}</span>
                      <svg
                        className="h-4 w-4 text-td-faint transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-td-blue"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                      </svg>
                    </div>
                  </div>
                  <p className="mt-1.5 text-xs leading-5 text-td-muted">{desc}</p>
                </div>
              </Link>
            );
          })}
        </section>
      </main>
    </div>
  );
}
