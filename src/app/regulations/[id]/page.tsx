import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { RegulationFilesList } from '@/app/regulations/regulation-files';
import { RegulationVersionHistory } from '@/app/regulations/regulation-version-history';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';
import { listRegulationAttachments } from '@/lib/regulations/attachments';
import {
  canManageRegulations,
  getRegulationById,
  getRegulationCategoryMeta,
  listRegulationVersions,
} from '@/lib/regulations/service';

export const dynamic = 'force-dynamic';

export default async function RegulationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await assertFeatureEnabledForPath('/regulations');
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login');

  const { id } = await params;
  const canManage = await canManageRegulations(employee);
  const reg = await getRegulationById({ id, manage: canManage });
  if (!reg) notFound();

  const [files, versions] = await Promise.all([
    listRegulationAttachments(reg.id),
    listRegulationVersions(reg.id),
  ]);
  const catMeta = getRegulationCategoryMeta(reg.category);

  return (
    <main className="page-shell space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/regulations" className="text-sm font-medium text-td-blue hover:underline">
          ← 返回公司規章列表
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          {reg.driveUrl && (
            <a
              href={reg.driveUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-secondary text-xs"
            >
              開啟 Google Drive 原始文件 ({reg.driveFileName || 'PDF'}) ↗
            </a>
          )}
          {canManage && (
            <Link href={`/admin/regulations/${reg.id}/edit`} className="btn-primary text-xs">
              編輯此規章
            </Link>
          )}
        </div>
      </div>

      <article className="card space-y-6 p-6 md:p-8">
        <header className="space-y-3 border-b border-td-border pb-5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${catMeta.badgeClass}`}
            >
              {catMeta.label}
            </span>
            {reg.pinned && (
              <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                核心必讀規章
              </span>
            )}
            {reg.status !== 'published' && (
              <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-700">
                狀態：{reg.status === 'draft' ? '草稿' : '已封存'}
              </span>
            )}
          </div>

          <h1 className="text-2xl font-bold text-td-blue-dark">{reg.title}</h1>

          <dl className="grid gap-3 pt-2 text-xs text-td-muted sm:grid-cols-4">
            <div className="rounded-lg bg-slate-50 p-2.5">
              <dt className="font-medium text-slate-500">規章版次</dt>
              <dd className="mt-0.5 font-semibold text-slate-800">v{reg.versionLabel}</dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-2.5">
              <dt className="font-medium text-slate-500">核定／生效日期</dt>
              <dd className="mt-0.5 font-semibold text-slate-800">{reg.effectiveDate || '—'}</dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-2.5">
              <dt className="font-medium text-slate-500">制定／權責單位</dt>
              <dd className="mt-0.5 font-semibold text-slate-800">{reg.ownerDepartment}</dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-2.5">
              <dt className="font-medium text-slate-500">核決層級</dt>
              <dd className="mt-0.5 font-semibold text-slate-800">{reg.approverTitle}</dd>
            </div>
          </dl>
        </header>

        {reg.summary && (
          <section className="rounded-xl border border-blue-100 bg-blue-50/50 p-4">
            <h2 className="text-xs font-bold uppercase tracking-wider text-td-blue-dark">
              重點摘要
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-700">{reg.summary}</p>
          </section>
        )}

        {reg.relatedForms && reg.relatedForms.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-td-muted">
              相關使用表單與單據
            </h2>
            <div className="flex flex-wrap gap-2">
              {reg.relatedForms.map((f) => (
                <span
                  key={f}
                  className="inline-flex items-center rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-1 text-xs font-semibold text-td-blue-dark"
                >
                  {f}
                </span>
              ))}
            </div>
          </section>
        )}

        <section className="space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-td-muted">
            規章條文全文
          </h2>
          <div className="rounded-xl border border-slate-200 bg-white p-5 font-sans text-sm leading-7 text-slate-800 whitespace-pre-wrap">
            {reg.body}
          </div>
        </section>

        <RegulationFilesList
          regulationId={reg.id}
          regulationTitle={reg.title}
          driveUrl={reg.driveUrl}
          driveFileName={reg.driveFileName}
          files={files}
        />
      </article>

      <RegulationVersionHistory versions={versions} />
    </main>
  );
}
