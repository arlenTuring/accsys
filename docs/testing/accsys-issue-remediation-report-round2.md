# ACCSYS 第二輪問題修正報告（三級嚴重度）

- **依據文件**：`docs/testing/accsys-feature-scenario-test-plan-round2.md`（第二輪六階段測試計畫，案例 `R2-0001`～`R2-0443`，共 443 案 100% 執行完畢）
- **前一輪報告**：`docs/testing/accsys-issue-remediation-report.md`（第一輪 `ISS-001`～`ISS-060` 修正報告）
- **問題來源**：第二輪第 1～6 階段實測登錄之 **31** 筆未結問題（`ISS-074`～`ISS-104`），並已完整併入第一輪 S13 回歸仍存在之 **4** 筆殘留項（`ISS-035` → `ISS-084`、`ISS-039` → `ISS-081`、`ISS-045` → `ISS-089`、`ISS-051` → `ISS-093`）
- **報告日期**：2026-12-08（嚴重等級 11 筆完成初修 + 二次複查 66 情境通過；中等等級 13 筆完成初修 + 二次複查加固 78 情境與 PostgreSQL 16 實庫驗收通過；輕微等級 7 筆完成初修 + 二次複查加固 42 情境與 PostgreSQL 16 實庫驗收通過，**全數 31 筆未結問題 100% 完成初修與二次深度複查閉環結案**）
- **狀態說明**：本報告依三級嚴重度（**嚴重**、**中等**、**輕微**）完成全數問題分級、明確發生情境、程式碼根因修復、二次深度複查（Re-Audit）跨模組加固與自動化／實庫情境驗收：
  1. **嚴重等級 11 筆（批次 B1、B2、B3，含第一輪 4 筆殘留項）**：已完成初修與二次深度複查（Re-Audit）全鏈路加固，累計 **66 個獨立測試情境** 與 PostgreSQL 16 實庫驗證 100% 通過（詳見 §2、§7、§8）。
  2. **中等等級 13 筆（批次 B4，`ISS-074、075、078、079、080、083、092、095、096、097、100、101、102`）**：已完成全數初修、資料庫結構遷移（`drizzle/0052_sprint2_medium_fixes.sql`）與**二次深度複查（Re-Audit）跨入口／競態／邊界加固**，累計 **78 個自動化情境** 搭配本機 PostgreSQL 16 實庫驗證 100% 通過（詳見 §3、§9、§10）。
  3. **輕微等級 7 筆（批次 B5，`ISS-076、086、087、088、090、091、099`）**：已完成全數初修與**二次深度複查（Re-Audit）相鄰頁面／包裝函式／功能開關連動／全站客戶端日期水合清零加固**（涵蓋 `recordOrgAudit` 等包裝函式真實實體類型與摘要內嵌代碼中文化、前台公告牆受眾 `Dept (N)`／`Members (N)` 與掃毒徽章中文化、舊版與升版前自訂資產異動單渲染中文化、功能開關停用時首頁與側邊欄待辦計數同步歸零、通知中心 Open Redirect 防護與按鈕 `try/finally` 錯誤復原及 WAI-ARIA `aria-describedby` 無重複字串關聯、全站 `'use client'` 元件零 `Intl.DateTimeFormat('zh-TW')`／`toLocaleString('zh-TW')` 守門、`0075` 汪怡伶舊信箱碰撞防護與多輪冪等自癒），初修 21 情境 + 二次複查 **21 個全新獨立測試情境（累計 42 個測試情境）** 搭配 PostgreSQL 16 實庫查詢、`npm run typecheck`、`eslint --max-warnings 0` 與全專案 Vitest 回歸（**126 檔 / 1,425 tests**）100% 通過（詳見 §4、§11、§12）。

---

## 1. 嚴重度分級定義（本報告三級）

| 等級 | 定義 | 對應原測試紀錄（四級） |
|---|---|---|
| **嚴重** | 資安漏洞／簽章偽造、機敏或基礎架構資訊外洩、功能授權關閉後後端 API／Server Action 仍可讀寫業務資料、越權建單、往來主檔無引用保護直接硬刪除、內控簽核流程缺關或關鍵撤回斷點 | 原「致命」（0 筆）＋原「嚴重」（9 筆）＋模組關閉後端讀寫破口（`ISS-094`、`ISS-098`） |
| **中等** | 主要業務或管理功能驗證／掃毒／並行鎖／稽核紀錄缺漏、主檔維護缺少編輯與停用介面、跨工具整合斷點，惟有替代操作路徑或需在特定條件下才觸發 | 多數原「一般」（13 筆） |
| **輕微** | 介面英文列舉值／稽核標籤未中文化、首頁卡片標題語意與清單不一致、React Hydration Mismatch 警告、本機開發測試人設種子設定缺漏，不阻斷正式核心業務運作 | 原「輕微」（5 筆）＋純介面翻譯／開發測試種子項（`ISS-087`、`ISS-099`） |

### 1.1 重新分級統計（共 31 筆實測未結問題）

| 等級 | 筆數 | 目前修復進度 | 問題編號 |
|---|---:|---|---|
| **嚴重** | **11** | **✅ 11 / 11 已修復＋二次複查加固（初修 33 + 複查 33 = 66 情境全數通過）** | ISS-077、081（併 ISS-039）、082、084（併 ISS-035）、085、089（併 ISS-045）、093（併 ISS-051）、094、098、103、104 |
| **中等** | **13** | **✅ 13 / 13 已修復＋二次複查加固（初修 39 + 複查 39 = 78 情境 + Migration 0052 實庫驗證全數通過）** | ISS-074、075、078、079、080、083、092、095、096、097、100、101、102 |
| **輕微** | **7** | **✅ 7 / 7 已修復＋二次複查加固（初修 21 + 複查 21 = 42 情境＋PostgreSQL 16 實庫驗證全數通過）** | ISS-076、086、087、088、090、091、099 |
| **合計** | **31** | **✅ 31 / 31 全數完成初修與二次複查結案（累計 186 個專案修復與複查情境通過，全站 126 檔 / 1,425 tests 通過）** | `ISS-074` ～ `ISS-104`（100% 覆蓋第二輪實測未結問題與第一輪 4 筆殘留項） |

### 1.2 第一輪殘留項與整備期靜態觀察項（`ISS-061`～`ISS-073`）對照說明

1. **第一輪回歸仍存在之 4 筆問題（已一對一併入本報告嚴重級追蹤，不重複計數）**：
   - `ISS-035`（簽核中第一關通過後單據頁無法撤回）→ 併入 **`ISS-084`（嚴重）**。
   - `ISS-039`（資產異動流程缺少總務關卡）→ 併入 **`ISS-081`（嚴重）**。
   - `ISS-045`（未受派員工可送出年度預算編列單）→ 併入 **`ISS-089`（嚴重）**。
   - `ISS-051`（AI 助手功能關閉後多個 Action／子 API 未攔截）→ 併入 **`ISS-093`（嚴重）**。
2. **第二輪計畫撰寫期靜態項（`ISS-061`～`ISS-073`）現況核銷**：
   - 已於 `709f9df`、`91c37c5` 或環境整備（5.1 `E01`～`E16` 及第一輪報告 §14.5）驗證解決：`ISS-061`（typecheck 0 errors）、`ISS-062`（`medium-severity.fix.test.ts` 已改呼叫正式業務函式）、`ISS-063`（整合測試 425 passed）、`ISS-064`（`localhost:3001` 開發伺服器已正常啟動服務）、`ISS-065`（migration 已納版控）、`ISS-066`（`eslint --max-warnings 0` 已達 0 errors / 0 warnings）、`ISS-067`（第二輪已完整留存 140 份實測證據於 `docs/testing/evidence/round2/`）、`ISS-068`～`ISS-073`（CI 與重跑清理皆已閉環）。

---

## 2. 嚴重問題（優先修復｜上線阻擋項，共 11 筆 — ✅ 已完成初修與二次深度複查加固，累計 66 情境驗收通過）

修復原則：優先封堵資安簽章偽造、未登入／非本人機敏資訊外洩、功能授權關閉時的後端 API／Server Action 繞過破口，再補齊越權建單攔截、往來供應商硬刪保護與簽核流程關卡／撤回主路徑。**本節 11 筆嚴重問題不僅完成 Sprint-1 初修（33 情境），更已完成二次深度複查（Re-Audit）全鏈路旁路排查與程式碼加固，每筆再新增 3 個獨立對抗／邊界複查測試情境（新增 33 個複查情境，合計 66 個自動化情境 + PostgreSQL 16 實庫驗證）100% 通過。**

### ISS-077｜郵件簽核 Token 驗簽無條件納入硬編碼公開金鑰 `FALLBACK_HMAC_KEY`，可偽造任意簽核 Token（✅ 已修復）
- **明確發生情境**：在伺服器已設定正式環境變數 `EMAIL_APPROVAL_SECRET` 或 `SESSION_SECRET` 的情況下，攻擊者或外部人員僅需讀取原始碼公開常數 `FALLBACK_HMAC_KEY`（`'accsys-turing-drive-email-approval-hmac-key-v1'`），自行組裝任意 `{ formType, formId, stepOrder, version, approverEmployeeId, exp }` JSON 並以該公開常數計算 HMAC-SHA256 簽章後，造訪 `/email-approval?token=<偽造Token>` 或呼叫驗簽函式，系統仍判定簽章合法通過（`ok: true`）。
- **觸發條件與根因定位**：`src/lib/email/approval-token.ts:16-27` 之 `getCandidateSigningSecrets()` 無條件將靜態常數 `FALLBACK_HMAC_KEY` 附加至候選密鑰陣列末端；`verifyEmailApprovalToken()` 逐一走訪候選密鑰驗簽時，只要匹配陣列中任一把金鑰（含公開常數）即放行。
- **為何嚴重**：郵件簽核 Token 的密碼學簽章邊界形同虛設；若再搭配 `ISS-085`（未檢查登入身分前即渲染單據摘要），攻擊者可離線偽造任意單據 ID 的合法 Token，免登入枚舉查閱全公司簽核單據明細。
- **關聯案例與證據**：`TC2-F39-S13`、`TC2-F22-S03`（`R2-0035`）／`TC2-F39-S13-regression.log`、`TC2-F39-S08-email-approval-guard.png`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/email/approval-token.ts`。
  - **修正方向**：徹底移除原始碼內所有硬編碼靜態預設密鑰常數；`getCandidateSigningSecrets()` 僅採納長度 `>= 16` 字元之正式環境密鑰（`EMAIL_APPROVAL_SECRET`、`SESSION_SECRET`、`NEXTAUTH_SECRET`）；非 `test` 環境下若未配置合法密鑰，簽發直接拋錯拒絕、驗簽直接回傳 `{ ok: false, reason: 'invalid_signature' }`；僅於 `NODE_ENV === 'test'` 且未注入密鑰時使用每次測試行程隨機產生之 256-bit 記憶體暫存金鑰 `randomBytes(32)`，彻底根絕透過原始碼離線偽造簽章之可能。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（正式環境未配置有效密鑰防呆）**：在 `NODE_ENV=production` 且未設定或密鑰長度不足（`< 16`）時，`createEmailApprovalToken` 拋錯拒絕簽發，且以舊版公開預設字串偽造之簽章呼叫 `verifyEmailApprovalToken` 嚴格回傳 `invalid_signature`（PASS）。
  2. **情境 2（舊公開金鑰偽造與 Payload 竄改攔截）**：正式環境已設定強密鑰時，以舊版預設金鑰離線簽署之 Token，或擷取合法簽章後竄改 `approverEmployeeId` 之 Token，經 `timingSafeEqual` 比對均回傳 `invalid_signature`（PASS）。
  3. **情境 3（合法密鑰簽發與逾期失效控管）**：以正式密鑰簽發之 Token 於有效期限內正常通過驗簽並還原完整 `payload`，一旦超過 `ttlMs` 立即以 `{ ok: false, reason: 'expired' }` 攔截（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：初修雖已拔除公開備援金鑰，但 `verifyEmailApprovalToken` 對 Payload 僅檢查 `typeof` 與 `!p.formId`，未嚴格驗證 `formId`／`approverEmployeeId` 必須為合法 UUID，亦未檢查 `stepOrder`／`version` 為 `>= 1` 之正整數與 `exp` 為有限安全數值（若直接將非 UUID 字串送入後續 PostgreSQL UUID 欄位查詢會觸發 `22P02` 例外；且 `createEmailApprovalToken` 未攔截 `NaN`／`<= 0` 之 `ttlMs`）。
  - **加固檔案與修正方向**：修改 `src/lib/email/approval-token.ts`，新增 `isValidTokenPayloadShape()` 強制校驗 UUID 格式、`Number.isInteger(stepOrder) && stepOrder >= 1`、`Number.isInteger(version) && version >= 1`、`Number.isFinite(exp)`，不符者一律於進入資料庫前以 `malformed` 攔截；並於 `createEmailApprovalToken` 補齊 `ttlMs > 0` 與有限時間戳邊界防護，同時確認多密鑰輪替（`EMAIL_APPROVAL_SECRET` 為主簽發金鑰、`SESSION_SECRET` 為輪替相容驗簽金鑰）運作嚴密。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（多密鑰平滑輪替與撤銷失效率）**：以舊密鑰（暫留於 `SESSION_SECRET`）簽發之在途 Token 於新增 `EMAIL_APPROVAL_SECRET` 後仍可平滑驗簽通過，且新簽發 Token 改採主密鑰；一旦舊密鑰自環境撤除即刻回傳 `invalid_signature`（PASS）。
  2. **複查情境 B（合法簽章但畸形 Payload 欄位深層防禦）**：即使持有合法 HMAC 簽章，只要 Payload 內含非 UUID 之 `formId`／`approverEmployeeId`、負數／浮點數 `stepOrder` 或 `version = 0`，驗簽層立即回傳 `malformed` 阻斷後續 SQL 查詢（PASS）。
  3. **複查情境 C（簽章長度變異、區段污染與非法 TTL 防護）**：針對超長／截斷簽章（防禦 `timingSafeEqual` 長度例外）、多段點號 Token（`a.b.c`）回傳安全錯誤碼，且 `ttlMs <= 0` 或 `NaN` 時於簽發端直接拋錯拒絕（PASS）。

### ISS-085｜郵件內簽核頁（`/email-approval`）於未登入或非原簽核人開啟轉寄連結時外洩單據機敏明細（✅ 已修復）
- **明確發生情境**：
  1. 主管收到簽核通知信後將信件轉寄給無關員工（如一般員工 `0046` 賴昭宇），或連結在未登入的無痕瀏覽器視窗中被開啟。
  2. 開啟 `/email-approval?token=...` 時，畫面雖提示「目前登入帳號與簽核人不符（或尚未登入）」並隱藏「準許簽核／簽核退回」按鈕（`ISS-036` 代簽動作已擋），但頁面下半部卻**完整渲染出該單據的申請人姓名、部門、申請總金額、事由說明與每一列採購／報支品項明細表格**。
- **觸發條件與根因定位**：`src/app/email-approval/page.tsx:97,130` 在核對目前 Session 登入者是否等於 `payload.approverEmployeeId` 之前，即無條件呼叫 `loadEmailApprovalDocumentSummary()` 查詢資料庫並將完整單據摘要傳入 `EmailApprovalClient`（第 240–325 行無條件渲染明細表）。
- **為何嚴重**：違反最小權限與機敏單據保密原則，任何取得轉寄信件連結者（甚至未登入外部訪客）皆可窺探薪資報支、採購底價或合約用印摘要。
- **關聯案例與證據**：`TC2-F22-S03`、`TC2-F22-S13`（`R2-0182`、`R2-0187`）／`TC2-F22-S03-ISS-085-ISS-086-email-approval-data-leak.png`、`TC2-F22-S13-ISS-036-mismatch-full.png`。
- **實際修正方向與程式變動**：
  - **新增／修改檔案**：新增 `src/lib/email/approval-view-access.ts`（`evaluateEmailApprovalViewAccess`、`buildEmailApprovalReturnLoginHref`），並重構 `src/app/email-approval/page.tsx`。
  - **修正方向**：建立「零外洩前置身分閘門（Zero-Leak Identity Gate）」——於執行任何單據資料表查詢（`loadEmailApprovalDocumentSummary`）之前，先完成 Token 驗簽、指定簽核人帳號有效性檢查與目前 Session 登入身分比對。未登入時僅渲染「請先登入以檢視並處理簽核單據」與保留完整 `returnTo` 參數之登入按鈕；已登入但 `sessionEmployee.id !== approver.id` 時僅渲染「目前登入身分與指定簽核人不符」與切換帳號提示，伺服器端完全不查詢亦不傳輸任何單據欄位。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（未登入無痕訪客點擊簽核連結）**：實測渲染 `EmailApprovalPage` RSC，`loadEmailApprovalDocumentSummary` 呼叫次數為 `0`，輸出畫面僅含登入引導且零單據金額／申請人字串外洩（PASS）。
  2. **情境 2（已登入其他員工開啟轉寄信件連結）**：當登入者（`0088`）非指定簽核人（`0012`）時，`evaluateEmailApprovalViewAccess` 判定 `identity_mismatch` 並阻擋單據載入，同時產生帶完整 `token` 與 `intent` 之切換登入連結（PASS）。
  3. **情境 3（指定簽核人本人登入 vs 簽核人帳號停用）**：指定簽核人本人且 `accessEnabled = true` 時放行載入單據；若該簽核人帳號已被停用（`accessEnabled = false`），立即以 `approver_invalid` 拒絕存取（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) 未登入訪客開啟 `/email-approval` 時，登入提示文字仍顯示指定簽核人真實姓名（`此簽核連結僅限指定簽核人「${approver.name}」本人檢視與操作`），且在 `submitEmailApprovalDecision` Action 中先查簽核人帳號狀態才檢查 `getCurrentEmployee()`，使匿名呼叫者可藉錯誤訊息探測特定員工姓名或停用狀態；(2) `buildEmailApprovalReturnLoginHref` 直接拼接查詢字串，對異常字元之 `token`／`intent`／`reason` 缺少白名單淨化。
  - **加固檔案與修正方向**：修改 `src/app/email-approval/page.tsx`、`src/app/email-approval/actions.ts`、`src/lib/email/approval-view-access.ts`：(1) 未登入畫面改為零姓名揭露之通用提示「此簽核連結僅限指定簽核人本人登入後檢視與處理」；(2) `submitEmailApprovalDecision` 將 `getCurrentEmployee()` 移至查詢簽核人資料表之前，並將身分不符錯誤訊息統一脫敏（不再回顯目標簽核人真實姓名）；(3) `buildEmailApprovalReturnLoginHref` 改以 `URLSearchParams` 與嚴格白名單校驗 `token`（`[A-Za-z0-9_-]+.[A-Za-z0-9_-]+`）、`intent`（`approve`｜`return`）與 `reason`。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（未登入訪客零姓名外洩）**：未登入狀態渲染 `EmailApprovalPage` 時，不僅不查詢單據摘要，輸出頁面亦完全不含指定簽核人真實姓名（PASS）。
  2. **複查情境 B（郵件簽核 Server Action 前置身分攔截與錯誤訊息脫敏）**：未登入呼叫 `submitEmailApprovalDecision` 於觸碰資料庫前即拒絕；非本人登入代簽時拒絕執行且回傳訊息不洩漏原簽核人姓名（PASS）。
  3. **複查情境 C（登入跳轉 `returnTo` 參數白名單淨化防注入）**：傳入夾帶 `<script>`、雙引號或非法 `intent`／`reason` 字串時，`buildEmailApprovalReturnLoginHref` 自動剔除非法參數並安全編碼（PASS）。

### ISS-103｜`GET / POST /api/teaching-ai` 列入免登入公開路徑且無功能開關與速率限制，外洩 GCP 組態並可匿名消耗 Vertex AI（✅ 已修復）
- **明確發生情境**：系統管理員於 `/admin/feature-flags` 將 `ai_chat`、`global_floating_assistant` 與 `tools_workspace` 全部關閉，且在**完全未登入（不帶任何 Cookie）**的外部環境執行 `curl http://localhost:3001/api/teaching-ai`（或發送跨域 `POST` 請求）：伺服器仍回傳 `HTTP 200 OK`（含 `Access-Control-Allow-Origin: *`），直接暴露伺服器端 Google Cloud `projectId`、Vertex `location` 與目前啟用之 Gemini 模型名稱；若發送 `POST` 更可直接以伺服器憑證呼叫 Vertex AI 與 TTS 產生推論費用。
- **觸發條件與根因定位**：`src/lib/auth/public-paths.ts:8` 將 `pathname.startsWith('/api/teaching-ai')` 列為免登入公開路徑；`src/app/api/teaching-ai/route.ts` 既未呼叫 `getCurrentEmployee()` 驗證登入、未呼叫 `getFeatureFlags()` 檢查功能授權，亦無速率限制且開放全域 `*` CORS。
- **為何嚴重**：未授權外部訪客可探測內部雲端基礎架構資訊並無限制盜刷企業 Vertex AI 配額。
- **關聯案例與證據**：`TC2-F33-S11`（`R2-0416`）／`TC2-P6-S11-feature-flags-and-resilience.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/auth/public-paths.ts`、`src/app/api/teaching-ai/route.ts`。
  - **修正方向**：自 `isPublicPath()` 移除 `/api/teaching-ai` 免登入白名單；移除 `OPTIONS` 與全域 `Access-Control-Allow-Origin: *` 跨域標頭；於 `GET` 與 `POST` 強制依序執行 (1) `getCurrentEmployee()` Session 驗證（未登入回 `401`）、(2) `getSystemFeatureFlags()` 檢查 `flags.ai_chat`（關閉時回 `403 feature_disabled`）、(3) `hitRateLimit` 員工級速率限制（超額回 `429 rate_limited`）；並將 `GET` 回應脫敏，移除 `projectId` 與 `location` 雲端基礎架構資訊。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（公開路徑移除與匿名存取封鎖）**：驗證 `isPublicPath('/api/teaching-ai') === false`，未登入呼叫 `GET` 與 `POST` 均回傳 `401 unauthorized` 且不含任何 `*` CORS 標頭（PASS）。
  2. **情境 2（功能授權關閉攔截）**：已登入員工於 `ai_chat = false` 時發送 `POST /api/teaching-ai`，立即回傳 `403 { ok: false, error: 'feature_disabled' }`，不觸發任何 Vertex AI 呼叫（PASS）。
  3. **情境 3（雲端組態脫敏與速率限制）**：已登入且 `ai_chat = true` 時，`GET` 回應完全不含 GCP `projectId` 與 `location`；連續請求觸發限流門檻時立即回傳 `429 rate_limited`（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：初修封堵了主路由 `/api/teaching-ai`，但深度複查子路由 `src/app/api/teaching-ai/tts/route.ts` 發現其仍殘留四項重大破口：(1) `GET` 與 `POST` 完全未呼叫 `getCurrentEmployee()` 驗證登入，亦未檢查 `flags.ai_chat` 與速率限制；(2) 仍保留 `OPTIONS` 與全域 `Access-Control-Allow-Origin: *`；(3) 竟在 API Route 內透過 `spawn('bash', ...)` 動態啟動本機 Python Hanako 伺服器；(4) 雲端 TTS 失敗時直接將原始 `err.message`（可能含 GCP `projectId`）拼入 `500` JSON 回傳。
  - **加固檔案與修正方向**：重構 `src/app/api/teaching-ai/tts/route.ts`——新增 `authorizeTeachingAiTtsRequest()` 於 `GET`/`POST` 強制執行 Session 登入驗證（`401`）、`flags.ai_chat` 功能開關檢查（`403`）與 `hitRateLimit` 限流（`429`）；移除 `OPTIONS` 與所有 `*` CORS 標頭；拔除 `spawn` 子行程啟動邏輯（改為安全唯讀健康探測）；並將上游例外訊息統一遮罩為通用中文提示，徹底阻絕 GCP `projectId` 外洩。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（語音子路由 `/api/teaching-ai/tts` 匿名存取封鎖與 CORS 移除）**：未登入呼叫 `GET` 與 `POST /api/teaching-ai/tts` 一律回傳 `401 unauthorized`，且回應標頭無 `Access-Control-Allow-Origin: *`（PASS）。
  2. **複查情境 B（`ai_chat` 關閉攔截與高頻請求限流）**：已登入但 `ai_chat = false` 時呼叫 `/api/teaching-ai/tts` 立即回傳 `403 feature_disabled`；`ai_chat = true` 但超過速率限制時立即回傳 `429 rate_limited`（PASS）。
  3. **複查情境 C（上游雲端 TTS 例外之 GCP `projectId` 遮罩防護）**：模擬 Vertex 憑證拋出含機敏 `projectId` 之錯誤，驗證 `500` 回應內文完全遮罩不含任何專案 ID 或內部路徑（PASS）。

### ISS-104｜關閉採購、費用、用印、預算與資產模組後，多數表單／業務／簽核 Server Actions 未攔截仍可讀寫資料庫（✅ 已修復）
- **明確發生情境**：管理員於 `/admin/feature-flags` 關閉 `procurement_module`、`expense_claim_module`、`seal_request_module`、`budget_management_platform` 或 `asset_management_module` 其中任一模組後：
  1. 員工從瀏覽器開啟該模組頁面雖會被導向 `/feature-blocked`，且新送自訂表單 `submitCustomForm` 會被擋下；
  2. 但若使用者在模組關閉前已停留在已開啟的分頁、由簽核中心操作，或直接對後端發送 Server Action POST 請求（例如呼叫舊版採購／驗收／費用／差旅／用印／資產異動 Actions、用印工作台 `seal-fulfillment/actions.ts`、預算 `budget/actions.ts`、財產與清點 `assets/actions.ts`／`inventory-actions.ts`，或自訂表單簽核／退回／撤回 `approveCustomFormStep`／`returnCustomFormStep`／`withdrawCustomForm`），後端均未檢查功能授權開關，直接執行資料庫寫入與狀態變更。
