import { Trans, useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import Typography from "@mui/material/Typography";
import { useEffect, useState, type ReactNode } from "react";
import { MONO_STACK } from "@rustpost/ui";
import type { DnsCheck, DnsPurpose, DnsRecordCheck } from "../api/types.ts";
import { formatDateTime, formatRelative } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { CopyCell, Instruction, PURPOSES, RequiredBadge, SERVER_PURPOSES, mono } from "./DnsRecords.tsx";
import { DNSSEC_FOUND, StatusBadge, explanation, recordTone, statusInfo, type Tone } from "./dnsStatus.tsx";
import { isInstruction } from "./zone.ts";

/** The records mail can't do without, in the order an administrator sets them up. */
const MAIL_PURPOSES: DnsPurpose[] = ["mx", "spf", "dkim", "dmarc"];

/** Optional records that protect the domain rather than help mail apps. */
const SECURITY_PURPOSES: DnsPurpose[] = ["dnssec"];

/** Splits the records into "required for mail", the optional protection, and the optional rest. */
export function groupRecords(records: readonly DnsRecordCheck[]): {
  mail: DnsRecordCheck[];
  security: DnsRecordCheck[];
  optional: DnsRecordCheck[];
} {
  const rank = (record: DnsRecordCheck) => MAIL_PURPOSES.indexOf(record.purpose as DnsPurpose);
  const isMail = (record: DnsRecordCheck) => rank(record) >= 0 || record.required;
  const isSecurity = (record: DnsRecordCheck) => !isMail(record) && SECURITY_PURPOSES.includes(record.purpose as DnsPurpose);
  // Unknown but required purposes go last in the first group; sort is stable.
  const order = (record: DnsRecordCheck) => (rank(record) >= 0 ? rank(record) : MAIL_PURPOSES.length);
  return {
    mail: records.filter(isMail).sort((a, b) => order(a) - order(b)),
    security: records.filter(isSecurity),
    optional: records.filter((record) => !isMail(record) && !isSecurity(record)),
  };
}

const ALERT_SEVERITY: Record<Tone, "success" | "warning" | "error" | "info"> = {
  success: "success",
  warning: "warning",
  error: "error",
  neutral: "info",
};

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** "Checked 2 minutes ago", kept current while the page stays open. */
function CheckedAt({ iso }: { iso: string }) {
  const { intl } = useLocale();
  const now = useNow(30_000);
  const time = Date.parse(iso);
  const title = formatDateTime(iso, intl);
  // Seconds would be stale at once, and a clock ahead of ours must not read
  // as "in 5 seconds".
  if (!Number.isFinite(time) || now - time < 60_000) {
    return (
      <Trans>
        Checked{" "}
        <time dateTime={iso} title={title}>
          just now
        </time>
      </Trans>
    );
  }
  const relative = formatRelative(iso, intl, now);
  return (
    <Trans>
      Checked{" "}
      <time dateTime={iso} title={title}>
        {relative}
      </time>
    </Trans>
  );
}

/** The line at the top: how many required records are right, and what that means. */
export function DnsSummary({ check }: { check: DnsCheck }) {
  const required = check.records.filter((record) => record.required);
  const total = required.length;
  const ok = required.filter((record) => record.status === "ok").length;
  const broken = required.some((record) => statusInfo(record.status).tone === "error");
  const unchecked = required.some((record) => statusInfo(record.status).tone === "neutral");
  const tone: Tone = ok === total ? "success" : broken ? "error" : unchecked ? "neutral" : "warning";

  return (
    <Alert severity={ALERT_SEVERITY[tone]} role="status">
      <Typography component="p" sx={{ fontWeight: 700 }}>
        {plural(total, {
          one: `${ok} of # required record is correct`,
          other: `${ok} of # required records are correct`,
        })}
      </Typography>
      <Typography component="p" variant="body2">
        {tone === "success" ? (
          <Trans>Other mail servers can deliver to this domain and trust the mail it sends.</Trans>
        ) : tone === "error" ? (
          <Trans>Mail for this domain won't work reliably until the records marked below are fixed.</Trans>
        ) : tone === "neutral" ? (
          <Trans>Some records couldn't be checked. Check again in a moment.</Trans>
        ) : (
          <Trans>Mail works, but the records marked below could protect the domain better.</Trans>
        )}{" "}
        <CheckedAt iso={check.checkedAt} />
      </Typography>
    </Alert>
  );
}

function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" component="p">
        {label}
      </Typography>
      {children}
    </Box>
  );
}

