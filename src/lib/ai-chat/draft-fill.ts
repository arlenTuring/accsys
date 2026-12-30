import { randomUUID } from 'node:crypto';
import type { PickerOptions } from '@/lib/custom-forms/queries';
import {
  allFields,
  isDisplayOnly,
  sourceFieldOf,
  sourceTargets,
  type BudgetScope,
  type FieldDef,
  type FormSchema,
  type TableColumn,
} from '@/lib/custom-forms/schema';
import { isUntouchedRow, validateSubmission, type TableValue } from '@/lib/custom-forms/validate';

/**
 * Deterministic side of conversational form filling. The model proposes
 * field values in plain structured arguments; this module decides what is
 * actually stored: it maps labels to option values, resolves reference names
 * to ids only when exactly one legal choice matches, normalizes dates to the
 * form's wall-time format (Asia/Taipei), applies table row operations by
 * stable row id, and validates the result with the same validator the formal
 * submit uses (required checks relaxed, so a partial draft can be saved).
 * Anything it cannot accept is reported back, never silently stored.
 */

export const ROW_ID_KEY = '_rid';
export const COMPANY_TIME_ZONE = 'Asia/Taipei';

export type FieldSet = { field: string; value?: unknown; values?: unknown[] };
export type RowCell = { column: string; value: unknown };
export type RowOp = { op: 'add' | 'update' | 'delete'; table: string; row_id?: string; cells?: RowCell[] };
export type FillRequest = { set?: FieldSet[]; clear?: string[]; rows?: RowOp[] };

export type FillIssue = {
  field: string;
  label: string;
  code: 'unknown_field' | 'read_only' | 'invalid' | 'ambiguous' | 'not_found' | 'row_not_found';
  message: string;
  /** Legal choices for ambiguous / not_found references and bad options (at most 8). */
  candidates?: { id: string; label: string }[];
};

export type FillPlan = {
  /** Data to store (only valid changes applied). */
  data: Record<string, unknown>;
  /** Field ids whose stored value changed. */
  changed: string[];
  rejected: FillIssue[];
};

type Choice = { id: string; label: string };

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

function referenceChoices(
  type: string,
  options: PickerOptions,
  budgetScope?: BudgetScope,
): Choice[] | null {
  switch (type) {
    case 'employee':
      return options.employees;
    case 'department':
      return options.departments;
    case 'project':
      return options.projects;
    case 'supplier':
      return options.suppliers;
    case 'budget_code':
      return budgetScope
        ? options.budgetCodes.filter((b) => b.scope === budgetScope)
        : options.budgetCodes;
    case 'asset':
      return options.assets;
    case 'source':
      return options.sources;
    default:
      return null;
  }
}

/** Name parts a person may say for a choice: full label, label without the（dept）suffix, code, name. */
function aliases(c: Choice): string[] {
  const label = c.label.trim();
  const stripped = label.replace(/（[^）]*）$/, '').trim();
  const out = [label, stripped];
  const m = stripped.match(/^(\S+)\s+(.+)$/);
  if (m) {
    out.push(m[1], m[2]);
    // Also strip trailing parenthetical model spec like "MacBook Pro 16\" (M4 Max)" -> "MacBook Pro 16\""
    const withoutParen = m[2].replace(/\s*\([^)]*\)\s*$/, '').trim();
    if (withoutParen) out.push(withoutParen);
  }
  // 「部門：主管（名稱｜代碼）」: each part can be what the person says.
  out.push(...label.split(/[：｜（）]/));
  return out.map(norm).filter(Boolean);
}

type Resolved = { ok: true; value: string } | { ok: false; code: 'ambiguous' | 'not_found'; candidates: Choice[] };

/**
 * Resolves when a single choice matches unambiguously:
 * 1) Exact id match
 * 2) Exact alias match with no other wider match
 * 3) Multi-token / compound-alias intersection (e.g. "管理部 職工福利" or "管理部職工福利" -> 管理部：吳旭東（職工福利｜115ADSE01）)
 * 4) Single partial match when query is specific enough (>= 3 normalized chars)
 */
