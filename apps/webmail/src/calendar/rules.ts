import type { DayOfWeek, RecurrenceRule } from "@rustpost/jmap-client";
import { addDays, dayOfWeek, localDateOf, parseLocal, type LocalDateTime } from "./time.ts";

/**
 * The recurrence editor's model: the presets of section 8.3 and the "simple
 * set" the editor writes (section 7.3). The words are in recurrence.ts.
 */

/** A Sunday, to name weekdays with `Intl`. */
export const SUNDAY = "2026-01-04";

export const WEEKDAYS: DayOfWeek[] = ["su", "mo", "tu", "we", "th", "fr", "sa"];

export type Preset = "none" | "daily" | "weekly" | "monthlyDay" | "monthlyNth" | "yearly" | "weekdays" | "custom";

/** Which occurrence of its weekday a date is in its month: 1 to 4, or -1 for the last. */
export function nthOfMonth(date: string): number {
  const { day } = parseLocal(date);
  const nth = Math.ceil(day / 7);
  const last = parseLocal(addDays(localDateOf(date), 7)).month !== parseLocal(date).month;
  return nth >= 5 || (nth === 4 && last) ? -1 : nth;
}

/** The rule each preset writes for an event starting at `start`. */
export function presetRule(preset: Preset, start: LocalDateTime, weekend: number[]): RecurrenceRule | null {
  const day = WEEKDAYS[dayOfWeek(start)]!;
  switch (preset) {
    case "daily":
      return { "@type": "RecurrenceRule", frequency: "daily" };
    case "weekly":
      return { "@type": "RecurrenceRule", frequency: "weekly", byDay: [{ day }] };
    case "monthlyDay":
      return { "@type": "RecurrenceRule", frequency: "monthly", byMonthDay: [parseLocal(start).day] };
    case "monthlyNth":
      return { "@type": "RecurrenceRule", frequency: "monthly", byDay: [{ day, nthOfPeriod: nthOfMonth(start) }] };
    case "yearly":
      return { "@type": "RecurrenceRule", frequency: "yearly" };
    case "weekdays":
      return { "@type": "RecurrenceRule", frequency: "weekly", byDay: WEEKDAYS.filter((_, index) => !weekend.includes(index)).map((weekday) => ({ day: weekday })) };
    default:
      return null;
  }
}

const RULE_KEYS = new Set(["@type", "frequency", "interval", "byDay", "byMonthDay", "count", "until", "firstDayOfWeek", "rscale", "skip"]);

/** True for the rules the editor can show in its fields (section 7.3's simple set). */
export function isSimpleRule(rule: RecurrenceRule): boolean {
  if (Object.keys(rule).some((key) => !RULE_KEYS.has(key) && (rule as unknown as Record<string, unknown>)[key] !== undefined && (rule as unknown as Record<string, unknown>)[key] !== null)) return false;
  if (rule.rscale && rule.rscale !== "gregorian") return false;
  if (rule.skip && rule.skip !== "omit") return false;
  switch (rule.frequency) {
    case "daily":
      return !rule.byDay?.length && !rule.byMonthDay?.length;
    case "weekly":
      return !rule.byMonthDay?.length && (rule.byDay ?? []).every((nday) => !nday.nthOfPeriod);
    case "monthly":
      return (
        (Boolean(rule.byMonthDay?.length === 1) && !rule.byDay?.length) ||
        (rule.byDay?.length === 1 && Boolean(rule.byDay[0]!.nthOfPeriod) && !rule.byMonthDay?.length) ||
        (!rule.byDay?.length && !rule.byMonthDay?.length)
      );
    case "yearly":
      return !rule.byDay?.length && !rule.byMonthDay?.length;
    default:
      return false;
  }
}

function sameRule(a: RecurrenceRule, b: RecurrenceRule | null): boolean {
  if (!b) return false;
  const norm = (rule: RecurrenceRule) =>
    JSON.stringify({
      frequency: rule.frequency,
      interval: rule.interval && rule.interval > 1 ? rule.interval : 1,
      byDay: (rule.byDay ?? []).map((nday) => `${nday.nthOfPeriod ?? ""}${nday.day}`).sort(),
      byMonthDay: rule.byMonthDay ?? [],
      count: rule.count ?? null,
      until: rule.until ?? null,
    });
  return norm(a) === norm(b);
}

/** The preset a rule is, "custom" for other simple rules, or null for rules outside the simple set. */
export function presetOf(rule: RecurrenceRule | null, start: LocalDateTime, weekend: number[]): Preset | null {
  if (!rule) return "none";
  for (const preset of ["daily", "weekly", "monthlyDay", "monthlyNth", "yearly", "weekdays"] as Preset[]) {
    if (sameRule(rule, presetRule(preset, start, weekend))) return preset;
  }
  // A weekly rule on the start's weekday written without byDay is the weekly preset too.
  if (rule.frequency === "weekly" && !rule.byDay?.length && sameRule({ ...rule, byDay: [{ day: WEEKDAYS[dayOfWeek(start)]! }] }, presetRule("weekly", start, weekend))) return "weekly";
  if (rule.frequency === "monthly" && !rule.byDay?.length && !rule.byMonthDay?.length && sameRule({ ...rule, byMonthDay: [parseLocal(start).day] }, presetRule("monthlyDay", start, weekend))) return "monthlyDay";
  return isSimpleRule(rule) ? "custom" : null;
}


/** How a rule ends: never, on a date, or after a number of times. */
export function endsOf(rule: Pick<RecurrenceRule, "count" | "until">): "never" | "until" | "count" {
  if (rule.count) return "count";
  if (rule.until) return "until";
  return "never";
}
