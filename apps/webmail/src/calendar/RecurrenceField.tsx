import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import FormControlLabel from "@mui/material/FormControlLabel";
import MenuItem from "@mui/material/MenuItem";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import TextField from "@mui/material/TextField";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Typography from "@mui/material/Typography";
import type { DayOfWeek, RecurrenceRule } from "@rustpost/jmap-client";
import { useId, useState } from "react";
import { formatDate } from "./format.ts";
import type { CalendarPrefs } from "./locale.ts";
import { WEEKDAYS, describeRule, nthOfMonth, presetLabel, presetOf, presetRule, type Preset } from "./recurrence.ts";
import { endsOf } from "./rules.ts";
import { addDays, dayOfWeek, endOfDay, localDateOf, parseLocal, type LocalDateTime } from "./time.ts";

type Unit = "daily" | "weekly" | "monthly" | "yearly";
const PRESETS: Preset[] = ["none", "daily", "weekdays", "weekly", "monthlyDay", "monthlyNth", "yearly", "custom"];

/** Repeat: the presets of section 8.3 and a custom editor for the simple set. */
export function RecurrenceField({ rule, start, prefs, onChange }: { rule: RecurrenceRule | null; start: LocalDateTime; prefs: CalendarPrefs; onChange: (rule: RecurrenceRule | null) => void }) {
  const { t } = useLingui();
  const labelId = useId();
  const preset = presetOf(rule, start, prefs.weekend);
  const [customOpen, setCustomOpen] = useState(preset === "custom");
  const outside = preset === null;
  const shown: Preset | "outside" = outside ? "outside" : customOpen ? "custom" : (preset ?? "none");

  const pick = (value: Preset | "outside") => {
    if (value === "outside") return;
    if (value === "custom") {
      setCustomOpen(true);
      if (!rule) onChange(presetRule("weekly", start, prefs.weekend));
      return;
    }
    setCustomOpen(false);
    onChange(presetRule(value, start, prefs.weekend));
  };

  const current = rule ?? { "@type": "RecurrenceRule" as const, frequency: "weekly" as const };
  const unit = (["daily", "weekly", "monthly", "yearly"].includes(current.frequency) ? current.frequency : "weekly") as Unit;
  const update = (patch: Partial<RecurrenceRule>) => {
    const next: RecurrenceRule = { ...current, ...patch };
    for (const key of Object.keys(next) as (keyof RecurrenceRule)[]) if (next[key] === undefined || next[key] === null) delete next[key];
    onChange(next);
  };
  const setUnit = (frequency: Unit) => {
    const day = WEEKDAYS[dayOfWeek(start)]!;
    if (frequency === "weekly") update({ frequency, byDay: [{ day }], byMonthDay: undefined });
    else if (frequency === "monthly") update({ frequency, byMonthDay: [parseLocal(start).day], byDay: undefined });
    else update({ frequency, byDay: undefined, byMonthDay: undefined });
  };
  const weekdays = (current.byDay ?? []).map((nday) => nday.day);
  const ends = endsOf(current);
  const order = Array.from({ length: 7 }, (_, index) => WEEKDAYS[(prefs.firstDay + index) % 7]!);
  const weekdayLabel = (day: DayOfWeek, style: "narrow" | "long") => formatDate(addDays("2026-01-04", WEEKDAYS.indexOf(day)), prefs, { weekday: style });
  const dayNumber = parseLocal(start).day;
  const nth = nthOfMonth(start);
  const monthlyNth = Boolean(current.byDay?.[0]?.nthOfPeriod);
  const ruleText = rule ? describeRule(rule, start, prefs.locale) : "";

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      <TextField select label={t`Repeat`} value={shown} onChange={(event) => pick(event.target.value as Preset)} size="small" fullWidth id={labelId}>
        {PRESETS.map((value) => (
          <MenuItem key={value} value={value}>
            {presetLabel(value, start, prefs.locale)}
          </MenuItem>
        ))}
        {outside && rule && (
          <MenuItem value="outside">
            {t`Custom rule: ${ruleText}`}
          </MenuItem>
        )}
      </TextField>
      {outside && rule && (
        <Typography variant="body2" color="text.secondary">
          {t`This rule was made in another app and can't be edited here. Keep it, or pick another option to replace it.`}
        </Typography>
      )}
      {shown === "custom" && rule && (
        <Box role="group" aria-label={t`Custom repeat`} sx={{ display: "flex", flexDirection: "column", gap: 1.5, p: 1.5, borderRadius: 2, border: 1, borderColor: "divider" }}>
          <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
            <Typography variant="body2">{t`Every`}</Typography>
            <TextField
              type="number"
              size="small"
              label={t`Interval`}
              value={current.interval ?? 1}
              onChange={(event) => update({ interval: Math.max(1, Math.min(999, Number(event.target.value) || 1)) })}
              slotProps={{ htmlInput: { min: 1, max: 999 } }}
              sx={{ width: 96 }}
            />
            <TextField select size="small" label={t`Unit`} value={unit} onChange={(event) => setUnit(event.target.value as Unit)} sx={{ minWidth: 140 }}>
              <MenuItem value="daily">{t`days`}</MenuItem>
              <MenuItem value="weekly">{t`weeks`}</MenuItem>
              <MenuItem value="monthly">{t`months`}</MenuItem>
              <MenuItem value="yearly">{t`years`}</MenuItem>
            </TextField>
          </Box>
          {unit === "weekly" && (
            <ToggleButtonGroup
              size="small"
              value={weekdays}
              onChange={(_event, value: DayOfWeek[]) => value.length > 0 && update({ byDay: WEEKDAYS.filter((day) => value.includes(day)).map((day) => ({ day })) })}
              aria-label={t`Days of the week`}
            >
              {order.map((day) => (
                <ToggleButton key={day} value={day} aria-label={weekdayLabel(day, "long")} sx={{ width: 40 }}>
                  {weekdayLabel(day, "narrow")}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          )}
          {unit === "monthly" && (
            <RadioGroup
              value={monthlyNth ? "nth" : "day"}
              onChange={(event) =>
                update(event.target.value === "nth" ? { byDay: [{ day: WEEKDAYS[dayOfWeek(start)]!, nthOfPeriod: nth }], byMonthDay: undefined } : { byMonthDay: [dayNumber], byDay: undefined })
              }
            >
              <FormControlLabel value="day" control={<Radio size="small" />} label={presetLabel("monthlyDay", start, prefs.locale)} />
              <FormControlLabel value="nth" control={<Radio size="small" />} label={presetLabel("monthlyNth", start, prefs.locale)} />
            </RadioGroup>
          )}
          <Box>
            <Typography variant="body2" sx={{ mb: 0.5 }}>
              {t`Ends`}
            </Typography>
            <RadioGroup
              value={ends}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "never") update({ count: undefined, until: undefined });
                else if (value === "count") update({ count: current.count ?? 10, until: undefined });
                else update({ until: current.until ?? endOfDay(addDays(localDateOf(start), 90)), count: undefined });
              }}
            >
              <FormControlLabel value="never" control={<Radio size="small" />} label={t`Never`} />
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                <FormControlLabel value="until" control={<Radio size="small" />} label={t`On`} />
                <TextField
                  type="date"
                  size="small"
                  label={t`End date`}
                  disabled={ends !== "until"}
                  value={current.until ? localDateOf(current.until) : ""}
                  onChange={(event) => event.target.value && update({ until: endOfDay(event.target.value), count: undefined })}
                  slotProps={{ inputLabel: { shrink: true } }}
                />
              </Box>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                <FormControlLabel value="count" control={<Radio size="small" />} label={t`After`} />
                <TextField
                  type="number"
                  size="small"
                  label={t`Occurrences`}
                  disabled={ends !== "count"}
                  value={current.count ?? 10}
                  onChange={(event) => update({ count: Math.max(1, Math.min(999, Number(event.target.value) || 1)), until: undefined })}
                  slotProps={{ htmlInput: { min: 1, max: 999 } }}
                  sx={{ width: 120 }}
                />
              </Box>
            </RadioGroup>
          </Box>
          <Typography variant="body2" color="text.secondary" aria-live="polite">
            {describeRule(rule, start, prefs.locale)}
          </Typography>
        </Box>
      )}
    </Box>
  );
}
