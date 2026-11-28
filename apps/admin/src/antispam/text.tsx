import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import BlockIcon from "@mui/icons-material/Block";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutlined";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutlined";
import HelpOutlineIcon from "@mui/icons-material/HelpOutlined";
import HourglassEmptyIcon from "@mui/icons-material/HourglassEmptyOutlined";
import RemoveCircleOutlineIcon from "@mui/icons-material/RemoveCircleOutlined";
import SyncProblemIcon from "@mui/icons-material/SyncProblemOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmberOutlined";
import type { SvgIconProps } from "@mui/material/SvgIcon";
import type { ComponentType } from "react";
import { fieldErrors } from "../api/http.ts";
import { fieldMessage, problemMessage } from "../api/problems.ts";
import type { Tone } from "../domains/dnsStatus.tsx";

/** What each signal of `X-Spam-Status` means, in one line. */
export const SIGNALS: Record<string, MessageDescriptor> = {
  DMARC_FAIL: msg`The message fails the DMARC check of the domain in its From address.`,
  SPF_FAIL: msg`The sender's SPF record says this server may not send for the domain.`,
  SPF_SOFTFAIL: msg`The sender's SPF record says this server probably may not send for the domain.`,
  NO_DKIM: msg`The message has no DKIM signature that verifies.`,
  DNSBL_LISTED: msg`The sending server or its domain is on a blocklist whose action is "Deliver to Junk". Blocklists set to "Add to the score" use their own weight instead.`,
  MISSING_DATE: msg`The message has no Date header.`,
  MISSING_MESSAGE_ID: msg`The message has no Message-ID header.`,
  MISSING_FROM: msg`The message has no From header.`,
  NO_RDNS: msg`The sending server's address has no reverse DNS name that points back to it.`,
  HELO_IP: msg`The sending server introduced itself with an IP address instead of a name.`,
  HELO_UNRESOLVED: msg`The name the sending server introduced itself with does not exist in DNS.`,
};

export const UNKNOWN_SIGNAL = msg`A signal this version of the console doesn't know. Reload the page to get the latest console.`;

interface StatusInfo {
  label: MessageDescriptor;
  icon: ComponentType<SvgIconProps>;
  tone: Tone;
}

/** A blocklist's health, as a word and an icon (never colour alone). */
const HEALTH: Record<string, StatusInfo> = {
  untested: { label: msg`Not tested`, icon: HelpOutlineIcon, tone: "neutral" },
  ok: { label: msg`Works`, icon: CheckCircleOutlineIcon, tone: "success" },
  refused: { label: msg`Refuses this server`, icon: BlockIcon, tone: "error" },
  timeout: { label: msg`No answer`, icon: HourglassEmptyIcon, tone: "warning" },
  not_found: { label: msg`Not a blocklist`, icon: RemoveCircleOutlineIcon, tone: "error" },
  lists_everything: { label: msg`Lists everything`, icon: ErrorOutlineIcon, tone: "error" },
  no_ipv6: { label: msg`IPv4 only`, icon: WarningAmberIcon, tone: "warning" },
};

const UNKNOWN_STATUS: StatusInfo = { label: msg`Unknown status`, icon: SyncProblemIcon, tone: "neutral" };

export function healthInfo(status: string): StatusInfo {
  return HEALTH[status] ?? UNKNOWN_STATUS;
}

/** What the 127.255.255.x answers of the large lists mean, and what to do. */
const REFUSALS: Record<string, MessageDescriptor> = {
  "127.255.255.252": msg`The blocklist answered that the zone name is mistyped (127.255.255.252). Check the zone, and the Data Query Service key if you use one. Until this is fixed the blocklist lists nobody, so it protects nothing.`,
  "127.255.255.254": msg`The blocklist refused the query because it came through a public DNS resolver, such as a cloud provider's or 8.8.8.8 (it answered 127.255.255.254). It is not a listing: until this is fixed the blocklist lists nobody, so it protects nothing. Either get a Data Query Service key from Spamhaus and enter it here, or run your own recursive resolver (Unbound, for example) on this server and name it under "nameservers" in the [antispam] section of the server's configuration file.`,
  "127.255.255.255": msg`The blocklist answered that this server sends too many queries (127.255.255.255). Until this is fixed it lists nobody, so it protects nothing. Use a Data Query Service key, or ask the blocklist's operator for a plan that fits your volume.`,
};

