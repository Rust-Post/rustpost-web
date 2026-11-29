import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import CodeIcon from "@mui/icons-material/Code";
import PauseCircleOutlineIcon from "@mui/icons-material/PauseCircleOutlined";
import PlayCircleOutlineIcon from "@mui/icons-material/PlayCircleOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Skeleton from "@mui/material/Skeleton";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { ConfirmDialog, CopyButton, MONO_STACK } from "@rustpost/ui";
import { useId, useState, type ReactNode } from "react";
import { problemMessage } from "../api/problems.ts";
import { MAX_SUSPEND_REASON, sieveApi, type UserFilters as Filters } from "../api/sieve.ts";
import { useAuthLost } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { useLoad } from "../components/useLoad.ts";
import { formatBytes, formatDate, formatDateTime, formatRelative } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useToast } from "../shell/toasts.tsx";
import { sieveErrors } from "./text.tsx";

const REASON_TOO_LONG = msg`Use at most 200 characters, on one line.`;

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <Box sx={{ display: "contents" }}>
      <Typography component="dt" variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, overflowWrap: "anywhere" }}>
        {children}
      </Typography>
    </Box>
  );
}

/** The active script, read-only, as the server stores it. */
function ScriptDialog({ name, content, open, onClose }: { name: string; content: string; open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const c = useTheme().m3;
  const fullScreen = useMediaQuery(useTheme().breakpoints.down("sm"));
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="md" fullScreen={fullScreen}>
      <DialogTitle id={titleId}>
        <Trans>
          Script <span dir="ltr">{name}</span>
        </Trans>
      </DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          <Trans>Read only: the user changes their filters in the webmail or in a Sieve app.</Trans>
        </Typography>
        <Box
          component="pre"
          dir="ltr"
          tabIndex={0}
          aria-label={t`Content of ${name}`}
          sx={{
            m: 0,
            p: 2,
            fontFamily: MONO_STACK,
            fontSize: 13,
            lineHeight: 1.6,
            textAlign: "left",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            backgroundColor: c.surfaceContainer,
            borderRadius: "12px",
            maxHeight: fullScreen ? "none" : "60vh",
            overflow: "auto",
          }}
        >
          {content.replace(/\r\n/g, "\n")}
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <CopyButton value={content} text={t`Copy script`} />
        <Box sx={{ flex: 1 }} />
        <Button variant="contained" onClick={onClose}>
          <Trans>Close</Trans>
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function FiltersDetails({ userId, address, filters, onChanged }: { userId: string; address: string; filters: Filters; onChanged: (filters: Filters) => void }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const toast = useToast();
  const authLost = useAuthLost();
  const [viewing, setViewing] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<MessageDescriptor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const active = filters.active;
  const script = active ? filters.scripts.find((candidate) => candidate.name === active.name) : undefined;
  const others = filters.scripts.length - (active ? 1 : 0);
  const { vacation } = filters;
  const by = filters.suspendedBy ?? "";
  const when = filters.suspendedAt ? formatDateTime(filters.suspendedAt, intl) : "";

  const pause = async () => {
    const text = reason.trim();
    if ([...text].length > MAX_SUSPEND_REASON || /[\r\n]/.test(text)) {
      setReasonError(REASON_TOO_LONG);
      return;
    }
    setBusy(true);
    setReasonError(null);
    try {
      onChanged(await sieveApi.suspend(userId, text));
      setPausing(false);
      setReason("");
      toast(t`Filters of ${address} paused. Mail goes to the inbox until you resume them.`);
    } catch (failure) {
      if (authLost(failure)) return;
      const mapped = sieveErrors(failure, { reason: REASON_TOO_LONG });
      setReasonError(mapped.fields.reason ?? mapped.form);
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    setBusy(true);
    setError(null);
    try {
      onChanged(await sieveApi.resume(userId));
      toast(t`Filters of ${address} run again.`);
    } catch (failure) {
      if (!authLost(failure)) setError(problemMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const from = vacation.fromDate ? formatDate(vacation.fromDate, intl) : "";
  const until = vacation.toDate ? formatDate(vacation.toDate, intl) : "";
  const subject = vacation.subject ?? "";
  const vacationText = !vacation.enabled
    ? t`Off`
    : from && until
      ? t`On from ${from} until ${until}`
      : until
        ? t`On until ${until}`
        : from
          ? t`On from ${from}`
          : t`On, with no end date`;
  const last = active?.lastErrorAt ? formatRelative(active.lastErrorAt, intl) : "";
  const errors = active?.errorCount ?? 0;
  const typed = [...reason].length;

  return (
    <>
      {error && (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          {i18n._(error)}
        </Alert>
      )}
      {filters.suspended && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>
            {by ? <Trans>Paused by <span dir="ltr">{by}</span> on {when}.</Trans> : <Trans>Paused on {when}.</Trans>}
          </Typography>
          {filters.suspendReason && (
            <Typography variant="body2" dir="auto">
              {filters.suspendReason}
            </Typography>
          )}
          <Typography variant="body2" sx={{ mt: 0.5 }}>
            <Trans>Neither the script nor out of office runs. The user sees the reason and can't change their filters until you resume them.</Trans>
          </Typography>
        </Alert>
      )}
      {!filters.effective.enabled && (
        <Alert severity="info" variant="outlined" sx={{ mb: 2 }}>
          <Trans>Filters are turned off for this user's domain or for the server, so delivery ignores the script.</Trans>
        </Alert>
      )}
      <Box component="dl" sx={{ display: "grid", gridTemplateColumns: "minmax(0, auto) minmax(0, 1fr)", columnGap: 3, rowGap: 1.25, m: 0 }}>
        <Row label={<Trans>Active script</Trans>}>
          {active ? (
            <Box component="span" sx={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
              <Box component="span" dir="ltr" sx={{ fontFamily: MONO_STACK, fontWeight: 700 }}>
                {active.name}
              </Box>
              <Chip
                size="small"
                variant="outlined"
                label={script?.generated ? t`Created with the webmail rules` : t`Written by hand`}
              />
            </Box>
          ) : (
            <Trans>None. Mail goes to the inbox (or Junk).</Trans>
          )}
        </Row>
        {script && (
          <>
            <Row label={<Trans>Size</Trans>}>{formatBytes(script.size, intl)}</Row>
            <Row label={<Trans>Last change</Trans>}>
              <time dateTime={script.updatedAt} title={formatDateTime(script.updatedAt, intl)}>
                {formatRelative(script.updatedAt, intl)}
              </time>
            </Row>
          </>
        )}
        {others > 0 && <Row label={<Trans>Other scripts</Trans>}>{plural(others, { one: "# stored, not active", other: "# stored, not active" })}</Row>}
        <Row label={<Trans>Out of office</Trans>}>
          {vacationText}
          {vacation.enabled && subject && (
            <Box component="span" sx={{ display: "block", color: "text.secondary" }}>
              <Trans>
                Subject: <span dir="auto">{subject}</span>
              </Trans>
            </Box>
          )}
          {vacation.enabled && !filters.effective.vacation && (
            <Box component="span" sx={{ display: "block", color: "text.secondary" }}>
              <Trans>Not sent: automatic replies are turned off for this domain or the server.</Trans>
            </Box>
          )}
        </Row>
      </Box>
      {active && errors > 0 && (
        <Alert severity="error" sx={{ mt: 2 }}>
          <Typography variant="body2">
            {last
              ? plural(errors, {
                  one: `The script failed on # message, last ${last}. The message was kept in the inbox.`,
                  other: `The script failed on # messages, last ${last}. They were kept in the inbox.`,
                })
              : plural(errors, {
                  one: "The script failed on # message. The message was kept in the inbox.",
                  other: "The script failed on # messages. They were kept in the inbox.",
                })}
          </Typography>
          {active.lastError && (
            <Typography variant="body2" dir="ltr" sx={{ fontFamily: MONO_STACK, fontSize: 13, mt: 0.5, textAlign: "left", overflowWrap: "anywhere" }}>
              {active.lastError}
            </Typography>
          )}
        </Alert>
      )}
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mt: 2.5 }}>
        <Button variant="outlined" startIcon={<CodeIcon />} disabled={!active} onClick={() => setViewing(true)}>
          <Trans>View script</Trans>
        </Button>
        {filters.suspended ? (
          <Button
            variant="contained"
            startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <PlayCircleOutlineIcon />}
            disabled={busy}
            onClick={() => void resume()}
          >
            <Trans>Resume filters</Trans>
          </Button>
        ) : (
          <Button variant="outlined" color="warning" startIcon={<PauseCircleOutlineIcon />} onClick={() => setPausing(true)}>
            <Trans>Pause filters</Trans>
          </Button>
        )}
      </Box>
      {active && <ScriptDialog name={active.name} content={active.content} open={viewing} onClose={() => setViewing(false)} />}
      <ConfirmDialog
        open={pausing}
        title={t`Pause the filters of ${address}?`}
        confirmLabel={t`Pause filters`}
        busy={busy}
        onConfirm={() => void pause()}
        onClose={() => {
          setPausing(false);
          setReasonError(null);
        }}
      >
        <Typography sx={{ mb: 2 }}>
          <Trans>
            Neither their script nor their out-of-office reply runs, and mail goes to the inbox. Everything stays stored.
            Use this to stop a forwarding loop or a runaway reply.
          </Trans>
        </Typography>
        <TextField
          label={t`Reason, shown to the user`}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          error={Boolean(reasonError)}
          helperText={reasonError ? i18n._(reasonError) : t`Optional. ${typed} of 200 characters.`}
          fullWidth
          autoFocus
          disabled={busy}
          slotProps={{ htmlInput: { maxLength: 400, dir: "auto" } }}
        />
      </ConfirmDialog>
    </>
  );
}

/** The "Mail filters" card of a user page: what runs at delivery, read-only, with pause and resume. */
export function UserFilters({ userId, address }: { userId: string; address: string }) {
  const { t } = useLingui();
  const filters = useLoad((signal) => sieveApi.user(userId, signal), `user-sieve:${userId}`);
  return (
    <Surface title={t`Mail filters`} description={t`What happens to this user's incoming mail. Only the user can change their filters.`} padded>
      {filters.error ? (
        <LoadError error={filters.error} onRetry={filters.reload} />
      ) : !filters.data ? (
        <Box role="status" aria-label={t`Loading mail filters…`}>
          <Skeleton height={32} />
          <Skeleton height={32} />
          <Skeleton height={32} />
        </Box>
      ) : (
        <FiltersDetails userId={userId} address={address} filters={filters.data} onChanged={filters.setData} />
      )}
    </Surface>
  );
}
