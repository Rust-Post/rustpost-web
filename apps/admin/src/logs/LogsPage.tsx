import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import BugReportIcon from "@mui/icons-material/BugReportOutlined";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutlined";
import HelpOutlineIcon from "@mui/icons-material/HelpOutlined";
import InfoIcon from "@mui/icons-material/InfoOutlined";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import MoreHorizIcon from "@mui/icons-material/MoreHorizOutlined";
import PauseIcon from "@mui/icons-material/Pause";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import ReceiptLongIcon from "@mui/icons-material/ReceiptLongOutlined";
import SyncProblemIcon from "@mui/icons-material/SyncProblemOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmberOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Skeleton from "@mui/material/Skeleton";
import type { SvgIconProps } from "@mui/material/SvgIcon";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { CopyButton, EmptyState, PageHeader } from "@rustpost/ui";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { PROBLEM_MESSAGES } from "../api/problems.ts";
import { trackingApi, type LogAnswer, type LogLine } from "../api/tracking.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { isForbidden, isSignedOut } from "../auth/sessionController.ts";
import { ListToolbar, SearchField, useDebounced } from "../components/ListToolbar.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { useToneColor, type Tone } from "../domains/dnsStatus.tsx";
import { formatNumber } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { useToast } from "../shell/toasts.tsx";
import { formatLogTime, monoText } from "../tracking/format.ts";
import { logPolling } from "./poll.ts";

const LEVELS: Record<string, { icon: ComponentType<SvgIconProps>; tone: Tone }> = {
  error: { icon: ErrorOutlineIcon, tone: "error" },
  warn: { icon: WarningAmberIcon, tone: "warning" },
  info: { icon: InfoIcon, tone: "neutral" },
  debug: { icon: BugReportIcon, tone: "neutral" },
  trace: { icon: MoreHorizIcon, tone: "neutral" },
};

/** The level filter: the least severe level to show. */
const LEVEL_CHOICES: Record<string, MessageDescriptor> = {
  "": msg`All levels`,
  debug: msg`Debug and more severe`,
  info: msg`Info and more severe`,
  warn: msg`Warnings and errors`,
  error: msg`Errors only`,
};

/** A module name as the server logs it, to show what the field takes. */
const TARGET_EXAMPLE = "rp_smtp";

type Entry = { key: number; line: LogLine } | { key: number; gap: true };

interface Stream {
  /** The filters these lines answer. */
  key: string;
  entries: Entry[];
  node: string | null;
  capacity: number | null;
  /** Keys for the entries; a line's `seq` repeats across nodes. */
  next: number;
}

const EMPTY: Stream = { key: "", entries: [], node: null, capacity: null, next: 0 };

/** Adds an answer to what the page shows; a `reset` leaves a visible gap. */
function merge(previous: Stream, key: string, answer: LogAnswer, followed: boolean): Stream {
  const fresh = previous.key !== key || !followed;
  let next = fresh ? 0 : previous.next;
  const entries: Entry[] = fresh ? [] : [...previous.entries];
  if (!fresh && answer.reset) entries.push({ key: next++, gap: true });
  for (const line of answer.items) entries.push({ key: next++, line });
  return { key, entries: entries.slice(-logPolling.keepLines), node: answer.node, capacity: answer.capacity, next };
}

/** A line as text, the way a log file would have it. */
export function lineText(line: LogLine): string {
  const fields = Object.entries(line.fields ?? {}).map(([name, value]) => `${name}=${/[\s"=]/.test(value) || value === "" ? JSON.stringify(value) : value}`);
  return [line.time, line.level.toUpperCase(), `${line.target}:`, line.message, ...fields].join(" ");
}

