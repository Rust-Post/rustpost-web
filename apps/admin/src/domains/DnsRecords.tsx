import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { CopyButton, MONO_STACK } from "@rustpost/ui";
import type { DnsRecord } from "../api/types.ts";
import { useToast } from "../shell/toasts.tsx";
import { isInstruction } from "./zone.ts";

/** What each kind of record is for, in plain words. */
export const PURPOSES: Record<string, { label: MessageDescriptor; description: MessageDescriptor }> = {
  mx: {
    label: msg`Mail delivery`,
    description: msg`MX tells other mail servers where to deliver mail for the domain. Without it, nobody can send you mail.`,
  },
  spf: {
    label: msg`Sender policy (SPF)`,
    description: msg`SPF lists the servers allowed to send mail from the domain, so receivers can spot forged senders.`,
  },
  dmarc: {
    label: msg`DMARC policy`,
    description: msg`DMARC tells receivers what to do with mail that fails the SPF or DKIM checks, and where to send reports.`,
  },
  dkim: {
    label: msg`DKIM signature`,
    description: msg`DKIM publishes the public key that receivers use to check the signature this server adds to outgoing mail.`,
  },
  autoconfig: {
    label: msg`Automatic setup`,
    description: msg`Autoconfig and autodiscover let mail apps such as Thunderbird and Outlook find the server settings from just an address.`,
  },
  srv: {
    label: msg`Service location`,
    description: msg`SRV records point mail apps to the ports for sending (submission) and reading (IMAP) mail.`,
  },
  dnssec: {
    label: msg`DNSSEC`,
    description: msg`DNSSEC signs the domain's DNS records, so nobody can forge them to send its mail somewhere else. Mail servers that use DANE rely on it to know that mail must reach this server encrypted.`,
  },
};

/** Purposes of the checks about the server itself. */
export const SERVER_PURPOSES: Record<string, MessageDescriptor> = {
  host: msg`Server address`,
  ptr: msg`Reverse DNS`,
  dnssec: msg`DNSSEC for the server's name`,
  dane: msg`Encryption policy (DANE)`,
};

/** What the server's own checks are for, where it takes more than their name. */
export const SERVER_DESCRIPTIONS: Record<string, { label: MessageDescriptor; description: MessageDescriptor }> = {
  dane: {
    label: msg`DANE (TLSA)`,
    description: msg`A TLSA record, signed with DNSSEC, says which key this server's certificate has. Mail servers that use DANE then always encrypt mail to it and check the certificate, so nobody on the way can read the mail by removing the encryption or posing as this server.`,
  },
};

/** What to do for a record without a value to copy. */
export function Instruction({ server = false }: { server?: boolean }) {
  return (
    <Typography variant="body2" sx={{ pt: 0.5 }}>
      {server ? (
        <Trans>Sign the zone of the server's name with DNSSEC and publish its DS record at its registrar.</Trans>
      ) : (
        <Trans>Sign the zone with DNSSEC and publish its DS record at your registrar.</Trans>
      )}
    </Typography>
  );
}

export const mono = { fontFamily: MONO_STACK, fontSize: 13, overflowWrap: "anywhere" as const };

export function RequiredBadge({ required }: { required: boolean }) {
  const { t } = useLingui();
  return required ? (
    <Chip size="small" color="primary" label={t`Required`} sx={{ fontWeight: 600 }} />
  ) : (
    <Chip size="small" variant="outlined" label={t`Recommended`} />
  );
}

export function CopyCell({ value, label }: { value: string; label: string }) {
  const { t } = useLingui();
  const toast = useToast();
  return <CopyButton value={value} label={label} onFailed={() => toast(t`Couldn't copy. Select the text and copy it by hand.`)} />;
}

