export type Locale = 'zh-Hant' | 'en' | 'ja';

export const SUPPORTED_LOCALES: readonly Locale[] = ['zh-Hant', 'en', 'ja'] as const;
export const DEFAULT_LOCALE: Locale = 'zh-Hant';
export const LOCALE_COOKIE_NAME = 'accsys_locale';

export const LOCALE_LABELS: Record<Locale, { native: string; short: string; flag: string }> = {
  'zh-Hant': { native: '繁體中文', short: '中', flag: '🇹🇼' },
  en: { native: 'English', short: 'EN', flag: '🇺🇸' },
  ja: { native: '日本語', short: '日', flag: '🇯🇵' },
};

export function normalizeLocale(raw: string | null | undefined): Locale {
  if (!raw) return DEFAULT_LOCALE;
  const v = raw.trim().toLowerCase();
  if (v === 'en' || v.startsWith('en-')) return 'en';
  if (v === 'ja' || v.startsWith('ja-')) return 'ja';
  if (v === 'zh' || v.startsWith('zh-')) return 'zh-Hant';
  return DEFAULT_LOCALE;
}

/**
 * Phrase-level translation dictionary for known system labels, form titles,
 * category names, statuses, and navigation links across zh-Hant, English, and Japanese.
 */
export const PHRASE_TRANSLATIONS: Record<string, { en: string; ja: string }> = {
  // Primary & Secondary Nav
  'AI 助手': { en: 'AI Assistant', ja: 'AI アシスタント' },
  '我的待辦': { en: 'My Tasks', ja: 'マイタスク' },
  '簽核管理': { en: 'Approvals', ja: '承認管理' },
  '公司資訊': { en: 'Company Info', ja: '会社情報' },
  '財會管理': { en: 'Finance', ja: '財務・会計' },
  '系統管理': { en: 'System Admin', ja: 'システム管理' },
  '工具區': { en: 'Tools', ja: 'ツール' },
  '簽核與進度': { en: 'Approvals & Progress', ja: '承認・進捗' },
  '待辦與進度追蹤': { en: 'Tasks & Tracking', ja: 'タスク・進捗追跡' },
  '我的待辦總覽': { en: 'My Tasks Overview', ja: 'マイタスク一覧' },
  '簽核與單據追蹤': { en: 'Approvals & Form Tracking', ja: '承認・申請追跡' },
  '互動填報與個人管理': { en: 'Interactive Tasks & Assets', ja: '回答・資産・予算管理' },
  '年度預算表填報': { en: 'Annual Budget Filing', ja: '年度予算表の記入' },
  '我的專屬問卷': { en: 'My Assigned Surveys', ja: 'マイアンケート' },
  '表單申請入口': { en: 'Form Application Portal', ja: '各種申請フォーム' },
  '申請表單總覽': { en: 'All Application Forms', ja: '申請フォーム一覧' },
  '前往我的待辦與追蹤 →': { en: 'Go to My Tasks & Tracking →', ja: 'マイタスク・進捗へ →' },
  '我的草稿庫': { en: 'My Drafts', ja: '下書き一覧' },
  '草稿庫': { en: 'Drafts', ja: '下書き一覧' },
  '申請進度總覽': { en: 'Applications Overview', ja: '申請進捗一覧' },
  '全公司財會與資產': { en: 'Corporate Finance & Assets', ja: '全社財務・資産管理' },
  '系統管理設定': { en: 'System Administration', ja: 'システム管理設定' },
  '實用工具箱': { en: 'Utility Toolbox', ja: '便利ツール' },
  '工具總覽': { en: 'All Tools', ja: 'ツール一覧' },
  'PDF 編輯器': { en: 'PDF Editor', ja: 'PDF エディター' },
  '3D 模型檢視器': { en: '3D CAD Viewer', ja: '3D モデルビューアー' },
  '3D 模型檢視器（3DXML / CAD）': { en: '3D CAD Viewer (3DXML / CAD)', ja: '3D モデルビューアー（3DXML / CAD）' },
  '本機零上傳檢視 CATIA / SOLIDWORKS .3dxml、GLB、STL、OBJ 與 BOM 零件樹': {
    en: 'Local zero-upload viewer for CATIA/SOLIDWORKS .3dxml, GLB, STL, OBJ & BOM tree',
    ja: 'CATIA/SOLIDWORKS .3dxml・GLB・STL・OBJ と BOM ツリーをブラウザ内で安全に表示',
  },
  '更多工具': { en: 'More Tools', ja: 'その他のツール' },

  // Company Info Links
  '公司公告': { en: 'Announcements', ja: '社内のお知らせ' },
  '公司規章': { en: 'Company Regulations', ja: '社内規程' },
  '內部問卷': { en: 'Internal Surveys', ja: '社内アンケート' },

  // Finance Links
  '簽核追蹤': { en: 'Case Tracking', ja: '案件・承認追跡' },
  '預算管理平台': { en: 'Budget Management Platform', ja: '予算管理プラットフォーム' },
  '主檔管理': { en: 'Master Management', ja: 'マスタ管理' },
  '建立預算': { en: 'Create Budget', ja: '予算作成' },
  '預算管理': { en: 'Budget Management', ja: '予算管理' },
  '預算分析': { en: 'Budget Analysis', ja: '予算分析' },
  '預算編號管理': { en: 'Budget Codes', ja: '予算コード管理' },
  '全公司財產清冊': { en: 'Corporate Asset Register', ja: '全社資産台帳' },
  '財產盤點': { en: 'Asset Inventory', ja: '資産棚卸' },
  '發送財產清點單': { en: 'Dispatch Asset Inventory', ja: '資産棚卸表の配信' },
  '我的資產管理': { en: 'My Asset Management', ja: 'マイ資産管理' },

  // Admin Links
  '公司資料': { en: 'Company Profile', ja: '会社基本情報' },
  '主檔資料': { en: 'Master Data', ja: 'マスタデータ' },
  '帳號與權限': { en: 'Accounts & Permissions', ja: 'アカウント・権限' },
  '帳號權限': { en: 'Accounts & Permissions', ja: 'アカウント・権限' },
  '組織與簽核': { en: 'Org & Approval Flow', ja: '組織・承認フロー' },
  '組織簽核': { en: 'Org & Approval Flow', ja: '組織・承認フロー' },
  '表單設計器': { en: 'Form Designer', ja: 'フォームデザイナー' },
  '表單設計': { en: 'Form Designer', ja: 'フォームデザイナー' },
  '系統日誌': { en: 'System Logs', ja: 'システムログ' },
  '系統操作教學': { en: 'User Guide', ja: '操作マニュアル' },
  '操作教學': { en: 'User Guide', ja: '操作マニュアル' },
  '公告管理': { en: 'Manage Announcements', ja: 'お知らせ管理' },
  '規章管理': { en: 'Manage Regulations', ja: '規程管理' },
  '問卷管理': { en: 'Manage Surveys', ja: 'アンケート管理' },

  // Categories
  '採購流程': { en: 'Procurement', ja: '購買プロセス' },
  '費用報支': { en: 'Expense Claims', ja: '経費精算' },
  '費用與差旅報支': { en: 'Expenses & Travel', ja: '経費・出張精算' },
  '用印申請': { en: 'Corporate Seal', ja: '押印申請' },
  '資產管理': { en: 'Asset Management', ja: '資産管理' },
  '差勤與其他表單': { en: 'Attendance & Others', ja: '勤怠・その他申請' },
  '出差與請假': { en: 'Business Trip & Leave', ja: '出張・休暇申請' },

  // Form Titles
  '請購單': { en: 'Purchase Request', ja: '購買依頼書' },
  '採購單': { en: 'Purchase Order', ja: '発注書 (PO)' },
  '驗收單': { en: 'Acceptance Report', ja: '検収書' },
  '費用申請單': { en: 'Expense Payment Request', ja: '支払申請書' },
  '費用申請單(採購付款)': { en: 'Procurement Payment Request', ja: '購買支払申請書' },
  '出差報告暨旅費報支單': { en: 'Business Trip & Travel Expense', ja: '出張報告・旅費精算書' },
  '公出差旅申請單': { en: 'Business Trip Application', ja: '出張申請書' },
  '費用申請單(部門版)': { en: 'Expense Claim (Department)', ja: '経費精算書（部門予算）' },
  '費用申請單(產品專案版)': { en: 'Expense Claim (Product Project)', ja: '経費精算書（製品プロジェクト）' },
  '費用申請單(營收專案版)': { en: 'Expense Claim (Revenue Project)', ja: '経費精算書（案件プロジェクト）' },
  '費用申請單(部門版_單筆一萬元以下)': {
    en: 'Petty Expense Claim (≤ NT$10,000)',
    ja: '少額経費精算書（1万NT$以下）',
  },
  '用印申請單(合約類)': { en: 'Seal Request (Contracts)', ja: '押印申請書（契約書）' },
  '用印申請單(非合約類)': { en: 'Seal Request (General Docs)', ja: '押印申請書（一般文書）' },
  '用印申請單(開立發票/Invoice)': { en: 'Seal Request (Invoices)', ja: '押印申請書（請求書・インボイス）' },
  '用印申請單(開立發票)': { en: 'Seal Request (Invoices)', ja: '押印申請書（請求書・インボイス）' },
  '資產異動申請單': { en: 'Asset Transfer Request', ja: '資産異動申請書' },
  '預算申請單': { en: 'Budget Request Form', ja: '予算申請書' },
  '預算變更／追加申請單': { en: 'Budget Change / Supplement Form', ja: '予算変更・追加申請書' },
  '採購付款單': { en: 'Procurement Payment Request', ja: '購買支払申請書' },
  '申請單': { en: 'Application Form', ja: '申請書' },

  // Status Labels
  '全部': { en: 'All', ja: 'すべて' },
  '待我簽核': { en: 'To Approve', ja: '承認待ち（自分）' },
  '待您簽核': { en: 'Waiting for You', ja: '承認待ち' },
  '簽核中': { en: 'In Progress', ja: '承認中' },
  '已核准': { en: 'Approved', ja: '承認済' },
  '已簽核': { en: 'Approved', ja: '承認済' },
  '已退回': { en: 'Returned', ja: '差戻し' },
  '已退回（待修改）': { en: 'Returned (Action Needed)', ja: '差戻し（修正待ち）' },
  '已撤回': { en: 'Withdrawn', ja: '取下げ済' },
  '待簽核': { en: 'Pending Approvals', ja: '承認待ち' },
  '草稿': { en: 'Draft', ja: '下書き' },
  '由系統代簽': { en: 'Auto-Approved', ja: 'システム自動承認' },
  '略過': { en: 'Skipped', ja: 'スキップ' },

  // Approval Step Roles
  '申請單位主管': { en: 'Dept. Manager', ja: '申請部門長' },
  '權責部門主管': { en: 'Responsible Dept. Manager', ja: '所管部門長' },
  '直屬主管': { en: 'Direct Manager', ja: '直属の上司' },
  '部門主管': { en: 'Dept. Manager', ja: '部門長' },
  '專案負責人': { en: 'Project Manager', ja: 'プロジェクト責任者' },
  '預算負責人': { en: 'Budget Owner', ja: '予算責任者' },
  '總經理': { en: 'General Manager', ja: '総経理 (GM)' },
  '董事長': { en: 'Chairman', ja: '会長 (Chairman)' },
  '申請人確認': { en: 'Applicant Confirmation', ja: '申請者確認' },
  '原保管人': { en: 'Current Custodian', ja: '現管理者' },
  '新保管人': { en: 'New Custodian', ja: '新管理者' },
  '其他保管人': { en: 'Co-Custodian', ja: '共同管理者' },
  '原保管單位主管': { en: 'Current Dept. Manager', ja: '現管理部門長' },
  '新保管單位主管': { en: 'New Dept. Manager', ja: '新管理部門長' },
  '其他保管單位主管': { en: 'Other Dept. Manager', ja: '他管理部門長' },
  '財會審核': { en: 'Finance Review', ja: '財務審査' },
  '財會主管': { en: 'Finance Manager', ja: '財務部門長' },
  '人資審核': { en: 'HR Review', ja: '人事審査' },
  '法務審核': { en: 'Legal Review', ja: '法務審査' },
  '用印保管人': { en: 'Seal Custodian', ja: '印章管理者' },

  // AI Assistant Tool & Progress Step Labels
  '整理問題與下一步': { en: 'Analyzing request & next steps', ja: '質問の整理と次のステップを計画中' },
  '依工具結果繼續推理': { en: 'Reasoning from tool results', ja: 'ツール結果に基づき推論を継続中' },
  '撰寫回覆': { en: 'Drafting response', ja: '回答を作成中' },
  '彙整最終回覆': { en: 'Synthesizing final response', ja: '最終回答をまとめ中' },
  '個人資料': { en: 'My Profile', ja: 'プロフィール照会' },
  '近期專案': { en: 'Recent Projects', ja: '最近のプロジェクト' },
  '專案搜尋': { en: 'Project Search', ja: 'プロジェクト検索' },
  '預算科目': { en: 'Budget Codes', ja: '予算コード照会' },
  '可填表單': { en: 'Available Forms', ja: '申請可能フォーム' },
  '表單目錄': { en: 'Form Catalog', ja: 'フォーム一覧' },
  '我的請購': { en: 'My Purchase Requests', ja: '自分の購買依頼' },
  '我的採購': { en: 'My Purchase Orders', ja: '自分の発注書' },
  '我的費用申請': { en: 'My Expense Claims', ja: '自分の経費精算' },
  '通知': { en: 'Notifications', ja: '通知照会' },
  '請購明細': { en: 'Purchase Request Detail', ja: '購買依頼詳細' },
  '案件概況': { en: 'Case Overview', ja: '案件概要' },
  '簽核進度': { en: 'Approval Progress', ja: '承認進捗' },
  '表單欄位': { en: 'Form Fields', ja: 'フォーム項目仕様' },
  '建立草稿': { en: 'Create Draft', ja: '下書き作成' },
  '讀取草稿': { en: 'Read Draft', ja: '下書き読込' },
  '更新草稿': { en: 'Update Draft', ja: '下書き更新' },
  '選項': { en: 'Options', ja: '選択肢提示' },
  '專案選取': { en: 'Project Picker', ja: 'プロジェクト選択' },
  '修改確認': { en: 'Confirm Changes', ja: '変更確認' },
  '催簽確認': { en: 'Confirm Reminder', ja: '催促確認' },
  '查詢我的單據': { en: 'My Submissions', ja: '提出済申請の検索' },
  '開補件草稿': { en: 'Open Resubmission Draft', ja: '再提出下書き作成' },
  '選擇核准單據': { en: 'Approved Document Picker', ja: '承認済書類の選択' },
  '附加核准 PDF': { en: 'Attach Approved PDF', ja: '承認済PDFを添付' },
  '附加聊天附件到草稿': { en: 'Attach Files to Draft', ja: '添付ファイルを下書きに追加' },
  '列出草稿附件': { en: 'List Draft Attachments', ja: '下書き添付一覧' },
  '移除草稿附件': { en: 'Remove Draft Attachments', ja: '下書き添付削除' },
  '複製草稿': { en: 'Duplicate Draft', ja: '下書き複製' },
  '草稿改名': { en: 'Rename Draft', ja: '下書き名変更' },
  '搜尋同行候選': { en: 'Search Trip Companions', ja: '同行候補検索' },
  '查詢資產': { en: 'Search Assets', ja: '資産検索' },
  '查詢財產清點單': { en: 'Asset Inventory Forms', ja: '資産棚卸表の照会' },
  '派發財產清點單': { en: 'Dispatch Asset Inventory', ja: '資産棚卸表の配信' },
  '確認財產點交明細': { en: 'Confirm Asset Handover', ja: '資産引継明細の確認' },
  '查詢我的待辦總覽': { en: 'My Tasks Overview', ja: 'マイタスク概要照会' },
  '查詢年度預算任務與歷年紀錄': { en: 'Budget Tasks & History', ja: '年度予算タスク・履歴照会' },
  '派發年度預算編列單': { en: 'Dispatch Budget Notice', ja: '年度予算編成の配信' },
  '年度預算財務與治理指標分析': { en: 'Budget Analytics Summary', ja: '年度予算財務・ガバナンス分析' },
  '查詢公司規章': { en: 'Search Regulations', ja: '社内規程の検索' },
  '查詢公司公告': { en: 'List Announcements', ja: '社内お知らせ照会' },
  '查詢公司問卷': { en: 'List Surveys', ja: '社内アンケート照会' },
  '代為簽核': { en: 'Approve Submission', ja: '代理承認' },
  '代為退回': { en: 'Return Submission', ja: '代理差戻し' },
  '批次簽核': { en: 'Batch Approve All', ja: '一括承認' },

  // Card Line Labels
  '申請人': { en: 'Applicant', ja: '申請者' },
  '已等待': { en: 'Waiting', ja: '待機時間' },
  '摘要': { en: 'Summary', ja: '概要' },
  '金額': { en: 'Amount', ja: '金額' },
  '狀態': { en: 'Status', ja: 'ステータス' },
  '目前關卡': { en: 'Current Step', ja: '現在のステップ' },
  '退回原因': { en: 'Return Reason', ja: '差戻し理由' },
  '核准時間': { en: 'Approved At', ja: '承認日時' },

  // System Roles
  '一般員工': { en: 'Employee', ja: '一般社員' },
  '財會': { en: 'Finance', ja: '財務・会計' },
  '系統管理員': { en: 'System Admin', ja: 'システム管理者' },

  // Regulation Categories
  '人資與考勤差旅': { en: 'HR, Attendance & Travel', ja: '人事・勤怠・出張' },
  '薪酬福利與績效': { en: 'Compensation, Benefits & Review', ja: '報酬・福利厚生・評価' },
  '採購核銷與資產': { en: 'Procurement, Expenses & Assets', ja: '購買・経費精算・資産' },
  '法務用印與資安治理': { en: 'Legal, Seal & InfoSec Governance', ja: '法務・押印・情報セキュリティ' },
  '通用管理規章': { en: 'General Administration', ja: '一般管理規程' },

  // Asset Status
  '使用中': { en: 'In Use', ja: '使用中' },
  '閒置': { en: 'Idle', ja: '遊休' },
  '外借中': { en: 'Loaned Out', ja: '貸出中' },
  '維修中': { en: 'In Repair', ja: '修理中' },
  '已報廢': { en: 'Scrapped', ja: '廃棄済' },
  '已出售': { en: 'Sold', ja: '売却済' },
  '已遺失': { en: 'Lost', ja: '紛失' },

  // Chat message actions
  '複製': { en: 'Copy', ja: 'コピー' },
  '已複製': { en: 'Copied', ja: 'コピー済み' },
  '再編輯': { en: 'Edit', ja: '再編集' },
  '重送': { en: 'Resend', ja: '再送信' },
};

