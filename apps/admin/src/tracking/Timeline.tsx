import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import BlockIcon from "@mui/icons-material/BlockOutlined";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutlined";
import FilterAltIcon from "@mui/icons-material/FilterAltOutlined";
import GppMaybeIcon from "@mui/icons-material/GppMaybeOutlined";
import ForwardIcon from "@mui/icons-material/ForwardOutlined";
import AutoReplyIcon from "@mui/icons-material/ReplyAllOutlined";
import ForwardToInboxIcon from "@mui/icons-material/ForwardToInboxOutlined";
import HourglassEmptyIcon from "@mui/icons-material/HourglassEmptyOutlined";
import MoveToInboxIcon from "@mui/icons-material/MoveToInboxOutlined";
import ReplyIcon from "@mui/icons-material/ReplyOutlined";
import ReportIcon from "@mui/icons-material/ReportOutlined";
import ScheduleIcon from "@mui/icons-material/ScheduleOutlined";
import ShieldIcon from "@mui/icons-material/ShieldOutlined";
import UploadIcon from "@mui/icons-material/UploadOutlined";
import Box from "@mui/material/Box";
import type { SvgIconProps } from "@mui/material/SvgIcon";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useState, type ComponentType, type ReactNode } from "react";
import type { AttemptTls, TraceEvent, Verdict } from "../api/tracking.ts";
import { useToneColor, type Tone } from "../domains/dnsStatus.tsx";
import { formatRelative } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { formatMoment, formatScore, monoText } from "./format.ts";
import { Ltr, ResultBadge, SIGNALS } from "./status.tsx";

/** Why the filter decided what it did (`verdict.reason`). */
const VERDICT_REASONS: Record<string, MessageDescriptor> = {
  "dmarc-reject": msg`The message fails DMARC, and the sender's domain asks receivers to reject such mail.`,
  "dmarc-quarantine": msg`The message fails DMARC, and the sender's domain asks receivers to treat such mail as junk.`,
  "spf-fail": msg`The sender's domain doesn't allow the sending server to send its mail (SPF).`,
  dnsbl: msg`The sending server is on a blocklist.`,
  score: msg`The tests below added up to a score over the limit.`,
};

/** Why a message or a recipient was refused (`reason` of a `rejected` event). */
const REJECT_REASONS: Record<string, MessageDescriptor> = {
  unknown_recipient: msg`This address doesn't exist on this server.`,
  relay_denied: msg`This server doesn't host the recipient's domain, and it doesn't pass on mail for strangers (relaying denied).`,
  dnsbl: msg`The sending server is on a blocklist.`,
  spam: msg`The spam filter scored the message as spam.`,
  content: msg`The content filter scored what the message says as spam, and refusing because of content is on.`,
  dmarc: msg`The message fails the DMARC policy of the sender's domain.`,
  sieve: msg`The mail filters of the recipients refused the message.`,
  mailbox_full: msg`The recipient's mailbox is full: the sending server will try again later.`,
};

/** The notes of a `sieve` event (docs/sieve.md 3.9). */
const SIEVE_NOTES: Record<string, MessageDescriptor> = {
  missing_mailbox: msg`A folder the filter names doesn't exist, so the message went to the default folder.`,
  create_limit: msg`The filter may not create more folders, so the message went to the default folder.`,
  junk_kept: msg`The spam filter put the message in Junk and the script doesn't handle spam, so it stayed in Junk.`,
  redirect_policy: msg`Forwarding to that address isn't allowed for this user, so no copy was sent.`,
  redirect_limit: msg`The filter forwards to more addresses than one message may go to; the extra ones were ignored.`,
  redirect_daily_limit: msg`The user reached the daily limit of forwarded copies, so no copy was sent.`,
  redirect_junk: msg`Junk mail is never forwarded.`,
  suspended: msg`An administrator paused this user's filters.`,
  disabled: msg`Filters are turned off for this user's domain or for the server.`,
};

