/**
 * Time arithmetic for the calendar, built on `Intl.DateTimeFormat` only (no
 * date library): instants to wall-clock parts in a zone and back, local
 * dates, JSCalendar durations. The server expands recurrences and gives
 * `utcStart`/`utcEnd`, so nothing here interprets rules for stored events.
 */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Wall-clock parts. `month` is 1 to 12. */
export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** `YYYY-MM-DD`. */
export type LocalDate = string;
/** `YYYY-MM-DDTHH:MM:SS`. */
export type LocalDateTime = string;

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

export function formatLocalDate(parts: Pick<LocalParts, "year" | "month" | "day">): LocalDate {
  return `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}`;
}

export function formatLocal(parts: LocalParts): LocalDateTime {
  return `${formatLocalDate(parts)}T${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}`;
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/;

/** Reads `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM[:SS]` (a trailing `Z` or offset is ignored). */
export function parseLocal(text: string): LocalParts {
  const match = LOCAL.exec(text);
  if (!match) throw new Error(`Not a local date-time: ${text}`);
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4] ?? 0),
    minute: Number(match[5] ?? 0),
    second: Number(match[6] ?? 0),
  };
}

/** The parts read as if they were UTC: a timeline for wall-clock arithmetic. */
export function wallMs(parts: LocalParts | string): number {
  const p = typeof parts === "string" ? parseLocal(parts) : parts;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

export function fromWallMs(ms: number): LocalParts {
  const date = new Date(ms);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  };
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      calendar: "gregory",
      numberingSystem: "latn",
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      era: "short",
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

/** Wall-clock parts of an instant in a zone. */
export function zonedParts(ms: number, zone: string): LocalParts {
  const parts: Record<string, string> = {};
  for (const part of partsFormatter(zone).formatToParts(new Date(ms))) parts[part.type] = part.value;
  const year = Number(parts.year) * (parts.era === "BC" || parts.era === "B" ? -1 : 1);
  return {
    year,
    month: Number(parts.month),
    day: Number(parts.day),
    // Some engines write midnight as 24 even with h23.
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** The zone's offset from UTC at an instant, in ms (positive east of Greenwich). */
export function zoneOffset(ms: number, zone: string): number {
  const whole = Math.floor(ms / 1000) * 1000;
  return wallMs(zonedParts(whole, zone)) - whole;
}

/**
 * The instant of a wall-clock time in a zone. A time that does not exist
 * (spring forward) takes the offset before the transition, so 02:30 becomes
 * 03:30; one that happens twice (fall back) is the first. This is RFC 5545
 * §3.3.5 and jiff's `Disambiguation::Compatible`, as the server does it.
 */
export function toInstant(local: LocalParts | string, zone: string): number {
  const wall = wallMs(local);
  const before = zoneOffset(wall - DAY, zone);
  const after = zoneOffset(wall + DAY, zone);
  const candidates = [...new Set([before, after])]
    .map((offset) => wall - offset)
    .filter((instant) => wallMs(zonedParts(instant, zone)) === wall)
    .sort((a, b) => a - b);
  if (candidates.length > 0) return candidates[0]!;
  // In a gap: the offset in force before it.
  return wall - before;
}

/** The local date-time of an instant in a zone. */
export function toLocal(ms: number, zone: string): LocalDateTime {
  return formatLocal(zonedParts(ms, zone));
}

/** `YYYY-MM-DDT00:00:00`. */
export function midnight(date: LocalDate): LocalDateTime {
  return `${date}T00:00:00`;
}

/** A local date-time from a date and minutes after midnight. */
export function atMinutes(date: LocalDate, minutes: number): LocalDateTime {
  return `${date}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:00`;
}

/** The last second of a local date, for `until`. */
export function endOfDay(date: LocalDate): LocalDateTime {
  return `${date}T23:59:59`;
}

export function localDateOf(text: LocalDateTime | LocalDate): LocalDate {
  return text.slice(0, 10);
}

/** Calendar-day arithmetic on local dates. */
export function addDays(date: LocalDate, days: number): LocalDate {
  return formatLocalDate(fromWallMs(wallMs(date) + days * DAY));
}

export function addDaysLocal(local: LocalDateTime, days: number): LocalDateTime {
  return formatLocal(fromWallMs(wallMs(local) + days * DAY));
}

/** Wall-clock minutes, ignoring zone transitions. */
export function addMinutesLocal(local: LocalDateTime, minutes: number): LocalDateTime {
  return formatLocal(fromWallMs(wallMs(local) + minutes * MINUTE));
}

/** Whole days from `a` to `b`. */
export function daysBetween(a: LocalDate, b: LocalDate): number {
  return Math.round((wallMs(b) - wallMs(a)) / DAY);
}

/** 0 is Sunday, as in `Date.getDay`. */
export function dayOfWeek(date: LocalDate | LocalDateTime): number {
  return new Date(wallMs(localDateOf(date))).getUTCDay();
}

/** The first day of the week holding `date`, for a week that starts on `firstDay` (0 Sunday). */
export function startOfWeek(date: LocalDate, firstDay: number): LocalDate {
  const back = (dayOfWeek(date) - firstDay + 7) % 7;
  return addDays(date, -back);
}

export function startOfMonth(date: LocalDate): LocalDate {
  return `${date.slice(0, 7)}-01`;
}

export function addMonths(date: LocalDate, months: number): LocalDate {
  const parts = parseLocal(date);
  const index = parts.year * 12 + parts.month - 1 + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return formatLocalDate({ year, month, day: Math.min(parts.day, last) });
}

export function daysInMonth(date: LocalDate): number {
  const { year, month } = parseLocal(date);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Today in a zone. */
export function today(zone: string, now = Date.now()): LocalDate {
  return localDateOf(toLocal(now, zone));
}

/** The instant a local day starts in a zone (midnight, or the first moment after a gap). */
export function startOfDayInstant(date: LocalDate, zone: string): number {
  return toInstant(`${date}T00:00:00`, zone);
}

// Durations ------------------------------------------------------------------

/** A JSCalendar duration: whole (nominal) days plus an exact remainder. */
export interface DurationParts {
  days: number;
  /** Milliseconds. */
  ms: number;
}

const DURATION = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

/** Reads `P1W`, `P1DT2H30M`, `-PT15M`; weeks count as seven days. */
export function parseDuration(text: string): DurationParts {
  const match = DURATION.exec(text.trim());
  if (!match) throw new Error(`Not a duration: ${text}`);
  const sign = match[1] === "-" ? -1 : 1;
  const days = Number(match[2] ?? 0) * 7 + Number(match[3] ?? 0);
  const ms = (Number(match[4] ?? 0) * 3600 + Number(match[5] ?? 0) * 60 + Number(match[6] ?? 0)) * 1000;
  return { days: sign * days || 0, ms: sign * ms || 0 };
}

/** Writes a duration in the shortest JSCalendar form (`PT0S` for nothing). */
export function formatDuration({ days, ms }: DurationParts): string {
  const negative = days < 0 || ms < 0;
  const d = Math.abs(days);
  let seconds = Math.round(Math.abs(ms) / 1000);
  const hours = Math.floor(seconds / 3600);
  seconds -= hours * 3600;
  const minutes = Math.floor(seconds / 60);
  seconds -= minutes * 60;
  let time = "";
  if (hours) time += `${hours}H`;
  if (minutes) time += `${minutes}M`;
  if (seconds) time += `${seconds}S`;
  if (!d && !time) return "PT0S";
  return `${negative ? "-" : ""}P${d ? `${d}D` : ""}${time ? `T${time}` : ""}`;
}

/** Approximate length, for sorting and layout only (days as 24 hours). */
export function durationMs(text: string): number {
  const { days, ms } = parseDuration(text);
  return days * DAY + ms;
}

/**
 * The local end of something that starts at `start` in `zone` and lasts
 * `duration`: days are calendar days, the rest is exact time (section 7.3),
 * so an hour-long event across a DST change ends an hour later in real time.
 */
export function addDuration(start: LocalDateTime, duration: string | DurationParts, zone: string): LocalDateTime {
  const { days, ms } = typeof duration === "string" ? parseDuration(duration) : duration;
  const shifted = addDaysLocal(start, days);
  if (!ms) return shifted;
  return toLocal(toInstant(shifted, zone) + ms, zone);
}

/** The duration from a local start to a local end in one zone (the inverse of `addDuration`). */
export function durationBetween(start: LocalDateTime, end: LocalDateTime, zone: string): DurationParts {
  const startTime = start.slice(11);
  const endTime = end.slice(11);
  const days = daysBetween(localDateOf(start), localDateOf(end)) - (endTime < startTime ? 1 : 0);
  const shifted = addDaysLocal(start, days);
  return { days, ms: Math.max(0, toInstant(end, zone) - toInstant(shifted, zone)) };
}

// UTC dates ------------------------------------------------------------------

/** `2026-12-01T09:00:00Z` from an instant (whole seconds, as JMAP writes UTCDate). */
export function utcDate(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function parseUtc(text: string): number {
  return Date.parse(text);
}

// Zones ----------------------------------------------------------------------

/** The browser's zone, or UTC when the engine does not say. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** IANA zones the engine knows, for the zone picker. */
export function supportedTimeZones(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  try {
    const zones = intl.supportedValuesOf?.("timeZone");
    if (zones && zones.length > 0) return zones.includes("UTC") ? zones : ["UTC", ...zones];
  } catch {
    // Older engines.
  }
  return ["UTC", "Europe/London", "Europe/Madrid", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Mexico_City", "America/Sao_Paulo", "Asia/Dubai", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney"];
}

/** Two names for the same zone (`UTC` and `Etc/UTC`, or the same name). */
export function sameZone(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const canonical = (zone: string) => (/^(Etc\/)?(UTC|UCT|Zulu|Universal|GMT|GMT0|Greenwich)$/i.test(zone) ? "UTC" : zone);
  return canonical(a) === canonical(b);
}
