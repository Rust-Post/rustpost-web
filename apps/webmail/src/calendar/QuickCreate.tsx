import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import MenuItem from "@mui/material/MenuItem";
import Popover from "@mui/material/Popover";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useId, useState, type FormEvent } from "react";
import { eventTones } from "./colors.ts";
import { formatTime, longDay } from "./format.ts";
import type { CalendarPrefs } from "./locale.ts";
import type { CalendarRef } from "./model.ts";
import type { Selection } from "./TimeGrid.tsx";
import { localDateOf, toLocal } from "./time.ts";

export function selectionText(selection: Selection, prefs: CalendarPrefs, t: { allDay: string; range: (from: string, to: string) => string }): string {
  if (selection.allDay) {
    const first = longDay(selection.firstDay, prefs);
    if (selection.firstDay === selection.lastDay) return `${first}, ${t.allDay}`;
    return t.range(first, longDay(selection.lastDay, prefs));
  }
  const day = longDay(localDateOf(toLocal(selection.start, prefs.zone)), prefs);
  return `${day}, ${formatTime(selection.start, prefs)} – ${formatTime(selection.end, prefs)}`;
}

/** A small popover for a title and a calendar; Enter saves, "More options" opens the editor. */
export function QuickCreate({
  selection,
  calendars,
  defaultCalendar,
  prefs,
  onSave,
  onMore,
  onClose,
}: {
  selection: Selection;
  calendars: CalendarRef[];
  defaultCalendar: string;
  prefs: CalendarPrefs;
  onSave: (title: string, calendarKey: string) => void;
  onMore: (title: string, calendarKey: string) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const dark = theme.palette.mode === "dark";
  const [title, setTitle] = useState("");
  const [calendar, setCalendar] = useState(defaultCalendar);
  const titleId = useId();
  const when = selectionText(selection, prefs, { allDay: t`all day`, range: (from, to) => t`${from} to ${to}, all day` });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave(title, calendar);
  };

  return (
    <Popover
      open
      anchorEl={() => document.querySelector("[data-calendar-selection]") ?? document.body}
      onClose={onClose}
      anchorOrigin={{ vertical: "center", horizontal: "right" }}
      transformOrigin={{ vertical: "center", horizontal: "left" }}
      slotProps={{ paper: { role: "dialog", "aria-labelledby": titleId, sx: { width: 340, maxWidth: "calc(100vw - 32px)", borderRadius: 4, backgroundColor: c.surfaceContainerHigh } } as object }}
    >
      <Box component="form" onSubmit={submit} sx={{ p: 2.5, display: "flex", flexDirection: "column", gap: 2 }}>
        <Box>
          <Typography id={titleId} component="h2" sx={{ fontWeight: 600 }}>
            {t`New event`}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {when}
          </Typography>
        </Box>
        <TextField autoFocus label={t`Title`} value={title} onChange={(event) => setTitle(event.target.value)} size="small" fullWidth slotProps={{ htmlInput: { maxLength: 1024, enterKeyHint: "done" } }} />
        <TextField select label={t`Calendar`} value={calendar} onChange={(event) => setCalendar(event.target.value)} size="small" fullWidth>
          {calendars.map((ref) => (
            <MenuItem key={ref.key} value={ref.key}>
              <Box component="span" aria-hidden sx={{ width: 10, height: 10, borderRadius: 999, backgroundColor: eventTones(ref.color, dark).accent, marginInlineEnd: 1, display: "inline-block" }} />
              {ref.isOwn ? ref.calendar.name : `${ref.calendar.name} · ${ref.ownerName}`}
            </MenuItem>
          ))}
        </TextField>
        <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1 }}>
          <Button onClick={() => onMore(title, calendar)}>{t`More options`}</Button>
          <Box sx={{ display: "flex", gap: 1 }}>
            <Button onClick={onClose}>{t`Cancel`}</Button>
            <Button type="submit" variant="contained">
              {t`Save`}
            </Button>
          </Box>
        </Box>
      </Box>
    </Popover>
  );
}
