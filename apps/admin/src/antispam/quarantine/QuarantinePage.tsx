import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import DownloadIcon from "@mui/icons-material/DownloadOutlined";
import MoveToInboxIcon from "@mui/icons-material/MoveToInboxOutlined";
import VisibilityIcon from "@mui/icons-material/VisibilityOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { ProblemError } from "@rustpost/jmap-client";
import { ConfirmDialog, EmptyState, MONO_STACK, PageHeader } from "@rustpost/ui";
import { useEffect, useId, useRef, useState } from "react";
import { engineApi, type QuarantineEntry } from "../../api/engine.ts";
import { useAuthLost, useSession } from "../../auth/session.tsx";
import { hideBelow } from "../../components/styles.ts";
import { Surface } from "../../components/Surface.tsx";
import { useDomains } from "../../domains/DomainsContext.tsx";
import { formatBytes, formatDateTime } from "../../format.ts";
import { useLocale } from "../../i18n/i18n.tsx";
import { navigate, useLinkProps } from "../../router.tsx";
import { useToast } from "../../shell/toasts.tsx";
import { formatScore } from "../../tracking/format.ts";
import { engineProblem, QUARANTINE_REASONS } from "../engine/text.ts";
import { timed } from "../engine/timed.ts";

const ALL = "";
const PAGE = 50;

/**
 * The list, page by page. A new filter or a reload starts over, and an
 * answer for an older filter, reload or page is dropped.
 */
