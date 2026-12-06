import { isAuthRequired, ProblemError, type Me } from "@rustpost/jmap-client";
import { createContext, lazy, Suspense, use, useCallback, useEffect, useMemo, useState } from "react";
import { adminApi, auth } from "../api/admin.ts";
import type { AdminMe } from "../api/types.ts";
import { permissions, type Permissions } from "../roles.ts";
import { navigate } from "../router.tsx";
import { Loading } from "../shell/Loading.tsx";
import { LoginPage } from "./LoginPage.tsx";
import { NotAuthorized } from "./NotAuthorized.tsx";

const AppShell = lazy(() => import("../shell/AppShell.tsx"));

interface SessionValue {
  me: AdminMe;
  can: Permissions;
  signOut: () => Promise<void>;
  /** Call when any request answers `auth.required`. */
  expire: () => void;
  /** Asks the server again who is signed in; call when a request answers `admin.forbidden`. */
  recheck: () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = use(SessionContext);
  if (!value) throw new Error("useSession outside AuthGate");
  return value;
}

/**
 * Returns a handler that ends the session when an error means it is gone.
 * A 403 may mean that another tab signed in with another account (the session
 * cookie is shared), so it makes the gate ask the server again; the page still
 * shows the error, in case the role simply doesn't allow the action.
 */
export function useAuthLost(): (error: unknown) => boolean {
  const { expire, recheck } = useSession();
  return useCallback(
    (error: unknown) => {
      if (isAuthRequired(error)) {
        expire();
        return true;
      }
      if (isForbidden(error)) recheck();
      return false;
    },
    [expire, recheck],
  );
}

type State =
  | { status: "loading" }
  | { status: "anonymous"; expired: boolean }
  | { status: "forbidden"; me: Me }
  | { status: "admin"; me: AdminMe };

function isForbidden(error: unknown): boolean {
  return error instanceof ProblemError && (error.code === "admin.forbidden" || error.status === 403);
}

function isSignedOut(error: unknown): boolean {
  return isAuthRequired(error) || (error instanceof ProblemError && error.status === 401);
}

/** A check requested this soon after the last one started reuses its answer. */
const RECHECK_COALESCE_MS = 1000;

/**
 * Bookkeeping for the session checks of one AuthGate. It lives outside React
 * state because nothing renders from it.
 */
function sessionChecks() {
  let generation = 0;
  let running = false;
  let again = false;
  let lastStart = Number.NEGATIVE_INFINITY;
  return {
    /** The session changed by other means: answers of checks begun earlier are stale. */
    changed() {
      generation += 1;
    },
    /**
     * Runs `check`, one at a time (a page that polls can get many 403s in a
     * row). A request during a run gets one more run after it. With
     * `coalesce` (tab events: focus and visibilitychange fire together), a
     * request moments after the last run began reuses that run instead.
     * `check` learns whether its answer is still current before it applies it.
     */
    async run(check: (current: () => boolean) => Promise<void>, { coalesce = false } = {}) {
      if (coalesce && Date.now() - lastStart < RECHECK_COALESCE_MS) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          lastStart = Date.now();
          const started = generation;
          await check(() => generation === started);
        } while (again);
      } finally {
        running = false;
      }
    },
  };
}

function sameAdmin(a: AdminMe, b: AdminMe): boolean {
  return (
    a.accountId === b.accountId &&
    a.username === b.username &&
    a.displayName === b.displayName &&
    JSON.stringify(a.grants) === JSON.stringify(b.grants)
  );
}

