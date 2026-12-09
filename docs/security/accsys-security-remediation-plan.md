# ACCSYS 資安檢視與修正計畫

- 文件版本：v1.0（2026-12-09）
- 檢視對象：`main` @ `31ff3f3`，另含工作目錄 16 項未提交變更（即時語音 `src/app/api/ai-chat/live/*` 等）
- 檢視方式：程式碼靜態檢視、設定與部署檔檢視、`npm audit`、Git 歷史密鑰掃描、GitHub 儲存庫設定查詢
- 本次只做檢視與規劃，**沒有修改任何程式碼或設定**

---

## 1. 總結

整體資安基礎做得不錯：登入流程、Session、CSP、檔案上傳掃毒、郵件簽核憑證與稽核紀錄都有正確設計（見第 2 章）。主要風險集中在四處：

1. **GitHub 儲存庫是公開的**：公司員工信箱、內部規章文件、部署方式與兩輪弱點報告都可被任何人讀取。
2. **高權限憑證以明文存在磁碟**：全員的 Google OAuth Token，以及可冒用任何員工寄信的 Gmail 服務帳號金鑰。
3. **正式相依套件有 2 個高風險弱點**（`exceljs`、`unzipper`）。
4. **幾個流程細節可被繞過**：郵件簽核略過版本檢查、示範用捷徑留在正式程式、QA 測試登入可在正式環境開啟。

| 嚴重度 | 數量 | 編號 |
|---|---:|---|
| 嚴重 | 1 | SEC-01 |
| 高 | 3 | SEC-02、SEC-03、SEC-04 |
| 中 | 6 | SEC-05～SEC-10 |
| 低 | 6 | SEC-11～SEC-16 |
| 注意事項 | 1 | SEC-17 |

嚴重度定義：嚴重＝已實際暴露或可直接造成重大損害；高＝一旦被利用可冒用身分或大量外洩；中＝需特定條件才能利用，或屬於縱深防禦缺口；低＝強化項目。

---

## 2. 已確認做得好的部分（維持即可）

| 面向 | 現況 | 依據 |
|---|---|---|
| 登入 | Google OIDC 使用 state、nonce、PKCE（S256） | `src/lib/auth/oidc.ts:58-91` |
| Session | `__Host-` Cookie、httpOnly、SameSite=Lax、HTTPS 時 Secure；有效期最多 12 小時；`SESSION_SECRET` 至少 32 字元 | `src/lib/auth/config.ts:33-124`、`src/lib/auth/http.ts:40-57` |
| 權限 | 每次請求從資料庫重算角色與權限（含複數角色），角色異動即時生效 | `src/lib/auth/sessions.ts:96-101` |
| 安全標頭 | CSP 每請求 nonce＋`strict-dynamic`、`frame-ancestors 'none'`、`object-src 'none'`、X-Frame-Options DENY、nosniff、COOP | `src/lib/security-headers.ts`、`src/proxy.ts` |
| 附件 | 正式環境強制 ClamAV（未設定即無法啟動上傳）、檔頭比對真實類型、下載頁獨立沙箱 CSP | `src/lib/attachments/scan.ts:15`、`validate.ts`、`src/proxy.ts:26` |
| 郵件簽核 | HMAC 簽章、7 天效期、須登入且登入者等於簽核人、GET 不寫入 | `src/lib/email/approval-token.ts`、`src/app/email-approval/actions.ts:79-134` |
| QA 測試登入 | 預設關閉、常數時間比對密碼、最短 10 字元、IP 限流、失敗寫稽核 | `src/lib/auth/qa-test-login.ts`、`src/app/auth/qa-login/route.ts` |
| 開發登入 | 只在本機 `next dev` 且明確開啟時可用，其餘回 404 | `src/app/auth/dev/route.ts:16-26` |
| 稽核 | 稽核表僅能新增（append-only） | `drizzle/0003_audit_append_only.sql` |
| 資料庫 | 應用程式帳號與 migration 帳號分離 | `db/roles.sql`、`.github/workflows/ci.yml:47-49` |
| 容器 | 以非 root 的 `node` 使用者執行，有健康檢查 | `Dockerfile:38,62,64` |
| 傳輸 | Nginx 僅允許 TLS 1.2／1.3，關閉 session tickets | `deploy/nginx/templates/accsys.conf.template:39-50` |
| 前端輸出 | AI 回覆以安全 Markdown 呈現，全站未使用 `dangerouslySetInnerHTML` | `src/app/tools/ai-chat/safe-markdown.tsx` |
| Git 歷史 | 掃描全部 231 個 commit，未發現真實密鑰（只有範例佔位字串） | `git log -p -G` 掃描 |
| GitHub | 已開啟 Secret scanning 與 Push protection | `gh api repos/arlenTuring/accsys` |