export function DnsRecordsTable({ records }: { records: DnsRecord[] }) {
  const { t, i18n } = useLingui();
  const narrow = useMediaQuery(useTheme().breakpoints.down("md"));
  const purpose = (record: DnsRecord) => PURPOSES[record.purpose];

  if (narrow) {
    return (
      <Box component="ul" aria-label={t`DNS records`} sx={{ listStyle: "none", m: 0, p: 0 }}>
        {records.map((record, index) => (
          <Box component="li" key={`${record.type}:${record.name}:${index}`} sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: "divider" }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1, flexWrap: "wrap" }}>
              <Chip size="small" label={record.type} sx={{ fontFamily: MONO_STACK, fontWeight: 700 }} />
              <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
                {purpose(record) ? i18n._(purpose(record)!.label) : record.purpose}
              </Typography>
              <RequiredBadge required={record.required} />
            </Box>
            <Typography variant="caption" color="text.secondary" component="p">
              <Trans>Name</Trans>
            </Typography>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
              <Box dir="ltr" sx={{ ...mono, flex: 1 }}>
                {record.name}
              </Box>
              <CopyCell value={record.name} label={t`Copy name of ${record.type} record ${record.name}`} />
            </Box>
            <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
              {isInstruction(record) ? <Trans>What to do</Trans> : <Trans>Value</Trans>}
            </Typography>
            {isInstruction(record) ? (
              <Instruction />
            ) : (
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                <Box dir="ltr" sx={{ ...mono, flex: 1 }}>
                  {record.value}
                </Box>
                <CopyCell value={record.value} label={t`Copy value of ${record.type} record ${record.name}`} />
              </Box>
            )}
          </Box>
        ))}
      </Box>
    );
  }

  return (
    <TableContainer>
      <Table aria-label={t`DNS records`}>
        <TableHead>
          <TableRow>
            <TableCell>
              <Trans>Type</Trans>
            </TableCell>
            <TableCell>
              <Trans>Name</Trans>
            </TableCell>
            <TableCell>
              <Trans>Value</Trans>
            </TableCell>
            <TableCell>
              <Trans>Purpose</Trans>
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {records.map((record, index) => (
            <TableRow key={`${record.type}:${record.name}:${index}`} hover>
              <TableCell sx={{ verticalAlign: "top" }}>
                <Chip size="small" label={record.type} sx={{ fontFamily: MONO_STACK, fontWeight: 700 }} />
              </TableCell>
              <TableCell sx={{ verticalAlign: "top", width: "28%" }}>
                <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
                  <Box dir="ltr" sx={{ ...mono, flex: 1, pt: 0.5 }}>
                    {record.name}
                  </Box>
                  <CopyCell value={record.name} label={t`Copy name of ${record.type} record ${record.name}`} />
                </Box>
              </TableCell>
              <TableCell sx={{ verticalAlign: "top" }}>
                {isInstruction(record) ? (
                  <Instruction />
                ) : (
                  <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
                    <Box dir="ltr" sx={{ ...mono, flex: 1, pt: 0.5 }}>
                      {record.value}
                    </Box>
                    <CopyCell value={record.value} label={t`Copy value of ${record.type} record ${record.name}`} />
                  </Box>
                )}
              </TableCell>
              <TableCell sx={{ verticalAlign: "top", whiteSpace: "nowrap" }}>
                <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 0.75 }}>
                  <RequiredBadge required={record.required} />
                  <Typography variant="body2" color="text.secondary">
                    {purpose(record) ? i18n._(purpose(record)!.label) : record.purpose}
                  </Typography>
                </Box>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

/** One short paragraph per kind of record in the lists (the domain's, then the server's). */
export function DnsExplanations({ records, server = [] }: { records: readonly DnsRecord[]; server?: readonly DnsRecord[] }) {
  const { i18n } = useLingui();
  const c = useTheme().m3;
  const unique = (list: readonly DnsRecord[]) => [...new Set(list.map((record) => record.purpose))];
  const entries = [
    ...unique(records).flatMap((purpose) => (PURPOSES[purpose] ? [{ key: purpose, ...PURPOSES[purpose] }] : [])),
    ...unique(server).flatMap((purpose) => (SERVER_DESCRIPTIONS[purpose] ? [{ key: `server:${purpose}`, ...SERVER_DESCRIPTIONS[purpose] }] : [])),
  ];
  return (
    <Box component="dl" sx={{ m: 0, display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" } }}>
      {entries.map((entry) => (
        <Box key={entry.key} sx={{ p: 2, borderRadius: "14px", backgroundColor: c.surfaceContainerLow }}>
          <Typography component="dt" sx={{ fontWeight: 700, mb: 0.5 }}>
            {i18n._(entry.label)}
          </Typography>
          <Typography component="dd" variant="body2" color="text.secondary" sx={{ m: 0 }}>
            {i18n._(entry.description)}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}
