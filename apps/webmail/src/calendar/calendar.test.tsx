import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { undoWindow } from "./CalendarModule.tsx";
import { PSEUDO_RTL_LOCALE } from "../i18n/i18n.tsx";
import { ANA } from "../mock/calendarData.ts";
import { ACCOUNT_ID } from "../mock/data.ts";
import { jmapCalls, renderApp } from "../test/renderApp.tsx";
import { apps } from "../test/shell.ts";

// Wednesday 2 December 2026, 12:00 in Madrid. The sample week is 30 Nov – 6 Dec.
const NOW = Date.parse("2026-12-02T11:00:00Z");
const SETTINGS = { displayTimeZone: "Europe/Madrid", weekStart: "monday", hourCycle: "h23", calendarView: "week" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  localStorage.setItem("rustpost.settings", JSON.stringify(SETTINGS));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(options: { locale?: string; settings?: Record<string, unknown> } = {}) {
  if (options.settings) localStorage.setItem("rustpost.settings", JSON.stringify({ ...SETTINGS, ...options.settings }));
  const user = userEvent.setup();
  const view = renderApp({ signedIn: true, locale: options.locale, server: { now: () => Date.now(), calendarZone: "Europe/Madrid" } });
  return { user, ...view };
}

async function openCalendar(user: ReturnType<typeof userEvent.setup>, rail = "Calendar") {
  await user.click(await waitFor(() => apps().getByRole("button", { name: rail })));
  const grid = await screen.findByRole("grid", { name: /Week|Semana/ });
  await within(grid).findAllByRole("button", { name: /Daily standup/ });
  return grid;
}

const event = (name: RegExp) => screen.getByRole("button", { name });
const lastSet = (server: ReturnType<typeof setup>["server"]) => jmapCalls(server).filter(([name]) => name === "CalendarEvent/set").at(-1)![1];

describe("calendar views", () => {
  it("shows the week with timed, all-day, cross-midnight and recurring events", async () => {
    const { user } = setup();
    const grid = await openCalendar(user);
    expect(screen.getByRole("heading", { name: /^Nov 30\s–\sDec 6, 2026$/ })).toBeInTheDocument();
    expect(within(grid).getAllByRole("columnheader")).toHaveLength(8);
    // An accessible name complete without sight.
    expect(event(/^Design review: calendar sharing, Tuesday, December 1, 11:00 to 12:00, Calendar calendar/)).toBeInTheDocument();
    expect(within(grid).getAllByRole("button", { name: /^Daily standup.*repeats/ }).length).toBeGreaterThanOrEqual(3);
    expect(event(/^Daily standup \(moved\), Thursday, December 3, 09:30 to 09:45/)).toBeInTheDocument();
    // All-day over three days, and an event across midnight.
    expect(event(/^Weekend in Valencia, Friday, December 4 to Sunday, December 6, all day/)).toBeInTheDocument();
    // Across midnight: one block on each day, with the same complete name.
    expect(screen.getAllByRole("button", { name: /^Release night: v0.2, Thursday, December 3, 22:00 to Friday, December 4, 01:00/ })).toHaveLength(2);
    // Status in words: tentative, not answered, cancelled, free; private events of others.
    expect(event(/^Lunch with Sofía, .*, tentative/)).toBeInTheDocument();
    expect(event(/^Team offsite planning, .*, not answered/)).toBeInTheDocument();
    expect(event(/^Vendor demo, .*, cancelled/)).toBeInTheDocument();
    expect(event(/^Focus time, .*, shown as free/)).toBeInTheDocument();
    expect(event(/^Private, Wednesday, December 2, 09:00 to 10:00, Platform team calendar, private/)).toBeInTheDocument();
    // Declined invitations are hidden by default.
    expect(screen.queryByRole("button", { name: /^Product marketing sync/ })).not.toBeInTheDocument();
  });

  it("switches to day, work week and month with the keyboard, and back to today", async () => {
    const { user } = setup();
    await openCalendar(user);
    await user.keyboard("d");
    expect(await screen.findByRole("grid", { name: "Day: Wednesday, December 2, 2026" })).toBeInTheDocument();
    await user.keyboard("j");
    expect(await screen.findByRole("grid", { name: "Day: Thursday, December 3, 2026" })).toBeInTheDocument();
    await user.keyboard("x");
    const workweek = await screen.findByRole("grid", { name: /^Work week/ });
    expect(within(workweek).getAllByRole("columnheader")).toHaveLength(6);
    await user.keyboard("m");
    const month = await screen.findByRole("grid", { name: "Month: December 2026" });
    expect(within(month).getAllByRole("row")).toHaveLength(6);
    expect(within(month).getByRole("gridcell", { name: "Wednesday, December 2" })).toHaveAttribute("aria-current", "date");
    await user.keyboard("k");
    expect(await screen.findByRole("grid", { name: "Month: November 2026" })).toBeInTheDocument();
    await user.keyboard("t");
    expect(await screen.findByRole("grid", { name: "Month: December 2026" })).toBeInTheDocument();
  });

  it("shows another zone in the popover of an event made in New York", async () => {
    const { user } = setup();
    await openCalendar(user);
    await user.click(event(/^Call with the New York office/));
    const popover = await screen.findByRole("dialog", { name: "Call with the New York office" });
    expect(within(popover).getByText("Tuesday, December 1, 22:00 to 22:45")).toBeInTheDocument();
    expect(within(popover).getByText(/16:00 – 16:45 in Eastern Time/)).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.activeElement).toBe(event(/^Call with the New York office/));
  });

  it("follows the display time zone setting", async () => {
    const { user } = setup({ settings: { displayTimeZone: "America/New_York" } });
    await openCalendar(user);
    expect(event(/^Call with the New York office, Tuesday, December 1, 16:00 to 16:45/)).toBeInTheDocument();
    expect(event(/^Design review: calendar sharing, Tuesday, December 1, 05:00 to 06:00/)).toBeInTheDocument();
  });
});

