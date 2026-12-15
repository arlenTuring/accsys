# ACCSYS 資安事件處理與金鑰輪替

`$DC` 指 `docker compose -f deploy/compose.prod.yml --env-file /etc/accsys/accsys.env`（在 `/opt/accsys` 執行）。

## 聯絡與責任（由公司填寫）

| 角色 | 負責人 | 備援 |
|---|---|---|
| 主機／Docker 管理員 | | |
| ACCSYS 系統管理員（app admin） | | |
| Google Workspace 管理員 | | |
| 決策者（是否停機、對外通報） | | |

## 通用原則

1. **先保全證據，再修復**。不要先重開機、刪容器或還原資料庫。
2. 證據：
   - `docker logs` 各容器輸出（`$DC logs --no-color > /root/incident-<日期>/compose.log`）；
   - `audit_events` 匯出（`accsys_backup` 唯讀）；
   - 主機 auth log 與 `docker events`；
   - 必要時加上 pgdata／attachments 的檔案系統快照。
3. 所有手動操作記錄時間、執行者、命令與結果。
4. 不在聊天或工單貼出密碼、token、私鑰。
5. `audit_events` 是 append-only（任何角色都不能 UPDATE／DELETE），可作為事後比對依據。

```bash
mkdir -m 0700 /root/incident-$(date +%Y%m%d)
$DC exec -T db psql -X -U postgres -d accsys -c "\copy (select * from audit_events where occurred_at > now() - interval '30 days' order by id) to stdout with csv header" > /root/incident-$(date +%Y%m%d)/audit.csv
```

## 情境處理

### 1. 強制登出所有 Session（全系統緊急登出）

```bash
$DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -c \
  "UPDATE app_sessions SET revoked_at = now(), revoked_reason = 'incident_logout_all' WHERE revoked_at IS NULL;"
```

每個請求皆會向 PostgreSQL 即時檢查 `app_sessions.revoked_at`（並受 7 天閒置逾時與 `created_at` 起算 30 天絕對上限保護），執行後全站立即生效。

### 2. 緊急關閉 QA 測試登入通道（R-02 / R-08）

1. 編輯 `/etc/accsys/accsys.env`，關閉 QA 登入並清空測試密碼與授權憑證：
   ```bash
   sed -i.bak \
     -e 's|^QA_TEST_LOGIN_ENABLED=.*|QA_TEST_LOGIN_ENABLED=false|' \
     -e 's|^QA_TEST_LOGIN_ALLOW_IN_PRODUCTION=.*|QA_TEST_LOGIN_ALLOW_IN_PRODUCTION=|' \
     -e 's|^QA_TEST_LOGIN_ALLOWED_IPS=.*|QA_TEST_LOGIN_ALLOWED_IPS=|' \
     -e 's|^QA_TEST_LOGIN_EXPIRES_AT=.*|QA_TEST_LOGIN_EXPIRES_AT=|' \
     -e 's|^QA_GM_PASSWORD=.*|QA_GM_PASSWORD=|' \
     -e 's|^QA_CHAIRMAN_PASSWORD=.*|QA_CHAIRMAN_PASSWORD=|' \
     /etc/accsys/accsys.env
   ```
2. 重新套用設定並撤銷所有無 Google OIDC `identity_id` 之 QA Session：
   ```bash
   $DC up -d --force-recreate app
   $DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -c \
     "UPDATE app_sessions SET revoked_at = now(), revoked_reason = 'qa_login_disabled' WHERE identity_id IS NULL AND revoked_at IS NULL;"
   ```
3. 執行正式資安預檢確認通過：
   ```bash
   $DC run --rm admin-cli scripts/verify-prod-security-config.ts
   ```

### 3. 撤銷全部員工 Google Drive OAuth Token（`employee_oauth_tokens`）

當懷疑員工個人 Drive OAuth 憑證表或憑證加密金鑰遭存取時，一次撤銷 Google 端授權並清空 `employee_oauth_tokens`：

```bash
# 1) 立即清空資料庫內所有加密 OAuth Token（阻斷任何後續存取）
$DC exec -T db psql -X -U postgres -d accsys -v ON_ERROR_STOP=1 -c \
  "TRUNCATE TABLE public.employee_oauth_tokens;"

# 2) 請 Google Workspace 管理員至 Google Admin Console -> 安全性 -> 存取權與資料控制項 -> API 控制項
#    對 ACCSYS OAuth Client ID 執行「撤銷全網域已核發之 OAuth Refresh Token」，強制所有需要專案助手者重新授權。
```

### 4. 輪替 `CREDENTIAL_ENCRYPTION_KEY`（含重新加密既有資料庫密文）

`CREDENTIAL_ENCRYPTION_KEY`（至少 32 字元，與 `SESSION_SECRET` 完全獨立）以 HKDF-SHA256 + AES-256-GCM 保護 `employee_oauth_tokens`、`system_email_settings`（Gmail 金鑰）、`web_push_vapid_keys` 與 `web_push_subscriptions`。

