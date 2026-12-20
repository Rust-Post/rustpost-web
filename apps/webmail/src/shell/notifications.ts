import { useEffect, useState, useSyncExternalStore } from "react";
import { Leadership } from "./leadership.ts";

/** What this browser lets the page do with notifications: the permission, or nothing at all. */
export type NotificationAccess = NotificationPermission | "unsupported";
const UNSUPPORTED = "unsupported";

function supported(): boolean {
  return typeof globalThis.Notification === "function";
}

/** Browsers grant notifications only to pages served over HTTPS (or from localhost). */
export function secureContext(): boolean {
  return globalThis.isSecureContext !== false;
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

function subscribe(listener: () => void): () => void {
  let status: PermissionStatus | null = null;
  let gone = false;
  // Changes in the browser's site settings, where the Permissions API tells them.
  navigator.permissions
    ?.query({ name: "notifications" })
    .then((result) => {
      if (gone) return;
      status = result;
      status.addEventListener("change", listener);
    })
    .catch(() => {});
  window.addEventListener("focus", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    gone = true;
    status?.removeEventListener("change", listener);
    window.removeEventListener("focus", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

/**
 * The permission, read afresh on every render (asking for it re-renders the
 * page that asked) and followed as it changes: in the browser's site
 * settings, where the Permissions API tells, or when the page comes back.
 */
export function useNotificationAccess(): NotificationAccess {
  return useSyncExternalStore(subscribe, notificationAccess, notificationAccess);
}

const LOOK_EVENTS: (keyof WindowEventMap)[] = ["focus", "blur"];

function subscribeLook(listener: () => void): () => void {
  for (const type of LOOK_EVENTS) window.addEventListener(type, listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    for (const type of LOOK_EVENTS) window.removeEventListener(type, listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

/** Whether the user looks at this page now: in sight and focused. */
export function lookedAtHere(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

/** Whether the user looks at this page, followed as focus and sight change. */
export function useLookedAt(): boolean {
  return useSyncExternalStore(subscribeLook, lookedAtHere, lookedAtHere);
}

const NEVER = () => () => {};
const NOT_HELD = () => null;

/**
 * Whether this page does the job named `name` for the browser (Leadership):
 * it holds the Web Lock of that name, which it takes over whenever the user
 * looks at it (`lookedAt`). Null asks for nothing. Without Web Locks (pages
 * served without HTTPS), only the page the user looks at does it.
 */
export function useLeader(name: string | null, lookedAt: boolean): boolean {
  const [leadership] = useState(() => {
    const locks = globalThis.navigator?.locks;
    return locks ? new Leadership(locks) : null;
  });
  const held = useSyncExternalStore(leadership?.subscribe ?? NEVER, leadership?.getHeldName ?? NOT_HELD, NOT_HELD);
  useEffect(() => leadership?.want(name), [leadership, name]);
  useEffect(() => () => leadership?.stop(), [leadership]);
  // The page the user turns to takes the job over.
  useEffect(() => {
    if (lookedAt) leadership?.claim();
  }, [leadership, lookedAt, name]);
  if (!leadership) return name !== null && lookedAt;
  // The lock of this name: right after the name changes, the one held is still the old one.
  return name !== null && held === name;
}
