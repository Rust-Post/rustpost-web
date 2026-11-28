import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useMemo } from "react";
import { Virtuoso } from "react-virtuoso";
import { EventBlock } from "./EventBlock.tsx";
import { DATE, dayRange, formatDate, longDay } from "./format.ts";
import { eventLabel, timeText } from "./labels.ts";
import type { CalendarPrefs } from "./locale.ts";
import { eventsOnDay, sortEvents, type ViewEvent } from "./model.ts";
import type { LocalDate } from "./time.ts";

/**
 * The phone's default view: days with their events, starting at a day, as
 * a virtualized list (section 8.7). Reaching the end asks for more days.
 * Also the list of search results, with `onlyWithEvents`.
 */
export function AgendaView({
  first,
  last,
  events,
  prefs,
  today,
  label,
  rules,
  onOpen,
  onEndReached,
  onlyWithEvents = false,
}: {
  first: LocalDate;
  last: LocalDate;
  events: ViewEvent[];
  prefs: CalendarPrefs;
  today: LocalDate;
  label: string;
  rules: (view: ViewEvent) => string | null;
  onOpen: (view: ViewEvent, anchor: HTMLElement) => void;
  onEndReached?: () => void;
  onlyWithEvents?: boolean;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const year = Number(today.slice(0, 4));
  const days = useMemo(() => {
    const all = dayRange(first, last).map((day) => ({ day, events: sortEvents(eventsOnDay(events, day)) }));
    return onlyWithEvents ? all.filter((entry) => entry.events.length > 0) : all;
  }, [first, last, events, onlyWithEvents]);

  return (
    <Box role="feed" aria-label={label} sx={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      {days.length === 0 ? (
        <Typography color="text.secondary" sx={{ p: 3, textAlign: "center" }}>
          {t`No events`}
        </Typography>
      ) : (
        <Virtuoso
          style={{ flex: 1 }}
          data={days}
          endReached={onEndReached}
          increaseViewportBy={400}
          itemContent={(_, { day, events: list }) => (
            <Box component="section" aria-label={longDay(day, prefs, year)} sx={{ display: "flex", gap: 1.5, px: 2, py: 1.25, borderBottom: `1px solid ${c.outlineVariant}` }}>
              <Box sx={{ width: 48, flexShrink: 0, textAlign: "center" }} aria-hidden>
                <Box sx={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", color: day === today ? c.primary : c.onSurfaceVariant }}>{formatDate(day, prefs, DATE.weekdayShort)}</Box>
                <Box
                  sx={{
                    mx: "auto",
                    width: 36,
                    height: 36,
                    display: "grid",
                    placeItems: "center",
                    borderRadius: 999,
                    fontSize: 18,
                    fontWeight: day === today ? 700 : 500,
                    backgroundColor: day === today ? c.primary : "transparent",
                    color: day === today ? c.onPrimary : c.onSurface,
                  }}
                >
                  {formatDate(day, prefs, DATE.day)}
                </Box>
                {(day.endsWith("-01") || onlyWithEvents) && <Box sx={{ fontSize: 11, color: c.onSurfaceVariant }}>{formatDate(day, prefs, Number(day.slice(0, 4)) !== year ? DATE.monthYear : DATE.month)}</Box>}
              </Box>
              <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 0.75, justifyContent: list.length ? "flex-start" : "center" }}>
                {list.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    {t`Nothing planned`}
                  </Typography>
                ) : (
                  list.map((view) => (
                    <EventBlock
                      key={view.key}
                      view={view}
                      variant="row"
                      label={eventLabel(view, prefs, rules(view) ? { text: rules(view)! } : null)}
                      time={timeText(view, prefs, day)}
                      onClick={(event) => onOpen(view, event.currentTarget)}
                      sx={{ minHeight: 44 }}
                    />
                  ))
                )}
              </Box>
            </Box>
          )}
        />
      )}
    </Box>
  );
}
