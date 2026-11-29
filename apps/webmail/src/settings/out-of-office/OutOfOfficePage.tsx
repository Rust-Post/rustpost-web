import { useLingui } from "@lingui/react/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import CircularProgress from "@mui/material/CircularProgress";
import FormControlLabel from "@mui/material/FormControlLabel";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { accountCapability, RUSTPOST_SIEVE_CAPABILITY, type RustPostSieveCapability, type VacationResponse } from "@rustpost/jmap-client";
import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { useCalendarPrefs } from "../../calendar/locale.ts";
import { toInstant, toLocal } from "../../calendar/time.ts";
import { useToast } from "../../shell/toasts.tsx";
import type { SettingsPageProps } from "../pages.ts";
import { Section } from "../Section.tsx";
import { useJmapSession } from "../session.ts";
import { useOutOfOffice } from "./hooks.ts";
import { EMPTY_VACATION, type VacationPatch } from "./vacation.ts";

const MAX_SUBJECT = 255;
/** JMAP UTCDate without fractions: `2026-12-20T00:00:00Z`. */
const MILLISECONDS = /\.\d{3}(?=Z$)/;
const MAX_BODY_BYTES = 16 * 1024;

interface Form {
  isEnabled: boolean;
  period: boolean;
  /** `YYYY-MM-DDTHH:MM` in the user's zone, as `<input type="datetime-local">` has it. */
  from: string;
  to: string;
  subject: string;
  body: string;
  interval: string;
}

type FormError = "from" | "to" | "order" | "subject" | "body" | "interval";

function toForm(value: VacationResponse, zone: string): Form {
  const local = (iso: string | null) => (iso ? toLocal(Date.parse(iso), zone).slice(0, 16) : "");
  return {
    isEnabled: value.isEnabled,
    period: Boolean(value.fromDate || value.toDate),
    from: local(value.fromDate),
    to: local(value.toDate),
    subject: value.subject ?? "",
    body: value.textBody ?? "",
    interval: String(value.replyIntervalDays ?? 7),
  };
}

function utc(local: string, zone: string): string | null {
  if (!local) return null;
  return new Date(toInstant(`${local}:00`, zone)).toISOString().replace(MILLISECONDS, "");
}

