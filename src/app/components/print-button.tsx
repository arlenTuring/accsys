'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useI18n } from '@/lib/i18n/context';
import type { FormType } from '@/lib/procurement/form-registry';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FormExportTarget = {
  formType: FormType;
  formId: string;
};

/**
 * Resolves any ACCSYS form detail route (e.g. `/f/business-trip/<uuid>`, `/travel-expenses/<uuid>`,
 * `/expense-claims/department/<uuid>`, `/seal-requests/contracts/<uuid>`) into `{ formType, formId }`.
 */
export function resolveFormExportTargetFromUrl(hrefOrPath: string | null | undefined): FormExportTarget | null {
  if (!hrefOrPath) return null;
  let pathname = hrefOrPath;
  try {
    if (hrefOrPath.startsWith('http://') || hrefOrPath.startsWith('https://')) {
      pathname = new URL(hrefOrPath).pathname;
    } else {
      pathname = hrefOrPath.split('?')[0]?.split('#')[0] ?? hrefOrPath;
    }
  } catch {
    return null;
  }

  const segs = pathname.split('/').filter(Boolean);
  if (segs.length === 2) {
    const [prefix, id] = segs;
    if (!id || !UUID_RE.test(id)) return null;
    switch (prefix) {
      case 'requests':
        return { formType: 'purchase_request', formId: id };
      case 'purchase-orders':
        return { formType: 'purchase_order', formId: id };
      case 'acceptances':
        return { formType: 'acceptance', formId: id };
      case 'expense-requests':
        return { formType: 'expense_request', formId: id };
      case 'travel-expenses':
        return { formType: 'travel_expense', formId: id };
      case 'asset-transfers':
        return { formType: 'asset_transfer', formId: id };
      default:
        return null;
    }
  }

  if (segs.length === 3) {
    const [p0, p1, id] = segs;
    if (!id || !UUID_RE.test(id)) return null;
    if (p0 === 'f' && p1) {
      return { formType: 'custom', formId: id };
    }
    if (p0 === 'expense-claims') {
      switch (p1) {
        case 'department':
          return { formType: 'department_expense', formId: id };
        case 'project':
          return { formType: 'project_expense', formId: id };
        case 'revenue':
          return { formType: 'revenue_expense', formId: id };
        case 'minor':
          return { formType: 'minor_expense', formId: id };
        default:
          return null;
      }
    }
    if (p0 === 'seal-requests') {
      switch (p1) {
        case 'contracts':
          return { formType: 'contract_seal_request', formId: id };
        case 'general':
          return { formType: 'general_seal_request', formId: id };
        case 'invoices':
          return { formType: 'invoice_seal_request', formId: id };
        default:
          return null;
      }
    }
  }

  return null;
}

export function buildFormPdfExportHref(target: FormExportTarget, download = false): string {
  const params = new URLSearchParams({
    formType: target.formType,
    formId: target.formId,
  });
  if (download) params.set('download', '1');
  return `/api/forms/export-pdf?${params.toString()}`;
}

/**
 * Directly prepares the full printable application document in the background
 * on the current page and invokes the OS native printer dialog (`window.print()`)
 * without navigating away or opening a new browser tab.
 */
