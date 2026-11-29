import { useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import CloseIcon from "@mui/icons-material/Close";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import MenuItem from "@mui/material/MenuItem";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { Alert as EventAlert, EmailAddress, Participant, ParticipantIdentity } from "@rustpost/jmap-client";
import { useId, useMemo, useState, type ReactNode } from "react";
import { AddressBook, SeenAddressSource, type AddressSource, type Recipient, recipient } from "../compose/addresses.ts";
import { RecipientField } from "../compose/RecipientField.tsx";
import { updateSettings, useSettings } from "../settings/store.ts";
import { eventTones } from "./colors.ts";
import { TimeField, TimeZoneField } from "./fields.tsx";
import { formatTime, longDay, zoneLabel } from "./format.ts";
import { FreeBusyGrid } from "./FreeBusyGrid.tsx";
import { reminderText } from "./labels.ts";
import type { CalendarPrefs } from "./locale.ts";
import type { CalendarRef } from "./model.ts";
import { RecurrenceField } from "./RecurrenceField.tsx";
import { alertMinutes, attendeeParticipant, offsetAlert, organizerParticipant, type EventDraft } from "./requests.ts";
import type { CalendarStore } from "./store.ts";
import { addDays, addMinutesLocal, atMinutes, daysBetween, localDateOf, midnight, parseLocal, sameZone, toInstant, toLocal, wallMs } from "./time.ts";

const TIMED_REMINDERS = [0, 5, 15, 30, 60, 1440, 10080];
const ALL_DAY_REMINDERS = [-540, 900];

const minutesOf = (local: string) => parseLocal(local).hour * 60 + parseLocal(local).minute;
const at = atMinutes;
const newKey = (index: number) => `new${index}` as const;
const alertKey = () => `r${Date.now()}` as const;
const PRIVATE = "private" as const;
const PUBLIC = "public" as const;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box component="section" aria-label={label} sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
      {children}
    </Box>
  );
}

/** Principals of the server, for attendee suggestions. */
class PrincipalSource implements AddressSource {
  readonly id = "principals";
  readonly #store: CalendarStore;
  constructor(store: CalendarStore) {
    this.#store = store;
  }
  async search(query: string, limit: number): Promise<EmailAddress[]> {
    const people = await this.#store.findPeople(query);
    return people.slice(0, limit).map((person) => ({ name: person.name, email: person.email }));
  }
}

