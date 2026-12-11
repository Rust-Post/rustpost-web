import type { MessageDescriptor } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import CheckIcon from "@mui/icons-material/Check";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { NetworkError, type OAuthGrant, type OAuthGrantList, type OAuthNoteAuthor } from "@rustpost/jmap-client";
import { msg } from "@lingui/core/macro";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { oauth } from "../../api.ts";
import { isAccountChanged, requestErrorMessage } from "../../auth/problems.ts";
import { useAuthLost, useSession } from "../../auth/session.tsx";
import { useSignOut } from "../../shell/useSignOut.tsx";
import { intlLocale, useLocale } from "../../i18n/i18n.tsx";
import { ConfirmDialog } from "../../mail/Dialogs.tsx";
import { announceNotesRemoved } from "../../shell/noteEvents.ts";
import { settingsHref } from "../link.ts";
import { publisherHost } from "../../oauth/client.ts";
import { scopeText, SEND_SCOPE } from "../../oauth/scopes.ts";
import type { SettingsPageProps } from "../pages.ts";
import { Section } from "../Section.tsx";
import { COPY_WAIT_MS } from "./copy.ts";
import { CONNECTED_APPS, connectedAppsHref, expectedAccount } from "./link.ts";
import { afterList } from "./handoff.ts";

/** The MCP endpoint's path; the address shown is the server's own when it can be read (docs/mcp.md 3). */
const MCP_PATH = "/mcp";

/** Nothing here retries by itself, so the text must not say it does. */
function failureMessage(error: unknown): MessageDescriptor {
  if (error instanceof NetworkError) return msg`Can't reach the server. Check your connection and try again.`;
  return requestErrorMessage(error);
}

/** A list answer this page cannot show; it is not taken to mean that no app has access. */
const BAD_ANSWER = msg`The server answered in a way this page does not understand.`;

/** Unix seconds that make a valid Date: a number past Date's range would make Intl throw too. */
const isTime = (value: unknown): value is number => typeof value === "number" && !Number.isNaN(new Date(value * 1000).getTime());

/**
 * Whether a grant has every field the list reads, with the type it reads it
 * as. A time that is not a valid date would make Intl throw while rendering,
 * and a client without a name would throw on its first access.
 */
function isGrant(value: unknown): value is OAuthGrant {
  if (typeof value !== "object" || value === null) return false;
  const grant = value as Partial<OAuthGrant>;
  const client = grant.client as Partial<OAuthGrant["client"]> | null | undefined;
  return (
    typeof grant.id === "string" &&
    typeof client === "object" &&
    client !== null &&
    typeof client.name === "string" &&
    (client.uri === undefined || client.uri === null || typeof client.uri === "string") &&
    Array.isArray(grant.scopes) &&
    grant.scopes.every((scope) => typeof scope === "string") &&
    isTime(grant.createdAt) &&
    (grant.lastUsedAt === null || grant.lastUsedAt === undefined || isTime(grant.lastUsedAt))
  );
}

/**
 * A count of notes in the notes folder (virtual-folders.md 7). Older servers
 * leave the counts out; a value that is not a count is read as none, so the
 * list still shows and nothing offers to delete notes on a number the page
 * cannot trust.
 */
function countOf(notes: unknown): number {
  return typeof notes === "number" && Number.isSafeInteger(notes) && notes > 0 ? notes : 0;
}

/** None for an app that cannot be named to the server: its notes are removed by its id. */
const notesOf = (grant: OAuthGrant): number => (typeof grant.client.id === "string" && grant.client.id !== "" ? countOf(grant.notes) : 0);

/** The clients with notes and no grant; entries the page cannot read are left out, like a missing list. */
function noteAuthorsOf(value: unknown): OAuthNoteAuthor[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry: unknown): entry is OAuthNoteAuthor => {
    if (typeof entry !== "object" || entry === null) return false;
    const author = entry as Partial<OAuthNoteAuthor>;
    return typeof author.clientId === "string" && typeof author.clientName === "string" && countOf(author.notes) > 0;
  });
}

/** What the list shows for the server's answer; total over any value, like the consent page's check. */
function loaded(answer: unknown): Load {
  if (typeof answer === "object" && answer !== null) {
    const { accountId, grants, noteAuthors } = answer as Partial<OAuthGrantList>;
    if (typeof accountId === "string" && Array.isArray(grants) && grants.every(isGrant)) return { status: "ready", accountId, grants, noteAuthors: noteAuthorsOf(noteAuthors) };
  }
  return { status: "error", message: BAD_ANSWER };
}

