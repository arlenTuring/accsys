import { convertToTwdCents, parseRateMicros } from '@/lib/exchange-rates';
import { centsToNumber, toCents, type Cents } from '@/lib/money';
import {
  getTravelCategoryMeta,
  resolveTravelSectionKey,
  TRAVEL_COST_CATEGORIES,
  TRAVEL_EXPENSE_SECTIONS,
  type TravelCategoryMeta,
  type TravelExpenseSectionKey,
  type TravelExpenseSectionMeta,
} from './constants';

export type GroupedTravelCostEntry<TRow> = {
  row: TRow;
  /** Resolved item tag (e.g. '機票費', '交通費', '車資', '日支費', '住宿費', '雜費'). */
  category: string;
  /** Zero-based index inside the flat `costItems` array. */
  originalIndex: number;
  /** Zero-based index among touched rows (matches `validateSubmission` cell error keys). */
  touchedIndex: number | null;
  /** Exact NT$ cents for this row, or null when incomplete during editing. */
  twdCents: Cents | null;
};

export type TravelCostCategoryGroup<TRow> = {
  category: string;
  meta: TravelCategoryMeta;
  entries: GroupedTravelCostEntry<TRow>[];
  subtotalCents: Cents;
  subtotalNumber: number;
  itemCount: number;
};

export type TravelCostSectionGroup<TRow> = {
  key: TravelExpenseSectionKey;
  label: string;
  meta: TravelExpenseSectionMeta;
  /** Ordered sub-tags belonging to this macro-category (e.g. 機票費 / 交通費 / 車資). */
  tagGroups: TravelCostCategoryGroup<TRow>[];
  /** All rows in this macro-category preserved in flat `originalIndex` order so tag changes don't jump rows. */
  entries: GroupedTravelCostEntry<TRow>[];
  subtotalCents: Cents;
  subtotalNumber: number;
  itemCount: number;
};

export type TravelCostGroupedSummary<TRow> = {
  /** Ordered list of all summary tag columns (all primary tags + any non-empty legacy/custom tags). */
  groups: TravelCostCategoryGroup<TRow>[];
  /** Subset of `groups` that contain at least one row. */
  activeGroups: TravelCostCategoryGroup<TRow>[];
  /** Consolidated macro-categories: 交通費用 (機票費/交通費/車資) & 日支、住宿與雜費 (日支費/住宿費/雜費). */
  sections: TravelCostSectionGroup<TRow>[];
  /** Subset of `sections` that contain at least one row (used in read-only detail, PDF & email). */
  activeSections: TravelCostSectionGroup<TRow>[];
  grandTotalCents: Cents;
  grandTotalNumber: number;
};

/**
 * Computes exact NT$ cents from a raw or stored travel cost row:
 * - Prefers precomputed `twdAmount` when present and valid (`> 0`).
 * - Falls back to `amount × exchangeRate` (with `TWD` rate forced to `1`) for live form editing.
 */
export function resolveTravelRowTwdCents(row: Record<string, unknown>): Cents | null {
  const precomputed = row.twdAmount;
  if (precomputed !== undefined && precomputed !== null && String(precomputed).trim() !== '') {
    try {
      const c = toCents(String(precomputed).replace(/,/g, '').trim());
      if (c > 0) return c;
    } catch {
      // fall through to live formula preview
    }
  }

  const rawAmount = row.amount;
  if (rawAmount === undefined || rawAmount === null || String(rawAmount).trim() === '') {
    return null;
  }
  let amountCents: Cents;
  try {
    amountCents = toCents(String(rawAmount).replace(/,/g, '').trim());
  } catch {
    return null;
  }
  if (amountCents <= 0) return null;

  const currency = typeof row.currency === 'string' && row.currency.trim() ? row.currency.trim() : 'TWD';
  const rateStr = currency === 'TWD' ? '1' : String(row.exchangeRate ?? '').trim();
  const rateMicros = parseRateMicros(rateStr);
  if (rateMicros === null) return null;
  try {
    return convertToTwdCents(amountCents, rateMicros);
  } catch {
    return null;
  }
}

/**
 * Groups flat travel expense rows by category while preserving exact row indices,
 * computing per-category subtotals and the grand total in integer NT$ cents.
 */