describe("creating, editing and deleting", () => {
  it("creates with quick create from a slot by keyboard", async () => {
    const { user, server } = setup();
    const grid = await openCalendar(user);
    const slot = within(grid).getByRole("gridcell", { name: "Wednesday, December 2, 14:00" });
    act(() => slot.focus());
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(within(grid).getByRole("gridcell", { name: "Wednesday, December 2, 14:30" }));
    await user.keyboard("{Enter}");
    const popover = await screen.findByRole("dialog", { name: "New event" });
    expect(within(popover).getByText("Wednesday, December 2, 14:30 – 15:00")).toBeInTheDocument();
    await user.type(within(popover).getByLabelText("Title"), "Coffee with Irene{Enter}");
    expect(await screen.findByRole("button", { name: /^Coffee with Irene, Wednesday, December 2, 14:30 to 15:00, Calendar calendar/ })).toBeInTheDocument();
    const created = server.calendar.eventsOf(ACCOUNT_ID).find((candidate) => candidate.title === "Coffee with Irene")!;
    expect(created).toMatchObject({ start: "2026-12-02T14:30:00", timeZone: "Europe/Madrid", duration: "PT30M" });
    expect(Object.values(created.alerts ?? {})[0]?.trigger).toMatchObject({ offset: "-PT15M" });
  });

  it("creates an all-day event in the full editor", async () => {
    const { user, server } = setup();
    await openCalendar(user);
    await user.keyboard("c");
    const editor = await screen.findByRole("dialog", { name: "New event" });
    await user.type(within(editor).getByLabelText("Title"), "Off-site");
    await user.click(within(editor).getByRole("switch", { name: "All day" }));
    fireEvent.change(within(editor).getByLabelText("Last day"), { target: { value: "2026-12-03" } });
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New event" })).not.toBeInTheDocument());
    const created = server.calendar.eventsOf(ACCOUNT_ID).find((candidate) => candidate.title === "Off-site")!;
    expect(created).toMatchObject({ showWithoutTime: true, start: "2026-12-02T00:00:00", duration: "P2D", timeZone: null, alerts: null });
    expect(await screen.findByRole("button", { name: /^Off-site, Wednesday, December 2 to Thursday, December 3, all day/ })).toBeInTheDocument();
  });

  it("edits and deletes a single event", async () => {
    const { user, server } = setup();
    await openCalendar(user);
    await user.click(event(/^Lunch with Sofía/));
    await user.click(within(await screen.findByRole("dialog", { name: "Lunch with Sofía" })).getByRole("button", { name: "Edit" }));
    const editor = await screen.findByRole("dialog", { name: "Edit event" });
    const title = within(editor).getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "Lunch with Sofía and Marco");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit event" })).not.toBeInTheDocument());
    const update = lastSet(server);
    expect(Object.values(update.update as object)[0]).toEqual({ title: "Lunch with Sofía and Marco" });

    await user.click(await screen.findByRole("button", { name: /^Lunch with Sofía and Marco/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Lunch with Sofía and Marco" })).getByRole("button", { name: "Delete" }));
    const confirm = await screen.findByRole("dialog", { name: "Delete “Lunch with Sofía and Marco”?" });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Lunch with Sofía/ })).not.toBeInTheDocument());
    expect(server.calendar.eventsOf(ACCOUNT_ID).some((candidate) => candidate.title.startsWith("Lunch"))).toBe(false);
  });

  it("asks before sending updates to attendees and honours Don't send", async () => {
    const { user, server } = setup();
    await openCalendar(user);
    await user.click(event(/^Design review: calendar sharing/));
    await user.click(within(await screen.findByRole("dialog", { name: "Design review: calendar sharing" })).getByRole("button", { name: "Edit" }));
    const editor = await screen.findByRole("dialog", { name: "Edit event" });
    await user.clear(within(editor).getByLabelText("Location"));
    await user.type(within(editor).getByLabelText("Location"), "Room Turia");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const ask = await screen.findByRole("dialog", { name: "Send an update to 3 attendees?" });
    await user.click(within(ask).getByRole("button", { name: "Don't send" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit event" })).not.toBeInTheDocument());
    expect(lastSet(server)).toMatchObject({ sendSchedulingMessages: false });
    expect(Object.values(lastSet(server).update as object)[0]).toEqual({ locations: { "1": { name: "Room Turia" } } });
    expect(server.calendar.scheduling).toEqual([]);
  });

  it("moves an event with Alt+Arrow and undoes it", async () => {
    // The undo window must outlast a slow test runner between the move and
    // the click on Undo.
    const window = undoWindow.ms;
    undoWindow.ms = 120_000;
    onTestFinished(() => {
      undoWindow.ms = window;
    });
    const { user, server } = setup();
    await openCalendar(user);
    const sprint = event(/^Sprint demo/);
    act(() => sprint.focus());
    const before = jmapCalls(server).filter(([name]) => name === "CalendarEvent/set").length;
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(await screen.findByText("Sprint demo moved")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /^Sprint demo, Thursday, December 3, 15:15 to 16:15/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("button", { name: /^Sprint demo, Thursday, December 3, 15:00 to 16:00/ })).toBeInTheDocument();
    expect(jmapCalls(server).filter(([name]) => name === "CalendarEvent/set")).toHaveLength(before);
    // Another move is sent as soon as another action starts.
    act(() => screen.getByRole("button", { name: /^Sprint demo/ }).focus());
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await screen.findByRole("button", { name: /^Sprint demo, Friday, December 4, 15:00 to 16:00/ });
    await user.click(event(/^Design review: calendar sharing/));
    await waitFor(() => expect(Object.values(lastSet(server).update as object)[0]).toEqual({ start: "2026-12-04T15:00:00" }));
  });
});

describe("recurring events", () => {
  async function editStandup(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
    await user.click(event(name));
    const popover = await screen.findByRole("dialog", { name: /Daily standup/ });
    expect(within(popover).getByText("Weekly on Monday, Tuesday, Wednesday, Thursday, and Friday")).toBeInTheDocument();
    await user.click(within(popover).getByRole("button", { name: "Edit" }));
    return screen.findByRole("dialog", { name: "Edit event" });
  }

  it("edits this and following events by splitting the series", async () => {
    const { user, server } = setup();
    await openCalendar(user);
    const editor = await editStandup(user, /^Daily standup, Friday, December 4/);
    await user.clear(within(editor).getByLabelText("Title"));
    await user.type(within(editor).getByLabelText("Title"), "Stand-up");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const choice = await screen.findByRole("dialog", { name: "Change a recurring event" });
    expect(within(choice).getAllByRole("radio").map((radio) => radio.closest("label")!.textContent)).toEqual(["This event", "This and following events", "All events"]);
    await user.click(within(choice).getByRole("radio", { name: "This and following events" }));
    await user.click(within(choice).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit event" })).not.toBeInTheDocument());
    const request = lastSet(server);
    const baseId = Object.keys(request.update as object)[0]!;
    expect(request.update).toEqual({ [baseId]: { "recurrenceRule/until": "2026-12-04T08:59:59", "recurrenceRule/count": null } });
    const split = (request.create as Record<string, Record<string, unknown>>).split!;
    expect(split).toMatchObject({ title: "Stand-up", start: "2026-12-04T09:00:00", timeZone: "Europe/Madrid", recurrenceRule: { frequency: "weekly" } });
    expect(Object.values(split.relatedTo as object)[0]).toEqual({ relation: { first: true } });
    expect(await screen.findByRole("button", { name: /^Stand-up, Friday, December 4/ })).toBeInTheDocument();
    expect(event(/^Daily standup, Tuesday, December 1/)).toBeInTheDocument();
  });

  it("changes only this event, and does not offer this and following on the first instance", async () => {
    const { user, server } = setup();
    await openCalendar(user);
    const editor = await editStandup(user, /^Daily standup, Monday, November 30/);
    await user.clear(within(editor).getByLabelText("Title"));
    await user.type(within(editor).getByLabelText("Title"), "Standup with demo");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    const choice = await screen.findByRole("dialog", { name: "Change a recurring event" });
    expect(within(choice).queryByRole("radio", { name: "This and following events" })).not.toBeInTheDocument();
    await user.click(within(choice).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(Object.keys(lastSet(server).update as object)[0]).toMatch(/~20261130T090000$/));
    expect(Object.values(lastSet(server).update as object)[0]).toEqual({ title: "Standup with demo" });
  });

  it("deletes one instance or the whole series", async () => {
    const { user, server } = setup();
    await openCalendar(user);
    await user.click(event(/^Daily standup, Tuesday, December 1/));
    await user.click(within(await screen.findByRole("dialog", { name: /Daily standup/ })).getByRole("button", { name: "Delete" }));
    const choice = await screen.findByRole("dialog", { name: "Delete a recurring event" });
    await user.click(within(choice).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(lastSet(server).destroy).toEqual([expect.stringMatching(/~20261201T090000$/)]));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Daily standup, Tuesday, December 1/ })).not.toBeInTheDocument());

    await user.click(event(/^Daily standup, Friday, December 4/));
    await user.click(within(await screen.findByRole("dialog", { name: /Daily standup/ })).getByRole("button", { name: "Delete" }));
    const again = await screen.findByRole("dialog", { name: "Delete a recurring event" });
    await user.click(within(again).getByRole("radio", { name: "All events" }));
    await user.click(within(again).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Daily standup/ })).not.toBeInTheDocument());
  });
});

