import { msg, plural, t } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import type { ParticipationStatus, RecurrenceRule } from "@rustpost/jmap-client";
import { DATE, formatClock, formatDate, formatTime, longDay } from "./format.ts";
import type { CalendarPrefs } from "./locale.ts";
import type { ViewEvent } from "./model.ts";
import { describeRule } from "./recurrence.ts";
import { localDateOf, parseLocal, toLocal, type LocalDate } from "./time.ts";

/** Words for statuses, so no status is carried by colour alone. */
export const PARTICIPATION_LABELS: Record<ParticipationStatus, MessageDescriptor> = {
  "needs-action": msg`Not answered`,
  accepted: msg`Accepted`,
  declined: msg`Declined`,
  tentative: msg`Tentative`,
  delegated: msg`Delegated`,
};

export function eventTitle(view: Pick<ViewEvent, "isHidden" | "event">): string {
  if (view.isHidden) return t`Private`;
  return view.event.title?.trim() || t`(no title)`;
}

/** "10:00 – 11:00", "All day", "Until 01:00" for the part of the event a day shows. */
export function timeText(view: ViewEvent, prefs: CalendarPrefs, day?: LocalDate): string {
  if (view.allDay) {
    if (view.firstDay === view.lastDay) return t`All day`;
    const from = formatDate(view.firstDay, prefs, DATE.dayMonth);
    const to = formatDate(view.lastDay, prefs, DATE.dayMonth);
    return t`${from} – ${to}`;
  }
  const start = formatTime(view.start, prefs);
  const end = formatTime(view.end, prefs);
  if (day && view.firstDay < day && view.lastDay > day) return t`All day`;
  if (day && view.firstDay < day) return t`Until ${end}`;
  if (view.firstDay !== view.lastDay) {
    const endDay = formatDate(view.lastDay, prefs, DATE.weekdayDay);
    return t`${start} – ${endDay} ${end}`;
  }
  return t`${start} – ${end}`;
}

/** The status words an event carries, for names and popovers. */
export function statusWords(view: ViewEvent): string[] {
  const words: string[] = [];
  if (view.event.status === "cancelled") words.push(t`cancelled`);
  else if (view.event.status === "tentative") words.push(t`tentative`);
  if (view.myStatus === "needs-action") words.push(t`not answered`);
  else if (view.myStatus === "tentative" && view.event.status !== "tentative") words.push(t`tentative`);
  else if (view.myStatus === "declined") words.push(t`declined`);
  if (view.event.freeBusyStatus === "free") words.push(t`shown as free`);
  if (view.isHidden) words.push(t`private`);
  return words;
}

/** "Tuesday 1 December, 10:00 to 11:00" in the display zone. */
export function whenText(view: ViewEvent, prefs: CalendarPrefs): string {
  const year = parseLocal(localDateOf(toLocal(Date.now(), prefs.zone))).year;
  const day = longDay(view.firstDay, prefs, year);
  if (view.allDay) {
    if (view.firstDay === view.lastDay) return t`${day}, all day`;
    const last = longDay(view.lastDay, prefs, year);
    return t`${day} to ${last}, all day`;
  }
  const start = formatTime(view.start, prefs);
  const end = formatTime(view.end, prefs);
  if (view.firstDay !== view.lastDay) {
    const last = longDay(view.lastDay, prefs, year);
    return t`${day}, ${start} to ${last}, ${end}`;
  }
  return t`${day}, ${start} to ${end}`;
}

/**
 * The accessible name of an event, complete without sight: "Planning,
 * Tuesday 1 December, 10:00 to 11:00, Team calendar, tentative, repeats
 * weekly".
 */
export function eventLabel(view: ViewEvent, prefs: CalendarPrefs, rule?: { text: string } | null): string {
  const calendar = view.calendar.calendar.name;
  const parts = [eventTitle(view), whenText(view, prefs), t`${calendar} calendar`, ...statusWords(view)];
  if (view.isRecurring) parts.push(rule ? t`repeats: ${rule.text}` : t`repeats`);
  if (view.event.alerts && Object.keys(view.event.alerts).length > 0) parts.push(t`has a reminder`);
  return parts.join(", ");
}

/** The rule text of an instance's series, when the store knows it. */
export function ruleTextFor(view: ViewEvent, rules: Record<string, { rule: RecurrenceRule | null; start: string }>, locale: string): string | null {
  const baseId = view.event.baseEventId;
  const entry = baseId ? rules[`${view.accountId}/${baseId}`] : undefined;
  return entry?.rule ? describeRule(entry.rule, entry.start, locale) : null;
}

/** "Planning moved to Wednesday 2 December, 14:00" for the live region. */
export function movedText(title: string, start: number, allDay: boolean, prefs: CalendarPrefs): string {
  const day = longDay(localDateOf(toLocal(start, prefs.zone)), prefs);
  if (allDay) return t`${title} moved to ${day}`;
  const time = formatTime(start, prefs);
  return t`${title} moved to ${day}, ${time}`;
}

/** The minutes of a reminder in words ("15 minutes before", "1 day before at 09:00"). */
export function reminderText(minutes: number, allDay: boolean, prefs: Pick<CalendarPrefs, "locale" | "hourCycle">): string {
  if (allDay) {
    // All-day reminders are relative to midnight of the day.
    const daysBefore = Math.ceil(minutes / 1440);
    const minuteOfDay = ((-minutes % 1440) + 1440) % 1440;
    const time = formatClock(minuteOfDay, prefs);
    if (daysBefore <= 0) return t`On the day at ${time}`;
    return plural(daysBefore, { one: `# day before at ${time}`, other: `# days before at ${time}` });
  }
  if (minutes === 0) return t`At the start`;
  if (minutes < 0) return plural(-minutes, { one: "# minute after the start", other: "# minutes after the start" });
  if (minutes % 10080 === 0) return plural(minutes / 10080, { one: "# week before", other: "# weeks before" });
  if (minutes % 1440 === 0) return plural(minutes / 1440, { one: "# day before", other: "# days before" });
  if (minutes % 60 === 0) return plural(minutes / 60, { one: "# hour before", other: "# hours before" });
  return plural(minutes, { one: "# minute before", other: "# minutes before" });
}
