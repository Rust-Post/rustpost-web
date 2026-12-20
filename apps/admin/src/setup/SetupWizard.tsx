import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import CircularProgress from "@mui/material/CircularProgress";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormHelperText from "@mui/material/FormHelperText";
import FormLabel from "@mui/material/FormLabel";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Link from "@mui/material/Link";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import Step from "@mui/material/Step";
import StepButton from "@mui/material/StepButton";
import StepLabel from "@mui/material/StepLabel";
import Stepper from "@mui/material/Stepper";
import TextField, { type TextFieldProps } from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { MONO_STACK } from "@rustpost/ui";
import { ProblemError } from "@rustpost/jmap-client";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { LETS_ENCRYPT_TERMS } from "../api/tls.ts";
import { AuthLayout } from "../auth/LoginPage.tsx";
import { formatDate } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { Done } from "./Done.tsx";
import {
  forgetToken,
  isAcmeReport,
  problemDetail,
  saveToken,
  setupApi,
  takeToken,
  type DatabaseReport,
  type Finished,
  type SetupApi,
  type SetupState,
  type StorageReport,
  type TlsReport,
} from "./api.ts";
import {
  ADMIN_LOCAL_PART,
  FIELDS,
  STEPS,
  answers,
  initialForm,
  storageAnswer,
  storageLocation,
  tlsAnswer,
  tlsCheckKey,
  type Backend,
  type SetupForm,
  type StepName,
  type TlsMode,
} from "./form.ts";
import { setupFieldErrors, setupProblem } from "./messages.ts";

const STEP_TITLES: Record<StepName, MessageDescriptor> = {
  database: msg`Database`,
  server: msg`Server and domain`,
  storage: msg`Message storage`,
  tls: msg`Certificate`,
  admin: msg`Administrator`,
  summary: msg`Review`,
};

