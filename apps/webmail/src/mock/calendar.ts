import type {
  Alert,
  BusyPeriod,
  Calendar,
  CalendarEvent,
  CalendarRights,
  Email,
  Invite,
  InviteAction,
  Participant,
  ParticipationStatus,
  PatchObject,
  RecurrenceRule,
} from "@rustpost/jmap-client";
import {
  DAY,
  addDays,
  addDuration,
  isValidTimeZone,
  parseLocal,
  parseUtc,
  toInstant,
  utcDate,
  wallMs,
  type LocalDateTime,
} from "../calendar/time.ts";
import {
  ANA,
  CALENDAR_SEEDS,
  DEMO_USER,
  EXTERNAL_PEOPLE,
  USERS,
  defaultSeedZone,
  eventSeeds,
  seedMonday,
  type EventSeed,
  type MockUser,
} from "./calendarData.ts";
import { ACCOUNT_ID, ME } from "./data.ts";
import { occurrences, ruleInstances } from "./recurrence.ts";

/**
 * The calendar half of the mock server: every method of section 5 of
 * docs/calendar.md, answered from memory for the signed-in demo user, with
 * calendars shared by two colleagues (one read-write, one read-only),
 * free/busy of every local user, recurring series with exceptions, and
 * invitations that arrive by mail.
 */

type Json = Record<string, unknown>;
type SetError = { type: string; description?: string; properties?: string[]; existingId?: string };

export const CALENDARS = "urn:ietf:params:jmap:calendars";
export const PRINCIPALS = "urn:ietf:params:jmap:principals";
export const RUSTPOST_CALENDARS = "https://rustpost.org/ns/jmap/calendars";

class Failure extends Error {
  readonly error: SetError;
  constructor(error: SetError) {
    super(error.type);
    this.error = error;
  }
}

const fail = (type: string, properties?: string[], description?: string): never => {
  throw new Failure({ type, ...(properties ? { properties } : {}), ...(description ? { description } : {}) });
};

