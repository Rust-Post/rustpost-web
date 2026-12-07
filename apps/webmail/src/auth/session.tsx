import { isAuthRequired, type Me } from "@rustpost/jmap-client";
import { createContext, lazy, Suspense, use, useCallback, useEffect, useMemo, useState } from "react";
import { auth } from "../api.ts";
import { resetCryptoStores } from "../crypto/store.ts";
import { isAuthorizePath } from "../oauth/route.ts";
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
   */
  reload: (signal?: AbortSignal) => Promise<void>;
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
    // Unlocked keys and decrypted messages go with the session (crypto.md 7.4).
    resetCryptoStores();
    try {
      await auth.logout();
    } finally {
      setState({ status: "anonymous", expired: false });
    }
  }, []);
  const expire = useCallback(() => {
    resetCryptoStores();
    setState({ status: "anonymous", expired: true });
  }, []);

  const me = state.status === "signed-in" ? state.me : null;
  const accountId = me?.accountId ?? null;
  const reload = useCallback(
    async (signal?: AbortSignal) => {
      let fresh: Me;
      try {
        fresh = await auth.me(signal);
      } catch (error) {
        if (!isAuthRequired(error)) throw error;
        expire();
        return;
      }
      // Keys unlocked for one account must not stay for the next (crypto.md 7.4).
      if (accountId !== null && accountId !== fresh.accountId) resetCryptoStores();
      setState({ status: "signed-in", me: fresh });
    },
    [expire, accountId],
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
      <Suspense fallback={consent ? null : <ShellSkeleton />}>{consent ? <ConsentPage /> : <AppShell />}</Suspense>
    </SessionContext>
  );
}
