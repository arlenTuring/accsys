/**
 * Production security preflight verification (Phase 0 / SEC-07 / SEC-11 / SEC-13 / SEC-16).
 *
 * Usage:
 *   npx tsx scripts/verify-prod-security-config.ts
 *
 * Exits with code 1 if any required production security invariant is violated.
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadSecretFiles } from '../src/lib/secret-files';

export type SecurityPreflightIssue = {
  code: string;
  severity: 'error' | 'warning';
  message: string;
};

export function evaluateProdSecurityConfig(
  env: Record<string, string | undefined> = process.env,
  options?: { rootDir?: string }
): SecurityPreflightIssue[] {
  const issues: SecurityPreflightIssue[] = [];
  const rootDir = options?.rootDir ?? process.cwd();

  // 0-1 & SEC-07: QA test login MUST be disabled in production
  const qaFlag = env.QA_TEST_LOGIN_ENABLED?.trim().toLowerCase();
  if (qaFlag === 'true' || qaFlag === '1' || qaFlag === 'yes') {
    issues.push({
      code: 'SEC-07_QA_LOGIN_ENABLED',
      severity: 'error',
      message: '正式環境 QA_TEST_LOGIN_ENABLED 必須為 false（禁止開啟高權限測試密碼登入）。',
    });
  }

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
      message: '正式環境必須設定 TRUSTED_CLIENT_IP_HEADER（例如 x-real-ip），否則限流與稽核 IP 會退化為 unknown。',
    });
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

  // SEC-13: HSTS enabled
  if (env.ENABLE_HSTS?.trim() !== 'true') {
    issues.push({
      code: 'SEC-13_HSTS_DISABLED',
      severity: 'error',
      message: '正式網域與 TLS 憑證啟用後，ENABLE_HSTS 必須設為 true。',
    });
  }

  // SEC-02 / SEC-03: Credential encryption key
  const encKey = env.CREDENTIAL_ENCRYPTION_KEY?.trim() ?? '';
  if (encKey.length < 32) {
    issues.push({
      code: 'SEC-02_ENCRYPTION_KEY_MISSING',
      severity: 'error',
      message: '正式環境必須設定至少 32 字元的獨立 CREDENTIAL_ENCRYPTION_KEY（供 OAuth Token 與服務帳號金鑰 AES-256-GCM 加密）。',
    });
  }

  // SEC-11: Independent signing secrets per purpose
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
      message: '正式環境必須設定獨立且至少 32 字元的 EMAIL_APPROVAL_SECRET。',
    });
  }
  if (cadSecret.length < 32) {
    issues.push({
      code: 'SEC-11_CAD_SECRET_MISSING',
      severity: 'error',
      message: '正式環境必須設定獨立且至少 32 字元的 CAD_SHARE_SECRET。',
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
      message: 'SESSION_SECRET、EMAIL_APPROVAL_SECRET、CAD_SHARE_SECRET 必須各自獨立，禁止共用同一把金鑰。',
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

  // SEC-16: Secret file permissions must not be readable by group/others
  const candidateSecretFiles = [
    join(rootDir, '.env'),
    join(rootDir, '.env.local'),
    join(rootDir, 'deploy/secrets/gmail-service-account.json'),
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
  try {
    loadSecretFiles(process.env);
  } catch (err) {
    console.error('[security-preflight] secret file load failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  }
  const issues = evaluateProdSecurityConfig(process.env);
  if (issues.length === 0) {
    console.log('✓ 正式環境資安設定檢查通過（Phase 0 / SEC-02 / SEC-07 / SEC-11 / SEC-13 / SEC-16）');
    process.exit(0);
  }
  for (const issue of issues) {
    console.error(`[${issue.severity.toUpperCase()}] ${issue.code}: ${issue.message}`);
  }
  process.exit(1);
}
