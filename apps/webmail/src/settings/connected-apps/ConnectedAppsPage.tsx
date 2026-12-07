import type { MessageDescriptor } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import CheckIcon from "@mui/icons-material/Check";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { NetworkError, type OAuthGrant } from "@rustpost/jmap-client";
import { msg } from "@lingui/core/macro";
import { useEffect, useId, useRef, useState } from "react";
import { oauth } from "../../api.ts";
import { requestErrorMessage } from "../../auth/problems.ts";
import { useAuthLost, useSession } from "../../auth/session.tsx";
import { intlLocale, useLocale } from "../../i18n/i18n.tsx";
import { ConfirmDialog } from "../../mail/Dialogs.tsx";
import { publisherHost } from "../../oauth/client.ts";
import { scopeText, SEND_SCOPE } from "../../oauth/scopes.ts";
import type { SettingsPageProps } from "../pages.ts";
import { Section } from "../Section.tsx";
import { COPY_WAIT_MS } from "./copy.ts";
import { connectedAppsHref, expectedAccount } from "./link.ts";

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

/** What the list shows for the server's answer; total over any value, like the consent page's check. */
function loaded(answer: unknown): Load {
  return Array.isArray(answer) && answer.every(isGrant) ? { status: "ready", grants: answer } : { status: "error", message: BAD_ANSWER };
}

type Load = { status: "loading" } | { status: "ready"; grants: OAuthGrant[] } | { status: "error"; message: MessageDescriptor };

/** Settings, "Connected apps": the MCP address to give an assistant and the apps that hold access (docs/mcp.md 6.3). */
export default function ConnectedAppsPage({ params }: Pick<SettingsPageProps, "params">) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const { locale } = useLocale();
  const { me, signOut } = useSession();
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
    setSwitching(true);
    // The shell reads the link again after the next sign-in, and checks the account again.
    // `otherAccount` was read from a link, so it makes one again; were it not to, the link stays as it is.
    const back = connectedAppsHref(otherAccount);
    if (back !== null) window.history.replaceState(window.history.state, "", back);
    void signOut();
  };
  const ids = { address: useId(), apps: useId() };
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
  const [removing, setRemoving] = useState<OAuthGrant | null>(null);
  const [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState<MessageDescriptor | null>(null);
  const [announcement, setAnnouncement] = useState("");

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

  useEffect(() => {
    const controller = new AbortController();
    oauth.listGrants(controller.signal).then(
      (answer: unknown) => {
        if (!controller.signal.aborted) setLoad(loaded(answer));
      },
      (error: unknown) => {
        if (controller.signal.aborted || authLost(error)) return;
        setLoad({ status: "error", message: failureMessage(error) });
      },
    );
    return () => controller.abort();
  }, [attempt, authLost]);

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
    const grant = removing;
    if (!grant || busy) return;
    setBusy(true);
    setRemoveError(null);
    try {
      await oauth.deleteGrant(grant.id);
      setLoad((current) => (current.status === "ready" ? { status: "ready", grants: current.grants.filter((candidate) => candidate.id !== grant.id) } : current));
      const name = grant.client.name;
      setAnnouncement(t`Access removed for ${name}.`);
      setRemoving(null);
    } catch (error) {
      if (!authLost(error)) setRemoveError(failureMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const removingName = removing?.client.name ?? "";

  return (
    <>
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
        {load.status === "loading" && <CircularProgress size={24} aria-label={t`Loading`} />}
        {load.status === "error" && (
          <Alert
            severity="error"
            sx={{ borderRadius: 2 }}
            action={
              <Button
                color="inherit"
                size="small"
                onClick={() => {
                  setLoad({ status: "loading" });
                  setAttempt((count) => count + 1);
                }}
              >
                <Trans>Try again</Trans>
              </Button>
            }
          >
            {i18n._(load.message)}
          </Alert>
        )}
        {load.status === "ready" && load.grants.length === 0 && (
          <Typography color="text.secondary">
            <Trans>No app has access to your mail.</Trans>
          </Typography>
        )}
        {load.status === "ready" && load.grants.length > 0 && (
          <Box component="ul" aria-labelledby={ids.apps} sx={{ listStyle: "none", m: 0, p: 0, display: "flex", flexDirection: "column", gap: 1.25 }}>
            {load.grants.map((grant) => {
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
                      setRemoving(grant);
                    }}
                  >
                    <Trans>Remove access</Trans>
                  </Button>
                </Box>
              );
            })}
          </Box>
        )}
        <Typography role="status" variant="body2" color="text.secondary" sx={{ mt: 1, minHeight: 20 }}>
          {announcement}
        </Typography>
      </Section>

      <ConfirmDialog
        open={removing !== null}
        title={t`Remove access for ${removingName}?`}
        confirmLabel={t`Remove access`}
        danger
        busy={busy}
        onConfirm={() => void remove()}
        onClose={() => {
          if (!busy) setRemoving(null);
        }}
      >
        {t`The app stops being able to use your mail at once. To use it again, you connect it again.`}
        {removeError && (
          <Alert severity="error" sx={{ mt: 2, borderRadius: 2 }}>
            {i18n._(removeError)}
          </Alert>
        )}
      </ConfirmDialog>
    </>
  );
}
