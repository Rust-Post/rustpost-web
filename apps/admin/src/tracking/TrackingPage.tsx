import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import RefreshIcon from "@mui/icons-material/Refresh";
import SearchIcon from "@mui/icons-material/Search";
import SearchOffIcon from "@mui/icons-material/SearchOff";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import LinearProgress from "@mui/material/LinearProgress";
import Link from "@mui/material/Link";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Skeleton from "@mui/material/Skeleton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { EmptyState, PageHeader } from "@rustpost/ui";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { TRACE_DIRECTIONS, TRACE_STATUSES, trackingApi, type TraceQuery, type TraceSummary } from "../api/tracking.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { LoadError } from "../components/LoadError.tsx";
import { Surface } from "../components/Surface.tsx";
import { hideBelow } from "../components/styles.ts";
import { formatDateTime, formatNumber } from "../format.ts";
import { useLocale } from "../i18n/i18n.tsx";
import { href, navigate } from "../router.tsx";
import { TraceDrawer } from "./TraceDetail.tsx";
import { RANGES, apiQuery, buildSearch, fromLocalInput, parseSearch, toLocalInput, type Range, type TextFilter, type TrackingFilters } from "./query.ts";
import { fieldSx, formatMoment, formatScore, srOnly } from "./format.ts";
import { DIRECTIONS, DirectionLabel, Ltr, OutcomeBadge, STATUSES } from "./status.tsx";

export const PAGE_SIZE = 50;

interface ListState {
  key: string;
  items: TraceSummary[];
  nextCursor: string | null;
  error: unknown;
}

/**
 * The traces that match the search, a page at a time. The list has no total
 * (the contract leaves it out), so more pages are loaded on request and
 * appended.
 */
function useTraces(filterKey: string) {
  const authLost = useAuthLost();
  const [generation, setGeneration] = useState(0);
  const [state, setState] = useState<ListState>({ key: "", items: [], nextCursor: null, error: null });
  const [more, setMore] = useState<{ key: string; loading: boolean; error: unknown }>({ key: "", loading: false, error: null });
  // The query of the first page; later pages must ask for the same time range.
  const query = useRef<TraceQuery>({});
  const wanted = `${generation}\u0000${filterKey}`;

  useEffect(() => {
    const controller = new AbortController();
    const first = apiQuery(parseSearch(filterKey).filters, Date.now());
    query.current = first;
    trackingApi
      .messages({ ...first, limit: PAGE_SIZE }, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) setState({ key: wanted, items: page.items, nextCursor: page.nextCursor, error: null });
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setState({ key: wanted, items: [], nextCursor: null, error: authLost(failure) ? null : failure });
      });
    return () => controller.abort();
  }, [wanted, filterKey, authLost]);

  const loading = state.key !== wanted;
  const cursor = loading ? null : state.nextCursor;
  const loadMore = useCallback(async () => {
    if (!cursor) return;
    setMore({ key: wanted, loading: true, error: null });
    try {
      const page = await trackingApi.messages({ ...query.current, limit: PAGE_SIZE, cursor });
      setState((previous) =>
        previous.key === wanted ? { ...previous, items: [...previous.items, ...page.items], nextCursor: page.nextCursor } : previous,
      );
      setMore({ key: wanted, loading: false, error: null });
    } catch (failure) {
      setMore({ key: wanted, loading: false, error: authLost(failure) ? null : failure });
    }
  }, [cursor, wanted, authLost]);

  const current = more.key === wanted;
  return {
    items: state.items,
    /** True until the first page of this search has answered. */
    loading,
    /** True once some search has answered (the rows may be the previous search's). */
    loaded: state.key !== "",
    error: loading ? null : state.error,
    hasMore: Boolean(cursor),
    loadingMore: current && more.loading,
    moreError: current ? more.error : null,
    loadMore,
    reload: useCallback(() => setGeneration((value) => value + 1), []),
  };
}

function FilterSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  const labelId = useId();
  return (
    <FormControl size="small" sx={{ flex: "1 1 180px", minWidth: 0 }}>
      <InputLabel id={labelId} shrink>
        {label}
      </InputLabel>
      <Select labelId={labelId} label={label} notched displayEmpty value={value} onChange={(event) => onChange(event.target.value)}>
        {children}
      </Select>
    </FormControl>
  );
}