平滑無資料遺失輪替步驟：

```bash
# 1) 備份舊金鑰值作為 CREDENTIAL_ENCRYPTION_KEY_PREVIOUS，並產生全新 48-byte base64 金鑰寫入機密檔
OLD_KEY="$(cat /etc/accsys/secrets/credential_encryption_key)"
openssl rand -base64 48 | tr -d '\n' | install -m 0400 -o 10001 -g 10001 /dev/stdin /etc/accsys/secrets/credential_encryption_key

# 2) 以舊金鑰解密並用新金鑰重新加密資料庫中所有密文列
$DC run --rm -e CREDENTIAL_ENCRYPTION_KEY_PREVIOUS="$OLD_KEY" \
  admin-cli scripts/rotate-credential-encryption.ts --reencrypt-db
unset OLD_KEY

# 3) 重建 app 容器載入新金鑰，並執行正式環境資安檢查
$DC up -d --force-recreate app
$DC run --rm admin-cli scripts/verify-prod-security-config.ts
```

> 若懷疑舊 `CREDENTIAL_ENCRYPTION_KEY` 與資料庫備份同時外洩，除輪替加密金鑰外，**必須**同步執行「撤銷全部 `employee_oauth_tokens`」與「輪替 Gmail 寄件憑證」。

### 5. 輪替 `EMAIL_APPROVAL_SECRET` 與 `CAD_SHARE_SECRET`

兩把簽章金鑰皆至少 32 字元、與 `SESSION_SECRET` 完全分離（正式環境禁止退回 `SESSION_SECRET`）：

- **緊急立即失效輪替（懷疑金鑰外洩時）**：
  ```bash
  openssl rand -base64 48 | tr -d '\n' | install -m 0400 -o 10001 -g 10001 /dev/stdin /etc/accsys/secrets/email_approval_secret
  openssl rand -base64 48 | tr -d '\n' | install -m 0400 -o 10001 -g 10001 /dev/stdin /etc/accsys/secrets/cad_share_secret
  $DC up -d --force-recreate app
  $DC run --rm admin-cli scripts/verify-prod-security-config.ts
  ```
  舊郵件內的一鍵簽核連結與既有 CAD 分享連結會立即失效（簽核人登入系統網頁仍可正常簽核）。
- **定期平滑輪替（無外洩疑慮時）**：
  於輪替過渡期（7 天內）暫時於環境設定 `EMAIL_APPROVAL_SECRET_PREVIOUS`／`CAD_SHARE_SECRET_PREVIOUS` 保留上一版金鑰供舊連結驗章，7 天期滿後移除 `*_PREVIOUS`。

### 6. 輪替 Gmail 服務帳號／改用專用寄件信箱單一 OAuth 授權（R-06）

由於 Google Workspace「全網域委派（Domain-Wide Delegation）」在底層無法僅限制單一使用者，建議優先改用**專用寄件信箱單一 OAuth 2.0 授權**（`https://www.googleapis.com/auth/gmail.send`）：

1. **切換至單一信箱 OAuth（推薦，免全網域委派）**：
   - 以專用寄件信箱（`turing-drive_mis@turing-drive.com` 或 `no-reply@turing-drive.com`）在本機執行：
     ```bash
     GMAIL_SENDER_OAUTH_CLIENT_ID=<DesktopClientId> \
     GMAIL_SENDER_OAUTH_CLIENT_SECRET=<DesktopClientSecret> \
       npx tsx scripts/authorize-gmail-single-sender.ts
     ```
   - 將產出之 Refresh Token 與 Client Secret 寫入正式機 `/etc/accsys/secrets/gmail_sender_oauth_refresh_token` 與 `/etc/accsys/secrets/gmail_sender_oauth_client_secret`（權限 `0400`，擁有者 `10001:10001`）。
   - 於 Google Workspace Admin Console → `安全性 → 存取權與資料控制項 → API 控制項 → 管理全網域委派`，**移除**舊 Service Account Client ID。
2. **GCP IAM 停用並刪除舊 Service Account 金鑰**：
   - 前往 GCP Console → `IAM & Admin → Service Accounts → mail-sender-bot@... → Keys`（或執行 `gcloud iam service-accounts keys disable <KEY_ID> --iam-account=<SA_EMAIL>`），將舊金鑰停用並確認無誤後刪除。
   - 若仍使用 Service Account 模式，新金鑰僅可透過後台 `/admin/email-settings`（15 分鐘內重新驗證後自動以 AES-256-GCM 加密寫入 `system_email_settings`）或 Docker Secret `/run/secrets/gmail_service_account_json` 載入，**嚴禁**在專案目錄放置明文 `deploy/secrets/gmail-service-account.json`。

### 7. 單一員工帳號疑似被盜用

