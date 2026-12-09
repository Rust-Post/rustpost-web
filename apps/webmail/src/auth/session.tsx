import { isAuthRequired, type Me } from "@rustpost/jmap-client";
import { createContext, lazy, Suspense, use, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { auth, jmap } from "../api.ts";
import { resetCryptoStores } from "../crypto/store.ts";
import { isAuthorizePath } from "../oauth/route.ts";
import type { Handoff } from "../settings/connected-apps/handoff.ts";
import { resetJmapSession } from "../settings/session.ts";
import { SessionController, type Reloaded, type Shell } from "./controller.ts";
import { LoginPage } from "./LoginPage.tsx";
import { ShellSkeleton } from "../shell/ShellSkeleton.tsx";

const AppShell = lazy(() => import("../shell/AppShell.tsx"));
const ConsentPage = lazy(() => import("../oauth/ConsentPage.tsx"));

interface SessionValue {
  me: Me;
  /** The mailbox shell on screen, built for `me` (controller.ts). */
  shell: Shell;
  signOut: () => Promise<void>;
  /**
   * Call when any request answers `auth.required`. It ends the session only
   * while this shell is the current one: a request of a shell replaced since
   * answers for nothing (controller.ts, rule 8).
   */
  expire: () => void;
  /**
   * Asks the server who is signed in now: the cookie is shared by the tabs,
   * and another one may have signed in as someone else. Fails like `auth.me`,
   * except that `auth.required` ends the session.
   *
   * "changed" when another account is signed in now. The mailbox shell is
   * then built anew for it, since its stores hold the account before, and
   * whatever was open in it is gone: `back`, a link the shell reads when it
   * starts (settingsHref), says what the new one opens, and `handoff` waits
   * in the new shell for its first Connected apps page (handoff.ts). `from`
   * is the caller's shell, when it belongs to one. "stale"
   * when the answer was not used: the request was given up, or the session
   * or the shell that asked is gone (controller.ts, rule 3).
   */
  reload: (signal?: AbortSignal, back?: string, handoff?: Handoff, from?: Shell) => Promise<Reloaded>;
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

export function AuthGate() {
  // The OAuth authorization endpoint is this app at another path (docs/mcp.md 2):
  // the same sign-in, then the consent page in place of the mailbox.
  const [consent] = useState(() => isAuthorizePath(window.location.pathname));
  const [controller] = useState(
    () =>
      new SessionController({
        me: (signal) => auth.me(signal),
        logout: () => auth.logout(),
        forgetAccount,
        // Before the new shell starts, which reads the link once (AppShell).
        openLink: (back) => {
          if (!consent) window.history.replaceState(window.history.state, "", back);
        },
      }),
  );
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  useEffect(() => {
    const abort = new AbortController();
    void controller.load(abort.signal);
    return () => abort.abort();
  }, [controller]);

  const signOut = useCallback(() => controller.signOut(), [controller]);
  const reload = useCallback(
    (signal?: AbortSignal, back?: string, handoff?: Handoff, from?: Shell) => controller.reload(signal, back, handoff, from),
    [controller],
  );
  const signedIn = state.status === "signed-in" ? state : null;
  // `expire` is bound to the shell: a component keeps the one of the shell it was rendered in, after that shell was replaced.
  // One per shell, not per answer: a read that confirms the same account must not restart what depends on it.
  const shell = signedIn?.shell ?? null;
  const expire = useMemo(() => (shell ? () => controller.expire(shell) : null), [controller, shell]);
  const value = useMemo(
    () => (signedIn && expire ? { me: signedIn.me, shell: signedIn.shell, signOut, expire, reload } : null),
    [signedIn, signOut, expire, reload],
  );

  if (state.status === "loading") return <ShellSkeleton />;
  if (state.status === "anonymous" || !value) {
    return (
      <LoginPage
        expired={state.status === "anonymous" && state.expired}
        onSignedIn={(me) => controller.signedIn(me)}
      />
    );
  }
  return (
    <SessionContext value={value}>
      {/* One shell for one account: its stores (mail, calendar, contacts) are made for the account they start with. */}
      <Suspense fallback={consent ? null : <ShellSkeleton />}>{consent ? <ConsentPage /> : <AppShell key={value.shell.id} />}</Suspense>
    </SessionContext>
  );
}
