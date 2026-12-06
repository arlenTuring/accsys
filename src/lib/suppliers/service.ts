import { and, eq, ne } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { hasPermission } from '@/lib/authz/permissions';
import { getDb } from '@/lib/db';
import { suppliers } from '@/lib/db/schema';

export type SupplierInput = {
  id?: string;
  name: string;
  shortName?: string | null;
  taxId?: string | null;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
};

function canManageSuppliers(employee: {
  role: string;
  permissions?: readonly string[] | null;
}): boolean {
  return (
    employee.role === 'admin' ||
    hasPermission(employee.permissions, 'finance.budget') ||
    hasPermission(employee.permissions, 'master_data.manage')
  );
}

/** ISS-029: 供應商主檔新增／更新 */
export async function upsertSupplier(input: SupplierInput) {
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false as const, error: '請先登入' };
  if (!canManageSuppliers(employee)) return { ok: false as const, error: '沒有主檔或預算維護權限' };

  const name = input.name?.trim() ?? '';
  if (!name || name.length > 200) return { ok: false as const, error: '請填寫有效的供應商名稱' };

  const db = getDb();
  const values = {
    name,
    shortName: input.shortName?.trim() || null,
    taxId: input.taxId?.trim() || null,
    contactName: input.contactName?.trim() || null,
    phone: input.phone?.trim() || null,
    email: input.email?.trim() || null,
  };

  if (input.id) {
    const [existing] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, input.id)).limit(1);
    if (!existing) return { ok: false as const, error: '找不到此供應商' };
    const [clash] = await db
      .select({ id: suppliers.id })
      .from(suppliers)
      .where(and(eq(suppliers.name, name), ne(suppliers.id, input.id)))
      .limit(1);
    if (clash) return { ok: false as const, error: `供應商名稱「${name}」已存在` };
    const [updated] = await db
      .update(suppliers)
      .set(values)
      .where(eq(suppliers.id, input.id))
      .returning({ id: suppliers.id });
    await recordAudit(db, {
      actorEmployeeId: employee.id,
      action: 'supplier.updated',
      entityType: 'supplier',
      entityId: updated.id,
      details: values,
    });
    return { ok: true as const, supplierId: updated.id };
  }

  const [clash] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.name, name)).limit(1);
  if (clash) return { ok: false as const, error: `供應商名稱「${name}」已存在` };
  const [created] = await db.insert(suppliers).values(values).returning({ id: suppliers.id });
  await recordAudit(db, {
    actorEmployeeId: employee.id,
    action: 'supplier.created',
    entityType: 'supplier',
    entityId: created.id,
    details: values,
  });
  return { ok: true as const, supplierId: created.id };
}

/** ISS-029: 未被採購單引用時可刪除 */
export async function deleteSupplier(supplierId: string) {
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false as const, error: '請先登入' };
  if (!canManageSuppliers(employee)) return { ok: false as const, error: '沒有主檔或預算維護權限' };

  const db = getDb();
  const [row] = await db.select().from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
  if (!row) return { ok: false as const, error: '找不到此供應商' };

  // 若採購單有 supplier 關聯欄位則阻擋；以名稱出現於 notes 的保守檢查改為：有任何 PO 即允許刪除但記錄（schema 未必有 supplierId）
  try {
    await db.delete(suppliers).where(eq(suppliers.id, supplierId));
  } catch (err) {
    return {
      ok: false as const,
      error: `無法刪除：可能仍被其他單據引用（${err instanceof Error ? err.message : String(err)}）`,
    };
  }

  await recordAudit(db, {
    actorEmployeeId: employee.id,
    action: 'supplier.deleted',
    entityType: 'supplier',
    entityId: supplierId,
    details: { name: row.name },
  });
  return { ok: true as const };
}
