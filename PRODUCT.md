# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Installable PWA. Phone and desktop matter equally: employees fill in forms, approvers sign off, and staff run asset inventory on both, so each flow must be complete on a phone and on a desktop browser.

## Users

Internal staff of 台灣智慧駕駛 (Turing Drive), all signed in with their company Google account. Access is decided by permission roles (`access_roles`), not fixed account types.

- **Employees (一般員工)**: fill in purchase, procurement, acceptance, expense, travel, seal and asset-change forms; track their own applications; confirm steps assigned to them.
- **Approvers (簽核人, from unit heads up to 總經理 and 董事長)**: approve or return items in 待簽核, often on a phone away from the desk, and need to understand a document quickly and decide.
- **Finance (財會)**: track every case company-wide, maintain budget codes and projects, maintain the asset register, and read sensitive fields.
- **System administrators (系統管理)**: bind accounts, assign permission roles, maintain the organisation and approval routing, publish forms in the form designer, and maintain master data.

## Product Purpose

ACCSYS is Turing Drive's electronic procurement, form and approval platform. It moves the company's purchasing, expense, seal and asset workflows into one auditable system.

Success, in priority order of the confirmed goals:

1. **Approval speed**: the time from submission to final approval shrinks, because approvers can read a document and decide quickly.
2. **Forms filled in right the first time**: budget code, amounts and attachments are correct at submission, so fewer documents are returned.
3. **Finance tracking and auditability**: finance can follow every case, budget and asset end to end, and every action leaves an auditable record.

## Positioning

It is built around Turing Drive's own organisation and approval rules. Approval routes are assembled from blocks (named person, department head, org level, job role, group, document party, conditional branches) and resolved into fixed steps at submission. Forms are versioned in an in-house designer, and multiple documents link into one case (案件) under a shared case number. An embedded Gemini assistant can fill in and change form fields by chat or by live voice.

## Operating Context

- Sign-in is Google Workspace OIDC. Approval notices go out by email, where approvers can sign off with an email-approval link, and by web push.
- Documents chain into a case: request, then purchase order, then acceptance, then payment. They are viewed together at `/cases/[案號]`.
- Finance imports and exports budget codes and the asset register as Excel. Asset inventory runs on phones, with a photo for each line.
- Attachments include PDFs and CAD/STEP files, previewed in the app. The seal workbench (用印工作台) stamps approved documents.
- Delegates (代理人) act within a date range and form scope.

## Capabilities and Constraints

- Stack in use: Next.js 16 App Router with Server Actions, React 19, TypeScript, Tailwind CSS 3, PostgreSQL with Drizzle. Deployed on-premises or on a GCP VM with Docker Compose.
- Authorisation is enforced on the server. The UI must never be the only gate, because hiding a button is not access control.
- Sensitive fields such as bank account numbers are masked for ordinary approvers.
- A form already submitted always follows the version it was submitted under. A paused form cannot be filled in, but existing documents still complete their approval.
- Interface language: Traditional Chinese.
- Terminology to keep straight:
  - 權限角色 (permission role) controls which menus and functions a user reaches.
  - 職務類別 (job role) only affects approval-step resolution and form scope.
  - 待簽核 = items awaiting my approval; 我的申請 = documents I submitted; 簽核追蹤 = finance's company-wide case tracking.

## Brand Commitments

- Keep the existing Turing Drive mark (`src/app/components/turing-drive-mark.png`) and the ACCSYS wordmark (`src/app/components/brand-logo.tsx`), which is colour-matched to the mark's blue `#265BA5` (`td-mark`). Neither may be altered.
- Keep the two-tier corporate blue hierarchy: `#265BA5` (`td-mark`) is reserved for the Turing Drive corporate logotype, while `#155EEF` (`td-blue`, 5.18:1 contrast on white) is the interactive UI action accent paired with `#0F2544` (`td-blue-dark`) for primary ink and `#E8A838` (`td-apex`) for warm amber highlights.

## Evidence on Hand

- Admin guide content and screenshots: `public/admin-guide`, `public/guide`, and the in-app `/admin/guide`.
- Demo seal images: `public/demo-seals`.
- There are no user testimonials, usage metrics or approval-time benchmarks on hand. Do not invent them.

## Product Principles

1. **Decide fast**: every approval surface puts what an approver needs to decide (requester, amount, budget source, attachments, history) first, and a decision can be made on a phone.
2. **Right the first time**: validate and guide at the point of entry instead of letting errors surface as returned documents.
3. **Every action is accountable**: state, history and responsibility are always visible and auditable. Nothing changes silently.
4. **Parity across devices**: no workflow is desktop-only or phone-only.
5. **The server decides access**: the UI reflects permissions but never stands in for them.
