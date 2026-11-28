import { describe, expect, it } from "vitest";
import { contrast, eventTones, PRESET_COLORS } from "./colors.ts";
import { applyKeyMove, keyMove, moveDays, moveRange, pointToMinutes, resizeRange, selectRange, toAbsolute } from "./drag.ts";
import { layoutColumns, packLanes } from "./layout.ts";
import {
  alertMinutes,
  deleteInstanceRequest,
  diffEvent,
  draftToEvent,
  editInstanceRequest,
  eventToDraft,
  offsetAlert,
  placementPatch,
  recurrenceChoices,
  type SeriesContext,
} from "./requests.ts";

const base = {
  id: "K40",
  uid: "planning-uid",
  start: "2026-12-01T10:00:00",
  timeZone: "Europe/Madrid",
  duration: "PT1H",
  title: "Planning",
  calendarIds: { C7: true as const },
  recurrenceRule: { frequency: "weekly" as const, byDay: [{ day: "tu" as const }], count: 10 },
  recurrenceOverrides: { "2026-12-22T10:00:00": { excluded: true }, "2026-12-08T10:00:00": { title: "Planning (short)" } },
};
const third: SeriesContext = {
  instance: { id: "K40~20261215T100000", start: "2026-12-15T10:00:00", recurrenceId: "2026-12-15T10:00:00", baseEventId: "K40" },
  base,
};
const first: SeriesContext = {
  instance: { id: "K40~20261201T100000", start: "2026-12-01T10:00:00", recurrenceId: "2026-12-01T10:00:00", baseEventId: "K40" },
  base,
};
const options = { accountId: "A1", sendSchedulingMessages: true, newUid: "new-uid" };

describe("recurrence edit requests (calendar.md 5.6)", () => {
  it("edits this event as an update of the instance id", () => {
    expect(editInstanceRequest("this", third, { title: "Planning (moved)", start: "2026-12-15T11:00:00" }, options)).toEqual({
      accountId: "A1",
      sendSchedulingMessages: true,
      update: { "K40~20261215T100000": { title: "Planning (moved)", start: "2026-12-15T11:00:00" } },
    });
  });

  it("edits all events on the base id, shifting the base start as the instance moved", () => {
    expect(editInstanceRequest("all", third, { title: "Weekly planning", start: "2026-12-15T11:30:00" }, options)).toEqual({
      accountId: "A1",
      sendSchedulingMessages: true,
      update: { K40: { title: "Weekly planning", start: "2026-12-01T11:30:00" } },
    });
  });

  it("splits for this and following: ends the old series and creates the rest", () => {
    const request = editInstanceRequest("following", third, { title: "Planning v2" }, { ...options, priorCount: 2 });
    expect(request.update).toEqual({ K40: { "recurrenceRule/until": "2026-12-15T09:59:59", "recurrenceRule/count": null } });
    expect(request.create).toEqual({
      split: {
        calendarIds: { C7: true },
        title: "Planning v2",
        start: "2026-12-15T10:00:00",
        timeZone: "Europe/Madrid",
        duration: "PT1H",
        uid: "new-uid",
        recurrenceRule: { frequency: "weekly", byDay: [{ day: "tu" }], count: 8 },
        recurrenceOverrides: { "2026-12-22T10:00:00": { excluded: true } },
        relatedTo: { "planning-uid": { relation: { first: true } } },
      },
    });
    expect(request.destroy).toBeUndefined();
  });

  it("treats this and following on the first instance as all events, and does not offer it", () => {
    expect(recurrenceChoices(first)).toEqual(["this", "all"]);
    expect(recurrenceChoices(third)).toEqual(["this", "following", "all"]);
    expect(recurrenceChoices(third, { timeZone: "UTC" })).toEqual(["following", "all"]);
    expect(editInstanceRequest("following", first, { title: "x" }, options)).toEqual({ accountId: "A1", sendSchedulingMessages: true, update: { K40: { title: "x" } } });
  });

  it("deletes this, this and following, or all", () => {
    expect(deleteInstanceRequest("this", third, options)).toEqual({ accountId: "A1", sendSchedulingMessages: true, destroy: ["K40~20261215T100000"] });
    expect(deleteInstanceRequest("all", third, options)).toEqual({ accountId: "A1", sendSchedulingMessages: true, destroy: ["K40"] });
    expect(deleteInstanceRequest("following", third, { ...options, sendSchedulingMessages: false })).toEqual({
      accountId: "A1",
      sendSchedulingMessages: false,
      update: { K40: { "recurrenceRule/until": "2026-12-15T09:59:59", "recurrenceRule/count": null } },
    });
    expect(deleteInstanceRequest("following", first, options)).toEqual({ accountId: "A1", sendSchedulingMessages: true, destroy: ["K40"] });
  });
});

