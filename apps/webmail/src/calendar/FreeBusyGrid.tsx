import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import type { BusyPeriod } from "@rustpost/jmap-client";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { hatchPattern } from "./colors.ts";
import { inlineKeys } from "./drag.ts";
import { formatHour, formatTime, longDay } from "./format.ts";
import type { CalendarPrefs } from "./locale.ts";
import { addDays, parseUtc, startOfDayInstant, today, type LocalDate } from "./time.ts";

export interface FreeBusyPerson {
  address: string;
  name: string;
  isOrganizer?: boolean;
}

type Busy = Record<string, BusyPeriod[] | null>;

const SLOT = 30 * 60_000;
const COL = "col" as const;
const ROW = "row" as const;
const SLOT_WIDTH = 24;
const NAME_WIDTH = 168;
const LOOKAHEAD_DAYS = 14;

export function busyAt(periods: BusyPeriod[] | null | undefined, start: number, end: number): BusyPeriod["busyStatus"] | null {
  if (!periods) return null;
  let found: BusyPeriod["busyStatus"] | null = null;
  for (const period of periods) {
    if (parseUtc(period.utcStart) < end && parseUtc(period.utcEnd) > start) {
      if (period.busyStatus === "confirmed") return period.busyStatus;
      found = found === "unavailable" ? found : period.busyStatus;
    }
  }
  return found;
}

/** The first start at or after `from` where every person with information is free, within working hours. */
export function nextFreeSlot(busy: Busy, people: string[], from: number, length: number, prefs: Pick<CalendarPrefs, "zone" | "workStart" | "workEnd">, until: number): number | null {
  for (let start = Math.ceil(from / SLOT) * SLOT; start + length <= until; start += SLOT) {
    const dayStart = startOfDayInstant(today(prefs.zone, start), prefs.zone);
    const minutes = (start - dayStart) / 60_000;
    if (minutes < prefs.workStart || minutes + length / 60_000 > prefs.workEnd) continue;
    if (people.every((address) => busyAt(busy[address], start, start + length) === null)) return start;
  }
  return null;
}

/**
 * Attendees' availability across the event's day (section 8.3): one row per
 * person, the organizer first, half-hour columns, and the proposed time as a
 * band that can be dragged or moved with the arrow keys.
 */
