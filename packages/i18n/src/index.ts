/** Locales with a catalog in `locales/`. Adding one is a data change. */
export const SUPPORTED_LOCALES = ["en", "es"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";

/**
 * Scripts written right to left (ISO 15924). A locale's script comes from
 * its tag or, failing that, from the likely-subtags data of `Intl`, so a
 * right-to-left language needs no list of its own here.
 */
const RTL_SCRIPTS = new Set(["Adlm", "Arab", "Hebr", "Mand", "Nkoo", "Rohg", "Samr", "Syrc", "Thaa"]);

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
  let script: string | undefined;
  try {
    script = new Intl.Locale(locale).maximize().script;
  } catch {
    // Not a valid tag (the pseudo-locales are not all): left to right.
  }
  return script && RTL_SCRIPTS.has(script) ? "rtl" : "ltr";
}
