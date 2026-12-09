import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import CircularProgress from "@mui/material/CircularProgress";
import FormControlLabel from "@mui/material/FormControlLabel";
import Link from "@mui/material/Link";
import Typography from "@mui/material/Typography";
import { useTheme, type SxProps, type Theme } from "@mui/material/styles";
import { isAuthRequired, isOAuthRedirect, NetworkError, type OAuthClient, type OAuthConsent, type OAuthRedirect, type OAuthRequest } from "@rustpost/jmap-client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { oauth } from "../api.ts";
import { CardPage } from "../auth/CardPage.tsx";
import { isAccountChanged, isOAuthRefusal, isRefusedBeforeRecording, oauthErrorMessage } from "../auth/problems.ts";
import { useSession } from "../auth/session.tsx";
import { connectedAppsHref, type Approver } from "../settings/connected-apps/link.ts";
import { navigateTo, STILL_HERE_MS } from "./navigate.ts";
import { publisherHost } from "./client.ts";
import { authorizeRequest, isSafeRedirect, redirectTarget } from "./route.ts";
import { scopeText, SEND_SCOPE, tickedByDefault } from "./scopes.ts";

const INVALID_REQUEST = msg`This connection request is not valid. Go back to the app and try again.`;
const BAD_ANSWER = msg`The server answered in a way this page does not understand.`;

type State =
  | { status: "checking" }
  | { status: "consent"; consent: OAuthConsent }
  /**
   * The browser is on its way back to the app. `approvedBy` after an
   * approval: the page may stay open if the handoff fails, and then still
   * leads to where that account's grants can be checked.
   */
  | { status: "leaving"; approvedBy: Approver | null }
  /**
   * The server refused the request and has an error for the app to hear. The
   * page does not go there by itself: an app could otherwise use this server's
   * login page as a springboard to a page of its own.
   */
  | { status: "invalid"; redirect: string; target: string }
  /**
   * Nothing was created, and the page cannot go on. `retry` only for
   * failures that say nothing about the request itself.
   */
  | { status: "error"; message: MessageDescriptor; retry: boolean }
  /**
   * An approval was sent and its outcome is unknown: the answer was lost, the
   * server failed, or it answered with an address the page will not follow.
   * The server may have recorded a grant, so the page neither says that
   * nothing was shared nor offers to approve again (which would add a
   * second grant); it sends the user to where grants can be checked, for
   * the account that approved: Connected apps lists only the signed-in
   * account's grants, and another may be signed in by the time it opens.
   */
  | { status: "unconfirmed"; message: MessageDescriptor; approvedBy: Approver };

/** Why an approval's outcome is unknown, in words. */
function unconfirmedMessage(failure: unknown): MessageDescriptor {
  if (failure instanceof NetworkError) return msg`The connection was lost before the server confirmed your answer.`;
  return msg`The server had a problem before it confirmed your answer.`;
}

/**
 * Whether an answer has every field the consent form reads, with the type it
 * reads it as. Takes any value and never throws: see checkedState.
 */
function isConsent(answer: unknown): answer is OAuthConsent {
  if (typeof answer !== "object" || answer === null) return false;
  const consent = answer as Partial<OAuthConsent>;
  const client = consent.client as Partial<OAuthClient> | null | undefined;
  return (
    typeof client === "object" &&
    client !== null &&
    typeof client.name === "string" &&
    typeof client.redirectHost === "string" &&
    // The form trims it; anything but a string or nothing would throw while rendering.
    (client.uri === undefined || client.uri === null || typeof client.uri === "string") &&
    Array.isArray(consent.scopes) &&
    consent.scopes.length > 0 &&
    consent.scopes.every((scope) => typeof scope === "string")
  );
}

/**
 * What the page shows for a check's answer. Total over any value: it runs in
 * the success handler of a promise, where a throw would reach no rejection
 * handler and leave the page on "Checking the request…" for good.
 */
function checkedState(answer: unknown): State {
  if (isOAuthRedirect(answer)) {
    const target = redirectTarget(answer.redirect);
    return target === null ? { status: "error", message: BAD_ANSWER, retry: false } : { status: "invalid", redirect: answer.redirect, target };
  }
  if (isConsent(answer)) return { status: "consent", consent: answer };
  return { status: "error", message: BAD_ANSWER, retry: false };
}