/** The search form. Lists apply at once; text and dates apply with "Search" or Enter. */
function Filters({ filters, filterKey, onApply }: { filters: TrackingFilters; filterKey: string; onApply: (filters: TrackingFilters) => void }) {
  const { t, i18n } = useLingui();
  const [draft, setDraft] = useState(filters);
  const [synced, setSynced] = useState(filterKey);
  // The URL changed (a search, Back, a shared link): the form follows it.
  if (synced !== filterKey) {
    setSynced(filterKey);
    setDraft(filters);
  }
  const [advanced, setAdvanced] = useState(Boolean(filters.messageId));
  const advancedId = useId();
  const showAdvanced = advanced || Boolean(draft.messageId);
  const active = filterKey !== "";

  const text = (name: TextFilter) => ({
    value: draft[name],
    onChange: (event: { target: { value: string } }) => setDraft({ ...draft, [name]: event.target.value }),
    sx: fieldSx,
  });
  const choose = (change: Partial<TrackingFilters>) => onApply({ ...draft, ...change });
  const chooseRange = (range: Range) => {
    if (range !== "custom") return choose({ range, from: "", until: "" });
    // Start the custom range where the current one starts, so the dates have a value to edit.
    const from = draft.range === "custom" ? draft.from : (apiQuery(draft, Date.now()).from ?? "");
    return choose({ range, from, until: draft.range === "custom" ? draft.until : "" });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onApply(draft);
  };
  const rangeLabels: Record<Range, string> = {
    "1h": t`Last hour`,
    "24h": t`Last 24 hours`,
    "7d": t`Last 7 days`,
    "30d": t`Last 30 days`,
    custom: t`Custom range`,
  };

  return (
    <Box component="form" role="search" aria-label={t`Search messages`} onSubmit={submit} noValidate sx={{ px: { xs: 2, sm: 3 }, pt: 2.5, pb: 2 }}>
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "center" }}>
        <FilterSelect label={t`Time range`} value={draft.range} onChange={(value) => chooseRange(value as Range)}>
          {[...RANGES, "custom" as const].map((range) => (
            <MenuItem key={range} value={range}>
              {rangeLabels[range]}
            </MenuItem>
          ))}
        </FilterSelect>
        {draft.range === "custom" && (
          <>
            <TextField
              size="small"
              type="datetime-local"
              label={t`From time`}
              value={toLocalInput(draft.from)}
              onChange={(event) => setDraft({ ...draft, from: fromLocalInput(event.target.value) })}
              slotProps={{ inputLabel: { shrink: true } }}
              sx={fieldSx}
            />
            <TextField
              size="small"
              type="datetime-local"
              label={t`Until time`}
              value={toLocalInput(draft.until)}
              onChange={(event) => setDraft({ ...draft, until: fromLocalInput(event.target.value) })}
              slotProps={{ inputLabel: { shrink: true } }}
              sx={fieldSx}
            />
          </>
        )}
        <FilterSelect label={t`Direction`} value={draft.direction} onChange={(direction) => choose({ direction })}>
          <MenuItem value="">{t`Both directions`}</MenuItem>
          {TRACE_DIRECTIONS.map((direction) => (
            <MenuItem key={direction} value={direction}>
              {i18n._(DIRECTIONS[direction]!.label)}
            </MenuItem>
          ))}
        </FilterSelect>
        <FilterSelect label={t`Outcome`} value={draft.status} onChange={(status) => choose({ status })}>
          <MenuItem value="">{t`Any outcome`}</MenuItem>
          {TRACE_STATUSES.map((status) => (
            <MenuItem key={status} value={status}>
              {i18n._(STATUSES[status]!.label)}
            </MenuItem>
          ))}
        </FilterSelect>
      </Box>
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "center", mt: 1.5 }}>
        <TextField size="small" {...text("sender")} label={t`Sender`} slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", maxLength: 256 } }} />
        <TextField size="small" {...text("recipient")} label={t`Recipient`} slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", maxLength: 256 } }} />
        <TextField size="small" {...text("q")} label={t`Subject contains`} slotProps={{ htmlInput: { maxLength: 256 } }} />
      </Box>
      {showAdvanced && (
        <Box id={advancedId} sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, mt: 1.5 }}>
          <TextField
            size="small"
            {...text("messageId")}
            label={t`Message-ID`}
            helperText={t`The whole Message-ID header, with or without the angle brackets. Capital letters matter.`}
            slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none", maxLength: 256 } }}
            sx={{ flex: "1 1 100%", minWidth: 0 }}
          />
        </Box>
      )}
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, alignItems: "center", mt: 1.5 }}>
        <Button type="submit" variant="contained" startIcon={<SearchIcon />}>
          <Trans>Search</Trans>
        </Button>
        {active && (
          <Button onClick={() => onApply(parseSearch("").filters)}>
            <Trans>Clear filters</Trans>
          </Button>
        )}
        <Button
          aria-expanded={showAdvanced}
          aria-controls={showAdvanced ? advancedId : undefined}
          disabled={Boolean(draft.messageId)}
          onClick={() => setAdvanced(!advanced)}
          endIcon={<ExpandMoreIcon sx={{ transform: showAdvanced ? "rotate(180deg)" : undefined }} />}
          sx={{ marginInlineStart: "auto" }}
        >
          <Trans>More filters</Trans>
        </Button>
      </Box>
    </Box>
  );
}