function CopyableValue({ value, label }: { value: string; label: string }) {
  return (
    <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
      <Box dir="ltr" sx={{ ...mono, flex: 1, pt: 0.5, textAlign: "start" }}>
        {value}
      </Box>
      <CopyCell value={value} label={label} />
    </Box>
  );
}

/** One checked record: its status, what to publish, what DNS said, and what to do. */
function CheckedRecord({ record, server }: { record: DnsRecordCheck; server: boolean }) {
  const { t, i18n } = useLingui();
  const purpose = server ? SERVER_PURPOSES[record.purpose] : PURPOSES[record.purpose]?.label;
  const help = explanation(record, server);
  const found = Array.isArray(record.found) ? record.found : [];
  // A `dnssec` entry answers with one word, not records.
  const words = record.purpose === "dnssec";

  return (
    <Box component="li" sx={{ px: { xs: 2, sm: 3 }, py: 2, borderTop: 1, borderColor: "divider" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1, flexWrap: "wrap" }}>
        <StatusBadge record={record} />
        <Chip size="small" label={record.type} sx={{ fontFamily: MONO_STACK, fontWeight: 700 }} />
        <Typography variant="body2" sx={{ flex: "1 1 auto", fontWeight: 600 }}>
          {purpose ? i18n._(purpose) : record.purpose}
        </Typography>
        <RequiredBadge required={record.required} />
      </Box>
      <Box sx={{ display: "grid", columnGap: 3, rowGap: 1, gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "minmax(0, 2fr) minmax(0, 3fr)" } }}>
        <Field label={<Trans>Name</Trans>}>
          <CopyableValue value={record.name} label={t`Copy name of ${record.type} record ${record.name}`} />
        </Field>
        {/* DNSSEC has nothing to copy: the zone's signer makes the DS record. */}
        {isInstruction(record) && (
          <Field label={<Trans>What to do</Trans>}>
            <Instruction server={server} />
          </Field>
        )}
        {/* Some checks expect no particular value (the server's address: any will do). */}
        {record.value !== "" && (
          <Field label={server ? <Trans>Expected</Trans> : <Trans>Recommended value</Trans>}>
            <CopyableValue value={record.value} label={t`Copy value of ${record.type} record ${record.name}`} />
          </Field>
        )}
      </Box>
      <Box sx={{ mt: 1 }}>
        <Field label={<Trans>Found in DNS</Trans>}>
          {found.length > 0 ? (
            <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0 }}>
              {found.map((answer, index) =>
                words && DNSSEC_FOUND[answer] ? (
                  <Typography component="li" key={index} variant="body2" sx={{ py: 0.25 }}>
                    {i18n._(DNSSEC_FOUND[answer])}
                  </Typography>
                ) : (
                  <Box component="li" key={index} dir="ltr" sx={{ ...mono, py: 0.25, textAlign: "start" }}>
                    {answer}
                  </Box>
                ),
              )}
            </Box>
          ) : (
            <Typography variant="body2" color="text.secondary">
              {record.status === "error" ? <Trans>No answer</Trans> : <Trans>Nothing</Trans>}
            </Typography>
          )}
        </Field>
      </Box>
      {help && (
        <Alert severity={ALERT_SEVERITY[recordTone(record)]} variant="outlined" role="note" sx={{ mt: 1.5 }}>
          {i18n._(help)}
        </Alert>
      )}
    </Box>
  );
}

/** A titled list of checked records. */
export function CheckedRecords({
  title,
  description,
  records,
  server = false,
  busy = false,
}: {
  title: string;
  description?: ReactNode;
  records: readonly DnsRecordCheck[];
  /** The records are about the server itself; its card has the heading. */
  server?: boolean;
  busy?: boolean;
}) {
  if (records.length === 0) return null;
  return (
    <>
      {!server && (
        <Box sx={{ px: { xs: 2, sm: 3 }, pt: 2, pb: 1.5 }}>
          <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700 }}>
            {title}
          </Typography>
          {description && (
            <Typography variant="body2" color="text.secondary">
              {description}
            </Typography>
          )}
        </Box>
      )}
      <Box component="ul" aria-label={title} aria-busy={busy} sx={{ listStyle: "none", m: 0, p: 0, opacity: busy ? 0.6 : 1 }}>
        {records.map((record, index) => (
          <CheckedRecord key={`${record.type}:${record.name}:${index}`} record={record} server={server} />
        ))}
      </Box>
    </>
  );
}