/** Why no automatic reply went out (docs/sieve.md 3.6). */
const AUTOREPLY_REASONS: Record<string, MessageDescriptor> = {
  not_stored: msg`The message wasn't stored (it was discarded or refused).`,
  spam: msg`The message is junk.`,
  null_sender: msg`The message has no return address (a bounce or another automatic notice).`,
  own_address: msg`The message comes from one of the user's own addresses.`,
  auto_submitted: msg`The message was sent automatically (it has an Auto-Submitted header).`,
  list: msg`The message comes from a mailing list.`,
  bulk: msg`The message is bulk mail (Precedence header).`,
  automated_sender: msg`The sender is an automated address, such as noreply or mailer-daemon.`,
  not_addressed: msg`None of the user's addresses is in To or Cc (they got it in Bcc or through a list).`,
  recent: msg`This sender already got a reply in the current period.`,
  limit: msg`The user reached the daily limit of automatic replies.`,
};

const DMARC_POLICIES: Record<string, MessageDescriptor> = {
  none: msg`The domain asks receivers to take no action when DMARC fails (policy "none").`,
  quarantine: msg`The domain asks receivers to treat mail that fails DMARC as junk (policy "quarantine").`,
  reject: msg`The domain asks receivers to reject mail that fails DMARC (policy "reject").`,
};

function Detail({ children }: { children: ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary" component="p" sx={{ mt: 0.25 }}>
      {children}
    </Typography>
  );
}

/** An SMTP reply, exactly as it was sent. */
export function Reply({ label, children }: { label: ReactNode; children: string }) {
  const c = useTheme().m3;
  return (
    <Box sx={{ mt: 0.75 }}>
      <Typography variant="caption" color="text.secondary" component="p">
        {label}
      </Typography>
      <Box dir="ltr" sx={{ ...monoText, textAlign: "start", backgroundColor: c.surfaceContainer, borderRadius: "8px", px: 1, py: 0.5 }}>
        {children}
      </Box>
    </Box>
  );
}

/** "Nov 27, 2026, 10:22:00 AM (in 12 minutes)". */
function Moment({ iso }: { iso: string }) {
  const { intl } = useLocale();
  const [now] = useState(() => Date.now());
  const relative = formatRelative(iso, intl, now);
  return (
    <time dateTime={iso}>
      {formatMoment(iso, intl)} ({relative})
    </time>
  );
}

function CheckRow({ name, children }: { name: string; children: ReactNode }) {
  return (
    <Box component="li" sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 1, rowGap: 0.5, py: 0.5 }}>
      <Typography component="span" variant="body2" sx={{ fontWeight: 700, minWidth: 56 }}>
        {name}
      </Typography>
      {children}
    </Box>
  );
}

