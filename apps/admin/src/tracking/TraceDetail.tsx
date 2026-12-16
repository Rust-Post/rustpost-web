import { Trans, useLingui } from "@lingui/react/macro";
import CloseIcon from "@mui/icons-material/Close";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import Drawer from "@mui/material/Drawer";
import IconButton from "@mui/material/IconButton";
import Skeleton from "@mui/material/Skeleton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { CopyButton } from "@rustpost/ui";
import { useId, type ReactNode } from "react";
import { trackingApi, type Delivery, type Trace } from "../api/tracking.ts";
import { LoadError } from "../components/LoadError.tsx";
import { useLoad } from "../components/useLoad.ts";
import { formatBytes, formatRelative } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useToast } from "../shell/toasts.tsx";
import { EngineTraceView } from "../antispam/engine/EngineTraceView.tsx";
import { Reply, Timeline, VerdictDetails } from "./Timeline.tsx";
import { formatMoment, formatScore } from "./format.ts";
import { DirectionLabel, Ltr, OutcomeBadge, statusMeaning } from "./status.tsx";

function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" component="dt">
        {label}
      </Typography>
      <Typography variant="body2" component="dd" sx={{ m: 0, overflowWrap: "anywhere" }}>
        {children}
      </Typography>
    </Box>
  );
}

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} sx={{ px: { xs: 2, sm: 3 }, py: 2.5 }}>
      <Typography id={id} variant="subtitle1" component="h3" sx={{ fontWeight: 700, mb: 1.5 }}>
        {title}
      </Typography>
      {children}
    </Box>
  );
}

/** The facts about the message itself. */
function Summary({ trace }: { trace: Trace }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const toast = useToast();
  const meaning = statusMeaning(trace.status, trace.direction);
  const { client, account, messageId, queueId } = trace;
  const helo = client?.helo ?? "";
  const ip = client?.ip ?? "";

  return (
    <Box sx={{ px: { xs: 2, sm: 3 }, py: 2.5 }}>
      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1.5, mb: meaning ? 0.5 : 2 }}>
        <OutcomeBadge status={trace.status} />
        <Typography component="span" variant="body2">
          <DirectionLabel direction={trace.direction} />
        </Typography>
      </Box>
      {meaning && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {i18n._(meaning)}
        </Typography>
      )}
      <Box component="dl" sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", sm: "minmax(0, 1fr) minmax(0, 1fr)" }, columnGap: 3, rowGap: 1.5, m: 0 }}>
        <Field label={<Trans>Time</Trans>}>
          <time dateTime={trace.time}>{formatMoment(trace.time, intl)}</time>
        </Field>
        <Field label={<Trans>From</Trans>}>{trace.sender ? <Ltr>{trace.sender}</Ltr> : <Trans>Empty sender (a bounce or another automatic notice)</Trans>}</Field>
        <Box sx={{ gridColumn: "1 / -1" }}>
          <Field label={<Trans>Subject</Trans>}>
            {trace.subject !== null ? (
              <span dir="auto">{trace.subject}</span>
            ) : trace.size === null ? (
              <Trans>No message was received: the recipient was refused first.</Trans>
            ) : (
              <Trans>No subject</Trans>
            )}
          </Field>
        </Box>
        {messageId && (
          <Box sx={{ gridColumn: "1 / -1" }}>
            <Field label={<Trans>Message-ID</Trans>}>
              <Box component="span" sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
                <Box component="span" sx={{ flex: 1, minWidth: 0, pt: 0.5 }}>
                  <Ltr code>{messageId}</Ltr>
                </Box>
                <CopyButton value={messageId} label={t`Copy Message-ID`} onCopied={() => toast(t`Message-ID copied.`)} />
              </Box>
            </Field>
          </Box>
        )}
        {trace.size !== null && <Field label={<Trans>Size</Trans>}>{formatBytes(trace.size, intl)}</Field>}
        {trace.spamScore !== null && (
          <Field label={<Trans>Spam score</Trans>}>
            <span dir="ltr">{formatScore(trace.spamScore, intl)}</span>
          </Field>
        )}
        {queueId && (
          <Field label={<Trans>Queue ID</Trans>}>
            <Ltr code>{queueId}</Ltr>
          </Field>
        )}
        <Field label={<Trans>Arrived through</Trans>}>
          {trace.source === "web" ? <Trans>Webmail</Trans> : trace.source === "smtp" ? <Trans>SMTP</Trans> : <Ltr code>{trace.source}</Ltr>}
        </Field>
        {account && (
          <Field label={<Trans>Submitted by</Trans>}>
            <Ltr>{account}</Ltr>
          </Field>
        )}
        {client && (
          <Box sx={{ gridColumn: "1 / -1" }}>
            <Field label={<Trans>Sending host</Trans>}>
              {client.tls ? (
                <Trans>
                  <Ltr>{helo}</Ltr> (<Ltr>{ip}</Ltr>), encrypted with TLS
                </Trans>
              ) : (
                <Trans>
                  <Ltr>{helo}</Ltr> (<Ltr>{ip}</Ltr>), not encrypted
                </Trans>
              )}
            </Field>
          </Box>
        )}
      </Box>
    </Box>
  );
}

