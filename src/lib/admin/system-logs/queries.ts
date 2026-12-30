import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { sanitizeAttemptedQaAccount } from '@/lib/auth/qa-test-login';
import { PERMISSIONS, type Permission } from '@/lib/authz/permissions';
import { closedLabel } from '@/lib/authz/role-modules';
import { getDb } from '@/lib/db';
import { getRegulationCategoryMeta } from '@/lib/regulations/seed-data';
import {
  aiConversations,
  aiMessages,
  auditEvents,
  departments,
  employees,
} from '@/lib/db/schema';

const timeFmt = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function formatLogTime(d: Date | string | null | undefined): string {
  if (!d) return '—';
  return timeFmt.format(typeof d === 'string' ? new Date(d) : d);
}

export function roleLabel(role: string | null | undefined): string {
  if (!role) return '—';
  if (role === 'admin') return '系統管理員';
  if (role === 'finance') return '財會';
  if (role === 'staff') return '一般員工';
  if (role === 'seal_custodian') return '用印負責人';
  if (role === 'general_affairs') return '總務';
  if (role === 'general_manager') return '總經理';
  if (role === 'chairman') return '董事長';
  return role;
}

const JOB_ROLE_CODE_LABELS: Readonly<Record<string, string>> = {
  general_manager: '總經理',
  chairman: '董事長',
  general_affairs: '總務',
  seal_custodian: '用印負責人',
  finance: '財會',
  department_manager: '部門主管',
  budget_owner: '預算負責人',
};

const EMPLOYEE_FIELD_LABELS: Readonly<Record<string, string>> = {
  name: '姓名',
  employeeCode: '員工工號',
  departmentId: '所屬部門',
  title: '職稱',
  googleEmail: 'Google 信箱',
  email: '電子信箱',
  phone: '聯絡電話',
  role: '主要角色',
  roles: '權限角色',
  isGeneralManager: '總經理身分',
  isChairman: '董事長身分',
  accessEnabled: '系統存取狀態',
};

export function permissionLabel(code: string): string {
  const def = PERMISSIONS[code as Permission];
  return def ? def.label : code;
}

