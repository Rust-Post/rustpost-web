import { useLingui } from "@lingui/react/macro";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import LinearProgress from "@mui/material/LinearProgress";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { Id, Mailbox } from "@rustpost/jmap-client";
import { useId, useState } from "react";
import { MoveDialog } from "../../mail/MoveDialog.tsx";
import { useFolders, useIntlLocale } from "./hooks.ts";
import { actionSummary, formatNumber, saveFailureText } from "./labels.ts";
import { oneRuleScript, type Rule } from "./sieve.ts";
import { SaveError, useScripts, type ScriptsStore } from "./store.ts";

/**
 * "Run on a folder" (sieve.md 7.6): pick a folder, read what will happen,
 * run; progress while the dialog is open; the run goes on on the server
 * after it closes and the shell announces its end.
 */
export function RunDialog({ store, rule, mailboxes, initialMailboxId, onClose }: { store: ScriptsStore; rule: Rule; mailboxes: readonly Mailbox[]; initialMailboxId?: Id; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const locale = useIntlLocale();
  const folders = useFolders(mailboxes);
  const titleId = useId();
  const inbox = mailboxes.find((mailbox) => mailbox.role === "inbox");
  const [mailboxId, setMailboxId] = useState<Id | undefined>(initialMailboxId ?? inbox?.id);
  const [picking, setPicking] = useState(false);
  const [runId, setRunId] = useState<Id | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const runs = useScripts(store, (state) => state.runs);
  const limits = useScripts(store, (state) => state.limits);
  const run = runId ? runs[runId] : undefined;

  const runnable = rule.actions.filter((action) => action.type !== "forward");
  const hasSpam = [...rule.conditions, ...rule.exceptions].some((condition) => condition.field === "spam");
  const hasForward = rule.actions.some((action) => action.type === "forward");
  const nothing = oneRuleScript(rule) === null;
  const actions = new Intl.ListFormat(locale, { type: "unit", style: "short" }).format(runnable.map((action) => actionSummary(i18n, action, folders.display)));

  const start = async () => {
    if (!mailboxId) return;
    setStarting(true);
    setError(null);
    try {
      const started = await store.startRun(rule, mailboxId);
      setRunId(started.id);
    } catch (failure) {
      setError(failure instanceof SaveError ? (failure.failure.kind === "setError" && failure.failure.error.type === "overQuota" ? t`Another rule is already running on a folder. Try again when it has finished.` : saveFailureText(i18n, failure.failure, locale, limits.maxSizeScript)) : t`The rule could not be started.`);
    } finally {
      setStarting(false);
    }
  };

  const active = run && (run.state === "queued" || run.state === "running");
  const processed = run ? formatNumber(run.processed, locale) : "";
  const total = run ? formatNumber(run.total, locale) : "";
  const matched = run ? formatNumber(run.matched, locale) : "";
  const folderLabel = mailboxId ? folders.display(mailboxId, "") : "";

  return (
    <>
      <Dialog open onClose={onClose} aria-labelledby={titleId} fullScreen={narrow} fullWidth maxWidth="sm">
        <DialogTitle id={titleId}>{t`Run “${rule.name}” on a folder`}</DialogTitle>
        <DialogContent>
          <Typography sx={{ mb: 2 }}>{nothing ? t`This rule has nothing to do on existing messages.` : t`Messages that match: ${actions}.`}</Typography>
          <Typography variant="subtitle2" color="text.secondary" sx={{ display: "block", mb: 0.5 }}>
            {t`Folder`}
          </Typography>
          <Button variant="outlined" color="inherit" startIcon={<FolderOutlinedIcon />} onClick={() => setPicking(true)} disabled={Boolean(run)} sx={{ textTransform: "none", mb: 2 }} aria-label={t`Folder: ${folderLabel}`}>
            <span dir="auto">{folderLabel}</span>
          </Button>
          {(hasSpam || hasForward) && (
            <Alert severity="info" sx={{ mb: 2 }}>
              {hasSpam && hasForward
                ? t`Spam conditions never match existing messages; forwarding is not done for existing messages.`
                : hasSpam
                  ? t`Spam conditions never match existing messages.`
                  : t`Forwarding is not done for existing messages.`}
            </Alert>
          )}
          {run && (
            <Box role="status" aria-live="polite">
              <LinearProgress variant={run.total > 0 ? "determinate" : "indeterminate"} value={run.total > 0 ? (run.processed / run.total) * 100 : 0} sx={{ mb: 1, height: 6, borderRadius: 3 }} aria-label={t`Progress`} />
              <Typography variant="body2">
                {run.state === "queued"
                  ? t`Waiting to start…`
                  : run.state === "running"
                    ? t`${processed} of ${total} checked, ${matched} matched`
                    : run.state === "done"
                      ? t`Finished: ${processed} checked, ${matched} matched.`
                      : run.state === "cancelled"
                        ? t`Stopped after ${processed} of ${total}.`
                        : t`The run failed.`}
              </Typography>
              {active && (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                  {t`You can close this window; the rule keeps running on the server.`}
                </Typography>
              )}
            </Box>
          )}
          {error && (
            <Alert severity="error" role="alert">
              {error}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2, flexDirection: narrow ? "column-reverse" : "row", gap: 1, "& > :not(style) ~ :not(style)": { marginInlineStart: narrow ? 0 : 1 } }}>
          {active && (
            <Button color="error" onClick={() => runId && void store.cancelRun(runId)} fullWidth={narrow}>
              {t`Stop`}
            </Button>
          )}
          <Button onClick={onClose} fullWidth={narrow}>
            {run ? t`Close` : t`Cancel`}
          </Button>
          {!run && (
            <Button variant="contained" onClick={() => void start()} disabled={!mailboxId || nothing || starting} fullWidth={narrow}>
              {t`Run`}
            </Button>
          )}
        </DialogActions>
      </Dialog>
      <MoveDialog
        open={picking}
        title={t`Choose a folder`}
        mailboxes={mailboxes as Mailbox[]}
        folderName={folders.name}
        disabledIds={new Set()}
        confirmLabel={t`Choose`}
        onClose={() => setPicking(false)}
        onPick={(id) => {
          if (id) setMailboxId(id);
          setPicking(false);
        }}
      />
    </>
  );
}
