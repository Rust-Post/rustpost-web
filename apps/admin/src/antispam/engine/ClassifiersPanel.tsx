import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import ModelTrainingIcon from "@mui/icons-material/ModelTraining";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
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
import { ConfirmDialog } from "@rustpost/ui";
import { ProblemError } from "@rustpost/jmap-client";
import { useEffect, useState, type ReactNode } from "react";
import { bayesApi, jobActive, type BayesStats, type LearnerStatus } from "../../api/bayes.ts";
import { fieldErrors } from "../../api/http.ts";
import { modelsApi, type ModelList, type ModelMetrics, type ModelVersion } from "../../api/models.ts";
import { useAuthLost } from "../../auth/session.tsx";
import { hideBelow } from "../../components/styles.ts";
import { Surface } from "../../components/Surface.tsx";
import { useLoad } from "../../components/useLoad.ts";
import { formatDateTime, formatNumber } from "../../format.ts";
import { useLocale } from "../../i18n/i18n.tsx";
import { useToast } from "../../shell/toasts.tsx";
import { useEngine } from "./EngineContext.tsx";
import { EngineSection } from "./EngineSection.tsx";
import { EngineNumberField, EngineSwitch, FieldGrid } from "./fields.tsx";
import { POLLING, Poller } from "./poller.ts";
import { TimeoutError } from "./settingsController.ts";
import { engineFieldMessage, engineProblem } from "./text.ts";
import { timed } from "./timed.ts";

const RESET = "RESET";
const GLOBAL = "global";

