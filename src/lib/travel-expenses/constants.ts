import { RATE_BOUNDS as SHARED_RATE_BOUNDS } from '@/lib/exchange-rates';

/** In the order of the 合計 table on the form. */
export const TRAVEL_COST_CATEGORIES = [
  '機票',
  '住宿',
  '車資',
  '日支費',
  '膳雜費',
  '網路漫遊',
  '交際',
  '其他',
] as const;
export type TravelCostCategory = (typeof TRAVEL_COST_CATEGORIES)[number];

/** Offered by earlier versions of the form; submitted forms keep the names they were filed with. */
export const RETIRED_TRAVEL_COST_CATEGORIES = ['機票費', '交通費', '住宿費', '雜費'] as const;

/** Retired names that mean exactly one current category. 交通費 and 雜費 were split, so the applicant picks again. */
const RENAMED: Record<string, string> = { 機票費: '機票', 住宿費: '住宿' };

export function currentTravelCategory(category: string): string {
  return RENAMED[category] ?? category;
}

export type TravelCategoryMeta = {
  summaryPlaceholder: string;
  badgeCls: string;
  selectCls: string;
};

const OTHER_STYLE = {
  badgeCls: 'border-slate-200 bg-slate-100 text-slate-700',
  selectCls: '!border-slate-300 !bg-slate-50 !text-slate-800 font-medium',
};

const TRAVEL_CATEGORY_META: Record<string, TravelCategoryMeta> = {
  機票: {
    summaryPlaceholder: '例：TPE → NRT 來回機票',
    badgeCls: 'border-sky-200 bg-sky-50 text-sky-800',
    selectCls: '!border-sky-200 !bg-sky-50/70 !text-sky-900 font-medium',
  },
  住宿: {
    summaryPlaceholder: '例：商旅住宿 2 晚',
    badgeCls: 'border-amber-200 bg-amber-50 text-amber-800',
    selectCls: '!border-amber-200 !bg-amber-50/70 !text-amber-900 font-medium',
  },
  車資: {
    summaryPlaceholder: '例：高鐵台北 → 左營往返',
    badgeCls: 'border-indigo-200 bg-indigo-50 text-indigo-800',
    selectCls: '!border-indigo-200 !bg-indigo-50/70 !text-indigo-900 font-medium',
  },
  日支費: {
    summaryPlaceholder: '例：東京出差日支 3 日',
    badgeCls: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    selectCls: '!border-emerald-200 !bg-emerald-50/70 !text-emerald-900 font-medium',
  },
  膳雜費: { summaryPlaceholder: '例：出差期間餐費', ...OTHER_STYLE },
  網路漫遊: { summaryPlaceholder: '例：日本漫遊網卡 5 日', ...OTHER_STYLE },
  交際: { summaryPlaceholder: '例：宴請客戶，3 人', ...OTHER_STYLE },
  其他: { summaryPlaceholder: '例：簽證費', ...OTHER_STYLE },
};

/** Also covers retired and custom category names. */
export function getTravelCategoryMeta(category: string): TravelCategoryMeta {
  const known = TRAVEL_CATEGORY_META[currentTravelCategory(category)];
  if (known) return known;
  const isTransport = /交通|機票|車/.test(category);
  return {
    summaryPlaceholder: '請輸入備註說明',
    ...(isTransport
      ? {
          badgeCls: 'border-blue-200 bg-td-blue-light text-td-blue',
          selectCls: '!border-blue-200 !bg-td-blue-light/70 !text-td-blue-dark font-medium',
        }
      : OTHER_STYLE),
  };
}

export const TRAVEL_CURRENCIES = [
  { code: 'TWD', label: '新臺幣' },
  { code: 'USD', label: '美元' },
  { code: 'JPY', label: '日圓' },
  { code: 'EUR', label: '歐元' },
  { code: 'CNY', label: '人民幣' },
  { code: 'HKD', label: '港幣' },
  { code: 'KRW', label: '韓元' },
  { code: 'SGD', label: '新加坡幣' },
  { code: 'GBP', label: '英鎊' },
] as const;
export type TravelCurrency = (typeof TRAVEL_CURRENCIES)[number]['code'];

export const RATE_BOUNDS: Record<Exclude<TravelCurrency, 'TWD'>, { min: string; max: string }> = SHARED_RATE_BOUNDS;

export const CURRENCY_LABELS: Record<string, string> = Object.fromEntries(
  TRAVEL_CURRENCIES.map((c) => [c.code, c.label])
);

export const MAX_TRAVEL_LINES = 50;