describe("sharing and free/busy", () => {
  it("lists people with access, adds a local user and refuses outside addresses", async () => {
    const { user, server } = setup();
    await openCalendar(user);
    await user.click(screen.getByRole("button", { name: "Options for Personal" }));
    await user.click(await screen.findByRole("menuitem", { name: "Share…" }));
    const dialog = await screen.findByRole("dialog", { name: "Share “Personal”" });
    expect(await within(dialog).findByText("Irene Vidal")).toBeInTheDocument();
    expect(within(dialog).getByText("People on this server only.")).toBeInTheDocument();

    await user.type(within(dialog).getByRole("combobox", { name: "Add people" }), "someone@else.example");
    expect(await within(dialog).findByText("Only people with an account on this server can be added.")).toBeInTheDocument();

    await user.clear(within(dialog).getByRole("combobox", { name: "Add people" }));
    await user.type(within(dialog).getByRole("combobox", { name: "Add people" }), "ana g");
    await user.click(await screen.findByRole("option", { name: /Ana García/ }));
    await waitFor(() => {
      const call = jmapCalls(server).filter(([name]) => name === "Calendar/set").at(-1)!;
      expect(Object.values(call[1].update as object)[0]).toEqual({ [`shareWith/P${ANA.accountId}`]: { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: false } });
    });
    expect(await within(dialog).findByText("Ana García")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("combobox", { name: "Access for Irene Vidal" }));
    await user.click(await screen.findByRole("option", { name: "Can edit" }));
    await waitFor(() => expect(server.calendar.calendarsOf(ACCOUNT_ID).find((calendar) => calendar.name === "Personal")!.shares.get("A2f7a9d4")?.access).toBe("write"));
    await user.click(within(dialog).getByRole("button", { name: "Remove access for Ana García" }));
    await waitFor(() => expect(server.calendar.calendarsOf(ACCOUNT_ID).find((calendar) => calendar.name === "Personal")!.shares.has(ANA.accountId)).toBe(false));
  });

  it("shows attendees' availability and moves the proposed time with the keyboard", async () => {
    const { user, server } = setup();
    await openCalendar(user);
    await user.click(event(/^Design review: calendar sharing/));
    await user.click(within(await screen.findByRole("dialog", { name: "Design review: calendar sharing" })).getByRole("button", { name: "Edit" }));
    const editor = await screen.findByRole("dialog", { name: "Edit event" });
    const table = await within(editor).findByRole("table", { name: "Availability on Tuesday, December 1" });
    expect(await within(editor).findByText("2 of 3 attendees are busy at this time; 1 has no information")).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: /^Lucas Martin: busy 10:00 to 11:30, tentative 15:00 to 16:00/ })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "Daniel Okafor: no information" })).toBeInTheDocument();
    const freeBusy = jmapCalls(server).find(([name]) => name === "FreeBusy/get")![1];
    expect(freeBusy).toMatchObject({ addresses: ["demo@rustpost.test", "ana.garcia@rustpost.test", "lucas.martin@rustpost.test", "daniel.okafor@wrenhollow.example"], excludeUid: expect.any(String) });
    const band = within(editor).getByRole("slider", { name: "Proposed time" });
    expect(band).toHaveAttribute("aria-valuetext", "11:00 – 12:00");
    act(() => band.focus());
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(band).toHaveAttribute("aria-valuetext", "12:00 – 13:00");
    expect(within(editor).getByRole("combobox", { name: "Start time" })).toHaveValue("12:00");
    await user.click(within(editor).getByRole("button", { name: "Next free time" }));
    await waitFor(() => expect(band).not.toHaveAttribute("aria-valuetext", "12:00 – 13:00"));
  });
});

