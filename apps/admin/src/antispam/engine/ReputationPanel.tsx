import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import SearchIcon from "@mui/icons-material/Search";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { ConfirmDialog, MONO_STACK } from "@rustpost/ui";
import { useRef, useState, type FormEvent } from "react";
import { engineApi, type ReputationKind, type SenderReputation } from "../../api/engine.ts";
import { fieldErrors } from "../../api/http.ts";
import { useAuthLost } from "../../auth/session.tsx";
import { LoadError } from "../../components/LoadError.tsx";
import { hideBelow } from "../../components/styles.ts";
import { Surface } from "../../components/Surface.tsx";
import { useLoad } from "../../components/useLoad.ts";
import { formatDateTime, formatNumber } from "../../format.ts";
import { useLocale } from "../../i18n/i18n.tsx";
import { useToast } from "../../shell/toasts.tsx";
import { useEngine } from "./EngineContext.tsx";
import { EngineSection } from "./EngineSection.tsx";
import { EngineNumberField, EngineSwitch, FieldGrid } from "./fields.tsx";
import { engineFieldMessage, engineProblem, VALUE_REQUIRED } from "./text.ts";
import { timed } from "./timed.ts";

function Campaigns() {
  const { t } = useLingui();
  const { intl } = useLocale();
  const [order, setOrder] = useState<"sightings" | "reports">("sightings");
  const campaigns = useLoad((signal) => engineApi.campaigns(20, order, signal), `campaigns:${order}`);
  const n = (value: number) => formatNumber(value, intl);
  return (
    <Surface
      title={t`Repeated messages`}
      description={t`Messages that arrive many times with nearly the same text, by fingerprint. Repetition alone is not spam: only users' reports give a campaign a score. No text or address is stored.`}
      actions={
        <TextField
          select
          size="small"
          label={t`Order by`}
          value={order}
          onChange={(event) => setOrder(event.target.value as "sightings" | "reports")}
          sx={{ minWidth: 180 }}
        >
          <MenuItem value="sightings">
            <Trans>Times seen</Trans>
          </MenuItem>
          <MenuItem value="reports">
            <Trans>Reports</Trans>
          </MenuItem>
        </TextField>
      }
    >
      {campaigns.error ? (
        <Box sx={{ px: { xs: 2, sm: 3 } }}>
          <LoadError error={campaigns.error} onRetry={campaigns.reload} />
        </Box>
      ) : !campaigns.data ? (
        <Box sx={{ px: { xs: 2, sm: 3 }, pb: 2 }}>
          <Skeleton height={40} />
        </Box>
      ) : campaigns.data.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ px: { xs: 2, sm: 3 }, pb: 2.5 }}>
          <Trans>No repeated message has been seen yet.</Trans>
        </Typography>
      ) : (
        <TableContainer>
          <Table size="small" aria-label={t`Repeated messages`}>
            <TableHead>
              <TableRow>
                <TableCell>
                  <Trans>Fingerprint</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>Seen</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>Senders</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>Spam reports</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>Good reports</Trans>
                </TableCell>
                <TableCell sx={hideBelow("md")}>
                  <Trans>Last seen</Trans>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {campaigns.data.map((campaign) => (
                <TableRow key={campaign.fingerprint}>
                  <TableCell>
                    <Box component="span" dir="ltr" sx={{ fontFamily: MONO_STACK, fontSize: 13 }}>
                      {campaign.fingerprint}
                    </Box>
                    {campaign.burstDay && (
                      <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                        <Trans>
                          {n(campaign.burstSenders)} unauthenticated senders on {campaign.burstDay}
                        </Trans>
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell align="right">{n(campaign.sightings)}</TableCell>
                  <TableCell align="right">{n(campaign.senders)}</TableCell>
                  <TableCell align="right">{n(campaign.spamReports)}</TableCell>
                  <TableCell align="right">{n(campaign.hamReports)}</TableCell>
                  <TableCell sx={hideBelow("md")}>{formatDateTime(campaign.lastSeen, intl)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Surface>
  );
}

function ReputationLookup() {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const toast = useToast();
  const authLost = useAuthLost();
  const [kind, setKind] = useState<ReputationKind>("address");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SenderReputation | null>(null);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [resetting, setResetting] = useState(false);
  // The sender the dialog was opened for: a lookup that answers while it
  // is open changes what the page shows, never what the dialog resets.
  const [resetTarget, setResetTarget] = useState<{ kind: ReputationKind; key: string } | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<MessageDescriptor | null>(null);
  // Only the latest lookup's answer is shown.
  const generation = useRef(0);

  /** Looks `value` up; only the latest lookup's answer is shown. */
  const show = async (lookupKind: ReputationKind, value: string) => {
    const mine = ++generation.current;
    setBusy(true);
    setError(null);
    try {
      const answer = await timed((signal) => engineApi.reputation(lookupKind, value, signal));
      if (mine === generation.current) setResult(answer);
    } catch (failure) {
      if (authLost(failure) || mine !== generation.current) return;
      const field = fieldErrors(failure)[0];
      setResult(null);
      setError(field ? engineFieldMessage(field.code) : engineProblem(failure));
    } finally {
      if (mine === generation.current) setBusy(false);
    }
  };
  const lookup = (event: FormEvent) => {
    event.preventDefault();
    const value = key.trim();
    if (!value) {
      setError(engineFieldMessage(VALUE_REQUIRED));
      return;
    }
    void show(kind, value);
  };
  const reset = async () => {
    const target = resetTarget;
    if (!target) return;
    setResetBusy(true);
    setResetError(null);
    try {
      const { removed } = await timed((signal) => engineApi.resetReputation(target.kind, target.key, signal));
      toast(t`Reputation of ${target.key} reset (${removed} counters removed).`);
      setResetting(false);
      // Show the sender that was reset, whatever the field holds now.
      await show(target.kind, target.key);
    } catch (failure) {
      if (!authLost(failure)) setResetError(engineProblem(failure));
    } finally {
      setResetBusy(false);
    }
  };
  const n = (value: number) => formatNumber(Math.round(value * 10) / 10, intl);
  return (
    <Surface
      title={t`Look a sender up`}
      description={t`What users' reports and administrators' training taught the filter about a sender, per organization. An address or domain counts only for mail that proves it comes from there.`}
      padded
    >
      <Box component="form" onSubmit={lookup} noValidate sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "flex-start" }}>
        <TextField select label={t`Kind`} value={kind} onChange={(event) => setKind(event.target.value as ReputationKind)} sx={{ flex: "1 1 150px" }}>
          <MenuItem value="address">
            <Trans>Address</Trans>
          </MenuItem>
          <MenuItem value="domain">
            <Trans>Domain</Trans>
          </MenuItem>
          <MenuItem value="ip">
            <Trans>IP address or network</Trans>
          </MenuItem>
        </TextField>
        <TextField
          label={t`Sender`}
          value={key}
          onChange={(event) => setKey(event.target.value)}
          error={Boolean(error)}
          helperText={error ? i18n._(error) : t`Such as bo@partner.test, partner.test or 198.51.100.7.`}
          sx={{ flex: "3 1 260px" }}
          slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
        />
        <Button
          type="submit"
          variant="contained"
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <SearchIcon />}
          disabled={busy}
          sx={{ mt: 1 }}
        >
          <Trans>Look up</Trans>
        </Button>
      </Box>
      {result && (
        <Box sx={{ mt: 2.5 }} role="region" aria-label={t`Reputation of ${result.key}`}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap", mb: 1 }}>
            <Typography sx={{ fontWeight: 700, flex: "1 1 auto" }}>
              <span dir="ltr">{result.key}</span>
            </Typography>
            <Button color="error" variant="outlined" onClick={() => {
                setResetTarget({ kind: result.kind as ReputationKind, key: result.key });
                setResetting(true);
              }}
              disabled={result.items.length === 0}
            >
              <Trans>Reset reputation</Trans>
            </Button>
          </Box>
          {result.items.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              <Trans>The filter knows nothing about this sender: its next message is a first-time sender's.</Trans>
            </Typography>
          ) : (
            <TableContainer>
              <Table size="small" aria-label={t`Reputation by organization`}>
                <TableHead>
                  <TableRow>
                    <TableCell>
                      <Trans>Organization</Trans>
                    </TableCell>
                    <TableCell align="right">
                      <Trans>Messages</Trans>
                    </TableCell>
                    <TableCell align="right">
                      <Trans>Spam reports</Trans>
                    </TableCell>
                    <TableCell align="right">
                      <Trans>Good reports</Trans>
                    </TableCell>
                    <TableCell>
                      <Trans>Verdict</Trans>
                    </TableCell>
                    <TableCell sx={hideBelow("md")}>
                      <Trans>Updated</Trans>
                    </TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {result.items.map((item) => (
                    <TableRow key={item.org ?? "global"}>
                      <TableCell>{item.org === null ? t`Administrator training (all)` : <span dir="ltr">{item.org}</span>}</TableCell>
                      <TableCell align="right">{n(item.messages)}</TableCell>
                      <TableCell align="right">{n(item.spamReports)}</TableCell>
                      <TableCell align="right">{n(item.hamReports)}</TableCell>
                      <TableCell>
                        {item.bad ? (
                          <Chip size="small" color="error" label={t`Bad`} />
                        ) : item.good ? (
                          <Chip size="small" color="success" label={t`Good`} />
                        ) : (
                          <Chip size="small" label={t`Neutral`} />
                        )}
                      </TableCell>
                      <TableCell sx={hideBelow("md")}>{item.updatedAt ? formatDateTime(item.updatedAt, intl) : "–"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Box>
      )}
      <ConfirmDialog
        open={resetting}
        title={t`Reset this sender's reputation?`}
        confirmLabel={t`Reset`}
        destructive
        busy={resetBusy}
        error={
          resetError ? (
            <Alert severity="error" role="alert">
              {i18n._(resetError)}
            </Alert>
          ) : undefined
        }
        onClose={() => {
          setResetting(false);
          setResetError(null);
        }}
        onConfirm={() => void reset()}
      >
        <Trans>
          Every organization forgets what it learned about <span dir="ltr">{resetTarget?.key}</span>. Address books and correspondents are not affected.
        </Trans>
      </ConfirmDialog>
    </Surface>
  );
}

function Form() {
  const { t } = useLingui();
  const { draft } = useEngine();
  if (!draft) return null;
  return (
    <>
      <Surface title={t`Sender reputation`} description={t`How the filter judges senders by what users reported about them before.`} padded>
        <FieldGrid columns={3}>
          <EngineNumberField path="reputation.halfLifeDays" label={t`Half life of what is known (days)`} />
          <EngineNumberField path="reputation.minMessages" label={t`Messages before a sender is judged`} />
          <EngineNumberField
            path="reputation.badRatio"
            label={t`Bad from a spam report share of`}
            helperText={t`0.3 means 3 reports per 10 messages.`}
          />
          <EngineNumberField path="reputation.goodMessages" label={t`Good after messages without reports`} />
          <EngineNumberField
            path="reputation.spikeFactor"
            label={t`Sudden burst factor`}
            helperText={t`How many times its usual rate a known sender must send to look odd.`}
          />
        </FieldGrid>
        <EngineSwitch path="reputation.useContacts" label={t`Trust senders in the recipient's address books`} fallback />
        <EngineSwitch path="reputation.useCorrespondents" label={t`Trust senders the recipient has written to`} fallback />
      </Surface>
      <Surface title={t`Campaigns`} description={t`How repeated messages are recognized.`} padded>
        <FieldGrid columns={3}>
          <EngineNumberField
            path="campaign.maxDistance"
            whole
            label={t`Largest difference between copies`}
            helperText={t`In bits of the fingerprint, at most 12.`}
          />
          <EngineNumberField path="campaign.minReports" whole label={t`Reports before a campaign counts`} />
          <EngineNumberField path="campaign.burstSenders" whole label={t`Unauthenticated senders in a day for a burst`} />
          <EngineNumberField path="campaign.ttlDays" whole label={t`Forget a campaign after (days)`} />
        </FieldGrid>
        <EngineSwitch
          path="campaign.shareReports"
          label={t`Count other organizations' reports`}
          description={t`Off: each organization's reports only change its own mail.`}
        />
      </Surface>
    </>
  );
}

/** Reputation and campaign settings, the top campaigns and a sender lookup. */
export function ReputationPanel() {
  return (
    <>
      <EngineSection>
        <Form />
      </EngineSection>
      <Campaigns />
      <ReputationLookup />
    </>
  );
}