/** A list that is ready names the account it belongs to, as the server answered it (docs/mcp.md 6.3). */
type Load =
  | { status: "loading" }
  | { status: "ready"; accountId: string; grants: OAuthGrant[]; noteAuthors: OAuthNoteAuthor[] }
  | { status: "error"; message: MessageDescriptor };

/**
 * What a confirmation is for, with the account whose list showed it: the
 * removal is for that account or for none. A grant, and with `removeNotes`
 * its client's notes too (unticked when the dialog opens); or the notes of a
 * client that has no grant left.
 */
type Removal =
  | { kind: "grant"; grant: OAuthGrant; accountId: string; removeNotes: boolean }
  | { kind: "notes"; author: OAuthNoteAuthor; accountId: string };

/** Settings, "Connected apps": the MCP address to give an assistant and the apps that hold access (docs/mcp.md 6.3). */
export default function ConnectedAppsPage({ params }: Pick<SettingsPageProps, "params">) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const { locale } = useLocale();
  const { me, shell, reload } = useSession();
  const { signOut, question } = useSignOut();
  const authLost = useAuthLost();
  /**
   * A link from the consent page names the account that approved. The list
   * is the signed-in account's own (docs/mcp.md 6.3): when that is another
   * account, it cannot answer whether the approval left a grant, and the
   * page says so instead of letting the list stand for the answer.
   */
  const expected = expectedAccount(params);
  const otherAccount = expected !== null && expected.accountId !== me.accountId ? expected : null;
  const [switching, setSwitching] = useState(false);
  const switchAccount = () => {
    if (!otherAccount || switching) return;
    signOut(() => {
      setSwitching(true);
      // The shell reads the link again after the next sign-in, and checks the account again.
      // `otherAccount` was read from a link, so it makes one again; were it not to, the link stays as it is.
      const back = connectedAppsHref(otherAccount);
      if (back !== null) window.history.replaceState(window.history.state, "", back);
    });
  };
  const ids = { address: useId(), apps: useId(), authors: useId() };
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  /**
   * What the page knows of the clipboard: `holds` is the address its last
   * successful write put there, `last` the address of the last write that
   * settled or that the page stopped waiting for (see copy), whether it worked
   * or not. A failed write leaves the clipboard as it was, so it neither hides
   * an earlier copy of the same address nor counts as one. Every message is
   * about the address on screen, which the announced address can replace after
   * a copy or while one is still being written: then the page says the address
   * changed, so that nobody pastes the old one thinking a later click copied
   * the new one.
   */
  const [clipboard, setClipboard] = useState<{ holds: string | null; last: string | null }>({ holds: null, last: null });
  /** The write the button is waiting for (see copy), with the timer that ends the wait; the ref answers a second click in the same tick. */
  const writing = useRef<{ timer: number } | null>(null);
  const [pendingWrite, setPendingWrite] = useState(false);
  const [removing, setRemoving] = useState<Removal | null>(null);
  /**
   * The account a removal was for when the server refused it because another
   * one is signed in now. The page that asked may be gone by the time it is
   * said: the shell is built anew for the other account (see the list below)
   * and opens this page again, which says it.
   */
  const [changedFrom, setChangedFrom] = useState<string | null>(null);
  /** The same, for the list request to read when it hands the refusal over. */
  const refused = useRef(changedFrom);
  const sayChanged = (from: string | null) => {
    refused.current = from;
    setChangedFrom(from);
  };
  /**
   * Lists in a row that were another account's than the session's
   * (MAX_STRAY_LISTS), those the pages before this one got included: a new
   * shell does not start the count again, or shells would be built without end.
   */
  const strays = useRef(0);
  // The first Connected apps page of a shell built for another account goes on
  // with the operation of the page before (handoff.ts). Taken when the page is
  // on screen, before its list is asked for: a render can be thrown away, and
  // a page mounted again (strict mode) finds nothing more and keeps what it took.
  useLayoutEffect(() => {
    const handed = shell.handoff?.take();
    if (!handed) return;
    strays.current = handed.strays;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- once per page, from what waited outside React (controller.ts, rule 2)
    sayChanged(handed.refusedFrom);
  }, [shell]);
  const changedRef = useRef<HTMLDivElement>(null);
  // The button that had the focus went with the list; the warning takes it, so a keyboard user is where the news is.
  useEffect(() => {
    if (changedFrom !== null) changedRef.current?.focus();
  }, [changedFrom]);
  const doneRef = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState<MessageDescriptor | null>(null);
  const [announcement, setAnnouncement] = useState<{ text: string }>({ text: "" });
  // The button that asked goes with its row; the focus goes to what says it was done.
  useEffect(() => {
    if (announcement.text) doneRef.current?.focus();
  }, [announcement]);

  // Until the server says otherwise, the address of this page's origin. They
  // differ behind a development proxy or when the public name is another.
  const [address, setAddress] = useState(window.location.origin + MCP_PATH);
  const copied = clipboard.holds === address;
  const copyFailed = !copied && clipboard.last === address;
  // Not while the button waits for a write, which may be the one for the new address.
  const copyOutdated = !copied && !pendingWrite && clipboard.last !== null && clipboard.last !== address;
  const tag = intlLocale(locale);
  const day = new Intl.DateTimeFormat(tag, { dateStyle: "medium" });
  const moment = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => {
    const controller = new AbortController();
    oauth.mcpAddress(controller.signal).then(
      (announced) => {
        if (announced && !controller.signal.aborted) setAddress(announced);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, []);

  // The list is the cookie's, which every tab shares: another tab may have
  // signed in as someone else since this page learnt who is signed in. So the
  // answer says whose list it is (docs/mcp.md 6.3), and a list of another
  // account than `me` is never shown: the session is read again. When that
  // names another account, the whole shell is built anew for it (its mailbox
  // is the account's before, like this page), and it opens this page again,
  // for the same link if one led here; otherwise the list is asked for again.
  const accountId = me.accountId;
  const back = (expected && connectedAppsHref(expected)) ?? settingsHref(CONNECTED_APPS);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    oauth
      .listGrants(signal)
      .then(async (answer: unknown) => {
        if (signal.aborted) return;
        const next = loaded(answer);
        const step = afterList(strays.current, next.status === "ready" ? next.accountId : null, accountId);
        if (step.kind === "show") {
          // The operation ends here; whatever asks for the list again starts its own count (handoff.ts, rule 5).
          strays.current = 0;
          setLoad(next);
          return;
        }
        strays.current = step.strays;
        if (step.kind === "stop") {
          setLoad({ status: "error", message: BAD_ANSWER });
          return;
        }
        // Another account: when the session names it too, the shell is built
        // anew for it and this page ends here. The page the new shell opens
        // asks, says the refusal this page had to say and counts on from this
        // page's count. When it names the same account the list is asked for
        // again; an answer not used (a read given up, a session or shell that
        // is going away) asks for nothing more.
        const reloaded = await reload(signal, back, { refusedFrom: refused.current, strays: step.strays }, shell);
        if (reloaded === "same") setAttempt((count) => count + 1);
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (authLost(error)) return;
        setLoad({ status: "error", message: failureMessage(error) });
      });
    return () => controller.abort();
  }, [attempt, authLost, reload, accountId, back, shell]);
  // A list held for another account than `me` is not shown, whatever led to it.
  const shown: Load = load.status === "ready" && load.accountId !== accountId ? { status: "loading" } : load;

  const copy = () => {
    // One write at a time, each started in the click itself. Separate writes
    // are not ordered, so a second one could land first and leave the older
    // address on the clipboard; and a write queued behind another would start
    // after the click, where Safari, and Firefox once the activation has
    // expired, refuse it. So a click while the button waits for a write does
    // nothing, and the button shows it is unavailable; if that click was for a
    // newer address, the status then says to copy the new one.
    //
    // The wait is bounded, because a write need never settle (COPY_WAIT_MS).
    // When it runs out the write counts as failed: the status says to copy by
    // hand, and the button takes clicks again. Such a write can still land, so
    // its late success is recorded like any other, in the order it settles,
    // which is the only order the page can see: the clipboard then holds its
    // address, whatever a later write had put there. Its late failure changes
    // nothing, having been counted already.
    if (writing.current) return;
    const value = address;
    let write: Promise<void>;
    try {
      write = navigator.clipboard.writeText(value);
    } catch (error) {
      // No clipboard here (an insecure origin), or one that throws instead of rejecting.
      write = Promise.reject(error);
    }
    const failed = () => setClipboard((current) => ({ holds: current.holds, last: value }));
    /** Ends the wait for this write; false when it had ended already. */
    const stopWaiting = () => {
      if (writing.current !== wait) return false;
      window.clearTimeout(wait.timer);
      writing.current = null;
      setPendingWrite(false);
      return true;
    };
    const wait = {
      timer: window.setTimeout(() => {
        if (stopWaiting()) failed();
      }, COPY_WAIT_MS),
    };
    writing.current = wait;
    setPendingWrite(true);
    write.then(
      () => {
        stopWaiting();
        setClipboard({ holds: value, last: value });
      },
      () => {
        if (stopWaiting()) failed();
      },
    );
  };

  // The wait's timer does not outlive the page.
  useEffect(
    () => () => {
      if (writing.current) window.clearTimeout(writing.current.timer);
    },
    [],
  );

  const remove = async () => {
    if (!removing || busy) return;
    const owner = removing.accountId;
    const removeNotes = removing.kind === "grant" && removing.removeNotes && notesOf(removing.grant) > 0;
    setBusy(true);
    setRemoveError(null);
    try {
      // The cookie may be another account's by now: the server removes for `owner` or refuses (docs/mcp.md 6.3).
      if (removing.kind === "grant") {
        const { grant } = removing;
        await oauth.deleteGrant(grant.id, owner, undefined, removeNotes ? { removeNotesOf: grant.client.id } : {});
        setLoad((current) =>
          current.status === "ready" && current.accountId === owner ? { ...current, grants: current.grants.filter((candidate) => candidate.id !== grant.id) } : current,
        );
        const name = grant.client.name;
        setAnnouncement({ text: removeNotes ? t`Access removed for ${name}, and its notes deleted.` : t`Access removed for ${name}.` });
      } else {
        const { author } = removing;
        await oauth.deleteNotes(author.clientId, owner);
        setLoad((current) =>
          current.status === "ready" && current.accountId === owner
            ? { ...current, noteAuthors: current.noteAuthors.filter((candidate) => candidate.clientId !== author.clientId) }
            : current,
        );
        const name = author.clientName;
        setAnnouncement({ text: t`Notes from ${name} deleted.` });
      }
      if (removeNotes || removing.kind === "notes") announceNotesRemoved();
      sayChanged(null);
      setRemoving(null);
      // The server says which notes are left and whose: an app removed
      // without its notes leaves them apart. The list on screen stays until
      // the answer.
      setAttempt((count) => count + 1);
    } catch (error) {
      if (isAccountChanged(error)) {
        // Nothing was removed, and the list on screen is not the signed-in
        // account's: the page says so and asks for the list again, which
        // reads the session again when it is another account's (see above).
        // A removal from the new list is confirmed anew.
        setRemoving(null);
        setAnnouncement({ text: "" });
        sayChanged(owner);
        setLoad({ status: "loading" });
        setAttempt((count) => count + 1);
      } else if (!authLost(error)) setRemoveError(failureMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const removingGrant = removing?.kind === "grant" ? removing : null;
  const removingAuthor = removing?.kind === "notes" ? removing.author : null;
  const removingName = removingGrant?.grant.client.name ?? removingAuthor?.clientName ?? "";
  const removingNotes = removingGrant ? notesOf(removingGrant.grant) : (removingAuthor?.notes ?? 0);

  return (
    <>
      {question}
      <Section
        title={t`Address for AI assistants`}
        id={ids.address}
        description={t`To connect an assistant such as Claude to your mail, add this address in the assistant as a connector (an MCP server). It then sends you here to sign in and approve.`}
      >
        <TextField
          value={address}
          fullWidth
          size="small"
          slotProps={{
            htmlInput: { readOnly: true, dir: "ltr", "aria-labelledby": ids.address },
            input: {
              endAdornment: (
                <InputAdornment position="end">
                  <Tooltip title={pendingWrite ? t`Copying…` : copied ? t`Copied` : t`Copy`}>
                    <IconButton
                      aria-label={t`Copy the address`}
                      aria-disabled={pendingWrite || undefined}
                      onClick={copy}
                      edge="end"
                      // Not `disabled`, which would take the focus away: styled as disabled, so a click that does nothing is not a surprise.
                      sx={{ "&[aria-disabled='true']": { color: "action.disabled", cursor: "default" } }}
                    >
                      {copied ? <CheckIcon /> : <ContentCopyOutlinedIcon />}
                    </IconButton>
                  </Tooltip>
                </InputAdornment>
              ),
            },
          }}
        />
        <Typography role="status" variant="body2" color="text.secondary" sx={{ mt: 0.5, minHeight: 20 }}>
          {copied
            ? t`Copied to the clipboard.`
            : copyFailed
              ? t`Couldn't copy the address. Select it and copy it yourself.`
              : copyOutdated
                ? t`The address changed. Copy the new one.`
                : ""}
        </Typography>
      </Section>

      <Section title={t`Apps with access to your mail`} id={ids.apps}>
        {otherAccount && (
          <Alert severity="warning" sx={{ mb: 2, borderRadius: 2, overflowWrap: "anywhere" }}>
            <AlertTitle>
              <Trans>This is not the account that approved the app</Trans>
            </AlertTitle>
            {otherAccount.address ? (
              <Trans>
                The approval was for <bdi dir="ltr">{otherAccount.address}</bdi>, but you are signed in as <bdi dir="ltr">{me.username}</bdi>. The list below is
                only for <bdi dir="ltr">{me.username}</bdi>: to see whether the app has access, sign in as <bdi dir="ltr">{otherAccount.address}</bdi>.
              </Trans>
            ) : (
              <Trans>
                The approval was for another account than <bdi dir="ltr">{me.username}</bdi>, which you are signed in as. The list below is only for this
                account: to see whether the app has access, sign in as the account that approved it.
              </Trans>
            )}
            {/* Below the text, not beside it: a narrow alert would wrap the label letter by letter. */}
            <Box sx={{ mt: 1.5 }}>
              <Button color="inherit" variant="outlined" size="small" disabled={switching} onClick={switchAccount}>
                <Trans>Switch account</Trans>
              </Button>
            </Box>
          </Alert>
        )}
        {changedFrom !== null && (
          <Alert ref={changedRef} tabIndex={-1} severity="warning" sx={{ mb: 2, borderRadius: 2, overflowWrap: "anywhere" }}>
            <AlertTitle>
              <Trans>The signed-in account changed</Trans>
            </AlertTitle>
            {changedFrom !== me.accountId ? (
              <Trans>
                Nothing was removed. You are now signed in as <bdi dir="ltr">{me.username}</bdi>, and the list below is only for{" "}
                <bdi dir="ltr">{me.username}</bdi>.
              </Trans>
            ) : (
              <Trans>Nothing was removed. Another tab changed the account signed in to this browser. Check the list below before you try again.</Trans>
            )}
          </Alert>
        )}
        {shown.status === "loading" && <CircularProgress size={24} aria-label={t`Loading`} />}
        {shown.status === "error" && (
          <Alert
            severity="error"
            sx={{ borderRadius: 2 }}
            action={
              <Button
                color="inherit"
                size="small"
                onClick={() => {
                  strays.current = 0;
                  setLoad({ status: "loading" });
                  setAttempt((count) => count + 1);
                }}
              >
                <Trans>Try again</Trans>
              </Button>
            }
          >
            {i18n._(shown.message)}
          </Alert>
        )}
        {shown.status === "ready" && shown.grants.length === 0 && (
          <Typography color="text.secondary">
            <Trans>No app has access to your mail.</Trans>
          </Typography>
        )}
        {shown.status === "ready" && shown.grants.length > 0 && (
          <Box component="ul" aria-labelledby={ids.apps} sx={{ listStyle: "none", m: 0, p: 0, display: "flex", flexDirection: "column", gap: 1.25 }}>
            {shown.grants.map((grant) => {
              const name = grant.client.name;
              const publisher = publisherHost(grant.client);
              const connected = day.format(new Date(grant.createdAt * 1000));
              const used = grant.lastUsedAt ? moment.format(new Date(grant.lastUsedAt * 1000)) : null;
              return (
                <Box
                  component="li"
                  key={grant.id}
                  sx={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 1.5,
                    px: 2,
                    py: 1.5,
                    borderRadius: 3,
                    border: `1px solid ${theme.m3.outlineVariant}`,
                  }}
                >
                  <Box sx={{ flex: 1, minWidth: 220 }}>
                    <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 1 }}>
                      <Typography sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                        <bdi>{name}</bdi>
                      </Typography>
                      {publisher && (
                        <Typography variant="body2" color="text.secondary">
                          <Trans>
                            from <span dir="ltr">{publisher}</span>
                          </Trans>
                        </Typography>
                      )}
                      {publisher === null && (
                        <Tooltip describeChild title={t`The app chose this name itself; it does not prove who made it.`}>
                          <Chip size="small" variant="outlined" color="warning" label={t`Unverified name`} tabIndex={0} />
                        </Tooltip>
                      )}
                    </Box>
                    {grant.client.uri && (
                      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
                        <span dir="ltr">{grant.client.uri}</span>
                      </Typography>
                    )}
                    <Box component="ul" aria-label={t`What ${name} may do`} sx={{ listStyle: "none", m: 0, p: 0, my: 0.75, display: "flex", flexWrap: "wrap", gap: 0.75 }}>
                      {grant.scopes.map((scope) => {
                        const text = scopeText(scope);
                        return (
                          <li key={scope}>
                            <Chip size="small" variant="outlined" color={scope === SEND_SCOPE ? "warning" : "default"} label={text ? i18n._(text.short) : scope} />
                          </li>
                        );
                      })}
                    </Box>
                    <Typography variant="body2" color="text.secondary">
                      {used ? (
                        <Trans>
                          Connected {connected} · Last used {used}
                        </Trans>
                      ) : (
                        <Trans>Connected {connected} · Never used</Trans>
                      )}
                    </Typography>
                  </Box>
                  <Button
                    color="error"
                    variant="outlined"
                    size="small"
                    aria-label={t`Remove access for ${name}`}
                    onClick={() => {
                      setRemoveError(null);
                      setRemoving({ kind: "grant", grant, accountId: shown.accountId, removeNotes: false });
                    }}
                  >
                    <Trans>Remove access</Trans>
                  </Button>
                </Box>
              );
            })}
          </Box>
        )}
        <Typography ref={doneRef} tabIndex={-1} role="status" variant="body2" color="text.secondary" sx={{ mt: 1, minHeight: 20, "&:focus": { outline: "none" } }}>
          {announcement.text}
        </Typography>
      </Section>

      {shown.status === "ready" && shown.noteAuthors.length > 0 && (
        <Section
          title={t`Notes from disconnected apps`}
          id={ids.authors}
          description={t`These apps no longer have access, but notes they wrote are still in your AI folder.`}
        >
          <Box component="ul" aria-labelledby={ids.authors} sx={{ listStyle: "none", m: 0, p: 0, display: "flex", flexDirection: "column", gap: 1.25 }}>
            {shown.noteAuthors.map((author) => {
              const name = author.clientName;
              const count = author.notes;
              return (
                <Box
                  component="li"
                  key={author.clientId}
                  sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1.5, px: 2, py: 1.5, borderRadius: 3, border: `1px solid ${theme.m3.outlineVariant}` }}
                >
                  <Box sx={{ flex: 1, minWidth: 200 }}>
                    <Typography sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                      <bdi>{name}</bdi>
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {plural(count, { one: "# note", other: "# notes" })}
                    </Typography>
                  </Box>
                  <Button
                    color="error"
                    variant="outlined"
                    size="small"
                    aria-label={t`Delete the notes from ${name}`}
                    onClick={() => {
                      setRemoveError(null);
                      setRemoving({ kind: "notes", author, accountId: shown.accountId });
                    }}
                  >
                    <Trans>Delete notes</Trans>
                  </Button>
                </Box>
              );
            })}
          </Box>
        </Section>
      )}

      <ConfirmDialog
        open={removing !== null}
        title={removingAuthor ? t`Delete the notes from ${removingName}?` : t`Remove access for ${removingName}?`}
        confirmLabel={removingAuthor ? t`Delete notes` : t`Remove access`}
        danger
        busy={busy}
        onConfirm={() => void remove()}
        onClose={() => {
          if (!busy) setRemoving(null);
        }}
      >
        {removingAuthor
          ? t`All its notes in your AI folder are permanently deleted (${removingNotes} now). Those you also filed in another folder stay there.`
          : t`The app stops being able to use your mail at once. To use it again, you connect it again.`}
        {removingGrant && removingNotes > 0 && (
          <FormControlLabel
            sx={{ display: "flex", mt: 1.5 }}
            control={
              <Checkbox
                checked={removingGrant.removeNotes}
                disabled={busy}
                onChange={(event) => setRemoving((current) => (current?.kind === "grant" ? { ...current, removeNotes: event.target.checked } : current))}
              />
            }
            label={t`Also permanently delete all its notes in your AI folder (${removingNotes} now). Those you also filed in another folder stay there.`}
          />
        )}
        {removeError && (
          <Alert severity="error" sx={{ mt: 2, borderRadius: 2 }}>
            {i18n._(removeError)}
          </Alert>
        )}
      </ConfirmDialog>
    </>
  );
}
