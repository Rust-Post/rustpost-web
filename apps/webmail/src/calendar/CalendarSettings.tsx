import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import FormControlLabel from "@mui/material/FormControlLabel";
import MenuItem from "@mui/material/MenuItem";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Typography from "@mui/material/Typography";
import { useId, type ReactNode } from "react";
import { updateSettings, useSettings, type HourCycle, type WeekStart } from "../settings/store.ts";
import { TimeZoneField } from "./fields.tsx";
import { formatMinutes } from "./format.ts";
import { reminderText } from "./labels.ts";
import { useCalendarPrefs } from "./locale.ts";
import { browserTimeZone } from "./time.ts";

function Section({ title, id, children, description }: { title: ReactNode; id: string; children: ReactNode; description?: ReactNode }) {
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: 3.5 }}>
      <Typography id={id} variant="subtitle2" component="h4" sx={{ mb: description ? 0.5 : 1.25, color: "text.secondary" }}>
        {title}
      </Typography>
      {description && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>
          {description}
        </Typography>
      )}
      {children}
    </Box>
  );
}

const REMINDERS = [0, 5, 10, 15, 30, 60, 1440];

/** The calendar's part of the settings sheet (section 8.6). */
export function CalendarSettingsPage() {
  const { t } = useLingui();
  const settings = useSettings();
  const prefs = useCalendarPrefs();
  const ids = { week: useId(), clock: useId(), zone: useId(), hours: useId(), declined: useId(), reminder: useId() };
  const hours = Array.from({ length: 48 }, (_, index) => index * 30);
  const browserZone = browserTimeZone();

  return (
    <>
      <Section title={t`First day of the week`} id={ids.week}>
        <ToggleButtonGroup exclusive fullWidth value={settings.weekStart} onChange={(_event, value: WeekStart | null) => value && updateSettings({ weekStart: value })} aria-labelledby={ids.week}>
          <ToggleButton value="auto">{t`Automatic`}</ToggleButton>
          <ToggleButton value="saturday">{t`Saturday`}</ToggleButton>
          <ToggleButton value="sunday">{t`Sunday`}</ToggleButton>
          <ToggleButton value="monday">{t`Monday`}</ToggleButton>
        </ToggleButtonGroup>
      </Section>
      <Section title={t`Time format`} id={ids.clock}>
        <ToggleButtonGroup exclusive fullWidth value={settings.hourCycle} onChange={(_event, value: HourCycle | null) => value && updateSettings({ hourCycle: value })} aria-labelledby={ids.clock}>
          <ToggleButton value="auto">{t`Automatic`}</ToggleButton>
          <ToggleButton value="h12">{t`12-hour`}</ToggleButton>
          <ToggleButton value="h23">{t`24-hour`}</ToggleButton>
        </ToggleButtonGroup>
      </Section>
      <Section title={t`Time zone`} id={ids.zone} description={t`The calendar shows every time in this zone. Automatic follows this device (${browserZone}).`}>
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          <FormControlLabel
            control={<Switch checked={settings.displayTimeZone === null} onChange={(event) => updateSettings({ displayTimeZone: event.target.checked ? null : prefs.zone })} />}
            label={t`Automatic`}
          />
          {settings.displayTimeZone !== null && <TimeZoneField label={t`Time zone`} value={settings.displayTimeZone} onChange={(zone) => zone && updateSettings({ displayTimeZone: zone })} prefs={prefs} />}
        </Box>
      </Section>
      <Section title={t`Working hours`} id={ids.hours} description={t`Shown on a lighter background, and where the day view opens.`}>
        <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
          <TextField select size="small" label={t`Start`} value={settings.workingHours.start} onChange={(event) => updateSettings({ workingHours: { start: Number(event.target.value), end: Math.max(Number(event.target.value) + 30, settings.workingHours.end) } })} sx={{ minWidth: 140 }}>
            {hours.map((minutes) => (
              <MenuItem key={minutes} value={minutes}>
                {formatMinutes(minutes, prefs)}
              </MenuItem>
            ))}
          </TextField>
          <TextField select size="small" label={t`End`} value={settings.workingHours.end} onChange={(event) => updateSettings({ workingHours: { start: Math.min(settings.workingHours.start, Number(event.target.value) - 30), end: Number(event.target.value) } })} sx={{ minWidth: 140 }}>
            {hours.slice(1).concat([1440]).map((minutes) => (
              <MenuItem key={minutes} value={minutes}>
                {minutes === 1440 ? t`Midnight` : formatMinutes(minutes, prefs)}
              </MenuItem>
            ))}
          </TextField>
        </Box>
      </Section>
      <Section title={t`Default reminder`} id={ids.reminder} description={t`Added to new events that have a time. All-day events get none.`}>
        <TextField select size="small" value={settings.defaultReminderMinutes === null ? "none" : String(settings.defaultReminderMinutes)} onChange={(event) => updateSettings({ defaultReminderMinutes: event.target.value === "none" ? null : Number(event.target.value) })} slotProps={{ htmlInput: { "aria-labelledby": ids.reminder } }} sx={{ minWidth: 240 }}>
          <MenuItem value="none">{t`None`}</MenuItem>
          {REMINDERS.map((minutes) => (
            <MenuItem key={minutes} value={String(minutes)}>
              {reminderText(minutes, false, prefs)}
            </MenuItem>
          ))}
        </TextField>
      </Section>
      <Section title={t`Declined events`} id={ids.declined}>
        <FormControlLabel control={<Switch checked={settings.showDeclined} onChange={(event) => updateSettings({ showDeclined: event.target.checked })} />} label={t`Show events I declined, struck through`} />
      </Section>
    </>
  );
}
