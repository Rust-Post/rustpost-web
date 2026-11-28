/**
 * The arithmetic behind dragging, moving and resizing in the time grid and
 * the month view, as pure functions of grid positions. A position is
 * "absolute minutes": day index × 1440 + minutes after midnight, with the
 * day index counted in reading order (logical, so RTL needs no change here).
 */

export const SNAP = 15;
const DAY = 24 * 60;

export const snap = (minutes: number, step = SNAP) => Math.round(minutes / step) * step;
const floorSnap = (minutes: number, step = SNAP) => Math.floor(minutes / step) * step;

export interface GridRange {
  /** Absolute minutes, start inclusive, end exclusive. */
  start: number;
  end: number;
}

export const toAbsolute = (day: number, minutes: number) => day * DAY + minutes;
export const dayOf = (absolute: number) => Math.floor(absolute / DAY);
export const minutesOf = (absolute: number) => ((absolute % DAY) + DAY) % DAY;

/**
 * Selecting empty space: from where the pointer went down to where it is,
 * snapped to 15 minutes, within the anchor's day. A click (no movement)
 * selects `clickLength` minutes.
 */
export function selectRange(anchor: number, pointer: number, clickLength = 30): GridRange {
  const day = dayOf(anchor);
  const clamp = (value: number) => Math.min(toAbsolute(day + 1, 0), Math.max(toAbsolute(day, 0), value));
  const a = clamp(floorSnap(anchor));
  const b = clamp(pointer);
  if (Math.abs(b - anchor) < SNAP / 2) return { start: a, end: clamp(a + clickLength) };
  if (b >= anchor) return { start: a, end: Math.max(a + SNAP, clamp(Math.ceil(b / SNAP) * SNAP)) };
  return { start: clamp(floorSnap(b)), end: Math.max(clamp(floorSnap(b)) + SNAP, Math.ceil(anchor / SNAP) * SNAP) };
}

/** Moving: the grabbed point follows the pointer; the length stays. */
export function moveRange(original: GridRange, grabbedAt: number, pointer: number, days: number): GridRange {
  const length = original.end - original.start;
  const offset = grabbedAt - original.start;
  let start = snap(pointer - offset);
  start = Math.max(0, Math.min(toAbsolute(days, 0) - SNAP, start));
  return { start, end: start + length };
}

/** Resizing one edge; the other stays and the event keeps at least 15 minutes. */
export function resizeRange(original: GridRange, edge: "start" | "end", pointer: number): GridRange {
  if (edge === "end") return { start: original.start, end: Math.max(original.start + SNAP, snap(pointer)) };
  return { start: Math.min(original.end - SNAP, snap(pointer)), end: original.end };
}

/** Whole-day moves (month view, all-day strip). */
export function moveDays(from: number, to: number, grabbedDay: number, pointerDay: number, days: number): [from: number, to: number] {
  const length = to - from;
  const start = Math.max(-length, Math.min(days - 1, from + pointerDay - grabbedDay));
  return [start, start + length];
}

export type KeyMove = { kind: "move"; minutes: number } | { kind: "moveDays"; days: number } | { kind: "resizeEnd"; minutes: number };

/**
 * Alt+Arrow moves the focused event by 15 minutes or one day; Alt+Shift+Up
 * or Down changes its end. Left and right follow the reading direction.
 */
export function keyMove(key: string, shift: boolean, rtl: boolean): KeyMove | null {
  if (shift && key === "ArrowUp") return { kind: "resizeEnd", minutes: -SNAP };
  if (shift && key === "ArrowDown") return { kind: "resizeEnd", minutes: SNAP };
  if (key === "ArrowUp") return { kind: "move", minutes: -SNAP };
  if (key === "ArrowDown") return { kind: "move", minutes: SNAP };
  const forward = rtl ? "ArrowLeft" : "ArrowRight";
  const back = rtl ? "ArrowRight" : "ArrowLeft";
  if (key === forward) return { kind: "moveDays", days: 1 };
  if (key === back) return { kind: "moveDays", days: -1 };
  return null;
}

/** Applies a keyboard move to a range of absolute minutes. */
export function applyKeyMove(range: GridRange, move: KeyMove): GridRange {
  if (move.kind === "move") return { start: range.start + move.minutes, end: range.end + move.minutes };
  if (move.kind === "moveDays") return { start: range.start + move.days * DAY, end: range.end + move.days * DAY };
  return { start: range.start, end: Math.max(range.start + SNAP, range.end + move.minutes) };
}

/** The slot (absolute minutes) under a pointer, from the column area's geometry. */
export function pointToMinutes(
  point: { x: number; y: number },
  area: { left: number; right: number; top: number },
  options: { days: number; minuteHeight: number; scrollTop: number; rtl: boolean },
): number {
  const width = Math.max(1, area.right - area.left);
  const inline = options.rtl ? area.right - point.x : point.x - area.left;
  const day = Math.max(0, Math.min(options.days - 1, Math.floor((inline / width) * options.days)));
  const minutes = Math.max(0, Math.min(DAY, (point.y - area.top + options.scrollTop) / options.minuteHeight));
  return toAbsolute(day, minutes);
}

/** The day index under a pointer in a row of equal columns. */
export function pointToDay(x: number, area: { left: number; right: number }, days: number, rtl: boolean): number {
  const width = Math.max(1, area.right - area.left);
  const inline = rtl ? area.right - x : x - area.left;
  return Math.max(0, Math.min(days - 1, Math.floor((inline / width) * days)));
}

/** The keys that go forward and back in reading order. */
export function inlineKeys(rtl: boolean): { forward: string; back: string } {
  return rtl ? { forward: "ArrowLeft", back: "ArrowRight" } : { forward: "ArrowRight", back: "ArrowLeft" };
}