---

## 3. 發現的問題

### SEC-01｜嚴重｜GitHub 儲存庫為公開

- **現況**：`arlenTuring/accsys` 的 visibility 為 `PUBLIC`；`main` 未設分支保護；Dependabot 安全更新關閉。目前 0 個 fork。
- **已公開的內容**：
  - 33 個公司信箱（`@turing-drive.com`），分布在 `db/seed-local-dev.sql`、`docs/superpowers/*`、`docs/testing/*` 等檔案。
  - 內部規章與表單原檔：`reference/` 下的採購管理辦法、費用申請流程說明、請採驗費用申請單等 5 份。
  - 部署方式：`deploy/`、`start.sh`（GCP 主機部署流程、服務帳號檔名與路徑）。
  - 兩輪測試與修正報告，等於一份「曾經有哪些弱點、怎麼觸發」的清單。
  - 全部原始碼，含權限與簽核邏輯。
- **影響**：社交工程與釣魚可直接利用員工名單與內部流程；攻擊者可逐條比對弱點報告，找出尚未部署修正的環境。
- **修正**：見第 4 章第 0 階段。

### SEC-02｜高｜全員 Google OAuth Token 以明文存在應用程式目錄

- **現況**：使用者授權 Drive 後，access token 與 refresh token 寫入 `process.cwd()/.drive-oauth-tokens.json`。檔案未加密，權限為預設的 `0644`。
- **依據**：`src/lib/projects/drive-doc-writer.ts:14`（路徑）、`:57-80`（寫入）。
- **影響**：主機或備份被讀取時，可長期以每位員工身分存取其 Google Drive。refresh token 不會自然過期。
- **修正**：
  - 改存資料庫，以 AES-256-GCM 加密；金鑰放在 Secret Manager 或環境變數，不與資料同處。
  - 過渡期把檔案權限改為 `0600`，並排除在備份與映像檔之外。
  - 員工停用或撤銷綁定時，一併刪除 token 並向 Google 撤銷（revoke）。

### SEC-03｜高｜Gmail 服務帳號金鑰（全網域委派）以明文存放

- **現況**：
  - 寄信用服務帳號具全網域委派（domain-wide delegation），可用任何員工身分寄信（scope `gmail.send`，`subject` 依序嘗試多個帳號）。
  - 私鑰 JSON 存在 `deploy/secrets/gmail-service-account.json`，或後台上傳後寫入 `email-system-config.json`，權限 `0644`。
- **依據**：`src/lib/email/gmail-sender.ts:271-290`、`src/lib/email/config.ts:23,344,450`。
- **影響**：金鑰外洩等於可冒用公司任何人寄信（含董事長、總經理），是釣魚與詐騙的高價值目標。
- **修正**：
  - 在 Google Workspace 把委派限縮到專用寄件帳號。可行做法是改用獨立寄件信箱的 OAuth，或改用 Gmail API 搭配單一帳號的服務帳號。
  - 金鑰放 Secret Manager，或改用 Workload Identity 免金鑰；後台上傳改為只寫入加密儲存。
  - 定期輪替金鑰；在 Google Cloud 監控異常寄信量。

### SEC-04｜高｜正式相依套件有高風險弱點

- **現況**：`npm audit --omit=dev` 有 2 個 high（`exceljs`、`unzipper`）和 6 個 moderate；含開發套件時另有 1 個 critical（`cross-spawn`）。
- **影響**：`exceljs`、`unzipper` 用於處理使用者上傳的 Excel（財產匯入、預算匯入）。惡意檔案可能觸發弱點。目前已有 `src/lib/excel/zip-guard.ts` 做部分防護。
- **CI 影響**：CI 的 `npm audit --omit=dev --audit-level=high` 下次執行會失敗。
- **修正**：升級或替換套件；無法立即升級時，維持 zip-guard 並補上對應弱點的測試；開啟 Dependabot。

### SEC-05｜中｜郵件簽核會略過版本檢查

