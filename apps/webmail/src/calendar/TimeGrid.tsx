import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import { alpha, useTheme } from "@mui/material/styles";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { applyKeyMove, dayOf, inlineKeys, keyMove, minutesOf, moveDays, moveRange, pointToDay, pointToMinutes, resizeRange, selectRange, toAbsolute, type GridRange } from "./drag.ts";
import { EventBlock } from "./EventBlock.tsx";
import { DATE, dayNumber, formatDate, formatHour, formatMinutes, longDay } from "./format.ts";
import { eventLabel, timeText } from "./labels.ts";
import { DAY_MINUTES, daySegments, layoutColumns, minutesOfDay, packLanes } from "./layout.ts";
import type { CalendarPrefs } from "./locale.ts";
import { spanIn, type ViewEvent } from "./model.ts";
import type { Placement } from "./requests.ts";
import { addDays, atMinutes, daysBetween, localDateOf, toInstant, toLocal, type LocalDate } from "./time.ts";

export type Selection = { allDay: false; start: number; end: number } | { allDay: true; firstDay: LocalDate; lastDay: LocalDate };

export interface GridHandlers {
  onOpen: (view: ViewEvent, anchor: HTMLElement) => void;
  onEdit: (view: ViewEvent) => void;
  onDelete: (view: ViewEvent, anchor: HTMLElement | null) => void;
  onSelect: (selection: Selection) => void;
  onPlace: (view: ViewEvent, placement: Placement) => void;
  /** Arrow keys past the first or last day. */
  onNavigate: (delta: number) => void;
  /** "+N" in the all-day strip or a month cell. */
  onMore: (day: LocalDate, anchor: HTMLElement) => void;
  onDayClick?: (day: LocalDate) => void;
}

type Focus = { kind: "slot"; day: number; slot: number } | { kind: "allday"; day: number } | { kind: "event"; key: string };

type Drag =
  | { kind: "create"; region: "grid"; anchor: number; current: number; pointerId: number; moved: boolean; x: number; y: number }
  | { kind: "create"; region: "strip"; anchorDay: number; currentDay: number; pointerId: number; moved: boolean; x: number; y: number }
  | {
      kind: "move" | "start" | "end";
      view: ViewEvent;
      /** Where the event was, in absolute minutes (grid) or days (strip). */
      original: GridRange;
      originalDays: [number, number];
      grabbed: number;
      grabbedDay: number;
      region: "grid" | "strip";
      from: "grid" | "strip";
      range: GridRange;
      days: [number, number];
      pointerId: number;
      moved: boolean;
      x: number;
      y: number;
    };

const STRIP_ROWS = 4;
const BAR = 22;

