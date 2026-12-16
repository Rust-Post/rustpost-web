import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import TextField from "@mui/material/TextField";
import { ProblemError } from "@rustpost/jmap-client";
import { ConfirmDialog } from "@rustpost/ui";
import { useState, type FormEvent } from "react";
import { engineApi, type DomainPolicy } from "../../api/engine.ts";
import { fieldErrors } from "../../api/http.ts";
import { useAuthLost } from "../../auth/session.tsx";
import { Surface } from "../../components/Surface.tsx";
import { useLoad } from "../../components/useLoad.ts";
import { useToast } from "../../shell/toasts.tsx";
import { parseDecimal } from "../engine/document.ts";
import { engineFieldMessage, engineProblem, VALUE_REQUIRED } from "../engine/text.ts";
import { timed } from "../engine/timed.ts";

const THRESHOLD_RANGE = "threshold.range";
const BETWEEN = msg`Hold from a score between the one for Junk and the one for refusing.`;

const FOLLOW = "follow";
const ON = "on";
const OFF = "off";
const AT = "at";
const NOT_A_NUMBER = engineFieldMessage(THRESHOLD_RANGE);
/** The fields the form shows a server error at. */
const FIELDS = Object.keys({
  junkThreshold: true,
  rejectThreshold: true,
  quarantineThreshold: true,
  contentReject: true,
  allowUserPreferences: true,
});
const numeric = { dir: "ltr", inputMode: "decimal", autoComplete: "off" } as const;

const text = (value: number | undefined | null) => (value === undefined || value === null ? "" : String(value));
const choice = (value: boolean | undefined) => (value === undefined ? FOLLOW : value ? ON : OFF);
const fromChoice = (value: string) => (value === FOLLOW ? undefined : value === ON);

