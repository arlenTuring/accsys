import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { ROLE_LABELS } from '@/app/components/form-labels';
import { getDb } from '@/lib/db';
import { approvalSteps, employees } from '@/lib/db/schema';
import { FORM_TABLE, type FormType } from '@/lib/procurement/form-registry';

export type ApprovalStepNodeState = 'done' | 'current' | 'waiting' | 'returned';

export type ApprovalStepNode = {
  key: string;
  /** Role / gate label, e.g. 申請單位主管. */
  label: string;
  /** Approver display name when known. */
  name: string | null;
  state: ApprovalStepNodeState;
};

export type ApprovalProgress = {
  /** Steps already finished (approved / auto / skipped). */
  done: number;
  /** All steps on the chain. */
  total: number;
  /** Steps still pending (including the current one). */
  remaining: number;
  /** 0–100 */
  percent: number;
  /** Ordered gates for the stepper UI. */
  steps: ApprovalStepNode[];
};

export type ApprovalSnapshot = {
  formType: FormType;
  formId: string;
  status: string;
  currentStepOrder: number | null;
  currentNodeLabel: string | null;
  pendingApproverNames: string[];
  pendingApproverIds: string[];
  waitingSinceIso: string | null;
  caseNumber: string | null;
  version: number | null;
  progress: ApprovalProgress;
};

function progressFromSteps(
  formStatus: string,
  currentStepOrder: number | null,
  steps: Array<{
    stepOrder: number;
    status: string;
    label: string;
    name: string | null;
  }>
): ApprovalProgress {
  const total = steps.length;
  if (total === 0) {
    if (formStatus === 'approved') {
      return {
        done: 1,
        total: 1,
        remaining: 0,
        percent: 100,
        steps: [{ key: '1', label: '簽核', name: null, state: 'done' }],
      };
    }
    return { done: 0, total: 0, remaining: 0, percent: 0, steps: [] };
  }

  const nodes: ApprovalStepNode[] = steps.map((s) => {
    let state: ApprovalStepNodeState;
    if (s.status === 'returned') state = 'returned';
    else if (s.status === 'approved' || s.status === 'auto_approved' || s.status === 'skipped') state = 'done';
    else if (formStatus === 'approved') state = 'done';
    else if (formStatus === 'pending_approval' && currentStepOrder != null && s.stepOrder === currentStepOrder) {
      state = 'current';
    } else state = 'waiting';
    return { key: String(s.stepOrder), label: s.label, name: s.name, state };
  });

  if (formStatus === 'approved') {
    return { done: total, total, remaining: 0, percent: 100, steps: nodes.map((n) => ({ ...n, state: 'done' })) };
  }
    const isReturned = formStatus === 'returned' || nodes.some((n) => n.state === 'returned');
    const done = nodes.filter((n) => n.state === 'done').length;
    const remaining = isReturned
      ? 0
      : nodes.filter((n) => n.state === 'current' || n.state === 'waiting').length;
    const percent = Math.min(100, Math.round((done / total) * 100));
    return { done, total, remaining, percent, steps: nodes };
}

type SnapshotHeader = {
  id: string;
  status: string;
  current_step_order: number | null;
  created_at: string;
  submitted_at: string | null;
  case_number: string | null;
  version: number | null;
};

type SnapshotStep = {
  stepOrder: number;
  approverEmployeeId: string | null;
  approverName: string | null;
  approverRole: string;
  stepLabel: string | null;
  status: string;
  actedAt: Date | null;
};

const snapshotKey = (formType: string, formId: string) => `${formType}:${formId.toLowerCase()}`;

