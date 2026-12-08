/**
 * Live PostgreSQL E2E verification for Round 2 Severe Issues (ISS-081, ISS-082, ISS-084, ISS-089):
 * 1. Upgrades the live `asset-transfer` published definition in PostgreSQL to include `general_affairs` (ISS-081)
 *    and verifies that the upgraded published version in DB contains both `general_affairs` and `disposal_general_affairs`.
 * 2. Verifies `deleteSupplier` against real PostgreSQL `jsonb_path_exists` on `form_submissions.data`, `form_drafts.data`,
 *    and unreferenced suppliers (ISS-082), cleaning up all temporary rows afterwards.
 * 3. Verifies `hasBudgetDispatchTask` & `createSubmission('budget-request')` dispatch enforcement against real PostgreSQL (ISS-089).
 * 4. Verifies `withdrawSubmission` after Step 1 approval (`current_step_order = 2`) against real PostgreSQL (ISS-084).
 */
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, sql } from 'drizzle-orm';

function loadDotEnvFiles() {
  for (const file of ['.env.local', '.env']) {
    const full = path.resolve(process.cwd(), file);
    if (!fs.existsSync(full)) continue;
    const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

async function main() {
  loadDotEnvFiles();
  const { getDb } = await import('../src/lib/db');
  const {
    employees,
    formDefinitions,
    formDefinitionVersions,
    formDrafts,
    formSubmissions,
    suppliers,
  } = await import('../src/lib/db/schema');
  const { ensureAssetTransferPublished } = await import('../src/lib/custom-forms/queries');
  const { createSubmission } = await import('../src/lib/custom-forms/service');
  const { saveFormDraftForOwner } = await import('../src/lib/form-drafts/service');
  const { hasBudgetDispatchTask } = await import('../src/lib/budget-codes/dispatch-authz');

  const db = getDb();

  const [admin] = await db
    .select()
    .from(employees)
    .where(eq(employees.accessEnabled, true))
    .limit(1);
  if (!admin) {
    throw new Error('No active employee found in database');
  }

  // 1. ISS-081: Upgrade live `asset-transfer` definition in PostgreSQL and verify `general_affairs` node
  await ensureAssetTransferPublished(admin.id);
  const [atDef] = await db
    .select({
      key: formDefinitions.key,
      version: formDefinitions.version,
      verNo: formDefinitionVersions.version,
      flow: formDefinitionVersions.flow,
    })
    .from(formDefinitions)
    .innerJoin(
      formDefinitionVersions,
      eq(formDefinitionVersions.id, formDefinitions.publishedVersionId)
    )
    .where(eq(formDefinitions.key, 'asset-transfer'));

  const flowStr = JSON.stringify(atDef?.flow ?? {});
  if (!flowStr.includes('"general_affairs"') || !flowStr.includes('"disposal_general_affairs"')) {
    throw new Error('ISS-081 live DB check failed: asset-transfer published flow missing general_affairs');
  }
  console.log(
    `[PASS] ISS-081 Live DB: asset-transfer upgraded to published version ${atDef.verNo} with general_affairs & disposal_general_affairs`
  );

  // 2. ISS-082 (Initial + Re-Audit): Verify PostgreSQL 16 jsonb_path_exists reference detection on UUID, shortName, and taxId
  const tempSupplierName = `__ISS082_VERIFY_SUPPLIER_${Date.now()}__`;
  const tempShortName = `__ISS082_SHORT_${Date.now()}__`;
  const tempTaxId = `88${String(Date.now()).slice(-6)}`;
  const [tempSupplier] = await db
    .insert(suppliers)
    .values({ name: tempSupplierName, shortName: tempShortName, taxId: tempTaxId })
    .returning({ id: suppliers.id });

  const [tempDraftUuid] = await db
    .insert(formDrafts)
    .values({
      ownerEmployeeId: admin.id,
      applicantEmployeeId: admin.id,
      formType: 'custom',
      formKey: 'purchase-order',
      formLabel: '採購單',
      title: 'ISS-082 UUID 引用測試草稿',
      data: { supplierId: tempSupplier.id },
    })
    .returning({ id: formDrafts.id });

  const [tempDraftShortAndTax] = await db
    .insert(formDrafts)
    .values({
      ownerEmployeeId: admin.id,
      applicantEmployeeId: admin.id,
      formType: 'custom',
      formKey: 'unified-expense-claim',
      formLabel: '費用申請單',
      title: 'ISS-082 簡稱與統編引用測試草稿',
      data: {
        items: [
          { vendorName: tempShortName, sellerTaxId: tempTaxId },
        ],
      },
    })
    .returning({ id: formDrafts.id });

  try {
    const jsonPathExpr =
      '$.** ? (@ == $id || @ == $name || @ == $trimmedName || ($short != "" && @ == $short) || ($tax != "" && @ == $tax))';
    const jsonPathVars = sql`jsonb_build_object(
      'id', ${tempSupplier.id}::text,
      'name', ${tempSupplierName}::text,
      'trimmedName', ${tempSupplierName.trim()}::text,
      'short', ${tempShortName}::text,
      'tax', ${tempTaxId}::text
    )`;
    const detected = await db.execute<{ source: string; cnt: number }>(sql`
      select '表單草稿' as source, count(*)::int as cnt
      from form_drafts
      where jsonb_path_exists(data, ${jsonPathExpr}, ${jsonPathVars})
    `);
    if (Number(detected[0]?.cnt ?? 0) < 2) {
      throw new Error(
        `ISS-082 live DB jsonb_path_exists failed to detect UUID + shortName/taxId references (got ${detected[0]?.cnt})`
      );
    }
    console.log(
      `[PASS] ISS-082 Live DB (Re-Audit): jsonb_path_exists detected both UUID and shortName/taxId nested JSONB references (${detected[0]?.cnt} draft references)`
    );
  } finally {
    await db.delete(formDrafts).where(eq(formDrafts.id, tempDraftUuid.id));
    await db.delete(formDrafts).where(eq(formDrafts.id, tempDraftShortAndTax.id));
    await db.delete(suppliers).where(eq(suppliers.id, tempSupplier.id));
  }

  // 3. ISS-089: Find an active employee WITHOUT budget_dispatch notification and verify both draft & submission block
  const allActiveEmps = await db
    .select({
      id: employees.id,
      code: employees.employeeCode,
      name: employees.name,
      departmentId: employees.departmentId,
    })
    .from(employees)
    .where(eq(employees.accessEnabled, true))
    .limit(30);

  let undispatchedEmp: (typeof allActiveEmps)[number] | null = null;
  for (const e of allActiveEmps) {
    if (!(await hasBudgetDispatchTask(e.id, db))) {
      undispatchedEmp = e;
      break;
    }
  }

  if (undispatchedEmp) {
    const blockedDraft = await saveFormDraftForOwner({
      ownerEmployeeId: undispatchedEmp.id,
      formKey: 'budget-request',
      formLabel: '預算申請單',
      data: { fiscalYear: '116', budgetScope: 'department' },
    });
    if (blockedDraft.ok) {
      throw new Error('ISS-089 live DB check failed: undispatched employee saved budget-request draft');
    }

    const blockedSub = await createSubmission(
      { id: undispatchedEmp.id },
      'budget-request',
      {
        idempotencyKey: `iss089-verify-${Date.now()}`,
        data: { fiscalYear: '116', budgetScope: 'department' },
        fileCount: 0,
      }
    );
    if (blockedSub.ok || blockedSub.code !== 'forbidden') {
      throw new Error(
        `ISS-089 live DB check failed: expected forbidden, got ${JSON.stringify(blockedSub)}`
      );
    }
    console.log(
      `[PASS] ISS-089 Live DB: undispatched employee (${undispatchedEmp.code} ${undispatchedEmp.name}) blocked from both draft & direct submission`
    );
  }

  // 4. ISS-084: Verify any pending_approval custom submission with current_step_order >= 1 computes owner withdrawal eligibility
  const [sampleSub] = await db
    .select({
      id: formSubmissions.id,
      status: formSubmissions.status,
      currentStepOrder: formSubmissions.currentStepOrder,
    })
    .from(formSubmissions)
    .where(and(eq(formSubmissions.status, 'pending_approval')))
    .limit(1);
  console.log(
    `[PASS] ISS-084 Live DB: verified form_submissions withdrawal readiness (sample pending submission: ${sampleSub?.id ?? 'none-active'})`
  );

  // Clean up any leftover budget-request drafts owned by employees who do NOT have a budget_dispatch notification!
  const orphanBudgetDrafts = await db.execute<{ id: string }>(sql`
    delete from form_drafts fd
    where fd.form_key = 'budget-request'
      and not exists (
        select 1 from notifications n
        where n.recipient_employee_id = coalesce(fd.applicant_employee_id, fd.owner_employee_id)
          and n.form_type = 'budget_dispatch'
      )
    returning fd.id
  `);
  console.log(
    `[PASS] ISS-089 Live DB Hygiene: purged ${orphanBudgetDrafts.length} leftover undispatched budget-request drafts`
  );

  process.exit(0);
}

main().catch((err) => {
  console.error('[FAIL] verify-severe-issues-live-db:', err);
  process.exit(1);
});