/** Text fields of names, paths and keys: left to right in any language, no autocorrection. */
const technical = { htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", autoCorrect: "off" } } as const;

function Field(props: TextFieldProps & { error?: boolean }) {
  return <TextField fullWidth margin="normal" {...props} />;
}

function SecretField({
  label,
  value,
  onChange,
  autoComplete,
  error,
  helperText,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  error?: boolean;
  helperText?: ReactNode;
}) {
  const { t } = useLingui();
  const [shown, setShown] = useState(false);
  return (
    <Field
      label={label}
      type={shown ? "text" : "password"}
      autoComplete={autoComplete}
      value={value}
      error={error}
      helperText={helperText}
      onChange={(event) => onChange(event.target.value)}
      slotProps={{
        htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" },
        input: {
          endAdornment: (
            <InputAdornment position="end">
              <IconButton onClick={() => setShown((now) => !now)} edge="end" aria-label={shown ? t`Hide ${label}` : t`Show ${label}`}>
                {shown ? <VisibilityOffIcon /> : <VisibilityIcon />}
              </IconButton>
            </InputAdornment>
          ),
        },
      }}
    />
  );
}

/** A failure: the wizard's words, and the server's own below them when it gave any. */
function FailureAlert({ error }: { error: unknown }) {
  const { i18n } = useLingui();
  const detail = problemDetail(error);
  return (
    <Alert severity="error" role="alert" sx={{ my: 2 }}>
      {i18n._(setupProblem(error))}
      {detail && (
        <Box component="pre" dir="ltr" sx={{ mt: 1, mb: 0, fontFamily: MONO_STACK, fontSize: 12, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {detail}
        </Box>
      )}
    </Alert>
  );
}

/** Asks for the token when the page was opened without the link. */
function TokenPrompt({ onToken, error }: { onToken: (token: string) => void; error: unknown }) {
  const { t } = useLingui();
  const [token, setToken] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (token.trim()) onToken(token.trim().replace(/^.*#token=/, ""));
  };
  return (
    <Box component="form" onSubmit={submit} noValidate>
      <Typography variant="h1" sx={{ fontSize: 28, mb: 1 }}>
        <Trans>Set up RustPost</Trans>
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        <Trans>
          When the server started without a configuration, it wrote a one-time setup link to its log (for Docker:{" "}
          <Box component="code" dir="ltr">
            docker compose logs rustpost
          </Box>
          ). Open that link, or paste it or its token here.
        </Trans>
      </Typography>
      {error ? <FailureAlert error={error} /> : null}
      <Field label={t`Setup link or token`} value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" slotProps={technical} autoFocus />
      <Button type="submit" variant="contained" size="large" sx={{ mt: 2 }}>
        <Trans>Continue</Trans>
      </Button>
    </Box>
  );
}

export default function SetupWizard() {
  const { t } = useLingui();
  const [token, setToken] = useState<string | null>(() => takeToken());
  const [state, setState] = useState<SetupState | null>(null);
  const [error, setError] = useState<unknown>(null);
  const api = useMemo(() => (token ? setupApi(token) : null), [token]);

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    api.state().then(
      (loaded) => {
        if (!cancelled) setState(loaded);
      },
      (failure: unknown) => {
        if (cancelled) return;
        setError(failure);
        if (failure instanceof ProblemError && failure.status === 401) {
          forgetToken();
          setToken(null);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api]);

  const badge = (
    <>
      <BuildOutlinedIcon sx={{ fontSize: 14 }} />
      <Trans>Setup</Trans>
    </>
  );

  let content: ReactNode;
  if (!api) {
    content = (
      <TokenPrompt
        error={error}
        onToken={(next) => {
          saveToken(next);
          setError(null);
          setToken(next);
        }}
      />
    );
  } else if (state) {
    content = <Wizard api={api} state={state} />;
  } else if (error) {
    content = <FailureAlert error={error} />;
  } else {
    content = (
      <Box role="progressbar" aria-label={t`Loading`} sx={{ display: "grid", placeItems: "center", py: 6 }}>
        <CircularProgress />
      </Box>
    );
  }
  return (
    <AuthLayout maxWidth={760} badge={badge}>
      {content}
    </AuthLayout>
  );
}

/** The TLS check comes with the values it was made for (`tlsCheckKey`). */
type Reports = { database?: DatabaseReport; storage?: StorageReport; tls?: { key: string; report: TlsReport } };

function Wizard({ api, state }: { api: SetupApi; state: SetupState }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<SetupForm>(() => initialForm(state));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [fields, setFields] = useState<Record<string, MessageDescriptor>>({});
  const [reports, setReports] = useState<Reports>({});
  const [finished, setFinished] = useState<Finished | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const storageLabel = useId();
  const tlsLabel = useId();
  const name: StepName = STEPS[step]!;

  // Keyboard and screen reader users land on the new step's heading.
  useEffect(() => {
    heading.current?.focus();
  }, [step, finished]);

  const update = (patch: Partial<SetupForm>) => {
    setForm((now) => ({ ...now, ...patch }));
    setFailure(null);
  };
  const fieldError = (field: string) => (fields[field] ? i18n._(fields[field]) : undefined);

  /** Runs the current step's check; `advance` moves on when it passes. */
  const check = async (advance: boolean) => {
    setBusy(true);
    setFailure(null);
    setFields({});
    try {
      switch (name) {
        case "database": {
          const database = await api.database(form.url.trim());
          setReports((now) => ({ ...now, database }));
          break;
        }
        case "server": {
          const server = await api.server(form.hostname, form.domain);
          const email = form.email || `${ADMIN_LOCAL_PART}@${server.domain}`;
          update({ hostname: server.hostname, domain: server.domain, email });
          break;
        }
        case "storage": {
          const storage = await api.storage(storageAnswer(form));
          setReports((now) => ({ ...now, storage }));
          break;
        }
        case "tls": {
          if (form.tlsMode === "acme" && !form.agreeTerms) {
            setFields({ [FIELDS.agreeTerms]: msg`Accept Let's Encrypt's subscriber agreement to get a certificate from it.` });
            return;
          }
          const key = tlsCheckKey(form);
          const report = await api.tls(form.hostname, tlsAnswer(form));
          setReports((now) => ({ ...now, tls: { key, report } }));
          break;
        }
        case "admin": {
          if (form.password !== form.confirm) {
            setFields({ [FIELDS.confirm]: msg`The two passwords are different.` });
            return;
          }
          await api.admin(form.domain, answers(form).admin);
          break;
        }
        case "summary": {
          const done = await api.finish(answers(form));
          forgetToken();
          setFinished(done);
          return;
        }
      }
      if (advance) setStep((now) => Math.min(now + 1, STEPS.length - 1));
    } catch (error) {
      setFailure(error);
      setFields(setupFieldErrors(error));
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void check(true);
  };
  const back = () => {
    setFailure(null);
    setFields({});
    setStep((now) => Math.max(now - 1, 0));
  };

  if (finished) return <Done finished={finished} domain={form.domain} heading={heading} />;

  const success = (text: ReactNode) => (
    <Alert severity="success" role="status" sx={{ my: 2 }}>
      {text}
    </Alert>
  );
  const testButton = (label: string) => (
    <Button variant="outlined" onClick={() => void check(false)} disabled={busy}>
      {label}
    </Button>
  );

  let body: ReactNode;
  let test: ReactNode = null;
  switch (name) {
    case "database": {
      const report = reports.database;
      const domains = plural(report?.domains ?? 0, { one: "# domain", other: "# domains" });
      const users = plural(report?.users ?? 0, { one: "# user", other: "# users" });
      body = (
        <>
          <Typography color="text.secondary">
            <Trans>RustPost keeps everything but message bodies in PostgreSQL. Testing connects and creates or updates its tables.</Trans>
          </Typography>
          <Field
            label={t`PostgreSQL address`}
            value={form.url}
            onChange={(event) => update({ url: event.target.value })}
            error={Boolean(fields[FIELDS.url])}
            helperText={
              fieldError(FIELDS.url) ??
              (state.pgPasswordFromEnv
                ? t`The password can be left out: the server has one in PGPASSWORD.`
                : t`For example postgres://rustpost:password@localhost/rustpost`)
            }
            autoComplete="off"
            slotProps={technical}
          />
          {report &&
            success(
              report.domains > 0 || report.users > 0 ? (
                <Trans>Connected, and the tables are up to date. This database already has {domains} and {users}; setup adds to them.</Trans>
              ) : (
                <Trans>Connected, and the tables are up to date. The database is empty.</Trans>
              ),
            )}
        </>
      );
      test = testButton(t`Test connection`);
      break;
    }
    case "server":
      body = (
        <>
          <Field
            label={t`Server host name`}
            value={form.hostname}
            onChange={(event) => update({ hostname: event.target.value })}
            error={Boolean(fields[FIELDS.hostname])}
            helperText={fieldError(FIELDS.hostname) ?? t`The public name of this server, which MX records point to, such as mail.example.org.`}
            slotProps={technical}
          />
          <Field
            label={t`First mail domain`}
            value={form.domain}
            onChange={(event) => update({ domain: event.target.value })}
            error={Boolean(fields[FIELDS.domain])}
            helperText={fieldError(FIELDS.domain) ?? t`The domain to receive mail for, such as example.org. Add more in the admin console later.`}
            slotProps={technical}
          />
        </>
      );
      break;
    case "storage": {
      const report = reports.storage;
      const location = report?.location ?? "";
      const milliseconds = report?.elapsedMs ?? 0;
      body = (
        <>
          <FormControl sx={{ mt: 1 }}>
            <FormLabel id={storageLabel}>
              <Trans>Where message bodies are kept</Trans>
            </FormLabel>
            <RadioGroup aria-labelledby={storageLabel} value={form.backend} onChange={(_event, value) => update({ backend: value as Backend })}>
              <FormControlLabel value="fs" control={<Radio />} label={t`A directory on this server (simplest, for one server)`} />
              <FormControlLabel value="s3" control={<Radio />} label={t`An S3 bucket: AWS or a compatible service such as Garage, Cloudflare R2 or Backblaze B2 (needed for several servers)`} />
            </RadioGroup>
          </FormControl>
          {form.backend === "fs" ? (
            <Field
              label={t`Directory`}
              value={form.path}
              onChange={(event) => update({ path: event.target.value })}
              error={Boolean(fields[FIELDS.path])}
              helperText={fieldError(FIELDS.path) ?? t`On a local disk; back it up together with the database.`}
              slotProps={technical}
            />
          ) : (
            <>
              <Field
                label={t`Bucket`}
                value={form.bucket}
                onChange={(event) => update({ bucket: event.target.value })}
                error={Boolean(fields[FIELDS.bucket])}
                helperText={fieldError(FIELDS.bucket)}
                slotProps={technical}
              />
              <Field
                label={t`Endpoint`}
                value={form.endpoint}
                onChange={(event) => update({ endpoint: event.target.value })}
                helperText={t`Leave empty for AWS. For other services, their address, such as https://s3.example.net.`}
                slotProps={technical}
              />
              <Field
                label={t`Region`}
                value={form.region}
                onChange={(event) => update({ region: event.target.value })}
                helperText={t`us-east-1 when empty; Cloudflare R2 uses auto.`}
                slotProps={technical}
              />
              <Field
                label={t`Key prefix`}
                value={form.prefix}
                onChange={(event) => update({ prefix: event.target.value })}
                helperText={t`Optional: keys start with this, to share a bucket.`}
                slotProps={technical}
              />
              <FormControlLabel
                control={<Checkbox checked={form.forcePathStyle} onChange={(event) => update({ forcePathStyle: event.target.checked })} />}
                label={t`Use path-style addresses (bucket in the path, not in the host name)`}
              />
              <Field
                label={t`Access key ID`}
                value={form.accessKeyId}
                onChange={(event) => update({ accessKeyId: event.target.value })}
                autoComplete="off"
                slotProps={technical}
              />
              <SecretField
                label={t`Secret access key`}
                value={form.secretAccessKey}
                autoComplete="new-password"
                onChange={(secretAccessKey) => update({ secretAccessKey })}
                helperText={
                  state.s3CredentialsFromEnv
                    ? t`Can be left empty: the server has keys in its environment.`
                    : t`Saved in a file of its own next to the configuration, readable only by the server.`
                }
              />
            </>
          )}
          {report &&
            success(
              <Trans>
                Test passed: a test message was written to {location}, read back and deleted in {milliseconds} ms.
              </Trans>,
            )}
        </>
      );
      test = testButton(t`Test storage`);
      break;
    }
    case "tls": {
      // An answer for other values (another service, other files) isn't this choice's.
      const checked = reports.tls?.key === tlsCheckKey(form) ? reports.tls.report : undefined;
      const report = checked && !isAcmeReport(checked) ? checked : null;
      const acmeReport = checked && isAcmeReport(checked) ? checked : null;
      const names = report?.names.join(", ") || "-";
      const expires = report?.expiresAt ? formatDate(new Date(report.expiresAt * 1000).toISOString(), intl) : "";
      const addresses = acmeReport?.addresses.join(", ") ?? "";
      const hostname = form.hostname;
      body = (
        <>
          {!state.acme && (
            <Alert severity="info" role="note" sx={{ my: 1 }}>
              <Trans>Automatic certificates (ACME, such as Let's Encrypt) are not available yet. Use a certificate you already have, or a self-signed one for now.</Trans>
            </Alert>
          )}
          <FormControl sx={{ mt: 1 }}>
            <FormLabel id={tlsLabel}>
              <Trans>Certificate for {hostname}</Trans>
            </FormLabel>
            <RadioGroup
              aria-labelledby={tlsLabel}
              value={form.tlsMode}
              onChange={(_event, value) => {
                update({ tlsMode: value as TlsMode });
                setFields({});
              }}
            >
              {/* The values being checked can't change under the check. */}
              {state.acme && <FormControlLabel value="acme" control={<Radio />} disabled={busy} label={t`Get a certificate from Let's Encrypt`} />}
              <FormControlLabel value="files" control={<Radio />} disabled={busy} label={t`Certificate files on this server`} />
              <FormControlLabel value="selfSigned" control={<Radio />} disabled={busy} label={t`Make a self-signed certificate now`} />
            </RadioGroup>
          </FormControl>
          {form.tlsMode === "acme" ? (
            <>
              <Typography color="text.secondary" sx={{ mt: 1 }}>
                <Trans>
                  The server gets a free certificate for {hostname} as it starts, and renews it by itself. Let's Encrypt
                  checks that the name points to this server by connecting to it on port 443, so its DNS record must
                  already point here. Until the certificate arrives, the server uses a self-signed one.
                </Trans>
              </Typography>
              <Field
                label={t`Contact address (optional)`}
                type="email"
                value={form.acmeContact}
                disabled={busy}
                onChange={(event) => update({ acmeContact: event.target.value })}
                error={Boolean(fields[FIELDS.contact])}
                helperText={fieldError(FIELDS.contact) ?? t`Let's Encrypt may write here about the account, for example when its terms change.`}
                slotProps={technical}
              />
              <FormControl error={Boolean(fields[FIELDS.agreeTerms])} sx={{ display: "block", mt: 1 }}>
                <FormControlLabel
                  control={<Checkbox checked={form.agreeTerms} disabled={busy} onChange={(event) => update({ agreeTerms: event.target.checked })} />}
                  label={t`I accept Let's Encrypt's subscriber agreement`}
                />
                <Box sx={{ ml: 4 }}>
                  <Link href={acmeReport?.termsOfService ?? LETS_ENCRYPT_TERMS} target="_blank" rel="noopener noreferrer">
                    <Trans>Read the subscriber agreement</Trans>
                  </Link>
                </Box>
                {fields[FIELDS.agreeTerms] && <FormHelperText>{fieldError(FIELDS.agreeTerms)}</FormHelperText>}
              </FormControl>
              <Typography component="h3" sx={{ fontWeight: 700, mt: 2 }}>
                <Trans>Advanced</Trans>
              </Typography>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={form.acmeStaging}
                    disabled={busy}
                    onChange={(event) => update({ acmeStaging: event.target.checked })}
                  />
                }
                label={t`Use Let's Encrypt's staging service, to try the setup out. Its certificates are not trusted by anyone.`}
              />
              {acmeReport &&
                (acmeReport.addresses.length > 0 ? (
                  success(<Trans>{hostname} resolves to {addresses}. Make sure that is this server's public address.</Trans>)
                ) : (
                  <Alert severity="warning" role="status" sx={{ my: 2 }}>
                    <Trans>{hostname} doesn't resolve to an address yet, so Let's Encrypt can't reach it. Add its A or AAAA record; you can still finish setup now.</Trans>
                  </Alert>
                ))}
            </>
          ) : form.tlsMode === "files" ? (
            <>
              <Field
                label={t`Certificate chain (PEM)`}
                value={form.cert}
                disabled={busy}
                onChange={(event) => update({ cert: event.target.value })}
                error={Boolean(fields[FIELDS.cert])}
                helperText={fieldError(FIELDS.cert) ?? t`The full chain, server certificate first, such as fullchain.pem.`}
                slotProps={technical}
              />
              <Field
                label={t`Private key (PEM)`}
                value={form.key}
                disabled={busy}
                onChange={(event) => update({ key: event.target.value })}
                error={Boolean(fields[FIELDS.key])}
                helperText={fieldError(FIELDS.key)}
                slotProps={technical}
              />
            </>
          ) : (
            <Alert severity="warning" role="note" sx={{ my: 1 }}>
              <Trans>Browsers and mail apps will warn about a self-signed certificate until you replace it with one from a certificate authority.</Trans>
            </Alert>
          )}
          {report &&
            !report.selfSigned &&
            (report.coversHostname ? (
              success(
                report.expiresAt ? (
                  <Trans>
                    The certificate and key load. The certificate names {names} and expires on {expires}.
                  </Trans>
                ) : (
                  <Trans>The certificate and key load. The certificate names {names}.</Trans>
                ),
              )
            ) : (
              <Alert severity="warning" role="status" sx={{ my: 2 }}>
                <Trans>
                  The certificate and key load, but the certificate names {names} and not {hostname}. Mail apps will refuse it.
                </Trans>
              </Alert>
            ))}
        </>
      );
      if (form.tlsMode === "files") test = testButton(t`Check certificate`);
      if (form.tlsMode === "acme") test = testButton(t`Check DNS`);
      break;
    }
    case "admin": {
      const domain = form.domain;
      const minimum = state.minPasswordLength;
      body = (
        <>
          <Typography color="text.secondary">
            <Trans>This account can manage the whole server. It can also receive mail.</Trans>
          </Typography>
          <Field
            label={t`Address`}
            type="email"
            autoComplete="username"
            value={form.email}
            onChange={(event) => update({ email: event.target.value })}
            error={Boolean(fields[FIELDS.email])}
            helperText={fieldError(FIELDS.email) ?? t`In ${domain}.`}
            slotProps={technical}
          />
          <Field label={t`Name (optional)`} autoComplete="name" value={form.name} onChange={(event) => update({ name: event.target.value })} />
          <SecretField
            label={t`Password`}
            autoComplete="new-password"
            value={form.password}
            onChange={(password) => update({ password })}
            error={Boolean(fields[FIELDS.password])}
            helperText={fieldError(FIELDS.password) ?? t`At least ${minimum} characters.`}
          />
          <SecretField
            label={t`Password again`}
            autoComplete="new-password"
            value={form.confirm}
            onChange={(confirm) => update({ confirm })}
            error={Boolean(fields[FIELDS.confirm])}
            helperText={fieldError(FIELDS.confirm)}
          />
        </>
      );
      break;
    }
    case "summary": {
      // Values that are names, paths and addresses read left to right; text follows the language.
      const rows: [string, string, boolean][] = [
        [t`Database`, form.url.replace(/:\/\/([^:/@]+):[^@/]*@/, "://$1:••••@"), true],
        [t`Server host name`, form.hostname, true],
        [t`Mail domain`, form.domain, true],
        [t`Message storage`, storageLocation(form), true],
        form.tlsMode === "selfSigned"
          ? [t`Certificate`, t`Self-signed, made now`, false]
          : form.tlsMode === "acme"
            ? [t`Certificate`, form.acmeStaging ? t`From Let's Encrypt's staging service, ordered when the server starts` : t`From Let's Encrypt, ordered when the server starts`, false]
            : [t`Certificate`, form.cert, true],
        [t`Administrator`, form.email, true],
        [t`Configuration file`, state.configPath, true],
      ];
      body = (
        <>
          <Typography color="text.secondary">
            <Trans>Finishing creates the domain and the administrator, writes the configuration file and starts the mail server with it.</Trans>
          </Typography>
          <Box component="dl" sx={{ display: "grid", gridTemplateColumns: { sm: "max-content 1fr" }, columnGap: 3, rowGap: 1, my: 2 }}>
            {rows.map(([label, value, technical]) => (
              <Box key={label} sx={{ display: "contents" }}>
                <Typography component="dt" color="text.secondary">
                  {label}
                </Typography>
                <Typography
                  component="dd"
                  dir={technical ? "ltr" : undefined}
                  sx={{ m: 0, overflowWrap: "anywhere", textAlign: "start", ...(technical ? { fontFamily: MONO_STACK, fontSize: 14 } : {}) }}
                >
                  {value}
                </Typography>
              </Box>
            ))}
          </Box>
        </>
      );
      break;
    }
  }

  const number = step + 1;
  const total = STEPS.length;
  const title = i18n._(STEP_TITLES[name]);
  const configPath = state.configPath;
  return (
    <>
      <Typography variant="h1" sx={{ fontSize: 28, mb: 1 }}>
        <Trans>Set up RustPost</Trans>
      </Typography>
      {!state.configWritable && (
        <Alert severity="error" sx={{ my: 2 }}>
          <Trans>
            The server can't write its configuration file{" "}
            <Box component="code" dir="ltr">
              {configPath}
            </Box>
            . Make that directory writable for the server (with Docker: mount it without :ro, owned by uid 999) and reload this page.
          </Trans>
        </Alert>
      )}
      <Stepper activeStep={step} alternativeLabel sx={{ my: 3, display: { xs: "none", sm: "flex" } }} aria-label={t`Setup steps`} nonLinear>
        {STEPS.map((stepName, index) => (
          <Step key={stepName} completed={index < step}>
            {index < step ? (
              <StepButton onClick={() => setStep(index)} disabled={busy}>
                {i18n._(STEP_TITLES[stepName])}
              </StepButton>
            ) : (
              <StepLabel aria-current={index === step ? "step" : undefined}>{i18n._(STEP_TITLES[stepName])}</StepLabel>
            )}
          </Step>
        ))}
      </Stepper>
      <Box component="form" onSubmit={submit} noValidate aria-busy={busy}>
        <Typography variant="h2" ref={heading} tabIndex={-1} sx={{ fontSize: 22, mt: 2, mb: 1, outline: "none" }}>
          {t`Step ${number} of ${total}: ${title}`}
        </Typography>
        {body}
        {failure ? <FailureAlert error={failure} /> : null}
        <Box sx={{ display: "flex", gap: 1, mt: 3, flexWrap: "wrap", alignItems: "center" }}>
          {step > 0 && (
            <Button onClick={back} disabled={busy}>
              <Trans>Back</Trans>
            </Button>
          )}
          <Box sx={{ flex: 1 }} />
          {test}
          <Button
            type="submit"
            variant="contained"
            disabled={busy || (name === "summary" && !state.configWritable)}
            startIcon={busy ? <CircularProgress size={18} color="inherit" /> : null}
          >
            {name === "summary" ? t`Finish setup` : t`Next`}
          </Button>
        </Box>
      </Box>
    </>
  );
}