1. 到 `/admin/accounts`（需 15 分鐘內 Google 重新驗證）：停用該員工（立即失效所有 session 並自動撤銷其 `employee_oauth_tokens`）並撤銷 Google 綁定。這兩個動作都會寫入 `audit_events` 並自動發送安全告警通知所有系統管理員。
2. 請 Google Workspace 管理員重設該帳號密碼、撤銷其 OAuth token 與登入 session，並檢查 2SV。
3. 從 `audit_events` 或 `/admin/system-logs` 匯出該員工期間的操作，逐筆確認單據與簽核。
4. 確認後再重新啟用並核准綁定。

### 8. 資料庫密碼外洩（任一角色）

1. 產生新值並更新對應的機密檔（例如 `app_database_url`、`migrator_database_url`、`backup_db_password`）。
2. 在 DB 設定新密碼：`$DC exec db psql -X -U postgres -d accsys` → `\password accsys_app`。
3. 重新啟動使用該機密的服務：`$DC up -d --force-recreate app`。
4. 檢查期間是否有來自非 app 容器的連線（PostgreSQL log）。由於 db 沒有 published port，外洩密碼必須搭配主機或容器網路存取才能使用；若懷疑如此，視為主機入侵處理。

### 9. Google OAuth client secret 或 `session_secret` 外洩

- **Google OAuth client secret**：於 Google Cloud Console 為 OAuth client 新增 secret、更新 `/etc/accsys/secrets/google_client_secret`（`0400`），`$DC up -d --force-recreate app`，驗證登入正常後停用並刪除舊 secret。
- **`session_secret`**：更新 `/etc/accsys/secrets/session_secret`（至少 32 字元，`0400`），`$DC up -d --force-recreate app`（僅影響正在 OAuth 跳轉中的暫時登入狀態；若需強制登出既有連線請一併執行情境 1）。

### 10. 主機疑似遭入侵或掃描發現惡意附件

- **主機疑似遭入侵**：隔離網路 → 保全證據 → 從異地 `.age` 加密備份與離線私鑰在乾淨主機重建 → **重新產生全部機密檔**（DB 三角色、`session_secret`、`credential_encryption_key`、`email_approval_secret`、`cad_share_secret`、`accsys_license_secret`、Google OAuth secret、TLS 私鑰）→ 強制全部登出與撤銷 `employee_oauth_tokens`。
- **掃描發現惡意附件**：ClamAV 判定為 `infected` 或 `scan_failed` 的檔案不會提供下載；以 `select id, form_type, form_id, uploaded_by_employee_id, created_at from attachments where scan_status = 'infected'` 追查上傳帳號並保留證據。

## 定期輪替週期表

| 機密 | 週期 | 輪替方式與影響 |
|---|---|---|
| `CREDENTIAL_ENCRYPTION_KEY` | 每年或管理員異動 | 搭配 `CREDENTIAL_ENCRYPTION_KEY_PREVIOUS` 執行 `scripts/rotate-credential-encryption.ts --reencrypt-db`，無停機 |
| `EMAIL_APPROVAL_SECRET` | 每年或管理員異動 | 搭配 `EMAIL_APPROVAL_SECRET_PREVIOUS` 過渡 7 天，無停機 |
| `CAD_SHARE_SECRET` | 每年或管理員異動 | 搭配 `CAD_SHARE_SECRET_PREVIOUS` 過渡 7 天，無停機 |
| Gmail 專用寄件 OAuth / SA 金鑰 | 每年或管理員異動 | 重新授權單一寄件信箱 Refresh Token 並停用舊金鑰 |
| `session_secret` | 每年或人員異動 | 更新機密檔並重建 `app`，登入跳轉中使用者重按登入 |
| DB 角色密碼（app／migrator／backup） | 每年或人員異動 | 依序更新機密檔與 DB 密碼，重建容器 |
| Google OAuth client secret | 每年或管理員異動 | 先新增再停用舊 secret，無停機 |
| TLS 憑證 | 到期前 30 天 | 更新憑證後 `$DC exec proxy nginx -s reload` |
| 備份 `age` 金鑰對 | 每年或保管人異動 | 離線產生新 `age1...` 公鑰更新 `BACKUP_AGE_RECIPIENT`，舊私鑰離線保留至舊備份過期 |

管理員離職時，**當天**輪替其曾接觸的所有機密、撤銷主機 SSH 與 Docker 權限，並執行全站稽核檢查。

## 手冊演練紀錄（R-08）

- **2026-12-16 演練驗證**：於隔離 PostgreSQL 16 環境實測完成 ① `CREDENTIAL_ENCRYPTION_KEY` 新舊金鑰平滑重加密（`reencryptDatabaseCredentials` 涵蓋 `employee_oauth_tokens`、`system_email_settings`、`web_push_vapid_keys`、`web_push_subscriptions`）、② `EMAIL_APPROVAL_SECRET` / `CAD_SHARE_SECRET` 雙金鑰輪替與撤銷、③ `employee_oauth_tokens` 全表撤銷、④ `app_sessions` 全員強制登出、⑤ QA 登入緊急停用與 `verify-prod-security-config.ts` 攔截驗證，全數通過。
