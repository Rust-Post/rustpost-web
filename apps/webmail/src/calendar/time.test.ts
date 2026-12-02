import { describe, expect, it } from "vitest";
import { formatHour, formatRangeLabel, formatTime, offsetLabel, weekdayNames, zoneName } from "./format.ts";
import { regionalLocale, resolveFirstDay, resolveHourCycle, weekInfo } from "./locale.ts";
import {
  addDays,
  addDuration,
  addMonths,
  dayOfWeek,
  durationBetween,
  formatDuration,
  parseDuration,
  sameZone,
  startOfWeek,
  toInstant,
  toLocal,
  utcDate,
  zoneOffset,
} from "./time.ts";

const utc = (text: string) => Date.parse(text);

describe("time.ts across zones", () => {
  it("converts wall clock to instants and back in several zones", () => {
    expect(utcDate(toInstant("2026-11-30T16:30:00", "Europe/Madrid"))).toBe("2026-11-30T15:30:00Z");
    expect(utcDate(toInstant("2026-07-01T09:00:00", "America/New_York"))).toBe("2026-07-01T13:00:00Z");
    expect(utcDate(toInstant("2026-12-01T09:00:00", "Asia/Kolkata"))).toBe("2026-12-01T03:30:00Z");
    expect(utcDate(toInstant("2026-12-01T09:00:00", "UTC"))).toBe("2026-12-01T09:00:00Z");
    expect(toLocal(utc("2026-11-30T15:30:00Z"), "Europe/Madrid")).toBe("2026-11-30T16:30:00");
    expect(toLocal(utc("2026-12-31T23:30:00Z"), "Asia/Tokyo")).toBe("2027-01-01T08:30:00");
    expect(toLocal(utc("2026-01-01T03:00:00Z"), "America/Los_Angeles")).toBe("2025-12-31T19:00:00");
  });

  it("reads offsets, including half and quarter hours", () => {
    expect(zoneOffset(utc("2026-01-15T12:00:00Z"), "Europe/Madrid") / 60_000).toBe(60);
    expect(zoneOffset(utc("2026-07-15T12:00:00Z"), "Europe/Madrid") / 60_000).toBe(120);
    expect(zoneOffset(utc("2026-07-15T12:00:00Z"), "Asia/Kathmandu") / 60_000).toBe(345);
    expect(offsetLabel("America/St_Johns", utc("2026-01-15T12:00:00Z"))).toBe("UTC−03:30");
    expect(offsetLabel("Etc/UTC")).toBe("UTC");
  });

  it("names zones, and falls back to the IANA name when the locale only has an offset", () => {
    expect(zoneName("Europe/Madrid", "en")).toBe("Central European Time");
    // ICU calls fixed-offset zones "GMT-03:00": not a name.
    expect(zoneName("Etc/GMT+3", "en")).toBe("Etc/GMT+3");
    expect(zoneName("Etc/GMT-5", "en")).toBe("Etc/GMT-5");
  });

  it("takes the offset before a spring-forward gap (02:30 becomes 03:30)", () => {
    // Madrid moves from 02:00 CET to 03:00 CEST on 29 March 2026.
    const instant = toInstant("2026-03-29T02:30:00", "Europe/Madrid");
    expect(utcDate(instant)).toBe("2026-03-29T01:30:00Z");
    expect(toLocal(instant, "Europe/Madrid")).toBe("2026-03-29T03:30:00");
    // New York: 8 March 2026 at 02:00.
    expect(toLocal(toInstant("2026-03-08T02:15:00", "America/New_York"), "America/New_York")).toBe("2026-03-08T03:15:00");
  });

  it("takes the first of two fall-back times", () => {
    // Madrid goes back from 03:00 CEST to 02:00 CET on 25 October 2026.
    expect(utcDate(toInstant("2026-10-25T02:30:00", "Europe/Madrid"))).toBe("2026-10-25T00:30:00Z");
    expect(utcDate(toInstant("2026-11-01T01:30:00", "America/New_York"))).toBe("2026-11-01T05:30:00Z");
  });

  it("handles Lord Howe's 30-minute daylight saving time", () => {
    expect(zoneOffset(utc("2026-01-15T00:00:00Z"), "Australia/Lord_Howe") / 60_000).toBe(660);
    expect(zoneOffset(utc("2026-07-15T00:00:00Z"), "Australia/Lord_Howe") / 60_000).toBe(630);
  });

  it("adds durations as calendar days plus exact time across DST", () => {
    expect(addDuration("2026-03-28T10:00:00", "P1D", "Europe/Madrid")).toBe("2026-03-29T10:00:00");
    // An hour from 01:30 on the spring-forward night ends at 03:30 wall clock.
    expect(addDuration("2026-03-29T01:30:00", "PT1H", "Europe/Madrid")).toBe("2026-03-29T03:30:00");
    expect(addDuration("2026-11-30T23:00:00", "PT2H", "Europe/Madrid")).toBe("2026-12-01T01:00:00");
    expect(addDuration("2026-12-01T00:00:00", "P3D", "UTC")).toBe("2026-12-04T00:00:00");
    expect(durationBetween("2026-03-29T01:30:00", "2026-03-29T03:30:00", "Europe/Madrid")).toEqual({ days: 0, ms: 3_600_000 });
    expect(durationBetween("2026-11-30T22:00:00", "2026-12-01T06:00:00", "Europe/Madrid")).toEqual({ days: 0, ms: 8 * 3_600_000 });
    expect(durationBetween("2026-12-01T10:00:00", "2026-12-03T11:30:00", "UTC")).toEqual({ days: 2, ms: 5_400_000 });
  });

  it("parses and writes JSCalendar durations", () => {
    expect(parseDuration("PT45M")).toEqual({ days: 0, ms: 45 * 60_000 });
    expect(parseDuration("P1W")).toEqual({ days: 7, ms: 0 });
    expect(parseDuration("-PT15M")).toEqual({ days: 0, ms: -15 * 60_000 });
    expect(parseDuration("P1DT2H")).toEqual({ days: 1, ms: 2 * 3_600_000 });
    expect(formatDuration({ days: 0, ms: 0 })).toBe("PT0S");
    expect(formatDuration({ days: 3, ms: 0 })).toBe("P3D");
    expect(formatDuration({ days: 1, ms: 90 * 60_000 })).toBe("P1DT1H30M");
    expect(formatDuration({ days: 0, ms: -15 * 60_000 })).toBe("-PT15M");
  });

  it("does calendar arithmetic on local dates", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
    expect(dayOfWeek("2026-12-01")).toBe(2);
    expect(startOfWeek("2026-12-03", 1)).toBe("2026-11-30");
    expect(startOfWeek("2026-12-03", 0)).toBe("2026-11-29");
    expect(startOfWeek("2026-12-03", 6)).toBe("2026-11-28");
  });

  it("treats UTC aliases as one zone", () => {
    expect(sameZone("UTC", "Etc/UTC")).toBe(true);
    expect(sameZone("Europe/Madrid", "Europe/Paris")).toBe(false);
    expect(sameZone(null, "UTC")).toBe(false);
  });
});

