export const ASSET_STATUSES = ['in_custody', 'lent', 'merged', 'sold', 'scrapped'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const ASSET_STATUS_LABELS: Record<AssetStatus, string> = {
  in_custody: '保管中',
  lent: '出借中',
  merged: '已併入',
  sold: '已出售',
  scrapped: '已報廢',
};

/** Statuses still in the register (can be transferred, counted at inventory). */
export const ACTIVE_ASSET_STATUSES: readonly AssetStatus[] = ['in_custody', 'lent'];

export const ASSET_TRANSFER_TYPES = ['custodian_change', 'lend', 'merge', 'sell', 'scrap', 'other'] as const;
export type AssetTransferType = (typeof ASSET_TRANSFER_TYPES)[number];

export const ASSET_TRANSFER_TYPE_LABELS: Record<AssetTransferType, string> = {
  custodian_change: '保管人異動',
  lend: '借出',
  merge: '合併',
  sell: '出售',
  scrap: '報廢',
  other: '其他',
};

const LEGACY_ASSET_TRANSFER_TYPE_ALIASES: Readonly<Record<string, string>> = {
  borrow: '借入',
  location_change: '放置位置異動',
  department_change: '保管部門異動',
  transfer: '移轉',
  return: '歸還',
  return_from_loan: '借出歸還',
  disposal: '報廢處分',
  sale: '出售',
  donate: '捐贈',
  loss: '遺失報損',
};

/**
 * ISS-086: 將資產異動原因／類型列舉代碼（如 `custodian_change`、`scrap`、`lend`、`borrow`）轉為正體中文標籤；
 * 支援大小寫與前後空白正規化，若傳入未知自訂字串則安全回退原值，空值回傳空字串。
 */
export function formatAssetTransferTypeLabel(code: unknown): string {
  if (typeof code !== 'string') return '';
  const trimmed = code.trim();
  if (!trimmed) return '';
  const normalized = trimmed.toLowerCase();
  return (
    ASSET_TRANSFER_TYPE_LABELS[normalized as AssetTransferType] ??
    LEGACY_ASSET_TRANSFER_TYPE_ALIASES[normalized] ??
    trimmed
  );
}

/**
 * ISS-086: 將多選資產異動類型陣列或逗號分隔字串轉為正體中文頓號字串（如 `保管人異動、報廢`）。
 */
export function formatAssetTransferTypesLabel(codes: unknown, separator = '、'): string {
  const rawList: unknown[] = Array.isArray(codes)
    ? codes
    : typeof codes === 'string'
      ? codes.split(/[、,，]+/)
      : [];
  const labels = [
    ...new Set(
      rawList
        .map((item) => formatAssetTransferTypeLabel(item))
        .filter((item) => item.length > 0)
    ),
  ];
  return labels.join(separator);
}

/** Register status after an approved row; null keeps the current status. */
export const STATUS_AFTER_TRANSFER: Record<AssetTransferType, AssetStatus | null> = {
  custodian_change: 'in_custody',
  lend: 'lent',
  merge: 'merged',
  sell: 'sold',
  scrap: 'scrapped',
  other: null,
};

/** 資產照片 are stored as ordinary attachments, told apart from 其他附件 by this file-name prefix. */
export const PHOTO_PREFIX = '資產照片-';

export const MAX_ASSET_TRANSFER_LINES = 30;
export const MAX_LOCATION_LENGTH = 30;

/** Shown above the form, as in the paper form's 填表說明. */
export const ASSET_REGISTER_LINK = {
  label: '財產保管清冊-1150630',
  url: 'https://turingdrive01.sharepoint.com/:x:/s/gad/IQAHJFwQBGWkQYqMC_t57-HTAdcG_eWBlejMJAlWTqKtmLE?e=3OMe7n',
};
