export const ANNOUNCEMENT_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  general: '一般行政',
  hr: '人資福委',
  finance: '財會稅務',
  it: '資訊安全',
  security: '資訊安全',
  event: '活動福委',
  facility: '總務廠務',
  policy: '制度規章',
};

export const ANNOUNCEMENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: '草稿',
  scheduled: '預約發布',
  published: '已發布',
  expired: '已過期',
  withdrawn: '已撤下',
};

export const ANNOUNCEMENT_PRIORITY_LABELS: Readonly<Record<string, string>> = {
  normal: '一般',
  important: '重要',
  urgent: '緊急',
};

export const ATTACHMENT_SCAN_STATUS_LABELS: Readonly<Record<string, string>> = {
  clean: '掃描通過',
  unscanned: '未掃描',
  pending: '掃描佇列中',
  scanning: '病毒掃描中',
  infected: '檢出威脅（已隔離）',
  quarantined: '已隔離',
  failed: '掃描失敗',
  error: '掃描異常',
};

export function formatAttachmentScanStatusLabel(status: string | null | undefined): string {
  const key = status?.trim().toLowerCase() ?? '';
  if (!key) return '未知狀態';
  return ATTACHMENT_SCAN_STATUS_LABELS[key] ?? status!.trim();
}

export function announcementCategoryLabel(category: string | null | undefined): string {
  const key = category?.trim() ?? '';
  if (!key) return ANNOUNCEMENT_CATEGORY_LABELS.general;
  return ANNOUNCEMENT_CATEGORY_LABELS[key] ?? key;
}

export function announcementStatusLabel(status: string | null | undefined): string {
  const key = status?.trim() ?? '';
  if (!key) return '—';
  return ANNOUNCEMENT_STATUS_LABELS[key] ?? key;
}

export function announcementPriorityLabel(priority: string | null | undefined): string {
  const key = priority?.trim() ?? '';
  if (!key) return ANNOUNCEMENT_PRIORITY_LABELS.normal;
  return ANNOUNCEMENT_PRIORITY_LABELS[key] ?? key;
}

export function announcementAudienceLabel(
  row: {
    audienceType: string;
    audienceDepartmentIds?: readonly string[] | null;
    audienceEmployeeIds?: readonly string[] | null;
  },
  locale: string = 'zh-TW'
): string {
  const deptCount = Math.max(0, row.audienceDepartmentIds?.length ?? 0);
  const empCount = Math.max(0, row.audienceEmployeeIds?.length ?? 0);
  if (locale === 'en') {
    if (row.audienceType === 'company') return 'All Company';
    if (row.audienceType === 'department') return `Departments (${deptCount})`;
    return `Employees (${empCount})`;
  }
  if (row.audienceType === 'company') return '全公司';
  if (row.audienceType === 'department') {
    return `部門 ${deptCount} 個`;
  }
  return `員工 ${empCount} 人`;
}

/**
 * ISS-090: 後台列表右側狀態與優先級標籤（例如「已發布 · 重要」、「已發布 · 緊急」；一般優先級僅顯示狀態）。
 */
export function formatAnnouncementListMeta(row: {
  status: string;
  priority: string;
}): string {
  const statusText = announcementStatusLabel(row.status);
  if (!row.priority || row.priority === 'normal') {
    return statusText;
  }
  return `${statusText} · ${announcementPriorityLabel(row.priority)}`;
}

/**
 * ISS-090: 公告編輯頁與明細頁副標題列完整中文化（消除 `general · published · important` 原始列舉值）。
 */
export function formatAnnouncementDetailSubtitle(row: {
  category: string;
  status: string;
  priority: string;
  pinned?: boolean;
  audienceType: string;
  audienceDepartmentIds?: readonly string[] | null;
  audienceEmployeeIds?: readonly string[] | null;
}): string {
  const parts = [
    announcementCategoryLabel(row.category),
    announcementStatusLabel(row.status),
    announcementPriorityLabel(row.priority),
  ];
  if (row.pinned) {
    parts.push('置頂');
  }
  parts.push(`受眾：${announcementAudienceLabel(row)}`);
  return parts.join(' · ');
}