describe("week start and hour cycle per locale", () => {
  it("reads the first day of the week and the weekend from the locale", () => {
    expect(weekInfo("en-US")).toMatchObject({ firstDay: 0, weekend: [6, 0] });
    expect(weekInfo("en-GB").firstDay).toBe(1);
    expect(weekInfo("es").firstDay).toBe(1);
    expect(weekInfo("fa-IR")).toMatchObject({ firstDay: 6, weekend: [5] });
  });

  it("lets the setting override the locale", () => {
    expect(resolveFirstDay("auto", "es")).toBe(1);
    expect(resolveFirstDay("sunday", "es")).toBe(0);
    expect(resolveFirstDay("saturday", "en-US")).toBe(6);
    expect(resolveFirstDay("monday", "en-US")).toBe(1);
  });

  it("follows the locale's clock unless the user picks one", () => {
    expect(resolveHourCycle("auto", "en-US")).toBe("h12");
    expect(resolveHourCycle("auto", "es")).toBe("h23");
    expect(resolveHourCycle("auto", "en-GB")).toBe("h23");
    expect(resolveHourCycle("h23", "en-US")).toBe("h23");
    expect(resolveHourCycle("h12", "es")).toBe("h12");
  });

  it("borrows the region from the browser's matching language", () => {
    expect(regionalLocale("en", ["en-GB", "es-ES"])).toBe("en-GB");
    expect(regionalLocale("es", ["en-GB", "es-MX"])).toBe("es-MX");
    expect(regionalLocale("he", ["en-US"])).toBe("he");
  });

  it("formats times, hours, weekdays and ranges with the locale", () => {
    const en = { locale: "en-US", zone: "Europe/Madrid", hourCycle: "h12" as const, firstDay: 0 };
    const es = { locale: "es", zone: "Europe/Madrid", hourCycle: "h23" as const, firstDay: 1 };
    const at = utc("2026-12-01T13:05:00Z");
    expect(formatTime(at, en).replace(/\s/g, " ")).toBe("2:05 PM");
    expect(formatTime(at, es)).toBe("14:05");
    expect(formatHour(9, es)).toBe("09:00");
    expect(formatHour(15, en).replace(/\s/g, " ")).toBe("3 PM");
    expect(weekdayNames(en, "short")[0]).toBe("Sun");
    expect(weekdayNames(es, "short")[0]).toMatch(/^lun/);
    expect(formatRangeLabel("2026-11-30", "2026-12-06", { locale: "en-GB" }).replace(/\s/g, " ")).toBe("30 Nov – 6 Dec 2026");
    expect(formatRangeLabel("2026-12-01", "2026-12-31", { locale: "en-GB" }, true)).toBe("December 2026");
  });
});
