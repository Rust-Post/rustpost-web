import type { Batch, CalendarEvent, Email, InviteAction, ParticipationStatus } from "@rustpost/jmap-client";
import { addDays, addDuration, localDateOf, midnight, parseDuration, toInstant, utcDate, type LocalDate } from "./time.ts";

/** Invitations in mail (calendar.md 5.8): what the banner needs besides words. */

const CALENDAR_TYPES = new Set(["text/calendar", "application/ics"]);

/** True when a message carries a calendar part. */
export function hasInvitation(email: Pick<Email, "attachments">): boolean {
  return email.attachments.some((part) => CALENDAR_TYPES.has(part.type.toLowerCase()));
}

export type InviteTiming =
  | { allDay: true; first: LocalDate; last: LocalDate; from: number; to: number }
  | { allDay: false; from: number; to: number };

/** When an invitation's event happens: instants, and the days for all-day events. */
export function inviteTiming(event: Partial<Pick<CalendarEvent, "start" | "timeZone" | "duration" | "showWithoutTime">>, displayZone: string): InviteTiming | null {
  if (!event.start) return null;
  if (event.showWithoutTime) {
    const first = localDateOf(event.start);
    const last = addDays(first, Math.max(1, parseDuration(event.duration ?? "P1D").days) - 1);
    return { allDay: true, first, last, from: toInstant(midnight(first), displayZone), to: toInstant(midnight(addDays(last, 1)), displayZone) };
  }
  const zone = event.timeZone ?? displayZone;
  return { allDay: false, from: toInstant(event.start, zone), to: toInstant(addDuration(event.start, event.duration ?? "PT0S", zone), zone) };
}

/** The action that matches an answer already given. */
export function answerAction(status: ParticipationStatus | null): InviteAction | null {
  if (status === "accepted") return "accept";
  if (status === "tentative") return "tentative";
  if (status === "declined") return "decline";
  return null;
}

export const CONFLICT_PROPERTIES = ["uid", "title", "status", "freeBusyStatus", "utcStart", "utcEnd", "showWithoutTime"] as const;
export const LATEST_PROPERTIES = ["title", "start", "timeZone", "duration", "showWithoutTime", "locations", "participants", "uid"] as const;
export const CALENDAR_MODULE = "calendar";

/** The answers an attendee gives from the calendar. */
export const ANSWERS = ["accepted", "tentative", "declined"] as const;

/** Adds the query for the user's own events between two instants to a batch; returns the get handle. */
export function addConflictQuery(batch: Batch, accountId: string, from: number, to: number) {
  const query = batch.call("CalendarEvent/query", {
    accountId,
    filter: { after: utcDate(from).slice(0, 19), before: utcDate(to).slice(0, 19) },
    expandRecurrences: true,
    timeZone: "Etc/UTC",
    limit: 50,
  });
  return batch.call("CalendarEvent/get", { accountId, "#ids": query.ref("/ids"), properties: [...CONFLICT_PROPERTIES] });
}
