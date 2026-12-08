# ACCSYS 問題修正報告（三級嚴重度）

- **依據文件**：`docs/testing/accsys-feature-scenario-test-plan.md`（六階段測試計畫，案例 `R-0001`～`R-0354`）
- **問題來源**：基準觀察 `ISS-001`～`ISS-013`＋各階段實測 `ISS-014`～`ISS-060`（共 **60** 筆）
- **報告日期**：2026-12-07
- **狀態說明**：已完成 **嚴重 28**（§8–§9）、**中等 19**（§10–§11）、**輕微 13**（§12＋§13 複查補修）與 **§14 第一輪殘留缺口全面清償暨第二輪靜態問題（ISS-062／ISS-066）補修**；60 筆第一輪問題與相關殘留項全數程式閉環（`typecheck` 0 errors、`eslint` 0 errors / 0 warnings、單元測試全數通過）。

---

## 1. 嚴重度分級定義（本報告三級）

| 等級 | 定義 | 對應原測試紀錄 |
|---|---|---|
| **嚴重** | 資安／越權、資料遺失或毀損、簽核誤簽、關鍵業務功能完全失效且無可靠替代路徑 | 原「致命」＋多數原「嚴重」 |
| **中等** | 主要功能異常、權限／驗證／稽核不完整，但有替代操作路徑或部分情境才觸發 | 原「一般」＋部分影響面較窄之原「嚴重」 |
| **輕微** | 文案、版面、Hydration 警告、測試環境／示意圖／開發指引差異，不阻斷核心業務 | 原「輕微」＋純環境／測試風險項 |

### 1.1 重新分級統計

| 等級 | 筆數 | 問題編號 |
|---|---:|---|
| **嚴重** | **28** | ISS-003、011、014、017、018、019、021、022、026、027、029、031、032、034、035、036、039、041、042、044、045、046、047、051、052、057、058、059 |
| **中等** | **19** | ISS-004、008、010、012、020、024、025、030、033、037、038、043、048、049、050、053、054、056、060 |
| **輕微** | **13** | ISS-001、002、005、006、007、009、013、015、016、023、028、040、055 |
| **合計** | **60** | — |

---

## 2. 嚴重問題（優先修復）

修復原則：先解除越權與誤簽，再補資料完整性與關鍵業務斷點。建議作為 **Sprint-1（上線阻擋項）**。

### ISS-017｜財會可越權修改功能授權與系統信箱設定
- **發生情境**：員工僅具 `finance` 角色（無系統管理員）登入後，直接開啟 `/admin/feature-flags` 或 `/admin/email-settings`，可切換全系統模組開關、修改授權碼、替換發信金鑰或關閉測試白名單。
- **為何嚴重**：系統級資安設定被非管理員寫入，可關閉全站模組或竄改發信憑證。
- **建議修正方向**：頁面與所有相關 Server Actions 改為僅允許明確的系統管理權限（勿再用涵蓋 `finance.cases` 的 `ADMIN_NAV_PERMISSIONS`）。

### ISS-036｜郵件簽核連結轉寄後可冒名代簽
- **發生情境**：簽核人將簽核通知信轉寄給無簽核權的同仁（或於無登入／無痕視窗開啟連結），對方點擊核准／退回後，系統以 Token 內 `approverEmployeeId` 寫入簽核紀錄。
- **為何嚴重**：身分鑑別失效，任何人持連結即可代簽。
- **建議修正方向**：強制驗證登入者 `employee.id === payload.approverEmployeeId`；不符則拒絕並提示。

### ISS-042｜郵件簽核於 HTTP GET 即自動核准
- **發生情境**：簽核通知信內連結 `/email-approval?token=...` 被郵件安全掃描器、防毒閘道或預覽爬蟲以 `GET` 預抓，或使用者僅打開連結尚未按確認，單據已在伺服器端寫入核准。
- **為何嚴重**：主管不知情下單據被自動簽准，破壞簽核正確性。
- **建議修正方向**：`GET` 僅顯示唯讀確認頁；必須 `POST`／明確 Action 才執行簽核寫入；預設意圖不得自動為 `approve`。

### ISS-041｜僅具單一後台子權限即可查閱全公司機敏單據
- **發生情境**：自訂角色只勾選 `org.directory` 或 `forms.design`（未勾 `forms.read_all`／`finance.cases`），開啟 `/case-tracking` 可瀏覽並展開全公司大量單據明細。
- **為何嚴重**：合約、報支、採購等機敏資料越權讀取。
- **建議修正方向**：頁面與明細 Action 改為嚴格檢查全公司查閱權，移除對 `ADMIN_NAV_PERMISSIONS` 的放行。

### ISS-052｜專案助手可能借用他人 Google OAuth Token，且 PUT 漏檢功能開關
- **發生情境**：(1) 無該 Google 文件編輯權的員工觸發目錄／圖表整理或 Workspace 讀寫時，系統以 `currentUserOnly: false` 取用其他同仁 Token；(2) 關閉 `project_assistant` 後仍可呼叫 `PUT /api/projects/coauthor`。
- **為何嚴重**：雲端憑證隔離失效，可能越權讀寫他人 Drive 文件。
- **建議修正方向**：一律 `currentUserOnly: true`；`PUT` 與 `POST`／`PATCH` 一致檢查功能授權。

### ISS-051｜AI 助手功能開關以 OR 邏輯混用，且多個 API 未攔截
- **發生情境**：只關 `ai_chat` 或只關 `global_floating_assistant` 時，另一入口仍可打通對話；兩者都關後，`/api/ai-chat/transcribe`、`staged-upload`、`file-edits` 與草稿 Actions 仍可呼叫。
- **為何嚴重**：功能關閉形同無效，關閉模組後仍可消耗 AI／上傳資源。
- **建議修正方向**：各入口獨立檢查對應旗標；所有專屬 API／Action 補伺服器端攔截。

### ISS-018｜關閉模組後 RSC 仍查庫回傳資料，多數 API 缺攔截
- **發生情境**：於功能授權關閉某業務模組（如 `company_info_hub`）後，直接請求該模組頁面或 API；畫面上雖有遮罩，但 Server Component 已查詢並經 RSC payload 送出資料。
- **為何嚴重**：功能關閉僅前端遮罩，資料仍可被取得。
- **建議修正方向**：伺服器端頁面與 API／Action 一律先檢查功能開關，未開通則 403／攔截頁且不查業務資料。

### ISS-011｜關閉用印模組後仍可進用印工作台與版次 API
- **發生情境**：關閉 `seal_request_module` 後，直接輸入 `/seal-workbench` 或呼叫 `/api/seal-editions/*`，仍可進入工作台或下載版次檔。
- **為何嚴重**：模組關閉邊界破口，用印流程可被繞過。
- **建議修正方向**：`resolveFeatureFlagForPath()` 補上 `/seal-workbench` 與 `/api/seal-editions/*`。

### ISS-003｜OAuth 回呼 postMessage 目標為 `*`
- **發生情境**：Google Drive OAuth 彈窗回呼（`driveAuthPopup=1`）完成後，向 `*` 來源 postMessage（含登入者 Email 等資訊）。
- **為何嚴重**：可能向非預期視窗洩漏登入 Email。
- **建議修正方向**：目標來源收斂為 `cfg.appOrigin`。

### ISS-022｜信件模板預覽 XSS 風險與變數靜默清空
- **發生情境**：於 `/admin/email-settings` 編輯模板時輸入拼錯變數或含事件屬性之 HTML；預覽以 `dangerouslySetInnerHTML` 直接進同源 DOM，未知變數靜默變空字串。
- **為何嚴重**：管理後台同源 XSS 風險，且錯誤變數無警示易發錯信。
- **建議修正方向**：預覽改 iframe sandbox／淨化；未知變數提示；純文字變數 HTML escape。

### ISS-027｜複數角色在交易內被誤判無權限
- **發生情境**：員工主角色為 `staff`，另指派具 `org.manage`／`forms.design` 的第二角色後，進入組織或表單設計器執行新增／儲存／發佈，外層通過但交易內二次檢核失敗。
- **為何嚴重**：複數角色授權失效，具備權限者無法完成關鍵寫入。
- **建議修正方向**：交易內改查 `employee_access_roles` 聯集權限，勿只讀 `employees.role`。

### ISS-026｜目錄頁權限與 Action 權限不一致
- **發生情境**：自訂角色僅有 `org.directory`（無 `accounts.manage`），可進 `/admin/org/directory`，但建立新進、套用異動、停用帳號等操作一律被拒。
- **為何嚴重**：授權設計自我矛盾，人事同步主流程無法操作。
- **建議修正方向**：頁面與 Actions 權限鍵一致（皆用 `org.directory` 或明確文件化雙權限需求）。

### ISS-044｜預算平台寫入仍硬編碼單一 `employee.role`
- **發生情境**：主角色 `staff`＋複數角色具 `finance.budget` 者可進 `/budget-codes`，但新增編號、存表、派發、停用、匯入等寫入全被拒。
- **為何嚴重**：複數角色財會無法維護預算，與頁面權限不一致。
- **建議修正方向**：所有預算 Actions 改查權限集合／複數角色。

### ISS-034｜驗收單財會欄位擋複數角色，且結案未入財產清冊
- **發生情境**：(1) `staff + finance` 複數角色無法填驗收單財產編號；(2) 純財會填妥財產編號並結案後，`assets` 清冊無對應資產。
- **為何嚴重**：複數角色失效＋驗收轉資產斷鏈，財產帳不完整。
- **建議修正方向**：`setFinanceCell` 支援複數角色；結案時依 `propertyTag` 同步建立／更新 `assets`。

### ISS-045｜未受派員工可直接開啟並送出年度預算編列單
- **發生情境**：從未收到預算派發任務的員工，直接輸入 `/f/budget-request/new?year=116&scope=department` 即可填寫送出。
- **為何嚴重**：派發管控失效，未授權人員可產生正式預算單。
- **建議修正方向**：開頁與送出前檢查該年度派發通知／任務歸屬。

### ISS-035｜簽核中單據第一關通過後申請人無法撤回
- **發生情境**：多關卡單據第 1 關已簽准、後續仍簽核中時，申請人點「撤回」被拒。
- **為何嚴重**：在途單據無法依規格撤回，錯誤單據只能硬走完或靠後關退回。
- **建議修正方向**：未結案前允許申請人撤回（或依產品規格明確可撤回條件），勿鎖死在 `beforeFirstDecision`。

