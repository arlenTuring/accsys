'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

/**
 * Site-styled replacements for window.confirm / window.prompt. Call
 * confirmDialog / promptDialog from any client code; <DialogHost /> (root
 * layout) shows one dialog at a time, a newer one cancels the open one.
 */

export type DialogOptions = {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** danger: deleting, disabling or revoking (red button, Cancel focused). */
  tone?: 'primary' | 'danger';
};

export type PromptOptions = DialogOptions & {
  label: string;
  placeholder?: string;
  maxLength?: number;
  required?: boolean;
  defaultValue?: string;
};

type Request = { id: number; options: DialogOptions; prompt?: PromptOptions; resolve: (value: string | null) => void };

let current: Request | null = null;
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function open(options: DialogOptions, prompt?: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    current?.resolve(null);
    current = { id: nextId++, options, prompt, resolve };
    emit();
  });
}

function settle(value: string | null) {
  const r = current;
  current = null;
  emit();
  r?.resolve(value);
}

export function confirmDialog(options: DialogOptions): Promise<boolean> {
  return open(options).then((v) => v !== null);
}

/** The trimmed text, or null when cancelled. */
export function promptDialog(options: PromptOptions): Promise<string | null> {
  return open(options, options);
}

export function DialogHost() {
  const request = useSyncExternalStore(
    subscribe,
    () => current,
    () => null
  );
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (request && !el.open) el.showModal();
    if (!request && el.open) el.close();
  }, [request]);

  return (
    <dialog
      ref={ref}
      aria-labelledby="site-dialog-title"
      data-keep-selection=""
      onKeyDown={(e) => e.stopPropagation()}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-td-border bg-white p-0 text-td-blue-dark shadow-xl backdrop:bg-td-blue-dark/42 backdrop:backdrop-blur-[1.5px]"
      onCancel={(e) => {
        e.preventDefault();
        settle(null);
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) settle(null);
      }}
    >
      {request && <DialogBody key={request.id} request={request} />}
    </dialog>
  );
}

function DialogBody({ request }: { request: Request }) {
  const { options, prompt } = request;
  const danger = options.tone === 'danger';
  const [value, setValue] = useState(prompt?.defaultValue ?? '');
  const blocked = prompt?.required === true && value.trim() === '';

  return (
    <form
      className="overflow-hidden"
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked) settle(prompt ? value.trim() : '');
      }}
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <span
            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${
              danger
                ? 'bg-red-50 text-red-600 ring-1 ring-inset ring-red-200'
                : 'bg-td-blue-light text-td-blue ring-1 ring-inset ring-[#BFDBFE]'
            }`}
            aria-hidden="true"
          >
            {danger ? (
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.75} className="h-3.5 w-3.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 5.25v3.5M8 11.25h.01M2.6 13h10.8a1 1 0 0 0 .87-1.5L8.87 2.4a1 1 0 0 0-1.74 0L1.73 11.5A1 1 0 0 0 2.6 13Z" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.75} className="h-3.5 w-3.5">
                <circle cx="8" cy="8" r="6" />
                <path strokeLinecap="round" d="M8 7.2v3.6M8 5.1h.01" />
              </svg>
            )}
          </span>
          <h2 id="site-dialog-title" className="text-base font-semibold text-td-blue-dark">
            {options.title}
          </h2>
        </div>
        <button
          type="button"
          onClick={() => settle(null)}
          className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-td-blue-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/30"
          aria-label="關閉"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.75} className="h-4 w-4">
            <path strokeLinecap="round" d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <div className="space-y-3 px-5 py-4">
        {options.message && (
          <div className="whitespace-pre-line text-sm leading-6 text-td-muted">
            {options.message}
          </div>
        )}
        {prompt && (
          <label className="block pt-1">
            <span className="text-xs font-semibold text-td-blue-dark">{prompt.label}</span>
            <input
              className="mt-1.5 h-9 w-full rounded-md border border-[#CBD5E1] bg-white px-3 py-1.5 text-sm text-td-blue-dark focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/20"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={prompt.placeholder}
              maxLength={prompt.maxLength}
              autoFocus
            />
          </label>
        )}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-[#F8FAFC] px-5 py-3">
        <button
          type="button"
          className="btn-secondary !min-h-8 !px-3.5 !py-1.5 text-xs"
          onClick={() => settle(null)}
          autoFocus={danger && !prompt}
        >
          {options.cancelLabel ?? '取消'}
        </button>
        <button
          type="submit"
          className={`${danger ? 'btn-danger' : 'btn-primary'} !min-h-8 !px-3.5 !py-1.5 text-xs`}
          disabled={blocked}
          autoFocus={!danger && !prompt}
        >
          {options.confirmLabel ?? '確定'}
        </button>
      </div>
    </form>
  );
}
