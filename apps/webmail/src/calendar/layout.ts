import type { ViewEvent } from "./model.ts";
import { addDays, localDateOf, toLocal, type LocalDate } from "./time.ts";

/**
 * Where events go on screen: timed segments in day columns, side by side
 * when they overlap, and bars in lanes for the all-day strip and month rows.
 */

export const DAY_MINUTES = 24 * 60;

/** Minutes after local midnight of an instant in a zone (wall clock). */
export function minutesOfDay(ms: number, zone: string): number {
  const local = toLocal(ms, zone);
  return Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
}

export interface Segment {
  event: ViewEvent;
  day: LocalDate;
  /** Minutes after midnight, clipped to the day. */
  start: number;
  end: number;
  /** The event continues from the previous day or into the next one. */
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/** The part of each timed event that falls on `day` in the display zone. */
export function daySegments(events: ViewEvent[], day: LocalDate, zone: string): Segment[] {
  const segments: Segment[] = [];
  for (const event of events) {
    if (event.inStrip || event.firstDay > day || event.lastDay < day) continue;
    const startsToday = event.firstDay === day;
    const endsToday = event.lastDay === day;
    const start = startsToday ? minutesOfDay(event.start, zone) : 0;
    let end = endsToday ? minutesOfDay(event.end, zone) : DAY_MINUTES;
    if (endsToday && localDateOf(toLocal(event.end, zone)) !== day) end = DAY_MINUTES;
    segments.push({ event, day, start, end: Math.max(end, start), continuesBefore: !startsToday, continuesAfter: !endsToday });
  }
  return segments.sort((a, b) => a.start - b.start || b.end - a.end || a.event.key.localeCompare(b.event.key));
}

export interface Placed<T> {
  item: T;
  /** Column within its cluster, from the inline start. */
  column: number;
  /** Columns in the cluster. */
  columns: number;
  /** How many columns it may span (free columns to its inline end). */
  span: number;
}

/**
 * Overlapping segments share the width side by side: each cluster of
 * transitively overlapping segments gets as many columns as it needs, and a
 * segment widens into free columns to its inline end.
 */
export function layoutColumns<T extends { start: number; end: number }>(items: T[], minLength = 20): Placed<T>[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const placed: Placed<T>[] = [];
  let cluster: { item: T; column: number; end: number }[] = [];
  let clusterEnd = -Infinity;
  const visualEnd = (item: T) => Math.max(item.end, item.start + minLength);
  const flush = () => {
    const columns = Math.max(1, ...cluster.map((entry) => entry.column + 1));
    for (const entry of cluster) {
      let span = 1;
      while (
        entry.column + span < columns &&
        !cluster.some((other) => other !== entry && other.column === entry.column + span && other.item.start < visualEnd(entry.item) && visualEnd(other.item) > entry.item.start)
      ) {
        span++;
      }
      placed.push({ item: entry.item, column: entry.column, columns, span });
    }
    cluster = [];
  };
  for (const item of sorted) {
    if (item.start >= clusterEnd && cluster.length > 0) {
      flush();
      clusterEnd = -Infinity;
    }
    const columnsEnd: number[] = [];
    for (const entry of cluster) columnsEnd[entry.column] = Math.max(columnsEnd[entry.column] ?? -Infinity, entry.end);
    let column = 0;
    while (columnsEnd[column] !== undefined && columnsEnd[column]! > item.start) column++;
    cluster.push({ item, column, end: visualEnd(item) });
    clusterEnd = Math.max(clusterEnd, visualEnd(item));
  }
  if (cluster.length > 0) flush();
  return placed;
}

export interface Lane<T> {
  item: T;
  lane: number;
  /** First and last column (day index) the bar covers. */
  from: number;
  to: number;
}

/** Packs bars (day ranges) into lanes, longest and earliest first. */
export function packLanes<T>(items: { item: T; from: number; to: number }[]): Lane<T>[] {
  const sorted = [...items].sort((a, b) => a.from - b.from || b.to - b.from - (a.to - a.from));
  const lanes: number[][] = [];
  const result: Lane<T>[] = [];
  for (const entry of sorted) {
    let lane = 0;
    while (lanes[lane]?.some((day) => day >= entry.from && day <= entry.to)) lane++;
    lanes[lane] ??= [];
    for (let day = entry.from; day <= entry.to; day++) lanes[lane]!.push(day);
    result.push({ ...entry, lane });
  }
  return result;
}

/** The weeks of a month view: from the week holding the 1st to the week holding the last day. */
export function monthWeeks(first: LocalDate, weeks: number): LocalDate[][] {
  return Array.from({ length: weeks }, (_, week) => Array.from({ length: 7 }, (_, day) => addDays(first, week * 7 + day)));
}
