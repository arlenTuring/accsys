import { eq } from 'drizzle-orm';
import { recordAudit } from '@/lib/audit/record';
import { isUuid } from '@/lib/authz/forms';
import { findStandardAccountCategory } from '@/lib/budget-codes/constants';
import { budgetCodes, formDefinitions, formSubmissions, projects } from '@/lib/db/schema';
import type { Tx } from '@/lib/workflow/tx';
import { BUDGET_PLAN_REQUEST_KEY, BUDGET_REQUEST_KEY } from './migrated/budget';

function parseMoneyString(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw.toFixed(2);
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/,/g, '').trim();
    if (!cleaned) return null;
    const n = Number(cleaned);
    if (Number.isFinite(n) && n > 0) {
      return n.toFixed(2);
    }
  }
  return null;
}

/**
 * 當「預算申請單」（budget-plan-request 或 budget-request）完成最後一關簽核（status === 'approved'）時，
 * 自動依申請明細之會計科目與唯一預算代碼寫入或更新 `budget_codes` 主檔，
 * 使核准後之預算代碼立即可供請購單、費用申請單及資產異動單選用。
 */
export async function applyBudgetSubmissionIfApproved(
  tx: Tx,
  submissionId: string,
  actorId: string
): Promise<void> {
  const [sub] = await tx
    .select({
      id: formSubmissions.id,
      formNumber: formSubmissions.formNumber,
      status: formSubmissions.status,
      departmentId: formSubmissions.departmentId,
      applicantEmployeeId: formSubmissions.applicantEmployeeId,
      data: formSubmissions.data,
      defKey: formDefinitions.key,
    })
    .from(formSubmissions)
    .innerJoin(formDefinitions, eq(formDefinitions.id, formSubmissions.definitionId))
    .where(eq(formSubmissions.id, submissionId))
    .limit(1);

  if (!sub || sub.status !== 'approved') return;
  if (sub.defKey !== BUDGET_PLAN_REQUEST_KEY && sub.defKey !== BUDGET_REQUEST_KEY) {
    return;
  }

  const rawData = (sub.data ?? {}) as Record<string, unknown>;
  const fiscalYear = String(rawData.fiscalYear ?? '116').trim() || '116';
  const scope = rawData.budgetScope === 'project' ? 'project' : 'department';

  const rawDeptId =
    typeof rawData.targetDepartmentId === 'string' && isUuid(rawData.targetDepartmentId)
      ? rawData.targetDepartmentId
      : sub.departmentId;
  const rawProjId =
    typeof rawData.targetProjectId === 'string' && isUuid(rawData.targetProjectId)
      ? rawData.targetProjectId
      : null;
  const rawNewProjCode =
    typeof rawData.newProjectCode === 'string' ? rawData.newProjectCode.trim().toUpperCase() : '';

  const departmentId = scope === 'department' ? rawDeptId : null;
  let projectId = scope === 'project' ? rawProjId : null;

  if (scope === 'project' && !projectId && rawNewProjCode) {
    const newProjName =
      (typeof rawData.newProjectName === 'string' && rawData.newProjectName.trim()
        ? rawData.newProjectName.trim()
        : rawNewProjCode);
    const newProjKind = rawData.newProjectKind === 'revenue' ? 'revenue' : 'product';

    const [createdProj] = await tx
      .insert(projects)
      .values({
        code: rawNewProjCode,
        name: newProjName,
        kind: newProjKind,
        restricted: false,
      })
      .onConflictDoUpdate({
        target: projects.code,
        set: {
          name: newProjName,
          kind: newProjKind,
        },
      })
      .returning({ id: projects.id });

    if (createdProj) {
      projectId = createdProj.id;
      await recordAudit(tx, {
        actorEmployeeId: actorId,
        action: 'project.created_from_budget_approval',
        entityType: 'project',
        entityId: createdProj.id,
        details: {
          submissionId: sub.id,
          formNumber: sub.formNumber,
          formKey: sub.defKey,
          code: rawNewProjCode,
          name: newProjName,
          kind: newProjKind,
          fiscalYear,
        },
      });
    }
  }

  if ((departmentId !== null) === (projectId !== null)) {
    return;
  }

  const ownerEmployeeId =
    typeof rawData.ownerEmployeeId === 'string' && isUuid(rawData.ownerEmployeeId)
      ? rawData.ownerEmployeeId
      : sub.applicantEmployeeId;

  const itemsObj = rawData.items as { rows?: Record<string, unknown>[] } | undefined;
  const rows = Array.isArray(itemsObj?.rows) ? itemsObj!.rows : [];
  if (rows.length === 0) return;

  const syncedCodes: string[] = [];

  for (const r of rows) {
    const code = String(r.code ?? '').trim();
    if (!code) continue;

    const rawCategory = String(r.category ?? '').trim();
    const std =
      findStandardAccountCategory(String(r.itemCode ?? '')) ??
      findStandardAccountCategory(rawCategory);
    const category = rawCategory || std?.categoryName || '雜項購置';

    const amountStr = parseMoneyString(r.annualBudgetAmount);
    if (!amountStr) continue;

    const [upserted] = await tx
      .insert(budgetCodes)
      .values({
        code,
        departmentId,
        projectId,
        category,
        ownerEmployeeId,
        fiscalYear,
        annualBudgetAmount: amountStr,
        active: true,
      })
      .onConflictDoUpdate({
        target: budgetCodes.code,
        set: {
          departmentId,
          projectId,
          category,
          ownerEmployeeId,
          fiscalYear,
          annualBudgetAmount: amountStr,
          active: true,
        },
      })
      .returning({ id: budgetCodes.id });

    syncedCodes.push(code);

    if (upserted) {
      await recordAudit(tx, {
        actorEmployeeId: actorId,
        action: 'budget_code.synced_from_approval',
        entityType: 'budget_code',
        entityId: upserted.id,
        details: {
          submissionId: sub.id,
          formNumber: sub.formNumber,
          formKey: sub.defKey,
          code,
          category,
          fiscalYear,
          scope,
          annualBudgetAmount: amountStr,
        },
      });
    }
  }
}