- **現況**：郵件簽核時，若單據目前版本號大於或等於信件內的版本，就改用目前版本送出簽核。
- **依據**：`src/app/email-approval/actions.ts` 約第 157-170 行（`effectiveVersion`）。
- **影響**：寄信後申請人補上的附件或修改，簽核人從信件按下準許時會一併核准，即使沒看過。系統內頁面已有「上傳附件會遞增版本、舊頁面不能核准」的保護，郵件路徑繞過了它。
- **修正**：版本不一致時拒絕並提示「單據已更新，請重新開啟」，或改為進入系統內確認頁。

### SEC-06｜中｜正式程式裡留有示範用捷徑

- **現況**：郵件簽核遇到 formId 以 `00000000-0000-4000-8000-00002026` 開頭的單據時，簽核人改查固定員工代碼 `0054`。接著不做任何寫入，直接回傳「已推進流程並發送通知」的成功訊息。
- **依據**：`src/app/email-approval/actions.ts:98-152`。
- **影響**：需要有效的簽章 token 才能觸發，被直接利用的機會低。但這是寫死在正式路徑的身分替換與假成功訊息，會誤導使用者與稽核。
- **修正**：移除，或限定 `NODE_ENV !== 'production'` 且受獨立旗標控制；示範資料改用正常流程。

### SEC-07｜中｜QA 測試登入可在正式環境開啟，限流可被繞過或濫用

- **現況**：
  - 只要設定 `QA_TEST_LOGIN_ENABLED=true` 和密碼，正式環境就會接受 QA 登入，取得總經理或董事長身分的 Session。這類 Session 沒有綁定 Google 身分，正式環境仍會接受（`src/lib/auth/sessions.ts:92-95`）。
  - 限流只依 IP。若未設定 `CLIENT_IP_HEADER`，所有人共用 `unknown` 這個額度（`src/lib/auth/http.ts:10-14`）：任何人都能用完額度讓 QA 登入失效；設定正確時，攻擊者也能換 IP 分散嘗試。
- **影響**：設定失誤時，等於在正式環境開一個高權限的密碼後門。
- **修正**：
  - 正式環境一律停用，或額外要求 IP 白名單與第二道確認。
  - 增加依帳號的限流與鎖定；QA 登入成功時通知系統管理員。
  - 部署檢查清單加入「`QA_TEST_LOGIN_ENABLED` 必須為 false」。

### SEC-08｜中｜17 個會寫入的 API 沒有檢查 Origin

- **現況**：專案已有 `isSameOriginRequest`（`src/lib/auth/http.ts:21`），但只用在登出與 QA 登入。以下 Cookie 驗證的 POST／PUT／PATCH 路由只依賴 SameSite=Lax：
  - `src/app/api/projects/coauthor`、`projects/drive-location`、`mcp/workspace`
  - `src/app/api/ai-chat/send`、`live/input`、`live/stream`、`file-edits`、`transcribe`、`staged-upload`
  - `src/app/api/tts/audio`、`tts/translate`、`teaching-ai`、`teaching-ai/tts`
  - `src/app/api/attachments/upload-sessions`、`[id]/complete`、`[id]/chunks/[index]`
  - `src/app/api/email-approval`
- **影響**：SameSite=Lax 已擋下大部分跨站請求。但同網域的其他子網域（例如未來的測試站或行銷站被入侵）仍可發出帶 Cookie 的請求。Server Actions 有 Next.js 內建的 Origin 檢查，這些自訂路由沒有。
- **修正**：在這些路由（或 `proxy.ts` 針對 `/api/*` 的非 GET 請求）統一套用 `isSameOriginRequest`。

### SEC-09｜中｜Drive 讀取在使用者沒有授權時會改用共用憑證

- **現況**：
  - `getDriveAccessToken` 找不到該使用者的 token 時，會改用環境變數的共用 refresh token（`GWS_DRIVE_REFRESH_TOKEN`），再不行就用主機的 Application Default Credentials（`src/lib/projects/live-drive-sync.ts:29-75`）。
  - `/api/projects/folder-children` 接受任意 `folderId`（`route.ts:23-39`）。
- **影響**：使用者可能透過共用身分列出自己沒有權限的資料夾內容。實際範圍取決於共用身分能存取什麼，需實測。
- **修正**：讀取一律只用使用者本人的 token；沒有就要求授權。`folderId` 必須屬於系統登錄的專案資料夾，並依專案的部門與角色限制過濾。

