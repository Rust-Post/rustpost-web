import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import UploadFileIcon from "@mui/icons-material/UploadFileOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import LinearProgress from "@mui/material/LinearProgress";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useEffect, useId, useState, type FormEvent } from "react";
import { bayesApi, jobActive, type Job, type TrainFormat, type TrainLabel } from "../../api/bayes.ts";
import { fieldErrors } from "../../api/http.ts";
import { useAuthLost } from "../../auth/session.tsx";
import { Surface } from "../../components/Surface.tsx";
import { formatBytes, formatDateTime, formatNumber } from "../../format.ts";
import { useLocale } from "../../i18n/i18n.tsx";
import { useToast } from "../../shell/toasts.tsx";
import { JobsController, type JobsState } from "./jobsController.ts";
import { useMounted } from "./mounted.ts";
import { POLLING } from "./poller.ts";
import { engineFieldMessage, engineProblem, VALUE_REQUIRED } from "./text.ts";
import { useVisibility } from "./useVisible.ts";
import { timed, UPLOAD_LIMIT_MS } from "./timed.ts";

const REQUIRED = engineFieldMessage(VALUE_REQUIRED);
/** The largest file the server learns from (docs/admin-api.md, "Bayes and training"). */
const MAX_TRAIN_BYTES = 100 * 1024 * 1024;
const TOO_LARGE = msg`The file is too large (at most 100 MB).`;

const STATES: Record<string, MessageDescriptor> = {
  queued: msg`Waiting`,
  running: msg`Learning`,
  done: msg`Done`,
  failed: msg`Failed`,
  cancelled: msg`Cancelled`,
};

const KINDS: Record<string, MessageDescriptor> = {
  "train-file": msg`From a file`,
  "train-mailbox": msg`From a mailbox`,
  "train-model": msg`Statistical model`,
};

function useJobs(): { controller: JobsController | null; state: JobsState | null } {
  const jobs = useMounted<JobsController, JobsState>(
    () =>
      new JobsController(
        { list: (signal) => bayesApi.jobs(signal), cancel: (id, signal) => bayesApi.cancelJob(id, signal) },
        { intervalMs: POLLING.jobsMs },
      ),
    (created) => created.start(),
  );
  useVisibility(jobs.controller);
  return jobs;
}

function LabelSelect({ value, onChange, disabled }: { value: TrainLabel; onChange: (label: TrainLabel) => void; disabled: boolean }) {
  const { t } = useLingui();
  return (
    <TextField
      select
      label={t`The messages are`}
      value={value}
      onChange={(event) => onChange(event.target.value as TrainLabel)}
      disabled={disabled}
      sx={{ flex: "1 1 180px" }}
    >
      <MenuItem value="spam">
        <Trans>Spam</Trans>
      </MenuItem>
      <MenuItem value="ham">
        <Trans>Good mail</Trans>
      </MenuItem>
    </TextField>
  );
}