export const ACTION_LABELS: Readonly<Record<string, string>> = {
  // 權限與帳號異動
  'employee.role_changed': '變更人員權限角色',
  'employee.roles_changed': '變更人員複數權限角色',
  'employee.access_enabled': '啟用帳號存取權限',
  'employee.access_disabled': '停用帳號存取權限',
  'identity.linked': '核准 Google 帳號綁定',
  'identity.auto_linked': '首次登入自動綁定帳號',
  'identity.bootstrap_admin_linked': '系統管理員初始綁定',
  'identity.revoked': '解除 Google 帳號綁定',
  'identity.link_rejected': '拒絕帳號綁定申請',
  'identity.email_changed': 'Google 帳號信箱變更',
  'identity.link_conflict': '帳號綁定信箱衝突',
  'access_role.created': '新增權限角色',
  'access_role.updated': '修改權限角色設定',
  'access_role.activated': '啟用權限角色',
  'access_role.deactivated': '停用權限角色',
  // 系統大型操作紀錄
  'announcement.create': '建立公司公告草稿',
  'announcement.update': '編輯公司公告內容',
  'announcement.publish': '發布公司公告',
  'announcement.withdraw': '撤下公司公告',
  'announcement.delete': '刪除公司公告',
  'announcement.acknowledge': '確認已讀公司公告',
  'announcement.attachment_uploaded': '上傳公告附件',
  'announcement.attachment_removed': '移除公告附件',
  'survey.create': '建立內部問卷',
  'survey.update_basics': '修改問卷標題與說明',
  'survey.save_draft': '儲存問卷題目設定',
  'survey.delete_draft': '刪除問卷草稿',
  'survey.publish': '發布內部問卷',
  'survey.close': '關閉內部問卷',
  'survey.submit': '提交內部問卷作答',
  'survey.question_delete': '刪除問卷題目',
  'survey.media_upload': '上傳問卷題目圖片',
  'survey.media_delete': '移除問卷題目圖片',
  'survey.question_media_uploaded': '上傳問卷題目媒體',
  'survey.question_media_removed': '移除問卷題目媒體',
  'form_definition.created': '建立新表單定義',
  'form_definition.published': '發布表單版本',
  'form_definition.settings_updated': '更新表單基本設定',
  'form_definition.draft_saved': '儲存表單設計草稿',
  'form_definition.draft_discarded': '捨棄表單設計草稿',
  'form_definition.paused': '暫停表單開放申請',
  'form_definition.resumed': '恢復表單開放申請',
  'form_definition.archived': '封存表單定義',
  'form_definition.unarchived': '取消封存表單定義',
  'form_definition.deleted': '刪除表單定義',
  'form_category.created': '新增表單分類',
  'form_category.updated': '更新表單分類',
  'form_category.deleted': '刪除表單分類',
  'form_draft.created': '建立一般表單草稿',
  'form_draft.updated': '更新一般表單草稿',
  'form_draft.duplicated': '複製一般表單草稿',
  'form_draft.deleted': '刪除一般表單草稿',
  'company_regulation.create': '新增公司規章',
  'company_regulation.update': '更新公司規章內容',
  'company_regulation.archive': '封存公司規章',
  'company_regulation.delete': '刪除公司規章',
  'company_regulation.attachment_upload': '上傳規章附件',
  'company_regulation.attachment_delete': '刪除規章附件',
  'org.level.created': '新增組織層級',
  'org.level.updated': '修改組織層級',
  'org.level.deleted': '刪除組織層級',
  'org.department.created': '新增部門',
  'org.department.updated': '修改部門設定',
  'org.department.moved': '搬移部門階層',
  'org.department.activated': '啟用部門',
  'org.department.deactivated': '停用部門',
  'org.department.deleted': '刪除部門',
  'org.job_role.created': '新增職務類別',
  'org.job_role.updated': '修改職務類別',
  'org.job_role.activated': '啟用職務類別',
  'org.job_role.deactivated': '停用職務類別',
  'org.job_role.holder_added': '指派職務持有人',
  'org.job_role.holder_removed': '移除職務持有人',
  'org.job_role.primary_set': '設定主要職務持有人',
  'org.job_role.deleted': '刪除職務類別',
  'org.group.created': '新增簽核群組',
  'org.group.updated': '修改簽核群組',
  'org.group.activated': '啟用簽核群組',
  'org.group.deactivated': '停用簽核群組',
  'org.group.members_set': '更新簽核群組成員',
  'org.group.deleted': '刪除簽核群組',
  'org.delegation.created': '新增簽核代理設定',
  'org.delegation.ended': '結束簽核代理設定',
  'org.delegation.revoked': '撤銷簽核代理設定',
  'org.delegation.deleted': '刪除簽核代理設定',
  'org.filing_agent.created': '新增代填經辦設定',
  'org.filing_agent.updated': '修改代填經辦設定',
  'org.filing_agent.deleted': '刪除代填經辦設定',
  'employee.created': '新增員工資料',
  'employee.updated': '修改員工基本資料',
  'employee.directory_updated': '同步 Google Directory 人員資料',
  'directory.sync_blocked': '攔截異常比例 Google Directory 同步',
  'directory.sync_applied': '套用 Google Directory 同步變更',
  'directory.sync_requested': '要求立即同步人員目錄',
  'company_profile.updated': '更新公司基本資料',
  'company_profile.created': '建立公司基本資料',
  'project.created_from_budget_approval': '專案預算核准自動建立專案',
  'company_profile.seal_uploaded': '更新公司印鑑圖檔',
  'company_seal.created': '新增公司印鑑',
  'company_seal.updated': '更新公司印鑑',
  'company_seal.deleted': '刪除公司印鑑',
  'company_seal.disabled': '停用公司印鑑',
  'employee_signature.created': '上傳個人電子簽名檔',
  'employee_signature.set_default': '設定預設個人電子簽名檔',
  'employee_signature.deleted': '刪除個人電子簽名檔',
  'employee_signature.scan_rejected': '攔截異常個人簽名圖檔',
  'company_seal.scan_rejected': '攔截異常公司印鑑圖檔',
  'attachment_seal_placement.saved': '儲存附件用印位置設定',
  'seal_task.draft_placements_saved': '儲存用印工作台位置草稿',
  'budget_code.created': '新增預算編號',
  'budget_code.updated': '更新預算編號',
  'budget_code.enabled': '啟用預算編號',
  'budget_code.disabled': '停用預算編號',
  'budget_code.deleted': '刪除預算編號',
  'budget_code.dispatch_sent': '派發年度預算規劃表',
  'budget_code.analysis_published': '發布預算分析',
  'budget_code.import_scan_rejected': '攔截異常預算匯入檔案',
  'employee.import_scan_rejected': '攔截異常員工匯入檔案',
  'asset.import_scan_rejected': '攔截異常財產匯入檔案',
  'project.created': '新增專案資料',
  'project.updated': '更新專案資料',
  'project.deleted': '刪除專案資料',
  'supplier.created': '新增供應商資料',
  'supplier.updated': '更新供應商資料',
  'supplier.activated': '啟用供應商資料',
  'supplier.deactivated': '停用供應商資料',
  'supplier.deleted': '刪除供應商資料',
  'asset.created': '新增資產清冊項目',
  'asset.updated': '更新資產清冊項目',
  'asset.disabled': '停用／報廢資產清冊項目',
  'asset.deleted': '刪除資產清冊項目',
  'asset.custodian_confirmed': '保管人確認資產項目',
  'asset.property_import': '批次匯入財產清冊',
  'custom.asset_register_applied': '資產登錄單核准寫入清冊',
  'asset_field.create': '新增資產自訂欄位',
  'asset_field.created': '新增資產自訂欄位',
  'asset_field.update': '更新資產自訂欄位',
  'asset_field.updated': '更新資產自訂欄位',
  'asset_field.hide': '隱藏資產自訂欄位',
  'asset_field.Archived': '封存資產自訂欄位',
  'asset_field.restore': '恢復資產自訂欄位',
  'asset_field.restored': '恢復資產自訂欄位',
  'asset_field.purge': '永久清除資產自訂欄位',
  'asset_field.purged': '永久清除資產自訂欄位',
  'asset_inventory_form.created': '建立財產清點單',
  'asset_inventory_form.dispatched': '派發財產清點單',
  'asset_inventory_form.updated': '更新財產清點單',
  'asset_inventory_form.completed': '完成財產清點單簽認',
  'asset_inventory_form.locked': '結案財產清點單',
  'asset_inventory_form.voided': '作廢財產清點單',
  'asset_inventory_form.reassigned': '改派財產清點單保管人',
  'asset_inventory_line.updated': '更新清點明細',
  'asset_inventory_line.custodian_confirmed': '保管人確認清點明細',
  'asset_inventory_line.inspector_confirmed': '清點人複核清點明細',
  'asset_inventory_line.photo_uploaded': '上傳清點佐證照片',
  'asset_inventory_line.photo_removed': '刪除清點佐證照片',
  'budget_code.synced_from_approval': '簽核完成同步預算代碼',
  'seal_fulfillment.assigned': '派送用印任務',
  'seal_fulfillment.claimed': '承接用印任務',
  'seal_fulfillment.edition_delivered': '寄送用印版次',
  'seal_fulfillment.completed': '完成用印任務',
  'feature_flags.license_applied': '套用系統授權碼',
  'feature_flags.toggled': '切換功能授權開關',
  'feature_flags.updated': '更新功能授權設定',
  'feature_flags.reset_default': '重設功能授權為預設值',
  'email_settings.connection_updated': '更新系統信箱連線設定',
  'email_settings.template_updated': '更新通知信件模板',
  'email_settings.test_sent': '發送測試信',
  'system_logs.exported': '匯出系統稽核日誌',
  'assets.bulk_exported': '大量匯出財產清冊',
  'case_tracking.exported': '匯出簽核追蹤清單',
  'attachment.uploaded': '上傳單據附件',
  'attachment.deleted': '刪除單據附件',
  'attachment.confirm_despite_reminder': '確認發票提醒並保留附件',
  'staged.confirm_invoice_reminder': '確認暫存附件發票提醒',
  // 登入登出
  'auth.login_succeeded': '登入成功 (Google OIDC)',
  'auth.dev_login': '登入成功 (開發測試模式)',
  'auth.qa_test_login': '登入成功 (QA 測試帳號)',
  'auth.qa_test_login_failed': '登入失敗 (QA 測試帳號)',
  'auth.logout': '登出系統',
  'auth.login_denied': '登入遭拒',
  'identity.link_requested': '首次登入送出綁定申請',
  // AI 與簽核
  'ai.approve_submission': 'AI 代為簽核核准',
  'ai.return_submission': 'AI 代為簽核退回',
  'ai.conversation_created': '建立 AI 助手對話',
  'ai.conversation_deleted': '刪除 AI 助手對話',
  'ai_assistant.nudge': '發送簽核催辦提醒',
  'ai_draft.created': 'AI 建立申請單草稿',
  'ai_draft.updated': 'AI 更新申請單草稿',
  'ai_draft.renamed': 'AI 重新命名申請單草稿',
  'ai_draft.abandoned': '放棄 AI 申請單草稿',
  'ai_draft.submitted': 'AI 草稿正式送出簽核',
  'ai_draft.linked': 'AI 連結關聯前案單據',
  'ai_draft.duplicated': 'AI 複製既有單據為草稿',
  'ai_draft.attachment_copy_partial': 'AI 複製單據附件（部分略過）',
  'ai_draft.approved_pdf_attached': 'AI 掛載已核准前案 PDF',
  'ai_draft.files_attached': 'AI 掛載對話上傳檔案',
  'ai_draft.files_removed': 'AI 移除草稿暫存檔案',
  'ai_draft.files_removed_all': 'AI 清空草稿全部暫存檔案',
  'ai_draft.resubmission_started': 'AI 建立退回重送草稿',
  'ai_file.edited': 'AI 編輯對話檔案',
  'ai_file.restored': 'AI 還原對話檔案',
};

