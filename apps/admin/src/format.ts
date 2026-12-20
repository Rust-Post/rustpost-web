/** Locale-aware formatting with `Intl`. `locale` is the Intl locale. */

const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte", "petabyte"] as const;

/** 1536 → "1.5 kB"; binary steps (1024), as mail quotas are usually given. */
export function formatBytes(bytes: number, locale: string): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: UNITS[unit],
    // CLDR's short form for bytes is "byte" even when plural, so bytes use
    // the long form ("0 bytes") and larger units the short one ("1.5 kB").
    unitDisplay: unit === 0 ? "long" : "short",
    maximumFractionDigits: value < 10 && unit > 0 ? 1 : 0,
  }).format(value);
}

export function formatNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(value);
}

/** 280_920 s → "3 days, 6 hours, 2 minutes" (the two largest parts). */
export function formatDuration(seconds: number, locale: string): string {
  const parts: [number, "day" | "hour" | "minute"][] = [
    [Math.floor(seconds / 86_400), "day"],
    [Math.floor((seconds % 86_400) / 3600), "hour"],
    [Math.floor((seconds % 3600) / 60), "minute"],
  ];
  const shown = parts.filter(([value]) => value > 0).slice(0, 2);
  const list = (shown.length > 0 ? shown : [[0, "minute"] as [number, "minute"]]).map(([value, unit]) =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value),
  );
  return new Intl.ListFormat(locale, { style: "long", type: "unit" }).format(list);
}

export function formatDate(iso: string, locale: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
}

export function formatDateTime(iso: string, locale: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

/** "3 days ago", "yesterday", "in 2 hours". */
export function formatRelative(iso: string, locale: string, now = Date.now()): string {
  const diff = (Date.parse(iso) - now) / 1000;
  if (!Number.isFinite(diff)) return iso;
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const abs = Math.abs(diff);
  if (abs < 60) return format.format(Math.round(diff), "second");
  if (abs < 3600) return format.format(Math.round(diff / 60), "minute");
  if (abs < 86_400) return format.format(Math.round(diff / 3600), "hour");
  if (abs < 30 * 86_400) return format.format(Math.round(diff / 86_400), "day");
  return formatDate(iso, locale);
}

/** A quota in bytes as an amount and unit for the form. */
export function bytesToQuota(bytes: number): { amount: string; unit: "MB" | "GB" } {
  if (bytes >= 1024 ** 3 && bytes % (1024 ** 3 / 10) === 0) return { amount: String(bytes / 1024 ** 3), unit: "GB" };
  if (bytes >= 1024 ** 3) return { amount: (bytes / 1024 ** 3).toFixed(2).replace(/\.?0+$/, ""), unit: "GB" };
  return { amount: String(Math.round(bytes / 1024 ** 2)), unit: "MB" };
}

export function initials(name: string, fallback: string): string {
  const words = (name.trim() || fallback).split(/[\s@._-]+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0]![0], words[1]![0]] : [words[0]?.[0], words[0]?.[1]];
  return letters.filter(Boolean).join("").toLocaleUpperCase();
}

/** Like `formatRelative`, but in days however far: "in 50 days", "3 days ago". */
export function formatRelativeDays(iso: string, locale: string, now = Date.now()): string {
  const diff = (Date.parse(iso) - now) / 1000;
  if (!Number.isFinite(diff)) return iso;
  if (Math.abs(diff) < 86_400) return formatRelative(iso, locale, now);
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(Math.round(diff / 86_400), "day");
}
