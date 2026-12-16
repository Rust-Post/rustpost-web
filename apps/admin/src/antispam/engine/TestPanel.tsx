import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import ScienceIcon from "@mui/icons-material/ScienceOutlined";
import UploadFileIcon from "@mui/icons-material/UploadFileOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import FormControlLabel from "@mui/material/FormControlLabel";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { MONO_STACK } from "@rustpost/ui";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { engineApi, type Analysis } from "../../api/engine.ts";
import { fieldErrors } from "../../api/http.ts";
import { useAuthLost } from "../../auth/session.tsx";
import { Surface } from "../../components/Surface.tsx";
import { formatBytes } from "../../format.ts";
import { useLocale } from "../../i18n/i18n.tsx";
import { formatScore } from "../../tracking/format.ts";
import { ResultBadge } from "../../tracking/status.tsx";
import { parseList } from "./document.ts";
import { EngineTraceView } from "./EngineTraceView.tsx";
import { engineFieldMessage, engineProblem } from "./text.ts";
import { timed } from "./timed.ts";

const RCPT = "envelope.rcpt";
/** The fields the form shows a server error at. */
const FIELDS = Object.keys({ raw: true, "envelope.clientIp": true, "envelope.helo": true, "envelope.mailFrom": true, [RCPT]: true });

const RAW_EMPTY = "raw.empty";
const PASS = "pass";
const NONE = "none";

function Result({ analysis }: { analysis: Analysis }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const { auth, message } = analysis;
  return (
    <>
      <Surface title={t`The message`} padded>
        <Typography variant="body2">
          <Trans>
            Subject: <span dir="auto">{message.subject || t`(no subject)`}</span>. Size {formatBytes(message.size, intl)}, {message.parts} MIME parts.
          </Trans>{" "}
          {message.truncated && t`Only its start was analyzed.`}
        </Typography>
        {message.authenticatedDomain && (
          <Typography variant="body2">
            <Trans>
              Proven to come from <span dir="ltr">{message.authenticatedDomain}</span>.
            </Trans>
          </Typography>
        )}
        {message.links.length > 0 && (
          <>
            <Typography variant="subtitle2" component="h3" sx={{ mt: 1.5 }}>
              <Trans>Links (without their path)</Trans>
            </Typography>
            <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
              {message.links.map((link, index) => (
                <li key={index}>
                  <Box component="span" dir="ltr" sx={{ fontFamily: MONO_STACK, fontSize: 13, overflowWrap: "anywhere" }}>
                    {link}
                  </Box>
                </li>
              ))}
            </Box>
          </>
        )}
        {message.attachments.length > 0 && (
          <>
            <Typography variant="subtitle2" component="h3" sx={{ mt: 1.5 }}>
              <Trans>Attachments</Trans>
            </Typography>
            <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
              {message.attachments.map((attachment, index) => (
                <li key={index}>
                  <span dir="auto">{attachment.name ?? t`(no name)`}</span> · <span dir="ltr">{attachment.type}</span> ·{" "}
                  {formatBytes(attachment.size, intl)}
                  {attachment.sniffed && attachment.sniffed !== "unknown" && (
                    <>
                      {" "}
                      · <Trans>looks like {attachment.sniffed}</Trans>
                    </>
                  )}
                </li>
              ))}
            </Box>
          </>
        )}
      </Surface>
      <Surface title={t`Sender checks`} padded>
        {auth.verified ? (
          <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center", mb: 1 }}>
            <span>
              <Trans>SPF</Trans> <ResultBadge result={auth.spf} />
            </span>
            <span>
              <Trans>DMARC</Trans> <ResultBadge result={auth.dmarc} />
            </span>
            <span>
              <Trans>DKIM</Trans> <ResultBadge result={auth.dkimPass ? PASS : NONE} />
            </span>
          </Box>
        ) : (
          <Typography variant="body2" sx={{ mb: 1 }}>
            <Trans>The sender was not verified (turn on "Verify the sender" to check SPF, DKIM and DMARC with live DNS).</Trans>
          </Typography>
        )}
        <Typography variant="body2">
          <Trans>
            Score of the sender checks: <span dir="ltr">{formatScore(auth.score, intl)}</span>.
          </Trans>{" "}
          {auth.tests.length > 0 && (
            <Trans>
              Signals: <span dir="ltr">{auth.tests.join(", ")}</span>.
            </Trans>
          )}
        </Typography>
      </Surface>
      <Surface title={t`Content filter`} padded>
        <EngineTraceView engine={analysis.engine} />
      </Surface>
    </>
  );
}