function FileTraining({ onStarted }: { onStarted: (job: Job) => void }) {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const toast = useToast();
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [label, setLabel] = useState<TrainLabel>("spam");
  const [format, setFormat] = useState<TrainFormat>("eml");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const { intl } = useLocale();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      onStarted(await timed((signal) => bayesApi.trainFile(file, label, format, signal), { limitMs: UPLOAD_LIMIT_MS }));
      toast(t`Learning from ${file.name} started.`);
      setFile(null);
    } catch (failure) {
      if (authLost(failure)) return;
      const field = fieldErrors(failure)[0];
      setError(field ? engineFieldMessage(field.code) : engineProblem(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box component="form" onSubmit={submit} noValidate>
      <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center" }}>
        <Button component="label" htmlFor={inputId} variant="outlined" startIcon={<UploadFileIcon />} disabled={busy}>
          <Trans>Choose a file</Trans>
          <input
            id={inputId}
            type="file"
            accept=".eml,.mbox,.txt,message/rfc822,application/mbox"
            hidden
            onChange={(event) => {
              const chosen = event.target.files?.[0] ?? null;
              event.target.value = "";
              // The server takes at most 100 MiB: say so before sending it.
              if (chosen && chosen.size > MAX_TRAIN_BYTES) {
                setFile(null);
                setError(TOO_LARGE);
                return;
              }
              setError(null);
              setFile(chosen);
              if (chosen) setFormat(/\.eml$/i.test(chosen.name) ? "eml" : /\.(mbox|mbx)$/i.test(chosen.name) ? "mbox" : format);
              event.target.value = "";
            }}
          />
        </Button>
        <Typography variant="body2" sx={{ flex: "1 1 200px", overflowWrap: "anywhere" }}>
          {file ? (
            <>
              <span dir="auto">{file.name}</span> ({formatBytes(file.size, intl)})
            </>
          ) : (
            <Trans>No file chosen. One message (.eml) or a mailbox file (.mbox), at most 100 MB.</Trans>
          )}
        </Typography>
      </Box>
      <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", mt: 2 }}>
        <LabelSelect value={label} onChange={setLabel} disabled={busy} />
        <TextField
          select
          label={t`File format`}
          value={format}
          onChange={(event) => setFormat(event.target.value as TrainFormat)}
          disabled={busy}
          sx={{ flex: "1 1 180px" }}
        >
          <MenuItem value="eml">
            <Trans>One message (EML)</Trans>
          </MenuItem>
          <MenuItem value="mbox">
            <Trans>Many messages (MBOX)</Trans>
          </MenuItem>
        </TextField>
        <Button type="submit" variant="contained" disabled={!file || busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          <Trans>Learn from the file</Trans>
        </Button>
      </Box>
      {error && (
        <Alert severity="error" role="alert" sx={{ mt: 2 }}>
          {i18n._(error)}
        </Alert>
      )}
    </Box>
  );
}

function MailboxTraining({ onStarted }: { onStarted: (job: Job) => void }) {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const toast = useToast();
  const [account, setAccount] = useState("");
  const [mailbox, setMailbox] = useState("Junk");
  const [label, setLabel] = useState<TrainLabel>("spam");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, MessageDescriptor>>({});
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: Record<string, MessageDescriptor> = {};
    if (!account.trim()) found.account = REQUIRED;
    if (!mailbox.trim()) found.mailbox = REQUIRED;
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      onStarted(await timed((signal) => bayesApi.trainMailbox(account.trim(), mailbox.trim(), label, signal)));
      toast(t`Learning from ${mailbox} of ${account} started.`);
    } catch (failure) {
      if (authLost(failure)) return;
      const fields: Record<string, MessageDescriptor> = {};
      for (const entry of fieldErrors(failure)) fields[entry.field] ??= engineFieldMessage(entry.code);
      setErrors(fields);
      if (!fields.account && !fields.mailbox && !fields.label) setFormError(engineProblem(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box component="form" onSubmit={submit} noValidate>
      <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
        <TextField
          label={t`Account`}
          value={account}
          onChange={(event) => setAccount(event.target.value)}
          error={Boolean(errors.account)}
          helperText={errors.account ? i18n._(errors.account) : t`The user's address, such as ana@example.org.`}
          disabled={busy}
          sx={{ flex: "2 1 240px" }}
          slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", inputMode: "email" } }}
        />
        <TextField
          label={t`Folder`}
          value={mailbox}
          onChange={(event) => setMailbox(event.target.value)}
          error={Boolean(errors.mailbox)}
          helperText={errors.mailbox ? i18n._(errors.mailbox) : t`Its full name, such as Junk or Archive/2026.`}
          disabled={busy}
          sx={{ flex: "1 1 180px" }}
        />
        <LabelSelect value={label} onChange={setLabel} disabled={busy} />
      </Box>
      <Box sx={{ display: "flex", justifyContent: "flex-end", mt: 2 }}>
        <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}>
          <Trans>Learn from the folder</Trans>
        </Button>
      </Box>
      {formError && (
        <Alert severity="error" role="alert" sx={{ mt: 2 }}>
          {i18n._(formError)}
        </Alert>
      )}
    </Box>
  );
}

function JobItem({ job, cancelling, onCancel }: { job: Job; cancelling: boolean; onCancel: () => void }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const progress = job.progress ?? {};
  const params = job.params ?? {};
  const active = jobActive(job);
  const what =
    job.kind === "train-mailbox"
      ? `${String(params.mailbox ?? "")} · ${String(params.account ?? "")}`
      : job.kind === "train-file"
        ? String(params.format ?? "").toUpperCase()
        : "";
  const label = typeof params.label === "string" ? (params.label === "spam" ? t`as spam` : t`as good mail`) : "";
  const n = (value: number | undefined) => formatNumber(value ?? 0, intl);
  const total = progress.total;
  const name = `${KINDS[job.kind] ? i18n._(KINDS[job.kind]!) : job.kind} ${what}`.trim();
  return (
    <Box component="li" sx={{ py: 1.5, borderTop: 1, borderColor: "divider", "&:first-of-type": { borderTop: 0 } }}>
      <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
        <Typography component="h3" sx={{ fontWeight: 600, flex: "1 1 240px", fontSize: 15, overflowWrap: "anywhere" }}>
          <span dir="auto">{name}</span> {label}
        </Typography>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {cancelling ? t`Cancelling…` : STATES[job.state] ? i18n._(STATES[job.state]!) : job.state}
        </Typography>
        {active && (
          <Button size="small" onClick={onCancel} disabled={cancelling} aria-label={t`Cancel ${name}`}>
            <Trans>Cancel</Trans>
          </Button>
        )}
      </Box>
      {active && (
        <LinearProgress
          sx={{ my: 1 }}
          variant={total ? "determinate" : "indeterminate"}
          value={total ? Math.min(100, ((progress.processed ?? 0) / total) * 100) : undefined}
          aria-label={t`Progress of ${name}`}
        />
      )}
      <Typography variant="body2" color="text.secondary">
        <Trans>
          {n(progress.processed)} read: {n(progress.trained)} learned, {n(progress.corrected)} corrected, {n(progress.unchanged)} already known,{" "}
          {n(progress.skipped)} skipped.
        </Trans>{" "}
        {formatDateTime(job.createdAt, intl)} · <span dir="ltr">{job.createdBy}</span>
      </Typography>
      {job.error && (
        <Typography variant="body2" color="error">
          {job.error}
        </Typography>
      )}
    </Box>
  );
}

/** Training from files and mailboxes, and the jobs that do it. */
export function TrainingPanel() {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const { controller, state } = useJobs();
  const loadError = state?.loadError;
  const cancelError = state?.cancelError;
  useEffect(() => {
    if (loadError) authLost(loadError);
  }, [loadError, authLost]);
  const add = (job: Job) => controller?.add(job);
  return (
    <>
      <Alert severity="info" variant="outlined" role="note" sx={{ mb: 3 }}>
        <Trans>
          Training teaches the Bayesian classifier for the whole server, and gives the statistical model its samples. Learning the same message twice
          counts once; learning it with the other label corrects the first.
        </Trans>
      </Alert>
      <Surface title={t`Learn from a file`} description={t`Messages exported from a mail client, all spam or all good mail.`} padded>
        <FileTraining onStarted={add} />
      </Surface>
      <Surface
        title={t`Learn from a user's folder`}
        description={t`Every message of the folder: a Junk folder that a user keeps clean is good spam, an Archive good mail. The user's domain learns it too.`}
        padded
      >
        <MailboxTraining onStarted={add} />
      </Surface>
      <Surface title={t`Jobs`} description={t`Training runs in the background; this list follows it while it runs.`} padded>
        {loadError && !state?.jobs ? (
          <Alert
            severity="error"
            role="alert"
            action={
              <Button color="inherit" size="small" onClick={() => controller?.start()}>
                <Trans>Try again</Trans>
              </Button>
            }
          >
            {i18n._(engineProblem(loadError))}
          </Alert>
        ) : !state?.jobs ? (
          <Skeleton height={40} />
        ) : state.jobs.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            <Trans>No training has run yet.</Trans>
          </Typography>
        ) : (
          <Box component="ul" aria-label={t`Training jobs`} sx={{ listStyle: "none", m: 0, p: 0 }}>
            {state.jobs.map((job) => (
              <JobItem key={job.id} job={job} cancelling={state.cancelling.includes(job.id)} onCancel={() => void controller?.cancel(job.id)} />
            ))}
          </Box>
        )}
        {loadError && state?.jobs ? (
          <Alert severity="warning" role="status" sx={{ mt: 2 }}>
            <Trans>The list could not be refreshed, so it may be out of date:</Trans> {i18n._(engineProblem(loadError))}
          </Alert>
        ) : null}
        {cancelError && (
          <Alert severity="error" role="alert" sx={{ mt: 2 }}>
            {i18n._(engineProblem(cancelError.error))}
          </Alert>
        )}
      </Surface>
    </>
  );
}