describe("keyboard and right to left", () => {
  it("moves through slots and events, opens and edits from the keyboard", async () => {
    const { user } = setup();
    const grid = await openCalendar(user);
    act(() => within(grid).getByRole("gridcell", { name: "Wednesday, December 2, 10:00" }).focus());
    expect(within(grid).getAllByRole("gridcell").filter((cell) => cell.tabIndex === 0)).toHaveLength(1);
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveAccessibleName("Thursday, December 3, 10:00");
    await user.keyboard("{Tab}");
    expect(document.activeElement).toHaveAccessibleName(/^Brindlemoor sync/);
    await user.keyboard("{Tab}");
    expect(document.activeElement).toHaveAccessibleName(/^Sprint demo/);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Sprint demo" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^Sprint demo/));
    await user.keyboard("e");
    expect(await screen.findByRole("dialog", { name: "Edit event" })).toBeInTheDocument();
  });

  it("runs days right to left in a right-to-left locale, with arrows following the reading direction", async () => {
    const { user } = setup({ locale: PSEUDO_RTL_LOCALE });
    await user.click(await waitFor(() => apps().getByRole("button", { name: "Calendar" })));
    const grid = await screen.findByRole("grid", { name: /Week/ });
    expect(document.documentElement.dir).toBe("rtl");
    const headers = within(grid).getAllByRole("columnheader").slice(1);
    // The week starts on Monday (the setting); columns run right to left.
    expect(headers[0]).toHaveAccessibleName(/Monday/);
    const cells = within(grid).getAllByRole("gridcell").filter((cell) => cell.dataset.slot === "20");
    act(() => cells[0]!.focus());
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(within(grid).getAllByRole("gridcell").filter((cell) => cell.dataset.slot === "20")[1]);
  });
});
