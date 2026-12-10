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

export type TravelCategoryMeta = {
  category: string;
  subtitle: string;
  hasRoute: boolean;
  hasMileage: boolean;
  summaryPlaceholder: string;
};

export const TRAVEL_CATEGORY_META: Record<string, TravelCategoryMeta> = {
  機票費: {
    category: '機票費',
    subtitle: '國內外航班機票、機場稅與燃油附加費（國外差旅請附電子機票與登機證）',
    hasRoute: true,
    hasMileage: false,
    summaryPlaceholder: '例：桃園 TPE → 成田 NRT 來回經濟艙機票',
  },
  交通費: {
    category: '交通費',
    subtitle: '高鐵、台鐵、客運、捷運等城際與大眾運輸工具（請填起訖站並附購票證明）',
    hasRoute: true,
    hasMileage: false,
    summaryPlaceholder: '例：高鐵台北 → 左營標準座往返',
  },
  車資: {
    category: '車資',
    subtitle: '計程車車資、私車公用里程油資補助（請填里程 km）、停車費與過路費',
    hasRoute: true,
    hasMileage: true,
    summaryPlaceholder: '例：高鐵站 → 測試場域計程車 / 私車里程油資補助',
  },
  日支費: {
    category: '日支費',
    subtitle: '出差日支／日用費津貼、出差期間膳食津貼',
    hasRoute: false,
    hasMileage: false,
    summaryPlaceholder: '例：日本東京出差日支費 3 日',
  },
  住宿費: {
    category: '住宿費',
    subtitle: '出差飯店／商旅住宿費用（憑單實報實支）',
    hasRoute: false,
    hasMileage: false,
    summaryPlaceholder: '例：商務飯店住宿 2 晚（含稅）',
  },
  雜費: {
    category: '雜費',
    subtitle: '公務郵電通訊、簽證保險、交際費及其他出差雜支',
    hasRoute: false,
    hasMileage: false,
    summaryPlaceholder: '例：國際漫遊網路卡 / 機場行李寄存或公務雜支',
  },
  膳雜費: {
    category: '膳雜費',
    subtitle: '歷史單據分類（膳雜費）',
    hasRoute: false,
    hasMileage: false,
    summaryPlaceholder: '請輸入備註說明',
  },
  其他: {
    category: '其他',
    subtitle: '歷史單據分類（其他費用）',
    hasRoute: false,
    hasMileage: false,
    summaryPlaceholder: '請輸入備註說明',
  },
};

export function getTravelCategoryMeta(category: string): TravelCategoryMeta {
  return (
    TRAVEL_CATEGORY_META[category] ?? {
      category,
      subtitle: `${category}報支明細`,
      hasRoute: category.includes('交通') || category.includes('機票') || category.includes('車'),
      hasMileage: category.includes('車') || category.includes('交通'),
      summaryPlaceholder: '請輸入備註說明',
    }
  );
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