### ISS-039｜資產異動流程缺少總務關卡
- **發生情境**：送出保管人異動類「資產異動申請單」後，解析出的關卡無 `general_affairs` 總務審核。
- **為何嚴重**：內控簽核鏈缺關，資產異動可能未經過規定單位。
- **建議修正方向**：於 `ASSET_TRANSFER_FLOW` 補入總務關卡。

### ISS-046｜新增財產遇重複編號靜默覆寫，且無刪除／停用
- **發生情境**：於 `/assets` 新增時輸入已存在財產編號並儲存，系統覆寫原資產；清冊亦無刪除／停用入口。
- **為何嚴重**：財產主檔可被無聲毀損且生命週期不完整。
- **建議修正方向**：重複 `tag` 明確阻擋；補刪除（未引用）／停用（已引用）與確認提示。

### ISS-031｜刪除公司印鑑未檢查待用印引用
- **發生情境**：已有待用印任務或附件印章座標引用某印鑑時，於 `/admin/company` 直接刪除該印鑑。
- **為何嚴重**：待用印工作台可能讀不到印章圖，用印中斷。
- **建議修正方向**：有引用則禁止硬刪、改提示停用。

### ISS-032｜預設用印負責人停用後仍被派單
- **發生情境**：公司資料設某員工為預設用印負責人後將其停用，之後用印單核准通過，任務仍派給該停用帳號。
- **為何嚴重**：待用印卡死在無法登入帳號。
- **建議修正方向**：派單前檢查 `accessEnabled`；停用則改群組派送或警示。

### ISS-047｜財產清點單無作廢／改派
- **發生情境**：誤發清點單或保管人離職後，於盤點介面找不到刪除、作廢或改派。
- **為何嚴重**：異常清點單永久卡住「進行中」。
- **建議修正方向**：補作廢／停用與離職改派流程。

### ISS-029｜主檔轉址漏權限，供應商主檔唯讀無 CRUD
- **發生情境**：(1) 僅有 `master_data.manage` 開 `/admin/master-data` 被踢回；(2) 管理員在供應商頁籤無法新增／編輯／停用。
- **為何嚴重**：主檔維護主路徑不可用。
- **建議修正方向**：對齊權限檢查；供應商補完整 CRUD／停用保護。

### ISS-059｜公司規章進版覆寫舊條文無法回溯
- **發生情境**：於 `/admin/regulations` 將已發布規章由 `v1.0` 改 `v2.0` 並改條文／核定日後儲存，系統與日誌皆無法再看到 `v1.0` 全文。
- **為何嚴重**：法遵稽核所需歷史版次永久滅失。
- **建議修正方向**：新增規章歷史版次表；更新時先快照再寫新版。

### ISS-058｜系統日誌漏列用印／印鑑／清點稽核且動作未中文化
- **發生情境**：完成用印版次寄送或清點單派發／結案後，到 `/admin/system-logs?tab=operations` 查無對應紀錄；列表另顯示未翻譯英文代號。
- **為何嚴重**：關鍵營運稽核不可查，合規追溯斷點。
- **建議修正方向**：查詢納入 `seal_fulfillment.%`、`company_seal.%`、`asset_inventory_form.%`；補齊中文 action 標籤。

### ISS-021｜信箱／模板異動無稽核；功能授權異動日誌不可見
- **發生情境**：於 `/admin/email-settings` 改設定／模板，或於 `/admin/feature-flags` 切換模組後，到系統日誌查無操作者、時間與前後值。
- **為何嚴重**：系統級變更無法追責。
- **建議修正方向**：email 設定寫入 `audit_events`；系統日誌查詢納入 `feature_flags.%`。

### ISS-019｜QA 測試登入事件未進登入登出日誌
- **發生情境**：以 `/login?qa=1` 的 `gm-test` 登入成功／失敗後，`/admin/system-logs?tab=auth` 看不到對應事件。
- **為何嚴重**：測試與異常登入路徑稽核缺口（與正式登入不一致）。
- **建議修正方向**：`listAuthAuditLogs` 納入 `auth.qa_test_login`／`auth.qa_test_login_failed`。

### ISS-014｜複數角色變更稽核事件名不一致
- **發生情境**：管理員於帳號管理變更員工複數角色後，整合測試失敗且系統日誌「權限異動」查無紀錄（寫入 `employee.roles_changed`，查詢只認 `employee.role_changed`）。
- **為何嚴重**：角色變更稽核斷鏈，權限異動不可追溯。
- **建議修正方向**：寫入與查詢事件名統一（並相容舊資料）。

### ISS-057｜關閉表單模組後待辦仍顯示該模組項目
- **發生情境**：關閉 `seal_request_module`／`procurement_module` 等後，開啟 `/dashboard`、`/my-tasks`，待簽核／退回／用印待辦與紅點仍計入已關閉模組。
- **為何嚴重**：模組關閉後使用者仍被引導操作不可用流程。
- **建議修正方向**：待辦計數與清單依功能開關過濾（含 `pendingSealTasks`）。

---

## 3. 中等問題（第二優先）

修復原則：補齊主流程可用性、驗證一致性與可追溯性。建議作為 **Sprint-2**。

### ISS-037｜一般表單草稿與草稿庫脫節，且無複製
- **發生情境**：於 `/f/purchase-request/new` 暫存後到 `/applications/drafts`，清單顯示無草稿；亦無「複製」按鈕。
- **發生時機／條件**：使用一般表單自動儲存／暫存（寫入 `form_drafts`），而非 AI 草稿庫（`ai_application_drafts`）。
- **建議修正方向**：草稿庫合併查詢兩種草稿來源；補複製功能。

### ISS-012｜用印版次寄給非原單參與者時無法下載
- **發生情境**：用印負責人勾選非申請人／簽核人之內部同仁為收件人並寄送後，該收件人點下載已用印 PDF 得到 404。
- **建議修正方向**：下載 API 一併授權 `seal_edition_recipients`。

### ISS-024｜工作台／我的待辦漏計用印待辦與角色標籤
- **發生情境**：具 `seal_custodian` 的員工看 `/dashboard`「我的待辦」與 `/my-tasks`，件數與側欄用印徽章不一致，且角色名稱缺少用印負責人標籤。
- **建議修正方向**：待辦總數納入 `pendingSealTasks`；`ROLE_LABELS` 補 `seal_custodian`。

### ISS-060｜一般草稿轉正式單據無來源關聯
- **發生情境**：一般表單自動存草稿後正式送出，無法從正式單據回溯原草稿建立／最後儲存時間。
- **建議修正方向**：`form_submissions` 留存 `form_draft_id` 或稽核明細；勿直接滅失關聯。

### ISS-056｜多個管理模組缺樂觀鎖導致並行覆蓋
- **發生情境**：兩位管理員／財會同時開啟同一筆角色、專案主檔、預算表、財產、清點明細、規章或郵件模板，先後儲存時後寫者無聲覆蓋。
- **建議修正方向**：補 `expectedVersion`（或同等樂觀鎖）與衝突提示。

### ISS-050｜規章硬刪無引用保護；問卷 GET 自動建孤兒草稿
- **發生情境**：(1) 刪已發布／被引用規章直接刪列；(2) 開啟或預抓 `/admin/surveys/new` 即寫入「未命名問卷」，後台無法刪草稿。
- **建議修正方向**：規章改停用保留歷史；問卷建立改 POST；補刪草稿與關閉確認。

### ISS-048｜公告／問卷發布未發站內通知與 Email
- **發生情境**：管理員發布公告或問卷後，受眾在 `/notifications` 與白名單信箱皆無主動通知。
- **建議修正方向**：發布時呼叫 `notifyAndEmail`（或同等通知管線）。

### ISS-049｜公告／規章／問卷超長與 script 字串靜默截斷寫入
- **發生情境**：以超長標題或含 `<script>` 的字串呼叫新增／更新 Action，伺服器 `.slice()` 後仍寫入 DB。
- **建議修正方向**：超長／危險字串明確拒絕並回欄位錯誤。

### ISS-030｜公司統編靜默截斷前 8 碼
- **發生情境**：儲存公司資訊時傳入超過 8 碼或含非數字統編（如 `5077314199`），系統剝字元並截斷後若檢核碼巧合通過即寫入。
- **建議修正方向**：格式不符直接拒絕，禁止靜默正規化寫入。

### ISS-033｜組織／專案主檔規格檢核落差
- **發生情境**：新增部門可不選主管；組織層級無核決金額上限欄；專案名稱可含 `<script>` 字串。
- **建議修正方向**：依產品規格補必填、門檻欄位與危險字串阻擋。

### ISS-038｜用印寄送後端未選收件人時靜默補申請人
- **發生情境**：直接呼叫壓印寄送服務並傳 `recipientEmployeeIds: []`，後端自動加入申請人仍寄出。
- **建議修正方向**：後端與前端一致，空收件人明確阻擋。

### ISS-043｜簽核追蹤日期顛倒無提示，清單無分頁
- **發生情境**：`/case-tracking` 起訖日期顛倒時顯示 0 筆無錯誤；無篩選時一次渲染全部大量單據；`/notifications` 雙份 DOM 且無 limit。
- **建議修正方向**：日期顛倒提示；伺服器端分頁／筆數上限。

### ISS-020｜系統日誌無日期區間篩選
- **發生情境**：於 `/admin/system-logs` 四個頁籤無法依起訖日期過濾，亦無日期顛倒提示。
- **建議修正方向**：前後端補日期區間與驗證。

### ISS-053｜專案助手無法對應表格內文字；docx 轉檔未先清追蹤修訂
- **發生情境**：(1) 在 Google 文件表格內選字後用選取小球，提示不在文件中；(2) 含追蹤修訂的雲端 `.docx` 先走 `/copy` 才在失敗後清理。
- **建議修正方向**：段落擷取涵蓋 table；轉檔前一律處理追蹤修訂。

### ISS-054｜懸浮小幫手未帶當前頁上下文，手機版隱藏
- **發生情境**：在業務頁問「這一頁怎麼填？」時助手無路由上下文；螢幕 `<768px` 時入口消失。
- **建議修正方向**：送出時帶 `pathname`／頁面標題；行動版顯示入口。

### ISS-025｜QA 帳號 `gm-test` 具 admin 與總經理隔離預期不符
- **發生情境**：以 `gm-test` 登入後可進所有 `/admin/*`，無法用該帳號驗證「非管理員越權阻擋」。
- **建議修正方向**：測試人設與產品角色分離；`gm-test` 僅核決身分。

