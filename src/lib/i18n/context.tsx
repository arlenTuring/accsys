'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useTransition,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import {
  DEFAULT_LOCALE,
  getMessages,
  LOCALE_COOKIE_NAME,
  LOCALE_LABELS,
  normalizeLocale,
  SUPPORTED_LOCALES,
  translatePhrase,
  type Locale,
  type TranslationShape,
} from './messages';

type WindowWithAccsysLocale = Window & {
  __ACCSYS_LOCALE__?: Locale;
};

export function getClientActiveLocale(fallback: Locale = DEFAULT_LOCALE): Locale {
  if (typeof window === 'undefined') return fallback;
  const w = window as WindowWithAccsysLocale;
  if (w.__ACCSYS_LOCALE__ === 'zh-Hant' || w.__ACCSYS_LOCALE__ === 'en' || w.__ACCSYS_LOCALE__ === 'ja') {
    return w.__ACCSYS_LOCALE__;
  }
  const htmlLang = document?.documentElement?.lang;
  if (htmlLang === 'zh-Hant' || htmlLang === 'en' || htmlLang === 'ja') {
    return htmlLang;
  }
  try {
    const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE_NAME}=([^;]+)`));
    if (m?.[1]) return normalizeLocale(decodeURIComponent(m[1]));
  } catch {
    /* ignore */
  }
  return fallback;
}

type I18nContextValue = {
  locale: Locale;
  setLocale: (next: Locale) => void;
  isSwitching: boolean;
  t: TranslationShape;
  tr: (phrase: string | null | undefined) => string;
};

const I18nContext = createContext<I18nContextValue>({
  locale: DEFAULT_LOCALE,
  setLocale: () => {},
  isSwitching: false,
  t: getMessages(DEFAULT_LOCALE),
  tr: (p) => p ?? '',
});

export function I18nProvider({
  initialLocale = DEFAULT_LOCALE,
  children,
}: {
  initialLocale?: Locale;
  children: ReactNode;
}) {
  const router = useRouter();
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const [isSwitching, startTransition] = useTransition();

  useEffect(() => {
    try {
      (window as WindowWithAccsysLocale).__ACCSYS_LOCALE__ = locale;
      document.documentElement.lang = locale;
      document.cookie = `${LOCALE_COOKIE_NAME}=${encodeURIComponent(locale)}; path=/; max-age=31536000; SameSite=Lax`;
    } catch {
      /* ignore */
    }
  }, [locale]);

  const setLocale = useCallback(
    (next: Locale) => {
      if (next === locale) return;
      setLocaleState(next);
      try {
        (window as WindowWithAccsysLocale).__ACCSYS_LOCALE__ = next;
        document.cookie = `${LOCALE_COOKIE_NAME}=${encodeURIComponent(next)}; path=/; max-age=31536000; SameSite=Lax`;
        document.documentElement.lang = next;
      } catch {
        /* ignore */
      }
      startTransition(() => {
        router.refresh();
      });
    },
    [locale, router]
  );

  const t = getMessages(locale);
  const tr = useCallback((phrase: string | null | undefined) => translatePhrase(phrase, locale), [locale]);

  return (
    <I18nContext.Provider value={{ locale, setLocale, isSwitching, t, tr }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

/**
 * Compact language switcher pill (繁體中文 / English / 日本語)
 */
export function LanguageSwitcher({ variant = 'row' }: { variant?: 'row' | 'rail' }) {
  const { locale, setLocale } = useI18n();

  if (variant === 'rail') {
    const nextOrder: Record<Locale, Locale> = {
      'zh-Hant': 'en',
      en: 'ja',
      ja: 'zh-Hant',
    };
    const meta = LOCALE_LABELS[locale];
    return (
      <button
        type="button"
        onClick={() => setLocale(nextOrder[locale])}
        title={`切換語言 / Language / 言語 (${meta.native})`}
        aria-label={`切換語言 (${meta.native})`}
        className="flex h-11 w-11 md:h-9 md:w-9 flex-col items-center justify-center rounded-xl border border-td-border bg-white text-xs font-bold text-td-body shadow-2xs transition hover:border-td-blue/60 hover:text-td-blue"
      >
        <span className="leading-none">{meta.short}</span>
      </button>
    );
  }

  return (
    <div className="inline-flex items-center gap-1 rounded-lg bg-td-line p-0.5 text-xs">
      {SUPPORTED_LOCALES.map((loc) => {
        const active = locale === loc;
        const meta = LOCALE_LABELS[loc];
        return (
          <button
            key={loc}
            type="button"
            onClick={() => setLocale(loc)}
            className={`rounded-md px-2 py-1 text-xs font-semibold transition ${
              active
                ? 'bg-white text-td-blue shadow-2xs'
                : 'text-td-muted hover:text-td-blue-dark'
            }`}
          >
            {meta.native}
          </button>
        );
      })}
    </div>
  );
}