export const ENTITY_TYPE_LABELS: Readonly<Record<string, string>> = {
  access_role: '權限角色',
  acceptance: '驗收單',
  ai_application_draft: 'AI 申請單草稿',
  ai_chat_staged_attachment: 'AI 暫存附件',
  ai_conversation: 'AI 助手對話',
  approval_delegation: '簽核代理設定',
  asset: '資產清冊項目',
  assets: '財產保管清冊',
  audit_events: '系統稽核日誌',
  asset_field_definition: '資產自訂欄位',
  asset_import_batch: '財產批次匯入',
  asset_inventory_batch: '財產清點單',
  asset_inventory_line: '財產清點明細',
  asset_transfer: '資產異動申請單',
  attachment: '單據附件',
  attachment_seal_placement: '附件用印位置設定',
  budget_code: '預算編號',
  budget_code_import: '預算編號匯入',
  company_announcement: '公司公告',
  company_profile: '公司基本資料',
  company_regulation: '公司規章',
  company_seal: '公司印鑑',
  company_survey: '內部問卷',
  contract_seal: '合約用印申請單',
  custom: '自訂表單單據',
  department: '組織部門',
  directory: '員工通訊錄',
  email_settings: '信箱與通知設定',
  employee: '員工資料',
  employee_group: '簽核群組',
  employee_import: '員工批次匯入',
  employee_reimbursement: '員工代墊報支單',
  employee_signature: '個人電子簽名',
  expense_claim: '一般報支單',
  expense_request: '支出申請單',
  filing_agent: '代填經辦設定',
  form_category: '表單分類',
  form_definition: '表單定義',
  form_draft: '申請單草稿',
  form_submission: '表單申請單',
  general_seal: '一般用印申請單',
  identity_link_request: '帳號綁定申請',
  invoice_seal: '發票章用印申請單',
  job_role: '職務類別',
  org_department: '組織部門',
  org_group: '簽核群組',
  org_job_role: '組織職務',
  org_level: '組織層級',
  project: '專案主檔',
  purchase_order: '採購單',
  purchase_request: '請購單',
  seal_fulfillment: '總務用印任務',
  seal_task: '用印工作台任務',
  session: '登入連線',
  supplier: '供應商主檔',
  system_feature_flags: '系統功能授權設定',
  travel_expense: '出差旅費報支單',
  vendor_payment: '廠商請款單',
  withholding_settlement: '代扣代繳結算單',
};

export function entityTypeLabel(entityType: string): string {
  return ENTITY_TYPE_LABELS[entityType] ?? entityType;
}

export function actionLabel(action: string): string {
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  const formTypeLabels: Record<string, string> = {
    purchase_request: '請購單',
    purchase_order: '採購單',
    acceptance: '驗收單',
    expense_request: '支出申請單',
    expense_claim: '一般報支單',
    employee_reimbursement: '員工代墊報支單',
    vendor_payment: '廠商請款單',
    withholding_settlement: '代扣代繳結算單',
    travel_expense: '出差旅費報支單',
    contract_seal: '合約用印申請單',
    invoice_seal: '發票章用印申請單',
    general_seal: '一般用印申請單',
    asset_transfer: '資產異動申請單',
    custom: '自訂表單',
  };
  const dotIdx = action.lastIndexOf('.');
  const prefix = dotIdx > 0 ? action.slice(0, dotIdx) : '';
  const formPrefix = formTypeLabels[prefix] ? `${formTypeLabels[prefix]}：` : '';
  if (action.endsWith('.step_approved')) return `${formPrefix}簽核核准`;
  if (action.endsWith('.step_returned')) return `${formPrefix}簽核退回`;
  if (action.endsWith('.submitted')) return `${formPrefix}送出表單申請`;
  if (action.endsWith('.resubmitted')) return `${formPrefix}退回後重新送審`;
  if (action.endsWith('.withdrawn')) return `${formPrefix}撤回表單申請`;
  if (action.endsWith('.created')) return `${formPrefix}建立送出`;
  if (action.endsWith('.updated')) return `${formPrefix}更新內容`;
  if (action.endsWith('.applied')) return `${formPrefix}核准後寫入清冊`;
  if (action.endsWith('.property_tag_set')) return `${formPrefix}填寫財產編號`;
  if (action.endsWith('.finance_filled')) return `${formPrefix}財會補填欄位`;
  return action;
}

// ============================================================================
// 1. 權限異動查詢 (Permission & Role Changes)
// ============================================================================

export type PermissionAuditItem = {
  id: number;
  occurredAt: Date;
  action: string;
  actionTitle: string;
  actorId: string | null;
  actorName: string;
  actorCode: string | null;
  actorDepartment: string | null;
  actorEmail: string | null;
  targetType: 'employee' | 'access_role' | 'identity_request';
  targetName: string;
  targetCode: string | null;
  targetDepartment: string | null;
  summary: string;
  details: Record<string, unknown>;
};

const PERMISSION_ACTIONS = [
  'employee.role_changed',
  'employee.roles_changed',
  'employee.access_enabled',
  'employee.access_disabled',
  'identity.linked',
  'identity.auto_linked',
  'identity.bootstrap_admin_linked',
  'identity.revoked',
  'identity.link_rejected',
  'identity.email_changed',
  'identity.link_conflict',
  'access_role.created',
  'access_role.updated',
  'access_role.activated',
  'access_role.deactivated',
] as const;

type RawPermissionAuditRow = {
  id: number;
  occurred_at: Date;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: Record<string, unknown> | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_code: string | null;
  actor_email: string | null;
  actor_dept: string | null;
  target_emp_name: string | null;
  target_emp_code: string | null;
  target_emp_email: string | null;
  target_emp_dept: string | null;
  target_role_code: string | null;
  target_role_name: string | null;
};

const closedOf = (d: Record<string, unknown> | null): string[] => (Array.isArray(d?.closedFeatures) ? (d.closedFeatures as string[]) : []);