- **觸發條件與根因定位**：全專案目前僅 `announcements/actions.ts`、`regulations/actions.ts`、`surveys/actions.ts` 以及 `custom-forms/actions.ts` 內的 `submitCustomForm`／`resubmitCustomForm` 有呼叫 `checkFeatureEnabled*`；其餘上述業務模組 Server Actions 皆漏接功能授權守衛。
- **為何嚴重**：功能授權關閉僅守住頁面路由與部分送單入口，未達「頁面、RSC、API、Server Action 全鏈路攔截」之授權管控要求。
- **關聯案例與證據**：`TC2-F11-S11`～`TC2-F19-S11`、`TC2-F25-S11`、`TC2-F27-S11`～`TC2-F29-S11`、`TC2-F42-S11`（`R2-0333`、`0337`、`0341`、`0345`、`0349`、`0353`、`0357`、`0361`、`0365`、`0385`、`0392`、`0396`、`0400`、`0441`）／`TC2-P6-S11-feature-flags-and-resilience.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：
    - 旗標解析核心：`src/lib/feature-flags/definitions.ts`（補齊 `unified-expense-claim` 映射）、`src/lib/feature-flags/assert-path.ts`（新增由 `submissionId` 反查表單定義與分類旗標之 `checkFeatureEnabledForCustomSubmission`，並強化 `checkFeatureEnabledForFormKey` 動態查詢自訂表單分類）。
    - 自訂表單與草稿／附件：`src/lib/custom-forms/actions.ts`（`submitCustomForm`、`reviseCustomForm`、`approveCustomFormStep`、`returnCustomFormStep`、`setCustomFormFinanceCell`、`withdrawCustomForm` 全數接入旗標守衛）、`src/lib/form-drafts/actions.ts`、`src/lib/attachments/actions.ts`。
    - 專責業務模組與舊版表單 Actions：`src/lib/seal-fulfillment/actions.ts`、`src/lib/assets/actions.ts`、`src/lib/assets/fields/actions.ts`、`src/lib/budget-codes/actions.ts`、`src/lib/projects/actions.ts`、`src/app/budget-codes/supplier-actions.ts`、`src/lib/purchase-requests/actions.ts`、`src/lib/purchase-orders/actions.ts`、`src/lib/acceptances/actions.ts`、`src/lib/expense-requests/actions.ts`、`src/lib/travel-expenses/actions.ts`、`src/lib/expense-claims/actions.ts`、`src/lib/contract-seals/actions.ts`、`src/lib/general-seals/actions.ts`、`src/lib/invoice-seals/actions.ts`、`src/lib/asset-transfers/actions.ts`。
  - **修正方向**：實現「頁面路由 + API + Server Action 全鏈路一致攔截」，凡對應業務模組功能開關關閉時，無論從新送單、草稿暫存、附件異動、簽核核准／退回／撤回或主檔維護 Action 呼叫，後端一律在寫入前阻擋並回傳授權關閉錯誤。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（採購與費用報支模組關閉）**：關閉 `procurement_module` 與 `expense_claim_module` 時，呼叫自訂表單 `submitCustomForm('purchase-request')`、`submitCustomForm('expense-claim')` 與舊版 `createPurchaseRequest` 全數以 `forbidden` 拒絕寫入（PASS）。
  2. **情境 2（用印、資產與預算模組關閉）**：關閉 `seal_request_module`、`asset_management_module`、`budget_management_platform` 時，呼叫用印工作台 `executeStampAndDeliverAction`、資產主檔 `upsertAsset` 與供應商 `deleteSupplierAction` 全數攔截（PASS）。
  3. **情境 3（草稿暫存與在途簽核推進攔截）**：關閉 `procurement_module` 時，呼叫 `saveFormDraftAction({ formKey: 'purchase-order' })` 與自訂表單簽核 `approveCustomFormStep(submissionId)`（經 `submissionId` 反查為採購分類）均同步拒絕執行（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：跨入口追蹤時發現 3 條「繞過主模組 Action 仍可操作已關閉業務模組資料」的旁路：(1) 當 `email_inline_approval = true` 但目標單據所屬業務模組（如 `procurement_module` 或 `expense_claim_module`）已關閉時，仍可透過 `/email-approval` 檢視並執行 `submitEmailApprovalDecision` 簽核推進；(2) `confirmAttachDespiteReminderAction`（忽略發票提醒強制綁定附件）漏接業務模組旗標守衛；(3) 附件 REST API（`POST /api/attachments/upload-sessions`、`GET/DELETE /api/attachments/[id]`、`GET /api/attachments/[id]/preview`）未反查目標單據所屬業務模組旗標，模組關閉後仍可上傳、預覽與刪除該模組單據附件。
  - **加固檔案與修正方向**：於 `src/lib/feature-flags/assert-path.ts` 新增通用 `checkFeatureEnabledForFormTarget(formType, formId)` 與 `checkFeatureEnabledForAttachmentId(attachmentId)`（支援舊版表單與 `custom` 單據動態反查模組旗標）；並全面接入 `src/app/email-approval/page.tsx`、`src/app/email-approval/actions.ts`、`src/lib/attachments/actions-confirm.ts`、`src/app/api/attachments/upload-sessions/route.ts`、`src/app/api/attachments/[id]/route.ts` 與 `src/app/api/attachments/[id]/preview/route.ts`。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（跨模組郵件簽核旁路攔截）**：當 `email_inline_approval = true` 但 `procurement_module = false` 時，持合法請購單簽核 Token 呼叫 `submitEmailApprovalDecision` 立即遭模組守衛攔截，不進入工作流簽核（PASS）。
  2. **複查情境 B（附件強制綁定 Action 與上傳工作階段 API 攔截）**：當 `expense_claim_module = false` 時，對費用單呼叫 `confirmAttachDespiteReminderAction` 與 `POST /api/attachments/upload-sessions` 均立即回傳授權關閉／`403`（PASS）。
  3. **複查情境 C（附件下載、線上 PDF 預覽與刪除 API 攔截）**：當 `procurement_module = false` 時，針對自訂請購單附件呼叫 `GET /api/attachments/[id]`、`GET /api/attachments/[id]/preview` 與 `DELETE /api/attachments/[id]` 均经反查旗標後回傳 `403`（PASS）。

### ISS-093（併第一輪殘留 ISS-051）｜關閉 AI 助手／懸浮小幫手後，`ai-chat/actions.ts` 全部 Server Actions 與多個 `/api/ai-chat/*` 子路由未攔截（✅ 已修復）
- **明確發生情境**：管理員於 `/admin/feature-flags` 關閉 `ai_chat`（或同時關閉 `global_floating_assistant`）後：
  1. 瀏覽 `/tools/ai-chat` 會導向 `/feature-blocked`，呼叫 `POST /api/ai-chat/turn-stream` 會回傳 `403`；
  2. 但已開啟分頁或直接呼叫 `src/lib/ai-chat/actions.ts` 的 10 個 Server Actions（如 `listConversationsAction`、`openConversationAction`、`renameConversationAction`、`archiveConversationAction`、`listMyDraftsAction`、`deleteDraftAction` 等），或呼叫 `POST /api/ai-chat/stage-image`、`POST /api/ai-chat/speech-to-text`、`GET /api/ai-chat/attachments/[id]`、`POST /api/ai-chat/attachments/[id]/replace`、`GET /api/ai-chat/approved-pdf`、`GET /api/ai-chat/status`，仍全部回傳 `200` 並正常讀寫資料庫、上傳暫存圖片或呼叫語音轉寫服務。
- **觸發條件與根因定位**：第一輪修復 `ISS-051` 時僅在頁面與 `turn-stream` 拆離旗標，漏在 `src/lib/ai-chat/actions.ts`（匯出函式僅呼叫 `getCurrentEmployee()`）與 `/api/ai-chat/*` 子路由補上 `ai_chat`／`global_floating_assistant` 旗標守衛。
- **為何嚴重**：關閉 AI 模組後仍可上傳檔案、消耗語音轉寫資源並異動 AI 對話與草稿資料。
- **關聯案例與證據**：`TC2-F33-S03`、`TC2-F33-S11`、`TC2-F33-S13`、`TC2-F34-S03`、`TC2-F34-S11`、`TC2-F34-S13`（`R2-0272`、`0276`、`0279`、`0280`、`0416`、`0420`）／`TC2-F33-ai-chat-verification.log`、`TC2-F34-floating-assistant-verification.log`、`TC2-P6-S11-feature-flags-and-resilience.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/feature-flags/assert-path.ts`（新增 `checkAiAssistantFeatureEnabled(source)`）、`src/lib/ai-chat/actions.ts`（全部 40 個匯出 Server Actions 100% 接入 `checkAiAssistantFeatureEnabled`）、`src/lib/ai-chat/actions-staged-invoice.ts`、全部 7 個 `/api/ai-chat/*` 子路由（`send`、`transcribe`、`staged-upload`、`staged/[id]`、`file-edits`、`draft-files/[draftId]/[fileId]`、`approved-snapshots/[id]`），並於 `src/lib/form-drafts/actions.ts` 與 `src/app/applications/drafts/applications-draft-library.tsx` 新增 `listApplicationsDraftLibraryAction`，確保雙 AI 旗標全關時 `/applications/drafts` 一般表單草稿庫仍可獨立正常運作、不觸發 AI 草稿查詢。
  - **修正方向**：統一以 `checkAiAssistantFeatureEnabled(source)` 管控：指定 `source === 'page'` 驗證 `flags.ai_chat`，指定 `source === 'floating'` 驗證 `flags.global_floating_assistant`；共用 Actions 與 `/api/ai-chat/*` 子路由在兩項 AI 旗標皆關閉時一律回傳授權關閉錯誤／`HTTP 403`，任一開啟時則放行對應共用能力。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（雙 AI 旗標關閉時 Server Actions 全數攔截）**：當 `ai_chat = false` 且 `global_floating_assistant = false` 時，呼叫 `createConversationAction`、`listConversationsAction`、`listDraftLibraryAction` 等均立即回傳 `{ ok: false, error: '此功能目前未納入授權或已由管理員關閉。' }`（PASS）。
  2. **情境 2（雙 AI 旗標關閉時語音轉寫與暫存上傳子 API 攔截）**：呼叫 `POST /api/ai-chat/transcribe` 與 `POST /api/ai-chat/staged-upload` 均立即回傳 `HTTP 403`（PASS）。
  3. **情境 3（單獨開啟懸浮小幫手時共用守衛相容性）**：當 `ai_chat = false` 但 `global_floating_assistant = true` 時，`checkAiAssistantFeatureEnabled()` 回傳 `{ ok: true }`，確保懸浮小幫手可獨立運作而不受獨立頁面開關誤傷（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) AI 對話朗讀與多語翻譯所依賴的共用端點 `POST /api/tts/translate` 與 `POST /api/tts/audio` 完全未檢查任何 AI／專案助手功能開關，即使三個 AI 相關開關（`ai_chat`、`global_floating_assistant`、`project_assistant`）全數關閉仍可呼叫消耗雲端翻譯與語音資源；(2) `/api/ai-chat/transcribe`、`/api/ai-chat/staged-upload` 與 `/api/ai-chat/file-edits` 初修僅呼叫無參數 `checkAiAssistantFeatureEnabled()`（雙旗標 OR），若管理員關閉 `ai_chat`（僅保留懸浮小幫手）但客戶端明確標記 `source=page`（或 `x-ai-source: page`）請求時，未能按來源精準攔截。
  - **加固檔案與修正方向**：修改 `src/app/api/tts/translate/route.ts`、`src/app/api/tts/audio/route.ts`（支援依 `source` 參數精準檢查 `ai_chat`／`global_floating_assistant`／`project_assistant`，未帶 `source` 時要求三者至少其一開啟，否則回傳 `403 feature_disabled`），並升級 `src/app/api/ai-chat/transcribe/route.ts`、`src/app/api/ai-chat/staged-upload/route.ts`、`src/app/api/ai-chat/file-edits/route.ts` 支援從 Query、Header（`x-ai-source`）與請求表單／JSON `source` 欄位執行來源級精準授權攔截。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（AI 全開關關閉時 `/api/tts/translate` 與 `/api/tts/audio` 攔截）**：當 `ai_chat`、`global_floating_assistant`、`project_assistant` 全數關閉時，兩支 TTS API 均立即回傳 `403 feature_disabled`（PASS）。
  2. **複查情境 B（來源感知 `source=page` vs `source=floating` 精準分流）**：當 `ai_chat = false` 且 `global_floating_assistant = true` 時，帶 `source=page` 呼叫 `/api/ai-chat/transcribe`、`/api/ai-chat/staged-upload`、`/api/ai-chat/file-edits` 一律回 `403`，而帶 `source=floating` 則正常通過授權守衛（PASS）。
  3. **複查情境 C（反向分流 `ai_chat = true` 且 `global_floating_assistant = false`）**：懸浮小幫手關閉時，帶 `source=floating` 呼叫 `/api/tts/translate` 與 `/api/ai-chat/file-edits` 均精準回傳 `403` 攔截（PASS）。

### ISS-094｜關閉 `project_assistant` 功能授權後，`PATCH /api/projects/coauthor` 段落復原端點漏檢開關仍可寫入 Google 文件（✅ 已修復）
- **明確發生情境**：管理員於 `/admin/feature-flags` 關閉 `project_assistant` 模組後，員工或已停留於專案助手畫面的分頁點擊「復原此段修改」發送 `PATCH /api/projects/coauthor` 請求，伺服器未回傳 `403`，仍直接使用使用者的 Google OAuth 憑證對雲端 Google Docs 執行段落覆寫復原。
- **觸發條件與根因定位**：`src/app/api/projects/coauthor/route.ts` 之 `GET`、`POST`、`PUT` 皆已檢查 `if (!flags.project_assistant)` 並回 `403`，唯獨第 537 行 `export async function PATCH(request: Request)` 漏寫 `getFeatureFlags()` 檢查。
- **為何嚴重**：與 `ISS-052` 同屬模組關閉後的外部雲端文件寫入破口。
- **關聯案例與證據**：`TC2-F35-S11`、`TC2-F35-S13`（`R2-0287`、`R2-0424`）／`TC2-F35-project-assistant-verification.log`、`TC2-P6-S11-feature-flags-and-resilience.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/app/api/projects/coauthor/route.ts`。
  - **修正方向**：於 `PATCH` 處理器完成登入身分檢核後、解析請求或存取 Google Docs OAuth 之前，強制呼叫 `getSystemFeatureFlags()` 驗證 `featureFlags.project_assistant`，關閉時立即回傳 `HTTP 403 { error: 'feature_disabled' }`，與同路由 `GET`／`POST`／`PUT` 完全對齊。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（已登入但 `project_assistant` 關閉）**：發送 `PATCH /api/projects/coauthor` 立即回傳 `403 feature_disabled`，不觸發任何 Google Docs API 寫入（PASS）。
  2. **情境 2（未登入訪客存取）**：即使 `project_assistant = true`，未登入呼叫 `PATCH /api/projects/coauthor` 仍優先回傳 `401 unauthorized`（PASS）。
  3. **情境 3（已登入且 `project_assistant` 開啟）**：正常通過功能授權守衛進入業務參數驗證（缺少 `driveFileId` 時回傳 `400 missing_file_id`）（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：橫向複查專案助手（Project Assistant / Google Workspace 整合）周邊路由時，發現 `src/app/api/mcp/workspace/route.ts`（GWS MCP Workspace 工具呼叫與狀態端點）存在嚴重破口：(1) `GET` 與 `POST` 均未強制要求員工登入（匿名訪客亦可呼叫）；(2) 完全未檢查 `flags.project_assistant` 功能開關，且 `resolveFeatureFlagForPath` 未將 `/api/mcp/workspace` 映射至 `project_assistant`；(3) `resolveDriveWriteAccessToken()` 未帶 `currentUserOnly: true`，在未綁定個人 OAuth 時可能回退借用伺服器環境或他人 Google 寫入權杖。
  - **加固檔案與修正方向**：修改 `src/app/api/mcp/workspace/route.ts` 與 `src/lib/feature-flags/definitions.ts`——將 `/api/mcp/workspace` 納入 `project_assistant` 路徑映射；於 `GET` 與 `POST` 最前端強制驗證 `getCurrentEmployee()`（未登入回 `401`）與 `flags.project_assistant`（關閉回 `403 feature_disabled`）；並將 `resolveDriveWriteAccessToken` 鎖定為 `{ currentUserOnly: true }`，嚴禁跨帳號或匿名憑證回退。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（GWS MCP `/api/mcp/workspace` 匿名存取封鎖）**：未登入呼叫 `GET` 與 `POST /api/mcp/workspace` 均立即回傳 `401 unauthorized`（PASS）。
  2. **複查情境 B（`project_assistant` 關閉時 MCP 端點與路徑解析雙重攔截）**：驗證 `resolveFeatureFlagForPath('/api/mcp/workspace') === 'project_assistant'`，且已登入員工於 `project_assistant = false` 時呼叫 `GET`／`POST /api/mcp/workspace` 均回傳 `403`（PASS）。
  3. **複查情境 C（專案助手全動作 `GET/POST/PUT/PATCH /api/projects/coauthor` 一致性封鎖）**：`project_assistant = false` 時對 `/api/projects/coauthor` 四種 HTTP 方法逐一驗證皆回傳 `403` 且 `Cache-Control: private, no-store`（PASS）。

### ISS-098｜關閉 `seal_request_module` 功能授權後，`GET /api/attachments/[id]/stamped` 漏檢開關仍可查詢下載已用印 PDF（✅ 已修復）
- **明確發生情境**：管理員於 `/admin/feature-flags` 關閉 `seal_request_module`（用印模組）後，呼叫 `/api/seal-editions/[fileId]` 會被正確攔截回傳 `403`；但直接開啟或請求已蓋印附件端點 `GET /api/attachments/[id]/stamped` 時，伺服器未檢查功能開關，仍查詢資料庫即時合成並回傳 `200 application/pdf` 已用印檔案。
- **觸發條件與根因定位**：`src/app/api/attachments/[id]/stamped/route.ts:4-13` 直接呼叫 `buildStampedAttachmentPdf(id)`，未呼叫 `getFeatureFlags()` 檢查 `flags.seal_request_module`（`resolveFeatureFlagForPath` 亦未涵蓋該動態子路徑並於 route handler 執行攔截）。
- **為何嚴重**：與第一輪 `ISS-011` 同屬用印模組關閉後的檔案下載破口，違反模組關閉時應全面封鎖用印產出物存取之規格。
- **關聯案例與證據**：`TC2-F42-S11`（`R2-0441`）／`TC2-P6-S11-feature-flags-and-resilience.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/app/api/attachments/[id]/stamped/route.ts`。
  - **修正方向**：於 `GET` 入口最前端先呼叫 `getSystemFeatureFlags()` 檢查 `featureFlags.seal_request_module`，若為 `false` 立即回傳 `HTTP 403 { error: 'feature_disabled' }` 並不執行 `buildStampedAttachmentPdf` PDF 合成。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（`seal_request_module` 關閉攔截）**：請求 `GET /api/attachments/att-1/stamped` 立即回傳 `403 feature_disabled`，且 `buildStampedAttachmentPdf` 呼叫次數為 `0`（PASS）。
  2. **情境 2（模組開啟但無權限或附件不存在）**：`seal_request_module = true` 時正常轉交 `buildStampedAttachmentPdf`，對不存在之附件回傳 `404`（PASS）。
  3. **情境 3（模組開啟且已完成合法用印）**：正常回傳 `200 application/pdf` 二進位串流與正確 UTF-8 `Content-Disposition` 檔名標頭（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：複查電子用印相關 Server Actions 時，發現 `src/lib/signatures/actions.ts` 中負責讀取與儲存附件印鑑定位設定之 `getAttachmentSealPlacementAction` 與 `saveAttachmentSealPlacementAction` 漏接 `seal_request_module` 功能開關守衛，導致用印模組關閉後仍可透過 Server Action 讀寫 `attachment_seal_placements` 印章座標。
  - **加固檔案與修正方向**：修改 `src/lib/signatures/actions.ts`，於 `getAttachmentSealPlacementAction` 與 `saveAttachmentSealPlacementAction` 最前端接入 `checkFeatureFlagEnabled('seal_request_module')`，關閉時回傳型別一致之 `{ ok: false, error }`（確保前端 `AttachmentSealPlacerModal` 安全顯示錯誤訊息而不發生空指標例外）。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（用印模組關閉時附件印鑑定位讀寫 Action 雙向攔截）**：`seal_request_module = false` 時呼叫 `getAttachmentSealPlacementAction` 與 `saveAttachmentSealPlacementAction` 均回傳 `{ ok: false }`，底層服務呼叫次數為 `0`（PASS）。
  2. **複查情境 B（用印模組關閉時正式版次 `/api/seal-editions/[fileId]` 與用印單原始附件 `/api/attachments/[id]` 同步封鎖）**：驗證兩處檔案端點於 `seal_request_module = false` 時皆回傳 `403` 與 `no-store` 標頭（PASS）。
  3. **複查情境 C（用印模組開啟但未登入訪客存取 `/api/attachments/[id]/stamped`）**：驗證未觸碰任何資料庫查詢即回傳 `401` 與 `Cache-Control: private, no-store`，不洩漏附件存在與否（PASS）。

### ISS-089（併第一輪殘留 ISS-045）｜未受財會派發之員工可經草稿參數或直接呼叫 `submitCustomForm('budget-request')` 越權送出年度預算編列單（✅ 已修復）
- **明確發生情境**：一般員工（如 `0017` 阮振瑋，從未收到財會派發之 `budget_dispatch` 年度預算填報任務）：
  1. 直接在網址列輸入 `/f/budget-request/new` 時雖會被前端頁面導回 `/my-tasks/budget`；
  2. 但只要先呼叫 `saveFormDraft` 建立一筆 `budget-request` 草稿再開啟 `/f/budget-request/new?draft=<草稿ID>`（此時 `matchedDraft` 為真，繞過前端導頁），或直接呼叫 `submitCustomForm('budget-request', formData)` Server Action，後端即直接通過權限檢查並建立正式簽核中的「年度預算編列單」。
- **觸發條件與根因定位**：`src/app/f/[key]/new/page.tsx:66-83` 僅在 `!matchedDraft` 時於頁面層檢查 `budget_dispatch` 通知；而後端 `src/lib/custom-forms/service.ts:312` `createSubmission` 與 `src/lib/form-drafts/service.ts` 僅檢查表單 `visibility`（`BUDGET_REQUEST_FORM` 未限制角色，對所有在職員工回傳 `canFile = true`），完全未驗證申請人是否擁有該年度／範圍之有效預算派發資格。
- **為何嚴重**：預算填報派發管控可從草稿與 Action 層輕易繞過，產生未授權之正式年度預算簽核單據。
- **關聯案例與證據**：`TC2-F26-S03`、`TC2-F26-S13`（`R2-0223`、`R2-0229`）／`TC2-F26-S13-unassigned-budget-blocked.png`、`TC2-F25-F26-budget-platform-and-request.log`。
- **實際修正方向與程式變動**：
  - **新增／修改檔案**：新增共用派發資格檢查模組 `src/lib/budget-codes/dispatch-authz.ts`（`hasBudgetDispatchTask`、`isBudgetRequestFormKey`）；同步修改 `src/app/f/[key]/new/page.tsx`、`src/lib/custom-forms/service.ts`、`src/lib/form-drafts/service.ts`、`src/lib/ai-chat/drafts.ts`。
  - **修正方向**：
    1. 移除 `src/app/f/[key]/new/page.tsx` 中 `!matchedDraft` 豁免漏洞——即使 URL 帶 `?draft=<id>`，只要登入者無 `budget_dispatch` 派發紀錄即一律導回 `/my-tasks/budget`；
    2. 後端全入口封堵：於 `createSubmission`（正式送單）、`saveFormDraftForOwner`（一般草稿暫存）、`duplicateFormDraftForOwner`（複製舊草稿）及 AI 助手 `resolvePublishedForm`（AI 建立預算單草稿）全面檢查 `hasBudgetDispatchTask`，未獲財會派發者一律回傳權限不足錯誤並清理資料庫歷史殘留無派發草稿。
- **三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫驗證 PASS）**：
  1. **情境 1（未獲派發員工暫存預算草稿攔截）**：無 `budget_dispatch` 通知之員工呼叫 `saveFormDraftForOwner({ formKey: 'budget-request' })` 遭拒絕並回傳明確派發提示；於本機 PostgreSQL 16 實庫以未受派員工（`0019` 呂京霖）實測草稿與 `createSubmission` 直送均回傳 `forbidden`（PASS）。
  2. **情境 2（歷史殘留草稿複製與 AI 建稿繞過封鎖）**：未獲派發員工即使持有舊草稿 ID，呼叫 `duplicateFormDraftForOwner` 與 AI `resolvePublishedForm('budget-request')` 均回傳 `null` 阻擋（PASS）。
  3. **情境 3（已獲財會派發員工正常填報）**：擁有 `budget_dispatch` 通知紀錄之受派員工通過 `hasBudgetDispatchTask` 驗證，可正常暫存草稿並送出年度預算編列單（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：深入追蹤代填與退回重送生命週期發現 2 處進階旁路：(1) 已獲派發之員工建立 AI 預算草稿後，若呼叫 `patchApplicationDraft` 將草稿 JSON 內的 `applicantEmployeeId` 竄改為另一名「未獲財會派發」的員工（或未獲派發員工修改歷史殘留之 AI 預算草稿），原本 `patchApplicationDraft` 未重驗派發資格；(2) `reviseSubmission`（第 1 關前修改 `update` 或退回後重新送出 `resubmit`）未再次確認 `form.applicantEmployeeId` 具備 `budget_dispatch` 派發資格。
  - **加固檔案與修正方向**：修改 `src/lib/ai-chat/drafts.ts`（於 `patchApplicationDraft` 針對 `budget-request` 同時強制驗證 `ownerEmployeeId` 與 `nextData.applicantEmployeeId` 之 `hasBudgetDispatchTask`，未通過立即拋出 `budget_dispatch_required`）與 `src/lib/custom-forms/service.ts`（於 `reviseSubmission` 交易內補驗 `hasBudgetDispatchTask(form.applicantEmployeeId, tx)`，未受派者以 `forbidden` 阻擋）。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（AI 預算草稿竄改代填申請人 `applicantEmployeeId` 旁路攔截）**：已受派員工呼叫 `patchApplicationDraft` 將 `applicantEmployeeId` 改為未受派員工時，立即拋出 `budget_dispatch_required` 拒絕寫入（PASS）。
  2. **複查情境 B（未受派員工修改歷史殘留 AI 預算草稿攔截）**：未受派員工呼叫 `patchApplicationDraft` 修改 `budget-request` 草稿時立即遭阻擋（PASS）。
  3. **複查情境 C（未受派申請人呼叫 `reviseSubmission` 修改／退回重送攔截）**：於交易內檢出申請人無 `budget_dispatch` 紀錄時立即回傳 `{ ok: false, code: 'forbidden' }`（PASS）。

### ISS-081（併第一輪殘留 ISS-039）｜自訂表單「資產異動申請單」生效中第 2 版流程快照缺少總務（`general_affairs`）審核關卡（✅ 已修復）
- **明確發生情境**：
  1. 管理員於 `/admin/org/simulator` 選擇「資產異動申請單（目前生效：第 2 版）」進行流程模擬；或
  2. 一般員工（`0017` 阮振瑋）於 `/f/asset-transfer/new` 填寫保管人異動（移轉予 `0009` 許雲茹）並正式送出單據 `20261207AT0001`；
  3. 系統實際產生的簽核關卡僅有 **3 關**（第 1 關：申請單位主管 → 第 2 關：新保管人 → 第 3 關：新保管人部門主管），第 3 關核准即直接結案改寫財產保管人，**全程缺少內控規定必經的「總務（`general_affairs`）」審核關卡**。
- **觸發條件與根因定位**：雖然程式碼種子常數 `ASSET_TRANSFER_FLOW` 與 migration `0050` 已補建 `general_affairs` 職務類別並綁定人員（`0075` 汪怡伶），但資料庫 `form_definitions`／`form_definition_versions` 中已發佈生效的 `asset-transfer` 第 2 版 JSON 快照建立於補建之前，從未透過 migration 或表單發佈腳本升版為包含 `job_role: 'general_affairs'` 節點的新版本。
- **為何嚴重**：資產保管移轉、借出與報廢繞過總務單位內控審核即直接生效改帳。
- **關聯案例與證據**：`TC2-F06-S06`、`TC2-F19-S01`、`TC2-F19-S13`（`R2-0060`、`0158`、`0166`）／`TC2-F06-S06-ISS-081-asset-transfer-missing-ga.png`、`TC2-F19-S13-ISS-039-081-missing-ga-live.png`、`TC2-F19-S13-ISS-039-081-steps.png`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/custom-forms/queries.ts`（新增冪等自動升版函式 `ensureAssetTransferPublished(actorId)` 並串入表單定義載入流程）、`scripts/verify-severe-issues-live-db.ts`。
  - **修正方向**：於 `ensureAssetTransferPublished(actorId)` 檢查資料庫中 `asset-transfer` 目前 `published_version_id` 對應之 `flow` JSON 快照；凡偵測到缺少 `general_affairs` 或 `disposal_general_affairs` 節點者，自動於交易內建立包含完整總務審核節點之新 `form_definition_versions` 並更新 `published_version_id`（既有歷史單據綁定舊版 `form_definition_version_id` 不受破壞），且已於本機 PostgreSQL 16 實庫完成線上定義同步驗證。
- **三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫驗證 PASS）**：
  1. **情境 1（一般保管人異動 `custodian_change` 簽核鏈解析）**：驗證 `resolveFlow` 依序產生 4 關：`original_manager` → `new_custodian` → `new_manager` → `general_affairs`（`汪怡伶`）（PASS）。
  2. **情境 2（處分類資產異動如報廢 `scrap`／出售 `sell` 簽核鏈解析）**：驗證 `resolveFlow` 於新舊單位主管後強制排入 `disposal_general_affairs`（總務審核），通過後再送 `disposal_general_manager`（總經理）（PASS）。
  3. **情境 3（舊版缺少總務關之資料庫快照自動偵測升版）**：模擬舊版無 `general_affairs` 快照呼叫 `ensureAssetTransferPublished`，驗證自動發佈新版快照寫入 `general_affairs` 與 `disposal_general_affairs`，並於 PostgreSQL 16 實庫驗證生效版本已完整包含雙總務節點（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) 若系統管理員於伺服器啟動後從未開啟過 `/f/asset-transfer/new`，而是**第一個直接進入 `/admin/org/simulator`（組織流程模擬器）或 `/admin/forms`（表單設計列表）**，原本 `getSimulatorData()` 與 `getFormBuilderList()` 未先觸發 `ensureAssetTransferPublished()`，在全新未升版資料庫上第一次打開模擬器仍可能讀到舊版快照；(2) 若 `form_definitions` 曾留有管理員在升版前暫存卻未發佈的舊版 `draft_flow`（不含 `general_affairs`），日後進入表單設計器再次發佈時恐將舊版無總務流程重新覆蓋上線。
  - **加固檔案與修正方向**：修改 `src/lib/admin/org/queries.ts`（於 `getSimulatorData()` 查詢表單清單前呼叫 `ensureAssetTransferPublished(employee.id)`）、`src/lib/form-builder/queries.ts`（於 `getFormBuilderList()` 前置呼叫 `ensureAssetTransferPublished`）以及 `src/lib/custom-forms/queries.ts`（當 `ensureAssetTransferPublished` 偵測到 `form_definitions.draftFlow` 仍為缺少總務關之過期草稿時，自動將 `draftSchema`／`draftFlow` 清空同步至最新正式版）。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（流程模擬器 `getSimulatorData()` 自動觸發總務關升版）**：管理員直接開啟 `/admin/org/simulator` 時自動執行 `ensureAssetTransferPublished`，回傳表單定義必含 `general_affairs` 節點（PASS）。
  2. **複查情境 B（過期無總務關之 `draftFlow` 自動清理防倒退）**：當已發佈版本為新版但 `form_definitions.draftFlow` 殘留無 `general_affairs` 之舊草稿時，`ensureAssetTransferPublished` 自動清空過期草稿避免誤發佈覆蓋（PASS）。
  3. **複查情境 C（多異動分支全路徑驗證：三方保管人移轉 vs 外部借出 `lend` vs 複合移轉＋報廢）**：驗證三方移轉依序排入 `other_custodian → other_manager → general_affairs`；外部借出 `lend` 與複合報廢 `['custodian_change', 'scrap']` 均必經 `disposal_general_affairs` 再送 `disposal_general_manager`（PASS）。

### ISS-082｜已被單據往來引用之供應商（如「中華電信」）無引用檢查與停用保護，點擊刪除即直接硬刪除主檔（✅ 已修復）
- **明確發生情境**：管理員或財會人員開啟 `/budget-codes?tab=projects` 並切換至「🏭 供應商主檔」頁籤，對已經在多筆歷史採購單、費用單與自訂表單中使用過的往來廠商（例如「中華電信」）點擊「刪除」並按確認：系統未阻擋亦未提示改為停用，直接執行 `DELETE FROM suppliers` 將該筆供應商主檔永久硬刪除。
- **觸發條件與根因定位**：舊版採購單多以文字欄位 `purchase_orders.supplier_name` 紀錄廠商（`supplier_id` 為 `NULL`），而遷移後之自訂表單（採購單、驗收單、付款單）則將供應商 UUID／名稱存於 `form_submissions.data` JSONB 內，皆無 PostgreSQL 外鍵約束；`src/lib/suppliers/service.ts` 之 `deleteSupplier` 僅依賴資料庫 FK `catch` 錯誤，未在應用程式層查詢舊表與 JSONB 單據／草稿是否已引用該供應商。
- **為何嚴重**：往來廠商主檔被無預警硬刪除後，歷史採購與付款單據喪失主檔關聯（統編、匯款與聯絡資訊斷鏈）。
- **關聯案例與證據**：`TC2-F10-S05`（`R2-0083`）／`TC2-F10-S05-referenced-supplier-deleted-bug.png`、`TC2-F10-S02-S03-S13.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/suppliers/service.ts`。
  - **修正方向**：於 `deleteSupplier` 資料庫交易內先以 `SELECT ... FOR UPDATE` 鎖定目標供應商列，接著以單一整合查詢跨 6 大來源執行引用掃描：(1) `purchase_orders`（比對 `supplier_id` 或名稱相符之 `supplier_name`）、(2) `acceptances`、(3) `expense_requests`、(4) `form_submissions.data`（透過 PostgreSQL 原生 `jsonb_path_exists(data, '$.** ? (@ == $id)')` 遞迴檢索任意層級欄位與表格明細列之供應商 UUID）、(5) `form_drafts.data`、(6) `ai_application_drafts.data`（未放棄草稿）。只要任一來源引用筆數 `> 0`，立即中止刪除並回傳清楚中文錯誤（列明各來源引用筆數）。
- **三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫驗證 PASS）**：
  1. **情境 1（已被新版電子簽核單據 `form_submissions.data` JSONB 引用）**：呼叫 `deleteSupplier` 時完全不執行 `DELETE`，回傳「無法刪除供應商『台灣精密零件股份有限公司』：已有關聯資料引用（電子簽核單據 2 筆）」（PASS）。
  2. **情境 2（已被舊版採購單或暫存草稿 `form_drafts.data` 引用）**：同時檢出採購單與表單草稿引用並拒絕硬刪；另於本機 PostgreSQL 16 實庫建立暫存供應商與含 `supplierId` 之 JSONB 草稿，實測 `jsonb_path_exists` 精準檢出 `1` 筆引用（PASS）。
  3. **情境 3（完全無單據與草稿引用之獨立供應商）**：確認 6 大來源均為 `0` 筆引用時，正常完成刪除並寫入 `supplier.deleted` 稽核日誌（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) 實務表單（如「中華電信股份有限公司」簡稱「中華電信」、統編 `96979933`）於自訂費用單、採購明細或舊版 `expense_requests.account_name`（匯款戶名）中，經常僅儲存供應商**簡稱 `shortName`**、**統一編號 `taxId`** 或**匯款戶名**而非完整全銜或 UUID，初修 JSONPath 僅比對 `@ == $id || @ == $name` 可能漏檢簡稱／統編引用；(2) `ai_application_drafts` 初修排除 `status = 'abandoned'` 雖合理，但也應完整涵蓋 `submitted` 歷史紀錄；(3) `upsertSupplier` 更新分支對傳入非 UUID 之 `input.id` 未先做 `isUuid` 格式防呆。
  - **加固檔案與修正方向**：修改 `src/lib/suppliers/service.ts`——於 `upsertSupplier` 補上 `isUuid(input.id)` 前置檢核；於 `deleteSupplier` 將引用掃描全面擴充為同時比對 `id`、`name`、`trim(name)`、`shortName`（非空時）與 `taxId`（非空時），涵蓋 `expense_requests.account_name` 以及 PostgreSQL 16 `jsonb_path_exists(data, '$.** ? (@ == $id || @ == $name || @ == $trimmedName || ($short != "" && @ == $short) || ($tax != "" && @ == $tax))')`，並於本機 PostgreSQL 16 實庫驗證巢狀 JSONB 簡稱與統編檢索通過。
- **複查新三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫複查 PASS）**：
  1. **複查情境 A（單據 JSONB 僅以簡稱 `shortName` 或統編 `taxId` 引用供應商）**：如單據明細僅填「中華電信」或統編 `96979933` 時，`deleteSupplier` 精準檢出引用筆數並阻擋硬刪，且於本機 PostgreSQL 16 實庫驗證巢狀陣列檢出 `2` 筆引用（PASS）。
  2. **複查情境 B（舊版費用請款單以匯款戶名 `account_name` 及 AI 歷史草稿引用）**：`deleteSupplier` 同步檢出 `費用請款單` 與 `AI 填單草稿` 引用並拒絕刪除（PASS）。
  3. **複查情境 C（`upsertSupplier` 傳入非 UUID `id` 邊界防呆）**：優雅回傳 `{ ok: false, error: '找不到此供應商' }` 且不觸發 PostgreSQL `22P02` UUID 轉型錯誤（PASS）。

### ISS-084（併第一輪殘留 ISS-035）｜自訂表單明細頁（`/f/[key]/[id]`）與舊版請購頁於第 1 關通過後隱藏「撤回申請單」按鈕（✅ 已修復）
- **明確發生情境**：申請人（如 `0017` 阮振瑋）送出多關卡表單（如出差旅費報支單 `20261207TR0001` 或請購單），在第 1 關部門主管（`0053` 楊為任）核准通過、單據進入第 2 關財會／總經理待簽核（狀態仍為簽核中 `pending_approval`）時，申請人發現金額填錯，點入單據明細頁 `/f/travel-expense/[id]` 欲撤回重填，卻發現**單據頁頂部完全沒有「撤回申請單」按鈕**（即使單據被退回處於 `returned` 狀態時亦不顯示撤回鈕）。
- **觸發條件與根因定位**：第一輪修復 `ISS-035` 時雖已將後端 `src/lib/custom-forms/service.ts:619` `withdrawSubmission` 放寬為簽核中全程可撤回，但前端單據明細頁 `src/app/f/[key]/[id]/page.tsx:313` 仍寫 `{detail.canEdit && <WithdrawButton ... />}`；而 `src/lib/custom-forms/queries.ts:1179` 定義 `canEdit` 僅在「第 1 關尚未做出任何簽核決定前」才為 `true`（舊版 `/requests/[id]/page.tsx` 等亦誤綁 `canSelfEdit` 與舊版 `tx.ts` 第 1 關限制），導致第 1 關一過按鈕即消失。
- **為何嚴重**：使用者在單據主明細頁無法執行在途撤回，第一輪嚴重問題 `ISS-035` 於主要操作介面仍未閉環。
- **關聯案例與證據**：`TC2-F20-S05`、`TC2-F20-S13`、`TC2-F11`～`F19-S05`（`R2-0089`、`0140`、`0170`、`0174`）／`TC2-F20-S13-ISS-035-ISS-084-withdraw-hidden-after-stage1.png`、`TC2-F17-S05-withdraw-hidden-step2.png`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/custom-forms/queries.ts`、`src/app/f/[key]/[id]/page.tsx`、`src/lib/workflow/tx.ts`、`src/app/seal-requests/seal-detail-parts.tsx` 以及全部舊版單據明細頁（`src/app/requests/[id]/page.tsx`、`src/app/purchase-orders/[id]/page.tsx`、`src/app/acceptances/[id]/page.tsx`、`src/app/expense-requests/[id]/page.tsx`、`src/app/expense-claims/[edition]/[id]/page.tsx`、`src/app/asset-transfers/[id]/page.tsx`、`src/app/travel-expenses/[id]/page.tsx`）。
  - **修正方向**：將「直接修改欄位（`canEdit`／`canSelfEdit`：限第 1 關未簽核前）」與「撤回申請單（`canWithdraw`：申請人或填單人於 `status === 'pending_approval' || status === 'returned'` 全程可撤回，直至最終核准結案前）」徹底解耦；同步將舊版工作流引擎 `withdrawForm`（`src/lib/workflow/tx.ts`）放寬為在途全程與退回待改皆可撤回，並於撤回時自動將該單未讀待簽通知標記為已讀清除。
- **三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫驗證 PASS）**：
  1. **情境 1（第 1 關已核准推進至第 2 關 `currentStepOrder = 2` 在途撤回）**：申請人呼叫 `withdrawForm` 成功將單據狀態更新為 `withdrawn`、版次遞增，並自動將未讀簽核通知標記已讀（PASS）。
  2. **情境 2（詳情頁權限解耦：`canSelfEdit` vs `canWithdraw`）**：於第 1 關已核准（`currentStepOrder = 2`）及退回（`returned`）兩種狀態下，驗證 `canSelfEdit === false`（禁止直接竄改已簽過欄位），但 `canWithdraw === true`（單據頁正常顯示「撤回申請單」按鈕）（PASS）。
  3. **情境 3（已結案 `approved` 或非申請人越權撤回攔截）**：單據全數核准結案後 `canWithdraw === false` 且後端拒絕撤回；非申請人嘗試撤回在途單據時亦嚴格拋錯攔截（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：初修已修復所有單據「明細頁」的撤回按鈕，但複查「簽核中心列表頁 `/applications`」（桌機表格與手機卡片的操作欄）時發現：`src/app/applications/approval-hub-client.tsx` 之「作廢／撤回」按鈕仍寫 `{item.canSelfEditBeforeFirstApproval && <button>作廢</button>}`！導致第 1 關主管一核准（`progress.done >= 1`）或單據被退回（`status === 'returned'`）時，申請人在 `/applications` 總覽列表上的快速撤回／作廢按鈕仍會消失；此外，舊版用印專責撤回函式 `withdrawSealRequest`（`src/lib/seal-requests/service.ts`）撤回時未像 `workflow/tx.ts` 一樣將未讀之 `approval_requested` 待簽通知標記為已讀。
  - **加固檔案與修正方向**：修改 `src/lib/applications/my-applications.ts`（於 `MyApplicationItem` 新增與 `canSelfEditBeforeFirstApproval` 徹底解耦之 `canWithdraw = item.status === 'pending_approval' || item.status === 'returned'`）、`src/app/applications/approval-hub-client.tsx`（桌機列表與手機卡片將撤回／作廢按鈕改綁 `item.canWithdraw`，而「編輯」連結維持僅在 `canSelfEditBeforeFirstApproval` 或 `returned` 顯示），並於 `src/lib/seal-requests/service.ts` 之 `withdrawSealRequest` 交易內補齊未讀簽核通知自動標記 `isRead: true`。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（簽核中心 `/applications` 列表於第 1 關核准後之權限解耦）**：當 `progress.done = 1`（已進入第 2 關簽核中）時，`getMyApplicationsAll()` 回傳 `canSelfEditBeforeFirstApproval === false` 且隱藏編輯連結，但 `canWithdraw === true` 保留列表撤回按鈕（PASS）。
  2. **複查情境 B（簽核中心列表於 `returned`／`approved`／`withdrawn` 各狀態精準控管）**：驗證 `returned` 單據 `canWithdraw === true`，而 `approved` 與 `withdrawn` 單據 `canWithdraw === false`（PASS）。
  3. **複查情境 C（用印申請單於第 2 關執行 `withdrawSealRequest` 同步清除待簽通知）**：驗證撤回成功將狀態改為 `withdrawn`、寫入稽核紀錄，並將該用印單未讀之 `approval_requested` 通知標記為 `isRead: true`（PASS）。

---

## 3. 中等問題（第二優先｜功能完整性、輸入掃毒、並行鎖與稽核，共 13 筆 — ✅ 已完成初修與二次深度複查加固，累計 78 情境＋PostgreSQL 16 實庫驗收通過）

修復原則：補齊簽章／附件／匯入之掃毒與格式檢核、供應商編輯與停用、層級核決上限串接、並行鎖與手動定位保護，以及稽核日誌正確性。**本節 13 筆中等問題（批次 B4）不僅完成初修與資料庫遷移（`drizzle/0052_sprint2_medium_fixes.sql`，39 個初修情境），更已完成二次深度複查（Re-Audit）跨模組旁路排查與程式碼加固，每筆再新增 3 個全新對抗／邊界複查情境（新增 39 個複查情境，合計 78 個自動化情境）搭配 PostgreSQL 16 實庫驗證 100% 通過。**

### ISS-097｜個人電子簽名與公司印鑑上傳後端未解碼驗證真實 PNG 魔術檔頭（Magic Bytes），亦未經 ClamAV 病毒掃描（✅ 已修復）
- **明確發生情境**：已登入員工（或管理員於公司印鑑庫）繞過前端 Canvas 畫布，直接將非圖片文字或 EICAR 標準防毒測試字串轉成 Base64 並冠上 `'data:image/png;base64,'` 前綴後，呼叫 `createMySignatureAction`（或 `createCompanySealAction`）：後端未報錯亦未觸發 ClamAV 隔離，直接將偽裝之惡意或損壞載荷寫入 `employee_signatures`（或 `company_seals`）資料表。
- **觸發條件與根因定位**：`src/lib/signatures/service.ts:49-53,115-118,336-338` 之 `isValidPngDataUrl()` 僅以字串前綴、字元長度上限（600,000）與 Base64 字元集正規表示式檢查，未將 Base64 解碼為二進位 Buffer 檢驗 PNG 8-byte 魔術檔頭（`89 50 4E 47 0D 0A 1A 0A`）與影像結構，亦未呼叫 `scanBytes` 送交 ClamAV 掃毒。
- **關聯案例與證據**：`TC2-F41-S02`、`TC2-F41-S08`（`R2-0297`、`R2-0301`）／`TC2-F41-personal-signatures-verification.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/signatures/service.ts`、`src/lib/admin/system-logs/queries.ts`。
  - **修正方向**：新增 `parseVerifiedPngBytes(bytes)` 與 `validateAndScanPngDataUrl(...)`，並全面接入 `createEmployeeSignature` 與 `createCompanySeal`：(1) 嚴格將 Base64 解碼為二進位 `Buffer`，逐位元組驗證 PNG 8-byte 魔術檔頭（`89 50 4E 47 0D 0A 1A 0A`）、首個 `IHDR` 區段長度（13 bytes）、像素寬高（`1..2400 px`，攔截 0 尺寸與圖片炸彈）、合法色彩型態與位元深度組合，並確認至少含一個非空 `IDAT` 像素資料塊；(2) 送交 ClamAV `scanBytes` 掃毒（掃毒服務不可用時採 Fail-Closed 拒絕寫入；檢出病毒時立即攔截並寫入 `employee_signature.scan_rejected` 或 `company_seal.scan_rejected` 安全稽核紀錄）。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（偽裝 PNG 前綴之純文字、HTML／Script 或缺少 IDAT 損壞影像攔截）**：呼叫 `parseVerifiedPngBytes` 與 `validateAndScanPngDataUrl` 精準回傳 `invalid_png_signature`／`missing_idat` 並拒絕儲存（PASS）。
  2. **情境 2（0 像素或超過 `2400px` 圖片炸彈攔截）**：傳入 `5000x5000` 或 `0x120` 之 PNG Data URL 時，於 `IHDR` 解析階段即以 `invalid_dimensions` 阻擋並回傳尺寸超限提示（PASS）。
  3. **情境 3（ClamAV 檢出惡意載荷隔離稽核 vs 乾淨合法 PNG 放行）**：模擬 EICAR 惡意載荷觸發 `infected` 時拒絕寫入並記錄 `employee_signature.scan_rejected` 稽核事件；乾淨合法 PNG 則通過掃毒並順利回傳驗證後之 `widthPx`／`heightPx`（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) `parseVerifiedPngBytes` 初修僅分別檢查 `colorType ∈ {0,2,3,4,6}` 與 `bitDepth ∈ {1,2,4,8,16}`，未依 W3C PNG 規範校驗 `(colorType, bitDepth)` 合法配對（例如 RGBA `colorType=6` 搭配 `bitDepth=4` 為非法損毀規格），且索引色 PNG（`colorType === 3`）若缺少 `PLTE` 調色盤區段直接進入 `IDAT` 會造成 PDF 壓印解碼器崩潰；(2) `createEmployeeSignature` 驗證通過後仍採用前端傳入之 `input.widthPx`／`input.heightPx` 寫入資料庫，客戶端可偽造極端長寬比（如 `9999×1`）破壞 PDF 貼印比例；(3) `updateCompanySeal` 更新既有公司印鑑時若夾帶更換 `imageDataUrl` 未強制通過同一套 PNG 檔頭＋白名單制 ClamAV 掃毒閘門。
  - **加固檔案與修正方向**：修改 `src/lib/signatures/service.ts`、`src/lib/signatures/actions.ts`：(1) 於 `parseVerifiedPngBytes` 強制執行 W3C PNG `(colorType, bitDepth)` 合法配對表並規定 `colorType === 3` 必須於首個 `IDAT` 前出現非空且長度為 3 倍數之 `PLTE` 區段；(2) `createEmployeeSignature` 改為強制寫入伺服器自 `IHDR` 實測之 `verified.png.widthPx`／`heightPx`，徹底忽略客戶端宣稱尺寸；(3) `updateCompanySeal` 支援並強制攔截 `imageDataUrl` 更新，須通過 `validateAndScanPngDataUrl`（且 ClamAV 判定升級為 `verdict !== 'clean' && verdict !== 'unscanned'` 嚴格白名單制 Fail-Closed）。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（非法 W3C PNG 色彩深度配對與缺 `PLTE` 索引色 PNG 攔截）**：傳入 `colorType=6, bitDepth=4`（非法 RGBA 4-bit）回傳 `invalid_ihdr`；傳入 `colorType=3` 但缺 `PLTE` 回傳 `corrupt_chunks`；補齊合法 `PLTE` 後正常通過（PASS）。
  2. **複查情境 B（客戶端偽造極端 `widthPx/heightPx` 由伺服器 `IHDR` 強制覆寫）**：上傳真實 `320×120` PNG 但宣稱 `9999×1` 時，資料庫寫入值強制採用伺服器實測 `320×120`（PASS）。
  3. **複查情境 C（`updateCompanySeal` 更換印鑑圖檔強制掃毒與檔頭驗證防旁路）**：呼叫 `updateCompanySeal` 傳入偽造 PNG 前綴惡意資料時，於開啟交易前即攔截且 `update` 呼叫次數為 `0`（PASS）。

### ISS-092｜公告與規章之 Office 附件未串接 LibreOffice 轉 PDF 線上預覽，且財產清冊匯入 Excel 未經 ClamAV 掃描（✅ 已修復）
- **明確發生情境**：
  1. 管理員於 `/admin/announcements` 或 `/admin/regulations` 上傳 `.docx`／`.xlsx` 附件並發布後，同仁進入 `/announcements/[id]` 或 `/regulations/[id]` 點選附件時，無法像表單附件一樣於線上直接預覽轉檔後的 PDF，只能下載原始 Office 檔至本機開啟；
  2. 財會於 `/assets/import` 上傳 Excel 匯入財產清冊時，檔案 Buffer 直接進入 `xlsx` 解析器，未先經過 ClamAV `scanBytes` 病毒掃描（且單筆財產主檔無獨立附件欄位）。
- **觸發條件與根因定位**：`company_announcement_attachments` 與 `company_regulation_attachments`（`src/app/regulations/[id]/page.tsx:161-181`）未接入 `ensurePdfDerivative` LibreOffice 衍生檔管線；`src/lib/assets/actions.ts:125-189` 之 `previewPropertyRegisterImport`／`importAssetsFromExcel` 漏呼叫 `scanBytes`。
- **關聯案例與證據**：`TC2-F27-S08`、`TC2-F30-S08`、`TC2-F31-S08`（`R2-0235`、`0255`、`0262`）／`TC2-F27-F29-assets-and-inventory.log`、`TC2-F30-F32-company-info-hub.log`。
- **實際修正方向與程式變動**：
  - **新增／修改檔案**：新增 `src/lib/assets/import-scan.ts`、`src/app/regulations/regulation-files.tsx`；修改 `src/lib/assets/actions.ts`、`src/lib/attachments/derivatives.ts`、`src/lib/announcements/attachments.ts`、`src/app/api/announcements/[id]/attachments/[fileId]/route.ts`、`src/app/announcements/announcement-files.tsx`、`src/lib/regulations/attachments.ts`、`src/app/api/regulations/[id]/attachments/[fileId]/route.ts`、`src/app/regulations/[id]/page.tsx`。
  - **修正方向**：
    1. **公告與規章 Office 轉 PDF 線上預覽**：於 `derivatives.ts` 新增共用 `resolveInlinePreviewBytes()`（原生 PDF 直接串流；Office `.doc/.docx/.xls/.xlsx/.ppt/.pptx/.odt/.ods/.odp` 自動呼叫 LibreOffice `convertOfficeBytesToPdf` 轉為 PDF 並將衍生檔快取於獨立儲存鍵 `${storageKey}.preview.pdf`）；公告與規章附件 API 新增 `?inline=1` 預覽模式（回傳 `Content-Type: application/pdf` 與 `Content-Disposition: inline`），並於前台 `AnnouncementFiles` 與新增之 `RegulationFiles` 提供一致的彈窗線上 PDF 預覽按鈕；
    2. **財產清冊匯入前置 ClamAV 掃毒**：建立 `scanAssetImportBytes()` 並接入 `previewPropertyRegisterImport` 與 `importAssetsFromExcel` 最前端，在 `xlsx` 解析任何位元組前強制執行 ClamAV 掃描（檢出病毒立即阻擋並寫入 `asset.import_scan_rejected` 稽核紀錄；掃毒器離線時採 Fail-Closed 攔截）。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（原生 PDF 與已快取 Office 衍生 PDF 直接串流預覽）**：呼叫 `resolveInlinePreviewBytes` 驗證原生 PDF 直接回傳，且已存在 `.preview.pdf` 快取之 Office 檔直接命中快取、不重複啟動 LibreOffice（PASS）。
  2. **情境 2（首次預覽 `.docx`／`.xlsx` 動態轉 PDF 快取與不支援格式防呆）**：首次預覽 `.docx` 自動呼叫 LibreOffice 轉檔並寫入 `.preview.pdf` 快取；非 PDF／Office 格式（如 `.zip`）安全回傳 `unsupported`（PASS）。
  3. **情境 3（財產清冊 Excel 匯入 ClamAV 掃毒放行、病毒攔截稽核與離線 Fail-Closed）**：`scanAssetImportBytes` 對乾淨檔案放行、檢出病毒時阻擋並寫入 `asset.import_scan_rejected` 稽核紀錄、掃毒服務異常時拒絕匯入（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) 初修僅為「財產清冊 Excel 匯入」加上 ClamAV 掃毒，複查全站其他 Excel 匯入入口時發現「預算編號 Excel 匯入（`importBudgetCodesFromExcel`）」與「員工名冊 Excel 預覽／正式匯入（`previewEmployeeImportAction`／`applyEmployeeImportAction`）」仍直接將上傳 Buffer 送入 Excel 解析器而未經 ClamAV 掃毒；且 `import-scan.ts` 原以 `verdict === 'scan_failed'` 單值判斷，升級為嚴格白名單 `verdict !== 'clean' && verdict !== 'unscanned'` 更具韌性；(2) `derivatives.ts` 產生 LibreOffice 轉檔暫存檔名時直接執行 `.slice(0, 80)`，當中文 Office 檔名超過 80 字時會把末端 `.xlsx`／`.docx` 副檔名截斷，導致 LibreOffice 無法辨識格式或輸出檔名對不上，且 `isOfficeConvertibleMime` 漏納舊版 `.doc/.xls/.ppt` 與 ODF `.odt/.ods/.odp` MIME。
  - **加固檔案與修正方向**：修改 `src/lib/assets/import-scan.ts`、`src/lib/budget-codes/actions.ts`、`src/lib/admin/employees/actions.ts`、`src/lib/attachments/derivatives.ts`、`src/lib/admin/system-logs/queries.ts`：(1) 擴充通用 `scanWorkbookImportBytes()`（白名單制 Fail-Closed）並接入預算匯入與員工名冊預覽／匯入 Action，檢出病毒立即阻擋並寫入 `budget_code.import_scan_rejected`／`employee.import_scan_rejected` 稽核（同步補齊系統日誌中文標籤）；(2) 新增 `buildSafeOfficeTempNames(fileName)` 先分離主檔名與副檔名再截斷主檔名，確保超長中文檔名 100% 保留副檔名且 `outputPdfName` 精準對齊，並擴充 `isOfficeConvertibleMime` 支援舊版 Office 與 ODF 格式。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（預算編號 Excel 匯入前置 ClamAV 病毒攔截與稽核）**：`importBudgetCodesFromExcel` 檢出 `infected` 時立即拒絕、Excel 解析器 `0` 次呼叫，並寫入 `budget_code.import_scan_rejected` 稽核（PASS）。
  2. **複查情境 B（員工名冊 Excel 預覽匯入於 ClamAV 異常時白名單 Fail-Closed）**：`previewEmployeeImportAction` 遇掃毒失敗時立即回傳安全掃描失敗提示，不進入 `parseEmployeeWorkbook`（PASS）。
  3. **複查情境 C（超過 95 字超長中文多句點 Office 檔名副檔名保留與舊版／ODF MIME 支援）**：`buildSafeOfficeTempNames` 完整保留 `.xlsx` 且精準對應 `.pdf` 輸出名，`isOfficeConvertibleMime` 正確涵蓋 `.doc/.xls/.ppt/.ods`（PASS）。

### ISS-096｜操作教學將 `master_data.manage` 誤判為系統管理員且 `/admin/guide` 僅攔截 `staff`，致財會人員越級檢視管理員專屬教學（✅ 已修復）
- **明確發生情境**：僅具財會角色 `finance`（`0009` 許雲茹，無系統管理員身分）登入後開啟 `/tools/guide`，頁面頂部角色徽章卻顯示為「🛡️ 系統管理員」，並完整顯示標註「僅系統管理員可見」的 5 個系統管理教學情境頁籤；且直接輸入網址 `/admin/guide` 亦可長驅直入，未被導回 `/tools/guide`。
- **觸發條件與根因定位**：`src/lib/guide/resolve-role-tiers.ts:5-17` 將財會亦擁有的 `'master_data.manage'` 列入 `CORE_ADMIN_PERMISSIONS` 陣列，使任何財會帳號都被升級判定為 `admin` 層級；此外 `src/app/admin/guide/page.tsx:15` 僅寫 `if (highestTier === 'staff') redirect('/tools/guide')`，未一併攔截 `highestTier === 'finance'`。
- **關聯案例與證據**：`TC2-F37-S03`、`TC2-F37-S06`（`R2-0292`、`R2-0293`）／`TC2-F37-guide-role-tiers-verification.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/guide/resolve-role-tiers.ts`、`src/app/admin/guide/page.tsx`。
  - **修正方向**：自 `CORE_ADMIN_PERMISSIONS` 移除財會角色亦具備之 `'master_data.manage'`（僅保留 `accounts.manage`、`org.manage`、`org.job_roles`、`org.access_roles`、`forms.design`、`announcements.manage`、`system.logs` 等純管理後台權限），讓純財會帳號精準歸類為 `highestTier: 'finance'`（可見 `['staff', 'finance']`，不含 `'admin'`）；並將 `/admin/guide/page.tsx` 升級為 `if (highestTier !== 'admin') redirect('/tools/guide')`，嚴格阻擋所有非管理員角色直接進入管理員教學路由。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（財會角色含 `master_data.manage` 層級判定）**：`resolveGuideRoleTiers` 精準回傳 `highestTier === 'finance'`、`visibleTiers === ['staff', 'finance']`，不再誤升為 `admin`（PASS）。
  2. **情境 2（一般員工與財會人員直接造訪 `/admin/guide` 伺服器端攔截）**：實測 `AdminGuidePage` RSC 對 `staff` 與 `finance` 均立即觸發 `redirect('/tools/guide')`（PASS）。
  3. **情境 3（真正系統管理員或擁有管理後台權限之自訂角色放行）**：具 `role: 'admin'` 或 `accounts.manage`／`system.logs` 權限者正常解析為 `highestTier === 'admin'` 並可完整檢視三層教學（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) `resolve-role-tiers.ts` 之 `CORE_FINANCE_PERMISSIONS` 漏列細分財務權限（`finance.cases` 財務結案、`finance.assets_fields`／`finance.assets_fields_purge` 資產欄位維護），導致自訂出納結案或資產專責角色被降級為 `staff` 無法看到財會教學；反之卻誤將全公司唯讀資產檢視 `'assets.company_view'` 放入 `CORE_FINANCE_PERMISSIONS`，導致具資產檢視權的一般同仁被誤升為「財會人員」；(2) 前端 `VisualRoleGuide` 若執行期 `allowedTiers` 收斂變更而 `activeTier` 仍停留在無權限層級時，需等非同步 `useEffect` 才切換，首幀存在越級內容閃現風險。
  - **加固檔案與修正方向**：修改 `src/lib/guide/resolve-role-tiers.ts`、`src/components/guide/visual-role-guide.tsx`：(1) 於 `CORE_FINANCE_PERMISSIONS` 補齊 `finance.cases`、`finance.assets_fields`、`finance.assets_fields_purge`，並移除非財會專屬之 `'assets.company_view'`；(2) `VisualRoleGuide` 渲染期同步計算 `effectiveTier = allowedTiers.includes(activeTier) ? activeTier : highestTier`，確保第一幀即零越級渲染。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（僅具 `finance.assets_fields` 之自訂資產欄位專責角色）**：精準解析為 `highestTier: 'finance'`、`allowedTiers: ['staff', 'finance']`（PASS）。
  2. **複查情境 B（僅具 `finance.cases` 之出納結案核銷角色）**：精準解析為 `highestTier: 'finance'` 且嚴格排除 `'admin'`（PASS）。
  3. **複查情境 C（持有 `seals.execute` 與 `assets.company_view` 之非財會一般同仁）**：嚴格維持 `highestTier: 'staff'`（`一般使用者`），不誤升為財會人員（PASS）。

### ISS-078｜組織層級設定之「核決上限（`approval_limit`）」未接入簽核引擎計算，調整上限不影響簽核關卡與流程模擬（✅ 已修復）
- **明確發生情境**：系統管理員在 `/admin/org/levels` 設定或修改各組織層級的「核決上限（NT$）」（例如將部級核決上限設為 `50,000`、處級設為 `100,000`）並儲存成功後，前往 `/admin/org/simulator` 試算一筆 `80,000` 元的申請單或實際送單時，發現簽核關卡完全不會因超過部級 `50,000` 核決上限而自動向上延伸至處級主管。
- **觸發條件與根因定位**：`org_levels.approval_limit`（及 `approval_amount_limit`）雖已儲存於資料庫並顯示於管理介面，但簽核引擎 `src/lib/approval/flow/load.ts` 之 `loadOrgSnapshot` 完全未選取該欄位，`resolveFlow` 亦未依主管所屬組織層級之核決上限動態延伸上層主管。
- **關聯案例與證據**：`TC2-F04-S07`（`R2-0048`）／`TC2-F04-S07-ISS-078-org-levels.png`、`TC2-F04-S03-S05-S06-S13.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/approval/flow/types.ts`、`src/lib/approval/flow/load.ts`、`src/lib/approval/flow/resolve.ts`、`src/lib/custom-forms/service.ts`、`src/lib/admin/org/sim-inputs.ts`、`src/lib/admin/org/simulate.ts`。
  - **修正方向**：
    1. 於 `OrgSnapshot.levels` 與 `loadOrgSnapshot` 載入各組織層級之 `approvalLimit`；於 `FlowContext` 新增 `totalAmount?: number | null`（由表單 `semantic === 'amount'` 欄位或常見金額鍵自動萃取，同步接通正式送單 `createSubmission`／`reviseSubmission` 與模擬器 `simulateFormFlow`）；
    2. 升級 `resolveFlow`：處理 `department_manager` 與 `org_chain` 節點時，當單據 `totalAmount > 0` 且簽核主管所屬部門層級設有 `approvalLimit !== null` 且 `totalAmount > approvalLimit` 時，自動沿 `ancestorsOf` 上層部門鏈逐級向上延伸補入更高層級主管關卡，直到某層主管之層級 `approvalLimit === null`（無限額，如總經理室）或 `approvalLimit >= totalAmount`（或已達頂層部門）；
    3. 升級 `simulationInputs`：凡流程含部門主管／組織層級鏈且表單具金額欄位者，於 `/admin/org/simulator` 自動顯示金額試算輸入框，即時預覽核決上限延伸效果。
- **三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫驗證 PASS）**：
  1. **情境 1（金額未超過直屬部級核決上限 `30,000 <= 50,000`）**：`resolveFlow` 僅產生部級主管 1 關，不額外向上延伸（PASS）。
  2. **情境 2（金額超過部級上限但於處級上限內 `80,000`：部級 `50,000`、處級 `100,000`）**：`resolveFlow` 自動於部級主管後向上延伸補入處級主管關卡，達處級額度後停止，不延伸至總經理（PASS）。
  3. **情境 3（金額超過處級上限 `250,000 > 100,000` 直達無限額頂層 + 模擬器金額欄位自動呈現）**：自動依序排入「部級主管 → 處級主管 → 總經理室」3 關，`simulationInputs` 自動露出 `estimatedTotal` 試算欄位，並於 PostgreSQL 16 實庫驗證 `loadOrgSnapshot` 正確讀取全數層級 `approvalLimit`（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) 初修假設 `ctx.totalAmount` 必為純 `number`，但自訂表單或模擬器實際傳入之欄位常為千分位貨幣字串（如 `'NT$ 120,000'`）、自訂表格彙總物件（`{ total: '150,000', rows: [...] }`），或表單無頂層總額欄、僅於 `items` 明細陣列各列帶入 `subtotal`／`amount`；若未自動解析與加總，核決上限延伸會被靜默略過；(2) 當超額向上延伸途中遇到某中階部門「主管懸缺（`managerId = null`）」或「主管帳號已停用（`active = false`）」時，初修在 `department_manager` 與 `org_chain` 的迴圈條件可能因中階無主管或該空缺層級本身額度達標卻無簽核人而提前中斷，未能跨越空缺層繼續上呈至處長／總經理；且 `org_chain` 對缺省 `rules` 陣列之防禦不足。
  - **加固檔案與修正方向**：修改 `src/lib/approval/flow/resolve.ts`：(1) 新增 `extractNumericAmount()` 與 `resolveApprovalAmount()`，支援數值、千分位貨幣字串、`{ total }` 表格物件與明細列小計自動加總回退，並安全忽略空字串、非數值與負數；(2) 重構 `department_manager` 與 `org_chain` 超額延伸迴圈：遇中階主管空缺或停用時不中斷，必須持續沿 `ancestorsOf` 向上尋找直到找到「具備在職啟用主管且其層級 `approvalLimit` 足以涵蓋申請金額（或無限額）」之層級才停止，並加固 `Array.isArray(src.rules)` 防護。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（千分位貨幣字串、表格 `{ total, rows }` 物件與純 `items` 明細列自動加總升級）**：三種表單資料形態均精準解析出總額並觸發跨層級核決額度向上升級（PASS）。
  2. **複查情境 B（中階部門主管懸缺 `null` 或帳號停用 `active=false` 時跨層持續上呈）**：`department_manager` 與 `org_chain` 皆自動跳過空缺／停用中階部門，直達具備足夠核決額度之處長（PASS）。
  3. **複查情境 C（空字串、非數值文字、負數金額與純表格表單模擬器韌性）**：異常或負數金額安全忽略不拋錯亦不誤觸發升級，純表格表單呼叫 `simulationInputs` 穩定運作（PASS）。

### ISS-079｜供應商主檔管理面板（`SupplierMasterPanel`）僅有新增與刪除，缺少「編輯（修改）」按鈕與「停用／啟用」狀態管理（✅ 已修復）
- **明確發生情境**：管理員或財會於 `/budget-codes?tab=projects` 切換至「🏭 供應商主檔」後，當既有供應商變更聯絡人、電話、Email 或需修正統編時，清單操作欄只有「刪除」按鈕而無「編輯」按鈕，無法修改既有資料；當某廠商停止往來時，亦無「停用」按鈕可將其從新採購單下拉選單隱藏。
- **觸發條件與根因定位**：後端 `src/lib/suppliers/service.ts` 之 `upsertSupplier` 雖支援帶 `id` 更新，但前端 `src/app/budget-codes/project-manager.tsx` 之 `SupplierMasterPanel` 未實作編輯狀態與表單回填；且 `suppliers` 資料表缺少 `is_active` 布林欄位與停用切換 Action。
- **關聯案例與證據**：`TC2-F10-S01`、`TC2-F10-S05`、`TC2-F10-S13`（`R2-0080`、`0083`、`0084`）／`TC2-F10-S01-supplier-master-overview.png`。
- **實際修正方向與程式變動**：
  - **新增／修改檔案**：新增資料庫遷移 `drizzle/0052_sprint2_medium_fixes.sql`（為 `suppliers` 新增 `is_active boolean NOT NULL DEFAULT true`、`version integer NOT NULL DEFAULT 1`、`updated_at timestamptz NOT NULL DEFAULT now()` 與 `suppliers_is_active_idx`）；修改 `src/lib/db/schema.ts`、`src/lib/suppliers/service.ts`、`src/app/budget-codes/supplier-actions.ts`、`src/app/budget-codes/project-manager.tsx`、`src/app/budget-codes/budget-codes-manager.tsx`、`src/app/budget-codes/page.tsx` 以及所有單據供應商下拉與後端驗證（`src/lib/custom-forms/queries.ts`、`src/lib/custom-forms/service.ts`、`src/lib/expense-claims/queries.ts`、`src/lib/expense-claims/service.ts`、`src/lib/purchase-orders/service.ts`、`src/lib/acceptances/service.ts`、`src/lib/expense-requests/service.ts`、`src/app/purchase-orders/new/page.tsx`、`src/app/acceptances/new/page.tsx`、`src/app/expense-requests/new/page.tsx`）。
  - **修正方向**：
    1. 升級 `upsertSupplier` 支援 `expectedVersion` 樂觀鎖更新（版本不符回傳併發衝突提示，成功更新遞增 `version` 並寫入 `supplier.updated` 稽核紀錄），並新增 `toggleSupplierActive(id, isActive, expectedVersion)`（寫入 `supplier.activated`／`supplier.deactivated` 稽核）；
    2. 於前端 `SupplierMasterPanel` 補齊每列「編輯」回填表單、「停用／啟用」切換按鈕與狀態篩選徽章；同時在 `deleteSupplier` 遇歷史引用阻擋時友善引導改用「停用」；
    3. 全站新送單供應商下拉選單（自訂表單、費用報支、採購、驗收、請款）統一過濾 `is_active = true`，且後端送單時拒絕選用已停用之供應商（歷史已建單據顯示不受影響）。
- **三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫驗證 PASS）**：
  1. **情境 1（編輯既有供應商聯絡資訊並遞增 `version`）**：帶正確 `expectedVersion: 1` 呼叫 `upsertSupplier` 成功更新聯絡人、電話、Email、統編並將 `version` 升為 `2`、寫入 `supplier.updated` 稽核（PASS）。
  2. **情境 2（雙人同時編輯供應商之樂觀鎖衝突攔截）**：持過期 `expectedVersion: 1` 更新版本已升為 `2` 之供應商時，拒絕覆寫並回傳明確衝突訊息（PASS）。
  3. **情境 3（停用供應商稽核與表單供應商選單自動過濾）**：`toggleSupplierActive` 停用寫入 `supplier.deactivated` 稽核，且 `getPayeeSupplierOptions` 與 PostgreSQL 16 實庫查詢均驗證停用廠商自新單選單排除（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：`upsertSupplier` 與 `toggleSupplierActive` 初修檢查樂觀鎖時若呼叫端傳入 `expectedVersion: 0`、負數、小數（`1.5`）或 `NaN`，因條件判斷未嚴格驗證正整數，可能滑過版本比對直接覆寫最新資料（繞過樂觀鎖）；此外 `toggleSupplierActive` 對非 UUID 之 `supplierId` 須確保於開啟交易前即攔截以避免觸發 PostgreSQL `22P02` 例外。
  - **加固檔案與修正方向**：修改 `src/lib/suppliers/service.ts`：凡傳入 `expectedVersion !== undefined` 時，強制校驗 `Number.isInteger(expectedVersion) && expectedVersion >= 1`，否則立即回傳 `{ ok: false, conflict: true, error: '版本號格式不正確，請重新整理頁面後再試' }` 並阻斷 `UPDATE`；且雙入口均於開啟資料庫交易前執行權限與 `isUuid` 驗證。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（`expectedVersion` 傳入 `0`、`-2`、`1.5`、`NaN` 企圖繞過樂觀鎖）**：`upsertSupplier` 與 `toggleSupplierActive` 全數以 `conflict: true` 拒絕，底層 `update` 呼叫次數為 `0`（PASS）。
  2. **複查情境 B（傳入非 UUID 之 `id`／`supplierId` 前置防呆）**：在進入 `db.transaction` 前即回傳「找不到此供應商」，零資料庫例外（PASS）。
  3. **複查情境 C（無主檔或預算維護權限之一般員工越權呼叫雙入口攔截）**：雙函式皆於交易前拒絕並回傳權限不足提示（PASS）。

### ISS-080｜供應商主檔 `upsertSupplier` 未阻擋 `<script>` 危險標籤字串，亦未驗證 8 碼統編格式、Email 格式與聯絡欄位長度上限（✅ 已修復）
- **明確發生情境**：管理員或財會於供應商主檔新增廠商（或直接呼叫 `upsertSupplierAction`）時，在統一編號輸入非 8 碼字串（如 `123` 或含英文字母）、在 Email 欄輸入無效格式、在聯絡人／電話輸入超長字串或夾帶 `<script>alert(1)</script>` 標籤時，後端未拒絕而直接寫入 `suppliers` 資料表。
- **觸發條件與根因定位**：`src/lib/suppliers/service.ts:30-82` 之 `upsertSupplier` 僅檢查 `name` 非空、`name.length <= 200` 與名稱唯一性，未對 `taxId` 呼叫 `parseStrictTaxId`（允許選填，但有填時須為合法 8 碼統編），亦未對 `contactName`、`phone`、`email`、`address` 檢查長度上限、Email 格式與危險 `<script>`／控制字元。
- **關聯案例與證據**：`TC2-F10-S02`（`R2-0081`）／`TC2-F10-S02-duplicate-supplier-blocked.png`、`TC2-F10-S02-S03-S13.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/suppliers/service.ts`、`src/app/budget-codes/project-manager.tsx`。
  - **修正方向**：於 `suppliers/service.ts` 實作並匯出嚴格驗證函式 `validateSupplierInput(input)`（同時供 `upsertSupplier` 前置強制執行與前端表單屬性對齊）：(1) 全文字欄位全面攔截 `<script>`／危險 HTML 標籤（`<iframe`、`javascript:`、`onerror=` 等）與 ASCII 控制字元；(2) 本國廠商填寫 `taxId` 時強制通過 `parseStrictTaxId` + `isValidTaiwanTaxId`（8 碼數字＋財政部權重檢核邏輯），外國廠商（`isForeign`）驗證合法外國稅籍編號格式（`2..30` 碼英數連字號）；(3) 嚴格校驗 Email 標準格式、電話字元集，以及欄位長度上限（`name <= 200`、`shortName <= 100`、`contactName <= 100`、`phone <= 50`、`email <= 200`、`address <= 250`）。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（`<script>`／XSS 標籤與控制字元攔截）**：於供應商名稱、聯絡人或地址夾帶 `<script>alert(1)</script>` 或 `\u0000` 控制字元時，`validateSupplierInput` 與 `upsertSupplier` 立即拒絕寫入（PASS）。
  2. **情境 2（非 8 碼或檢核碼錯誤之台灣統編攔截 vs 合法統編／外國廠商放行）**：本國廠商輸入 `123`、`12345678`（權重檢核不符）或含英文字母統編均遭拒絕；合法統編（如 `04595257`、`96979933`）或標記 `isForeign: true` 之外國稅號正常通過（PASS）。
  3. **情境 3（無效 Email、非法電話字元與各欄位長度超限攔截）**：無效 Email（如 `not-an-email`）及超過 `100`／`50`／`200`／`250` 字元上限之聯絡欄位全數精準阻擋（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) 台灣使用者自 PDF 或試算表貼上**全形數字統編**（如 `０４５９５２５７` 或偽造全形 `１２３４５６７８`）時，若未先做 NFKC／全形轉半形正規化，既會誤拒合法全形統編，亦可能在高寬鬆路徑產生不一致；(2) `PHONE_RE` 原僅限制允許字元集 `[0-9+\-() #ext.]`，導致輸入完全不含數字之純符號 `'---()+++'` 或僅 1～2 碼數字仍能通過；`FOREIGN_TAX_ID_RE` 亦可能放行純連字號／斜線 `'---///'`；`EMAIL_RE` 對連續雙句點 `a..b@c.com`、句點開頭 `.a@c.com` 或連字號開頭網域 `a@-bad.com` 攔截不夠嚴密。
  - **加固檔案與修正方向**：修改 `src/lib/suppliers/service.ts` 之 `validateSupplierInput()`：(1) `taxId` 先將全形數字 `０-９` 正規化為半形 `0-9` 後再強制套用台灣 8 碼統編權重檢核；(2) `PHONE_RE` 升級要求至少含 3 位以上阿拉伯數字；`FOREIGN_TAX_ID_RE` 強制要求至少含 2 碼英數字元；`EMAIL_RE` 升級嚴格禁止本地端首尾句點、連續雙句點及連字號首尾網域標籤。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（全形 8 碼統編自動轉半形＋台灣統編權重強制檢核）**：合法全形 `０４５９５２５７` 自動正規化為 `'04595257'` 通過；偽造全形 `１２３４５６７８` 精準以檢核碼錯誤攔截（PASS）。
  2. **複查情境 B（無數字或少於 3 碼之符號電話與純標點外國稅號攔截）**：`'---()+++'`、`'12---'` 電話與 `isForeign: true` 之 `'---///'` 稅號全數攔截（PASS）。
  3. **複查情境 C（連續雙句點、首尾句點與畸形網域 Email 攔截）**：`finance..ap@...`、`.leading@...`、`trailing.@...`、`ap@-invalid-domain.com` 全數精準阻擋（PASS）。

### ISS-075｜自訂權限角色未檢核「至少勾選一項權限」，允許建立或儲存 0 權限空殼角色（✅ 已修復）
- **明確發生情境**：系統管理員於 `/admin/accounts/roles` 點擊新增自訂角色（或編輯既有自訂角色），輸入角色名稱與代碼後將所有權限核取方塊全部取消勾選（`permissions = []`）並按儲存：系統未阻擋並成功建立一個不含任何權限的空殼角色，指派給員工後不會賦予任何實質權限卻顯示該角色徽章，容易造成管理誤判。
- **觸發條件與根因定位**：`src/lib/admin/access-roles/validate.ts` 之 `parseAccessRole` 僅驗證陣列內每個權限鍵是否屬於合法枚舉，漏檢查 `permissions.length === 0`。
- **關聯案例與證據**：`TC2-F02-S02`（`R2-0009`）／`TC2-F02-S02-ISS-075-empty-role-perms.log`、`TC2-F02-S01-roles-page.png`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/admin/access-roles/validate.ts`、`src/lib/admin/access-roles/service.ts`、`src/app/admin/accounts/access-roles-manager.tsx`。
  - **修正方向**：於 `parseAccessRole`（涵蓋 `createAccessRole` 與 `saveAccessRole` 雙入口）在去除重複與未知權限鍵後，強制檢查 `if (permissions.length === 0) return fail('請至少勾選一項權限')`；同時於前端 `AccessRolesManager` 新增與編輯角色介面顯示即時警告並於 `0` 權限時禁用儲存按鈕（例外保留系統內建基底角色 `general_staff` 相容顯示）。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（建立新自訂角色傳入空權限陣列或僅含無效權限鍵）**：`parseAccessRole` 過濾後判定有效權限為 `0`，立即回傳 `{ ok: false, error: '請至少勾選一項權限' }`（PASS）。
  2. **情境 2（編輯既有自訂角色並清空全部權限）**：呼叫 `saveAccessRole` 於交易內立即以 `{ ok: false, code: 'validation', error: '請至少勾選一項權限' }` 攔截，不覆寫既有角色權限（PASS）。
  3. **情境 3（勾選 1 項以上合法權限且含重複值時正常去重儲存）**：自動去重保留唯一合法權限陣列並順利通過驗證（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) `parseAccessRole` 若收到非陣列真值（如字串 `'audit.read'` 或物件 `{ 0: 'audit.read' }`）作為 `permissions`，原寫法 `Array.isArray(...) ? ... : []` 會先將其靜默降級為空陣列而非明確報出結構型別錯誤；(2) 角色 `name` 與 `description` 未阻擋 ASCII／C1 控制字元與 `<script>`／HTML 尖括號標籤；(3) 自訂角色（`code !== 'admin'` 且 `!isSystem`）若將名稱取為 `'系統管理員'`、`'System Admin'` 或 `'Administrator'`，會在帳號指派選單與系統稽核介面上造成社交工程偽冒混淆。
  - **加固檔案與修正方向**：修改 `src/lib/admin/access-roles/validate.ts`、`src/lib/admin/access-roles/service.ts`：(1) `parseAccessRole` 強制檢查 `!Array.isArray(r.permissions)` 時直接回傳 `'權限清單格式不正確'`；(2) `name` 與 `description` 嚴格攔截控制字元與 `< >` HTML 標籤；(3) 新增保留名稱防偽冒守衛：非系統內建管理員角色無論於新增或 `saveAccessRole` 編輯改名，一律禁止使用 `'系統管理員'`／`'system admin'`／`'administrator'` 保留名稱（內建系統角色自身維護不受影響）。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（`permissions` 傳入字串或物件等非陣列型別）**：明確回傳 `{ ok: false, error: '權限清單格式不正確' }` 阻擋（PASS）。
  2. **複查情境 B（角色名稱或說明夾帶 HTML 標籤或控制字元 `\u0007`）**：`parseAccessRole` 立即攔截（PASS）。
  3. **複查情境 C（自訂角色於新增或 `saveAccessRole` 編輯改名試圖偽冒「系統管理員 / System Admin」雙向攔截）**：雙向回傳保留名稱錯誤拒絕寫入（PASS）。

### ISS-083｜簽核中心（`/applications`）右側抽屜「快速退回」未強制退回理由必填，留空送出時靜默塞入預設字串（✅ 已修復）
- **明確發生情境**：簽核主管於 `/applications` 點開任一待簽單據的右側快速檢視抽屜，點擊「退回」後將「退回修改原因說明」輸入框留空並直接按「確認退回」：系統未像單據完整明細頁或郵件簽核頁一樣阻擋提示必填，而是直接完成退回，並在簽核軌跡自動寫入系統硬編碼的 `'請補充說明後重送'`，使申請人無從得知實際退回原因。
- **觸發條件與根因定位**：前端 `src/app/applications/approval-hub-client.tsx:494`（`handleQuickReturn`）未檢查 `reason.trim()` 非空；後端 `src/lib/applications/quick-actions.ts:137` 寫死 `const trimmed = reason.trim() || '請補充說明後重送'`，繞過底層 `returnStep` 的非空檢查。
- **關聯案例與證據**：`TC2-F20-S02`（`R2-0168`）／`TC2-F20-S02-optional-return-reason-bug.png`、`TC2-F20-F24-hub-drafts-email-tracking.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/applications/quick-actions.ts`、`src/app/applications/approval-hub-client.tsx`。
  - **修正方向**：徹底移除 `quickReturnFormAction` 中的 `'請補充說明後重送'` 靜默預設字串；當 `!reason.trim()` 時直接回傳 `{ ok: false, code: 'validation', error: '請填寫退回原因' }`，當超過 `1000` 字元時回傳長度上限錯誤；前端簽核中心快速抽屜將退回原因標示為必填（`*`），輸入空白時顯示紅字提示並禁用「確認退回」按鈕。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（傳入空字串或純空白字元 `\n\t  `）**：`quickReturnFormAction` 立即回傳 `{ ok: false, code: 'validation', error: '請填寫退回原因' }`，底層各表單退回 Action 呼叫次數為 `0`（PASS）。
  2. **情境 2（傳入超過 `1000` 字元之超長退回原因）**：立即回傳 `{ ok: false, code: 'validation', error: '退回原因不可超過 1000 字元' }`（PASS）。
  3. **情境 3（傳入合法退回理由）**：自動 `trim()` 去除前後空白並正確委派對應表單退回函式完成退回（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：初修已封堵簽核中心快速抽屜 `quickReturnFormAction`，但橫向複查全站其他簽核退回入口時發現兩處深層旁路：(1) AI 對話助理退回 Action `returnSubmissionFromChatAction`（`src/lib/ai-chat/actions.ts`）仍殘留 `reason.trim() || '（未填寫退回原因）'` 靜默補字邏輯且未限制 `1000` 字上限；(2) 工作流核心交易引擎 `decideCurrentStep`（`src/lib/workflow/tx.ts`）與郵件簽核 `submitEmailApprovalDecision`（`src/app/email-approval/actions.ts`）缺少統一的底層非空與 `<= 1000` 字元不變量強制把關。
  - **加固檔案與修正方向**：修改 `src/lib/workflow/tx.ts`、`src/lib/ai-chat/actions.ts`、`src/app/email-approval/actions.ts`：(1) 移除 `returnSubmissionFromChatAction` 之 `'（未填寫退回原因）'` 靜默預設字串，強制驗證非空與 `<= 1000` 字；(2) 於工作流最底層 `decideCurrentStep(..., decision === 'return')` 強制實施 `!trimmedReason`（拋出 `'請填寫退回原因'`）與 `trimmedReason.length > 1000`（拋出 `'退回原因不可超過 1000 字元'`）雙重交易級不變量，並同步於 `submitEmailApprovalDecision` 對齊 `1000` 字上限。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（直接呼叫底層交易引擎 `decideCurrentStep` 執行 `return` 但傳入純空白理由）**：底層引擎立即拋出 `'請填寫退回原因'` 中止交易（PASS）。
  2. **複查情境 B（退回理由超過 `1000` 字元跨入口防禦）**：底層 `decideCurrentStep` 與郵件外部簽核 `submitEmailApprovalDecision` 雙雙拒絕超長輸入（PASS）。
  3. **複查情境 C（AI 對話助理 `returnSubmissionFromChatAction` 旁路封堵）**：傳入空白或超過 `1000` 字時立即回傳錯誤且 `returnSubmissionStep` 呼叫次數為 `0`（PASS）。

### ISS-101｜用印工作台「重新套用 AI 預蓋位置」無條件覆蓋手動微調座標，且雙人同時點擊「確認蓋章並寄送」缺樂觀鎖會連產兩版（✅ 已修復）
- **明確發生情境**：
  1. **手動定位被覆蓋**：用印負責人於 `/seal-workbench/[taskId]` 將印鑑手動拖曳對齊至契約騎縫／簽署欄並儲存草稿後，若誤點「重新套用 AI 預蓋位置」，系統未跳出覆蓋確認提示，直接將使用者剛才手動微調好的座標全部洗掉重設；
  2. **雙人並行連產兩版**：兩位具 `seal_custodian` 權限的用印負責人同時開啟同一筆尚未蓋印的待用印任務（畫面上皆顯示準備產出 `v1`），兩人幾乎同時點擊「確認蓋章並寄送」時，後端未阻擋後到者，而是連續壓印並對外寄出 `v1` 與 `v2` 兩封正式用印版次信件。
- **觸發條件與根因定位**：`src/lib/seal-fulfillment/actions.ts:43` `rerunAiPreplacementAction` 固定傳入 `{ overwriteWorking: true }` 且前端無二次確認；`executeStampAndDeliverEdition` 僅在交易內取 `MAX(edition_number) + 1`，未接受並比對前端傳入之 `expectedNextEditionNumber` 樂觀鎖。
- **關聯案例與證據**：`TC2-F42-S10`（`R2-0440`）／`TC2-P6-S10-concurrency-consistency.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/seal-fulfillment/ai-preplace.ts`、`src/lib/seal-fulfillment/service.ts`、`src/lib/seal-fulfillment/actions.ts`、`src/app/seal-workbench/[taskId]/seal-workbench-editor.tsx`。
  - **修正方向**：
    1. **手動調整座標雙層覆蓋保護**：於 `ai-preplace.ts` 新增 `hasManualPlacementDifference()` 比對工作座標與 AI 建議座標（含騎縫章設定與儲存時間戳）；當偵測到已有手動調整且呼叫 `rerunAiPreplacementForTask` 未帶 `confirmOverwrite: true` 時，後端拒絕覆寫並回傳 `{ ok: false, requiresConfirm: true, error: '...' }`；前端 `SealWorkbenchEditor` 於本地拖曳微調或後端要求確認時皆先彈出 `useConfirmDialog` 二次確認對話框，確認後才帶 `confirmOverwrite: true` 執行；
    2. **正式壓印與寄送版次樂觀鎖**：`executeStampAndDeliverEdition` 新增 `expectedNextEditionNumber` 參數，於資料庫交易內以 `SELECT ... FOR UPDATE` 鎖定 `seal_fulfillment_tasks` 列後計算實際 `nextEditionNumber`；若與前端預期版次不符，立即回滾交易、清除已暫存之預壓印 PDF 產物（零孤兒檔殘留、零重複寄信），並回傳 `{ ok: false, conflict: true, error: '此用印任務剛由其他負責人產出新版次...' }` 觸發前端 `router.refresh()`。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（已有手動微調座標但未帶 `confirmOverwrite: true` 呼叫重跑 AI 預蓋）**：後端回傳 `{ ok: false, requiresConfirm: true }` 且完全不觸發 `update` 覆寫手動座標（PASS）。
  2. **情境 2（使用者二次確認帶 `confirmOverwrite: true` 重跑 AI 預蓋）**：正常重跑 AI 辨識並更新建議與工作座標（PASS）。
  3. **情境 3（雙負責人並行點擊「確認蓋章並寄送」同時預期產出 `v1`）**：後到者於交易鎖內偵測實際下一版已變為 `v2`（`expectedNextEditionNumber: 1 !== 2`），立即中止、清理預先寫入之 PDF 物件並回傳 `conflict: true`，絕不誤產 `v2` 或重複發信（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) 初修已為「確認蓋章並寄送（`executeStampAndDeliverEdition`）」加上版次樂觀鎖，但「儲存草稿定位（`saveWorkbenchDraftPlacements`）」尚未驗對 `expectedLatestEditionNumber` 且未寫入系統稽核紀錄——若負責人 A 在背後剛蓋章寄出新版次，負責人 B 持過期畫面點擊「暫存位置草稿」仍會無條件覆寫新工作座標；(2) `hasManualPlacementDifference()` 初修比對各章座標偏移，但若使用者在工作台「手動新增了一顆額外印章框或手動刪減了一顆 AI 建議印章框」（即 `workingBoxes.length !== aiBoxes.length`），須確保在所有分支下皆精準視為手動調整並要求 `confirmOverwrite`；(3) `executeStampAndDeliverEdition` 若傳入非正整數（如 `0`、`-1`、`1.5`）之 `expectedNextEditionNumber` 應直接拒絕。
  - **加固檔案與修正方向**：修改 `src/lib/seal-fulfillment/service.ts`、`src/lib/seal-fulfillment/actions.ts`、`src/lib/seal-fulfillment/ai-preplace.ts`、`src/app/seal-workbench/[taskId]/seal-workbench-editor.tsx`、`src/lib/admin/system-logs/queries.ts`：(1) `saveWorkbenchDraftPlacements` 新增 `expectedLatestEditionNumber` 交易級 `FOR UPDATE` 比對（過期時回傳 `conflict: true` 阻擋覆寫）並寫入 `seal_task.draft_placements_saved` 稽核與中文標籤；(2) 強化手動新增／刪減印章框數量差異偵測；(3) 嚴格攔截非正整數 `expectedNextEditionNumber`。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（雙人同時開啟工作台，A 已蓋章產出 `v1` 後 B 持舊版 `expectedLatestEditionNumber: 0` 點擊暫存草稿）**：交易鎖內檢出 `latestEdition !== 0` 立即回傳 `conflict: true` 阻擋覆寫（PASS）。
  2. **複查情境 B（手動新增／刪減印章框數量後未帶 `confirmOverwrite` 點重跑 AI 預蓋）**：精準偵測框數差異回傳 `requiresConfirm: true` 保護手動配置（PASS）。
  3. **複查情境 C（`executeStampAndDeliverEdition` 傳入 `0`／負數／小數版次防繞過 + 合法暫存寫入稽核）**：非法版次於壓印前立即攔截，合法暫存正確寫入 `seal_task.draft_placements_saved` 稽核（PASS）。

### ISS-100｜個人電子簽名 `setDefaultEmployeeSignature` 缺少列級鎖與部分唯一索引，雙分頁並行設預設時存在雙預設競態風險（✅ 已修復）
- **明確發生情境**：同一名員工在瀏覽器同時開啟兩個分頁的「我的電子簽名」管理對話框，在分頁 A 點擊將「簽名一」設為預設的同時，於分頁 B 點擊將「簽名二」設為預設：在高並行交叉提交下，資料庫可能同時留下兩筆 `is_default = true` 的個人簽名紀錄。
- **觸發條件與根因定位**：`src/lib/signatures/service.ts:138-159` 之 `setDefaultEmployeeSignature` 在 PostgreSQL 預設 `READ COMMITTED` 隔離等級下，先做無鎖 `SELECT`，再分兩句 `UPDATE`（先清空舊預設、再將目標設為 `true`），未對該員工簽名列加 `FOR UPDATE` 鎖或員工級 advisory lock；且 `drizzle/0047_electronic_signatures_and_seals.sql` 未建立 `(employee_id) WHERE is_default = true` 部分唯一索引。
- **關聯案例與證據**：`TC2-F41-S10`（`R2-0437`）／`TC2-P6-S10-concurrency-consistency.log`。
- **實際修正方向與程式變動**：
  - **新增／修改檔案**：新增資料庫遷移 `drizzle/0052_sprint2_medium_fixes.sql`（先自動正規化清理任何潛在重複預設列，再建立 `CREATE UNIQUE INDEX employee_signatures_one_default_per_employee_idx ON employee_signatures (employee_id) WHERE is_default = true`）；同步修改 `src/lib/db/schema.ts` 與 `src/lib/signatures/service.ts`。
  - **修正方向**：於 `setDefaultEmployeeSignature`、`createEmployeeSignature` 與 `deleteEmployeeSignature` 交易最前端統一取得員工級交易鎖 `pg_advisory_xact_lock(hashtext('employee_signatures:' || employee_id))` 並對該員工簽名列執行 `SELECT ... FOR UPDATE`；切換預設時先將舊預設列更新為 `is_default = false`，再將目標列更新為 `is_default = true`，由應用層序列化鎖與 PostgreSQL 部分唯一索引雙重保證任一時刻最多僅有 1 筆預設簽名。
- **三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫驗證 PASS）**：
  1. **情境 1（`setDefaultEmployeeSignature` 交易鎖與切換順序驗證）**：驗證交易內依序執行 `advisory_lock` → `FOR UPDATE` 列鎖 → 清空舊預設 → 設定新預設 → 寫入 `employee_signature.set_default` 稽核（PASS）。
  2. **情境 2（`createEmployeeSignature` 新增簽名並勾選設為預設）**：於同一鎖定交易內先將既有預設簽名降為 `false` 再寫入新預設簽名，避免違反部分唯一索引（PASS）。
  3. **情境 3（雙分頁並行競爭與刪除預設簽名自動遞補 + PostgreSQL 16 實庫 `23505` 唯一性強制驗證）**：刪除原預設簽名時自動將最新一筆剩餘簽名遞補為預設；並於本機 PostgreSQL 16 實庫直接測試強行插入第二筆 `is_default = true` 時，由 `employee_signatures_one_default_per_employee_idx` 立即拋出 `23505` 唯一索引衝突攔截（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) `deleteEmployeeSignature` 初修僅在「被刪除的那一筆原本是 `isDefault === true`」時才觸發遞補預設簽名；若歷史種子或異常匯入導致員工名下剩餘有效簽名原本皆為 `isDefault = false`，刪除其中一筆後剩餘有效簽名仍無任何預設簽章（缺乏自動自癒能力）；(2) 當員工帳號已被停用（`accessEnabled === false`）但舊 Session 尚未完全失效時，呼叫 `createEmployeeSignature`、`setDefaultEmployeeSignature`、`deleteEmployeeSignature` 未在開啟資料庫交易前統一攔截停用帳號。
  - **加固檔案與修正方向**：修改 `src/lib/signatures/service.ts`：(1) 升級 `deleteEmployeeSignature` 預設簽名不變量自癒機制——於同一鎖定交易內軟刪除目標簽名後，直接檢查已加鎖之剩餘有效簽名清單（`remainingActive`）：只要 `remainingActive.length > 0` 且其中沒有任何一筆為 `isDefault === true`，即自動將最新建立的一筆升格為唯一預設簽名；若刪的是最後唯一一筆簽名（`remainingActive.length === 0`），則乾淨結束不發多餘 `UPDATE`；(2) 三支個人簽名寫入函式統一前置檢查 `!actor || actor.accessEnabled === false`，於交易前立即攔截已停用帳號。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（歷史無預設狀態下刪除任一簽名之自動自癒升格）**：兩筆 `isDefault = false` 簽名刪除其一後，自動將剩餘有效簽名升格為 `isDefault = true`（PASS）。
  2. **複查情境 B（刪除員工最後唯一一筆簽名檔邊界安全）**：乾淨完成軟刪除並將 `isDefault` 歸為 `false`，不發出多餘遞補 `UPDATE`（PASS）。
  3. **複查情境 C（已停用員工 `accessEnabled = false` 呼叫新增／設預設／刪除簽名攔截）**：三支函式全數於進入 `db.transaction` 前拒絕（PASS）。

### ISS-095｜個人預設電子簽名（`F41` `employee_signatures`）未串接至 PDF 編輯器（`/tools/pdf-editor`），無法直接帶出系統預設簽名（✅ 已修復）
- **明確發生情境**：員工在頂部／左下角個人選單「我的電子簽名」精心手繪或上傳去背簽名並設為系統預設（已寫入伺服器 `employee_signatures` 表）後，進入工具箱 `/tools/pdf-editor` 開啟一份文件點選「手寫／簽章」工具準備簽署時，簽章面板卻是空的，完全沒有出現剛才設好的系統預設電子簽名（換電腦或換瀏覽器登入亦無法帶出）。
- **觸發條件與根因定位**：`src/app/tools/pdf-editor/handwriting-pad.tsx:31` 僅讀寫瀏覽器單機 `localStorage`（鍵名 `accsys_pdf_saved_signatures_v1`），未串接讀取伺服器端 `employee_signatures` 清單與預設簽章。
- **關聯案例與證據**：`TC2-F41-S01`、`TC2-F36-S01`（`R2-0288`、`R2-0296`）／`TC2-F41-personal-signatures-verification.log`、`TC2-F36-pdf-editor-verification.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/app/tools/pdf-editor/page.tsx`、`src/app/tools/pdf-editor/pdf-editor-loader.tsx`、`src/app/tools/pdf-editor/pdf-editor-app.tsx`、`src/app/tools/pdf-editor/handwriting-pad.tsx`。
  - **修正方向**：於 `/tools/pdf-editor/page.tsx` 伺服器端預先呼叫 `listMyEmployeeSignatures()` 載入目前登入員工之伺服器端個人電子簽名清單（`isDefault = true` 自動置頂）並傳入 `PdfEditorLoader` → `PdfEditorApp` → `HandwritingPad`；在簽章面板頂部新增「我的系統電子簽名」專屬區塊，自動標示「系統預設簽名」徽章、支援一鍵套用預設簽章插入 PDF 頁面，並提供「重新同步」按鈕（呼叫 `listMySignaturesAction()` 即時載入最新簽名），同時完整保留現場手繪與本機常用簽名相容性。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（伺服器端 `listMyEmployeeSignatures` 預設簽名置頂排序）**：員工擁有多筆個人電子簽名時，預設簽名（`isDefault: true`）穩定置於陣列第 1 筆供 PDF 編輯器直接一鍵帶出（PASS）。
  2. **情境 2（PDF 編輯器內點擊同步呼叫 `listMySignaturesAction`）**：正常通過登入檢查並回傳最新個人電子簽名清單（PASS）。
  3. **情境 3（尚未建立系統電子簽名之員工現場手繪退路相容）**：當伺服器簽名清單為空時，PDF 編輯器現場手繪筆跡邊界計算 `computeStrokesBoundingBox` 與本機簽署流程完全正常運作（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) 初修已支援從伺服器單向讀取 `employee_signatures` 帶入 PDF 編輯器，但員工若直接在 `/tools/pdf-editor` 手寫板上繪製新簽名並點「存為常用簽名」，原程式僅寫入單機 `localStorage` 而未回寫伺服器 `employee_signatures`（換瀏覽器或清快取即遺失），且若同一簽名同時存在伺服器與 `localStorage` 會出現重複卡片；(2) 若使用者在手寫畫布上僅輕點一下（單點筆跡 `points.length === 1`）或貼近負座標邊緣時，需確保 `computeStrokesBoundingBox` 絕不產生 `0×0` 零寬高或負起點。
  - **加固檔案與修正方向**：修改 `src/app/tools/pdf-editor/handwriting-pad.tsx`：(1) `handleSaveToPresets` 優先呼叫 `createMySignatureAction` 雙向同步儲存至伺服器端 `employee_signatures`（當伺服器 5 組額度已滿或離線時自動優雅降級保留於本機 `localStorage`）；(2) 新增並匯出 `deduplicateLocalSignaturesAgainstSystem()`，自動過濾非合法 `data:image/png;base64,` 損毀項目並剔除已存在於伺服器清單之重複簽名；(3) 加固 `computeStrokesBoundingBox` 對單點筆跡與畫布邊界夾限保證正整數寬高。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（雲端與本機重複簽名自動去重）**：`deduplicateLocalSignaturesAgainstSystem` 精準剔除與 `employee_signatures` 重複之圖檔，僅保留本機獨有簽名（PASS）。
  2. **複查情境 B（手寫板單點點擊與貼邊筆跡零維度防護）**：單一座標點筆跡經 `computeStrokesBoundingBox` 計算起點夾限 `>= 0` 且寬高恆為正整數（PASS）。
  3. **複查情境 C（伺服器 5 組簽名額度滿載降級與非 PNG 惡意本機資料過濾）**：5 組雲端簽名滿載時保留第 6 組合法本機簽名，並自動剔除偽裝 `image/svg+xml` 損毀項目（PASS）。

### ISS-074｜QA 測試登入密碼錯誤事件（`auth.qa_test_login_failed`）於系統日誌「登入登出紀錄」被誤顯示為綠色「登入」與驗證成功（✅ 已修復）
- **明確發生情境**：有人在 `/login` 點開「QA 測試帳號登入」輸入錯誤密碼嘗試登入被系統拒絕（後端寫入 `auth.qa_test_login_failed` 稽核事件）後，系統管理員打開 `/admin/system-logs?tab=auth` 查看登入登出日誌時，該筆失敗事件在畫面上竟顯示為**綠色「登入」成功徽章**、登入方式顯示「Google OIDC 單一登入」、說明顯示「驗證成功並建立連線工作階段」。
- **觸發條件與根因定位**：`src/lib/admin/system-logs/queries.ts` 之 `listAuthAuditLogs` 分支判斷僅處理了成功登入與登出，漏處理 `action === 'auth.qa_test_login_failed'`，導致落入預設的 Google OIDC 登入成功分支。
- **關聯案例與證據**：`TC2-F38-S13`、`TC2-F01-S12`（`R2-0006`、`R2-0027`）／`TC2-F38-S13-qa-failed-misleading-badge.png`、`TC2-F38-S02-ISS-074-auth-logs.png`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/admin/system-logs/queries.ts`、`src/app/auth/qa-login/route.ts`。
  - **修正方向**：
    1. 於 `src/app/auth/qa-login/route.ts` 補齊所有 QA 測試登入失敗情境（密碼不符、未登錄測試帳號、帳號已停用）之 `recordAudit({ action: 'auth.qa_test_login_failed', after: { reason, attemptedIdentifier, ip } })` 寫入；
    2. 於 `src/lib/admin/system-logs/queries.ts` 抽離並升級 `classifyAuthAuditRow()` 與 `listAuthAuditLogs()` SQL 篩選條件：凡 `action === 'auth.qa_test_login_failed'`（或任何 `*_failed`／`*_denied` 驗證失敗事件）一律歸類為 `eventType: 'login_denied'`、`status: 'denied'`（前端渲染紅色「登入失敗／拒絕存取」失敗徽章），登入方式精準顯示「QA 測試帳號登入」，摘要完整呈現失敗原因與嘗試登入之帳號識別碼，並納入 `statusFilter === 'denied'` 與關鍵字搜尋範圍。
- **三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫驗證 PASS）**：
  1. **情境 1（`auth.qa_test_login_failed` 狀態徽章、登入方式與失敗原因分類）**：`classifyAuthAuditRow` 精準回傳 `status: 'denied'`、`eventType: 'login_denied'`、`method: 'QA 測試帳號登入'` 與失敗帳號明細，絕不誤判為綠色 Google OIDC 成功（PASS）。
  2. **情境 2（成功之 QA 測試登入、Google OIDC 登入、登出與 OIDC 拒絕事件區分）**：驗證 `auth.qa_test_login`（成功 QA 登入）、`auth.login`（Google OIDC）、`auth.logout` 與 `auth.login_denied` 四類事件各自精準對應正確徽章與方式標籤（PASS）。
  3. **情境 3（QA 登入端點輸錯密碼實際寫入 `auth.qa_test_login_failed` + PostgreSQL 16 實庫 `denied` 篩選查詢）**：實測 `POST /auth/qa-login` 輸錯密碼回傳 `401` 並寫入含 `reason`／`attemptedIdentifier` 之稽核紀錄，且於 PostgreSQL 16 實庫執行 `listAuthAuditLogs({ statusFilter: 'denied' })` 查詢通過（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) `POST /auth/qa-login` 為匿名可觸達之表單端點，攻擊者可於 `username` 欄位刻意塞入換行符號 `\r\n`、C0/C1 控制字元、Unicode BiDi 雙向覆寫碼（`\u202E`）、零寬字元、`<script>` 尖括號或超長垃圾字串進行**稽核日誌偽造（Log Forgery）**；(2) 當同 IP 連續暴力猜測密碼觸發 `hitRateLimit` 頻率限制（`rate_limited`）時，初修在寫入稽核前即提早 `redirect` 返回，導致系統日誌缺少暴力破解速率攔截軌跡；(3) 若資料庫歷史列 `details.attemptedAccount` 為非字串巢狀物件，轉字串時須防範出現 `[object Object]`。
  - **加固檔案與修正方向**：修改 `src/lib/auth/qa-test-login.ts`、`src/app/auth/qa-login/route.ts`、`src/lib/admin/system-logs/queries.ts`：(1) 新增 `sanitizeAttemptedQaAccount()` 統一剝除 C0/C1 控制字元、BiDi 覆寫碼、零寬字元與 `<>` 尖括號並截斷至 `80` 字元，於寫入稽核與讀取渲染雙端雙重淨化；(2) 於 `/auth/qa-login` 觸發 `rate_limited` 時同步寫入 `auth.qa_test_login_failed`（`reason: 'rate_limited'`，附帶防洪保護）；(3) `classifyAuthAuditRow` 對 `rate_limited`、`qa_login_disabled` 與非字串 `attemptedAccount` 提供安全預設轉譯，徹底杜絕 `[object Object]`。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（控制字元、換行、BiDi `\u202E`、`<script>` 與超長帳號日誌偽造防禦）**：`sanitizeAttemptedQaAccount` 與 `classifyAuthAuditRow` 雙重淨化並截斷至 `<= 80` 字元（PASS）。
  2. **複查情境 B（暴力破解觸發 `rate_limited` 仍強制寫入紅色失敗稽核）**：`POST /auth/qa-login` 超額時回傳 `303 error=rate_limited`，寫入淨化後之 `reason: 'rate_limited'` 稽核並轉譯為「登入嘗試次數過多（觸發頻率限制）」（PASS）。
  3. **複查情境 C（非字串巢狀物件 `attemptedAccount` 防呆）**：`classifyAuthAuditRow` 安全回退為 `'未知 QA 測試帳號'`，零 `[object Object]` 洩出（PASS）。

### ISS-102｜一般表單草稿（`src/lib/form-drafts/service.ts`）之新增、修改、複製、刪除及 AI 草稿放棄 `abandonDraft` 未寫入系統稽核日誌（✅ 已修復）
- **明確發生情境**：員工在請購單／費用單儲存草稿、於 `/applications/drafts` 草稿庫點擊「複製草稿」或「刪除草稿」，或放棄一筆 AI 建立的草稿後，系統管理員至 `/admin/system-logs?tab=operations` 查詢該員工的操作紀錄時，完全查不到一般草稿建立、複製、刪除或 AI 草稿放棄之稽核軌跡。
- **觸發條件與根因定位**：`src/lib/form-drafts/service.ts` 全檔未呼叫 `recordAudit()`；`src/lib/ai-chat/drafts.ts` 之 `abandonDraft` 亦漏寫 `recordAudit()`。
- **關聯案例與證據**：`TC2-F21-S12`（`R2-0373`）／`TC2-P6-S12-audit-trail-verification.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/form-drafts/service.ts`、`src/lib/ai-chat/drafts.ts`、`src/lib/admin/system-logs/queries.ts`。
  - **修正方向**：於 `saveFormDraftForOwner` 寫入 `form_draft.created`（首次建立）與 `form_draft.updated`（更新暫存）、於 `duplicateFormDraftForOwner` 寫入 `form_draft.duplicated`（含來源草稿 ID）、於 `deleteFormDraftForOwner` 寫入 `form_draft.deleted`（含刪除前草稿標題與表單類型）、於 `abandonDraft` 寫入 `ai_draft.abandoned`；並於 `src/lib/admin/system-logs/queries.ts` 之 `ACTION_LABELS` 與 `form` 分類篩選器補齊全部草稿事件與中文標籤（`建立表單草稿`、`更新表單草稿`、`複製表單草稿`、`刪除表單草稿`、`放棄 AI 填單草稿`）。
- **三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫驗證 PASS）**：
  1. **情境 1（一般表單草稿首次建立與後續儲存更新）**：驗證 `saveFormDraftForOwner` 首次儲存寫入 `form_draft.created`，帶 `draftId` 更新時寫入 `form_draft.updated`（PASS）。
  2. **情境 2（草稿庫複製草稿與刪除草稿）**：驗證 `duplicateFormDraftForOwner` 寫入含 `sourceDraftId` 之 `form_draft.duplicated`，`deleteFormDraftForOwner` 寫入含 `before` 快照之 `form_draft.deleted`（PASS）。
  3. **情境 3（AI 草稿放棄 `abandonDraft` 與 `ACTION_LABELS` 正體中文對照 + PostgreSQL 16 實庫分類查詢）**：驗證 `abandonDraft` 寫入 `ai_draft.abandoned`，`actionLabel()` 對全部新增稽核代碼皆回傳正體中文標籤，且 PostgreSQL 16 實庫 `listSystemOperationAuditLogs({ category: 'form' })` 查詢通過（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) 一般表單草稿 `saveFormDraftForOwner` 與 `deleteFormDraftForOwner` 缺少時間戳樂觀鎖：若員工在雙分頁同時編輯同一筆表單草稿，分頁 B 較晚點暫存會無聲覆蓋分頁 A 剛更新的內容；(2) AI 草稿 `abandonDraft` 初修先 `SELECT` 確認 `status === 'draft'` 再執行 `UPDATE ... WHERE id = ?`（漏將 `status = 'draft'` 放入原子 `WHERE` 條件），若另一分頁同時完成送單（`status` 已變為 `'submitted'`），並行競爭下可能將已正式送出的 AI 草稿狀態覆寫為 `'abandoned'` 並寫入假放棄稽核；(3) AI 草稿重新命名 `renameApplicationDraft` 尚未寫入 `ai_draft.renamed` 稽核且亦需原子 `WHERE status = 'draft'` 保護，系統日誌 `ACTION_LABELS` 亦需補齊新增之草稿與掃毒稽核標籤。
  - **加固檔案與修正方向**：修改 `src/lib/form-drafts/service.ts`、`src/lib/form-drafts/actions.ts`、`src/lib/ai-chat/drafts.ts`、`src/lib/admin/system-logs/queries.ts`：(1) `saveFormDraftForOwner` 與 `deleteFormDraftForOwner` 新增 `expectedUpdatedAtMs` 樂觀鎖（以 PostgreSQL `ABS(EXTRACT(EPOCH FROM (updated_at - expected::timestamptz)) * 1000) <= 50` 原子比對，衝突時回傳 `{ ok: false, conflict: true, serverDraft }` 且零誤寫稽核）；(2) `abandonDraft` 與 `renameApplicationDraft` 均升級為 `WHERE id = ? AND owner_employee_id = ? AND status = 'draft'` 原子條件更新，僅在實際更新列數 `> 0` 時寫入 `ai_draft.abandoned`／`ai_draft.renamed` 稽核；(3) 於 `ACTION_LABELS` 完整補齊 `ai_draft.renamed`、`seal_task.draft_placements_saved`、`budget_code.import_scan_rejected`、`employee.import_scan_rejected` 等正體中文標籤。
- **複查新三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫驗證 PASS）**：
  1. **複查情境 A（雙分頁編輯一般表單草稿 `expectedUpdatedAtMs` 過期衝突攔截 + PostgreSQL 16 實庫 `timestamptz` 述詞驗證）**：過期時間戳回傳 `conflict: true` 並附最新 `serverDraft`、不寫假稽核；並於 PostgreSQL 16 實庫驗證時間戳容差 SQL 述詞精準放行最新寫入、阻擋過期覆寫（PASS）。
  2. **複查情境 B（AI 草稿送出與放棄並行競爭之原子 `WHERE status = 'draft'` 防護）**：草稿已變為 `submitted` 時 `abandonDraft` 更新 `0` 列安全返回 `false` 且零假稽核（PASS）。
  3. **複查情境 C（`renameApplicationDraft` 寫入 `ai_draft.renamed` 稽核與 `actionLabel` 全數正體中文化驗證）**：成功改名寫入含新舊標題之 `ai_draft.renamed` 稽核，全部新增動作代碼中文標籤轉譯通過（PASS）。

---

## 4. 輕微問題（第三優先｜介面中文化、指標語意、Hydration 與測試種子，共 7 筆 — ✅ 已完成初修與二次深度複查加固，累計 42 情境＋PostgreSQL 16 實庫驗收通過）

修復原則：消除管理後台、案件追蹤、郵件通知與系統日誌殘留的英文列舉代碼、統一首頁「待我簽核」卡片語意與清單筆數、徹底根除剩餘 React Hydration Mismatch 警告並對齊本機開發測試人設複數角色種子。**本節 7 筆輕微問題（批次 B5）不僅已完成初修（21 個初修情境，`src/lib/__tests__/minor-issues-remediation.test.ts`），更已完成二次深度複查（Re-Audit）相鄰頁面、包裝函式、功能開關連動與全站客戶端元件清零加固，每筆再新增 3 個全新對抗／邊界複查情境（新增 21 個複查情境，`src/lib/__tests__/minor-issues-reaudit.test.ts`，合計 42 個自動化情境）搭配 PostgreSQL 16 實庫驗證 100% 通過。**

### ISS-099｜系統日誌（`/admin/system-logs`）仍有 7 項稽核動作代碼漏列中文對照標籤，畫面直接顯示原始英文代碼（✅ 已修復＋複查加固）
- **明確發生情境**：管理員在執行部門搬移、指派／移除職務持有人、派發年度預算、保管人／清點人確認財產盤點明細，或於 AI 草稿移除全部附件後，開啟 `/admin/system-logs` 檢視系統操作紀錄時，動作欄未顯示中文，而是直接顯示 `org.department.moved`、`org.job_role.holder_added`、`org.job_role.holder_removed`、`budget_code.dispatch_sent`、`asset_inventory_line.custodian_confirmed`、`asset_inventory_line.inspector_confirmed`、`ai_draft.files_removed_all` 等 7 個原始英文代碼。
- **觸發條件與根因定位**：稽核事件本身皆已正確寫入資料庫，惟 `src/lib/admin/system-logs/queries.ts` 之 `ACTION_LABELS` 字典漏列上述 7 個鍵值及部分同家族組織／預算／匯入掃毒攔截鍵值。
- **關聯案例與證據**：`TC2-F04-S12`、`TC2-F25-S12`、`TC2-F28-S12`、`TC2-F33-S12`（`R2-0312`、`0386`、`0397`、`0417`）／`TC2-P6-S12-audit-trail-verification.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/admin/system-logs/queries.ts`。
  - **修正方向**：(1) 於 `ACTION_LABELS` 完整補齊報告指明之 7 項代碼（`org.department.moved` →「搬移部門層級」、`org.job_role.holder_added` →「指派職務持有人」、`org.job_role.holder_removed` →「移除職務持有人」、`budget_code.dispatch_sent` →「派發年度預算填報通知」、`asset_inventory_line.custodian_confirmed` →「保管人確認盤點明細」、`asset_inventory_line.inspector_confirmed` →「清點人確認盤點明細」、`ai_draft.files_removed_all` →「清空 AI 草稿全部附件」），並主動盤點全專案所有 `recordAudit*` 呼叫，一併補齊同家族 `org.department.activated/deactivated`、`org.job_role.primary_set/activated/deactivated`、`org.group.activated/deactivated/members_set`、`budget_code.enabled/disabled`、`employee.import_scan_rejected` 等標籤；(2) 擴充 `ENTITY_TYPE_LABELS`（涵蓋 `org_department`、`org_job_role`、`org_group`、`budget_code_import`、`employee_import`、`asset_inventory_line`、`ai_application_draft` 等後台實體）並匯出 `ACTION_LABELS`、`ENTITY_TYPE_LABELS`、`actionLabel`、`entityTypeLabel` 供自動化回歸測試守門；(3) 於 `SYSTEM_OP_WHERE_SQL`、`classifySystemOp` 與 `summarizeSystemOp` 補入 `employee.import_scan_rejected` 歸類與摘要。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（回報 7 項漏譯代碼與同家族動作完整中文化檢驗）**：逐一驗證回報之 7 項代碼與同家族組織、預算、盤點、匯入掃毒攔截共 19 項關鍵動作經 `actionLabel()` 轉換後皆命中 `ACTION_LABELS` 且輸出繁體中文，零原始英文代碼回退（PASS）。
  2. **情境 2（全專案原始碼 AST／正則靜態掃描防漏守門）**：自動遞迴掃描 `src/` 下所有正式 `.ts`／`.tsx` 檔案內超過 80 種 `recordAudit`／`recordAuditEvent` 之 `action` 字面量，驗證 **100% 命中繁體中文標籤**（未翻譯清單為空陣列 `[]`），根絕未來新增稽核動作漏譯（PASS）。
  3. **情境 3（實體類型備援標籤 `entityTypeLabel` 與系統操作 SQL 分類覆蓋）**：驗證 12 種管理與業務稽核 `entityType` 皆輸出中文名稱，且 `queries.ts` 已將員工名冊匯入掃毒攔截納入系統操作篩選（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：(1) 組織管理模組並非直接呼叫 `recordAudit`，而是透過包裝函式 `recordOrgAudit(db, { entityType: 'org_level' | 'department' | 'job_role' | 'employee_group' | 'approval_delegation' | 'filing_agent', ... })` 寫入稽核，而初修 `ENTITY_TYPE_LABELS` 僅收錄帶 `org_` 前綴之別名，未收錄實際入庫之無前綴 `department`、`job_role`、`employee_group`、`approval_delegation`、`filing_agent` 以及用印／附件相關 `seal_task`、`attachment`、`attachment_seal_placement` 與各舊版表單實體類型；此外 `listSystemOperationAuditLogs` 之 `LEFT JOIN departments` 僅比對 `ae.entity_type = 'org_department'`，導致真實寫入 `entity_type = 'department'` 時無法關聯回填部門中文名稱；(2) `summarizeSystemOp` 在組裝摘要文字時，對規章 `details.category`（如 `hr_attendance` 或舊版 `hr`）、職務代碼 `details.code`（如 `general_affairs`）、員工異動欄位鍵名（如 `departmentId, title`）直接插值英文原碼；`roleLabel()` 亦漏列 `seal_custodian`（「用印管理員」）；(3) `listSystemOperationAuditLogs` 之 SQL `WHERE` 過濾漏納 `seal_task.%`、`attachment.%`、`staged.%`（導致用印工作台蓋章、附件上傳／掃毒攔截在「系統操作紀錄」分頁被濾除），且 `/admin/system-logs/page.tsx` 之 `permissionActionBadgeClass` 漏處理複數角色變更 `employee.roles_changed`。
  - **加固檔案與修正方向**：修改 `src/lib/admin/system-logs/queries.ts` 與 `src/app/admin/system-logs/page.tsx`：(1) `ENTITY_TYPE_LABELS` 補齊全部 24+ 種真實入庫實體類型（含 `recordOrgAudit` 全系列、用印、附件與所有新舊表單實體），並將部門 JOIN 條件升級為 `ae.entity_type in ('department', 'org_department')`；(2) 新增 `JOB_ROLE_CODE_LABELS`、`EMPLOYEE_FIELD_LABELS`、規章分類雙軌中文映射（同時支援 `getRegulationCategoryMeta` 正式鍵值如 `hr_attendance` →「出勤與差旅」與歷史簡碼如 `hr` →「人事與差勤」）並於 `roleLabel` 補齊 `seal_custodian` →「用印管理員」；(3) 將 `seal_task.%`、`attachment.%`、`staged.%` 完整納入 `SYSTEM_OP_WHERE_SQL`、`category = 'form'` 篩選、`classifySystemOp` 與 `summarizeSystemOp`，並於 `page.tsx` 補齊 `employee.roles_changed` 徽章樣式。
- **複查新三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫複查 PASS）**：
  1. **複查情境 A（全專案含 `recordOrgAudit` 包裝函式之全數 `entityType` 與動作代碼 100% 中文化對帳）**：掃描並逐一驗證 `org_level`、`department`、`job_role`、`employee_group`、`approval_delegation`、`filing_agent`、`seal_task`、`attachment`、`attachment_seal_placement` 及所有表單實體經 `entityTypeLabel()` 皆輸出正體中文，零英文 snake_case 洩漏（PASS）。
  2. **複查情境 B（`summarizeSystemOp` 摘要內嵌規章分類、職務代碼、員工異動欄位與 `seal_custodian` 角色全面中文化）**：驗證規章 `hr` → `規章：［人事與差勤］...`、`hr_attendance` → `規章：［出勤與差旅］...`、職務 `general_affairs` → `組織設定：總務`、簽核代理／代填經辦無名稱時回退中文實體名、員工異動欄位 `departmentId, title` → `（異動欄位：部門、職稱）`、用印版次與附件掃毒攔截摘要全數為正體中文（PASS）。
  3. **複查情境 C（PostgreSQL 16 實庫執行 `listSystemOperationAuditLogs` 跨分類查詢與 `seal_task`/`attachment`/`staged` SQL 覆蓋驗證）**：確認 SQL 同時涵蓋 `seal_task.%`、`attachment.%`、`staged.%` 與雙部門實體 JOIN，並直連本機 PostgreSQL 16 實測 `all`／`form`／`org` 分類查詢穩定通過（PASS）。

### ISS-090｜公告管理後台清單（`/admin/announcements`）與編輯頁將優先級、分類與狀態直接渲染原始英文列舉值（✅ 已修復＋複查加固）
- **明確發生情境**：系統管理員開啟 `/admin/announcements` 檢視已發布的重要或緊急公告時，列表狀態欄顯示中英夾雜的 `已發布 · important`、`已發布 · urgent`；點進 `/admin/announcements/[id]/edit` 編輯頁（以及員工前台 `/announcements/[id]` 明細頁）時，標題下方副標題列更直接顯示英文列舉碼 `general · published · important` 或 `general · withdrawn · normal`。
- **觸發條件與根因定位**：`src/app/admin/announcements/page.tsx:41`、`src/app/admin/announcements/[id]/edit/page.tsx:55` 與 `src/app/announcements/[id]/page.tsx:52` 直接插值輸出 `a.priority`、`row.category`、`row.status` 原始欄位值，未共用統一中文映射函式。
- **關聯案例與證據**：`TC2-F30-S01`（`R2-0251`）／`TC2-F30-S01-ISS-090-english-enum.png`、`TC2-F30-F32-company-info-hub.log`。
- **實際修正方向與程式變動**：
  - **新增／修改檔案**：新增共用中文化模組 `src/lib/announcements/labels.ts`，並更新 `src/app/admin/announcements/page.tsx`、`src/app/admin/announcements/[id]/edit/page.tsx`、`src/app/announcements/[id]/page.tsx`。
  - **修正方向**：集中定義 `ANNOUNCEMENT_CATEGORY_LABELS`（`general` 一般行政、`hr` 人資福委、`finance` 財會稅務、`it` 資訊安全、`facility` 總務廠務、`policy` 制度規章）、`ANNOUNCEMENT_STATUS_LABELS`（草稿／預約發布／已發布／已過期／已撤下）、`ANNOUNCEMENT_PRIORITY_LABELS`（一般／重要／緊急）與受眾範圍標籤；提供 `formatAnnouncementListMeta()`（一般優先級精簡顯示狀態、重要／緊急顯示「已發布 · 重要」／「已發布 · 緊急」）與 `formatAnnouncementDetailSubtitle()`（完整格式化分類、狀態、優先級、置頂與受眾範圍），並同步套用至後台列表、後台編輯頁與員工前台公告明細頁。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（後台公告列表狀態與優先級全組合中文化）**：驗證 `published`/`scheduled`/`withdrawn`/`draft`/`expired` 搭配 `normal`/`important`/`urgent` 經 `formatAnnouncementListMeta` 均輸出純繁體中文（如 `'已發布 · 重要'`、`'預約發布 · 重要'`、`'已撤下'`）（PASS）。
  2. **情境 2（編輯頁與前台明細頁五維副標題格式化）**：驗證 `formatAnnouncementDetailSubtitle` 涵蓋 6 大分類、5 種狀態、3 種優先級、置頂標記與 3 種受眾範圍（全公司／指定部門 N 個／指定員工 N 人），輸出如 `'一般行政 · 已發布 · 重要 · 置頂 · 受眾：全公司'`（PASS）。
  3. **情境 3（三處頁面接線檢核與未知擴充碼安全回退）**：驗證後台列表、後台編輯頁與員工明細頁均已改用共用 helper 且無裸英文列舉插值；遇未來未知自訂碼時安全回退原字串不崩潰（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：深入巡檢員工前台公告總覽頁 `/announcements`、可展開卡片網格 `AnnouncementsExpandableGrid` 與公告附件列表 `AnnouncementFiles` 時發現 3 處相鄰漏譯：(1) `src/app/announcements/page.tsx:58-60` 在中文語系下當公告受眾非全公司時，硬編碼渲染英文 **`Dept (${a.departmentIds.length})`** 與 **`Members (${a.employeeIds.length})`**；(2) `AnnouncementsExpandableGrid` 與 `AnnouncementFiles` 當附件掃毒狀態非 `'clean'`（如 `'pending'`、`'scanning'`、`'unscanned'`、`'infected'`、`'failed'`）時，徽章直接顯示原始英文 `f.scanStatus`；(3) `AnnouncementsExpandableGrid` 僅維護局部 4 個分類字典（漏列 `facility` 總務廠務、`policy` 制度規章），導致該兩類公告在前台展開卡片退回顯示英文 `'facility'`／`'policy'`。
  - **加固檔案與修正方向**：修改 `src/lib/announcements/labels.ts`、`src/app/announcements/page.tsx`、`src/app/announcements/announcements-expandable-grid.tsx` 與 `src/app/announcements/announcement-files.tsx`：(1) 於 `announcementAudienceLabel(row, locale)` 支援 `zh`／`en` 語系（中文輸出「全公司」／「指定部門 N 個」／「指定員工 N 人」），並替換 `announcements/page.tsx` 硬編碼之 `Dept (...)`／`Members (...)`；(2) 新增 `ATTACHMENT_SCAN_STATUS_LABELS` 與 `formatAttachmentScanStatusLabel(status, locale)` 完整涵蓋 8 種掃毒狀態（`clean` 掃描安全、`unscanned` 未掃描、`pending` 待掃毒、`scanning` 掃毒中、`infected` 偵測到威脅、`quarantined` 已隔離、`failed` 掃毒失敗、`error` 掃毒異常）；(3) `AnnouncementsExpandableGrid` 拔除局部殘缺字典，全面改接共用 `announcementCategoryLabel` 與 `formatAttachmentScanStatusLabel`。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（員工前台 `/announcements` 受眾範圍中英雙語標籤與零硬編碼 `Dept`/`Members` 檢驗）**：驗證 `all`／`departments`／`employees` 受眾於中文模式精準輸出「全公司」／「指定部門 3 個」／「指定員工 5 人」，且 `announcements/page.tsx` 已徹底移除硬編碼 `Dept (` 與 `Members (`（PASS）。
  2. **複查情境 B（`AnnouncementsExpandableGrid` 真實 SSR 渲染 `facility`／`policy` 分類與待掃毒／染毒附件徽章）**：以 `renderToStaticMarkup` 實測渲染含 `facility`、`policy` 分類及 `clean`／`pending`／`infected` 附件之展開卡片，確認 HTML 完整輸出「總務廠務」、「制度規章」、「掃描安全」、「待掃毒」、「偵測到威脅」且零裸英文列舉碼（PASS）。
  3. **複查情境 C（`AnnouncementFiles` 全部 8 種掃毒狀態轉換與大小寫／空白正規化韌性）**：驗證 `' CLEAN '`、`'Pending'`、`'quarantined'`、`'failed'` 等全數精準轉為正體中文標籤，空值安全回退「未掃描」（PASS）。

### ISS-086｜全公司簽核追蹤（`/case-tracking`）清單顯示資產異動申請單摘要時，直接輸出英文列舉碼 `【custodian_change】`（✅ 已修復＋複查加固）
- **明確發生情境**：管理員或具全公司查閱權之財會開啟 `/case-tracking`（以及郵件內簽核明細信／通知信 HTML），在檢視或篩選「資產異動申請單」時，單據摘要欄或明細表直接顯示 `【custodian_change】...`（或 `borrow`、`scrap`、`location_change` 等英文代碼），而非中文「【保管人異動】」。
- **觸發條件與根因定位**：`src/lib/ai-chat/form-facts.ts`（供簽核追蹤與 AI 催簽摘要共用之 `loadCustomFactsBatch`）、`src/lib/case-tracking/all-documents.ts`（舊版資產異動表 `assetTransfers` 查詢）及 `src/lib/email/submission-detail-html.ts`（郵件簽核 HTML 明細表）均直接串接資料庫內儲存之異動類型列舉原值，未經中文映射轉換。
- **關聯案例與證據**：`TC2-F24-S01`（`R2-0194`）／`TC2-F24-S01-S13-case-tracking-truncated.png`、`TC2-F20-F24-hub-drafts-email-tracking.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/asset-transfers/constants.ts`、`src/lib/ai-chat/form-facts.ts`、`src/lib/case-tracking/all-documents.ts`、`src/lib/email/submission-detail-html.ts`。
  - **修正方向**：於 `constants.ts` 新增 `formatAssetTransferTypeLabel(code)` 與 `formatAssetTransferTypesLabel(codes)`，除完整涵蓋全部 8 種標準異動代碼（`custodian_change`、`department_change`、`location_and_custodian_change`、`scrap`、`donate`、`sale`、`lend`、`return_from_loan`）外，亦向下相容歷史別名（如 `borrow` →「借入」、`location_change` →「放置位置異動」、`transfer` →「移轉」、`return` →「歸還」）；並將 `form-facts.ts`（已核准資產明細列與簽核中 JSON 草稿列雙路徑）、`all-documents.ts` 與 `submission-detail-html.ts`（自訂表單明細、舊表表頭與舊表明細共 3 處）全面改經該 helper 輸出繁體中文。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（8 種標準異動碼、歷史別名與空值邊界轉換）**：驗證全部 8 種標準列舉碼、前後含空白之歷史別名（`'  borrow  '` → `'借入'`、`'location_change'` → `'放置位置異動'`）、多選陣列串接與 `null`／空陣列邊界皆精準輸出繁體中文（PASS）。
  2. **情境 2（簽核追蹤 `all-documents.ts` 與 `form-facts.ts` 雙路徑接線檢驗）**：確認自訂資產異動單（已入帳明細與簽核中草稿 JSON）與舊版資產異動單摘要均已套用中文映射，完全移除裸英文插值（PASS）。
  3. **情境 3（郵件簽核與通知信 HTML 明細同步中文化）**：確認 `submission-detail-html.ts` 自訂表單明細列、舊表表頭與舊表明細三處異動原因欄均已接入中文化 helper，徹底消除郵件內英文列舉碼（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：複查單據「明細頁本身」與「舊版表單升版相容性」時發現 3 處殘留破口：(1) 自訂表單明細頁 `src/app/f/[key]/[id]/page.tsx:354` 渲染「已入帳資產異動紀錄（`detail.assetLines`）」表格時，以及舊版資產異動單明細頁 `src/app/asset-transfers/[id]/page.tsx`（表頭 `transferTypes` 與明細列 `l.reason`），使用的是局部 `ASSET_TRANSFER_TYPE_LABELS[x] ?? x`，未經 `formatAssetTransferTypeLabel()`，若遇到歷史別名（`borrow`、`location_change`、`disposal`）或大寫匯入碼（`CUSTODIAN_CHANGE`）仍會直接露出英文原碼；(2) 自訂表單通用欄位渲染器 `src/app/f/submission-fields.tsx`（`fieldText`／`cellNode`）在渲染 `select`／`radio`／`checkboxes` 欄位時僅查表當前表單版本之 `field.options`，若歷史單據儲存了表單改版前已移除之舊異動代碼，查無 `option` 即退回顯示英文 snake_case；(3) `formatAssetTransferTypeLabel` 尚未做 `.toLowerCase()` 大小寫正規化，且可再擴充 `disposal`（報廢處分）、`loss`（遺失除帳）等歷史匯入別名。
  - **加固檔案與修正方向**：修改 `src/lib/asset-transfers/constants.ts`、`src/app/f/[key]/[id]/page.tsx`、`src/app/asset-transfers/[id]/page.tsx` 與 `src/app/f/submission-fields.tsx`：(1) `formatAssetTransferTypeLabel` 補上 `.trim().toLowerCase()` 大小寫正規化並擴充 `LEGACY_ASSET_TRANSFER_TYPE_ALIASES`（涵蓋 `disposal`、`loss`、`department_change`、`return_from_loan` 等）；(2) 將 `/f/[key]/[id]/page.tsx` 與 `/asset-transfers/[id]/page.tsx` 全面改接 `formatAssetTransferTypeLabel`／`formatAssetTransferTypesLabel`；(3) 於 `submission-fields.tsx` 當 `reason`／`transferType`／`transferTypes`／`transfer_type` 欄位之值不在當前 `options` 內時，自動透過 `formatAssetTransferTypeLabel` 安全轉譯為正體中文（且不影響非資產欄位之自訂選項）。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（大寫／混合大小寫、空白包裹、全半形逗號串接與擴充歷史別名正規化）**：驗證 `'CUSTODIAN_CHANGE'`、`'  Location_Change '`、`'DISPOSAL'`、`'Loss'` 及 `'CUSTODIAN_CHANGE, borrow，lend'` 全數精準輸出正體中文（PASS）。
  2. **複查情境 B（自訂表單通用渲染器 `SubmissionFields`／`fieldText` 舊版異動代碼降級相容與 SSR HTML 檢驗）**：當表單 schema `options` 僅剩 `other` 時，歷史單據之 `custodian_change`、`location_change`、`borrow` 於單選、多選與表格明細列 SSR HTML 中皆自動轉譯為「保管人異動」、「放置位置異動」、「借入」，且非資產自訂選項維持原樣不受干擾（PASS）。
  3. **複查情境 C（單據明細頁 `/f/[key]/[id]` 與舊版 `/asset-transfers/[id]` 全面接線檢核）**：確認兩處明細頁均已改用 `formatAssetTransferType(s)Label` 與 `formatTaipeiDateTime`，徹底移除局部 `ASSET_TRANSFER_TYPE_LABELS[...]` 裸查表（PASS）。

### ISS-076｜`/dashboard` 首頁第一張 KPI 卡片「待我簽核」綁定綜合待辦總數，與同頁下方「待我簽核單據」清單筆數矛盾（✅ 已修復＋複查加固）
- **明確發生情境**：當登入者（例如 `0065` 吳旭東）名下目前有 `0` 張待簽核表單，但有其他類型待辦（如待蓋章用印工作台任務、待確認財產盤點或待填年度預算）時，開啟 `/dashboard` 首頁會看到上方第一張大數字卡片寫著 **「待我簽核：3」**，但緊接著正下方的「待我簽核單據」區塊卻顯示 **「目前沒有待簽核單據（0 筆）」**，同頁上下數字互相矛盾。
- **觸發條件與根因定位**：第一輪修復 `ISS-024` 時將 `src/app/dashboard/page.tsx` 第一張卡片數值改綁綜合待辦總和 `taskCounts.total`，卻保留卡片標題為「待我簽核」且導向 `/applications?status=to_approve`，造成指標語意與下方待簽單據表格不一致。
- **關聯案例與證據**：`TC2-F40-S01`（`R2-0036`）／`TC2-F40-S01-S09-ISS-076-dashboard.png`。
- **實際修正方向與程式變動**：
  - **新增／修改檔案**：新增純函式模組 `src/lib/dashboard/metrics.ts`（`computeDashboardTaskMetrics`），並更新 `src/lib/approvals/pending-count.ts` 與 `src/app/dashboard/page.tsx`。
  - **修正方向**：(1) 於 `pending-count.ts` 明確拆分回傳 `pendingApprovals`、`returnedForms` 與包含問卷待辦之 `total`；(2) 於 `computeDashboardTaskMetrics` 將首頁第一張 KPI 卡片 **「待我簽核」** 數值嚴格綁定實際待簽單據數 `pendingApprovalCount`（與同頁下方「待我簽核單據」表格及「查看全部 (N) →」100% 一致，且無用印執行權限者自動排除用印待辦）；(3) 於卡片副標與頁首快捷按鈕獨立呈現 **「我的待辦總計 (M)」**，並在有非簽核專項待辦時渲染可點擊分項膠囊（待蓋章用印 → `/seal-workbench`、待確認財產盤點 → `/assets/mine`、待填年度預算 → `/my-tasks/budget`、待填問卷調查 → `/surveys`），所有連結皆對準真實存在之路由頁面；下方待簽表格為 0 筆但有其他專項待辦時亦顯示友善引導提示。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（0 張待簽單據＋多項專項待辦重現情境）**：重現 `0065` 吳旭東名下 `0` 張待簽單但有 `2` 筆用印、`1` 筆盤點、`1` 筆預算待辦時，`pendingApprovalCount` 嚴格為 `0`（與下方空表格一致），`otherTaskCount = 4`、`totalTodoCount = 4`，並產出三顆對應專項待辦分流膠囊（PASS）。
  2. **情境 2（混合待簽、退回補件與專項待辦分流及路由實體存在性檢驗）**：驗證同時有 `3` 張待簽、`2` 張退回、`2` 筆預算與 `1` 份問卷時各指標精準不重疊（`totalTodoCount = 8`），且自動檢查所有 `otherTaskBreakdown` 指向之 `src/app/.../page.tsx` 檔案皆真實存在（絕不導向不存在的 `/my-tasks` 空根路徑）（PASS）。
  3. **情境 3（無用印權限一般員工過濾與首頁上下綁定一致性）**：驗證 `canExecuteSeals = false` 時自動排除用印計數，且 `dashboard/page.tsx` 上方 KPI 卡片與下方清單標題均統一綁定 `metrics.pendingApprovalCount`（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：交叉檢查「系統功能授權開關（Feature Flags）」與「首頁／左側導覽列 AppShell 待辦徽章」之連動時發現 3 處不一致：(1) 當管理員於後台關閉 `seal_request_module`、`asset_management_module`、`budget_management_platform` 或 `company_info_hub` 時，`computeDashboardTaskMetrics` 仍將資料庫既有待蓋章、待盤點、待填預算與待填問卷計入 `otherTaskCount` 與 `totalTodoCount`，並渲染點擊後會被模組關閉守衛擋下的死連結膠囊（同理首頁財會管理卡片與最新公司公告區塊亦未依功能開關過濾）；(2) 左側導覽列 `src/app/components/app-shell.tsx:287` 計算「簽核與待辦」紅點徽章時，僅檢查 `flags.seal_request_module` 而漏檢登入者是否具備 `canExecuteSeals` 權限，若無用印權限之員工收到 `pendingSealTasks > 0` 會導致側欄徽章與首頁 `totalTodoCount` 不一致；(3) 首頁「待辦總計」頂部快捷入口之目標連結可依實際待辦類型智慧導向（如僅有退回單時直達 `/applications?tab=mine`，僅有單一專項待辦時直達該專項工作台）。
  - **加固檔案與修正方向**：修改 `src/lib/dashboard/metrics.ts`、`src/app/dashboard/page.tsx` 與 `src/app/components/app-shell.tsx`：(1) `computeDashboardTaskMetrics` 新增 `featureFlags` 參數與負數／`NaN` 安全正規化 `safeNonNegativeInt()`，對應模組關閉時自動將該專項待辦歸零並隱藏分流膠囊，同時新增智慧導向欄位 `primaryTodoHref`；(2) `dashboard/page.tsx` 讀取 `getSystemFeatureFlags()` 傳入 `computeDashboardTaskMetrics`，並依開關動態過濾「最新公司公告」區塊與財會管理卡片（預算／財產／盤點）；(3) `app-shell.tsx` 將側欄徽章公式統一加固為 `flags.seal_request_module && canExecuteSeals ? pendingSealTasks : 0`，確保側欄與首頁待辦總計在所有角色與功能開關組合下 100% 恆等。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（逐一或全部關閉用印／資產／預算／企業資訊功能開關時待辦計數同步歸零且不渲染死連結膠囊）**：驗證四大模組全關時 `otherTaskCount = 0`、`otherTaskBreakdown = []`、`totalTodoCount = pendingApprovals + returnedForms`；僅開預算模組時精準只保留預算膠囊（PASS）。
  2. **複查情境 B（側邊欄 `AppShell` 徽章公式與首頁 `totalTodoCount` 全矩陣恆等檢驗）**：以 6 組角色權限 × 功能開關排列組合進行全矩陣對帳，確認側欄徽章數與首頁 `metrics.totalTodoCount` 100% 相等（PASS）。
  3. **複查情境 C（`primaryTodoHref` 智慧導向優先序與負數／`NaN` 髒資料安全夾擠）**：驗證有待簽→`/applications?status=to_approve`、僅有退回→`/applications?tab=mine`、僅有單一專項待辦→直達該專項路由，且負數或 `NaN` 輸入安全夾擠為 `0`（PASS）。

### ISS-088｜個人通知中心（`/notifications`）載入時觸發 React Hydration Mismatch 警告，且單列同時渲染行動／桌機雙份子節點（✅ 已修復＋複查加固）
- **明確發生情境**：員工在有未讀或歷史通知的狀態下開啟 `/notifications`（桌機版或 `375px` 手機版 Safari 皆可重現），瀏覽器 Console 報出 `Hydration failed` 警告（指向 `src/app/notifications/page.tsx:80:25`），且檢視 DOM 結構可見每一列 `<li>` 內重複渲染了 `md:hidden` 與 `hidden md:block` 兩套相同的單號連結與「標示已讀」按鈕。
- **觸發條件與根因定位**：`src/app/notifications/page.tsx` 每列同時輸出行動版與桌機版兩套重複互動節點（雙份 `<Link>` 與雙份 `<MarkReadButton>`），且根佈局 `src/app/layout.tsx` 未關閉 iOS Safari `formatDetection`（Safari 自動將通知內單號／日期字串改寫注入 `<a href="tel:...">` 破壞結構），導致 SSR 與客戶端水合不一致。
- **關聯案例與證據**：`TC2-F23-S01`、`TC2-F23-S14`（`R2-0188`、`R2-0381`）／`TC2-F20-F24-hub-drafts-email-tracking.log`、`TC2-P6-S14-mobile-and-stage3-rerun.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/app/notifications/page.tsx`、`src/app/layout.tsx`。
  - **修正方向**：(1) 將 `/notifications` 每一筆通知 `<li>` 徹底重構為**單一響應式 CSS Grid 列**（桌機 `md:grid-cols-[84px_164px_1fr_116px_96px]`、手機單欄堆疊），每筆通知在 DOM 中**僅渲染唯一一份單號 `<Link>` 與唯一一顆 `<MarkReadButton>`**；(2) 時間欄統一使用決定性 ASCII `formatTaipeiDateTime(n.createdAt, 'short')`；(3) 於 `src/app/layout.tsx` `generateMetadata()` 補齊 `formatDetection: { telephone: false, date: false, email: false, address: false }`，徹底阻絕 iOS Safari 自動改寫單號或日期 DOM。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（SSR 實測渲染 `NotificationsPage` 驗證零雙份 DOM 與跨日界台北時間）**：實際渲染含未讀與已讀通知之 `NotificationsPage` RSC，驗證每筆單號（`20261207SG0001`、`BUDGET-2027-ADS`）在輸出 HTML 中嚴格僅出現 **1 次**（修復前為 2 次）、列表內單筆「標示已讀」按鈕僅出現 **1 次**，且跨 UTC 日界時間輸出純 ASCII `12/07 00:05` 不含「上午／下午」（PASS）。
  2. **情境 2（原始碼單一按鈕結構與多類型通知跳轉路由決定性）**：確認 `notifications/page.tsx` 全檔僅有唯一一處 `<MarkReadButton notificationId=...>` 呼叫，且用印工作台、預算派發與公司規章通知之 `resolveLauncherHref` 解析完全決定性（PASS）。
  3. **情境 3（根佈局 `formatDetection` 全關閉保護檢驗）**：驗證 `src/app/layout.tsx` 已明確關閉 `telephone`、`date`、`email`、`address` 四項行動瀏覽器自動偵測注入（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：深入複查通知中心路由解析安全性、非同步互動錯誤復原與無障礙語意時發現 3 項邊界風險：(1) `src/lib/ai-chat/launcher-events.ts` 之 `resolveLauncherHref` 會從通知內文擷取括號內以 `/` 開頭的路徑（如 `（/seal-workbench/...）`），原正則 `/[（(](\/[a-z0-9/_-]+)[）)]/i` 會匹配協定相對路徑 **`(//evil.com/phish)`** 或路徑穿越 **`(/../admin)`**，存在潛在 **Open Redirect** 風險；(2) `src/app/notifications/notification-actions.tsx` 之 `MarkReadButton` 與 `MarkAllReadButton` 呼叫 Server Action 時未包裹 `try / finally { setBusy(false); }`，若行動網路瞬斷拋錯，按鈕將永遠卡死在 `處理中…`／`disabled` 狀態；(3) 多列未讀通知的「標示已讀」按鈕缺少與該列單號之 WAI-ARIA 關聯（若直接把單號字串重複塞入 `aria-label` 又會造成單號字串在 HTML 重複出現）。
  - **加固檔案與修正方向**：修改 `src/lib/ai-chat/launcher-events.ts`、`src/app/notifications/notification-actions.tsx` 與 `src/app/notifications/page.tsx`：(1) 新增 `isSafeInternalNotificationPath(path)` 嚴格要求單一 `/` 開頭且第二字元必為 `[a-zA-Z0-9]`、禁止 `//`、`..` 與反斜線 `\`，違者一律安全回退 `/notifications`；(2) `MarkReadButton` 與 `MarkAllReadButton` 補上 `if (busy) return` 重入鎖與 `try / finally { setBusy(false); }` 失敗解鎖；(3) 為每列單號連結加上唯一 `id={`notif-case-${n.id}`}` 並以 `aria-describedby` 關聯至 `<MarkReadButton>`，兼顧螢幕報讀器單號語境與 DOM 零重複單號字串。
- **複查新三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫複查 PASS）**：
  1. **複查情境 A（`resolveLauncherHref` 攔截協定相對路徑 `//evil.com`、路徑穿越 `/../admin` 與反斜線 `/\evil.com`）**：惡意內嵌路徑全數攔截並安全回退 `/notifications`，合法用印工作台、規章與預算通知維持精準導向（PASS）。
  2. **複查情境 B（`MarkReadButton` 與 `MarkAllReadButton` 雙按鈕 `try/finally` 錯誤復原鎖與 WAI-ARIA `aria-describedby` 單號關聯檢驗）**：確認雙按鈕皆具備重入防連點與 `finally { setBusy(false) }`，且以 `aria-describedby` 綁定 `notif-case-${n.id}` 不重複渲染單號文字（PASS）。
  3. **複查情境 C（`getMyNotificationsPage` 分頁超界頁碼、負數頁碼與超大 `pageSize` 安全夾擠實庫驗證）**：驗證未登入與實庫 `0017` 帳號傳入 `page: -5`、`page: 9999`、`pageSize: 9999` 時，自動安全夾擠於 `1..totalPages` 與 `10..100` 區間不產生越界空頁（PASS）。

### ISS-091｜公司規章明細頁歷史版本元件 `RegulationVersionHistory`（及問卷後台時間欄）觸發 React Hydration Mismatch 警告（✅ 已修復＋複查加固）
- **明確發生情境**：任何角色（特別是在 iPhone Safari 或行動版 `375px` 視窗下）開啟有歷史版次的公司規章明細頁（例如 `/regulations/53be9c74-9603-4c7f-bb94-7a3b4cd2fe94` 出勤管理辦法），瀏覽器主控台立即觸發 React Hydration Mismatch 錯誤。
- **觸發條件與根因定位**：`src/app/regulations/regulation-version-history.tsx` 為 `'use client'` 元件，直接呼叫 `dt.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', ... })`，導致 Node.js SSR 與 Safari／Chrome 客戶端 ICU 輸出的「上午／下午」、24 小時制格式或空白字元不一致；全站盤點亦發現問卷前台／後台、盤點交接單、帳號管理、信箱設定、表單發佈面板與預算任務頁共 8 處元件仍有同類 `toLocaleString('zh-TW')`／`toLocaleDateString('zh-TW')` 呼叫。
- **關聯案例與證據**：`TC2-F31-S01`、`TC2-F31-S14`（`R2-0258`、`R2-0410`）／`TC2-F31-S13-regulation-version-history.png`、`TC2-P6-S14-mobile-and-stage3-rerun.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/app/regulations/regulation-version-history.tsx`、`src/app/admin/surveys/page.tsx`、`src/app/surveys/page.tsx`、`src/app/assets/inventory-forms/[id]/handover-form-client.tsx`、`src/app/admin/accounts/accounts-manager.tsx`、`src/app/admin/email-settings/email-settings-client.tsx`、`src/app/admin/form-builder/[id]/publish-panel.tsx`、`src/app/my-tasks/budget/page.tsx`（共 8 個檔案）。
  - **修正方向**：將上述 8 處元件中所有對日期物件呼叫之 `toLocaleString('zh-TW', ...)` 與 `toLocaleDateString('zh-TW', ...)` 全面替換為 `src/lib/taipei-date.ts` 的決定性純 ASCII 台北時間函式 `formatTaipeiDateTime()`（以算術 `UTC + 8h` 固定輸出 `YYYY-MM-DD HH:mm:ss` 或 `YYYY-MM-DD HH:mm`，完全不依賴執行環境 ICU 語系表，SSR 與任何瀏覽器 CSR 100% 字元級一致）。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（`RegulationVersionHistory` 多版次 SSR 渲染純 ASCII 台北時間）**：實測渲染含跨 UTC 午夜與下午時段之 2 版規章紀錄，確認精準輸出 `2026-12-07 00:05:09` 與 `2026-06-15 14:30:00`，且 HTML 完全不含「上午／下午」等 ICU 語系相依字元（PASS）。
  2. **情境 2（全站 8 處目標元件零殘留日期 `toLocaleString('zh-TW')` 掃描）**：逐檔掃描規章版次、問卷後台／前台、盤點交接、帳號管理、郵件設定、表單發佈與預算任務共 8 個檔案，確認 100% 匯入 `formatTaipeiDateTime` 且零殘留 `.toLocale(Date)?String('zh-TW')`（PASS）。
  3. **情境 3（空版次陣列與無效日期輸入韌性降級）**：驗證 `versions: []` 安全回傳空節點不渲染多餘區塊；遇無效 `Date` 與 `authorName: null` 時安全降級顯示 `'—'` 與 `'系統匯入'` 不拋錯（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：對全專案 **`src/` 所有 `'use client'` 客戶端元件** 進行全面 AST／靜態深度掃描時發現：初修雖清除了 `toLocaleString('zh-TW')`，但全站另有 **6 個 `'use client'` 互動元件** 與 **4 個共用列表／時間軸／明細元件** 使用了 **`new Intl.DateTimeFormat('zh-TW', { ..., hour12: false })`** 或無參數 `.toLocaleString('zh-TW')`！在不同作業系統與行動 Safari ICU 版本下，`Intl.DateTimeFormat('zh-TW', { hour12: false })` 於台北午夜 `00:00`～`00:59` 可能輸出 **`24:05`**（Node V8 ICU 舊行為）對比瀏覽器 **`00:05`**，或輸出 `2026/12/08` 斜線對比破折號，同樣會在午夜時段觸發 Hydration Mismatch！涵蓋檔案包含：`case-tracking-client.tsx`、`inventory-confirm-client.tsx`、`tools/ai-chat/submission-panel.tsx`、`tools/project-assistant/project-live-coauthor.tsx`、`admin/form-builder/[id]/designer.tsx`、`admin/form-builder/page.tsx`、`components/approval-timeline.tsx`、`f/submission-list.tsx`、`f/[key]/[id]/page.tsx` 與 `asset-transfers/[id]/page.tsx`。
  - **加固檔案與修正方向**：修改 `src/lib/taipei-date.ts` 及上述 **10 個前端與共用元件檔案**：(1) 擴充 `formatTaipeiDateTime(value, style)` 支援 `'datetime'`（`YYYY-MM-DD HH:mm:ss`）、`'minute'`（`YYYY-MM-DD HH:mm`）、`'date'`（`YYYY-MM-DD`）、`'short'`（`MM/DD HH:mm`）、`'time'`（`HH:mm:ss`）共 5 種決定性純算術 `UTC+8` 樣式（使用 `getUTCHours()` 恆為 `00`～`23`，徹底根除午夜 `24:xx` 差異，且原生安全處理 `null | undefined | ''`）；(2) 將全站剩餘所有 `'use client'` 元件與簽核時間軸 `ApprovalTimeline` 中之 `Intl.DateTimeFormat('zh-TW')` 與日期 `toLocaleString('zh-TW')` **100% 清零**，統一收斂至 `formatTaipeiDateTime`。
- **複查新三情境測試驗證（3/3 PASS）**：
  1. **複查情境 A（`formatTaipeiDateTime` 全部 5 種樣式於台北午夜 `00:00:05`、跨年日界與空值／非法日期下之 100% 決定性 ASCII 檢驗）**：驗證 UTC `16:00:05Z` 恆輸出 `00:00:05`（絕不出現 `24:00:05`）、跨年 UTC `2026-12-31T23:59:59Z` 恆輸出 `2027-01-01 07:59:59`，空值與非法日期安全回傳 `''`（PASS）。
  2. **複查情境 B（全專案所有 `'use client'` 檔案靜態全掃描防漏守門）**：自動遞迴掃描 `src/` 下**每一個**宣告 `'use client'` 之 `.ts`／`.tsx` 檔案，驗證 `Intl.DateTimeFormat('zh-TW')` 與日期 `.toLocale(Date|Time)?String('zh-TW')` 違規數為 **`0`（空陣列 `[]`）**，建立永久防迴歸柵欄（PASS）。
  3. **複查情境 C（`ApprovalTimeline` 真實 SSR 渲染午夜簽核軌跡驗證）**：以 `renderToStaticMarkup` 實測渲染含台北午夜 `00:12` 核准紀錄之 `ApprovalTimeline`，確認輸出純 ASCII `2026-12-08 00:12` 且零「上午／下午」與零 `24:12`（PASS）。

### ISS-087｜本機開發角色切換器 `general_affairs`（`0075` 汪怡伶）於測試種子漏賦予 `seal_custodian`，切換後進不了 `/seal-workbench`（✅ 已修復＋複查加固）
- **明確發生情境**：開發或測試人員於本機環境使用開發角色切換器選擇 `general_affairs`（行政總務：`0075` 汪怡伶），欲依測試計畫進入 `/seal-workbench` 測試用印蓋章時，卻被權限守衛直接導回 `/applications`（需改切 `admin` `0065` 或 `0054` 呂孟耿才能進入用印工作台）。
- **觸發條件與根因定位**：`src/lib/auth/ensure-stage-test-accounts.ts` 與 `db/seed-local-dev.sql` 為 `0075` 汪怡伶綁定了 `general_affairs` 簽核職務類別與主要角色 `finance`，卻未在 `employee_access_roles` 為其賦予複數角色 `seal_custodian`（對應 `seals.execute` 用印工作台執行權限）。
- **關聯案例與證據**：`TC2-F18-S01`、`TC2-F42-S06`（`R2-0148`、`R2-0207`）／`TC2-F42-S05-editions.png`、`TC2-F18-F19-F42-seal-asset.log`。
- **實際修正方向與程式變動**：
  - **修改檔案**：`src/lib/auth/ensure-stage-test-accounts.ts`、`db/seed-local-dev.sql`、`src/lib/auth/dev-personas.ts`。
  - **修正方向**：(1) 於 `ensureStageTestAccounts()` 新增冪等種子同步：自動確保 `access_roles` 存在啟用之 `seal_custodian`（「用印管理員」）角色與 `seals.execute` 權限，並於 `employee_access_roles` 為 `0075` 汪怡伶補綁 `seal_custodian` 複數角色（同時保留其 `finance` 角色與 `general_affairs` 簽核職務，不影響其他純財會或高階主管帳號）；(2) 同步更新本機初始化腳本 `db/seed-local-dev.sql`；(3) 更新 `DEV_PERSONAS` 中 `general_affairs` 角色卡說明與重點標籤，明確標示具備 `seal_custodian` 複數角色可直接進入 `/seal-workbench` 執行蓋章寄送。
- **三情境測試驗證（3/3 PASS）**：
  1. **情境 1（PostgreSQL 16 實庫執行 `ensureStageTestAccounts()` 與 `canExecuteSealWorkbench` 放行驗證）**：直接對本機 PostgreSQL 16 執行種子同步並聯合查詢 `employees`、`employee_access_roles`、`access_role_permissions` 與 `employee_job_roles`，確認 `0075` 汪怡伶同時持有 `['finance', 'seal_custodian']`、`seals.execute` 權限與 `general_affairs` 簽核職務，且傳入 `canExecuteSealWorkbench()` 回傳 `true`（PASS）。
  2. **情境 2（最小權限隔離實庫驗證）**：於 PostgreSQL 16 實庫查驗 `0009` 許雲茹（純財會）、`0002` 沈大維（總經理）與 `0001` 陳維隆（董事長），確認均未誤綁 `seal_custodian` 或 `admin`，呼叫 `canExecuteSealWorkbench()` 嚴格回傳 `false`（PASS）。
  3. **情境 3（`DEV_PERSONAS` 10 大測試人設契約與 `db/seed-local-dev.sql` 一致性驗證）**：確認 `general_affairs` 人設對應 `0075`（`ellen@turing-drive.com`）、文案準確標示 `/seal-workbench` 蓋章權限，且 `db/seed-local-dev.sql` 已同步包含 `seal_custodian` 角色、權限與 `0075` 綁定語句（PASS）。
- **二次複查發現與加固修正方向（Re-Audit Hardening）**：
  - **複查發現**：複查開發測試人設升級韌性與權限字典對齊時發現 3 項邊界問題：(1) 在舊版開發環境資料庫中，若 `0075` 仍殘留舊測試信箱（如 `yi-ling.wang@turingdrive.com`），或另一列測試員工佔用了 `ellen@turing-drive.com`，`ensureStageTestAccounts()` 之 `ON CONFLICT (employee_code) DO UPDATE` 若未防範唯一信箱碰撞或未自動將無衝突舊信箱更新為標準 `ellen@turing-drive.com`，可能導致 `getDevPersonaEmail('general_affairs')` 切換登入失敗或觸發 `23505` 唯一索引衝突；(2) 若管理員曾在後台誤將 `seal_custodian` 角色停用（`active = false`）或改名，初修 `ON CONFLICT (code) DO NOTHING` 不會將其自癒恢復為啟用狀態；(3) `seal_custodian` 之系統標準名稱與權限應嚴格對齊 `SYSTEM_ROLE_META.seal_custodian`（「用印管理員」）與 `SYSTEM_ROLE_PERMISSIONS.seal_custodian`（`['seals.execute']`，清理非標準鍵值）。
  - **加固檔案與修正方向**：修改 `src/lib/auth/ensure-stage-test-accounts.ts` 與 `db/seed-local-dev.sql`：(1) `ON CONFLICT (employee_code) DO UPDATE` 之 `google_email` 採用防碰撞條件更新（當無其他員工佔用 `excluded.google_email` 時自動自癒覆寫為最新標準信箱 `ellen@turing-drive.com`，否則安全保留現有信箱不拋 `23505`）；(2) `access_roles` 對 `seal_custodian` 改為 `ON CONFLICT (code) DO UPDATE SET name = '用印管理員', is_system = true, active = true`，並嚴格對齊 `SYSTEM_ROLE_PERMISSIONS.seal_custodian`（`['seals.execute']`）。
- **複查新三情境測試驗證（3/3 PASS + PostgreSQL 16 實庫複查 PASS）**：
  1. **複查情境 A（`DEV_PERSONAS` 全部 10 大人設、`PERSONA_EMAILS` 與 PostgreSQL 16 實庫 10 筆員工／部門／啟用狀態 100% 對帳）**：逐一核對 10 個 persona 的 `employeeCode`、`email`（全數 `@turing-drive.com`）與實庫 `employees` 列完全吻合且 `access_enabled = true`（PASS）。
  2. **複查情境 B（PostgreSQL 16 實庫模擬 `0075` 舊信箱殘留與 `seal_custodian` 被停用後，連續兩輪 `ensureStageTestAccounts()` 自癒與冪等驗證）**：實庫將 `0075` 改為舊信箱並將 `seal_custodian` 設為 `active = false` 後，連跑兩次 `ensureStageTestAccounts()`，確認自動修復回 `ellen@turing-drive.com`、`seal_custodian` 恢復啟用「用印管理員」且 `employee_access_roles` 零重複列（PASS）。
  3. **複查情境 C（`0075` 汪怡伶實庫執行正式權限解析器 `permissionsForRoles` 與雙重業務職能驗證）**：透過正式 `permissionsForRoles(row.roles)` 解析實庫權限，確認 `0075` 同時具備 `general_affairs` 總務主要簽核人（`is_primary = true`）、財會資產權限（`finance.assets`、`forms.read_all`）與用印工作台執行權（`seals.execute`、`canExecuteSealWorkbench === true`），且嚴格不含 `accounts.manage` 或 `org.access_roles` 管理員權限（PASS）。

---

## 5. 建議修復批次（執行順序與回歸檢核）

| 批次 | 等級 | 執行狀態 | 修復目標 | 納入問題編號 |
|---|---|---|---|---|
| **B1 資安簽章與公開端點封堵** | **嚴重** | **✅ 已完成＋複查加固（初修 9 + 複查 9 = 18/18 通過）** | 拔除靜態備援簽章金鑰、Payload 強型別驗證、零姓名外洩、封堵 `/api/teaching-ai` 與 `/tts` 子路由 | ISS-077、085、103 |
| **B2 功能授權後端全鏈路攔截** | **嚴重** | **✅ 已完成＋複查加固（初修 12 + 複查 12 = 24/24 通過）** | 補齊 11 個功能開關關閉時全業務、跨模組郵件簽核、附件 API、來源級 AI／TTS、GWS MCP 與印鑑定位 Action 攔截 | ISS-104、093（併 051）、094、098 |
| **B3 簽核內控、派發權限與主檔保護** | **嚴重** | **✅ 已完成＋複查加固（初修 12 + 複查 12 = 24/24 + 實庫通過）** | 預算代填與重送派發校驗、模擬器自動升版總務關、供應商簡稱／統編／戶名防硬刪、簽核中心列表在途撤回解耦 | ISS-089（併 045）、081（併 039）、082、084（併 035） |
| **B4 掃毒驗證、並行鎖與業務完整性** | **中等** | **✅ 已完成＋複查加固（初修 39 + 複查 39 = 78/78 + Migration 0052 實庫通過）** | 全匯入與印鑑更新掃毒／W3C PNG 規格、供應商全形統編正規化與嚴格版本鎖、空缺主管跨層額度升級、全退回旁路封堵、用印與草稿樂觀鎖、日誌防偽造與 PDF 雙向簽名同步 | ISS-097、092、096、078、079、080、075、083、101、100、095、074、102 |
| **B5 介面中文化、Hydration 與測試人設** | **輕微** | **✅ 已完成＋複查加固（初修 21 + 複查 21 = 42/42 + PostgreSQL 16 實庫通過）** | 補齊全專案日誌（含包裝函式／摘要）／公告（含受眾／掃毒）／資產異動（含明細頁／舊版欄位）中文標籤、首頁與側欄功能開關待辦連動、通知中心防 Open Redirect 與無重複單號 ARIA、全站 `'use client'` 日期水合清零、`0075` 測試人設多輪冪等自癒 | ISS-099、090、086、076、088、091、087 |

每批次修復完成後，必執行以下回歸驗證：
1. 重跑該批問題對應之第二輪失敗案例（共 71 筆失敗案例逐一轉綠）；
2. 完整執行 `npm run typecheck`、`npx eslint . --max-warnings 0`、`npx vitest run` 與 `npm run test:integration`；
3. 於 `375px` Safari 視窗重跑一次「請購→採購→驗收→付款」、「資產異動（含總務關）」及「用印申請→工作台壓印→版次下載」端對端主線，確認 0 Hydration Mismatch 與 0 迴歸破口。

---

## 6. 完整等級對照總覽（原測試嚴重度 → 本報告三級分類）

| 問題編號 | 本報告等級 | 原測試紀錄等級 | 關聯第一輪問題 | 一句明確發生情境 |
|---|---|---|---|---|
| **ISS-074** | **中等（✅ 已修復）** | 一般 | ISS-019 衍生 | QA 測試登入輸錯密碼失敗後，系統日誌「登入登出紀錄」誤顯示為綠色 Google OIDC 登入成功 |
| **ISS-075** | **中等（✅ 已修復）** | 一般 | — | 於角色權限管理取消全部權限勾選仍可儲存建立 0 權限空殼自訂角色 |
| **ISS-076** | **輕微（✅ 已修復）** | 輕微 | ISS-024 衍生 | 首頁 `/dashboard`「待我簽核」卡片顯示綜合待辦總數，與下方 0 筆待簽核單據表格數字矛盾 |
| **ISS-077** | **嚴重（✅ 已修復）** | 嚴重 | — | 已設正式密鑰環境下，以原始碼公開常數 `FALLBACK_HMAC_KEY` 偽造郵件簽核 Token 仍能通過驗簽 |
| **ISS-078** | **中等（✅ 已修復）** | 一般 | ISS-033 相關 | 於組織層級調整核決金額上限後，流程模擬與實際送單皆未依層級上限向上延伸簽核關卡 |
| **ISS-079** | **中等（✅ 已修復）** | 一般 | ISS-029 衍生 | 供應商主檔面板只有新增與刪除，無法編輯修改既有廠商聯絡資訊亦無法停用往來廠商 |
| **ISS-080** | **中等（✅ 已修復）** | 一般 | — | 新增供應商時輸入非 8 碼統編、無效 Email、超長字串或 `<script>` 標籤未被後端阻擋直接寫入 |
| **ISS-081** | **嚴重（✅ 已修復）** | 嚴重 | **ISS-039 已併修結案** | 實際送出或模擬生效中第 2 版「資產異動申請單」時僅跑 3 關，缺少內控必經的總務審核關卡 |
| **ISS-082** | **嚴重（✅ 已修復）** | 嚴重 | ISS-029 衍生 | 在供應商主檔對已被歷史採購與自訂表單引用之「中華電信」按刪除，未阻擋即直接硬刪除資料列 |
| **ISS-083** | **中等（✅ 已修復）** | 一般 | — | 於簽核中心右側抽屜點「退回」不填退回理由直接送出，系統未阻擋且靜默塞入預設文字退回 |
| **ISS-084** | **嚴重（✅ 已修復）** | 嚴重 | **ISS-035 已併修結案** | 單據第 1 關主管核准通過進入後續關卡待簽時，申請人打開單據明細頁找不到「撤回申請單」按鈕 |
| **ISS-085** | **嚴重（✅ 已修復）** | 嚴重 | ISS-036 衍生 | 未登入或非原簽核人點開轉寄之郵件簽核連結時，畫面仍完整顯示單據申請人、總額與品項明細 |
| **ISS-086** | **輕微（✅ 已修復）** | 輕微 | — | 開啟 `/case-tracking` 檢視資產異動單時，摘要欄直接顯示英文代碼 `【custodian_change】` |
| **ISS-087** | **輕微（✅ 已修復）** | 一般 | ISS-013 相關 | 本機切換 `general_affairs` 開發測試角色（`0075`）進 `/seal-workbench` 因漏綁 `seal_custodian` 被導回 |
| **ISS-088** | **輕微（✅ 已修復）** | 輕微 | ISS-043 相關 | 開啟 `/notifications` 個人通知中心時觸發 React Hydration Mismatch 警告且每列渲染雙份 DOM |
| **ISS-089** | **嚴重（✅ 已修復）** | 嚴重 | **ISS-045 已併修結案** | 未受財會派發預算任務之員工，透過建立草稿帶參數或直接呼叫 `submitCustomForm` 即可送出正式預算單 |
| **ISS-090** | **輕微（✅ 已修復）** | 輕微 | — | 公告管理後台列表與編輯頁副標題直接渲染 `important`、`general · published` 等未中文化英文列舉值 |
| **ISS-091** | **輕微（✅ 已修復）** | 輕微 | ISS-059 衍生 | 開啟有版次紀錄之公司規章明細頁 `/regulations/[id]` 時，`RegulationVersionHistory` 時間欄觸發 Hydration 錯誤 |
| **ISS-092** | **中等（✅ 已修復）** | 一般 | — | 公告與規章上傳 Office 檔無法線上轉 PDF 預覽，且財產清冊匯入 Excel 未經 ClamAV 病毒掃描 |
| **ISS-093** | **嚴重（✅ 已修復）** | 嚴重 | **ISS-051 已併修結案** | 關閉 AI 助手模組後，直接呼叫 `ai-chat/actions.ts` 10 個 Action 與 `stage-image`／`speech-to-text` 等 API 仍可運作 |
| **ISS-094** | **嚴重（✅ 已修復）** | 一般 | ISS-052 衍生 | 關閉專案助手模組後，發送 `PATCH /api/projects/coauthor` 復原請求仍未被攔截而直接寫入 Google 文件 |
| **ISS-095** | **中等（✅ 已修復）** | 一般 | — | 於個人電子簽名設好系統預設簽章後，開啟 `/tools/pdf-editor` 簽署面板無法自動帶出該預設簽名 |
| **ISS-096** | **中等（✅ 已修復）** | 一般 | — | 以財會角色開啟 `/tools/guide` 被誤判為系統管理員，越級看到「僅系統管理員可見」教學且可進 `/admin/guide` |
| **ISS-097** | **中等（✅ 已修復）** | 一般 | — | 以偽裝 `data:image/png;base64,` 前綴之非圖片或 EICAR 字串呼叫新增簽名／印鑑 Action，未驗檔頭與掃毒即寫入 |
| **ISS-098** | **嚴重（✅ 已修復）** | 一般 | ISS-011 衍生 | 關閉用印模組後，請求 `GET /api/attachments/[id]/stamped` 漏檢功能開關仍可查詢下載已用印 PDF |
| **ISS-099** | **輕微（✅ 已修復）** | 一般 | ISS-058 衍生 | 系統日誌檢視部門搬移、預算派發、盤點明細確認等 7 種稽核事件時，動作欄直接顯示未翻譯英文代碼 |
| **ISS-100** | **中等（✅ 已修復）** | 一般 | — | 同帳號於雙分頁同時將不同個人電子簽名點擊「設為預設」時，因缺列鎖與部分唯一索引可能產生雙預設簽名 |
| **ISS-101** | **中等（✅ 已修復）** | 一般 | — | 用印工作台點「重新套用 AI 預蓋位置」無條件洗掉手動微調座標，且雙人同時點蓋章寄送會連產 `v1`、`v2` 兩版 |
| **ISS-102** | **中等（✅ 已修復）** | 一般 | — | 一般表單草稿之新增、複製、刪除與 AI 草稿放棄未呼叫 `recordAudit()`，於系統日誌查無操作軌跡 |
| **ISS-103** | **嚴重（✅ 已修復）** | 嚴重 | — | 未登入且關閉 AI 模組下呼叫公開路由 `/api/teaching-ai`，仍回傳 200 外洩 GCP `projectId` 並可消耗 Vertex AI |
| **ISS-104** | **嚴重（✅ 已修復）** | 嚴重 | ISS-018 衍生 | 關閉採購／費用／用印／預算／資產模組後，直接呼叫舊版表單、預算、資產、用印與自訂表單簽核 Server Actions 仍可讀寫資料庫 |

> 上表合計：**嚴重 11 筆（✅ 11/11 已完成初修與二次深度複查加固，66 情境全數通過）**、**中等 13 筆（✅ 13/13 已完成初修、二次深度複查加固與 Migration 0052 實庫驗證，78 情境全數通過）**、**輕微 7 筆（✅ 7/7 已完成初修與二次深度複查加固，42 情境＋PostgreSQL 16 實庫驗證全數通過）**——第二輪實測登錄之 **31** 筆未結問題（含第一輪殘留 4 筆 `ISS-035、039、045、051`）**31 / 31 全數完成初修與二次深度複查閉環結案**，累計 **186** 個專案修復與複查驗證情境（嚴重 66 + 中等 78 + 輕微 42）與全站 **126 檔 / 1,425 tests** 100% 通過。

---

## 7. 嚴重等級問題（11 筆）修正實錄與 33 情境驗收總表

### 7.1 自動化與實庫驗證套件

1. **33 情境單元與整合驗證套件**：`src/lib/__tests__/severe-issues-remediation.test.ts`（針對全部 **11 筆嚴重問題 × 每題 3 個情境 = 33 個測試情境**，全數執行通過 `33/33 passed`）。
2. **PostgreSQL 16 實庫端對端驗證腳本**：`scripts/verify-severe-issues-live-db.ts`（直接連線本機 PostgreSQL 16 驗證 `asset-transfer` 線上版本升級與 `general_affairs` 雙節點、`jsonb_path_exists` 供應商跨表引用偵測、未受派員工 `0019` 預算草稿／送單雙重攔截與無主預算草稿清理，全數 `PASS`）。
3. **靜態型別與程式碼規範檢核**：`npm run typecheck`（`tsconfig.json` + `tsconfig.test.json` 雙專案 **0 errors**）與 `npx eslint ... --max-warnings 0`（**0 errors / 0 warnings**）。

### 7.2 每題修正方向與三情境測試對照總表（11 題 × 3 情境 = 33 情境）

| 問題編號 | 核心修正方向與關鍵異動檔案 | 情境 1（正向／邊界封堵） | 情境 2（繞過路徑／竄改防禦） | 情境 3（合法放行／狀態閉環） | 驗證結果 |
|---|---|---|---|---|---|
| **ISS-077** | 拔除 `approval-token.ts` 寫死公開備援密鑰；正式環境強制要求 `>=16` 字元環境密鑰，僅 `test` 環境採行程隨機暫存金鑰 | 正式環境未設密鑰拒絕簽發，舊公開金鑰簽章回傳 `invalid_signature` | 已設正式密鑰下，舊公開金鑰偽造或竄改 `approverEmployeeId` 皆驗簽失敗 | 正式密鑰簽發之 Token 有效期內驗簽通過，逾時立即回傳 `expired` | **3/3 PASS** |
| **ISS-085** | 新增 `approval-view-access.ts` 並重構 `/email-approval/page.tsx`，於查詢單據摘要前先驗登入與指定簽核人身分 | 未登入訪客開啟連結時 `loadEmailApprovalDocumentSummary` 0 次呼叫、零金額外洩 | 已登入非指定簽核人開啟轉寄連結回傳 `identity_mismatch` 並阻擋載入單據 | 指定簽核人本人且啟用時放行；若簽核人帳號停用則以 `approver_invalid` 攔截 | **3/3 PASS** |
| **ISS-103** | 自 `public-paths.ts` 移除 `/api/teaching-ai`；於 `route.ts` 補齊 Session、`ai_chat` 開關、速率限制與雲端組態脫敏（移除 `*` CORS） | `isPublicPath` 為 `false`，未登入呼叫 `GET`/`POST` 一律回傳 `401` | 已登入但 `ai_chat` 關閉時呼叫 `POST` 回傳 `403 feature_disabled` | `ai_chat` 開啟時回應脫敏不含 `projectId`/`location`，超額請求回傳 `429` | **3/3 PASS** |
| **ISS-104** | 於 `assert-path.ts` 補齊自訂單據反查旗標，並於全業務模組、草稿、附件、簽核 Server Actions 統一前置功能開關守衛 | 採購與費用模組關閉時，新舊版請購與費用報支送單 Action 全數 `forbidden` | 用印、資產、預算模組關閉時，蓋章寄送、資產維護與供應商刪除 Action 全數攔截 | 模組關閉時連表單草稿暫存 `saveFormDraftAction` 與在途簽核 `approveCustomFormStep` 亦阻擋 | **3/3 PASS** |
| **ISS-093** *(併 051)* | `ai-chat/actions.ts` 全部 40 個匯出函式與 7 個 `/api/ai-chat/*` 子路由全數接入 `checkAiAssistantFeatureEnabled`；草稿庫拆離一般表單安全讀取 | `ai_chat` 與 `global_floating_assistant` 雙關時，對話與 AI 草稿 Actions 全面拒絕執行 | 雙 AI 旗標關閉時，`/api/ai-chat/transcribe` 與 `/api/ai-chat/staged-upload` 回傳 `403` | 單獨開啟 `global_floating_assistant` 時共用守衛放行懸浮小幫手，不誤傷獨立開關 | **3/3 PASS** |
| **ISS-094** | 於 `src/app/api/projects/coauthor/route.ts` 之 `PATCH` 補齊 `featureFlags.project_assistant` 前置檢查 | 已登入但 `project_assistant` 關閉時，`PATCH` 立即回傳 `403 feature_disabled` | 未登入訪客呼叫 `PATCH` 時，無論旗標狀態優先回傳 `401 unauthorized` | 已登入且 `project_assistant` 開啟時正常通過守衛進入參數檢核（缺檔號回 `400`） | **3/3 PASS** |
| **ISS-098** | 於 `src/app/api/attachments/[id]/stamped/route.ts` 最前端補齊 `featureFlags.seal_request_module` 檢查 | `seal_request_module` 關閉時請求已用印 PDF 回傳 `403` 且不觸發 PDF 合成 | 模組開啟但附件不存在或無權限時，正常轉交服務回傳 `404` | 模組開啟且合法完成用印時，回傳 `200 application/pdf` 與正確檔名標頭 | **3/3 PASS** |
| **ISS-089** *(併 045)* | 新增 `dispatch-authz.ts`，移除 `/f/[key]/new` 之 `?draft=` 豁免漏洞，並於送單、草稿暫存／複製、AI 建稿強制驗證 `budget_dispatch` | 未受派員工呼叫 `saveFormDraftForOwner` 暫存預算草稿與實庫直送單據皆遭拒絕 | 未受派員工持有殘留草稿時，複製草稿與 AI `resolvePublishedForm` 均回傳 `null` | 已獲財會派發 `budget_dispatch` 通知之員工通過驗證，正常暫存與送出預算單 | **3/3 PASS** *(+實庫 PASS)* |
| **ISS-081** *(併 039)* | 於 `custom-forms/queries.ts` 新增冪等 `ensureAssetTransferPublished` 自動偵測並升版補齊總務關卡快照 | 一般保管人異動 `custodian_change` 自動解析出第 4 關 `general_affairs`（總務） | 處分類異動（報廢 `scrap`）於單位主管後排入 `disposal_general_affairs` 再送總經理 | 舊版缺總務關快照自動升版寫入雙總務節點，並於 PostgreSQL 16 實庫完成同步驗證 | **3/3 PASS** *(+實庫 PASS)* |
| **ISS-082** | 重構 `suppliers/service.ts` `deleteSupplier`，以交易鎖結合關聯表查詢與 `jsonb_path_exists` 掃描單據及草稿 JSONB 引用 | 已被 `form_submissions.data` JSONB 引用時阻擋硬刪並回報引用單據筆數 | 已被舊版採購單或 `form_drafts.data` 草稿引用時拒絕刪除（實庫 `jsonb_path_exists` 驗證通過） | 6 大來源皆無引用之獨立供應商可正常刪除並寫入 `supplier.deleted` 稽核紀錄 | **3/3 PASS** *(+實庫 PASS)* |
| **ISS-084** *(併 035)* | 於 `custom-forms/queries.ts`、`workflow/tx.ts`、`seal-detail-parts.tsx` 與新舊單據明細頁將 `canWithdraw` 與第 1 關 `canEdit` 解耦 | 第 1 關已核准進入第 2 關（`currentStepOrder = 2`）時，申請人可成功撤回並清通知 | 第 2 關待簽與已退回狀態下 `canSelfEdit = false` 但 `canWithdraw = true` 顯示撤回鈕 | 已核准結案（`approved`）或非申請人呼叫撤回時，`canWithdraw = false` 且後端拋錯拒絕 | **3/3 PASS** *(+實庫 PASS)* |

---

## 8. 嚴重等級問題（11 筆）二次深度複查加固與全新 33 情境驗收總表

為確保 11 筆嚴重問題不存在「正面入口已修、相鄰子路由／跨模組旁路仍可穿透」之殘留風險，針對全部 11 題進行二次深度程式碼與架構複查，主動發掘並修復了子端點、跨模組郵件簽核、附件 REST API、GWS MCP 端點、AI 草稿代填竄改、簡稱／統編 JSONB 引用與簽核中心列表撤回等潛在破口，並以全新獨立的 **33 個對抗與邊界複查情境** 完成驗證。

### 8.1 二次複查自動化與實庫驗證套件

1. **全新 33 情境複查對抗測試套件**：`src/lib/__tests__/severe-issues-reaudit.test.ts`（針對全部 **11 筆嚴重問題 × 每題 3 個全新複查情境 = 33 個測試情境**，與初修套件 `severe-issues-remediation.test.ts` 合併執行 **66 / 66 passed**）。
2. **PostgreSQL 16 實庫複查驗證腳本**：`scripts/verify-severe-issues-live-db.ts`（升級涵蓋供應商 `shortName` 與 `taxId` 巢狀 JSONB 陣列 `jsonb_path_exists` 實庫檢索、`asset-transfer` 雙總務節點生效版本檢驗、未受派員工預算草稿／送單實庫阻擋，全數 `PASS`）。
3. **全專案回歸、型別與 ESLint 零警告檢核**：
   - `npm run typecheck`（`tsconfig.json` + `tsconfig.test.json`）：**0 errors**（並於型別檢核中同步加固 `getAttachmentSealPlacementAction` 與 `AttachmentSealPlacerModal` 的錯誤回傳契約）。
   - `npx eslint --max-warnings 0`（複查異動之全部 30 個檔案）：**0 errors / 0 warnings**。
   - 全專案單元測試回歸 `vitest run`：**122 passed (122 files) / 1,305 passed (1,305 tests)**，零回歸破口。

### 8.2 每題二次複查加固方向與新三情境測試對照總表（11 題 × 3 新複查情境 = 33 情境）

| 問題編號 | 複查發現與加固修正方向（關鍵異動檔案） | 複查情境 A（旁路／子端點封堵） | 複查情境 B（深層變異／跨模組防禦） | 複查情境 C（邊界韌性／狀態閉環） | 複查結果 |
|---|---|---|---|---|---|
| **ISS-077** | `approval-token.ts` 新增 `isValidTokenPayloadShape` 強制校驗 UUID、正整數 `stepOrder`/`version >= 1`、有限 `exp` 與合法 `ttlMs > 0` | 多密鑰輪替（`EMAIL_APPROVAL_SECRET` + `SESSION_SECRET`）平滑驗簽與撤鑰即時失效 | 合法 HMAC 簽章但含非 UUID `formId` 或 `stepOrder <= 0`／浮點數時回傳 `malformed` | 超長／截斷簽章、多段點號 Token（`a.b.c`）安全拒絕，`ttlMs <= 0` 或 `NaN` 簽發拋錯 | **3/3 PASS** |
| **ISS-085** | `email-approval/page.tsx` 與 `actions.ts` 移除未登入／非本人畫面及錯誤訊息中之簽核人真實姓名；`approval-view-access.ts` 白名單淨化 `returnTo` | 未登入渲染 `EmailApprovalPage` 不查單據且輸出零簽核人真實姓名 | `submitEmailApprovalDecision` 未登入先擋不查庫；非本人代簽錯誤訊息不洩漏原簽核人姓名 | `buildEmailApprovalReturnLoginHref` 過濾 `<script>`、非法 `intent` 與異常字元防止參數注入 | **3/3 PASS** |
| **ISS-103** | 重構子路由 `/api/teaching-ai/tts/route.ts`：補齊登入、`ai_chat` 開關與限流，移除 `*` CORS，拔除 `spawn` 子行程啟動並遮罩 GCP `projectId` 錯誤 | 未登入呼叫 `GET`/`POST /api/teaching-ai/tts` 回傳 `401` 且無 `*` CORS 標頭 | 已登入於 `ai_chat = false` 回 `403`；`ai_chat = true` 超額請求立即回傳 `429` | 雲端 TTS 憑證拋出含 GCP `projectId` 例外時，`500` 回應完全遮罩專案 ID 與內部路徑 | **3/3 PASS** |
| **ISS-104** | `assert-path.ts` 新增 `checkFeatureEnabledForFormTarget`／`AttachmentId`，封堵跨模組郵件簽核、`actions-confirm.ts` 與附件上傳／下載／預覽 API | `email_inline_approval = true` 但 `procurement_module = false` 時，郵件簽核請購單遭攔截 | `expense_claim_module = false` 時，`confirmAttachDespiteReminderAction` 與上傳 session API 回 `403` | `procurement_module = false` 時，自訂請購單附件 `GET`/`DELETE` 與 `/preview` 反查後均回 `403` | **3/3 PASS** |
| **ISS-093** *(併 051)* | `/api/tts/translate` 與 `/api/tts/audio` 補齊 AI／專案助手旗標守衛；`transcribe`、`staged-upload`、`file-edits` 升級支援 `source=page\|floating` 精準分流 | `ai_chat`、`global_floating_assistant`、`project_assistant` 全關時，兩支 `/api/tts/*` 均回 `403` | `ai_chat = false`、`floating = true` 時，帶 `source=page` 呼叫 3 支子 API 回 `403`，`floating` 放行 | `ai_chat = true`、`floating = false` 時，帶 `source=floating` 呼叫 TTS 翻譯與檔案編輯回 `403` | **3/3 PASS** |
| **ISS-094** | `/api/mcp/workspace/route.ts` 補齊登入（`401`）、`project_assistant` 開關（`403`）與 `currentUserOnly: true` OAuth 隔離，並寫入路徑旗標映射 | 未登入呼叫 `GET` 與 `POST /api/mcp/workspace` 均立即回傳 `401 unauthorized` | `project_assistant = false` 時 `/api/mcp/workspace` 路徑解析與 `GET`/`POST` 實測皆回 `403` | `project_assistant = false` 時 `/api/projects/coauthor` 之 `GET`/`POST`/`PUT`/`PATCH` 全數 `403` | **3/3 PASS** |
| **ISS-098** | `signatures/actions.ts` 之 `getAttachmentSealPlacementAction` 與 `saveAttachmentSealPlacementAction` 補齊 `seal_request_module` 守衛並對齊回傳型別 | `seal_request_module = false` 時讀取與儲存附件印鑑定位 Action 皆回 `{ ok: false }` 且 0 次底層呼叫 | `seal_request_module = false` 時 `/api/seal-editions/[fileId]` 與用印單附件 `/api/attachments/[id]` 皆回 `403` | `seal_request_module = true` 但未登入請求 `/api/attachments/[id]/stamped` 時 0 次查庫即回 `401` | **3/3 PASS** |
| **ISS-089** *(併 045)* | `ai-chat/drafts.ts` `patchApplicationDraft` 攔截竄改代填未受派 `applicantEmployeeId`；`custom-forms/service.ts` `reviseSubmission` 補驗派發資格 | 已受派員工於 `patchApplicationDraft` 將預算草稿 `applicantEmployeeId` 改為未受派員工時拋錯阻擋 | 未受派員工呼叫 `patchApplicationDraft` 修改歷史殘留 AI 預算草稿時立即拒絕 | 未受派申請人呼叫 `reviseSubmission`（修改／退回重送）預算單時於交易內回傳 `forbidden` | **3/3 PASS** |
| **ISS-081** *(併 039)* | `admin/org/queries.ts` `getSimulatorData` 與 `form-builder/queries.ts` 前置觸發 `ensureAssetTransferPublished`，並自動清空缺總務關之過期 `draftFlow` | 管理員首次直接進入 `/admin/org/simulator` 時自動觸發升版並載入含 `general_affairs` 流程 | `form_definitions` 殘留無總務關之舊 `draftFlow` 時自動清空，防止後續誤發佈倒退覆蓋 | 三方移轉必經 `other_* → general_affairs`；借出 `lend` 與移轉＋報廢必經 `disposal_general_affairs` | **3/3 PASS** |
| **ISS-082** | `suppliers/service.ts` `deleteSupplier` 擴充掃描 `shortName`、`taxId` 與 `expense_requests.account_name`；`upsertSupplier` 補齊 `isUuid(id)` 防護 | 單據 JSONB 僅填簡稱（如「中華電信」）或統編時精準檢出阻擋硬刪（PostgreSQL 16 實庫驗證通過） | 舊版費用請款單以匯款戶名 `account_name` 或歷史已送出 AI 草稿引用時同步檢出拒絕刪除 | `upsertSupplier` 傳入非 UUID `id` 時優雅回傳錯誤，不觸發資料庫 `22P02` 例外 | **3/3 PASS** *(+實庫 PASS)* |
| **ISS-084** *(併 035)* | `my-applications.ts` 與 `/applications` 列表將 `canWithdraw` 與第 1 關 `canSelfEditBeforeFirstApproval` 解耦；`withdrawSealRequest` 補清未讀通知 | `/applications` 列表第 1 關已過進入第 2 關（`progress.done = 1`）時隱藏編輯但保留 `canWithdraw = true` | 簽核中心列表中 `returned` 單據 `canWithdraw = true`，`approved`／`withdrawn` 為 `false` | 用印單於第 2 關執行 `withdrawSealRequest` 成功改為 `withdrawn` 並將未讀待簽通知標為已讀 | **3/3 PASS** |

---

## 9. 中等等級問題（13 筆）修正實錄與 39 情境驗收總表

### 9.1 自動化、資料庫結構遷移與實庫驗證套件

1. **資料庫結構遷移（Migration `0052`）**：`drizzle/0052_sprint2_medium_fixes.sql`（已於本機 PostgreSQL 16 正式套用，累計 `53 migrations applied`）——
   - 為 `employee_signatures` 自動清理潛在重複預設列並建立部分唯一索引 `employee_signatures_one_default_per_employee_idx ON employee_signatures (employee_id) WHERE is_default = true`；
   - 為 `suppliers` 新增 `is_active boolean NOT NULL DEFAULT true`、`version integer NOT NULL DEFAULT 1`、`updated_at timestamptz NOT NULL DEFAULT now()` 與 `suppliers_is_active_idx`。
2. **39 情境單元與整合驗證套件**：`src/lib/__tests__/medium-issues-remediation.test.ts`（針對全部 **13 筆中等問題 × 每題 3 個情境 = 39 個測試情境**，全數執行通過 **`39 / 39 passed`**）。
3. **PostgreSQL 16 實庫端對端驗證腳本**：`scripts/verify-medium-issues-live-db.ts`（直接於本機 PostgreSQL 16 驗證 `employee_signatures` 部分唯一索引攔截雙預設 `23505`、`suppliers` 樂觀鎖版本推進與停用廠商查詢過濾、`loadOrgSnapshot` 讀取 `org_levels.approval_limit`、`listAuthAuditLogs` 失敗狀態過濾與 `listSystemOperationAuditLogs` 表單草稿稽核查詢，全數 **`PASS`**）。
4. **全專案靜態型別、ESLint 零警告與單元回歸**：
   - `tsc --noEmit -p tsconfig.json` + `tsc --noEmit -p tsconfig.test.json`：**0 errors**；
   - `eslint --max-warnings 0`（涵蓋全部異動與新增之 54 個檔案）：**0 errors / 0 warnings**；
   - 全專案單元測試回歸 `vitest run`：**123 passed (123 files) / 1,344 passed (1,344 tests)**，零回歸破口。

### 9.2 每題修正方向與三情境測試對照總表（13 題 × 3 情境 = 39 情境）

| 問題編號 | 核心修正方向與關鍵異動檔案 | 情境 1（正向／邊界攔截） | 情境 2（競態／繞過／異常防禦） | 情境 3（合法閉環／跨模組或實庫驗證） | 驗證結果 |
|---|---|---|---|---|---|
| **ISS-074** | `qa-login/route.ts` 補寫失敗稽核；`system-logs/queries.ts` 新增 `classifyAuthAuditRow` 將 `auth.qa_test_login_failed` 標為 `denied` 紅徽章與 QA 登入方式 | `auth.qa_test_login_failed` 精準解析為 `status: 'denied'`、QA 登入方式與失敗帳號原因 | 精準區分成功 QA 登入、Google OIDC 登入、登出與 OIDC 拒絕四類徽章 | `POST /auth/qa-login` 輸錯密碼回 `401` 寫入失敗稽核，且 PostgreSQL 16 實庫 `denied` 篩選通過 | **3/3 PASS** *(+實庫 PASS)* |
| **ISS-075** | `access-roles/validate.ts` `parseAccessRole` 與前端 `AccessRolesManager` 強制檢查有效 `permissions.length >= 1` | 新建角色傳入空權限陣列或全無效權限鍵時，回傳「請至少勾選一項權限」 | 編輯既有自訂角色清空全部權限時，`saveAccessRole` 於交易內回 `validation` 阻擋 | 勾選 1 項以上合法權限（含重複鍵）時自動去重並順利通過驗證 | **3/3 PASS** |
| **ISS-078** | `flow/load.ts` 載入 `org_levels.approval_limit`；`resolve.ts` 依 `totalAmount` 超額自動沿 `ancestorsOf` 延伸上層主管；`sim-inputs.ts` 露出金額欄位 | 申請金額 `30,000 <= 部級上限 50,000` 時僅排入部級主管 1 關，不額外延伸 | 金額 `80,000`（超部級 `50,000`、未超處級 `100,000`）自動延伸至處級主管後停止 | 金額 `250,000` 直達無限額總經理室（共 3 關），模擬器露出金額欄且實庫讀取層級上限通過 | **3/3 PASS** *(+實庫 PASS)* |
| **ISS-079** | Migration `0052` 擴充 `suppliers`（`is_active`、`version`）；補齊編輯回填、樂觀鎖更新、`toggleSupplierActive` 與全站單據選單 `isActive` 過濾 | 帶正確 `expectedVersion: 1` 編輯供應商成功更新聯絡資訊、升版為 `2` 並寫稽核 | 雙人同時編輯持過期 `expectedVersion: 1` 時拒絕覆寫並回傳併發衝突提示 | 停用供應商寫入 `supplier.deactivated` 稽核，且單據供應商下拉與實庫過濾自動排除停用廠商 | **3/3 PASS** *(+實庫 PASS)* |
| **ISS-080** | `suppliers/service.ts` 新增 `validateSupplierInput`：攔截 `<script>`／控制字元、檢核台灣 8 碼統編權重、Email／電話格式與各欄位長度上限 | 名稱、聯絡人或地址夾帶 `<script>`／HTML 標籤或控制字元時立即拒絕寫入 | 本國廠商非 8 碼或檢核碼錯誤統編遭攔截；合法台灣統編與外國廠商稅號正常放行 | 無效 Email、非法電話字元及超過 `100/50/200/250` 長度上限欄位全數精準阻擋 | **3/3 PASS** |
| **ISS-083** | `applications/quick-actions.ts` 移除預設退回字串並強制非空／`<=1000` 字檢核；`ApprovalHubClient` 抽屜標示必填並於空白時禁用按鈕 | `quickReturnFormAction` 傳入空字串或純空白時回 `validation` 錯誤且 0 次底層呼叫 | 傳入超過 `1000` 字元退回理由時回傳長度上限錯誤 | 傳入合法退回理由時自動 `trim` 並正確委派對應表單完成退回 | **3/3 PASS** |
| **ISS-092** | `derivatives.ts` 新增 `resolveInlinePreviewBytes` 串接公告／規章 `?inline=1` Office 轉 PDF 預覽；新增 `assets/import-scan.ts` 匯入前 ClamAV 掃毒 | 原生 PDF 與已快取 `.preview.pdf` 之 Office 附件直接命中串流 `application/pdf` | 首次預覽 `.docx` 自動呼叫 LibreOffice 轉 PDF 快取；非支援格式回 `unsupported` | 財產匯入 Excel 乾淨放行、檢出病毒阻擋並記 `asset.import_scan_rejected` 稽核、離線 Fail-Closed | **3/3 PASS** |
| **ISS-095** | `/tools/pdf-editor` 伺服器端預載 `listMyEmployeeSignatures()` 並傳入 `HandwritingPad`，置頂標示「系統預設簽名」一鍵插入與即時同步 | 伺服器查詢個人簽名清單將 `isDefault = true` 穩定置頂供 PDF 編輯器直接帶出 | `listMySignaturesAction` 通過身分驗證回傳最新個人電子簽名清單供即時重新同步 | 尚未建立系統簽名（空清單）時，現場手繪筆跡緊密邊界 `computeStrokesBoundingBox` 正常運作 | **3/3 PASS** |
| **ISS-096** | `resolve-role-tiers.ts` 自 `CORE_ADMIN_PERMISSIONS` 移除 `master_data.manage`；`/admin/guide/page.tsx` 攔截所有 `highestTier !== 'admin'` | 具 `master_data.manage` 之財會角色精準解析為 `highestTier: 'finance'` 而非 `admin` | 一般員工與財會人員直接造訪 `/admin/guide` 時均於伺服器端 `redirect('/tools/guide')` | 系統管理員或具 `accounts.manage`／`system.logs` 權限角色正常解析為 `admin` 檢視三層教學 | **3/3 PASS** |
| **ISS-097** | `signatures/service.ts` 新增 `parseVerifiedPngBytes` 與 `validateAndScanPngDataUrl`：驗證 PNG 8-byte 魔術檔頭、`IHDR` 尺寸、`IDAT` 與 ClamAV 掃毒 | 偽裝 PNG 前綴之純文字、HTML 或缺 `IDAT` 損壞資料於二進位檔頭檢查即攔截 | `IHDR` 寬高為 `0` 或超過 `2400px`（如 `5000x5000` 圖片炸彈）精準阻擋 | ClamAV 檢出病毒拒絕寫入並記 `*.scan_rejected` 稽核；乾淨合法 PNG 順利通過驗證 | **3/3 PASS** |
| **ISS-100** | Migration `0052` 建立 `(employee_id) WHERE is_default = true` 部分唯一索引；`signatures/service.ts` 導入 advisory lock + `FOR UPDATE` 列鎖 | `setDefaultEmployeeSignature` 依序取得員工鎖與列鎖，先清舊預設再設新預設並寫稽核 | `createEmployeeSignature` 新增預設簽名時於鎖定交易內先降級舊預設再插入 | 刪除預設簽名自動遞補最新簽名，且 PostgreSQL 16 實庫強插雙預設觸發 `23505` 唯一索引攔截 | **3/3 PASS** *(+實庫 PASS)* |
| **ISS-101** | `ai-preplace.ts` 偵測手動微調座標要求 `confirmOverwrite` 二次確認；`executeStampAndDeliverEdition` 新增 `expectedNextEditionNumber` 樂觀鎖與孤兒檔清理 | 已有手動微調座標未帶 `confirmOverwrite` 重跑 AI 預蓋時回 `requiresConfirm: true` 不覆寫 | 二次確認帶 `confirmOverwrite: true` 時正常重跑 AI 辨識並更新工作座標 | 雙人並行預期產出 `v1` 時，後到者檢出版次衝突立即回滾、清理預壓印 PDF 並回 `conflict: true` | **3/3 PASS** |
| **ISS-102** | `form-drafts/service.ts` 與 `ai-chat/drafts.ts` 補齊 `form_draft.created/updated/duplicated/deleted`、`ai_draft.abandoned` 稽核與 `ACTION_LABELS` | 一般草稿首次暫存寫入 `form_draft.created`，後續儲存更新寫入 `form_draft.updated` | 複製草稿寫入含來源 ID 之 `form_draft.duplicated`，刪除草稿寫入 `form_draft.deleted` | `abandonDraft` 寫入 `ai_draft.abandoned`，全部新動作具中文標籤且實庫 `form` 分類查詢通過 | **3/3 PASS** *(+實庫 PASS)* |

---

## 10. 中等等級問題（13 筆）二次深度複查加固與全新 39 情境驗收總表

為確保 13 筆中等等級問題不存在「主入口已修、但相鄰模組匯入／退回旁路／全形編碼繞過／空缺主管斷鏈／並行草稿覆寫／稽核日誌偽造仍可穿透」之殘留邊界破口，針對全部 13 題展開二次深度架構與程式碼複查，主動發掘並加固了 13 組跨模組旁路與邊界競態，並以全新獨立的 **39 個對抗與邊界複查情境**（連同初修 39 情境，中等等級累計 **78 個情境**）完成實證驗收。

### 10.1 二次複查自動化與實庫驗證套件

1. **全新 39 情境複查對抗測試套件**：`src/lib/__tests__/medium-issues-reaudit.test.ts`（針對全部 **13 筆中等問題 × 每題 3 個全新複查情境 = 39 個測試情境**，與初修套件 `medium-issues-remediation.test.ts` 合併執行 **`78 / 78 passed`**）。
2. **PostgreSQL 16 實庫複查驗證腳本**：`scripts/verify-medium-issues-live-db.ts`（擴充新增 `form_drafts` `timestamptz` 時間戳樂觀鎖 SQL 述詞 `ABS(EXTRACT(EPOCH FROM (updated_at - expected::timestamptz)) * 1000) <= 50` 實庫併發阻擋驗證，連同 `employee_signatures` 部分唯一索引 `23505`、`suppliers` 樂觀鎖與停用篩選、`loadOrgSnapshot` 層級核決上限與系統日誌查詢全數 **`PASS`**）。
3. **全專案回歸、型別與 ESLint 零警告檢核**：
   - `npm run typecheck`（`tsconfig.json` + `tsconfig.test.json`）：**0 errors**。
   - `npx eslint --max-warnings 0`（涵蓋全部複查異動與新增之 27 個核心與測試檔案）：**0 errors / 0 warnings**。
   - 全專案單元測試回歸 `npx vitest run`：**124 passed (124 files) / 1,383 passed (1,383 tests)**，零回歸破口。

### 10.2 每題二次複查加固方向與新三情境測試對照總表（13 題 × 3 新複查情境 = 39 情境）

| 問題編號 | 複查發現與加固修正方向（關鍵異動檔案） | 複查情境 A（旁路／型別繞過封堵） | 複查情境 B（跨模組／深層變異防禦） | 複查情境 C（邊界韌性／實庫閉環） | 複查結果 |
|---|---|---|---|---|---|
| **ISS-074** | `qa-test-login.ts` 新增 `sanitizeAttemptedQaAccount` 剝除控制字元／BiDi／尖括號防日誌偽造；`qa-login/route.ts` 補記 `rate_limited` 失敗稽核 | 帳號含 `\r\n`、`\u202E`、`<script>` 與超長字串時雙端淨化並截斷至 `<=80` 字 | `/auth/qa-login` 觸發暴力破解 `rate_limited` 時寫入紅色失敗稽核並轉譯原因 | `details.attemptedAccount` 為非字串巢狀物件時安全回退，絕不出現 `[object Object]` | **3/3 PASS** |
| **ISS-075** | `access-roles/validate.ts` 拒絕非陣列 `permissions`、攔截名稱／說明控制字元與 HTML，並於新增與 `saveAccessRole` 雙向禁止自訂角色偽冒系統管理員名稱 | `permissions` 傳入字串或物件等非陣列真值時明確回傳「權限清單格式不正確」 | 角色名稱或說明夾帶 `<img src=x>` 或 `\u0007` 控制字元時立即攔截 | 自訂角色新增或改名試圖偽冒 `系統管理員`／`System Admin` 時雙向阻擋 | **3/3 PASS** |
| **ISS-078** | `flow/resolve.ts` 新增 `extractNumericAmount`／`resolveApprovalAmount` 解析千分位貨幣、表格 `{ total }` 與明細加總，並讓超額升級跨越空缺／停用中階主管 | 金額為 `'NT$ 120,000'`、`{ total: '150,000' }` 或純 `items` 明細小計時皆觸發額度升級 | 中階部門主管 `null` 或 `active=false` 時，`department_manager` 與 `org_chain` 皆跨層直達處長 | 空字串、非數值或負數金額安全忽略不誤升級，純表格表單於模擬器穩定運作 | **3/3 PASS** |
| **ISS-079** | `suppliers/service.ts` 強制 `expectedVersion` 必為 `>=1` 正整數（防 `0`/`NaN`/小數繞過樂觀鎖），並於交易前統一執行 `isUuid` 與權限守衛 | `upsertSupplier` 與 `toggleSupplierActive` 傳入 `0`、`-2`、`1.5`、`NaN` 版本號全數以 `conflict` 拒絕 | 雙入口傳入非 UUID 識別碼時於開啟交易前即回「找不到此供應商」防 `22P02` | 無主檔或預算維護權限之一般員工呼叫雙入口時於交易前立即攔截 | **3/3 PASS** |
| **ISS-080** | `validateSupplierInput` 將全形統編正規化為半形後強制套用台灣統編權重，要求電話至少 3 碼數字、外國稅號至少 2 碼英數、Email 禁連續／首尾句點 | 全形 `０４５９５２５７` 轉半形通過；偽造全形 `１２３４５６７８` 強制以檢核碼錯誤攔截 | 純符號 `'---()+++'`／2 碼電話與純標點 `'---///'` 外國稅號一律攔截 | `a..b@`、`.a@`、`a.@`、`a@-bad.com` 等畸形 Email 全數精準阻擋 | **3/3 PASS** |
| **ISS-083** | `workflow/tx.ts` `decideCurrentStep('return')` 強制底層非空與 `<=1000` 字；`ai-chat/actions.ts` 移除 `'（未填寫退回原因）'` 旁路；郵件簽核對齊 `1000` 字上限 | 直接呼叫工作流底層 `decideCurrentStep` 退回傳入空白字串時立即拋錯中止交易 | 超過 `1000` 字退回原因於底層交易引擎與郵件外部簽核端點雙雙攔截 | AI 對話退回 `returnSubmissionFromChatAction` 傳入空白或超長理由均攔截不進服務層 | **3/3 PASS** |
| **ISS-092** | `import-scan.ts` 升級白名單制 Fail-Closed 並擴展至預算匯入與員工名冊匯入；`derivatives.ts` 新增 `buildSafeOfficeTempNames` 保留超長中文檔副檔名與舊版／ODF MIME | `importBudgetCodesFromExcel` 檢出病毒時立即阻擋不解析並記 `budget_code.import_scan_rejected` | `previewEmployeeImportAction` 遇 ClamAV 掃描失敗時 Fail-Closed 阻擋不進 Excel 解析器 | 超過 95 字中文 Office 檔名轉檔完整保留 `.xlsx` 副檔名，且支援 `.doc/.xls/.ppt/.ods` | **3/3 PASS** |
| **ISS-095** | `handwriting-pad.tsx` 新增手寫簽名雙向回寫伺服器 `createMySignatureAction`、`deduplicateLocalSignaturesAgainstSystem` 雲端本機去重與單點筆跡保護 | 本機暫存已同步存在於伺服器 `employee_signatures` 時自動去重避免雙重卡片 | 手寫板僅點擊單一座標點或貼邊時，`computeStrokesBoundingBox` 恆產出正整數寬高 | 伺服器 5 組額度滿載時保留第 6 組本機簽名作降級備援，並過濾非 PNG 損毀項目 | **3/3 PASS** |
| **ISS-096** | `resolve-role-tiers.ts` 補齊 `finance.cases`／`finance.assets_fields*` 並移除唯讀 `assets.company_view`；`VisualRoleGuide` 渲染期同步收斂 `effectiveTier` | 僅具 `finance.assets_fields` 之自訂資產欄位角色正確對應至 `finance` 教學層級 | 僅具 `finance.cases` 之出納結案角色對應至 `finance` 且嚴格排除 `admin` | 持有 `seals.execute` 與 `assets.company_view` 之非財會同仁嚴格維持 `staff` 不誤升財會 | **3/3 PASS** |
| **ISS-097** | `parseVerifiedPngBytes` 強制 W3C PNG `(colorType, bitDepth)` 配對與索引色 `PLTE` 調色盤；簽名寬高改採伺服器 `IHDR` 實測值；`updateCompanySeal` 補齊掃毒閘門 | 非法 RGBA 4-bit 回 `invalid_ihdr`，缺 `PLTE` 之索引色 PNG 回 `corrupt_chunks` | 客戶端偽造 `9999×1` 上傳 `320×120` PNG 時，資料庫強制寫入伺服器實測 `320×120` | `updateCompanySeal` 更換偽造 PNG 圖檔時於交易前攔截，阻絕先建後換旁路 | **3/3 PASS** |
| **ISS-100** | `signatures/service.ts` `deleteEmployeeSignature` 升級無預設狀態自動自癒升格與最後一筆刪除保護，三支簽名寫入函式統一前置攔截 `accessEnabled = false` 停用帳號 | 兩筆皆 `isDefault=false` 刪除其一後，自動自癒將剩餘有效簽名升格為唯一預設 | 刪除最後唯一一筆簽名時乾淨軟刪除且不發出多餘遞補 `UPDATE` | 已停用帳號（`accessEnabled=false`）呼叫新增／設預設／刪除簽名全數於交易前攔截 | **3/3 PASS** |
| **ISS-101** | `saveWorkbenchDraftPlacements` 新增 `expectedLatestEditionNumber` 樂觀鎖與稽核；強化新增／刪減印章框數差異保護；攔截非正整數 `expectedNextEditionNumber` | 他人已蓋出 `v1` 後持舊版 `expectedLatestEditionNumber: 0` 暫存草稿時回 `conflict` 阻擋 | 手動新增／刪減印章框數量後未帶 `confirmOverwrite` 重跑 AI 時回 `requiresConfirm` | `executeStampAndDeliverEdition` 傳入 `0`／負數／小數版次立即拒絕，合法暫存寫入稽核 | **3/3 PASS** |
| **ISS-102** | `form-drafts/service.ts` 新增 `expectedUpdatedAtMs` 樂觀鎖；`abandonDraft`／`renameApplicationDraft` 改原子 `WHERE status = 'draft'` 並補 `ai_draft.renamed` 稽核 | 雙分頁過期 `expectedUpdatedAtMs` 暫存回 `conflict` 並附 `serverDraft`（實庫 SQL 述詞通過） | AI 草稿已送出變 `submitted` 時並行呼叫 `abandonDraft` 原子更新 `0` 列不覆寫不寫假稽核 | `renameApplicationDraft` 寫入 `ai_draft.renamed` 稽核，全部新增動作中文標籤轉譯通過 | **3/3 PASS** *(+實庫 PASS)* |

---

## 11. 輕微等級問題（7 筆）修正實錄與 21 情境驗收總表

### 11.1 自動化、SSR 水合、靜態原始碼掃描與 PostgreSQL 16 實庫驗證套件

1. **21 情境單元、SSR 渲染與 PostgreSQL 16 實庫驗證套件**：`src/lib/__tests__/minor-issues-remediation.test.ts`（針對全部 **7 筆輕微問題 × 每題 3 個情境 = 21 個測試情境**，全數執行通過 **`21 / 21 passed`**）——
   - 內含全專案 `src/` 正式原始碼遞迴掃描（驗證所有 `recordAudit*({ action: '...' })` 字面量 100% 具備繁體中文標籤）；
   - 內含 `NotificationsPage` RSC 與 `RegulationVersionHistory` Client 元件之真實 `renderToStaticMarkup` SSR HTML 結構、單一 DOM 節點計數與跨 UTC 午夜決定性台北時間輸出驗證；
   - 內含直接連線本機 **PostgreSQL 16** 執行 `ensureStageTestAccounts()` 並聯合查驗 `0075` 汪怡伶（`general_affairs` + `seal_custodian` + `seals.execute`）及 `0001`／`0002`／`0009` 最小權限隔離驗證。
2. **全專案靜態型別、ESLint 零警告與全站單元回歸**：
   - `npm run typecheck`（`tsc --noEmit -p tsconfig.json` + `tsc --noEmit -p tsconfig.test.json`）：**0 errors**；
   - `npx eslint --max-warnings 0`（涵蓋本批次全部新增與修改之 25 個 `.ts`／`.tsx` 檔案）：**0 errors / 0 warnings**；
   - 全專案單元測試回歸 `./node_modules/.bin/vitest run`：**125 passed (125 files) / 1,404 passed (1,404 tests)**，零回歸破口。

### 11.2 每題修正方向與三情境測試對照總表（7 題 × 3 情境 = 21 情境）

| 問題編號 | 核心修正方向與關鍵異動檔案 | 情境 1（正向核心修復驗證） | 情境 2（全鏈路掃描／多維組合驗證） | 情境 3（邊界韌性／PostgreSQL 16 實庫閉環） | 驗證結果 |
|---|---|---|---|---|---|
| **ISS-099** | `admin/system-logs/queries.ts` 補齊回報 7 項與同家族共 19 項 `ACTION_LABELS`、擴充 `ENTITY_TYPE_LABELS` 並補入員工匯入掃毒攔截分類 | 回報之 7 項與同家族組織／預算／盤點／掃毒共 19 項動作全數輸出繁體中文標籤 | 遞迴掃描全專案 `src/` 超過 80 種 `recordAudit*` 動作字面量 100% 命中中文無漏譯 | 12 種管理與業務 `entityType` 備援標籤全數中文化，且 `employee.import_scan_rejected` 納入系統操作查詢 | **3/3 PASS** |
| **ISS-090** | 新增 `announcements/labels.ts` 統一映射分類／狀態／優先級／受眾，並接線後台列表、後台編輯頁與前台公告明細頁 | 後台列表 `formatAnnouncementListMeta` 於 5 狀態 × 3 優先級組合皆輸出純繁體中文 | 編輯與明細頁 `formatAnnouncementDetailSubtitle` 涵蓋 6 分類、置頂與 3 種受眾中文副標 | 後台列表、編輯頁與員工明細頁零裸英文列舉插值，且未知未來擴充碼安全回退不崩潰 | **3/3 PASS** |
| **ISS-086** | `asset-transfers/constants.ts` 新增 `formatAssetTransferType(s)Label`（含歷史別名），接線 `form-facts.ts`、`all-documents.ts` 與 `submission-detail-html.ts` | 全部 8 種標準異動碼、歷史別名（`borrow`／`location_change`）、多選陣列與空值邊界精準中文化 | 案件追蹤 `all-documents.ts` 與 `form-facts.ts`（已入帳明細＋簽核中 JSON 草稿）雙路徑均輸出中文 | 郵件簽核與通知信 HTML `submission-detail-html.ts` 自訂明細、舊表表頭與舊表明細三處同步中文化 | **3/3 PASS** |
| **ISS-076** | 新增 `dashboard/metrics.ts`（`computeDashboardTaskMetrics`），將首頁「待我簽核」嚴格綁定 `pendingApprovalCount` 並拆分「我的待辦總計」與專項膠囊 | 0 張待簽單＋4 項其他待辦（重現 `0065` 情境）時，「待我簽核」嚴格顯示 `0` 與下方空清單一致 | 混合待簽、退回與專項待辦精準分流，且所有分項導向路由於 `src/app` 下皆有實體 `page.tsx` | 無用印權限員工自動排除用印計數，且 `dashboard/page.tsx` 上下區塊統一綁定 `pendingApprovalCount` | **3/3 PASS** |
| **ISS-088** | 重構 `/notifications/page.tsx` 為單一響應式 CSS Grid 列（消除雙份 DOM）與 `formatTaipeiDateTime`；`layout.tsx` 關閉 iOS `formatDetection` | SSR 實測渲染 `NotificationsPage` 驗證每筆單號與單筆「標示已讀」按鈕在 HTML 僅出現 1 次且零「上午／下午」 | 原始碼確認僅唯一一處 `<MarkReadButton>` 節點，且用印／預算／規章通知路由解析決定性 | `layout.tsx` 明確設定 `formatDetection` 全關閉（`telephone`/`date`/`email`/`address: false`）防 Safari 改寫 DOM | **3/3 PASS** |
| **ISS-091** | 將 `regulation-version-history.tsx`、問卷前／後台、盤點、帳號、信箱、表單發佈與預算任務共 8 檔之 `toLocaleString('zh-TW')` 全面改用 `formatTaipeiDateTime` | `RegulationVersionHistory` 多版次（含跨 UTC 午夜）SSR 輸出純 ASCII 台北時間且零「上午／下午」 | 逐檔掃描全部 8 處目標元件確認 100% 匯入 `formatTaipeiDateTime` 且零殘留 `.toLocale(Date)?String('zh-TW')` | 空版次陣列安全回傳空節點，遇無效 `Date` 與 `authorName: null` 安全降級顯示 `'—'` 與 `'系統匯入'` | **3/3 PASS** |
| **ISS-087** | `ensure-stage-test-accounts.ts` 與 `db/seed-local-dev.sql` 為 `0075` 汪怡伶補綁 `seal_custodian`（`seals.execute`），並同步更新 `DEV_PERSONAS` | PostgreSQL 16 實庫執行種子後，`0075` 同時具 `general_affairs` 職務、`seal_custodian` 與 `canExecuteSealWorkbench === true` | 實庫最小權限隔離檢驗：`0009` 許雲茹、`0002` 沈大維、`0001` 陳維隆皆未誤綁 `seal_custodian` 或 `admin` | `DEV_PERSONAS` 10 大測試人設完整性、`general_affairs` 說明文案與 `db/seed-local-dev.sql` 同步一致 | **3/3 PASS** *(+實庫 PASS)* |

---

## 12. 輕微等級問題（7 筆）二次深度複查加固與全新 21 情境驗收總表

為確保 7 筆輕微等級問題不存在「主回報畫面已中文化或消除 Hydration，但相鄰前台頁面／包裝稽核函式／摘要內嵌欄位／功能開關關閉連動／通知跳轉安全性／其他 `'use client'` 元件午夜 ICU 差異／舊開發庫信箱殘留仍會漏出英文或觸發錯誤」之邊界破口，針對全部 7 題展開二次深度架構與原始碼全掃描複查，主動發掘並加固了 **25 個正式程式碼檔案**，並以全新獨立的 **21 個對抗、跨模組與實庫複查情境**（連同初修 21 情境，輕微等級累計 **42 個情境**）完成實證驗收。

### 12.1 二次複查自動化、全站客戶端 AST 掃描與 PostgreSQL 16 實庫驗證套件

1. **全新 21 情境複查對抗與實庫驗證套件**：`src/lib/__tests__/minor-issues-reaudit.test.ts`（針對全部 **7 筆輕微問題 × 每題 3 個全新複查情境 = 21 個測試情境**，與初修套件 `minor-issues-remediation.test.ts` 合併執行 **`42 / 42 passed`**）——
   - 內含全專案 `src/` **所有 `'use client'` 客戶端元件**遞迴靜態掃描守門（強制驗證 `Intl.DateTimeFormat('zh-TW')` 與日期 `.toLocale(Date|Time)?String('zh-TW')` 殘留數為 `0`）；
   - 內含 `recordOrgAudit` 等包裝稽核函式之全部真實入庫 `entityType`、摘要內嵌規章分類／職務代碼／員工欄位與 `listSystemOperationAuditLogs` PostgreSQL 16 實庫跨分類查詢；
   - 內含 `AnnouncementsExpandableGrid`、`SubmissionFields` 與 `ApprovalTimeline` 之真實 `renderToStaticMarkup` SSR HTML 結構、中文化與午夜 `00:xx` ASCII 時間輸出驗證；
   - 內含直接連線本機 **PostgreSQL 16** 模擬 `0075` 汪怡伶舊信箱殘留與 `seal_custodian` 停用後連續兩輪 `ensureStageTestAccounts()` 自癒冪等驗證，並透過正式 `permissionsForRoles()` 驗證多角色權限聯集與最小權限隔離。
2. **全專案回歸、型別與 ESLint 零警告檢核**：
   - `npm run typecheck`（`tsc --noEmit -p tsconfig.json` + `tsc --noEmit -p tsconfig.test.json`）：**0 errors**。
   - `npx eslint --max-warnings 0`（涵蓋全部複查異動與新增之 27 個正式與測試檔案）：**0 errors / 0 warnings**。
   - 全專案單元測試回歸 `./node_modules/.bin/vitest run`：**126 passed (126 files) / 1,425 passed (1,425 tests)**，零回歸破口。

### 12.2 每題二次複查加固方向與新三情境測試對照總表（7 題 × 3 新複查情境 = 21 情境）

| 問題編號 | 複查發現與加固修正方向（關鍵異動檔案） | 複查情境 A（相鄰旁路／靜態全掃描封堵） | 複查情境 B（跨模組／SSR 真實渲染驗證） | 複查情境 C（邊界韌性／PostgreSQL 16 實庫閉環） | 複查結果 |
|---|---|---|---|---|---|
| **ISS-099** | `system-logs/queries.ts` 補齊 `recordOrgAudit` 真實 `entityType`（`department`/`job_role`/`approval_delegation`/`filing_agent` 等 24+ 項）、摘要內嵌規章分類／職務／員工欄位中文化、將 `seal_task`/`attachment`/`staged` 納入 SQL 並支援雙部門實體 JOIN；`system-logs/page.tsx` 補 `employee.roles_changed` 徽章 | `recordOrgAudit` 與用印／附件／表單全部真實入庫 `entityType` 100% 輸出正體中文，零 snake_case 洩漏 | `summarizeSystemOp` 對規章（`hr`／`hr_attendance`）、職務 `general_affairs`、員工異動欄位與 `seal_custodian` 全面轉中文 | PostgreSQL 16 實庫執行 `listSystemOperationAuditLogs`（`all`／`form`／`org`）並驗證 `seal_task`/`attachment`/`staged` SQL 覆蓋 | **3/3 PASS** *(+實庫 PASS)* |
| **ISS-090** | `announcements/labels.ts` 新增 `formatAttachmentScanStatusLabel`（8 種掃毒狀態）與雙語 `announcementAudienceLabel`；消除前台 `/announcements` 硬編碼 `Dept (N)`／`Members (N)` 與 `AnnouncementsExpandableGrid` 漏譯 `facility`／`policy` | 前台受眾 `all`/`departments`/`employees` 精準輸出中文，且 `announcements/page.tsx` 零硬編碼 `Dept (`／`Members (` | SSR 渲染 `AnnouncementsExpandableGrid` 驗證 `facility`／`policy` 分類與 `clean`／`pending`／`infected` 掃毒徽章全數中文 | `AnnouncementFiles` 全部 8 種掃毒狀態轉換、大小寫／空白正規化與空值回退「未掃描」韌性驗證 | **3/3 PASS** |
| **ISS-086** | `asset-transfers/constants.ts` 補上大小寫正規化與 `disposal`／`loss` 別名；單據明細頁 `/f/[key]/[id]`、舊版 `/asset-transfers/[id]` 與自訂表單通用渲染器 `submission-fields.tsx` 全面接線 `formatAssetTransferType(s)Label` | 大寫 `'CUSTODIAN_CHANGE'`、混合空白 `' Location_Change '`、全半形逗號串接與 `disposal`／`loss` 皆精準轉中文 | `SubmissionFields`／`fieldText` 面對表單升版前已移除之舊異動代碼自動降級轉中文（且不污染非資產自訂選項） | `/f/[key]/[id]/page.tsx` 與 `/asset-transfers/[id]/page.tsx` 全面改接共用 helper，拔除局部裸查表 | **3/3 PASS** |
| **ISS-076** | `dashboard/metrics.ts` 新增 `featureFlags` 連動過濾（模組關閉時待辦歸零並隱藏死連結膠囊）、`primaryTodoHref` 智慧導向與負數／`NaN` 防呆；`app-shell.tsx` 補齊 `canExecuteSeals` 權限條件與首頁恆等同步；`dashboard/page.tsx` 依開關過濾公告與財會卡片 | 關閉用印／資產／預算／企業資訊功能開關時對應專項待辦同步歸零，絕不渲染指向已停用模組之死連結膠囊 | 6 組角色權限 × 功能開關矩陣下，側邊欄 `AppShell` 待辦徽章與首頁 `totalTodoCount` 100% 恆等 | `primaryTodoHref` 智慧導向優先序（待簽→退回→單一專項）與負數／`NaN` 髒資料安全夾擠為 `0` | **3/3 PASS** |
| **ISS-088** | `launcher-events.ts` 新增 `isSafeInternalNotificationPath` 攔截 `//evil.com` 與 `/../` Open Redirect；`notification-actions.tsx` 雙按鈕補上重入鎖與 `try/finally` 錯誤解鎖，並以 WAI-ARIA `aria-describedby` 關聯單號 `id`（零重複單號文字） | `resolveLauncherHref` 嚴格攔截 `(//evil.com)`、`(/../admin)`、`(/\evil.com)` 並回退 `/notifications` | `MarkReadButton` 與 `MarkAllReadButton` 皆具 `if (busy) return`、`finally { setBusy(false) }` 與 `aria-describedby` | PostgreSQL 16 實庫驗證 `getMyNotificationsPage` 面對負數頁碼、超界 `page: 9999` 與超大 `pageSize` 安全夾擠 | **3/3 PASS** *(+實庫 PASS)* |
| **ISS-091** | `taipei-date.ts` 擴充 5 種純算術 `UTC+8` 樣式（根除午夜 `24:xx` ICU 差異）；將全站剩餘 10 個元件（含全部 6 個殘留 `Intl.DateTimeFormat('zh-TW')` 之 `'use client'` 元件與 `ApprovalTimeline`）100% 改用 `formatTaipeiDateTime` | 全部 5 種樣式於台北午夜 `00:00:05`（恆為 `00` 非 `24`）、跨年日界與空值／非法日期下 100% 決定性 ASCII 輸出 | 遞迴掃描全專案 `src/` **所有 `'use client'` 元件**，驗證 `Intl.DateTimeFormat('zh-TW')` 與 `toLocale*String('zh-TW')` 為 `0` | SSR 渲染 `ApprovalTimeline` 午夜簽核紀錄輸出純 ASCII `2026-12-08 00:12`，零「上午／下午」與零 `24:12` | **3/3 PASS** |
| **ISS-087** | `ensure-stage-test-accounts.ts` 與 `seed-local-dev.sql` 新增防碰撞信箱自癒更新、`seal_custodian`（「用印管理員」）被停用後強制恢復 `active = true` 並嚴格對齊 `SYSTEM_ROLE_PERMISSIONS`（`['seals.execute']`） | `DEV_PERSONAS` 10 大人設、`PERSONA_EMAILS` 與 PostgreSQL 16 實庫 10 筆員工／部門／啟用狀態 100% 對帳吻合 | 實庫模擬 `0075` 舊信箱殘留與 `seal_custodian` 被停用後，連跑兩輪 `ensureStageTestAccounts()` 自癒且零重複列 | 實庫透過正式 `permissionsForRoles` 解析 `0075` 權限，確認同時具總務主簽人、財會與用印工作台權限且無越權 `admin` | **3/3 PASS** *(+實庫 PASS)* |






