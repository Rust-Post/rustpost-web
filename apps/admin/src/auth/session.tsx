import { createContext, lazy, Suspense, use, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { adminApi, auth } from "../api/admin.ts";
import type { AdminMe } from "../api/types.ts";
import { LoadError } from "../components/LoadError.tsx";
import { permissions, type Permissions } from "../roles.ts";
import { navigate } from "../router.tsx";
import { Loading } from "../shell/Loading.tsx";
import { limited } from "./limited.ts";
import { AuthLayout, LoginPage } from "./LoginPage.tsx";
import { NotAuthorized } from "./NotAuthorized.tsx";
import { isForbidden, isSignedOut, SessionController, type SessionApi } from "./sessionController.ts";

const AppShell = lazy(() => import("../shell/AppShell.tsx"));

interface SessionValue {
  me: AdminMe;
  can: Permissions;
  signOut: () => Promise<void>;
  /** Call when any request answers 401 or `auth.required`. True when the console goes away right now. */
  expire: () => boolean;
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
 * Returns a handler for failed requests. A 401 or a 403 may mean that the
 * session changed in another tab (the cookie is shared), so the gate asks the
 * server who is signed in and follows the answer. The handler returns true
 * only when the console goes away right now; otherwise the page shows the
 * failure, because the request did fail whatever the gate finds out.
 */
export function useAuthLost(): (error: unknown) => boolean {
  const { expire, recheck } = useSession();
  return useCallback(
    (error: unknown) => {
      if (isSignedOut(error)) return expire();
      if (isForbidden(error)) recheck();
      return false;
    },
    [expire, recheck],
  );
}

const sessionApi: SessionApi = {
  me: () => limited((signal) => auth.me(signal)),
  adminMe: () => limited((signal) => adminApi.me(signal)),
  login: (username, password) => limited((signal) => auth.login(username, password, signal)),
  logout: (cancel) => limited((signal) => auth.logout(signal), cancel),
};

/** Another admin account starts on the overview: the page open now may be something it can't see. */
const startOnOverview = () => navigate({ page: "overview" }, { replace: true });

/** Shows what the session controller decides (see its rules). */
export function AuthGate() {
  const [session] = useState(() => new SessionController(sessionApi, { onAccountChange: startOnOverview }));
  const state = useSyncExternalStore(session.subscribe, session.getState);

  useEffect(() => {
    const stop = session.start();
    // Coming back to the tab is when a change made in another tab shows up.
    // The user is here when the tab is visible and its window has the focus;
    // each time that becomes true again is one return, although focus and
    // visibilitychange can both fire for it. A tab opened in the background
    // or in a window without focus has been away from the start.
    let focused = document.hasFocus();
    let here = focused && document.visibilityState === "visible";
    const update = () => {
      const was = here;
      here = focused && document.visibilityState === "visible";
      if (here && !was) session.tabReturned();
    };
    const onFocus = () => {
      focused = true;
      update();
    };
    const onBlur = () => {
      focused = false;
      update();
    };
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, [session]);

  const signOut = useCallback(() => session.signOut(), [session]);
  const signIn = useCallback((username: string, password: string) => session.signIn(username, password), [session]);

  const me = state.status === "admin" ? state.me : null;
  const shell = state.status === "admin" ? state.shell : 0;
  // The shell's requests name it, so the answers of an older shell are ignored.
  const doubts = useMemo(
    () => ({ expire: () => session.expire(shell), recheck: () => session.recheck(shell) }),
    [session, shell],
  );
  const value = useMemo(() => (me ? { me, can: permissions(me), signOut, ...doubts } : null), [me, signOut, doubts]);

  if (state.status === "loading") return <Loading />;
  if (state.status === "forbidden") return <NotAuthorized me={state.me} onSignOut={signOut} />;
  if (state.status === "retry") {
    return (
      <AuthLayout>
        {/* The check was inconclusive; show a generic error rather than a claim about access. */}
        <LoadError error={null} onRetry={session.retry} />
      </AuthLayout>
    );
  }
  if (state.status === "anonymous" || !value) {
    return <LoginPage expired={state.status === "anonymous" && state.expired} signIn={signIn} />;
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
