import { Trans, useLingui } from "@lingui/react/macro";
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
import { MONO_STACK } from "@rustpost/ui";
import type { ReactNode } from "react";
import type { EngineAnalyzerReport, EngineRecipient, EngineSignal, EngineTrace } from "../../api/engine.ts";
import { useLocale } from "../../i18n/i18n.tsx";
import { formatScore } from "../../tracking/format.ts";
import { ANALYZER_LABELS, CATEGORY_LABELS, DECISION_REASONS, DISPOSITION_LABELS, MODE_LABELS, SUPPRESSED_LABELS } from "./text.ts";

function Mono({ children }: { children: ReactNode }) {
  return (
    <Box component="span" dir="ltr" sx={{ fontFamily: MONO_STACK, fontSize: 13, overflowWrap: "anywhere" }}>
      {children}
    </Box>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <Typography variant="subtitle2" component="h4" sx={{ mt: 2.5, mb: 1 }}>
      {children}
    </Typography>
  );
}

function statusOf(report: EngineAnalyzerReport): { status: string; detail: string | null } {
  if (typeof report.status === "string") return { status: report.status, detail: null };
  return { status: report.status?.status ?? "", detail: report.status?.detail ?? null };
}

function useLabels() {
  const { i18n } = useLingui();
  return {
    disposition: (value: string) => (DISPOSITION_LABELS[value] ? i18n._(DISPOSITION_LABELS[value]!) : value),
    analyzer: (value: string) => (ANALYZER_LABELS[value] ? i18n._(ANALYZER_LABELS[value]!) : value),
    category: (value: string) => (CATEGORY_LABELS[value] ? i18n._(CATEGORY_LABELS[value]!) : value),
  };
}

