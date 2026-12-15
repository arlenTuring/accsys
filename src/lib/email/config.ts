import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import {
  DEFAULT_EMAIL_TEMPLATES,
  type EmailTemplateDefinition,
} from '@/lib/email/templates';
import {
  decryptCredential,
  encryptCredential,
  isEncryptedCredential,
} from '@/lib/security/credential-crypto';

export const HARD_LOCKED_TEST_RECIPIENT =
  process.env.TEST_ALLOWED_RECIPIENT_EMAIL?.trim().toLowerCase() ||
  'test-recipient@turing-drive.com';
export const DEFAULT_DELEGATED_SENDER = 'turing-drive_mis@turing-drive.com';
export const DEFAULT_DISPLAY_From_EMAIL = 'no-reply@turing-drive.com';
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

const EMAIL_SETTINGS_AAD = 'system_email_settings:default';

/**
 * SEC-03: Restricts Gmail service-account subject impersonation strictly to dedicated
 * system notification mailboxes (never arbitrary executive or employee mailboxes).
 */
export function getAllowedDelegatedSenders(
  env: Record<string, string | undefined> = process.env
): string[] {
  const configuredList = (env.GMAIL_ALLOWED_DELEGATED_SENDERS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.includes('@'));
  const singleEnv = env.GMAIL_DELEGATED_USER?.trim().toLowerCase();
  const base = [
    ...configuredList,
    ...(singleEnv && singleEnv.includes('@') ? [singleEnv] : []),
    DEFAULT_DELEGATED_SENDER,
    DEFAULT_DISPLAY_From_EMAIL,
  ];
  return Array.from(new Set(base));
}

export function isAllowedDelegatedSender(
  email: string,
  env: Record<string, string | undefined> = process.env
): boolean {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return false;
  return getAllowedDelegatedSenders(env).includes(normalized);
}

function decryptStoredServiceAccountJson(rawOrEncrypted: string | null | undefined): string | null {
  if (!rawOrEncrypted || typeof rawOrEncrypted !== 'string') return null;
  if (isEncryptedCredential(rawOrEncrypted)) {
    const decrypted = decryptCredential(rawOrEncrypted, {
      purpose: 'gmail-service-account',
      aad: EMAIL_SETTINGS_AAD,
    });
    return decrypted && parseServiceAccountKey(decrypted) ? decrypted : null;
  }
  return parseServiceAccountKey(rawOrEncrypted) ? rawOrEncrypted : null;
}

function encryptServiceAccountJsonForStorage(rawJson: string | null | undefined): string | null {
  if (!rawJson || typeof rawJson !== 'string') return null;
  if (isEncryptedCredential(rawJson)) return rawJson;
  const valid = parseServiceAccountKey(rawJson);
  if (!valid) return null;
  return encryptCredential(JSON.stringify(valid), {
    purpose: 'gmail-service-account',
    aad: EMAIL_SETTINGS_AAD,
  });
}

const DEFAULT_SA_KEY_PATH = join(
  process.cwd(),
  'deploy/secrets/gmail-service-account.enc'
);
const LEGACY_PLAINTEXT_SA_KEY_PATH = join(
  process.cwd(),
  'deploy/secrets/gmail-service-account.json'
);
const LOCAL_CONFIG_FALLBACK_PATH = join(
  process.cwd(),
  'deploy/secrets/email-system-config.json'
);

export type SingleMailboxGmailOAuthConfig = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  senderEmail: string;
};

/**
 * R-06: Preferred single-mailbox OAuth 2.0 sender credential (no Workspace Domain-Wide Delegation).
 * Cryptographically scoped by Google OAuth solely to the dedicated sender mailbox.
 */