export function resolveReference(raw: string, choices: Choice[]): Resolved {
  const q = raw.trim().replace(/^[@＠]+/, '').trim();
  const byId = choices.find((c) => c.id.toLowerCase() === q.toLowerCase());
  if (byId) return { ok: true, value: byId.id };
  const nq = norm(q);
  if (!nq) return { ok: false, code: 'not_found', candidates: choices.slice(0, 8) };

  const exact = choices.filter((c) => aliases(c).includes(nq));
  const wider = choices.filter((c) => !exact.includes(c) && aliases(c).some((a) => a.includes(nq)));
  if (exact.length === 1 && wider.length === 0) return { ok: true, value: exact[0].id };

  // Multi-token intersection when user specifies multiple parts (e.g. "管理部 職工福利", "管理部的職工福利", "自動駕駛部 - 差旅費")
  const tokens = q
    .split(/[\s,、，/／｜|：:（）()\-]+|(?<=.{2,})的(?=.{2,})/)
    .map(norm)
    .filter((t) => t.length >= 2);
  if (tokens.length >= 2) {
    const tokenMatches = choices.filter((c) => {
      const als = aliases(c);
      return tokens.every((tok) => als.some((a) => a.includes(tok)));
    });
    if (tokenMatches.length === 1) {
      return { ok: true, value: tokenMatches[0]!.id };
    }
    if (tokenMatches.length > 1) {
      // Check if one matches every token as an exact alias with no wider match
      const exactAllTokens = tokenMatches.filter((c) => {
        const als = aliases(c);
        return tokens.every((tok) => als.includes(tok));
      });
      const widerTokens = tokenMatches.filter((c) => !exactAllTokens.includes(c));
      if (exactAllTokens.length === 1 && widerTokens.length === 0) {
        return { ok: true, value: exactAllTokens[0]!.id };
      }
      return { ok: false, code: 'ambiguous', candidates: tokenMatches.slice(0, 8) };
    }
  }

  // Unspaced compound Chinese query (e.g. "管理部職工福利" where "管理部" and "職工福利" are two distinct aliases of the same budget code)
  if (exact.length === 0 && nq.length >= 4) {
    const compoundScored = choices
      .map((c) => {
        const subAliases = [...new Set(aliases(c))].filter(
          (a) => a.length >= 2 && a.length < nq.length && nq.includes(a),
        );
        // Greedily pick non-overlapping sub-aliases contained in `nq`
        const sorted = subAliases.sort((a, b) => b.length - a.length);
        let remaining = nq;
        let matchedCount = 0;
        let coveredChars = 0;
        for (const a of sorted) {
          if (remaining.includes(a)) {
            remaining = remaining.replace(a, ' ');
            matchedCount += 1;
            coveredChars += a.length;
          }
        }
        const strippedRest = remaining.replace(/[\s的之項科目預算編號來源]+/g, '');
        return { choice: c, matchedCount, coveredChars, cleanCover: strippedRest.length === 0 };
      })
      .filter((x) => x.matchedCount >= 2 && x.cleanCover);

    if (compoundScored.length === 1) {
      return { ok: true, value: compoundScored[0]!.choice.id };
    }
    if (compoundScored.length > 1) {
      compoundScored.sort((a, b) => b.coveredChars - a.coveredChars);
      if (compoundScored[0]!.coveredChars > compoundScored[1]!.coveredChars) {
        return { ok: true, value: compoundScored[0]!.choice.id };
      }
      return {
        ok: false,
        code: 'ambiguous',
        candidates: compoundScored.map((x) => x.choice).slice(0, 8),
      };
    }
  }

  const partial = choices.filter((c) => aliases(c).some((a) => a.includes(nq) || (nq.length >= 2 && nq.includes(a))));
  if (partial.length === 1 && nq.length >= 3) return { ok: true, value: partial[0].id };
  if (partial.length > 0) return { ok: false, code: 'ambiguous', candidates: [...exact, ...partial.filter((c) => !exact.includes(c))].slice(0, 8) };
  // No containment either way: offer choices sharing a two-character run so the user can still pick.
  const grams = new Set(Array.from({ length: Math.max(nq.length - 1, 0) }, (_, i) => nq.slice(i, i + 2)));
  const near = choices.filter((c) => aliases(c).some((a) => [...grams].some((g) => a.includes(g))));
  return { ok: false, code: 'not_found', candidates: near.slice(0, 8) };
}

function pad(n: number) {
  return String(n).padStart(2, '0');
}