describe("moves, resizes and the editor model", () => {
  it("writes a moved event in its own zone and converts between the strip and the grid", () => {
    const madrid = { showWithoutTime: false, timeZone: "America/New_York", start: "2026-12-01T10:00:00", duration: "PT1H" };
    // 16:00 UTC is 11:00 in New York.
    expect(placementPatch(madrid, { allDay: false, start: Date.parse("2026-12-01T16:00:00Z"), end: Date.parse("2026-12-01T17:00:00Z") }, "Europe/Madrid")).toEqual({ start: "2026-12-01T11:00:00" });
    expect(placementPatch(madrid, { allDay: false, start: Date.parse("2026-12-01T16:00:00Z"), end: Date.parse("2026-12-01T17:30:00Z") }, "Europe/Madrid")).toEqual({ start: "2026-12-01T11:00:00", duration: "PT1H30M" });
    expect(placementPatch(madrid, { allDay: true, firstDay: "2026-12-03", lastDay: "2026-12-04" }, "Europe/Madrid")).toEqual({ start: "2026-12-03T00:00:00", duration: "P2D", showWithoutTime: true, timeZone: null });
    const allDay = { showWithoutTime: true, timeZone: null, start: "2026-12-01T00:00:00", duration: "P1D" };
    expect(placementPatch(allDay, { allDay: false, start: Date.parse("2026-12-01T08:00:00Z"), end: Date.parse("2026-12-01T09:00:00Z") }, "Europe/Madrid")).toEqual({
      start: "2026-12-01T09:00:00",
      showWithoutTime: false,
      timeZone: "Europe/Madrid",
      duration: "PT1H",
    });
  });

  it("round-trips all-day and cross-midnight events through the draft", () => {
    const night = eventToDraft({ start: "2026-12-03T22:00:00", duration: "PT3H", timeZone: "Europe/Madrid", showWithoutTime: false }, "A1/C7", "Europe/Madrid");
    expect(night.end).toBe("2026-12-04T01:00:00");
    expect(draftToEvent(night, "Europe/Madrid")).toMatchObject({ start: "2026-12-03T22:00:00", duration: "PT3H", showWithoutTime: false });
    const trip = eventToDraft({ start: "2026-12-04T00:00:00", duration: "P3D", timeZone: null, showWithoutTime: true }, "A1/C7", "Europe/Madrid");
    expect(trip).toMatchObject({ allDay: true, start: "2026-12-04T00:00:00", end: "2026-12-06T00:00:00" });
    expect(draftToEvent({ ...trip, end: "2026-12-04T00:00:00" }, "Europe/Madrid")).toMatchObject({ duration: "P1D", timeZone: null, showWithoutTime: true });
    expect(diffEvent({ title: "a", duration: "PT1H" }, { title: "b", duration: "PT1H", locations: null })).toEqual({ title: "b" });
  });

  it("converts reminders to offsets and back", () => {
    expect(offsetAlert(15).trigger).toEqual({ "@type": "OffsetTrigger", offset: "-PT15M", relativeTo: "start" });
    expect(alertMinutes(offsetAlert(15))).toBe(15);
    expect(alertMinutes(offsetAlert(-540))).toBe(-540);
    expect(alertMinutes(offsetAlert(0))).toBe(0);
  });
});

