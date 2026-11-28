import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import Skeleton from "@mui/material/Skeleton";
import Switch from "@mui/material/Switch";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { MONO_STACK } from "@rustpost/ui";
import { useState, type FormEvent } from "react";
import { antispamApi, type AntispamSettings, type AntispamSettingsPatch } from "../api/antispam.ts";
import { useAuthLost } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { hideBelow, visuallyHidden } from "../components/styles.ts";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { useToast } from "../shell/toasts.tsx";
import { SIGNALS, UNKNOWN_SIGNAL, antispamErrors, numberText, parseNumber } from "./text.tsx";

const NOT_A_NUMBER = msg`Enter a number, such as 5 or 2.5.`;
const numeric = { dir: "ltr", inputMode: "decimal", autoComplete: "off" } as const;

function SettingsForm({ settings, onSaved }: { settings: AntispamSettings; onSaved: (settings: AntispamSettings) => void }) {
  const { t, i18n } = useLingui();
  const toast = useToast();
  const authLost = useAuthLost();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [junk, setJunk] = useState(numberText(settings.junkThreshold));
  const [reject, setReject] = useState(numberText(settings.rejectThreshold));
  const [weights, setWeights] = useState<Record<string, string>>(() =>
    Object.fromEntries(settings.signals.map((signal) => [signal.name, numberText(signal.weight)])),
  );
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, MessageDescriptor>>({});
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);

  const changedWeights = settings.signals.filter((signal) => weights[signal.name] !== numberText(signal.weight));
  const dirty =
    enabled !== settings.enabled ||
    junk !== numberText(settings.junkThreshold) ||
    reject !== numberText(settings.rejectThreshold) ||
    changedWeights.length > 0;
  const allDefault = settings.signals.every((signal) => weights[signal.name] === numberText(signal.default));

  const discard = () => {
    setEnabled(settings.enabled);
    setJunk(numberText(settings.junkThreshold));
    setReject(numberText(settings.rejectThreshold));
    setWeights(Object.fromEntries(settings.signals.map((signal) => [signal.name, numberText(signal.weight)])));
    setErrors({});
    setFormError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: Record<string, MessageDescriptor> = {};
    const patch: AntispamSettingsPatch = {};
    if (enabled !== settings.enabled) patch.enabled = enabled;
    const threshold = (text: string, current: number, field: "junkThreshold" | "rejectThreshold") => {
      if (text === numberText(current)) return;
      const value = parseNumber(text);
      if (value === null) found[field] = NOT_A_NUMBER;
      else patch[field] = value;
    };
    threshold(junk, settings.junkThreshold, "junkThreshold");
    threshold(reject, settings.rejectThreshold, "rejectThreshold");
    for (const signal of changedWeights) {
      const value = parseNumber(weights[signal.name] ?? "");
      if (value === null) found[`weights.${signal.name}`] = NOT_A_NUMBER;
      // null asks the server for the built-in default.
      else (patch.weights ??= {})[signal.name] = value === signal.default ? null : value;
    }
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      const saved = await antispamApi.updateSettings(patch);
      toast(t`Antispam settings saved. They apply from now on.`);
      onSaved(saved);
    } catch (failure) {
      if (authLost(failure)) return;
      const result = antispamErrors(failure, (field) => /^(junkThreshold|rejectThreshold|weights\.\w+)$/.test(field));
      setErrors(result.fields);
      setFormError(result.form);
    } finally {
      setBusy(false);
    }
  };

  const helper = (error: MessageDescriptor | undefined, fallback: string) => (error ? i18n._(error) : fallback);

  return (
    <Box component="form" onSubmit={submit} noValidate>
      {settings.source === "file" && (
        <Alert severity="info" variant="outlined" role="note" sx={{ mb: 3 }}>
          <Trans>
            These values come from the server's configuration file. The first time you save anything in Antispam, they
            are copied to the database, where every server of a cluster reads them, and the [antispam] section of the
            file is no longer used.
          </Trans>
        </Alert>
      )}
      <Surface title={t`Filtering`} padded>
        <FormControlLabel
          control={<Switch checked={enabled} onChange={(_event, checked) => setEnabled(checked)} disabled={busy} />}
          label={t`Verify and filter the mail this server receives`}
        />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1, maxWidth: 760 }}>
          <Trans>
            Every message from another server is checked against the sender's SPF, DKIM and DMARC records, the
            blocklists and your lists of senders, and gets a score. Mail your own users send is never filtered.
          </Trans>
        </Typography>
        {!enabled && (
          <Alert severity="warning" role="status" sx={{ mt: 2 }}>
            <Trans>
              With the filter off, all mail for your users is delivered to their inbox: nothing is verified, scored,
              sent to Junk or refused, and the blocklists and sender lists are not used.
            </Trans>
          </Alert>
        )}
      </Surface>

      <Surface
        title={t`Thresholds`}
        description={t`Each signal that applies to a message adds its weight to the message's score. These two numbers say what happens at which score.`}
        padded
      >
        <Box sx={{ display: "grid", gap: 3, gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" } }}>
          <TextField
            label={t`Deliver to Junk at a score of`}
            value={junk}
            onChange={(event) => setJunk(event.target.value)}
            error={Boolean(errors.junkThreshold)}
            helperText={helper(
              errors.junkThreshold,
              t`A message that reaches this score is accepted and delivered to the recipient's Junk folder instead of the inbox. Lower it to catch more spam, raise it if good mail lands in Junk.`,
            )}
            disabled={busy}
            fullWidth
            slotProps={{ htmlInput: numeric }}
          />
          <TextField
            label={t`Refuse at a score of`}
            value={reject}
            onChange={(event) => setReject(event.target.value)}
            error={Boolean(errors.rejectThreshold)}
            helperText={helper(
              errors.rejectThreshold,
              t`A message that reaches this score is refused: nothing is delivered and the sending server is told so, which lets a real sender find out. It can't be lower than the score for Junk.`,
            )}
            disabled={busy}
            fullWidth
            slotProps={{ htmlInput: numeric }}
          />
        </Box>
      </Surface>

      <Surface
        title={t`Signals`}
        description={t`What counts against a message, and how much. A weight of 0 turns a signal off. The names are the ones the X-Spam-Status header of each message lists.`}
        actions={
          <Button
            variant="outlined"
            startIcon={<RestartAltIcon />}
            disabled={busy || allDefault}
            onClick={() => setWeights(Object.fromEntries(settings.signals.map((signal) => [signal.name, numberText(signal.default)])))}
          >
            <Trans>Reset all to default</Trans>
          </Button>
        }
      >
        <TableContainer>
          <Table aria-label={t`Signals`}>
            <TableHead>
              <TableRow>
                <TableCell>
                  <Trans>Signal</Trans>
                </TableCell>
                <TableCell sx={{ width: 132 }}>
                  <Trans>Weight</Trans>
                </TableCell>
                <TableCell sx={hideBelow("sm")}>
                  <Trans>Default</Trans>
                </TableCell>
                <TableCell align="right">
                  <Box component="span" sx={visuallyHidden}>
                    <Trans>Actions</Trans>
                  </Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {settings.signals.map((signal) => {
                const fieldKey = `weights.${signal.name}`;
                const value = weights[signal.name] ?? "";
                const standard = numberText(signal.default);
                return (
                  <TableRow key={signal.name}>
                    <TableCell sx={{ verticalAlign: "top" }}>
                      <Typography component="span" dir="ltr" sx={{ display: "block", fontFamily: MONO_STACK, fontWeight: 700, fontSize: 14, overflowWrap: "anywhere" }}>
                        {signal.name}
                      </Typography>
                      <Typography component="span" variant="body2" color="text.secondary" sx={{ display: "block" }}>
                        {i18n._(SIGNALS[signal.name] ?? UNKNOWN_SIGNAL)}
                      </Typography>
                    </TableCell>
                    <TableCell sx={{ verticalAlign: "top" }}>
                      <TextField
                        size="small"
                        value={value}
                        onChange={(event) => setWeights((previous) => ({ ...previous, [signal.name]: event.target.value }))}
                        error={Boolean(errors[fieldKey])}
                        helperText={errors[fieldKey] ? i18n._(errors[fieldKey]) : undefined}
                        disabled={busy}
                        sx={{ width: 108 }}
                        slotProps={{ htmlInput: { ...numeric, "aria-label": t`Weight of ${signal.name}` } }}
                      />
                    </TableCell>
                    <TableCell sx={{ ...hideBelow("sm"), verticalAlign: "top", pt: 3 }}>
                      <span dir="ltr">{standard}</span>
                    </TableCell>
                    <TableCell align="right" sx={{ verticalAlign: "top", py: 1.5 }}>
                      <Tooltip title={t`Reset ${signal.name} to its default, ${standard}`}>
                        <span>
                          <IconButton
                            aria-label={t`Reset ${signal.name} to its default, ${standard}`}
                            disabled={busy || value === standard}
                            onClick={() => setWeights((previous) => ({ ...previous, [signal.name]: standard }))}
                          >
                            <RestartAltIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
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

/** The switch, the two thresholds and the weight of every signal. */
export function GeneralPanel() {
  const settings = useLoad((signal) => antispamApi.settings(signal), "antispam-settings");
  if (settings.error) return <LoadError error={settings.error} onRetry={settings.reload} />;
  if (!settings.data) {
    return (
      <Surface padded>
        <Skeleton height={44} />
        <Skeleton height={44} />
        <Skeleton height={44} />
      </Surface>
    );
  }
  // A new key after each save, so the form starts again from what was saved.
  return <SettingsForm key={JSON.stringify(settings.data)} settings={settings.data} onSaved={settings.setData} />;
}