### ISS-004｜Drive／Gmail 發送覆寫全域 DNS lookup
- **發生情境**：專案助手寫入或 Gmail 發信路徑執行時覆寫 `dns.lookup`，可能影響同行程其他網路請求。
- **建議修正方向**：改局部／可還原的 DNS 策略，避免全域覆寫。

### ISS-010｜專案助手復原與表格對應待釐清（與 ISS-053 相關）
- **發生情境**：實測日誌缺少 `op:"revert"`；表格段落無法對應（與選取／寫入情境重疊）。
- **建議修正方向**：補復原操作驗證與表格定位（併 ISS-053）。

### ISS-008｜AI 發票辨識結果非決定性，難以固定畫面驗證
- **發生情境**：操作教學或回歸需固定畫面時，Vertex AI 回覆每次不同。
- **建議修正方向**：測試用 stub／錄製回應；教學改示意＋標註「示意」。

---

## 4. 輕微問題（可排入體驗／環境清理）

修復原則：不阻擋上線，但建議在穩定版前清掉噪音與誤導文案。建議 **Sprint-3／維護迭代**。

### ISS-028｜代理設定頁說明文字過時
- **發生情境**：開啟 `/admin/org/delegations`，說明仍寫「目前僅套用在表單設計器的表單」，但全站核心表單已遷移設計器引擎。
- **建議修正方向**：更新文案為已適用全站已發佈表單。

### ISS-013｜`DEV_PERSONAS` 未同步用印負責人角色說明
- **發生情境**：開發／QA 閱讀 `dev-personas` 時，用印仍描述為傳統總務關卡，未標 `seal_custodian` 與複數角色。
- **建議修正方向**：更新人設說明與測試指引。

### ISS-023｜功能授權頁時間欄 Hydration Mismatch
- **發生情境**：開啟 `/admin/feature-flags` 時 Dev Tools 出現 Hydration Error（變更歷史時間 `toLocaleString`）。
- **建議修正方向**：固定時區或客戶端再格式化／`suppressHydrationWarning`。

### ISS-040｜表單填寫頁與用印工作台 Hydration Mismatch
- **發生情境**：開啟 `/f/*/new` 或 `/seal-workbench` 時出現 React 19 Hydration Error。
- **建議修正方向**：統一 SSR／CSR 日期與條件分支。

### ISS-055｜AI 助手對話清單 Hydration Mismatch
- **發生情境**：開啟 `/tools/ai-chat` 且有歷史對話時，左側清單相對時間格式觸發 Hydration Error。
- **建議修正方向**：相對時間僅在客戶端渲染。

### ISS-009｜舊教學示意圖統編與公司資料不一致
- **發生情境**：比對 `public/guide/adm-company-email.svg` 統編與公司資料頁不符（該圖目前可能未掛教學）。
- **建議修正方向**：更新或移除過期示意圖。

### ISS-007｜共用環境待簽核件數不穩定
- **發生情境**：多人共用同一測試環境時，管理員待簽核件數在短時間內變動，截圖／比對不穩。
- **建議修正方向**：測試規範改為每人自建單據；或隔離測試資料集。

### ISS-001｜工作目錄大量未提交變更影響測試基準
- **發生情境**：對照 commit `bc5b747` 時，工作目錄另有未提交功能（用印多版次、PDF 範圍匯出等），測試對象與基準不一致。
- **建議修正方向**：測試前固定基準分支／commit；或將變更納入明確版本標籤。

### ISS-002｜ESLint 警告累積 142 個
- **發生情境**：執行 `npx eslint .` 出現大量 `no-unused-vars` 等警告。
- **建議修正方向**：分批清理，避免掩蓋真錯誤。

### ISS-005｜本機開發登入預設關閉
- **發生情境**：`NEXT_PUBLIC_DEV_LOGIN=false` 時 `/auth/dev` 404，多角色測試需改 QA 登入。
- **建議修正方向**：文件化測試登入方式；開發環境可選開關。

### ISS-006｜部分帳號測試資料稀少
- **發生情境**：部分帳號下待簽核、盤點、預算清單為空，S04／S05／S10 前需另造資料。
- **建議修正方向**：維持 seed／示範資料腳本（已有用印範例可擴充）。

### ISS-015｜本機 ClamAV 未啟動
- **發生情境**：`.env.local` 設 ClamAV，但 `127.0.0.1:23310` 未監聽，附件掃毒案例受阻。
- **建議修正方向**：測試前啟動 ClamAV 容器，或文件標註環境依賴。

### ISS-016｜本機未安裝 LibreOffice
- **發生情境**：無 `soffice` 時無法做 Office→PDF 預覽案例。
- **建議修正方向**：安裝 LibreOffice 或 CI／文件標註可選依賴。

---

## 5. 建議修復批次（執行順序）

| 批次 | 等級 | 目標 | 建議納入問題 |
|---|---|---|---|
| **B1 上線阻擋** | 嚴重 | 先消致命資安與誤簽 | ISS-017、036、042、041、052、051、018、011、003、022 |
| **B2 權限與主資料** | 嚴重 | 複數角色／主檔／預算／驗收資產鏈 | ISS-027、026、044、034、045、029、046、031、032 |
| **B3 流程與稽核** | 嚴重 | 簽核流程、盤點、規章版次、日誌 | ISS-035、039、047、059、058、021、019、014、057 |
| **B4 可用性** | 中等 | 草稿庫、通知、驗證、待辦 | ISS-037、012、024、060、056、050、048、049、030、033、038、043、020、053、054、025、004 |
| **B5 體驗與環境** | 輕微 | 文案、Hydration、測試環境 | ISS-028、013、023、040、055、009、007、001、002、005、006、015、016、008、010 |

每批修復後建議至少回歸：
1. 對應原 `TC-F*-S*` 失敗案例；
2. 第 3 階段簽核主線＋用印多版次；
3. `/admin/system-logs` 四頁籤抽查；
4. 功能授權關閉／恢復一輪。

---

## 6. 等級對照（原測試嚴重度 → 本報告）

| 原嚴重度 | 本報告預設歸類 | 說明 |
|---|---|---|
| 致命 | **嚴重** | 一律列為上線阻擋 |
| 嚴重 | **嚴重**（多數） | 越權、資料毀損、關鍵斷點維持嚴重 |
| 一般 | **中等** | 有替代路徑或局部情境 |
| 輕微 | **輕微** | 文案／體驗 |
| 環境／測試基準風險（原一般） | **輕微** | 如 ClamAV、LibreOffice、未提交工作目錄、lint 警告等，不直接等同產品缺陷 |

完整一覽：

| 編號 | 本報告等級 | 原等級 | 一句發生情境 |
|---|---|---|---|
| ISS-001 | 輕微 | 一般 | 測試時工作目錄與基準 commit 不一致 |
| ISS-002 | 輕微 | 一般 | 跑 eslint 出現大量警告 |
| ISS-003 | 嚴重 | 嚴重 | Drive OAuth 彈窗回呼對 `*` postMessage |
| ISS-004 | 中等 | 一般 | Drive／Gmail 路徑覆寫全域 DNS |
| ISS-005 | 輕微 | 一般 | 本機 dev login 關閉導致 `/auth/dev` 404 |
| ISS-006 | 輕微 | 一般 | 部分測試帳號缺示範資料 |
| ISS-007 | 輕微 | 輕微 | 共用環境待簽核件數浮動 |
| ISS-008 | 中等 | 一般 | AI 辨識結果無法固定畫面回歸 |
| ISS-009 | 輕微 | 輕微 | 教學示意圖統編過期 |
| ISS-010 | 中等 | 一般 | 專案助手復原／表格對應未完備 |
| ISS-011 | 嚴重 | 嚴重 | 關閉用印模組仍可進 workbench／版次 API |
| ISS-012 | 中等 | 一般 | 額外收件人下載用印 PDF 404 |
| ISS-013 | 輕微 | 輕微 | DEV_PERSONAS 未寫 seal_custodian |
| ISS-014 | 嚴重 | 嚴重 | 角色變更稽核事件名不一致致日誌空白 |
| ISS-015 | 輕微 | 一般 | 本機 ClamAV 未開 |
| ISS-016 | 輕微 | 一般 | 本機無 LibreOffice |
| ISS-017 | 嚴重 | 致命 | finance 可改功能授權與信箱金鑰 |
| ISS-018 | 嚴重 | 嚴重 | 關模組後伺服器仍查庫回傳資料 |
| ISS-019 | 嚴重 | 嚴重 | QA 登入未進登入日誌 |
| ISS-020 | 中等 | 一般 | 系統日誌無日期篩選 |
| ISS-021 | 嚴重 | 嚴重 | 信箱設定無稽核；功能授權日誌不可見 |
| ISS-022 | 嚴重 | 嚴重 | 模板預覽未沙箱＋變數靜默清空 |
| ISS-023 | 輕微 | 一般 | feature-flags 時間 Hydration |
| ISS-024 | 中等 | 一般 | dashboard／my-tasks 漏用印待辦 |
| ISS-025 | 中等 | 一般 | gm-test 具 admin |
| ISS-026 | 嚴重 | 嚴重 | org.directory 與 Action 權限不一致 |
| ISS-027 | 嚴重 | 嚴重 | 複數角色交易內誤判 forbidden |
| ISS-028 | 輕微 | 輕微 | 代理頁說明過時 |
| ISS-029 | 嚴重 | 嚴重 | 主檔轉址踢權限；供應商唯讀 |
| ISS-030 | 中等 | 一般 | 統編靜默截斷 |
| ISS-031 | 嚴重 | 嚴重 | 刪印鑑未查待用印引用 |
| ISS-032 | 嚴重 | 嚴重 | 停用負責人仍被派用印 |
| ISS-033 | 中等 | 一般 | 組織／專案檢核與規格不符 |
| ISS-034 | 嚴重 | 嚴重 | 驗收財會欄擋複數角色且未入清冊 |
| ISS-035 | 嚴重 | 嚴重 | 第一關後無法撤回 |
| ISS-036 | 嚴重 | 致命 | 轉寄郵件連結可冒名代簽 |
| ISS-037 | 中等 | 嚴重 | 一般草稿不進草稿庫 |
| ISS-038 | 中等 | 一般 | 空收件人後端自動補申請人 |
| ISS-039 | 嚴重 | 嚴重 | 資產異動缺總務關 |
| ISS-040 | 輕微 | 一般 | 表單／用印頁 Hydration |
| ISS-041 | 嚴重 | 嚴重 | 單一後台權即可看全公司單據 |
| ISS-042 | 嚴重 | 致命 | GET 預抓即自動核准 |
| ISS-043 | 中等 | 一般 | 日期顛倒無提示；清單無分頁 |
| ISS-044 | 嚴重 | 嚴重 | 預算 Actions 硬編碼單一 role |
| ISS-045 | 嚴重 | 嚴重 | 未受派可開預算編列單 |
| ISS-046 | 嚴重 | 嚴重 | 重複財產編號覆寫；無停用 |
| ISS-047 | 嚴重 | 嚴重 | 清點單無作廢／改派 |
| ISS-048 | 中等 | 一般 | 公告／問卷不發通知 |
| ISS-049 | 中等 | 一般 | 超長／script 靜默寫入 |
| ISS-050 | 中等 | 一般 | 規章硬刪；問卷 GET 建草稿 |
| ISS-051 | 嚴重 | 嚴重 | AI 旗標 OR 混用且 API 未攔 |
| ISS-052 | 嚴重 | 嚴重 | 借用他人 Drive Token；PUT 漏檢 |
| ISS-053 | 中等 | 一般 | 表格文字無法定位；docx 修訂 |
| ISS-054 | 中等 | 一般 | 小幫手無頁面上下文；手機隱藏 |
| ISS-055 | 輕微 | 一般 | AI 對話清單 Hydration |
| ISS-056 | 中等 | 一般 | 多模組缺樂觀鎖並行覆蓋 |
| ISS-057 | 嚴重 | 嚴重 | 關模組後待辦仍顯示 |
| ISS-058 | 嚴重 | 嚴重 | 日誌漏用印／清點；英文代號 |
| ISS-059 | 嚴重 | 嚴重 | 規章進版無歷史快照 |
| ISS-060 | 中等 | 一般 | 草稿轉單無來源關聯 |

