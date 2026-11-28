/**
 * The calendar subset of JMAP that the RustPost server implements: JMAP for
 * Calendars (draft-ietf-jmap-calendars-35) with JSCalendar 2.0 objects, a
 * slice of RFC 9670 principals, and three RustPost methods. See section 5 of
 * `docs/calendar.md` in the server repository.
 */
import type { Comparator, GetArgs, Id, PatchObject, ResultReference, SetArgs, UTCDate } from "./types.ts";

/** Needed in `using` for `Calendar/*`, `CalendarEvent/*` and `ParticipantIdentity/*`. */
export const CALENDARS_CAPABILITY = "urn:ietf:params:jmap:calendars";
/** Needed in `using` for `Principal/*`. */
export const PRINCIPALS_CAPABILITY = "urn:ietf:params:jmap:principals";
/** Needed in `using` for `FreeBusy/get` and `CalendarInvite/*`. */
export const RUSTPOST_CALENDARS_CAPABILITY = "https://rustpost.org/ns/jmap/calendars";

/** `YYYY-MM-DDTHH:MM:SS` without an offset, read in some time zone. */
export type LocalDateTime = string;
/** ISO 8601 duration as JSCalendar writes it: `PT1H`, `P1D`, `P1DT30M`. */
export type Duration = string;
/** An IANA time zone name. */
export type TimeZoneId = string;

/** `accountCapabilities["urn:ietf:params:jmap:calendars"]`. */
export interface CalendarAccountCapability {
  maxCalendarsPerEvent: number;
  minDateTime: UTCDate;
  maxDateTime: UTCDate;
  maxExpandedQueryDuration: Duration;
  maxParticipantsPerEvent: number;
  mayCreateCalendar: boolean;
}

/** `accountCapabilities["https://rustpost.org/ns/jmap/calendars"]`. */
export interface RustPostCalendarCapability {
  maxFreeBusyDuration: Duration;
  maxFreeBusyAddresses: number;
  /** The CalDAV root, relative to the server's origin. */
  davUrl: string;
}

/** `accountCapabilities["urn:ietf:params:jmap:principals"]`. */
export interface PrincipalsAccountCapability {
  currentUserPrincipalId: Id;
}

/** The draft's eight booleans; the server uses three combinations (owner, write, read). */
export interface CalendarRights {
  mayReadFreeBusy: boolean;
  mayReadItems: boolean;
  mayWriteAll: boolean;
  mayWriteOwn: boolean;
  mayUpdatePrivate: boolean;
  mayRSVP: boolean;
  mayShare: boolean;
  mayDelete: boolean;
}

export interface Calendar {
  id: Id;
  name: string;
  description: string | null;
  /** `#RRGGBB` or null. */
  color: string | null;
  sortOrder: number;
  isSubscribed: boolean;
  isVisible: boolean;
  isDefault: boolean;
  includeInAvailability: "all" | "none";
  defaultAlertsWithTime: null;
  defaultAlertsWithoutTime: null;
  timeZone: TimeZoneId | null;
  /** Principal id to rights; null for a sharee. */
  shareWith: Record<Id, Partial<CalendarRights>> | null;
  myRights: CalendarRights;
}

export type DayOfWeek = "mo" | "tu" | "we" | "th" | "fr" | "sa" | "su";

export interface NDay {
  "@type"?: "NDay";
  day: DayOfWeek;
  nthOfPeriod?: number;
}

export type Frequency = "yearly" | "monthly" | "weekly" | "daily" | "hourly" | "minutely" | "secondly";

/** JSCalendar RecurrenceRule; maps one to one to an iCalendar RRULE. */
export interface RecurrenceRule {
  "@type"?: "RecurrenceRule";
  frequency: Frequency;
  interval?: number;
  rscale?: string;
  skip?: "omit" | "backward" | "forward";
  firstDayOfWeek?: DayOfWeek;
  byDay?: NDay[];
  byMonthDay?: number[];
  byMonth?: string[];
  byYearDay?: number[];
  byWeekNo?: number[];
  byHour?: number[];
  byMinute?: number[];
  bySecond?: number[];
  bySetPosition?: number[];
  count?: number | null;
  /** Local time in the event's zone. */
  until?: LocalDateTime | null;
}

export type ParticipationStatus = "needs-action" | "accepted" | "declined" | "tentative" | "delegated";
export type ParticipantRole = "chair" | "required" | "optional" | "informational";

export interface Participant {
  "@type"?: "Participant";
  name?: string | null;
  email?: string | null;
  /** `mailto:` only. */
  calendarAddress: string;
  kind?: "individual";
  role?: ParticipantRole;
  /** True for the organizer. */
  isOwner?: boolean;
  participationStatus?: ParticipationStatus;
  expectReply?: boolean;
}

export interface OffsetTrigger {
  "@type": "OffsetTrigger";
  /** Signed duration, `-PT15M` is 15 minutes before. */
  offset: string;
  relativeTo?: "start" | "end";
}

export interface AbsoluteTrigger {
  "@type": "AbsoluteTrigger";
  when: UTCDate;
}

export interface Alert {
  "@type"?: "Alert";
  trigger: OffsetTrigger | AbsoluteTrigger;
  action?: "display" | "email";
  acknowledged?: UTCDate | null;
}

export interface Location {
  "@type"?: "Location";
  name: string;
}

export type EventStatus = "confirmed" | "tentative" | "cancelled";