/** Runs a message through the filter as delivery would, without delivering or learning anything. */
export function TestPanel() {
  const { t, i18n } = useLingui();
  const authLost = useAuthLost();
  const fileId = useId();
  const [raw, setRaw] = useState("");
  const [clientIp, setClientIp] = useState("");
  const [helo, setHelo] = useState("");
  const [mailFrom, setMailFrom] = useState("");
  const [rcpt, setRcpt] = useState("");
  const [verifySender, setVerifySender] = useState(false);
  const [compare, setCompare] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, MessageDescriptor>>({});
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);
  const [result, setResult] = useState<Analysis | null>(null);
  const inflight = useRef<AbortController | null>(null);
  useEffect(() => () => inflight.current?.abort(), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!raw.trim()) {
      setErrors({ raw: engineFieldMessage(RAW_EMPTY) });
      return;
    }
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    setBusy(true);
    setErrors({});
    setFormError(null);
    const envelope = {
      clientIp: clientIp.trim() || undefined,
      helo: helo.trim() || undefined,
      mailFrom: mailFrom.trim() || undefined,
      rcpt: parseList(rcpt),
    };
    try {
      const answer = await timed((signal) => engineApi.analyze({ raw, envelope, verifySender, compare }, signal), { limitMs: 120_000, signal: controller.signal });
      if (inflight.current === controller) setResult(answer);
    } catch (failure) {
      if (controller.signal.aborted || authLost(failure)) return;
      const found: Record<string, MessageDescriptor> = {};
      let unplaced = false;
      for (const entry of fieldErrors(failure)) {
        const field = entry.field.startsWith(RCPT) ? RCPT : entry.field;
        if (FIELDS.includes(field)) found[field] ??= engineFieldMessage(entry.code);
        else unplaced = true;
      }
      setErrors(found);
      if (unplaced || Object.keys(found).length === 0) setFormError(engineProblem(failure));
      setResult(null);
    } finally {
      if (inflight.current === controller) {
        inflight.current = null;
        setBusy(false);
      }
    }
  };
  const help = (field: string, text: string) => (errors[field] ? i18n._(errors[field]) : text);

  return (
    <>
      <Alert severity="info" role="note" sx={{ mb: 3 }}>
        <Trans>
          The message is analyzed exactly as if it arrived now, but nothing is delivered, nothing is learned, no reputation changes and the
          statistics don't count it. Only the
          Rspamd comparison sends it outside this server, to your Rspamd.
        </Trans>
      </Alert>
      <Surface title={t`Message to test`} padded>
        <Box component="form" onSubmit={submit} noValidate>
          <Box sx={{ display: "flex", gap: 2, alignItems: "center", flexWrap: "wrap", mb: 2 }}>
            <Button component="label" htmlFor={fileId} variant="outlined" startIcon={<UploadFileIcon />}>
              <Trans>Open an .eml file</Trans>
              <input
                id={fileId}
                type="file"
                accept=".eml,message/rfc822,.txt"
                hidden
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) setRaw(await file.text());
                }}
              />
            </Button>
            <Typography variant="body2" color="text.secondary">
              <Trans>Or paste the whole message below, header fields included.</Trans>
            </Typography>
          </Box>
          <TextField
            label={t`Raw message`}
            value={raw}
            onChange={(event) => setRaw(event.target.value)}
            multiline
            minRows={8}
            maxRows={20}
            fullWidth
            error={Boolean(errors.raw)}
            helperText={help("raw", t`At most 10 MB.`)}
            slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, style: { fontFamily: MONO_STACK, fontSize: 13 } } }}
          />
          <Typography variant="subtitle2" component="h3" sx={{ mt: 2.5, mb: 1 }}>
            <Trans>As if it came from</Trans>
          </Typography>
          <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" } }}>
            <TextField
              label={t`Sending server's IP address`}
              value={clientIp}
              onChange={(event) => setClientIp(event.target.value)}
              error={Boolean(errors["envelope.clientIp"])}
              helperText={help("envelope.clientIp", t`Empty: 127.0.0.1.`)}
              slotProps={{ htmlInput: { dir: "ltr", spellCheck: false } }}
            />
            <TextField
              label={t`Name it introduced itself with (HELO)`}
              value={helo}
              onChange={(event) => setHelo(event.target.value)}
              error={Boolean(errors["envelope.helo"])}
              helperText={help("envelope.helo", t`Empty: localhost.`)}
              slotProps={{ htmlInput: { dir: "ltr", spellCheck: false } }}
            />
            <TextField
              label={t`Envelope sender (MAIL FROM)`}
              value={mailFrom}
              onChange={(event) => setMailFrom(event.target.value)}
              error={Boolean(errors["envelope.mailFrom"])}
              helperText={help("envelope.mailFrom", t`Empty: a bounce.`)}
              slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
            />
            <TextField
              label={t`Recipients on this server`}
              value={rcpt}
              onChange={(event) => setRcpt(event.target.value)}
              error={Boolean(errors["envelope.rcpt"])}
              helperText={help("envelope.rcpt", t`Their domain policies and preferences apply. Separate them with commas.`)}
              slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
            />
          </Box>
          <Box sx={{ display: "flex", flexDirection: "column", mt: 2 }}>
            <FormControlLabel
              control={<Switch checked={verifySender} onChange={(_event, checked) => setVerifySender(checked)} />}
              label={t`Verify the sender (SPF, DKIM, DMARC and blocklists, with live DNS)`}
            />
            <FormControlLabel
              control={<Switch checked={compare} onChange={(_event, checked) => setCompare(checked)} />}
              label={t`Compare with Rspamd`}
            />
          </Box>
          {formError && (
            <Alert severity="error" role="alert" sx={{ mt: 2 }}>
              {i18n._(formError)}
            </Alert>
          )}
          <Box sx={{ display: "flex", justifyContent: "flex-end", mt: 2 }}>
            <Button
              type="submit"
              variant="contained"
              disabled={busy}
              startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <ScienceIcon />}
            >
              <Trans>Analyze</Trans>
            </Button>
          </Box>
        </Box>
      </Surface>
      {result && (
        <Box role="region" aria-label={t`Analysis`}>
          <Result analysis={result} />
        </Box>
      )}
    </>
  );
}