/** The signals of a message, strongest first, with what did not count and why. */
export function SignalsTable({ signals, label }: { signals: readonly EngineSignal[]; label: string }) {
  const { i18n } = useLingui();
  const { intl } = useLocale();
  const labels = useLabels();
  if (signals.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        <Trans>No rule of the content filter fired.</Trans>
      </Typography>
    );
  }
  return (
    <TableContainer>
      <Table size="small" aria-label={label}>
        <TableHead>
          <TableRow>
            <TableCell>
              <Trans>Rule</Trans>
            </TableCell>
            <TableCell align="right">
              <Trans>Score</Trans>
            </TableCell>
            <TableCell>
              <Trans>Why</Trans>
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {signals.map((signal, index) => (
            <TableRow key={`${signal.rule}:${index}`} sx={signal.suppressed ? { opacity: 0.7 } : undefined}>
              <TableCell sx={{ verticalAlign: "top" }}>
                <Mono>{signal.rule}</Mono>
                <Typography variant="caption" color="text.secondary" component="span" sx={{ display: "block" }}>
                  {labels.analyzer(signal.analyzer)} · {labels.category(signal.category)}
                </Typography>
              </TableCell>
              <TableCell align="right" sx={{ verticalAlign: "top", whiteSpace: "nowrap" }}>
                <span dir="ltr" style={signal.suppressed ? { textDecoration: "line-through" } : undefined}>
                  {formatScore(signal.score, intl)}
                </span>
              </TableCell>
              <TableCell sx={{ verticalAlign: "top" }}>
                <Typography variant="body2">{signal.explanation}</Typography>
                {signal.evidence && signal.evidence.length > 0 && (
                  <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                    {signal.evidence.map((item, at) => (
                      <li key={at}>
                        <Mono>{item}</Mono>
                      </li>
                    ))}
                  </Box>
                )}
                {signal.suppressed && (
                  <Typography variant="caption" color="text.secondary">
                    {SUPPRESSED_LABELS[signal.suppressed] ? i18n._(SUPPRESSED_LABELS[signal.suppressed]!) : signal.suppressed}
                  </Typography>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function Recipient({ recipient, signals }: { recipient: EngineRecipient; signals: readonly EngineSignal[] | null }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const labels = useLabels();
  const c = useTheme().m3;
  const decision = recipient.decision;
  const policy = decision?.policy;
  const s = (value: number | null | undefined) => (value === null || value === undefined ? "–" : formatScore(value, intl));
  const reason = decision ? (DECISION_REASONS[decision.reason] ? i18n._(DECISION_REASONS[decision.reason]!) : decision.reason) : "";
  const categories = Object.entries(recipient.categories ?? {});
  const capped = recipient.capped ?? {};
  const shadow = recipient.shadow;
  const name = recipient.rcpt || t`Any recipient`;
  return (
    <Box component="section" aria-label={t`Decision for ${name}`} sx={{ border: `1px solid ${c.outlineVariant}`, borderRadius: "12px", p: 2, mb: 2 }}>
      <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
        <Typography sx={{ fontWeight: 700, flex: "1 1 auto", overflowWrap: "anywhere" }}>
          <span dir="ltr">{name}</span>
        </Typography>
        <Chip
          size="small"
          color={recipient.disposition === "inbox" ? "success" : recipient.disposition === "reject" ? "error" : "warning"}
          label={labels.disposition(recipient.disposition)}
        />
      </Box>
      <Typography variant="body2" sx={{ mt: 0.5 }}>
        {reason}
      </Typography>
      {decision && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          <Trans>
            Sender checks <span dir="ltr">{s(decision.authScore)}</span> + content <span dir="ltr">{s(decision.contentScore)}</span> = total{" "}
            <span dir="ltr">{s(decision.total)}</span>.
          </Trans>{" "}
          {policy && (
            <Trans>
              Junk at <span dir="ltr">{s(policy.junkThreshold)}</span>, quarantine at <span dir="ltr">{s(policy.quarantineThreshold)}</span>, refusal
              at <span dir="ltr">{s(policy.rejectThreshold)}</span>.
            </Trans>
          )}{" "}
          {policy && (policy.contentReject ? t`Content may refuse mail.` : t`Content never refuses mail.`)}
        </Typography>
      )}
      {categories.length > 0 && (
        <>
          <Heading>
            <Trans>By category</Trans>
          </Heading>
          <TableContainer>
            <Table size="small" aria-label={t`Score by category for ${name}`}>
              <TableHead>
                <TableRow>
                  <TableCell>
                    <Trans>Category</Trans>
                  </TableCell>
                  <TableCell align="right">
                    <Trans>Counted</Trans>
                  </TableCell>
                  <TableCell align="right">
                    <Trans>Lost to the cap</Trans>
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {categories.map(([category, value]) => (
                  <TableRow key={category}>
                    <TableCell>{labels.category(category)}</TableCell>
                    <TableCell align="right">
                      <span dir="ltr">{s(value)}</span>
                    </TableCell>
                    <TableCell align="right">
                      <span dir="ltr">{capped[category] ? s(capped[category]) : "–"}</span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            <Trans>
              For: <span dir="ltr">{s(recipient.positive)}</span>; against: <span dir="ltr">{s(recipient.negative)}</span>.
            </Trans>
          </Typography>
        </>
      )}
      {signals && (
        <>
          <Heading>
            <Trans>Signals</Trans>
          </Heading>
          <SignalsTable signals={signals} label={t`Signals for ${name}`} />
        </>
      )}
      {shadow && (
        <Box sx={{ mt: 2, p: 1.5, borderRadius: "8px", backgroundColor: c.surfaceContainer }}>
          <Typography variant="subtitle2" component="h4">
            {shadow.side === "rspamd" ? <Trans>Rspamd, for comparison only</Trans> : <Trans>The built-in engine, for comparison only</Trans>}
          </Typography>
          <Typography variant="body2">
            <Trans>
              It would have chosen {labels.disposition(shadow.disposition)}, with a total of <span dir="ltr">{s(shadow.total)}</span> (content{" "}
              <span dir="ltr">{s(shadow.contentScore)}</span>).
            </Trans>{" "}
            {shadow.disposition !== recipient.disposition && <strong>{t`The engines disagree.`}</strong>}
          </Typography>
          {shadow.signals && shadow.signals.length > 0 && <SignalsTable signals={shadow.signals} label={t`Comparison signals for ${name}`} />}
        </Box>
      )}
    </Box>
  );
}

function Facts({ facts }: { facts: Record<string, unknown> | null | undefined }) {
  if (!facts || typeof facts !== "object") return null;
  const entries = Object.entries(facts).filter(([, value]) => value !== null && value !== undefined);
  if (entries.length === 0) return null;
  return (
    <Box component="dl" sx={{ m: 0, display: "flex", flexWrap: "wrap", columnGap: 1.5, rowGap: 0.25 }}>
      {entries.slice(0, 12).map(([name, value]) => (
        <Box key={name} sx={{ display: "flex", gap: 0.5, minWidth: 0 }}>
          <Typography component="dt" variant="caption" color="text.secondary">
            <Mono>{name}</Mono>
          </Typography>
          <Typography component="dd" variant="caption" sx={{ m: 0 }}>
            <Mono>{typeof value === "object" ? JSON.stringify(value).slice(0, 160) : String(value)}</Mono>
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

function Analyzers({ reports }: { reports: readonly EngineAnalyzerReport[] }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const labels = useLabels();
  const statusText = (status: string) =>
    status === "ok"
      ? t`Ran`
      : status === "timeout"
        ? t`Ran out of time`
        : status === "error"
          ? t`Failed`
          : status === "skipped"
            ? t`Skipped`
            : status;
  return (
    <TableContainer>
      <Table size="small" aria-label={t`Analyzers`}>
        <TableHead>
          <TableRow>
            <TableCell>
              <Trans>Analyzer</Trans>
            </TableCell>
            <TableCell>
              <Trans>Result</Trans>
            </TableCell>
            <TableCell align="right">
              <Trans>Time</Trans>
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {reports.map((report) => {
            const { status, detail } = statusOf(report);
            return (
              <TableRow key={report.analyzer}>
                <TableCell sx={{ verticalAlign: "top" }}>
                  {labels.analyzer(report.analyzer)}
                  <Facts facts={report.facts} />
                </TableCell>
                <TableCell sx={{ verticalAlign: "top" }}>
                  {statusText(status)}
                  {detail && (
                    <Typography variant="caption" color="text.secondary" component="span" sx={{ display: "block" }}>
                      <Mono>{detail}</Mono>
                    </Typography>
                  )}
                </TableCell>
                <TableCell align="right" sx={{ verticalAlign: "top", whiteSpace: "nowrap" }}>
                  <span dir="ltr">
                    {new Intl.NumberFormat(intl, { style: "unit", unit: "millisecond", maximumFractionDigits: 1 }).format(report.durationMs ?? 0)}
                  </span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

/** Everything the content filter found and decided about one message (`verdict.engine`). */
export function EngineTraceView({ engine }: { engine: EngineTrace }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const recipients = engine.recipients ?? [];
  const shared = Array.isArray(engine.signals) ? engine.signals : null;
  const plan = engine.plan ?? {};
  const rspamdFailed = plan.rspamd_failed ?? plan.rspamdFailed ?? false;
  const mode = MODE_LABELS[engine.mode] ? i18n._(MODE_LABELS[engine.mode]!) : engine.mode;
  const elapsed = new Intl.NumberFormat(intl, { maximumFractionDigits: 1 }).format(engine.elapsedMs ?? 0);
  return (
    <Box>
      <Typography variant="body2">
        <Trans>
          Engine: {mode}. Analyzed in {elapsed} ms.
        </Trans>{" "}
        {engine.observe && t`Observation only: nothing it found changed delivery.`}{" "}
        {engine.truncated && t`Only the start of the message was analyzed: it is larger than the limit.`}{" "}
        {typeof engine.rspamdScore === "number" && t`Rspamd's score: ${formatScore(engine.rspamdScore, intl)}.`}{" "}
        {rspamdFailed && t`Rspamd gave no answer; its failure policy applied.`}
        {plan.tempfail && t` The sender was asked to try again later.`}
      </Typography>
      {recipients.map((recipient, index) => (
        <Box key={`${recipient.rcpt}:${index}`} sx={{ mt: 2 }}>
          <Recipient recipient={recipient} signals={shared ? null : (recipient.signals ?? [])} />
        </Box>
      ))}
      {shared && (
        <>
          <Heading>
            <Trans>Signals (the same for every recipient)</Trans>
          </Heading>
          <SignalsTable signals={shared} label={t`Signals`} />
        </>
      )}
      {(engine.analyzers ?? []).length > 0 && (
        <>
          <Heading>
            <Trans>Analyzers</Trans>
          </Heading>
          <Analyzers reports={engine.analyzers!} />
        </>
      )}
    </Box>
  );
}
