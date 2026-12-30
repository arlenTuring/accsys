import Link from 'next/link';
import { redirect } from 'next/navigation';
import { assertFeatureEnabledForPath } from '@/lib/feature-flags/assert-path';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import {
  getInventoryHandoverFormDetail,
  listInventoryHandoverForms,
  type HandoverFormDetail,
} from '@/lib/assets/inventory-forms';
import { getScopedAssetRegister } from '@/lib/assets/queries';
import { InventoryConfirmClient } from './inventory-confirm-client';

export default async function MyAssetsManagementPage({
  searchParams,
}: {
  searchParams: Promise<{ scope?: string; handoverId?: string }>;
}) {
  const employee = await getCurrentEmployee();
  if (!employee) redirect('/login');
  await assertFeatureEnabledForPath('/assets/mine');

  const params = await searchParams;
  const rawScope = params.scope;
  const wantScope: 'mine' | 'department' =
    rawScope === 'department' ? 'department' : 'mine';
  const requestedHandoverId = params.handoverId ?? null;

  const [{ rows, scope, canReviewInventory, canViewDepartment }, handoverForms] =
    await Promise.all([
      getScopedAssetRegister({ scope: wantScope }),
      listInventoryHandoverForms(employee),
    ]);

  const rowCustodianIds = new Set(rows.map((r) => r.custodianEmployeeId));
  // 顯示所有進行中（未結案、未作廢）的清點單：即便保管人已完成初輪確認，於清點人正式結案鎖定前仍可隨時展開補充「不在原地佐證照片」或即時修正「不存在」狀態
  const openSummaries = handoverForms.filter(
    (f) =>
      f.status === 'open' &&
      !f.voided &&
      (f.custodianEmployeeId === employee.id ||
        f.id === requestedHandoverId ||
        (wantScope === 'department' && rowCustodianIds.has(f.custodianEmployeeId)))
  );
  const openDetailsRaw = await Promise.all(
    openSummaries.map((f) => getInventoryHandoverFormDetail(employee, f.id))
  );
  const openForms = openDetailsRaw.filter((d): d is HandoverFormDetail => d !== null);

  return (
    <main className="page-shell space-y-6">
      <section className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="section-title">資產管理</p>
          <h1 className="page-title">我的資產管理</h1>
          <p className="page-subtitle">
            名下資產清單與異動申請。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/asset-transfers" className="btn-secondary text-xs">
            財產清單紀錄
          </Link>
          <Link href="/asset-transfers/new" className="btn-primary text-xs">
            + 資產異動申請單
          </Link>
        </div>
      </section>

      <InventoryConfirmClient
        rows={rows}
        currentScope={scope === 'department' ? 'department' : 'mine'}
        canReviewInventory={canReviewInventory}
        canViewDepartment={canViewDepartment}
        openForms={openForms}
        initialHandoverId={requestedHandoverId}
      />
    </main>
  );
}