function summarizePermissionChange(
  row: RawPermissionAuditRow,
  roleNameByCode: Map<string, string>
): {
  targetType: PermissionAuditItem['targetType'];
  targetName: string;
  targetCode: string | null;
  targetDepartment: string | null;
  summary: string;
} {
  const d = (row.details ?? {}) as Record<string, unknown>;
  const resolveRole = (code: unknown): string => {
    if (typeof code !== 'string' || !code) return '—';
    const customName = roleNameByCode.get(code);
    if (customName) return `${customName} (${code})`;
    return `${roleLabel(code)} (${code})`;
  };

  if (row.action === 'employee.role_changed' || row.action === 'employee.roles_changed') {
    const fromRaw = d.from ?? d.fromRoles;
    const toRaw = d.to ?? d.toRoles;
    const formatRoles = (raw: unknown): string => {
      if (Array.isArray(raw)) {
        return raw.map((code) => resolveRole(code)).join('、') || '—';
      }
      return resolveRole(raw);
    };
    return {
      targetType: 'employee',
      targetName: row.target_emp_name ?? '未知員工',
      targetCode: row.target_emp_code,
      targetDepartment: row.target_emp_dept,
      summary: `權限角色由「${formatRoles(fromRaw)}」變更為「${formatRoles(toRaw)}」`,
    };
  }

  if (row.action === 'employee.access_enabled') {
    return {
      targetType: 'employee',
      targetName: row.target_emp_name ?? '未知員工',
      targetCode: row.target_emp_code,
      targetDepartment: row.target_emp_dept,
      summary: '啟用系統登入與存取權限',
    };
  }

  if (row.action === 'employee.access_disabled') {
    const reason = typeof d.reason === 'string' && d.reason ? `（原因：${d.reason}）` : '';
    const revoked = typeof d.sessionsRevoked === 'number' ? `，已強制登出 ${d.sessionsRevoked} 個連線` : '';
    return {
      targetType: 'employee',
      targetName: row.target_emp_name ?? '未知員工',
      targetCode: row.target_emp_code,
      targetDepartment: row.target_emp_dept,
      summary: `停用系統存取權限${reason}${revoked}`,
    };
  }

  if (
    row.action === 'identity.linked' ||
    row.action === 'identity.auto_linked' ||
    row.action === 'identity.bootstrap_admin_linked'
  ) {
    const email = typeof d.email === 'string' ? d.email : row.target_emp_email ?? '—';
    return {
      targetType: 'employee',
      targetName: row.target_emp_name ?? '未知員工',
      targetCode: row.target_emp_code,
      targetDepartment: row.target_emp_dept,
      summary: `綁定 Google 帳號：${email}`,
    };
  }

  if (row.action === 'identity.revoked') {
    const revoked = typeof d.sessionsRevoked === 'number' ? `（已撤銷 ${d.sessionsRevoked} 個連線）` : '';
    return {
      targetType: 'employee',
      targetName: row.target_emp_name ?? '未知員工',
      targetCode: row.target_emp_code,
      targetDepartment: row.target_emp_dept,
      summary: `解除 Google 帳號綁定${revoked}`,
    };
  }

  if (row.action === 'identity.email_changed') {
    return {
      targetType: 'employee',
      targetName: row.target_emp_name ?? '未知員工',
      targetCode: row.target_emp_code,
      targetDepartment: row.target_emp_dept,
      summary: `Google 信箱由 ${String(d.from ?? '—')} 變更為 ${String(d.to ?? '—')}`,
    };
  }

  if (row.action === 'identity.link_rejected') {
    return {
      targetType: 'identity_request',
      targetName: '待審核綁定申請',
      targetCode: row.entity_id ? row.entity_id.slice(0, 8) : null,
      targetDepartment: null,
      summary: '管理員拒絕了此 Google 帳號綁定申請',
    };
  }

  if (row.action.startsWith('access_role.')) {
    const roleCode =
      (typeof d.code === 'string' ? d.code : null) ?? row.target_role_code ?? '';
    const afterObj =
      d.after && typeof d.after === 'object' ? (d.after as Record<string, unknown>) : null;
    const beforeObj =
      d.before && typeof d.before === 'object' ? (d.before as Record<string, unknown>) : null;
    const roleName =
      (typeof d.name === 'string' ? d.name : null) ??
      (afterObj && typeof afterObj.name === 'string' ? afterObj.name : null) ??
      row.target_role_name ??
      roleLabel(roleCode);

    if (row.action === 'access_role.created') {
      const perms = Array.isArray(d.permissions)
        ? (d.permissions as string[]).map(permissionLabel)
        : [];
      return {
        targetType: 'access_role',
        targetName: `角色：${roleName}`,
        targetCode: roleCode || null,
        targetDepartment: '權限角色定義',
        summary:
          (perms.length > 0
            ? `建立角色並授予 ${perms.length} 項權限：${perms.join('、')}`
            : '建立角色（無額外權限）') + (closedOf(d).length > 0 ? `；關閉功能：${closedOf(d).map((k) => closedLabel(k)).join('、')}` : ''),
      };
    }

    if (row.action === 'access_role.updated') {
      const beforePerms = Array.isArray(beforeObj?.permissions)
        ? (beforeObj.permissions as string[])
        : [];
      const afterPerms = Array.isArray(afterObj?.permissions)
        ? (afterObj.permissions as string[])
        : [];
      const added = afterPerms.filter((p) => !beforePerms.includes(p)).map(permissionLabel);
      const removed = beforePerms.filter((p) => !afterPerms.includes(p)).map(permissionLabel);
      const shut = closedOf(afterObj).filter((k) => !closedOf(beforeObj).includes(k)).map((k) => closedLabel(k));
      const reopened = closedOf(beforeObj).filter((k) => !closedOf(afterObj).includes(k)).map((k) => closedLabel(k));
      const parts: string[] = [];
      if (reopened.length > 0) parts.push(`＋開放功能：${reopened.join('、')}`);
      if (shut.length > 0) parts.push(`－關閉功能：${shut.join('、')}`);
      if (added.length > 0) parts.push(`＋新增權限：${added.join('、')}`);
      if (removed.length > 0) parts.push(`－移除權限：${removed.join('、')}`);
      if (parts.length === 0) {
        parts.push(`更新角色名稱或說明（目前共 ${afterPerms.length} 項權限）`);
      }
      return {
        targetType: 'access_role',
        targetName: `角色：${roleName}`,
        targetCode: roleCode || null,
        targetDepartment: '權限角色定義',
        summary: parts.join('；'),
      };
    }

    return {
      targetType: 'access_role',
      targetName: `角色：${roleName}`,
      targetCode: roleCode || null,
      targetDepartment: '權限角色定義',
      summary: row.action === 'access_role.activated' ? '啟用此權限角色' : '停用此權限角色',
    };
  }

  return {
    targetType: 'employee',
    targetName: row.target_emp_name ?? row.entity_type,
    targetCode: row.target_emp_code,
    targetDepartment: row.target_emp_dept,
    summary: actionLabel(row.action),
  };
}

/** ISS-020: 共用日期區間條件；起訖顛倒時回傳錯誤訊息字串 */
export function buildOccurredAtRangeCond(dateFrom?: string, dateTo?: string): {
  ok: true;
  cond: ReturnType<typeof sql> | undefined;
} | { ok: false; error: string } {
  const from = dateFrom?.trim() || '';
  const to = dateTo?.trim() || '';
  if (from && to && from > to) {
    return { ok: false, error: '起始日期不可晚於結束日期' };
  }
  if (from && to) {
    return {
      ok: true,
      cond: sql`and ae.occurred_at >= ${from}::date and ae.occurred_at < (${to}::date + interval '1 day')`,
    };
  }
  if (from) return { ok: true, cond: sql`and ae.occurred_at >= ${from}::date` };
  if (to) {
    return { ok: true, cond: sql`and ae.occurred_at < (${to}::date + interval '1 day')` };
  }
  return { ok: true, cond: undefined };
}

