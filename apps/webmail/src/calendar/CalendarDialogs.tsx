import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import CheckIcon from "@mui/icons-material/Check";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useId, useState, type FormEvent } from "react";
import { HEX_COLOR, PRESET_COLORS, eventTones } from "./colors.ts";
import type { RecurrenceChoice } from "./requests.ts";

/** "This event / This and following events / All events" (sections 5.6 and 8.3). */
export function RecurrenceChoiceDialog({
  action,
  choices,
  onChoose,
  onClose,
}: {
  action: "edit" | "delete";
  choices: RecurrenceChoice[];
  onChoose: (choice: RecurrenceChoice) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const [choice, setChoice] = useState<RecurrenceChoice>(choices[0] ?? "this");
  const labels: Record<RecurrenceChoice, string> = { this: t`This event`, following: t`This and following events`, all: t`All events` };
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} maxWidth="xs" fullWidth>
      <DialogTitle id={titleId}>{action === "delete" ? t`Delete a recurring event` : t`Change a recurring event`}</DialogTitle>
      <DialogContent>
        <RadioGroup value={choice} onChange={(event) => setChoice(event.target.value as RecurrenceChoice)} aria-labelledby={titleId}>
          {choices.map((value) => (
            <FormControlLabel key={value} value={value} control={<Radio />} label={labels[value]} />
          ))}
        </RadioGroup>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>{t`Cancel`}</Button>
        <Button variant="contained" color={action === "delete" ? "error" : "primary"} onClick={() => onChoose(choice)} autoFocus>
          {action === "delete" ? t`Delete` : t`OK`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

const SEND = "send" as const;
const SKIP = "skip" as const;
const URL_FIELD = "url" as const;
const USER_FIELD = "user" as const;

export type ScheduleKind = "invite" | "update" | "cancel";

/** Asks before sending scheduling messages: Send, Don't send, Cancel (section 8.3). */
export function ScheduleDialog({ kind, count, onAnswer }: { kind: ScheduleKind; count: number; onAnswer: (answer: "send" | "skip" | null) => void }) {
  const { t } = useLingui();
  const titleId = useId();
  const title =
    kind === "invite"
      ? plural(count, { one: "Send an invitation to # attendee?", other: "Send invitations to # attendees?" })
      : kind === "update"
        ? plural(count, { one: "Send an update to # attendee?", other: "Send an update to # attendees?" })
        : plural(count, { one: "Send a cancellation to # attendee?", other: "Send cancellations to # attendees?" });
  return (
    <Dialog open onClose={() => onAnswer(null)} aria-labelledby={titleId} maxWidth="xs" fullWidth>
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <DialogContent>
        <DialogContentText>
          {kind === "cancel"
            ? t`Attendees get an email saying the event was cancelled, and it is marked cancelled in their calendars.`
            : t`Attendees get an email with the event, and people on this server see it in their calendars.`}
        </DialogContentText>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={() => onAnswer(null)}>{t`Cancel`}</Button>
        <Button onClick={() => onAnswer(SKIP)}>{t`Don't send`}</Button>
        <Button variant="contained" onClick={() => onAnswer(SEND)} autoFocus>
          {t`Send`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Names a new calendar or renames one; `onSubmit` answers an error, or null when done. */
export function CalendarNameDialog({
  title,
  initial,
  submitLabel,
  withColor,
  onSubmit,
  onClose,
}: {
  title: string;
  initial: string;
  submitLabel: string;
  withColor?: string;
  onSubmit: (name: string, color: string | null) => Promise<string | null>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const [name, setName] = useState(initial);
  const [color, setColor] = useState(withColor ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t`Enter a name.`);
      return;
    }
    setBusy(true);
    const problem = await onSubmit(trimmed, color);
    setBusy(false);
    setError(problem);
  };
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} maxWidth="xs" fullWidth>
      <Box component="form" onSubmit={(event) => void submit(event)}>
        <DialogTitle id={titleId}>{title}</DialogTitle>
        <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <TextField autoFocus label={t`Name`} value={name} onChange={(event) => setName(event.target.value)} error={Boolean(error)} helperText={error ?? " "} fullWidth sx={{ mt: 1 }} slotProps={{ htmlInput: { maxLength: 255 } }} />
          {withColor !== undefined && <ColorPicker value={color ?? PRESET_COLORS[0]} onChange={setColor} />}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={onClose}>{t`Cancel`}</Button>
          <Button type="submit" variant="contained" disabled={busy}>
            {submitLabel}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

/** Twelve swatches and a hex field. */
export function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const { t } = useLingui();
  const theme = useTheme();
  const dark = theme.palette.mode === "dark";
  const [hex, setHex] = useState(value);
  const names = [t`Red`, t`Orange`, t`Ochre`, t`Olive`, t`Green`, t`Teal`, t`Cyan`, t`Blue`, t`Indigo`, t`Purple`, t`Pink`, t`Brown`];
  return (
    <Box>
      <Typography variant="subtitle2" component="h3" color="text.secondary" sx={{ mb: 1 }}>
        {t`Colour`}
      </Typography>
      <Box role="radiogroup" aria-label={t`Colour`} sx={{ display: "grid", gridTemplateColumns: "repeat(6, 40px)", gap: 1 }}>
        {PRESET_COLORS.map((color, index) => {
          const selected = value.toUpperCase() === color;
          return (
            <Tooltip key={color} title={names[index]}>
              <ButtonBase
                role="radio"
                aria-checked={selected}
                aria-label={names[index]}
                onClick={() => {
                  onChange(color);
                  setHex(color);
                }}
                sx={{ width: 40, height: 40, borderRadius: 999, backgroundColor: eventTones(color, dark).accent, color: dark ? "#000" : "#fff", outline: selected ? `3px solid ${theme.m3.onSurface}` : undefined, outlineOffset: 2, "&.Mui-focusVisible": { outline: `3px solid ${theme.m3.primary}` } }}
              >
                {selected && <CheckIcon fontSize="small" />}
              </ButtonBase>
            </Tooltip>
          );
        })}
      </Box>
      <TextField
        size="small"
        label={t`Hex colour`}
        value={hex}
        onChange={(event) => {
          setHex(event.target.value);
          if (HEX_COLOR.test(event.target.value)) onChange(event.target.value.toUpperCase());
        }}
        error={!HEX_COLOR.test(hex)}
        helperText={HEX_COLOR.test(hex) ? " " : t`Use the form #RRGGBB.`}
        sx={{ mt: 2, width: 200 }}
        slotProps={{ htmlInput: { dir: "ltr", spellCheck: false } }}
      />
    </Box>
  );
}

export function ColorDialog({ name, initial, onSave, onClose }: { name: string; initial: string; onSave: (color: string) => void; onClose: () => void }) {
  const { t } = useLingui();
  const titleId = useId();
  const [color, setColor] = useState(initial);
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} maxWidth="xs" fullWidth>
      <DialogTitle id={titleId}>{t`Colour of ${name}`}</DialogTitle>
      <DialogContent>
        <ColorPicker value={color} onChange={setColor} />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>{t`Cancel`}</Button>
        <Button variant="contained" onClick={() => onSave(color)}>
          {t`Save`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The CalDAV address and user name for phones and desktop apps, with copy buttons. */
export function ConnectDeviceDialog({ davUrl, username, onClose }: { davUrl: string; username: string; onClose: () => void }) {
  const { t } = useLingui();
  const titleId = useId();
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
    } catch {
      setCopied(null);
    }
  };
  const field = (key: string, label: string, value: string) => (
    <TextField
      label={label}
      value={value}
      fullWidth
      slotProps={{
        htmlInput: { readOnly: true, dir: "ltr" },
        input: {
          endAdornment: (
            <InputAdornment position="end">
              <Tooltip title={copied === key ? t`Copied` : t`Copy`}>
                <IconButton aria-label={t`Copy ${label}`} onClick={() => void copy(key, value)} edge="end">
                  {copied === key ? <CheckIcon /> : <ContentCopyOutlinedIcon />}
                </IconButton>
              </Tooltip>
            </InputAdornment>
          ),
        },
      }}
    />
  );
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} maxWidth="sm" fullWidth>
      <DialogTitle id={titleId}>{t`Connect a device`}</DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <DialogContentText>
          {t`Add a CalDAV account in your phone's or computer's calendar app with these details and your password.`}
        </DialogContentText>
        {field(URL_FIELD, t`Server address`, davUrl)}
        {field(USER_FIELD, t`User name`, username)}
        <Typography role="status" variant="body2" color="text.secondary">
          {copied ? t`Copied to the clipboard.` : ""}
        </Typography>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} variant="contained">
          {t`Done`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Deleting a calendar, with the choice the server needs when it holds events. */
export function DeleteCalendarDialog({ name, onConfirm, onClose, error }: { name: string; onConfirm: () => void; onClose: () => void; error: string | null }) {
  const { t } = useLingui();
  const titleId = useId();
  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} maxWidth="xs" fullWidth>
      <DialogTitle id={titleId}>{t`Delete “${name}”?`}</DialogTitle>
      <DialogContent>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        )}
        <DialogContentText>{t`The calendar and all its events are deleted, here and on your devices. Nobody is notified.`}</DialogContentText>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>{t`Cancel`}</Button>
        <Button variant="contained" color="error" onClick={onConfirm} autoFocus>
          {t`Delete`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