### SEC-10｜中｜內部文字送往非官方翻譯端點

- **現況**：語音朗讀與翻譯把內容送到 `translate.googleapis.com/translate_a/single?client=gtx`，偽造瀏覽器 User-Agent，沒有帳號、合約與資料處理條款。
- **依據**：`src/app/api/tts/translate/route.ts:21-29`、`src/app/api/tts/audio/route.ts:20-30`。
- **影響**：簽核內容、規章等內部資料流向沒有契約保障的服務，有法遵與資料外洩疑慮，服務也可能隨時被封鎖。
- **修正**：改用 Cloud Translation API 或既有的 Vertex AI（使用公司專案憑證），或至少在後台加開關並預設關閉。

### SEC-11｜低｜不同用途共用同一把簽章金鑰

- **現況**：
  - 郵件簽核 token 依序取 `EMAIL_APPROVAL_SECRET`、`SESSION_SECRET`、`NEXTAUTH_SECRET`。
  - CAD 分享連結依序取 `CAD_SHARE_SECRET`、`SESSION_SECRET`、`NEXTAUTH_SECRET`、`EMAIL_APPROVAL_SECRET`。
- **依據**：`src/lib/email/approval-token.ts:43-58`、`src/lib/cad-viewer/share-token.ts:36-52`。
- **影響**：一種 token 可能被拿去另一個用途驗證（token 混淆）；任何一個用途的金鑰外洩都會牽連其他用途。
- **修正**：正式環境要求每個用途使用獨立金鑰；簽章內容加用途前綴（例如 `email-approval:v1:`）。

### SEC-12｜低｜新的即時語音 API 缺少保護（尚未提交）

- **現況**：`src/app/api/ai-chat/live/input/route.ts` 有登入檢查，但沒有功能開關、Origin 檢查、內容大小上限與限流。同組的 `live/stream` 有檢查功能開關。
- **修正**：比照 `live/stream` 補功能開關與限流，並限制單次音訊大小。

### SEC-13｜低｜HSTS 預設關閉

- **現況**：`ENABLE_HSTS=true` 才會送出 HSTS（`src/lib/security-headers.ts:41-43`）。
- **修正**：正式網域與憑證確定後開啟；部署檢查清單加入此項。

### SEC-14｜低｜備份未加密，也還沒有異地備份

- **現況**：`deploy/backup/backup.sh` 只在本機保留 14 天，註解寫明「異地備份是另一個步驟」，沒有看到加密。
- **影響**：備份含全部單據、個資與（若照現況）明文憑證；主機損毀時也無法還原。
- **修正**：用 `age` 或 GPG 加密後送到異地（如另一個 GCP 專案的儲存空間）；定期執行 `restore-drill.sh` 還原演練並留紀錄。

### SEC-15｜低｜高成本 API 沒有限流

- **現況**：AI 對話有訊息限流，但語音轉寫（`ai-chat/transcribe`）、語音朗讀與翻譯（`tts/*`）、分段上傳（`attachments/upload-sessions/*`）沒有找到限流。
- **影響**：單一帳號可大量呼叫，造成雲端費用暴增或磁碟被塞滿。
- **修正**：使用既有的 `hitRateLimit`，依員工設定每分鐘與每日上限；上傳另設每人暫存容量上限。

### SEC-16｜低｜密鑰檔案權限過寬

- **現況**：開發機上 `.env.local`、`deploy/secrets/*.json`、`.drive-oauth-tokens.json` 權限都是 `0644`（同機其他使用者可讀）。這些檔案已在 `.gitignore`，未進版本控制。
- **修正**：改為 `0600`；正式環境改用 Secret Manager 或 systemd credentials 注入。

### SEC-17｜注意事項｜AI 提示注入

- **現況**：AI 助手與專案助手會讀取使用者上傳的檔案、規章、Google 文件內容，並能建立草稿或寫入 Google 文件。
- **風險**：文件裡藏的指令可能誘導 AI 寫入錯誤內容或洩漏其他對話內容。
- **建議**：所有會寫入的 AI 動作維持「使用者確認後才執行」；工具採白名單；補一組含惡意指令文件的測試案例。

---

## 4. 分階段執行步驟

### 第 0 階段：立即止血（當天）