describe("drag, move and resize reducers", () => {
  it("selects ranges snapped to 15 minutes within one day", () => {
    expect(selectRange(toAbsolute(1, 600), toAbsolute(1, 600))).toEqual({ start: toAbsolute(1, 600), end: toAbsolute(1, 630) });
    expect(selectRange(toAbsolute(1, 607), toAbsolute(1, 680))).toEqual({ start: toAbsolute(1, 600), end: toAbsolute(1, 690) });
    expect(selectRange(toAbsolute(1, 700), toAbsolute(1, 610))).toEqual({ start: toAbsolute(1, 600), end: toAbsolute(1, 705) });
    // Dragging into the next day stops at midnight.
    expect(selectRange(toAbsolute(1, 1380), toAbsolute(2, 120)).end).toBe(toAbsolute(2, 0));
  });

  it("moves keeping the length and the grab point, between days", () => {
    const range = { start: toAbsolute(0, 600), end: toAbsolute(0, 660) };
    expect(moveRange(range, toAbsolute(0, 630), toAbsolute(2, 845), 7)).toEqual({ start: toAbsolute(2, 810), end: toAbsolute(2, 870) });
    expect(moveRange(range, toAbsolute(0, 600), -50, 7).start).toBe(0);
  });

  it("resizes either edge, never below 15 minutes", () => {
    const range = { start: 600, end: 660 };
    expect(resizeRange(range, "end", 712)).toEqual({ start: 600, end: 705 });
    expect(resizeRange(range, "end", 590)).toEqual({ start: 600, end: 615 });
    expect(resizeRange(range, "start", 551)).toEqual({ start: 555, end: 660 });
    expect(resizeRange(range, "start", 700)).toEqual({ start: 645, end: 660 });
  });

  it("moves whole days in the month view", () => {
    expect(moveDays(3, 5, 4, 10, 42)).toEqual([9, 11]);
  });

  it("maps Alt+Arrow keys, mirrored in right-to-left layouts", () => {
    expect(keyMove("ArrowDown", false, false)).toEqual({ kind: "move", minutes: 15 });
    expect(keyMove("ArrowRight", false, false)).toEqual({ kind: "moveDays", days: 1 });
    expect(keyMove("ArrowRight", false, true)).toEqual({ kind: "moveDays", days: -1 });
    expect(keyMove("ArrowUp", true, false)).toEqual({ kind: "resizeEnd", minutes: -15 });
    expect(applyKeyMove({ start: 600, end: 660 }, { kind: "resizeEnd", minutes: -60 })).toEqual({ start: 600, end: 615 });
  });

  it("maps pointer positions to slots with logical columns", () => {
    const area = { left: 100, right: 800, top: 50 };
    const geometry = { days: 7, minuteHeight: 0.8, scrollTop: 400, rtl: false };
    expect(pointToMinutes({ x: 150, y: 50 }, area, geometry)).toBe(toAbsolute(0, 500));
    expect(pointToMinutes({ x: 150, y: 50 }, area, { ...geometry, rtl: true })).toBe(toAbsolute(6, 500));
  });
});

describe("layout", () => {
  it("puts overlapping events side by side and lets them widen into free columns", () => {
    const placed = layoutColumns([
      { id: "a", start: 540, end: 600 },
      { id: "b", start: 570, end: 630 },
      { id: "c", start: 600, end: 660 },
      { id: "d", start: 720, end: 780 },
    ]);
    const byId = Object.fromEntries(placed.map((entry) => [entry.item.id, [entry.column, entry.columns, entry.span]]));
    expect(byId).toEqual({ a: [0, 2, 1], b: [1, 2, 1], c: [0, 2, 1], d: [0, 1, 1] });
  });

  it("packs bars into lanes", () => {
    const lanes = packLanes([
      { item: "conference", from: 1, to: 3 },
      { item: "trip", from: 3, to: 5 },
      { item: "holiday", from: 0, to: 0 },
    ]);
    expect(Object.fromEntries(lanes.map((lane) => [lane.item, lane.lane]))).toEqual({ holiday: 0, conference: 0, trip: 1 });
  });
});

describe("calendar colours", () => {
  it("offers presets with 4.5:1 contrast on the light surface", () => {
    for (const color of PRESET_COLORS) expect(contrast(color, "#FFFBFF"), color).toBeGreaterThanOrEqual(4.5);
  });

  it("derives event fills whose text keeps 4.5:1 in both themes", () => {
    for (const color of [...PRESET_COLORS, "#FFEB3B", "#00FF00", "#000000"]) {
      for (const dark of [false, true]) {
        const tones = eventTones(color, dark);
        expect(contrast(tones.fill, tones.onFill), `${color} ${dark}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(tones.hatch, tones.onFill), `${color} ${dark} hatch`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
