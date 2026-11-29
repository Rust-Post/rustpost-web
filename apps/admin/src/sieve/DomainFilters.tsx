import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import CircularProgress from "@mui/material/CircularProgress";
import FormControlLabel from "@mui/material/FormControlLabel";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useState, type FormEvent } from "react";
import {
  REDIRECT_POLICIES,
  SIEVE_LIMITS,
  sieveApi,
  type DomainSieveSettings,
  type DomainSieveSettingsPatch,
  type SieveSettings,
} from "../api/sieve.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { formatNumber } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useToast } from "../shell/toasts.tsx";
import { parseWhole, redirectLabel, sieveErrors } from "./text.tsx";

const DEFAULT = "default";
const ON = "on";
const OFF = "off";
const RANGE = { maxRedirectsPerDay: msg`Enter a whole number from 0 to 10000.` } satisfies Record<string, MessageDescriptor>;

const toChoice = (value: boolean | null) => (value === null ? DEFAULT : value ? ON : OFF);
const fromChoice = (choice: string) => (choice === DEFAULT ? null : choice === ON);

function OverridesForm({
  domain,
  server,
  onSaved,
}: {
  domain: DomainSieveSettings;
  server: SieveSettings | null;
  onSaved: (settings: DomainSieveSettings) => void;
}) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const toast = useToast();
  const authLost = useAuthLost();
  const [enabled, setEnabled] = useState(toChoice(domain.enabled));
  const [vacation, setVacation] = useState(toChoice(domain.vacation));
  const [redirect, setRedirect] = useState<string>(domain.redirect ?? DEFAULT);
  const [useDefaultDaily, setUseDefaultDaily] = useState(domain.maxRedirectsPerDay === null);
  const [daily, setDaily] = useState(String(domain.maxRedirectsPerDay ?? domain.effective.maxRedirectsPerDay));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, MessageDescriptor>>({});
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);
  const name = domain.domain;

  const onOff = (value: boolean) => (value ? t`On` : t`Off`);
  /** "Server default (On)"; without the server's settings, just "Server default". */
  const serverDefault = (value: string | null) => (value === null ? t`Server default` : t`Server default (${value})`);

  const dailyValue = useDefaultDaily ? null : parseWhole(daily);
  const serverDaily = server ? formatNumber(server.maxRedirectsPerDay, intl) : "";
  const patch: DomainSieveSettingsPatch = {};
  if (fromChoice(enabled) !== domain.enabled) patch.enabled = fromChoice(enabled);
  if (fromChoice(vacation) !== domain.vacation) patch.vacation = fromChoice(vacation);
  if ((redirect === DEFAULT ? null : redirect) !== domain.redirect) patch.redirect = redirect === DEFAULT ? null : redirect;
  if (useDefaultDaily ? domain.maxRedirectsPerDay !== null : daily !== String(domain.maxRedirectsPerDay ?? "")) patch.maxRedirectsPerDay = dailyValue;
  const dirty = Object.keys(patch).length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!useDefaultDaily && (dailyValue === null || dailyValue > SIEVE_LIMITS.maxRedirectsPerDay.max)) {
      setErrors({ maxRedirectsPerDay: RANGE.maxRedirectsPerDay });
      document.getElementById(`domain-sieve-daily-${name}`)?.focus();
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const saved = await sieveApi.updateDomain(name, patch);
      toast(t`Mail filter settings of ${name} saved.`);
      onSaved(saved);
    } catch (failure) {
      if (authLost(failure)) return;
      const result = sieveErrors(failure, RANGE);
      setErrors(result.fields);
      setFormError(result.form);
    } finally {
      setBusy(false);
    }
  };

  const onOffSelect = (label: string, value: string, onChange: (value: string) => void, serverValue: boolean | null, help: string) => (
    <TextField select label={label} value={value} onChange={(event) => onChange(event.target.value)} disabled={busy} fullWidth helperText={help}>
      <MenuItem value={DEFAULT}>{serverDefault(serverValue === null ? null : onOff(serverValue))}</MenuItem>
      <MenuItem value={ON}>{t`On`}</MenuItem>
      <MenuItem value={OFF}>{t`Off`}</MenuItem>
    </TextField>
  );

  return (
    <Box component="form" onSubmit={submit} noValidate aria-label={t`Mail filters of ${name}`}>
      <Box sx={{ display: "grid", gap: 3, gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" } }}>
        {onOffSelect(t`Filters`, enabled, setEnabled, server?.enabled ?? null, t`Whether users' filters run when mail arrives.`)}
        {onOffSelect(t`Automatic replies`, vacation, setVacation, server?.vacation ?? null, t`Out of office and replies sent by filters.`)}
        <TextField
          select
          label={t`Filters may forward to`}
          value={redirect}
          onChange={(event) => setRedirect(event.target.value)}
          disabled={busy}
          fullWidth
          helperText={t`Where users of ${name} may send copies of their mail.`}
        >
          <MenuItem value={DEFAULT}>{serverDefault(server ? redirectLabel(server.redirect, i18n) : null)}</MenuItem>
          {REDIRECT_POLICIES.map((policy) => (
            <MenuItem key={policy} value={policy}>
              {redirectLabel(policy, i18n)}
            </MenuItem>
          ))}
        </TextField>
        <Box>
          <TextField
            id={`domain-sieve-daily-${name}`}
            label={t`Copies per user per day`}
            value={useDefaultDaily ? String(server?.maxRedirectsPerDay ?? domain.effective.maxRedirectsPerDay) : daily}
            onChange={(event) => setDaily(event.target.value)}
            disabled={busy || useDefaultDaily}
            error={Boolean(errors.maxRedirectsPerDay)}
            helperText={errors.maxRedirectsPerDay ? i18n._(errors.maxRedirectsPerDay) : t`From 0 to 10000.`}
            fullWidth
            slotProps={{ htmlInput: { dir: "ltr", inputMode: "numeric", autoComplete: "off" } }}
          />
          <FormControlLabel
            control={
              <Checkbox
                checked={useDefaultDaily}
                disabled={busy}
                onChange={(_event, checked) => {
                  setUseDefaultDaily(checked);
                  if (!checked) setDaily(String(domain.effective.maxRedirectsPerDay));
                }}
              />
            }
            label={serverDaily ? t`Use server default (${serverDaily})` : t`Use server default`}
          />
        </Box>
      </Box>
      {formError && (
        <Alert severity="error" role="alert" sx={{ mt: 2 }}>
          {i18n._(formError)}
        </Alert>
      )}
      <Box sx={{ display: "flex", justifyContent: "flex-end", mt: 2 }}>
        <Button type="submit" variant="contained" disabled={busy || !dirty} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          <Trans>Save mail filter settings</Trans>
        </Button>
      </Box>
    </Box>
  );
}

/** What applies to the domain, for admins who may not change it. */
function EffectiveList({ domain }: { domain: DomainSieveSettings }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const { effective } = domain;
  const source = (override: unknown) => (override === null ? t`server default` : t`set for this domain`);
  const rows: [string, string, unknown][] = [
    [t`Filters`, effective.enabled ? t`On` : t`Off`, domain.enabled],
    [t`Automatic replies`, effective.vacation ? t`On` : t`Off`, domain.vacation],
    [t`Filters may forward to`, redirectLabel(effective.redirect, i18n), domain.redirect],
    [t`Copies per user per day`, formatNumber(effective.maxRedirectsPerDay, intl), domain.maxRedirectsPerDay],
  ];
  return (
    <>
      <Box component="dl" sx={{ display: "grid", gridTemplateColumns: "minmax(0, auto) minmax(0, 1fr)", columnGap: 3, rowGap: 1, m: 0 }}>
        {rows.map(([label, value, override]) => (
          <Box key={label} sx={{ display: "contents" }}>
            <Typography component="dt" variant="body2" color="text.secondary">
              {label}
            </Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0 }}>
              {value}{" "}
              <Typography component="span" variant="body2" color="text.secondary">
                ({source(override)})
              </Typography>
            </Typography>
          </Box>
        ))}
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
        <Trans>Only a server administrator can change these.</Trans>
      </Typography>
    </>
  );
}

/** The "Mail filters" card of a domain page: overrides of the server defaults. */
export function DomainFilters({ name }: { name: string }) {
  const { t } = useLingui();
  const { can } = useSession();
  const domain = useLoad((signal) => sieveApi.domain(name, signal), `domain-sieve:${name}`);
  // Server admins also see the server values the defaults stand for.
  const server = useLoad((signal) => (can.serverAdmin ? sieveApi.settings(signal) : Promise.resolve(null)), `sieve-settings:${can.serverAdmin}`);

  return (
    <Surface
      title={t`Mail filters`}
      description={t`Filters and automatic replies of this domain's users. Each value can follow the server's default or be set here.`}
      padded
    >
      {domain.error ? (
        <LoadError error={domain.error} onRetry={domain.reload} />
      ) : !domain.data || (can.serverAdmin && server.loading && !server.data) ? (
        <Box role="status" aria-label={t`Loading mail filter settings…`}>
          <Skeleton height={56} />
          <Skeleton height={56} />
        </Box>
      ) : can.serverAdmin ? (
        <OverridesForm key={JSON.stringify(domain.data)} domain={domain.data} server={server.data} onSaved={domain.setData} />
      ) : (
        <EffectiveList domain={domain.data} />
      )}
    </Surface>
  );
}