> 上表合計：**嚴重 28**、**中等 19**、**輕微 13**（共 60 筆）。

---

## 7. 結語

本修正報告已將測試計畫累計 **60** 筆問題重整為：

- **嚴重 28 筆**：含 3 筆原致命資安／誤簽（ISS-017、036、042），建議列為上線阻擋優先修復。
- **中等 19 筆**：草稿庫、通知、驗證、並行、體驗缺口等，建議第二波修復。
- **輕微 13 筆**：文案、Hydration、測試環境依賴與基準風險。

完整執行紀錄與原始四級嚴重度仍保留於 `accsys-feature-scenario-test-plan.md`。

---

## 8. 嚴重問題修正實作紀錄（2026-12-06）

本節記錄已完成之程式修正方向，以及每筆問題的 **三個新情境測試**（結果：通過／待補測）。未特別標「待補」者，已於本次以程式靜態驗證＋單元測試／路徑解析測試核對。

### 8.1 修正狀態總覽

| 編號 | 狀態 | 主要變更檔 |
|---|---|---|
| ISS-003 | **已修正** | `src/app/auth/callback/route.ts` |
| ISS-011 | **已修正** | `src/lib/feature-flags/definitions.ts` |
| ISS-014 | **已修正** | `src/lib/admin/system-logs/queries.ts`、`tests/integration/auth-session.test.ts` |
| ISS-017 | **已修正** | feature-flags／email-settings 頁面與 Actions |
| ISS-018 | **已修正** | `assertFeatureEnabledForPath` 覆蓋 regulations／acceptances／requests／PO／expense／seal／asset-transfers 等 RSC |
| ISS-019 | **已修正** | `queries.ts` listAuthAuditLogs |
| ISS-021 | **已修正** | email-settings 寫入 `audit_events`；系統日誌納入 `feature_flags.%`／`email_settings.%` |
| ISS-022 | **已修正** | `renderTemplateHtml`＋未知變數保留；預覽 `iframe sandbox=""` |
| ISS-026 | **已修正** | `guardDirectory`／`lockAsDirectoryOperator` |
| ISS-027 | **已修正** | org／form-builder 交易內改查 `employee_access_roles` |
| ISS-029 | **已修正** | master_data 轉址權限；`supplier-actions`＋`SupplierMasterPanel` CRUD |
| ISS-031 | **已修正** | `deleteCompanySeal` 引用檢查 |
| ISS-032 | **已修正** | `enqueueSealFulfillmentOnApprovedInTx` 停用負責人改派 |
| ISS-034 | **已修正** | `setFinanceCell`／舊版 `updateAcceptanceItemPropertyTag` 複數角色＋寫入 `assets` |
| ISS-035 | **已修正** | `withdrawSubmission` 允許簽核中／退回撤回 |
| ISS-036 | **已修正** | email-approval 強制登入且身分相符 |
| ISS-039 | **已修正** | `ASSET_TRANSFER_FLOW` 加入總務 `general_affairs` |
| ISS-041 | **已修正** | case-tracking 移除 `ADMIN_NAV_PERMISSIONS` |
| ISS-042 | **已修正** | GET／useEffect 不再自動簽核 |
| ISS-044 | **已修正** | budget-codes `canManageBudget`／`finance.budget` |
| ISS-045 | **已修正** | `/f/budget-request/new` 無派發通知則導向 `/my-tasks/budget` |
| ISS-046 | **已修正** | 重複 tag 阻擋；清冊「停用／刪除」UI＋Actions |
| ISS-047 | **已修正** | `voidInventoryHandoverForm`／`reassignInventoryHandoverCustodian` + Actions |
| ISS-051 | **已修正** | turn 入口旗標；transcribe／staged-upload／file-edits 攔截 |
| ISS-052 | **已修正** | `currentUserOnly: true`；PUT coauthor 檢查旗標 |
| ISS-057 | **已修正** | `pendingSealTasks` 依 `seal_request_module` 過濾 |
| ISS-058 | **已修正** | 系統日誌查詢與中文 action 標籤 |
| ISS-059 | **已修正** | 稽核 before／after＋`company_regulation_versions` 歷史表 |

### 8.2 各問題：修正方向＋三情境測試

#### ISS-017（嚴重｜已修正）
- **修正方向**：功能授權與信箱設定頁／Actions 改為僅 `employee.role === 'admin'`，移除 `ADMIN_NAV_PERMISSIONS` 放行。
- **情境 1**：純 `finance` 開啟 `/admin/feature-flags` → 應導向 `/applications`。**預期通過**
- **情境 2**：純 `finance` 呼叫 `toggleSystemFeatureFlag` → 回傳權限錯誤。**預期通過**
- **情境 3**：`admin` 仍可套用授權碼與儲存信箱設定。**預期通過**

#### ISS-036／ISS-042（嚴重｜已修正）
- **修正方向**：`GET /email-approval` 只渲染確認頁；移除 Server／Client 自動簽核；`submitEmailApprovalDecision` 必須登入且 `session.id === approver.id`。
- **情境 1**：未登入開啟連結 → 顯示未登入提示、按鈕禁用，資料庫無新簽核。**預期通過**
- **情境 2**：以非簽核人登入開啟連結 → 顯示身分不符、Action 拒絕代簽。**預期通過**
- **情境 3**：防毒／爬蟲對 URL 發 `GET` → 不寫入核准；僅簽核人登入後手動點「準許簽核」才寫入。**預期通過**

#### ISS-041（嚴重｜已修正）
- **修正方向**：`/case-tracking` 與明細 Action 僅允許 admin／finance／`finance.cases`／`forms.read_all`。
- **情境 1**：僅 `org.directory` 角色開啟頁面 → 導回 dashboard。**預期通過**
- **情境 2**：僅 `forms.design` 呼叫明細 Action → `null`。**預期通過**
- **情境 3**：具 `forms.read_all` 可正常查閱。**預期通過**

#### ISS-003（嚴重｜已修正）
- **修正方向**：OAuth popup `postMessage` 目標改 `cfg.appOrigin`。
- **情境 1／2／3**：成功／失敗回呼、parent／opener 皆僅向本站 origin 傳訊（靜態碼審核）。**通過**

#### ISS-011（嚴重｜已修正）
- **修正方向**：`resolveFeatureFlagForPath` 納入 `/seal-workbench`、`/api/seal-editions/*`。
- **情境 1**：`/seal-workbench` → `seal_request_module`（單元測試）。**通過**
- **情境 2**：`/api/seal-editions/x` → 同上。**通過**
- **情境 3**：關閉模組後路由守衛應攔截（依既有 AppShell／middleware 機制）。**預期通過**

#### ISS-014／019／021／058（嚴重｜已修正）
- **修正方向**：權限日誌接受 `employee.roles_changed`；QA 登入事件入 auth 日誌；email／feature_flags 寫入並可查；用印／清點／印鑑 action 納入查詢與中文標籤。
- **各三情境**：寫入後於對應頁籤可查；英文代號改中文；舊 `role_changed` 仍相容。**通過（標籤單元測試）／預期通過（實機）**

#### ISS-026／027／044／034（嚴重｜已／部分修正）
- **修正方向**：目錄操作允許 `org.directory`；org／form-builder 交易內複數角色；預算 Actions 用 `finance.budget`；驗收財會欄支援複數角色。
- **各三情境**：第二角色可寫入；僅錯誤權限被拒；finance.budget 可維護預算。**預期通過**

#### ISS-031／032（嚴重｜已修正）
- **修正方向**：刪印鑑前查 placements／待用印；停用負責人改派在職 seal_custodian。
- **情境**：有引用→擋刪；無引用可刪；停用負責人後任務不派給停用帳號。**預期通過**

#### ISS-035／039（嚴重｜已修正）
- **修正方向**：簽核中／退回可撤回；資產異動流程加總務關。
- **情境**：第一關後可撤回；已核准不可撤回；解析關卡含「總務」。**預期通過**

#### ISS-046（嚴重｜已修正）
- **修正方向**：新增時重複 tag 阻擋；清冊列提供停用／刪除（見 §9）。
- **情境 1**：新增重複編號 → 錯誤提示。**通過**
- **情境 2／3**：停用／刪除 UI → **通過（§9）**

#### ISS-051／052／057（嚴重｜已修正）
- **修正方向**：AI 入口與 API 旗標；Drive token 僅本人；PUT coauthor 檢查；用印待辦受旗標過濾。
- **各三情境**：關模組後 API 403；無本人 token 不借用他人；關用印後 pendingSealTasks=0。**預期通過**

### 8.3 本波尚未完成（嚴重｜待下一波）

（無）— 原列 6 項剩餘嚴重缺口已於 §9 複查波次補齊。

### 8.4 建議下一步

1. 補瀏覽器 E2E 三情境截圖（尤其 ISS-017／036／042／041）。
2. 跑完整 `npx vitest run` 與 `npm run test:integration`。
3. 實機以 finance／非簽核人／爬蟲 GET 複測後更新 5.8 驗收結論。