function Recipients({ recipients }: { recipients: readonly string[] }) {
  const extra = recipients.length - 2;
  return (
    <>
      {recipients.slice(0, 2).map((recipient) => (
        <Box key={recipient} component="span" sx={{ display: "block" }}>
          <Ltr>{recipient}</Ltr>
        </Box>
      ))}
      {extra > 0 && (
        <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block" }}>
          {plural(extra, { one: "and # more", other: "and # more" })}
        </Typography>
      )}
    </>
  );
}

function Subject({ trace }: { trace: TraceSummary }) {
  if (trace.subject !== null) return <span dir="auto">{trace.subject}</span>;
  return (
    <Typography component="span" variant="body2" color="text.secondary" sx={{ fontStyle: "italic" }}>
      {trace.size === null ? <Trans>Refused before any message was sent</Trans> : <Trans>No subject</Trans>}
    </Typography>
  );
}

function Row({ trace, selected, search, onOpen }: { trace: TraceSummary; selected: boolean; search: string; onOpen: (id: string) => void }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const time = formatDateTime(trace.time, intl);
  const sender = trace.sender;
  const open = (event: MouseEvent) => {
    // The row's own click would open it a second time.
    event.stopPropagation();
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen(trace.id);
  };
  const from = sender ? (
    <Ltr>{sender}</Ltr>
  ) : (
    <Typography component="span" variant="body2" color="text.secondary" sx={{ fontStyle: "italic" }}>
      <Trans>Empty sender (bounce)</Trans>
    </Typography>
  );
  return (
    <TableRow hover selected={selected} onClick={() => onOpen(trace.id)} sx={{ cursor: "pointer", "& td": { verticalAlign: "top" } }}>
      <TableCell sx={{ minWidth: 104 }}>
        <Link
          href={href({ page: "tracking", search })}
          onClick={open}
          underline="hover"
          aria-current={selected ? "true" : undefined}
          aria-label={sender ? t`Details of the message of ${time} from ${sender}` : t`Details of the message of ${time}`}
          sx={{ fontWeight: 600 }}
        >
          <time dateTime={trace.time} title={formatMoment(trace.time, intl)}>
            {time}
          </time>
        </Link>
        <Typography component="span" variant="caption" color="text.secondary" sx={{ display: { xs: "block", md: "none" }, mt: 0.5 }}>
          <DirectionLabel direction={trace.direction} />
        </Typography>
        {/* On a phone the columns that are hidden fold into this one. */}
        <Box sx={{ display: { xs: "block", sm: "none" }, mt: 0.5, overflowWrap: "anywhere" }}>
          <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block" }}>
            <Trans>From</Trans>
          </Typography>
          {from}
          <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.5 }}>
            <Trans>To</Trans>
          </Typography>
          <Recipients recipients={trace.recipients} />
          <Box sx={{ mt: 0.5 }}>
            <Subject trace={trace} />
          </Box>
        </Box>
      </TableCell>
      <TableCell sx={hideBelow("md")}>
        <DirectionLabel direction={trace.direction} />
      </TableCell>
      <TableCell sx={{ ...hideBelow("sm"), overflowWrap: "anywhere" }}>
        {from}
        <Box sx={{ display: { xs: "block", lg: "none" }, mt: 0.5 }}>
          <Subject trace={trace} />
        </Box>
      </TableCell>
      <TableCell sx={{ ...hideBelow("sm"), overflowWrap: "anywhere" }}>
        <Recipients recipients={trace.recipients} />
      </TableCell>
      <TableCell sx={{ ...hideBelow("lg"), overflowWrap: "anywhere", maxWidth: 280 }}>
        <Subject trace={trace} />
      </TableCell>
      <TableCell>
        <OutcomeBadge status={trace.status} />
        {trace.spamScore !== null && (
          <Typography component="span" variant="caption" color="text.secondary" sx={{ display: { xs: "block", md: "none" }, mt: 0.5 }}>
            <Trans>
              Spam score <span dir="ltr">{formatScore(trace.spamScore, intl)}</span>
            </Trans>
          </Typography>
        )}
      </TableCell>
      <TableCell align="right" sx={hideBelow("md")}>
        {trace.spamScore !== null && <span dir="ltr">{formatScore(trace.spamScore, intl)}</span>}
      </TableCell>
    </TableRow>
  );
}

const COLUMNS = 7;

