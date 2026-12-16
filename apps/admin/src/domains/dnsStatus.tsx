import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutlined";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutlined";
import HelpOutlineIcon from "@mui/icons-material/HelpOutlined";
import RemoveCircleOutlineIcon from "@mui/icons-material/RemoveCircleOutlined";
import SyncProblemIcon from "@mui/icons-material/SyncProblemOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmberOutlined";
import Box from "@mui/material/Box";
import type { SvgIconProps } from "@mui/material/SvgIcon";
import { useTheme } from "@mui/material/styles";
import type { ComponentType, ReactNode } from "react";
import type { DnsRecordCheck } from "../api/types.ts";

export type Tone = "success" | "warning" | "error" | "neutral";

interface StatusInfo {
  label: MessageDescriptor;
  icon: ComponentType<SvgIconProps>;
  tone: Tone;
  /** Shown when the server gives no `detail` code. */
  explanation: MessageDescriptor | null;
}

/** Every status of the contract, as a word and an icon (never colour alone). */
const STATUSES: Record<string, StatusInfo> = {
  ok: { label: msg`Correct`, icon: CheckCircleOutlineIcon, tone: "success", explanation: null },
  warning: {
    label: msg`Needs attention`,
    icon: WarningAmberIcon,
    tone: "warning",
    explanation: msg`The record works, but it could be better. Compare what DNS answered with the recommended value.`,
  },
  missing: {
    label: msg`Missing`,
    icon: RemoveCircleOutlineIcon,
    tone: "error",
    explanation: msg`DNS has no such record. Add it at your DNS provider with the name and value shown here.`,
  },
  mismatch: {
    label: msg`Wrong value`,
    icon: ErrorOutlineIcon,
    tone: "error",
    explanation: msg`The record exists, but its value is different. Change it to the value shown here.`,
  },
  error: {
    label: msg`Couldn't check`,
    icon: SyncProblemIcon,
    tone: "neutral",
    explanation: msg`The DNS lookup didn't work, so nothing is known about this record. Check again in a moment.`,
  },
};

const UNKNOWN_STATUS: StatusInfo = {
  label: msg`Unknown status`,
  icon: HelpOutlineIcon,
  tone: "neutral",
  explanation: msg`The server reported a status this version of the console doesn't know. Reload the page to get the latest console.`,
};

export function statusInfo(status: string): StatusInfo {
  return STATUSES[status] ?? UNKNOWN_STATUS;
}

/** An optional record that is absent is worth knowing, not alarming. */
export function recordTone(record: Pick<DnsRecordCheck, "status" | "required">): Tone {
  const tone = statusInfo(record.status).tone;
  return tone === "error" && record.status === "missing" && !record.required ? "neutral" : tone;
}

/**
 * Every `detail` code of the contract: what is wrong and what to change, in
 * plain words.
 */
export const DETAILS: Record<string, MessageDescriptor> = {
  "mx.other_host": msg`The domain has MX records, but none of them points to this server, so its mail is delivered somewhere else. Replace them with the recommended value.`,
  "mx.not_first": msg`This server is listed, but another MX record has a lower number, and mail goes to the lowest number first. Give this server's MX record the lowest number, or remove the others.`,
  "spf.multiple": msg`There is more than one SPF record (TXT records that start with v=spf1). Receivers treat that as an error and ignore them all. Merge them into a single record.`,
  "spf.not_authorized": msg`The SPF record doesn't allow this server to send mail for the domain, so its mail can be rejected or land in spam. Add "mx" to the record, or replace it with the recommended value.`,
  "spf.soft_fail": msg`The record ends in "~all", which only asks receivers to be suspicious of other senders. It works, but "-all" protects the domain better against forged mail. Change "~all" to "-all" once every server that sends your mail is listed.`,
  "spf.neutral": msg`The record ends in "?all" or has no "all" at all, so it says nothing about other senders and doesn't protect the domain against forged mail. End it with "-all".`,
  "spf.pass_all": msg`The record ends in "+all", which allows anyone on the internet to send mail as this domain. Change it to "-all".`,
  "spf.unverified_include": msg`The record doesn't name this server directly. It may still allow it through "include:" or "redirect=", which this check doesn't follow. Make sure the included record covers this server, or add "mx" to this one.`,
  "dmarc.policy_none": msg`The policy is "p=none": receivers only send reports and still deliver forged mail. That is fine while you watch the reports; change it to "p=quarantine" or "p=reject" once your real mail passes.`,
  "dmarc.no_reports": msg`The record has no "rua" address, so nobody gets the reports that show who sends mail as this domain. Add "rua=mailto:" with an address someone reads.`,
  "dmarc.multiple": msg`There is more than one DMARC record. Receivers ignore them all. Keep a single one.`,
  "dmarc.invalid": msg`The record at this name isn't a valid DMARC policy: it has to start with "v=DMARC1" and contain "p=". Replace it with the recommended value.`,
  "dkim.other_key": msg`The record holds a different key from the one this server signs with, so receivers reject the signatures. Replace its value with the one shown here.`,
  "dkim.revoked": msg`The record has an empty "p=", which tells receivers the key was withdrawn, so signatures made with it fail. Replace its value with the one shown here.`,
  "dns.timeout": msg`The DNS lookup took too long. This is usually temporary: check again in a moment.`,
  "dns.failed": msg`The DNS lookup failed. The domain's name servers may be unreachable or misconfigured. Check again; if it keeps failing, look at the name servers set at the domain's registrar.`,
  "ptr.other_name": msg`This address resolves back to a different name. Many receivers reject mail from a server whose reverse DNS doesn't match its name. Ask whoever provides the server's IP address, usually the hosting company, to set the PTR record to the name shown here.`,
  "dnssec.insecure": msg`The zone isn't signed with DNSSEC, or its DS record isn't at the registrar, so a forged answer about these records can't be detected. Turn on DNSSEC signing at your DNS provider and publish the DS record it gives you at your registrar.`,
  "dnssec.bogus": msg`The zone is signed, but its signatures don't validate, so servers that check DNSSEC can't look these records up at all and mail fails. Usually the DS record at the registrar no longer matches the zone's key: update it, or fix the signing at your DNS provider.`,
  "dnssec.unavailable": msg`This server's DNS resolver doesn't pass DNSSEC signatures along, so nothing could be validated, and the server can't use DANE for its own deliveries either. This isn't about the domain's records: point the server at a resolver that supports DNSSEC.`,
  "dane.insecure": msg`There is a TLSA record, but its zone isn't signed with DNSSEC, so other servers ignore it. Sign the zone and publish its DS record at the registrar.`,
  "dane.other_key": msg`The TLSA records are signed, but they describe a different key from the certificate this server uses, so servers that check DANE refuse to deliver mail here and keep it waiting. Publish the record shown here, and remove the old one once the new one is in DNS.`,
  "dane.unusable": msg`The TLSA records only use kinds that mail servers can't check a certificate with (usages 0 and 1, or unknown ones), so senders insist on encryption but can't tell the real server from an impostor. Replace them with the record shown here.`,
  "dane.next_key": msg`A key the server will use but doesn't serve yet: staged or switched to on the Certificates page, or in the certificate file for its next restart. Publish this record next to the current one, then wait at least the TTL the old TLSA records had before switching or restarting; restarting first makes DANE senders hold back mail until DNS catches up. Keep both records until the certificate with the new key is served.`,
  "dane.in_use": msg`This record names the key the server serves now, and another key is on its way. It is still in use: keep it until the new certificate is served everywhere, and remove it only a TTL after that.`,
};

