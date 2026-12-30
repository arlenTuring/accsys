'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useTransition, type ReactNode } from 'react';

/** A GET filter form that applies itself: the list follows what is typed or picked, without a submit button. */
export function AutoFilterForm({ action, className, children }: { action: string; className?: string; children: ReactNode }) {
  const router = useRouter();
  const params = useSearchParams();
  const form = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pending, start] = useTransition();

  function apply(delay: number) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!form.current) return;
      const query = new URLSearchParams();
      for (const [name, value] of new FormData(form.current)) {
        if (typeof value === 'string' && value.trim()) query.set(name, value.trim());
      }
      start(() => router.replace(query.size ? `${action}?${query}` : action, { scroll: false }));
    }, delay);
  }
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  // 重設或上一頁會從外部改變網址，欄位要跟上；使用者正在輸入時不覆寫
  useEffect(() => {
    if (!form.current || form.current.contains(document.activeElement?.closest('input, select') ?? null)) return;
    for (const el of form.current.elements) {
      if ((el instanceof HTMLInputElement && el.type !== 'hidden') || el instanceof HTMLSelectElement) {
        if (el.name) el.value = params.get(el.name) ?? '';
      }
    }
  }, [params]);

  return (
    <form
      ref={form}
      method="get"
      action={action}
      className={className}
      aria-busy={pending}
      onSubmit={(e) => {
        e.preventDefault();
        apply(0);
      }}
      onInput={(e) => {
        // 注音、拼音組字中先不套用，選好字再套用
        if (!(e.nativeEvent as InputEvent).isComposing) apply(350);
      }}
      onCompositionEnd={() => apply(350)}
    >
      {children}
    </form>
  );
}
