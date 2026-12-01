import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getFormCatalog } from '@/lib/forms/catalog-server';

export default async function FormsHubPage() {
  if (!(await getCurrentEmployee())) redirect('/login?returnTo=/forms');
  const categories = await getFormCatalog();

  return (
    <div className="min-h-full">
      <header className="workspace-topbar">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-base font-semibold text-td-blue-dark">申請表單總覽</h1>
          <span className="hidden text-xs text-td-muted sm:inline">
            依業務類型選擇表單發起簽核；已送出單據可於「我的待辦」追蹤進度
          </span>
        </div>
        <Link href="/applications" className="btn-secondary !min-h-8 !px-3 !py-1 text-xs">
          前往我的單據
        </Link>
      </header>

      <main className="page-shell space-y-5">
        {categories.map((category) => (
          <section key={category.id} id={category.id} className="card scroll-mt-20 space-y-3.5">
            <div className="border-b border-slate-100 pb-3">
              <h2 className="text-sm font-semibold text-td-blue-dark">{category.title}</h2>
              <p className="mt-0.5 text-xs text-td-muted">{category.description}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {category.forms.map((f) => (
                <Link
                  key={f.href}
                  href={f.href}
                  className="group flex flex-col justify-between rounded-md border border-td-border bg-white p-3.5 transition hover:border-td-blue hover:bg-[#F8FAFC]"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-td-blue-dark group-hover:text-td-blue">
                        {f.title}
                      </span>
                      <span className="shrink-0 text-xs font-semibold text-td-blue opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                        建立 →
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-td-muted">{f.description}</p>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}
