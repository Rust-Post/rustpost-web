import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import BlockIcon from "@mui/icons-material/BlockOutlined";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutlined";
import DeleteSweepIcon from "@mui/icons-material/DeleteSweepOutlined";
import GppMaybeIcon from "@mui/icons-material/GppMaybeOutlined";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutlined";
import HelpOutlineIcon from "@mui/icons-material/HelpOutlined";
import HourglassEmptyIcon from "@mui/icons-material/HourglassEmptyOutlined";
import MoveToInboxIcon from "@mui/icons-material/MoveToInboxOutlined";
import RemoveCircleOutlineIcon from "@mui/icons-material/RemoveCircleOutlined";
import ReplyIcon from "@mui/icons-material/ReplyOutlined";
import ReportIcon from "@mui/icons-material/ReportOutlined";
import ScheduleIcon from "@mui/icons-material/ScheduleOutlined";
import SendIcon from "@mui/icons-material/SendOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmberOutlined";
import Box from "@mui/material/Box";
import type { SvgIconProps } from "@mui/material/SvgIcon";
import type { ComponentType, ReactNode } from "react";
import { Badge, useToneColor, type Tone } from "../domains/dnsStatus.tsx";
import { monoText } from "./format.ts";

interface Info {
  label: MessageDescriptor;
  icon: ComponentType<SvgIconProps>;
  tone: Tone;
}

/** Every outcome of the contract, as a word and an icon (never colour alone). */
export const STATUSES: Record<string, Info> = {
  delivered: { label: msg`Delivered`, icon: CheckCircleOutlineIcon, tone: "success" },
  junk: { label: msg`Junk`, icon: ReportIcon, tone: "warning" },
  quarantined: { label: msg`Quarantined`, icon: GppMaybeIcon, tone: "warning" },
  rejected: { label: msg`Rejected`, icon: BlockIcon, tone: "error" },
  deferred: { label: msg`Deferred`, icon: ScheduleIcon, tone: "warning" },
  queued: { label: msg`Queued`, icon: HourglassEmptyIcon, tone: "neutral" },
  bounced: { label: msg`Bounced`, icon: ReplyIcon, tone: "error" },
  discarded: { label: msg`Discarded by filter`, icon: DeleteSweepIcon, tone: "neutral" },
};

/** What each outcome means, for the filter and the details. */
const STATUS_MEANINGS: Record<string, { inbound?: MessageDescriptor; outbound?: MessageDescriptor }> = {
  delivered: {
    inbound: msg`The message is in the inbox of every recipient.`,
    outbound: msg`The receiving servers accepted the message for every recipient.`,
  },
  junk: { inbound: msg`The message was delivered to the Junk folder.` },
  quarantined: { inbound: msg`The content filter holds the message in quarantine; an administrator can release it or delete it.` },
  rejected: { inbound: msg`This server refused the message; the sender's server tells the sender.` },
  deferred: {
    inbound: msg`This server couldn't take the message for now. The sending server will try again.`,
    outbound: msg`At least one recipient waits for another delivery attempt.`,
  },
  queued: { outbound: msg`The message is in the outbound queue; no delivery attempt has finished yet.` },
  bounced: { outbound: msg`Delivery failed for good for at least one recipient, and nothing is left to try.` },
  discarded: {
    inbound: msg`The recipients' own mail filters discarded or refused the message, so nothing was stored.`,
    outbound: msg`The mail filters of the local recipients discarded or refused the message, so nothing was stored.`,
  },
};

const OUTBOUND = "outbound";

/** What this outcome means for mail in this direction, if the contract defines it. */
export function statusMeaning(status: string, direction: string): MessageDescriptor | undefined {
  const meanings = STATUS_MEANINGS[status];
  return direction === OUTBOUND ? meanings?.outbound : meanings?.inbound;
}