export async function listPermissionAuditLogs(
  opts: { query?: string; actionFilter?: string; limit?: number; dateFrom?: string; dateTo?: string } = {}
): Promise<PermissionAuditItem[]> {
  const db = getDb();
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 300);
  const q = opts.query?.trim() ?? '';
  const filter = opts.actionFilter?.trim() ?? '';
  const range = buildOccurredAtRangeCond(opts.dateFrom, opts.dateTo);
  if (!range.ok) return [];
  const dateCond = range.cond ?? sql``;

  const roleRows = await db.execute<{ code: string; name: string }>(
    sql`select code, name from access_roles`
  );
  const roleNameByCode = new Map<string, string>();
  for (const r of roleRows) {
    roleNameByCode.set(r.code, r.name);
  }

  const actionsSql = sql.join(
    PERMISSION_ACTIONS.map((a) => sql`${a}`),
    sql`, `
  );

  const filterCond =
    filter === 'role_change'
      ? sql`and ae.action in ('employee.role_changed', 'employee.roles_changed')`
      : filter === 'access_toggle'
        ? sql`and ae.action in ('employee.access_enabled', 'employee.access_disabled')`
        : filter === 'identity'
          ? sql`and ae.action like 'identity.%'`
          : filter === 'role_def'
            ? sql`and ae.action like 'access_role.%'`
            : sql``;

  const searchCond = q
    ? sql`and (
        actor.name ilike ${`%${q}%`}
        or actor.employee_code ilike ${`%${q}%`}
        or target_emp.name ilike ${`%${q}%`}
        or target_emp.employee_code ilike ${`%${q}%`}
        or target_role.name ilike ${`%${q}%`}
        or target_role.code ilike ${`%${q}%`}
        or ae.action ilike ${`%${q}%`}
        or ae.details::text ilike ${`%${q}%`}
      )`
    : sql``;

  const rows = await db.execute<RawPermissionAuditRow>(sql`
    select
      ae.id,
      ae.occurred_at,
      ae.action,
      ae.entity_type,
      ae.entity_id,
      ae.details,
      actor.id as actor_id,
      actor.name as actor_name,
      actor.employee_code as actor_code,
      actor.google_email as actor_email,
      actor_dept.name as actor_dept,
      target_emp.name as target_emp_name,
      target_emp.employee_code as target_emp_code,
      target_emp.google_email as target_emp_email,
      target_dept.name as target_emp_dept,
      target_role.code as target_role_code,
      target_role.name as target_role_name
    from audit_events ae
    left join employees actor on actor.id = ae.actor_employee_id
    left join departments actor_dept on actor_dept.id = actor.department_id
    left join employees target_emp on (
      ae.entity_type = 'employee'
      and ae.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and target_emp.id = ae.entity_id::uuid
    )
    left join departments target_dept on target_dept.id = target_emp.department_id
    left join access_roles target_role on (
      ae.entity_type = 'access_role'
      and ae.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and target_role.id = ae.entity_id::uuid
    )
    where ae.action in (${actionsSql})
    ${filterCond}
    ${searchCond}
    ${dateCond}
    order by ae.occurred_at desc, ae.id desc
    limit ${limit}
  `);

  return rows.map((r) => {
    const info = summarizePermissionChange(r, roleNameByCode);
    return {
      id: Number(r.id),
      occurredAt: new Date(r.occurred_at),
      action: r.action,
      actionTitle: actionLabel(r.action),
      actorId: r.actor_id,
      actorName: r.actor_name ?? '系統自動處理',
      actorCode: r.actor_code,
      actorDepartment: r.actor_dept,
      actorEmail: r.actor_email,
      targetType: info.targetType,
      targetName: info.targetName,
      targetCode: info.targetCode,
      targetDepartment: info.targetDepartment,
      summary: info.summary,
      details: (r.details ?? {}) as Record<string, unknown>,
    };
  });
}

// ============================================================================
// 2. 系統操作紀錄 (High-Impact System Operations)
// ============================================================================

export type SystemOperationCategory =
  | 'all'
  | 'announcement'
  | 'survey'
  | 'form'
  | 'regulation'
  | 'org'
  | 'master';

export type SystemOperationAuditItem = {
  id: number;
  occurredAt: Date;
  category: Exclude<SystemOperationCategory, 'all'>;
  categoryLabel: string;
  action: string;
  actionTitle: string;
  actorId: string | null;
  actorName: string;
  actorCode: string | null;
  actorDepartment: string | null;
  targetTitle: string;
  summary: string;
  details: Record<string, unknown>;
};

type RawSystemOpRow = {
  id: number;
  occurred_at: Date;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: Record<string, unknown> | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_code: string | null;
  actor_dept: string | null;
  announcement_title: string | null;
  survey_title: string | null;
  form_name: string | null;
  form_key: string | null;
  regulation_title: string | null;
  target_emp_name: string | null;
  target_emp_code: string | null;
  target_dept_name: string | null;
};

export function classifySystemOp(action: string): {
  category: Exclude<SystemOperationCategory, 'all'>;
  categoryLabel: string;
} {
  if (action.startsWith('announcement.')) {
    return { category: 'announcement', categoryLabel: '公司公告' };
  }
  if (action.startsWith('survey.')) {
    return { category: 'survey', categoryLabel: '內部問卷' };
  }
  if (
    action.startsWith('form_definition.') ||
    action.startsWith('form_category.') ||
    action.startsWith('form_draft.') ||
    action.startsWith('ai_draft.')
  ) {
    return { category: 'form', categoryLabel: '表單設計' };
  }
  if (action.startsWith('company_regulation.')) {
    return { category: 'regulation', categoryLabel: '公司規章' };
  }
  if (
    action.startsWith('org.') ||
    action === 'employee.created' ||
    action === 'employee.updated' ||
    action === 'employee.directory_updated' ||
    action === 'employee.import_scan_rejected' ||
    action.startsWith('directory.')
  ) {
    return { category: 'org', categoryLabel: '組織與人事' };
  }
  return { category: 'master', categoryLabel: '系統與主檔設定' };
}

