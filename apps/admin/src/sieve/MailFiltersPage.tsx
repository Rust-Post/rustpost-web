import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import FormControlLabel from "@mui/material/FormControlLabel";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { MONO_STACK, PageHeader } from "@rustpost/ui";
import { useState, type FormEvent } from "react";
import { REDIRECT_POLICIES, SIEVE_LIMITS, sieveApi, type SieveSettings, type SieveSettingsPatch } from "../api/sieve.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { NotFoundPage } from "../shell/SimplePages.tsx";
import { useToast } from "../shell/toasts.tsx";
import { REDIRECT_LABELS, parseWhole, sieveErrors } from "./text.tsx";

const numeric = { dir: "ltr", inputMode: "numeric", autoComplete: "off" } as const;

type NumberField = "maxScriptBytes" | "maxScripts" | "maxRedirectsPerMessage" | "maxRedirectsPerDay";

/** The message for a number outside its range, per field. */
const RANGES: Record<NumberField, MessageDescriptor> = {
  maxScriptBytes: msg`Enter a whole number of KB from 1 to 1024.`,
  maxScripts: msg`Enter a whole number from 1 to 100.`,
  maxRedirectsPerMessage: msg`Enter a whole number from 0 to 10.`,
  maxRedirectsPerDay: msg`Enter a whole number from 0 to 10000.`,
};

/** Script sizes show in KB; a size that isn't a whole number of KB keeps two decimals. */
function kbText(bytes: number): string {
  return bytes % 1024 === 0 ? String(bytes / 1024) : (bytes / 1024).toFixed(2);
}

function texts(settings: SieveSettings): Record<NumberField, string> {
  return {
    maxScriptBytes: kbText(settings.maxScriptBytes),
    maxScripts: String(settings.maxScripts),
    maxRedirectsPerMessage: String(settings.maxRedirectsPerMessage),
    maxRedirectsPerDay: String(settings.maxRedirectsPerDay),
  };
}