export function AuthGate() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [checks] = useState(sessionChecks);

  /** Moves to a state that sign-in, sign-out or an expired session decided. */
  const settle = useCallback(
    (next: State) => {
      checks.changed();
      setState(next);
    },
    [checks],
  );

  /** Signed in to the server; now check the admin role. */
  const checkAdmin = useCallback(
    async (me: Me, signal?: AbortSignal) => {
      try {
        settle({ status: "admin", me: await adminApi.me(signal) });
      } catch (error) {
        if (signal?.aborted) return;
        if (isForbidden(error)) settle({ status: "forbidden", me });
        else settle({ status: "anonymous", expired: false });
      }
    },
    [settle],
  );

  useEffect(() => {
    const controller = new AbortController();
    auth
      .me(controller.signal)
      .then((me) => checkAdmin(me, controller.signal))
      .catch(() => {
        if (!controller.signal.aborted) settle({ status: "anonymous", expired: false });
      });
    return () => controller.abort();
  }, [checkAdmin, settle]);

  /**
   * The session cookie is shared by every tab: another tab can sign out, or
   * sign in with another account, behind this one's back. Ask the server who
   * is signed in now and follow it. A network failure changes nothing.
   */
  const checkOnce = useCallback(async (current: () => boolean) => {
    const apply = (next: (previous: State) => State) => {
      if (current()) setState(next);
    };
    const signedOut = () =>
      apply((previous) => (previous.status === "anonymous" ? previous : { status: "anonymous", expired: true }));
    let me: Me;
    try {
      me = await auth.me();
    } catch (error) {
      if (isSignedOut(error)) signedOut();
      return;
    }
    try {
      const admin = await adminApi.me();
      apply((previous) =>
        previous.status === "admin" && sameAdmin(previous.me, admin) ? previous : { status: "admin", me: admin },
      );
      return;
    } catch (error) {
      if (isSignedOut(error)) signedOut();
      if (!isForbidden(error)) return;
    }
    // The cookie may have changed between the two requests, so ask again who
    // the 403 was for before deciding what it means.
    try {
      me = await auth.me();
    } catch (error) {
      if (isSignedOut(error)) signedOut();
      return;
    }
    apply((previous) => {
      // The same admin account, which the server still says is an admin: the
      // 403 came from somewhere else (a proxy or a firewall). Stay.
      if (previous.status === "admin" && previous.me.accountId === me.accountId && me.admin === true) return previous;
      if (previous.status === "forbidden" && previous.me.accountId === me.accountId) return previous;
      return { status: "forbidden", me };
    });
  }, []);
  /** After a 403: always checks, or checks once more after the running check. */
  const recheck = useCallback(() => void checks.run(checkOnce), [checks, checkOnce]);
  const recheckOnReturn = useCallback(() => void checks.run(checkOnce, { coalesce: true }), [checks, checkOnce]);

  // Coming back to the tab is when a change made in another tab shows up.
  // Not after signing out here: if the logout request failed, the cookie may
  // still be valid, and the console must not reopen without a new sign-in.
  const following =
    state.status === "admin" || state.status === "forbidden" || (state.status === "anonymous" && state.expired);
  useEffect(() => {
    if (!following) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") recheckOnReturn();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", recheckOnReturn);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", recheckOnReturn);
    };
  }, [following, recheckOnReturn]);

  // Another admin account starts on the overview: the page open now may be
  // something it can't see. The last admin shown is kept through the login
  // and no-access pages; the first one keeps the page it opened on.
  const accountId = state.status === "admin" ? state.me.accountId : null;
  const [shownAccount, setShownAccount] = useState(accountId);
  if (accountId !== null && accountId !== shownAccount) {
    setShownAccount(accountId);
    if (shownAccount !== null) navigate({ page: "overview" }, { replace: true });
  }

  const signOut = useCallback(async () => {
    try {
      await auth.logout();
    } catch {
      // The session is gone either way.
    } finally {
      settle({ status: "anonymous", expired: false });
    }
  }, [settle]);
  const expire = useCallback(() => settle({ status: "anonymous", expired: true }), [settle]);

  const me = state.status === "admin" ? state.me : null;
  const value = useMemo(
    () => (me ? { me, can: permissions(me), signOut, expire, recheck } : null),
    [me, signOut, expire, recheck],
  );

  if (state.status === "loading") return <Loading />;
  if (state.status === "forbidden") return <NotAuthorized me={state.me} onSignOut={signOut} />;
  if (state.status === "anonymous" || !value) {
    return <LoginPage expired={state.status === "anonymous" && state.expired} onSignedIn={(signedIn) => checkAdmin(signedIn)} />;
  }
  return (
    <SessionContext value={value}>
      <Suspense fallback={<Loading />}>
        {/* Another account starts from a fresh shell, with nothing of the previous one's. */}
        <AppShell key={value.me.accountId} />
      </Suspense>
    </SessionContext>
  );
}