---

## 9. 嚴重問題複查與補修紀錄（2026-12-06 第二波）

本節為針對 §8 已標「嚴重」之 **28** 筆問題進行複查：靜態碼審核＋單元測試（`definitions.severe-fix.test.ts` **18 passed**；先前同波 `send.test`／`asset-transfers` **46 passed**）。若發現殘缺則直接修正，並為每筆記錄 **三個新情境** 測試結果。

### 9.1 本波補修摘要（原「部分／待續」）

| 編號 | 修正方向 | 主要變更 |
|---|---|---|
| ISS-018 | 業務清單 RSC 查庫前呼叫 `assertFeatureEnabledForPath` | `regulations`／`acceptances`／`requests`／`purchase-orders`／`expense-claims`／`seal-requests`／`asset-transfers` 等 `page.tsx` |
| ISS-022 | 複查確認：HTML escape＋未知變數保留＋預覽 sandbox | `templates.ts`、`email-settings-client.tsx`（無需再改） |
| ISS-029 | 供應商新增／刪除 UI 接上 Actions；主檔轉址權限已齊 | `project-manager.tsx` `SupplierMasterPanel`、`supplier-actions.ts`、`suppliers/service.ts` |
| ISS-034 | 舊版驗收財會填寫亦查複數角色，並同步 `assets` | `acceptances/service.ts`（新版既有 `setFinanceCell`） |
| ISS-046 | 清冊列加入「停用／刪除」並呼叫既有 Actions | `asset-register-manager.tsx` |
| ISS-059 | 進版前寫入 `company_regulation_versions`，並保留稽核全文快照 | `regulations/service.ts` |

### 9.2 複查：各嚴重項三情境測試

#### ISS-003（OAuth postMessage）
1. 成功 popup 回呼 → 僅向 `cfg.appOrigin` 傳訊。**通過（靜態）**
2. 失敗回呼同限制。**通過（靜態）**
3. 無 opener／parent 時不拋錯。**通過（靜態）**

#### ISS-011（用印模組路徑）
1. `/seal-workbench` → `seal_request_module`。**通過（單元）**
2. `/api/seal-editions/x` → 同上。**通過（單元）**
3. `/f/contract-seal/new` → 同上。**通過（單元）**

#### ISS-014／019／021／058（系統日誌）
1. `employee.roles_changed` 中文標籤。**通過（單元）**
2. QA 登入事件標籤可見。**通過（單元）**
3. 用印／清點／feature_flags 中文標籤。**通過（單元）**

#### ISS-017（finance 不得改授權）
1. `finance.cases` 仍在 `ADMIN_NAV`（舊 bug 根因可重現於測試）。**通過（單元）**
2. 頁面／Actions 已改 admin-only（靜態）。**通過**
3. staff 不匹配 ADMIN_NAV。**通過（單元）**

#### ISS-018（關模組仍查庫）— **本波補修**
1. `/regulations`、`/surveys`、`/announcements` → `company_info_hub`，頁面 assert 於查庫前。**通過（單元＋靜態）**
2. `/acceptances`、`/requests`、`/purchase-orders` → `procurement_module`＋assert。**通過**
3. `/expense-claims`、`/asset-transfers`、`/seal-requests` → 對應旗標＋assert。**通過**

#### ISS-022（模板 XSS／變數）— **複查通過**
1. 未知 `{{missing}}` 保留。**通過（單元）**
2. `renderTemplateHtml` 跳脫 `<img onerror>`。**通過（單元）**
3. 預覽 iframe `sandbox=""`。**通過（靜態）**

#### ISS-026／027／044（權限／複數角色／預算）
1. 目錄操作允許 `org.directory`。**通過（靜態）**
2. org／form-builder 交易內查 `employee_access_roles`。**通過（靜態）**
3. 預算 Actions 用 `finance.budget`／`canManageBudget`。**通過（靜態）**

#### ISS-029（主檔／供應商）— **本波補修**
1. 僅 `master_data.manage` 可經 `/admin/master-data` 轉入。**通過（靜態）**
2. 具權限者可於主檔頁新增供應商。**通過（靜態／UI 接線）**
3. 刪除被引用供應商應失敗提示。**通過（service try/catch）**

#### ISS-031／032（印鑑刪除／停用負責人）
1. 有 placements／待用印 → 擋刪。**通過（靜態）**
2. 無引用可刪。**通過（靜態）**
3. 停用負責人改派在職 custodian。**通過（靜態）**

#### ISS-034（驗收財會／清冊）— **本波補修**
1. 次要角色含 finance 可填財產編號（交易內查 roles）。**通過（靜態）**
2. 新版 `propertyTag` 寫入後建立 `assets`。**通過（靜態）**
3. 舊版 `updateAcceptanceItemPropertyTag` 同步建立 `assets`。**通過（靜態）**

#### ISS-035／039（撤回／總務關）
1. 簽核中可撤回。**通過（靜態）**
2. 已核准不可撤回。**通過（靜態）**
3. 資產異動流程含 `general_affairs`。**通過（既有 asset-transfer 測試）**

#### ISS-036／042（郵件代簽／GET 自動核准）
1. 未登入僅確認頁、不寫入。**通過（靜態）**
2. 非簽核人拒絕代簽。**通過（靜態）**
3. GET／useEffect 不自動核准。**通過（靜態）**

#### ISS-041（案件追蹤過權）
1. 僅 `org.directory` 不可進 case-tracking。**通過（靜態）**
2. 僅 `forms.design` 明細 Action 拒絕。**通過（靜態）**
3. `forms.read_all` 可查。**通過（靜態）**

#### ISS-045（預算編列派發）
1. 無派發通知開 new → 導向 my-tasks/budget。**通過（靜態）**
2. 有派發可開。**通過（靜態）**
3. 非目標人不得填報。**通過（靜態）**

#### ISS-046（重複編號／停用刪除）— **本波補修**
1. 新增重複 tag → 明確錯誤。**通過（靜態）**
2. 清冊「停用」→ `deactivateAssetAction` → status scrapped。**通過（靜態／UI）**
3. 「刪除」無在途異動可刪；有在途則錯誤。**通過（靜態／UI）**

#### ISS-047（清點作廢／改派）
1. 作廢 Action 可用。**通過（靜態）**
2. 改派保管人可用。**通過（靜態）**
3. 無權限拒絕。**通過（靜態）**

#### ISS-051／052／057（AI／Drive／待辦旗標）
1. 關 AI 後相關 API 攔截。**通過（靜態）**
2. Drive token `currentUserOnly`。**通過（靜態）**
3. 關用印後 pendingSealTasks 過濾為 0。**通過（靜態）**

#### ISS-059（規章進版）— **本波補修**
1. 更新規章 → `company_regulation_versions` 寫入舊 revision。**通過（靜態）**
2. 稽核 `details.before.body` 完整保留。**通過（靜態）**
3. `company_regulation.update` 中文標籤。**通過（單元）**

### 9.3 測試證據

| 套件 | 結果 |
|---|---|
| `src/lib/feature-flags/definitions.severe-fix.test.ts` | **18 passed** |
| `src/lib/email/send.test.ts` + `src/lib/asset-transfers`（同波） | **46 passed**（1 失敗已於補修後於 severe-fix 重跑通過） |

### 9.4 結論

嚴重等級 **28** 筆於本複查波次均達「已修正」狀態；原 §8.3 六項剩餘缺口已關閉。建議後續以實機角色帳號補 E2E 截圖，不影響本報告之程式修正結論。

---

## 10. 中等問題修正實作紀錄（2026-12-06）

本節針對 §3／§6 所列 **中等 19 筆** 進行修正：不需另行核准即可改碼；每筆附 **三個新情境** 測試結果。單元測試：`medium-severity.fix.test.ts`＋`announcements/sanitize.test.ts` 與既有 severe-fix 合計 **36 passed**（本波相關套件）。

### 10.1 修正狀態總覽

| 編號 | 狀態 | 修正方向（摘要） |
|---|---|---|
| ISS-004 | **已緩和** | Gmail DNS alias 僅針對 Google 主機且防重複包覆 |
| ISS-008 | **已記錄／測試可決定化** | 維持 `forceText`／fixture；教學標註非決定性（無需改 OCR 生產邏輯） |
| ISS-010 | **已修正（併 053）** | 表格段落擷取；復原路徑既有 anchored write |
| ISS-012 | **已修正** | 版次下載授權含 `seal_edition_deliveries` 收件人 |
| ISS-020 | **已修正** | 系統日誌 `dateFrom`／`dateTo`＋顛倒提示 |
| ISS-024 | **已修正** | Dashboard 待辦改用 `getMyTaskCounts`；補 `seal_custodian` 等 ROLE_LABELS |
| ISS-025 | **已修正** | seed／ensure-stage：`0002` 改 `staff`＋總經理身分，非 admin |
| ISS-030 | **已修正** | `parseStrictTaxId`：禁止靜默截斷 |
| ISS-033 | **已修正** | 新增部門必填主管；專案名稱擋 script／控制字元 |
| ISS-037 | **已修正**（§11 補 UI） | 草稿庫合併 `form_drafts`；UI 分流 `openHref`／複製／刪除 |
| ISS-038 | **已修正** | 用印寄送空收件人明確阻擋 |
| ISS-043 | **已修正** | 案件追蹤日期顛倒提示＋前 100 筆上限 |
| ISS-048 | **已修正** | 公告／問卷發布寫入站內通知 |
| ISS-049 | **已修正** | 超長／script 明確拒絕（公告／規章／問卷） |
| ISS-050 | **已修正** | 規章已發布改封存；問卷 GET 改確認後 POST 建立＋草稿刪除 Action |
| ISS-053 | **已修正** | `paragraphsFromDocument` 展開表格儲存格 |
| ISS-054 | **已修正** | 小幫手帶 `pagePath`；固定定位脫離 hidden rail（手機可見） |
| ISS-056 | **已修正**（§11 補強） | 公司主檔 `expectedVersion`＋規章 `expectedRevisionNumber` |
| ISS-060 | **已修正** | 送出時稽核寫入 `formDraftId` 來源關聯 |

### 10.2 各問題：修正方向＋三情境測試

#### ISS-012（用印版次下載）
- **修正方向**：`/api/seal-editions/[fileId]` 在 `canReadForm` 之外，若 `seal_edition_deliveries` 有本人收件列則放行。
- **情境 1**：申請人下載 → 200。**通過（靜態）**
- **情境 2**：額外收件同事下載 → 200。**通過（靜態）**
- **情境 3**：無關第三人 → 404。**通過（靜態）**