function PolicyForm({ domain, policy, onSaved }: { domain: string; policy: DomainPolicy; onSaved: (policy: DomainPolicy) => void }) {
  const { t, i18n } = useLingui();
  const toast = useToast();
  const authLost = useAuthLost();
  const [junk, setJunk] = useState(text(policy.junkThreshold));
  const [reject, setReject] = useState(text(policy.rejectThreshold));
  const [quarantine, setQuarantine] = useState(policy.quarantineThreshold === undefined ? FOLLOW : policy.quarantineThreshold === null ? OFF : AT);
  const [quarantineAt, setQuarantineAt] = useState(text(policy.quarantineThreshold));
  const [contentReject, setContentReject] = useState(choice(policy.contentReject));
  const [preferences, setPreferences] = useState(choice(policy.allowUserPreferences));
  const [errors, setErrors] = useState<Record<string, MessageDescriptor>>({});
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const own = Object.keys(policy).length > 0;

  const build = (): DomainPolicy | null => {
    const found: Record<string, MessageDescriptor> = {};
    const next: DomainPolicy = {};
    const number = (value: string, field: "junkThreshold" | "rejectThreshold" | "quarantineThreshold") => {
      if (!value.trim()) return;
      const parsed = parseDecimal(value);
      if (parsed === null || parsed < 0) found[field] = NOT_A_NUMBER;
      else next[field] = parsed;
    };
    number(junk, "junkThreshold");
    number(reject, "rejectThreshold");
    if (quarantine === OFF) next.quarantineThreshold = null;
    if (quarantine === AT) {
      if (!quarantineAt.trim()) found.quarantineThreshold = engineFieldMessage(VALUE_REQUIRED);
      else number(quarantineAt, "quarantineThreshold");
    }
    // Quarantine sits between Junk and refusing, where both are set here.
    const held = next.quarantineThreshold;
    if (typeof held === "number" && !found.quarantineThreshold) {
      if ((next.junkThreshold !== undefined && held < next.junkThreshold) || (next.rejectThreshold !== undefined && held > next.rejectThreshold)) {
        found.quarantineThreshold = BETWEEN;
      }
    }
    const reject_ = fromChoice(contentReject);
    if (reject_ !== undefined) next.contentReject = reject_;
    const allow = fromChoice(preferences);
    if (allow !== undefined) next.allowUserPreferences = allow;
    setErrors(found);
    return Object.keys(found).length > 0 ? null : next;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const next = build();
    if (!next) return;
    setBusy(true);
    try {
      const saved = await timed((signal) => engineApi.saveDomainPolicy(domain, next, signal));
      toast(t`Spam settings of ${domain} saved.`);
      onSaved(saved.policy);
    } catch (failure) {
      if (authLost(failure)) return;
      const found: Record<string, MessageDescriptor> = {};
      let unplaced = false;
      for (const entry of fieldErrors(failure)) {
        if (FIELDS.includes(entry.field)) found[entry.field] ??= engineFieldMessage(entry.code);
        else unplaced = true;
      }
      setErrors(found);
      if (unplaced || Object.keys(found).length === 0) setFormError(engineProblem(failure));
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    setBusy(true);
    setFormError(null);
    try {
      await timed((signal) => engineApi.deleteDomainPolicy(domain, signal));
      toast(t`${domain} follows the server's spam settings again.`);
      setResetting(false);
      onSaved({});
    } catch (failure) {
      if (!authLost(failure)) setFormError(engineProblem(failure));
      setResetting(false);
    } finally {
      setBusy(false);
    }
  };
  const helper = (field: string, fallback: string) => (errors[field] ? i18n._(errors[field]) : fallback);

  return (
    <>
      <Box component="form" onSubmit={submit} noValidate>
        <Box sx={{ display: "grid", gap: 2.5, gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" } }}>
          <TextField
            label={t`Deliver to Junk at a score of`}
            value={junk}
            onChange={(event) => setJunk(event.target.value)}
            error={Boolean(errors.junkThreshold)}
            helperText={helper("junkThreshold", t`Empty: the server's.`)}
            disabled={busy}
            slotProps={{ htmlInput: numeric }}
          />
          <TextField
            label={t`Refuse at a score of`}
            value={reject}
            onChange={(event) => setReject(event.target.value)}
            error={Boolean(errors.rejectThreshold)}
            helperText={helper("rejectThreshold", t`Empty: the server's. It must be above the score for Junk.`)}
            disabled={busy}
            slotProps={{ htmlInput: numeric }}
          />
          <TextField select label={t`Quarantine`} value={quarantine} onChange={(event) => setQuarantine(event.target.value)} disabled={busy}>
            <MenuItem value={FOLLOW}>
              <Trans>As the server</Trans>
            </MenuItem>
            <MenuItem value={OFF}>
              <Trans>No quarantine: to Junk instead</Trans>
            </MenuItem>
            <MenuItem value={AT}>
              <Trans>Hold from a score of…</Trans>
            </MenuItem>
          </TextField>
          {quarantine === AT ? (
            <TextField
              label={t`Hold in quarantine at a score of`}
              value={quarantineAt}
              onChange={(event) => setQuarantineAt(event.target.value)}
              error={Boolean(errors.quarantineThreshold)}
              helperText={helper("quarantineThreshold", t`Between the score for Junk and the one for refusing.`)}
              disabled={busy}
              slotProps={{ htmlInput: numeric }}
            />
          ) : (
            <Box />
          )}
          <TextField
            select
            label={t`Refuse mail because of its content`}
            value={contentReject}
            onChange={(event) => setContentReject(event.target.value)}
            error={Boolean(errors.contentReject)}
            helperText={helper("contentReject", t`Off is safer: such mail goes to Junk or quarantine instead.`)}
            disabled={busy}
          >
            <MenuItem value={FOLLOW}>
              <Trans>As the server</Trans>
            </MenuItem>
            <MenuItem value={ON}>
              <Trans>Yes</Trans>
            </MenuItem>
            <MenuItem value={OFF}>
              <Trans>No</Trans>
            </MenuItem>
          </TextField>
          <TextField
            select
            label={t`Users' own spam sensitivity`}
            value={preferences}
            onChange={(event) => setPreferences(event.target.value)}
            error={Boolean(errors.allowUserPreferences)}
            helperText={helper("allowUserPreferences", t`Whether users can make their filter stricter or more lenient in the webmail.`)}
            disabled={busy}
          >
            <MenuItem value={FOLLOW}>
              <Trans>As the server (allowed)</Trans>
            </MenuItem>
            <MenuItem value={ON}>
              <Trans>Allowed</Trans>
            </MenuItem>
            <MenuItem value={OFF}>
              <Trans>Not allowed</Trans>
            </MenuItem>
          </TextField>
        </Box>
        {contentReject === ON && (
          <Alert severity="warning" role="status" sx={{ mt: 2 }}>
            <Trans>Refused mail is not delivered anywhere: a good message the filter gets wrong is lost for the recipient.</Trans>
          </Alert>
        )}
        {formError && (
          <Alert severity="error" role="alert" sx={{ mt: 2 }}>
            {i18n._(formError)}
          </Alert>
        )}
        <Box sx={{ display: "flex", gap: 1, justifyContent: "flex-end", flexWrap: "wrap", mt: 2 }}>
          <Button onClick={() => setResetting(true)} disabled={busy || !own}>
            <Trans>Use the server's settings</Trans>
          </Button>
          <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
            <Trans>Save</Trans>
          </Button>
        </Box>
      </Box>
      {/* Outside the form: React lets the dialog's submit bubble through its portal. */}
      <ConfirmDialog
        open={resetting}
        title={t`Use the server's spam settings for ${domain}?`}
        confirmLabel={t`Use the server's`}
        busy={busy}
        onClose={() => setResetting(false)}
        onConfirm={() => void reset()}
      >
        <Trans>The domain's own thresholds and choices are removed.</Trans>
      </ConfirmDialog>
    </>
  );
}

/** The domain's own spam thresholds, for its admins and server admins. */
export function DomainSpamPolicy({ name }: { name: string }) {
  const { t } = useLingui();
  const policy = useLoad((signal) => engineApi.domainPolicy(name, signal), `spam-policy:${name}`);
  const unavailable = policy.error instanceof ProblemError && policy.error.code === "engine.unavailable";
  if (unavailable) return null;
  return (
    <Surface
      title={t`Spam filter`}
      description={t`What happens to mail for this domain at which score. Empty fields follow the server's settings.`}
      padded
    >
      {policy.error ? (
        <Alert
          severity="error"
          role="alert"
          action={
            <Button color="inherit" size="small" onClick={policy.reload}>
              <Trans>Try again</Trans>
            </Button>
          }
        >
          <Trans>The domain's spam settings can't be loaded.</Trans>
        </Alert>
      ) : !policy.data ? (
        <Skeleton height={44} />
      ) : (
        <PolicyForm
          key={JSON.stringify(policy.data.policy)}
          domain={name}
          policy={policy.data.policy ?? {}}
          onSaved={(saved) => policy.setData({ domain: name, policy: saved })}
        />
      )}
    </Surface>
  );
}