| 步驟 | 動作 | 執行者 | 完成判定 |
|---|---|---|---|
| 0-1 | GitHub → Settings → General → Danger Zone → **Change visibility → Private** | 儲存庫擁有者 | `gh repo view arlenTuring/accsys --json visibility` 顯示 `PRIVATE` |
| 0-2 | 設定 `main` 分支保護：禁止 force push 與刪除、合併前需 CI 通過 | 儲存庫擁有者 | `gh api repos/arlenTuring/accsys/branches/main/protection` 不再回 404 |
| 0-3 | 開啟 Dependabot alerts 與 security updates | 儲存庫擁有者 | Settings → Code security 顯示已啟用 |
| 0-4 | 確認正式環境 `QA_TEST_LOGIN_ENABLED=false`、`ATTACHMENT_SCAN=clamav` | 維運 | 在主機上檢查環境設定 |
| 0-5 | 評估公開期間（2026-10-16 起）的影響：員工名單與內部規章視為已外洩，提醒同仁注意以內部流程為名的釣魚信 | 資安負責人／行政 | 已發布內部提醒 |

說明：Git 歷史掃描未發現真實密鑰，因此第 0 階段不需要緊急輪替金鑰。設為私有後，已被他人下載的副本無法收回，所以 0-5 仍要做。

### 第 1 階段：憑證與密鑰保護（1 週）

處理 SEC-02、SEC-03、SEC-11、SEC-16。

1. 所有密鑰檔改為 `0600`：
   ```bash
   chmod 600 .env.local deploy/secrets/*.json .drive-oauth-tokens.json
   ```
2. 在資料庫新增加密的使用者 OAuth token 表（AES-256-GCM，金鑰另外保管），把 `.drive-oauth-tokens.json` 的讀寫改到資料庫，再刪除舊檔。
3. 員工停用或撤銷綁定時，刪除 token 並呼叫 Google revoke。
4. Gmail 寄信：在 Google Workspace 限縮服務帳號委派，改為只能代表專用寄件信箱；金鑰改放 Secret Manager；完成後輪替舊金鑰。
5. 正式環境要求 `EMAIL_APPROVAL_SECRET`、`CAD_SHARE_SECRET` 各自獨立且不等於 `SESSION_SECRET`；簽章內容加用途前綴。
- **完成判定**：主機上找不到明文 refresh token 或私鑰檔；新舊金鑰輪替紀錄；單元測試涵蓋「用途 A 的 token 不能通過用途 B 驗證」。

### 第 2 階段：身分、存取與流程完整性（1～2 週）

處理 SEC-05、SEC-06、SEC-07、SEC-08、SEC-09、SEC-12。

1. 郵件簽核版本不一致時拒絕，改導向系統內確認頁（SEC-05）。
2. 移除郵件簽核的示範捷徑與寫死的員工代碼 `0054`（SEC-06）。
3. QA 測試登入：正式環境強制停用，或加上 IP 白名單；增加依帳號限流；登入成功通知管理員（SEC-07）。
4. 確認正式環境有設定 `CLIENT_IP_HEADER`，讓限流依真實 IP 計算（SEC-07）。
5. 在 `proxy.ts` 對 `/api/*` 的非 GET 請求統一檢查 Origin，郵件簽核 API 也包含在內（SEC-08）。
6. Drive 讀取移除共用憑證備援；`folderId` 必須屬於已登錄專案並依權限過濾（SEC-09）。
7. 即時語音 API 補功能開關、限流與大小上限，再提交（SEC-12）。
- **完成判定**：每一項都有對應的整合測試（例如「寄信後上傳附件，郵件簽核被拒」「跨站 Origin 的 POST 回 403」「沒有個人 token 時列資料夾回 401」）；CI 全綠。

### 第 3 階段：相依套件與供應鏈（1 週）

處理 SEC-04。

1. 升級或替換 `exceljs`、`unzipper`；升級後重跑財產匯入、預算匯入的整合測試。
2. 處理 `cross-spawn` 等開發套件弱點。
3. CI 保留 `npm audit --omit=dev --audit-level=high`，另加每週排程掃描。
4. 開啟 Dependabot 後，建立每週處理弱點更新的流程。
- **完成判定**：`npm audit --omit=dev` 沒有 high／critical；CI 通過。

### 第 4 階段：資料保護與 AI 安全（1～2 週）

處理 SEC-10、SEC-14、SEC-17。