function SettingsForm({ settings, onSaved }: { settings: SieveSettings; onSaved: (settings: SieveSettings) => void }) {
  const { t, i18n } = useLingui();
  const toast = useToast();
  const authLost = useAuthLost();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [vacation, setVacation] = useState(settings.vacation);
  const [manageSieve, setManageSieve] = useState(settings.manageSieve);
  const [redirect, setRedirect] = useState(settings.redirect);
  const [numbers, setNumbers] = useState(() => texts(settings));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, MessageDescriptor>>({});
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);
  const initial = texts(settings);
  const changedNumbers = (Object.keys(numbers) as NumberField[]).filter((field) => numbers[field] !== initial[field]);
  const dirty =
    enabled !== settings.enabled ||
    vacation !== settings.vacation ||
    manageSieve !== settings.manageSieve ||
    redirect !== settings.redirect ||
    changedNumbers.length > 0;
  const listener = settings.listener;

  const discard = () => {
    setEnabled(settings.enabled);
    setVacation(settings.vacation);
    setManageSieve(settings.manageSieve);
    setRedirect(settings.redirect);
    setNumbers(texts(settings));
    setErrors({});
    setFormError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const patch: SieveSettingsPatch = {};
    const found: Record<string, MessageDescriptor> = {};
    if (enabled !== settings.enabled) patch.enabled = enabled;
    if (vacation !== settings.vacation) patch.vacation = vacation;
    if (manageSieve !== settings.manageSieve) patch.manageSieve = manageSieve;
    if (redirect !== settings.redirect) patch.redirect = redirect;
    for (const field of changedNumbers) {
      const value = parseWhole(numbers[field]);
      const bytes = value === null ? null : field === "maxScriptBytes" ? value * 1024 : value;
      const { min, max } = SIEVE_LIMITS[field];
      if (bytes === null || bytes < min || bytes > max) found[field] = RANGES[field];
      else patch[field] = bytes;
    }
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) {
      document.getElementById(`sieve-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const saved = await sieveApi.updateSettings(patch);
      toast(t`Mail filter settings saved. Every server uses them within a minute.`);
      onSaved(saved);
    } catch (failure) {
      if (authLost(failure)) return;
      const result = sieveErrors(failure, RANGES);
      setErrors(result.fields);
      setFormError(result.form);
    } finally {
      setBusy(false);
    }
  };

  const numberField = (field: NumberField, label: string, help: string, unit?: string) => (
    <TextField
      id={`sieve-${field}`}
      label={label}
      value={numbers[field]}
      onChange={(event) => setNumbers((previous) => ({ ...previous, [field]: event.target.value }))}
      error={Boolean(errors[field])}
      helperText={errors[field] ? i18n._(errors[field]) : help}
      disabled={busy}
      fullWidth
      slotProps={{
        htmlInput: numeric,
        input: unit ? { endAdornment: <Typography color="text.secondary" sx={{ ml: 1 }}>{unit}</Typography> } : undefined,
      }}
    />
  );


  return (
    <Box component="form" onSubmit={submit} noValidate aria-label={t`Mail filter settings`}>
      <Surface title={t`Filters`} padded>
        <FormControlLabel
          control={<Switch checked={enabled} onChange={(_event, checked) => setEnabled(checked)} disabled={busy} />}
          label={t`Run users' filters when mail arrives`}
        />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2, maxWidth: 760 }}>
          <Trans>
            Users write filters with the rules of the webmail or with a Sieve app. They sort, flag, forward or answer
            mail as it is delivered, even when nobody is signed in.
          </Trans>
        </Typography>
        {!enabled && (
          <Alert severity="warning" role="status" sx={{ mb: 2 }}>
            <Trans>
              With filters off, all mail goes to the inbox (or Junk) and no automatic reply is sent. Every user's
              scripts are kept, and they run again when you turn filters back on.
            </Trans>
          </Alert>
        )}
        <FormControlLabel
          control={<Switch checked={vacation} onChange={(_event, checked) => setVacation(checked)} disabled={busy} />}
          label={t`Allow automatic replies (out of office)`}
        />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, maxWidth: 760 }}>
          <Trans>
            Replies go at most once per sender in each period, never to mailing lists, automated mail or junk, and never
            to people who wrote to the user only in Bcc.
          </Trans>
        </Typography>
      </Surface>

      <Surface title={t`Sieve apps (ManageSieve)`} padded>
        <FormControlLabel
          control={<Switch checked={manageSieve} onChange={(_event, checked) => setManageSieve(checked)} disabled={busy} />}
          label={t`Let users manage their filters from Sieve apps`}
        />
        <Alert severity="info" variant="outlined" role="note" sx={{ mt: 2 }}>
          {listener ? (
            <Trans>
              The address and port the service listens on are set in the [managesieve] section of rustpost.toml. This
              server listens on{" "}
              <Box component="span" dir="ltr" sx={{ fontFamily: MONO_STACK, fontWeight: 700 }}>
                {listener}
              </Box>
              .
            </Trans>
          ) : (
            <Trans>
              This server has no ManageSieve listener. Add a [managesieve] section with a listen address to rustpost.toml
              and restart it to offer the service.
            </Trans>
          )}
        </Alert>
      </Surface>

      <Surface title={t`Limits`} description={t`What one user may store.`} padded>
        <Box sx={{ display: "grid", gap: 3, gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" } }}>
          {numberField("maxScriptBytes", t`Largest script`, t`From 1 to 1024 KB. Rules made in the webmail need a few KB.`, t`KB`)}
          {numberField("maxScripts", t`Scripts per user`, t`From 1 to 100.`)}
        </Box>
      </Surface>

      <Surface title={t`Forwarding`} description={t`Filters can send a copy of incoming mail to other addresses.`} padded>
        <Box sx={{ display: "grid", gap: 3, gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" } }}>
          <TextField
            select
            id="sieve-redirect"
            label={t`Filters may forward to`}
            value={redirect}
            onChange={(event) => setRedirect(event.target.value)}
            disabled={busy}
            fullWidth
            helperText={t`Domains can make this stricter or looser on their own page.`}
          >
            {REDIRECT_POLICIES.map((policy) => (
              <MenuItem key={policy} value={policy}>
                {i18n._(REDIRECT_LABELS[policy])}
              </MenuItem>
            ))}
          </TextField>
          <Box />
          {numberField("maxRedirectsPerMessage", t`Copies per message`, t`From 0 to 10. Further forwards of the same message are ignored.`)}
          {numberField("maxRedirectsPerDay", t`Copies per user per day`, t`From 0 to 10000. Past it, mail is kept and not forwarded until the next day.`)}
        </Box>
      </Surface>

      {formError && (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          {i18n._(formError)}
        </Alert>
      )}
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", justifyContent: "flex-end" }}>
        <Button onClick={discard} disabled={busy || !dirty}>
          <Trans>Discard changes</Trans>
        </Button>
        <Button type="submit" variant="contained" disabled={busy || !dirty} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          <Trans>Save changes</Trans>
        </Button>
      </Box>
    </Box>
  );
}

/** Server-wide defaults of users' mail filters (docs/sieve.md 6.2). Server admins only. */
export function MailFiltersPage() {
  const { t } = useLingui();
  const { can } = useSession();
  const settings = useLoad((signal) => (can.serverAdmin ? sieveApi.settings(signal) : Promise.resolve(null)), "sieve-settings");
  if (!can.serverAdmin) return <NotFoundPage />;
  return (
    <>
      <PageHeader
        title={t`Mail filters`}
        description={t`The rules users set for their incoming mail, and their automatic replies. Domains can override some of these values. Changes apply right away, without a restart.`}
      />
      {settings.error ? (
        <LoadError error={settings.error} onRetry={settings.reload} />
      ) : !settings.data ? (
        <Surface padded>
          <Skeleton height={44} />
          <Skeleton height={44} />
          <Skeleton height={44} />
        </Surface>
      ) : (
        // A new key after each save, so the form starts again from what was saved.
        <SettingsForm key={JSON.stringify(settings.data)} settings={settings.data} onSaved={settings.setData} />
      )}
    </>
  );
}
