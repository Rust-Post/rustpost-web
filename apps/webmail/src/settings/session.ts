import type { Session } from "@rustpost/jmap-client";
import { useEffect, useSyncExternalStore } from "react";
import { jmap } from "../api.ts";

/**
 * The JMAP session for the settings shell and the filter pages: which pages
 * are offered depends on the account capabilities (sieve.md 7.1). Loaded once
 * and shared; `refreshJmapSession` reloads it (after a policy change the
 * server reports with a new session state).
 */
let current: Session | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function loadJmapSession(refresh = false): Promise<void> {
  if (loading && !refresh) return loading;
  loading = jmap
    .session(refresh || current === null)
    .then((session) => {
      current = session;
      emit();
    })
    .catch(() => {
      // Pages that need capabilities stay hidden; the next open tries again.
      loading = null;
    });
  return loading;
}

export function refreshJmapSession(): Promise<void> {
  return loadJmapSession(true);
}

/** Forgets the cached session: it is one account's, and another may sign in (auth/session.tsx); tests start fresh mock servers. */
export function resetJmapSession(): void {
  current = null;
  loading = null;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => current;

export function useJmapSession(): Session | null {
  const session = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (!current) void loadJmapSession();
  }, []);
  return session;
}
