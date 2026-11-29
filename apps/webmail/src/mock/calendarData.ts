import type { CalendarEvent, Participant, RecurrenceRule } from "@rustpost/jmap-client";
import { addDays, browserTimeZone, startOfWeek, today, type LocalDate } from "../calendar/time.ts";
import { ACCOUNT_ID, ME } from "./data.ts";

/**
 * Sample data for the calendar mock: the demo user, four colleagues on the
 * same server (two share calendars with the demo user, all have free/busy),
 * events around the current week, and invitations that arrive by mail.
 */

export interface MockUser {
  accountId: string;
  login: string;
  name: string;
  /** Every address of the account, the login first. */
  addresses: string[];
}

export const DEMO_USER: MockUser = { accountId: ACCOUNT_ID, login: ME.email, name: ME.name ?? "Demo User", addresses: [ME.email, "support@rustpost.test"] };
export const ANA: MockUser = { accountId: "A3b8e2a0", login: "ana.garcia@rustpost.test", name: "Ana García", addresses: ["ana.garcia@rustpost.test"] };
export const MARCO: MockUser = { accountId: "A5d1c7f3", login: "marco.diaz@rustpost.test", name: "Marco Díaz", addresses: ["marco.diaz@rustpost.test"] };
export const LUCAS: MockUser = { accountId: "A9e4b6c2", login: "lucas.martin@rustpost.test", name: "Lucas Martin", addresses: ["lucas.martin@rustpost.test"] };
export const IRENE: MockUser = { accountId: "A2f7a9d4", login: "irene.vidal@rustpost.test", name: "Irene Vidal", addresses: ["irene.vidal@rustpost.test", "irene@rustpost.test"] };

export const USERS: MockUser[] = [DEMO_USER, ANA, MARCO, LUCAS, IRENE];

export interface CalendarSeed {
  key: string;
  owner: MockUser;
  name: string;
  color: string | null;
  isDefault?: boolean;
  description?: string;
  timeZone?: string | null;
  availability?: "all" | "none";
  /** Grantee account id to access. */
  shares?: Record<string, "read" | "write">;
}

export const CALENDAR_SEEDS: CalendarSeed[] = [
  { key: "demo", owner: DEMO_USER, name: "Calendar", color: "#1A6BB8", isDefault: true },
  { key: "personal", owner: DEMO_USER, name: "Personal", color: "#2E7D32", shares: { [IRENE.accountId]: "read" } },
  { key: "holidays", owner: DEMO_USER, name: "Holidays", color: "#B3261E", availability: "none", description: "Public holidays in Valencia" },
  { key: "ana", owner: ANA, name: "Calendar", color: "#7B4FA3", isDefault: true },
  { key: "team", owner: ANA, name: "Platform team", color: "#00796B", shares: { [ACCOUNT_ID]: "write", [LUCAS.accountId]: "write" } },
  { key: "marco", owner: MARCO, name: "Calendar", color: "#8D6E00", isDefault: true },
  { key: "football", owner: MARCO, name: "Football club", color: "#C2410C", shares: { [ACCOUNT_ID]: "read" } },
  { key: "lucas", owner: LUCAS, name: "Calendar", color: "#455A64", isDefault: true },
  { key: "irene", owner: IRENE, name: "Calendar", color: "#AD1457", isDefault: true },
];

export type EventSeed = Partial<CalendarEvent> & {
  calendar: string;
  /** Days after Monday of the current week. */
  day: number;
  /** `HH:MM`, or null for all-day. */
  at: string | null;
  minutes?: number;
  days?: number;
  zone?: string | null;
  attendees?: [user: { name: string; email: string }, status: Participant["participationStatus"], role?: Participant["role"]][];
  organizer?: { name: string; email: string };
  rule?: RecurrenceRule;
  /** Overrides keyed by day offset from the start (for the rule's own time). */
  exceptions?: { day: number; patch: Record<string, unknown> }[];
};