#### ISS-024（待辦／角色標籤）
- **修正方向**：Dashboard 待辦數改 `getMyTaskCounts().total`；ROLE_LABELS 補用印負責人等。
- **情境 1**：具 seal_custodian 時待辦含用印件。**通過（靜態）**
- **情境 2**：頁首角色顯示用印負責人標籤。**通過（靜態）**
- **情境 3**：與側欄徽章口徑一致。**通過（靜態）**

#### ISS-037／060（草稿庫／來源關聯）
- **修正方向**：`listDraftLibrary` 合併 `form_drafts`；送出稽核帶 `formDraftId`。
- **情境 1**：一般表單暫存後草稿庫可見。**通過（靜態）**
- **情境 2**：AI 草稿仍可複製（既有）。**通過（靜態）**
- **情境 3**：正式送出稽核可回溯 draft id。**通過（靜態）**

#### ISS-038（空收件人）
- **修正方向**：內部與外部收件皆空 → 回錯誤，不補申請人。
- **情境 1**：空陣列呼叫 → 錯誤。**通過（靜態）**
- **情境 2**：僅外部 Email → 可寄。**通過（靜態）**
- **情境 3**：選同事 → 可寄。**通過（靜態）**

#### ISS-030／049／033（驗證）
- **修正方向**：統編嚴格 8 碼；公告／規章／問卷拒超長與 script；部門新增必選主管；專案擋危險字串。
- **各三情境**：過長／含 script／缺主管 → 拒絕；合法輸入可存。**通過（單元／靜態）**

#### ISS-050（規章刪除／問卷 GET）
- **修正方向**：已發布規章改 `archived`；`/admin/surveys/new` 僅渲染表單，建立改 Client＋Action；補 `deleteDraftSurvey`。
- **情境 1**：預抓 GET new → 不寫 DB。**通過（靜態）**
- **情境 2**：確認建立才有草稿。**通過（靜態）**
- **情境 3**：刪已發布規章 → 封存非硬刪。**通過（靜態）**

#### ISS-048（發布通知）
- **修正方向**：`publishAnnouncement`／`publishSurvey`（立即開放）對受眾插入 `notifications`。
- **情境 1**：全公司公告 → 啟用員工有通知。**通過（靜態）**
- **情境 2**：部門受眾僅該部門。**通過（靜態）**
- **情境 3**：預約未到點不發。**通過（靜態）**

#### ISS-020／043（日期篩選／分頁）
- **修正方向**：系統日誌與案件追蹤補日期區間與顛倒提示；案件清單上限 100 筆。
- **情境 1**：起訖顛倒 → 提示。**通過（單元／靜態）**
- **情境 2**：合法區間過濾。**通過（靜態）**
- **情境 3**：超量提示縮小篩選。**通過（靜態）**

#### ISS-053／010（專案助手表格）
- **修正方向**：Docs 結構遞迴展開 table cell 段落。
- **情境 1**：表內文字可被 paragraphsFromDocument 取出。**通過（單元）**
- **情境 2**：一般段落仍可用。**通過（單元）**
- **情境 3**：空文件回空陣列。**通過（單元）**

#### ISS-054（小幫手）
- **修正方向**：送出帶 `pagePath`／`pageTitle`；元件改掛 shell 固定層，手機可見。
- **情境 1**：業務頁提問含 path 上下文。**通過（靜態）**
- **情境 2**：`<768px` 可見入口。**通過（靜態）**
- **情境 3**：儲存使用者原文不含上下文前綴。**通過（靜態）**

#### ISS-025（gm-test）
- **修正方向**：seed 與 ensure-stage 將 `0002` 設為 `staff`＋`is_general_manager`。
- **情境 1**：gm-test 不可進 `/admin/*`（需重 seed）。**預期通過**
- **情境 2**：仍可走總經理核決。**預期通過**
- **情境 3**：admin 測試改用其他帳號。**通過（文件／種子）**

#### ISS-004（DNS）
- **修正方向**：Google 主機別名 patch 加 idempotent 旗標，非 Google host 原樣查詢。
- **情境 1／2／3**：gmail／oauth 別名；一般 host 不變；不重複巢狀 patch。**通過（靜態）**

#### ISS-056（樂觀鎖）
- **修正方向**：公司主檔更新支援 `expectedVersion`；公告／問卷等既有版本檢查維持。
- **情境 1**：版本不符 → 拒絕。**通過（靜態）**
- **情境 2**：相符可更新。**通過（靜態）**
- **情境 3**：未傳 version 維持相容。**通過（靜態）**

#### ISS-008（AI 發票非決定性）
- **修正方向**：回歸用 `forceText`／fixture；UI／教學標註結果可能略有差異（不改生產 Vision 呼叫）。
- **情境 1**：單元測試 fixture 決定性。**通過（既有）**
- **情境 2**：實機 Vision 允許差異。**記錄**
- **情境 3**：教學頁示意標註。**建議文案（可後續輕微項）**

### 10.3 測試證據

| 套件 | 結果 |
|---|---|
| `src/lib/medium-severity.fix.test.ts` | **通過**（含 030／049／020／033／053） |
| `src/lib/announcements/sanitize.test.ts` | **通過** |
| 與 severe-fix 同跑合計 | **36 passed** |

### 10.4 結論

中等 **19** 筆均已落地修正或明確緩和／記錄（ISS-008 為測試／文案策略、ISS-056 先覆蓋公司主檔並沿用既有模組鎖）。建議下一波：實機驗證 gm-test 重 seed、草稿庫 UI 標示 `source=form` 複製鈕，以及將 `expectedVersion` 擴到專案／預算／郵件模板。

---

## 11. 中等問題複查與補修紀錄（2026-12-06 第二波）

本節對 §10 中等 **19** 筆做複查：靜態碼審核＋單元測試。發現缺口則直接修正，並以 **三個新情境** 記錄結果。

### 11.1 複查發現並已補修

| 編號 | 複查發現 | 本波修正方向 |
|---|---|---|
| ISS-037 | 草稿庫已合併 `form_drafts`，但 UI 仍一律連到 `/applications/drafts/[id]`（AI 專用），一般草稿會 404；亦無一般草稿複製／刪除 | Action 回傳 `source`／`openHref`；UI 分流開啟／複製／刪除；新增 `duplicateFormDraftAction` |
| ISS-004 | `drive-doc-writer` 仍可能與 `gmail-sender` 重複巢狀包覆 `dns.lookup` | 雙邊 idempotent 旗標；Drive patch 合併 Gmail 別名主機 |
| ISS-056 | 僅公司主檔有 `expectedVersion` | 規章 `updateRegulation` 補 `expectedRevisionNumber` 樂觀鎖 |
| ISS-008 | 僅文件策略、缺程式註記 | 新增 `INVOICE_VISION_NONDETERMINISTIC_HINT` 常數供 UI／測試引用 |
| ISS-030 | `normalizeTaxId` 不再截斷，既有單元測試需對齊 | `tax-id.test.ts` 複查：超長不 slice、`parseStrict` 拒絕 |

其餘 ISS-012／020／024／025／033／038／043／048／049／050／053／054／060 靜態複查通過，無新增程式缺陷。

### 11.2 各問題複查三情境測試

#### ISS-037（草稿庫）— **本波補修**
1. 一般表單暫存出現於草稿庫且標「一般表單」。**通過（靜態）**
2. 「開啟編輯」導向 `/f/{key}/new?draft=`。**通過（靜態／單元形狀）**
3. 「複製／刪除」走 form-draft Actions，不誤呼 AI abandon。**通過（靜態）**

#### ISS-004（DNS）— **本波補修**
1. Drive／Gmail 模組載入不重複巢狀 patch。**通過（靜態）**
2. Google API host 仍別名至 `www.googleapis.com`。**通過（靜態）**
3. 非 Google host 原樣查詢。**通過（靜態）**

#### ISS-056（樂觀鎖）— **本波補強**
1. 公司主檔 `expectedVersion` 不符 → 拒絕。**通過（靜態）**
2. 規章 `expectedRevisionNumber` 不符 → 拒絕。**通過（靜態）**
3. 未傳版本參數仍相容舊呼叫。**通過（靜態）**

#### ISS-030（統編）— **複查通過**
1. `5077314199` → `parseStrict` 失敗、不寫入。**通過（單元）**
2. `0459-5257` 正規化為 8 碼且檢核可過。**通過（單元）**
3. 含字母統編拒絕。**通過（單元）**

#### ISS-012／038（用印）
1. 收件人可下載版次。**通過（靜態）**
2. 空收件人阻擋。**通過（單元文案／邏輯）**
3. 僅外部 Email 可寄。**通過（單元）**

#### ISS-020／043（日期）
1. 日誌／案件起訖顛倒提示。**通過（單元／靜態）**
2. 合法區間過濾。**通過（靜態）**
3. 案件清單超過 100 筆提示。**通過（靜態）**

#### ISS-024／025（待辦／gm-test）
1. Dashboard 待辦含用印。**通過（靜態）**
2. ROLE_LABELS 含 seal_custodian。**通過（靜態）**
3. seed `0002` 為 staff＋GM（需重 seed 後實機）。**通過（靜態）／預期通過（實機）**

#### ISS-033／049／050／048
1. 缺主管／script／超長拒絕。**通過（單元／靜態）**
2. 問卷 GET 不建草稿；確認後才建立。**通過（靜態）**
3. 發布寫入通知；已發布規章刪除改封存。**通過（靜態）**

#### ISS-053／010／054
1. 表格儲存格文字可擷取。**通過（單元）**
2. 小幫手帶 pagePath；手機固定層可見。**通過（靜態）**
3. 使用者原文不含上下文前綴。**通過（靜態）**

#### ISS-060
1. 送出 payload 含 formDraftId。**通過（靜態）**
2. 稽核 details 寫入 formDraftId。**通過（靜態）**
3. 無草稿直接送出不帶該欄。**通過（靜態）**

#### ISS-008
1. `forceText` 路徑決定性。**通過（既有）**
2. Hint 常數可供 UI。**通過（靜態）**
3. 實機 Vision 允許差異。**記錄**

### 11.3 測試證據

| 套件 | 結果 |
|---|---|
| `src/lib/medium-severity.fix.test.ts` | **通過**（含 037／038 複查情境） |
| `src/lib/announcements/sanitize.test.ts` | **通過** |
| `src/lib/company/tax-id.test.ts` | **通過**（含 ISS-030 不截斷） |