/** The sender checks and the tests that fired, each with what it means. */
export function VerdictDetails({ verdict }: { verdict: Verdict }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const reason = verdict.reason ? VERDICT_REASONS[verdict.reason] : null;
  const tests = Array.isArray(verdict.tests) ? verdict.tests : [];
  const dkim = Array.isArray(verdict.dkim) ? verdict.dkim : [];
  const { spf, dmarc, dnsbl } = verdict;
  const policy = dmarc ? DMARC_POLICIES[dmarc.policy] : null;
  const dmarcPolicy = dmarc?.policy ?? "";

  return (
    <Box sx={{ mt: 1 }}>
      {verdict.reason && <Detail>{reason ? i18n._(reason) : <Ltr code>{verdict.reason}</Ltr>}</Detail>}
      <Box component="ul" aria-label={t`Sender checks`} sx={{ listStyle: "none", m: 0, mt: 1, p: 0 }}>
        {spf && (
          <CheckRow name="SPF">
            <ResultBadge result={spf.result} />
            {spf.domain && (
              <Typography component="span" variant="body2">
                <Trans>
                  for <Ltr>{spf.domain}</Ltr>
                </Trans>
              </Typography>
            )}
          </CheckRow>
        )}
        {dkim.length === 0 ? (
          <CheckRow name="DKIM">
            <Typography component="span" variant="body2">
              <Trans>The message has no DKIM signature.</Trans>
            </Typography>
          </CheckRow>
        ) : (
          dkim.map((signature, index) => {
            const { domain, selector } = signature;
            return (
              <CheckRow key={index} name="DKIM">
                <ResultBadge result={signature.result} />
                <Typography component="span" variant="body2">
                  <Trans>
                    signature of <Ltr>{domain}</Ltr>, selector <Ltr>{selector}</Ltr>
                  </Trans>
                </Typography>
              </CheckRow>
            );
          })
        )}
        {dmarc && (
          <CheckRow name="DMARC">
            <ResultBadge result={dmarc.result} />
            <Typography component="span" variant="body2">
              <Trans>
                for <Ltr>{dmarc.domain}</Ltr>
              </Trans>
            </Typography>
            {dmarcPolicy && (
              <Typography component="span" variant="body2" color="text.secondary" sx={{ flexBasis: "100%" }}>
                {policy ? i18n._(policy) : <Ltr code>{dmarcPolicy}</Ltr>}
              </Typography>
            )}
          </CheckRow>
        )}
        {dnsbl && (
          <CheckRow name={t`Blocklist`}>
            <Typography component="span" variant="body2">
              <Trans>
                The sending server is listed by <Ltr>{dnsbl}</Ltr>.
              </Trans>
            </Typography>
          </CheckRow>
        )}
      </Box>
      {tests.length === 0 ? (
        <Detail>
          <Trans>No test of the spam filter fired.</Trans>
        </Detail>
      ) : (
        <Box component="ul" aria-label={t`Tests that fired`} sx={{ listStyle: "none", m: 0, mt: 1, p: 0 }}>
          {tests.map((test, index) => {
            const meaning = SIGNALS[test.name];
            const score = formatScore(test.score, intl);
            return (
              <Box component="li" key={`${test.name}:${index}`} sx={{ display: "flex", gap: 1, py: 0.5, borderTop: 1, borderColor: "divider" }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Ltr code>{test.name}</Ltr>
                  {meaning && <Detail>{i18n._(meaning)}</Detail>}
                </Box>
                <Typography component="span" variant="body2" dir="ltr" aria-label={t`${score} points`} sx={{ fontWeight: 700, whiteSpace: "nowrap" }}>
                  {test.score >= 0 ? "+" : ""}
                  {score}
                </Typography>
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
}

function AttemptTlsLine({ tls }: { tls: AttemptTls }) {
  if (tls === null || tls === undefined) return null;
  if (tls === false) {
    return (
      <Detail>
        <Trans>The connection was not encrypted.</Trans>
      </Detail>
    );
  }
  const version = tls.version;
  return (
    <Detail>
      {tls.verified === true ? (
        <Trans>
          Encrypted with <Ltr>{version}</Ltr>; the server's certificate was verified.
        </Trans>
      ) : tls.verified === false ? (
        <Trans>
          Encrypted with <Ltr>{version}</Ltr>, but the server's certificate could not be verified.
        </Trans>
      ) : (
        <Trans>
          Encrypted with <Ltr>{version}</Ltr>; the server's certificate was not checked.
        </Trans>
      )}
    </Detail>
  );
}

/**
 * The TLS policies of an `attempt` (server docs/dane.md 3 and 4, docs/mta-sts.md 5), apart from
 * `dane-fail: <why>` and `mta-sts-fail: <why>`.
 */
const TLS_POLICIES: Record<string, { label: MessageDescriptor; explanation: MessageDescriptor }> = {
  dane: {
    label: msg`DANE`,
    explanation: msg`The recipient's domain publishes its mail server's certificate in DNS, signed with DNSSEC, so the connection had to be encrypted and the certificate had to match. Nobody on the way could read or redirect the message.`,
  },
  "dane-encrypt-only": {
    label: msg`DANE, encryption only`,
    explanation: msg`The recipient's domain requires encryption through DNSSEC-signed TLSA records, but none of them can be used to check a certificate, so the connection was encrypted without knowing who was on the other end.`,
  },
  opportunistic: {
    label: msg`Opportunistic`,
    explanation: msg`Neither DANE nor an MTA-STS policy covers the recipient's domain, so the connection is encrypted only when the receiving server offers it, and nothing stops someone on the way from removing the encryption.`,
  },
  required: {
    label: msg`Encryption required (MTA-STS)`,
    explanation: msg`The recipient's domain publishes a policy that requires an encrypted connection with a valid certificate.`,
  },
  "mta-sts-testing": {
    label: msg`MTA-STS, testing`,
    explanation: msg`The recipient's domain publishes an MTA-STS policy in testing mode, so delivery went ahead as if there were no policy; the server only noted in its log what the policy would have refused.`,
  },
  smarthost: {
    label: msg`Relay`,
    explanation: msg`The message went through the relay (smarthost) set in the server's configuration, always encrypted and with its certificate checked.`,
  },
};

const DANE_FAIL = "dane-fail:";
const MTA_STS_FAIL = "mta-sts-fail:";

/** The TLS policy of an attempt: what protected the connection, or why DANE or MTA-STS ruled the host out. */
function TlsPolicyLine({ policy, reply }: { policy: string | null | undefined; reply: string | null }) {
  const { i18n } = useLingui();
  if (!policy) return null;
  if (policy.startsWith(DANE_FAIL)) {
    const why = policy.slice(DANE_FAIL.length).trim();
    return (
      <>
        <Detail>
          <Trans>
            TLS policy: DANE failed. The recipient's domain requires, through DNSSEC, an encrypted connection with a
            certificate its TLSA records describe, and that didn't work, so nothing was sent to this server. The
            message waits and is tried again; if it keeps failing, the recipient's administrator has to fix their DNS
            or certificate.
          </Trans>
        </Detail>
        {/* A failed connection's reason is often the reply shown below already. */}
        {why && why !== reply && <Reply label={<Trans>Why DANE ruled the server out</Trans>}>{why}</Reply>}
      </>
    );
  }
  if (policy.startsWith(MTA_STS_FAIL)) {
    const why = policy.slice(MTA_STS_FAIL.length).trim();
    return (
      <>
        <Detail>
          <Trans>
            TLS policy: MTA-STS failed. The recipient's domain publishes a policy that allows only the mail servers it
            names, over an encrypted connection with a valid certificate, and this server didn't qualify, so nothing
            was sent to it. The message waits and is tried again; if it keeps failing, the recipient's administrator
            has to fix their policy, mail servers or certificate.
          </Trans>
        </Detail>
        {why && why !== reply && <Reply label={<Trans>Why MTA-STS ruled the server out</Trans>}>{why}</Reply>}
      </>
    );
  }
  const known = TLS_POLICIES[policy];
  if (!known) {
    return (
      <Detail>
        <Trans>
          TLS policy: <Ltr code>{policy}</Ltr>
        </Trans>
      </Detail>
    );
  }
  const label = i18n._(known.label);
  return (
    <Detail>
      <Trans>TLS policy: {label}.</Trans> {i18n._(known.explanation)}
    </Detail>
  );
}

interface Step {
  icon: ComponentType<SvgIconProps>;
  tone: Tone;
  title: ReactNode;
  body?: ReactNode;
}

/** A list of addresses, each left to right. */
function Addresses({ list }: { list: readonly string[] }) {
  const { intl } = useLocale();
  if (list.length === 0) return <Ltr>?</Ltr>;
  const parts = new Intl.ListFormat(intl, { style: "long", type: "conjunction" }).formatToParts(list);
  return (
    <>
      {parts.map((part, index) => (part.type === "element" ? <Ltr key={index}>{part.value}</Ltr> : <span key={index}>{part.value}</span>))}
    </>
  );
}

/** What a recipient's mail filter decided, with its notes and error. */
function sieveStep(
  event: Extract<TraceEvent, { kind: "sieve" }>,
  recipient: string,
  i18n: ReturnType<typeof useLingui>["i18n"],
  intl: string,
): Step {
  const script = event.script ?? "";
  const result = event.result;
  const paths = (Array.isArray(event.mailboxes) ? event.mailboxes : []).map((mailbox) => mailbox.path);
  const notes = Array.isArray(event.notes) ? event.notes : [];
  const named = (text: ReactNode, unnamed: ReactNode) => (script ? text : unnamed);
  const tone: Tone = result === "error" ? "error" : result === "discarded" || result === "rejected" ? "warning" : "neutral";
  const title =
    result === "filed"
      ? named(
          <Trans>
            The mail filter <Ltr code>{script}</Ltr> of <Ltr>{recipient}</Ltr> filed the message in <Addresses list={paths} />.
          </Trans>,
          <Trans>
            The mail filter of <Ltr>{recipient}</Ltr> filed the message in <Addresses list={paths} />.
          </Trans>,
        )
      : result === "discarded"
        ? named(
            <Trans>
              The mail filter <Ltr code>{script}</Ltr> of <Ltr>{recipient}</Ltr> discarded the message.
            </Trans>,
            <Trans>
              The mail filter of <Ltr>{recipient}</Ltr> discarded the message.
            </Trans>,
          )
        : result === "rejected"
          ? named(
              <Trans>
                The mail filter <Ltr code>{script}</Ltr> of <Ltr>{recipient}</Ltr> refused the message.
              </Trans>,
              <Trans>
                The mail filter of <Ltr>{recipient}</Ltr> refused the message.
              </Trans>,
            )
          : result === "error"
            ? named(
                <Trans>
                  The mail filter <Ltr code>{script}</Ltr> of <Ltr>{recipient}</Ltr> failed, so the message was kept.
                </Trans>,
                <Trans>
                  The mail filter of <Ltr>{recipient}</Ltr> failed, so the message was kept.
                </Trans>,
              )
            : result === "skipped"
              ? (
                  <Trans>
                    The mail filter of <Ltr>{recipient}</Ltr> didn't run.
                  </Trans>
                )
              : result === "kept"
                ? named(
                    <Trans>
                      The mail filter <Ltr code>{script}</Ltr> of <Ltr>{recipient}</Ltr> kept the message.
                    </Trans>,
                    <Trans>
                      <Ltr>{recipient}</Ltr> has no active mail filter.
                    </Trans>,
                  )
                : (
                    <Trans>
                      The mail filter of <Ltr>{recipient}</Ltr> decided: <Ltr code>{result}</Ltr>
                    </Trans>
                  );
  const steps = typeof event.steps === "number" ? new Intl.NumberFormat(intl).format(event.steps) : null;
  return {
    icon: FilterAltIcon,
    tone,
    title,
    body: (
      <>
        {notes.map((note) => (
          <Detail key={note}>{SIEVE_NOTES[note] ? i18n._(SIEVE_NOTES[note]) : <Ltr code>{note}</Ltr>}</Detail>
        ))}
        {event.error && <Reply label={<Trans>The error</Trans>}>{event.error}</Reply>}
        {steps && result !== "skipped" && (
          <Detail>
            <Trans>Steps the filter took: {steps}</Trans>
          </Detail>
        )}
      </>
    ),
  };
}

/** One event in plain language, or null for a kind this console doesn't know. */
function explain(event: TraceEvent, verdict: Verdict | null, i18n: ReturnType<typeof useLingui>["i18n"], intl: string): Step | null {
  const recipient = event.recipient ?? "";
  switch (event.kind) {
    case "received": {
      const { helo, clientIp } = event;
      return {
        icon: MoveToInboxIcon,
        tone: "neutral",
        title: event.tls ? (
          <Trans>
            Received from <Ltr>{helo}</Ltr> (<Ltr>{clientIp}</Ltr>) over an encrypted connection (TLS).
          </Trans>
        ) : (
          <Trans>
            Received from <Ltr>{helo}</Ltr> (<Ltr>{clientIp}</Ltr>) over an unencrypted connection.
          </Trans>
        ),
      };
    }
    case "filtered": {
      const score = formatScore(event.score, intl);
      const action = event.action;
      return {
        icon: ShieldIcon,
        tone:
          action === "accept" ? "success" : action === "junk" || action === "quarantine" || action === "tempfail" ? "warning" : action === "reject" ? "error" : "neutral",
        title:
          action === "accept" ? (
            <Trans>The spam filter accepted the message (score {score}).</Trans>
          ) : action === "junk" ? (
            <Trans>The spam filter marked the message as junk (score {score}).</Trans>
          ) : action === "reject" ? (
            <Trans>The spam filter decided to reject the message (score {score}).</Trans>
          ) : action === "quarantine" ? (
            <Trans>The spam filter held the message in quarantine (score {score}).</Trans>
          ) : action === "tempfail" ? (
            <Trans>The spam filter could not decide (Rspamd did not answer) and asked the sending server to try again later (score {score}).</Trans>
          ) : (
            <Trans>
              The spam filter decided: <Ltr code>{action}</Ltr> (score {score}).
            </Trans>
          ),
        body: verdict ? <VerdictDetails verdict={verdict} /> : null,
      };
    }
    case "delivered": {
      // The folder's role (or "other"); the folder itself is shown by its path when there is one.
      const role = event.mailbox;
      const mailbox = event.path || role;
      return {
        icon: role === "junk" ? ReportIcon : CheckCircleOutlineIcon,
        tone: role === "junk" ? "warning" : "success",
        title:
          role === "inbox" ? (
            <Trans>
              Delivered to the Inbox of <Ltr>{recipient}</Ltr>.
            </Trans>
          ) : role === "junk" ? (
            <Trans>
              Delivered to the Junk folder of <Ltr>{recipient}</Ltr>.
            </Trans>
          ) : role === "trash" ? (
            <Trans>
              Delivered to the Trash of <Ltr>{recipient}</Ltr>.
            </Trans>
          ) : role === "archive" ? (
            <Trans>
              Delivered to the Archive of <Ltr>{recipient}</Ltr>.
            </Trans>
          ) : (
            <Trans>
              Delivered to the folder <Ltr>{mailbox}</Ltr> of <Ltr>{recipient}</Ltr>.
            </Trans>
          ),
      };
    }
    case "rejected": {
      const reason = REJECT_REASONS[event.reason];
      return {
        icon: BlockIcon,
        tone: "error",
        title: recipient ? (
          <Trans>
            Refused mail for <Ltr>{recipient}</Ltr>.
          </Trans>
        ) : (
          <Trans>Refused the message.</Trans>
        ),
        body: (
          <>
            <Detail>{reason ? i18n._(reason) : <Ltr code>{event.reason}</Ltr>}</Detail>
            <Detail>
              {event.stage === "rcpt" ? (
                <Trans>Refused when the sending server named the recipient, before any message was sent.</Trans>
              ) : event.stage === "data" ? (
                <Trans>Refused after the whole message had been received.</Trans>
              ) : (
                <Ltr code>{event.stage}</Ltr>
              )}
            </Detail>
            {event.reply && <Reply label={<Trans>This server answered</Trans>}>{event.reply}</Reply>}
          </>
        ),
      };
    }
    case "quarantined":
      return {
        icon: GppMaybeIcon,
        tone: "warning",
        title: (
          <Trans>
            Held in quarantine for <Ltr>{recipient}</Ltr>.
          </Trans>
        ),
        body: (
          <Detail>
            <Trans>It isn't delivered until an administrator releases it from the Quarantine page; otherwise it is deleted when it expires.</Trans>
          </Detail>
        ),
      };
    case "deferred":
      return {
        icon: ScheduleIcon,
        tone: "warning",
        title: (
          <Trans>
            Couldn't store the message for <Ltr>{recipient}</Ltr>, and asked the sending server to try again later.
          </Trans>
        ),
        body: event.reply ? <Reply label={<Trans>This server answered</Trans>}>{event.reply}</Reply> : null,
      };
    case "submitted": {
      const { account, clientIp } = event;
      return {
        icon: UploadIcon,
        tone: "neutral",
        title:
          event.source === "web" ? (
            <Trans>
              Submitted by <Ltr>{account}</Ltr> through the webmail.
            </Trans>
          ) : !clientIp ? (
            <Trans>
              Submitted by <Ltr>{account}</Ltr>.
            </Trans>
          ) : event.tls ? (
            <Trans>
              Submitted by <Ltr>{account}</Ltr> from <Ltr>{clientIp}</Ltr> over an encrypted connection (TLS).
            </Trans>
          ) : (
            <Trans>
              Submitted by <Ltr>{account}</Ltr> from <Ltr>{clientIp}</Ltr> over an unencrypted connection.
            </Trans>
          ),
      };
    }
    case "queued": {
      const id = event.queueId;
      return {
        icon: HourglassEmptyIcon,
        tone: "neutral",
        title: (
          <Trans>
            Placed in the outbound queue as <Ltr code>{id}</Ltr>.
          </Trans>
        ),
      };
    }
    case "attempt": {
      const { result, remoteHost, remoteIp } = event;
      return {
        icon: result === "delivered" ? CheckCircleOutlineIcon : result === "deferred" ? ScheduleIcon : result === "bounced" ? ReplyIcon : HourglassEmptyIcon,
        tone: result === "delivered" ? "success" : result === "deferred" ? "warning" : result === "bounced" ? "error" : "neutral",
        title:
          result === "delivered" ? (
            <Trans>
              Delivered to <Ltr>{recipient}</Ltr>.
            </Trans>
          ) : result === "deferred" ? (
            <Trans>
              Delivery to <Ltr>{recipient}</Ltr> failed for now; the queue will try again.
            </Trans>
          ) : result === "bounced" ? (
            <Trans>
              Delivery to <Ltr>{recipient}</Ltr> failed for good.
            </Trans>
          ) : (
            <Trans>
              Delivery attempt for <Ltr>{recipient}</Ltr>: <Ltr code>{result}</Ltr>
            </Trans>
          ),
        body: (
          <>
            <Detail>
              {event.local ? (
                <Trans>The recipient's mailbox is on this server.</Trans>
              ) : remoteHost && remoteIp ? (
                <Trans>
                  Receiving server: <Ltr>{remoteHost}</Ltr> (<Ltr>{remoteIp}</Ltr>).
                </Trans>
              ) : remoteHost ? (
                <Trans>
                  Receiving server: <Ltr>{remoteHost}</Ltr>.
                </Trans>
              ) : (
                <Trans>No mail server of the recipient's domain could be reached.</Trans>
              )}
            </Detail>
            <AttemptTlsLine tls={event.tls} />
            <TlsPolicyLine policy={event.tlsPolicy} reply={event.reply} />
            {event.reply &&
              (event.local || !remoteHost ? (
                <Reply label={<Trans>Result</Trans>}>{event.reply}</Reply>
              ) : (
                <Reply label={<Trans>The receiving server answered</Trans>}>{event.reply}</Reply>
              ))}
            {event.nextAttemptAt && (
              <Detail>
                <Trans>
                  Next attempt: <Moment iso={event.nextAttemptAt} />
                </Trans>
              </Detail>
            )}
          </>
        ),
      };
    }
    case "dsn": {
      const { to, notice } = event;
      return {
        icon: ForwardToInboxIcon,
        tone: "neutral",
        title:
          notice === "failure" ? (
            <Trans>
              Sent a failure notice about <Ltr>{recipient}</Ltr> to <Ltr>{to}</Ltr>.
            </Trans>
          ) : notice === "delay" ? (
            <Trans>
              Sent a delay notice about <Ltr>{recipient}</Ltr> to <Ltr>{to}</Ltr>: the message is still being retried.
            </Trans>
          ) : notice === "ereject" ? (
            <Trans>
              Sent a failure notice to <Ltr>{to}</Ltr>: the mail filter of <Ltr>{recipient}</Ltr> refused the message.
            </Trans>
          ) : notice === "reject" ? (
            <Trans>
              Sent a disposition notice (MDN) to <Ltr>{to}</Ltr>: the mail filter of <Ltr>{recipient}</Ltr> refused the message.
            </Trans>
          ) : (
            <Trans>
              Sent a delivery status notification (<Ltr code>{notice}</Ltr>) about <Ltr>{recipient}</Ltr> to <Ltr>{to}</Ltr>.
            </Trans>
          ),
      };
    }
    case "sieve":
      return sieveStep(event, recipient, i18n, intl);
    case "redirected": {
      const targets = Array.isArray(event.to) ? event.to : [];
      const id = event.queueId ?? "";
      return {
        icon: ForwardIcon,
        tone: "neutral",
        title: (
          <Trans>
            The mail filter of <Ltr>{recipient}</Ltr> forwarded a copy to <Addresses list={targets} />.
          </Trans>
        ),
        body: (
          <Detail>
            {id ? (
              <Trans>
                Queued as <Ltr code>{id}</Ltr>. The copy has its own outbound trace.
              </Trans>
            ) : (
              <Trans>The copy has its own outbound trace.</Trans>
            )}
          </Detail>
        ),
      };
    }
    case "autoreply": {
      const targets = Array.isArray(event.to) ? event.to : event.to ? [event.to] : [];
      const reason = event.reason ? AUTOREPLY_REASONS[event.reason] : null;
      const code = event.reason ?? "";
      const id = event.queueId ?? "";
      const outOfOffice = event.source === "vacation_response";
      return {
        icon: AutoReplyIcon,
        tone: event.sent ? "success" : "neutral",
        title: event.sent ? (
          outOfOffice ? (
            <Trans>
              Sent the out-of-office reply of <Ltr>{recipient}</Ltr> to <Addresses list={targets} />.
            </Trans>
          ) : (
            <Trans>
              The mail filter of <Ltr>{recipient}</Ltr> sent an automatic reply to <Addresses list={targets} />.
            </Trans>
          )
        ) : outOfOffice ? (
          <Trans>
            Didn't send the out-of-office reply of <Ltr>{recipient}</Ltr>.
          </Trans>
        ) : (
          <Trans>
            Didn't send the automatic reply of the mail filter of <Ltr>{recipient}</Ltr>.
          </Trans>
        ),
        body: (
          <>
            {!event.sent && code && <Detail>{reason ? i18n._(reason) : <Ltr code>{code}</Ltr>}</Detail>}
            {event.sent && id && (
              <Detail>
                <Trans>
                  Queued as <Ltr code>{id}</Ltr>, from an empty sender so that it never causes a bounce.
                </Trans>
              </Detail>
            )}
          </>
        ),
      };
    }
    default:
      return null;
  }
}

/** The events of a trace, oldest first, each as a sentence with its details. */
export function Timeline({ events, verdict }: { events: readonly TraceEvent[]; verdict: Verdict | null }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const color = useToneColor();
  const c = useTheme().m3;
  const steps = events
    .map((event) => ({ event, step: explain(event, verdict, i18n, intl) }))
    .filter((entry): entry is { event: TraceEvent; step: Step } => entry.step !== null);

  if (steps.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        <Trans>The server recorded no events for this message.</Trans>
      </Typography>
    );
  }
  return (
    <Box component="ol" aria-label={t`What happened`} sx={{ listStyle: "none", m: 0, p: 0 }}>
      {steps.map(({ event, step }, index) => {
        const Icon = step.icon;
        const last = index === steps.length - 1;
        return (
          <Box component="li" key={index} data-kind={event.kind} sx={{ display: "flex", gap: 1.5 }}>
            <Box aria-hidden sx={{ display: "flex", flexDirection: "column", alignItems: "center", flexShrink: 0 }}>
              <Icon sx={{ fontSize: 22, color: color(step.tone) }} />
              {!last && <Box sx={{ flex: 1, width: "2px", my: 0.5, backgroundColor: c.outlineVariant }} />}
            </Box>
            <Box sx={{ flex: 1, minWidth: 0, pb: last ? 0 : 2.5 }}>
              <Typography variant="caption" color="text.secondary" component="p">
                <time dateTime={event.time}>{formatMoment(event.time, intl)}</time>
              </Typography>
              <Typography component="p" sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                {step.title}
              </Typography>
              {step.body}
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}
