'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n/context';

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

/**
 * Rendered on form detail pages.
 * Directly triggers `window.print()` on the current page.
 */
export function PrintButton({ label }: { label: string }) {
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

/**
 * Compact shortcut button for application rows and AI chat cards.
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
      className={
        size === 'xs'
          ? 'inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#CBD5E1] bg-white px-2 text-xs font-medium text-td-blue-dark transition hover:border-[#94A3B8] hover:bg-slate-50 disabled:cursor-wait disabled:opacity-50 print:hidden'
          : 'inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs font-medium text-td-blue-dark transition hover:border-[#94A3B8] hover:bg-slate-50 disabled:cursor-wait disabled:opacity-50 print:hidden'
      }
    >
      <PrinterSvg className="h-3.5 w-3.5 text-td-muted" />
      <span>{printing ? t.approvalsPage.printingShortcut : t.approvalsPage.printShortcut}</span>
    </button>
  );
}
