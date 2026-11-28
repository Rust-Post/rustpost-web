import { calendarAccounts, MethodError, type CalendarEvent } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { mockClient } from "../test/mockClient.ts";
import { ANA, MARCO } from "./calendarData.ts";
import { ACCOUNT_ID } from "./data.ts";

// Wednesday 2 December 2026, 12:00 in Madrid: the sample week is 30 Nov – 6 Dec.
const NOW = Date.parse("2026-12-02T11:00:00Z");
const ZONE = "Europe/Madrid";
const setup = () => mockClient({ now: () => NOW, calendarZone: ZONE });

const WEEK = { after: "2026-11-30T00:00:00", before: "2026-12-07T00:00:00" };
const VIEW_PROPERTIES = ["id", "baseEventId", "calendarIds", "title", "start", "timeZone", "duration", "showWithoutTime", "utcStart", "utcEnd", "status", "privacy", "recurrenceId"] as const;

async function week(client: ReturnType<typeof setup>["client"], accountId = ACCOUNT_ID, range = WEEK) {
  const batch = client.batch();
  const query = batch.call("CalendarEvent/query", { accountId, filter: range, expandRecurrences: true, timeZone: ZONE, limit: 500 });
  const get = batch.call("CalendarEvent/get", { accountId, "#ids": query.ref("/ids"), timeZone: ZONE, properties: [...VIEW_PROPERTIES] });
  const result = await batch.send();
  return result.get(get).list as CalendarEvent[];
}

