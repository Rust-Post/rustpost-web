import type { CalendarPrefs } from "./locale.ts";
import { addDays, parseLocal, wallMs, zoneOffset, type LocalDate } from "./time.ts";

/**
 * Locale-aware formatting for the calendar, only through `Intl` with the
 * active locale and the display zone. Always Gregorian (section 8.6).
 */

/** The date formats the views use. */
export const DATE = {
  weekdayShort: { weekday: "short" },
  weekdayLong: { weekday: "long" },
  weekdayNarrow: { weekday: "narrow" },
  day: { day: "numeric" },
  dayMonth: { day: "numeric", month: "short" },
  dayMonthLong: { day: "numeric", month: "long" },
  dayMonthYearLong: { day: "numeric", month: "long", year: "numeric" },
  weekdayDay: { weekday: "short", day: "numeric" },
  month: { month: "short" },
  monthYear: { month: "short", year: "numeric" },
  monthYearLong: { month: "long", year: "numeric" },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

/** A time of day in UTC from minutes, for labels of times without a zone. */
export function formatClock(minutes: number, prefs: Pick<CalendarPrefs, "locale" | "hourCycle">): string {
  return dateTimeFormat(prefs.locale, { hour: "numeric", minute: "2-digit", hourCycle: prefs.hourCycle, timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 1, 0, minutes)));
}

const cache = new Map<string, Intl.DateTimeFormat>();

export function dateTimeFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = cache.get(key);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat(locale, { calendar: "gregory", ...options });
    } catch {
      formatter = new Intl.DateTimeFormat("en", { calendar: "gregory", ...options });
    }
    cache.set(key, formatter);
  }
  return formatter;
}

/** A local date as an instant that formats as that date in UTC. */
function dateInstant(date: LocalDate): Date {
  return new Date(wallMs(date));
}

/** Formats a local date (no zone involved). */
export function formatDate(date: LocalDate, prefs: Pick<CalendarPrefs, "locale">, options: Intl.DateTimeFormatOptions): string {
  return dateTimeFormat(prefs.locale, { ...options, timeZone: "UTC" }).format(dateInstant(date));
}

/** An instant's time of day in the display zone: "10:00" or "10:00 AM". */
export function formatTime(ms: number, prefs: Pick<CalendarPrefs, "locale" | "zone" | "hourCycle">, zone = prefs.zone): string {
  return dateTimeFormat(prefs.locale, { hour: "numeric", minute: "2-digit", hourCycle: prefs.hourCycle, timeZone: zone }).format(new Date(ms));
}

/** An instant's date and time, long: "Tuesday 1 December 2026, 10:00". */
export function formatDateTime(ms: number, prefs: Pick<CalendarPrefs, "locale" | "zone" | "hourCycle">, zone = prefs.zone): string {
  return dateTimeFormat(prefs.locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: prefs.hourCycle,
    timeZone: zone,
  }).format(new Date(ms));
}

/** A label for the hour gutter: "10:00" or "10 AM". */
export function formatHour(hour: number, prefs: Pick<CalendarPrefs, "locale" | "hourCycle">): string {
  const date = new Date(Date.UTC(2026, 0, 5, hour));
  if (prefs.hourCycle === "h12") {
    return dateTimeFormat(prefs.locale, { hour: "numeric", hourCycle: "h12", timeZone: "UTC" }).format(date);
  }
  return dateTimeFormat(prefs.locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" }).format(date);
}

/** A time of day given in minutes, for selects: "09:30" or "9:30 AM". */
export function formatMinutes(minutes: number, prefs: Pick<CalendarPrefs, "locale" | "hourCycle">): string {
  const date = new Date(Date.UTC(2026, 0, 5, 0, minutes));
  return dateTimeFormat(prefs.locale, { hour: "numeric", minute: "2-digit", hourCycle: prefs.hourCycle, timeZone: "UTC" }).format(date);
}

/** The visible range for the command bar: "30 Nov – 6 Dec 2026", "December 2026". */
export function formatRangeLabel(first: LocalDate, last: LocalDate, prefs: Pick<CalendarPrefs, "locale">, month = false): string {
  if (month) return formatDate(first, prefs, { month: "long", year: "numeric" });
  const formatter = dateTimeFormat(prefs.locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  if (first === last) return formatDate(first, prefs, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const range = formatter as Intl.DateTimeFormat & { formatRange?: (a: Date, b: Date) => string };
  return range.formatRange ? range.formatRange(dateInstant(first), dateInstant(last)) : `${formatter.format(dateInstant(first))} – ${formatter.format(dateInstant(last))}`;
}

/** "UTC+01:00", "UTC−03:30", "UTC" at an instant. */
export function offsetLabel(zone: string, at = Date.now()): string {
  const offset = Math.round(zoneOffset(at, zone) / 60_000);
  if (offset === 0) return "UTC";
  const sign = offset > 0 ? "+" : "−";
  const abs = Math.abs(offset);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/** The localized name of a zone ("Central European Time"), or its IANA name. */
export function zoneName(zone: string, locale: string, at = Date.now()): string {
  try {
    const part = dateTimeFormat(locale, { timeZone: zone, timeZoneName: "longGeneric" })
      .formatToParts(new Date(at))
      .find((candidate) => candidate.type === "timeZoneName");
    // An offset ("GMT-03:00", "GMT−3") is not a name: plus, hyphen-minus or minus sign.
    if (part?.value && !/^GMT[+\-−]/.test(part.value)) return part.value;
  } catch {
    // Fall back to the IANA name.
  }
  return zone.replace(/_/g, " ");
}

/** "Central European Time (UTC+01:00) · Europe/Madrid" for pickers and popovers. */
export function zoneLabel(zone: string, locale: string, at = Date.now()): string {
  return `${zoneName(zone, locale, at)} (${offsetLabel(zone, at)})`;
}

/** Weekday names starting at `firstDay`, for headers ("Mon", "M"). */
export function weekdayNames(prefs: Pick<CalendarPrefs, "locale" | "firstDay">, style: "long" | "short" | "narrow"): string[] {
  // 2026-01-04 is a Sunday.
  return Array.from({ length: 7 }, (_, index) => formatDate(addDays("2026-01-04", (prefs.firstDay + index) % 7), prefs, { weekday: style }));
}

export function dayNumber(date: LocalDate, prefs: Pick<CalendarPrefs, "locale">): string {
  return formatDate(date, prefs, { day: "numeric" });
}

/** "Tuesday 1 December" (the year when it is not this year). */
export function longDay(date: LocalDate, prefs: Pick<CalendarPrefs, "locale">, thisYear?: number): string {
  const sameYear = thisYear === undefined || parseLocal(date).year === thisYear;
  return formatDate(date, prefs, { weekday: "long", day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) });
}

/** Days in [first, last], inclusive. */
export function dayRange(first: LocalDate, last: LocalDate): LocalDate[] {
  const days: LocalDate[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) days.push(day);
  return days;
}