/** `missing` means something more specific for some purposes. */
const MISSING_BY_PURPOSE: Record<string, MessageDescriptor> = {
  host: msg`The server's name has no address record, so other mail servers can't find it. Add an A record (or AAAA for IPv6) for this name that points to the server.`,
  ptr: msg`This address has no reverse DNS. Many receivers reject mail from such a server. Ask whoever provides the server's IP address, usually the hosting company, to set the PTR record to the name shown here.`,
  dnssec: msg`Nothing to judge yet: DNSSEC is checked on the domain's MX records, and there are none. Add the MX record first.`,
  dane: msg`There is no TLSA record for this server. Mail still arrives, but senders that use DANE can't insist on encryption or tell the real server from an impostor. Publish the record shown here once the server's name is signed with DNSSEC.`,
};

/** The same for the server's own checks, where the purpose means something else. */
const SERVER_MISSING_BY_PURPOSE: Record<string, MessageDescriptor> = {
  dnssec: msg`Nothing to judge yet: DNSSEC is checked on the address record of the server's name, and there is none. Add that record first.`,
};

/** What the `found` word of a `dnssec` entry means. */
export const DNSSEC_FOUND: Record<string, MessageDescriptor> = {
  secure: msg`Signed, and the signatures are valid (secure)`,
  insecure: msg`Not signed (insecure)`,
  bogus: msg`Signed, but the signatures don't validate (bogus)`,
};

const UNKNOWN_DETAIL = msg`The server reported a problem this version of the console can't explain. Compare what DNS answered with the expected value.`;

/** What to tell the administrator about a record, or null when all is well. */
export function explanation(record: Pick<DnsRecordCheck, "status" | "detail" | "purpose">, server = false): MessageDescriptor | null {
  if (record.detail) return DETAILS[record.detail] ?? UNKNOWN_DETAIL;
  if (record.status === "missing") {
    const specific = (server ? SERVER_MISSING_BY_PURPOSE[record.purpose] : undefined) ?? MISSING_BY_PURPOSE[record.purpose];
    if (specific) return specific;
  }
  return statusInfo(record.status).explanation;
}

export function useToneColor(): (tone: Tone) => string {
  const { palette } = useTheme();
  return (tone) => (tone === "neutral" ? palette.text.secondary : palette[tone].main);
}

/** A small outlined label with an icon: the icon carries the colour, the text says the same. */
export function Badge({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  const c = useTheme().m3;
  return (
    <Box
      component="span"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 0.5,
        minHeight: 24,
        px: 1,
        border: `1px solid ${c.outlineVariant}`,
        borderRadius: "8px",
        fontSize: 13,
        fontWeight: 600,
        whiteSpace: "nowrap",
      }}
    >
      {icon}
      {children}
    </Box>
  );
}

export function StatusBadge({ record }: { record: Pick<DnsRecordCheck, "status" | "required"> }) {
  const { i18n } = useLingui();
  const color = useToneColor();
  const info = statusInfo(record.status);
  const Icon = info.icon;
  return <Badge icon={<Icon aria-hidden sx={{ fontSize: 16, color: color(recordTone(record)) }} />}>{i18n._(info.label)}</Badge>;
}
