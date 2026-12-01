---
name: excel-sheets-specialist
description: Production Excel (.xlsx) & Google Sheets modeling, formula engineering, and structured table skill (aligned with anthropics/skills@xlsx + Google Sheets MCP `sheetsmcp.googleapis.com/mcp/v1`). Use whenever creating, editing, appending, or calculating spreadsheets, budgets, schedules, or equipment BOMs in ACCSYS Project Co-Author.
---

# Excel (.xlsx) & Google Sheets Specialist Skill (MCP-Integrated)

## 1. Google Sheets MCP Tooling (`google-sheets-mcp`)
- Always operate on spreadsheets structurally through `write_excel_rows` (`sheets_write_rows` / `append_values` / `update_values` / `update_formulas` / `add_sheet` via `USER_ENTERED` mode), never by dumping Markdown tables into chat without updating the sheet.
- When adding summary rows or totals, prefer dynamic spreadsheet formulas (`=SUM(C2:C15)`, `=AVERAGE(...)`, `=IF(...)`) rather than hardcoded arithmetic results so recalculation stays live in Google Sheets & Excel.

## 2. Clean Tabular Schema & Data Hygiene
- **1st Row Header Discipline**: When creating a new worksheet (`mode: "add_sheet"`), define crisp, unambiguous column headers in `columns` (including units where applicable, e.g. `預算金額 (NTD)`、`工期 (天)`).
- **Atomic Cell Values**: Keep one semantic value per cell; do not stuff multi-paragraph prose or Markdown bullets (`**` / `- `) inside numeric or status cells.
- **Consistent Date & Currency Formatting**: Use ISO `YYYY-MM-DD` for dates and raw numeric strings (`150000` rather than `約十五萬`) in numeric columns so `SUM` / `SUBTOTAL` formulas evaluate cleanly without `#VALUE!`.