/** The client's site as a link only when it is plainly an https address; anything else stays text. */
function httpsUrl(uri: string): string | null {
  try {
    const url = new URL(uri);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * An account as the consent page showed it: its name and, apart, its address;
 * the address alone when the account has no name. The pair is a message of
 * its own, so that a language can order and punctuate it its own way.
 */
function AccountName({ account }: { account: Approver }) {
  const name = account.displayName.trim();
  const address = account.username;
  return name ? (
    <Trans comment="An account's display name, then its mail address">
      <bdi>{name}</bdi> (<bdi dir="ltr">{address}</bdi>)
    </Trans>
  ) : (
    <bdi dir="ltr">{address}</bdi>
  );
}

/** The page's heading; it takes the focus when the page settles. */
function Heading({ ref, children }: { ref: React.Ref<HTMLHeadingElement>; children: ReactNode }) {
  return (
    <Typography ref={ref} tabIndex={-1} variant="h1" sx={{ fontSize: 26, mb: 1.5, outline: "none", overflowWrap: "anywhere" }}>
      {children}
    </Typography>
  );
}

/**
 * The consent page of the OAuth authorization endpoint (docs/mcp.md 6.2).
 * The server validates the request and issues the code; this page shows the
 * request to the signed-in user and reports the decision. It never handles a
 * credential, and every string about the client is shown as untrusted text.
 */
export default function ConsentPage() {
  const { i18n } = useLingui();
  const { expire, reload } = useSession();
  // Read once: what the user is shown and what is decided are the same request.
  const [request] = useState(() => authorizeRequest(window.location.search));
  const [state, setState] = useState<State>(() => (request ? { status: "checking" } : { status: "error", message: INVALID_REQUEST, retry: false }));
  const [attempt, setAttempt] = useState(0);
  /** A decision was refused because another tab signed in someone else: ask who is signed in before checking again. */
  const [accountChanged, setAccountChanged] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  /**
   * Returns to the app, or stops if the answer is not an address to return
   * to. After an approval (`approvedBy`) that answer came with a grant, so it
   * is not an error that shared nothing.
   */
  const leave = (redirect: unknown, approvedBy: Approver | null = null) => {
    if (!isSafeRedirect(redirect)) {
      setState(approvedBy ? { status: "unconfirmed", message: BAD_ANSWER, approvedBy } : { status: "error", message: BAD_ANSWER, retry: false });
      return;
    }
    setState({ status: "leaving", approvedBy });
    navigateTo(redirect);
  };
  const fail = (error: unknown) => {
    // A reason to ask who is signed in (controller.ts, rule 8): the login page takes this page's place if the
    // session ended. If it did not, the request failed, and the page says so.
    if (isAuthRequired(error)) expire();
    setState({ status: "error", message: oauthErrorMessage(error), retry: !isOAuthRefusal(error) });
  };
  const recheck = () => {
    setState({ status: "checking" });
    setAttempt((count) => count + 1);
  };
  const handlers = useRef({ leave, fail, reload, accountChanged });
  useEffect(() => {
    handlers.current = { leave, fail, reload, accountChanged };
  });

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const check = async () => {
      // The consent must name the account the decision will be checked against.
      if (handlers.current.accountChanged) await handlers.current.reload(controller.signal);
      return oauth.authorizeCheck(request, controller.signal);
    };
    check().then(
      (answer: unknown) => {
        if (!controller.signal.aborted) setState(checkedState(answer));
      },
      (error: unknown) => {
        if (!controller.signal.aborted) handlers.current.fail(error);
      },
    );
    return () => controller.abort();
  }, [request, attempt]);

  // Screen readers start at what the page is about; keyboards start above the choices, not on "Allow".
  const status = state.status;
  useEffect(() => {
    if (status === "consent" || status === "error" || status === "invalid" || status === "unconfirmed") headingRef.current?.focus();
  }, [status]);

  if (state.status === "consent" && request) {
    return (
      <CardPage maxWidth={520}>
        <ConsentForm
          consent={state.consent}
          request={request}
          headingRef={headingRef}
          accountChanged={accountChanged}
          onRedirect={leave}
          onRefused={fail}
          onAccountChanged={() => {
            setAccountChanged(true);
            recheck();
          }}
          onUnconfirmed={(failure, approvedBy) => setState({ status: "unconfirmed", message: unconfirmedMessage(failure), approvedBy })}
        />
      </CardPage>
    );
  }
  if (state.status === "unconfirmed") {
    return (
      <CardPage maxWidth={520}>
        <Heading ref={headingRef}>
          <Trans>The app may have access to your mail</Trans>
        </Heading>
        <Alert severity="warning" sx={{ mb: 2, borderRadius: 2 }}>
          {i18n._(state.message)}
        </Alert>
        <Typography color="text.secondary" sx={{ mb: 1.5, overflowWrap: "anywhere" }}>
          {/* Said the same for every cause: the page may have heard back with an address it would not follow. */}
          <Trans>
            The server may have recorded your approval, so the app could already have access to the mail of <AccountName account={state.approvedBy} />. Check
            Connected apps while signed in as that account: if the app is listed there and you do not want it to have access, remove it.
          </Trans>
        </Typography>
        <Typography color="text.secondary">
          <Trans>To connect the app, start again from the app.</Trans>
        </Typography>
        <ConnectedAppsButton approvedBy={state.approvedBy} variant="contained" sx={{ mt: 3 }} />
      </CardPage>
    );
  }
  if (state.status === "invalid") {
    const { redirect, target } = state;
    return (
      <CardPage maxWidth={520}>
        <Heading ref={headingRef}>
          <Trans>This app's request is not valid</Trans>
        </Heading>
        <Alert severity="error" sx={{ mb: 2, borderRadius: 2 }}>
          <Trans>The app asked for access in a way this server does not accept. Nothing was shared with the app.</Trans>
        </Alert>
        <Typography color="text.secondary">
          <Trans>You can close this page. If you came from the app, you can also go back to it so it can tell you what went wrong.</Trans>
        </Typography>
        <Box component="dl" sx={{ m: 0, mt: 2 }}>
          <Fact term={<Trans>You would return to</Trans>}>
            <span dir="ltr">{target}</span>
          </Fact>
        </Box>
        <Button variant="outlined" sx={{ mt: 3, maxWidth: "100%", overflowWrap: "anywhere" }} onClick={() => leave(redirect)}>
          {/* One box: the button is a flex container and would drop the space before the host. */}
          <span>
            <Trans>
              Return to <bdi dir="ltr">{target}</bdi>
            </Trans>
          </span>
        </Button>
      </CardPage>
    );
  }
  if (state.status === "error") {
    return (
      <CardPage maxWidth={520}>
        <Heading ref={headingRef}>
          <Trans>This app can't be connected</Trans>
        </Heading>
        <Alert severity="error" sx={{ mb: 2, borderRadius: 2 }}>
          {i18n._(state.message)}
        </Alert>
        <Typography color="text.secondary">
          <Trans>Nothing was shared with the app. You can close this page.</Trans>
        </Typography>
        {state.retry && (
          <Button variant="outlined" sx={{ mt: 3 }} onClick={recheck}>
            <Trans>Try again</Trans>
          </Button>
        )}
      </CardPage>
    );
  }
  if (state.status === "leaving" && state.approvedBy) {
    return (
      <CardPage maxWidth={520}>
        <LeavingAfterApproval approvedBy={state.approvedBy} />
      </CardPage>
    );
  }
  return (
    <CardPage maxWidth={520}>
      <Box role="status" sx={{ display: "flex", alignItems: "center", gap: 2, minHeight: 96 }}>
        <CircularProgress size={24} aria-hidden />
        <Typography color="text.secondary">
          {state.status === "leaving" ? <Trans>Returning to the app… You can close this page if nothing happens.</Trans> : <Trans>Checking the request…</Trans>}
        </Typography>
      </Box>
    </CardPage>
  );
}

