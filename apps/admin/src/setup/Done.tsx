import { Trans, useLingui } from "@lingui/react/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import { CopyButton } from "@rustpost/ui";
import type { RefObject } from "react";
import { DnsRecordsTable } from "../domains/DnsRecords.tsx";
import { zoneFile } from "../domains/zone.ts";
import { useToast } from "../shell/toasts.tsx";
import type { Finished } from "./api.ts";

/** What setup did, and the DNS records to publish next. */
export function Done({ finished, domain, heading }: { finished: Finished; domain: string; heading: RefObject<HTMLHeadingElement | null> }) {
  const { t } = useLingui();
  const toast = useToast();
  const configPath = finished.configPath;
  const adminUrl = finished.adminUrl;
  const here = `${window.location.origin}${import.meta.env.BASE_URL}`;
  const zone = zoneFile(domain, [...finished.records, ...finished.serverRecords]);
  return (
    <>
      <Typography variant="h1" ref={heading} tabIndex={-1} sx={{ fontSize: 28, mb: 1, outline: "none" }}>
        <Trans>RustPost is set up</Trans>
      </Typography>
      <Alert severity="success" role="status" sx={{ my: 2 }}>
        <Trans>
          The configuration was written to{" "}
          <Box component="code" dir="ltr">
            {configPath}
          </Box>{" "}
          and the mail server is starting with it. This page's temporary certificate goes away with the setup mode.
        </Trans>
      </Alert>
      {!finished.adminCreated && (
        <Alert severity="info" role="note" sx={{ my: 2 }}>
          <Trans>The administrator account existed already, from an earlier attempt; its password was kept.</Trans>
        </Alert>
      )}
      <Typography variant="h2" sx={{ fontSize: 20, mt: 3, mb: 1 }}>
        <Trans>Publish these DNS records</Trans>
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        <Trans>Add them at your DNS provider. Until they are published, other servers can't deliver mail here. The admin console checks them for you under Domains.</Trans>
      </Typography>
      <Paper variant="outlined" sx={{ mb: 2, overflow: "hidden" }}>
        <DnsRecordsTable records={finished.records} />
      </Paper>
      {finished.serverRecords.length > 0 && (
        <>
          <Typography variant="h3" sx={{ fontSize: 16, mt: 2, mb: 1 }}>
            <Trans>For this server (DANE)</Trans>
          </Typography>
          <Paper variant="outlined" sx={{ mb: 2, overflow: "hidden" }}>
            <DnsRecordsTable records={finished.serverRecords} />
          </Paper>
        </>
      )}
      <CopyButton value={zone} text={t`Copy as a zone file`} onFailed={() => toast(t`Couldn't copy. Select the text and copy it by hand.`)} />
      <Typography variant="h2" sx={{ fontSize: 20, mt: 4, mb: 1 }}>
        <Trans>Next</Trans>
      </Typography>
      <Typography sx={{ mb: 2 }}>
        <Trans>
          Sign in to the admin console with the administrator account. Once DNS points to this server it is at{" "}
          <Box component="span" dir="ltr">
            {adminUrl}
          </Box>
          ; until then, use this server's address. The browser will show the server's own certificate from now on.
        </Trans>
      </Typography>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Button variant="contained" href={adminUrl}>
          <Trans>Open the admin console</Trans>
        </Button>
        <Button href={here}>
          <Trans>Open it at this address</Trans>
        </Button>
      </Box>
    </>
  );
}
