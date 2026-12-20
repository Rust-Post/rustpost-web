import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import FormControlLabel from "@mui/material/FormControlLabel";
import Switch from "@mui/material/Switch";
import ScienceIcon from "@mui/icons-material/ScienceOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Skeleton from "@mui/material/Skeleton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { ProblemError } from "@rustpost/jmap-client";
import { MONO_STACK } from "@rustpost/ui";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { classifyApi, type ClassifyStatus, type ClassifyTest } from "../../api/classify.ts";
import { fieldErrors } from "../../api/http.ts";
import { useAuthLost } from "../../auth/session.tsx";
import { Surface } from "../../components/Surface.tsx";
import { useLoad } from "../../components/useLoad.ts";
import { formatBytes, formatDateTime, formatNumber } from "../../format.ts";
import { useLocale } from "../../i18n/i18n.tsx";
import { analyzerOf, getPath, sameJson } from "./document.ts";
import { useEngine } from "./EngineContext.tsx";
import { EngineSection } from "./EngineSection.tsx";
import { EngineNumberField, EngineSwitch, EngineTextField, FieldGrid } from "./fields.tsx";
import { engineFieldMessage, engineProblem } from "./text.ts";
import { timed } from "./timed.ts";

const MODEL_NAMES: Record<string, MessageDescriptor> = {
  phishing: msg`Phishing and scam detector`,
  zeroShot: msg`Category classifier`,
};

const LLM = "llm";

/**
 * A switch of the `llm` analyzer. It writes the whole analyzer: a partial
 * one would take the general defaults (observe off), not the detector's
 * (off and observing).
 */
function DetectorSwitch({ field, label, description }: { field: "enabled" | "observe"; label: string; description?: string }) {
  const { controller, state, draft } = useEngine();
  const descriptionId = useId();
  if (!draft || !state.base) return null;
  const current = analyzerOf(draft, LLM);
  const path = `analyzers.${LLM}`;
  const set = (checked: boolean) => {
    const next = { ...current, [field]: checked };
    // Back to what is saved is no change.
    controller.set(path, sameJson(next, analyzerOf(state.base!.settings, LLM)) ? getPath(state.base!.settings, path) : next);
  };
  return (
    <Box sx={{ mb: 1.5 }}>
      <FormControlLabel
        control={
          <Switch
            checked={current[field]}
            onChange={(_event, checked) => set(checked)}
            disabled={state.busy === "save"}
            slotProps={{ input: description ? { "aria-describedby": descriptionId } : {} }}
          />
        }
        label={label}
      />
      {description && (
        <Typography id={descriptionId} variant="body2" color="text.secondary" sx={{ maxWidth: 760, marginInlineStart: "54px" }}>
          {description}
        </Typography>
      )}
    </Box>
  );
}

function percent(value: number, intl: string): string {
  return new Intl.NumberFormat(intl, { style: "percent", maximumFractionDigits: 0 }).format(value);
}

