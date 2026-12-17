import type { ReactNode } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import type { FormCategory, FormEntry } from '@/lib/forms/catalog';
import { getFormCatalog } from '@/lib/forms/catalog-server';

function FormCardIcon({ categoryId, index }: { categoryId: string; index: number }): ReactNode {
  if (categoryId === 'procurement') {
    if (index === 0) {
      return (
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
      );
    }
    if (index === 1) {
      return (
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" />
        </svg>
      );
    }
    if (index === 2) {
      return (
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      );
    }
    return (
      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 8.25h19.5M2.25 9h19.5m-16.5 5.25h6m-6 2.25h3m-3.75 3h15a2.25 2.25 0 002.25-2.25V6.75A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25v10.5A2.25 2.25 0 004.5 19.5z" />
      </svg>
    );
  }

  switch (categoryId) {
    case 'expense':
      return (
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v12m-3-2.818l.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      );
    case 'seal':
      return (
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
        </svg>
      );
    case 'budget':
      return (
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" />
        </svg>
      );
    case 'asset':
    default:
      return (
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z" />
        </svg>
      );
  }
}

function FormQuickCard({
  form,
  categoryId,
  index,
  showPipelineStep,
}: {
  form: FormEntry;
  categoryId: string;
  index: number;
  showPipelineStep: boolean;
}) {
  return (
    <Link
      href={form.href}
      className="group relative flex items-start gap-3.5 rounded-card border border-td-border bg-white p-4 shadow-card transition-colors duration-150 hover:border-td-blue hover:bg-td-blue-light/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-td-subtle text-td-blue-dark ring-1 ring-inset ring-td-border transition-colors duration-150 group-hover:bg-td-blue group-hover:text-white group-hover:ring-td-blue">
        <FormCardIcon categoryId={categoryId} index={index} />
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <span className="text-sm font-semibold leading-5 text-td-blue-dark transition-colors group-hover:text-td-blue">
            {form.title}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {showPipelineStep && (
              <span className="rounded bg-td-line px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-td-muted group-hover:bg-td-blue-light group-hover:text-td-blue">
                {index + 1}
              </span>
            )}
            <svg
              className="mt-0.5 h-4 w-4 text-td-faint transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-td-blue"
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
        <p className="mt-1 text-xs leading-5 text-td-muted">{form.description}</p>
      </div>
    </Link>
  );
}

function CategorySection({
  category,
  compact,
}: {
  category: FormCategory;
  compact?: boolean;
}) {
  const isFourStepChain = category.id === 'procurement' && category.forms.length === 4;
  const gridCols = compact
    ? category.forms.length >= 2
      ? 'grid-cols-1 sm:grid-cols-2'
      : 'grid-cols-1'
    : isFourStepChain
      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';

  return (
    <section id={category.id} className="scroll-mt-20 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-td-border pb-2">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h2 className="text-sm font-bold text-td-blue-dark">{category.title}</h2>
          <p className="text-xs text-td-muted">{category.description}</p>
        </div>
        <span className="font-mono text-xs tabular-nums text-td-muted">
          {category.forms.length} 項表單
        </span>
      </div>

      <div className={`grid gap-3.5 ${gridCols}`}>
        {category.forms.map((f, idx) => (
          <FormQuickCard
            key={f.href}
            form={f}
            categoryId={category.id}
            index={idx}
            showPipelineStep={isFourStepChain}
          />
        ))}
      </div>
    </section>
  );
}

export default async function FormsHubPage() {
  if (!(await getCurrentEmployee())) redirect('/login?returnTo=/forms');
  const categories = await getFormCatalog();

  const fullWidthCategories = categories.filter((c) => c.forms.length >= 3);
  const compactCategories = categories.filter((c) => c.forms.length > 0 && c.forms.length < 3);

  return (
    <div className="min-h-full">
      <header className="workspace-topbar">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h1 className="text-base font-semibold text-td-blue-dark">申請表單總覽</h1>
          <span className="text-xs text-td-muted">依業務流程選擇要發起的電子表單</span>
        </div>
        <Link href="/applications" className="btn-secondary !min-h-8 !px-3 !py-1 text-xs">
          前往我的單據
        </Link>
      </header>

      <main className="page-shell space-y-7">
        {fullWidthCategories.map((category) => (
          <CategorySection key={category.id} category={category} />
        ))}

        {compactCategories.length > 0 && (
          <div
            className={`grid gap-6 ${
              compactCategories.length >= 2 ? 'lg:grid-cols-2' : 'grid-cols-1'
            }`}
          >
            {compactCategories.map((category) => (
              <CategorySection key={category.id} category={category} compact />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