export function summarizeSystemOp(row: RawSystemOpRow): { targetTitle: string; summary: string } {
  const d = (row.details ?? {}) as Record<string, unknown>;

  if (row.action.startsWith('announcement.')) {
    const title =
      (typeof d.title === 'string' && d.title) ||
      row.announcement_title ||
      '公司公告';
    const ver = typeof d.version === 'number' ? `（第 ${d.version} 版）` : '';
    const status =
      d.status === 'published'
        ? '並立即發布'
        : d.status === 'scheduled'
          ? '並設定排程發布'
          : '';
    return {
      targetTitle: `公告：${title}`,
      summary: `${actionLabel(row.action)}${status}${ver}`,
    };
  }

  if (row.action.startsWith('survey.')) {
    const title =
      (typeof d.title === 'string' && d.title) ||
      row.survey_title ||
      '內部問卷';
    const qCount =
      typeof d.questionCount === 'number' ? `（共 ${d.questionCount} 題）` : '';
    return {
      targetTitle: `問卷：${title}`,
      summary: `${actionLabel(row.action)}${qCount}`,
    };
  }

  if (row.action.startsWith('form_draft.') || row.action.startsWith('ai_draft.')) {
    const title =
      (typeof d.title === 'string' && d.title) ||
      (typeof d.formLabel === 'string' && d.formLabel) ||
      row.form_name ||
      '申請單草稿';
    const key =
      (typeof d.formKey === 'string' && d.formKey) ||
      (typeof d.formDefinitionKey === 'string' && d.formDefinitionKey) ||
      row.form_key ||
      '';
    return {
      targetTitle: `草稿：${title}${key ? ` (${key})` : ''}`,
      summary: actionLabel(row.action),
    };
  }

  if (row.action.startsWith('form_definition.') || row.action.startsWith('form_category.')) {
    const name =
      (typeof d.name === 'string' && d.name) ||
      (typeof d.title === 'string' && d.title) ||
      row.form_name ||
      '表單定義';
    const key =
      (typeof d.key === 'string' && d.key) ||
      row.form_key ||
      '';
    const ver =
      typeof d.versionNumber === 'number'
        ? `（v${d.versionNumber}）`
        : typeof d.version === 'number'
          ? `（v${d.version}）`
          : '';
    return {
      targetTitle: `表單：${name}${key ? ` (${key})` : ''}`,
      summary: `${actionLabel(row.action)}${ver}`,
    };
  }

  if (row.action.startsWith('company_regulation.')) {
    const title =
      (typeof d.title === 'string' && d.title) ||
      row.regulation_title ||
      '公司規章';
    const rawCat = typeof d.category === 'string' ? d.category.trim() : '';
    const legacyRegCatMap: Record<string, string> = {
      hr: '人事與差勤',
      finance: '採購、費用與資產',
      legal: '印鑑、法務與智財',
      admin: '行政與總務',
      it: '資訊與資安',
      general: '一般規章',
    };
    const resolvedCat = rawCat
      ? legacyRegCatMap[rawCat] ?? getRegulationCategoryMeta(rawCat).label
      : '';
    const catLabel = resolvedCat ? `［${resolvedCat}］` : '';
    return {
      targetTitle: `規章：${catLabel}${title}`,
      summary: actionLabel(row.action),
    };
  }

  if (row.action.startsWith('org.department.')) {
    const deptName =
      (typeof d.name === 'string' && d.name) ||
      (d.after && typeof (d.after as Record<string, unknown>).name === 'string'
        ? String((d.after as Record<string, unknown>).name)
        : null) ||
      row.target_dept_name ||
      '部門設定';
    return {
      targetTitle: `部門：${deptName}`,
      summary: actionLabel(row.action),
    };
  }

  if (row.action.startsWith('org.')) {
    const rawCode = typeof d.code === 'string' && d.code ? d.code : '';
    const translatedCode = rawCode
      ? JOB_ROLE_CODE_LABELS[rawCode] ?? roleLabel(rawCode)
      : '';
    const itemName =
      (typeof d.name === 'string' && d.name) ||
      translatedCode ||
      entityTypeLabel(row.entity_type);
    return {
      targetTitle: `組織設定：${itemName}`,
      summary: actionLabel(row.action),
    };
  }

  if (
    row.action === 'employee.created' ||
    row.action === 'employee.updated' ||
    row.action === 'employee.directory_updated' ||
    row.action === 'employee.import_scan_rejected'
  ) {
    const empLabel = row.target_emp_name
      ? `${row.target_emp_name}${row.target_emp_code ? ` (${row.target_emp_code})` : ''}`
      : typeof d.employeeCode === 'string'
        ? d.employeeCode
        : typeof d.fileName === 'string' && d.fileName
          ? d.fileName
          : '員工資料';
    const changes = Array.isArray(d.changes)
      ? (d.changes as Array<{ field?: string; from?: unknown; to?: unknown }>)
          .map((c) => {
            const fieldLabel = c.field
              ? EMPLOYEE_FIELD_LABELS[c.field] ?? c.field
              : '欄位';
            return `${fieldLabel}: ${String(c.from ?? '空')} → ${String(c.to ?? '空')}`;
          })
          .join('、')
      : '';
    return {
      targetTitle: `人員：${empLabel}`,
      summary: changes ? `${actionLabel(row.action)}（${changes}）` : actionLabel(row.action),
    };
  }

  const fallbackName =
    (typeof d.name === 'string' && d.name) ||
    (typeof d.title === 'string' && d.title) ||
    (typeof d.code === 'string' && d.code) ||
    (typeof d.fileName === 'string' && d.fileName) ||
    entityTypeLabel(row.entity_type);

  return {
    targetTitle: String(fallbackName),
    summary: actionLabel(row.action),
  };
}

export async function listSystemOperationAuditLogs(
  opts: { query?: string; category?: string; limit?: number; dateFrom?: string; dateTo?: string } = {}
): Promise<SystemOperationAuditItem[]> {
  const db = getDb();
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 300);
  const q = opts.query?.trim() ?? '';
  const cat = (opts.category?.trim() ?? 'all') as SystemOperationCategory;
  const range = buildOccurredAtRangeCond(opts.dateFrom, opts.dateTo);
  if (!range.ok) return [];
  const dateCond = range.cond ?? sql``;

  const categoryCond =
    cat === 'announcement'
      ? sql`and ae.action like 'announcement.%'`
      : cat === 'survey'
        ? sql`and ae.action like 'survey.%'`
        : cat === 'form'
          ? sql`and (ae.action like 'form_definition.%' or ae.action like 'form_category.%' or ae.action like 'form_draft.%' or ae.action like 'ai_draft.%')`
          : cat === 'regulation'
            ? sql`and ae.action like 'company_regulation.%'`
            : cat === 'org'
              ? sql`and (ae.action like 'org.%' or ae.action in ('employee.created', 'employee.updated', 'employee.directory_updated', 'employee.import_scan_rejected') or ae.action like 'directory.%')`
              : cat === 'master'
                ? sql`and (
                    ae.action like 'company_profile.%'
                    or ae.action like 'company_seal.%'
                    or ae.action like 'employee_signature.%'
                    or ae.action like 'attachment_seal_placement.%'
                    or ae.action like 'seal_task.%'
                    or ae.action like 'budget_code.%'
                    or ae.action like 'project.%'
                    or ae.action like 'supplier.%'
                    or ae.action like 'asset_field.%'
                    or ae.action like 'asset.%'
                    or ae.action = 'custom.asset_register_applied'
                    or ae.action like 'asset_inventory_form.%'
                    or ae.action like 'asset_inventory_line.%'
                    or ae.action like 'seal_fulfillment.%'
                    or ae.action like 'feature_flags.%'
                    or ae.action like 'email_settings.%'
                    or ae.action like 'attachment.%'
                    or ae.action like 'staged.%'
                  )`
                : sql`and (
                    ae.action like 'announcement.%'
                    or ae.action like 'survey.%'
                    or ae.action like 'form_definition.%'
                    or ae.action like 'form_category.%'
                    or ae.action like 'form_draft.%'
                    or ae.action like 'ai_draft.%'
                    or ae.action like 'company_regulation.%'
                    or ae.action like 'org.%'
                    or ae.action in ('employee.created', 'employee.updated', 'employee.directory_updated', 'employee.import_scan_rejected')
                    or ae.action like 'directory.%'
                    or ae.action like 'company_profile.%'
                    or ae.action like 'company_seal.%'
                    or ae.action like 'employee_signature.%'
                    or ae.action like 'attachment_seal_placement.%'
                    or ae.action like 'seal_task.%'
                    or ae.action like 'budget_code.%'
                    or ae.action like 'project.%'
                    or ae.action like 'supplier.%'
                    or ae.action like 'asset_field.%'
                    or ae.action like 'asset.%'
                    or ae.action = 'custom.asset_register_applied'
                    or ae.action like 'asset_inventory_form.%'
                    or ae.action like 'asset_inventory_line.%'
                    or ae.action like 'seal_fulfillment.%'
                    or ae.action like 'feature_flags.%'
                    or ae.action like 'email_settings.%'
                    or ae.action like 'attachment.%'
                    or ae.action like 'staged.%'
                  )`;

  const searchCond = q
    ? sql`and (
        actor.name ilike ${`%${q}%`}
        or actor.employee_code ilike ${`%${q}%`}
        or ca.title ilike ${`%${q}%`}
        or cs.title ilike ${`%${q}%`}
        or fd.name ilike ${`%${q}%`}
        or fd.key ilike ${`%${q}%`}
        or cr.title ilike ${`%${q}%`}
        or ae.action ilike ${`%${q}%`}
        or ae.details::text ilike ${`%${q}%`}
      )`
    : sql``;

  const rows = await db.execute<RawSystemOpRow>(sql`
    select
      ae.id,
      ae.occurred_at,
      ae.action,
      ae.entity_type,
      ae.entity_id,
      ae.details,
      actor.id as actor_id,
      actor.name as actor_name,
      actor.employee_code as actor_code,
      actor_dept.name as actor_dept,
      ca.title as announcement_title,
      cs.title as survey_title,
      fd.name as form_name,
      fd.key as form_key,
      cr.title as regulation_title,
      target_emp.name as target_emp_name,
      target_emp.employee_code as target_emp_code,
      target_dept.name as target_dept_name
    from audit_events ae
    left join employees actor on actor.id = ae.actor_employee_id
    left join departments actor_dept on actor_dept.id = actor.department_id
    left join company_announcements ca on (
      ae.entity_type = 'company_announcement'
      and ae.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and ca.id = ae.entity_id::uuid
    )
    left join company_surveys cs on (
      ae.entity_type = 'company_survey'
      and ae.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and cs.id = ae.entity_id::uuid
    )
    left join form_definitions fd on (
      ae.entity_type = 'form_definition'
      and ae.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and fd.id = ae.entity_id::uuid
    )
    left join company_regulations cr on (
      ae.entity_type = 'company_regulation'
      and ae.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and cr.id = ae.entity_id::uuid
    )
    left join employees target_emp on (
      ae.entity_type = 'employee'
      and ae.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and target_emp.id = ae.entity_id::uuid
    )
    left join departments target_dept on (
      ae.entity_type in ('department', 'org_department')
      and ae.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and target_dept.id = ae.entity_id::uuid
    )
    where true
    ${categoryCond}
    ${searchCond}
    ${dateCond}
    order by ae.occurred_at desc, ae.id desc
    limit ${limit}
  `);

  return rows.map((r) => {
    const { category, categoryLabel } = classifySystemOp(r.action);
    const { targetTitle, summary } = summarizeSystemOp(r);
    return {
      id: Number(r.id),
      occurredAt: new Date(r.occurred_at),
      category,
      categoryLabel,
      action: r.action,
      actionTitle: actionLabel(r.action),
      actorId: r.actor_id,
      actorName: r.actor_name ?? '系統排程／自動處理',
      actorCode: r.actor_code,
      actorDepartment: r.actor_dept,
      targetTitle,
      summary,
      details: (r.details ?? {}) as Record<string, unknown>,
    };
  });
}