const EXPLANATIONS: Record<string, MessageDescriptor> = {
  untested: msg`Nobody has tested this blocklist yet. Test it before you enable it.`,
  ok: msg`The blocklist answered its test entries as expected.`,
  refused: msg`The blocklist refuses queries from this server's DNS resolver. It is not a listing: until this is fixed the blocklist lists nobody, so it protects nothing. Use a Data Query Service key if the blocklist offers one, or run your own recursive resolver on this server.`,
  timeout: msg`The blocklist did not answer in time. It may be down, a firewall may block DNS, or it ignores servers it does not know: Barracuda, for example, only answers resolvers whose address you have registered with them. While it does not answer it lists nobody; mail is never refused because of that.`,
  not_found: msg`The zone does not list 127.0.0.2, the test entry every blocklist must have. The zone name is probably wrong, or this is not a blocklist.`,
  lists_everything: msg`The zone lists 127.0.0.1, which no blocklist may list. It is probably a parked or wildcard domain. If you enable it with the action "Refuse", it refuses all mail. Keep it disabled.`,
  no_ipv6: msg`The blocklist works for IPv4 addresses, but its IPv6 test entry is not listed, so it has no IPv6 data. Edit it and turn off "Also check IPv6 clients".`,
};

const UNKNOWN_EXPLANATION = msg`The server reported a status this version of the console doesn't know. Reload the page to get the latest console.`;

/** What to tell the administrator about a blocklist's health. */
export function healthExplanation(health: { status: string; answer: string | null }): MessageDescriptor {
  if (health.status === "refused" && health.answer && REFUSALS[health.answer]) return REFUSALS[health.answer]!;
  return EXPLANATIONS[health.status] ?? UNKNOWN_EXPLANATION;
}

/** How one blocklist answered in the test or the lookup tool. */
const OUTCOMES: Record<string, StatusInfo> = {
  listed: { label: msg`Listed`, icon: ErrorOutlineIcon, tone: "error" },
  not_listed: { label: msg`Not listed`, icon: CheckCircleOutlineIcon, tone: "success" },
  ignored: { label: msg`Answer doesn't count`, icon: RemoveCircleOutlineIcon, tone: "neutral" },
  refused: { label: msg`Query refused`, icon: BlockIcon, tone: "warning" },
  timeout: { label: msg`No answer`, icon: HourglassEmptyIcon, tone: "warning" },
};

export function outcomeInfo(outcome: string): StatusInfo {
  return OUTCOMES[outcome] ?? UNKNOWN_STATUS;
}

/** Field error codes of the antispam endpoints, as text under the field. */
const FIELD_MESSAGES: Record<string, MessageDescriptor> = {
  "threshold.range": msg`Enter a number above 0, up to 1000.`,
  "threshold.order": msg`The score for refusing can't be lower than the score for Junk.`,
  "weight.range": msg`Enter a number from 0 to 100.`,
  "signal.unknown": msg`The server doesn't know this signal.`,
  "preset.unknown": msg`The server doesn't know this blocklist.`,
  "zone.invalid": msg`Enter the blocklist's DNS zone, such as bl.example.org.`,
  "zone.taken": msg`There is already a blocklist with this zone.`,
  "dqs.unsupported": msg`This blocklist has no Data Query Service.`,
  "dqs.invalid": msg`A key is 10 to 63 letters and digits, without dots or spaces.`,
  "code.invalid": msg`Enter an address between 127.0.0.1 and 127.255.254.255.`,
  "code.order": msg`The end of the range can't be below its start.`,
  "cidr.invalid": msg`Enter an IP address or a network, such as 192.0.2.7 or 192.0.2.0/24.`,
  "sender.duplicate": msg`This sender is already on the allowed or the blocked list.`,
  "lookup.invalid": msg`Enter an IP address, a domain or an e-mail address.`,
};

export function antispamFieldMessage(code: string): MessageDescriptor {
  return FIELD_MESSAGES[code] ?? fieldMessage(code);
}

/**
 * Splits a failed request into messages per field (by the field's full
 * name, such as `weights.NO_DKIM` or `codes[1].last`) for the fields the
 * form shows, and one message for the form when something is left over.
 */
export function antispamErrors(
  error: unknown,
  shown: (field: string) => boolean,
): { fields: Record<string, MessageDescriptor>; form: MessageDescriptor | null } {
  const fields: Record<string, MessageDescriptor> = {};
  let unplaced = false;
  for (const entry of fieldErrors(error)) {
    if (shown(entry.field)) fields[entry.field] ??= antispamFieldMessage(entry.code);
    else unplaced = true;
  }
  const placed = Object.keys(fields).length > 0;
  return { fields, form: placed && !unplaced ? null : problemMessage(error) };
}

/** "5", "2.5": a number as the forms show and read it. */
export function numberText(value: number): string {
  return String(value);
}

/** Reads a number typed with a point or a comma; null when it is not one. */
export function parseNumber(text: string): number | null {
  const cleaned = text.trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}