function useQuarantine(domain: string) {
  const authLost = useAuthLost();
  const [generation, setGeneration] = useState(0);
  const wanted = `${generation}\u0000${domain}`;
  const [shown, setShown] = useState<{ key: string; items: QuarantineEntry[]; next: string | null; error: unknown }>({
    key: "",
    items: [],
    next: null,
    error: null,
  });
  const [moreFor, setMoreFor] = useState<string | null>(null);
  const latest = useRef(wanted);
  useEffect(() => {
    latest.current = wanted;
  });

  const fetchPage = (key: string, after: string | null, signal?: AbortSignal) =>
    timed((limited) => engineApi.quarantine({ domain: domain || undefined, after, limit: PAGE }, limited), { signal }).then(
      (page) => {
        if (latest.current !== key) return;
        setShown((previous) => ({
          key,
          items:
            after && previous.key === key
              ? [...previous.items, ...page.items.filter((item) => !previous.items.some((old) => old.id === item.id))]
              : page.items,
          next: page.next,
          error: null,
        }));
      },
      (failure: unknown) => {
        if (latest.current !== key || signal?.aborted || authLost(failure)) return;
        setShown((previous) => ({ ...(previous.key === key ? previous : { items: [], next: null }), key, error: failure }));
      },
    );

  useEffect(() => {
    const controller = new AbortController();
    void fetchPage(wanted, null, controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new filter or an explicit reload only
  }, [wanted]);

  const current = shown.key === wanted;
  const more = () => {
    if (!current || !shown.next || moreFor === shown.next) return;
    const after = shown.next;
    setMoreFor(after);
    void fetchPage(wanted, after).finally(() => setMoreFor((value) => (value === after ? null : value)));
  };
  // Released and deleted messages stay gone, even if a list read before arrives later.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const remove = (id: string) => setRemoved((previous) => new Set(previous).add(id));
  return {
    items: current ? shown.items.filter((item) => !removed.has(item.id)) : [],
    next: current ? shown.next : null,
    loading: !current || moreFor !== null,
    error: current ? shown.error : null,
    more,
    reload: () => setGeneration((value) => value + 1),
    remove,
  };
}

/** Shows the raw message as text, never rendered. */
function ViewDialog({ entry, onClose }: { entry: QuarantineEntry | null; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const titleId = useId();
  const [text, setText] = useState<{ id: string; value: string } | null>(null);
  const [error, setError] = useState<{ id: string; error: unknown } | null>(null);
  useEffect(() => {
    if (!entry) return;
    const controller = new AbortController();
    timed((signal) => engineApi.quarantineRaw(entry.id, signal), { signal: controller.signal })
      .then(async (blob) => setText({ id: entry.id, value: (await blob.text()).slice(0, 512 * 1024) }))
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError({ id: entry.id, error: failure });
      });
    return () => controller.abort();
  }, [entry]);
  const shown = entry && text?.id === entry.id ? text.value : null;
  const failed = entry && error?.id === entry.id ? error.error : null;
  return (
    <Dialog open={entry !== null} onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="md">
      <DialogTitle id={titleId}>
        <Trans>Held message</Trans>
      </DialogTitle>
      <DialogContent>
        <Alert severity="warning" sx={{ mb: 2 }}>
          <Trans>Shown as plain text: links and attachments are not opened. Don't follow links from a message held as spam.</Trans>
        </Alert>
        {failed ? (
          <Alert severity="error" role="alert">
            {i18n._(engineProblem(failed))}
          </Alert>
        ) : shown === null ? (
          <CircularProgress aria-label={t`Loading the message`} />
        ) : (
          <Box
            component="pre"
            dir="ltr"
            sx={{ fontFamily: MONO_STACK, fontSize: 12, whiteSpace: "pre-wrap", overflowWrap: "anywhere", m: 0, maxHeight: "60vh", overflow: "auto" }}
          >
            {shown}
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>
          <Trans>Close</Trans>
        </Button>
      </DialogActions>
    </Dialog>
  );
}

async function download(entry: QuarantineEntry) {
  const blob = await timed((signal) => engineApi.quarantineRaw(entry.id, signal));
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.setAttribute("download", `quarantined-${entry.id}.eml`);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Pending = { kind: "release" | "delete"; entry: QuarantineEntry } | null;

/**
 * Messages the content filter holds instead of delivering. Server admins
 * see every domain, domain admins only theirs; both can look at a message,
 * release it to the recipient's inbox, or delete it.
 */
export function QuarantinePage({ domain: initialDomain }: { domain?: string }) {
  const { t, i18n } = useLingui();
  const { intl } = useLocale();
  const { can } = useSession();
  const toast = useToast();
  const authLost = useAuthLost();
  const link = useLinkProps();
  const domains = useDomains();
  const domain = initialDomain ?? ALL;
  const list = useQuarantine(domain);
  const [viewing, setViewing] = useState<QuarantineEntry | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<MessageDescriptor | null>(null);
  const choices = can.serverAdmin ? (domains.domains ?? []).map((item) => item.name) : (can.domains ?? []);

  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    setActionError(null);
    try {
      if (pending.kind === "release") {
        await timed((signal) => engineApi.release(pending.entry.id, signal));
        toast(t`Released to the inbox of ${pending.entry.rcpt}.`);
      } else {
        await timed((signal) => engineApi.deleteQuarantined(pending.entry.id, signal));
        toast(t`Held message deleted.`);
      }
      list.remove(pending.entry.id);
      setPending(null);
    } catch (failure) {
      if (authLost(failure)) return;
      // Another administrator released or deleted it meanwhile: it is not held any more.
      if (failure instanceof ProblemError && failure.status === 404) {
        list.remove(pending.entry.id);
        setPending(null);
        toast(t`This message is not held any more: someone else released or deleted it.`);
        return;
      }
      setActionError(engineProblem(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title={t`Quarantine`}
        description={t`Messages the content filter held instead of delivering. Release the good ones to their recipient's inbox; the others are deleted when they expire.`}
      />
      <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center", mb: 2 }}>
        <TextField
          select
          label={t`Domain`}
          value={domain}
          onChange={(event) => navigate({ page: "quarantine", domain: event.target.value || undefined }, { replace: true })}
          sx={{ minWidth: 240 }}
        >
          <MenuItem value={ALL}>{can.serverAdmin ? t`All domains` : t`All my domains`}</MenuItem>
          {choices.map((name) => (
            <MenuItem key={name} value={name}>
              <span dir="ltr">{name}</span>
            </MenuItem>
          ))}
        </TextField>
        <Button onClick={list.reload} disabled={list.loading}>
          <Trans>Refresh</Trans>
        </Button>
      </Box>
      {list.error ? (
        <Alert
          severity={list.error instanceof ProblemError && list.error.code === "engine.unavailable" ? "info" : "error"}
          role="alert"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={list.reload}>
              <Trans>Try again</Trans>
            </Button>
          }
        >
          {i18n._(engineProblem(list.error))}
        </Alert>
      ) : null}
      <Surface>
        {list.items.length === 0 && list.loading ? (
          <Box sx={{ p: 2 }}>
            <Skeleton height={44} />
            <Skeleton height={44} />
          </Box>
        ) : list.items.length === 0 && !list.error ? (
          <EmptyState
            title={t`Nothing is held`}
            description={t`Messages the content filter holds appear here until someone releases or deletes them, or they expire.`}
          />
        ) : list.items.length > 0 ? (
          <TableContainer>
            <Table aria-label={t`Held messages`}>
              <TableHead>
                <TableRow>
                  <TableCell>
                    <Trans>Message</Trans>
                  </TableCell>
                  <TableCell sx={hideBelow("md")}>
                    <Trans>Score</Trans>
                  </TableCell>
                  <TableCell sx={hideBelow("md")}>
                    <Trans>Held until</Trans>
                  </TableCell>
                  <TableCell align="right">
                    <Trans>Actions</Trans>
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {list.items.map((entry) => {
                  const trace = entry.traceId ? link({ page: "tracking", search: new URLSearchParams({ trace: entry.traceId }).toString() }) : null;
                  const subject = entry.subject || t`(no subject)`;
                  return (
                    <TableRow key={entry.id}>
                      <TableCell sx={{ verticalAlign: "top" }}>
                        <Typography sx={{ fontWeight: 600, overflowWrap: "anywhere" }} dir="auto">
                          {subject}
                        </Typography>
                        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
                          <Trans>
                            From <span dir="ltr">{entry.sender || t`(empty sender)`}</span> to <span dir="ltr">{entry.rcpt}</span>
                          </Trans>
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          {formatDateTime(entry.createdAt, intl)} · {formatBytes(entry.size, intl)}
                          {entry.state === "releasing" && <> · {t`Being released`}</>}
                        </Typography>
                        {trace && (
                          <Link href={trace.href} onClick={trace.onClick} variant="body2">
                            <Trans>Why it was held</Trans>
                          </Link>
                        )}
                      </TableCell>
                      <TableCell sx={{ ...hideBelow("md"), verticalAlign: "top" }}>
                        <span dir="ltr">{formatScore(entry.score, intl)}</span>
                        <Typography variant="body2" color="text.secondary">
                          {QUARANTINE_REASONS[entry.reason] ? i18n._(QUARANTINE_REASONS[entry.reason]!) : entry.reason}
                        </Typography>
                      </TableCell>
                      <TableCell sx={{ ...hideBelow("md"), verticalAlign: "top" }}>{formatDateTime(entry.expiresAt, intl)}</TableCell>
                      <TableCell align="right" sx={{ verticalAlign: "top", whiteSpace: "nowrap" }}>
                        <Tooltip title={t`View the message as text`}>
                          <IconButton aria-label={t`View ${subject}`} onClick={() => setViewing(entry)}>
                            <VisibilityIcon />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title={t`Download as .eml`}>
                          <IconButton
                            aria-label={t`Download ${subject}`}
                            onClick={() =>
                              void download(entry).catch((failure: unknown) => {
                                if (!authLost(failure)) toast(i18n._(engineProblem(failure)));
                              })
                            }
                          >
                            <DownloadIcon />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title={t`Release to the inbox`}>
                          <span>
                            <IconButton
                              aria-label={t`Release ${subject}`}
                              onClick={() => setPending({ kind: "release", entry })}
                              disabled={entry.state !== "held"}
                            >
                              <MoveToInboxIcon />
                            </IconButton>
                          </span>
                        </Tooltip>
                        <Tooltip title={t`Delete`}>
                          <span>
                            <IconButton
                              aria-label={t`Delete ${subject}`}
                              onClick={() => setPending({ kind: "delete", entry })}
                              disabled={entry.state !== "held"}
                            >
                              <DeleteOutlineIcon />
                            </IconButton>
                          </span>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        ) : null}
        {list.next && (
          <Box sx={{ p: 2, display: "flex", justifyContent: "center" }}>
            <Button onClick={list.more} disabled={list.loading}>
              <Trans>Show more</Trans>
            </Button>
          </Box>
        )}
      </Surface>
      <ViewDialog entry={viewing} onClose={() => setViewing(null)} />
      <ConfirmDialog
        open={pending !== null}
        title={pending?.kind === "release" ? t`Release this message?` : t`Delete this message?`}
        confirmLabel={pending?.kind === "release" ? t`Release` : t`Delete`}
        destructive={pending?.kind === "delete"}
        busy={busy}
        error={
          actionError ? (
            <Alert severity="error" role="alert">
              {i18n._(actionError)}
            </Alert>
          ) : undefined
        }
        onClose={() => {
          setPending(null);
          setActionError(null);
        }}
        onConfirm={() => void confirm()}
      >
        {pending?.kind === "release" ? (
          <Trans>
            It is delivered to the inbox of <span dir="ltr">{pending.entry.rcpt}</span> as it arrived. Release only messages you checked.
          </Trans>
        ) : (
          <Trans>The message is deleted for good; the recipient never sees it.</Trans>
        )}
      </ConfirmDialog>
    </>
  );
}