const person = (user: MockUser) => ({ name: user.name, email: user.login });
const external = {
  lucia: { name: "Lucía Fernández", email: "lucia.fernandez@acme-iberia.es" },
  priya: { name: "Priya Natarajan", email: "priya.n@quillfern-labs.example" },
  marcoRossi: { name: "Marco Rossi", email: "marco@brindlemoor.example" },
  daniel: { name: "Daniel Okafor", email: "daniel.okafor@wrenhollow.example" },
  kenji: { name: "Kenji Watanabe", email: "kenji@wrenhollow.example" },
  webinar: { name: "Webinar Hub", email: "events@webinar-hub.example" },
};
export const EXTERNAL_PEOPLE = external;

/** Events, relative to the Monday of the current week in the demo's zone. */
export function eventSeeds(): EventSeed[] {
  const demo = person(DEMO_USER);
  return [
    // The demo user's own calendar.
    {
      calendar: "demo", day: 0, at: "09:00", minutes: 15, title: "Daily standup",
      rule: { frequency: "weekly", byDay: ["mo", "tu", "we", "th", "fr"].map((day) => ({ day: day as "mo" })) },
      exceptions: [{ day: 2, patch: { excluded: true } }, { day: 3, patch: { start: "+09:30", title: "Daily standup (moved)" } }],
      alerts: { "1": { "@type": "Alert", trigger: { "@type": "OffsetTrigger", offset: "-PT5M", relativeTo: "start" }, action: "display" } },
      description: "Fifteen minutes, standing up.\nNotes: https://wiki.rustpost.test/standup",
      locations: { "1": { name: "Room Turia" } },
    },
    {
      calendar: "demo", day: 1, at: "11:00", minutes: 60, title: "Design review: calendar sharing",
      organizer: demo,
      attendees: [[person(ANA), "accepted"], [person(LUCAS), "tentative"], [external.daniel, "needs-action", "optional"]],
      locations: { "1": { name: "Room Albufera" } },
      description: "We walk through the sharing dialog and the free/busy grid.",
      alerts: { "1": { "@type": "Alert", trigger: { "@type": "OffsetTrigger", offset: "-PT15M", relativeTo: "start" }, action: "display" } },
    },
    { calendar: "demo", day: 1, at: "16:00", minutes: 45, title: "Call with the New York office", zone: "America/New_York", locations: { "1": { name: "Video call" } } },
    { calendar: "demo", day: 2, at: "13:30", minutes: 90, title: "Lunch with Sofía", status: "tentative", locations: { "1": { name: "Café La Esquina" } } },
    { calendar: "demo", day: 2, at: "15:00", minutes: 120, title: "Focus time", freeBusyStatus: "free" },
    { calendar: "demo", day: 3, at: "22:00", minutes: 180, title: "Release night: v0.2", description: "Deploy, watch the dashboards, roll back if needed." },
    { calendar: "demo", day: 4, at: "10:00", minutes: 30, title: "Vendor demo", status: "cancelled" },
    { calendar: "demo", day: 4, at: "12:00", minutes: 60, title: "Quillfern roadmap review", organizer: external.priya, attendees: [[demo, "accepted"], [external.kenji, "accepted"]], sequence: 1, uid: "quillfern-roadmap-2026@quillfern-labs.example" },
    { calendar: "demo", day: 3, at: "10:00", minutes: 60, title: "Brindlemoor sync", organizer: external.marcoRossi, attendees: [[demo, "accepted"]], uid: "brindlemoor-sync@brindlemoor.example" },
    { calendar: "demo", day: 2, at: "17:00", minutes: 60, title: "Product marketing sync", organizer: external.lucia, attendees: [[demo, "declined"]], uid: "pm-sync@acme-iberia.es" },
    { calendar: "demo", day: 4, at: "16:00", minutes: 90, title: "Team offsite planning", organizer: person(ANA), attendees: [[demo, "needs-action"], [person(LUCAS), "accepted"]], uid: "offsite-planning@rustpost.test" },
    { calendar: "demo", day: 9, at: "09:00", minutes: 60, title: "Sprint planning", rule: { frequency: "weekly", interval: 2, byDay: [{ day: "we" }], count: 10 } },
    { calendar: "demo", day: 15, at: null, days: 3, title: "JMAP conference, London", locations: { "1": { name: "London" } } },
    { calendar: "demo", day: -3, at: "18:00", minutes: 60, title: "Quarterly all-hands", privacy: "private" },
    // Personal.
    { calendar: "personal", day: 0, at: "07:30", minutes: 60, title: "Gym", zone: null, rule: { frequency: "weekly", byDay: [{ day: "mo" }, { day: "th" }] } },
    { calendar: "personal", day: 1, at: "18:30", minutes: 45, title: "Dentist", locations: { "1": { name: "Clínica Ruzafa" } }, privacy: "private" },
    { calendar: "personal", day: 5, at: null, days: 1, title: "Sofía's birthday", rule: { frequency: "yearly" }, freeBusyStatus: "free" },
    { calendar: "personal", day: -14, at: null, days: 1, title: "Pay the rent", rule: { frequency: "monthly", byMonthDay: [1] }, freeBusyStatus: "free" },
    { calendar: "personal", day: 4, at: null, days: 3, title: "Weekend in Valencia" },
    // Holidays.
    { calendar: "holidays", day: 7 + 1, at: null, days: 1, title: "Constitution Day" },
    // Ana's team calendar (shared with the demo user, read-write).
    {
      calendar: "team", day: 0, at: "09:30", minutes: 30, title: "Platform weekly",
      rule: { frequency: "weekly", byDay: [{ day: "mo" }] },
      exceptions: [{ day: 7, patch: { start: "+10:30", title: "Platform weekly (after the holiday)" } }, { day: 14, patch: { excluded: true } }],
      description: "Agenda in the team notes.",
    },
    { calendar: "team", day: 3, at: "15:00", minutes: 60, title: "Sprint demo" },
    { calendar: "team", day: 2, at: "09:00", minutes: 60, title: "Doctor", privacy: "private" },
    { calendar: "team", day: 1, at: null, days: 2, title: "Ana at the PostgreSQL meetup" },
    // Ana's own calendar (free/busy only).
    { calendar: "ana", day: 1, at: "14:00", minutes: 90, title: "Hiring interviews" },
    { calendar: "ana", day: 2, at: "10:00", minutes: 60, title: "Budget review", status: "tentative" },
    // Marco's football club (shared read-only).
    { calendar: "football", day: 5, at: "11:00", minutes: 120, title: "Match: RustPost FC vs Turia United", locations: { "1": { name: "Polideportivo Benimaclet" } }, rule: { frequency: "weekly", byDay: [{ day: "sa" }], count: 8 } },
    { calendar: "football", day: 2, at: "19:30", minutes: 90, title: "Training", rule: { frequency: "weekly", byDay: [{ day: "we" }] } },
    { calendar: "football", day: 11, at: null, days: 3, title: "Winter tournament" },
    { calendar: "marco", day: 1, at: "09:00", minutes: 180, title: "Customer workshop" },
    // Lucas and Irene: free/busy only.
    { calendar: "lucas", day: 1, at: "10:00", minutes: 90, title: "Interviews" },
    { calendar: "lucas", day: 1, at: "15:00", minutes: 60, title: "1:1", status: "tentative" },
    { calendar: "lucas", day: 2, at: "11:00", minutes: 120, title: "Workshop" },
    { calendar: "irene", day: 1, at: "08:00", minutes: 240, title: "On call", rule: { frequency: "daily", count: 5 } },
    { calendar: "irene", day: 3, at: "13:00", minutes: 60, title: "Lunch" },
  ];
}

/** Monday of the current week, in the zone the sample events are written in. */
export function seedMonday(now: number, zone: string): LocalDate {
  return startOfWeek(today(zone, now), 1);
}

export function defaultSeedZone(): string {
  return browserTimeZone();
}

export { addDays };
