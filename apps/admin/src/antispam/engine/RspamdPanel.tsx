import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import CableIcon from "@mui/icons-material/Cable";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Link from "@mui/material/Link";
import Skeleton from "@mui/material/Skeleton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useEffect, useRef, useState } from "react";
import { engineApi, REDACTED, type Disagreement, type RspamdTest } from "../../api/engine.ts";
import { fieldErrors } from "../../api/http.ts";
import { useAuthLost } from "../../auth/session.tsx";
import { hideBelow, visuallyHidden } from "../../components/styles.ts";
import { Surface } from "../../components/Surface.tsx";
import { formatDateTime, formatNumber } from "../../format.ts";
import { useLocale } from "../../i18n/i18n.tsx";
import { useLinkProps } from "../../router.tsx";
import { formatScore } from "../../tracking/format.ts";
import { usesRspamd } from "./document.ts";
import { useEngine } from "./EngineContext.tsx";
import { EngineSection } from "./EngineSection.tsx";
import { EngineListField, EngineNumberField, EngineSelect, EngineSwitch, EngineTextField, FieldGrid, useFieldError } from "./fields.tsx";
import { DISPOSITION_LABELS, engineFieldMessage, engineProblem, VALUE_REQUIRED } from "./text.ts";
import { timed } from "./timed.ts";

/** The password: never shown, only replaced or removed. */
function PasswordField() {
  const { t, i18n } = useLingui();
  const { controller, state, draft } = useEngine();
  const value = draft?.rspamd?.password ?? "";
  const saved = state.base?.settings.rspamd?.password === REDACTED;
  const fieldError = useFieldError("rspamd.password");
  // A saved password is not sent to another host: say why it is required.
  const error = state.fieldErrors["rspamd.password"] === VALUE_REQUIRED ? msgPasswordAgain : fieldError;
  const kept = value === REDACTED;
  return (
    <Box>
      <TextField
        label={t`Password`}
        type="password"
        value={value}
        onFocus={(event) => {
          // A saved password is shown as stars; typing replaces it whole.
          if (kept) event.target.select();
        }}
        onChange={(event) => controller.set("rspamd.password", event.target.value)}
        error={Boolean(error)}
        helperText={
          error
            ? i18n._(error)
            : kept
              ? t`A password is saved. It is never shown; type a new one to replace it.`
              : t`Sent as Rspamd's Password header. Leave empty if Rspamd has none.`
        }
        disabled={state.busy === "save"}
        fullWidth
        slotProps={{ htmlInput: { dir: "ltr", autoComplete: "new-password", spellCheck: false } }}
      />
      {saved && (
        <Box sx={{ display: "flex", gap: 1, mt: 0.5 }}>
          {value !== "" && (
            <Button size="small" onClick={() => controller.set("rspamd.password", "")}>
              <Trans>Remove the password</Trans>
            </Button>
          )}
          {!kept && (
            <Button size="small" onClick={() => controller.set("rspamd.password", REDACTED)}>
              <Trans>Keep the saved password</Trans>
            </Button>
          )}
        </Box>
      )}
    </Box>
  );
}

function TestResult({ result }: { result: RspamdTest }) {
  const { intl } = useLocale();
  const ms = formatNumber(result.latencyMs, intl);
  return (
    <Box role="status" sx={{ mt: 2 }}>
      {result.ok ? (
        <Alert severity="success">
          {result.version ? (
            <Trans>
              Rspamd {result.version} answered in {ms} ms.
            </Trans>
          ) : (
            <Trans>Rspamd answered in {ms} ms.</Trans>
          )}
        </Alert>
      ) : (
        <Alert severity="error">
          <Trans>Rspamd did not answer:</Trans> <span dir="ltr">{result.error}</span>
        </Alert>
      )}
      {result.controller && (
        <Alert severity={result.controller.ok ? "success" : "error"} sx={{ mt: 1 }}>
          {result.controller.ok ? (
            <Trans>The controller accepted the password.</Trans>
          ) : (
            <>
              <Trans>The controller (for learning) failed:</Trans> <span dir="ltr">{result.controller.error}</span>
            </>
          )}
        </Alert>
      )}
    </Box>
  );
}

const msgPasswordAgain = msg`The address changed, so the saved password is not sent there. Type the password again.`;

