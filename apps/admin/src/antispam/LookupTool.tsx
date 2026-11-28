import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import SearchIcon from "@mui/icons-material/Search";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { MONO_STACK } from "@rustpost/ui";
import { useState, type FormEvent } from "react";
import { antispamApi, type Lookup, type LookupResult, type SenderEntry } from "../api/antispam.ts";
import { useAuthLost } from "../auth/session.tsx";
import { Surface } from "../components/Surface.tsx";
import { Badge, useToneColor } from "../domains/dnsStatus.tsx";
import { antispamErrors, healthExplanation, outcomeInfo } from "./text.tsx";

/** A sample address from the documentation range; not translated. */
const EXAMPLE_VALUE = "192.0.2.25";

function ResultText({ result }: { result: LookupResult }) {
  const { i18n } = useLingui();
  const answers = result.answers.join(", ");
  const meanings = result.meanings.join(", ");
  switch (result.outcome) {
    case "listed": {
      const effect =
        result.action === "reject" ? (
          <Trans>Mail from it is refused.</Trans>
        ) : result.action === "junk" ? (
          <Trans>Mail from it goes to Junk.</Trans>
        ) : (
          <Trans>It raises the score of mail from it.</Trans>
        );
      return (
        <>
          {meanings ? (
            <Trans>
              This blocklist lists it as {meanings} (it answered {answers}).
            </Trans>
          ) : (
            <Trans>This blocklist lists it (it answered {answers}).</Trans>
          )}{" "}
          {effect}
        </>
      );
    }
    case "not_listed":
      return <Trans>This blocklist doesn't list it.</Trans>;
    case "ignored":
      return (
        <Trans>
          The blocklist answered {answers}, but none of its return-code rules covers that answer, so it doesn't count as
          a listing.
        </Trans>
      );
    case "refused":
      return <>{i18n._(healthExplanation({ status: result.outcome, answer: result.answers[0] ?? null }))}</>;
    case "timeout":
      return <Trans>The blocklist didn't answer in time, so nothing is known. Mail is not refused because of that.</Trans>;
    default:
      return <Trans>The server reported a result this version of the console doesn't know.</Trans>;
  }
}

function SenderMatch({ entry }: { entry: SenderEntry }) {
  const value = entry.value;
  if (entry.list === "allow") {
    return entry.kind === "ip" ? (
      <Trans>
        Your allowed senders include {value}: mail from this address skips the blocklists and the score.
      </Trans>
    ) : (
      <Trans>
        Your allowed senders include {value}: its mail skips the blocklists and the score when SPF or DKIM proves it
        really comes from there.
      </Trans>
    );
  }
  return entry.action === "junk" ? (
    <Trans>Your blocked senders include {value}: its mail goes to Junk.</Trans>
  ) : (
    <Trans>Your blocked senders include {value}: its mail is refused.</Trans>
  );
}

/** Checks an address or a domain against every enabled blocklist. */
export function LookupTool() {
  const { t, i18n } = useLingui();
  const color = useToneColor();
  const authLost = useAuthLost();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Lookup | null>(null);
  const [fieldError, setFieldError] = useState<MessageDescriptor | null>(null);
  const [formError, setFormError] = useState<MessageDescriptor | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFieldError(null);
    setFormError(null);
    if (!value.trim() || busy) return;
    setBusy(true);
    try {
      setFound(await antispamApi.lookup(value.trim()));
    } catch (failure) {
      if (authLost(failure)) return;
      setFound(null);
      const result = antispamErrors(failure, (field) => field === "value");
      setFieldError(result.fields.value ?? null);
      setFormError(result.form);
    } finally {
      setBusy(false);
    }
  };

  const looked = found?.value ?? "";
  return (
    <Surface
      title={t`Look up an address`}
      description={t`See which of your enabled blocklists has an IP address or a domain, and what its answer means. Useful when a sender says their mail was refused.`}
      padded
    >
      <Box component="form" onSubmit={submit} noValidate sx={{ display: "flex", gap: 1.5, flexWrap: "wrap", alignItems: "flex-start" }}>
        <TextField
          label={t`IP address, domain or e-mail address`}
          placeholder={EXAMPLE_VALUE}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          error={Boolean(fieldError)}
          helperText={fieldError ? i18n._(fieldError) : undefined}
          disabled={busy}
          sx={{ flex: "1 1 280px" }}
          slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", autoComplete: "off" } }}
        />
        <Button
          type="submit"
          variant="outlined"
          disabled={busy || !value.trim()}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <SearchIcon />}
          sx={{ minHeight: 56 }}
        >
          <Trans>Look up</Trans>
        </Button>
      </Box>
      {formError && (
        <Alert severity="error" role="alert" sx={{ mt: 2 }}>
          {i18n._(formError)}
        </Alert>
      )}
      <Box role="status" aria-live="polite">
        {found && (
          <Box sx={{ mt: 2.5 }}>
            <Typography component="h3" sx={{ fontWeight: 600, fontSize: 15, mb: 1 }}>
              <Trans>
                Results for{" "}
                <Box component="span" dir="ltr" sx={{ fontFamily: MONO_STACK }}>
                  {looked}
                </Box>
              </Trans>
            </Typography>
            {found.senders.map((entry) => (
              <Alert key={entry.id} severity="info" variant="outlined" role="note" sx={{ mb: 1.5 }}>
                <SenderMatch entry={entry} />
              </Alert>
            ))}
            {found.results.length === 0 ? (
              <Typography color="text.secondary">
                {found.kind === "ip" ? (
                  <Trans>None of your enabled blocklists checks this kind of address.</Trans>
                ) : (
                  <Trans>None of your enabled blocklists checks domains. Add a domain blocklist, such as Spamhaus DBL, to check them.</Trans>
                )}
              </Typography>
            ) : (
              <Box component="ul" aria-label={t`Lookup results`} sx={{ listStyle: "none", m: 0, p: 0 }}>
                {found.results.map((result) => {
                  const info = outcomeInfo(result.outcome);
                  const Icon = info.icon;
                  return (
                    <Box component="li" key={result.id} sx={{ py: 1.5, borderTop: 1, borderColor: "divider" }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                        <Typography component="span" sx={{ fontWeight: 700 }}>
                          {result.name}
                        </Typography>
                        <Badge icon={<Icon aria-hidden sx={{ fontSize: 16, color: color(info.tone) }} />}>{i18n._(info.label)}</Badge>
                      </Box>
                      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                        <ResultText result={result} />
                      </Typography>
                    </Box>
                  );
                })}
              </Box>
            )}
          </Box>
        )}
      </Box>
    </Surface>
  );
}