/** Wall time in Asia/Taipei for an absolute instant. */
function taipeiWallTime(d: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: COMPANY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/**
 * Form datetime fields store Asia/Taipei wall time `YYYY-MM-DDTHH:mm`.
 * Accepts `YYYY-MM-DD[T ]HH:mm[:ss][offset]`; an explicit offset is converted
 * to Taipei time, no offset means Taipei time already. Seconds must be zero.
 */
export function normalizeDateTime(raw: string): string | null {
  const m = raw.trim().replace(/\//g, '-').match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, tz] = m;
  if (s && Number(s) !== 0) return null;
  const wall = `${y}-${pad(Number(mo))}-${pad(Number(d))}T${pad(Number(h))}:${mi}`;
  if (!tz) return wall;
  const iso = `${wall}:00${tz.toUpperCase() === 'Z' ? 'Z' : tz.length === 5 ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz}`;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : taipeiWallTime(date);
}

export function normalizeDate(raw: string): string | null {
  const m = raw.trim().replace(/\//g, '-').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  return m ? `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}` : null;
}

function asText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
}

class CoerceError extends Error {
  constructor(
    readonly code: FillIssue['code'],
    message: string,
    readonly candidates?: Choice[]
  ) {
    super(message);
  }
}

function stripParens(s: string): string {
  return s.replace(/[（(][^）)]*[）)]/g, '').trim();
}

function normId(s: string): string {
  return norm(s).replace(/[_-]/g, '');
}

const OPTION_VALUE_SYNONYMS: Record<string, string[]> = {
  // Travel expense categories, as people and older drafts still call them.
  機票: ['機票費'],
  住宿: ['住宿費'],
  車資: ['交通費'],
  網路漫遊: ['漫遊費', '網路漫遊費'],
  交際: ['交際費'],
  applicant: ['本人', '自己', '我自己', '申請人', '申請人本人', '員工', '員工本人', '員工代墊', '個人', '個人代墊', '代墊'],
  employee: ['本人', '自己', '我自己', '申請人', '申請人本人', '員工', '員工本人', '員工代墊', '個人', '個人代墊', '代墊'],
  supplier: ['廠商', '外部廠商', '供應商', '廠商匯款', '直接付廠商', '公司廠商'],
  transfer: ['匯款', '銀行匯款', '轉帳', '銀行轉帳', '電匯'],
  cash: ['現金', '付現'],
  check: ['支票', '開票'],
  normal: ['一般', '一般件', '普通', '普通件'],
  urgent: ['急件', '緊急', '趕件', '特急'],
  pass: ['合格', '通過', '驗收合格', 'ok'],
  fail: ['不合格', '不通過', '驗收不合格', 'ng'],
  department: ['部門', '部門預算', '部門預算表'],
  project: ['專案', '專案預算', '專案預算表', '建立新專案'],
  product: ['產品', '產品專案', '研發專案', '產品研發專案'],
  revenue: ['營收', '客戶專案', '客戶營收專案', '營收專案'],
  registration_seal: ['大小章', '公司大小章', '大章', '公司大章', '登記章', '公司登記章'],
  contract_seal: ['合約專用章', '契約章'],
  perforation: ['騎縫章', '騎縫'],
};

function optionMatchesToken(opt: { value: string; label: string }, rawNorm: string): boolean {
  if (!rawNorm) return false;
  if (norm(opt.value) === rawNorm || norm(opt.label) === rawNorm) return true;
  const stripped = norm(stripParens(opt.label));
  if (stripped && stripped === rawNorm) return true;
  const syns = OPTION_VALUE_SYNONYMS[opt.value.toLowerCase()];
  if (syns && syns.some((syn) => norm(syn) === rawNorm)) return true;
  const parts = opt.label
    .split(/[｜|/／]/)
    .flatMap((seg) => [seg.trim(), ...seg.trim().split(/\s+/)])
    .map((seg) => norm(stripParens(seg)))
    .filter(Boolean);
  return parts.includes(rawNorm);
}

function pickOption(raw: unknown, options: { value: string; label: string }[]): string {
  const s = asText(raw);
  if (s === null) throw new CoerceError('invalid', '需為選項之一');
  const ns = norm(s);
  const exact =
    options.find((o) => o.value === s) ??
    options.find((o) => norm(o.label) === ns || norm(o.value) === ns);
  if (exact) return exact.value;

  const byToken = options.filter((o) => optionMatchesToken(o, ns));
  if (byToken.length === 1) return byToken[0]!.value;

  const partial =
    ns.length >= 2
      ? options.filter((o) => norm(o.label).includes(ns) || norm(stripParens(o.label)).includes(ns))
      : [];
  if (partial.length === 1) return partial[0]!.value;

  throw new CoerceError(
    'invalid',
    `不是合法選項（可選：${options.map((o) => o.label).join('、')}）`,
    options.map((o) => ({ id: o.value, label: o.label })),
  );
}

function coerceMoney(raw: unknown): string {
  const s = asText(raw)?.replace(/[,\s]|NT\$|新臺幣|新台幣|元/gi, '');
  if (!s || !/^-?\d+(\.\d+)?$/.test(s)) throw new CoerceError('invalid', '金額需為數字');
  return s;
}

/** Turns one model-supplied value into what the form stores (before the shared validator runs). */
function coerce(
  type: string,
  raw: unknown,
  opts: {
    options?: { value: string; label: string }[];
    picker: PickerOptions;
    trueLabel?: string;
    falseLabel?: string;
    budgetScope?: BudgetScope;
  },
): unknown {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return null;
  switch (type) {
    case 'datetime': {
      const v = asText(raw) && normalizeDateTime(asText(raw)!);
      if (!v) throw new CoerceError('invalid', '日期時間格式需為 YYYY-MM-DDTHH:mm（台北時間）');
      return v;
    }
    case 'date': {
      const v = asText(raw) && normalizeDate(asText(raw)!);
      if (!v) throw new CoerceError('invalid', '日期格式需為 YYYY-MM-DD');
      return v;
    }
    case 'money':
      return coerceMoney(raw);
    case 'number': {
      const s = asText(raw)?.replace(/,/g, '').trim();
      if (!s || !/^-?\d+(\.\d+)?$/.test(s)) throw new CoerceError('invalid', '需為數字');
      return Number(s);
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return raw;
      const s = norm(String(raw));
      if (['true', '是', 'yes', '1'].includes(s) || (opts.trueLabel && s === norm(opts.trueLabel))) return true;
      if (['false', '否', 'no', '0'].includes(s) || (opts.falseLabel && s === norm(opts.falseLabel))) return false;
      throw new CoerceError('invalid', '需為是或否');
    }
    case 'select':
    case 'radio':
      return pickOption(raw, opts.options ?? []);
    case 'text':
    case 'textarea': {
      const s = asText(raw);
      if (s === null) throw new CoerceError('invalid', '需為文字');
      return s.trim();
    }
    default: {
      const choices = referenceChoices(type, opts.picker, opts.budgetScope);
      if (!choices) throw new CoerceError('invalid', '此欄位不能由助手填寫');
      const s = asText(raw);
      if (!s) throw new CoerceError('invalid', '需為名稱或代碼');
      const r = resolveReference(s, choices);
      if (r.ok) return r.value;
      // Suppliers are typed by hand, so an unlisted name is kept as given.
      if (type === 'supplier' && r.code === 'not_found' && !/^[0-9a-f-]{36}$/i.test(s.trim())) return s.trim();
      throw new CoerceError(
        r.code,
        r.code === 'ambiguous'
          ? `「${s}」有多個可能的選擇，請使用者指定`
          : /^[0-9a-f-]{36}$/i.test(s.trim())
            ? '所選項目不存在，或您無權選用'
            : `找不到「${s}」，或您無權選用`,
        r.candidates
      );
    }
  }
}

function issue(field: string, label: string, err: unknown): FillIssue {
  if (err instanceof CoerceError) {
    return { field, label, code: err.code, message: err.message, ...(err.candidates?.length ? { candidates: err.candidates.slice(0, 8) } : {}) };
  }
  return { field, label, code: 'invalid', message: err instanceof Error ? err.message : '格式不正確' };
}

function tableValue(v: unknown): TableValue {
  if (v && typeof v === 'object' && Array.isArray((v as TableValue).rows)) {
    return { rows: (v as TableValue).rows.map((r) => ({ ...r })), total: (v as TableValue).total ?? null };
  }
  return { rows: [], total: null };
}

/** Row by stable id, or `#n` (1-based position) for rows saved before ids existed. */
function findRow(rows: Record<string, unknown>[], rowId: string | undefined): number {
  if (!rowId) return -1;
  const pos = rowId.match(/^#(\d+)$/);
  if (pos) return Number(pos[1]) - 1 < rows.length ? Number(pos[1]) - 1 : -1;
  return rows.findIndex((r) => r[ROW_ID_KEY] === rowId);
}

/** Every stored row carries a stable id the model and UI can address. */
export function withRowIds(table: TableValue): TableValue {
  return { ...table, rows: table.rows.map((r) => (typeof r[ROW_ID_KEY] === 'string' ? r : { ...r, [ROW_ID_KEY]: randomUUID().slice(0, 8) })) };
}

function newRow(columns: TableColumn[]): Record<string, unknown> {
  const row: Record<string, unknown> = { [ROW_ID_KEY]: randomUUID().slice(0, 8) };
  for (const c of columns) if (c.default !== undefined) row[c.id] = c.default;
  return row;
}

/** Required-ness switched off so a partial draft validates; values, formats and rules still apply. */
export function relaxSchema(schema: FormSchema): FormSchema {
  return {
    ...schema,
    sections: schema.sections.map((s) => ({
      ...s,
      fields: s.fields.map((f) => {
        const out = { ...f, required: false, requiredWhen: undefined } as FieldDef;
        if (out.type === 'table') {
          return {
            ...out,
            minRows: 0,
            columns: out.columns.map((c) => ({
              ...c,
              required: false,
              pickFrom: c.pickFrom ? { ...c.pickFrom, coverAll: false } : undefined,
            })),
          };
        }
        if (out.type === 'checkboxes') return { ...out, minSelected: 0 };
        return out;
      }),
    })),
  };
}

/** Field id of a validator error key (`field` or `table.row.column`). */
const errorField = (key: string) => key.split('.')[0];

/**
 * Applies a fill request to `current` and returns what may be stored.
 * Invalid changes are dropped (field restored to its previous value) and
 * reported; valid ones are kept, so known information is never lost because
 * of one bad value.
 */
const CATEGORY_COLUMN_SYNONYMS = new Set([
  'costtype',
  'expensetype',
  'itemtype',
  'categorytype',
  'type',
  '費用類別',
  '項目類別',
  '報支類別',
  '科目類別',
]);

function resolveTableColumn(
  columns: TableColumn[],
  rawColName: string,
  rawCellValue: unknown,
): TableColumn | undefined {
  const exact = columns.find((c) => c.id === rawColName);
  if (exact) return exact;

  const targetId = normId(rawColName);
  if (!targetId) return undefined;

  const byNormId = columns.filter((c) => normId(c.id) === targetId);
  if (byNormId.length === 1) return byNormId[0];

  const targetLabel = norm(rawColName);
  const byLabel = columns.filter(
    (c) => norm(c.label) === targetLabel || norm(stripParens(c.label)) === targetLabel,
  );
  if (byLabel.length === 1) return byLabel[0];

  // If the value itself uniquely matches an option of exactly one writable select column in this table
  // (e.g. `{ column: "costType", value: "車資" }` -> uniquely matches `category` in `costItems`), resolve to it!
  const valStr = asText(rawCellValue);
  if (valStr) {
    const valNorm = norm(valStr);
    const writableSelects = columns.filter((c) => c.type === 'select' && !c.formula && !c.financeFill && c.options?.length);
    const matchingSelects = writableSelects.filter((c) =>
      c.options!.some((o) => optionMatchesToken(o, valNorm)),
    );
    if (matchingSelects.length === 1) {
      return matchingSelects[0];
    }
  }

  // Common category/type column synonyms when the table has a single non-currency select column
  if (CATEGORY_COLUMN_SYNONYMS.has(targetId) || CATEGORY_COLUMN_SYNONYMS.has(targetLabel)) {
    const nonCurrencySelects = columns.filter(
      (c) =>
        c.type === 'select' &&
        !c.formula &&
        !c.financeFill &&
        !/currency|幣/i.test(`${c.id} ${c.label}`),
    );
    if (nonCurrencySelects.length === 1) {
      return nonCurrencySelects[0];
    }
  }

  return undefined;
}

export function planFill(schema: FormSchema, picker: PickerOptions, current: Record<string, unknown>, req: FillRequest, today: string): FillPlan {
  const allSchemaFields = allFields(schema);
  const fields = new Map(allSchemaFields.map((f) => [f.id, f]));
  const writableFieldHints = allSchemaFields
    .filter((f) => !isDisplayOnly(f))
    .map((f) => `${f.id}(${f.label})`)
    .join('、');
  const data: Record<string, unknown> = { ...current };
  const touched = new Set<string>();
  const rejected: FillIssue[] = [];
  const labelOf = (id: string) => fields.get(id)?.label ?? id;

  const resolveFieldDef = (rawId: string): FieldDef | undefined => {
    const exact = fields.get(rawId);
    if (exact) return exact;
    const tid = normId(rawId);
    if (!tid) return undefined;
    const byId = allSchemaFields.filter((f) => normId(f.id) === tid);
    if (byId.length === 1) return byId[0];
    const tLabel = norm(rawId);
    const byLabel = allSchemaFields.filter(
      (f) => norm(f.label) === tLabel || norm(stripParens(f.label)) === tLabel,
    );
    if (byLabel.length === 1) return byLabel[0];
    return undefined;
  };

  const writable = (id: string): FieldDef | null => {
    const f = resolveFieldDef(id);
    if (!f) {
      rejected.push({
        field: id,
        label: id,
        code: 'unknown_field',
        message: `此表單沒有「${id}」欄位（可用欄位 id：${writableFieldHints}）`,
      });
      return null;
    }
    if (isDisplayOnly(f)) {
      rejected.push({ field: id, label: f.label, code: 'read_only', message: '此欄位不能由助手填寫' });
      return null;
    }
    return f;
  };

  const sourceField = sourceFieldOf(schema);
  const sourceTargetTableIds = sourceTargets(schema);
  const assetLink = schema.assetRegister;

  for (const s of req.set ?? []) {
    const f = writable(String(s.field));
    if (!f) continue;
    if (f.type === 'table') {
      rejected.push({ field: f.id, label: f.label, code: 'invalid', message: '明細請用列操作（rows）新增、修改或刪除' });
      continue;
    }
    try {
      if (f.type === 'checkboxes') {
        const rawList =
          s.values ??
          (s.value === undefined || s.value === null ? [] : String(s.value).split(/[,、，]/));
        const normalizedTokens = rawList.map((v) => norm(String(v ?? ''))).filter(Boolean);
        if (
          normalizedTokens.length === 1 &&
          ['all', '全部', '全選', '全勾', '全部勾選', '已全數確認', '皆已確認', '都確認'].includes(normalizedTokens[0]!)
        ) {
          data[f.id] = f.options.map((o) => o.value);
        } else if (
          f.options.length === 1 &&
          normalizedTokens.length === 1 &&
          ['true', '是', 'yes', '1', '已確認', '已審閱', '同意', '勾選'].includes(normalizedTokens[0]!)
        ) {
          data[f.id] = [f.options[0]!.value];
        } else {
          data[f.id] = [...new Set(rawList.map((v) => pickOption(v, f.options)))];
        }
      } else if (f.id === 'payeeType' && (f.type === 'select' || f.type === 'radio')) {
        // Smart `付款對象` handling: accepts option labels/synonyms, OR a specific supplier name
        // (auto-setting payeeType='supplier' + payeeSupplierId), OR an employee name (auto-setting applicant/employee).
        try {
          const chosen = pickOption(s.value, f.options);
          data[f.id] = chosen;
          if (chosen !== 'supplier' && fields.has('payeeSupplierId') && data.payeeSupplierId) {
            data.payeeSupplierId = null;
          }
        } catch {
          const rawStr = asText(s.value)?.trim() ?? '';
          const supplierOpt = f.options.find((o) => o.value === 'supplier');
          const selfOpt = f.options.find((o) => o.value === 'applicant' || o.value === 'employee');
          let handled = false;

          if (rawStr && supplierOpt && picker.suppliers.length > 0) {
            const supMatch = resolveReference(rawStr, picker.suppliers);
            if (supMatch.ok) {
              data[f.id] = supplierOpt.value;
              touched.add(f.id);
              if (fields.has('payeeSupplierId')) {
                data.payeeSupplierId = supMatch.value;
                touched.add('payeeSupplierId');
              }
              handled = true;
            }
          }
          if (!handled && rawStr && selfOpt && picker.employees.length > 0) {
            const empMatch = resolveReference(rawStr, picker.employees);
            if (empMatch.ok) {
              data[f.id] = selfOpt.value;
              if (fields.has('payeeSupplierId') && data.payeeSupplierId) {
                data.payeeSupplierId = null;
              }
              handled = true;
            }
          }
          if (!handled) {
            const supHint =
              picker.suppliers.length > 0
                ? `；若要直接匯款給已建檔外部廠商，可選廠商：${picker.suppliers
                    .slice(0, 8)
                    .map((sup) => sup.label)
                    .join('、')}；若是員工先行代墊消費，付款對象請選「${selfOpt?.label ?? '申請人'}」`
                : '';
            throw new CoerceError(
              'invalid',
              `付款對象需選「${f.options.map((o) => o.label).join('」或「')}」${supHint}`,
              f.options.map((o) => ({ id: o.value, label: o.label })),
            );
          }
        }
      } else {
        data[f.id] = coerce(f.type, s.value, {
          options: 'options' in f ? f.options : undefined,
          picker,
          ...(f.type === 'boolean' ? { trueLabel: f.trueLabel, falseLabel: f.falseLabel } : {}),
          ...(f.type === 'budget_code' ? { budgetScope: f.budgetScope } : {}),
        });
      }
      touched.add(f.id);

      // Auto-switch payeeType = 'supplier' whenever payeeSupplierId is validly filled
      if (f.id === 'payeeSupplierId' && data[f.id] && fields.has('payeeType')) {
        const payeeField = fields.get('payeeType');
        if (
          payeeField &&
          (payeeField.type === 'select' || payeeField.type === 'radio') &&
          payeeField.options.some((o) => o.value === 'supplier') &&
          data.payeeType !== 'supplier'
        ) {
          data.payeeType = 'supplier';
          touched.add('payeeType');
        }
      }

      // Source document carry-over (採購單 / 驗收單 / 採購付款單): auto-populate linked table rows
      if (sourceField?.id === f.id) {
        const pickedSource = picker.sources.find((o) => o.id === data[f.id]);
        for (const tf of allSchemaFields) {
          if (tf.type !== 'table' || !sourceTargetTableIds.has(tf.id)) continue;
          if (pickedSource && pickedSource.table === tf.id) {
            data[tf.id] = withRowIds({
              rows: pickedSource.rows.map((r) => ({ ...newRow(tf.columns), ...r })),
              total: null,
            });
            touched.add(tf.id);
          }
        }
      }

      // Checkboxes -> pickFrom table column follow-up (mirrors custom-form.tsx withFollowUps)
      if (f.type === 'checkboxes' && Array.isArray(data[f.id])) {
        const tickedValues = data[f.id] as string[];
        for (const tf of allSchemaFields) {
          if (tf.type !== 'table') continue;
          const pickCols = tf.columns.filter((c) => c.pickFrom?.field === f.id);
          if (pickCols.length === 0) continue;
          const curTbl = tableValue(data[tf.id]);
          if (curTbl.rows.length === 0) continue;
          let tblChanged = false;
          const nextRows = curTbl.rows.map((r) => {
            const nextRow = { ...r };
            for (const pc of pickCols) {
              const curCell = typeof nextRow[pc.id] === 'string' ? (nextRow[pc.id] as string) : '';
              if (curCell && !tickedValues.includes(curCell)) {
                nextRow[pc.id] = tickedValues.length === 1 ? tickedValues[0]! : '';
                tblChanged = true;
              } else if (!curCell && tickedValues.length === 1) {
                nextRow[pc.id] = tickedValues[0]!;
                tblChanged = true;
              }
            }
            return nextRow;
          });
          if (tblChanged) {
            data[tf.id] = withRowIds({ ...curTbl, rows: nextRows });
            touched.add(tf.id);
          }
        }
      }

      // Asset register follow-up: propagate newCustodian onto rows whose newCustodian was blank or matched previous top-level custodian
      if (assetLink && f.id === assetLink.custodians.new && data[f.id]) {
        const prevCust = typeof current[f.id] === 'string' ? (current[f.id] as string) : '';
        const curTbl = tableValue(data[assetLink.table]);
        if (curTbl.rows.length > 0) {
          let rowUpdated = false;
          const nextRows = curTbl.rows.map((r) => {
            const curRowCust =
              typeof r[assetLink.columns.newCustodian] === 'string'
                ? (r[assetLink.columns.newCustodian] as string)
                : '';
            if (!curRowCust || curRowCust === prevCust) {
              rowUpdated = true;
              return { ...r, [assetLink.columns.newCustodian]: data[f.id] };
            }
            return r;
          });
          if (rowUpdated) {
            data[assetLink.table] = withRowIds({ ...curTbl, rows: nextRows });
            touched.add(assetLink.table);
          }
        }
      }
    } catch (err) {
      rejected.push(issue(f.id, f.label, err));
    }
  }

  for (const id of req.clear ?? []) {
    const f = writable(String(id));
    if (!f) continue;
    data[f.id] = f.type === 'table' ? { rows: [], total: null } : f.type === 'checkboxes' ? [] : null;
    touched.add(f.id);
  }

  for (const op of req.rows ?? []) {
    const f = writable(String(op.table));
    if (!f) continue;
    if (f.type !== 'table') {
      rejected.push({ field: f.id, label: f.label, code: 'invalid', message: '這不是明細表格欄位' });
      continue;
    }
    const table = withRowIds(tableValue(data[f.id]));
    const validColHints = f.columns
      .filter((c) => !c.formula && !c.financeFill)
      .map((c) => `${c.id}(${c.label})`)
      .join('、');
    const applyCells = (row: Record<string, unknown>) => {
      for (const cell of op.cells ?? []) {
        const col = resolveTableColumn(f.columns, String(cell.column), cell.value);
        if (!col) {
          throw new CoerceError(
            'unknown_field',
            `明細沒有「${cell.column}」欄（可用明細欄 id：${validColHints}）`,
          );
        }
        if (col.formula) throw new CoerceError('read_only', `「${col.label}」由系統計算`);
        try {
          row[col.id] = coerce(col.type, cell.value, { options: col.options, picker });
          if (col.pickFrom && typeof row[col.id] === 'string' && row[col.id]) {
            const pickFieldId = col.pickFrom.field;
            const prevArr = Array.isArray(data[pickFieldId]) ? (data[pickFieldId] as string[]) : [];
            if (!prevArr.includes(row[col.id] as string)) {
              data[pickFieldId] = [...prevArr, row[col.id] as string];
              touched.add(pickFieldId);
            }
          }
        } catch (err) {
          if (err instanceof CoerceError) throw new CoerceError(err.code, `「${col.label}」${err.message}`, err.candidates);
          throw err;
        }
      }
      if (assetLink && f.id === assetLink.table && typeof row[assetLink.columns.asset] === 'string') {
        const pickedAsset = picker.assets.find((a) => a.id === row[assetLink.columns.asset]);
        if (pickedAsset) {
          if (!row[assetLink.columns.newLocation] && pickedAsset.location) {
            row[assetLink.columns.newLocation] = pickedAsset.location;
          }
          if (!row[assetLink.columns.newCustodian] && data[assetLink.custodians.new]) {
            row[assetLink.columns.newCustodian] = data[assetLink.custodians.new];
          }
          if (!data[assetLink.custodians.original] && pickedAsset.custodianId) {
            data[assetLink.custodians.original] = pickedAsset.custodianId;
            touched.add(assetLink.custodians.original);
          }
        }
      }
    };
    try {
      if (op.op === 'add') {
        const row = newRow(f.columns);
        applyCells(row);
        table.rows.push(row);
      } else {
        const idx = findRow(tableValue(data[f.id]).rows, op.row_id);
        if (idx === -1) throw new CoerceError('row_not_found', `找不到明細列 ${op.row_id ?? '(未指定)'}`);
        if (op.op === 'delete') table.rows.splice(idx, 1);
        else applyCells(table.rows[idx]);
      }
      for (const col of f.columns) {
        if (col.pickFrom?.coverAll && table.rows.length > 0) {
          const activeVals = [
            ...new Set(
              table.rows
                .map((r) => (typeof r[col.id] === 'string' ? (r[col.id] as string) : ''))
                .filter(Boolean),
            ),
          ];
          if (activeVals.length > 0) {
            data[col.pickFrom.field] = activeVals;
            touched.add(col.pickFrom.field);
          }
        }
      }
      data[f.id] = table;
      touched.add(f.id);
    } catch (err) {
      rejected.push(issue(f.id, f.label, err));
    }
  }

  // Shared validator, required checks off. A touched field that still fails is
  // restored to its previous value and reported; repeat until stable (rules may
  // depend on other fields).
  const relaxed = relaxSchema(schema);
  for (let pass = 0; pass < 5; pass++) {
    const check = validateSubmission(relaxed, data, today);
    if (check.ok) {
      for (const id of touched) {
        const f = fields.get(id);
        if (f?.type === 'table') data[id] = attachRowIds(f, data[id], check.value.data[id] as TableValue);
        else data[id] = check.value.data[id];
      }
      break;
    }
    const bad = [...new Set(Object.keys(check.errors).map(errorField))].filter((id) => touched.has(id));
    if (bad.length === 0) break; // errors only in fields this request did not touch: keep as is, report via missing/invalid
    for (const id of bad) {
      const msgs = Object.entries(check.errors)
        .filter(([k]) => errorField(k) === id)
        .map(([, m]) => m);
      rejected.push({ field: id, label: labelOf(id), code: 'invalid', message: msgs.join('；') });
      data[id] = current[id];
      touched.delete(id);
    }
  }

  const changed = [...touched].filter((id) => JSON.stringify(data[id]) !== JSON.stringify(current[id]));
  return { data, changed, rejected };
}

/** The validator drops row ids and untouched rows; put the ids back on the rows it kept. */
function attachRowIds(field: Extract<FieldDef, { type: 'table' }>, raw: unknown, normalized: TableValue): TableValue {
  const kept = tableValue(raw).rows.filter((r) => !isUntouchedRow(field.columns, r));
  return {
    rows: normalized.rows.map((r, i) => ({ ...r, [ROW_ID_KEY]: kept[i]?.[ROW_ID_KEY] ?? randomUUID().slice(0, 8) })),
    total: normalized.total,
  };
}

export type DraftStatusReport = {
  /** Required (and conditionally required) fields still empty. */
  missing: { field: string; label: string }[];
  /** Stored values the formal validator rejects (e.g. older drafts). */
  invalid: { field: string; label: string; message: string }[];
  readyToSubmit: boolean;
};

/** Same validator as the formal submit: what is still missing or wrong. */
export function draftStatus(schema: FormSchema, data: Record<string, unknown>, today: string): DraftStatusReport {
  const fields = new Map(allFields(schema).map((f) => [f.id, f]));
  const full = validateSubmission(schema, data, today);
  if (full.ok) return { missing: [], invalid: [], readyToSubmit: true };
  const relaxed = validateSubmission(relaxSchema(schema), data, today);
  const invalidKeys = new Set(relaxed.ok ? [] : Object.keys(relaxed.errors));
  const missing: DraftStatusReport['missing'] = [];
  const invalid: DraftStatusReport['invalid'] = [];
  const seen = new Set<string>();
  for (const [key, message] of Object.entries(full.errors)) {
    const id = errorField(key);
    const label = fields.get(id)?.label ?? id;
    if (invalidKeys.has(key)) invalid.push({ field: key, label, message });
    else if (!seen.has(id)) {
      seen.add(id);
      missing.push({ field: id, label });
    }
  }
  return { missing, invalid, readyToSubmit: false };
}

/** Human-readable stored value for receipts and the model's work state. */
export function displayValue(field: FieldDef | undefined, value: unknown, picker: PickerOptions): string {
  if (value === null || value === undefined || value === '') return '（空白）';
  if (!field) return String(value);
  if (field.type === 'datetime' && typeof value === 'string') return value.replace('T', ' ');
  if ((field.type === 'select' || field.type === 'radio') && typeof value === 'string') return field.options.find((o) => o.value === value)?.label ?? value;
  if (field.type === 'money') return `NT$${Number(value).toLocaleString('en-US')}`;
  const choices = referenceChoices(field.type, picker);
  if (choices && typeof value === 'string') return choices.find((c) => c.id === value)?.label ?? value;
  if (field.type === 'table') {
    const t = tableValue(value);
    return `${t.rows.length} 列${t.total !== null && t.total !== undefined ? `，合計 ${t.total}` : ''}`;
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
