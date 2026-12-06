# ACCSYS 測試環境 Preflight（輕微項 ISS-001／002／005／006／007／015／016）

測試前請依本清單對齊環境，避免把「環境／基準噪音」誤判為產品缺陷。

## 1. 基準版本（ISS-001）

```bash
git rev-parse --short HEAD
git status --short
```

- 在測試紀錄寫入 **commit short SHA**；若工作目錄 dirty，加註 `+dirty` 與主要未提交主題。
- 對照舊報告時，勿假設工作目錄等同某歷史 commit（例如 `bc5b747`）。

## 2. Lint 噪音（ISS-002）

```bash
npm run lint
```

- 以 **error** 為阻擋；warning（如 `no-unused-vars`）應分批清理，勿在同一 sprint 與功能回歸混看。
- 新變更檔案應零新增 warning。

## 3. 登入方式（ISS-005）

| 方式 | 條件 | 用途 |
|---|---|---|
| Dev personas `/auth/dev?as=…` | `next dev` + loopback + `NEXT_PUBLIC_DEV_LOGIN=true` | 快速切換 10 關卡人設 |
| QA 登入 | 登入頁 → POST `/auth/qa-login`（需啟用 QA 測試登入） | 正式多角色驗證 |

關閉 Dev login 時 `/auth/dev` 回 **404**，JSON 含 `hint` 指向 QA 登入。

## 4. 示範／種子資料（ISS-006／007）

```bash
npm run seed:demo          # 一般示範資料
npm run seed:seal-demo     # 用印工作台示範件（seal_custodian：0054／0091）
npm run seed:forms         # 範例表單
```

**共用環境規則（ISS-007）**

- 截圖／件數比對：每位測試者**自建單據**，勿依「全站待簽核總數」。
- 比對請用「自己申請號／自己待辦列表」或固定 fixture id。

## 5. ClamAV（ISS-015）

`.env.local` 若設 `ATTACHMENT_SCAN=clamav`：

```bash
# 例：確認埠
nc -z 127.0.0.1 23310 || echo 'ClamAV not listening'
```

- 未啟動時：EICAR／病毒隔離案例標為 **環境阻擋**，其餘上傳仍可測。
- 本機可暫改 `ATTACHMENT_SCAN=disabled` 跳過掃毒（勿用於正式環境）。

## 6. LibreOffice（ISS-016）

```bash
which soffice || ls /Applications/LibreOffice.app/Contents/MacOS/soffice
```

- 缺 `soffice` 時：Office→PDF 預覽檢查點標 **環境阻擋**；PDF／圖片附件仍可測。

## 7. 用印角色（配合 ISS-013）

- 簽核關卡 ≠ 蓋章執行。蓋章用 `seal_custodian`（示範：`0054` admin+seal、`0091` finance+seal）。
- 詳見 `src/lib/auth/dev-personas.ts` 註解與 `npm run seed:seal-demo`。

## 8. 日期顯示／Hydration（ISS-023／040／055）

- UI 時間請用 `formatTaipeiDateTime`（`src/lib/taipei-date.ts`），勿在 SSR 路徑直接 `toLocaleString('zh-TW')`。
- 回歸時可抽查：`/admin/feature-flags`、`/seal-workbench`、`/tools/ai-chat`、`/applications/drafts` 的 Next.js Dev Tools 是否仍有 Hydration Issue。