/** Tests the values as typed, saved or not. */
function ConnectionTest() {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const { draft } = useEngine();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RspamdTest | null>(null);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  // The button is disabled while a test runs, so one test answers at a time.
  const test = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const answer = await timed((signal) => engineApi.testRspamd(draft.rspamd, signal));
      setResult(answer);
    } catch (failure) {
      if (authLost(failure)) return;
      const fields = fieldErrors(failure);
      setError(
        fields.length > 0
          ? fields[0]!.field === "rspamd.password" && fields[0]!.code === "value.required"
            ? msgPasswordAgain
            : engineFieldMessage(fields[0]!.code)
          : engineProblem(failure),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box>
      <Button
        variant="outlined"
        startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <CableIcon />}
        onClick={() => void test()}
        disabled={busy || !draft}
      >
        <Trans>Test connection</Trans>
      </Button>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        <Trans>Tests what is in the form, saved or not. No message is sent.</Trans>
      </Typography>
      {error && (
        <Alert severity="error" role="alert" sx={{ mt: 2 }}>
          {i18n._(error)}
        </Alert>
      )}
      {result && <TestResult result={result} />}
      {/* Always there, so screen readers announce when it starts testing. */}
      <Box component="span" aria-live="polite" sx={visuallyHidden}>
        {busy ? t`Testing…` : ""}
      </Box>
    </Box>
  );
}

function DisagreementRow({ item }: { item: Disagreement }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const link = useLinkProps();
  const label = (disposition: string) => (DISPOSITION_LABELS[disposition] ? i18n._(DISPOSITION_LABELS[disposition]!) : disposition);
  const trace = item.traceId ? link({ page: "tracking", search: new URLSearchParams({ trace: item.traceId }).toString() }) : null;
  return (
    <TableRow>
      <TableCell>
        <Typography variant="body2">{formatDateTime(item.at, intl)}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
          <span dir="ltr">{item.sender || t`(empty sender)`}</span>
        </Typography>
        <Typography variant="body2" sx={{ overflowWrap: "anywhere" }} dir="auto">
          {item.subject ?? t`(no subject)`}
        </Typography>
      </TableCell>
      <TableCell>
        {label(item.native)} <span dir="ltr">({formatScore(item.nativeScore, intl)})</span>
        {item.primary === "native" && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
            <Trans>decided</Trans>
          </Typography>
        )}
      </TableCell>
      <TableCell>
        {label(item.rspamd)} <span dir="ltr">({formatScore(item.rspamdScore, intl)})</span>
        {item.primary === "rspamd" && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
            <Trans>decided</Trans>
          </Typography>
        )}
      </TableCell>
      <TableCell sx={hideBelow("sm")}>
        {trace ? (
          <Link href={trace.href} onClick={trace.onClick}>
            <Trans>Message trace</Trans>
          </Link>
        ) : (
          "–"
        )}
      </TableCell>
    </TableRow>
  );
}

/**
 * The disagreements, page by page. Each page is asked for once per click;
 * a failed one is shown with a retry, and an answer for a page the list has
 * moved past (a retry, a newer click) is dropped.
 */
