import { useEffect, useState } from "react";

/** What this browser lets the page do with notifications: the permission, or nothing at all. */
export type NotificationAccess = NotificationPermission | "unsupported";
const UNSUPPORTED = "unsupported";

function supported(): boolean {
  return typeof globalThis.Notification === "function";
}

export function notificationAccess(): NotificationAccess {
  return supported() ? Notification.permission : UNSUPPORTED;
}

/**
 * Asks the browser for permission; call it from a click (browsers ignore it
 * otherwise). Resolves to what the user chose, or what the browser decided.
 */
export async function requestNotificationAccess(): Promise<NotificationAccess> {
  if (!supported()) return UNSUPPORTED;
  try {
    return await Notification.requestPermission();
  } catch {
    return notificationAccess();
  }
}

/**
 * The permission, followed as it changes: in the browser's site settings
 * (where the Permissions API says so), or when the page comes back.
 */
export function useNotificationAccess(): NotificationAccess {
  const [access, setAccess] = useState(notificationAccess);
  useEffect(() => {
    const update = () => setAccess(notificationAccess());
    update();
    let status: PermissionStatus | null = null;
    let gone = false;
    navigator.permissions
      ?.query({ name: "notifications" })
      .then((result) => {
        if (gone) return;
        status = result;
        status.addEventListener("change", update);
      })
      .catch(() => {});
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      gone = true;
      status?.removeEventListener("change", update);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return access;
}

/**
 * Whether this page holds the lock called `name` (Web Locks), so that one
 * page of the browser does a job that every open page would otherwise repeat.
 * Without Web Locks, every page holds it. Null asks for nothing.
 */
export function useLeader(name: string | null): boolean {
  const [held, setHeld] = useState<string | null>(null);
  const locks = globalThis.navigator?.locks;
  useEffect(() => {
    if (name === null || !locks) return;
    const waiting = new AbortController();
    let release = () => {};
    const kept = new Promise<void>((resolve) => (release = resolve));
    locks
      .request(name, { signal: waiting.signal }, () => {
        if (waiting.signal.aborted) return;
        setHeld(name);
        return kept;
      })
      .catch(() => {});
    return () => {
      waiting.abort();
      release();
      setHeld((current) => (current === name ? null : current));
    };
  }, [name, locks]);
  return name !== null && (!locks || held === name);
}