/** The outcome as an outlined label: icon and word. An unknown status shows as it is. */
export function OutcomeBadge({ status }: { status: string }) {
  const { i18n } = useLingui();
  const color = useToneColor();
  const info = STATUSES[status];
  const Icon = info?.icon ?? HelpOutlineIcon;
  return (
    <Badge icon={<Icon aria-hidden sx={{ fontSize: 16, color: color(info?.tone ?? "neutral") }} />}>
      {info ? i18n._(info.label) : status}
    </Badge>
  );
}

export const DIRECTIONS: Record<string, { label: MessageDescriptor; icon: ComponentType<SvgIconProps> }> = {
  inbound: { label: msg`Inbound`, icon: MoveToInboxIcon },
  outbound: { label: msg`Outbound`, icon: SendIcon },
};

/** The direction as an icon and a word. */
export function DirectionLabel({ direction }: { direction: string }) {
  const { i18n } = useLingui();
  const info = DIRECTIONS[direction];
  const Icon = info?.icon ?? HelpOutlineIcon;
  return (
    <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.75, whiteSpace: "nowrap" }}>
      {/* The arrow of "send" follows the reading direction. */}
      <Icon aria-hidden sx={{ fontSize: 18, color: "text.secondary", "[dir=rtl] &": { transform: "scaleX(-1)" } }} />
      {info ? i18n._(info.label) : direction}
    </Box>
  );
}

/** The results of SPF, DKIM and DMARC checks. */
const RESULTS: Record<string, Info> = {
  pass: { label: msg`Pass`, icon: CheckCircleOutlineIcon, tone: "success" },
  fail: { label: msg`Fail`, icon: ErrorOutlineIcon, tone: "error" },
  softfail: { label: msg`Soft fail`, icon: WarningAmberIcon, tone: "warning" },
  neutral: { label: msg`Neutral`, icon: RemoveCircleOutlineIcon, tone: "neutral" },
  none: { label: msg`None`, icon: RemoveCircleOutlineIcon, tone: "neutral" },
  temperror: { label: msg`Temporary error`, icon: ScheduleIcon, tone: "neutral" },
  permerror: { label: msg`Permanent error`, icon: ErrorOutlineIcon, tone: "error" },
};

export function ResultBadge({ result }: { result: string }) {
  const { i18n } = useLingui();
  const color = useToneColor();
  const info = RESULTS[result];
  const Icon = info?.icon ?? HelpOutlineIcon;
  return (
    <Badge icon={<Icon aria-hidden sx={{ fontSize: 16, color: color(info?.tone ?? "neutral") }} />}>
      {info ? i18n._(info.label) : result}
    </Badge>
  );
}

/** What each signal of the spam filter means. Unknown names show without one. */
export const SIGNALS: Record<string, MessageDescriptor> = {
  DMARC_FAIL: msg`The message fails DMARC: neither SPF nor DKIM vouches for the domain in its From address.`,
  SPF_FAIL: msg`The sender's domain says the sending server isn't allowed to send its mail (SPF fail).`,
  SPF_SOFTFAIL: msg`The sender's domain says the sending server is probably not allowed to send its mail (SPF soft fail).`,
  NO_DKIM: msg`The message has no DKIM signature that verifies.`,
  DNSBL_LISTED: msg`The sending server's address is on a blocklist.`,
  MISSING_DATE: msg`The message has no Date header.`,
  MISSING_MESSAGE_ID: msg`The message has no Message-ID header.`,
  MISSING_FROM: msg`The message has no From header.`,
  NO_RDNS: msg`The sending server's address has no reverse DNS name.`,
  HELO_IP: msg`The sending server introduced itself with a bare IP address instead of a name.`,
  HELO_UNRESOLVED: msg`The name the sending server introduced itself with doesn't exist in DNS.`,
};

/**
 * Addresses, host names, IPs, ids and SMTP replies read left to right in any
 * language; `code` also sets them in the monospace face.
 */
export function Ltr({ children, code = false }: { children: ReactNode; code?: boolean }) {
  return (
    <Box component="span" dir="ltr" sx={{ unicodeBidi: "isolate", overflowWrap: "anywhere", ...(code ? monoText : null) }}>
      {children}
    </Box>
  );
}
