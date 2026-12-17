---
name: ACCSYS
description: Electronic procurement, form, and approval console for Turing Drive
colors:
  td-mark: "#265BA5"
  td-mark-dark: "#1D4B8F"
  td-mark-bright: "#1964C8"
  td-blue: "#155EEF"
  td-blue-hover: "#0F4BC4"
  td-blue-active: "#0B3A9E"
  td-blue-dark: "#0F2544"
  td-blue-light: "#EFF6FF"
  td-apex: "#E8A838"
  td-apex-dark: "#C8871E"
  td-apex-light: "#FEF6E8"
  td-ink: "#1E293B"
  td-body: "#334155"
  td-muted: "#526075"
  td-faint: "#64748B"
  td-surface: "#F6F8FA"
  td-rail: "#F1F4F8"
  td-subtle: "#F8FAFC"
  td-container: "#FFFFFF"
  td-line: "#F1F5F9"
  td-border: "#E2E8F0"
  td-border-strong: "#CBD5E1"
  td-hover: "#94A3B8"
  status-pending: "#1558B0"
  status-approved: "#047857"
  status-returned: "#B45309"
  status-withdrawn: "#475569"
typography:
  page-title:
    fontFamily: "Inter Variable, Noto Sans TC, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.025em"
  section-heading:
    fontFamily: "Inter Variable, Noto Sans TC, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 700
    lineHeight: 1.5
  body:
    fontFamily: "Inter Variable, Noto Sans TC, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  caption:
    fontFamily: "Inter Variable, Noto Sans TC, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.4
  mono-case:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "-0.025em"
  document-serif:
    fontFamily: "Noto Serif TC, Times New Roman, PingFang TC, serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  badge: "4px"
  control: "6px"
  card: "8px"
  panel: "12px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "20px"
  xl: "28px"
components:
  button-primary:
    backgroundColor: "{colors.td-blue}"
    textColor: "{colors.td-container}"
    rounded: "{rounded.control}"
    padding: "6px 14px"
    height: "36px"
  button-primary-hover:
    backgroundColor: "{colors.td-blue-hover}"
  button-secondary:
    backgroundColor: "{colors.td-container}"
    textColor: "{colors.td-blue-dark}"
    rounded: "{rounded.control}"
    padding: "6px 14px"
    height: "36px"
  card:
    backgroundColor: "{colors.td-container}"
    textColor: "{colors.td-blue-dark}"
    rounded: "{rounded.card}"
    padding: "20px"
---

# Design System: ACCSYS

## Overview
**Creative North Star: "The Accountable Ledger"**

ACCSYS is an operational decision and accounting console where engineers, executives, and finance officers review procurement chains, budgets, and company seals on both phones and wide desktop monitors. Every screen prioritizes immediate legibility of who is asking, how much is requested, which budget covers it, and what decision is needed next.

Visual ornament, marketing hero banners, decorative glassmorphism, and sub-12px micro-text are rejected in favor of crisp hairline borders, tabular numerals, and high-contrast semantic tokens that remain legible outdoors on a phone and print cleanly onto a single A4 portrait sheet.

**Key Characteristics:**
- **Decision-First Hierarchy:** Document views lead with the requester, amount, budget source, and approval actions before secondary metadata.
- **High-Contrast Legibility:** All information-bearing secondary text uses `td-muted` (`#526075`, 6.08:1 on white) or `td-faint` (`#64748B`, 4.76:1 on white), meeting WCAG 2.2 AA across every form and table.
- **Tabular Financial Precision:** Case numbers, budget codes, quantities, and currency amounts use `tabular-nums` so columns align vertically.
- **Single-Page A4 Print Parity:** Every approval document compacts cleanly into an official 4-column A4 portrait record under `@media print`.

## Colors
A disciplined corporate navy, signal blue, and warm amber palette built on cool architectural slate neutrals.

### Primary
- **Turing Mark Blue (`td-mark`, `#265BA5`):** Reserved exclusively for the pinned Turing Drive corporate logotype (`BrandLogo` and `AccsysWordmark`).
- **Action Signal Blue (`td-blue`, `#155EEF`):** Primary interactive CTA, active navigation indicator, and focused control ring (5.18:1 contrast on white), paired with `td-blue-hover` (`#0F4BC4`) and `td-blue-active` (`#0B3A9E`).
- **Deep Ledger Navy (`td-blue-dark`, `#0F2544`):** Primary heading and body ink on light surfaces, and structural header fill where dark contrast is required.

### Secondary
- **Apex Amber (`td-apex`, `#E8A838`):** Notification count badges and highlighted secondary accents, always paired with `td-blue-dark` text for >5.0:1 contrast.

### Tertiary
- **Pending Blue (`status-pending`, `#1558B0` on `#EFF6FF`):** Active approval step and in-progress documents.
- **Approved Emerald (`status-approved`, `#047857` on `#ECFDF5`):** Completed approvals and verified checks.
- **Returned Amber (`status-returned`, `#B45309` on `#FFFBEB`):** Returned documents and warning notices.
- **Withdrawn Slate (`status-withdrawn`, `#475569` on `#F1F5F9`):** Withdrawn or archived records.

### Neutral
- **Canvas Surface (`td-surface`, `#F6F8FA`):** App background behind cards and tables.
- **Navigation Rail (`td-rail`, `#F1F4F8`):** Primary left navigation rail surface.
- **Subtle Fill (`td-subtle`, `#F8FAFC`):** Table headers, read-only fields, and secondary summary blocks.
- **Container White (`td-container`, `#FFFFFF`):** Primary card, table, and input surface.
- **Hairline Border (`td-border`, `#E2E8F0`) & Control Border (`td-border-strong`, `#CBD5E1`):** Structural card dividers and interactive input boundaries.
- **Muted Slate (`td-muted`, `#526075`) & Faint Slate (`td-faint`, `#64748B`):** Secondary labels, helper text, and input placeholders (all ≥4.5:1 AA contrast on white).

