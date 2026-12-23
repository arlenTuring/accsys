import { and, eq, ne, sql } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { isUuid } from '@/lib/authz/forms';
import { hasPermission } from '@/lib/authz/permissions';
import { isValidTaiwanTaxId, parseStrictTaxId } from '@/lib/company/tax-id';
import { getDb } from '@/lib/db';
import { suppliers } from '@/lib/db/schema';

export type SupplierInput = {
  id?: string;
  name: string;
  shortName?: string | null;
  taxId?: string | null;
  isForeign?: boolean;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  isActive?: boolean;
  expectedVersion?: number;
};

export type NormalizedSupplierValues = {
  name: string;
  shortName: string | null;
  taxId: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
};

const SINGLE_LINE_CONTROL_RE =
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const MULTILINE_CONTROL_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const DANGEROUS_HTML_RE =
  /<\s*\/?\s*(?:script|iframe|object|embed|svg|math|style|link|meta|img|form|input|body)\b|<\s*\/?[a-z!][^>]*>|javascript\s*:|vbscript\s*:|on[a-z]{2,}\s*=/i;
const EMAIL_RE = /^(?!\.)(?!.*\.\.)[^\s@<>]+(?<!\.)@(?!-)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const PHONE_RE = /^(?=(?:\D*\d){3,})[0-9+\-().#\sA-Za-z]{3,50}$/;
const FOREIGN_TAX_ID_RE = /^(?=.*[A-Za-z0-9].*[A-Za-z0-9])[A-Za-z0-9\-/\s]{2,30}$/;

function normalizeFullWidthDigits(s: string): string {
  return s.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

function hasUnsafeText(raw: string, multiline = false): string | null {
  if ((multiline ? MULTILINE_CONTROL_RE : SINGLE_LINE_CONTROL_RE).test(raw)) {
    return '不可包含控制字元';
  }
  if (DANGEROUS_HTML_RE.test(raw)) {
    return '不可包含 HTML 標籤或危險腳本內容';
  }
  return null;
}

/**
 * ISS-080: 供應商欄位完整性、統編 8 碼與檢核碼、Email 格式、長度上限與危險標籤／控制字元檢核。
 */
export function validateSupplierInput(
  input: SupplierInput,
): { ok: true; values: NormalizedSupplierValues } | { ok: false; error: string } {
  const rawName = typeof input.name === 'string' ? input.name : '';
  const unsafeName = hasUnsafeText(rawName);
  if (unsafeName) return { ok: false, error: `供應商名稱${unsafeName}` };
  const name = rawName.trim();
  if (!name || name.length > 200) {
    return { ok: false, error: '請填寫有效的供應商名稱（1–200 字元）' };
  }

  const rawShortName = typeof input.shortName === 'string' ? input.shortName : '';
  if (rawShortName) {
    const unsafe = hasUnsafeText(rawShortName);
    if (unsafe) return { ok: false, error: `供應商簡稱${unsafe}` };
  }
  const shortName = rawShortName.trim() || null;
  if (shortName && shortName.length > 100) {
    return { ok: false, error: '供應商簡稱不可超過 100 字元' };
  }

  const rawTaxId = typeof input.taxId === 'string' ? input.taxId : '';
  if (rawTaxId) {
    const unsafe = hasUnsafeText(rawTaxId);
    if (unsafe) return { ok: false, error: `統一編號${unsafe}` };
  }
  let taxId: string | null = null;
  if (rawTaxId.trim()) {
    if (input.isForeign) {
      const trimmedForeign = rawTaxId.trim();
      if (!FOREIGN_TAX_ID_RE.test(trimmedForeign)) {
        return { ok: false, error: '外國廠商稅籍編號須為 2–30 位英數字、連字號或斜線' };
      }
      taxId = trimmedForeign;
    } else {
      const normalizedDomesticTax = normalizeFullWidthDigits(rawTaxId);
      const parsedTax = parseStrictTaxId(normalizedDomesticTax);
      if (!parsedTax.ok) return { ok: false, error: parsedTax.error };
      if (!isValidTaiwanTaxId(parsedTax.taxId)) {
        return {
          ok: false,
          error: '統一編號檢核碼不正確（若為外國廠商請勾選外國廠商或留空）',
        };
      }
      taxId = parsedTax.taxId;
    }
  }

  const rawContact = typeof input.contactName === 'string' ? input.contactName : '';
  if (rawContact) {
    const unsafe = hasUnsafeText(rawContact);
    if (unsafe) return { ok: false, error: `聯絡人${unsafe}` };
  }
  const contactName = rawContact.trim() || null;
  if (contactName && contactName.length > 100) {
    return { ok: false, error: '聯絡人姓名不可超過 100 字元' };
  }

  const rawPhone = typeof input.phone === 'string' ? input.phone : '';
  if (rawPhone) {
    const unsafe = hasUnsafeText(rawPhone);
    if (unsafe) return { ok: false, error: `聯絡電話${unsafe}` };
  }
  const phone = rawPhone.trim() || null;
  if (phone) {
    if (phone.length > 50) return { ok: false, error: '聯絡電話不可超過 50 字元' };
    if (!PHONE_RE.test(phone)) return { ok: false, error: '聯絡電話格式不正確' };
  }

  const rawEmail = typeof input.email === 'string' ? input.email : '';
  if (rawEmail) {
    const unsafe = hasUnsafeText(rawEmail);
    if (unsafe) return { ok: false, error: `Email ${unsafe}` };
  }
  const email = rawEmail.trim() || null;
  if (email) {
    if (email.length > 200) return { ok: false, error: 'Email 不可超過 200 字元' };
    if (!EMAIL_RE.test(email)) return { ok: false, error: '請填寫有效的 Email 格式' };
  }

  const rawAddress = typeof input.address === 'string' ? input.address : '';
  if (rawAddress) {
    const unsafe = hasUnsafeText(rawAddress, true);
    if (unsafe) return { ok: false, error: `地址${unsafe}` };
  }
  const address = rawAddress.trim() || null;
  if (address && address.length > 250) {
    return { ok: false, error: '地址不可超過 250 字元' };
  }

  return {
    ok: true,
    values: {
      name,
      shortName,
      taxId,
      contactName,
      phone,
      email,
      address,
    },
  };
}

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

/** ISS-029 / ISS-079 / ISS-080: 供應商主檔新增／更新（含欄位驗證與樂觀鎖） */
export async function upsertSupplier(input: SupplierInput) {
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false as const, error: '請先登入' };
  if (!canManageSuppliers(employee)) return { ok: false as const, error: '沒有主檔或預算維護權限' };

  if (input.id !== undefined && !isUuid(input.id)) {
    return { ok: false as const, error: '找不到此供應商' };
  }

  const validated = validateSupplierInput(input);
  if (!validated.ok) return { ok: false as const, error: validated.error };
  const values = validated.values;

  const db = getDb();

  if (input.id) {
    const targetId = input.id;
    return db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: suppliers.id,
          version: suppliers.version,
          isActive: suppliers.isActive,
        })
        .from(suppliers)
        .where(eq(suppliers.id, targetId))
        .for('update')
        .limit(1);
      if (!existing) return { ok: false as const, error: '找不到此供應商' };

      // ISS-079 (複查加固): 阻擋傳入非整數、負數或 NaN 之 expectedVersion 繞過樂觀鎖檢查
      if (input.expectedVersion !== undefined) {
        if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
          return {
            ok: false as const,
            error: '版本號格式不正確，請重新整理頁面後再試',
            conflict: true as const,
          };
        }
        if (existing.version !== input.expectedVersion) {
          return {
            ok: false as const,
            error: '此供應商資料已被其他人修改，請重新整理頁面後再試',
            conflict: true as const,
          };
        }
      }

      const [clash] = await tx
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(and(eq(suppliers.name, values.name), ne(suppliers.id, targetId)))
        .limit(1);
      if (clash) return { ok: false as const, error: `供應商名稱「${values.name}」已存在` };

      const nextIsActive =
        typeof input.isActive === 'boolean' ? input.isActive : existing.isActive;
      const [updated] = await tx
        .update(suppliers)
        .set({
          ...values,
          registeredAddress: values.address,
          isActive: nextIsActive,
          version: sql`${suppliers.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(suppliers.id, targetId))
        .returning({
          id: suppliers.id,
          version: suppliers.version,
          isActive: suppliers.isActive,
        });
      await recordAudit(tx, {
        actorEmployeeId: employee.id,
        action: 'supplier.updated',
        entityType: 'supplier',
        entityId: updated.id,
        details: {
          ...values,
          isActive: updated.isActive,
          previousVersion: existing.version,
          version: updated.version,
        },
      });
      return {
        ok: true as const,
        supplierId: updated.id,
        version: updated.version,
        isActive: updated.isActive,
      };
    });
  }

  const [clash] = await db
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(eq(suppliers.name, values.name))
    .limit(1);
  if (clash) return { ok: false as const, error: `供應商名稱「${values.name}」已存在` };

  const [created] = await db
    .insert(suppliers)
    .values({
      ...values,
      registeredAddress: values.address,
      isActive: typeof input.isActive === 'boolean' ? input.isActive : true,
    })
    .returning({
      id: suppliers.id,
      version: suppliers.version,
      isActive: suppliers.isActive,
    });
  await recordAudit(db, {
    actorEmployeeId: employee.id,
    action: 'supplier.created',
    entityType: 'supplier',
    entityId: created.id,
    details: { ...values, isActive: created.isActive, version: created.version },
  });
  return {
    ok: true as const,
    supplierId: created.id,
    version: created.version,
    isActive: created.isActive,
  };
}

/** ISS-079: 供應商啟用／停用狀態切換（支援樂觀鎖） */
export async function toggleSupplierActive(input: {
  supplierId: string;
  isActive: boolean;
  expectedVersion?: number;
}) {
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false as const, error: '請先登入' };
  if (!canManageSuppliers(employee)) return { ok: false as const, error: '沒有主檔或預算維護權限' };
  if (!input.supplierId || !isUuid(input.supplierId)) {
    return { ok: false as const, error: '找不到此供應商' };
  }

  const db = getDb();
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: suppliers.id,
        name: suppliers.name,
        isActive: suppliers.isActive,
        version: suppliers.version,
      })
      .from(suppliers)
      .where(eq(suppliers.id, input.supplierId))
      .for('update')
      .limit(1);
    if (!existing) return { ok: false as const, error: '找不到此供應商' };

    // ISS-079 (複查加固): 阻擋傳入非整數、負數或 NaN 之 expectedVersion 繞過樂觀鎖檢查
    if (input.expectedVersion !== undefined) {
      if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
        return {
          ok: false as const,
          error: '版本號格式不正確，請重新整理頁面後再試',
          conflict: true as const,
        };
      }
      if (existing.version !== input.expectedVersion) {
        return {
          ok: false as const,
          error: '此供應商狀態已被其他人變更，請重新整理頁面後再試',
          conflict: true as const,
        };
      }
    }

    const [updated] = await tx
      .update(suppliers)
      .set({
        isActive: Boolean(input.isActive),
        version: sql`${suppliers.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(suppliers.id, input.supplierId))
      .returning({
        id: suppliers.id,
        isActive: suppliers.isActive,
        version: suppliers.version,
      });

    await recordAudit(tx, {
      actorEmployeeId: employee.id,
      action: updated.isActive ? 'supplier.activated' : 'supplier.deactivated',
      entityType: 'supplier',
      entityId: updated.id,
      details: {
        name: existing.name,
        previousActive: existing.isActive,
        isActive: updated.isActive,
        version: updated.version,
      },
    });

    return {
      ok: true as const,
      supplierId: updated.id,
      isActive: updated.isActive,
      version: updated.version,
    };
  });
}

