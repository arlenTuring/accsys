import { and, eq, sql } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { isUuid } from '@/lib/authz/forms';
import { getDb } from '@/lib/db';
import { companyProfiles, employeeAccessRoles, employees } from '@/lib/db/schema';
import { isValidTaiwanTaxId, parseStrictTaxId } from '@/lib/company/tax-id';

export const DEFAULT_COMPANY_CODE = 'default';
export const TEST_COMPANY_CODE = 'test_fixture';

export type CompanyProfile = {
  id: string;
  code: string;
  legalName: string;
  taxId: string;
  address: string | null;
  nameAliases: string[];
  sealOfficerEmployeeId: string | null;
  active: boolean;
  version: number;
  updatedAt: Date;
};

function mapRow(row: typeof companyProfiles.$inferSelect): CompanyProfile {
  return {
    id: row.id,
    code: row.code,
    legalName: row.legalName,
    taxId: row.taxId,
    address: row.address,
    nameAliases: Array.isArray(row.nameAliases) ? row.nameAliases : [],
    sealOfficerEmployeeId: row.sealOfficerEmployeeId ?? null,
    active: row.active,
    version: row.version,
    updatedAt: row.updatedAt,
  };
}

export async function getActiveCompanyProfile(
  code: string = DEFAULT_COMPANY_CODE
): Promise<CompanyProfile | null> {
  const [row] = await getDb()
    .select()
    .from(companyProfiles)
    .where(eq(companyProfiles.code, code))
    .limit(1);
  if (!row || !row.active) return null;
  return mapRow(row);
}

export async function getCompanyProfileByCode(code: string): Promise<CompanyProfile | null> {
  const [row] = await getDb().select().from(companyProfiles).where(eq(companyProfiles.code, code)).limit(1);
  return row ? mapRow(row) : null;
}

async function requireCompanyAdmin() {
  const employee = await getCurrentEmployee();
  if (!employee) return null;
  if (employee.role === 'admin' || employee.permissions.includes('master_data.manage')) return employee;
  return null;
}

export type UpsertCompanyInput = {
  code?: string;
  legalName: string;
  taxId: string;
  address?: string | null;
  nameAliases?: string[];
  sealOfficerEmployeeId?: string | null;
  active?: boolean;
  /** ISS-056: 樂觀鎖；更新時若版本不符則拒絕 */
  expectedVersion?: number;
};

export async function upsertCompanyProfile(
  input: UpsertCompanyInput
): Promise<{ ok: true; profile: CompanyProfile } | { ok: false; error: string }> {
  const actor = await requireCompanyAdmin();
  if (!actor) return { ok: false, error: '需要主檔管理權限' };

  const code = (input.code ?? DEFAULT_COMPANY_CODE).trim() || DEFAULT_COMPANY_CODE;
  if (code === TEST_COMPANY_CODE && process.env.ALLOW_TEST_COMPANY_SEED !== '1') {
    // Test fixture writes go through seed scripts with ALLOW_TEST_COMPANY_SEED=1.
  }
  const legalName = input.legalName.trim();
  if (!legalName || legalName.length > 200) return { ok: false, error: '請填寫有效的公司正式名稱' };
  // ISS-030: 禁止靜默截斷／剝字；格式不符直接拒絕
  const parsedTax = parseStrictTaxId(input.taxId);
  if (!parsedTax.ok) return { ok: false, error: parsedTax.error };
  const taxId = parsedTax.taxId;
  if (!isValidTaiwanTaxId(taxId)) return { ok: false, error: '統一編號檢核碼不正確' };
  const address = input.address?.trim() || null;
  const nameAliases = (input.nameAliases ?? [])
    .map((a) => a.trim())
    .filter(Boolean)
    .slice(0, 20);
  const active = input.active !== false;

  const db = getDb();
  let sealOfficerEmployeeId: string | null = null;
  if (input.sealOfficerEmployeeId && input.sealOfficerEmployeeId.trim() !== '') {
    if (!isUuid(input.sealOfficerEmployeeId)) {
      return { ok: false, error: '指定的用印負責人格式不正確' };
    }
    const [emp] = await db
      .select({ id: employees.id, role: employees.role, accessEnabled: employees.accessEnabled })
      .from(employees)
      .where(eq(employees.id, input.sealOfficerEmployeeId))
      .limit(1);
    if (!emp || !emp.accessEnabled) {
      return { ok: false, error: '指定的用印負責人不存在或已停用' };
    }
    sealOfficerEmployeeId = emp.id;
    // Automatically grant 'seal_custodian' secondary role so they can open Seal Workbench
    await db
      .insert(employeeAccessRoles)
      .values({ employeeId: emp.id, roleCode: 'seal_custodian' })
      .onConflictDoNothing();
    if (emp.role === 'staff') {
      await db.update(employees).set({ role: 'seal_custodian' }).where(eq(employees.id, emp.id));
    }
  }

  const existing = await getCompanyProfileByCode(code);

  if (!existing) {
    const [row] = await db
      .insert(companyProfiles)
      .values({
        code,
        legalName,
        taxId,
        address,
        nameAliases,
        sealOfficerEmployeeId,
        active,
        version: 1,
        updatedByEmployeeId: actor.id,
      })
      .returning();
    await recordAudit(db, {
      actorEmployeeId: actor.id,
      action: 'company_profile.created',
      entityType: 'company_profile',
      entityId: row!.id,
      details: { code, taxId, sealOfficerEmployeeId, version: 1 },
    });
    return { ok: true, profile: mapRow(row!) };
  }

  const nextSealOfficer =
    input.sealOfficerEmployeeId === undefined ? existing.sealOfficerEmployeeId : sealOfficerEmployeeId;

  // ISS-056: 樂觀鎖——若呼叫端有帶 expectedVersion 且不符則拒絕覆蓋
  if (
    input.expectedVersion != null &&
    Number.isFinite(input.expectedVersion) &&
    existing.version !== Number(input.expectedVersion)
  ) {
    return {
      ok: false,
      error: `資料已被其他人更新（目前版本 ${existing.version}），請重新整理後再儲存`,
    };
  }

  const lockVersion =
    input.expectedVersion != null && Number.isFinite(input.expectedVersion)
      ? Number(input.expectedVersion)
      : existing.version;

  const [row] = await db
    .update(companyProfiles)
    .set({
      legalName,
      taxId,
      address,
      nameAliases,
      sealOfficerEmployeeId: nextSealOfficer,
      active,
      version: sql`${companyProfiles.version} + 1`,
      updatedByEmployeeId: actor.id,
      updatedAt: sql`now()`,
    })
    .where(and(eq(companyProfiles.id, existing.id), eq(companyProfiles.version, lockVersion)))
    .returning();
  if (!row) {
    return { ok: false, error: '資料已被其他人更新，請重新整理後再儲存' };
  }
  await recordAudit(db, {
    actorEmployeeId: actor.id,
    action: 'company_profile.updated',
    entityType: 'company_profile',
    entityId: row!.id,
    details: { code, taxId, sealOfficerEmployeeId: nextSealOfficer, version: row!.version, previousVersion: existing.version },
  });
  return { ok: true, profile: mapRow(row!) };
}