/** A JSCalendar 2.0 Event as the server projects it (section 5.4). */
export interface CalendarEvent {
  "@type": "Event";
  id: Id;
  /** Set on instances of a recurring event. */
  baseEventId: Id | null;
  calendarIds: Record<Id, true>;
  isOrigin: boolean;
  isDraft: boolean;
  uid: string;
  created: UTCDate;
  updated: UTCDate;
  sequence: number;
  title: string;
  description: string;
  descriptionContentType: "text/plain";
  /** All-day: `start` at T00:00:00, no zone, whole days. */
  showWithoutTime: boolean;
  start: LocalDateTime;
  /** Null is floating. */
  timeZone: TimeZoneId | null;
  duration: Duration;
  status: EventStatus;
  freeBusyStatus: "busy" | "free";
  privacy: "public" | "private";
  locations: Record<string, Location> | null;
  recurrenceRule: RecurrenceRule | null;
  /** Keys are recurrence ids; `{excluded: true}` is an exclusion, `{}` an extra date. */
  recurrenceOverrides: Record<LocalDateTime, PatchObject> | null;
  recurrenceId: LocalDateTime | null;
  recurrenceIdTimeZone: TimeZoneId | null;
  organizerCalendarAddress: string | null;
  participants: Record<Id, Participant> | null;
  alerts: Record<Id, Alert> | null;
  useDefaultAlerts: boolean;
  /** Only when asked for. */
  utcStart: UTCDate;
  utcEnd: UTCDate;
  /** Only written by a "this and following" split. */
  relatedTo?: Record<string, { relation: Record<string, true> }> | null;
}

export type CalendarEventProperty = keyof CalendarEvent;

export interface CalendarEventFilter {
  inCalendar?: Id;
  after?: LocalDateTime;
  before?: LocalDateTime;
  uid?: string;
  /** Needs `after` and `before`. */
  text?: string;
}

export interface CalendarEventQueryArgs {
  accountId: Id;
  filter?: CalendarEventFilter;
  sort?: Comparator[];
  position?: number;
  limit?: number;
  calculateTotal?: boolean;
  expandRecurrences?: boolean;
  timeZone?: TimeZoneId;
}

export interface CalendarEventGetArgs extends GetArgs<CalendarEventProperty> {
  timeZone?: TimeZoneId;
  recurrenceOverridesBefore?: UTCDate;
  recurrenceOverridesAfter?: UTCDate;
  reduceParticipants?: boolean;
}

export interface CalendarEventSetArgs extends SetArgs {
  sendSchedulingMessages?: boolean;
}

export interface CalendarSetArgs extends SetArgs {
  onDestroyRemoveEvents?: boolean;
  onSuccessSetIsDefault?: Id | null;
}

/** RFC 9670, the slice of section 5.3. */
export interface Principal {
  id: Id;
  type: "individual";
  name: string;
  email: string;
  description: string | null;
  timeZone: TimeZoneId | null;
  capabilities: Record<string, unknown>;
  accounts: null;
}

export type PrincipalFilter = { email: string } | { text: string };

export interface PrincipalQueryArgs {
  accountId: Id;
  filter: PrincipalFilter;
  position?: number;
  limit?: number;
}

export interface ParticipantIdentity {
  id: Id;
  name: string;
  calendarAddress: string;
  isDefault: boolean;
}

export type BusyStatus = "confirmed" | "tentative" | "unavailable";

export interface BusyPeriod {
  utcStart: UTCDate;
  utcEnd: UTCDate;
  busyStatus: BusyStatus;
}

export interface FreeBusyGetArgs {
  accountId: Id;
  addresses: string[];
  utcStart: UTCDate;
  utcEnd: UTCDate;
  excludeUid?: string;
}

export interface FreeBusyGetResponse {
  accountId: Id;
  utcStart: UTCDate;
  utcEnd: UTCDate;
  /** Keyed by the addresses as given; null when the address is not a local user. */
  list: Record<string, BusyPeriod[] | null>;
}

export type InviteMethod = "request" | "reply" | "cancel" | "other";
export type InviteTrust = "local" | "verified" | "unverified";
export type InviteState = "new" | "current" | "outdated" | "cancelled" | "applied" | "notForMe";
export type InviteAction = "accept" | "tentative" | "decline" | "apply" | "remove";

/** An invitation in an email (section 5.8). */
export interface Invite {
  emailId: Id;
  method: InviteMethod;
  /** The calendar part as a CalendarEvent; `id`, `calendarIds`, `isOrigin`, `isDraft` are null. */
  event: Partial<Omit<CalendarEvent, "id" | "calendarIds" | "isOrigin" | "isDraft">> & {
    id: null;
    calendarIds: null;
    isOrigin: null;
    isDraft: null;
    method?: string;
  };
  trust: InviteTrust;
  state: InviteState;
  calendarEventId: Id | null;
  myParticipationStatus: ParticipationStatus | null;
  reply: { calendarAddress: string; name: string | null; participationStatus: ParticipationStatus; recurrenceId: LocalDateTime | null } | null;
  allowedActions: InviteAction[];
}

export interface CalendarInviteGetArgs {
  accountId: Id;
  emailIds?: Id[];
  "#emailIds"?: ResultReference;
}

export interface CalendarInviteGetResponse {
  accountId: Id;
  list: Invite[];
  notFound: Id[];
}

export interface CalendarInviteActArgs {
  accountId: Id;
  emailId: Id;
  action: InviteAction;
  calendarId?: Id;
}

export interface CalendarInviteActResponse {
  accountId: Id;
  emailId: Id;
  calendarEventId: Id | null;
  invite: Invite;
}