function Line({ line }: { line: LogLine }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const color = useToneColor();
  const toast = useToast();
  const level = LEVELS[line.level];
  const Icon = level?.icon ?? HelpOutlineIcon;
  const time = formatLogTime(line.time, intl);
  const fields = Object.entries(line.fields ?? {});
  const message = line.message;
  return (
    <Box component="li" data-level={line.level} sx={{ display: "flex", alignItems: "flex-start", gap: 0.5, px: { xs: 1.5, sm: 2 }, py: 0.25, borderTop: 1, borderColor: "divider" }}>
      <Box dir="ltr" sx={{ ...monoText, flex: 1, minWidth: 0, textAlign: "start", py: 0.5 }}>
        <Box component="time" dateTime={line.time} title={line.time} sx={{ color: "text.secondary" }}>
          {time}
        </Box>{" "}
        <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.25, fontWeight: 700, verticalAlign: "bottom" }}>
          <Icon aria-hidden sx={{ fontSize: 15, color: color(level?.tone ?? "neutral") }} />
          {line.level.toUpperCase()}
        </Box>{" "}
        <Box component="span" sx={{ color: "text.secondary" }}>
          {line.target}
        </Box>{" "}
        <Box component="span" sx={{ fontWeight: 600 }}>
          {message}
        </Box>
        {fields.map(([name, value]) => (
          <Box component="span" key={name}>
            {" "}
            <Box component="span" sx={{ color: "text.secondary" }}>
              {name}=
            </Box>
            {value}
          </Box>
        ))}
      </Box>
      <CopyButton value={lineText(line)} label={t`Copy the line "${message}" of ${time}`} onCopied={() => toast(t`Line copied.`)} />
    </Box>
  );
}

function Gap() {
  const c = useTheme().m3;
  return (
    <Box
      component="li"
      data-gap
      sx={{ display: "flex", alignItems: "flex-start", gap: 1, px: { xs: 1.5, sm: 2 }, py: 1, borderTop: 1, borderColor: "divider", backgroundColor: c.surfaceContainerHigh }}
    >
      <SyncProblemIcon aria-hidden sx={{ fontSize: 20, mt: 0.25 }} />
      <Typography variant="body2">
        <b>
          <Trans>Lines are missing here.</Trans>
        </b>{" "}
        <Trans>The server restarted, another node answered, or the log moved on faster than this page could follow. What comes next is the newest part of the log.</Trans>
      </Typography>
    </Box>
  );
}