export function groupTravelCostRows<TRow extends Record<string, unknown>>(
  rows: readonly TRow[],
  options?: {
    primaryCategories?: readonly string[];
    isUntouched?: (row: TRow) => boolean;
  }
): TravelCostGroupedSummary<TRow> {
  const primary =
    options?.primaryCategories && options.primaryCategories.length > 0
      ? [...options.primaryCategories]
      : [...TRAVEL_COST_CATEGORIES];

  const orderedCategories: string[] = [];
  const seen = new Set<string>();
  for (const cat of primary) {
    const trimmed = cat.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      orderedCategories.push(trimmed);
    }
  }

  // Append any historical/legacy or custom category present in `rows` so zero rows are ever dropped
  for (const r of rows) {
    const rawCat = typeof r.category === 'string' && r.category.trim() ? r.category.trim() : primary[0] ?? '交通費';
    if (!seen.has(rawCat)) {
      seen.add(rawCat);
      orderedCategories.push(rawCat);
    }
  }

  const buckets = new Map<string, GroupedTravelCostEntry<TRow>[]>();
  for (const cat of orderedCategories) {
    buckets.set(cat, []);
  }

  const sectionBuckets = new Map<TravelExpenseSectionKey, GroupedTravelCostEntry<TRow>[]>([
    ['transport', []],
    ['daily_lodging_misc', []],
  ]);

  let runningTouched = 0;
  rows.forEach((row, originalIndex) => {
    const untouched = options?.isUntouched ? options.isUntouched(row) : false;
    const touchedIndex = untouched ? null : runningTouched++;
    const rawCat = typeof row.category === 'string' && row.category.trim() ? row.category.trim() : orderedCategories[0] ?? '交通費';
    const twdCents = untouched ? null : resolveTravelRowTwdCents(row);
    const list = buckets.get(rawCat);
    const entry: GroupedTravelCostEntry<TRow> = {
      row,
      category: rawCat,
      originalIndex,
      touchedIndex,
      twdCents,
    };
    if (list) {
      list.push(entry);
    } else {
      buckets.set(rawCat, [entry]);
      orderedCategories.push(rawCat);
    }

    const secKey = resolveTravelSectionKey(rawCat);
    sectionBuckets.get(secKey)?.push(entry);
  });

  let grandTotalRaw = 0;
  const groups: TravelCostCategoryGroup<TRow>[] = orderedCategories.map((category) => {
    const entries = buckets.get(category) ?? [];
    // Count only non-untouched rows toward active display count if untouched rows exist,
    // while keeping entries intact so editor inputs still render.
    const subtotalRaw = entries.reduce((sum, e) => sum + (e.twdCents ?? 0), 0);
    grandTotalRaw += subtotalRaw;
    const subtotalCents = subtotalRaw as Cents;
    const meaningfulCount = options?.isUntouched
      ? entries.filter((e) => e.touchedIndex !== null).length
      : entries.length;
    return {
      category,
      meta: getTravelCategoryMeta(category),
      entries,
      subtotalCents,
      subtotalNumber: centsToNumber(subtotalCents),
      itemCount: meaningfulCount,
    };
  });

  const sections: TravelCostSectionGroup<TRow>[] = TRAVEL_EXPENSE_SECTIONS.map((secMeta) => {
    const tagGroups = groups.filter((g) => resolveTravelSectionKey(g.category) === secMeta.key);
    const entries = sectionBuckets.get(secMeta.key) ?? [];
    const subtotalRaw = entries.reduce((sum, e) => sum + (e.twdCents ?? 0), 0);
    const subtotalCents = subtotalRaw as Cents;
    const meaningfulCount = options?.isUntouched
      ? entries.filter((e) => e.touchedIndex !== null).length
      : entries.length;
    return {
      key: secMeta.key,
      label: secMeta.label,
      meta: secMeta,
      tagGroups,
      entries,
      subtotalCents,
      subtotalNumber: centsToNumber(subtotalCents),
      itemCount: meaningfulCount,
    };
  });

  const grandTotalCents = grandTotalRaw as Cents;
  return {
    groups,
    activeGroups: groups.filter((g) => g.entries.length > 0),
    sections,
    activeSections: sections.filter((s) => s.entries.length > 0),
    grandTotalCents,
    grandTotalNumber: centsToNumber(grandTotalCents),
  };
}