/** Settings → Out of office (sieve.md 7.7). */
export default function OutOfOfficePage({ setDirty }: SettingsPageProps) {
  const { t } = useLingui();
  const toast = useToast();
  const prefs = useCalendarPrefs();
  const session = useJmapSession();
  const { store, state } = useOutOfOffice();
  const policy = session ? accountCapability<RustPostSieveCapability>(session, RUSTPOST_SIEVE_CAPABILITY) : undefined;
  const minDays = policy?.minReplyIntervalDays ?? 1;
  const maxDays = policy?.maxReplyIntervalDays ?? 30;
  const readOnly = policy?.suspended ?? false;
  const saved = useMemo(() => toForm(state.value ?? EMPTY_VACATION, prefs.zone), [state.value, prefs.zone]);
  const [form, setForm] = useState<Form | null>(null);
  const [errors, setErrors] = useState<FormError[]>([]);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const ids = { from: useId(), to: useId(), subject: useId(), body: useId(), interval: useId(), period: useId(), replies: useId() };
  const current = form ?? saved;
  const dirty = form !== null && JSON.stringify(form) !== JSON.stringify(saved);

  useEffect(() => setDirty(dirty), [dirty, setDirty]);

  const change = (patch: Partial<Form>) => {
    setForm({ ...current, ...patch });
    setFailure(null);
  };

  const validate = (value: Form): FormError[] => {
    const found: FormError[] = [];
    if (value.period) {
      if (!value.from && !value.to) found.push("from");
      if (value.from && value.to && utc(value.to, prefs.zone)! <= utc(value.from, prefs.zone)!) found.push("order");
    }
    if (value.subject.length > MAX_SUBJECT || /[\r\n]/.test(value.subject)) found.push("subject");
    if (new TextEncoder().encode(value.body).length > MAX_BODY_BYTES) found.push("body");
    const interval = Number(value.interval);
    if (!Number.isInteger(interval) || interval < minDays || interval > maxDays) found.push("interval");
    return found;
  };

  const fieldOf: Record<FormError, string> = { from: ids.from, to: ids.to, order: ids.to, subject: ids.subject, body: ids.body, interval: ids.interval };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found = validate(current);
    setErrors(found);
    if (found.length > 0) {
      document.getElementById(fieldOf[found[0]!])?.focus();
      return;
    }
    const patch: VacationPatch = {
      isEnabled: current.isEnabled,
      fromDate: current.period ? utc(current.from, prefs.zone) : null,
      toDate: current.period ? utc(current.to, prefs.zone) : null,
      subject: current.subject.trim() ? current.subject : null,
      textBody: current.body.trim() ? current.body : null,
      replyIntervalDays: Number(current.interval),
    };
    setSaving(true);
    try {
      const result = await store.save(patch);
      if (!result.ok) {
        const property = result.error.properties?.[0];
        if (result.error.type === "forbidden") setFailure(t`Your automatic replies are paused by an administrator.`);
        else if (property === "toDate") setErrors(["order"]);
        else if (property === "subject" || property === "textBody" || property === "replyIntervalDays") setErrors([property === "textBody" ? "body" : property === "replyIntervalDays" ? "interval" : "subject"]);
        else setFailure(t`Your automatic replies could not be saved. Try again.`);
        return;
      }
      setForm(null);
      setErrors([]);
      toast(current.isEnabled ? t`Automatic replies saved and turned on` : t`Automatic replies saved`);
    } catch (error) {
      void error;
      setFailure(t`Your automatic replies could not be saved. Try again.`);
    } finally {
      setSaving(false);
    }
  };

  if (state.status === "idle" || state.status === "loading") return <CircularProgress size={24} aria-label={t`Loading`} />;
  if (state.status === "error") return <Alert severity="error">{t`Your automatic replies could not be loaded.`}</Alert>;

  const has = (error: FormError) => errors.includes(error);
  const errorText = (error: FormError, text: string) =>
    has(error) ? (
      <Box component="span" id={`${fieldOf[error]}-error`} role="alert">
        {text}
      </Box>
    ) : undefined;
  const zone = prefs.zone;
  const disabled = readOnly || !current.isEnabled;

  return (
    <Box component="form" noValidate onSubmit={(event) => void submit(event)} sx={{ maxWidth: 720 }}>
      {readOnly && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {policy?.suspendReason ? t`An administrator paused your filters and automatic replies: ${policy.suspendReason}` : t`An administrator paused your filters and automatic replies.`}
        </Alert>
      )}
      <Section title={t`Automatic replies`} id={ids.replies} description={t`Reply to people who write to you while you are away.`}>
        <FormControlLabel control={<Switch checked={current.isEnabled} onChange={(event) => change({ isEnabled: event.target.checked })} disabled={readOnly} />} label={t`Send automatic replies`} />
      </Section>
      <Section title={t`When`} id={ids.period}>
        <FormControlLabel control={<Checkbox checked={current.period} onChange={(event) => change({ period: event.target.checked })} disabled={disabled} />} label={t`Only during this period`} />
        {current.period && (
          <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", mt: 1 }}>
            <TextField id={ids.from}
              type="datetime-local"
              label={t`Start`}
              value={current.from}
              onChange={(event) => change({ from: event.target.value })}
              disabled={disabled}
              error={has("from")}
              helperText={errorText("from", t`Enter a start or an end.`)}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { "aria-describedby": has("from") ? `${ids.from}-error` : undefined } }}
              sx={{ minWidth: 240 }}
            />
            <TextField id={ids.to}
              type="datetime-local"
              label={t`End`}
              value={current.to}
              onChange={(event) => change({ to: event.target.value })}
              disabled={disabled}
              error={has("order")}
              helperText={errorText("order", t`The end must be after the start.`)}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { "aria-describedby": has("order") ? `${ids.to}-error` : undefined } }}
              sx={{ minWidth: 240 }}
            />
            <Typography variant="body2" color="text.secondary" sx={{ width: "100%" }}>
              {t`Times are in ${zone}.`}
            </Typography>
          </Box>
        )}
      </Section>
      <Section title={t`Reply`} id={`${ids.subject}-section`}>
        <TextField id={ids.subject}
          fullWidth
          label={t`Subject`}
          placeholder={t`Auto: original subject`}
          value={current.subject}
          onChange={(event) => change({ subject: event.target.value })}
          disabled={disabled}
          error={has("subject")}
          helperText={errorText("subject", t`Use at most 255 characters on one line.`)}
          slotProps={{ inputLabel: { shrink: true }, htmlInput: { maxLength: MAX_SUBJECT } }}
          sx={{ mb: 2 }}
        />
        <TextField id={ids.body}
          fullWidth
          multiline
          minRows={6}
          label={t`Message`}
          placeholder={t`I am away and will read your message when I return.`}
          value={current.body}
          onChange={(event) => change({ body: event.target.value })}
          disabled={disabled}
          error={has("body")}
          helperText={errorText("body", t`The message is too long.`)}
          slotProps={{ inputLabel: { shrink: true }, htmlInput: { dir: "auto" } }}
        />
      </Section>
      <Section title={t`Repeat replies`} id={`${ids.interval}-section`}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
          <Typography component="label" htmlFor={ids.interval}>
            {t`Reply to each sender once every`}
          </Typography>
          <TextField id={ids.interval}
            size="small"
            type="number"
            value={current.interval}
            onChange={(event) => change({ interval: event.target.value })}
            disabled={disabled}
            error={has("interval")}
            slotProps={{ htmlInput: { min: minDays, max: maxDays, "aria-describedby": `${ids.interval}-unit`, inputMode: "numeric" } }}
            sx={{ width: 96 }}
          />
          <Typography id={`${ids.interval}-unit`}>{t`days`}</Typography>
        </Box>
        {has("interval") && (
          <Typography variant="body2" color="error" role="alert" sx={{ mt: 0.5 }}>
            {t`Enter a number of days from ${minDays} to ${maxDays}.`}
          </Typography>
        )}
      </Section>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
        {t`Replies are not sent to mailing lists, automated mail, messages in Junk, or people who wrote to you only in Bcc.`}
      </Typography>
      {failure && (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          {failure}
        </Alert>
      )}
      <Box sx={{ display: "flex", gap: 1 }}>
        <Button type="submit" variant="contained" disabled={readOnly || saving || !dirty}>
          {saving ? t`Saving…` : t`Save`}
        </Button>
        <Button
          onClick={() => {
            setForm(null);
            setErrors([]);
            setFailure(null);
          }}
          disabled={!dirty || saving}
        >
          {t`Discard changes`}
        </Button>
      </Box>
    </Box>
  );
}