1. 翻譯與朗讀改用 Cloud Translation API 或 Vertex AI（公司專案憑證）；改完前先在後台預設關閉（SEC-10）。
2. 備份加密後送異地，保留期限依公司規定；每月執行一次 `restore-drill.sh` 並記錄還原時間（SEC-14）。
3. AI 寫入動作全面確認「使用者確認後才執行」；建立提示注入測試文件並納入測試（SEC-17）。
4. 盤點系統內的個資欄位（姓名、信箱、身分證字號、銀行帳號等），確認畫面、匯出與日誌都只顯示必要內容。
- **完成判定**：網路監看沒有連往 `translate_a/single`；有最近一次還原演練紀錄；提示注入測試通過。

### 第 5 階段：監控、驗證與持續改善（持續進行）

處理 SEC-13、SEC-15，並建立長期機制。

1. 正式網域確定後設定 `ENABLE_HSTS=true`（SEC-13）。
2. 語音、翻譯、分段上傳加上依員工的限流與容量上限（SEC-15）。
3. 對高風險稽核事件設定告警：QA 登入、角色變更、功能授權變更、信箱設定變更、大量匯出。
4. 撰寫資安事件處理手冊：誰通報、如何撤銷 Session 與 token、如何輪替金鑰。
5. 每次大改版後，請外部或另一位工程師做一次滲透測試；把本文件的每一項做成資安回歸測試，納入第二輪測試計畫的 S03、S11、S12 情境。
- **完成判定**：告警實際觸發測試成功；事件處理手冊完成並演練一次。

### 時程總覽

| 階段 | 內容 | 建議時間 | 相依 |
|---|---|---|---|
| 0 | 儲存庫改私有、分支保護、正式環境設定確認 | 當天 | — |
| 1 | 憑證與密鑰保護 | 第 1 週 | 第 0 階段 |
| 2 | 身分、存取與流程完整性 | 第 2～3 週 | 第 0 階段（可與第 1 階段並行） |
| 3 | 相依套件與供應鏈 | 第 2 週 | — |
| 4 | 資料保護與 AI 安全 | 第 3～4 週 | 第 1 階段 |
| 5 | 監控、驗證與持續改善 | 第 4 週起持續 | 第 1～4 階段 |

---

## 5. 問題與階段對照

| 編號 | 嚴重度 | 標題 | 階段 |
|---|---|---|---|
| SEC-01 | 嚴重 | GitHub 儲存庫為公開 | 0 |
| SEC-02 | 高 | 全員 Google OAuth Token 明文存放 | 1 |
| SEC-03 | 高 | Gmail 服務帳號金鑰（全網域委派）明文存放 | 1 |
| SEC-04 | 高 | 正式相依套件高風險弱點 | 3 |
| SEC-05 | 中 | 郵件簽核略過版本檢查 | 2 |
| SEC-06 | 中 | 正式程式留有示範捷徑 | 2 |
| SEC-07 | 中 | QA 測試登入可在正式環境開啟、限流可被繞過或濫用 | 0、2 |
| SEC-08 | 中 | 17 個寫入 API 未檢查 Origin | 2 |
| SEC-09 | 中 | Drive 讀取改用共用憑證 | 2 |
| SEC-10 | 中 | 內部文字送往非官方翻譯端點 | 4 |
| SEC-11 | 低 | 不同用途共用簽章金鑰 | 1 |
| SEC-12 | 低 | 即時語音 API 缺少保護 | 2 |
| SEC-13 | 低 | HSTS 預設關閉 | 5 |
| SEC-14 | 低 | 備份未加密、無異地備份 | 4 |
| SEC-15 | 低 | 高成本 API 無限流 | 5 |
| SEC-16 | 低 | 密鑰檔案權限過寬 | 1 |
| SEC-17 | 注意 | AI 提示注入 | 4 |

---

## 6. 本次檢視的限制

- 只做程式碼與設定的靜態檢視，沒有對執行中的正式環境做滲透測試。
- SEC-09 的實際影響範圍，取決於共用 Drive 身分能存取哪些資料夾，需在測試環境實測。
- 沒有檢視 Google Workspace 與 GCP 主控台的實際設定（委派範圍、IAM、防火牆），第 1 階段執行前要另外確認。
- 41 個 Server Action 檔案與 33 個 API 路由已逐一檢查是否有登入與權限判斷（未發現缺少登入檢查的入口）；個別商業規則的越權情境，仍以第二輪測試計畫的 S03 案例實測為準。
