import { isAuthRequired, type Me } from "@rustpost/jmap-client";
import { createContext, lazy, Suspense, use, useCallback, useEffect, useMemo, useState } from "react";
import { auth, jmap } from "../api.ts";
import { resetCryptoStores } from "../crypto/store.ts";
import { isAuthorizePath } from "../oauth/route.ts";
import { settleRefusedRemoval } from "../settings/connected-apps/refusal.ts";
import { resetJmapSession } from "../settings/session.ts";
import { LoginPage } from "./LoginPage.tsx";
import { ShellSkeleton } from "../shell/ShellSkeleton.tsx";

const AppShell = lazy(() => import("../shell/AppShell.tsx"));
const ConsentPage = lazy(() => import("../oauth/ConsentPage.tsx"));

interface SessionValue {
  me: Me;
  signOut: () => Promise<void>;
  /** Call when any request answers `auth.required`. */
  expire: () => void;
  /**
   * Asks the server who is signed in now: the cookie is shared by the tabs,
   * and another one may have signed in as someone else. Fails like `auth.me`,
   * except that `auth.required` ends the session.
   *
   * Resolves true when another account is signed in now. The mailbox shell is
   * then built anew for it, since its stores hold the account before, and
   * whatever was open in it is gone: `back`, a link the shell reads when it
   * starts (settingsHref), says what the new one opens.
   */
  reload: (signal?: AbortSignal, back?: string) => Promise<boolean>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = use(SessionContext);
  if (!value) throw new Error("useSession outside AuthGate");
  return value;
}

/** Reports an error and returns true if it means the session is gone. */
export function useAuthLost(): (error: unknown) => boolean {
  const { expire } = useSession();
  return useCallback(
    (error: unknown) => {
      if (isAuthRequired(error)) {
        expire();
        return true;
      }
      return false;
    },
    [expire],
  );
}

/**
 * Forgets what was kept for the account signed in until now, so that the
 * next one starts with nothing of it: unlocked keys and decrypted messages
 * (crypto.md 7.4), and the JMAP session, which names the account's ids.
 */
function forgetAccount(): void {
  resetCryptoStores();
  jmap.forgetSession();
  resetJmapSession();
}

/**
 * The session is over: besides the account, forgets what waited for a page
 * of this session to say (refusal.ts), which is not for whoever signs in next.
 */
function endSession(): void {
  forgetAccount();
  settleRefusedRemoval();
}

type State =
  | { status: "loading" }
  | { status: "anonymous"; expired: boolean }
  | { status: "signed-in"; me: Me };

export function AuthGate() {
  // The OAuth authorization endpoint is this app at another path (docs/mcp.md 2):
  // the same sign-in, then the consent page in place of the mailbox.
  const [consent] = useState(() => isAuthorizePath(window.location.pathname));
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    auth
      .me(controller.signal)
      .then((me) => setState({ status: "signed-in", me }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ status: "anonymous", expired: false });
        void error;
      });
    return () => controller.abort();
  }, []);

  const signOut = useCallback(async () => {
    endSession();
    try {
      await auth.logout();
    } finally {
      // Again: until the answer the shell was still there with a cookie that
      // worked, and whatever it asked for meanwhile is the account's too.
      endSession();
      setState({ status: "anonymous", expired: false });
    }
  }, []);
  const expire = useCallback(() => {
    endSession();
    setState({ status: "anonymous", expired: true });
  }, []);

  const me = state.status === "signed-in" ? state.me : null;
  const accountId = me?.accountId ?? null;
  const reload = useCallback(
    async (signal?: AbortSignal, back?: string) => {
      let fresh: Me;
      try {
        fresh = await auth.me(signal);
      } catch (error) {
        if (!isAuthRequired(error)) throw error;
        expire();
        return false;
      }
      const changed = accountId !== null && accountId !== fresh.accountId;
      if (changed) {
        forgetAccount();
        // Before the new shell starts, which reads the link once (AppShell).
        if (back !== undefined && !consent) window.history.replaceState(window.history.state, "", back);
      }
      setState({ status: "signed-in", me: fresh });
      return changed;
    },
    [expire, accountId, consent],
  );
  const value = useMemo(() => (me ? { me, signOut, expire, reload } : null), [me, signOut, expire, reload]);

  if (state.status === "loading") return <ShellSkeleton />;
  if (state.status === "anonymous" || !value) {
    return (
      <LoginPage
        expired={state.status === "anonymous" && state.expired}
        onSignedIn={(signedIn) => setState({ status: "signed-in", me: signedIn })}
      />
    );
  }
  return (
    <SessionContext value={value}>
      {/* One shell for one account: its stores (mail, calendar, contacts) are made for the account they start with. */}
      <Suspense fallback={consent ? null : <ShellSkeleton />}>{consent ? <ConsentPage /> : <AppShell key={value.me.accountId} />}</Suspense>
    </SessionContext>
  );
}