/** What happened for each recipient: its outcome and the last SMTP reply. */
function Deliveries({ trace }: { trace: Trace }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const deliveries: Delivery[] =
    Array.isArray(trace.deliveries) && trace.deliveries.length > 0
      ? trace.deliveries
      : trace.recipients.map((recipient) => ({ recipient, status: trace.status, reply: null, nextAttemptAt: null }));
  const inbound = trace.direction !== "outbound";
  return (
    <Box component="ul" aria-label={t`Recipients`} sx={{ listStyle: "none", m: 0, p: 0 }}>
      {deliveries.map((delivery, index) => {
        const next = delivery.nextAttemptAt;
        const when = next ? formatMoment(next, intl) : "";
        const relative = next ? formatRelative(next, intl) : "";
        return (
          <Box component="li" key={`${delivery.recipient}:${index}`} sx={{ py: 1, borderTop: index > 0 ? 1 : 0, borderColor: "divider" }}>
            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
              <Typography component="span" sx={{ fontWeight: 600, flex: "1 1 auto", minWidth: 0 }}>
                <Ltr>{delivery.recipient}</Ltr>
              </Typography>
              <OutcomeBadge status={delivery.status} />
            </Box>
            {delivery.reply && (
              <Reply label={inbound ? <Trans>This server's last reply</Trans> : <Trans>The receiving server's last reply</Trans>}>{delivery.reply}</Reply>
            )}
            {next && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                <Trans>
                  Next attempt: <time dateTime={next}>{when}</time> ({relative})
                </Trans>
              </Typography>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

function TraceDetail({ id }: { id: string }) {
  const { data, error, loading, reload } = useLoad((signal) => trackingApi.message(id, signal), `trace:${id}`);
  const trace = data && data.id === id ? data : null;

  if (error) {
    return (
      <Box sx={{ px: { xs: 2, sm: 3 }, py: 2.5 }}>
        <LoadError error={error} onRetry={reload} />
      </Box>
    );
  }
  if (!trace || loading) {
    return (
      <Box sx={{ px: { xs: 2, sm: 3 }, py: 2.5 }} aria-busy>
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} height={36} />
        ))}
      </Box>
    );
  }
  const events = Array.isArray(trace.events) ? trace.events : [];
  // The filter's details go with its step; without that step they stand alone.
  const loneVerdict = trace.verdict && !events.some((event) => event.kind === "filtered") ? trace.verdict : null;
  return (
    <>
      <Summary trace={trace} />
      <Divider />
      <Section title={<Trans>Recipients</Trans>}>
        <Deliveries trace={trace} />
      </Section>
      {loneVerdict && (
        <>
          <Divider />
          <Section title={<Trans>Spam filter</Trans>}>
            <VerdictDetails verdict={loneVerdict} />
          </Section>
        </>
      )}
      {trace.verdict?.engine && (
        <>
          <Divider />
          <Section title={<Trans>Content filter</Trans>}>
            <EngineTraceView engine={trace.verdict.engine} />
          </Section>
        </>
      )}
      <Divider />
      <Section title={<Trans>What happened</Trans>}>
        <Timeline events={events} verdict={trace.verdict} />
      </Section>
    </>
  );
}

/**
 * The details of one trace in a side panel. It is a modal dialog: focus moves
 * into it, Escape closes it and focus returns to the row it came from.
 */
export function TraceDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useLingui();
  const toast = useToast();
  const titleId = useId();
  return (
    <Drawer
      anchor="right"
      open={Boolean(id)}
      onClose={onClose}
      slotProps={{
        paper: {
          role: "dialog",
          "aria-modal": true,
          "aria-labelledby": titleId,
          sx: { width: { xs: "100vw", sm: 560 }, maxWidth: "100vw" },
        },
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: { xs: 2, sm: 3 }, py: 1.5, borderBottom: 1, borderColor: "divider" }}>
        <Typography id={titleId} variant="h3" component="h2" sx={{ fontSize: 19, flex: 1, minWidth: 0 }}>
          <Trans>Message details</Trans>
        </Typography>
        <CopyButton value={window.location.href} text={t`Copy link`} onCopied={() => toast(t`Link to this message copied.`)} />
        <Tooltip title={t`Close details`}>
          <IconButton aria-label={t`Close details`} onClick={onClose} edge="end">
            <CloseIcon />
          </IconButton>
        </Tooltip>
      </Box>
      <Box sx={{ flex: 1, overflow: "auto" }}>{id && <TraceDetail key={id} id={id} />}</Box>
    </Drawer>
  );
}
