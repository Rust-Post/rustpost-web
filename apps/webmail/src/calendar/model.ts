import type { Calendar, CalendarAccount, CalendarEvent, Id, Participant, ParticipationStatus, Principal } from "@rustpost/jmap-client";
import { fallbackColor } from "./colors.ts";
import { DAY, addDays, daysBetween, localDateOf, parseDuration, parseUtc, toLocal, type LocalDate } from "./time.ts";

/** A calendar as the module uses it: which account it is in, and how to name it. */
export interface CalendarRef {
  /** `accountId/calendarId`, unique across accounts. */
  key: string;
  accountId: Id;
  calendar: Calendar;
  /** The resolved colour (the calendar's, or a stable fallback). */
  color: string;
  isOwn: boolean;
  /** The owner's display name for shared calendars. */
  ownerName: string;
  /** May create and change events without attendees. */
  writable: boolean;
}

export const calendarKey = (accountId: Id, calendarId: Id) => `${accountId}/${calendarId}`;
export const eventKey = (accountId: Id, eventId: Id) => `${accountId}/${eventId}`;

export function splitKey(key: string): [accountId: Id, id: Id] {
  const index = key.indexOf("/");
  return [key.slice(0, index), key.slice(index + 1)];
}

export function calendarRefs(accounts: CalendarAccount[], calendars: Record<Id, Calendar[]>, owners: Record<Id, Pick<Principal, "name" | "email"> | undefined>): CalendarRef[] {
  return accounts.flatMap((account) =>
    [...(calendars[account.id] ?? [])]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map((calendar) => ({
        key: calendarKey(account.id, calendar.id),
        accountId: account.id,
        calendar,
        color: calendar.color ?? fallbackColor(calendar.id),
        isOwn: account.isPersonal,
        ownerName: owners[account.id]?.name || account.name,
        writable: calendar.myRights.mayWriteAll,
      })),
  );
}

/** One instance as the views place it. */
export interface ViewEvent {
  key: string;
  accountId: Id;
  event: CalendarEvent;
  calendar: CalendarRef;
  /** Instants, ms. */
  start: number;
  end: number;
  allDay: boolean;
  /** Days in the display zone that the event touches: [firstDay, lastDay]. */
  firstDay: LocalDate;
  lastDay: LocalDate;
  /** Shown in the all-day strip (all-day, or 24 hours or longer). */
  inStrip: boolean;
  myStatus: ParticipationStatus | null;
  /** The user is an attendee of someone else's event. */
  isInvitation: boolean;
  isRecurring: boolean;
  /** Private event of another owner: no title, no details. */
  isHidden: boolean;
  /** The user may move, resize and edit it. */
  editable: boolean;
  /** The user may delete it (an attendee's delete declines and removes). */
  deletable: boolean;
}

/** The participant entry of one of the user's addresses, if any. */
export function myParticipant(event: Pick<CalendarEvent, "participants">, addresses: string[]): [Id, Participant] | null {
  const own = new Set(addresses.map((address) => address.toLowerCase()));
  for (const [id, participant] of Object.entries(event.participants ?? {})) {
    const address = (participant.calendarAddress ?? "").replace(/^mailto:/i, "").toLowerCase();
    if (own.has(address) || (participant.email && own.has(participant.email.toLowerCase()))) return [id, participant];
  }
  return null;
}

export function hasAttendees(event: Pick<CalendarEvent, "participants">): boolean {
  return Object.values(event.participants ?? {}).some((participant) => !participant.isOwner);
}

export function attendeeCount(event: Pick<CalendarEvent, "participants">): number {
  return Object.values(event.participants ?? {}).filter((participant) => !participant.isOwner).length;
}

export function toViewEvent(accountId: Id, event: CalendarEvent, calendar: CalendarRef, zone: string, addresses: string[]): ViewEvent {
  const allDay = event.showWithoutTime === true;
  let start: number;
  let end: number;
  let firstDay: LocalDate;
  let lastDay: LocalDate;
  if (allDay) {
    // All-day dates are dates, not instants: place them on their own days.
    firstDay = localDateOf(event.start);
    const days = Math.max(1, parseDuration(event.duration ?? "P1D").days);
    lastDay = addDays(firstDay, days - 1);
    start = event.utcStart ? parseUtc(event.utcStart) : Date.parse(`${firstDay}T00:00:00Z`);
    end = event.utcEnd ? parseUtc(event.utcEnd) : start + days * DAY;
  } else {
    start = parseUtc(event.utcStart);
    end = Math.max(start, parseUtc(event.utcEnd));
    firstDay = localDateOf(toLocal(start, zone));
    // An event that ends at midnight does not touch the next day.
    lastDay = end > start ? localDateOf(toLocal(end - 1, zone)) : firstDay;
  }
  const mine = myParticipant(event, addresses);
  const isOrigin = event.isOrigin !== false;
  const isHidden = event.title === undefined && event.privacy === "private" && !calendar.isOwn;
  const scheduled = hasAttendees(event);
  return {
    key: eventKey(accountId, event.id),
    accountId,
    event,
    calendar,
    start,
    end,
    allDay,
    firstDay,
    lastDay,
    inStrip: allDay || end - start >= DAY,
    myStatus: mine && !mine[1].isOwner ? (mine[1].participationStatus ?? "needs-action") : null,
    isInvitation: !isOrigin && mine !== null && !mine[1].isOwner,
    isRecurring: Boolean(event.baseEventId || event.recurrenceId || event.recurrenceRule),
    isHidden,
    editable: calendar.writable && !isHidden && (calendar.isOwn || (!scheduled && event.privacy !== "private")) && isOrigin,
    deletable: calendar.writable && !isHidden && (calendar.isOwn || (!scheduled && event.privacy !== "private")),
  };
}

/** Number of days an event spans in the strip, clipped to [first, last]. */
export function spanIn(event: Pick<ViewEvent, "firstDay" | "lastDay">, first: LocalDate, last: LocalDate): [start: number, end: number] | null {
  if (event.lastDay < first || event.firstDay > last) return null;
  const start = Math.max(0, daysBetween(first, event.firstDay));
  const end = Math.min(daysBetween(first, last), daysBetween(first, event.lastDay));
  return [start, end];
}

export function eventsOnDay(events: ViewEvent[], day: LocalDate): ViewEvent[] {
  return events.filter((event) => event.firstDay <= day && event.lastDay >= day);
}

export function sortEvents(events: ViewEvent[]): ViewEvent[] {
  return [...events].sort((a, b) => Number(b.inStrip) - Number(a.inStrip) || a.start - b.start || b.end - a.end || (a.event.title ?? "").localeCompare(b.event.title ?? ""));
}
