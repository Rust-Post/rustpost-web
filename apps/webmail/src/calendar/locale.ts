import { useMemo } from "react";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { useSettings, type HourCycle, type WeekStart } from "../settings/store.ts";
import { browserTimeZone, isValidTimeZone } from "./time.ts";

/** Days are numbered as in `Date.getDay`: 0 is Sunday. */
export interface WeekInfo {
  firstDay: number;
  weekend: number[];
}

// Fallbacks by region where the engine has no week data (CLDR, abridged).
const SUNDAY_FIRST = new Set(["US", "CA", "MX", "BR", "JP", "IL", "PH", "KR", "TW", "HK", "IN", "TH", "ZA", "CO", "PE", "VE", "AR", "GT", "HN", "SV", "NI", "PA", "DO", "PR", "PT", "AU"]);
const SATURDAY_FIRST = new Set(["EG", "SA", "AE", "BH", "DZ", "IQ", "JO", "KW", "LY", "OM", "QA", "SD", "SY", "AF", "IR", "DJ"]);
const FRIDAY_SATURDAY_WEEKEND = new Set(["AE", "BH", "DZ", "EG", "IL", "IQ", "JO", "KW", "LY", "OM", "QA", "SA", "SD", "SY", "YE"]);

function region(locale: string): string | undefined {
  try {
    return new Intl.Locale(locale).maximize().region;
  } catch {
    return undefined;
  }
}

/**
 * The first day of the week and the weekend for a locale: from
 * `Intl.Locale#getWeekInfo` (or the older `weekInfo` property), else a small
 * table by region (Sunday for US, Saturday for EG, Monday otherwise).
 */
export function weekInfo(locale: string): WeekInfo {
  try {
    const intl = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number; weekend: number[] };
      weekInfo?: { firstDay: number; weekend: number[] };
    };
    const info = intl.getWeekInfo?.() ?? intl.weekInfo;
    if (info && typeof info.firstDay === "number" && Array.isArray(info.weekend)) {
      return { firstDay: info.firstDay % 7, weekend: info.weekend.map((day) => day % 7) };
    }
  } catch {
    // Unknown tag: use the table.
  }
  const code = region(locale) ?? "";
  const firstDay = SUNDAY_FIRST.has(code) ? 0 : SATURDAY_FIRST.has(code) ? 6 : 1;
  const weekend = FRIDAY_SATURDAY_WEEKEND.has(code) ? [5, 6] : code === "IN" ? [0] : [6, 0];
  return { firstDay, weekend };
}

export function resolveFirstDay(setting: WeekStart, locale: string): number {
  if (setting === "saturday") return 6;
  if (setting === "sunday") return 0;
  if (setting === "monday") return 1;
  return weekInfo(locale).firstDay;
}

/** The locale's 12- or 24-hour clock, unless the user chose one. */
export function resolveHourCycle(setting: HourCycle, locale: string): "h12" | "h23" {
  if (setting !== "auto") return setting;
  try {
    const cycle = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hourCycle;
    return cycle === "h11" || cycle === "h12" ? "h12" : "h23";
  } catch {
    return "h23";
  }
}

/**
 * The tag `Intl` should format with: the active language, with the region of
 * the browser's matching language when there is one (English in the United
 * Kingdom starts weeks on Monday, in the United States on Sunday).
 */
export function regionalLocale(locale: string, browser: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages): string {
  const language = locale.split("-")[0]?.toLowerCase();
  const match = browser.find((tag) => tag.split("-")[0]?.toLowerCase() === language && tag.includes("-"));
  if (!match) return locale;
  try {
    return new Intl.Locale(match).toString();
  } catch {
    return locale;
  }
}

/** Everything the calendar needs to place and format times for this user. */
export interface CalendarPrefs {
  /** The `Intl` locale tag. */
  locale: string;
  /** The display time zone. */
  zone: string;
  hourCycle: "h12" | "h23";
  firstDay: number;
  weekend: number[];
  /** Working hours in minutes after midnight. */
  workStart: number;
  workEnd: number;
}

export function displayZone(setting: string | null): string {
  return setting && isValidTimeZone(setting) ? setting : browserTimeZone();
}

export function useCalendarPrefs(): CalendarPrefs {
  const { locale } = useLocale();
  const settings = useSettings();
  return useMemo(() => {
    const tag = regionalLocale(intlLocale(locale));
    const info = weekInfo(tag);
    return {
      locale: tag,
      zone: displayZone(settings.displayTimeZone),
      hourCycle: resolveHourCycle(settings.hourCycle, tag),
      firstDay: resolveFirstDay(settings.weekStart, tag),
      weekend: info.weekend,
      workStart: settings.workingHours.start,
      workEnd: settings.workingHours.end,
    };
  }, [locale, settings.displayTimeZone, settings.hourCycle, settings.weekStart, settings.workingHours]);
}
