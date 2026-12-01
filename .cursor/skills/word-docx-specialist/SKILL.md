---
name: word-docx-specialist
description: Production Word (.docx) & Google Docs document engineering skill (adapted from anthropics/skills@docx + Google Docs live co-authoring best practices). Use whenever creating, editing, reorganizing, or formatting Word documents (.docx/.dotx) or Google Docs proposals, technical specifications, reports, TOCs (目錄/圖目錄/表目錄), figure/table captions, headings, and tables.
source: anthropics/skills@docx (https://github.com/anthropics/skills/blob/main/skills/docx/SKILL.md) + ACCSYS Google Docs CoAuthor
---

# Word (.docx) & Google Docs Specialist Skill

## 1. Systematic Heading Hierarchy & Pagination Control
- **Always use semantic heading styles** (`HEADING_1`, `HEADING_2`, `HEADING_3` / `HeadingLevel`) rather than ad-hoc bold normal text so Table of Contents (`目錄`) and navigation outlines stay synchronized.
  - Level 1 (`壹、` / `第一章` / `1.0`): `HEADING_1`, `16pt` bold, `spaceAbove: 14pt`, `spaceBelow: 6pt`, `indentFirstLine: 0pt`, `keepWithNext: true`.
  - Level 2 (`一、` / `1.1`): `HEADING_2`, `14pt` bold, `spaceAbove: 10pt`, `spaceBelow: 4pt`, `indentFirstLine: 0pt`, `keepWithNext: true`.
  - Level 3 (`(一)` / `1.1.1`): `HEADING_3`, `12.5pt` bold, `spaceAbove: 6pt`, `spaceBelow: 3pt`, `indentFirstLine: 0pt`, `keepWithNext: true`.
- **Prevent orphaned headings & split figure captions (`keepWithNext`)**:
  - Every heading (`HEADING_1`–`HEADING_3`) MUST set `keepWithNext: true` so a heading never sits alone at the bottom of a page.
  - Inline image paragraphs MUST set `keepWithNext: true` and `alignment: CENTER` so the image never detaches from its `圖 N：...` caption below it.

## 2. Native Clickable Table of Contents (`目 錄`, `圖目錄`, `表目錄`) via `google-docs-mcp`
- **NEVER hand-type plain-text TOCs**:
  - When asked to create, rebuild, or refresh a Word / Google Docs Table of Contents (`目錄` / `按了目錄會跳過去的目錄` / `圖目錄`), **NEVER** output manual TOC text lines via `write_word_section`. Always invoke `build_word_toc` (`docs_build_clickable_toc` in `google-docs-mcp`).
- **True Clickable Internal Jump Links (`link: { headingId }`) & Real Paragraph Indentation**:
  - First promote all body chapter/section/attachment headings to `HEADING_1`–`HEADING_3` (and figure captions `圖 N：…` to `HEADING_6`) and split any merged headings on a single line (e.g., `附件三 …附件四 …`).
  - Re-read Google Docs `paragraphStyle.headingId` (`h.xxxx`) and bind `updateTextStyle.textStyle.link = { headingId }` (`underline: false`) plus hierarchical `indentStart` (`0pt` / `18pt` / `36pt`, zero fake leading spaces) onto every single TOC & `圖目錄` entry so clicking any TOC item jumps straight to that chapter or figure.
- **Repairing `.docx` → Google Docs conversion artifacts**:
  - Microsoft Word `SEQ` caption fields and `TOC \c "圖"` fields often import into Google Docs with broken bookmarks (`找不到內容` / `Error! Bookmark not defined.` / page `0`) or vertical-tab/PUA control characters (`\u000b`, `\uFFFC`, `\uE000`–`\uF8FF`).
  - Always strip control characters before parsing headings or captions, never cross `sectionBreak` boundaries when replacing front-matter TOC blocks, and never write `tabStops` (read-only in Google Docs API) in `updateParagraphStyle.fields`.

## 3. Body Paragraphs, Indentation & Lists
- **Never use `\u000b` (soft line break) to fake paragraphs**: each logical paragraph or list item must be its own `Paragraph` element.
- **Chinese formal proposal indentation**:
  - Prose body paragraphs use `1.5` line spacing (`spaceAbove: 2pt`, `spaceBelow: 5pt`) and `2 em` (`24pt` at `12pt` font) first-line indentation (`indentFirstLine`), with `indentStart: 0pt`.
  - Numbered/bulleted list items (`1.`, `(1)`, `一、`, `•`), headings, TOC entries, figure/table captions, and source notes (`資料來源：`, `註：`) MUST set `indentFirstLine: 0pt`.
- **Google Docs REST API range safety**:
  - Never apply `updateTextStyle` across a range containing `pageBreak`, `sectionBreak`, `footnoteReference`, or `equation`; apply character styling strictly to `textRun` sub-ranges.
  - Never include `sectionBreak.startIndex - 1` inside `deleteContentRange`.

## 4. Tables & Visual Structure
- **Dual widths on `.docx` tables**: specify explicit DXA widths on both `columnWidths` and each cell (percentage widths break in Google Docs).
- **Clean shading**: use subtle header fills (`ShadingType.CLEAR`), never `SOLID` black shading, and never use single-cell tables as horizontal dividers.
- **Zero Markdown leakage**: never output raw Markdown syntax (`**bold**`, `###`, ```) inside Word/Google Docs content.
