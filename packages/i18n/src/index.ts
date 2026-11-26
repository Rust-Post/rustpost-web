/** Locales with a catalog in `locales/`. Adding one is a data change. */
export const SUPPORTED_LOCALES = ["en", "es", "ar"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";

const RTL_LANGUAGES = new Set(["ar", "fa", "he", "ur"]);

function supported(tag: string, available: readonly string[]): string | undefined {
  // es-MX falls back to es; matching ignores case because tags are not
  // case-sensitive.
  const parts = tag.toLowerCase().split("-");
  while (parts.length > 0) {
    const candidate = parts.join("-");
    const match = available.find((locale) => locale.toLowerCase() === candidate);
    if (match) {
      return match;
    }
    parts.pop();
  }
  return undefined;
}

/**
 * Picks the display locale: user setting, then organization default, then the
 * browser's languages, then English.
 */
export function resolveLocale(
  preferences: {
    user?: string | null;
    organization?: string | null;
    browser?: readonly string[];
  },
  available: readonly string[] = SUPPORTED_LOCALES,
): string {
  const candidates = [
    preferences.user,
    preferences.organization,
    ...(preferences.browser ?? []),
  ];
  for (const candidate of candidates) {
    const match = candidate ? supported(candidate, available) : undefined;
    if (match) {
      return match;
    }
  }
  return DEFAULT_LOCALE;
}

export function direction(locale: string): "ltr" | "rtl" {
  const language = locale.toLowerCase().split("-")[0] ?? "";
  return RTL_LANGUAGES.has(language) ? "rtl" : "ltr";
}
