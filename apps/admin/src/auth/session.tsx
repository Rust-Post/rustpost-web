import { isAuthRequired, ProblemError, type Me } from "@rustmail/jmap-client";
import { createContext, lazy, Suspense, use, useCallback, useEffect, useMemo, useState } from "react";
import { adminApi, auth } from "../api/admin.ts";
import type { AdminMe } from "../api/types.ts";
import { permissions, type Permissions } from "../roles.ts";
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
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = use(SessionContext);
  if (!value) throw new Error("useSession outside AuthGate");
  return value;
}

/** Returns a handler that ends the session when an error means it is gone. */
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
  | { status: "forbidden"; me: Me }
  | { status: "admin"; me: AdminMe };

function isForbidden(error: unknown): boolean {
  return error instanceof ProblemError && (error.code === "admin.forbidden" || error.status === 403);
}

export function AuthGate() {
  const [state, setState] = useState<State>({ status: "loading" });

  /** Signed in to the server; now check the admin role. */
  const checkAdmin = useCallback(async (me: Me, signal?: AbortSignal) => {
    try {
      setState({ status: "admin", me: await adminApi.me(signal) });
    } catch (error) {
      if (signal?.aborted) return;
      if (isForbidden(error)) setState({ status: "forbidden", me });
      else setState({ status: "anonymous", expired: false });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    auth
      .me(controller.signal)
      .then((me) => checkAdmin(me, controller.signal))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "anonymous", expired: false });
      });
    return () => controller.abort();
  }, [checkAdmin]);

  const signOut = useCallback(async () => {
    try {
      await auth.logout();
    } catch {
      // The session is gone either way.
    } finally {
      setState({ status: "anonymous", expired: false });
    }
  }, []);
  const expire = useCallback(() => setState({ status: "anonymous", expired: true }), []);

  const me = state.status === "admin" ? state.me : null;
  const value = useMemo(() => (me ? { me, can: permissions(me), signOut, expire } : null), [me, signOut, expire]);

  if (state.status === "loading") return <Loading />;
  if (state.status === "forbidden") return <NotAuthorized me={state.me} onSignOut={signOut} />;
  if (state.status === "anonymous" || !value) {
    return <LoginPage expired={state.status === "anonymous" && state.expired} onSignedIn={(signedIn) => checkAdmin(signedIn)} />;
  }
  return (
    <SessionContext value={value}>
      <Suspense fallback={<Loading />}>
        <AppShell />
      </Suspense>
    </SessionContext>
  );
}