function LogView() {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const authLost = useAuthLost();
  const { recheck } = useSession();
  const levelId = useId();
  const [level, setLevel] = useState("");
  const [targetText, setTargetText] = useState("");
  const [text, setText] = useState("");
  const target = useDebounced(targetText.trim());
  const q = useDebounced(text.trim());
  const [paused, setPaused] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [stream, setStream] = useState<Stream>(EMPTY);
  /** Where the log continues: the server's cursor, for the filters it belongs to. */
  const cursor = useRef<{ key: string; since: string | null }>({ key: "", since: null });
  /** The session refused the last request, and no request has succeeded since. */
  const refused = useRef(false);
  const filterKey = `${level}\u0000${target}\u0000${q}`;
  /** The polling loop for these filters; a retry starts another. */
  const run = `${filterKey}\u0001${generation}`;
  /**
   * What went wrong in the current run, if anything: the failure the page
   * shows, and whether the session refused, which stops the run. The page
   * and the polling both follow this one record, so the page never says it
   * stopped while it polls, nor polls while it says so. It names its run,
   * because a request of the previous run can still fail before React
   * cleans that run up.
   */
  const [failure, setFailure] = useState<{ run: string; error: unknown; stop: boolean } | null>(null);
  // Other filters, or a retry, start a run with nothing gone wrong: going
  // back to filters that were refused asks again.
  const [failureRun, setFailureRun] = useState(run);
  if (failureRun !== run) {
    setFailureRun(run);
    setFailure(null);
  }
  const mine = failure?.run === run ? failure : null;
  const error = mine?.error ?? null;
  const stopped = mine?.stop === true;
  const following = !paused && !stopped;
  const restart = () => {
    setPaused(false);
    setGeneration((value) => value + 1);
  };

  useEffect(() => {
    if (paused || stopped) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const since = cursor.current.key === filterKey ? cursor.current.since : null;
      try {
        const answer = await trackingApi.logs(
          { since, level: level || undefined, target: target || undefined, q: q || undefined, limit: since ? undefined : logPolling.firstLines },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (refused.current) {
          // The session answers again after refusing: it may be another
          // account's by now. These lines start a new stream; ask whose it is.
          refused.current = false;
          recheck();
        }
        cursor.current = { key: filterKey, since: answer.nextCursor };
        setStream((previous) => merge(previous, filterKey, answer, since !== null));
        setFailure(null);
        timer = setTimeout(() => void poll(), logPolling.intervalMs);
      } catch (reason) {
        if (controller.signal.aborted || authLost(reason)) return;
        const refusal = isSignedOut(reason) || isForbidden(reason);
        setFailure({ run, error: reason, stop: refusal });
        if (refusal) {
          // The session refused: it ended, lost the role, or is another
          // account's by now, and the gate is asking which. The lines and the
          // cursor were for the session before that, so they go, and nothing
          // more is fetched until the user asks.
          refused.current = true;
          cursor.current = { key: "", since: null };
          setStream(EMPTY);
          return;
        }
        // Anything else may pass.
        timer = setTimeout(() => void poll(), logPolling.retryMs);
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [filterKey, level, target, q, paused, stopped, run, authLost, recheck]);

  const current = stream.key === filterKey;
  const entries = current ? stream.entries : [];
  const lines = entries.filter((entry) => "line" in entry).length;
  const filtered = Boolean(level || target || q);

  // Keep the newest line in view while the reader is at the end.
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const element = box.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [stream]);

  const node = stream.node ?? "";
  const capacity = formatNumber(stream.capacity ?? 0, intl);
  const shown = formatNumber(lines, intl);

  return (
    <>
      <PageHeader
        title={t`Logs`}
        description={t`What the server process is logging right now, to see a problem while it happens.`}
        actions={
          <Button
            variant={following ? "outlined" : "contained"}
            startIcon={following ? <PauseIcon /> : <PlayArrowIcon />}
            onClick={() => (stopped ? restart() : setPaused(!paused))}
          >
            {following ? <Trans>Pause</Trans> : <Trans>Resume</Trans>}
          </Button>
        }
      />
      <Alert severity="info" variant="outlined" role="note" sx={{ mb: 2 }}>
        {stream.node ? (
          <Trans>
            This is the log of the server process that answered, <b dir="ltr">{node}</b>. It keeps only its newest{" "}
            {capacity} lines, in memory: they are gone when newer lines replace them or the server restarts. With
            several nodes, each request can reach a different one. For history, read the server's own log output
            (journald or the container log).
          </Trans>
        ) : (
          <Trans>
            This is the log of the server process that answers. It keeps only its newest lines, in memory: they are
            gone when newer lines replace them or the server restarts. With several nodes, each request can reach a
            different one. For history, read the server's own log output (journald or the container log).
          </Trans>
        )}
      </Alert>
      {stopped ? (
        <Alert
          severity="warning"
          role="alert"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={restart}>
              <Trans>Try again</Trans>
            </Button>
          }
        >
          <Trans>The server refused the request for the log, so the lines shown so far were cleared. Try again to start over from the newest lines.</Trans>
        </Alert>
      ) : error ? (
        <LoadError error={error} onRetry={restart} />
      ) : null}
      <Surface>
        <Box sx={{ pt: 2.5 }}>
          <ListToolbar>
            <FormControl size="small" sx={{ flex: "1 1 200px", minWidth: 0, maxWidth: { sm: 260 } }}>
              <InputLabel id={levelId} shrink>
                {t`Level`}
              </InputLabel>
              <Select labelId={levelId} label={t`Level`} notched displayEmpty value={level} onChange={(event) => setLevel(event.target.value)}>
                {Object.entries(LEVEL_CHOICES).map(([value, label]) => (
                  <MenuItem key={value} value={value}>
                    {i18n._(label)}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <SearchField label={t`Text in the line`} value={text} onChange={setText} />
            <TextField
              size="small"
              label={t`Module`}
              placeholder={TARGET_EXAMPLE}
              value={targetText}
              onChange={(event) => setTargetText(event.target.value)}
              slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" }, inputLabel: { shrink: true } }}
              sx={{ flex: "1 1 160px", minWidth: 0, maxWidth: { sm: 220 } }}
            />
          </ListToolbar>
        </Box>
        <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1, px: { xs: 2, sm: 3 }, pb: 1.5 }}>
          <Typography variant="body2" role="status" sx={{ display: "inline-flex", alignItems: "center", gap: 0.75, fontWeight: 600 }}>
            {stopped ? (
              <SyncProblemIcon aria-hidden sx={{ fontSize: 18 }} />
            ) : paused ? (
              <PauseIcon aria-hidden sx={{ fontSize: 18 }} />
            ) : (
              <PlayArrowIcon aria-hidden sx={{ fontSize: 18 }} />
            )}
            {stopped ? (
              <Trans>Stopped: the server refused the last request.</Trans>
            ) : paused ? (
              <Trans>Paused: new lines aren't fetched.</Trans>
            ) : (
              <Trans>Following: new lines appear by themselves.</Trans>
            )}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {current && <Trans>{shown} lines shown</Trans>}
          </Typography>
        </Box>
        <Box
          ref={box}
          role="log"
          aria-label={t`Server log`}
          aria-live={following ? "polite" : "off"}
          tabIndex={0}
          onScroll={(event) => {
            const element = event.currentTarget;
            atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
          }}
          sx={{ maxHeight: { xs: "60dvh", md: "62dvh" }, minHeight: 160, overflow: "auto", borderTop: 1, borderColor: "divider" }}
        >
          {!current && stopped ? (
            <EmptyState
              icon={<SyncProblemIcon />}
              title={<Trans>Stopped</Trans>}
              description={<Trans>Try again to fetch the log from its newest lines.</Trans>}
            />
          ) : !current && paused ? (
            <EmptyState icon={<PauseIcon />} title={<Trans>Paused</Trans>} description={<Trans>Resume to fetch the lines that match these filters.</Trans>} />
          ) : !current ? (
            !error && (
              <Box sx={{ px: 2, py: 1 }} aria-busy>
                {Array.from({ length: 6 }, (_, index) => (
                  <Skeleton key={index} height={28} />
                ))}
              </Box>
            )
          ) : entries.length === 0 ? (
            <EmptyState
              icon={<ReceiptLongIcon />}
              title={filtered ? <Trans>No lines match</Trans> : <Trans>The log is empty</Trans>}
              description={
                filtered ? (
                  <Trans>Lines that match will appear here as the server logs them. Debug lines only exist if the server's log level (RUST_LOG) asks for them.</Trans>
                ) : (
                  <Trans>Lines will appear here as the server logs them.</Trans>
                )
              }
            />
          ) : (
            <Box component="ol" sx={{ listStyle: "none", m: 0, p: 0, "& > li:first-of-type": { borderTop: 0 } }}>
              {entries.map((entry) => ("line" in entry ? <Line key={entry.key} line={entry.line} /> : <Gap key={entry.key} />))}
            </Box>
          )}
        </Box>
      </Surface>
    </>
  );
}

/** The log is the server's own, so a domain admin gets no part of it. */
function NoAccess() {
  const { t, i18n } = useLingui();
  return (
    <>
      <PageHeader title={t`Logs`} />
      <Surface>
        <EmptyState
          icon={<LockOutlinedIcon />}
          title={<Trans>Only server administrators can see the server log</Trans>}
          description={i18n._(PROBLEM_MESSAGES["admin.forbidden"]!)}
        />
      </Surface>
    </>
  );
}

/** Follows the log of the node that answers (server admins only). */
export function LogsPage() {
  const { can } = useSession();
  return can.serverAdmin ? <LogView /> : <NoAccess />;
}