/** Snapshots of many forms with one query per form table plus one for all steps, keyed by snapshotKey. */
async function loadSnapshots(refs: { formType: string; id: string }[]): Promise<Map<string, ApprovalSnapshot>> {
  const idsByType = new Map<FormType, string[]>();
  for (const { formType, id } of refs) {
    const type = formType as FormType;
    if (!FORM_TABLE[type] || !/^[0-9a-f-]{36}$/i.test(id)) continue;
    idsByType.set(type, [...(idsByType.get(type) ?? []), id]);
  }
  const out = new Map<string, ApprovalSnapshot>();
  if (idsByType.size === 0) return out;
  const db = getDb();

  const [stepRows, ...headerGroups] = await Promise.all([
    db
      .select({
        formType: approvalSteps.formType,
        formId: approvalSteps.formId,
        stepOrder: approvalSteps.stepOrder,
        approverEmployeeId: approvalSteps.approverEmployeeId,
        approverName: employees.name,
        approverRole: approvalSteps.approverRole,
        stepLabel: approvalSteps.stepLabel,
        status: approvalSteps.status,
        actedAt: approvalSteps.actedAt,
      })
      .from(approvalSteps)
      .leftJoin(employees, eq(employees.id, approvalSteps.approverEmployeeId))
      .where(or(...[...idsByType].map(([type, ids]) => and(eq(approvalSteps.formType, type), inArray(approvalSteps.formId, ids)))))
      .orderBy(asc(approvalSteps.stepOrder)),
    ...[...idsByType].map(async ([type, ids]) => ({
      type,
      // Custom forms use form_number; legacy headers typically expose case_number.
      headers: await db.execute<SnapshotHeader>(
        type === 'custom'
          ? sql`
        select f.id::text as id,
               f.status,
               f.current_step_order,
               f.created_at::text as created_at,
               f.submitted_at::text as submitted_at,
               f.form_number::text as case_number,
               f.version
          from form_submissions f
         where f.id in ${ids}`
          : sql`
        select f.id::text as id,
               f.status,
               f.current_step_order,
               f.created_at::text as created_at,
               null::text as submitted_at,
               coalesce(pc.case_number, '')::text as case_number,
               f.version
          from ${sql.identifier(FORM_TABLE[type])} f
          left join procurement_cases pc on pc.id = f.procurement_case_id
         where f.id in ${ids}`
      ),
    })),
  ]);

  const stepsByForm = new Map<string, SnapshotStep[]>();
  for (const step of stepRows) {
    const key = snapshotKey(step.formType, step.formId);
    const list = stepsByForm.get(key);
    if (list) list.push(step);
    else stepsByForm.set(key, [step]);
  }
  for (const { type, headers } of headerGroups) {
    for (const header of headers) {
      const key = snapshotKey(type, header.id);
      out.set(key, buildSnapshot(type, header, stepsByForm.get(key) ?? []));
    }
  }
  return out;
}

export async function getFormApprovalSnapshot(
  formType: FormType,
  formId: string
): Promise<ApprovalSnapshot | null> {
  return (await loadSnapshots([{ formType, id: formId }])).get(snapshotKey(formType, formId)) ?? null;
}

/**
 * Waiting-since = max(acted_at) of prior steps, else header created_at / submitted_at.
 * Does not use the current step's created_at (future steps are often pre-inserted).
 */
function buildSnapshot(formType: FormType, header: SnapshotHeader, allSteps: SnapshotStep[]): ApprovalSnapshot {
  const labelOf = (s: SnapshotStep) => s.stepLabel ?? ROLE_LABELS[s.approverRole] ?? s.approverRole;
  const progress = progressFromSteps(
    header.status,
    header.current_step_order,
    allSteps.map((s) => ({ stepOrder: s.stepOrder, status: s.status, label: labelOf(s), name: s.approverName }))
  );
  const base = {
    formType,
    formId: header.id,
    status: header.status,
    currentStepOrder: header.current_step_order,
    caseNumber: header.case_number,
    version: header.version,
    progress,
  };

  const stepOrder = header.current_step_order;
  if (header.status !== 'pending_approval' || stepOrder == null) {
    return { ...base, currentNodeLabel: null, pendingApproverNames: [], pendingApproverIds: [], waitingSinceIso: null };
  }

  const current = allSteps.find((s) => s.stepOrder === stepOrder) ?? null;
  const priorActs = allSteps.flatMap((s) => (s.stepOrder < stepOrder && s.actedAt ? [s.actedAt.getTime()] : []));
  const waitingSince = priorActs.length > 0 ? new Date(Math.max(...priorActs)) : new Date(header.submitted_at ?? header.created_at);
  const waitsFor = current?.status === 'pending' ? current : null;

  return {
    ...base,
    currentNodeLabel: current ? labelOf(current) : null,
    pendingApproverNames: waitsFor?.approverEmployeeId && waitsFor.approverName ? [waitsFor.approverName] : [],
    pendingApproverIds: waitsFor?.approverEmployeeId ? [waitsFor.approverEmployeeId] : [],
    waitingSinceIso: waitingSince.toISOString(),
  };
}

export function formatWaitingDuration(waitingSinceIso: string | null, now = new Date()): string | null {
  if (!waitingSinceIso) return null;
  const since = new Date(waitingSinceIso);
  const ms = now.getTime() - since.getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) {
    const mins = Math.max(1, Math.floor(ms / 60_000));
    return `${mins} 分鐘前`;
  }
  if (hours < 24) return `${hours} 小時前`;
  const days = Math.floor(hours / 24);
  if (days <= 3) return `${days} 天前`;
  const parts = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(since);
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  return m && d ? `${m}月${d}日` : `${since.getMonth() + 1}月${since.getDate()}日`;
}

/** Adds each item's snapshot (null when the form is unknown). Best effort: the list still shows when this fails. */
export async function enrichWithSnapshots<
  T extends { formType: string; id: string },
>(items: T[]): Promise<Array<T & { snapshot: ApprovalSnapshot | null }>> {
  const snapshots = await loadSnapshots(items).catch((err) => {
    console.error('[approval-snapshot] batch load failed', err);
    return new Map<string, ApprovalSnapshot>();
  });
  return items.map((item) => ({ ...item, snapshot: snapshots.get(snapshotKey(item.formType, item.id)) ?? null }));
}