describe("calendar mock", () => {
  it("announces the calendar capabilities and one account per sharer", async () => {
    const { client } = setup();
    const session = await client.session();
    expect(session.capabilities).toHaveProperty("urn:ietf:params:jmap:calendars");
    expect(session.primaryAccounts["urn:ietf:params:jmap:calendars"]).toBe(ACCOUNT_ID);
    const accounts = calendarAccounts(session);
    expect(accounts.map((account) => [account.id, account.isReadOnly, account.capability.mayCreateCalendar])).toEqual([
      [ACCOUNT_ID, false, true],
      [ANA.accountId, false, false],
      [MARCO.accountId, true, false],
    ]);
  });

  it("lists own calendars with shares and rights, shared ones with the sharee's rights", async () => {
    const { client } = setup();
    const own = await client.call("Calendar/get", { accountId: ACCOUNT_ID, ids: null });
    const byName = Object.fromEntries(own.list.map((calendar) => [calendar.name, calendar]));
    expect(byName.Calendar!.isDefault).toBe(true);
    expect(byName.Calendar!.myRights.mayDelete).toBe(false);
    expect(byName.Personal!.shareWith).toEqual({ PA2f7a9d4: expect.objectContaining({ mayReadItems: true, mayWriteAll: false }) });
    const team = await client.call("Calendar/get", { accountId: ANA.accountId, ids: null });
    expect(team.list.map((calendar) => [calendar.name, calendar.myRights.mayWriteAll, calendar.shareWith])).toEqual([["Platform team", true, null]]);
    const football = await client.call("Calendar/get", { accountId: MARCO.accountId, ids: null });
    expect(football.list[0]!.myRights.mayWriteAll).toBe(false);
  });

  it("expands recurring series with exceptions in the requested zone", async () => {
    const { client } = setup();
    const events = await week(client);
    const standups = events.filter((event) => event.title?.startsWith("Daily standup"));
    // Monday to Friday, Wednesday excluded, Thursday moved.
    expect(standups.map((event) => event.start)).toEqual(["2026-11-30T09:00:00", "2026-12-01T09:00:00", "2026-12-03T09:30:00", "2026-12-04T09:00:00"]);
    const moved = standups[2]!;
    expect(moved.title).toBe("Daily standup (moved)");
    expect(moved.recurrenceId).toBe("2026-12-03T09:00:00");
    expect(moved.baseEventId).toMatch(/^K/);
    expect(moved.id).toBe(`${moved.baseEventId}~20261203T090000`);
    expect(moved.utcStart).toBe("2026-12-03T08:30:00Z");
    // An event in New York keeps its own zone; instants are exact.
    const call = events.find((event) => event.title === "Call with the New York office")!;
    expect(call).toMatchObject({ timeZone: "America/New_York", start: "2026-12-01T16:00:00", utcStart: "2026-12-01T21:00:00Z" });
    // All-day and cross-midnight events.
    const release = events.find((event) => event.title?.startsWith("Release night"))!;
    expect(release.utcEnd).toBe("2026-12-04T00:00:00Z");
    const weekend = events.find((event) => event.title === "Weekend in Valencia")!;
    expect(weekend).toMatchObject({ showWithoutTime: true, timeZone: null, duration: "P3D", utcStart: "2026-12-03T23:00:00Z" });
  });

  it("redacts private events of others and hides their alerts", async () => {
    const { client } = setup();
    const events = await week(client, ANA.accountId);
    const doctor = events.find((event) => event.privacy === "private")!;
    expect(doctor.title).toBeUndefined();
    expect(doctor.start).toBe("2026-12-02T09:00:00");
    const full = await client.call("CalendarEvent/get", { accountId: ANA.accountId, ids: [events.find((event) => event.title === "Sprint demo")!.id] });
    expect(full.list[0]!.alerts).toBeNull();
  });

  it("creates, edits an instance, splits a series and deletes", async () => {
    const { client, server } = setup();
    const own = await client.call("Calendar/get", { accountId: ACCOUNT_ID, ids: null });
    const calendarId = own.list.find((calendar) => calendar.isDefault)!.id;
    const created = await client.call("CalendarEvent/set", {
      accountId: ACCOUNT_ID,
      create: { e1: { calendarIds: { [calendarId]: true }, title: "Yoga", start: "2026-12-01T19:00:00", timeZone: ZONE, duration: "PT1H", recurrenceRule: { frequency: "weekly", byDay: [{ day: "tu" }], count: 4 } } },
    });
    const id = created.created!.e1!.id!;
    await client.call("CalendarEvent/set", { accountId: ACCOUNT_ID, update: { [`${id}~20261208T190000`]: { title: "Yoga (outdoors)" } } });
    const range = { after: "2026-11-30T00:00:00", before: "2027-01-01T00:00:00" };
    let yoga = (await week(client, ACCOUNT_ID, range)).filter((event) => event.title?.startsWith("Yoga"));
    expect(yoga.map((event) => event.title)).toEqual(["Yoga", "Yoga (outdoors)", "Yoga", "Yoga"]);
    // This and following: shorten the old series, start a new one.
    await client.call("CalendarEvent/set", {
      accountId: ACCOUNT_ID,
      update: { [id]: { "recurrenceRule/until": "2026-12-15T18:59:59", "recurrenceRule/count": null } },
      create: { e2: { calendarIds: { [calendarId]: true }, title: "Pilates", start: "2026-12-15T19:00:00", timeZone: ZONE, duration: "PT1H", recurrenceRule: { frequency: "weekly", byDay: [{ day: "tu" }], count: 2 }, relatedTo: { [server.calendar.eventsOf(ACCOUNT_ID).find((event) => event.id === id)!.uid]: { relation: { first: true } } } } },
    });
    yoga = (await week(client, ACCOUNT_ID, range)).filter((event) => /Yoga|Pilates/.test(event.title ?? ""));
    expect(yoga.map((event) => [event.title, event.start.slice(0, 10)])).toEqual([
      ["Yoga", "2026-12-01"],
      ["Yoga (outdoors)", "2026-12-08"],
      ["Pilates", "2026-12-15"],
      ["Pilates", "2026-12-22"],
    ]);
    await client.call("CalendarEvent/set", { accountId: ACCOUNT_ID, destroy: [`${id}~20261201T190000`] });
    yoga = (await week(client, ACCOUNT_ID, range)).filter((event) => event.title?.startsWith("Yoga"));
    expect(yoga).toHaveLength(1);
    await client.call("CalendarEvent/set", { accountId: ACCOUNT_ID, destroy: [id] });
    expect((await week(client, ACCOUNT_ID, range)).some((event) => event.title?.startsWith("Yoga"))).toBe(false);
  });

  it("enforces read-only and scheduled-event rules in shared calendars", async () => {
    const { client } = setup();
    const football = await client.call("Calendar/get", { accountId: MARCO.accountId, ids: null });
    const refused = await client.call("CalendarEvent/set", {
      accountId: MARCO.accountId,
      create: { e1: { calendarIds: { [football.list[0]!.id]: true }, title: "x", start: "2026-12-01T10:00:00", timeZone: ZONE } },
    });
    expect(refused.notCreated?.e1?.type).toBe("forbidden");
    const team = await client.call("Calendar/get", { accountId: ANA.accountId, ids: null });
    const withAttendees = await client.call("CalendarEvent/set", {
      accountId: ANA.accountId,
      create: {
        e1: {
          calendarIds: { [team.list[0]!.id]: true },
          title: "x",
          start: "2026-12-01T10:00:00",
          participants: { a: { calendarAddress: "mailto:demo@rustpost.test", isOwner: true }, b: { calendarAddress: "mailto:x@example.org" } },
        },
      },
    });
    expect(withAttendees.notCreated?.e1?.type).toBe("forbidden");
    const fine = await client.call("CalendarEvent/set", {
      accountId: ANA.accountId,
      create: { e1: { calendarIds: { [team.list[0]!.id]: true }, title: "Pairing", start: "2026-12-01T10:00:00", timeZone: ZONE, duration: "PT1H" } },
    });
    expect(fine.created?.e1?.id).toMatch(/^K/);
  });

  it("shares a calendar and validates the rights", async () => {
    const { client } = setup();
    const own = await client.call("Calendar/get", { accountId: ACCOUNT_ID, ids: null });
    const personal = own.list.find((calendar) => calendar.name === "Personal")!;
    const answer = await client.call("Calendar/set", {
      accountId: ACCOUNT_ID,
      update: {
        [personal.id]: { [`shareWith/P${ANA.accountId}`]: { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true } },
      },
    });
    expect(answer.updated?.[personal.id]?.shareWith?.[`P${ANA.accountId}`]).toMatchObject({ mayWriteAll: true, mayShare: false });
    const bad = await client.call("Calendar/set", { accountId: ACCOUNT_ID, update: { [personal.id]: { [`shareWith/P${ACCOUNT_ID}`]: { mayReadItems: true } } } });
    expect(bad.notUpdated?.[personal.id]?.type).toBe("invalidProperties");
    const revoke = await client.call("Calendar/set", { accountId: ACCOUNT_ID, update: { [personal.id]: { [`shareWith/P${ANA.accountId}`]: null } } });
    expect(Object.keys(revoke.updated?.[personal.id]?.shareWith ?? {})).toEqual(["PA2f7a9d4"]);
  });

  it("answers free/busy for local users and null for outside addresses", async () => {
    const { client } = setup();
    const answer = await client.call("FreeBusy/get", {
      accountId: ACCOUNT_ID,
      addresses: ["lucas.martin@rustpost.test", "someone@else.example"],
      utcStart: "2026-12-01T00:00:00Z",
      utcEnd: "2026-12-02T00:00:00Z",
    });
    expect(answer.list["someone@else.example"]).toBeNull();
    expect(answer.list["lucas.martin@rustpost.test"]).toEqual([
      { utcStart: "2026-12-01T09:00:00Z", utcEnd: "2026-12-01T10:30:00Z", busyStatus: "confirmed" },
      { utcStart: "2026-12-01T14:00:00Z", utcEnd: "2026-12-01T15:00:00Z", busyStatus: "tentative" },
    ]);
    await expect(client.call("FreeBusy/get", { accountId: ACCOUNT_ID, addresses: ["a@b.c"], utcStart: "2026-12-01T00:00:00Z", utcEnd: "2027-03-01T00:00:00Z" })).rejects.toBeInstanceOf(MethodError);
  });

  it("finds principals by text and by address", async () => {
    const { client } = setup();
    const found = await client.call("Principal/query", { accountId: ACCOUNT_ID, filter: { text: "an" } });
    expect(found.ids).toContain(`P${ANA.accountId}`);
    const exact = await client.call("Principal/query", { accountId: ACCOUNT_ID, filter: { email: "marco.diaz@rustpost.test" } });
    expect(exact.ids).toEqual([`P${MARCO.accountId}`]);
  });

  it("describes invitations by state and acts on them", async () => {
    const { client } = setup();
    const invites = await client.call("CalendarInvite/get", { accountId: ACCOUNT_ID, emailIds: ["Ecal01", "Ecal03", "Ecal04", "Ecal05", "Ecal06", "Ecal07", "Ecal09", "E001k0"] });
    const state = Object.fromEntries(invites.list.map((invite) => [invite.emailId, [invite.method, invite.state, invite.trust, invite.allowedActions.join(",")]]));
    expect(state).toEqual({
      Ecal01: ["request", "new", "verified", "accept,tentative,decline"],
      Ecal03: ["request", "outdated", "verified", "accept,tentative,decline"],
      Ecal04: ["request", "current", "verified", "accept,tentative,decline"],
      Ecal05: ["cancel", "current", "verified", "apply,remove"],
      Ecal06: ["reply", "applied", "local", ""],
      Ecal07: ["reply", "current", "unverified", "apply"],
      Ecal09: ["request", "new", "unverified", ""],
    });
    expect(invites.notFound).toEqual(["E001k0"]);
    const accepted = await client.call("CalendarInvite/act", { accountId: ACCOUNT_ID, emailId: "Ecal01", action: "accept" });
    expect(accepted.invite).toMatchObject({ state: "current", myParticipationStatus: "accepted" });
    expect(accepted.calendarEventId).toMatch(/^K/);
    const cancelled = await client.call("CalendarInvite/act", { accountId: ACCOUNT_ID, emailId: "Ecal05", action: "apply" });
    expect(cancelled.invite.state).toBe("applied");
  });
});
