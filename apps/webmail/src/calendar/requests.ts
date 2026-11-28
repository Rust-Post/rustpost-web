import type { Alert, CalendarEvent, CalendarEventSetArgs, Id, Participant, PatchObject, RecurrenceRule } from "@rustpost/jmap-client";
import {
  addDays,
  addDuration,
  daysBetween,
  durationBetween,
  formatDuration,
  formatLocal,
  fromWallMs,
  localDateOf,
  parseDuration,
  toInstant,
  toLocal,
  wallMs,
  type LocalDateTime,
} from "./time.ts";

/**
 * The CalendarEvent/set requests the webmail sends, built as pure functions
 * so they can be checked against section 5.6 of docs/calendar.md.
 */

export type RecurrenceChoice = "this" | "following" | "all";

/** What an edit, move or delete of an instance needs to know about its series. */
export interface SeriesContext {
  /** The instance (`K<n>~<recurrence id>`), as shown. */
  instance: Pick<CalendarEvent, "id" | "start" | "recurrenceId" | "baseEventId">;
  /** The base event, with every property the editor reads. */
  base: Partial<CalendarEvent> & Pick<CalendarEvent, "id" | "uid" | "start" | "recurrenceRule">;
}

/** Properties that can be overridden on one instance (section 5.6). */
export const INSTANCE_PROPERTIES = new Set(["start", "duration", "title", "description", "locations", "status", "freeBusyStatus", "participants", "alerts"]);

/** Properties a new event or a "this and following" copy carries over. */
const COPIED_PROPERTIES = [
  "calendarIds", "title", "description", "showWithoutTime", "start", "timeZone", "duration", "status", "freeBusyStatus", "privacy",
  "locations", "recurrenceRule", "participants", "alerts",
] as const;

/** True when a patch touches something that only the whole series can change. */
export function touchesSeriesOnly(patch: PatchObject): boolean {
  return Object.keys(patch).some((path) => !INSTANCE_PROPERTIES.has(path.split("/")[0]!));
}

/** "This and following" makes no sense on the first instance: it is "all events" then. */
export function isFirstInstance(context: SeriesContext): boolean {
  return (context.instance.recurrenceId ?? context.instance.start) === context.base.start;
}

/** The choices offered for an instance: never "this and following" on the first one. */
export function recurrenceChoices(context: SeriesContext, patch?: PatchObject): RecurrenceChoice[] {
  const choices: RecurrenceChoice[] = [];
  if (!patch || !touchesSeriesOnly(patch)) choices.push("this");
  if (!isFirstInstance(context) && context.instance.baseEventId) choices.push("following");
  if (context.instance.baseEventId) choices.push("all");
  return choices;
}

/** A local date-time one second before another: the `until` that ends a series just before an instance. */
export function justBefore(local: LocalDateTime): LocalDateTime {
  return formatLocal(fromWallMs(wallMs(local) - 1000));
}

/** Moves a local date-time by the wall-clock difference between two others. */
export function shiftBy(local: LocalDateTime, from: LocalDateTime, to: LocalDateTime): LocalDateTime {
  return formatLocal(fromWallMs(wallMs(local) + wallMs(to) - wallMs(from)));
}

function withoutNulls<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== null && entry !== undefined)) as T;
}

/**
 * The request for an edit (or move, or resize) of a recurring instance.
 * `patch` is what changed, as a patch of the instance. `priorCount` is the
 * number of instances before the chosen one, needed only when the rule has a
 * `count`. `newUid` names the new series of a split.
 */
export function editInstanceRequest(
  choice: RecurrenceChoice,
  context: SeriesContext,
  patch: PatchObject,
  options: { accountId: Id; sendSchedulingMessages: boolean; newUid: string; priorCount?: number },
): CalendarEventSetArgs {
  const { accountId, sendSchedulingMessages } = options;
  const { instance, base } = context;
  if (choice === "this") {
    return { accountId, sendSchedulingMessages, update: { [instance.id]: patch } };
  }
  if (choice === "all" || isFirstInstance(context)) {
    const basePatch: PatchObject = { ...patch };
    if (typeof patch.start === "string") basePatch.start = shiftBy(base.start, instance.start, patch.start);
    return { accountId, sendSchedulingMessages, update: { [base.id]: basePatch } };
  }
  const recurrenceId = instance.recurrenceId ?? instance.start;
  const rule = base.recurrenceRule ?? null;
  const copy: Record<string, unknown> = {};
  for (const property of COPIED_PROPERTIES) {
    const value = base[property as keyof typeof base];
    if (value !== undefined && value !== null) copy[property] = structuredCloneSafe(value);
  }
  const nextRule: RecurrenceRule | null = rule ? withoutNulls({ ...rule }) : null;
  if (nextRule && typeof rule?.count === "number") nextRule.count = Math.max(1, rule.count - (options.priorCount ?? 0));
  // The edits apply on top of the copied series; a moved instance moves the new series.
  const edits = Object.fromEntries(Object.entries(patch).filter(([path]) => !path.includes("/")));
  const created = {
    ...copy,
    ...edits,
    uid: options.newUid,
    start: typeof patch.start === "string" ? patch.start : recurrenceId,
    ...(nextRule ? { recurrenceRule: nextRule } : {}),
    relatedTo: { [base.uid]: { relation: { first: true } } },
  };
  // Keep the series' own exclusions and changes that fall after the split, when the times still match.
  if (base.recurrenceOverrides && (typeof patch.start !== "string" || patch.start === recurrenceId)) {
    const later = Object.fromEntries(Object.entries(base.recurrenceOverrides).filter(([key]) => key > recurrenceId));
    if (Object.keys(later).length > 0) (created as Record<string, unknown>).recurrenceOverrides = later;
  }
  for (const [path, value] of Object.entries(patch)) {
    if (path.includes("/")) applyPath(created as Record<string, unknown>, path, value);
  }
  return {
    accountId,
    sendSchedulingMessages,
    update: { [base.id]: { "recurrenceRule/until": justBefore(recurrenceId), "recurrenceRule/count": null } },
    create: { split: created },
  };
}