const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/** First 8 hex characters of a stable hash of the lowercase address (the real server uses SHA-256). */
export function participantId(address: string): string {
  let hash = 0x811c9dc5;
  for (const char of address.toLowerCase().replace(/^mailto:/, "")) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

const RIGHTS: Record<"owner" | "write" | "read", CalendarRights> = {
  owner: { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true, mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true },
  write: { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true, mayUpdatePrivate: true, mayRSVP: true, mayShare: false, mayDelete: false },
  read: { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: false, mayWriteOwn: false, mayUpdatePrivate: false, mayRSVP: false, mayShare: false, mayDelete: false },
};

interface Share {
  access: "read" | "write";
  name: string | null;
  color: string | null;
  sortOrder: number;
  isSubscribed: boolean;
  isVisible: boolean;
}

interface StoredCalendar {
  id: string;
  owner: string;
  name: string;
  description: string | null;
  color: string | null;
  sortOrder: number;
  isDefault: boolean;
  isVisible: boolean;
  availability: "all" | "none";
  timeZone: string | null;
  shares: Map<string, Share>;
}

/** An event as stored: the base event without instance or server-only fields. */
type StoredEvent = Omit<CalendarEvent, "utcStart" | "utcEnd"> & { owner: string };

interface InviteSeed {
  emailId: string;
  method: "request" | "reply" | "cancel" | "other";
  trust: Invite["trust"];
  event: Partial<CalendarEvent>;
  /** For replies: who answered. */
  reply?: { address: string; name: string; status: ParticipationStatus };
}

/** What the mock "sent" for scheduling, for tests and the console. */
export interface SchedulingMessage {
  method: "REQUEST" | "CANCEL" | "REPLY";
  uid: string;
  recipients: string[];
}

export interface MockCalendarOptions {
  now: () => number;
  /** The zone the sample events are written in (the browser's by default). */
  zone?: string;
  /** The role of the mailbox an email is in, for invitations in Junk. */
  mailboxRole: (emailId: string) => string | null;
}

const PRIVATE_FIELDS = new Set([
  "@type", "id", "calendarIds", "uid", "start", "timeZone", "duration", "showWithoutTime", "recurrenceRule", "recurrenceOverrides",
  "status", "freeBusyStatus", "privacy", "utcStart", "utcEnd", "isOrigin", "isDraft", "baseEventId", "recurrenceId", "recurrenceIdTimeZone",
]);
const WRITABLE = new Set([
  "calendarIds", "uid", "title", "description", "showWithoutTime", "start", "timeZone", "duration", "status", "freeBusyStatus", "privacy",
  "locations", "recurrenceRule", "recurrenceOverrides", "participants", "alerts", "isDraft", "relatedTo", "@type", "useDefaultAlerts", "descriptionContentType",
]);
const INSTANCE_WRITABLE = new Set(["start", "duration", "title", "description", "locations", "status", "freeBusyStatus", "participants", "alerts", "excluded"]);
const TIME_FIELDS = new Set(["start", "duration", "timeZone", "recurrenceRule", "recurrenceOverrides", "showWithoutTime", "status"]);

const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;

function applyPatch(target: Json, patch: PatchObject): Json {
  const result = clone(target);
  for (const [path, value] of Object.entries(patch)) {
    const segments = path.split("/").map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
    let cursor: Json = result;
    for (const segment of segments.slice(0, -1)) {
      if (cursor[segment] === null || typeof cursor[segment] !== "object") cursor[segment] = {};
      cursor = cursor[segment] as Json;
    }
    const last = segments[segments.length - 1]!;
    if (value === null) delete cursor[last];
    else cursor[last] = clone(value);
  }
  return result;
}

const compact = (rid: LocalDateTime) => rid.replace(/[-:]/g, "");
const expand = (compactId: string) =>
  `${compactId.slice(0, 4)}-${compactId.slice(4, 6)}-${compactId.slice(6, 8)}T${compactId.slice(9, 11)}:${compactId.slice(11, 13)}:${compactId.slice(13, 15)}`;

function mailto(address: string): string {
  return `mailto:${address.toLowerCase()}`;
}

function addressOf(participant: Participant): string {
  return (participant.calendarAddress ?? "").replace(/^mailto:/i, "").toLowerCase();
}

export class MockCalendar {
  #options: MockCalendarOptions;
  #zone: string;
  #calendars: StoredCalendar[] = [];
  #events: StoredEvent[] = [];
  #invites: InviteSeed[] = [];
  #inviteEmails: Email[] = [];
  #counter = 100;
  #calendarState = new Map<string, number>();
  #eventState = new Map<string, number>();
  /** Scheduling messages the mock would have sent. */
  readonly scheduling: SchedulingMessage[] = [];

  constructor(options: MockCalendarOptions) {
    this.#options = options;
    this.#zone = options.zone ?? defaultSeedZone();
    this.#seed();
  }

  // Session -------------------------------------------------------------------

  /** Accounts the demo user sees: their own, plus one per user who shares with them. */
  sharers(): MockUser[] {
    const owners = new Set(this.#calendars.filter((calendar) => calendar.shares.has(ACCOUNT_ID)).map((calendar) => calendar.owner));
    return USERS.filter((user) => owners.has(user.accountId));
  }

  capability(own: boolean): Json {
    return {
      maxCalendarsPerEvent: 1,
      minDateTime: "1900-01-01T00:00:00Z",
      maxDateTime: "2100-01-01T00:00:00Z",
      maxExpandedQueryDuration: "P366D",
      maxParticipantsPerEvent: 100,
      mayCreateCalendar: own,
    };
  }

  ownCapabilities(): Json {
    return {
      [CALENDARS]: this.capability(true),
      [PRINCIPALS]: { currentUserPrincipalId: `P${ACCOUNT_ID}` },
      [RUSTPOST_CALENDARS]: { maxFreeBusyDuration: "P62D", maxFreeBusyAddresses: 50, davUrl: "/dav/" },
    };
  }

  sharedAccounts(): Record<string, Json> {
    return Object.fromEntries(
      this.sharers().map((user) => {
        const shares = this.#calendars.filter((calendar) => calendar.owner === user.accountId).flatMap((calendar) => calendar.shares.get(ACCOUNT_ID) ?? []);
        return [
          user.accountId,
          { name: user.login, isPersonal: false, isReadOnly: shares.every((share) => share.access === "read"), accountCapabilities: { [CALENDARS]: this.capability(false) } },
        ];
      }),
    );
  }

  /** The invitation emails, for the mail mock to add to its list. */
  emails(): Email[] {
    return this.#inviteEmails;
  }

  handles(name: string): boolean {
    return /^(Calendar|CalendarEvent|Principal|ParticipantIdentity|FreeBusy|CalendarInvite)\//.test(name);
  }

  /** Test hook: every stored event of an account. */
  eventsOf(accountId: string): CalendarEvent[] {
    return this.#events.filter((event) => event.owner === accountId) as unknown as CalendarEvent[];
  }

  calendarsOf(accountId: string): readonly StoredCalendar[] {
    return this.#calendars.filter((calendar) => calendar.owner === accountId);
  }

  call(name: string, args: Json, created: Map<string, string>, using: ReadonlySet<string>): [string, Json][] {
    const needs = name.startsWith("Principal/") ? PRINCIPALS : name.startsWith("FreeBusy/") || name.startsWith("CalendarInvite/") ? RUSTPOST_CALENDARS : CALENDARS;
    if (!using.has(needs)) throw new Error("unknownMethod");
    const accountId = String(args.accountId ?? "");
    const shared = this.sharers().some((user) => user.accountId === accountId);
    if (accountId !== ACCOUNT_ID && !shared) throw new Error("accountNotFound");
    const ownOnly = !name.startsWith("Calendar/") && !name.startsWith("CalendarEvent/") && !name.startsWith("ParticipantIdentity/");
    if (ownOnly && accountId !== ACCOUNT_ID) throw new Error("accountNotSupportedByMethod");
    switch (name) {
      case "Calendar/get":
        return [[name, this.#calendarGet(accountId, args)]];
      case "Calendar/set":
        return [[name, this.#calendarSet(accountId, args, created)]];
      case "CalendarEvent/query":
        return [[name, this.#eventQuery(accountId, args)]];
      case "CalendarEvent/get":
        return [[name, this.#eventGet(accountId, args, created)]];
      case "CalendarEvent/set":
        return [[name, this.#eventSet(accountId, args, created)]];
      case "ParticipantIdentity/get":
        return [[name, this.#identityGet(accountId, args)]];
      case "ParticipantIdentity/set":
        return [[name, { accountId, oldState: "1", newState: "1", notCreated: null, notUpdated: null, notDestroyed: null, created: null, updated: null, destroyed: null }]];
      case "Principal/get":
        return [[name, this.#principalGet(args)]];
      case "Principal/query":
        return [[name, this.#principalQuery(args)]];
      case "FreeBusy/get":
        return [[name, this.#freeBusy(args)]];
      case "CalendarInvite/get":
        return [[name, this.#inviteGet(args)]];
      case "CalendarInvite/act":
        return [[name, this.#inviteAct(args)]];
      case "Calendar/changes":
      case "CalendarEvent/changes":
      case "CalendarEvent/queryChanges":
        throw new Error("cannotCalculateChanges");
      default:
        throw new Error("unknownMethod");
    }
  }

  // Seeds ---------------------------------------------------------------------

  #nextId(prefix: string): string {
    this.#counter++;
    return `${prefix}${this.#counter}`;
  }

  #bump(map: Map<string, number>, accountId: string) {
    map.set(accountId, (map.get(accountId) ?? 1) + 1);
  }

  #seed() {
    const now = this.#options.now();
    const monday = seedMonday(now, this.#zone);
    const keyToId = new Map<string, string>();
    for (const [index, seed] of CALENDAR_SEEDS.entries()) {
      const id = this.#nextId("C");
      keyToId.set(seed.key, id);
      this.#calendars.push({
        id,
        owner: seed.owner.accountId,
        name: seed.name,
        description: seed.description ?? null,
        color: seed.color,
        sortOrder: index,
        isDefault: seed.isDefault ?? false,
        isVisible: true,
        availability: seed.availability ?? "all",
        timeZone: seed.timeZone ?? null,
        shares: new Map(Object.entries(seed.shares ?? {}).map(([grantee, access]) => [grantee, { access, name: null, color: null, sortOrder: 0, isSubscribed: true, isVisible: true }])),
      });
    }
    const stamp = utcDate(now - 7 * DAY);
    for (const seed of eventSeeds()) {
      const calendar = this.#calendars.find((candidate) => candidate.id === keyToId.get(seed.calendar))!;
      this.#events.push(this.#fromSeed(seed, calendar, monday, stamp));
    }
    this.#seedInvites(monday, now);
  }

  #fromSeed(seed: EventSeed, calendar: StoredCalendar, monday: string, stamp: string): StoredEvent {
    const date = addDays(monday, seed.day);
    const allDay = seed.at === null;
    const start = allDay ? `${date}T00:00:00` : `${date}T${seed.at}:00`;
    const zone = allDay ? null : seed.zone === undefined ? this.#zone : seed.zone;
    // An event in another zone keeps its wall-clock time there.
    const participants: Record<string, Participant> | null = seed.organizer
      ? Object.fromEntries([
          [participantId(seed.organizer.email), { "@type": "Participant", name: seed.organizer.name, email: seed.organizer.email, calendarAddress: mailto(seed.organizer.email), kind: "individual", role: "chair", isOwner: true, participationStatus: "accepted" } satisfies Participant],
          ...(seed.attendees ?? [])
            .filter(([user]) => user.email !== seed.organizer!.email)
            .map(([user, status, role]) => [participantId(user.email), { "@type": "Participant", name: user.name, email: user.email, calendarAddress: mailto(user.email), kind: "individual", role: role ?? "required", participationStatus: status ?? "needs-action", expectReply: true } satisfies Participant]),
        ])
      : null;
    const overrides: Record<string, PatchObject> = {};
    for (const exception of seed.exceptions ?? []) {
      const rid = `${addDays(date, exception.day)}${start.slice(10)}`;
      const patch = { ...exception.patch };
      if (typeof patch.start === "string" && patch.start.startsWith("+")) patch.start = `${addDays(date, exception.day)}T${patch.start.slice(1)}:00`;
      overrides[rid] = patch;
    }
    const id = this.#nextId("K");
    return {
      "@type": "Event",
      owner: calendar.owner,
      id,
      baseEventId: null,
      calendarIds: { [calendar.id]: true },
      isOrigin: true,
      isDraft: false,
      uid: seed.uid ?? `${id.toLowerCase()}-${calendar.id.toLowerCase()}@rustpost.test`,
      created: stamp,
      updated: stamp,
      sequence: seed.sequence ?? 0,
      title: seed.title ?? "",
      description: seed.description ?? "",
      descriptionContentType: "text/plain",
      showWithoutTime: allDay,
      start,
      timeZone: zone,
      duration: allDay ? `P${seed.days ?? 1}D` : `PT${Math.floor((seed.minutes ?? 60) / 60) ? `${Math.floor((seed.minutes ?? 60) / 60)}H` : ""}${(seed.minutes ?? 60) % 60 ? `${(seed.minutes ?? 60) % 60}M` : ""}`,
      status: seed.status ?? "confirmed",
      freeBusyStatus: seed.freeBusyStatus ?? "busy",
      privacy: seed.privacy ?? "public",
      locations: seed.locations ?? null,
      recurrenceRule: seed.rule ? { "@type": "RecurrenceRule", ...seed.rule } : null,
      recurrenceOverrides: Object.keys(overrides).length > 0 ? overrides : null,
      recurrenceId: null,
      recurrenceIdTimeZone: null,
      organizerCalendarAddress: seed.organizer ? mailto(seed.organizer.email) : null,
      participants,
      alerts: seed.alerts ?? null,
      useDefaultAlerts: false,
    };
  }

  #seedInvites(monday: string, now: number) {
    const demo = { name: DEMO_USER.name, email: DEMO_USER.login };
    const at = (day: number, time: string) => `${addDays(monday, day)}T${time}:00`;
    const people = (organizer: { name: string; email: string }, attendees: [{ name: string; email: string }, ParticipationStatus][]) =>
      Object.fromEntries([
        [participantId(organizer.email), { "@type": "Participant", name: organizer.name, email: organizer.email, calendarAddress: mailto(organizer.email), isOwner: true, role: "chair", participationStatus: "accepted" }],
        ...attendees.map(([person, status]) => [participantId(person.email), { "@type": "Participant", name: person.name, email: person.email, calendarAddress: mailto(person.email), role: "required", participationStatus: status, expectReply: true }]),
      ]) as Record<string, Participant>;
    const stored = (uid: string) => this.#events.find((event) => event.uid === uid && event.owner === ACCOUNT_ID);
    const fromStored = (uid: string, change: Partial<CalendarEvent> = {}): Partial<CalendarEvent> => {
      return { ...withoutOwner(clone(stored(uid))!), alerts: null, ...change };
    };
    const design = stored(this.#events.find((event) => event.title.startsWith("Design review"))!.uid)!;

    const specs: (InviteSeed & { from: { name: string; email: string }; subject: string; ago: number; junk?: boolean; text: string })[] = [
      {
        emailId: "Ecal01", method: "request", trust: "verified", from: EXTERNAL_PEOPLE.lucia, ago: 50,
        subject: "Invitation: Quarterly planning with Acme Iberia",
        text: "Hola,\n\nOs invito a la planificación trimestral. Traed las cifras de noviembre.\n\nLucía",
        event: {
          uid: "quarterly-planning@acme-iberia.es", title: "Quarterly planning with Acme Iberia", start: at(1, "11:30"), timeZone: "Europe/Madrid", duration: "PT1H",
          showWithoutTime: false, status: "confirmed", freeBusyStatus: "busy", privacy: "public", sequence: 0,
          locations: { "1": { name: "Acme Iberia, Calle Colón 12, Valencia" } }, description: "Planning for Q1 2027.",
          organizerCalendarAddress: mailto(EXTERNAL_PEOPLE.lucia.email),
          participants: people(EXTERNAL_PEOPLE.lucia, [[demo, "needs-action"], [{ name: "Ana López", email: "ana.lopez@acme-iberia.es" }, "accepted"]]),
        },
      },
      {
        emailId: "Ecal02", method: "request", trust: "unverified", from: EXTERNAL_PEOPLE.webinar, ago: 60 * 26,
        subject: "Invitation: Webinar: securing your mail server",
        text: "You are invited to our free webinar. Add it to your calendar with the attached file.",
        event: {
          uid: "webinar-1207@webinar-hub.example", title: "Webinar: securing your mail server", start: at(8, "17:00"), timeZone: "Etc/UTC", duration: "PT45M",
          showWithoutTime: false, status: "confirmed", freeBusyStatus: "busy", privacy: "public", sequence: 0, locations: { "1": { name: "Online" } },
          organizerCalendarAddress: mailto(EXTERNAL_PEOPLE.webinar.email), participants: people(EXTERNAL_PEOPLE.webinar, [[demo, "needs-action"]]),
        },
      },
      {
        emailId: "Ecal03", method: "request", trust: "verified", from: EXTERNAL_PEOPLE.priya, ago: 60 * 24 * 4,
        subject: "Invitation: Quillfern roadmap review",
        text: "Hi! Let's go through the 2027 roadmap together.\n\nPriya",
        event: fromStored("quillfern-roadmap-2026@quillfern-labs.example", { sequence: 0, start: at(4, "11:00"), participants: people(EXTERNAL_PEOPLE.priya, [[demo, "needs-action"], [EXTERNAL_PEOPLE.kenji, "needs-action"]]) }),
      },
      {
        emailId: "Ecal04", method: "request", trust: "verified", from: EXTERNAL_PEOPLE.priya, ago: 60 * 24 * 2,
        subject: "Updated invitation: Quillfern roadmap review",
        text: "Moved one hour later so Kenji can join.\n\nPriya",
        event: fromStored("quillfern-roadmap-2026@quillfern-labs.example"),
      },
      {
        emailId: "Ecal05", method: "cancel", trust: "verified", from: EXTERNAL_PEOPLE.marcoRossi, ago: 95,
        subject: "Cancelled: Brindlemoor sync",
        text: "Sorry, I have to cancel this week's sync. Let's catch up by mail.\n\nMarco",
        event: fromStored("brindlemoor-sync@brindlemoor.example", { status: "cancelled", sequence: 1 }),
      },
      {
        emailId: "Ecal06", method: "reply", trust: "local", from: { name: ANA.name, email: ANA.login }, ago: 60 * 5,
        subject: `Accepted: ${design.title}`,
        text: `${ANA.name} has accepted: ${design.title}`,
        reply: { address: ANA.login, name: ANA.name, status: "accepted" },
        event: { uid: design.uid, title: design.title, start: design.start, timeZone: design.timeZone, duration: design.duration, sequence: 0 },
      },
      {
        emailId: "Ecal07", method: "reply", trust: "unverified", from: EXTERNAL_PEOPLE.daniel, ago: 60 * 3,
        subject: `Tentatively accepted: ${design.title}`,
        text: `${EXTERNAL_PEOPLE.daniel.name} has tentatively accepted: ${design.title}`,
        reply: { address: EXTERNAL_PEOPLE.daniel.email, name: EXTERNAL_PEOPLE.daniel.name, status: "tentative" },
        event: { uid: design.uid, title: design.title, start: design.start, timeZone: design.timeZone, duration: design.duration, sequence: 0 },
      },
      {
        emailId: "Ecal08", method: "request", trust: "local", from: { name: ANA.name, email: ANA.login }, ago: 60 * 20,
        subject: "Invitation: Team offsite planning",
        text: "Let's plan the offsite: venue, agenda and who presents what.\n\nAna",
        event: fromStored("offsite-planning@rustpost.test"),
      },
      {
        emailId: "Ecal10", method: "request", trust: "verified", from: EXTERNAL_PEOPLE.kenji, ago: 60 * 24 * 5,
        subject: "Fwd: Invitation: Wrenhollow architecture review",
        text: "FYI, forwarding this in case you want to listen in. You're not on the list, ask Daniel.\n\nKenji",
        event: {
          uid: "arch-review@wrenhollow.example", title: "Wrenhollow architecture review", start: at(9, "15:00"), timeZone: "Europe/London", duration: "PT1H",
          showWithoutTime: false, status: "confirmed", sequence: 0, organizerCalendarAddress: mailto(EXTERNAL_PEOPLE.daniel.email),
          participants: people(EXTERNAL_PEOPLE.daniel, [[EXTERNAL_PEOPLE.kenji, "needs-action"]]),
        },
      },
      {
        emailId: "Ecal11", method: "cancel", trust: "verified", from: EXTERNAL_PEOPLE.daniel, ago: 60 * 24 * 6,
        subject: "Cancelled: Wrenhollow retro",
        text: "The retro is off this month.\n\nDaniel",
        event: {
          uid: "retro@wrenhollow.example", title: "Wrenhollow retro", start: at(10, "16:00"), timeZone: "Europe/London", duration: "PT1H",
          showWithoutTime: false, status: "cancelled", sequence: 2, organizerCalendarAddress: mailto(EXTERNAL_PEOPLE.daniel.email),
          participants: people(EXTERNAL_PEOPLE.daniel, [[demo, "needs-action"]]),
        },
      },
      {
        emailId: "Ecal09", method: "request", trust: "unverified", from: { name: "VIP Events", email: "vip@exclusive-offers.example" }, ago: 60 * 30, junk: true,
        subject: "Invitation: Exclusive VIP gala – claim your seat",
        text: "You have been selected! Accept now to claim your free seat.",
        event: {
          uid: "vip-gala@exclusive-offers.example", title: "Exclusive VIP gala", start: at(6, "20:00"), timeZone: "Etc/UTC", duration: "PT3H",
          showWithoutTime: false, status: "confirmed", sequence: 0, organizerCalendarAddress: "mailto:vip@exclusive-offers.example",
          participants: people({ name: "VIP Events", email: "vip@exclusive-offers.example" }, [[demo, "needs-action"]]),
        },
      },
    ];
    for (const spec of specs) {
      const { from, subject, ago, junk, text, ...invite } = spec;
      this.#invites.push(invite);
      const receivedAt = new Date(now - ago * 60_000);
      receivedAt.setSeconds(0, 0);
      this.#inviteEmails.push({
        id: spec.emailId,
        blobId: `M${spec.emailId}`,
        threadId: `T${spec.emailId}`,
        mailboxIds: { [junk ? "Mj6k2p" : "Mi1n8x"]: true },
        keywords: ago > 120 ? { $seen: true } : {},
        size: 4200,
        receivedAt: receivedAt.toISOString(),
        messageId: [`${spec.emailId}@mock.rustpost.test`],
        inReplyTo: null,
        references: null,
        sender: null,
        from: [from],
        to: [ME],
        cc: null,
        bcc: null,
        replyTo: null,
        subject,
        sentAt: receivedAt.toISOString(),
        hasAttachment: true,
        preview: text.replace(/\s+/g, " ").slice(0, 256),
        textBody: [{ partId: "1", blobId: `G${spec.emailId}-1`, size: text.length, name: null, type: "text/plain", charset: "utf-8", disposition: null, cid: null }],
        htmlBody: [{ partId: "1", blobId: `G${spec.emailId}-1`, size: text.length, name: null, type: "text/plain", charset: "utf-8", disposition: null, cid: null }],
        attachments: [
          { partId: "2", blobId: "Bics01", size: 1200, name: null, type: "text/calendar", charset: "utf-8", disposition: null, cid: null },
          { partId: "3", blobId: "Bics01", size: 1200, name: "invite.ics", type: "application/ics", charset: null, disposition: "attachment", cid: null },
        ],
        bodyValues: { "1": { value: text, isEncodingProblem: false, isTruncated: false } },
      });
    }
  }

  // Access --------------------------------------------------------------------

  #access(calendar: StoredCalendar): "owner" | "write" | "read" | null {
    if (calendar.owner === ACCOUNT_ID) return "owner";
    return calendar.shares.get(ACCOUNT_ID)?.access ?? null;
  }

  /** Calendars of an account the demo user can see. */
  #visibleCalendars(accountId: string): StoredCalendar[] {
    return this.#calendars.filter((calendar) => calendar.owner === accountId && this.#access(calendar) !== null);
  }

  #calendar(accountId: string, id: string): StoredCalendar {
    return this.#visibleCalendars(accountId).find((calendar) => calendar.id === id) ?? fail("notFound");
  }

  #user(accountId: string): MockUser {
    return USERS.find((user) => user.accountId === accountId)!;
  }

  #projectCalendar(calendar: StoredCalendar): Calendar {
    const access = this.#access(calendar)!;
    const share = calendar.shares.get(ACCOUNT_ID);
    const own = access === "owner";
    return {
      id: calendar.id,
      name: (!own && share?.name) || calendar.name,
      description: calendar.description,
      color: (!own && share?.color) || calendar.color,
      sortOrder: own ? calendar.sortOrder : (share?.sortOrder ?? 0),
      isSubscribed: own ? true : (share?.isSubscribed ?? true),
      isVisible: own ? calendar.isVisible : (share?.isVisible ?? true),
      isDefault: own && calendar.isDefault,
      includeInAvailability: own ? calendar.availability : "none",
      defaultAlertsWithTime: null,
      defaultAlertsWithoutTime: null,
      timeZone: calendar.timeZone,
      shareWith: own
        ? calendar.shares.size > 0
          ? Object.fromEntries([...calendar.shares].map(([grantee, entry]) => [`P${grantee}`, RIGHTS[entry.access]]))
          : null
        : null,
      myRights: own && calendar.isDefault ? { ...RIGHTS.owner, mayDelete: false } : RIGHTS[access],
    };
  }

  // Calendar/get and set ------------------------------------------------------

  #calendarGet(accountId: string, args: Json): Json {
    const all = this.#visibleCalendars(accountId).map((calendar) => this.#projectCalendar(calendar));
    const ids = args.ids as string[] | null | undefined;
    const list = (ids ? all.filter((calendar) => ids.includes(calendar.id)) : all).map((calendar) => pick(calendar, args.properties));
    const notFound = (ids ?? []).filter((id) => !all.some((calendar) => calendar.id === id));
    return { accountId, state: String(this.#calendarState.get(accountId) ?? 1), list, notFound };
  }

  #checkShareWith(calendar: StoredCalendar, grantee: string, value: unknown): Share | null {
    if (value === null) return null;
    const principal = grantee.replace(/^P/, "");
    const user = USERS.find((candidate) => candidate.accountId === principal);
    if (!user) fail("invalidProperties", [`shareWith/${grantee}`], "No such user");
    if (user!.accountId === calendar.owner) fail("invalidProperties", [`shareWith/${grantee}`], "You cannot share with yourself");
    const rights = (value ?? {}) as Partial<CalendarRights>;
    if (rights.mayReadItems !== true || rights.mayShare || rights.mayDelete) fail("invalidProperties", [`shareWith/${grantee}`]);
    const previous = calendar.shares.get(user!.accountId);
    return { access: rights.mayWriteAll ? "write" : "read", name: previous?.name ?? null, color: previous?.color ?? null, sortOrder: previous?.sortOrder ?? 0, isSubscribed: previous?.isSubscribed ?? true, isVisible: previous?.isVisible ?? true };
  }

  #calendarSet(accountId: string, args: Json, created: Map<string, string>): Json {
    const oldState = String(this.#calendarState.get(accountId) ?? 1);
    const out = setResult();
    let changed = false;
    const own = accountId === ACCOUNT_ID;
    for (const [creationId, raw] of Object.entries((args.create ?? {}) as Record<string, Json>)) {
      try {
        if (!own) fail("forbidden", undefined, "Calendars can only be created in your own account");
        const unknown = Object.keys(raw).filter((key) => !["name", "description", "color", "sortOrder", "isVisible", "includeInAvailability", "timeZone", "shareWith"].includes(key));
        if (unknown.length) fail("invalidProperties", unknown);
        if (this.#calendars.filter((calendar) => calendar.owner === ACCOUNT_ID).length >= 100) fail("overQuota");
        const name = checkName(raw.name);
        if (raw.color !== undefined && raw.color !== null && !COLOR.test(String(raw.color))) fail("invalidProperties", ["color"]);
        if (raw.timeZone && !isValidTimeZone(String(raw.timeZone))) fail("invalidProperties", ["timeZone"]);
        if (raw.includeInAvailability !== undefined && !["all", "none"].includes(String(raw.includeInAvailability))) fail("invalidProperties", ["includeInAvailability"]);
        const calendar: StoredCalendar = {
          id: this.#nextId("C"),
          owner: ACCOUNT_ID,
          name,
          description: (raw.description as string | null) ?? null,
          color: raw.color ? String(raw.color).toUpperCase() : null,
          sortOrder: Number(raw.sortOrder ?? 50),
          isDefault: false,
          isVisible: raw.isVisible !== false,
          availability: (raw.includeInAvailability as "all" | "none") ?? "all",
          timeZone: (raw.timeZone as string | null) ?? null,
          shares: new Map(),
        };
        for (const [grantee, rights] of Object.entries((raw.shareWith ?? {}) as Json)) {
          const share = this.#checkShareWith(calendar, grantee, rights);
          if (share) calendar.shares.set(grantee.replace(/^P/, ""), share);
        }
        this.#calendars.push(calendar);
        created.set(creationId, calendar.id);
        const view = this.#projectCalendar(calendar);
        add(out, "created", creationId, { id: calendar.id, isDefault: false, isSubscribed: true, myRights: view.myRights });
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        add(out, "notCreated", creationId, error.error);
      }
    }
    for (const [rawId, patch] of Object.entries((args.update ?? {}) as Record<string, Json>)) {
      try {
        const id = resolveId(rawId, created);
        const calendar = this.#calendar(accountId, id);
        const access = this.#access(calendar)!;
        let sharesChanged = false;
        for (const [path, value] of Object.entries(patch)) {
          const share = calendar.shares.get(ACCOUNT_ID);
          if (access !== "owner") {
            if (!["name", "color", "sortOrder", "isVisible", "isSubscribed"].includes(path)) fail("forbidden", [path], "Only the owner can change this");
            if (path === "name") share!.name = value === null ? null : checkName(value);
            if (path === "color") {
              if (value !== null && !COLOR.test(String(value))) fail("invalidProperties", ["color"]);
              share!.color = value === null ? null : String(value).toUpperCase();
            }
            if (path === "sortOrder") share!.sortOrder = Number(value);
            if (path === "isVisible") share!.isVisible = value === true;
            if (path === "isSubscribed") share!.isSubscribed = value === true;
            continue;
          }
          if (path === "name") calendar.name = checkName(value);
          else if (path === "description") calendar.description = (value as string | null) ?? null;
          else if (path === "color") {
            if (value !== null && !COLOR.test(String(value))) fail("invalidProperties", ["color"]);
            calendar.color = value === null ? null : String(value).toUpperCase();
          } else if (path === "sortOrder") calendar.sortOrder = Number(value);
          else if (path === "isVisible") calendar.isVisible = value === true;
          else if (path === "isSubscribed") {
            if (value !== true) fail("invalidProperties", ["isSubscribed"], "Always true in your own account");
          } else if (path === "includeInAvailability") {
            if (value !== "all" && value !== "none") fail("invalidProperties", [path]);
            calendar.availability = value as "all" | "none";
          } else if (path === "timeZone") {
            if (value !== null && !isValidTimeZone(String(value))) fail("invalidProperties", [path]);
            calendar.timeZone = (value as string | null) ?? null;
          } else if (path === "shareWith") {
            const next = new Map<string, Share>();
            for (const [grantee, rights] of Object.entries((value ?? {}) as Json)) {
              const share = this.#checkShareWith(calendar, grantee, rights);
              if (share) next.set(grantee.replace(/^P/, ""), share);
            }
            if (next.size > 100) fail("invalidProperties", ["shareWith"]);
            calendar.shares = next;
            sharesChanged = true;
          } else if (path.startsWith("shareWith/")) {
            const grantee = path.slice("shareWith/".length);
            const share = this.#checkShareWith(calendar, grantee, value);
            if (share) calendar.shares.set(grantee.replace(/^P/, ""), share);
            else calendar.shares.delete(grantee.replace(/^P/, ""));
            if (calendar.shares.size > 100) fail("invalidProperties", ["shareWith"]);
            sharesChanged = true;
          } else if (path === "defaultAlertsWithTime" || path === "defaultAlertsWithoutTime") {
            fail("invalidProperties", [path]);
          } else {
            fail("invalidProperties", [path]);
          }
        }
        add(out, "updated", rawId, sharesChanged ? { shareWith: this.#projectCalendar(calendar).shareWith } : null);
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        add(out, "notUpdated", rawId, error.error);
      }
    }
    for (const rawId of (args.destroy ?? []) as string[]) {
      try {
        const id = resolveId(rawId, created);
        const calendar = this.#calendar(accountId, id);
        if (this.#access(calendar) !== "owner") fail("forbidden", undefined, "Remove a shared calendar from your list instead");
        if (calendar.isDefault) fail("forbidden", undefined, "The default calendar cannot be deleted");
        const inside = this.#events.filter((event) => event.calendarIds[calendar.id]);
        if (inside.length > 0 && args.onDestroyRemoveEvents !== true) fail("calendarHasEvent");
        this.#events = this.#events.filter((event) => !event.calendarIds[calendar.id]);
        this.#calendars = this.#calendars.filter((candidate) => candidate !== calendar);
        out.destroyed = [...((out.destroyed as string[] | null) ?? []), rawId];
        changed = true;
        if (inside.length > 0) this.#bump(this.#eventState, accountId);
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        add(out, "notDestroyed", rawId, error.error);
      }
    }
    const makeDefault = typeof args.onSuccessSetIsDefault === "string" ? resolveId(args.onSuccessSetIsDefault, created) : null;
    if (makeDefault && own) {
      const target = this.#calendars.find((calendar) => calendar.id === makeDefault && calendar.owner === ACCOUNT_ID);
      if (target) {
        for (const calendar of this.#calendars) if (calendar.owner === ACCOUNT_ID) calendar.isDefault = calendar === target;
        changed = true;
      }
    }
    if (changed) this.#bump(this.#calendarState, accountId);
    return { accountId, oldState, newState: String(this.#calendarState.get(accountId) ?? 1), ...out };
  }

  // Events: reading ------------------------------------------------------------

  #eventCalendar(event: StoredEvent): StoredCalendar {
    return this.#calendars.find((calendar) => calendar.id === Object.keys(event.calendarIds)[0])!;
  }

  #readableEvents(accountId: string): StoredEvent[] {
    const calendars = new Set(this.#visibleCalendars(accountId).map((calendar) => calendar.id));
    return this.#events.filter((event) => event.owner === accountId && calendars.has(Object.keys(event.calendarIds)[0]!));
  }

  #isOrigin(event: Pick<StoredEvent, "organizerCalendarAddress" | "owner">): boolean {
    if (!event.organizerCalendarAddress) return true;
    const organizer = event.organizerCalendarAddress.replace(/^mailto:/i, "").toLowerCase();
    return this.#user(event.owner).addresses.includes(organizer);
  }

  /** The base event as the demo user may see it. */
  #project(event: StoredEvent): CalendarEvent {
    const access = this.#access(this.#eventCalendar(event));
    const projected = { ...withoutOwner(clone(event)), isOrigin: this.#isOrigin(event) } as unknown as CalendarEvent;
    if (access !== "owner") {
      projected.alerts = null;
      if (event.privacy === "private") {
        for (const key of Object.keys(projected)) if (!PRIVATE_FIELDS.has(key)) delete (projected as unknown as Json)[key];
        if (projected.recurrenceOverrides) {
          projected.recurrenceOverrides = Object.fromEntries(
            Object.entries(projected.recurrenceOverrides).map(([key, patch]) => [key, Object.fromEntries(Object.entries(patch).filter(([field]) => ["excluded", "start", "duration"].includes(field)))]),
          );
        }
      }
    }
    return projected;
  }

  #zoneFor(event: Pick<CalendarEvent, "timeZone">, fallback: string | undefined): string {
    return event.timeZone ?? fallback ?? "Etc/UTC";
  }

  /** One instance (or the event itself) with its instants. */
  #instance(event: StoredEvent, recurrenceId: string | null, patch: PatchObject | null, timeZone: string | undefined): CalendarEvent {
    const base = this.#project(event);
    let instance: CalendarEvent = base;
    if (recurrenceId) {
      const merged = applyPatch(base as unknown as Json, { start: recurrenceId, ...(patch ?? {}) }) as unknown as CalendarEvent;
      instance = {
        ...merged,
        id: `${event.id}~${compact(recurrenceId)}`,
        baseEventId: event.id,
        recurrenceId,
        recurrenceIdTimeZone: event.timeZone,
        recurrenceRule: null,
        recurrenceOverrides: null,
      };
      if (base.privacy === "private" && this.#access(this.#eventCalendar(event)) !== "owner") {
        for (const key of Object.keys(instance)) if (!PRIVATE_FIELDS.has(key)) delete (instance as unknown as Json)[key];
      }
    }
    const zone = this.#zoneFor(instance, timeZone);
    const startMs = toInstant(instance.start, zone);
    const end = addDuration(instance.start, instance.duration ?? "PT0S", zone);
    return { ...instance, utcStart: utcDate(startMs), utcEnd: utcDate(toInstant(end, zone)) };
  }

  /** Instances of an event that overlap [from, to). */
  #instances(event: StoredEvent, from: number, to: number, timeZone: string | undefined): CalendarEvent[] {
    if (!event.recurrenceRule && !event.recurrenceOverrides) {
      const single = this.#instance(event, null, null, timeZone);
      return overlaps(single, from, to) ? [single] : [];
    }
    const untilWall = to + 14 * 3_600_000 + 2 * DAY;
    // Wall-clock window, widened so zone offsets cannot hide an instance.
    return occurrences(event.start, event.recurrenceRule, event.recurrenceOverrides, untilWall)
      .filter((occurrence) => wallMs(occurrence.recurrenceId) < untilWall)
      .map((occurrence) => this.#instance(event, occurrence.recurrenceId, occurrence.patch, timeZone))
      .filter((instance) => overlaps(instance, from, to));
  }

  #eventQuery(accountId: string, args: Json): Json {
    const filter = (args.filter ?? {}) as Json;
    const unknown = Object.keys(filter).filter((key) => !["inCalendar", "after", "before", "uid", "text"].includes(key));
    if (unknown.length || "operator" in filter) throw new Error("unsupportedFilter");
    const timeZone = typeof args.timeZone === "string" ? args.timeZone : "Etc/UTC";
    if (!isValidTimeZone(timeZone)) throw new Error("invalidArguments");
    if (filter.text !== undefined && (!filter.after || !filter.before)) throw new Error("unsupportedFilter");
    const sort = args.sort as { property: string; isAscending?: boolean }[] | undefined;
    if (sort && sort.some((comparator) => !["start", "uid"].includes(comparator.property))) throw new Error("unsupportedSort");
    const after = typeof filter.after === "string" ? toInstant(filter.after, timeZone) : -Infinity;
    const before = typeof filter.before === "string" ? toInstant(filter.before, timeZone) : Infinity;
    if (args.expandRecurrences === true) {
      if (!filter.after || !filter.before) throw new Error("invalidArguments");
      if (before - after > 366 * DAY) throw new Error("expandDurationTooLarge");
    }
    const text = typeof filter.text === "string" ? filter.text.toLocaleLowerCase() : null;
    let events = this.#readableEvents(accountId);
    if (typeof filter.inCalendar === "string") events = events.filter((event) => event.calendarIds[filter.inCalendar as string]);
    if (typeof filter.uid === "string") events = events.filter((event) => event.uid === filter.uid);
    const rows: { id: string; start: number; uid: string }[] = [];
    const finite = (value: number, fallback: number) => (Number.isFinite(value) ? value : fallback);
    for (const event of events) {
      const projected = this.#project(event);
      const matchesText = (candidate: CalendarEvent) =>
        !text || [candidate.title, candidate.description, ...Object.values(candidate.locations ?? {}).map((location) => location.name)].some((field) => field?.toLocaleLowerCase().includes(text));
      if (args.expandRecurrences === true) {
        for (const instance of this.#instances(event, after, before, timeZone)) {
          if (matchesText(instance)) rows.push({ id: instance.id, start: parseUtc(instance.utcStart), uid: event.uid });
        }
      } else {
        const instances = this.#instances(event, finite(after, Date.UTC(1900, 0, 1)), finite(before, Date.UTC(2100, 0, 1)), timeZone);
        if (instances.length > 0 && (!text || instances.some(matchesText)) && (!text || projected.title !== undefined)) {
          rows.push({ id: event.id, start: parseUtc(instances[0]!.utcStart), uid: event.uid });
        }
      }
    }
    const byUid = sort?.[0]?.property === "uid";
    const ascending = sort?.[0]?.isAscending !== false;
    rows.sort((a, b) => (byUid ? a.uid.localeCompare(b.uid) : a.start - b.start || a.id.localeCompare(b.id)) * (ascending ? 1 : -1));
    if (rows.length > 10_000) throw new Error("requestTooLarge");
    const position = Math.max(0, Number(args.position ?? 0));
    const limit = Math.min(500, Number(args.limit ?? 500));
    return {
      accountId,
      queryState: String(this.#eventState.get(accountId) ?? 1),
      canCalculateChanges: false,
      position,
      ids: rows.slice(position, position + limit).map((row) => row.id),
      ...(args.calculateTotal ? { total: rows.length } : {}),
    };
  }

  #findEvent(accountId: string, id: string): { event: StoredEvent; recurrenceId: string | null } {
    const [baseId, rid] = id.split("~");
    const event = this.#readableEvents(accountId).find((candidate) => candidate.id === baseId) ?? fail("notFound");
    if (!rid) return { event: event!, recurrenceId: null };
    const recurrenceId = expand(rid);
    const known = Object.prototype.hasOwnProperty.call(event!.recurrenceOverrides ?? {}, recurrenceId)
      ? event!.recurrenceOverrides![recurrenceId]!.excluded !== true
      : event!.recurrenceRule
        ? ruleInstances(event!.start, event!.recurrenceRule, wallMs(recurrenceId) + 1, 100_000).includes(recurrenceId)
        : false;
    if (!known) fail("notFound");
    return { event: event!, recurrenceId };
  }

  #eventGet(accountId: string, args: Json, created: Map<string, string>): Json {
    const properties = args.properties as string[] | null | undefined;
    if (properties?.some((property) => property === "utcStart" || property === "utcEnd") && properties.includes("recurrenceOverrides")) throw new Error("invalidArguments");
    const timeZone = typeof args.timeZone === "string" ? args.timeZone : undefined;
    const ids = (args.ids as string[] | null | undefined) ?? this.#readableEvents(accountId).map((event) => event.id);
    if (ids.length > 500) throw new Error("requestTooLarge");
    const list: Json[] = [];
    const notFound: string[] = [];
    for (const rawId of ids) {
      try {
        const { event, recurrenceId } = this.#findEvent(accountId, resolveId(rawId, created));
        const instance = this.#instance(event, recurrenceId, recurrenceId ? (event.recurrenceOverrides?.[recurrenceId] ?? null) : null, timeZone);
        const full = properties ? instance : (omit(instance, ["utcStart", "utcEnd"]) as unknown as CalendarEvent);
        list.push(pick(full, properties));
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        notFound.push(rawId);
      }
    }
    return { accountId, state: String(this.#eventState.get(accountId) ?? 1), list, notFound };
  }

  // Events: writing -------------------------------------------------------------

  #writable(calendar: StoredCalendar) {
    const access = this.#access(calendar);
    if (access === "read") fail("forbidden", undefined, "This calendar is read-only");
    if (access === null) fail("notFound");
    return access;
  }

  /** The addresses the viewer may organize from: their own (in a shared account too). */
  #ownAddresses(accountId: string): string[] {
    return accountId === ACCOUNT_ID ? DEMO_USER.addresses : this.#user(accountId).addresses;
  }

  /** Validates and normalises participants; returns them keyed by participant id. */
  #participants(accountId: string, value: unknown, existing: StoredEvent | null): Record<string, Participant> | null {
    if (value === null || value === undefined) return null;
    if (typeof value !== "object") fail("invalidProperties", ["participants"]);
    const entries = Object.values(value as Record<string, Participant>);
    if (entries.length === 0) return null;
    if (entries.length > 100) fail("invalidProperties", ["participants"], "At most 100 participants");
    const owners = entries.filter((participant) => participant.isOwner);
    if (owners.length !== 1) fail("invalidProperties", ["participants"], "Exactly one participant must be the owner");
    const seen = new Set<string>();
    const result: Record<string, Participant> = {};
    for (const participant of entries) {
      if (!/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(participant.calendarAddress ?? "")) fail("invalidProperties", ["participants"], "Every participant needs a mailto: address");
      const address = addressOf(participant);
      if (seen.has(address)) fail("invalidProperties", ["participants"], "An address appears twice");
      seen.add(address);
      const before = existing?.participants?.[participantId(address)];
      result[participantId(address)] = {
        "@type": "Participant",
        name: participant.name ?? null,
        email: participant.email ?? address,
        calendarAddress: mailto(address),
        kind: "individual",
        role: participant.role ?? (participant.isOwner ? "chair" : "required"),
        ...(participant.isOwner ? { isOwner: true } : {}),
        participationStatus: participant.participationStatus ?? before?.participationStatus ?? (participant.isOwner ? "accepted" : "needs-action"),
        ...(participant.isOwner ? {} : { expectReply: participant.expectReply ?? true }),
      };
    }
    const owner = owners[0]!;
    if (!existing && !this.#ownAddresses(accountId).includes(addressOf(owner))) fail("invalidProperties", ["participants"], "The owner must be one of your addresses");
    return result;
  }

  #alerts(value: unknown): Record<string, Alert> | null {
    if (value === null || value === undefined) return null;
    const result: Record<string, Alert> = {};
    for (const [key, alert] of Object.entries(value as Record<string, Alert>)) {
      const trigger = alert.trigger;
      if (!trigger || (trigger["@type"] !== "OffsetTrigger" && trigger["@type"] !== "AbsoluteTrigger")) fail("invalidProperties", [`alerts/${key}`]);
      if (alert.action && alert.action !== "display") fail("invalidProperties", [`alerts/${key}/action`]);
      const id = /^[0-9a-f]{8}-/.test(key) ? key : `${participantId(`${key}-${JSON.stringify(trigger)}`)}-a${Object.keys(result).length + 1}`;
      result[id] = {
        "@type": "Alert",
        action: "display",
        trigger: trigger["@type"] === "OffsetTrigger" ? { "@type": "OffsetTrigger", offset: trigger.offset, relativeTo: trigger.relativeTo ?? "start" } : trigger,
        ...(alert.acknowledged ? { acknowledged: alert.acknowledged } : {}),
      };
    }
    return Object.keys(result).length > 0 ? result : null;
  }

  #validate(event: StoredEvent) {
    if (!LOCAL_DATE_TIME.test(event.start ?? "")) fail("invalidProperties", ["start"]);
    if (event.timeZone !== null && !isValidTimeZone(event.timeZone)) fail("invalidProperties", ["timeZone"]);
    try {
      addDuration(event.start, event.duration, "Etc/UTC");
    } catch {
      fail("invalidProperties", ["duration"]);
    }
    if (event.showWithoutTime && (!event.start.endsWith("T00:00:00") || event.timeZone !== null || !/^P\d+D$/.test(event.duration))) {
      fail("invalidProperties", ["showWithoutTime"], "All-day events start at midnight, have no time zone and last whole days");
    }
    if (event.isDraft) fail("invalidProperties", ["isDraft"]);
    if ((event.title ?? "").length > 1024) fail("invalidProperties", ["title"]);
    if ((event.description ?? "").length > 32_768) fail("invalidProperties", ["description"]);
    if (!["confirmed", "tentative", "cancelled"].includes(event.status)) fail("invalidProperties", ["status"]);
    if (!["busy", "free"].includes(event.freeBusyStatus)) fail("invalidProperties", ["freeBusyStatus"]);
    if (!["public", "private"].includes(event.privacy)) fail("invalidProperties", ["privacy"]);
    if (event.locations && (Object.keys(event.locations).length > 1 || (Object.keys(event.locations)[0] ?? "1") !== "1")) fail("invalidProperties", ["locations"]);
    if (event.recurrenceRule?.rscale && event.recurrenceRule.rscale !== "gregorian") fail("invalidProperties", ["recurrenceRule"]);
    const year = parseLocal(event.start).year;
    if (year < 1900 || year >= 2100) fail("invalidProperties", ["start"]);
  }

  #schedule(method: SchedulingMessage["method"], event: StoredEvent, recipients: string[]) {
    const own = this.#ownAddresses(event.owner);
    const list = recipients.filter((address) => !own.includes(address));
    if (list.length > 0) this.scheduling.push({ method, uid: event.uid, recipients: list });
  }

  #attendees(event: Pick<StoredEvent, "participants">): string[] {
    return Object.values(event.participants ?? {})
      .filter((participant) => !participant.isOwner)
      .map(addressOf);
  }

  #eventSet(accountId: string, args: Json, created: Map<string, string>): Json {
    const oldState = String(this.#eventState.get(accountId) ?? 1);
    const send = args.sendSchedulingMessages === true;
    const out = setResult();
    let changed = false;
    const touched = new Set<string>();

    for (const [creationId, raw] of Object.entries((args.create ?? {}) as Record<string, Json>)) {
      try {
        const unknown = Object.keys(raw).filter((key) => !WRITABLE.has(key));
        if (unknown.length) fail("invalidProperties", unknown);
        const calendarIds = Object.keys((raw.calendarIds ?? {}) as Json);
        if (calendarIds.length !== 1) fail("invalidProperties", ["calendarIds"]);
        const calendar = this.#calendar(accountId, resolveId(calendarIds[0]!, created));
        const access = this.#writable(calendar);
        if (typeof raw.start !== "string") fail("invalidProperties", ["start"]);
        const uid = typeof raw.uid === "string" && raw.uid ? raw.uid : crypto.randomUUID();
        const existing = this.#events.find((event) => event.owner === accountId && event.uid === uid);
        if (existing) throw new Failure({ type: "alreadyExists", existingId: existing.id });
        if (access !== "owner" && raw.participants && Object.keys(raw.participants).length > 0) fail("forbidden", ["participants"], "Events with attendees cannot be created in a shared calendar");
        const participants = this.#participants(accountId, raw.participants, null);
        if (raw.relatedTo !== undefined && raw.relatedTo !== null) {
          const relations = Object.values(raw.relatedTo as Json);
          if (relations.length !== 1 || JSON.stringify((relations[0] as Json).relation) !== JSON.stringify({ first: true })) fail("invalidProperties", ["relatedTo"]);
        }
        const stamp = utcDate(this.#options.now());
        const event: StoredEvent = {
          "@type": "Event",
          owner: accountId,
          id: this.#nextId("K"),
          baseEventId: null,
          calendarIds: { [calendar.id]: true },
          isOrigin: true,
          isDraft: raw.isDraft === true,
          uid,
          created: stamp,
          updated: stamp,
          sequence: 0,
          title: typeof raw.title === "string" ? raw.title : "",
          description: typeof raw.description === "string" ? raw.description : "",
          descriptionContentType: "text/plain",
          showWithoutTime: raw.showWithoutTime === true,
          start: raw.start as string,
          timeZone: (raw.timeZone as string | null | undefined) ?? null,
          duration: typeof raw.duration === "string" ? raw.duration : "PT0S",
          status: (raw.status as CalendarEvent["status"]) ?? "confirmed",
          freeBusyStatus: (raw.freeBusyStatus as CalendarEvent["freeBusyStatus"]) ?? "busy",
          privacy: (raw.privacy as CalendarEvent["privacy"]) ?? "public",
          locations: (raw.locations as CalendarEvent["locations"]) ?? null,
          recurrenceRule: (raw.recurrenceRule as RecurrenceRule | null) ?? null,
          recurrenceOverrides: (raw.recurrenceOverrides as Record<string, PatchObject> | null) ?? null,
          recurrenceId: null,
          recurrenceIdTimeZone: null,
          organizerCalendarAddress: participants ? Object.values(participants).find((participant) => participant.isOwner)!.calendarAddress : null,
          participants,
          alerts: access === "owner" ? this.#alerts(raw.alerts) : null,
          useDefaultAlerts: false,
          ...(raw.relatedTo ? { relatedTo: raw.relatedTo as StoredEvent["relatedTo"] } : {}),
        };
        if (event.privacy === "private" && access !== "owner") fail("forbidden", ["privacy"], "Private events cannot be created in a shared calendar");
        this.#validate(event);
        if (this.#events.filter((candidate) => candidate.calendarIds[calendar.id]).length >= 50_000) fail("overQuota");
        this.#events.push(event);
        created.set(creationId, event.id);
        if (send && participants) this.#schedule("REQUEST", event, this.#attendees(event));
        add(out, "created", creationId, {
          id: event.id,
          uid: event.uid,
          "@type": "Event",
          isOrigin: true,
          isDraft: false,
          useDefaultAlerts: false,
          sequence: 0,
          created: stamp,
          updated: stamp,
          ...(participants ? { organizerCalendarAddress: event.organizerCalendarAddress, participants } : {}),
          ...(event.alerts ? { alerts: event.alerts } : {}),
        });
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        add(out, "notCreated", creationId, error.error);
      }
    }

    for (const [rawId, patch] of Object.entries((args.update ?? {}) as Record<string, PatchObject>)) {
      try {
        const id = resolveId(rawId, created);
        const { event, recurrenceId } = this.#findEvent(accountId, id);
        if (touched.has(event.id)) throw new Failure({ type: "invalidArguments", description: "The base event and one of its instances cannot change in one request" });
        touched.add(event.id);
        const calendar = this.#eventCalendar(event);
        const access = this.#writable(calendar);
        const origin = this.#isOrigin(event);
        const ownIds = new Set(this.#ownAddresses(accountId).map(participantId));
        const paths = Object.keys(patch);
        if (!origin) {
          const allowed = (path: string) => {
            const inner = path.replace(/^recurrenceOverrides\/[^/]+\/?/, "");
            if (inner === "" && path.startsWith("recurrenceOverrides/")) return true;
            const match = /^participants\/([^/]+)\/(participationStatus|expectReply)$/.exec(inner);
            return Boolean(match && ownIds.has(match[1]!)) || inner === "freeBusyStatus" || inner === "calendarIds" || inner.startsWith("calendarIds/") || inner === "alerts" || inner.startsWith("alerts/");
          };
          if (!paths.every(allowed)) fail("forbidden", undefined, "Only the organizer can change this event");
        }
        if (access !== "owner") {
          if (event.participants && Object.keys(event.participants).length > 0) fail("forbidden", undefined, "Events with attendees in a shared calendar can only be changed by the owner");
          if (event.privacy === "private") fail("forbidden", undefined, "Private events can only be changed by the owner");
          if (paths.some((path) => path.startsWith("participants"))) fail("forbidden", ["participants"]);
        }
        let next: StoredEvent;
        if (recurrenceId) {
          const bad = paths.filter((path) => !INSTANCE_WRITABLE.has(path.split("/")[0]!));
          if (bad.length) fail("invalidProperties", bad);
          const overrides = { ...(event.recurrenceOverrides ?? {}) };
          overrides[recurrenceId] = { ...(overrides[recurrenceId] ?? {}), ...clone(patch) };
          next = { ...clone(event), recurrenceOverrides: overrides };
        } else {
          const bad = paths.filter((path) => !WRITABLE.has(path.split("/")[0]!) || path === "uid" || path.startsWith("relatedTo"));
          if (bad.length) fail("invalidProperties", bad);
          next = { ...(applyPatch(event as unknown as Json, patch) as unknown as StoredEvent), owner: event.owner, id: event.id, uid: event.uid };
          if (paths.some((path) => path.startsWith("participants"))) {
            next.participants = this.#participants(accountId, next.participants, event);
            next.organizerCalendarAddress = next.participants ? Object.values(next.participants).find((participant) => participant.isOwner)!.calendarAddress : null;
          }
          if (paths.some((path) => path.startsWith("alerts"))) next.alerts = access === "owner" ? this.#alerts(next.alerts) : event.alerts;
          if (paths.some((path) => path.startsWith("calendarIds"))) {
            const target = Object.keys(next.calendarIds);
            if (target.length !== 1) fail("invalidProperties", ["calendarIds"]);
            this.#writable(this.#calendar(accountId, target[0]!));
          }
          // A shorter series drops the overrides after its new end.
          if (next.recurrenceRule?.until && next.recurrenceOverrides) {
            const until = next.recurrenceRule.until;
            next.recurrenceOverrides = Object.fromEntries(Object.entries(next.recurrenceOverrides).filter(([key]) => key <= until));
          }
          if (next.recurrenceRule && next.recurrenceRule.count === null) delete next.recurrenceRule.count;
          if (next.recurrenceRule && next.recurrenceRule.until === null) delete next.recurrenceRule.until;
        }
        this.#validate(next);
        const timeChanged = paths.some((path) => TIME_FIELDS.has(path.split("/")[0]!) || recurrenceId !== null && ["start", "duration", "status"].includes(path));
        if (origin && next.participants && timeChanged) {
          next.sequence = event.sequence + 1;
          for (const [key, participant] of Object.entries(next.participants)) {
            if (!participant.isOwner && next.status !== "cancelled") next.participants[key] = { ...participant, participationStatus: "needs-action" };
          }
        }
        next.updated = utcDate(this.#options.now());
        this.#events = this.#events.map((candidate) => (candidate === event ? next : candidate));
        if (send && next.participants) {
          if (origin) {
            const removed = this.#attendees(event).filter((address) => !this.#attendees(next).includes(address));
            if (removed.length) this.#schedule("CANCEL", next, removed);
            this.#schedule(next.status === "cancelled" ? "CANCEL" : "REQUEST", next, this.#attendees(next));
          } else if (paths.some((path) => path.includes("participationStatus"))) {
            this.#schedule("REPLY", next, [addressOf(Object.values(next.participants).find((participant) => participant.isOwner)!)]);
          }
        }
        const answer: Json = {};
        if (paths.some((path) => path.startsWith("participants")) && next.participants) answer.participants = next.participants;
        if (paths.some((path) => path.startsWith("alerts"))) answer.alerts = next.alerts;
        if (next.sequence !== event.sequence) answer.sequence = next.sequence;
        add(out, "updated", rawId, Object.keys(answer).length ? answer : null);
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        add(out, "notUpdated", rawId, error.error);
      }
    }

    for (const rawId of (args.destroy ?? []) as string[]) {
      try {
        const id = resolveId(rawId, created);
        const { event, recurrenceId } = this.#findEvent(accountId, id);
        const calendar = this.#eventCalendar(event);
        const access = this.#writable(calendar);
        if (access !== "owner" && event.participants && Object.keys(event.participants).length > 0) fail("forbidden", undefined, "Events with attendees in a shared calendar can only be deleted by the owner");
        if (access !== "owner" && event.privacy === "private") fail("forbidden", undefined, "Private events can only be deleted by the owner");
        const origin = this.#isOrigin(event);
        if (recurrenceId) {
          const overrides = { ...(event.recurrenceOverrides ?? {}), [recurrenceId]: { excluded: true } };
          const next = { ...clone(event), recurrenceOverrides: overrides };
          const finite = next.recurrenceRule ? next.recurrenceRule.count || next.recurrenceRule.until : true;
          const left = finite ? occurrences(next.start, next.recurrenceRule, overrides, Date.UTC(2100, 0, 1)).length : 1;
          this.#events = left > 0 ? this.#events.map((candidate) => (candidate === event ? next : candidate)) : this.#events.filter((candidate) => candidate !== event);
          if (send && origin && event.participants) this.#schedule("CANCEL", event, this.#attendees(event));
        } else {
          this.#events = this.#events.filter((candidate) => candidate !== event);
          if (send && event.participants) {
            if (origin) this.#schedule("CANCEL", event, this.#attendees(event));
            else if (event.status !== "cancelled") this.#schedule("REPLY", event, [addressOf(Object.values(event.participants).find((participant) => participant.isOwner)!)]);
          }
        }
        out.destroyed = [...((out.destroyed as string[] | null) ?? []), rawId];
        changed = true;
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        add(out, "notDestroyed", rawId, error.error);
      }
    }
    if (changed) this.#bump(this.#eventState, accountId);
    return { accountId, oldState, newState: String(this.#eventState.get(accountId) ?? 1), ...out };
  }

  // Identities and principals ---------------------------------------------------

  #identityGet(accountId: string, args: Json): Json {
    const list = DEMO_USER.addresses.map((address, index) => ({
      id: `Q${participantId(address)}`,
      name: index === 0 ? DEMO_USER.name : "RustPost Support",
      calendarAddress: mailto(address),
      isDefault: index === 0,
    }));
    const ids = args.ids as string[] | null | undefined;
    return { accountId, state: "1", list: ids ? list.filter((identity) => ids.includes(identity.id)) : list, notFound: (ids ?? []).filter((id) => !list.some((identity) => identity.id === id)) };
  }

  #principal(user: MockUser): Json {
    return {
      id: `P${user.accountId}`,
      type: "individual",
      name: user.name,
      email: user.login,
      description: null,
      timeZone: null,
      capabilities: { [CALENDARS]: { accountId: null, mayGetAvailability: true, mayShareWith: true, calendarAddress: mailto(user.login) } },
      accounts: null,
    };
  }

  #principalGet(args: Json): Json {
    if (!Array.isArray(args.ids)) throw new Error("invalidArguments");
    const ids = args.ids as string[];
    const list = USERS.filter((user) => ids.includes(`P${user.accountId}`)).map((user) => pick(this.#principal(user), args.properties));
    return { accountId: ACCOUNT_ID, state: "1", list, notFound: ids.filter((id) => !USERS.some((user) => `P${user.accountId}` === id)) };
  }

  #principalQuery(args: Json): Json {
    const filter = (args.filter ?? {}) as Json;
    if (args.sort !== undefined) throw new Error("unsupportedSort");
    const keys = Object.keys(filter);
    if (keys.length !== 1 || !["email", "text"].includes(keys[0]!)) throw new Error("unsupportedFilter");
    let users: MockUser[];
    if (typeof filter.email === "string") {
      const email = filter.email.toLowerCase();
      users = USERS.filter((user) => user.addresses.includes(email));
    } else {
      const text = String(filter.text ?? "").toLocaleLowerCase();
      if (text.length < 2) throw new Error("invalidArguments");
      users = USERS.filter((user) => [user.name, ...user.addresses].some((value) => value.toLocaleLowerCase().includes(text)));
    }
    users.sort((a, b) => a.name.localeCompare(b.name));
    const limit = Math.min(20, Number(args.limit ?? 20));
    const position = Math.max(0, Number(args.position ?? 0));
    return { accountId: ACCOUNT_ID, queryState: "1", canCalculateChanges: false, position, ids: users.slice(position, position + limit).map((user) => `P${user.accountId}`) };
  }

  // Free/busy -------------------------------------------------------------------

  #freeBusy(args: Json): Json {
    const addresses = args.addresses;
    if (!Array.isArray(addresses) || addresses.length === 0 || addresses.length > 50) throw new Error("invalidArguments");
    const from = parseUtc(String(args.utcStart ?? ""));
    const to = parseUtc(String(args.utcEnd ?? ""));
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) throw new Error("invalidArguments");
    if (to - from > 62 * DAY) throw new Error("tooLarge");
    const exclude = typeof args.excludeUid === "string" ? args.excludeUid : null;
    const list: Record<string, BusyPeriod[] | null> = {};
    for (const address of addresses as string[]) {
      const user = USERS.find((candidate) => candidate.addresses.includes(String(address).toLowerCase()));
      list[address] = user ? this.#busy(user, from, to, exclude) : null;
    }
    return { accountId: ACCOUNT_ID, utcStart: utcDate(from), utcEnd: utcDate(to), list };
  }

  #busy(user: MockUser, from: number, to: number, exclude: string | null): BusyPeriod[] {
    const periods: { start: number; end: number; status: BusyPeriod["busyStatus"] }[] = [];
    const ownIds = new Set(user.addresses.map(participantId));
    for (const calendar of this.#calendars.filter((candidate) => candidate.owner === user.accountId && candidate.availability === "all")) {
      for (const event of this.#events.filter((candidate) => candidate.calendarIds[calendar.id] && candidate.uid !== exclude)) {
        for (const instance of this.#instances(event, from, to, calendar.timeZone ?? "Etc/UTC")) {
          const mine = Object.entries(instance.participants ?? {}).find(([key]) => ownIds.has(key))?.[1]?.participationStatus;
          if (instance.freeBusyStatus === "free" || instance.status === "cancelled" || mine === "declined" || mine === "delegated") continue;
          const tentative = instance.status === "tentative" || mine === "tentative" || mine === "needs-action";
          periods.push({ start: Math.max(from, parseUtc(instance.utcStart)), end: Math.min(to, parseUtc(instance.utcEnd)), status: tentative ? "tentative" : "confirmed" });
        }
      }
    }
    return mergeBusy(periods).map((period) => ({ utcStart: utcDate(period.start), utcEnd: utcDate(period.end), busyStatus: period.status }));
  }

  // Invitations ------------------------------------------------------------------

  #ownEvent(uid: string): StoredEvent | undefined {
    return this.#events.find((event) => event.owner === ACCOUNT_ID && event.uid === uid);
  }

  #myStatus(event: { participants?: CalendarEvent["participants"] }): ParticipationStatus | null {
    const ids = new Set(DEMO_USER.addresses.map(participantId));
    const mine = Object.entries(event.participants ?? {}).find(([key, participant]) => ids.has(key) || DEMO_USER.addresses.includes(addressOf(participant)));
    return mine?.[1].participationStatus ?? null;
  }

  #invite(seed: InviteSeed): Invite {
    const stored = seed.event.uid ? this.#ownEvent(seed.event.uid) : undefined;
    const junk = this.#options.mailboxRole(seed.emailId) === "junk";
    let state: Invite["state"];
    let actions: InviteAction[] = [];
    const amAttendee = this.#myStatus(seed.event) !== null && !this.#isOrigin({ organizerCalendarAddress: seed.event.organizerCalendarAddress ?? null, owner: ACCOUNT_ID });
    if (seed.method === "request") {
      if (!amAttendee) state = "notForMe";
      else if (!stored) state = "new";
      else if (stored.status === "cancelled") state = "cancelled";
      else if ((seed.event.sequence ?? 0) < stored.sequence) state = "outdated";
      else state = "current";
      if ((state === "new" || state === "current" || state === "outdated") && amAttendee) actions = ["accept", "tentative", "decline"];
    } else if (seed.method === "cancel") {
      if (!stored) state = "cancelled";
      else if (stored.status === "cancelled") state = "applied";
      else {
        state = "current";
        actions = ["apply", "remove"];
      }
    } else if (seed.method === "reply") {
      const organizer = stored && this.#isOrigin(stored) && stored.participants;
      if (!stored) state = "outdated";
      else if (!organizer) state = "notForMe";
      else {
        const attendee = stored.participants?.[participantId(seed.reply!.address)];
        state = attendee?.participationStatus === seed.reply!.status ? "applied" : "current";
        if (state === "current" && attendee) actions = ["apply"];
      }
    } else {
      state = stored ? "current" : "new";
    }
    if (junk) actions = [];
    const event = withoutOwner(clone({ ...(seed.event as StoredEvent) }));
    return {
      emailId: seed.emailId,
      method: seed.method,
      event: { ...event, id: null, calendarIds: null, isOrigin: null, isDraft: null, method: seed.method } as Invite["event"],
      trust: seed.trust,
      state,
      calendarEventId: stored?.id ?? null,
      myParticipationStatus: state === "notForMe" ? null : stored ? this.#myStatus(stored) : this.#myStatus(seed.event),
      reply: seed.reply ? { calendarAddress: mailto(seed.reply.address), name: seed.reply.name, participationStatus: seed.reply.status, recurrenceId: null } : null,
      allowedActions: actions,
    };
  }

  #inviteGet(args: Json): Json {
    const ids = (args.emailIds ?? []) as string[];
    if (!Array.isArray(ids) || ids.length > 20) throw new Error("invalidArguments");
    const list = ids.flatMap((id) => {
      const seed = this.#invites.find((invite) => invite.emailId === id);
      return seed ? [this.#invite(seed)] : [];
    });
    return { accountId: ACCOUNT_ID, list, notFound: ids.filter((id) => !list.some((invite) => invite.emailId === id)) };
  }

  #inviteAct(args: Json): Json {
    const seed = this.#invites.find((invite) => invite.emailId === args.emailId);
    if (!seed) throw new Error("notFound");
    const action = String(args.action) as InviteAction;
    if (!["accept", "tentative", "decline", "apply", "remove"].includes(action)) throw new Error("invalidArguments");
    const invite = this.#invite(seed);
    if (!invite.allowedActions.includes(action)) throw new Error("forbidden");
    const stored = this.#ownEvent(seed.event.uid!);
    const status: ParticipationStatus = action === "accept" ? "accepted" : action === "tentative" ? "tentative" : "declined";
    const myKey = (event: Pick<CalendarEvent, "participants">) =>
      Object.keys(event.participants ?? {}).find((key) => DEMO_USER.addresses.map(participantId).includes(key)) ?? participantId(DEMO_USER.login);
    if (seed.method === "request") {
      if (stored) {
        const key = myKey(stored);
        stored.participants = { ...stored.participants, [key]: { ...stored.participants![key]!, participationStatus: status } };
      } else if (action !== "decline") {
        const calendarId = typeof args.calendarId === "string" ? args.calendarId : this.#calendars.find((calendar) => calendar.owner === ACCOUNT_ID && calendar.isDefault)!.id;
        const calendar = this.#calendar(ACCOUNT_ID, calendarId);
        if (this.#access(calendar) !== "owner") throw new Error("invalidArguments");
        const message = omit(seed.event, ["method"]) as Partial<CalendarEvent>;
        const event = {
          ...(clone(message) as StoredEvent),
          "@type": "Event" as const,
          owner: ACCOUNT_ID,
          id: this.#nextId("K"),
          baseEventId: null,
          calendarIds: { [calendar.id]: true as const },
          isOrigin: false,
          isDraft: false,
          created: utcDate(this.#options.now()),
          updated: utcDate(this.#options.now()),
          description: message.description ?? "",
          descriptionContentType: "text/plain" as const,
          showWithoutTime: message.showWithoutTime ?? false,
          status: message.status ?? "confirmed",
          freeBusyStatus: message.freeBusyStatus ?? "busy",
          privacy: message.privacy ?? "public",
          locations: message.locations ?? null,
          recurrenceRule: message.recurrenceRule ?? null,
          recurrenceOverrides: message.recurrenceOverrides ?? null,
          recurrenceId: null,
          recurrenceIdTimeZone: null,
          alerts: null,
          useDefaultAlerts: false,
          sequence: message.sequence ?? 0,
          title: message.title ?? "",
          duration: message.duration ?? "PT0S",
          timeZone: message.timeZone ?? null,
          start: message.start!,
          uid: message.uid!,
          organizerCalendarAddress: message.organizerCalendarAddress ?? null,
          participants: message.participants ?? null,
        };
        const key = myKey(event);
        event.participants = { ...event.participants, [key]: { ...event.participants![key]!, participationStatus: status } };
        this.#events.push(event);
      }
      const target = this.#ownEvent(seed.event.uid!) ?? (seed.event as StoredEvent);
      this.#schedule("REPLY", { ...target, owner: ACCOUNT_ID }, [String(seed.event.organizerCalendarAddress ?? "").replace(/^mailto:/, "")]);
    } else if (seed.method === "reply" && stored) {
      const key = participantId(seed.reply!.address);
      stored.participants = { ...stored.participants, [key]: { ...stored.participants![key]!, participationStatus: seed.reply!.status, expectReply: false } };
    } else if (seed.method === "cancel" && stored) {
      if (action === "remove") this.#events = this.#events.filter((event) => event !== stored);
      else stored.status = "cancelled";
    }
    this.#bump(this.#eventState, ACCOUNT_ID);
    const after = this.#invite(seed);
    return { accountId: ACCOUNT_ID, emailId: seed.emailId, calendarEventId: after.calendarEventId, invite: after };
  }
}

// Helpers -----------------------------------------------------------------------

function overlaps(event: Pick<CalendarEvent, "utcStart" | "utcEnd">, from: number, to: number): boolean {
  const start = parseUtc(event.utcStart);
  const end = parseUtc(event.utcEnd);
  return end > start ? start < to && end > from : start >= from && start < to;
}

function mergeBusy(periods: { start: number; end: number; status: BusyPeriod["busyStatus"] }[]) {
  const rank = { tentative: 1, unavailable: 2, confirmed: 3 } as const;
  const edges = [...new Set(periods.flatMap((period) => [period.start, period.end]))].sort((a, b) => a - b);
  const result: { start: number; end: number; status: BusyPeriod["busyStatus"] }[] = [];
  for (let index = 0; index < edges.length - 1; index++) {
    const start = edges[index]!;
    const end = edges[index + 1]!;
    const covering = periods.filter((period) => period.start <= start && period.end >= end && period.end > period.start);
    if (covering.length === 0) continue;
    const status = covering.reduce((best, period) => (rank[period.status] > rank[best] ? period.status : best), covering[0]!.status);
    const last = result[result.length - 1];
    if (last && last.end === start && last.status === status) last.end = end;
    else result.push({ start, end, status });
  }
  return result;
}

function checkName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || new TextEncoder().encode(value).length > 255 || /[\u0000-\u001f\u007f]/.test(value)) fail("invalidProperties", ["name"]);
  return (value as string).trim();
}

function resolveId(id: string, created: Map<string, string>): string {
  return id.startsWith("#") ? (created.get(id.slice(1)) ?? id) : id;
}

function setResult(): Record<string, Json | string[] | null> {
  return { created: null, updated: null, destroyed: null, notCreated: null, notUpdated: null, notDestroyed: null };
}

function add(result: Record<string, Json | string[] | null>, key: string, id: string, value: unknown) {
  result[key] ??= {};
  (result[key] as Json)[id] = value;
}

function pick<T extends object>(object: T, properties: unknown): Json {
  if (!Array.isArray(properties)) return object as Json;
  return Object.fromEntries(properties.filter((property): property is string => typeof property === "string" && property in object).map((property) => [property, (object as Json)[property]]));
}

function withoutOwner<T extends { owner?: string }>(event: T): Omit<T, "owner"> {
  return omit(event, ["owner"]) as Omit<T, "owner">;
}

function omit<T extends object>(object: T, keys: string[]): Json {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
}