/**
 * After an approval, while the browser goes back to the app. A redirect that
 * passed the page's check can still go nowhere (an app scheme the browser has
 * no handler for), and a grant may exist either way (the page does not read
 * the redirect, which may also carry an error the server found on its second
 * validation): if the page is still here after a while, it says so and leads
 * to where a grant can be removed, claiming neither that the app received
 * anything nor that a grant exists.
 */
function LeavingAfterApproval({ approvedBy }: { approvedBy: Approver }) {
  const [stillHere, setStillHere] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setStillHere(true), STILL_HERE_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <>
      <Box role="status" sx={{ display: "flex", alignItems: "center", gap: 2, minHeight: 96 }}>
        {!stillHere && <CircularProgress size={24} aria-hidden />}
        <Typography color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
          {stillHere ? (
            <Trans>
              If the app did not open, it may not have received your answer, and your approval may still have been recorded for{" "}
              <AccountName account={approvedBy} />. To check, or to remove the app's access, open Connected apps while signed in as that account.
            </Trans>
          ) : (
            <Trans>Returning to the app…</Trans>
          )}
        </Typography>
      </Box>
      {stillHere && <ConnectedAppsButton approvedBy={approvedBy} variant="outlined" sx={{ mt: 2 }} />}
    </>
  );
}