function Unavailable({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { i18n } = useLingui();
  return (
    <Alert
      severity={error instanceof ProblemError && error.status === 409 ? "info" : "error"}
      role="alert"
      action={
        <Button color="inherit" size="small" onClick={onRetry}>
          <Trans>Try again</Trans>
        </Button>
      }
    >
      {i18n._(engineProblem(error))}
    </Alert>
  );
}

function Loading() {
  return (
    <>
      <Skeleton height={40} />
      <Skeleton height={40} />
    </>
  );
}

function BayesNumbers({ stats }: { stats: BayesStats }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const n = (value: number) => formatNumber(value, intl);
  const labels: Record<string, string> = { global: t`Whole server`, domain: t`Domains`, user: t`Users` };
  const kindLabel = (kind: string) => labels[kind] ?? kind;
  return (
    <>
      <Typography variant="body2" sx={{ mb: 1.5 }}>
        <Trans>
          {n(stats.tokens)} tokens stored. {n(stats.pendingFeedback)} moves into or out of Junk wait to be learned.
        </Trans>
      </Typography>
      <TableContainer>
        <Table size="small" aria-label={t`Learned messages by scope`}>
          <TableHead>
            <TableRow>
              <TableCell>
                <Trans>Scope</Trans>
              </TableCell>
              <TableCell align="right">
                <Trans>Scopes</Trans>
              </TableCell>
              <TableCell align="right">
                <Trans>Spam</Trans>
              </TableCell>
              <TableCell align="right">
                <Trans>Good mail</Trans>
              </TableCell>
              <TableCell sx={hideBelow("sm")}>
                <Trans>Last learned</Trans>
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {stats.kinds.map((kind) => (
              <TableRow key={kind.kind}>
                <TableCell>{kindLabel(kind.kind)}</TableCell>
                <TableCell align="right">{n(kind.scopes)}</TableCell>
                <TableCell align="right">{n(kind.spam)}</TableCell>
                <TableCell align="right">{n(kind.ham)}</TableCell>
                <TableCell sx={hideBelow("sm")}>{kind.lastTrained ? formatDateTime(kind.lastTrained, intl) : t`Never`}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {stats.top.length > 0 && (
        <>
          <Typography variant="subtitle2" component="h3" sx={{ mt: 2.5, mb: 1 }}>
            <Trans>Scopes that learned the most</Trans>
          </Typography>
          <TableContainer>
            <Table size="small" aria-label={t`Scopes that learned the most`}>
              <TableHead>
                <TableRow>
                  <TableCell>
                    <Trans>Scope</Trans>
                  </TableCell>
                  <TableCell align="right">
                    <Trans>Spam</Trans>
                  </TableCell>
                  <TableCell align="right">
                    <Trans>Good mail</Trans>
                  </TableCell>
                  <TableCell align="right" sx={hideBelow("sm")}>
                    <Trans>Tokens</Trans>
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {stats.top.map((scope) => (
                  <TableRow key={`${scope.kind}:${scope.id}`}>
                    <TableCell>
                      <span dir="ltr">{scope.kind === GLOBAL ? kindLabel(GLOBAL) : (scope.address ?? scope.id)}</span>
                    </TableCell>
                    <TableCell align="right">{n(scope.spam)}</TableCell>
                    <TableCell align="right">{n(scope.ham)}</TableCell>
                    <TableCell align="right" sx={hideBelow("sm")}>
                      {n(scope.tokens)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}
      <Learners learners={stats.learners} unavailable={stats.learnersUnavailable === true || stats.learners === null} />
    </>
  );
}

const LEARNER_NAMES: Record<string, MessageDescriptor> = {
  rspamd: msg`Rspamd`,
  "ml-corpus": msg`Model training corpus`,
  reputation: msg`Sender reputation`,
  campaign: msg`Campaigns`,
};

/**
 * Whether users' moves into and out of Junk reached the other learners.
 * Only learners that had to be told again are listed; when nothing waits
 * and nothing was given up (or an older server says nothing), nothing is
 * shown. When the server could not read these counts, that is said: it is
 * not the same as all being well.
 */
function Learners({ learners, unavailable }: { learners: readonly LearnerStatus[] | null | undefined; unavailable: boolean }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  if (unavailable) {
    return (
      <Box component="section" aria-label={t`Feedback to the other learners`} sx={{ mt: 2.5 }}>
        <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>
          <Trans>Feedback to the other learners</Trans>
        </Typography>
        <Alert severity="warning" role="status">
          <Trans>
            The server could not read how users' moves into and out of Junk reached the other learners, so whether each of them was told is unknown.
            Check the server log.
          </Trans>
        </Alert>
      </Box>
    );
  }
  if (!learners || learners.length === 0) return null;
  const n = (value: number) => formatNumber(value, intl);
  const name = (learner: string) => (LEARNER_NAMES[learner] ? i18n._(LEARNER_NAMES[learner]!) : learner);
  const lost = learners.filter((learner) => learner.givenUp > 0).map((learner) => name(learner.learner));
  const lostList = new Intl.ListFormat(intl, { style: "long", type: "conjunction" }).format(lost);
  return (
    <Box component="section" aria-label={t`Feedback to the other learners`} sx={{ mt: 2.5 }}>
      <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>
        <Trans>Feedback to the other learners</Trans>
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        <Trans>
          Users' moves into and out of Junk also teach these learners. When one fails, the server tells it again later; these are the ones that needed
          it, on every server.
        </Trans>
      </Typography>
      {lost.length > 0 && (
        <Alert severity="warning" role="status" sx={{ mb: 1.5 }}>
          <Trans>
            Some user feedback never reached {lostList}: it failed too many times, or its message could no longer be read. Those moves still
            taught the Bayesian classifier.
          </Trans>
        </Alert>
      )}
      <TableContainer>
        <Table size="small" aria-label={t`Feedback to the other learners`}>
          <TableHead>
            <TableRow>
              <TableCell>
                <Trans>Learner</Trans>
              </TableCell>
              <TableCell align="right">
                <Trans>To tell again</Trans>
              </TableCell>
              <TableCell align="right">
                <Trans>Message unreadable</Trans>
              </TableCell>
              <TableCell align="right" sx={hideBelow("sm")}>
                <Trans>Told later</Trans>
              </TableCell>
              <TableCell align="right">
                <Trans>Given up</Trans>
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {learners.map((learner) => (
              <TableRow key={learner.learner}>
                <TableCell>{name(learner.learner)}</TableCell>
                <TableCell align="right">{n(learner.retrying)}</TableCell>
                <TableCell align="right">{n(learner.stalled)}</TableCell>
                <TableCell align="right" sx={hideBelow("sm")}>
                  {n(learner.retold)}
                </TableCell>
                <TableCell align="right">{n(learner.givenUp)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
        <Trans>"Told later" and "Given up" count since the installation began.</Trans>
      </Typography>
    </Box>
  );
}

/** Forgets what a scope learned, after typing RESET. */
function BayesReset({ onDone }: { onDone: () => void }) {
  const { t, i18n } = useLingui();
  const toast = useToast();
  const authLost = useAuthLost();
  const [kind, setKind] = useState("all");
  const [target, setTarget] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const scope = kind === "all" || kind === "global" ? kind : `${kind}:${target.trim().toLowerCase()}`;
  const needsTarget = kind === "domain" || kind === "user";
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await timed((signal) => bayesApi.reset(scope, RESET, signal));
      toast(t`The classifier forgot what it learned for this scope.`);
      setOpen(false);
      onDone();
    } catch (failure) {
      if (authLost(failure)) return;
      const field = fieldErrors(failure)[0];
      setError(
        <Alert severity="error" role="alert">
          {i18n._(field ? engineFieldMessage(field.code) : engineProblem(failure))}
        </Alert>,
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "flex-start", mt: 2 }}>
      <TextField select size="small" label={t`Forget`} value={kind} onChange={(event) => setKind(event.target.value)} sx={{ flex: "1 1 200px" }}>
        <MenuItem value="all">
          <Trans>Everything learned</Trans>
        </MenuItem>
        <MenuItem value="global">
          <Trans>The whole server's scope</Trans>
        </MenuItem>
        <MenuItem value="domain">
          <Trans>One domain</Trans>
        </MenuItem>
        <MenuItem value="user">
          <Trans>One user</Trans>
        </MenuItem>
      </TextField>
      {needsTarget && (
        <TextField
          size="small"
          label={kind === "domain" ? t`Domain` : t`User's address`}
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          sx={{ flex: "2 1 220px" }}
          slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
        />
      )}
      <Button variant="outlined" color="error" startIcon={<RestartAltIcon />} disabled={needsTarget && !target.trim()} onClick={() => setOpen(true)}>
        <Trans>Forget…</Trans>
      </Button>
      <ConfirmDialog
        open={open}
        title={t`Forget what the classifier learned?`}
        confirmLabel={t`Forget`}
        destructive
        busy={busy}
        requireText={RESET}
        error={error}
        onClose={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={() => void confirm()}
      >
        <Trans>
          This can't be undone. Until the classifier learns enough again, it adds nothing to the score of mail for this scope. Scope:{" "}
          <span dir="ltr">{scope}</span>
        </Trans>
      </ConfirmDialog>
    </Box>
  );
}

function Bayes() {
  const { t } = useLingui();
  const stats = useLoad((signal) => bayesApi.stats(signal), "bayes-stats");
  return (
    <Surface
      title={t`Bayesian classifier`}
      description={t`Learns words and features of spam and good mail from what users move into and out of Junk, per user, per domain and for the whole server. Below the minimum it adds nothing.`}
      padded
    >
      <FieldGrid columns={3}>
        <EngineNumberField path="bayes.minSpam" whole label={t`Spam needed before it counts`} />
        <EngineNumberField path="bayes.minHam" whole label={t`Good mail needed before it counts`} />
        <EngineNumberField
          path="bayes.dailyUserLimit"
          whole
          label={t`Lessons per user and day`}
          helperText={t`More are ignored, so nobody can poison it.`}
        />
        <EngineNumberField path="bayes.spamThreshold" label={t`Spam from a probability of`} helperText={t`Above 0.5, at most 1.`} />
        <EngineNumberField path="bayes.hamThreshold" label={t`Good mail below a probability of`} helperText={t`Below 0.5.`} />
        <EngineNumberField path="bayes.maxTokens" whole label={t`Tokens per message`} />
        <EngineNumberField path="bayes.tokenTtlDays" whole label={t`Forget unused tokens after (days)`} />
      </FieldGrid>
      <EngineSwitch path="bayes.scopes.user" label={t`Learn per user`} fallback />
      <EngineSwitch path="bayes.scopes.domain" label={t`Learn per domain`} fallback />
      <EngineSwitch path="bayes.scopes.global" label={t`Learn for the whole server`} fallback />
      <EngineSwitch
        path="bayes.globalFromFeedback"
        label={t`Let users' moves teach the whole server too`}
        description={t`Off: only administrators' training teaches the whole server, so one organization's choices never change another's mail.`}
      />
      <Typography variant="subtitle2" component="h3" sx={{ mt: 3, mb: 1 }}>
        <Trans>What it learned</Trans>
      </Typography>
      {stats.error ? <Unavailable error={stats.error} onRetry={stats.reload} /> : stats.data ? <BayesNumbers stats={stats.data} /> : <Loading />}
      <BayesReset onDone={stats.reload} />
    </Surface>
  );
}

function percent(value: number | undefined, intl: string): string {
  return value === undefined ? "–" : new Intl.NumberFormat(intl, { style: "percent", maximumFractionDigits: 1 }).format(value);
}

function Metrics({ metrics }: { metrics: ModelMetrics | null | undefined }) {
  const { intl } = useLocale();
  if (!metrics) return <span>–</span>;
  return (
    <Box component="dl" sx={{ m: 0, display: "grid", gridTemplateColumns: "auto auto", columnGap: 1, fontSize: 13 }}>
      <dt>
        <Trans>Accuracy</Trans>
      </dt>
      <dd style={{ margin: 0 }}>{percent(metrics.accuracy, intl)}</dd>
      <dt>
        <Trans>Good mail caught</Trans>
      </dt>
      <dd style={{ margin: 0 }}>{percent(metrics.falsePositiveRate, intl)}</dd>
      <dt>
        <Trans>Spam missed</Trans>
      </dt>
      <dd style={{ margin: 0 }}>{percent(metrics.falseNegativeRate, intl)}</dd>
      <dt>
        <Trans>Log loss</Trans>
      </dt>
      <dd style={{ margin: 0 }} dir="ltr">
        {metrics.logLoss === undefined ? "–" : metrics.logLoss.toFixed(3)}
      </dd>
    </Box>
  );
}

/** Follows a model training until it ends, then reloads the versions. */
/** A training this page started that did not give a version. */
type TrainingFailure = { job: string } | { cancelled: true } | { error: unknown };

function useModelTraining(onEnded: () => void): { jobId: string | null; failure: TrainingFailure | null; start: (id: string) => void } {
  const authLost = useAuthLost();
  const [jobId, setJobId] = useState<string | null>(null);
  const [failure, setFailure] = useState<TrainingFailure | null>(null);
  useEffect(() => {
    if (!jobId) return;
    const created = new Poller(
      async (signal) => {
        try {
          const job = await bayesApi.job(jobId, signal);
          if (jobActive(job)) return;
          if (job.state === "cancelled") setFailure({ cancelled: true });
          else if (job.state !== "done") setFailure({ job: job.error ?? job.state });
        } catch (error) {
          // A lost session ends like everywhere else.
          if (authLost(error)) {
            setJobId(null);
            return;
          }
          // Without the jobs endpoint, the versions list is all there is; any other failure ends following it.
          if (!(error instanceof ProblemError && error.status === 404)) setFailure({ error: signal.aborted ? new TimeoutError() : error });
        }
        setJobId(null);
        onEnded();
      },
      { intervalMs: POLLING.modelMs },
    );
    const visible = () => created.setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", visible);
    visible();
    created.setWanted(true);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      created.dispose();
    };
  }, [jobId, onEnded, authLost]);
  const start = (id: string) => {
    setFailure(null);
    setJobId(id);
  };
  return { jobId, failure, start };
}

function VersionRow({ version, onActivate, busy }: { version: ModelVersion; onActivate: (version: ModelVersion) => void; busy: boolean }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const judgement = version.metrics?.judgement;
  return (
    <TableRow>
      <TableCell sx={{ verticalAlign: "top" }}>
        <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
          <Typography component="span" sx={{ fontWeight: 700 }}>
            {t`Version ${version.version}`}
          </Typography>
          {version.active && <Chip size="small" color="success" label={t`Active`} />}
        </Box>
        <Typography variant="body2" color="text.secondary">
          {formatDateTime(version.createdAt, intl)} · <span dir="ltr">{version.createdBy}</span>
        </Typography>
        {judgement && (
          <Typography variant="body2" color="text.secondary">
            {judgement.reason}
          </Typography>
        )}
      </TableCell>
      <TableCell sx={{ verticalAlign: "top" }}>{formatNumber(version.samples, intl)}</TableCell>
      <TableCell sx={{ verticalAlign: "top" }}>
        <Metrics metrics={version.metrics?.validation} />
      </TableCell>
      <TableCell align="right" sx={{ verticalAlign: "top" }}>
        {!version.active && (
          <Button size="small" variant="outlined" onClick={() => onActivate(version)} disabled={busy}>
            <Trans>Use this version</Trans>
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

function Models() {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const toast = useToast();
  const authLost = useAuthLost();
  const models = useLoad((signal) => modelsApi.list(signal), "ml-models");
  const { reload } = models;
  const training = useModelTraining(reload);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [activating, setActivating] = useState<ModelVersion | null>(null);
  const [busy, setBusy] = useState(false);
  const [activateError, setActivateError] = useState<unknown>(null);
  const list: ModelList | null = models.data;
  const active = list?.items.find((version) => version.active) ?? null;
  const enough = list ? list.corpus.spam >= list.minSamples && list.corpus.ham >= list.minSamples : false;

  const train = async () => {
    setStarting(true);
    setError(null);
    try {
      const job = await timed((signal) => modelsApi.train(signal));
      training.start(job.id);
      toast(t`Training started. The new version appears here when it is done.`);
    } catch (failure) {
      if (!authLost(failure)) setError(failure);
    } finally {
      setStarting(false);
    }
  };
  const activate = async () => {
    if (!activating) return;
    setBusy(true);
    setActivateError(null);
    try {
      await timed((signal) => modelsApi.activate(activating.id, signal));
      toast(t`Version ${activating.version} is now in use.`);
      setActivating(null);
      reload();
    } catch (failure) {
      if (!authLost(failure)) setActivateError(failure);
    } finally {
      setBusy(false);
    }
  };
  const rollback = activating && active && activating.version < active.version;

  return (
    <Surface
      title={t`Statistical model`}
      description={t`A logistic regression trained in the background from the messages administrators trained and, if you allow it, users' moves. Each training is a version you can compare, use or roll back.`}
      actions={
        <Button
          variant="contained"
          startIcon={starting || training.jobId ? <CircularProgress size={16} color="inherit" /> : <ModelTrainingIcon />}
          onClick={() => void train()}
          disabled={starting || Boolean(training.jobId) || !list || !enough}
        >
          {training.jobId ? <Trans>Training…</Trans> : <Trans>Train now</Trans>}
        </Button>
      }
      padded
    >
      {error ? (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          {i18n._(engineProblem(error))}
        </Alert>
      ) : null}
      {training.failure ? (
        <Alert severity={"cancelled" in training.failure ? "info" : "error"} role="alert" sx={{ mb: 2 }}>
          {"cancelled" in training.failure ? (
            <Trans>The training was cancelled.</Trans>
          ) : "job" in training.failure ? (
            <Trans>
              The training failed: <span dir="ltr">{training.failure.job}</span>
            </Trans>
          ) : (
            <>
              <Trans>The training could not be followed:</Trans> {i18n._(engineProblem(training.failure.error))}
            </>
          )}
        </Alert>
      ) : null}
      <FieldGrid columns={3}>
        <EngineNumberField path="ml.minSamples" whole label={t`Samples of each kind needed`} />
        <EngineNumberField path="ml.maxCorpus" whole label={t`Samples kept of each kind`} />
        <EngineNumberField path="ml.retrainHours" whole label={t`Train again every (hours)`} helperText={t`0: only when you ask.`} />
        <EngineNumberField path="ml.spamThreshold" label={t`Spam from a probability of`} />
        <EngineNumberField path="ml.hamThreshold" label={t`Good mail below a probability of`} />
        <EngineNumberField
          path="ml.dimensionBits"
          whole
          label={t`Feature bits`}
          helperText={t`From 10 to 24. Versions trained with other bits can't be used.`}
        />
        <EngineNumberField path="ml.epochs" whole label={t`Training passes`} />
        <EngineNumberField path="ml.learningRate" label={t`Learning rate`} />
        <EngineNumberField path="ml.l2" label={t`L2 regularization`} />
      </FieldGrid>
      <EngineSwitch
        path="ml.learnFromFeedback"
        label={t`Learn from users' moves into and out of Junk`}
        description={t`Off: the model learns only from administrators' training and imported files.`}
      />
      <Typography variant="subtitle2" component="h3" sx={{ mt: 3, mb: 1 }}>
        <Trans>Versions</Trans>
      </Typography>
      {models.error ? (
        <Unavailable error={models.error} onRetry={reload} />
      ) : !list ? (
        <Loading />
      ) : (
        <>
          <Typography variant="body2" sx={{ mb: 1.5 }}>
            <Trans>
              Samples: {formatNumber(list.corpus.spam, intl)} spam and {formatNumber(list.corpus.ham, intl)} good mail; at least{" "}
              {formatNumber(list.minSamples, intl)} of each are needed to train.
            </Trans>{" "}
            {list.installedVersion !== null ? t`This server uses version ${list.installedVersion}.` : t`This server uses no version yet.`}
          </Typography>
          {!enough && (
            <Alert severity="info" role="note" sx={{ mb: 1.5 }}>
              <Trans>
                There are not enough samples yet, so training is not possible. Train the Bayesian classifier from files or mailboxes in the Training
                tab: the same messages feed the model.
              </Trans>
            </Alert>
          )}
          {list.items.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              <Trans>No version has been trained yet.</Trans>
            </Typography>
          ) : (
            <TableContainer>
              <Table size="small" aria-label={t`Model versions`}>
                <TableHead>
                  <TableRow>
                    <TableCell>
                      <Trans>Version</Trans>
                    </TableCell>
                    <TableCell>
                      <Trans>Samples</Trans>
                    </TableCell>
                    <TableCell>
                      <Trans>Validation</Trans>
                    </TableCell>
                    <TableCell align="right">
                      <Trans>Actions</Trans>
                    </TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {list.items.map((version) => (
                    <VersionRow key={version.id} version={version} busy={busy} onActivate={setActivating} />
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </>
      )}
      <ConfirmDialog
        open={activating !== null}
        title={rollback ? t`Roll back to version ${activating?.version}?` : t`Use version ${activating?.version}?`}
        confirmLabel={rollback ? t`Roll back` : t`Use it`}
        busy={busy}
        error={
          activateError ? (
            <Alert severity="error" role="alert">
              {i18n._(engineProblem(activateError))}
            </Alert>
          ) : undefined
        }
        onClose={() => {
          setActivating(null);
          setActivateError(null);
        }}
        onConfirm={() => void activate()}
      >
        <Trans>Every server switches to this version within a minute; this one at once. You can switch back at any time.</Trans>
      </ConfirmDialog>
    </Surface>
  );
}

function Form() {
  const { draft } = useEngine();
  if (!draft) return null;
  return (
    <>
      <Bayes />
      <Models />
    </>
  );
}

/** The Bayesian classifier and the statistical model: settings, what they learned, versions. */
export function ClassifiersPanel() {
  return (
    <EngineSection>
      <Form />
    </EngineSection>
  );
}