### Named Rules
**The Two-Blue Hierarchy Rule.** Keep `#265BA5` (`td-mark`) strictly on the brand wordmark and `#155EEF` (`td-blue`) on interactive controls so brand identity and clickable affordances never blur.
**The 4.5:1 Secondary Ink Rule.** Never use low-contrast grey (`#94A3B8` / `slate-400`) for subtotals, helper text, or placeholders on light surfaces; use `td-muted` (`#526075`) or `td-faint` (`#64748B`).

## Typography
**Display / Body Font:** `Inter Variable` and `Noto Sans TC` (`font-sans`, with `cv02`, `cv03`, `cv04`, `cv11` OpenType features enabled for clean disambiguated glyphs).
**Label-Mono Font:** `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` (`font-mono`) with `tabular-nums` for case numbers, budget codes, and currency figures.

### Hierarchy
- **Page Title (`1.25rem` / 20px, weight 600, line-height 1.4, tracking `-0.025em`):** Main view or document heading (`h1`).
- **Section Heading (`1rem` / 16px, weight 700, line-height 1.5):** Form section and panel headings (`h2`, `h3`).
- **Body (`0.875rem` / 14px on desktop, `1rem` / 16px floor on mobile inputs, weight 400–500, line-height 1.5):** Primary table cells, form controls, and document descriptions.
- **Caption & Badge (`0.75rem` / 12px `text-xs`, weight 500–600, line-height 1.4):** Minimum readable text size across all badges, table headers, and helper captions.

## Layout
- **Three-Column Desktop Shell:** `72px` primary icon rail (`td-rail`), collapsible `224px` (`w-56`) context navigation pane (`td-container`), and a fluid main viewport (`max-w-[1440px]` `.page-shell` or `max-w-4xl` `.page-shell-narrow`).
- **Mobile Viewport Priority:** Sticky `48px` top header with `44x44px` touch targets; single-row queue navigation bar on document pages; install banner suppressed on document detail views so the decision stays above the fold at `375px` width.

## Elevation & Depth
Tonal layering (`#F1F4F8` rail → `#F6F8FA` canvas → `#FFFFFF` card) carries the primary hierarchy, reinforced by crisp `1px` borders (`#E2E8F0`) and subtle structural shadows.

- **Card Shadow (`shadow-card`):** `0 1px 2px rgba(15, 37, 68, 0.04)` for resting cards and table wrappers.
- **Navigation Hairline (`shadow-nav`):** `0 1px 0 rgba(15, 37, 68, 0.07)` for sticky headers.
- **Drawer Elevation (`shadow-drawer`):** `-8px 0 28px rgba(15, 37, 68, 0.10)` for slide-over sheets and modals.

## Shapes
- **Status Badges (`4px` radius):** Architectural rectangular tags (`rounded`) with `1px` inset rings to distinguish status pills from clickable buttons.
- **Interactive Controls (`6px` radius):** Buttons, inputs, and selects (`rounded-md`) with `1px solid #CBD5E1` (`border-td-border-strong`) borders.
- **Cards & Tables (`8px` radius):** Primary content containers (`rounded-card`).

## Components
- **Buttons (`.btn`, `.btn-primary`, `.btn-secondary`, `.btn-accent`, `.btn-danger`):** Crisp `36px` minimum height (`min-h-9`), `6px` corner radius, `14px` semibold label, and `2px` `td-blue/35` `:focus-visible` ring.
- **Status Badges (`.badge-pending`, `.badge-approved`, `.badge-returned`, `.badge-withdrawn`):** `4px` radius, `12px` semibold tabular text, tinted background with `1px` inset border ring.
- **Form Controls (`inputCls`, `Field`, `Req`):** Stacked `14px` semibold label above control, programmatic `<Req />` (`*` with `.sr-only` `（必填）`), `aria-required`, `aria-invalid`, and `aria-describedby` linked to inline error messages.
- **Enterprise Data Tables (`.erp-table-wrap`, `.erp-table`):** Sticky `#F8FAFC` header (`12px` `td-muted`), `1px` `#F1F5F9` row dividers, right-aligned monospace numeric cells (`.num-cell`).

## Do's and Don'ts

### Do:
- **Do** use `text-td-muted` (`#526075`) or `text-td-faint` (`#64748B`) for all secondary text, zero-amount subtotals, and placeholders so contrast stays ≥4.5:1.
- **Do** enforce a `0.75rem` (`12px`, `text-xs`) minimum font size across all badges, metadata, and dense editors.
- **Do** pair every required field label with `<Req />` and every required input/select with `aria-required="true"`, `aria-invalid`, and `aria-describedby`.
- **Do** keep mobile icon buttons at `44x44px` (`h-11 w-11` or `min-h-11 min-w-11`) on coarse pointers and narrow viewports.
- **Do** preserve `opacity`, `color`, and `background-color` transitions under `@media (prefers-reduced-motion: reduce)` while calming spatial transforms.

### Don't:
- **Don't** use `text-slate-400` or `text-slate-300` for readable text on light backgrounds (2.56:1 fails WCAG AA).
- **Don't** use arbitrary sub-12px pixel font sizes (`text-[9px]`, `text-[10px]`, `text-[11px]`).
- **Don't** use one-sided accent borders (`border-left: 5px solid ...`) on rounded cards; use full borders, subtle background tints, or leading badges.
- **Don't** stack multiple navigation bars or install banners above the document summary on mobile approval pages.