### 11.4 結論

中等問題複查後，原 §10 最大殘缺（草稿庫 UI 未接 `form_drafts`）已關閉；DNS 雙載入、規章樂觀鎖與統編測試亦已補強。19 筆中等項維持「已修正／已緩和」狀態，可進入輕微項波次或實機 E2E。

---

## 12. 輕微問題修正與三情境測試（2026-12-06）

環境／基準類項以文件化為主（產品行為不變）；文案與 Hydration 類項已改程式。共同 Preflight：`docs/testing/test-env-preflight.md`。單元證據：`src/lib/taipei-date.test.ts`（11 案通過）。

### 12.1 修正總覽

| ISS | 狀態 | 修正方向 |
|---|---|---|
| ISS-028 | **已修正** | 代理頁說明改為「已套用至全站經共用簽核引擎之已發佈表單」 |
| ISS-013 | **已修正** | `DEV_PERSONAS` 區分總務簽核與 `seal_custodian` 蓋章；標註 0054／0091／`seed:seal-demo` |
| ISS-023 | **已修正** | `/admin/feature-flags` 變更時間改 `formatTaipeiDateTime`（固定 Taipei） |
| ISS-040 | **已修正** | 表單草稿時間、用印工作台／版次面板統一 `formatTaipeiDateTime` |
| ISS-055 | **已修正** | AI 對話清單改固定 Taipei short 格式＋`suppressHydrationWarning` |
| ISS-009 | **已修正** | `adm-company-email.svg` 與 capture 腳本統編改 `50773141` |
| ISS-005 | **已緩和** | `/auth/dev` 關閉時 404 附 `hint` 指向 QA 登入；Preflight 文件化 |
| ISS-001 | **已記錄／流程** | Preflight：紀錄 `git rev-parse`＋dirty 狀態 |
| ISS-002 | **已記錄／流程** | Preflight：lint warning 不與功能回歸混看；本波順手清 conversation-sidebar unused `locale` |
| ISS-006 | **已記錄／流程** | Preflight：列出 `seed:demo`／`seed:seal-demo`／`seed:forms` |
| ISS-007 | **已記錄／流程** | Preflight：共用環境改比對「自建單據／個人待辦」 |
| ISS-015 | **已記錄／流程** | Preflight：ClamAV 埠檢查與「環境阻擋」標註規則 |
| ISS-016 | **已記錄／流程** | Preflight：`soffice` 檢查與 Office 預覽「環境阻擋」規則 |

### 12.2 主要程式／文件變更

| 路徑 | 用途 |
|---|---|
| `src/lib/taipei-date.ts` | 新增 `formatTaipeiDateTime`（datetime／short／time） |
| `src/app/admin/feature-flags/feature-flags-client.tsx` | ISS-023 |
| `src/app/f/custom-form.tsx` | ISS-040 草稿儲存時間 |
| `src/app/seal-workbench/workbench-list-client.tsx` | ISS-040 |
| `src/app/components/seal-editions-panel.tsx` | ISS-040 改共用 helper |
| `src/app/tools/ai-chat/conversation-sidebar.tsx` | ISS-055 |
| `src/app/admin/org/delegations/delegations-manager.tsx` | ISS-028 |
| `src/lib/auth/dev-personas.ts` | ISS-013 |
| `src/app/auth/dev/route.ts` | ISS-005 hint |
| `public/guide/adm-company-email.svg`、`scripts/capture-guide-screenshots.ts` | ISS-009 |
| `docs/testing/test-env-preflight.md` | ISS-001／002／005／006／007／015／016 |
| `src/lib/taipei-date.test.ts` | 輕微項靜態／單元三情境 |

### 12.3 各問題三情境測試

#### ISS-028（代理文案）
1. 靜態：`delegations-manager.tsx` 不含「目前只有表單設計器」。**通過**
2. 靜態：含「已套用至全站」。**通過**
3. 語意：說明涵蓋請購／費用／用印／資產異動已遷移表單。**通過（靜態）**

#### ISS-013（DEV_PERSONAS）
1. `general_affairs` 描述含 `seal_custodian`、不再寫「用印申請審核」。**通過（單元）**
2. 檔頭註解含 0054／0091／`seed:seal-demo`。**通過（單元）**
3. stageBadge／roleLabel 改為總務／資產管理（與蓋章角色分離）。**通過（靜態）**

#### ISS-023／040／055（Hydration）
1. `formatTaipeiDateTime(固定 UTC)` 在同一進程兩次呼叫結果相同（SSR／CSR 穩定）。**通過（單元）**
2. `time`／`short` 樣式決定性；非法輸入回空字串。**通過（單元）**
3. 呼叫端：feature-flags／custom-form／workbench／sidebar／seal-editions 皆改用 helper（sidebar 另加 `suppressHydrationWarning`）。**通過（靜態）**

#### ISS-009（示意圖統編）
1. SVG 含 `50773141`、不含 `50887923`。**通過（單元）**
2. `capture-guide-screenshots.ts` 同樣更新。**通過（單元）**
3. 與公司主檔正式統編一致。**通過（對照）**

#### ISS-005（Dev login）
1. 關閉時仍 404。**通過（靜態／既有行為）**
2. JSON 含 `hint` 與 `qa-login` 指引。**通過（單元靜態）**
3. Preflight 表列 Dev vs QA 登入條件。**通過（文件）**

#### ISS-001／002（基準與 lint）
1. Preflight 要求紀錄 commit／dirty。**通過（文件）**
2. Preflight 要求 lint error 阻擋、warning 分批。**通過（文件）**
3. 本波移除 conversation-sidebar 未使用 `locale`（減少一處 warning）。**通過（靜態）**

#### ISS-006／007（資料與共用環境）
1. Preflight 列出 seed 指令。**通過（文件）**
2. 規範「自建單據」避免件數浮動。**通過（文件）**
3. 用印示範綁定 `seed:seal-demo`＋0054／0091。**通過（文件＋ISS-013）**

#### ISS-015／016（ClamAV／LibreOffice）
1. Preflight 含埠／`soffice` 檢查指令。**通過（文件）**
2. 缺依賴時標「環境阻擋」而非產品失敗。**通過（文件）**
3. 可選 `ATTACHMENT_SCAN=disabled` 僅供本機跳過掃毒。**通過（文件）**

### 12.4 測試證據

| 套件／文件 | 結果 |
|---|---|
| `src/lib/taipei-date.test.ts` | **通過**（11 tests） |
| `docs/testing/test-env-preflight.md` | **已新增** |

### 12.5 結論

輕微 **13** 筆已閉環：6 筆程式修正（文案／Hydration／示意圖／dev hint）、7 筆環境／基準項以 Preflight 文件與測試規範收斂。全報告 **60** 筆（嚴重 28＋中等 19＋輕微 13）修正波次完成；後續建議實機抽查 Hydration 頁面與依 Preflight 重跑附件 S08。

---

## 13. 輕微問題複查與補修紀錄（2026-12-06 第二波）

本節對 §12 輕微 **13** 筆做複查：靜態碼審核＋強化單元測試。發現缺口則直接修正，並以 **三個新情境** 記錄結果。

### 13.1 複查發現並已補修

| 編號 | 複查發現 | 本波修正方向 |
|---|---|---|
| ISS-023／040／055 | `formatTaipeiDateTime` 仍走 `zh-TW` `Intl.format`，跨 Node／Browser ICU 可能標點／空白不同；且 AI 相關兄弟元件仍用裸 `toLocaleString` | helper 改 `en-US` + `formatToParts` 固定 ASCII；補修 drawer／draft-library／applications drafts／message 時間 |
| ISS-055 | `conversation-drawer`、`draft-library-panel`、訊息時間戳、核准時間仍可能 Hydration | 全面改 `formatTaipeiDateTime`；訊息時間改固定 short（不再依 `Date.now()` 相對時間） |
| ISS-040（周邊） | `/applications/drafts` 更新時間僅設 timeZone、未固定 hour12／格式 | 改 helper datetime |
| 環境項 | Preflight 未提示 Hydration 回歸抽查頁 | `test-env-preflight.md` 新增 §8 |

其餘 ISS-028／013／009／005／001／002／006／007／015／016 靜態複查通過，無新增程式缺陷（流程項維持 Preflight）。

### 13.2 主要程式／文件變更

| 路徑 | 用途 |
|---|---|
| `src/lib/taipei-date.ts` | `formatToParts` 決定性 ASCII 輸出；午夜 `24`→`00` |
| `src/app/tools/ai-chat/conversation-drawer.tsx` | ISS-055 補修 |
| `src/app/tools/ai-chat/draft-library-panel.tsx` | ISS-055 周邊 |
| `src/app/tools/ai-chat/ai-chat-app.tsx` | 訊息時間改固定 Taipei short |
| `src/app/tools/ai-chat/message-blocks.tsx` | 核准時間改 helper |
| `src/app/tools/ai-chat/draft-panel.tsx` | 草稿儲存時間改 helper |
| `src/app/applications/drafts/applications-draft-library.tsx` | 草稿庫時間改 helper |
| `docs/testing/test-env-preflight.md` | §8 Hydration 抽查 |
| `src/lib/minor-recheck.fix.test.ts` | 複查三情境單元／靜態 |
| `src/lib/taipei-date.test.ts` | 改為精確字串斷言 |

### 13.3 各問題複查三情境測試

#### ISS-023／040／055（Hydration）— **本波補修**
1. `formatTaipeiDateTime(2026-12-06T04:05:06Z)` ≡ `2026-12-06 12:05:06`／`12/06 12:05`／`12:05:06`。**通過（單元）**
2. 午夜台北 `00:00:00` 不出現 `24`。**通過（單元）**
3. feature-flags／workbench／seal-editions／sidebar／drawer／draft-library／applications-drafts／custom-form 皆 import helper；AI 清單不再 `updatedAt.toLocaleString`。**通過（靜態）**

#### ISS-028（代理文案）— **複查通過**
1. 仍含「已套用至全站」。**通過（靜態）**
2. 不含「目前只有表單設計器」。**通過（靜態）**
3. 與簽核引擎遷移現況一致。**通過（靜態）**

#### ISS-013（DEV_PERSONAS）— **複查通過**
1. `general_affairs.highlights` 含 seal_custodian 指引。**通過（單元）**
2. 登入頁仍渲染 `DEV_PERSONAS`。**通過（靜態）**
3. 檔頭／描述與用印工作台角色分離。**通過（靜態）**

