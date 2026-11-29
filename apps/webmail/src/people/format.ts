import type { Address, ContactContext } from "@rustpost/jmap-client";

/** Formatting and identifiers for People's views (no interface text). */

export const VISUALLY_HIDDEN = { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" } as const;

/** Tree item ids of the book list. */
export const TREE = {
  ownGroup: "g:own",
  own: "own",
  all: "all",
  directory: "directory",
  group: (accountId: string) => `g:${accountId}`,
  book: (key: string) => `b:${key}`,
} as const;

/** `tel:` links are built here, never taken from data (section 8). */
export function telHref(number: string): string {
  return `tel:${number.replace(/[^\d+*#]/g, "")}`;
}

/** A birthday with `Intl` in the Gregorian calendar; the year only when known. */
export function birthdayText(date: { year?: number; month?: number; day?: number }, locale: string): string {
  if (!date.month || !date.day) return "";
  const instant = Date.UTC(date.year ?? 2000, date.month - 1, date.day);
  return new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", ...(date.year ? { year: "numeric" } : {}), timeZone: "UTC", calendar: "gregory" }).format(instant);
}

/** The twelve month names of a locale (Gregorian). */
export function monthNames(locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC", calendar: "gregory" });
  return Array.from({ length: 12 }, (_, index) => format.format(Date.UTC(2000, index, 1)));
}

/** Which label key an entry's contexts stand for. */
export function contextKey(contexts: Partial<Record<ContactContext, true>> | null | undefined): "work" | "home" | "other" {
  return contexts?.work ? "work" : contexts?.private ? "home" : "other";
}

/**
 * Address lines in the order of the country's conventions where they are
 * well known (North America puts region and code after the town), else
 * street, postcode and town, region, country. Browsers have no address
 * formatting in `Intl`; the country name comes from `Intl.DisplayNames`.
 */
export function addressLines(address: Address, locale: string): string[] {
  const part = (kind: string) => (address.components ?? []).filter((component) => component.kind === kind).map((component) => component.value).join(" ");
  let country = part("country");
  if (!country && address.countryCode) {
    try {
      country = new Intl.DisplayNames([locale], { type: "region" }).of(address.countryCode.toUpperCase()) ?? address.countryCode;
    } catch {
      country = address.countryCode;
    }
  }
  const street = [part("postOfficeBox"), part("apartment"), part("name")].filter(Boolean).join(" ");
  const code = address.countryCode?.toUpperCase();
  const american = code === "US" || code === "CA";
  const town = american ? [part("locality"), [part("region"), part("postcode")].filter(Boolean).join(" ")].filter(Boolean).join(", ") : [part("postcode"), part("locality")].filter(Boolean).join(" ");
  return [street, town, american ? "" : part("region"), country].filter(Boolean);
}

/** A safe `.vcf` file name. */
export function vcfName(name: string): string {
  return `${name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "contacts"}.vcf`;
}

/** Downloads a blob made in the page under a file name. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** CardDAV paths under the DAV root (contacts.md 4.1). */
export function davPaths(davUrl: string, accountId: string): { principal: string; home: string } {
  const id = encodeURIComponent(accountId);
  return { principal: new URL(`principals/${id}/`, davUrl).href, home: new URL(`addressbooks/${id}/`, davUrl).href };
}