/**
 * The way to Connected apps for the account that approved. Without a link the
 * page can read the account back from (link.ts), there is no button: a link
 * that lost the account would show whoever is signed in their own list, with
 * no warning that it is not the approving account's. The text around it
 * still names the account to check.
 */
function ConnectedAppsButton({ approvedBy, variant, sx }: { approvedBy: Approver; variant: "contained" | "outlined"; sx: SxProps<Theme> }) {
  const href = connectedAppsHref({ accountId: approvedBy.accountId, address: approvedBy.username });
  if (href === null) return null;
  return (
    <Button variant={variant} href={href} sx={sx}>
      <Trans>Open Connected apps</Trans>
    </Button>
  );
}

/** A row of the request's facts: a term and the value the server reported. */
function Fact({ term, children }: { term: ReactNode; children: ReactNode }) {
  return (
    <Box sx={{ display: "flex", flexWrap: "wrap", columnGap: 1.5, py: 0.5 }}>
      <Typography component="dt" variant="body2" color="text.secondary" sx={{ minWidth: 132 }}>
        {term}
      </Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, flex: 1, minWidth: 0, overflowWrap: "anywhere", fontWeight: 600 }}>
        {children}
      </Typography>
    </Box>
  );
}

function ConsentForm({
  consent,
  request,
  headingRef,
  accountChanged,
  onRedirect,
  onRefused,
  onAccountChanged,
  onUnconfirmed,
}: {
  consent: OAuthConsent;
  request: OAuthRequest;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  /** This consent replaces one shown for an account another tab signed out. */
  accountChanged: boolean;
  /** `approvedBy` is the account an approval was sent for, null for a denial. */
  onRedirect: (redirect: unknown, approvedBy: Approver | null) => void;
  /** The session ended, or the server refused the request itself. */
  onRefused: (error: unknown) => void;
  /** The server refused the decision: the account shown is no longer the one signed in. */
  onAccountChanged: () => void;
  /** An approval for `approvedBy` may or may not have been recorded. */
  onUnconfirmed: (error: unknown, approvedBy: Approver) => void;
}) {
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const { me, signOut } = useSession();
  const { client, scopes } = consent;
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(scopes.filter(tickedByDefault)));
  const [busy, setBusy] = useState<"allow" | "deny" | "switch" | null>(null);
  /** A decision that failed and created nothing; `denied` when it was a denial. */
  const [error, setError] = useState<{ message: MessageDescriptor; denied: boolean } | null>(null);
  const ids = { scopes: useId(), hint: useId(), send: useId() };

  const name = client.name.trim();
  // The name is the app's own claim: isolate it so it cannot reorder the text around it.
  const app = name ? <bdi>{name}</bdi> : <Trans>An unnamed app</Trans>;
  const publisher = publisherHost(client);
  const site = client.uri?.trim() || null;
  const siteLink = site ? httpsUrl(site) : null;
  const granted = scopes.filter((scope) => ticked.has(scope));
  const others = scopes.filter((scope) => scope !== SEND_SCOPE);
  const asksToSend = scopes.includes(SEND_SCOPE);

  const decide = async (approve: boolean) => {
    if (busy || (approve && granted.length === 0)) return;
    setBusy(approve ? "allow" : "deny");
    setError(null);
    // The account shown: it binds the decision, and it is the one to check for the grant afterwards.
    const account = me;
    let answer: OAuthRedirect;
    try {
      // The cookie may belong to another sign-in by now; the server refuses then.
      answer = await oauth.authorizeDecide(request, account.accountId, approve ? { approve: true, scopes: granted } : { approve: false });
    } catch (failure) {
      if (isAccountChanged(failure)) onAccountChanged();
      // Before the session check: a bare 401 from something in between only looks like
      // auth.required, and after it the login page would lead back to Allow.
      // Only a denial is safe to send again whatever became of it: it never creates anything.
      else if (approve && !isRefusedBeforeRecording(failure)) onUnconfirmed(failure, account);
      else if (isAuthRequired(failure) || isOAuthRefusal(failure)) onRefused(failure);
      else {
        setError({ message: oauthErrorMessage(failure), denied: !approve });
        setBusy(null);
      }
      return;
    }
    onRedirect(answer?.redirect, approve ? account : null);
  };

  const switchAccount = () => {
    if (busy) return;
    setBusy("switch");
    // The login page then shows on this same URL, and consent again after it.
    void signOut();
  };

  const toggle = (scope: string, checked: boolean) =>
    setTicked((current) => {
      const next = new Set(current);
      if (checked) next.add(scope);
      else next.delete(scope);
      return next;
    });

  const scopeRow = (scope: string, describedBy?: string) => {
    const text = scopeText(scope);
    return (
      <FormControlLabel
        key={scope}
        sx={{ alignItems: "flex-start", m: 0, py: 0.5, display: "flex" }}
        control={
          <Checkbox
            checked={ticked.has(scope)}
            disabled={busy !== null}
            onChange={(event) => toggle(scope, event.target.checked)}
            sx={{ mt: -0.75, marginInlineStart: -1.25 }}
            slotProps={{ input: { "aria-describedby": describedBy } }}
          />
        }
        label={
          text ? (
            <>
              <Typography component="span" sx={{ display: "block", fontWeight: 600 }}>
                {i18n._(text.label)}
              </Typography>
              <Typography component="span" variant="body2" color="text.secondary" sx={{ display: "block" }}>
                {i18n._(text.description)}
              </Typography>
            </>
          ) : (
            // A scope this webmail does not know yet: its name as the server sent it.
            <>
              <Typography component="span" dir="ltr" sx={{ display: "block", fontFamily: "monospace", overflowWrap: "anywhere" }}>
                {scope}
              </Typography>
              <Typography component="span" variant="body2" color="text.secondary" sx={{ display: "block" }}>
                <Trans>This webmail has no description for this permission.</Trans>
              </Typography>
            </>
          )
        }
      />
    );
  };

  return (
    <Box aria-busy={busy !== null}>
      <Heading ref={headingRef}>
        <Trans>Let {app} use your mail?</Trans>
      </Heading>
      {accountChanged && (
        <Alert severity="info" sx={{ mb: 2, borderRadius: 2 }}>
          <AlertTitle>
            <Trans>The signed-in account changed in another tab</Trans>
          </AlertTitle>
          <Trans>Nothing was shared. This page now shows the account signed in to this browser; check it before you decide.</Trans>
        </Alert>
      )}
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        <Trans>An app is asking for access to your mailbox on this server. Check who is asking before you decide.</Trans>
      </Typography>

      <Box component="dl" sx={{ m: 0, mb: 2 }}>
        <Fact term={t`Calls itself`}>{app}</Fact>
        {publisher && (
          <Fact term={t`Published by`}>
            <span dir="ltr">{publisher}</span>{" "}
            <Typography component="span" variant="body2" color="text.secondary">
              <Trans>(verified)</Trans>
            </Typography>
          </Fact>
        )}
        {site && (
          <Fact term={t`Its website`}>
            {siteLink ? (
              <Link href={siteLink} target="_blank" rel="noopener noreferrer" dir="ltr">
                {site}
              </Link>
            ) : (
              <span dir="ltr">{site}</span>
            )}
          </Fact>
        )}
        <Fact term={t`You will return to`}>
          <span dir="ltr">{client.redirectHost}</span>
        </Fact>
      </Box>

      {client.loopback && (
        <Alert severity="error" icon={<WarningAmberIcon fontSize="inherit" />} sx={{ mb: 2, borderRadius: 2 }}>
          <AlertTitle>
            <Trans>This request comes from a program on this computer</Trans>
          </AlertTitle>
          <Trans>
            Any program on this computer can send this request and use any name, and the access goes to whichever program is listening. Allow it only if you
            started connecting an app yourself, just now.
          </Trans>
        </Alert>
      )}
      {publisher === null && (
        <Alert severity="warning" sx={{ mb: 2, borderRadius: 2 }}>
          <AlertTitle>
            <Trans>The name of this app is not verified</Trans>
          </AlertTitle>
          <Trans>The app chose this name itself and nobody vouches for it, so it does not prove who made it. Decide by the address you will return to, and allow it only if you started this connection.</Trans>
        </Alert>
      )}

      <Box
        sx={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 1,
          mb: 2.5,
          px: 2,
          py: 1.25,
          borderRadius: 3,
          backgroundColor: c.surfaceContainer,
        }}
      >
        <Box sx={{ flex: 1, minWidth: 180 }}>
          <Typography variant="body2" color="text.secondary">
            <Trans>Signed in as</Trans>
          </Typography>
          <Typography sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>{me.displayName || me.username}</Typography>
          {me.displayName && (
            <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
              <span dir="ltr">{me.username}</span>
            </Typography>
          )}
        </Box>
        <Button size="small" onClick={switchAccount} disabled={busy !== null}>
          <Trans>Use another account</Trans>
        </Button>
      </Box>

      <Box component="fieldset" aria-describedby={granted.length === 0 ? ids.hint : undefined} sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}>
        <Typography component="legend" id={ids.scopes} variant="subtitle2" sx={{ p: 0, mb: 0.5 }}>
          <Trans>What the app may do</Trans>
        </Typography>
        {others.map((scope) => scopeRow(scope))}
        {asksToSend && (
          <Box sx={{ mt: 1.5, px: 1.5, pt: 0.5, pb: 1.25, borderRadius: 3, border: `1px solid ${theme.palette.warning.main}` }}>
            {scopeRow(SEND_SCOPE, ids.send)}
            <Typography id={ids.send} variant="body2" sx={{ display: "flex", gap: 1, mt: 0.5 }}>
              <WarningAmberIcon fontSize="small" color="warning" aria-hidden />
              <span>
                <Trans>Off unless you tick it. What the app sends goes out under your name, and a sent message cannot be taken back.</Trans>
              </span>
            </Typography>
          </Box>
        )}
      </Box>

      <Typography variant="body2" color="text.secondary" sx={{ mt: 2.5 }}>
        <Trans>
          If you allow, the content of your messages is shared with the app. You can remove its access at any time in Settings → Connected apps.
        </Trans>
      </Typography>

      {error && (
        <Alert severity="error" sx={{ mt: 2, borderRadius: 2 }}>
          {i18n._(error.message)}
          {error.denied && (
            <>
              {" "}
              <Trans>Denying never shares anything, so nothing was shared with the app.</Trans>
            </>
          )}
        </Alert>
      )}
      <Typography id={ids.hint} variant="body2" color="text.secondary" sx={{ mt: 2, minHeight: 20 }}>
        {granted.length === 0 ? t`Tick at least one permission to allow.` : ""}
      </Typography>
      <Box sx={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 1.5, mt: 1 }}>
        <Button
          variant="outlined"
          size="large"
          disabled={busy !== null}
          onClick={() => void decide(false)}
          startIcon={busy === "deny" ? <CircularProgress size={18} color="inherit" /> : null}
          sx={{ minWidth: 120 }}
        >
          <Trans>Deny</Trans>
        </Button>
        <Button
          variant="contained"
          size="large"
          disabled={busy !== null || granted.length === 0}
          aria-describedby={granted.length === 0 ? ids.hint : undefined}
          onClick={() => void decide(true)}
          startIcon={busy === "allow" ? <CircularProgress size={18} color="inherit" /> : null}
          sx={{ minWidth: 120 }}
        >
          <Trans>Allow</Trans>
        </Button>
      </Box>
    </Box>
  );
}