const REVERSE_PHRASE_TO_ZH: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const [zhKey, val] of Object.entries(PHRASE_TRANSLATIONS)) {
    if (val.en && !(val.en in map)) map[val.en] = zhKey;
    if (val.ja && !(val.ja in map)) map[val.ja] = zhKey;
  }
  return map;
})();

export function translatePhrase(text: string | null | undefined, locale: Locale): string {
  if (!text) return '';
  const trimmed = text.trim();
  const canonicalZh = REVERSE_PHRASE_TO_ZH[trimmed] ?? trimmed;
  if (locale === 'zh-Hant') return canonicalZh;
  const hit = PHRASE_TRANSLATIONS[canonicalZh];
  if (hit) return locale === 'en' ? hit.en : hit.ja;

  // Handle prefixed "新增 · XXX"
  if (canonicalZh.startsWith('新增 · ')) {
    const rest = canonicalZh.slice('新增 · '.length);
    const subHit = PHRASE_TRANSLATIONS[rest];
    const subText = subHit ? (locale === 'en' ? subHit.en : subHit.ja) : rest;
    return locale === 'en' ? `New · ${subText}` : `新規 · ${subText}`;
  }

  return text;
}

export type TranslationShape = {
  common: {
    appName: string;
    companyName: string;
    search: string;
    reset: string;
    cancel: string;
    confirm: string;
    save: string;
    close: string;
    edit: string;
    delete: string;
    loading: string;
    processing: string;
    send: string;
    submit: string;
    details: string;
    viewDetails: string;
    copy: string;
    copied: string;
    logout: string;
    language: string;
    itemsUnit: string;
    openMenu: string;
    closeMenu: string;
  };
  shell: {
    companyInfoTooltip: string;
    expandSubmenu: string;
    collapseSubmenu: string;
    newPrefix: string;
    account: {
      employeeCode: string;
      department: string;
      directManager: string;
      titleAndRole: string;
      generalManager: string;
      chairman: string;
      unboundGws: string;
      custodyAssetsTitle: string;
      noCustodyAssets: string;
      copyTagTitle: string;
      companyAssetShortcut: string;
      logoutButton: string;
    };
  };
  assistantWidget: {
    title: string;
    hoverTooltip: string;
    mute1h: string;
    collapse: string;
    mutedNotice: string;
    emptyNotice: string;
    remindersCount: (n: number) => string;
    viewAllNotifications: string;
    viewFullReason: string;
    caseNoPrefix: string;
    resubmit: string;
    view: string;
    viewAndApprove: string;
    goFillBudget: string;
    goAssetCheck: string;
    viewReport: string;
    viewDetail: string;
    inputPlaceholder: string;
    sendButton: string;
    continueInFull: string;
  };
  aiChat: {
    sidebarTitle: string;
    newChat: string;
    searchChat: string;
    searchPlaceholder: string;
    loadMore: string;
    rename: string;
    archive: string;
    archiveConfirm: string;
    saveShort: string;
    chatListTitle: string;
    untitledChat: string;
    headerSubtitle: string;
    briefingButton: string;
    briefingTitle: string;
    newFormButton: string;
    draftsButton: string;
    composerPlaceholder: string;
    sendButton: string;
    voiceStartTitle: string;
    voiceStopTitle: string;
    voiceRecordingHint: string;
    voiceTranscribing: string;
    attachFileTitle: string;
    attachFileHint: string;
    scrollToBottom: string;
    quickPromptsTitle: string;
    quickPromptsHeader: string;
    quickPrompts: Array<{ id: string; label: string; prompt: string }>;
  };
  approvalsPage: {
    title: string;
    subtitle: string;
    tabs: {
      all: string;
      toApprove: string;
      pendingApproval: string;
      returned: string;
      approved: string;
    };
    searchPlaceholder: string;
    groupFilterLabel: string;
    allGroups: string;
    toApproveBadge: string;
    toApproveSectionTitle: string;
    seedDemoButton: string;
    emptyToApprove: string;
    showAllApplicationsLink: (n: number) => string;
    myApplicationsBadge: string;
    myApplicationsSectionTitle: string;
    emptyMyApplicationsNone: string;
    emptyMyApplicationsFiltered: string;
    collapseSection: string;
    expandSection: string;
    collapseGroup: string;
    expandGroup: string;
    stepBadge: (done: number, total: number) => string;
    applicantPrefix: string;
    waitingForPrefix: (dur: string) => string;
    quickApprove: string;
    approving: string;
    approvedDone: string;
    returnBtn: string;
    returning: string;
    returnedDone: string;
    confirmReturn: string;
    returnReasonPlaceholder: string;
    pendingApproversPrefix: string;
    returnReasonPrefix: string;
    defaultReturnHint: string;
    editAndResubmit: string;
    printShortcut: string;
    printingShortcut: string;
  };
  announcementsPage: {
    sectionTitle: string;
    title: string;
    subtitle: string;
    allTab: (n: number) => string;
    unreadTab: (n: number) => string;
    pinnedTab: (n: number) => string;
    helperHint: string;
    emptyMessage: string;
    pinnedBadge: string;
    priority: {
      urgent: string;
      important: string;
      normal: string;
    };
    category: {
      general: string;
      hr: string;
      finance: string;
      it: string;
      security: string;
      event: string;
      facility: string;
      policy: string;
    };
    publishedDate: string;
    audience: string;
    audienceCompany: string;
    prevBtn: string;
    nextBtn: string;
    collapseCard: string;
    attachmentsHeader: (n: number) => string;
    attachmentsCountBadge: (n: number) => string;
    readBadge: string;
    acknowledgedBadge: string;
    acknowledgeBtn: string;
    acknowledging: string;
    unreadBadge: string;
    acknowledgedShort: string;
    readShort: string;
    clickToExpand: string;
  };
  regulationsPage: {
    sectionTitle: string;
    title: string;
    subtitle: string;
    manageBtn: string;
    searchPlaceholder: string;
    searchBtn: string;
    clearFilterBtn: string;
    allCategories: string;
    emptyMessage: string;
    totalRegulationsCount: (n: number) => string;
    coreRequiredBadge: string;
    versionPrefix: string;
    effectivePrefix: string;
    relatedFormsLabel: string;
    ownerDeptPrefix: string;
    approverPrefix: string;
    originalPdfLink: string;
    readFullLink: string;
  };
  surveysPage: {
    sectionTitle: string;
    title: string;
    pendingSection: string;
    allSurveysSection: string;
    closesAtPrefix: string;
    hasDraft: string;
    noOtherSurveys: string;
    noSurveys: string;
    statusOpen: string;
    statusClosed: string;
  };
  toolsPage: {
    sectionTitle: string;
    title: string;
    subtitle: string;
    openTool: string;
    statusReady: string;
    statusSoon: string;
    pdfEditorTitle: string;
    pdfEditorDesc: string;
    cadViewerTitle: string;
    cadViewerDesc: string;
    comingSoonTitle: string;
    comingSoonDesc: string;
  };
  draftsPage: {
    sectionTitle: string;
    title: string;
    subtitle: string;
    otherFormsLink: string;
    aiAssistantLink: string;
  };
  assetsPage: {
    sectionTitle: string;
    title: string;
    subtitle: string;
  };
  loginPage: {
    subtitle: string;
    googleLoginBtn: string;
    workspaceNotice: string;
    supportPrefix: string;
    homeLink: string;
  };
};

