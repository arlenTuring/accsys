---
name: accsys-ui-design-system
description: ACCSYS 專案專屬企業級 UI 設計與元件開發規範（整合 Ant Design v6 B2B 中後台設計語言、Material Design 3 互動狀態與無障礙規範，並直接映射至 ACCSYS 的 Next.js 16 + React 19 + Tailwind CSS 3.4 設計系統）。凡在 ACCSYS 新增或修改頁面、ERP 表單、資料表格、簽核流程、對話框（Dialog/Drawer）、儀表板、PDF 工具或 AI 專案助手介面時，務必載入並遵循本技能。
source: Ant Design v6 (@ant-design/cli design.md) + Google Material Design 3 (m3.material.io / md3-docs-mcp) + ACCSYS Tailwind Design System
---

# ACCSYS Enterprise UI Design System Skill (Ant Design B2B × Material 3 × Tailwind)

本技能將 **Ant Design v6（企業級 B2B 高密度中後台規範）** 與 **Material Design 3（狀態層、動效階層、觸控／指標人體工學與 WCAG 2.2 AA 無障礙規範）** 適配整合至 **ACCSYS 現有技術棧（Next.js 16 App Router + React 19 + TypeScript + Tailwind CSS 3.4）**。

---

## 1. 技術棧邊界與套件守則（Architecture Guardrails）

1. **以現有 Tailwind 設計系統為唯一預設實作層**：
   - `ACCSYS` 預設使用原生語意化 HTML（`<dialog>`、`<select>` `base-select`、`<table>`、`<dl>`）搭配 `tailwind.config.ts` 與 `src/app/globals.css` 定義之語意類別（`.page-shell`、`.card`、`.btn-primary`、`.badge-*`）。
   - **禁止在未安裝套件前擅自寫入 `import { ... } from 'antd'` 或 `'@mui/material'`**。應透過 `antd` MCP 與 `md3-docs` MCP 查詢元件解剖結構（Anatomy）、密度尺寸、欄位對齊與互動行為，再轉譯為 React 19 + ACCSYS Tailwind 元件。
   - 若使用者明確要求於特定模組引入 `antd`、`@ant-design/x` 或 `@mui/material`，則同步搭配全域已安裝之 `ant-design`、`antd`、`material-ui-tailwind` 技能處理 Next.js App Router SSR 與 Tailwind `@layer` 優先權。

---

## 2. MCP 雙引擎分工查詢規範（When to Query Which MCP）

專案 `.cursor/mcp.json` 已掛載兩組與本專案適配之 MCP Server，請依場景主動呼叫：

### A. `antd` MCP（`@ant-design/cli mcp --lang zh`）— 用於企業 B2B 資訊架構與高密度元件
- **適用場景**：ERP 單據列表、多條件篩選列、簽核時間軸、主從明細表、側邊抽屜（Drawer）、統計指標卡、AI 對話協作區。
- **常用工具**：
  - `antd_design_md`：取得 Ant Design 企業級排版字階（`12 / 14 / 16 / 20 / 24 / 30px`）、間距節奏（`4 / 8 / 12 / 16 / 24px`）與「自然、確定性、意義感、生長性」設計原則。
  - `antd_info` / `antd_doc` / `antd_token`：查詢 `Table`、`Form`、`Descriptions`、`Steps`、`Modal`、`Drawer`、`Upload` 等 B2B 元件標準欄位結構與空間配置。

### B. `md3-docs` MCP（`md3-docs-mcp`）— 用於互動狀態層、無障礙對比、指標操作與響應式佈局
- **適用場景**：按鈕／卡片互動回饋、拖曳與畫布操作（如 PDF 編輯器手寫簽名／跨頁拖曳）、原生 `<dialog>` 視窗動效、行動／平板斷點與鍵盤無障礙導覽。
- **常用工具**：
  - `search_md3_docs` / `get_md3_context` / `read_md3_doc`：即時檢索 `m3.material.io` 官方 Foundations（Accessibility、Layout、Elevation、State layers）與 Components 互動規格。

---

## 3. 設計 Token 跨系統映射表（AntD × M3 → ACCSYS Tailwind）

開發時嚴禁硬編碼隨機色碼，必須映射至 `tailwind.config.ts` 與 `src/app/globals.css` 語意 Token：

