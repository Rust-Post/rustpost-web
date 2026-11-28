import { useLingui } from "@lingui/react/macro";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { DATE, dayNumber, formatDate, longDay, weekdayNames } from "./format.ts";
import { inlineKeys } from "./drag.ts";
import type { CalendarPrefs } from "./locale.ts";
import { addDays, addMonths, startOfMonth, startOfWeek, type LocalDate } from "./time.ts";

/** A small month for navigation: days with events have a dot; arrows change the month. */
export function MiniMonth({
  anchor,
  prefs,
  today,
  selected,
  eventDays,
  onPick,
}: {
  /** A day in the month to show first. */
  anchor: LocalDate;
  prefs: CalendarPrefs;
  today: LocalDate;
  /** The visible range, highlighted. */
  selected: [LocalDate, LocalDate];
  eventDays: Set<LocalDate>;
  onPick: (day: LocalDate) => void;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const rtl = theme.direction === "rtl";
  const [month, setMonth] = useState(startOfMonth(anchor));
  const [anchorSeen, setAnchorSeen] = useState(anchor);
  if (anchorSeen !== anchor) {
    setAnchorSeen(anchor);
    setMonth(startOfMonth(anchor));
  }
  const [focused, setFocused] = useState<LocalDate>(anchor);
  const grid = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const wantFocus = useRef(false);
  const swipe = useRef<{ x: number; id: number } | null>(null);
  const first = startOfWeek(month, prefs.firstDay);
  const days = Array.from({ length: 42 }, (_, index) => addDays(first, index));
  const weeks = Array.from({ length: 6 }, (_, week) => days.slice(week * 7, week * 7 + 7)).filter((week) => week.some((day) => day.slice(0, 7) === month.slice(0, 7)));
  const focusDay = days.includes(focused) && focused.slice(0, 7) === month.slice(0, 7) ? focused : month;
  const Prev = rtl ? ChevronRightIcon : ChevronLeftIcon;
  const Next = rtl ? ChevronLeftIcon : ChevronRightIcon;
  const year = Number(today.slice(0, 4));

  useEffect(() => {
    if (!wantFocus.current) return;
    wantFocus.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${focusDay}"]`)?.focus();
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { forward, back } = inlineKeys(rtl);
    const delta = event.key === forward ? 1 : event.key === back ? -1 : event.key === "ArrowDown" ? 7 : event.key === "ArrowUp" ? -7 : event.key === "PageDown" ? 0 : event.key === "PageUp" ? 0 : null;
    if (delta === null) return;
    event.preventDefault();
    const next = event.key === "PageDown" ? addMonths(focusDay, 1) : event.key === "PageUp" ? addMonths(focusDay, -1) : addDays(focusDay, delta);
    setFocused(next);
    if (next.slice(0, 7) !== month.slice(0, 7)) setMonth(startOfMonth(next));
    wantFocus.current = true;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "touch") swipe.current = { x: event.clientX, id: event.pointerId };
  };
  const onPointerUp = (event: PointerEvent) => {
    const start = swipe.current;
    swipe.current = null;
    if (!start || start.id !== event.pointerId) return;
    const dx = (event.clientX - start.x) * (rtl ? -1 : 1);
    if (Math.abs(dx) > 48) setMonth(addMonths(month, dx < 0 ? 1 : -1));
  };

  const names = weekdayNames(prefs, "narrow");
  const longNames = weekdayNames(prefs, "long");
  const title = formatDate(month, prefs, DATE.monthYearLong);

  return (
    <Box sx={{ px: 1.5, pb: 1 }} onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
      <Box sx={{ display: "flex", alignItems: "center", pl: 1 }}>
        <Typography component="h2" id={titleId} sx={{ flex: 1, fontSize: 14, fontWeight: 600 }}>
          {title}
        </Typography>
        <IconButton size="small" aria-label={t`Previous month`} onClick={() => setMonth(addMonths(month, -1))}>
          <Prev fontSize="small" />
        </IconButton>
        <IconButton size="small" aria-label={t`Next month`} onClick={() => setMonth(addMonths(month, 1))}>
          <Next fontSize="small" />
        </IconButton>
      </Box>
      <Box ref={grid} role="grid" aria-labelledby={titleId} onKeyDown={onKeyDown}>
        <Box role="row" sx={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)" }}>
          {names.map((name, index) => (
            <Box key={index} role="columnheader" aria-label={longNames[index]} sx={{ textAlign: "center", fontSize: 11, fontWeight: 600, color: c.onSurfaceVariant, py: 0.5 }}>
              {name}
            </Box>
          ))}
        </Box>
        {weeks.map((week) => (
          <Box key={week[0]} role="row" sx={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)" }}>
            {week.map((day) => {
              const other = day.slice(0, 7) !== month.slice(0, 7);
              const inRange = day >= selected[0] && day <= selected[1];
              const isToday = day === today;
              const dot = eventDays.has(day);
              const dayName = longDay(day, prefs, year);
              return (
                <Box key={day} role="gridcell" aria-selected={inRange} sx={{ display: "grid", placeItems: "center", py: "1px" }}>
                  <ButtonBase
                    data-day={day}
                    tabIndex={day === focusDay ? 0 : -1}
                    aria-label={dot ? t`${dayName}, has events` : dayName}
                    aria-current={isToday ? "date" : undefined}
                    onFocus={() => setFocused(day)}
                    onClick={() => onPick(day)}
                    sx={{
                      width: 30,
                      height: 30,
                      borderRadius: 999,
                      flexDirection: "column",
                      fontSize: 12,
                      fontWeight: isToday ? 700 : 500,
                      color: isToday ? c.onPrimary : other ? c.onSurfaceVariant : c.onSurface,
                      opacity: other ? 0.6 : 1,
                      backgroundColor: isToday ? c.primary : inRange ? c.secondaryContainer : "transparent",
                      "&:hover": { backgroundColor: isToday ? c.primary : alpha(c.onSurface, 0.08) },
                      "&.Mui-focusVisible": { outline: `2px solid ${c.primary}`, outlineOffset: 1 },
                    }}
                  >
                    {dayNumber(day, prefs)}
                    <Box component="span" aria-hidden sx={{ width: 4, height: 4, borderRadius: 999, mt: "1px", backgroundColor: dot ? (isToday ? c.onPrimary : c.primary) : "transparent" }} />
                  </ButtonBase>
                </Box>
              );
            })}
          </Box>
        ))}
      </Box>
    </Box>
  );
}
