export const thCls =
  'border-y border-r first:border-l border-td-border bg-td-subtle px-2.5 py-2 text-center text-xs font-semibold text-td-muted whitespace-nowrap';
export const tdCls =
  'border-b border-r first:border-l border-td-border px-2 py-1.5 align-middle text-sm text-td-blue-dark';
export const cellInputCls =
  'h-8 w-full min-w-0 rounded border border-td-border-strong bg-white px-2 py-1 text-sm text-td-blue-dark transition-colors placeholder:text-td-faint hover:border-td-hover focus:border-td-blue focus:bg-white focus:outline-none focus:ring-1 focus:ring-td-blue/25 disabled:cursor-not-allowed disabled:bg-td-subtle disabled:text-td-muted';

export function TrashButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={disabled ? '至少需保留一列' : '刪除此列'}
      className="rounded p-1.5 text-td-muted transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/30 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-td-muted"
    >
      <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden>
        <path
          fillRule="evenodd"
          d="M8.75 1A2.75 2.75 0 0 0 6 3.75v.443c-.795.077-1.584.176-2.365.298a.75.75 0 1 0 .23 1.482l.149-.022.841 10.518A2.75 2.75 0 0 0 7.596 19h4.807a2.75 2.75 0 0 0 2.742-2.53l.841-10.52.149.023a.75.75 0 0 0 .23-1.482A41.03 41.03 0 0 0 14 4.193V3.75A2.75 2.75 0 0 0 11.25 1h-2.5ZM10 4c.84 0 1.673.025 2.5.075V3.75c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.325C8.327 4.025 9.16 4 10 4ZM8.58 7.72a.75.75 0 0 0-1.5.06l.3 7.5a.75.75 0 1 0 1.5-.06l-.3-7.5Zm4.34.06a.75.75 0 1 0-1.5-.06l-.3 7.5a.75.75 0 1 0 1.5.06l.3-7.5Z"
          clipRule="evenodd"
        />
      </svg>
    </button>
  );
}

export function AddRowButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="mt-2.5 inline-flex h-8 items-center gap-1.5 rounded-md border border-dashed border-td-border-strong bg-white px-3 text-xs font-semibold text-td-blue transition-colors hover:border-td-blue hover:bg-td-blue-light/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/30 disabled:opacity-40"
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-3.5 w-3.5" aria-hidden>
        <path strokeLinecap="round" d="M8 3.25v9.5M3.25 8h9.5" />
      </svg>
      新增明細列
    </button>
  );
}
