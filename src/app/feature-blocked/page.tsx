import Link from 'next/link';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<{ from?: string }>;

export default async function FeatureBlockedPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const from = typeof params.from === 'string' ? params.from : '';

  return (
    <div className="flex min-h-[70vh] items-center justify-center p-6">
      <div className="w-full max-w-lg rounded-2xl border border-amber-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
          🔒
        </div>
        <p className="mb-2 inline-flex rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
          功能未開通
        </p>
        <h1 className="mt-2 text-lg font-semibold text-slate-900">
          此功能目前未開放存取
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          {from
            ? `路由「${from}」在目前系統授權或功能開關中為關閉狀態，伺服器端已攔截且未載入業務資料。`
            : '此路由在目前系統授權或功能開關中為關閉狀態，伺服器端已攔截且未載入業務資料。'}
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link href="/admin/feature-flags" className="btn-primary text-sm">
            前往功能授權設定
          </Link>
          <Link href="/my-tasks" className="btn-secondary text-sm">
            返回我的待辦
          </Link>
        </div>
      </div>
    </div>
  );
}