export function loadSingleMailboxGmailOAuth(
  env: Record<string, string | undefined> = process.env,
): SingleMailboxGmailOAuthConfig | null {
  const clientId = env.GMAIL_SENDER_OAUTH_CLIENT_ID?.trim() || env.GOOGLE_CLIENT_ID?.trim() || '';
  const clientSecret =
    env.GMAIL_SENDER_OAUTH_CLIENT_SECRET?.trim() ||
    (env.GMAIL_SENDER_OAUTH_CLIENT_SECRET_FILE && existsSync(env.GMAIL_SENDER_OAUTH_CLIENT_SECRET_FILE)
      ? readFileSync(env.GMAIL_SENDER_OAUTH_CLIENT_SECRET_FILE, 'utf8').trim()
      : '') ||
    env.GOOGLE_CLIENT_SECRET?.trim() ||
    '';
  const rawRefresh =
    env.GMAIL_SENDER_OAUTH_REFRESH_TOKEN?.trim() ||
    (env.GMAIL_SENDER_OAUTH_REFRESH_TOKEN_FILE && existsSync(env.GMAIL_SENDER_OAUTH_REFRESH_TOKEN_FILE)
      ? readFileSync(env.GMAIL_SENDER_OAUTH_REFRESH_TOKEN_FILE, 'utf8').trim()
      : '');
  if (!clientId || !clientSecret || !rawRefresh) return null;

  const refreshToken = isEncryptedCredential(rawRefresh)
    ? (decryptCredential(rawRefresh, {
        purpose: 'gmail-service-account',
        aad: EMAIL_SETTINGS_AAD,
        env,
      }) ?? '')
    : rawRefresh;
  if (!refreshToken) return null;

  const configuredSender = env.GMAIL_DELEGATED_USER?.trim().toLowerCase() || DEFAULT_DELEGATED_SENDER;
  const senderEmail = isAllowedDelegatedSender(configuredSender, env)
    ? configuredSender
    : DEFAULT_DELEGATED_SENDER;

  return { clientId, clientSecret, refreshToken, senderEmail };
}

function getStorageSecretsDir(): string | null {
  const storagePath = process.env.STORAGE_LOCAL_PATH?.trim();
  if (!storagePath) return null;
  return storagePath.startsWith('/')
    ? join(storagePath, '.email-secrets')
    : join(process.cwd(), storagePath, '.email-secrets');
}

export type ServiceAccountKeyInfo = {
  type: string;
  project_id: string;
  private_key_id: string;
  private_key: string;
  client_email: string;
  client_id: string;
  token_uri?: string;
};

export type EmailDeliveryLogEntry = {
  id: string;
  timestamp: string;
  originalRecipient: string;
  finalRecipient: string;
  delegatedUser: string;
  displayFromEmail: string;
  subject: string;
  templateId?: string;
  status: 'sent' | 'blocked_by_test_guard' | 'failed';
  gmailMessageId?: string;
  note?: string;
};

export type EmailSystemConfig = {
  /** 是否啟用 Gmail API 發信 */
  enabled: boolean;
  /** 發信模式：目前強制為 google_service_account */
  provider: 'google_service_account' | 'smtp';
  /** Google Workspace 網域內實際存在、供 Service Account 偽裝 (with_subject) 的授權帳號 */
  delegatedUser: string;
  /** 信件標頭顯示的寄件者地址（例如 no-reply@turing-drive.com 或與 delegatedUser 相同） */
  displayFromEmail: string;
  /** 信件標頭顯示的寄件者名稱 */
  displayFromName: string;
  /** 嚴格測試模式鎖：開啟時只允許寄給 allowedTestRecipients 內的信箱，其他人一律攔截不發送 */
  testModeOnly: boolean;
  /** 測試模式唯一允許收信的信箱清單 */
  allowedTestRecipients: string[];
  /** 當非白名單收件人觸發信件時的處理策略：block = 直接攔截不寄出（預設且最安全） */
  nonAllowedRecipientAction: 'block';
  /** Service Account JSON 原文（僅儲存於伺服器端） */
  serviceAccountJson: string | null;
  /** 各功能分類的信件模板設定 */
  templates: EmailTemplateDefinition[];
  /** 最近發信與攔截紀錄（最多保留 50 筆供管理員檢視） */
  recentLogs: EmailDeliveryLogEntry[];
  /** ISS-056: 連線與模板設定版本號（樂觀鎖，避免雙人編輯覆蓋；背景發信日誌不遞增此版號） */
  settingsVersion: number;
  updatedAt: string;
  updatedByEmail?: string;
};

