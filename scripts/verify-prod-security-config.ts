/**
 * Production security preflight verification (Phase 0 / R-02 / R-03 / R-04 / R-05 / R-06 / SEC-13 / SEC-16).
 *
 * Usage:
 *   npx tsx scripts/verify-prod-security-config.ts [--env-file /etc/accsys/accsys.env] [--local-prod]
 *
 * Exits with code 1 if any required production security invariant (`severity: 'error'`) is violated.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isQaTestLoginExpired } from '../src/lib/auth/qa-test-login';
import { isEncryptedCredential } from '../src/lib/security/credential-crypto';
import { loadSecretFiles } from '../src/lib/secret-files';

export type SecurityPreflightIssue = {
  code: string;
  severity: 'error' | 'warning';
  message: string;
};

export type VerifyProdSecurityOptions = {
  rootDir?: string;
  /** Laptop smoke-test (`./start.sh --prod` on localhost): skips ClamAV/HSTS/offsite backup while enforcing R-02, R-04, NODE_ENV & 0600 permissions. */
  localProd?: boolean;
  now?: number;
};

function parseSimpleEnvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(filePath)) return out;
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function evaluateProdSecurityConfig(
  env: Record<string, string | undefined> = process.env,
  options?: VerifyProdSecurityOptions,
): SecurityPreflightIssue[] {
  const issues: SecurityPreflightIssue[] = [];
  const rootDir = options?.rootDir ?? process.cwd();
  const localProd = options?.localProd === true;
  const now = options?.now ?? Date.now();

  // 0-1, SEC-07 & R-02: QA test login MUST be disabled in production unless strict time-bounded + explicit-IP break-glass is active
  const qaFlag = env.QA_TEST_LOGIN_ENABLED?.trim().toLowerCase();
  if (qaFlag === 'true' || qaFlag === '1' || qaFlag === 'yes') {
    const confirmed = env.QA_TEST_LOGIN_ALLOW_IN_PRODUCTION?.trim() === 'I_ACCEPT_PROD_QA_RISK';
    const rawIps = (env.QA_TEST_LOGIN_ALLOWED_IPS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const hasWildcard = rawIps.includes('*');
    const expired = isQaTestLoginExpired(env, now);

    if (!confirmed) {
      issues.push({
        code: 'SEC-07_QA_LOGIN_ENABLED',
        severity: 'error',
        message:
          '正式環境 QA_TEST_LOGIN_ENABLED 預設必須為 false（若處於授權 UAT 期間，須明確設定 QA_TEST_LOGIN_ALLOW_IN_PRODUCTION、明確 IP 白名單與 QA_TEST_LOGIN_EXPIRES_AT）。',
      });
    } else {
      if (rawIps.length === 0 || hasWildcard) {
        issues.push({
          code: 'R-02_QA_WILDCARD_OR_EMPTY_IPS',
          severity: 'error',
          message:
            '正式環境 QA_TEST_LOGIN_ALLOWED_IPS 嚴禁設為 * 或留空，必須列出明確來源 IP 或公司 VPN CIDR。',
        });
      }
      if (expired) {
        issues.push({
          code: 'R-02_QA_EXPIRES_AT_INVALID',
          severity: 'error',
          message:
            '正式環境啟用 UAT QA 登入時，必須設定尚未過期的 ISO-8601 QA_TEST_LOGIN_EXPIRES_AT 有效期限（過期請立即設回 QA_TEST_LOGIN_ENABLED=false）。',
        });
      }
      if (rawIps.length > 0 && !hasWildcard && !expired) {
        issues.push({
          code: 'R-02_QA_BREAK_GLASS_ACTIVE',
          severity: 'warning',
          message: `正式環境目前處於限時／限 IP 之 UAT QA 登入期間（到期時間：${env.QA_TEST_LOGIN_EXPIRES_AT?.trim()}），UAT 結束後請立即關閉並輪替密碼。`,
        });
      }
    }
  }

  if (!localProd) {
    // 0-2: ClamAV mandatory in production
    if (env.ATTACHMENT_SCAN?.trim() !== 'clamav') {
      issues.push({
        code: 'PHASE0_CLAMAV_REQUIRED',
        severity: 'error',
        message: '正式環境 ATTACHMENT_SCAN 必須設為 clamav。',
      });
    }

    // 0-3: Trusted client IP header
    const ipHeader = (env.TRUSTED_CLIENT_IP_HEADER ?? env.CLIENT_IP_HEADER ?? '').trim();
    if (!ipHeader) {
      issues.push({
        code: 'SEC-07_CLIENT_IP_HEADER_MISSING',
        severity: 'error',
        message:
          '正式環境必須設定 TRUSTED_CLIENT_IP_HEADER（例如 x-real-ip），否則限流與稽核 IP 會退化為 unknown。',
      });
    }

    // SEC-13: HSTS enabled
    if (env.ENABLE_HSTS?.trim() !== 'true') {
      issues.push({
        code: 'SEC-13_HSTS_DISABLED',
        severity: 'error',
        message: '正式網域與 TLS 憑證啟用後，ENABLE_HSTS 必須設為 true。',
      });
    }

    // R-05 / SEC-14: Encrypted backups + offsite copy mandatory in production
    if (env.BACKUP_REQUIRE_ENCRYPTION?.trim() !== 'true') {
      issues.push({
        code: 'R-05_BACKUP_ENCRYPTION_REQUIRED',
        severity: 'error',
        message: '正式環境必須設定 BACKUP_REQUIRE_ENCRYPTION=true，強制備份加密。',
      });
    }
    const ageRecipient = env.BACKUP_AGE_RECIPIENT?.trim() ?? '';
    const encKeyFile = env.BACKUP_ENCRYPTION_KEY_FILE?.trim() ?? '';
    const hasValidAgeRecipient =
      ageRecipient.startsWith('age1') && ageRecipient.length >= 24 && !ageRecipient.includes('REPLACE');
    if (!hasValidAgeRecipient && !encKeyFile) {
      issues.push({
        code: 'R-05_BACKUP_KEY_MISSING',
        severity: 'error',
        message:
          '正式環境必須設定有效的 BACKUP_AGE_RECIPIENT（age1... 公鑰，私鑰離線保管）或 BACKUP_ENCRYPTION_KEY_FILE。',
      });
    }
    const offsiteCmd = env.BACKUP_OFFSITE_CMD?.trim() ?? '';
    const offsiteTarget = env.BACKUP_OFFSITE_TARGET?.trim() ?? '';
    if ((!offsiteCmd && !offsiteTarget) || offsiteTarget.includes('REPLACE')) {
      issues.push({
        code: 'R-05_BACKUP_OFFSITE_MISSING',
        severity: 'error',
        message:
          '正式環境必須設定 BACKUP_OFFSITE_CMD 或有效的 BACKUP_OFFSITE_TARGET 以執行異地備份同步。',
      });
    }
  }

  // 0-5: NODE_ENV=production & dev login off
  if (env.NODE_ENV !== 'production') {
    issues.push({
      code: 'PHASE0_NODE_ENV',
      severity: 'error',
      message: `正式環境 NODE_ENV 必須為 production（目前為 ${env.NODE_ENV ?? 'unset'}）。`,
    });
  }
  const devLogin = env.NEXT_PUBLIC_DEV_LOGIN?.trim().toLowerCase();
  if (devLogin === 'true' || devLogin === '1') {
    issues.push({
      code: 'PHASE0_DEV_LOGIN_ENABLED',
      severity: 'error',
      message: '正式環境不可開啟 NEXT_PUBLIC_DEV_LOGIN。',
    });
  }

  // SEC-02 / SEC-03 / R-04: Independent 32+ char secrets across all 4 domains
  const encKey = env.CREDENTIAL_ENCRYPTION_KEY?.trim() ?? '';
  if (encKey.length < 32) {
    issues.push({
      code: 'SEC-02_ENCRYPTION_KEY_MISSING',
      severity: 'error',
      message:
        '正式環境必須設定至少 32 字元的獨立 CREDENTIAL_ENCRYPTION_KEY（供 OAuth Token 與服務帳號金鑰 AES-256-GCM 加密）。',
    });
  }

  const sessionSecret = env.SESSION_SECRET?.trim() ?? '';
  const emailSecret = env.EMAIL_APPROVAL_SECRET?.trim() ?? '';
  const cadSecret = env.CAD_SHARE_SECRET?.trim() ?? '';
  if (sessionSecret.length < 32) {
    issues.push({
      code: 'SESSION_SECRET_WEAK',
      severity: 'error',
      message: 'SESSION_SECRET 長度至少需 32 字元。',
    });
  }
  if (emailSecret.length < 32) {
    issues.push({
      code: 'SEC-11_EMAIL_SECRET_MISSING',
      severity: 'error',
      message: '正式環境必須設定獨立且至少 32 字元的 EMAIL_APPROVAL_SECRET（禁止退回使用 SESSION_SECRET）。',
    });
  }
  if (cadSecret.length < 32) {
    issues.push({
      code: 'SEC-11_CAD_SECRET_MISSING',
      severity: 'error',
      message: '正式環境必須設定獨立且至少 32 字元的 CAD_SHARE_SECRET（禁止退回使用 SESSION_SECRET）。',
    });
  }
  if (
    (emailSecret && sessionSecret && emailSecret === sessionSecret) ||
    (cadSecret && sessionSecret && cadSecret === sessionSecret) ||
    (emailSecret && cadSecret && emailSecret === cadSecret)
  ) {
    issues.push({
      code: 'SEC-11_SECRET_REUSE',
      severity: 'error',
      message:
        'SESSION_SECRET、EMAIL_APPROVAL_SECRET、CAD_SHARE_SECRET 必須各自獨立，禁止共用同一把金鑰。',
    });
  }
  if (encKey && (encKey === sessionSecret || encKey === emailSecret || encKey === cadSecret)) {
    issues.push({
      code: 'SEC-02_ENCRYPTION_KEY_REUSE',
      severity: 'error',
      message: 'CREDENTIAL_ENCRYPTION_KEY 必須與簽章／Session 金鑰完全分離。',
    });
  }

  // SEC-02: Plaintext token file must not remain on disk
  const legacyPlaintextTokens = join(rootDir, '.drive-oauth-tokens.json');
  if (existsSync(legacyPlaintextTokens)) {
    issues.push({
      code: 'SEC-02_PLAINTEXT_TOKEN_FILE_PRESENT',
      severity: 'error',
      message: '偵測到舊版明文 .drive-oauth-tokens.json 仍留存於磁碟，遷移至加密資料庫後應立即移除。',
    });
  }

  // R-06: Plaintext Gmail SA JSON must not remain in project deploy/secrets directory in production
  const legacyPlaintextGmailSa = join(rootDir, 'deploy/secrets/gmail-service-account.json');
  if (!localProd && existsSync(legacyPlaintextGmailSa)) {
    try {
      const content = readFileSync(legacyPlaintextGmailSa, 'utf8').trim();
      if (content && !isEncryptedCredential(content)) {
        issues.push({
          code: 'R-06_PLAINTEXT_GMAIL_SA_FILE_PRESENT',
          severity: 'error',
          message:
            '正式環境專案目錄不可留存明文 deploy/secrets/gmail-service-account.json，請改用 Docker secret 或加密儲存。',
        });
      }
    } catch {
      // ignore unreadable file
    }
  }

  // SEC-16: Secret file permissions must not be readable by group/others
  const candidateSecretFiles = [
    join(rootDir, '.env'),
    join(rootDir, '.env.local'),
    join(rootDir, 'deploy/secrets/gmail-service-account.json'),
    join(rootDir, 'deploy/secrets/gmail-service-account.enc'),
    join(rootDir, 'deploy/secrets/email-system-config.json'),
  ];
  for (const filePath of candidateSecretFiles) {
    if (!existsSync(filePath)) continue;
    try {
      const mode = statSync(filePath).mode & 0o777;
      if ((mode & 0o077) !== 0) {
        issues.push({
          code: 'SEC-16_WIDE_FILE_MODE',
          severity: 'error',
          message: `密鑰或設定檔權限過寬（${filePath} 目前為 0${mode.toString(8)}，必須為 0600 或 0400）。`,
        });
      }
    } catch {
      // ignore stat errors
    }
  }

  return issues;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const localProd = args.includes('--local-prod');
  const envFileIdx = args.indexOf('--env-file');
  const fileEnv =
    envFileIdx >= 0 && args[envFileIdx + 1] ? parseSimpleEnvFile(args[envFileIdx + 1]!) : {};
  const mergedEnv: Record<string, string | undefined> = { ...fileEnv, ...process.env };
  try {
    loadSecretFiles(mergedEnv);
  } catch (err) {
    console.error(
      '[security-preflight] secret file load failed:',
      err instanceof Error ? err.message : err,
    );
    process.exit(1);
  }
  const issues = evaluateProdSecurityConfig(mergedEnv, { localProd });
  for (const issue of issues) {
    const stream = issue.severity === 'error' ? console.error : console.warn;
    stream(`[${issue.severity.toUpperCase()}] ${issue.code}: ${issue.message}`);
  }
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  if (errorCount === 0) {
    console.log(
      '✓ 正式環境資安設定檢查通過（Phase 0 / R-02 / R-03 / R-04 / R-05 / R-06 / SEC-13 / SEC-16）',
    );
    process.exit(0);
  }
  process.exit(1);
}