/** The request for deleting an instance of a series. */
export function deleteInstanceRequest(choice: RecurrenceChoice, context: SeriesContext, options: { accountId: Id; sendSchedulingMessages: boolean }): CalendarEventSetArgs {
  const { accountId, sendSchedulingMessages } = options;
  if (choice === "this") return { accountId, sendSchedulingMessages, destroy: [context.instance.id] };
  if (choice === "all" || isFirstInstance(context)) return { accountId, sendSchedulingMessages, destroy: [context.base.id] };
  const recurrenceId = context.instance.recurrenceId ?? context.instance.start;
  return {
    accountId,
    sendSchedulingMessages,
    update: { [context.base.id]: { "recurrenceRule/until": justBefore(recurrenceId), "recurrenceRule/count": null } },
  };
}

function structuredCloneSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function applyPath(target: Record<string, unknown>, path: string, value: unknown) {
  const segments = path.split("/");
  let cursor = target;
  for (const segment of segments.slice(0, -1)) {
    if (!cursor[segment] || typeof cursor[segment] !== "object") cursor[segment] = {};
    cursor = cursor[segment] as Record<string, unknown>;
  }
  const last = segments[segments.length - 1]!;
  if (value === null) delete cursor[last];
  else cursor[last] = value;
}

// Moves and resizes --------------------------------------------------------------

/** A new place for an event, in instants (timed) or dates (all-day). */
export type Placement =
  | { allDay: false; start: number; end: number }
  | { allDay: true; firstDay: string; lastDay: string };

/**
 * The patch that puts an event at a new place. Times are written in the
 * event's own zone (floating events in the display zone), so an event made in
 * New York stays a New York event. Moving between the all-day strip and the
 * grid converts it.
 */
export function placementPatch(event: Pick<CalendarEvent, "showWithoutTime" | "timeZone" | "start" | "duration">, placement: Placement, displayZone: string): PatchObject {
  if (placement.allDay) {
    const days = daysBetween(placement.firstDay, placement.lastDay) + 1;
    const patch: PatchObject = { start: `${placement.firstDay}T00:00:00`, duration: formatDuration({ days, ms: 0 }) };
    if (!event.showWithoutTime) Object.assign(patch, { showWithoutTime: true, timeZone: null });
    return patch;
  }
  const zone = event.showWithoutTime ? displayZone : (event.timeZone ?? displayZone);
  const start = toLocal(placement.start, zone);
  const patch: PatchObject = { start };
  const length = placement.end - placement.start;
  const current = event.showWithoutTime ? null : parseDuration(event.duration ?? "PT0S");
  const currentEnd = current ? toInstant(addDuration(event.start, current, zone), zone) - toInstant(event.start, zone) : null;
  if (currentEnd !== length) patch.duration = formatDuration({ days: 0, ms: length });
  if (event.showWithoutTime) Object.assign(patch, { showWithoutTime: false, timeZone: displayZone, duration: formatDuration({ days: 0, ms: length }) });
  return patch;
}

// The editor's model ------------------------------------------------------------

export interface EventDraft {
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  /** Timed: local date-times in `timeZone`. All-day: first and last day at T00:00:00. */
  start: LocalDateTime;
  end: LocalDateTime;
  /** Null keeps a floating event floating. */
  timeZone: string | null;
  recurrenceRule: RecurrenceRule | null;
  calendarKey: string;
  participants: Record<string, Participant> | null;
  alerts: Record<string, Alert> | null;
  freeBusyStatus: "busy" | "free";
  privacy: "public" | "private";
}