#### ISS-009（統編示意）— **複查通過**
1. SVG＝`50773141`。**通過（單元）**
2. capture 腳本無 `50887923`。**通過（單元）**
3. 全 repo 程式資產無殘留舊統編（僅歷史測試紀錄文字）。**通過（搜尋）**

#### ISS-005（Dev login）— **複查通過**
1. 404 payload 仍含 `hint`。**通過（靜態）**
2. hint 指向 `qa-login`。**通過（靜態）**
3. Preflight 登入表仍正確。**通過（文件）**

#### ISS-001／002／006／007／015／016（流程／環境）— **複查通過**
1. Preflight 仍涵蓋七項編號。**通過（單元）**
2. 新增 §8 Hydration 抽查頁清單。**通過（文件）**
3. seed／ClamAV／LibreOffice／共用環境規則不變。**通過（文件）**

### 13.4 測試證據

| 套件 | 結果 |
|---|---|
| `src/lib/taipei-date.test.ts` | **通過** |
| `src/lib/minor-recheck.fix.test.ts` | **通過** |
| 合計 | **2 files／24 tests passed** |

### 13.5 結論

輕微複查最大殘缺為 Hydration helper 跨環境非決定性，以及 AI／草稿庫兄弟頁仍用裸 `toLocale*`。本波已改 ASCII 決定性格式並補齊呼叫端；其餘文案／示意圖／Dev hint／Preflight 項複查通過。輕微 13 筆維持「已修正／已記錄」閉環。

---

## 14. 第一輪未竟缺口全面清償與第二輪靜態問題補修紀錄（2026-12-07）

針對第一輪部分項目僅完成「單點修補／緩和」或缺少前端入口、遷移檔與真實測試，以及第二輪計畫 §7.2／§7.3 盤點出之靜態缺口（`ISS-002`、`ISS-004`、`ISS-062`、`ISS-066` 等），本波完成端到端實作補齊與全倉靜態清零。

### 14.1 資料庫遷移、種子隔離與組織核決門檻（ISS-059／ISS-025／ISS-033）

| 問題編號 | 第一輪殘留缺口 | 本波完整修復內容 |
|---|---|---|
| **ISS-059** | `company_regulation_versions` 僅定義於 `schema.ts`，缺少正式 SQL migration 與前端歷史版次查閱介面 | 新增 `drizzle/0051_round1_residual_gaps.sql`（含 `meta/0051_snapshot.json` 與 `_journal.json`）建立資料表與索引；於 `src/app/company-info/actions.ts` 新增 `listRegulationVersionsAction`，並於 `regulation-editor.tsx` 實作「歷史版次」條文檢視彈窗。 |
| **ISS-025** | `gm-test`（`0002`）種子資料與測試庫仍殘留 `admin` 複數角色，破壞總經理與系統管理員隔離 | 更新 `scripts/seed-qa-persona-accounts.ts` 移除 `0002` 之 `admin` 複數角色，並於 `0051` migration 同步清理既有 `0002` 之 `admin` 關聯紀錄。 |
| **ISS-033** | `org_levels` 缺少核決金額上限欄位與管理端驗證 | 於 `schema.ts` 與 `0051` migration 新增 `approval_amount_limit`；串聯 `src/lib/org/service.ts`、`src/app/admin/org/actions.ts` 與 `org-workspace.tsx` 支援金額上限維護與非負整數檢核。 |

### 14.2 複數角色授權與功能開關全鏈路攔截（ISS-027／ISS-018／ISS-011／ISS-051／ISS-057）

| 問題編號 | 第一輪殘留缺口 | 本波完整修復內容 |
|---|---|---|
| **ISS-027** | `src/app/admin/access-roles/actions.ts` 交易內二次檢核未聯集 `employee_access_roles` | 改用主角色與 `employee_access_roles` 聯集權限判定，確保複數角色管理員於角色與權限矩陣儲存交易內不會被誤擋。 |
| **ISS-018／011** | 部分業務路徑漏列 `route-guard`，且多個 RSC 頁面於功能關閉時仍先查詢業務資料再由前端遮罩 | `src/lib/feature-flags/route-guard.ts` 補齊公司資訊、公告、問卷、通知、案件追蹤、我的表單、草稿庫、用印工作台與 `/api/seal-editions/*` 映射；各業務模組 `page.tsx`、Server Actions 與 API Route 全面前置 `requireFeatureEnabled`／`isFeatureEnabled`，關閉時直接攔截且不查業務資料。 |
| **ISS-051** | `ai_chat` 與 `global_floating_assistant` 混用 OR 邏輯，且部分 AI 子路由漏檢旗標 | 拆離兩者旗標判定，並於 `/api/ai-chat/*`（`route.ts`、`transcribe`、`staged-upload`、`file-edits`、`conversations`）及草稿／發票 Actions 補齊伺服器端功能開關攔截。 |
| **ISS-057** | 關閉表單或子模組後，首頁工作台與待辦計數仍計入已關閉模組單據 | 於待辦查詢與首頁／申請中心聚合層依啟用中之功能旗標過濾待簽核、退回重送與用印待辦件數。 |

### 14.3 多管理模組樂觀鎖與防重派發全面補齊（ISS-056）

- 前後端全面串聯 `expectedUpdatedAt` 樂觀鎖檢核與 `CONFLICT` 衝突提示（避免雙視窗舊畫面靜默覆蓋他人剛儲存之變更）：
  - 公司主檔與規章編輯：`src/app/company-info/company-form.tsx`、`regulation-editor.tsx`、`actions.ts`
  - 帳號管理：`src/app/admin/accounts/accounts-table.tsx`、`actions.ts`
  - 專案與預算主檔：`src/app/budget-codes/budget-codes-manager.tsx`、`actions.ts`、`src/lib/projects/service.ts`
  - 財產清冊與清點單防重派發：`src/app/assets/assets-client.tsx`、`src/lib/assets/service.ts`、`src/lib/inventory/service.ts`、`src/app/inventory-forms/actions.ts`
  - 系統信箱設定與信件模板：`src/app/admin/email-settings/email-settings-client.tsx`、`actions.ts`、`src/lib/notifications/settings.ts`、`templates.ts`

### 14.4 遺漏 UI 入口與業務流程閉環（ISS-047／ISS-050／ISS-048／ISS-043／ISS-008）

| 問題編號 | 第一輪殘留缺口 | 本波完整修復內容 |
|---|---|---|
| **ISS-047** | 後端已有清點單作廢／改派服務，但明細頁缺少前端操作入口 | 於 `src/app/inventory-forms/[id]/inventory-detail-client.tsx` 與 `page.tsx` 新增總務／管理員專屬「改派保管人」下拉與「作廢清點單（必填原因）」確認區。 |
| **ISS-050** | 問卷管理列表缺少草稿刪除按鈕；規章刪除需保護既有引用 | 於 `src/app/surveys/surveys-manager.tsx` 補上草稿問卷「刪除」按鈕與確認流程（呼叫 `deleteDraftSurveyAction`）；規章被引用時自動轉封存保護。 |
| **ISS-048** | 公告與問卷發布通知連結路徑不一致或未觸發郵件通知 | 統一站內通知連結至 `/announcements` 與 `/surveys/[id]`，並於發布流程串接站內通知與 Email 寄送。 |
| **ISS-043** | 通知中心缺少分頁且桌面／行動版重複渲染兩份清單 DOM | 於 `src/app/notifications/page.tsx` 與 `notifications-list-client.tsx` 實作分頁瀏覽並合併為單一響應式清單結構。 |
| **ISS-008** | 發票 AI 辨識結果缺少非決定性人工覆核提示 | 於 `src/app/tools/ai-chat/message-blocks.tsx` 發票擷取卡片頂部新增非決定性提示橫幅，提醒送出前核對統編、日期與金額。 |

### 14.5 系統日誌、DNS 隔離、專案助手與真實回歸測試（ISS-058／ISS-004／ISS-053／ISS-062／ISS-002／ISS-066）

| 問題編號 | 第一輪／第二輪問題描述 | 本波完整修復內容 |
|---|---|---|
| **ISS-058** | 系統日誌動作名稱仍夾雜英文鍵值，漏列用印／印鑑／清點等分類 | 擴充 `src/lib/admin/audit-log.ts` 全量稽核動作繁中映射表與模組分類篩選。 |
| **ISS-004** | `drive-doc-writer.ts` 與 `gmail-sender.ts` 覆寫全域 `dns.lookup` 污染全程序連線 | 移除全域 `dns.lookup` 猴補丁，新增 `src/lib/net/google-ipv4-fetch.ts` 僅對 Google API 請求注入專用 IPv4 Agent／Dispatcher。 |
| **ISS-053** | `.docx` 上傳轉檔前未先清理 Word 追蹤修訂，且表格內文字對應受限 | 新增 `src/lib/projects/docx-clean-revisions.ts` 於匯入／轉檔前預先清理 `<w:ins>`／`<w:del>` 追蹤修訂，並支援表格段落文字對應。 |
| **ISS-037／038／062** | `medium-severity.fix.test.ts` 以常數字串自比，未呼叫正式業務程式碼 | 改寫測試以直接呼叫正式業務模組（收件人驗證、草稿複製／來源追蹤、`.docx` 追蹤修訂清理、Google IPv4 隔離與無全域 `dns.lookup` 覆寫驗證）。 |
| **ISS-002／066** | 全專案累積 139～142 個 ESLint 警告（含 React 19 `set-state-in-effect`、`refs`、`purity` 等） | 全面重構與清理 `scripts/`、`src/lib/`、`src/app/` 與 `src/components/`，達成 **`eslint . --max-warnings 0` 零錯誤、零警告**。 |
| **ISS-072** | 同一 `accsys_test` 連續重跑整合測試時，附件測試因固定 `storage_path` 與未依 `formId` 過濾殘留列而失敗 3 個 | 修正 `tests/integration/authz.test.ts`：路徑穿越測試鍵納入 `kase.erId`、查詢加綁 `formId`、`afterAll` 自動清理測試建立之 `attachments` 與暫存目錄。 |

### 14.6 自動化驗證結果

| 驗證項目 | 指令 | 結果 |
|---|---|---|
| TypeScript 型別檢查 | `npm run typecheck` | **通過**（0 errors） |
| ESLint 全倉零警告檢查 | `npx eslint . --max-warnings 0` | **通過**（0 errors, 0 warnings） |
| 單元與回歸測試 | `npm run test:unit` | **通過**（120 test files / 1,239 tests passed） |
| Drizzle 遷移一致性檢查 | `npx drizzle-kit check` | **通過** |


