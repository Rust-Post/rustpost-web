import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import { alpha, useTheme } from "@mui/material/styles";
import { useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { inlineKeys, keyMove } from "./drag.ts";
import { EventBlock } from "./EventBlock.tsx";
import { eventTones } from "./colors.ts";
import { DATE, dayNumber, formatDate, formatTime, longDay, weekdayNames } from "./format.ts";
import { eventLabel } from "./labels.ts";
import { packLanes } from "./layout.ts";
import type { CalendarPrefs } from "./locale.ts";
import { eventsOnDay, sortEvents, spanIn, type ViewEvent } from "./model.ts";
import type { GridHandlers } from "./TimeGrid.tsx";
import { addDays, daysBetween, toInstant, toLocal, type LocalDate } from "./time.ts";

const LANE = 22;
const HEADER = 28;

type Focus = { kind: "day"; index: number } | { kind: "event"; key: string };

/** Six weeks at most, rows of equal height; chips, bars and "+N more" (section 8.2). */
export function MonthView({
  weeks,
  month,
  events,
  prefs,
  today,
  label,
  rules,
  selection,
  compact,
  handlers,
}: {
  weeks: LocalDate[][];
  /** `YYYY-MM` of the month shown; other days are dimmed. */
  month: string;
  events: ViewEvent[];
  prefs: CalendarPrefs;
  today: LocalDate;
  label: string;
  rules: (view: ViewEvent) => string | null;
  selection: { firstDay: LocalDate; lastDay: LocalDate } | null;
  /** Phone: dots only; a tap opens the day. */
  compact: boolean;
  handlers: GridHandlers;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const rtl = theme.direction === "rtl";
  const dark = theme.palette.mode === "dark";
  const grid = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const days = useMemo(() => weeks.flat(), [weeks]);
  const first = days[0]!;
  const initial: Focus = { kind: "day", index: Math.max(0, days.indexOf(today) >= 0 ? days.indexOf(today) : days.findIndex((day) => day.startsWith(month))) };
  const [focus, setFocus] = useState<Focus>(initial);
  const [focusKey, setFocusKey] = useState(first);
  if (focusKey !== first) {
    setFocusKey(first);
    setFocus(initial);
  }
  const focusedRef = useRef<HTMLElement | null>(null);
  const wantFocus = useRef(false);
  const [drag, setDrag] = useState<{ view: ViewEvent; pointerId: number; x: number; y: number; moved: boolean; fromDay: number; toDay: number } | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => {
    const element = grid.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (wantFocus.current && focusedRef.current) {
      wantFocus.current = false;
      focusedRef.current.focus();
    }
  });

  const rowHeight = height > 0 ? (height - HEADER) / weeks.length : 120;
  const fit = Math.max(1, Math.floor((rowHeight - 26) / LANE));
  const year = Number(today.slice(0, 4));

  const layout = useMemo(
    () =>
      weeks.map((week) => {
        const start = week[0]!;
        const end = week[6]!;
        const bars = packLanes(
          events.filter((event) => event.inStrip || event.firstDay !== event.lastDay).flatMap((event) => {
            const span = spanIn(event, start, end);
            return span ? [{ item: event, from: span[0], to: span[1] }] : [];
          }),
        );
        const cells = week.map((day, index) => {
          const barsHere = bars.filter((bar) => bar.from <= index && bar.to >= index);
          const timed = sortEvents(eventsOnDay(events, day).filter((event) => !event.inStrip && event.firstDay === event.lastDay));
          return { day, index, barsHere, timed };
        });
        return { week, bars, cells };
      }),
    [weeks, events],
  );

  const move = (next: Focus) => {
    wantFocus.current = true;
    setFocus(next);
  };

  const dayEvents = (index: number) => sortEvents(eventsOnDay(events, days[index]!));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focused = focus.kind === "event" ? events.find((candidate) => candidate.key === focus.key) : undefined;
    const index = focus.kind === "day" ? focus.index : focused ? Math.max(0, daysBetween(first, focused.firstDay)) : 0;
    if (focused && event.altKey) {
      const change = keyMove(event.key, false, rtl);
      if (!change || !focused.editable || event.shiftKey) return;
      event.preventDefault();
      const delta = change.kind === "moveDays" ? change.days : change.minutes > 0 ? 7 : -7;
      shift(focused, delta);
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (focused && event.key === "e") {
      event.preventDefault();
      if (focused.editable) handlers.onEdit(focused);
      return;
    }
    if (focused && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      if (focused.deletable) handlers.onDelete(focused, event.target as HTMLElement);
      return;
    }
    if (event.key === "Tab") {
      const list = dayEvents(index);
      const position = focused ? list.indexOf(focused) : -1;
      const target = focused ? list[position + (event.shiftKey ? -1 : 1)] : event.shiftKey ? undefined : list[0];
      if (target) {
        event.preventDefault();
        move({ kind: "event", key: target.key });
      } else if (focused) {
        event.preventDefault();
        move({ kind: "day", index });
      }
      return;
    }
    const { forward, back } = inlineKeys(rtl);
    let next = index;
    if (event.key === forward) next = index + 1;
    else if (event.key === back) next = index - 1;
    else if (event.key === "ArrowDown") next = index + 7;
    else if (event.key === "ArrowUp") next = index - 7;
    else if (event.key === "Home") next = index - (index % 7);
    else if (event.key === "End") next = index - (index % 7) + 6;
    else if ((event.key === "Enter" || event.key === " ") && !focused) {
      event.preventDefault();
      if (compact) handlers.onDayClick?.(days[index]!);
      else handlers.onSelect({ allDay: true, firstDay: days[index]!, lastDay: days[index]! });
      return;
    } else return;
    event.preventDefault();
    if (next < 0) {
      handlers.onNavigate(-1);
      return;
    }
    if (next >= days.length) {
      handlers.onNavigate(1);
      return;
    }
    move({ kind: "day", index: next });
  };

  /** Moves an event by whole days, keeping its time of day in the display zone. */
  const shift = (view: ViewEvent, delta: number) => {
    if (delta === 0) return;
    if (view.allDay) {
      handlers.onPlace(view, { allDay: true, firstDay: addDays(view.firstDay, delta), lastDay: addDays(view.lastDay, delta) });
      return;
    }
    const start = toInstant(addDays(toLocal(view.start, prefs.zone).slice(0, 10), delta) + toLocal(view.start, prefs.zone).slice(10), prefs.zone);
    handlers.onPlace(view, { allDay: false, start, end: start + (view.end - view.start) });
  };

  const cellAt = (x: number, y: number) => {
    const rect = grid.current?.getBoundingClientRect();
    if (!rect) return 0;
    const top = rect.top + HEADER;
    const row = Math.max(0, Math.min(weeks.length - 1, Math.floor((y - top) / Math.max(1, (rect.height - HEADER) / weeks.length))));
    const inline = rtl ? rect.right - x : x - rect.left;
    const col = Math.max(0, Math.min(6, Math.floor((inline / Math.max(1, rect.width)) * 7)));
    return row * 7 + col;
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (compact || event.button !== 0 || event.pointerType === "touch") return;
    const element = (event.target as HTMLElement).closest<HTMLElement>("[data-event-key]");
    const view = element ? events.find((candidate) => candidate.key === element.dataset.eventKey) : undefined;
    if (!view?.editable) return;
    const day = cellAt(event.clientX, event.clientY);
    setDrag({ view, pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false, fromDay: day, toDay: day });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const moved = drag.moved || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 4;
    if (moved && !drag.moved) grid.current?.setPointerCapture?.(event.pointerId);
    if (moved) setDrag({ ...drag, moved, toDay: cellAt(event.clientX, event.clientY) });
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDrag(null);
    if (!drag.moved) return;
    suppressClick.current = true;
    shift(drag.view, drag.toDay - drag.fromDay);
  };
  useEffect(() => {
    if (!drag) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setDrag(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drag]);

  const names = weekdayNames(prefs, compact ? "narrow" : "short");
  const focusProps = (candidate: Focus) => {
    const active = JSON.stringify(candidate) === JSON.stringify(focus);
    return {
      tabIndex: active ? 0 : -1,
      ref: active ? (element: HTMLElement | null) => void (focusedRef.current = element) : undefined,
      onFocus: (event: FocusEvent) => {
        // Focus inside the cell (an event button) bubbles here too.
        if (event.target === event.currentTarget && !active) setFocus(candidate);
      },
    };
  };

  return (
    <Box
      ref={grid}
      role="grid"
      aria-label={label}
      aria-description={t`Arrow keys move through days, Enter creates an event, Tab goes through the day's events`}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDrag(null)}
      onClickCapture={(event: MouseEvent) => {
        if (suppressClick.current) {
          suppressClick.current = false;
          event.stopPropagation();
          event.preventDefault();
        }
      }}
      sx={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", userSelect: drag ? "none" : undefined }}
    >
      <Box role="row" sx={{ display: "flex", height: HEADER, flexShrink: 0, borderBottom: `1px solid ${c.outlineVariant}` }}>
        {names.map((name, index) => (
          <Box key={index} role="columnheader" aria-label={weekdayNames(prefs, "long")[index]} sx={{ flex: 1, minWidth: 0, display: "grid", placeItems: "center", fontSize: 12, fontWeight: 600, color: c.onSurfaceVariant, textTransform: "uppercase" }}>
            {name}
          </Box>
        ))}
      </Box>
      {layout.map(({ week, bars, cells }, weekIndex) => (
        <Box key={week[0]} role="row" sx={{ display: "flex", flex: 1, minHeight: compact ? 52 : 72, borderBottom: weekIndex < weeks.length - 1 ? `1px solid ${c.outlineVariant}` : undefined }}>
          {cells.map(({ day, index, barsHere, timed }) => {
            const dayIndex = weekIndex * 7 + index;
            const other = !day.startsWith(month);
            const isToday = day === today;
            const all = sortEvents(eventsOnDay(events, day));
            const dragHere = drag?.moved && drag.toDay === dayIndex;
            const selected = selection && day >= selection.firstDay && day <= selection.lastDay;
            if (compact) {
              const dots = all.slice(0, 3);
              return (
                <Box
                  key={day}
                  role="gridcell"
                  aria-label={`${longDay(day, prefs, year)}, ${plural(all.length, { one: "# event", other: "# events" })}`}
                  aria-current={isToday ? "date" : undefined}
                  {...focusProps({ kind: "day", index: dayIndex })}
                  onClick={() => handlers.onDayClick?.(day)}
                  sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: 0.5, pt: 0.5, cursor: "pointer", opacity: other ? 0.55 : 1, "&:focus-visible": { outline: `2px solid ${c.primary}`, outlineOffset: -2 } }}
                >
                  <Box component="span" sx={{ width: 28, height: 28, display: "grid", placeItems: "center", borderRadius: 999, fontSize: 13, fontWeight: isToday ? 700 : 500, backgroundColor: isToday ? c.primary : "transparent", color: isToday ? c.onPrimary : c.onSurface }}>
                    {dayNumber(day, prefs)}
                  </Box>
                  <Box aria-hidden sx={{ display: "flex", gap: 0.375 }}>
                    {dots.map((view) => (
                      <Box key={view.key} sx={{ width: 6, height: 6, borderRadius: 999, backgroundColor: eventTones(view.calendar.color, dark).accent }} />
                    ))}
                  </Box>
                </Box>
              );
            }
            const shownBars = bars.filter((bar) => bar.lane < fit - 1 || (bar.lane < fit && all.length <= fit));
            const barLanes = barsHere.filter((bar) => shownBars.includes(bar));
            const used = barLanes.reduce((max, bar) => Math.max(max, bar.lane + 1), 0);
            const hiddenBars = barsHere.length - barLanes.length;
            let room = fit - used;
            let chips = timed.slice(0, Math.max(0, room));
            let hidden = hiddenBars + timed.length - chips.length;
            if (hidden > 0 && chips.length > 0 && chips.length >= room) {
              room -= 1;
              chips = timed.slice(0, Math.max(0, room));
              hidden = hiddenBars + timed.length - chips.length;
            }
            return (
              <Box
                key={day}
                role="gridcell"
                aria-label={longDay(day, prefs, year)}
                aria-current={isToday ? "date" : undefined}
                aria-selected={selected || undefined}
                {...focusProps({ kind: "day", index: dayIndex })}
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest("[data-event-key], [data-more], [data-day-number]")) return;
                  handlers.onSelect({ allDay: true, firstDay: day, lastDay: day });
                }}
                sx={{
                  flex: 1,
                  minWidth: 0,
                  position: "relative",
                  borderInlineStart: index > 0 ? `1px solid ${c.outlineVariant}` : undefined,
                  backgroundColor: dragHere || selected ? alpha(c.primary, 0.12) : other ? alpha(c.onSurface, 0.035) : c.surface,
                  "&:focus-visible": { outline: `2px solid ${c.primary}`, outlineOffset: -2, zIndex: 1 },
                  overflow: "visible",
                }}
              >
                {selected && selection!.firstDay === day && <Box data-calendar-selection aria-hidden sx={{ position: "absolute", inset: 2, pointerEvents: "none" }} />}
                <Box sx={{ height: 24, display: "flex", alignItems: "center", px: 0.75 }}>
                  <ButtonBase
                    data-day-number
                    tabIndex={-1}
                    aria-hidden
                    onClick={() => handlers.onDayClick?.(day)}
                    sx={{
                      minWidth: 24,
                      height: 22,
                      px: 0.5,
                      borderRadius: 999,
                      fontSize: 12,
                      fontWeight: isToday ? 700 : 500,
                      backgroundColor: isToday ? c.primary : "transparent",
                      color: isToday ? c.onPrimary : other ? c.onSurfaceVariant : c.onSurface,
                    }}
                  >
                    {day.endsWith("-01") ? formatDate(day, prefs, DATE.dayMonth) : dayNumber(day, prefs)}
                  </ButtonBase>
                </Box>
                {barLanes
                  .filter((bar) => bar.from === index || (index === 0 && bar.from < 0))
                  .map((bar) => {
                    const span = bar.to - Math.max(0, bar.from) + 1;
                    const view = bar.item;
                    const focusable = focus.kind === "event" && focus.key === view.key;
                    return (
                      <EventBlock
                        key={view.key}
                        view={view}
                        variant="bar"
                        label={eventLabel(view, prefs, rules(view) ? { text: rules(view)! } : null)}
                        continuesBefore={view.firstDay < week[0]!}
                        continuesAfter={view.lastDay > week[6]!}
                        tabIndex={focusable ? 0 : -1}
                        ref={focusable ? (element: HTMLButtonElement | null) => void (focusedRef.current = element) : undefined}
                        onFocus={() => setFocus({ kind: "event", key: view.key })}
                        onClick={(event) => handlers.onOpen(view, event.currentTarget)}
                        sx={{ position: "absolute", top: 24 + bar.lane * LANE, insetInlineStart: 2, width: `calc(${span * 100}% + ${span - 1}px - 4px)`, zIndex: 2, opacity: drag?.moved && drag.view.key === view.key ? 0.4 : undefined }}
                      />
                    );
                  })}
                <Box sx={{ position: "absolute", top: 24 + used * LANE, insetInline: 2, display: "flex", flexDirection: "column", gap: "2px" }}>
                  {chips.map((view) => {
                    const focusable = focus.kind === "event" && focus.key === view.key;
                    return (
                      <EventBlock
                        key={view.key}
                        view={view}
                        variant="chip"
                        label={eventLabel(view, prefs, rules(view) ? { text: rules(view)! } : null)}
                        time={formatTime(view.start, prefs)}
                        tabIndex={focusable ? 0 : -1}
                        ref={focusable ? (element: HTMLButtonElement | null) => void (focusedRef.current = element) : undefined}
                        onFocus={() => setFocus({ kind: "event", key: view.key })}
                        onClick={(event) => handlers.onOpen(view, event.currentTarget)}
                        sx={{ opacity: drag?.moved && drag.view.key === view.key ? 0.4 : undefined }}
                      />
                    );
                  })}
                  {hidden > 0 && (
                    <ButtonBase
                      data-more
                      tabIndex={-1}
                      onClick={(event) => handlers.onMore(day, event.currentTarget)}
                      sx={{ justifyContent: "flex-start", height: 20, px: 0.5, borderRadius: 1, fontSize: 12, fontWeight: 600, color: c.onSurfaceVariant, "&:hover": { backgroundColor: alpha(c.onSurface, 0.08) } }}
                    >
                      {plural(hidden, { one: "+# more", other: "+# more" })}
                    </ButtonBase>
                  )}
                </Box>
              </Box>
            );
          })}
        </Box>
      ))}
    </Box>
  );
}