export function FreeBusyGrid({
  people,
  day,
  start,
  end,
  excludeUid,
  prefs,
  load,
  onChange,
}: {
  people: FreeBusyPerson[];
  day: LocalDate;
  start: number;
  end: number;
  excludeUid?: string;
  prefs: CalendarPrefs;
  load: (addresses: string[], from: number, to: number, excludeUid?: string) => Promise<Busy>;
  onChange: (start: number, end: number) => void;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const rtl = theme.direction === "rtl";
  const [busy, setBusy] = useState<{ key: string; data: Busy } | null>(null);
  const [failed, setFailed] = useState(false);
  const [searching, setSearching] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; start: number; id: number } | null>(null);
  const dayStart = startOfDayInstant(day, prefs.zone);
  const dayEnd = startOfDayInstant(addDays(day, 1), prefs.zone);
  const slots = Math.round((dayEnd - dayStart) / SLOT);
  const addresses = people.map((person) => person.address);
  const key = `${addresses.join(",")}|${day}|${excludeUid ?? ""}`;
  const length = Math.max(SLOT / 2, end - start);
  const dayName = longDay(day, prefs);

  // Debounced (300 ms), as section 8.3 asks.
  useEffect(() => {
    if (addresses.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      load(addresses, dayStart, dayEnd, excludeUid)
        .then((data) => {
          if (!cancelled) {
            setBusy({ key, data });
            setFailed(false);
          }
        })
        .catch(() => !cancelled && setFailed(true));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, dayStart, dayEnd, load]);

  // Keep the band in view.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const offset = ((start - dayStart) / SLOT) * SLOT_WIDTH;
    element.scrollLeft = (rtl ? -1 : 1) * Math.max(0, offset - 120);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);

  const data = busy?.key === key ? busy.data : null;
  const known = addresses.filter((address) => data && data[address] !== null && data[address] !== undefined);
  const busyNow = known.filter((address) => busyAt(data?.[address], start, end) !== null);
  const unknown = data ? addresses.length - known.length : 0;

  const setStart = (next: number) => {
    const clamped = Math.max(dayStart, Math.min(dayEnd - length, next));
    onChange(clamped, clamped + length);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { forward, back } = inlineKeys(rtl);
    if (event.key === forward || event.key === "ArrowUp") setStart(start + SLOT);
    else if (event.key === back || event.key === "ArrowDown") setStart(start - SLOT);
    else if (event.key === "Home") setStart(dayStart);
    else if (event.key === "End") setStart(dayEnd - length);
    else return;
    event.preventDefault();
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, start, id: event.pointerId };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.id !== event.pointerId) return;
    const dx = (event.clientX - drag.current.x) * (rtl ? -1 : 1);
    const slotsMoved = Math.round(dx / SLOT_WIDTH);
    setStart(drag.current.start + slotsMoved * SLOT);
  };

  const findNext = async () => {
    setSearching(true);
    try {
      let from = end;
      for (let offset = 0; offset < LOOKAHEAD_DAYS; offset++) {
        const windowStart = startOfDayInstant(addDays(day, offset), prefs.zone);
        const windowEnd = startOfDayInstant(addDays(day, offset + 1), prefs.zone);
        const window = offset === 0 && data ? data : await load(addresses, windowStart, windowEnd, excludeUid);
        const found = nextFreeSlot(window, addresses, Math.max(from, windowStart), length, prefs, windowEnd);
        if (found !== null) {
          onChange(found, found + length);
          return;
        }
        from = windowEnd;
      }
    } catch {
      setFailed(true);
    } finally {
      setSearching(false);
    }
  };

  const hatch = (color: string) => hatchPattern(color, 4);
  const bandLeft = ((start - dayStart) / SLOT) * SLOT_WIDTH;
  const bandWidth = (length / SLOT) * SLOT_WIDTH;
  const timeText = `${formatTime(start, prefs)} – ${formatTime(end, prefs)}`;
  const total = known.length;
  const summary = !data
    ? failed
      ? t`Availability could not be loaded.`
      : t`Loading availability…`
    : [
        plural(busyNow.length, { one: `# of ${total} attendees is busy at this time`, other: `# of ${total} attendees are busy at this time` }),
        unknown > 0 ? plural(unknown, { one: "# has no information", other: "# have no information" }) : "",
      ]
        .filter(Boolean)
        .join("; ");

  const rowLabel = (address: string, name: string) => {
    const periods = data?.[address];
    if (!data) return name;
    if (periods === null || periods === undefined) return t`${name}: no information`;
    if (periods.length === 0) return t`${name}: free all day`;
    const list = periods.map((period) => {
      const from = formatTime(parseUtc(period.utcStart), prefs);
      const to = formatTime(parseUtc(period.utcEnd), prefs);
      return period.busyStatus === "tentative" ? t`tentative ${from} to ${to}` : t`busy ${from} to ${to}`;
    });
    return `${name}: ${list.join(", ")}`;
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <Box ref={scroller} sx={{ overflowX: "auto", border: 1, borderColor: "divider", borderRadius: 2, position: "relative" }}>
        <Box component="table" aria-label={t`Availability on ${dayName}`} sx={{ borderCollapse: "collapse", minWidth: NAME_WIDTH + slots * SLOT_WIDTH, tableLayout: "fixed" }}>
          <thead>
            <tr>
              <Box component="th" scope={COL} sx={{ position: "sticky", insetInlineStart: 0, zIndex: 2, width: NAME_WIDTH, backgroundColor: c.surfaceContainerHigh, textAlign: "start", fontSize: 12, fontWeight: 600, px: 1, py: 0.5 }}>
                {t`Person`}
              </Box>
              <Box component="th" scope={COL} sx={{ width: slots * SLOT_WIDTH, p: 0, position: "relative", height: 24 }}>
                <Box component="span" sx={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
                  {t`Availability`}
                </Box>
                <Box aria-hidden sx={{ display: "flex" }}>
                  {Array.from({ length: slots / 2 }, (_, hour) => (
                    <Box key={hour} sx={{ width: SLOT_WIDTH * 2, flexShrink: 0, fontSize: 10, color: c.onSurfaceVariant, textAlign: "start", paddingInlineStart: "2px" }}>
                      {hour % 2 === 0 ? formatHour(hour, prefs) : ""}
                    </Box>
                  ))}
                </Box>
              </Box>
            </tr>
          </thead>
          <tbody>
            {people.map((person) => {
              const periods = data?.[person.address];
              const noInfo = data !== null && (periods === null || periods === undefined);
              return (
                <tr key={person.address}>
                  <Box component="th" scope={ROW} sx={{ position: "sticky", insetInlineStart: 0, zIndex: 2, backgroundColor: c.surfaceContainerHigh, textAlign: "start", fontSize: 13, fontWeight: 500, px: 1, height: 32, maxWidth: NAME_WIDTH, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", borderTop: 1, borderColor: "divider" }}>
                    <Box component="span" dir="auto">
                      {person.name}
                    </Box>
                    {person.isOrganizer && (
                      <Box component="span" sx={{ color: c.onSurfaceVariant, fontWeight: 400 }}>
                        {` · ${t`organizer`}`}
                      </Box>
                    )}
                  </Box>
                  <Box component="td" aria-label={rowLabel(person.address, person.name)} sx={{ p: 0, position: "relative", height: 32, borderTop: 1, borderColor: "divider" }}>
                    <Box aria-hidden sx={{ position: "absolute", inset: 0, display: "flex" }}>
                      {Array.from({ length: slots }, (_, slot) => {
                        const minutes = slot * 30;
                        const working = minutes >= prefs.workStart && minutes < prefs.workEnd;
                        return <Box key={slot} sx={{ width: SLOT_WIDTH, flexShrink: 0, borderInlineStart: slot % 2 === 0 ? `1px solid ${alpha(c.outlineVariant, 0.8)}` : `1px dashed ${alpha(c.outlineVariant, 0.4)}`, backgroundColor: working ? c.surface : alpha(c.onSurface, 0.05) }} />;
                      })}
                    </Box>
                    {noInfo && (
                      <Box aria-hidden sx={{ position: "absolute", inset: 4, borderRadius: 1, background: hatch(alpha(c.onSurfaceVariant, 0.25)), display: "flex", alignItems: "center", paddingInlineStart: 1, fontSize: 11, color: c.onSurfaceVariant, fontWeight: 600 }}>
                        <Box component="span" sx={{ position: "sticky", insetInlineStart: NAME_WIDTH + 8, backgroundColor: c.surfaceContainerHigh, px: 0.5, borderRadius: 0.5 }}>
                          {t`No information`}
                        </Box>
                      </Box>
                    )}
                    {(periods ?? []).map((period) => {
                      const from = Math.max(dayStart, parseUtc(period.utcStart));
                      const to = Math.min(dayEnd, parseUtc(period.utcEnd));
                      const tentative = period.busyStatus === "tentative";
                      return (
                        <Box
                          key={`${period.utcStart}-${period.busyStatus}`}
                          aria-hidden
                          sx={{
                            position: "absolute",
                            top: 6,
                            bottom: 6,
                            insetInlineStart: ((from - dayStart) / SLOT) * SLOT_WIDTH,
                            width: Math.max(4, ((to - from) / SLOT) * SLOT_WIDTH),
                            borderRadius: 0.75,
                            background: tentative ? hatch(c.primary) : c.primary,
                            border: tentative ? `1px solid ${c.primary}` : undefined,
                            opacity: tentative ? 0.8 : 0.85,
                          }}
                        />
                      );
                    })}
                  </Box>
                </tr>
              );
            })}
          </tbody>
        </Box>
        <Box
          role="slider"
          tabIndex={0}
          aria-label={t`Proposed time`}
          aria-valuemin={0}
          aria-valuemax={slots * 30}
          aria-valuenow={Math.round((start - dayStart) / 60_000)}
          aria-valuetext={timeText}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          sx={{
            position: "absolute",
            top: 24,
            bottom: 0,
            insetInlineStart: NAME_WIDTH + bandLeft,
            width: bandWidth,
            border: `2px solid ${c.tertiary}`,
            backgroundColor: alpha(c.tertiary, 0.12),
            borderRadius: 1,
            cursor: "grab",
            touchAction: "none",
            zIndex: 1,
            "&:focus-visible": { outline: `3px solid ${c.primary}`, outlineOffset: 1 },
          }}
        />
      </Box>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Typography variant="body2" role="status" sx={{ flex: 1, minWidth: 200 }}>
          {summary}
        </Typography>
        <Button size="small" variant="outlined" onClick={() => void findNext()} disabled={!data || searching || addresses.length === 0}>
          {t`Next free time`}
        </Button>
      </Box>
    </Box>
  );
}
