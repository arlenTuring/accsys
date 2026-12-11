import { RATE_BOUNDS as SHARED_RATE_BOUNDS } from '@/lib/exchange-rates';

export const TRAVEL_COST_CATEGORIES = [
  '機票費',
  '交通費',
  '車資',
  '日支費',
  '住宿費',
  '雜費',
] as const;
export type TravelCostCategory = (typeof TRAVEL_COST_CATEGORIES)[number];

/** Historical categories preserved for backward compatibility with older records. */
export const LEGACY_TRAVEL_COST_CATEGORIES = ['膳雜費', '其他'] as const;
export type LegacyTravelCostCategory = (typeof LEGACY_TRAVEL_COST_CATEGORIES)[number];

export const ALL_TRAVEL_COST_CATEGORIES = [
  ...TRAVEL_COST_CATEGORIES,
  ...LEGACY_TRAVEL_COST_CATEGORIES,
] as const;

export type TravelExpenseSectionKey = 'transport' | 'daily_lodging_misc';

export type TravelCategoryMeta = {
  category: string;
  sectionKey: TravelExpenseSectionKey;
  subtitle: string;
  hasRoute: boolean;
  hasMileage: boolean;
  summaryPlaceholder: string;
  badgeCls: string;
  selectCls: string;
};

export type TravelExpenseSectionMeta = {
  key: TravelExpenseSectionKey;
  label: string;
  subtitle: string;
  categories: readonly string[];
  defaultCategory: string;
  hasRoute: boolean;
  hasMileage: boolean;
};

export const TRAVEL_EXPENSE_SECTIONS: readonly TravelExpenseSectionMeta[] = [
  {
    key: 'transport',
    label: '交通費用',
    subtitle: '機票、大眾運輸、計程車與私車里程',
    categories: ['機票費', '交通費', '車資'],
    defaultCategory: '交通費',
    hasRoute: true,
    hasMileage: true,
  },
  {
    key: 'daily_lodging_misc',
    label: '日支、住宿與雜費',
    subtitle: '日支津貼、住宿與公務雜支',
    categories: ['日支費', '住宿費', '雜費'],
    defaultCategory: '住宿費',
    hasRoute: false,
    hasMileage: false,
  },
] as const;

export const TRAVEL_CATEGORY_META: Record<string, TravelCategoryMeta> = {
  機票費: {
    category: '機票費',
    sectionKey: 'transport',
    subtitle: '機票與機場稅（國外附電子機票與登機證）',
    hasRoute: true,
    hasMileage: false,
    summaryPlaceholder: '例：TPE → NRT 來回機票',
    badgeCls: 'border-sky-200 bg-sky-50 text-sky-800',
    selectCls: '!border-sky-200 !bg-sky-50/70 !text-sky-900 font-medium',
  },
  交通費: {
    category: '交通費',
    sectionKey: 'transport',
    subtitle: '高鐵、台鐵、客運、捷運（附購票證明）',
    hasRoute: true,
    hasMileage: false,
    summaryPlaceholder: '例：高鐵台北 → 左營往返',
    badgeCls: 'border-blue-200 bg-td-blue-light text-td-blue',
    selectCls: '!border-blue-200 !bg-td-blue-light/70 !text-td-blue-dark font-medium',
  },
  車資: {
    category: '車資',
    sectionKey: 'transport',
    subtitle: '計程車、私車里程（填 km）、停車與過路費',
    hasRoute: true,
    hasMileage: true,
    summaryPlaceholder: '例：高鐵站 → 場域計程車',
    badgeCls: 'border-indigo-200 bg-indigo-50 text-indigo-800',
    selectCls: '!border-indigo-200 !bg-indigo-50/70 !text-indigo-900 font-medium',
  },
  日支費: {
    category: '日支費',
    sectionKey: 'daily_lodging_misc',
    subtitle: '出差日支與膳食津貼',
    hasRoute: false,
    hasMileage: false,
    summaryPlaceholder: '例：東京出差日支 3 日',
    badgeCls: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    selectCls: '!border-emerald-200 !bg-emerald-50/70 !text-emerald-900 font-medium',
  },
  住宿費: {
    category: '住宿費',
    sectionKey: 'daily_lodging_misc',
    subtitle: '飯店住宿（實報實支）',
    hasRoute: false,
    hasMileage: false,
    summaryPlaceholder: '例：商旅住宿 2 晚',
    badgeCls: 'border-amber-200 bg-amber-50 text-amber-800',
    selectCls: '!border-amber-200 !bg-amber-50/70 !text-amber-900 font-medium',
  },
  雜費: {
    category: '雜費',
    sectionKey: 'daily_lodging_misc',
    subtitle: '通訊、簽證保險與公務雜支',
    hasRoute: false,
    hasMileage: false,
    summaryPlaceholder: '例：漫遊網卡 / 公務雜支',
    badgeCls: 'border-slate-200 bg-slate-100 text-slate-700',
    selectCls: '!border-slate-300 !bg-slate-50 !text-slate-800 font-medium',
  },
  膳雜費: {
    category: '膳雜費',
    sectionKey: 'daily_lodging_misc',
    subtitle: '歷史單據分類（膳雜費）',
    hasRoute: false,
    hasMileage: false,
    summaryPlaceholder: '請輸入備註說明',
    badgeCls: 'border-slate-200 bg-slate-100 text-slate-700',
    selectCls: '!border-slate-300 !bg-slate-50 !text-slate-800 font-medium',
  },
  其他: {
    category: '其他',
    sectionKey: 'daily_lodging_misc',
    subtitle: '歷史單據分類（其他費用）',
    hasRoute: false,
    hasMileage: false,
    summaryPlaceholder: '請輸入備註說明',
    badgeCls: 'border-slate-200 bg-slate-100 text-slate-700',
    selectCls: '!border-slate-300 !bg-slate-50 !text-slate-800 font-medium',
  },
};

export function getTravelCategoryMeta(category: string): TravelCategoryMeta {
  const known = TRAVEL_CATEGORY_META[category];
  if (known) return known;
  const isTransport =
    category.includes('交通') || category.includes('機票') || category.includes('車');
  return {
    category,
    sectionKey: isTransport ? 'transport' : 'daily_lodging_misc',
    subtitle: `${category}報支明細`,
    hasRoute: isTransport,
    hasMileage: category.includes('車') || category.includes('交通'),
    summaryPlaceholder: '請輸入備註說明',
    badgeCls: isTransport
      ? 'border-blue-200 bg-td-blue-light text-td-blue'
      : 'border-slate-200 bg-slate-100 text-slate-700',
    selectCls: isTransport
      ? '!border-blue-200 !bg-td-blue-light/70 !text-td-blue-dark font-medium'
      : '!border-slate-300 !bg-slate-50 !text-slate-800 font-medium',
  };
}

export function resolveTravelSectionKey(category: string): TravelExpenseSectionKey {
  return getTravelCategoryMeta(category).sectionKey;
}

export function getTravelSectionMeta(key: TravelExpenseSectionKey): TravelExpenseSectionMeta {
  return TRAVEL_EXPENSE_SECTIONS.find((s) => s.key === key) ?? TRAVEL_EXPENSE_SECTIONS[0];
}

export function isRouteTravelCategory(category: string): boolean {
  return getTravelCategoryMeta(category).hasRoute;
}

export function isMileageTravelCategory(category: string): boolean {
  return getTravelCategoryMeta(category).hasMileage;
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
