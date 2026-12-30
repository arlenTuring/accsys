import { convertToTwdCents, parseRateMicros } from '@/lib/exchange-rates';
import { centsToNumber, toCents, type Cents } from '@/lib/money';
import { getTravelCategoryMeta, TRAVEL_COST_CATEGORIES, type TravelCategoryMeta } from './constants';

export type GroupedTravelCostEntry<TRow> = {
  row: TRow;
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

export type TravelCostGroupedSummary<TRow> = {
  /** One per column of the 合計 table: every configured category, then retired or custom ones that have rows. */
  groups: TravelCostCategoryGroup<TRow>[];
  /** All rows in the order they were entered, so changing a category does not move a row. */
  entries: GroupedTravelCostEntry<TRow>[];
  itemCount: number;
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
    const rawCat = typeof r.category === 'string' && r.category.trim() ? r.category.trim() : primary[0];
    if (!seen.has(rawCat)) {
      seen.add(rawCat);
      orderedCategories.push(rawCat);
    }
  }

  const buckets = new Map<string, GroupedTravelCostEntry<TRow>[]>();
  for (const cat of orderedCategories) {
    buckets.set(cat, []);
  }

  const allEntries: GroupedTravelCostEntry<TRow>[] = [];
  let runningTouched = 0;
  rows.forEach((row, originalIndex) => {
    const untouched = options?.isUntouched ? options.isUntouched(row) : false;
    const touchedIndex = untouched ? null : runningTouched++;
    const rawCat = typeof row.category === 'string' && row.category.trim() ? row.category.trim() : orderedCategories[0];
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

    allEntries.push(entry);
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

  const grandTotalCents = grandTotalRaw as Cents;
  return {
    groups,
    entries: allEntries,
    itemCount: groups.reduce((sum, g) => sum + g.itemCount, 0),
    grandTotalCents,
    grandTotalNumber: centsToNumber(grandTotalCents),
  };
}