/** The full editor (section 8.3): a dialog on desktop, a full-screen sheet on phones. */
export function EventEditor({
  title,
  initial,
  calendars,
  prefs,
  store,
  identities,
  uid,
  busy,
  error,
  onSave,
  onCancel,
}: {
  title: string;
  initial: EventDraft;
  calendars: CalendarRef[];
  prefs: CalendarPrefs;
  store: CalendarStore;
  identities: ParticipantIdentity[];
  /** The event's UID, left out of the free/busy of everyone. */
  uid?: string;
  busy: boolean;
  error: string | null;
  onSave: (draft: EventDraft) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const dark = theme.palette.mode === "dark";
  const settings = useSettings();
  const titleId = useId();
  const [draft, setDraft] = useState<EventDraft>(initial);
  const [zoneOpen, setZoneOpen] = useState(Boolean(initial.timeZone && !sameZone(initial.timeZone, prefs.zone)));
  const [invalid, setInvalid] = useState<string | null>(null);
  const set = (patch: Partial<EventDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const calendar = calendars.find((candidate) => candidate.key === draft.calendarKey) ?? calendars[0];
  const zone = draft.timeZone ?? prefs.zone;
  const startDate = localDateOf(draft.start);
  const endDate = localDateOf(draft.end);
  const book = useMemo(
    () => new AddressBook([new PrincipalSource(store), new SeenAddressSource(() => settings.calendarRecentAddresses.map((email) => ({ name: null, email })))]),
    [store, settings.calendarRecentAddresses],
  );

  // Participants -----------------------------------------------------------------
  const organizer = Object.values(draft.participants ?? {}).find((participant) => participant.isOwner);
  const attendees = Object.entries(draft.participants ?? {}).filter(([, participant]) => !participant.isOwner);
  const recipients: Recipient[] = attendees.map(([, participant]) => recipient({ name: participant.name ?? null, email: participant.email ?? participant.calendarAddress.replace(/^mailto:/i, "") }));
  const own = identities.find((identity) => identity.isDefault) ?? identities[0];
  const setAttendees = (next: Recipient[]) => {
    const valid = next.filter((entry) => entry.valid);
    const byAddress = new Map(attendees.map(([key, participant]) => [(participant.email ?? participant.calendarAddress.replace(/^mailto:/i, "")).toLowerCase(), [key, participant] as const]));
    const participants: Record<string, Participant> = {};
    if (valid.length > 0) {
      const owner = Object.entries(draft.participants ?? {}).find(([, participant]) => participant.isOwner);
      if (owner) participants[owner[0]] = owner[1];
      else if (own) participants.organizer = organizerParticipant(own);
    }
    valid.forEach((entry, index) => {
      const existing = byAddress.get(entry.email.toLowerCase());
      if (existing) participants[existing[0]] = existing[1];
      else participants[newKey(index)] = attendeeParticipant(entry.name, entry.email);
    });
    set({ participants: Object.keys(participants).length > 0 ? participants : null });
    const typed = valid.map((entry) => entry.email.toLowerCase());
    updateSettings({ calendarRecentAddresses: [...new Set([...typed, ...settings.calendarRecentAddresses])].slice(0, 50) });
  };
  const people = [
    ...(organizer || own ? [{ address: (organizer?.email ?? own!.calendarAddress.replace(/^mailto:/i, "")).toLowerCase(), name: organizer?.name || own?.name || "", isOrganizer: true }] : []),
    ...attendees.map(([, participant]) => ({ address: (participant.email ?? participant.calendarAddress.replace(/^mailto:/i, "")).toLowerCase(), name: participant.name || participant.email || participant.calendarAddress })),
  ];

  // Times ---------------------------------------------------------------------------
  const lengthMinutes = Math.round((wallMs(draft.end) - wallMs(draft.start)) / 60_000);
  const setStartDate = (value: string) => {
    if (!value) return;
    const shift = daysBetween(startDate, value);
    set({ start: `${value}${draft.start.slice(10)}`, end: `${addDays(endDate, shift)}${draft.end.slice(10)}` });
  };
  const setStartTime = (minutes: number) => {
    const start = at(startDate, minutes);
    set({ start, end: addMinutesLocal(start, Math.max(0, lengthMinutes)) });
  };
  const setEndDate = (value: string) => value && set({ end: `${value}${draft.end.slice(10)}` });
  const setEndTime = (minutes: number) => {
    let end = at(endDate, minutes);
    // An end before the start on the same day means the next day (22:00 to 01:00).
    if (end <= draft.start && endDate === startDate) end = at(addDays(endDate, 1), minutes);
    set({ end });
  };
  const toggleAllDay = (allDay: boolean) => {
    if (allDay) {
      set({ allDay, start: midnight(startDate), end: midnight(endDate < startDate ? startDate : endDate), timeZone: null, alerts: settings.defaultReminderMinutes === null ? null : draft.alerts && Object.values(draft.alerts).every((alert) => ALL_DAY_REMINDERS.includes(alertMinutes(alert) ?? 1)) ? draft.alerts : null });
    } else {
      const start = at(startDate, 9 * 60);
      set({ allDay, start, end: at(startDate, 10 * 60), timeZone: prefs.zone, alerts: settings.defaultReminderMinutes === null ? null : { "1": offsetAlert(settings.defaultReminderMinutes) } });
    }
  };

  // Reminders ------------------------------------------------------------------------
  const alerts = Object.entries(draft.alerts ?? {});
  const presets = draft.allDay ? ALL_DAY_REMINDERS : TIMED_REMINDERS;
  const setAlert = (key: string, alert: EventAlert | null) => {
    const next = { ...(draft.alerts ?? {}) };
    if (alert) next[key] = alert;
    else delete next[key];
    set({ alerts: Object.keys(next).length > 0 ? next : null });
  };

  const save = () => {
    if (!draft.allDay && wallMs(draft.end) <= wallMs(draft.start)) {
      setInvalid(t`The event must end after it starts.`);
      return;
    }
    if (draft.allDay && endDate < startDate) {
      setInvalid(t`The last day can't be before the first one.`);
      return;
    }
    setInvalid(null);
    onSave(draft);
  };

  const shared = calendar && !calendar.isOwn;
  const startInstant = draft.allDay ? 0 : toInstant(draft.start, zone);
  const endInstant = draft.allDay ? 0 : toInstant(draft.end, zone);
  const displayTimes = !draft.allDay && !sameZone(zone, prefs.zone) ? `${longDay(localDateOf(toLocal(startInstant, prefs.zone)), prefs)}, ${formatTime(startInstant, prefs)} – ${formatTime(endInstant, prefs)}` : null;
  const fbDay = draft.allDay ? startDate : localDateOf(toLocal(startInstant, prefs.zone));

  return (
    <Dialog open onClose={onCancel} aria-labelledby={titleId} fullScreen={narrow} fullWidth maxWidth="md" slotProps={{ paper: { sx: { height: narrow ? undefined : "min(820px, 94dvh)" } } }}>
      <Box sx={{ display: "flex", alignItems: "center", px: 3, pt: 2, pb: 1, gap: 1 }}>
        <Typography id={titleId} variant="h2" component="h2" sx={{ fontSize: 22, flex: 1 }}>
          {title}
        </Typography>
        <IconButton aria-label={t`Close`} onClick={onCancel} edge="end">
          <CloseIcon />
        </IconButton>
      </Box>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2.5, pt: "8px !important" }}>
        {(error || invalid) && <Alert severity="error">{invalid ?? error}</Alert>}
        <TextField autoFocus label={t`Title`} value={draft.title} onChange={(event) => set({ title: event.target.value })} fullWidth slotProps={{ htmlInput: { maxLength: 1024 } }} />
        <Field label={t`Time`}>
          <FormControlLabel control={<Switch checked={draft.allDay} onChange={(event) => toggleAllDay(event.target.checked)} />} label={t`All day`} />
          <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap", alignItems: "center" }}>
            <TextField type="date" size="small" label={draft.allDay ? t`First day` : t`Start date`} value={startDate} onChange={(event) => setStartDate(event.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
            {!draft.allDay && <TimeField label={t`Start time`} value={minutesOf(draft.start)} onChange={setStartTime} prefs={prefs} />}
            {!narrow && (
              <Typography aria-hidden color="text.secondary">
                –
              </Typography>
            )}
            <TextField type="date" size="small" label={draft.allDay ? t`Last day` : t`End date`} value={endDate} onChange={(event) => setEndDate(event.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
            {!draft.allDay && <TimeField label={t`End time`} value={minutesOf(draft.end)} onChange={setEndTime} prefs={prefs} />}
          </Box>
          {!draft.allDay &&
            (zoneOpen ? (
              <TimeZoneField label={t`Time zone`} value={draft.timeZone} onChange={(timeZone) => set({ timeZone })} prefs={prefs} allowFloating={initial.timeZone === null && !initial.allDay} />
            ) : (
              <Box>
                <Link component="button" type="button" variant="body2" onClick={() => setZoneOpen(true)}>
                  {draft.timeZone ? t`Time zone: ${zoneLabel(zone, prefs.locale, startInstant)}` : t`Floating time (no time zone)`}
                </Link>
              </Box>
            ))}
          {displayTimes && (
            <Typography variant="body2" color="text.secondary">
              {t`In your time zone: ${displayTimes}`}
            </Typography>
          )}
        </Field>
        <RecurrenceField rule={draft.recurrenceRule} start={draft.start} prefs={prefs} onChange={(recurrenceRule) => set({ recurrenceRule })} />
        <TextField label={t`Location`} value={draft.location} onChange={(event) => set({ location: event.target.value })} fullWidth size="small" />
        <TextField select label={t`Calendar`} value={calendar?.key ?? ""} onChange={(event) => set({ calendarKey: event.target.value })} size="small" fullWidth>
          {calendars.map((ref) => (
            <MenuItem key={ref.key} value={ref.key}>
              <Box component="span" aria-hidden sx={{ width: 10, height: 10, borderRadius: 999, backgroundColor: eventTones(ref.color, dark).accent, marginInlineEnd: 1, display: "inline-block" }} />
              {ref.isOwn ? ref.calendar.name : `${ref.calendar.name} · ${ref.ownerName}`}
            </MenuItem>
          ))}
        </TextField>
        <Field label={t`Attendees`}>
          {shared ? (
            <Typography variant="body2" color="text.secondary">
              {t`Attendees can only be invited from your own calendars.`}
            </Typography>
          ) : (
            <>
              <Box sx={{ border: 1, borderColor: "divider", borderRadius: 2, overflow: "hidden" }}>
                <RecipientField label={t`Attendees`} value={recipients} onChange={setAttendees} book={book} />
              </Box>
              {attendees.length > 0 && !draft.allDay && (
                <FreeBusyGrid
                  people={people}
                  day={fbDay}
                  start={startInstant}
                  end={endInstant}
                  excludeUid={uid}
                  prefs={prefs}
                  load={(addresses, from, to, exclude) => store.freeBusy(addresses, from, to, exclude)}
                  onChange={(from, to) => {
                    const start = toLocal(from, zone);
                    set({ start, end: toLocal(to, zone) });
                  }}
                />
              )}
            </>
          )}
        </Field>
        <Field label={t`Reminders`}>
          <Typography variant="subtitle2" component="h3" color="text.secondary">
            {t`Reminders`}
          </Typography>
          {alerts.map(([key, alert]) => {
            const minutes = alertMinutes(alert);
            const known = minutes !== null && presets.includes(minutes);
            return (
              <Box key={key} sx={{ display: "flex", gap: 1, alignItems: "center" }}>
                <TextField
                  select
                  size="small"
                  label={t`Reminder`}
                  value={known ? String(minutes) : "custom"}
                  onChange={(event) => event.target.value !== "custom" && setAlert(key, offsetAlert(Number(event.target.value)))}
                  sx={{ minWidth: 240 }}
                >
                  {presets.map((value) => (
                    <MenuItem key={value} value={String(value)}>
                      {reminderText(value, draft.allDay, prefs)}
                    </MenuItem>
                  ))}
                  {!known && <MenuItem value="custom">{minutes === null ? t`Custom reminder` : reminderText(minutes, draft.allDay, prefs)}</MenuItem>}
                </TextField>
                <IconButton aria-label={t`Remove reminder`} onClick={() => setAlert(key, null)}>
                  <DeleteOutlineIcon />
                </IconButton>
              </Box>
            );
          })}
          <Box>
            <Button size="small" startIcon={<AddIcon />} onClick={() => setAlert(alertKey(), offsetAlert(draft.allDay ? -540 : (settings.defaultReminderMinutes ?? 15)))} disabled={alerts.length >= 5}>
              {t`Add reminder`}
            </Button>
          </Box>
          <Typography variant="caption" color="text.secondary">
            {t`Reminders are saved with the event for your phone and desktop calendar apps; the web app does not alert you.`}
          </Typography>
        </Field>
        <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center" }}>
          <TextField select size="small" label={t`Show as`} value={draft.freeBusyStatus} onChange={(event) => set({ freeBusyStatus: event.target.value as "busy" | "free" })} sx={{ minWidth: 160 }}>
            <MenuItem value="busy">{t`Busy`}</MenuItem>
            <MenuItem value="free">{t`Free`}</MenuItem>
          </TextField>
          <FormControlLabel control={<Switch checked={draft.privacy === "private"} onChange={(event) => set({ privacy: event.target.checked ? PRIVATE : PUBLIC })} disabled={shared} />} label={t`Private`} />
        </Box>
        <TextField label={t`Description`} value={draft.description} onChange={(event) => set({ description: event.target.value })} fullWidth multiline minRows={3} maxRows={12} slotProps={{ htmlInput: { maxLength: 32768 } }} />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onCancel}>{t`Cancel`}</Button>
        <Button variant="contained" onClick={save} disabled={busy}>
          {t`Save`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
