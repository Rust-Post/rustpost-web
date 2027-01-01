import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { ProblemError } from "@rustpost/jmap-client";
import { problemMessage } from "../api/problems.ts";
import { serverSettingsApi, type ServerInfo } from "../api/serverSettings.ts";
import { limited } from "../auth/limited.ts";
import { useAuthLost } from "../auth/session.tsx";
import { Surface } from "../components/Surface.tsx";

const SERVICES: Record<string, MessageDescriptor> = {
  smtp: msg`Mail from other servers (SMTP)`,
  submission: msg`Sending mail (STARTTLS)`,
  submissions: msg`Sending mail (TLS)`,
  imap: msg`Reading mail (IMAP, STARTTLS)`,
  imaps: msg`Reading mail (IMAP, TLS)`,
  managesieve: msg`Filter editors (ManageSieve)`,
  http: msg`Webmail and this console`,
  acme: msg`Certificate checks (HTTP)`,
};
const FEATURES: Record<string, MessageDescriptor> = {
  tracking: msg`Tracking`,
  calendar: msg`Calendars`,
  contacts: msg`Contacts`,
  crypto: msg`Encryption (OpenPGP and S/MIME)`,
  autoconfig: msg`Automatic setup of mail apps`,
  mcp: msg`Access for AI assistants (MCP)`,
};
const TLS: Record<string, MessageDescriptor> = {
  managed: msg`Managed by the server`,
  files: msg`From files`,
  none: msg`None`,
};

/** What only the configuration file can change, to read. */
export function ServerInfoSection() {
  const { t, i18n } = useLingui();
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ info?: ServerInfo; error?: unknown }>({});
  useEffect(() => {
    const load = new AbortController();
    limited((signal) => serverSettingsApi.info(signal), load.signal).then(
      (info) => {
        if (!load.signal.aborted) setAnswer({ info });
      },
      (error: unknown) => {
        if (!load.signal.aborted) setAnswer({ error });
      },
    );
    return () => load.abort();
  }, [attempt]);
  const { info, error } = answer;
  // With a draft open this is the page's only request, so a session that
  // ended shows here.
  const authLost = useAuthLost();
  useEffect(() => {
    if (error instanceof ProblemError) authLost(error);
  }, [error, authLost]);
  // An older server: the form above says so.
  if (error instanceof ProblemError && error.status === 404) return null;
  /** A name this version doesn't know, from a newer server, shows as it is. */
  const named = (known: Record<string, MessageDescriptor>, name: string) => (known[name] ? i18n._(known[name]) : name);

  return (
    <Surface
      title={t`Configuration file`}
      description={t`How the server was started. To change anything but the version, edit its configuration file and restart it. With several servers, this is the one that answered.`}
      padded
    >
      {error ? (
        <Alert
          severity="error"
          role="alert"
          action={
            <Button
              color="inherit"
              size="small"
              onClick={() => {
                setAnswer({});
                setAttempt(attempt + 1);
              }}
            >
              <Trans>Try again</Trans>
            </Button>
          }
        >
          {i18n._(problemMessage(error))}
        </Alert>
      ) : !info ? (
        <Skeleton variant="rounded" height={200} aria-label={t`Loading the configuration`} />
      ) : (
        <Box component="dl" sx={{ m: 0, display: "grid", gap: 2, gridTemplateColumns: { xs: "minmax(0, 1fr)", sm: "220px minmax(0, 1fr)" } }}>
          <Entry term={t`Host name`}>
            <Code>{info.hostname}</Code>
          </Entry>
          <Entry term={t`Version`}>
            <Code>{info.version}</Code>
          </Entry>
          <Entry term={t`Database`}>
            <Code>{`${info.database.name} @ ${info.database.host}`}</Code>
          </Entry>
          <Entry term={t`Message storage`}>
            <Code>{info.blobs.location}</Code>
          </Entry>
          <Entry term={t`Certificate`}>{named(TLS, info.tls)}</Entry>
          <Entry term={t`Delivers outgoing mail`}>{info.queueWorker ? t`Yes` : t`No`}</Entry>
          <Entry term={t`Listens on`}>
            {info.listeners.map(({ service, address }) => (
              <Box key={service}>
                {named(SERVICES, service)}: <Code>{address}</Code>
              </Box>
            ))}
          </Entry>
          <Entry term={t`Features`}>
            {info.features.map(({ name, enabled }) => (
              <Box key={name}>
                {named(FEATURES, name)}: {enabled ? t`On` : t`Off`}
              </Box>
            ))}
          </Entry>
        </Box>
      )}
    </Surface>
  );
}

function Entry({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <Typography component="dt" variant="body2" color="text.secondary">
        {term}
      </Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, overflowWrap: "anywhere" }}>
        {children}
      </Typography>
    </>
  );
}

const Code = ({ children }: { children: string }) => (
  <Box component="span" dir="ltr" sx={{ fontFamily: "monospace" }}>
    {children}
  </Box>
);