export function eventToDraft(event: Partial<CalendarEvent> & Pick<CalendarEvent, "start">, calendarKey: string, displayZone: string): EventDraft {
  const allDay = event.showWithoutTime === true;
  const zone = event.timeZone ?? displayZone;
  const end = allDay
    ? `${addDays(localDateOf(event.start), Math.max(1, parseDuration(event.duration ?? "P1D").days) - 1)}T00:00:00`
    : addDuration(event.start, event.duration ?? "PT0S", zone);
  return {
    title: event.title ?? "",
    description: event.description ?? "",
    location: Object.values(event.locations ?? {})[0]?.name ?? "",
    allDay,
    start: event.start,
    end,
    timeZone: allDay ? null : (event.timeZone ?? null),
    recurrenceRule: event.recurrenceRule ?? null,
    calendarKey,
    participants: event.participants ?? null,
    alerts: event.alerts ?? null,
    freeBusyStatus: event.freeBusyStatus ?? "busy",
    privacy: event.privacy ?? "public",
  };
}

/** The JSCalendar properties a draft stands for. */
export function draftToEvent(draft: EventDraft, displayZone: string): Partial<CalendarEvent> {
  const zone = draft.timeZone ?? displayZone;
  const timing = draft.allDay
    ? {
        showWithoutTime: true,
        start: `${localDateOf(draft.start)}T00:00:00`,
        timeZone: null,
        duration: formatDuration({ days: Math.max(1, daysBetween(localDateOf(draft.start), localDateOf(draft.end)) + 1), ms: 0 }),
      }
    : {
        showWithoutTime: false,
        start: draft.start,
        timeZone: draft.timeZone,
        duration: formatDuration(draft.end > draft.start ? durationBetween(draft.start, draft.end, zone) : { days: 0, ms: 0 }),
      };
  return {
    title: draft.title.trim(),
    description: draft.description,
    locations: draft.location.trim() ? { "1": { name: draft.location.trim() } } : null,
    ...timing,
    recurrenceRule: draft.recurrenceRule,
    participants: draft.participants && Object.values(draft.participants).some((participant) => !participant.isOwner) ? draft.participants : null,
    alerts: draft.alerts && Object.keys(draft.alerts).length > 0 ? draft.alerts : null,
    freeBusyStatus: draft.freeBusyStatus,
    privacy: draft.privacy,
  };
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The top-level properties that differ, as a patch (whole values). */
export function diffEvent(before: Partial<CalendarEvent>, after: Partial<CalendarEvent>): PatchObject {
  const patch: PatchObject = {};
  for (const [key, value] of Object.entries(after)) {
    if (!equal(before[key as keyof CalendarEvent], value)) patch[key] = value ?? null;
  }
  return patch;
}

/** The creation object for a new event. */
export function createEvent(draft: EventDraft, calendarId: Id, displayZone: string, uid?: string): Record<string, unknown> {
  const event = draftToEvent(draft, displayZone);
  const body: Record<string, unknown> = { calendarIds: { [calendarId]: true }, ...(uid ? { uid } : {}) };
  for (const [key, value] of Object.entries(event)) if (value !== null && value !== undefined && value !== "") body[key] = value;
  if (!body.title) body.title = "";
  return body;
}

/** An offset alert: `minutes` before the start (negative is after). */
export function offsetAlert(minutes: number): Alert {
  const sign = minutes > 0 ? "-" : "";
  return { "@type": "Alert", action: "display", trigger: { "@type": "OffsetTrigger", offset: `${sign}${formatDuration({ days: 0, ms: Math.abs(minutes) * 60_000 })}`, relativeTo: "start" } };
}

/** Minutes before the start an alert fires, or null for absolute and end-relative alerts. */
export function alertMinutes(alert: Alert): number | null {
  if (alert.trigger["@type"] !== "OffsetTrigger" || alert.trigger.relativeTo === "end") return null;
  const { days, ms } = parseDuration(alert.trigger.offset);
  return -(days * 24 * 60 + ms / 60_000) || 0;
}

/** The alert map for new events, from the setting. */
export function defaultAlerts(minutes: number | null, allDay: boolean): Record<string, Alert> | null {
  if (allDay || minutes === null) return null;
  return { "1": offsetAlert(minutes) };
}

/** The patch path of one participant's answer. */
export function statusPath(participantId: string): string {
  return `participants/${participantId}/participationStatus`;
}

/** The patch path that grants, changes or revokes one share. */
export function sharePath(principalId: string): string {
  return `shareWith/${principalId}`;
}

/** The organizer entry for a new scheduled event, from one of the user's identities. */
export function organizerParticipant(identity: { name: string; calendarAddress: string }): Participant {
  return { "@type": "Participant", name: identity.name, email: identity.calendarAddress.replace(/^mailto:/i, ""), calendarAddress: identity.calendarAddress, isOwner: true, role: "chair", participationStatus: "accepted" };
}

/** A new required attendee who is asked to answer. */
export function attendeeParticipant(name: string | null, email: string): Participant {
  return { "@type": "Participant", name, email, calendarAddress: `mailto:${email}`, role: "required", participationStatus: "needs-action", expectReply: true };
}
