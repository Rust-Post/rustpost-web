import { plural, t } from "@lingui/core/macro";
import type { DayOfWeek, RecurrenceRule } from "@rustpost/jmap-client";
import { DATE, formatDate } from "./format.ts";
import { SUNDAY, nthOfMonth, WEEKDAYS, type Preset } from "./rules.ts";
import { addDays, dayOfWeek, localDateOf, parseLocal, type LocalDateTime } from "./time.ts";

export { WEEKDAYS, isSimpleRule, nthOfMonth, presetOf, presetRule, type Preset } from "./rules.ts";

/** Recurrence rules in words: the presets' labels and any rule's description. */

function weekdayName(day: DayOfWeek, locale: string): string {
  return formatDate(addDays(SUNDAY, WEEKDAYS.indexOf(day)), { locale }, DATE.weekdayLong);
}

function list(items: string[], locale: string): string {
  try {
    return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(items);
  } catch {
    return items.join(", ");
  }
}

function ordinal(nth: number): string {
  switch (nth) {
    case 1:
      return t`first`;
    case 2:
      return t`second`;
    case 3:
      return t`third`;
    case 4:
      return t`fourth`;
    case -1:
      return t`last`;
    default:
      return String(nth);
  }
}

/** The label of a preset for an event starting at `start` ("Weekly on Tuesday"). */
export function presetLabel(preset: Preset, start: LocalDateTime, locale: string): string {
  const weekday = weekdayName(WEEKDAYS[dayOfWeek(start)]!, locale);
  const dayNumber = parseLocal(start).day;
  const date = formatDate(localDateOf(start), { locale }, DATE.dayMonthLong);
  switch (preset) {
    case "none":
      return t`Does not repeat`;
    case "daily":
      return t`Daily`;
    case "weekly":
      return t`Weekly on ${weekday}`;
    case "monthlyDay":
      return t`Monthly on day ${dayNumber}`;
    case "monthlyNth": {
      const nth = ordinal(nthOfMonth(start));
      return t`Monthly on the ${nth} ${weekday}`;
    }
    case "yearly":
      return t`Yearly on ${date}`;
    case "weekdays":
      return t`Every weekday`;
    case "custom":
      return t`Custom…`;
  }
}

/** A rule in words, for the popover, the editor and accessible names. */
export function describeRule(rule: RecurrenceRule, start: LocalDateTime, locale: string): string {
  const interval = Math.max(1, rule.interval ?? 1);
  const days = (rule.byDay ?? []).filter((nday) => !nday.nthOfPeriod).map((nday) => weekdayName(nday.day, locale));
  const nthDays = (rule.byDay ?? []).filter((nday) => nday.nthOfPeriod);
  let text: string;
  switch (rule.frequency) {
    case "daily":
      text = plural(interval, { one: "Every day", other: "Every # days" });
      break;
    case "weekly": {
      const on = days.length > 0 ? list(days, locale) : weekdayName(WEEKDAYS[dayOfWeek(start)]!, locale);
      text = interval === 1 ? t`Weekly on ${on}` : plural(interval, { one: `Weekly on ${on}`, other: `Every # weeks on ${on}` });
      break;
    }
    case "monthly": {
      let on: string;
      if (nthDays.length > 0) {
        on = list(nthDays.map((nday) => {
          const nth = ordinal(nday.nthOfPeriod!);
          const weekday = weekdayName(nday.day, locale);
          return t`the ${nth} ${weekday}`;
        }), locale);
      } else if (rule.byMonthDay?.length) {
        on = list(rule.byMonthDay.map((day) => (day === -1 ? t`the last day` : t`day ${day}`)), locale);
      } else if (days.length > 0) {
        const every = list(days, locale);
        on = t`every ${every}`;
      } else {
        const day = parseLocal(start).day;
        on = t`day ${day}`;
      }
      text = interval === 1 ? t`Monthly on ${on}` : plural(interval, { one: `Monthly on ${on}`, other: `Every # months on ${on}` });
      break;
    }
    case "yearly": {
      const date = formatDate(localDateOf(start), { locale }, DATE.dayMonthLong);
      text = interval === 1 ? t`Yearly on ${date}` : plural(interval, { one: `Yearly on ${date}`, other: `Every # years on ${date}` });
      break;
    }
    case "hourly":
      text = plural(interval, { one: "Every hour", other: "Every # hours" });
      break;
    case "minutely":
      text = plural(interval, { one: "Every minute", other: "Every # minutes" });
      break;
    default:
      text = t`Repeats`;
  }
  if (rule.bySetPosition?.length || rule.byMonth?.length || rule.byYearDay?.length || rule.byWeekNo?.length || rule.byHour?.length) {
    text = t`${text}, with more conditions`;
  }
  if (rule.count) {
    const count = rule.count;
    text = plural(count, { one: `${text}, once`, other: `${text}, # times` });
  } else if (rule.until) {
    const until = formatDate(localDateOf(rule.until), { locale }, DATE.dayMonthYearLong);
    text = t`${text}, until ${until}`;
  }
  return text;
}