| 語意角色（Role） | Ant Design v6 Token | Material Design 3 Role | ACCSYS Tailwind Class / CSS 變數 |
| :--- | :--- | :--- | :--- |
| **品牌主色／主要行動（Primary CTA）** | `colorPrimary` (`#1677FF`) | `primary` | `bg-td-blue` / `text-td-blue` (`#155EEF`, WCAG 5.18:1)，`.btn-primary`；淺底容器 `bg-td-blue-light` (`#EFF6FF`) |
| **深色標題／主要內文** | `colorText` (`#1F1F1F`) | `on-surface` | `text-td-blue-dark` (`#0F172A`) |
| **次要行動按鈕（Secondary）** | Default / Outlined Button | `outlined-button` | `.btn-secondary`（`border-[#CBD5E1] bg-white text-td-blue-dark hover:border-td-blue hover:text-td-blue`） |
| **低調工具按鈕（Ghost / Toolbar）** | Text Button | `text-button` | `.btn-ghost`（`text-td-muted hover:bg-[#F8FAFC] hover:text-td-blue-dark`） |
| **危險／刪除操作** | `colorError` (`#FF4D4F`) | `error` | `.btn-danger`（`bg-red-600 text-white hover:bg-red-700`） |
| **三層語意表面（Three-Layer Surface）** | `colorBgLayout` / `colorBgContainer` / `colorFillQuaternary` | `surface` / `surface-container-lowest` / `surface-container-low` | 頁面畫布 `bg-td-canvas` (`#F6F8FA`)；左軌 `bg-td-rail` (`#F1F4F8`)；內容容器 `.card`（`bg-white border-td-border rounded-card shadow-card`）；唯讀表頭／次要區塊 `bg-[#F8FAFC]` |
| **次要說明文字／輔助標籤** | `colorTextSecondary` | `on-surface-variant` | `text-td-muted` (`#526075`, WCAG > 5.9:1)、區塊小標 `.section-title` |
| **單據簽核狀態標籤（4px 矩形）** | `Tag` semantic colors (`4px` radius) | Status Assist Chips | `.badge-pending`（待簽核藍）、`.badge-approved`（已核准綠 `#047857`）、`.badge-returned`（退回修正琥珀 `#B45309`）、`.badge-withdrawn`（已撤回灰 `#475569`） |
| **企業向量圖示庫** | `@ant-design/icons` 1.5px stroke | Material Symbols Outlined / Filled | `src/app/components/ui-icons.tsx`（嚴禁於導覽、按鈕、標題、狀態標籤塞入原生 Emoji） |

---

## 4. ACCSYS 核心企業 UI 實作準則（Mandatory Patterns）

1. **B2B 表格與單據自然高度原則（Natural Layout Sizing）**：
   - 資料列數較少時，表格與卡片容器必須依實際內容自然收合（`h-auto`），**嚴禁為了填滿畫面而強行拉高空白列高或撐滿外框**。
   - 金額、工時、數量、百分比欄位一律靠右對齊並加上 `tabular-nums font-mono`；單號統一套用 `.mono-case`。
2. **漸進式揭露（Progressive Disclosure）**：
   - 次要編輯工具（例如 PDF 編輯器的「手寫塗鴉／文字方塊」或批次編輯動作）**僅在進入「編輯模式」的工具列內顯示**，未開啟編輯時保持頂部主導覽列精簡清晰。
   - 每區塊僅保留 **1 個最高權重主按鈕（`.btn-primary`）**，其餘動作降階為 `.btn-secondary` 或 `.btn-ghost`。
3. **Material 3 狀態層與可操作性（State Layers & Ergonomics）**：
   - 所有可互動元素必須具備明確 `hover`、`focus-visible:ring-2 focus-visible:ring-td-blue/40`、`disabled:opacity-50` 狀態。
   - 拖曳控制點（Drag Handle）與縮放控制點需提供明確游標（`cursor-grab` / `active:cursor-grabbing`）、單行不截斷標籤（`whitespace-nowrap`）與跨容器指標追蹤（Pointer Capture / Root Viewport 座標換算）。
   - 模態視窗優先採用原生 `<dialog>` 元件（已於 `globals.css` 內建 `overscroll-behavior: contain` 與深藍毛玻璃遮罩）。
4. **單頁 A4 直式列印相容性（Single-Page A4 Print Invariant）**：
   - 所有 ERP 單據、報支單、請假單與損益報表必須相容 `globals.css` 的 `@media print` 規範：表頭資訊優先採用 `dl.grid`（列印自動維持 4 欄並排），卡片維持 `.card`（`break-inside: avoid`），避免產生跨頁破碎列印。
5. **手機與行動端雙模設計規範（M3 Compact Window Class `< 768px`）**：
   - **桌機表格 × 手機卡片雙模切換**：超過 4 欄的高密度 `.erp-table` 一律搭配 `hidden md:block`，並在 `< md` 提供零水平捲動的手機版卡片清單（`md:hidden`），確保單號、狀態、金額、事由與單手簽核按鈕一屏呈現。
   - **側邊抽屜自動轉底部抽屜（Side-Sheet → M3 Modal Bottom Sheet）**：桌機右側抽屜在手機端自動轉為底部上滑面板（`max-h-[88dvh] rounded-t-2xl` 搭配頂部拖曳指示條與 `pb-[max(...,env(safe-area-inset-bottom))]` 安全邊距）。
   - **iOS 防自動放大與觸控目標**：表單輸入框與搜尋欄在手機端字級維持 `text-base md:text-sm`（`>= 16px`），防止 iOS Safari 點擊時強制放大畫面；主要觸控按鈕高度不低於 `36px–40px`，且不可將關鍵行動文字藏於純 `:hover` 內。
   - **動態視窗與單行橫滑頁籤**：全站外框統一使用 `h-dvh` 與 `viewportFit: 'cover'`，行動端僅保留頂部導覽列與漢堡抽屜選單（不放置底部切換頁籤列，避免與 LINE／瀏覽器底部工具列重疊）；多項目狀態 Tabs／分類篩選條在手機端採用 `flex-nowrap overflow-x-auto no-scrollbar` 單行橫滑，避免多行折行擠壓可視高度。