export const TRANSLATIONS: Record<Locale, TranslationShape> = {
  'zh-Hant': {
    common: {
      appName: 'ACCSYS',
      companyName: 'ACCSYS',
      search: '搜尋',
      reset: '重置',
      cancel: '取消',
      confirm: '確認',
      save: '儲存',
      close: '關閉',
      edit: '編輯',
      delete: '刪除',
      loading: '載入中…',
      processing: '處理中…',
      send: '送出',
      submit: '送出申請',
      details: '詳情 →',
      viewDetails: '查看詳情 →',
      copy: '複製',
      copied: '✓ 已複製',
      logout: '登出系統',
      language: '語言',
      itemsUnit: '件',
      openMenu: '開啟選單',
      closeMenu: '關閉選單',
    },
    shell: {
      companyInfoTooltip: '公司資訊（公司公告 · 公司規章 · 內部問卷）',
      expandSubmenu: '展開第二層選單',
      collapseSubmenu: '收合第二層選單',
      newPrefix: '新增 · ',
      account: {
        employeeCode: '員工工號',
        department: '所屬部門',
        directManager: '直屬主管',
        titleAndRole: '職稱／身分',
        generalManager: '總經理',
        chairman: '董事長',
        unboundGws: '未綁定 Google Workspace',
        custodyAssetsTitle: '名下保管資產',
        noCustodyAssets: '目前名下無保管資產',
        copyTagTitle: '複製財產編號',
        companyAssetShortcut: '我的資產管理 →',
        logoutButton: '登出系統',
      },
    },
    assistantWidget: {
      title: 'ACCSYS 小助手',
      hoverTooltip: 'ACCSYS 小助手',
      mute1h: '靜音 1 小時',
      collapse: '收合',
      mutedNotice: '已靜音提醒',
      emptyNotice: '目前無新提醒',
      remindersCount: (n) => `共 ${n} 則提醒`,
      viewAllNotifications: '查看全部通知 →',
      viewFullReason: '看完整原因',
      caseNoPrefix: '單號',
      resubmit: '補件修改',
      view: '查看詳情 →',
      viewAndApprove: '查看並簽核 →',
      goFillBudget: '前往填報預算表 →',
      goAssetCheck: '前往確認盤點單 →',
      viewReport: '查看分析報告 →',
      viewDetail: '查看單據詳情 →',
      inputPlaceholder: '輸入問題…',
      sendButton: '送出',
      continueInFull: '在完整助手繼續',
    },
    aiChat: {
      sidebarTitle: 'AI 助手 · 對話紀錄',
      newChat: '新對話',
      searchChat: '搜尋對話',
      searchPlaceholder: '對話名稱',
      loadMore: '載入更多',
      rename: '重新命名',
      archive: '刪除',
      archiveConfirm: '確定刪除此對話？（草稿與單據不受影響）',
      saveShort: '存',
      chatListTitle: '對話清單',
      untitledChat: '對話',
      headerSubtitle: '待簽、公告與表單協作',
      briefingButton: '🔔 待簽與公告播報',
      briefingTitle: '播報待簽核、公告與問卷',
      newFormButton: '+ 建立申請單',
      draftsButton: '草稿庫',
      composerPlaceholder: '輸入訊息或拖入檔案…',
      sendButton: '傳送',
      voiceStartTitle: '語音輸入',
      voiceStopTitle: '完成語音輸入',
      voiceRecordingHint: '聆聽中…',
      voiceTranscribing: '辨識中…',
      attachFileTitle: '上傳檔案',
      attachFileHint: '拖放或選擇檔案',
      scrollToBottom: '跳至最下方',
      quickPromptsTitle: '常用語句',
      quickPromptsHeader: '✨ 常用語句',
      quickPrompts: [
        { id: 'capabilities', label: '💡 你可以為我做什麼？', prompt: '你可以為我做什麼？請條理清楚地介紹你的核心功能，並舉出具體的操作範例（例如上傳發票自動填表、輸入 @ 標記同仁辦理資產轉移、語音建單與簽核管理等）。' },
        { id: 'pending', label: '📋 查看待我簽核單據', prompt: '請幫我列出目前待我簽核的所有單據與重點摘要' },
        { id: 'progress', label: '📤 查詢我的申請進度', prompt: '請查詢我目前送出的申請單簽核進度，有沒有被退回的單子？' },
        { id: 'announcements', label: '📢 整理最新公司公告', prompt: '請幫我整理目前發布中的公司公告（含置頂、重要度、分類、未讀狀態與重點摘要）' },
        { id: 'assets', label: '💻 查詢名下保管資產', prompt: '請幫我列出目前我名下保管的所有公司資產清單與財產編號' },
      ],
    },
    approvalsPage: {
      title: '簽核管理',
      subtitle: '待簽核與申請進度總覽',
      tabs: {
        all: '全部',
        toApprove: '待我簽核',
        pendingApproval: '簽核中',
        returned: '已退回',
        approved: '已核准',
      },
      searchPlaceholder: '搜尋廠商、預算來源、單號、申請人、事由…',
      groupFilterLabel: '群組：',
      allGroups: '全部群組',
      toApproveBadge: '待我簽核',
      toApproveSectionTitle: '待審核單據',
      seedDemoButton: '+ 補充待簽範例',
      emptyToApprove: '目前無待簽核單據。',
      showAllApplicationsLink: (n) => `全部單據（${n} 件）→`,
      myApplicationsBadge: '我的申請',
      myApplicationsSectionTitle: '已送出單據',
      emptyMyApplicationsNone: '尚無申請紀錄。',
      emptyMyApplicationsFiltered: '無符合條件紀錄。',
      collapseSection: '收合 ▲',
      expandSection: '展開 ▼',
      collapseGroup: '收合',
      expandGroup: '展開',
      stepBadge: (done, total) => `關卡 ${done}/${total}`,
      applicantPrefix: '申請人：',
      waitingForPrefix: (dur) => (dur.endsWith('前') ? `送簽於 ${dur}` : `送簽日 ${dur}`),
      quickApprove: '✓ 快速簽核',
      approving: '簽核中…',
      approvedDone: '✓ 已簽核通過',
      returnBtn: '退回',
      returning: '退回中…',
      returnedDone: '↩ 已退回申請人',
      confirmReturn: '確認退回',
      returnReasonPlaceholder: '退回原因（選填）…',
      pendingApproversPrefix: '待簽核人：',
      returnReasonPrefix: '退回原因',
      defaultReturnHint: '請修正後重送',
      editAndResubmit: '修改重送',
      printShortcut: '列印',
      printingShortcut: '準備中…',
    },
    announcementsPage: {
      sectionTitle: '公司資訊',
      title: '公司公告',
      subtitle: '最新公告與重要通知',
      allTab: (n) => `全部公告 (${n})`,
      unreadTab: (n) => `未讀 (${n})`,
      pinnedTab: (n) => `📌 置頂 (${n})`,
      helperHint: '',
      emptyMessage: '無符合條件公告。',
      pinnedBadge: '📌 置頂',
      priority: {
        urgent: '緊急公告',
        important: '重要公告',
        normal: '一般公告',
      },
      category: {
        general: '一般行政',
        hr: '人資福委',
        finance: '財會稅務',
        it: '資訊安全',
        security: '資訊安全',
        event: '活動福委',
        facility: '總務廠務',
        policy: '制度規章',
      },
      publishedDate: '發布日期：',
      audience: '對象：',
      audienceCompany: '全公司',
      prevBtn: '← 上一則',
      nextBtn: '下一則 →',
      collapseCard: '收合卡片 ✕',
      attachmentsHeader: (n) => `相關附件（${n}）`,
      attachmentsCountBadge: (n) => `📎 ${n} 附件`,
      readBadge: '✓ 已閱讀',
      acknowledgedBadge: '✓ 已確認知悉',
      acknowledgeBtn: '✓ 我已知悉此公告',
      acknowledging: '確認中…',
      unreadBadge: '● 未讀',
      acknowledgedShort: '✓ 已知悉',
      readShort: '已讀',
      clickToExpand: '點擊展開 ⤢',
    },
    regulationsPage: {
      sectionTitle: '公司資訊',
      title: '公司規章與管理辦法',
      subtitle: '各職能內控辦法與管理規範',
      manageBtn: '管理公司規章 →',
      searchPlaceholder: '搜尋規章名稱或關鍵字…',
      searchBtn: '搜尋規章',
      clearFilterBtn: '清除篩選',
      allCategories: '全部分類總覽',
      emptyMessage: '無符合條件規章。',
      totalRegulationsCount: (n) => `共 ${n} 份規章`,
      coreRequiredBadge: '核心必讀',
      versionPrefix: '版次 v',
      effectivePrefix: '核定',
      relatedFormsLabel: '適用表單：',
      ownerDeptPrefix: '權責單位：',
      approverPrefix: '核決：',
      originalPdfLink: '原始 PDF ↗',
      readFullLink: '閱讀完整條文 →',
    },
    surveysPage: {
      sectionTitle: '公司資訊',
      title: '內部問卷',
      pendingSection: '待填寫',
      allSurveysSection: '問卷',
      closesAtPrefix: '截止',
      hasDraft: '已有暫存',
      noOtherSurveys: '沒有其他問卷',
      noSurveys: '目前沒有問卷',
      statusOpen: '進行中',
      statusClosed: '已結束',
    },
    toolsPage: {
      sectionTitle: '工具區',
      title: '實用工具',
      subtitle: '常用輔助工具',
      openTool: '進入工具 →',
      statusReady: '可用',
      statusSoon: '即將推出',
      pdfEditorTitle: 'PDF 編輯器',
      pdfEditorDesc: 'PDF 標註、蓋章與拆分',
      cadViewerTitle: '3D 模型檢視器（3DXML / CAD）',
      cadViewerDesc: '本機檢視 3DXML／STEP／GLB／STL、量測與轉檔',
      comingSoonTitle: '更多工具',
      comingSoonDesc: '更多工具建置中',
    },
    draftsPage: {
      sectionTitle: '我的申請',
      title: '草稿庫',
      subtitle: '與 AI 助手同步之表單草稿',
      otherFormsLink: '其他申請單',
      aiAssistantLink: 'AI 助手',
    },
    assetsPage: {
      sectionTitle: '財會管理 · 全公司資產',
      title: '全公司財產清冊',
      subtitle: '全公司財產與設備清冊',
    },
    loginPage: {
      subtitle: '請以公司 Google 帳號登入',
      googleLoginBtn: '使用 Google 帳號登入',
      workspaceNotice: '僅限 @turing-drive.com 帳號登入。',
      supportPrefix: '如需協助請洽系統管理員，或回',
      homeLink: '首頁',
    },
  },

  en: {
    common: {
      appName: 'ACCSYS',
      companyName: 'ACCSYS',
      search: 'Search',
      reset: 'Reset',
      cancel: 'Cancel',
      confirm: 'Confirm',
      save: 'Save',
      close: 'Close',
      edit: 'Edit',
      delete: 'Delete',
      loading: 'Loading…',
      processing: 'Processing…',
      send: 'Send',
      submit: 'Submit',
      details: 'Details →',
      viewDetails: 'View Details →',
      copy: 'Copy',
      copied: '✓ Copied',
      logout: 'Sign Out',
      language: 'Language',
      itemsUnit: 'items',
      openMenu: 'Open Menu',
      closeMenu: 'Close Menu',
    },
    shell: {
      companyInfoTooltip: 'Company Info (Announcements · Regulations · Surveys)',
      expandSubmenu: 'Expand Submenu',
      collapseSubmenu: 'Collapse Submenu',
      newPrefix: 'New · ',
      account: {
        employeeCode: 'Employee ID',
        department: 'Department',
        directManager: 'Direct Manager',
        titleAndRole: 'Title / Role',
        generalManager: 'General Manager',
        chairman: 'Chairman',
        unboundGws: 'Not linked to Google Workspace',
        custodyAssetsTitle: 'Assigned Custody Assets',
        noCustodyAssets: 'No custody assets assigned to you',
        copyTagTitle: 'Copy Asset Tag',
        companyAssetShortcut: 'My Asset Management →',
        logoutButton: 'Sign Out',
      },
    },
    assistantWidget: {
      title: 'ACCSYS Assistant',
      hoverTooltip: 'ACCSYS Quick Assistant (Hover to view reminders & ask questions)',
      mute1h: 'Mute 1h',
      collapse: 'Collapse',
      mutedNotice: 'Proactive notifications are temporarily muted.',
      emptyNotice: 'No new reminders. Ask a quick question or open the full AI workspace.',
      remindersCount: (n) => `${n} Reminder${n === 1 ? '' : 's'}`,
      viewAllNotifications: 'View All Notifications →',
      viewFullReason: 'View full reason',
      caseNoPrefix: 'Case #',
      resubmit: 'Resubmit',
      view: 'View Details →',
      viewAndApprove: 'Review & Approve →',
      goFillBudget: 'Open Budget Sheet →',
      goAssetCheck: 'Open Asset Check →',
      viewReport: 'View Report →',
      viewDetail: 'View Details →',
      inputPlaceholder: 'Ask a quick question… (Press Enter to send)',
      sendButton: 'Send',
      continueInFull: 'Continue in Full Assistant',
    },
    aiChat: {
      sidebarTitle: 'AI Assistant · Chat History',
      newChat: 'New Chat',
      searchChat: 'Search Chats',
      searchPlaceholder: 'Conversation title…',
      loadMore: 'Load More',
      rename: 'Rename',
      archive: 'Delete',
      archiveConfirm: 'Delete this conversation? It will be removed from your chat list (drafts and submissions will not be deleted).',
      saveShort: 'Save',
      chatListTitle: 'Conversations',
      untitledChat: 'Conversation',
      headerSubtitle: 'Proactive briefings on pending approvals, announcements, regulations & form drafting',
      briefingButton: '🔔 Daily Briefing',
      briefingTitle: 'Get an instant briefing on pending approvals, announcements, and surveys',
      newFormButton: '+ New Form',
      draftsButton: 'Drafts',
      composerPlaceholder: 'Type a message or drop files here… (Press Enter to send)',
      sendButton: 'Send',
      voiceStartTitle: 'Voice Input',
      voiceStopTitle: 'Click to finish voice input',
      voiceRecordingHint: 'Listening… Click "Done" when finished',
      voiceTranscribing: 'Transcribing audio…',
      attachFileTitle: 'Upload attachments or invoice photos',
      attachFileHint: 'Drop any files here, or click + to upload',
      scrollToBottom: 'Scroll to bottom',
      quickPromptsTitle: 'Quick Prompts (Click to send)',
      quickPromptsHeader: '✨ Quick Prompts (Click to send immediately)',
      quickPrompts: [
        { id: 'capabilities', label: '💡 What can you do for me?', prompt: 'What can you do for me? Please clearly outline your core features with concrete usage examples (such as uploading invoices to auto-fill forms, typing @ to mention colleagues for asset transfers, voice input, and approval management).' },
        { id: 'pending', label: '📋 Check Pending Approvals', prompt: 'Please list all requests currently waiting for my approval with a brief summary.' },
        { id: 'progress', label: '📤 Track My Applications', prompt: 'Please check the status of my submitted applications and let me know if any were returned.' },
        { id: 'announcements', label: '📢 Latest Announcements', prompt: 'Please summarize all currently published company announcements (including pinned status, priority, category, unread status, and key takeaways).' },
        { id: 'assets', label: '💻 My Custody Assets', prompt: 'Please list all company assets currently under my custody along with their asset tags.' },
      ],
    },
    approvalsPage: {
      title: 'Approval Management',
      subtitle: 'Pending approvals & application progress',
      tabs: {
        all: 'All',
        toApprove: 'To Approve',
        pendingApproval: 'In Progress',
        returned: 'Returned',
        approved: 'Approved',
      },
      searchPlaceholder: 'Search vendor, budget source, case #, applicant…',
      groupFilterLabel: 'Group:',
      allGroups: 'All Groups',
      toApproveBadge: 'To Approve',
      toApproveSectionTitle: 'Pending Review',
      seedDemoButton: '+ Add Sample Approvals',
      emptyToApprove: 'No pending approvals.',
      showAllApplicationsLink: (n) => `All applications (${n}) →`,
      myApplicationsBadge: 'My Applications',
      myApplicationsSectionTitle: 'Submitted Applications',
      emptyMyApplicationsNone: 'No submitted applications.',
      emptyMyApplicationsFiltered: 'No matching records.',
      collapseSection: 'Collapse ▲',
      expandSection: 'Expand ▼',
      collapseGroup: 'Collapse',
      expandGroup: 'Expand',
      stepBadge: (done, total) => `Step ${done}/${total}`,
      applicantPrefix: 'Applicant: ',
      waitingForPrefix: (dur) => `Submitted ${dur}`,
      quickApprove: '✓ Quick Approve',
      approving: 'Approving…',
      approvedDone: '✓ Approved',
      returnBtn: 'Return',
      returning: 'Returning…',
      returnedDone: '↩ Returned',
      confirmReturn: 'Confirm Return',
      returnReasonPlaceholder: 'Return reason (optional)…',
      pendingApproversPrefix: 'Pending Approver: ',
      returnReasonPrefix: 'Return Reason',
      defaultReturnHint: 'Please revise and resubmit',
      editAndResubmit: 'Edit & Resubmit',
      printShortcut: 'Print',
      printingShortcut: 'Preparing…',
    },
    announcementsPage: {
      sectionTitle: 'Company Info',
      title: 'Company Announcements',
      subtitle: 'Latest announcements & notices',
      allTab: (n) => `All (${n})`,
      unreadTab: (n) => `Unread (${n})`,
      pinnedTab: (n) => `📌 Pinned (${n})`,
      helperHint: '',
      emptyMessage: 'No matching announcements.',
      pinnedBadge: '📌 Pinned',
      priority: {
        urgent: 'Urgent',
        important: 'Important',
        normal: 'General',
      },
      category: {
        general: 'General Admin',
        hr: 'HR & Benefits',
        finance: 'Finance & Tax',
        it: 'IT & Security',
        security: 'Security',
        event: 'Events',
        facility: 'Facilities',
        policy: 'Policies',
      },
      publishedDate: 'Published: ',
      audience: 'Audience: ',
      audienceCompany: 'All Employees',
      prevBtn: '← Prev',
      nextBtn: 'Next →',
      collapseCard: 'Collapse ✕',
      attachmentsHeader: (n) => `Attachments (${n})`,
      attachmentsCountBadge: (n) => `📎 ${n} file${n === 1 ? '' : 's'}`,
      readBadge: '✓ Read',
      acknowledgedBadge: '✓ Acknowledged',
      acknowledgeBtn: '✓ I Acknowledge This Announcement',
      acknowledging: 'Confirming…',
      unreadBadge: '● Unread',
      acknowledgedShort: '✓ Acknowledged',
      readShort: 'Read',
      clickToExpand: 'Expand ⤢',
    },
    regulationsPage: {
      sectionTitle: 'Company Info',
      title: 'Company Regulations & Policies',
      subtitle: 'Corporate policies & internal control guidelines',
      manageBtn: 'Manage Regulations →',
      searchPlaceholder: 'Search title or keywords…',
      searchBtn: 'Search',
      clearFilterBtn: 'Clear Filter',
      allCategories: 'All Categories',
      emptyMessage: 'No matching regulations.',
      totalRegulationsCount: (n) => `${n} Regulation${n === 1 ? '' : 's'}`,
      coreRequiredBadge: 'Core Policy',
      versionPrefix: 'Ver. v',
      effectivePrefix: 'Effective',
      relatedFormsLabel: 'Applicable Forms:',
      ownerDeptPrefix: 'Owner Dept:',
      approverPrefix: 'Approved by:',
      originalPdfLink: 'Original PDF ↗',
      readFullLink: 'Read Full Policy →',
    },
    surveysPage: {
      sectionTitle: 'Company Info',
      title: 'Internal Surveys',
      pendingSection: 'Pending Your Response',
      allSurveysSection: 'All Surveys',
      closesAtPrefix: 'Closes',
      hasDraft: 'Draft saved',
      noOtherSurveys: 'No other surveys',
      noSurveys: 'No surveys available',
      statusOpen: 'Open',
      statusClosed: 'Closed',
    },
    toolsPage: {
      sectionTitle: 'Tools',
      title: 'Utility Tools',
      subtitle: 'Productivity utilities',
      openTool: 'Open Tool →',
      statusReady: 'Ready',
      statusSoon: 'Coming Soon',
      pdfEditorTitle: 'PDF Editor',
      pdfEditorDesc: 'Annotate, stamp, and split PDFs',
      cadViewerTitle: '3D CAD Viewer (3DXML / CAD)',
      cadViewerDesc: 'Local 3DXML/STEP/GLB/STL viewer, measurement & export',
      comingSoonTitle: 'More Tools',
      comingSoonDesc: 'More tools coming soon',
    },
    draftsPage: {
      sectionTitle: 'My Applications',
      title: 'Draft Library',
      subtitle: 'Form drafts synced with AI Assistant',
      otherFormsLink: 'Other Application Forms',
      aiAssistantLink: 'AI Assistant',
    },
    assetsPage: {
      sectionTitle: 'Finance · Corporate Assets',
      title: 'Corporate Asset Register',
      subtitle: 'Company-wide asset & equipment register',
    },
    loginPage: {
      subtitle: 'Sign in with corporate Google account',
      googleLoginBtn: 'Sign in with Google',
      workspaceNotice: 'Restricted to @turing-drive.com accounts.',
      supportPrefix: 'Contact admin for help, or go',
      homeLink: 'Home',
    },
  },

  ja: {
    common: {
      appName: 'ACCSYS',
      companyName: 'ACCSYS',
      search: '検索',
      reset: 'リセット',
      cancel: 'キャンセル',
      confirm: '確認',
      save: '保存',
      close: '閉じる',
      edit: '編集',
      delete: '削除',
      loading: '読み込み中…',
      processing: '処理中…',
      send: '送信',
      submit: '申請する',
      details: '詳細 →',
      viewDetails: '詳細を見る →',
      copy: 'コピー',
      copied: '✓ コピー済',
      logout: 'ログアウト',
      language: '言語',
      itemsUnit: '件',
      openMenu: 'メニューを開く',
      closeMenu: 'メニューを閉じる',
    },
    shell: {
      companyInfoTooltip: '会社情報（社内のお知らせ · 社内規程 · 社内アンケート）',
      expandSubmenu: 'サブメニューを展開',
      collapseSubmenu: 'サブメニューを折りたたむ',
      newPrefix: '新規 · ',
      account: {
        employeeCode: '社員番号',
        department: '所属部門',
        directManager: '直属の上司',
        titleAndRole: '役職／権限',
        generalManager: '総経理',
        chairman: '会長',
        unboundGws: 'Google Workspace 未連携',
        custodyAssetsTitle: '保有・管理資産',
        noCustodyAssets: '現在保有している管理資産はありません',
        copyTagTitle: '資産番号をコピー',
        companyAssetShortcut: 'マイ資産管理へ →',
        logoutButton: 'ログアウト',
      },
    },
    assistantWidget: {
      title: 'ACCSYS アシスタント',
      hoverTooltip: 'ACCSYS アシスタント（マウスオーバーで通知・クイック質問を表示）',
      mute1h: '1時間ミュート',
      collapse: '閉じる',
      mutedNotice: '通知を一時ミュートしています。',
      emptyNotice: '新しい通知はありません。短い質問をするか、フル画面で続行できます。',
      remindersCount: (n) => `通知 ${n} 件`,
      viewAllNotifications: 'すべての通知を見る →',
      viewFullReason: '理由の全文を表示',
      caseNoPrefix: '申請番号',
      resubmit: '再提出・補正',
      view: '詳細を見る →',
      viewAndApprove: '確認・承認へ →',
      goFillBudget: '予算入力へ →',
      goAssetCheck: '資産棚卸へ →',
      viewReport: 'レポートを見る →',
      viewDetail: '詳細を見る →',
      inputPlaceholder: '簡単な質問を入力…（Enter で送信）',
      sendButton: '送信',
      continueInFull: 'AI アシスタント全画面で開く',
    },
    aiChat: {
      sidebarTitle: 'AI アシスタント · 会話履歴',
      newChat: '新しい会話',
      searchChat: '会話を検索',
      searchPlaceholder: '会話のタイトル…',
      loadMore: 'さらに読み込む',
      rename: '名前を変更',
      archive: '削除',
      archiveConfirm: 'この会話を削除しますか？会話リストから削除されます（下書きや申請書は削除されません）。',
      saveShort: '保存',
      chatListTitle: '会話一覧',
      untitledChat: '会話',
      headerSubtitle: '承認待ち・最新のお知らせ・社内規程の照会・申請書作成をサポート',
      briefingButton: '🔔 承認・お知らせ要約',
      briefingTitle: '承認待ち案件、最新のお知らせ、未回答アンケートを今すぐ要約',
      newFormButton: '+ 新規申請',
      draftsButton: '下書き一覧',
      composerPlaceholder: 'メッセージを入力、またはファイルをドロップ…（Enter で送信）',
      sendButton: '送信',
      voiceStartTitle: '音声入力',
      voiceStopTitle: 'クリックして音声入力を完了',
      voiceRecordingHint: '音声を聞き取り中… 話し終えたら「完了」を押してください',
      voiceTranscribing: '音声テキスト変換中…',
      attachFileTitle: '添付ファイルまたは請求書画像をアップロード',
      attachFileHint: 'ファイルをドロップ、または + で選択',
      scrollToBottom: '一番下へ移動',
      quickPromptsTitle: '定型フレーズ（クリックで即送信）',
      quickPromptsHeader: '✨ よく使うフレーズ（クリックで即送信）',
      quickPrompts: [
        { id: 'capabilities', label: '💡 何ができますか？（機能ガイド）', prompt: 'あなたは何ができますか？主な機能と具体的な活用例（請求書アップロードによる自動入力、@メンションでの資産移管、音声入力、承認管理など）をわかりやすく整理して教えてください。' },
        { id: 'pending', label: '📋 承認待ち案件を確認', prompt: '現在私の承認待ちになっているすべての申請書と要約を一覧表示してください' },
        { id: 'progress', label: '📤 自分の申請進捗を確認', prompt: '私が提出した申請書の承認状況と、差戻しされた案件があるか確認してください' },
        { id: 'announcements', label: '📢 最新の社内お知らせを要約', prompt: '現在公開中の社内お知らせ（ピン留め、重要度、カテゴリ、未読状態、要点の要約）をまとめてください' },
        { id: 'assets', label: '💻 保有・管理資産を照会', prompt: '現在私が保有・管理しているすべての会社資産リストと資産番号を表示してください' },
      ],
    },
    approvalsPage: {
      title: '承認管理',
      subtitle: '承認待ち・申請進捗一覧',
      tabs: {
        all: 'すべて',
        toApprove: '承認待ち（自分）',
        pendingApproval: '承認中',
        returned: '差戻し',
        approved: '承認済',
      },
      searchPlaceholder: '申請番号・申請者・件名で検索…',
      groupFilterLabel: 'グループ：',
      allGroups: '全グループ',
      toApproveBadge: '承認待ち',
      toApproveSectionTitle: '承認待ち申請',
      seedDemoButton: '+ サンプル承認案件を追加',
      emptyToApprove: '承認待ちの申請はありません。',
      showAllApplicationsLink: (n) => `すべて表示（${n} 件）→`,
      myApplicationsBadge: '自分の申請',
      myApplicationsSectionTitle: '提出済みの申請',
      emptyMyApplicationsNone: '提出済みの申請はありません。',
      emptyMyApplicationsFiltered: '一致する履歴がありません。',
      collapseSection: '閉じる ▲',
      expandSection: '開く ▼',
      collapseGroup: '閉じる',
      expandGroup: '開く',
      stepBadge: (done, total) => `ステップ ${done}/${total}`,
      applicantPrefix: '申請者：',
      waitingForPrefix: (dur) => `申請：${dur}`,
      quickApprove: '✓ クイック承認',
      approving: '承認中…',
      approvedDone: '✓ 承認完了',
      returnBtn: '差戻し',
      returning: '差戻し中…',
      returnedDone: '↩ 差戻し済',
      confirmReturn: '差戻しを確定',
      returnReasonPlaceholder: '差戻し理由（任意）…',
      pendingApproversPrefix: '承認担当者：',
      returnReasonPrefix: '差戻し理由',
      defaultReturnHint: '修正して再提出してください',
      editAndResubmit: '修正して再提出',
      printShortcut: '印刷',
      printingShortcut: '準備中…',
    },
    announcementsPage: {
      sectionTitle: '会社情報',
      title: '社内のお知らせ',
      subtitle: '最新の社内通知・お知らせ',
      allTab: (n) => `すべて (${n})`,
      unreadTab: (n) => `未読 (${n})`,
      pinnedTab: (n) => `📌 固定 (${n})`,
      helperHint: '',
      emptyMessage: '一致するお知らせはありません。',
      pinnedBadge: '📌 固定',
      priority: {
        urgent: '緊急',
        important: '重要',
        normal: '一般',
      },
      category: {
        general: '一般総務',
        hr: '人事・福利厚生',
        finance: '財務・税務',
        it: '情報セキュリティ',
        security: '情報セキュリティ',
        event: '社内イベント',
        facility: '総務・ファシリティ',
        policy: '社内規程',
      },
      publishedDate: '公開日：',
      audience: '対象：',
      audienceCompany: '全社',
      prevBtn: '← 前へ',
      nextBtn: '次へ →',
      collapseCard: '閉じる ✕',
      attachmentsHeader: (n) => `添付ファイル（${n}）`,
      attachmentsCountBadge: (n) => `📎 添付 ${n}`,
      readBadge: '✓ 既読',
      acknowledgedBadge: '✓ 確認済',
      acknowledgeBtn: '✓ このお知らせを確認しました',
      acknowledging: '確認中…',
      unreadBadge: '● 未読',
      acknowledgedShort: '✓ 確認済',
      readShort: '既読',
      clickToExpand: '展開する ⤢',
    },
    regulationsPage: {
      sectionTitle: '会社情報',
      title: '社内規程・管理規則',
      subtitle: '社内規程・管理ガイドライン',
      manageBtn: '社内規程を管理 →',
      searchPlaceholder: '規程名・キーワードで検索…',
      searchBtn: '検索',
      clearFilterBtn: '条件クリア',
      allCategories: 'すべてのカテゴリ',
      emptyMessage: '一致する規程が見つかりません。',
      totalRegulationsCount: (n) => `全 ${n} 件`,
      coreRequiredBadge: '必読規程',
      versionPrefix: '版数 v',
      effectivePrefix: '発効',
      relatedFormsLabel: '対象フォーム：',
      ownerDeptPrefix: '所管部門：',
      approverPrefix: '決裁者：',
      originalPdfLink: '原本 PDF ↗',
      readFullLink: '条文全文を読む →',
    },
    surveysPage: {
      sectionTitle: '会社情報',
      title: '社内アンケート',
      pendingSection: '未回答のアンケート',
      allSurveysSection: 'アンケート一覧',
      closesAtPrefix: '締切',
      hasDraft: '一時保存あり',
      noOtherSurveys: 'その他のアンケートはありません',
      noSurveys: '現在アンケートはありません',
      statusOpen: '受付中',
      statusClosed: '終了',
    },
    toolsPage: {
      sectionTitle: 'ツール',
      title: '便利ツール',
      subtitle: '業務補助ツール',
      openTool: 'ツールを開く →',
      statusReady: '利用可能',
      statusSoon: '準備中',
      pdfEditorTitle: 'PDF エディター',
      pdfEditorDesc: 'PDF 注釈・押印・分割',
      cadViewerTitle: '3D モデルビューアー（3DXML / CAD）',
      cadViewerDesc: '3DXML／STEP／GLB／STL 表示・計測・変換',
      comingSoonTitle: 'その他のツール',
      comingSoonDesc: '順次追加予定',
    },
    draftsPage: {
      sectionTitle: '自分の申請',
      title: '下書き一覧',
      subtitle: 'AI アシスタント連携の下書き',
      otherFormsLink: 'その他の申請書',
      aiAssistantLink: 'AI アシスタント',
    },
    assetsPage: {
      sectionTitle: '財務・会計 · 全社資産',
      title: '全社資産台帳',
      subtitle: '全社資産・設備台帳',
    },
    loginPage: {
      subtitle: '会社の Google アカウントでログイン',
      googleLoginBtn: 'Google アカウントでログイン',
      workspaceNotice: '@turing-drive.com アカウント専用。',
      supportPrefix: '管理者へ連絡、または',
      homeLink: 'ホーム',
    },
  },
};

export function getMessages(locale: Locale): TranslationShape {
  return TRANSLATIONS[locale] ?? TRANSLATIONS[DEFAULT_LOCALE];
}