export function TimeGrid({
  days,
  events,
  prefs,
  today,
  now,
  label,
  rules,
  selection,
  touch,
  handlers,
}: {
  days: LocalDate[];
  events: ViewEvent[];
  prefs: CalendarPrefs;
  today: LocalDate;
  now: number;
  label: string;
  rules: (view: ViewEvent) => string | null;
  selection: Selection | null;
  /** Touch layout: no drag; long-press creates. */
  touch: boolean;
  handlers: GridHandlers;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const rtl = theme.direction === "rtl";
  const hourHeight = theme.density === "compact" ? 40 : 48;
  const slotHeight = hourHeight / 2;
  const minuteHeight = hourHeight / 60;
  const gutter = 56;
  const scroller = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const longPress = useRef<number | null>(null);
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const dayIndex = (day: LocalDate) => daysBetween(first, day);

  const initialFocus = (): Focus => {
    const index = Math.max(0, days.indexOf(today));
    const minutes = days.includes(today) ? minutesOfDay(now, prefs.zone) : prefs.workStart;
    return { kind: "slot", day: index, slot: Math.min(47, Math.floor(minutes / 30)) };
  };
  const [focus, setFocus] = useState<Focus>(initialFocus);
  const [focusDays, setFocusDays] = useState(days.join());
  // A new range keeps the focused time on a day that exists.
  if (focusDays !== days.join()) {
    setFocusDays(days.join());
    setFocus((current) => (current.kind === "event" ? initialFocus() : { ...current, day: Math.min(current.day, days.length - 1) } as Focus));
  }

  // Scroll to one hour before now, or the start of working hours.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const minutes = days.includes(today) ? minutesOfDay(now, prefs.zone) - 60 : prefs.workStart;
    element.scrollTop = Math.max(0, minutes * minuteHeight);
    // Only when the range changes, not on every tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days.join(), minuteHeight]);

  const stripEvents = useMemo(() => events.filter((event) => event.inStrip), [events]);
  const timed = useMemo(() => events.filter((event) => !event.inStrip), [events]);
  const perDay = useMemo(
    () =>
      days.map((day) => {
        const placed = layoutColumns(daySegments(timed, day, prefs.zone));
        const bySlot = new Map<number, typeof placed>();
        for (const entry of placed) {
          const slot = Math.min(47, Math.floor(entry.item.start / 30));
          bySlot.set(slot, [...(bySlot.get(slot) ?? []), entry]);
        }
        return { day, placed, bySlot };
      }),
    [days, timed, prefs.zone],
  );

  const lanes = useMemo(() => {
    const bars = stripEvents.flatMap((event) => {
      const span = spanIn(event, first, last);
      return span ? [{ item: event, from: span[0], to: span[1] }] : [];
    });
    return packLanes(bars);
  }, [stripEvents, first, last]);
  const laneCount = lanes.reduce((max, lane) => Math.max(max, lane.lane + 1), 0);
  const shownLanes = laneCount > STRIP_ROWS ? STRIP_ROWS - 1 : laneCount;
  const hiddenPerDay = days.map((_, index) => lanes.filter((lane) => lane.lane >= shownLanes && lane.from <= index && lane.to >= index).length);
  const stripRows = Math.max(1, shownLanes + (laneCount > STRIP_ROWS ? 1 : 0));

  // Geometry -------------------------------------------------------------------

  const columnsArea = () => {
    const cells = root.current?.querySelectorAll<HTMLElement>("[data-slot='0']");
    const rects = [...(cells ?? [])].map((cell) => cell.getBoundingClientRect());
    const top = scroller.current?.getBoundingClientRect().top ?? 0;
    if (rects.length === 0) return { left: 0, right: 1, top };
    return { left: Math.min(...rects.map((rect) => rect.left)), right: Math.max(...rects.map((rect) => rect.right)), top };
  };
  const pointAt = (x: number, y: number) =>
    pointToMinutes({ x, y }, columnsArea(), { days: days.length, minuteHeight, scrollTop: scroller.current?.scrollTop ?? 0, rtl });
  const dayAt = (x: number) => pointToDay(x, columnsArea(), days.length, rtl);
  const inStrip = (y: number) => y < (scroller.current?.getBoundingClientRect().top ?? 0);

  const eventRange = (view: ViewEvent): GridRange => {
    const startDay = Math.max(0, dayIndex(view.firstDay));
    const start = view.firstDay < first ? 0 : toAbsolute(startDay, minutesOfDay(view.start, prefs.zone));
    return { start, end: start + Math.max(15, Math.round((view.end - view.start) / 60_000)) };
  };
  const eventDays = (view: ViewEvent): [number, number] => [dayIndex(view.firstDay), dayIndex(view.lastDay)];

  const instantOf = (absolute: number) => {
    const day = Math.max(0, Math.min(days.length - 1, dayOf(absolute)));
    const extra = dayOf(absolute) - day;
    const base = addDays(days[day]!, extra);
    const minutes = minutesOf(absolute);
    return toInstant(atMinutes(base, minutes), prefs.zone);
  };

  // Pointer interaction ---------------------------------------------------------

  const update = (next: Drag | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("[data-more], [role=columnheader]")) return;
    const eventElement = target.closest<HTMLElement>("[data-event-key]");
    const strip = inStrip(event.clientY);
    if (touch || event.pointerType === "touch") {
      if (eventElement) return;
      const { clientX, clientY } = event;
      longPress.current = window.setTimeout(() => {
        longPress.current = null;
        if (strip) {
          const day = days[dayAt(clientX)]!;
          handlers.onSelect({ allDay: true, firstDay: day, lastDay: day });
        } else {
          const range = selectRange(pointAt(clientX, clientY), pointAt(clientX, clientY));
          handlers.onSelect({ allDay: false, start: instantOf(range.start), end: instantOf(range.end) });
        }
      }, 500);
      return;
    }
    const base = { pointerId: event.pointerId, moved: false, x: event.clientX, y: event.clientY };
    if (eventElement) {
      const view = events.find((candidate) => candidate.key === eventElement.dataset.eventKey);
      if (!view || !view.editable) return;
      const handle = target.closest<HTMLElement>("[data-handle]")?.dataset.handle as "start" | "end" | undefined;
      const from = view.inStrip ? ("strip" as const) : ("grid" as const);
      const original = eventRange(view);
      update({
        kind: handle ?? "move",
        view,
        original,
        originalDays: eventDays(view),
        grabbed: from === "grid" ? pointAt(event.clientX, event.clientY) : original.start,
        grabbedDay: dayAt(event.clientX),
        region: from,
        from,
        range: original,
        days: eventDays(view),
        ...base,
      });
    } else if (strip) {
      const day = dayAt(event.clientX);
      update({ kind: "create", region: "strip", anchorDay: day, currentDay: day, ...base });
    } else {
      const point = pointAt(event.clientX, event.clientY);
      update({ kind: "create", region: "grid", anchor: point, current: point, ...base });
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (longPress.current && (Math.abs(event.movementX) > 4 || Math.abs(event.movementY) > 4)) {
      window.clearTimeout(longPress.current);
      longPress.current = null;
    }
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const moved = current.moved || Math.hypot(event.clientX - current.x, event.clientY - current.y) > 4;
    if (!moved) return;
    // Capture only once it is a drag, so a plain click still reaches the event.
    if (!current.moved) root.current?.setPointerCapture?.(event.pointerId);
    if (current.kind === "create") {
      if (current.region === "grid") update({ ...current, moved, current: pointAt(event.clientX, event.clientY) });
      else update({ ...current, moved, currentDay: dayAt(event.clientX) });
      return;
    }
    const region = current.kind === "move" ? (inStrip(event.clientY) ? ("strip" as const) : ("grid" as const)) : current.region;
    if (region === "strip") {
      const day = dayAt(event.clientX);
      const length = current.from === "strip" ? current.originalDays[1] - current.originalDays[0] : 0;
      const [a, b] = current.from === "strip" ? moveDays(current.originalDays[0], current.originalDays[1], current.grabbedDay, day, days.length) : [day, day + length];
      update({ ...current, moved, region, days: [a, b] });
      return;
    }
    const point = pointAt(event.clientX, event.clientY);
    let range: GridRange;
    if (current.kind === "move") {
      const original = current.from === "strip" ? { start: toAbsolute(dayOf(point), 0) + Math.floor(minutesOf(point) / 15) * 15, end: 0 } : current.original;
      range = current.from === "strip" ? { start: original.start, end: original.start + 60 } : moveRange(original, current.grabbed, point, days.length);
    } else {
      range = resizeRange(current.original, current.kind, point);
    }
    update({ ...current, moved, region, range });
  };

  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (longPress.current) {
      window.clearTimeout(longPress.current);
      longPress.current = null;
    }
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    update(null);
    if (current.kind === "create") {
      suppressClick.current = true;
      if (current.region === "strip") {
        const [a, b] = [Math.min(current.anchorDay, current.currentDay), Math.max(current.anchorDay, current.currentDay)];
        handlers.onSelect({ allDay: true, firstDay: days[a]!, lastDay: days[b]! });
      } else {
        const range = selectRange(current.anchor, current.moved ? current.current : current.anchor);
        handlers.onSelect({ allDay: false, start: instantOf(range.start), end: instantOf(range.end) });
      }
      const slot = current.region === "grid" ? Math.floor(minutesOf(current.anchor) / 30) : 0;
      setFocus(current.region === "grid" ? { kind: "slot", day: dayOf(current.anchor), slot } : { kind: "allday", day: current.anchorDay });
      return;
    }
    if (!current.moved) return;
    suppressClick.current = true;
    if (current.region === "strip") {
      const [a, b] = current.days;
      handlers.onPlace(current.view, { allDay: true, firstDay: addDays(first, a), lastDay: addDays(first, b) });
    } else {
      const start = current.view.firstDay < first && current.kind === "end" ? current.view.start : instantOf(current.range.start);
      handlers.onPlace(current.view, { allDay: false, start, end: instantOf(current.range.end) });
    }
  };

  // Escape cancels a drag.
  useEffect(() => {
    if (!drag) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        update(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drag]);

  const onClickCapture = (event: MouseEvent) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      event.stopPropagation();
      event.preventDefault();
    }
  };

  // Keyboard -------------------------------------------------------------------

  const focusedRef = useRef<HTMLElement | null>(null);
  const wantFocus = useRef(false);
  useEffect(() => {
    if (wantFocus.current && focusedRef.current) {
      wantFocus.current = false;
      focusedRef.current.focus();
      focusedRef.current.scrollIntoView?.({ block: "nearest" });
    }
  });
  const move = (next: Focus) => {
    wantFocus.current = true;
    setFocus(next);
  };

  /** Events of a day in time order, strip first. */
  const dayEvents = (index: number) => {
    const day = days[index]!;
    const strip = lanes.filter((lane) => lane.lane < shownLanes && lane.from <= index && lane.to >= index).map((lane) => lane.item);
    const inGrid = perDay[index]!.placed.map((entry) => entry.item.event);
    return [...strip, ...inGrid.filter((event, position) => inGrid.indexOf(event) === position && (event.firstDay === day || index === 0))];
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (drag) return;
    const { forward, back } = inlineKeys(rtl);
    const focusedEvent = focus.kind === "event" ? events.find((candidate) => candidate.key === focus.key) : undefined;
    const position = (): { day: number; slot: number } => {
      if (focus.kind === "slot") return focus;
      if (focus.kind === "allday") return { day: focus.day, slot: -1 };
      if (focusedEvent) {
        const range = eventRange(focusedEvent);
        return focusedEvent.inStrip ? { day: Math.max(0, dayOf(range.start)), slot: -1 } : { day: dayOf(range.start), slot: Math.floor(minutesOf(range.start) / 30) };
      }
      return { day: 0, slot: 0 };
    };

    if (focusedEvent && event.altKey) {
      const change = keyMove(event.key, event.shiftKey, rtl);
      if (!change || !focusedEvent.editable) return;
      event.preventDefault();
      if (focusedEvent.inStrip) {
        if (change.kind !== "moveDays") return;
        const [a, b] = eventDays(focusedEvent);
        handlers.onPlace(focusedEvent, { allDay: true, firstDay: addDays(first, a + change.days), lastDay: addDays(first, b + change.days) });
        return;
      }
      const range = applyKeyMove(eventRange(focusedEvent), change);
      handlers.onPlace(focusedEvent, { allDay: false, start: instantOf(range.start), end: instantOf(range.end) });
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (focusedEvent && !event.shiftKey) {
      if (event.key === "e") {
        event.preventDefault();
        if (focusedEvent.editable) handlers.onEdit(focusedEvent);
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        if (focusedEvent.deletable) handlers.onDelete(focusedEvent, event.target as HTMLElement);
        return;
      }
    }
    if (event.key === "Tab") {
      const { day, slot } = position();
      const list = dayEvents(day);
      const index = focusedEvent ? list.indexOf(focusedEvent) : -1;
      const after = focusedEvent ? index + (event.shiftKey ? -1 : 1) : -1;
      let target: ViewEvent | undefined;
      if (focusedEvent) target = list[after];
      else if (event.shiftKey) target = [...list].reverse().find((candidate) => (candidate.inStrip ? -1 : Math.floor(eventRange(candidate).start % DAY_MINUTES / 30)) < slot);
      else target = list.find((candidate) => (candidate.inStrip ? -1 : Math.floor((eventRange(candidate).start % DAY_MINUTES) / 30)) >= slot);
      if (target) {
        event.preventDefault();
        move({ kind: "event", key: target.key });
      } else if (focusedEvent) {
        // Leaving the day's events returns to its slot; the next Tab leaves the grid.
        event.preventDefault();
        move(slot < 0 ? { kind: "allday", day } : { kind: "slot", day, slot });
      }
      return;
    }
    const { day, slot } = position();
    let next: Focus | null = null;
    if (event.key === forward) {
      if (day + 1 >= days.length) handlers.onNavigate(1);
      next = slot < 0 ? { kind: "allday", day: Math.min(days.length - 1, day + 1) } : { kind: "slot", day: Math.min(days.length - 1, day + 1), slot };
      if (day + 1 >= days.length) next = slot < 0 ? { kind: "allday", day: 0 } : { kind: "slot", day: 0, slot };
    } else if (event.key === back) {
      if (day === 0) handlers.onNavigate(-1);
      const target = day === 0 ? days.length - 1 : day - 1;
      next = slot < 0 ? { kind: "allday", day: target } : { kind: "slot", day: target, slot };
    } else if (event.key === "ArrowDown") {
      next = { kind: "slot", day, slot: Math.min(47, slot + 1) };
    } else if (event.key === "ArrowUp") {
      next = slot <= 0 ? { kind: "allday", day } : { kind: "slot", day, slot: slot - 1 };
    } else if (event.key === "Home") {
      next = slot < 0 ? { kind: "allday", day: 0 } : { kind: "slot", day: 0, slot };
    } else if (event.key === "End") {
      next = slot < 0 ? { kind: "allday", day: days.length - 1 } : { kind: "slot", day: days.length - 1, slot };
    } else if ((event.key === "Enter" || event.key === " ") && !focusedEvent) {
      event.preventDefault();
      if (slot < 0) {
        handlers.onSelect({ allDay: true, firstDay: days[day]!, lastDay: days[day]! });
      } else {
        const start = instantOf(toAbsolute(day, slot * 30));
        handlers.onSelect({ allDay: false, start, end: instantOf(toAbsolute(day, slot * 30 + 30)) });
      }
      return;
    }
    if (next) {
      event.preventDefault();
      move(next);
    }
  };

  // Rendering -------------------------------------------------------------------

  const isFocused = (candidate: Focus) => JSON.stringify(candidate) === JSON.stringify(focus);
  const focusProps = (candidate: Focus) => ({
    tabIndex: isFocused(candidate) ? 0 : -1,
    ref: isFocused(candidate) ? (element: HTMLElement | null) => void (focusedRef.current = element) : undefined,
    onFocus: (event: FocusEvent) => {
      // Focus inside the cell (an event button) bubbles here too.
      if (event.target === event.currentTarget && !isFocused(candidate)) setFocus(candidate);
    },
  });
  const nowMinutes = minutesOfDay(now, prefs.zone);
  const year = Number(today.slice(0, 4));
  const workStart = prefs.workStart;
  const workEnd = prefs.workEnd;
  const draggingKey = drag && drag.kind !== "create" && drag.moved ? drag.view.key : null;
  const selectionSlot =
    selection && !selection.allDay
      ? (() => {
          const startLocal = toLocal(selection.start, prefs.zone);
          const day = dayIndex(localDateOf(startLocal));
          return { day, start: minutesOfDay(selection.start, prefs.zone), end: Math.max(minutesOfDay(selection.start, prefs.zone) + 15, localDateOf(toLocal(selection.end, prefs.zone)) > localDateOf(startLocal) ? DAY_MINUTES : minutesOfDay(selection.end, prefs.zone)) };
        })()
      : null;
  const previewSelection = drag?.kind === "create" && drag.region === "grid" && drag.moved ? selectRange(drag.anchor, drag.current) : null;

  const block = (view: ViewEvent, start: number, end: number, slotStart: number, column: number, columns: number, span: number, extra: { ghost?: boolean; continuesBefore?: boolean; continuesAfter?: boolean; day?: LocalDate } = {}) => {
    const height = Math.max(18, (end - start) * minuteHeight - 2);
    const focusable = !extra.ghost && focus.kind === "event" && focus.key === view.key;
    return (
      <EventBlock
        key={`${view.key}${extra.ghost ? "-ghost" : ""}-${extra.day}`}
        view={view}
        variant="block"
        label={eventLabel(view, prefs, rules(view) ? { text: rules(view)! } : null)}
        time={timeText(view, prefs, extra.day)}
        height={height}
        ghost={extra.ghost}
        continuesBefore={extra.continuesBefore}
        continuesAfter={extra.continuesAfter}
        resizable={view.editable && !touch && !extra.ghost}
        tabIndex={focusable ? 0 : -1}
        ref={focusable ? (element: HTMLButtonElement | null) => void (focusedRef.current = element) : undefined}
        onFocus={() => !extra.ghost && setFocus({ kind: "event", key: view.key })}
        onClick={(event) => !extra.ghost && handlers.onOpen(view, event.currentTarget)}
        aria-hidden={extra.ghost || undefined}
        sx={{
          position: "absolute",
          top: (start - slotStart) * minuteHeight,
          insetInlineStart: `calc(${(column / columns) * 100}% + 1px)`,
          width: `calc(${(span / columns) * 100}% - ${columns > 1 ? 3 : 8}px)`,
          zIndex: extra.ghost ? 4 : 2,
          opacity: draggingKey === view.key && !extra.ghost ? 0.35 : undefined,
          boxShadow: extra.ghost ? theme.shadows[4] : undefined,
          pointerEvents: extra.ghost ? "none" : undefined,
        }}
      />
    );
  };

  const header = (
    <Box role="row" sx={{ display: "flex", alignItems: "stretch", borderBottom: `1px solid ${c.outlineVariant}`, overflowY: "hidden", scrollbarGutter: "stable" }}>
      <Box role="columnheader" aria-label={t`Time`} sx={{ width: gutter, flexShrink: 0 }} />
      {days.map((day) => {
        const isToday = day === today;
        return (
          <Box key={day} role="columnheader" aria-label={longDay(day, prefs, year)} aria-current={isToday ? "date" : undefined} sx={{ flex: 1, minWidth: 0, py: 0.75, textAlign: "center" }}>
            <ButtonBase
              onClick={() => handlers.onDayClick?.(day)}
              tabIndex={-1}
              aria-hidden
              sx={{ display: "inline-flex", flexDirection: days.length > 1 ? "column" : "row", alignItems: "center", gap: days.length > 1 ? 0 : 1, borderRadius: 2, px: 1, py: 0.25, color: isToday ? c.primary : c.onSurfaceVariant }}
            >
              <Box component="span" sx={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase" }}>
                {formatDate(day, prefs, days.length > 4 ? DATE.weekdayShort : DATE.weekdayLong)}
              </Box>
              <Box
                component="span"
                sx={{
                  fontSize: 20,
                  fontWeight: isToday ? 700 : 500,
                  width: 36,
                  height: 36,
                  display: "grid",
                  placeItems: "center",
                  borderRadius: 999,
                  backgroundColor: isToday ? c.primary : "transparent",
                  color: isToday ? c.onPrimary : c.onSurface,
                }}
              >
                {dayNumber(day, prefs)}
              </Box>
            </ButtonBase>
          </Box>
        );
      })}
    </Box>
  );

  const dayLabels = days.map((day) => longDay(day, prefs, year));
  const stripDragDays = drag && drag.kind !== "create" && drag.moved && drag.region === "strip" ? drag.days : null;
  const stripCreate = drag?.kind === "create" && drag.region === "strip" && drag.moved ? [Math.min(drag.anchorDay, drag.currentDay), Math.max(drag.anchorDay, drag.currentDay)] : null;
  const selectedDays = selection?.allDay ? [dayIndex(selection.firstDay), dayIndex(selection.lastDay)] : stripCreate;

  const strip = (
    <Box role="row" ref={stripRef} sx={{ display: "flex", borderBottom: `1px solid ${c.outlineVariant}`, overflowY: "hidden", scrollbarGutter: "stable" }}>
      <Box role="rowheader" sx={{ width: gutter, flexShrink: 0, fontSize: 11, color: c.onSurfaceVariant, display: "flex", alignItems: "center", justifyContent: "flex-end", paddingInlineEnd: 1 }}>
        {t`All day`}
      </Box>
      {days.map((day, index) => {
        const cell: Focus = { kind: "allday", day: index };
        const bars = lanes.filter((lane) => lane.lane < shownLanes && (lane.from === index || (index === 0 && lane.from < 0)));
        const hidden = hiddenPerDay[index] ?? 0;
        const selected = selectedDays && index >= selectedDays[0]! && index <= selectedDays[1]!;
        return (
          <Box
            key={day}
            role="gridcell"
            aria-label={t`${dayLabels[index]}, all day`}
            aria-selected={selected || undefined}
            data-allday={index}
            {...focusProps(cell)}
            sx={{
              flex: 1,
              minWidth: 0,
              position: "relative",
              height: stripRows * BAR + 6,
              borderInlineStart: `1px solid ${c.outlineVariant}`,
              backgroundColor: selected ? alpha(c.primary, 0.14) : undefined,
              "&:focus-visible": { outline: `2px solid ${c.primary}`, outlineOffset: -2 },
            }}
          >
            {bars.map((lane) => {
              const span = lane.to - lane.from + 1;
              const view = lane.item;
              const focusable = focus.kind === "event" && focus.key === view.key;
              return (
                <EventBlock
                  key={view.key}
                  view={view}
                  variant="bar"
                  label={eventLabel(view, prefs, rules(view) ? { text: rules(view)! } : null)}
                  continuesBefore={view.firstDay < first}
                  continuesAfter={view.lastDay > last}
                  tabIndex={focusable ? 0 : -1}
                  ref={focusable ? (element: HTMLButtonElement | null) => void (focusedRef.current = element) : undefined}
                  onFocus={() => setFocus({ kind: "event", key: view.key })}
                  onClick={(event) => handlers.onOpen(view, event.currentTarget)}
                  sx={{
                    position: "absolute",
                    top: 3 + lane.lane * BAR,
                    insetInlineStart: 2,
                    width: `calc(${span * 100}% + ${span - 1}px - 4px)`,
                    zIndex: 2,
                    opacity: draggingKey === view.key ? 0.35 : undefined,
                  }}
                />
              );
            })}
            {stripDragDays && drag && drag.kind !== "create" && stripDragDays[0] === index && (
              <EventBlock
                view={drag.view}
                variant="bar"
                label=""
                ghost
                aria-hidden
                tabIndex={-1}
                sx={{ position: "absolute", top: 3, insetInlineStart: 2, width: `calc(${(stripDragDays[1] - stripDragDays[0] + 1) * 100}% - 4px)`, zIndex: 4, pointerEvents: "none", boxShadow: theme.shadows[4] }}
              />
            )}
            {selection?.allDay && dayIndex(selection.firstDay) === index && <Box data-calendar-selection aria-hidden sx={{ position: "absolute", inset: 2, pointerEvents: "none" }} />}
            {hidden > 0 && (
              <ButtonBase
                data-more
                onClick={(event) => handlers.onMore(day, event.currentTarget)}
                tabIndex={-1}
                aria-label={plural(hidden, { one: "# more event", other: "# more events" })}
                sx={{ position: "absolute", insetInlineStart: 4, top: 3 + shownLanes * BAR, height: 18, px: 0.75, borderRadius: 1, fontSize: 12, fontWeight: 600, color: c.onSurfaceVariant, "&:hover": { backgroundColor: alpha(c.onSurface, 0.08) } }}
              >
                {t`+${hidden}`}
              </ButtonBase>
            )}
          </Box>
        );
      })}
    </Box>
  );

  const rows = Array.from({ length: 48 }, (_, slot) => {
    const minutes = slot * 30;
    const working = minutes >= workStart && minutes < workEnd;
    const hourLabel = slot % 2 === 0 && slot > 0 ? formatHour(slot / 2, prefs) : "";
    return (
      <Box key={slot} role="row" sx={{ display: "flex", height: slotHeight }}>
        <Box role="rowheader" aria-label={formatHour(Math.floor(slot / 2), prefs)} sx={{ width: gutter, flexShrink: 0, position: "relative", fontSize: 11, color: c.onSurfaceVariant }}>
          {hourLabel && (
            <Box component="span" aria-hidden sx={{ position: "absolute", top: -8, insetInlineEnd: 8, whiteSpace: "nowrap" }}>
              {hourLabel}
            </Box>
          )}
        </Box>
        {perDay.map(({ day, bySlot }, index) => {
          const cell: Focus = { kind: "slot", day: index, slot };
          const isToday = day === today;
          const inSelection = selectionSlot && selectionSlot.day === index && Math.floor(selectionSlot.start / 30) === slot;
          const preview = previewSelection && dayOf(previewSelection.start) === index && Math.floor(minutesOf(previewSelection.start) / 30) === slot;
          const ghost = drag && drag.kind !== "create" && drag.moved && drag.region === "grid" && dayOf(drag.range.start) === index && Math.floor(minutesOf(drag.range.start) / 30) === slot ? drag : null;
          return (
            <Box
              key={day}
              role="gridcell"
              data-slot={slot}
              data-day={index}
              aria-label={`${dayLabels[index]}, ${formatMinutes(minutes, prefs)}`}
              {...focusProps(cell)}
              sx={{
                flex: 1,
                minWidth: 0,
                position: "relative",
                borderInlineStart: `1px solid ${c.outlineVariant}`,
                borderTop: slot % 2 === 0 ? `1px solid ${c.outlineVariant}` : `1px dashed ${alpha(c.outlineVariant, 0.6)}`,
                backgroundColor: working ? c.surface : alpha(c.onSurface, theme.palette.mode === "dark" ? 0.06 : 0.035),
                "&:focus-visible": { outline: `2px solid ${c.primary}`, outlineOffset: -2, zIndex: 1 },
              }}
            >
              {(bySlot.get(slot) ?? []).map((entry) =>
                block(entry.item.event, entry.item.start, entry.item.end, minutes, entry.column, entry.columns, entry.span, {
                  continuesBefore: entry.item.continuesBefore,
                  continuesAfter: entry.item.continuesAfter,
                  day,
                }),
              )}
              {ghost && block(ghost.view, minutesOf(ghost.range.start), Math.min(DAY_MINUTES, minutesOf(ghost.range.start) + (ghost.range.end - ghost.range.start)), minutes, 0, 1, 1, { ghost: true, day })}
              {(inSelection || preview) && (
                <Box
                  data-calendar-selection={inSelection ? "" : undefined}
                  aria-hidden
                  sx={{
                    position: "absolute",
                    insetInline: 2,
                    top: ((inSelection ? selectionSlot!.start : minutesOf(previewSelection!.start)) - minutes) * minuteHeight,
                    height: Math.max(12, ((inSelection ? selectionSlot!.end - selectionSlot!.start : previewSelection!.end - previewSelection!.start)) * minuteHeight - 2),
                    borderRadius: 1,
                    backgroundColor: alpha(c.primary, 0.18),
                    border: `2px solid ${c.primary}`,
                    zIndex: 3,
                    pointerEvents: "none",
                  }}
                />
              )}
              {isToday && Math.floor(nowMinutes / 30) === slot && (
                <Box aria-hidden sx={{ position: "absolute", insetInline: 0, top: (nowMinutes - minutes) * minuteHeight, height: 2, backgroundColor: c.error, zIndex: 3, pointerEvents: "none", "&::before": { content: '""', position: "absolute", insetInlineStart: -5, top: -4, width: 10, height: 10, borderRadius: 999, backgroundColor: c.error } }} />
              )}
            </Box>
          );
        })}
      </Box>
    );
  });

  return (
    <Box
      ref={root}
      role="grid"
      aria-label={label}
      aria-colcount={days.length + 1}
      aria-rowcount={50}
      aria-description={t`Arrow keys move through days and half hours, Enter creates or opens, Tab goes through the day's events`}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={() => update(null)}
      onClickCapture={onClickCapture}
      sx={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", userSelect: drag ? "none" : undefined, touchAction: drag ? "none" : undefined }}
    >
      <Box role="rowgroup" sx={{ flexShrink: 0 }}>
        {header}
        {strip}
      </Box>
      <Box role="rowgroup" ref={scroller} sx={{ flex: 1, minHeight: 0, overflowY: "auto", scrollbarGutter: "stable", position: "relative", pb: 1 }}>
        {rows}
      </Box>
    </Box>
  );
}