// ============================================================================
// 3. 登入登出紀錄 (Login / Logout Audit Logs)
// ============================================================================

export type AuthAuditItem = {
  id: number;
  occurredAt: Date;
  action: string;
  actionTitle: string;
  status: 'login' | 'logout' | 'denied';
  employeeId: string | null;
  employeeName: string;
  employeeCode: string | null;
  departmentName: string | null;
  email: string | null;
  role: string | null;
  methodLabel: string;
  note: string;
  sessionId: string | null;
};

export type RawAuthAuditRow = {
  id: number;
  occurred_at: Date;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: Record<string, unknown> | null;
  emp_id: string | null;
  emp_name: string | null;
  emp_code: string | null;
  emp_email: string | null;
  emp_role: string | null;
  dept_name: string | null;
};

export function classifyAuthAuditRow(r: RawAuthAuditRow): AuthAuditItem {
  const d = (r.details ?? {}) as Record<string, unknown>;
  let status: AuthAuditItem['status'] = 'login';
  let methodLabel = 'Google OIDC 單一登入';
  let note = '驗證成功並建立連線工作階段';
  let employeeName = r.emp_name ?? '未綁定外部帳號';

  if (r.action === 'auth.dev_login') {
    status = 'login';
    methodLabel = '開發環境快速登入';
    note = '本機開發模式切換身分登入';
  } else if (r.action === 'auth.qa_test_login') {
    status = 'login';
    methodLabel = 'QA 測試帳號登入';
    const qaRole =
      typeof d.qaRole === 'string' && d.qaRole ? `（角色：${d.qaRole.toUpperCase()}）` : '';
    note = `QA 測試帳號驗證成功並建立連線工作階段${qaRole}`;
  } else if (r.action === 'auth.qa_test_login_failed') {
    status = 'denied';
    methodLabel = 'QA 測試帳號登入';
    const sanitizedAttempted = sanitizeAttemptedQaAccount(d.attemptedAccount);
    const attempted = sanitizedAttempted || null;
    const reasonText =
      d.reason === 'access_disabled'
        ? '帳號已被停用系統存取權限'
        : d.reason === 'not_registered'
          ? '對應測試員工帳號尚未註冊'
          : d.reason === 'rate_limited'
            ? '登入嘗試次數過多（觸發頻率限制）'
            : '帳號或密碼驗證失敗';
    note = attempted
      ? `登入失敗：${reasonText}（嘗試帳號：${attempted}）`
      : `登入失敗：${reasonText}`;
    if (!r.emp_name) {
      employeeName = attempted ? `QA 嘗試帳號：${attempted}` : '未知 QA 測試帳號';
    }
  } else if (r.action === 'auth.logout') {
    status = 'logout';
    methodLabel = '主動登出';
    note = '使用者登出並銷毀工作階段 Cookie';
  } else if (r.action === 'auth.login_denied') {
    status = 'denied';
    methodLabel = 'Google OIDC 單一登入';
    const reason =
      d.reason === 'access_disabled'
        ? '帳號已被停用系統存取權限'
        : d.reason === 'identity_revoked'
          ? 'Google 綁定已被管理員撤銷'
          : String(d.reason ?? '未授權存取');
    note = `拒絕登入：${reason}`;
  } else if (r.action === 'identity.link_requested') {
    status = 'denied';
    methodLabel = 'Google OIDC 首次登入';
    note = '尚未綁定員工工號，已送出綁定申請待管理員核准';
  } else if (d.via === 'email_match') {
    note = '首次登入信箱吻合，自動完成綁定並登入';
  }

  return {
    id: Number(r.id),
    occurredAt: new Date(r.occurred_at),
    action: r.action,
    actionTitle: actionLabel(r.action),
    status,
    employeeId: r.emp_id,
    employeeName,
    employeeCode: r.emp_code,
    departmentName: r.dept_name,
    email: r.emp_email,
    role: r.emp_role,
    methodLabel,
    note,
    sessionId: r.entity_type === 'session' && r.entity_id ? r.entity_id : null,
  };
}