/**
 * ISS-029 / ISS-082:
 * 刪除供應商前同時檢查所有關聯外鍵資料表（舊版採購／驗收／費用請款）
 * 與新版電子簽核單據（form_submissions.data）、表單草稿（form_drafts.data）、
 * AI 填單草稿（ai_application_drafts.data）之 JSONB 供應商引用。
 * 一旦有任何單據或草稿引用此供應商，立即阻擋硬刪除以保護帳務與稽核完整性。
 */
export async function deleteSupplier(supplierId: string) {
  const employee = await getCurrentEmployee();
  if (!employee) return { ok: false as const, error: '請先登入' };
  if (!canManageSuppliers(employee)) return { ok: false as const, error: '沒有主檔或預算維護權限' };
  if (!supplierId || !isUuid(supplierId)) return { ok: false as const, error: '找不到此供應商' };

  const db = getDb();
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(suppliers)
        .where(eq(suppliers.id, supplierId))
        .for('update')
        .limit(1);
      if (!row) return { ok: false as const, error: '找不到此供應商' };

      const trimmedName = row.name.trim();
      const trimmedShortName = (row.shortName ?? '').trim();
      const trimmedTaxId = (row.taxId ?? '').trim();
      const jsonPathVars = sql`jsonb_build_object(
        'id', ${supplierId}::text,
        'name', ${row.name}::text,
        'trimmedName', ${trimmedName}::text,
        'short', ${trimmedShortName}::text,
        'tax', ${trimmedTaxId}::text
      )`;
      const jsonPathExpr =
        '$.** ? (@ == $id || @ == $name || @ == $trimmedName || ($short != "" && @ == $short) || ($tax != "" && @ == $tax))';

      const refRows = await tx.execute<{ source: string; cnt: number }>(sql`
        select source, count(*)::int as cnt
        from (
          select '採購單' as source from purchase_orders where supplier_id = ${supplierId}::uuid
          union all
          select '驗收單' as source from acceptances where contractor_supplier_id = ${supplierId}::uuid
          union all
          select '費用請款單' as source from expense_requests
          where payee_supplier_id = ${supplierId}::uuid
             or (
               account_name is not null
               and btrim(account_name) <> ''
               and (
                 lower(btrim(account_name)) = lower(${trimmedName}::text)
                 or (${trimmedShortName}::text <> '' and lower(btrim(account_name)) = lower(${trimmedShortName}::text))
               )
             )
          union all
          select '部門費用請款單' as source from department_expenses where payee_supplier_id = ${supplierId}::uuid
          union all
          select '產品專案費用請款單' as source from project_expenses where payee_supplier_id = ${supplierId}::uuid
          union all
          select '營收專案費用請款單' as source from revenue_expenses where payee_supplier_id = ${supplierId}::uuid
          union all
          select '小額費用請款單' as source from minor_expenses where payee_supplier_id = ${supplierId}::uuid
          union all
          select '電子簽核單據' as source from form_submissions
          where jsonb_path_exists(data, ${jsonPathExpr}, ${jsonPathVars})
          union all
          select '表單草稿' as source from form_drafts
          where jsonb_path_exists(data, ${jsonPathExpr}, ${jsonPathVars})
          union all
          select 'AI 填單草稿' as source from ai_application_drafts
          where status in ('draft', 'submitted')
            and jsonb_path_exists(data, ${jsonPathExpr}, ${jsonPathVars})
        ) refs
        group by source
        order by source
      `);

      if (refRows.length > 0) {
        const summary = refRows.map((r) => `${r.source} ${r.cnt} 筆`).join('、');
        return {
          ok: false as const,
          error: `無法刪除「${row.name}」：此供應商已被既有單據或草稿引用（${summary}），為維護帳務與稽核紀錄完整性，請勿刪除`,
        };
      }

      await tx.delete(suppliers).where(eq(suppliers.id, supplierId));
      await recordAudit(tx, {
        actorEmployeeId: employee.id,
        action: 'supplier.deleted',
        entityType: 'supplier',
        entityId: supplierId,
        details: { name: row.name, taxId: row.taxId },
      });
      return { ok: true as const };
    });
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === '23503') {
      return {
        ok: false as const,
        error: '無法刪除：此供應商仍被既有單據引用，為維護帳務與稽核紀錄完整性，請勿刪除',
      };
    }
    return {
      ok: false as const,
      error: `無法刪除供應商（${err instanceof Error ? err.message : String(err)}）`,
    };
  }
}