export async function triggerPrintUrl(href: string, onDone?: () => void) {
  if (typeof window === 'undefined') return;

  const cleanup = () => {
    document.body.classList.remove('accsys-direct-printing');
    const existing = document.getElementById('accsys-direct-print-root');
    if (existing) existing.remove();
  };

  try {
    const res = await fetch(href, {
      credentials: 'same-origin',
      headers: { Accept: 'text/html' },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch printable document (${res.status})`);
    }
    const html = await res.text();
    const parser = new DOMParser();
    const parsedDoc = parser.parseFromString(html, 'text/html');
    const mainEl = parsedDoc.querySelector('main');
    if (!mainEl) {
      throw new Error('Printable main section not found');
    }

    mainEl
      .querySelectorAll(
        'nav, button, input, select, textarea, .print\\:hidden, [aria-label="簽核與單據追蹤導覽列"]'
      )
      .forEach((el) => el.remove());

    cleanup();

    const printRoot = document.createElement('div');
    printRoot.id = 'accsys-direct-print-root';
    printRoot.setAttribute('aria-hidden', 'true');
    printRoot.appendChild(document.importNode(mainEl, true));

    document.body.appendChild(printRoot);
    document.body.classList.add('accsys-direct-printing');

    let finished = false;
    const finishPrint = () => {
      if (finished) return;
      finished = true;
      window.removeEventListener('afterprint', finishPrint);
      cleanup();
      onDone?.();
    };

    window.addEventListener('afterprint', finishPrint, { once: true });

    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        try {
          window.print();
        } finally {
          window.setTimeout(finishPrint, 1000);
        }
      });
    });
  } catch {
    cleanup();
    onDone?.();
  }
}

function PrinterSvg({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M6 6.5V3.25h8V6.5M6 14H4.25A1.25 1.25 0 0 1 3 12.75v-4.5A1.75 1.75 0 0 1 4.75 6.5h10.5A1.75 1.75 0 0 1 17 8.25v4.5A1.25 1.25 0 0 1 15.75 14H14" />
      <rect x="6" y="11.5" width="8" height="5.25" rx="0.75" />
    </svg>
  );
}

function PdfDocSvg({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M5.5 2.75h6l3.75 3.75v10A1.25 1.25 0 0 1 14 17.75H5.5a1.25 1.25 0 0 1-1.25-1.25v-12.5A1.25 1.25 0 0 1 5.5 2.75Z" />
      <path d="M11.25 2.75v4h4M7.25 11.25h5.5M7.25 14h3.75" />
    </svg>
  );
}

function DownloadSvg({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M10 3.5v8.75m0 0-3.25-3.25M10 12.25 13.25 9M4.25 14.75v1a1 1 0 0 0 1 1h9.5a1 1 0 0 0 1-1v-1" />
    </svg>
  );
}

/**
 * Official A4 Print Masthead rendered strictly during `@media print`.
 */
export function PrintDocumentBanner({
  title,
  formNumber,
  caseNumber,
  statusLabel,
  statusBadgeClass,
}: {
  title: string;
  formNumber: string;
  caseNumber?: string | null;
  statusLabel: string;
  statusBadgeClass?: string;
}) {
  return (
    <header className="accsys-print-masthead hidden print:block">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold tracking-wide text-td-muted">
            TURING DRIVE · ACCSYS  ｜  企業電子表單簽核憑證
          </p>
          <h1 className="mt-0.5 text-lg font-bold tracking-tight text-td-blue-dark">
            {title}
          </h1>
        </div>
        <span className={statusBadgeClass ?? 'badge-withdrawn'}>{statusLabel}</span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-4 border-t border-td-border pt-1.5 text-xs text-td-muted">
        <div className="flex items-center gap-4">
          <span>
            正式單號：<strong className="mono-case text-td-blue-dark">{formNumber}</strong>
          </span>
          {caseNumber && caseNumber !== formNumber && (
            <span>
              案號：<strong className="mono-case text-td-blue-dark">{caseNumber}</strong>
            </span>
          )}
        </div>
        <span>A4 正式單據列印版</span>
      </div>
    </header>
  );
}

/**
 * Enterprise Export & Print Toolbar rendered on form detail pages.
 * Provides one-click official vector PDF preview, direct `.pdf` download, and native A4 paper print.
 */
export function PrintButton({
  label,
  formType,
  formId,
}: {
  label: string;
  formType?: FormType;
  formId?: string;
}) {
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('print') !== '1') return;

    params.delete('print');
    const cleanSearch = params.toString();
    const cleanUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', cleanUrl);

    const timer = window.setTimeout(() => {
      window.print();
    }, 250);
    return () => window.clearTimeout(timer);
  }, []);

  const resolved: FormExportTarget | null =
    formType && formId
      ? { formType, formId }
      : resolveFormExportTargetFromUrl(pathname);

  if (!resolved) {
    return (
      <button
        type="button"
        onClick={() => window.print()}
        className="btn-secondary inline-flex items-center gap-1.5 print:hidden"
      >
        <PrinterSvg className="h-4 w-4 text-td-muted" />
        <span>{label}</span>
      </button>
    );
  }

  const previewHref = buildFormPdfExportHref(resolved, false);
  const downloadHref = buildFormPdfExportHref(resolved, true);

  return (
    <div
      role="group"
      aria-label="單據輸出與列印工具列"
      className="inline-flex flex-wrap items-center overflow-hidden rounded-md border border-td-border-strong bg-white shadow-sm print:hidden"
    >
      <a
        href={previewHref}
        target="_blank"
        rel="noopener noreferrer"
        title="於新分頁開啟 A4 正式排版 PDF 憑證"
        className="inline-flex min-h-9 items-center gap-1.5 px-3 py-1.5 text-sm font-semibold text-td-blue-dark transition-colors hover:bg-td-blue-light/60 hover:text-td-blue focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-td-blue/35"
      >
        <PdfDocSvg className="h-4 w-4 text-td-blue" />
        <span>匯出 PDF</span>
      </a>
      <a
        href={downloadHref}
        title="直接下載正式排版 PDF 檔案"
        aria-label="下載正式 PDF 檔案"
        className="inline-flex min-h-9 items-center justify-center border-l border-td-border px-2.5 py-1.5 text-td-muted transition-colors hover:bg-td-subtle hover:text-td-blue focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-td-blue/35"
      >
        <DownloadSvg className="h-4 w-4" />
      </a>
      <button
        type="button"
        onClick={() => window.print()}
        title={label}
        className="inline-flex min-h-9 items-center gap-1.5 border-l border-td-border px-3 py-1.5 text-sm font-semibold text-td-blue-dark transition-colors hover:bg-td-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-td-blue/35"
      >
        <PrinterSvg className="h-4 w-4 text-td-muted" />
        <span>列印</span>
      </button>
    </div>
  );
}

/**
 * Compact shortcut button for application rows, approval drawers, and AI chat cards.
 * Automatically surfaces a quick `PDF` button alongside `列印` whenever `href` resolves to a form route.
 */
export function QuickPrintButton({
  href,
  size = 'sm',
}: {
  href: string;
  size?: 'xs' | 'sm';
}) {
  const { t } = useI18n();
  const [printing, setPrinting] = useState(false);
  const resolved = resolveFormExportTargetFromUrl(href);

  const heightCls = size === 'xs' ? 'h-7 text-xs' : 'h-8 text-xs';
  const padCls = size === 'xs' ? 'px-2' : 'px-2.5';

  if (!resolved) {
    return (
      <button
        type="button"
        disabled={printing}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (printing) return;
          setPrinting(true);
          void triggerPrintUrl(href, () => setPrinting(false));
        }}
        title="直接準備此單據完整內容並開啟印表機列印"
        className={`inline-flex ${heightCls} ${padCls} shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-td-border-strong bg-white font-medium text-td-blue-dark transition hover:border-td-hover hover:bg-td-subtle disabled:cursor-wait disabled:opacity-50 print:hidden`}
      >
        <PrinterSvg className="h-3.5 w-3.5 text-td-muted" />
        <span>{printing ? t.approvalsPage.printingShortcut : t.approvalsPage.printShortcut}</span>
      </button>
    );
  }

  const pdfHref = buildFormPdfExportHref(resolved, false);

  return (
    <span
      className={`inline-flex ${heightCls} shrink-0 items-stretch overflow-hidden rounded-md border border-td-border-strong bg-white print:hidden`}
      onClick={(e) => e.stopPropagation()}
    >
      <a
        href={pdfHref}
        target="_blank"
        rel="noopener noreferrer"
        title="開啟 A4 正式排版 PDF"
        className={`inline-flex items-center gap-1 whitespace-nowrap ${padCls} font-semibold text-td-blue-dark transition hover:bg-td-blue-light/60 hover:text-td-blue`}
      >
        <PdfDocSvg className="h-3.5 w-3.5 text-td-blue" />
        <span>PDF</span>
      </a>
      <button
        type="button"
        disabled={printing}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (printing) return;
          setPrinting(true);
          void triggerPrintUrl(href, () => setPrinting(false));
        }}
        title="直接準備此單據完整內容並開啟印表機列印"
        className={`inline-flex items-center gap-1 whitespace-nowrap border-l border-td-border ${padCls} font-medium text-td-blue-dark transition hover:bg-td-subtle disabled:cursor-wait disabled:opacity-50`}
      >
        <PrinterSvg className="h-3.5 w-3.5 text-td-muted" />
        <span>{printing ? t.approvalsPage.printingShortcut : t.approvalsPage.printShortcut}</span>
      </button>
    </span>
  );
}