export async function listAuthAuditLogs(
  opts: { query?: string; statusFilter?: string; limit?: number; dateFrom?: string; dateTo?: string } = {}
): Promise<AuthAuditItem[]> {
  const db = getDb();
  const limit = Math.min(Math.max(opts.limit ?? 120, 1), 400);
  const q = opts.query?.trim() ?? '';
  const statusFilter = opts.statusFilter?.trim() ?? 'all';
  const range = buildOccurredAtRangeCond(opts.dateFrom, opts.dateTo);
  if (!range.ok) return [];
  const dateCond = range.cond ?? sql``;

  const statusCond =
    statusFilter === 'login'
      ? sql`and ae.action in ('auth.login_succeeded', 'auth.dev_login', 'auth.qa_test_login')`
      : statusFilter === 'logout'
        ? sql`and ae.action = 'auth.logout'`
        : statusFilter === 'denied'
          ? sql`and ae.action in ('auth.login_denied', 'auth.qa_test_login_failed', 'identity.link_requested')`
          : sql`and ae.action in ('auth.login_succeeded', 'auth.dev_login', 'auth.qa_test_login', 'auth.qa_test_login_failed', 'auth.logout', 'auth.login_denied', 'identity.link_requested')`;

  const searchCond = q
    ? sql`and (
        emp.name ilike ${`%${q}%`}
        or emp.employee_code ilike ${`%${q}%`}
        or emp.google_email ilike ${`%${q}%`}
        or dept.name ilike ${`%${q}%`}
        or ae.action ilike ${`%${q}%`}
        or ae.details::text ilike ${`%${q}%`}
      )`
    : sql``;

  const rows = await db.execute<RawAuthAuditRow>(sql`
    select
      ae.id,
      ae.occurred_at,
      ae.action,
      ae.entity_type,
      ae.entity_id,
      ae.details,
      emp.id as emp_id,
      emp.name as emp_name,
      emp.employee_code as emp_code,
      emp.google_email as emp_email,
      emp.role as emp_role,
      dept.name as dept_name
    from audit_events ae
    left join employees emp on emp.id = coalesce(
      ae.actor_employee_id,
      case
        when ae.entity_type = 'employee'
          and ae.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then ae.entity_id::uuid
        else null
      end
    )
    left join departments dept on dept.id = emp.department_id
    where true
    ${statusCond}
    ${searchCond}
    ${dateCond}
    order by ae.occurred_at desc, ae.id desc
    limit ${limit}
  `);

  return rows.map(classifyAuthAuditRow);
}

// ============================================================================
// 4. 助手對話紀錄 (AI Assistant Chat Logs)
// ============================================================================

export type AiUserSummary = {
  employeeId: string;
  employeeCode: string;
  name: string;
  departmentName: string | null;
  conversationCount: number;
  deletedConversationCount: number;
  messageCount: number;
  lastActivityAt: Date | null;
};

/** People who have AI conversations, newest activity first. */
export async function listAiUsers(opts: { query?: string; limit?: number } = {}): Promise<AiUserSummary[]> {
  const db = getDb();
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const q = opts.query?.trim();

  const rows = await db
    .select({
      employeeId: employees.id,
      employeeCode: employees.employeeCode,
      name: employees.name,
      departmentName: departments.name,
      conversationCount: sql<number>`count(distinct ${aiConversations.id})::int`,
      deletedConversationCount: sql<number>`count(distinct case when ${aiConversations.archivedAt} is not null then ${aiConversations.id} end)::int`,
      messageCount: sql<number>`count(${aiMessages.id})::int`,
      lastActivityAt: sql<Date | null>`max(greatest(${aiConversations.updatedAt}, coalesce(${aiConversations.archivedAt}, ${aiConversations.createdAt}), ${aiMessages.createdAt}))`,
    })
    .from(aiConversations)
    .innerJoin(employees, eq(employees.id, aiConversations.ownerEmployeeId))
    .innerJoin(departments, eq(departments.id, employees.departmentId))
    .leftJoin(aiMessages, eq(aiMessages.conversationId, aiConversations.id))
    .where(
      q
        ? or(
            ilike(employees.name, `%${q}%`),
            ilike(employees.employeeCode, `%${q}%`),
            ilike(departments.name, `%${q}%`)
          )
        : undefined
    )
    .groupBy(employees.id, employees.employeeCode, employees.name, departments.name)
    .orderBy(sql`max(greatest(${aiConversations.updatedAt}, coalesce(${aiConversations.archivedAt}, ${aiConversations.createdAt}), ${aiMessages.createdAt})) desc nulls last`)
    .limit(limit);

  return rows.map((r) => ({
    employeeId: r.employeeId,
    employeeCode: r.employeeCode,
    name: r.name,
    departmentName: r.departmentName,
    conversationCount: r.conversationCount,
    deletedConversationCount: r.deletedConversationCount,
    messageCount: r.messageCount,
    lastActivityAt: r.lastActivityAt,
  }));
}

export type ConversationSummary = {
  id: string;
  title: string;
  createdAt: Date;
  archivedAt: Date | null;
  updatedAt: Date;
  messageCount: number;
};

export async function listConversationsForEmployee(employeeId: string, limit = 40): Promise<ConversationSummary[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: aiConversations.id,
      title: aiConversations.title,
      createdAt: aiConversations.createdAt,
      archivedAt: aiConversations.archivedAt,
      updatedAt: aiConversations.updatedAt,
      messageCount: sql<number>`count(${aiMessages.id})::int`,
    })
    .from(aiConversations)
    .leftJoin(aiMessages, eq(aiMessages.conversationId, aiConversations.id))
    .where(eq(aiConversations.ownerEmployeeId, employeeId))
    .groupBy(aiConversations.id)
    .orderBy(desc(aiConversations.createdAt))
    .limit(limit);
  return rows;
}

export type ConversationMessage = {
  id: string;
  role: string;
  contentText: string;
  toolsUsed: unknown;
  blocks: unknown;
  createdAt: Date;
};

export async function listMessagesForConversation(
  conversationId: string,
  ownerEmployeeId: string
): Promise<{ conversation: ConversationSummary | null; messages: ConversationMessage[] }> {
  const db = getDb();
  const [conv] = await db
    .select({
      id: aiConversations.id,
      title: aiConversations.title,
      createdAt: aiConversations.createdAt,
      archivedAt: aiConversations.archivedAt,
      updatedAt: aiConversations.updatedAt,
      messageCount: sql<number>`0::int`,
    })
    .from(aiConversations)
    .where(and(eq(aiConversations.id, conversationId), eq(aiConversations.ownerEmployeeId, ownerEmployeeId)))
    .limit(1);
  if (!conv) return { conversation: null, messages: [] };

  const messages = await db
    .select({
      id: aiMessages.id,
      role: aiMessages.role,
      contentText: aiMessages.contentText,
      toolsUsed: aiMessages.toolsUsed,
      blocks: aiMessages.blocks,
      createdAt: aiMessages.createdAt,
    })
    .from(aiMessages)
    .where(eq(aiMessages.conversationId, conversationId))
    .orderBy(aiMessages.createdAt)
    .limit(500);

  return {
    conversation: { ...conv, messageCount: messages.length },
    messages,
  };
}

export type AuditRow = {
  id: number;
  occurredAt: Date;
  action: string;
  entityType: string;
  entityId: string | null;
  details: unknown;
};

export async function listAuditForEmployee(
  employeeId: string,
  opts: { limit?: number; actionPrefix?: string } = {}
): Promise<AuditRow[]> {
  const db = getDb();
  const limit = Math.min(Math.max(opts.limit ?? 80, 1), 300);
  const prefix = opts.actionPrefix?.trim();

  return db
    .select({
      id: auditEvents.id,
      occurredAt: auditEvents.occurredAt,
      action: auditEvents.action,
      entityType: auditEvents.entityType,
      entityId: auditEvents.entityId,
      details: auditEvents.details,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.actorEmployeeId, employeeId),
        prefix ? sql`${auditEvents.action} like ${`${prefix}%`}` : undefined
      )
    )
    .orderBy(desc(auditEvents.occurredAt))
    .limit(limit);
}

export async function getEmployeeBrief(employeeId: string) {
  const db = getDb();
  const [row] = await db
    .select({
      id: employees.id,
      employeeCode: employees.employeeCode,
      name: employees.name,
      departmentName: departments.name,
      role: employees.role,
    })
    .from(employees)
    .innerJoin(departments, eq(departments.id, employees.departmentId))
    .where(eq(employees.id, employeeId))
    .limit(1);
  return row ?? null;
}
