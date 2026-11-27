import { i18n, type Messages } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { SUPPORTED_LOCALES, direction, resolveLocale } from "@rustmail/i18n";
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { getSettings, updateSettings } from "../settings.ts";

export const PSEUDO_LOCALE = "pseudo";

/** The pseudo-locale is a development tool; production builds do not offer it. */
export const AVAILABLE_LOCALES: readonly string[] =
  import.meta.env.DEV || import.meta.env.MODE === "test" ? [...SUPPORTED_LOCALES, PSEUDO_LOCALE] : SUPPORTED_LOCALES;

// The console has its own catalog next to the webmail's (locales/*/admin.po).
const catalogs = import.meta.glob<{ messages: Messages }>("../../../../locales/*/admin.po");

async function loadCatalog(locale: string): Promise<Messages> {
  const load = Object.entries(catalogs).find(([path]) => path.endsWith(`/${locale}/admin.po`))?.[1];
  if (!load) throw new Error(`No catalog for ${locale}`);
  return (await load()).messages;
}

/** Loads the catalog, activates it and updates `<html lang dir>`. */
export async function activateLocale(locale: string): Promise<void> {
  const messages = await loadCatalog(locale);
  i18n.loadAndActivate({ locale, messages });
  const root = document.documentElement;
  root.lang = locale === PSEUDO_LOCALE ? "en-XA" : locale;
  root.dir = direction(locale);
}

/** User choice (persisted), then the browser languages, then English. */
export function initialLocale(): string {
  return resolveLocale(
    { user: getSettings().locale, browser: typeof navigator === "undefined" ? [] : navigator.languages },
    AVAILABLE_LOCALES,
  );
}

/** The locale for `Intl`; the pseudo-locale formats like English. */
export function intlLocale(locale: string): string {
  return locale === PSEUDO_LOCALE ? "en" : locale;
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
    () => (locale ? { locale, intl: intlLocale(locale), dir: direction(locale), setLocale } : null),
    [locale, setLocale],
  );

  if (!value) return null;
  return (
    <LocaleContext value={value}>
      <I18nProvider i18n={i18n}>{children}</I18nProvider>
    </LocaleContext>
  );
}

/** The language's own name, for the language menu: "Español", "العربية". */
export function nativeLanguageName(locale: string): string {
  try {
    const name = new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;
    return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
  } catch {
    return locale;
  }
}
