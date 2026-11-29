import { i18n, type Messages } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { SUPPORTED_LOCALES, direction, resolveLocale } from "@rustpost/i18n";
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { getSettings, updateSettings } from "../settings.ts";

export const PSEUDO_LOCALE = "pseudo";

/**
 * Test-only: English, laid out right to left, so that tests exercise the
 * right-to-left layout without a right-to-left language. It can be set (in
 * the settings, or by a test) in development and test builds only, and the
 * language menu never offers it.
 */
export const PSEUDO_RTL_LOCALE = "pseudo-x-rtl";

const DEVELOPMENT = import.meta.env.DEV || import.meta.env.MODE === "test";

/** The pseudo-locale is a development tool; production builds do not offer it. */
export const AVAILABLE_LOCALES: readonly string[] = DEVELOPMENT ? [...SUPPORTED_LOCALES, PSEUDO_LOCALE] : SUPPORTED_LOCALES;

/** What a saved setting may name: the offered locales, and the test-only one in development. */
const ACCEPTED_LOCALES: readonly string[] = DEVELOPMENT ? [...AVAILABLE_LOCALES, PSEUDO_RTL_LOCALE] : AVAILABLE_LOCALES;

const isPseudoRtl = (locale: string) => DEVELOPMENT && locale === PSEUDO_RTL_LOCALE;

/** The writing direction of a locale. */
export function localeDirection(locale: string): "ltr" | "rtl" {
  return isPseudoRtl(locale) ? "rtl" : direction(locale);
}

// The console has its own catalog next to the webmail's (locales/*/admin.po).
const catalogs = import.meta.glob<{ messages: Messages }>("../../../../locales/*/admin.po");

async function loadCatalog(locale: string): Promise<Messages> {
  // The right-to-left pseudo-locale mirrors English.
  const catalog = isPseudoRtl(locale) ? "en" : locale;
  const load = Object.entries(catalogs).find(([path]) => path.endsWith(`/${catalog}/admin.po`))?.[1];
  if (!load) throw new Error(`No catalog for ${locale}`);
  return (await load()).messages;
}

/** Loads the catalog, activates it and updates `<html lang dir>`. */
export async function activateLocale(locale: string): Promise<void> {
  const messages = await loadCatalog(locale);
  i18n.loadAndActivate({ locale, messages });
  const root = document.documentElement;
  root.lang = locale === PSEUDO_LOCALE ? "en-XA" : isPseudoRtl(locale) ? "en-XB" : locale;
  root.dir = localeDirection(locale);
}

/** User choice (persisted), then the browser languages, then English. */
export function initialLocale(): string {
  const saved = getSettings().locale;
  if (saved && ACCEPTED_LOCALES.includes(saved) && !AVAILABLE_LOCALES.includes(saved)) return saved;
  return resolveLocale({ user: saved, browser: typeof navigator === "undefined" ? [] : navigator.languages }, AVAILABLE_LOCALES);
}

/** The locale for `Intl`; the pseudo-locales format like English. */
export function intlLocale(locale: string): string {
  return locale === PSEUDO_LOCALE || isPseudoRtl(locale) ? "en" : locale;
}

interface LocaleContextValue {
  locale: string;
  /** The locale to pass to `Intl` formatters. */
  intl: string;
  dir: "ltr" | "rtl";
  setLocale: (locale: string) => Promise<void>;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function useLocale(): LocaleContextValue {
  const value = use(LocaleContext);
  if (!value) throw new Error("useLocale outside LocaleProvider");
  return value;
}

export function LocaleProvider({ children, locale: forced }: { children: ReactNode; locale?: string }) {
  const [locale, setActive] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const wanted = forced ?? initialLocale();
    void activateLocale(wanted).then(() => {
      if (!cancelled) setActive(wanted);
    });
    return () => {
      cancelled = true;
    };
  }, [forced]);

  const setLocale = useCallback(async (next: string) => {
    await activateLocale(next);
    updateSettings({ locale: next });
    setActive(next);
  }, []);

  const value = useMemo<LocaleContextValue | null>(
    () => (locale ? { locale, intl: intlLocale(locale), dir: localeDirection(locale), setLocale } : null),
    [locale, setLocale],
  );

  if (!value) return null;
  return (
    <LocaleContext value={value}>
      <I18nProvider i18n={i18n}>{children}</I18nProvider>
    </LocaleContext>
  );
}

/** The language's own name, for the language menu: "Español", "English". */
export function nativeLanguageName(locale: string): string {
  // The right-to-left pseudo-locale is English.
  if (isPseudoRtl(locale)) return nativeLanguageName("en");
  try {
    const name = new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;
    return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
  } catch {
    return locale;
  }
}