/** The tracking center: search the traces and see what happened to a message. */
export function TrackingPage({ search }: { search: string }) {
  const { t } = useLingui();
  const { intl } = useLocale();
  const { can } = useSession();
  const { filters, trace: selected } = parseSearch(search);
  const filterKey = buildSearch(filters);
  const list = useTraces(filterKey);
  const count = formatNumber(list.items.length, intl);

  const apply = (next: TrackingFilters) => {
    const wanted = buildSearch(next);
    if (wanted === filterKey) list.reload();
    else navigate({ page: "tracking", search: wanted || undefined });
  };
  const open = (id: string) => navigate({ page: "tracking", search: buildSearch(filters, id) });
  const close = () => navigate({ page: "tracking", search: filterKey || undefined }, { replace: true });

  return (
    <>
      <PageHeader
        title={t`Tracking`}
        description={
          can.serverAdmin
            ? t`Find a message and see what happened to it: who sent it, what the spam filter decided and where it ended up.`
            : t`Find a message of the domains you manage and see what happened to it. Recipients in other domains are left out unless the sender is yours.`
        }
        actions={
          <Button startIcon={<RefreshIcon />} onClick={list.reload} disabled={list.loading}>
            <Trans>Refresh</Trans>
          </Button>
        }
      />
      {list.error ? <LoadError error={list.error} onRetry={list.reload} /> : null}
      <Surface>
        <Filters filters={filters} filterKey={filterKey} onApply={apply} />
        <Box sx={{ height: 4 }}>{list.loading && list.loaded && <LinearProgress aria-label={t`Loading`} sx={{ height: 4, borderRadius: 0 }} />}</Box>
        <TableContainer>
          <Table aria-label={t`Messages`} aria-busy={list.loading} sx={{ opacity: list.loading && list.loaded ? 0.6 : 1 }}>
            <TableHead>
              <TableRow>
                <TableCell>
                  <Trans>Time</Trans>
                </TableCell>
                <TableCell sx={hideBelow("md")}>
                  <Trans>Direction</Trans>
                </TableCell>
                <TableCell sx={hideBelow("sm")}>
                  <Trans>From</Trans>
                </TableCell>
                <TableCell sx={hideBelow("sm")}>
                  <Trans>To</Trans>
                </TableCell>
                <TableCell sx={hideBelow("lg")}>
                  <Trans>Subject</Trans>
                </TableCell>
                <TableCell>
                  <Trans>Outcome</Trans>
                </TableCell>
                <TableCell align="right" sx={hideBelow("md")}>
                  <Trans>Spam score</Trans>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {list.loading &&
                !list.loaded &&
                Array.from({ length: 6 }, (_, index) => (
                  <TableRow key={index}>
                    <TableCell colSpan={COLUMNS}>
                      <Skeleton />
                    </TableCell>
                  </TableRow>
                ))}
              {list.items.map((trace) => (
                <Row key={trace.id} trace={trace} selected={trace.id === selected} search={buildSearch(filters, trace.id)} onOpen={open} />
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {!list.loading && !list.error && list.items.length === 0 && (
          <EmptyState
            icon={<SearchOffIcon />}
            title={<Trans>No messages match</Trans>}
            description={<Trans>Try a longer time range or fewer filters. Sender and recipient match any part of an address.</Trans>}
          />
        )}
        {list.items.length > 0 && (
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1.5, px: 2, py: 1.5, borderTop: 1, borderColor: "divider" }}>
            <Typography variant="body2" color="text.secondary" role="status">
              {list.hasMore
                ? plural(list.items.length, { one: `Showing the newest message. There are more.`, other: `Showing the ${count} newest messages. There are more.` })
                : plural(list.items.length, { one: `Showing the only message that matches.`, other: `Showing all ${count} messages that match.` })}
            </Typography>
            {list.hasMore && (
              <Button
                variant="outlined"
                onClick={() => void list.loadMore()}
                disabled={list.loadingMore}
                startIcon={list.loadingMore ? <CircularProgress size={16} color="inherit" /> : undefined}
              >
                <Trans>Load more</Trans>
              </Button>
            )}
          </Box>
        )}
        {list.moreError ? (
          <Box sx={{ px: 2 }}>
            <LoadError error={list.moreError} onRetry={() => void list.loadMore()} />
          </Box>
        ) : null}
      </Surface>
      <Alert severity="info" variant="outlined" role="note">
        <Trans>
          The server keeps these records for a limited time (30 days unless its configuration says otherwise) and writes
          them in the background. Under heavy load or after a crash a record can be missing or incomplete even though
          the mail itself is safe.
        </Trans>
      </Alert>
      <Box sx={srOnly} aria-live="polite">
        {list.loadingMore ? t`Loading more messages` : ""}
      </Box>
      <TraceDrawer id={selected} onClose={close} />
    </>
  );
}
