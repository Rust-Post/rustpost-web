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

/**
 * Bookkeeping for the session checks of one AuthGate. It lives outside React
 * state because nothing renders from it.
 */
function sessionChecks() {
  let generation = 0;
  let running = false;
  let again = false;
  let away = false;
  let following = false;
  const snapshot = (): (() => boolean) => {
    const started = generation;
    return () => generation === started;
  };
  return {
    /**
     * Sign-in, sign-out or an expired session changed the session: answers
     * begun earlier are stale, and a check queued before it is no longer
     * wanted. `follow` says whether to check from now on: false only after
     * signing out here, until the next sign-in. If the logout request
     * failed, the cookie may still be valid, and nothing (a tab event, a
     * late 403 or 401) may reopen the console without a new sign-in.
     */
    changed(follow: boolean) {
      generation += 1;
      again = false;
      following = follow;
    },
    following: () => following,
    /** Tells later whether the session is still the one of this moment. */
    snapshot,
    /** Starts tracking absences from the tab as it is now. */
    watch(present: boolean) {
      away = !present;
    },
    /** The user left the tab (it was hidden or lost focus). */
    left() {
      away = true;
    },
    /**
     * The user came back. True once per absence, so the focus and
     * visibilitychange of one return ask for one check.
     */
    returned(): boolean {
      const was = away;
      away = false;
      return was;
    },
    /**
     * Runs `check`, one at a time (a page that polls can get many 403s in a
     * row). A request during a run gets one more run after it. `check` learns
     * whether its answer is still current before it applies it.
     */
    async run(check: (current: () => boolean) => Promise<void>) {
      if (!following) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          await check(snapshot());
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

  /**
   * Moves to a state that sign-in, sign-out or an expired session decided.
   * Only signing out here passes `follow` false.
   */
  const settle = useCallback(
    (next: State, follow = true) => {
      checks.changed(follow);
      setState(next);
    },
    [checks],
  );

  /**
   * Signed in to the server; now check the admin role. The answer counts only
   * if nothing changed the session while it was on its way.
   */
  const checkAdmin = useCallback(
    async (me: Me, signal?: AbortSignal) => {
      const current = checks.snapshot();
      try {
        const admin = await adminApi.me(signal);
        if (current()) settle({ status: "admin", me: admin });
      } catch (error) {
        if (signal?.aborted || !current()) return;
        if (isForbidden(error)) settle({ status: "forbidden", me });
        else settle({ status: "anonymous", expired: false });
      }
    },
    [checks, settle],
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
  const recheck = useCallback(() => void checks.run(checkOnce), [checks, checkOnce]);

  // Coming back to the tab is when a change made in another tab shows up.
  // A tab opened in the background has been away from the start.
  useEffect(() => {
    checks.watch(document.visibilityState === "visible" && document.hasFocus());
    const onReturn = () => {
      if (checks.returned()) recheck();
    };
    const onLeave = () => checks.left();
    const onVisibility = () => (document.visibilityState === "visible" ? onReturn() : onLeave());
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onReturn);
    window.addEventListener("blur", onLeave);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("blur", onLeave);
    };
  }, [checks, recheck]);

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
    checks.changed(false);
    try {
      await auth.logout();
    } catch {
      // The session is gone either way.
    } finally {
      settle({ status: "anonymous", expired: false }, false);
    }
  }, [checks, settle]);
  /** A late 401 after signing out here changes nothing: the user is already out. */
  const expire = useCallback(() => {
    if (checks.following()) settle({ status: "anonymous", expired: true });
  }, [checks, settle]);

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