function useDisagreements() {
  const authLost = useAuthLost();
  const [items, setItems] = useState<Disagreement[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef(0);
  const fetchPage = async (after: string | null) => {
    const mine = ++latest.current;
    try {
      const page = await timed((signal) => engineApi.disagreements(after, 50, signal));
      if (mine !== latest.current) return;
      setItems((previous) =>
        after === null ? page.items : [...previous, ...page.items.filter((item) => !previous.some((old) => old.id === item.id))],
      );
      setNext(page.next);
      setLoaded(true);
      setError(null);
    } catch (failure) {
      if (mine !== latest.current || authLost(failure)) return;
      setError(failure);
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  };
  useEffect(() => {
    const first = timed((signal) => engineApi.disagreements(null, 50, signal));
    const mine = ++latest.current;
    first.then(
      (page) => {
        if (mine !== latest.current) return;
        setItems(page.items);
        setNext(page.next);
        setLoaded(true);
        setLoading(false);
      },
      (failure: unknown) => {
        if (mine !== latest.current || authLost(failure)) return;
        setError(failure);
        setLoading(false);
      },
    );
    return () => {
      latest.current += 1;
    };
  }, [authLost]);
  const load = (after: string | null) => {
    setLoading(true);
    void fetchPage(after);
  };
  return { items, next, loaded, loading, error, more: () => load(next), retry: () => load(loaded ? next : null) };
}

function Disagreements() {
  const { t, i18n } = useLingui();
  const { items, next, loaded, loading, error, more, retry } = useDisagreements();
  return (
    <Surface
      title={t`Shadow mode: where the engines disagree`}
      description={t`In shadow mode both engines judge each message; one decides and the other is recorded. These messages would have gone elsewhere with the other engine.`}
    >
      {error ? (
        <Box sx={{ px: { xs: 2, sm: 3 }, pb: 2 }}>
          <Alert
            severity="error"
            role="alert"
            action={
              <Button color="inherit" size="small" onClick={retry} disabled={loading}>
                <Trans>Try again</Trans>
              </Button>
            }
          >
            {loaded ? <Trans>More disagreements could not be loaded:</Trans> : <Trans>The disagreements could not be loaded:</Trans>}{" "}
            {i18n._(engineProblem(error))}
          </Alert>
        </Box>
      ) : null}
      {!loaded && !error ? (
        <Box sx={{ px: { xs: 2, sm: 3 }, pb: 2 }}>
          <Skeleton height={40} />
        </Box>
      ) : loaded && items.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ px: { xs: 2, sm: 3 }, pb: 2.5 }}>
          <Trans>No disagreement recorded.</Trans>
        </Typography>
      ) : items.length > 0 ? (
        <>
          <TableContainer>
            <Table size="small" aria-label={t`Disagreements`}>
              <TableHead>
                <TableRow>
                  <TableCell>
                    <Trans>Message</Trans>
                  </TableCell>
                  <TableCell>
                    <Trans>Built-in</Trans>
                  </TableCell>
                  <TableCell>
                    <Trans>Rspamd</Trans>
                  </TableCell>
                  <TableCell sx={hideBelow("sm")}>
                    <Trans>Details</Trans>
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {items.map((item) => (
                  <DisagreementRow key={item.id} item={item} />
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          {next && !error && (
            <Box sx={{ p: 2, display: "flex", justifyContent: "center" }}>
              <Button onClick={more} disabled={loading}>
                <Trans>Show more</Trans>
              </Button>
            </Box>
          )}
        </>
      ) : null}
    </Surface>
  );
}

function Form() {
  const { t } = useLingui();
  const { draft } = useEngine();
  if (!draft) return null;
  const used = usesRspamd(String(draft.mode));
  return (
    <>
      {!used && (
        <Alert severity="info" role="note" sx={{ mb: 3 }}>
          <Trans>The engine runs without Rspamd. Choose a mode that uses it in the Content filter tab once the connection works.</Trans>
        </Alert>
      )}
      <Surface
        title={t`Connection`}
        description={t`Rspamd runs next to this server; message content goes to it, and nowhere else. Use http on the same host or a private network.`}
        padded
      >
        <FieldGrid>
          <EngineTextField path="rspamd.url" label={t`Worker address`} helperText={t`Such as http://127.0.0.1:11333.`} />
          <EngineTextField path="rspamd.controllerUrl" label={t`Controller address`} helperText={t`For learning, such as http://127.0.0.1:11334.`} />
          <PasswordField />
          <EngineNumberField path="rspamd.timeoutMs" whole label={t`Time limit (ms)`} helperText={t`From 100 to 120000.`} />
        </FieldGrid>
        <EngineSwitch
          path="rspamd.insecureTls"
          label={t`Accept a certificate that doesn't verify`}
          description={t`Only for an https Rspamd with a self-signed certificate on a network you trust.`}
        />
        <ConnectionTest />
      </Surface>
      <Surface title={t`When Rspamd fails`} padded>
        <FieldGrid columns={3}>
          <EngineSelect
            path="rspamd.failurePolicy"
            label={t`Then`}
            options={Object.entries({
              native: t`Use the built-in engine's score`,
              accept: t`Add no content score`,
              tempfail: t`Ask the sender to try again later`,
            })}
          />
          <EngineNumberField path="rspamd.breaker.failures" whole label={t`Failures in a row before pausing`} />
          <EngineNumberField path="rspamd.breaker.openSeconds" whole label={t`Pause for (seconds)`} />
        </FieldGrid>
        <Typography variant="body2" color="text.secondary">
          <Trans>After that many failures Rspamd is left alone for the pause; then one message tries it again.</Trans>
        </Typography>
      </Surface>
      <Surface title={t`Scoring and learning`} padded>
        <FieldGrid>
          <EngineNumberField
            path="rspamd.weight"
            label={t`Weight of Rspamd's scores`}
            helperText={t`From 0 to 10; 1 takes Rspamd's scores as they are.`}
          />
          <EngineListField
            path="rspamd.suppress"
            patterns
            label={t`Symbols to ignore (hybrid mode)`}
            helperText={t`Rspamd's checks the built-in engine already does. * matches anything, such as R_SPF_*.`}
          />
        </FieldGrid>
        <EngineSwitch
          path="rspamd.learn"
          label={t`Teach Rspamd what users move into and out of Junk`}
          description={t`Needs the controller address, and the password if Rspamd has one.`}
        />
      </Surface>
    </>
  );
}

/** Rspamd's connection, scoring and learning, and shadow mode's disagreements. */
export function RspamdPanel() {
  return (
    <>
      <EngineSection>
        <Form />
      </EngineSection>
      <Disagreements />
    </>
  );
}