export type PublicEmailSystemConfig = Omit<
  EmailSystemConfig,
  'serviceAccountJson'
> & {
  hasServiceAccountKey: boolean;
  serviceAccountSummary: {
    projectId: string;
    clientEmail: string;
    clientId: string;
    privateKeyId: string;
    scope: string;
  } | null;
};

let tableEnsured = false;

async function ensureSettingsTable(): Promise<void> {
  if (tableEnsured) return;
  try {
    const [existing] = await getDb().execute<{ reg: string | null }>(
      sql`select to_regclass('public.system_email_settings')::text as reg`
    );
    if (!existing?.reg) {
      await getDb().execute(sql`
        CREATE TABLE IF NOT EXISTS system_email_settings (
          code text PRIMARY KEY DEFAULT 'default',
          config jsonb NOT NULL DEFAULT '{}'::jsonb,
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
    }
  } catch {
    // Expected in hardened prod where accsys_app has no DDL permission (table is created by migration 0045)
  } finally {
    tableEnsured = true;
  }
}

export function parseServiceAccountKey(
  rawJson: string | null | undefined
): ServiceAccountKeyInfo | null {
  if (!rawJson || typeof rawJson !== 'string') return null;
  try {
    const parsed = JSON.parse(rawJson.trim()) as Record<string, unknown>;
    if (
      parsed.type === 'service_account' &&
      typeof parsed.client_email === 'string' &&
      typeof parsed.private_key === 'string' &&
      typeof parsed.project_id === 'string'
    ) {
      return {
        type: 'service_account',
        project_id: parsed.project_id,
        private_key_id: String(parsed.private_key_id ?? ''),
        private_key: parsed.private_key,
        client_email: parsed.client_email,
        client_id: String(parsed.client_id ?? ''),
        token_uri:
          typeof parsed.token_uri === 'string'
            ? parsed.token_uri
            : 'https://oauth2.googleapis.com/token',
      };
    }
    return null;
  } catch {
    return null;
  }
}

let cachedDefaultSaJson: string | null | undefined = undefined;

function loadDefaultServiceAccountJsonFromEnvOrDisk(): string | null {
  if (process.env.GMAIL_SERVICE_ACCOUNT_JSON?.trim()) {
    const rawEnv = process.env.GMAIL_SERVICE_ACCOUNT_JSON.trim();
    const decryptedOrRaw = decryptStoredServiceAccountJson(rawEnv);
    const valid = parseServiceAccountKey(decryptedOrRaw);
    if (valid) return JSON.stringify(valid, null, 2);
  }
  if (process.env.GMAIL_SERVICE_ACCOUNT_JSON_FILE?.trim()) {
    const secretFile = process.env.GMAIL_SERVICE_ACCOUNT_JSON_FILE.trim();
    try {
      if (existsSync(secretFile)) {
        const decryptedOrRaw = decryptStoredServiceAccountJson(readFileSync(secretFile, 'utf8').trim());
        const valid = parseServiceAccountKey(decryptedOrRaw);
        if (valid) return JSON.stringify(valid, null, 2);
      }
    } catch {
      // ignore unreadable secret file
    }
  }
  if (cachedDefaultSaJson !== undefined) {
    return cachedDefaultSaJson;
  }
  // SEC-03 & R-06: In production, only accept GMAIL_SERVICE_ACCOUNT_JSON / GMAIL_SERVICE_ACCOUNT_JSON_FILE
  // (Docker secret / Secret Manager) or encrypted DB system_email_settings — never repo-relative plaintext files.
  const envPath = process.env.GMAIL_SERVICE_ACCOUNT_KEY_PATH?.trim();
  const candidatePaths: string[] = [];
  if (envPath) {
    const resolvedEnvPath = envPath.startsWith('/') ? envPath : join(process.cwd(), envPath);
    if (process.env.NODE_ENV !== 'production' || !resolvedEnvPath.endsWith('deploy/secrets/gmail-service-account.json')) {
      candidatePaths.push(resolvedEnvPath);
    }
  } else if (process.env.NODE_ENV !== 'production') {
    candidatePaths.push(DEFAULT_SA_KEY_PATH, LEGACY_PLAINTEXT_SA_KEY_PATH);
  }

  for (const p of candidatePaths) {
    try {
      if (existsSync(p)) {
        const content = readFileSync(p, 'utf8').trim();
        const decryptedOrRaw = decryptStoredServiceAccountJson(content);
        if (decryptedOrRaw && parseServiceAccountKey(decryptedOrRaw)) {
          // R-06: Auto-migrate legacy plaintext deploy/secrets/gmail-service-account.json to encrypted .enc (0600)
          if (process.env.NODE_ENV !== 'production' && !isEncryptedCredential(content) && p === LEGACY_PLAINTEXT_SA_KEY_PATH) {
            try {
              const enc = encryptServiceAccountJsonForStorage(decryptedOrRaw);
              if (enc && decryptStoredServiceAccountJson(enc)) {
                mkdirSync(dirname(DEFAULT_SA_KEY_PATH), { recursive: true, mode: 0o700 });
                writeFileSync(DEFAULT_SA_KEY_PATH, `${enc}\n`, { encoding: 'utf8', mode: 0o600 });
                chmodSync(DEFAULT_SA_KEY_PATH, 0o600);
                unlinkSync(LEGACY_PLAINTEXT_SA_KEY_PATH);
              }
            } catch {
              // ignore read-only fs
            }
          }
          cachedDefaultSaJson = decryptedOrRaw;
          return decryptedOrRaw;
        }
      }
    } catch {
      // ignore
    }
  }
  cachedDefaultSaJson = null;
  return null;
}

function mergeTemplatesWithDefaults(
  saved: EmailTemplateDefinition[] | undefined
): EmailTemplateDefinition[] {
  if (!Array.isArray(saved) || saved.length === 0) {
    return DEFAULT_EMAIL_TEMPLATES;
  }
  const savedById = new Map(saved.map((t) => [t.id, t]));
  return DEFAULT_EMAIL_TEMPLATES.map((def) => {
    const custom = savedById.get(def.id);
    if (!custom) return def;
    // Upgrade legacy saved templates that lack {{documentDetailsHtml}}, still use narrow 680px container, or contain obsolete footer/lock text
    const isLegacyHtml =
      !custom.bodyHtmlTemplate ||
      !custom.bodyHtmlTemplate.includes('{{documentDetailsHtml}}') ||
      (def.id === 'approval_requested' &&
        !custom.bodyHtmlTemplate.includes('{{approvalActionsHtml}}')) ||
      !custom.bodyHtmlTemplate.includes('max-width: 1080px') ||
      !custom.bodyHtmlTemplate.includes('border-radius: 10px') ||
      custom.bodyHtmlTemplate.includes('前往 ACCSYS 系統查看完整單據') ||
      custom.bodyHtmlTemplate.includes('border-left: 4px solid');
    const isLegacyText =
      !custom.bodyTextTemplate ||
      !custom.bodyTextTemplate.includes('{{documentDetailsText}}');

    return {
      ...def,
      enabled: typeof custom.enabled === 'boolean' ? custom.enabled : def.enabled,
      subjectTemplate: custom.subjectTemplate?.trim() || def.subjectTemplate,
      bodyTextTemplate: isLegacyText
        ? def.bodyTextTemplate
        : custom.bodyTextTemplate.trim(),
      bodyHtmlTemplate: isLegacyHtml
        ? def.bodyHtmlTemplate
        : custom.bodyHtmlTemplate.trim(),
    };
  });
}

function buildDefaultConfig(): EmailSystemConfig {
  const defaultSaJson = loadDefaultServiceAccountJsonFromEnvOrDisk();
  const envDelegated =
    process.env.GMAIL_DELEGATED_USER?.trim().toLowerCase() ||
    DEFAULT_DELEGATED_SENDER;
  const envAllowed =
    process.env.GMAIL_TEST_ALLOWED_RECIPIENT?.trim().toLowerCase() ||
    HARD_LOCKED_TEST_RECIPIENT;

  return {
    enabled: true,
    provider: 'google_service_account',
    delegatedUser: envDelegated,
    displayFromEmail: DEFAULT_DISPLAY_From_EMAIL,
    displayFromName:
      process.env.GMAIL_DISPLAY_NAME?.trim() || 'TURING DRIVE ACCSYS 系統通知',
    testModeOnly: true,
    allowedTestRecipients: [envAllowed],
    nonAllowedRecipientAction: 'block',
    serviceAccountJson: defaultSaJson,
    templates: DEFAULT_EMAIL_TEMPLATES,
    recentLogs: [],
    settingsVersion: 1,
    updatedAt: new Date().toISOString(),
  };
}

export async function getEmailSystemConfig(): Promise<EmailSystemConfig> {
  const defaults = buildDefaultConfig();
  const forceDisabled =
    process.env.DISABLE_EMAIL_DELIVERY === '1' ||
    process.env.DISABLE_EMAIL_DELIVERY === 'true';

  // Try database first
  try {
    await ensureSettingsTable();
    const rows = await getDb().execute<{ config: Partial<EmailSystemConfig> }>(
      sql`SELECT config FROM system_email_settings WHERE code = 'default' LIMIT 1`
    );
    const saved = rows[0]?.config;
    if (saved && typeof saved === 'object') {
      const decryptedSa = decryptStoredServiceAccountJson(saved.serviceAccountJson);
      const saJson = decryptedSa ?? defaults.serviceAccountJson;
      const needsSaEncryptionMigration =
        Boolean(saved.serviceAccountJson) && !isEncryptedCredential(saved.serviceAccountJson);

      const mergedTemplates = mergeTemplatesWithDefaults(saved.templates);
      const savedDelegated = saved.delegatedUser?.trim().toLowerCase();
      const normalizedDelegated =
        !savedDelegated ||
        savedDelegated === 'accounting-system@turing-drive.com' ||
        savedDelegated === 'no-reply@turing-drive.com' ||
        !isAllowedDelegatedSender(savedDelegated)
          ? DEFAULT_DELEGATED_SENDER
          : savedDelegated;
      const savedDisplayFrom = saved.displayFromEmail?.trim().toLowerCase();
      const normalizedDisplayFrom =
        !savedDisplayFrom ||
        savedDisplayFrom === 'accounting-system@turing-drive.com' ||
        savedDisplayFrom === 'turing-drive_mis@turing-drive.com'
          ? DEFAULT_DISPLAY_From_EMAIL
          : savedDisplayFrom;

      const resultConfig: EmailSystemConfig = {
        enabled: forceDisabled
          ? false
          : typeof saved.enabled === 'boolean'
            ? saved.enabled
            : defaults.enabled,
        provider: saved.provider ?? 'google_service_account',
        delegatedUser: normalizedDelegated,
        displayFromEmail: normalizedDisplayFrom,
        displayFromName:
          saved.displayFromName?.trim() || defaults.displayFromName,
        // 安全防線：測試期間預設強制開啟 testModeOnly，且僅允許白名單收件人
        testModeOnly:
          typeof saved.testModeOnly === 'boolean' ? saved.testModeOnly : true,
        allowedTestRecipients:
          Array.isArray(saved.allowedTestRecipients) &&
          saved.allowedTestRecipients.length > 0
            ? saved.allowedTestRecipients.map((e) => e.trim().toLowerCase()).filter(Boolean)
            : [HARD_LOCKED_TEST_RECIPIENT],
        nonAllowedRecipientAction: 'block',
        serviceAccountJson: saJson,
        templates: mergedTemplates,
        recentLogs: Array.isArray(saved.recentLogs)
          ? saved.recentLogs.slice(0, 50)
          : [],
        settingsVersion:
          typeof saved.settingsVersion === 'number' && Number.isFinite(saved.settingsVersion) && saved.settingsVersion >= 1
            ? Math.trunc(saved.settingsVersion)
            : 1,
        updatedAt: saved.updatedAt || defaults.updatedAt,
        updatedByEmail: saved.updatedByEmail,
      };

      if (
        needsSaEncryptionMigration ||
        !Array.isArray(saved.templates) ||
        saved.templates.length !== DEFAULT_EMAIL_TEMPLATES.length ||
        saved.templates.some(
          (t) =>
            !t.bodyHtmlTemplate?.includes('{{documentDetailsHtml}}') ||
            !t.bodyHtmlTemplate?.includes('max-width: 1080px') ||
            !t.bodyHtmlTemplate?.includes('border-radius: 10px')
        )
      ) {
        void saveEmailSystemConfig(resultConfig);
      }

      return resultConfig;
    }
  } catch {
    // Fallback to local file (non-production only)
  }

  if (process.env.NODE_ENV !== 'production') {
    const storageDir = getStorageSecretsDir();
    const fallbackConfigPaths = [
      LOCAL_CONFIG_FALLBACK_PATH,
      ...(storageDir ? [join(storageDir, 'email-system-config.json')] : []),
    ];
    for (const cfgPath of fallbackConfigPaths) {
      try {
        if (existsSync(cfgPath)) {
          const saved = JSON.parse(
            readFileSync(cfgPath, 'utf8')
          ) as Partial<EmailSystemConfig>;
          const decryptedSa = decryptStoredServiceAccountJson(saved.serviceAccountJson);
          return {
            ...defaults,
            ...saved,
            delegatedUser:
              saved.delegatedUser && isAllowedDelegatedSender(saved.delegatedUser)
                ? saved.delegatedUser.trim().toLowerCase()
                : defaults.delegatedUser,
            settingsVersion:
              typeof saved.settingsVersion === 'number' && Number.isFinite(saved.settingsVersion) && saved.settingsVersion >= 1
                ? Math.trunc(saved.settingsVersion)
                : 1,
            serviceAccountJson: decryptedSa || defaults.serviceAccountJson,
            templates: mergeTemplatesWithDefaults(saved.templates),
          };
        }
      } catch {
        // ignore
      }
    }
  }

  return defaults;
}

function toEncryptedStorageConfig(config: EmailSystemConfig): EmailSystemConfig {
  return {
    ...config,
    serviceAccountJson: encryptServiceAccountJsonForStorage(config.serviceAccountJson),
  };
}

export async function saveEmailSystemConfig(
  nextConfig: EmailSystemConfig,
  options?: { expectedVersion?: number },
): Promise<{ ok: true; config: EmailSystemConfig } | { ok: false; error: string }> {
  const safeDelegated = isAllowedDelegatedSender(nextConfig.delegatedUser)
    ? nextConfig.delegatedUser.trim().toLowerCase()
    : DEFAULT_DELEGATED_SENDER;

  let finalConfig: EmailSystemConfig = {
    ...nextConfig,
    delegatedUser: safeDelegated,
    settingsVersion: Math.max(1, Math.trunc(nextConfig.settingsVersion ?? 1)),
  };

  if (
    finalConfig.serviceAccountJson &&
    parseServiceAccountKey(finalConfig.serviceAccountJson)
  ) {
    cachedDefaultSaJson = finalConfig.serviceAccountJson;
  }

  let savedToDb = false;
  try {
    await ensureSettingsTable();
    const conflict = await getDb().transaction(async (tx) => {
      const rows = await tx.execute<{ config: Partial<EmailSystemConfig> }>(
        sql`SELECT config FROM system_email_settings WHERE code = 'default' FOR UPDATE`
      );
      const saved = rows[0]?.config;
      const currentVer =
        saved && typeof saved.settingsVersion === 'number' && Number.isFinite(saved.settingsVersion)
          ? Math.trunc(saved.settingsVersion)
          : 1;
      if (
        saved &&
        options?.expectedVersion != null &&
        Number.isFinite(options.expectedVersion) &&
        currentVer !== Math.trunc(options.expectedVersion)
      ) {
        return `信箱設定或模板已被其他管理員更新（目前版本 ${currentVer}），請重新整理頁面後再儲存`;
      }
      const nextVer = saved ? currentVer + 1 : Math.max(1, finalConfig.settingsVersion);
      finalConfig = {
        ...finalConfig,
        recentLogs: Array.isArray(saved?.recentLogs) ? saved.recentLogs.slice(0, 50) : finalConfig.recentLogs,
        settingsVersion: nextVer,
      };
      // SEC-03: Always encrypt serviceAccountJson with AES-256-GCM before persisting
      const encryptedPayload = JSON.stringify(toEncryptedStorageConfig(finalConfig));
      await tx.execute(sql`
        INSERT INTO system_email_settings (code, config, updated_at)
        VALUES ('default', ${encryptedPayload}::jsonb, now())
        ON CONFLICT (code) DO UPDATE
        SET config = EXCLUDED.config,
            updated_at = now()
      `);
      return null;
    });
    if (conflict) {
      return { ok: false, error: conflict };
    }
    savedToDb = true;
  } catch {
    // ignore DB error if running in pure unit test environment
  }

  // SEC-03 & SEC-16: Never write plaintext gmail-service-account.json to disk.
  // Remove any stale plaintext copies in storageDir if DB persistence succeeded.
  const storageDir = getStorageSecretsDir();
  if (savedToDb && storageDir) {
    for (const stale of [
      join(storageDir, 'gmail-service-account.json'),
      join(storageDir, 'email-system-config.json'),
    ]) {
      try {
        if (existsSync(stale)) unlinkSync(stale);
      } catch {
        // ignore
      }
    }
  }

  // Only when DB is unavailable in non-production dev/test, write encrypted fallback config with 0600 permissions.
  if (!savedToDb && process.env.NODE_ENV !== 'production') {
    const encryptedFallback = JSON.stringify(toEncryptedStorageConfig(finalConfig), null, 2);
    try {
      mkdirSync(dirname(LOCAL_CONFIG_FALLBACK_PATH), { recursive: true, mode: 0o700 });
      writeFileSync(LOCAL_CONFIG_FALLBACK_PATH, encryptedFallback, { encoding: 'utf8', mode: 0o600 });
      chmodSync(LOCAL_CONFIG_FALLBACK_PATH, 0o600);
    } catch {
      // ignore read-only fs errors
    }
  }

  return { ok: true, config: finalConfig };
}

export async function appendEmailDeliveryLog(
  entry: EmailDeliveryLogEntry
): Promise<void> {
  try {
    await ensureSettingsTable();
    const entryJson = JSON.stringify([entry]);
    const updated = await getDb().execute<{ code: string }>(sql`
      UPDATE system_email_settings
      SET config = jsonb_set(
        config,
        '{recentLogs}',
        (
          SELECT COALESCE(jsonb_agg(elem), '[]'::jsonb)
          FROM (
            SELECT elem
            FROM jsonb_array_elements(${entryJson}::jsonb || COALESCE(config->'recentLogs', '[]'::jsonb)) WITH ORDINALITY AS t(elem, ord)
            ORDER BY ord
            LIMIT 50
          ) sub
        ),
        true
      ),
      updated_at = now()
      WHERE code = 'default'
      RETURNING code
    `);
    if (updated.length === 0) {
      const current = await getEmailSystemConfig();
      const nextConfig: EmailSystemConfig = {
        ...current,
        recentLogs: [entry, ...(current.recentLogs ?? [])].slice(0, 50),
      };
      const payload = JSON.stringify(toEncryptedStorageConfig(nextConfig));
      await getDb().execute(sql`
        INSERT INTO system_email_settings (code, config, updated_at)
        VALUES ('default', ${payload}::jsonb, now())
        ON CONFLICT (code) DO NOTHING
      `);
    }
  } catch {
    // Non-blocking log
  }
}

export function toPublicEmailConfig(
  config: EmailSystemConfig
): PublicEmailSystemConfig {
  const keyInfo = parseServiceAccountKey(config.serviceAccountJson);
  const { serviceAccountJson: _omitted, ...rest } = config;
  void _omitted;
  return {
    ...rest,
    hasServiceAccountKey: Boolean(keyInfo),
    serviceAccountSummary: keyInfo
      ? {
          projectId: keyInfo.project_id,
          clientEmail: keyInfo.client_email,
          clientId: keyInfo.client_id,
          privateKeyId: keyInfo.private_key_id
            ? `${keyInfo.private_key_id.slice(0, 8)}...${keyInfo.private_key_id.slice(-6)}`
            : 'N/A',
          scope: GMAIL_SEND_SCOPE,
        }
      : null,
  };
}
