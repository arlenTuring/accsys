'use client';

import { useRef, useState } from 'react';
import type { QaTestPersonaPublic } from '@/lib/auth/qa-test-login';

type Props = {
  personas: QaTestPersonaPublic[];
  defaultOpen?: boolean;
  returnTo?: string;
};

export function QaTestLoginCard({ personas, defaultOpen = false, returnTo }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const [username, setUsername] = useState(personas[0]?.username ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  if (personas.length === 0) return null;

  const activePersona = personas.find(
    (p) =>
      p.username.toLowerCase() === username.trim().toLowerCase() ||
      p.employeeCode === username.trim(),
  );

  function selectPersona(persona: QaTestPersonaPublic) {
    setUsername(persona.username);
    requestAnimationFrame(() => {
      passwordInputRef.current?.focus();
    });
  }

  if (!open) {
    return (
      <div className="mt-3 w-full">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="btn-secondary flex w-full items-center justify-center gap-2 !min-h-10 text-sm"
        >
          <KeyOutlineIcon />
          <span>測試帳號登入（核決關卡簽核測試）</span>
        </button>
      </div>
    );
  }

  return (
    <section
      aria-label="簽核測試帳號登入"
      className="card mt-4 w-full space-y-3.5 border-td-border"
    >
      <div className="flex items-center justify-between gap-2 border-b border-td-line pb-2.5">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded bg-td-blue-light text-td-blue">
            <KeyOutlineIcon />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-td-blue-dark">簽核測試帳號登入</h2>
            <p className="text-xs text-td-muted">點選角色帶入帳號，輸入測試密碼即可進入簽核中心</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="btn-ghost !min-h-7 !px-2 !py-1 text-xs"
        >
          收合
        </button>
      </div>

      <div>
        <span className="section-title block pb-1.5">快速帶入核決角色</span>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {personas.map((persona) => {
            const isSelected = activePersona?.id === persona.id;
            return (
              <button
                key={persona.id}
                type="button"
                onClick={() => selectPersona(persona)}
                className={`rounded-md border p-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
                  isSelected
                    ? 'border-td-blue bg-td-blue-light/60 ring-1 ring-inset ring-td-blue/25'
                    : 'border-td-border bg-td-subtle hover:border-td-hover hover:bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-td-blue">{persona.stageLabel}</span>
                  <span className="font-mono text-xs text-td-muted">{persona.username}</span>
                </div>
                <div className="mt-0.5 text-xs font-semibold text-td-blue-dark">
                  {persona.title} · {persona.name}（{persona.employeeCode}）
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <form
        method="POST"
        action="/auth/qa-login"
        onSubmit={() => setSubmitting(true)}
        className="space-y-3"
      >
        {returnTo && <input type="hidden" name="returnTo" value={returnTo} />}

        <div>
          <label
            htmlFor="qa-login-username"
            className="block text-xs font-semibold text-td-blue-dark"
          >
            測試帳號
          </label>
          <input
            id="qa-login-username"
            name="username"
            type="text"
            required
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="例如 gm-test 或 chairman-test"
            className="mt-1 block w-full rounded-md border border-td-border-strong bg-white px-3 py-2 font-mono text-base text-td-blue-dark placeholder:font-sans placeholder:text-td-faint focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/25 md:text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="qa-login-password"
            className="block text-xs font-semibold text-td-blue-dark"
          >
            測試密碼
          </label>
          <div className="relative mt-1">
            <input
              ref={passwordInputRef}
              id="qa-login-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="請輸入測試密碼"
              className="block w-full rounded-md border border-td-border-strong bg-white py-2 pl-3 pr-14 font-mono text-base text-td-blue-dark placeholder:font-sans placeholder:text-td-faint focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/25 md:text-sm"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              className="absolute inset-y-1 right-1.5 rounded px-2 text-xs font-medium text-td-muted hover:bg-td-line hover:text-td-blue-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
            >
              {showPassword ? '隱藏' : '顯示'}
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting || !username.trim() || !password.trim()}
          className="btn-primary flex w-full items-center justify-center gap-2 !min-h-10 text-sm"
        >
          {submitting ? '登入驗證中…' : '登入進入簽核中心'}
        </button>
      </form>
    </section>
  );
}

function KeyOutlineIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="M10.7 12.3 21 2" />
      <path d="m18 5 3 3" />
      <path d="m15 8 2.5 2.5" />
    </svg>
  );
}
