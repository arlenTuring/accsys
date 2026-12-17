import type { ReactNode } from 'react';

export const inputCls =
  'block h-10 md:h-9 w-full max-w-full min-w-0 rounded-md border border-td-border-strong bg-white px-3 py-1.5 text-base md:text-sm text-td-blue-dark transition-colors placeholder:text-td-faint hover:border-td-hover focus:border-td-blue focus:bg-white focus:outline-none focus:ring-2 focus:ring-td-blue/20 disabled:cursor-not-allowed disabled:bg-td-subtle disabled:text-td-muted';
export const readOnlyCls =
  'block h-10 md:h-9 w-full max-w-full min-w-0 rounded-md border border-td-border bg-td-subtle px-3 py-1.5 text-base md:text-sm text-td-muted focus:outline-none';

export function Req() {
  // The star alone reads as "star" to screen readers; the hidden text makes required part of the field's name.
  return (
    <span className="ml-0.5 text-red-600">
      <span aria-hidden="true">*</span>
      <span className="sr-only">（必填）</span>
    </span>
  );
}

export function Info({ text }: { text: string }) {
  return (
    <button
      type="button"
      aria-label={text}
      className="group relative ml-1 inline-flex rounded align-middle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        className="h-3.5 w-3.5 cursor-help text-td-muted transition-colors group-hover:text-td-blue"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6.25" />
        <path strokeLinecap="round" d="M8 7.25v3.5M8 5.1h.01" />
      </svg>
      <span className="pointer-events-none absolute left-1/2 top-5 z-20 hidden w-60 -translate-x-1/2 rounded-md bg-td-blue-dark px-3 py-2 text-left text-xs font-normal leading-5 text-white shadow-lg group-hover:block group-focus-visible:block">
        {text}
      </span>
    </button>
  );
}

export function Field({
  label,
  required,
  hint,
  children,
}: {
  label: string;
  required?: boolean;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="px-4 py-3 sm:px-5 sm:py-3.5">
      <p className="text-sm font-semibold text-td-blue-dark">
        {label}
        {required && <Req />}
      </p>
      {hint && <p className="mt-0.5 text-xs text-td-muted">{hint}</p>}
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

/** One row of the form: clean solid hairline structure without perforated dashed lines. */
export function FieldRow({ cols, children }: { cols: 2 | 3; children: ReactNode }) {
  return (
    <div
      className={`grid divide-y divide-td-line border-t border-td-line md:divide-x md:divide-y-0 ${
        cols === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2'
      }`}
    >
      {children}
    </div>
  );
}