function Status({ status }: { status: ClassifyStatus }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const n = (value: number) => formatNumber(value, intl);
  return (
    <>
      {!status.available && (
        <Alert severity="info" role="note" sx={{ mb: 2 }}>
          <Trans>
            This server was built without model support, so the local models never run. See "Building with model support" in the operator's guide.
          </Trans>
        </Alert>
      )}
      <TableContainer>
        <Table size="small" aria-label={t`Models on this server`}>
          <TableHead>
            <TableRow>
              <TableCell>
                <Trans>Model</Trans>
              </TableCell>
              <TableCell>
                <Trans>State</Trans>
              </TableCell>
              <TableCell align="right">
                <Trans>Size</Trans>
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {status.models.map((model) => (
              <TableRow key={model.model}>
                <TableCell sx={{ verticalAlign: "top" }}>
                  <Typography component="span" sx={{ display: "block", fontWeight: 600 }}>
                    {MODEL_NAMES[model.model] ? i18n._(MODEL_NAMES[model.model]!) : model.model}
                  </Typography>
                  {model.name && (
                    <Typography
                      component="span"
                      variant="body2"
                      color="text.secondary"
                      dir="ltr"
                      sx={{ display: "block", fontFamily: MONO_STACK, fontSize: 13 }}
                    >
                      {model.name}
                    </Typography>
                  )}
                </TableCell>
                <TableCell sx={{ verticalAlign: "top" }}>
                  {model.loaded ? (
                    <Chip size="small" color="success" label={t`Loaded`} />
                  ) : model.loading ? (
                    <Chip size="small" label={t`Loading`} />
                  ) : model.wanted ? (
                    <Chip size="small" color="warning" label={t`Not loaded`} />
                  ) : (
                    <Chip size="small" label={t`Not in use`} />
                  )}
                  {model.error && (
                    <Typography variant="body2" color="error" sx={{ mt: 0.5 }}>
                      {model.error}
                    </Typography>
                  )}
                </TableCell>
                <TableCell align="right" sx={{ verticalAlign: "top" }}>
                  {model.bytes === null ? "–" : formatBytes(model.bytes, intl)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <Typography variant="subtitle2" component="h3" sx={{ mt: 2.5, mb: 1 }}>
        <Trans>Categories set on delivered mail</Trans>
      </Typography>
      <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap", mb: 1.5 }}>
        {status.labels.map((label) => (
          <Chip key={label} size="small" variant="outlined" label={<span dir="ltr">{label}</span>} />
        ))}
      </Box>
      <Typography variant="body2" role="status">
        {status.enabled ? (
          <Trans>
            Waiting: {n(status.queue.pending)}. Done: {n(status.queue.done)}. Skipped: {n(status.queue.skipped)}. Failed: {n(status.queue.failed)}.
          </Trans>
        ) : (
          <Trans>Categories are off: delivered mail gets no category keywords.</Trans>
        )}
      </Typography>
      {status.errors.length > 0 && (
        <>
          <Typography variant="subtitle2" component="h3" sx={{ mt: 2.5, mb: 1 }}>
            <Trans>Recent errors on this server</Trans>
          </Typography>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {status.errors.map((error, index) => (
              <li key={index}>
                <Typography variant="body2">
                  {formatDateTime(error.at, intl)}: <span dir="ltr">{error.error}</span>
                </Typography>
              </li>
            ))}
          </Box>
        </>
      )}
    </>
  );
}

function TestBox() {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const authLost = useAuthLost();
  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [result, setResult] = useState<ClassifyTest | null>(null);
  const inflight = useRef<AbortController | null>(null);
  useEffect(() => () => inflight.current?.abort(), []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    setBusy(true);
    setError(null);
    try {
      const answer = await timed((signal) => classifyApi.test(raw, signal), { limitMs: 60_000, signal: controller.signal });
      if (inflight.current === controller) setResult(answer);
    } catch (failure) {
      if (controller.signal.aborted || authLost(failure)) return;
      const field = fieldErrors(failure)[0];
      setResult(null);
      setError(field ? engineFieldMessage(field.code) : engineProblem(failure));
    } finally {
      if (inflight.current === controller) {
        inflight.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <Box component="form" onSubmit={submit} noValidate>
      <TextField
        label={t`Message to classify`}
        value={raw}
        onChange={(event) => setRaw(event.target.value)}
        multiline
        minRows={6}
        maxRows={16}
        fullWidth
        error={Boolean(error)}
        helperText={error ? i18n._(error) : t`The whole message, header fields included. Nothing is stored, delivered or learned.`}
        slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, style: { fontFamily: MONO_STACK, fontSize: 13 } } }}
      />
      <Box sx={{ display: "flex", justifyContent: "flex-end", mt: 2 }}>
        <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <ScienceIcon />}>
          <Trans>Classify</Trans>
        </Button>
      </Box>
      {result && (
        <Box role="region" aria-label={t`Classification`} sx={{ mt: 2 }}>
          {result.errors.map((message, index) => (
            <Alert key={index} severity="warning" sx={{ mb: 1 }}>
              <span dir="ltr">{message}</span>
            </Alert>
          ))}
          {result.phishing && (
            <Typography variant="body2" sx={{ mb: 1.5 }}>
              <Trans>
                Phishing or scam: {percent(result.phishing.fraud, intl)}. Advertising: {percent(result.phishing.spam, intl)}. Legitimate:{" "}
                {percent(result.phishing.legitimate, intl)}.
              </Trans>
            </Typography>
          )}
          <Typography variant="body2" sx={{ mb: 1 }}>
            {result.keywords.length > 0 ? (
              <Trans>
                Keywords it would set: <span dir="ltr">{result.keywords.join(", ")}</span>
              </Trans>
            ) : (
              <Trans>It would set no category keyword.</Trans>
            )}
          </Typography>
          <TableContainer>
            <Table size="small" aria-label={t`Categories`}>
              <TableHead>
                <TableRow>
                  <TableCell>
                    <Trans>Keyword</Trans>
                  </TableCell>
                  <TableCell align="right">
                    <Trans>Probability</Trans>
                  </TableCell>
                  <TableCell>
                    <Trans>Set</Trans>
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {result.categories.map((category) => (
                  <TableRow key={category.keyword}>
                    <TableCell>
                      <span dir="ltr">{category.keyword}</span>
                    </TableCell>
                    <TableCell align="right">{percent(category.probability, intl)}</TableCell>
                    <TableCell>{category.chosen ? t`Yes` : t`No`}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </Box>
      )}
    </Box>
  );
}

function Settings() {
  const { t } = useLingui();
  return (
    <Surface
      title={t`Local models`}
      description={t`Two optional models that run on this server, on the CPU: a phishing and scam detector that adds to the score, and a classifier that sets category keywords (Finance, Travel, Invoices…) on delivered mail. No message leaves the server.`}
      padded
    >
      <DetectorSwitch
        field="enabled"
        label={t`Use the phishing and scam detector`}
        description={t`It loads the model in memory on every server. Start with "Observe only" and look at the traces before letting it count.`}
      />
      <DetectorSwitch field="observe" label={t`Observe only: record what it finds, count nothing`} />
      <EngineSwitch
        path="classify.enabled"
        label={t`Set category keywords on delivered mail`}
        description={t`New mail gets keywords such as rp-finance within seconds; mail already stored is not classified. The webmail shows them as labels.`}
      />
      <FieldGrid columns={3}>
        <EngineNumberField path="classify.phishingThreshold" label={t`Phishing from a probability of`} helperText={t`From 0.5 to 0.999.`} />
        <EngineNumberField path="classify.maxPerMessage" whole label={t`Keywords per message`} helperText={t`From 1 to 5.`} />
        <EngineNumberField path="classify.threads" whole label={t`Threads per inference`} helperText={t`From 1 to 16.`} />
      </FieldGrid>
      <EngineTextField path="classify.modelDir" label={t`Model directory`} helperText={t`Absolute, the same on every server.`} />
    </Surface>
  );
}

/** The local models: their settings, their state on this server, and a test. */
export function LocalModelsPanel() {
  const { t } = useLingui();
  const status = useLoad((signal) => timed((limited) => classifyApi.status(limited), { signal }), "classify-status");
  const unavailable = status.error instanceof ProblemError && status.error.code === "classify.unavailable";
  // A save of the switches changes which models are wanted: read their state again.
  const saves = useEngine().state.saved;
  const { reload } = status;
  const seenSaves = useRef(saves);
  useEffect(() => {
    if (saves === seenSaves.current) return;
    seenSaves.current = saves;
    reload();
  }, [saves, reload]);
  return (
    <>
      <EngineSection>
        <Settings />
      </EngineSection>
      <Surface
        title={t`On this server`}
        actions={
          <Button onClick={status.reload} disabled={status.loading}>
            <Trans>Refresh</Trans>
          </Button>
        }
        padded
      >
        {unavailable ? (
          <Alert severity="info" role="note">
            <Trans>This server runs without the local models.</Trans>
          </Alert>
        ) : status.error ? (
          <Alert
            severity="error"
            role="alert"
            action={
              <Button color="inherit" size="small" onClick={status.reload}>
                <Trans>Try again</Trans>
              </Button>
            }
          >
            <ErrorText error={status.error} />
          </Alert>
        ) : !status.data ? (
          <Skeleton height={44} />
        ) : (
          <Status status={status.data} />
        )}
      </Surface>
      {!unavailable && (
        <Surface title={t`Try the models`} description={t`What the loaded models make of a message.`} padded>
          <TestBox />
        </Surface>
      )}
    </>
  );
}

function ErrorText({ error }: { error: unknown }) {
  const { i18n } = useLingui();
  return <>{i18n._(engineProblem(error))}</>;
}
