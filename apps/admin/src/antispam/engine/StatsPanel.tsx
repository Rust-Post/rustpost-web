import { Trans, useLingui } from "@lingui/react/macro";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useEffect, useRef, useState } from "react";
import { engineApi, type EngineStats } from "../../api/engine.ts";
import { useAuthLost } from "../../auth/session.tsx";
import { Surface } from "../../components/Surface.tsx";
import { formatNumber } from "../../format.ts";
import { useLocale } from "../../i18n/i18n.tsx";
import { POLLING, Poller } from "./poller.ts";
import { TimeoutError } from "./settingsController.ts";
import { ANALYZER_LABELS, DISPOSITION_LABELS, engineProblem } from "./text.ts";

function useStats(): { stats: EngineStats | null; error: unknown; refresh: () => void } {
  const authLost = useAuthLost();
  const [stats, setStats] = useState<EngineStats | null>(null);
  const [error, setError] = useState<unknown>(null);
  const poller = useRef<Poller | null>(null);
  useEffect(() => {
    let live = true;
    const created = new Poller(
      async (signal) => {
        try {
          const answer = await engineApi.stats(signal);
          if (!live) return;
          setStats(answer);
          setError(null);
        } catch (failure) {
          if (!live || authLost(failure)) return;
          // The poller aborts a read that takes too long.
          setError(signal.aborted ? new TimeoutError() : failure);
        }
      },
      { intervalMs: POLLING.statsMs },
    );
    poller.current = created;
    const visible = () => created.setVisible(document.visibilityState !== "hidden");
    visible();
    document.addEventListener("visibilitychange", visible);
    created.setWanted(true);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", visible);
      created.dispose();
    };
  }, [authLost]);
  return { stats, error, refresh: () => poller.current?.runNow() };
}

function Tile({ label, value }: { label: string; value: string }) {
  const c = useTheme().m3;
  return (
    <Box sx={{ p: 2, borderRadius: "16px", backgroundColor: c.surfaceContainer, minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" component="p">
        {label}
      </Typography>
      <Typography sx={{ fontSize: 24, fontWeight: 700 }} dir="ltr">
        {value}
      </Typography>
    </Box>
  );
}

function Numbers({ stats }: { stats: EngineStats }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const n = (value: number | undefined) => formatNumber(value ?? 0, intl);
  const unit = new Intl.NumberFormat(intl, { style: "unit", unit: "millisecond", maximumFractionDigits: 2 });
  const ms = (value: number | null) => (value === null ? "–" : unit.format(value));
  const breaker = stats.rspamdBreaker === 2 ? t`Paused after failures` : stats.rspamdBreaker === 1 ? t`Trying again` : t`Working`;
  const messages = Object.entries(stats.messages ?? {});
  const training = Object.entries(stats.training ?? {});
  return (
    <>
      <Surface title={t`Messages`} description={t`Where the content filter sent mail on this server since it started.`} padded>
        <Box
          role="list"
          aria-label={t`Messages by destination`}
          sx={{ display: "grid", gap: 1.5, gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}
        >
          {messages.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              <Trans>No message analyzed yet.</Trans>
            </Typography>
          ) : (
            messages.map(([disposition, count]) => (
              <Box role="listitem" key={disposition}>
                <Tile label={DISPOSITION_LABELS[disposition] ? i18n._(DISPOSITION_LABELS[disposition]!) : disposition} value={n(count)} />
              </Box>
            ))
          )}
        </Box>
      </Surface>
      <Surface title={t`Analyzers`} description={t`How long each analyzer takes, and how often it failed or ran out of time.`}>
        <TableContainer>
          <Table size="small" aria-label={t`Analyzer times`}>
            <TableHead>
              <TableRow>
                <TableCell>
                  <Trans>Analyzer</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>Runs</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>Median</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>95%</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>99%</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>Failures</Trans>
                </TableCell>
                <TableCell align="right">
                  <Trans>Timeouts</Trans>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {stats.analyzers.map((row) => (
                <TableRow key={row.analyzer}>
                  <TableCell>{ANALYZER_LABELS[row.analyzer] ? i18n._(ANALYZER_LABELS[row.analyzer]!) : row.analyzer}</TableCell>
                  <TableCell align="right">{n(row.runs)}</TableCell>
                  <TableCell align="right">{ms(row.p50Ms)}</TableCell>
                  <TableCell align="right">{ms(row.p95Ms)}</TableCell>
                  <TableCell align="right">{ms(row.p99Ms)}</TableCell>
                  <TableCell align="right">{n(row.errors)}</TableCell>
                  <TableCell align="right">{n(row.timeouts)}</TableCell>
                </TableRow>
              ))}
              <TableRow>
                <TableCell sx={{ fontWeight: 700 }}>
                  <Trans>Whole analysis</Trans>
                </TableCell>
                <TableCell />
                <TableCell align="right">{ms(stats.analysisP50Ms)}</TableCell>
                <TableCell align="right">{ms(stats.analysisP95Ms)}</TableCell>
                <TableCell align="right">{ms(stats.analysisP99Ms)}</TableCell>
                <TableCell />
                <TableCell />
              </TableRow>
            </TableBody>
          </Table>
        </TableContainer>
      </Surface>
      <Surface title={t`Learning and comparison`} padded>
        <Box sx={{ display: "grid", gap: 1.5, gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}>
          <Tile label={t`Good mail users took out of Junk`} value={n(stats.feedback?.fp)} />
          <Tile label={t`Spam users moved into Junk`} value={n(stats.feedback?.fn)} />
          {training.map(([classifier, count]) => (
            <Tile
              key={classifier}
              label={t`Lessons: ${ANALYZER_LABELS[classifier] ? i18n._(ANALYZER_LABELS[classifier]!) : classifier}`}
              value={n(count)}
            />
          ))}
          <Tile label={t`Disagreements in shadow mode`} value={n(stats.disagreements)} />
          <Tile label={t`Rspamd`} value={breaker} />
          <Tile label={t`Statistical model version`} value={stats.modelVersion > 0 ? n(stats.modelVersion) : t`None`} />
        </Box>
      </Surface>
    </>
  );
}

/** This node's numbers, read again every few seconds while the page is visible. */
export function StatsPanel() {
  const { t, i18n } = useLingui();
  const { stats, error, refresh } = useStats();
  return (
    <>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap", mb: 2 }}>
        <Typography variant="body2" color="text.secondary" sx={{ flex: "1 1 300px" }}>
          {stats ? (
            <Trans>
              Numbers of <span dir="ltr">{stats.node}</span> since it started, without the console's tests. They refresh on their own while this page
              is open. Prometheus can read the same numbers from GET /metrics with the metrics_token of the server's [antispam] configuration.
            </Trans>
          ) : (
            <Trans>Numbers of this server since it started.</Trans>
          )}
        </Typography>
        <Button onClick={refresh}>
          <Trans>Refresh</Trans>
        </Button>
        <Button
          component="a"
          href={engineApi.metricsUrl}
          target="_blank"
          rel="noopener"
          endIcon={<OpenInNewIcon />}
          aria-label={t`Prometheus metrics (opens in a new tab)`}
        >
          <Trans>Prometheus metrics</Trans>
        </Button>
      </Box>
      {error ? (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          {i18n._(engineProblem(error))}
        </Alert>
      ) : null}
      {stats ? (
        <Numbers stats={stats} />
      ) : !error ? (
        <Surface padded>
          <Skeleton height={44} />
          <Skeleton height={44} />
        </Surface>
      ) : null}
    </>
  );
}
