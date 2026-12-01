---
name: ppt-slides-specialist
description: Production PowerPoint (.pptx) & Google Slides presentation design, authoring, and formatting skill (adapted from anthropics/skills@pptx + Google Slides live co-authoring best practices). Use whenever creating, editing, summarizing, restructuring, or styling slide decks, pitch decks, technical proposals, slide layouts, typography, or speaker notes.
source: anthropics/skills@pptx (https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md) + ACCSYS Google Slides CoAuthor
---

# Presentation (.pptx) & Google Slides Specialist Skill

## 1. Narrative Architecture & Slide Density (Pyramid Principle)
- **One core message per slide**: every slide title should state the takeaway or clear topic (**never end a slide title with a period `.` or `。`**).
- **Pyramid flow**: lead with the executive takeaway, preview key pillars, present evidence/data per pillar, and close with actionable next steps.
- **Anti-wall-of-text guardrail**:
  - Keep content slides to **3–5 concise bullet points** (each bullet ideally 12–28 Chinese characters or 8–18 English words).
  - Lead bullets with **inline key labels** (`核心效益：…`, `時程目標：…`, `量化指標：…`) rather than long narrative paragraphs.
  - Move spoken narrative scripts and detailed background explanations into **`speakerNotes` (講者備忘稿)** instead of crowding the slide canvas.

## 2. Typography, Hierarchy & Cross-Platform Safe Fonts
- **Strict size contrast**:
  - **Slide Title**: `36–44pt` bold
  - **Section / Card Header**: `20–24pt` bold
  - **Body / Bullet Text**: `14–18pt` (**never shrink body text below `14pt`**; if text overflows, tighten wording or split across two slides)
  - **Captions / Footnotes**: `10–12pt` (**never shrink below `10pt`**)
- **Safe fonts across PowerPoint, Google Slides & LibreOffice**:
  - Prefer `Noto Sans TC`, `Calibri`, `Arial`, `Cambria`, `Times New Roman`.
  - **Never default to `Aptos`** (missing metrics in cloud/headless renderers cause unpredictable text overflow).

## 3. Alignment, Bullets & Visual Polish (Avoid AI-Slop Anti-Patterns)
- **Alignment**: left-align body paragraphs and bullet lists; center ONLY cover/section-divider titles or big stat callouts (`60–72pt` numbers).
- **Clean native bullets**: never prepend literal `•`, `-`, or `*` characters inside `bullets[]` items when inserting into slide placeholders (prevents double bullets `• •`).
- **Visual consistency**:
  - Maintain consistent title position, font family, and size across all content slides.
  - Dominance over equality in color palettes (60–70% primary surface, 1–2 supporting tones, 1 high-contrast accent).
  - Never add decorative underline bars beneath titles or thin vertical edge stripes on every card; use clean whitespace, subtle card fills, or structured 2-column / stat-callout layouts.
  - Check for text overflow, box collisions, split numbers/units (`26` / `M`), and leftover template placeholders (`TODO`, `Lorem ipsum`, `XXX`) before finishing.
