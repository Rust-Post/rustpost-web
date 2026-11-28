import { useLingui } from "@lingui/react/macro";
import Autocomplete from "@mui/material/Autocomplete";
import Box from "@mui/material/Box";
import TextField from "@mui/material/TextField";
import { useMemo, useState } from "react";
import { formatMinutes, offsetLabel, zoneName } from "./format.ts";
import type { CalendarPrefs } from "./locale.ts";
import { supportedTimeZones } from "./time.ts";

/** "14:30", "2:30 pm", "1430", "9" → minutes after midnight, or null. */
export function parseTimeInput(text: string): number | null {
  const value = text.trim().toLowerCase().replace(/\s+/g, "");
  const match = /^(\d{1,2})(?:[:.h]?(\d{2}))?(a|am|p|pm|a\.m\.|p\.m\.)?$/.exec(value);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2] ?? 0);
  const suffix = match[3];
  if (suffix) {
    if (hours < 1 || hours > 12) return null;
    if (suffix.startsWith("p") && hours < 12) hours += 12;
    if (suffix.startsWith("a") && hours === 12) hours = 0;
  }
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** A time of day: suggestions every 15 minutes in the user's clock, or typed. */
export function TimeField({ label, value, onChange, prefs, disabled }: { label: string; value: number; onChange: (minutes: number) => void; prefs: CalendarPrefs; disabled?: boolean }) {
  const options = useMemo(() => Array.from({ length: 96 }, (_, index) => index * 15), []);
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? formatMinutes(value, prefs);
  const commit = () => {
    if (text === null) return;
    const parsed = parseTimeInput(text);
    if (parsed !== null) onChange(parsed);
    setText(null);
  };
  return (
    <Autocomplete
      freeSolo
      disableClearable
      disabled={disabled}
      options={options}
      value={value}
      inputValue={shown}
      getOptionLabel={(option) => (typeof option === "number" ? formatMinutes(option, prefs) : option)}
      filterOptions={(all) => all}
      onInputChange={(_event, next, reason) => {
        if (reason === "input") setText(next);
      }}
      onChange={(_event, next) => {
        if (typeof next === "number") onChange(next);
        else if (typeof next === "string") {
          const parsed = parseTimeInput(next);
          if (parsed !== null) onChange(parsed);
        }
        setText(null);
      }}
      onBlur={commit}
      sx={{ width: 140 }}
      renderInput={(params) => <TextField {...params} label={label} size="small" slotProps={{ ...params.slotProps, htmlInput: { ...params.slotProps.htmlInput, inputMode: "numeric" } }} />}
    />
  );
}

interface ZoneOption {
  zone: string;
  label: string;
  search: string;
}

/** IANA zones with the localized name and current offset, searchable. */
export function TimeZoneField({ label, value, onChange, prefs, allowFloating }: { label: string; value: string | null; onChange: (zone: string | null) => void; prefs: CalendarPrefs; allowFloating?: boolean }) {
  const { t } = useLingui();
  const floating = t`Floating time (no time zone)`;
  const [now] = useState(() => Date.now());
  const options = useMemo<ZoneOption[]>(() => {
    const list = supportedTimeZones().map((zone) => {
      const name = zoneName(zone, prefs.locale, now);
      const offset = offsetLabel(zone, now);
      const place = zone.replace(/_/g, " ");
      return { zone, label: `${name} (${offset}) · ${place}`, search: `${name} ${offset} ${place} ${zone}`.toLocaleLowerCase(prefs.locale) };
    });
    return allowFloating ? [{ zone: "", label: floating, search: floating.toLocaleLowerCase() }, ...list] : list;
  }, [prefs.locale, allowFloating, floating, now]);
  const selected = options.find((option) => option.zone === (value ?? "")) ?? options.find((option) => option.zone === "UTC") ?? options[0]!;
  return (
    <Autocomplete<ZoneOption, false, true, false>
      options={options}
      value={selected}
      autoHighlight
      disableClearable
      onChange={(_event, next) => next && onChange(next.zone || null)}
      getOptionLabel={(option) => option.label}
      isOptionEqualToValue={(option, other) => option.zone === other.zone}
      filterOptions={(all, state) => {
        const query = state.inputValue.trim().toLocaleLowerCase(prefs.locale);
        if (!query || query === selected?.label.toLocaleLowerCase(prefs.locale)) return all;
        return all.filter((option) => query.split(/\s+/).every((word) => option.search.includes(word)));
      }}
      renderOption={(props, option) => {
        const { key, ...rest } = props as typeof props & { key: string };
        return (
          <Box component="li" key={key} {...rest} sx={{ fontSize: 14 }}>
            {option.label}
          </Box>
        );
      }}
      renderInput={(params) => <TextField {...params} label={label} size="small" />}
      sx={{ minWidth: 260, flex: 1 }}
    />
  );
}
