import { useEffect, useState, useSyncExternalStore } from "react";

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

/** How long another page counts as looked at after it last said so. */
const PRESENCE_TTL_MS = 45_000;
/** How often a page that is looked at says so again. */
const PRESENCE_BEAT_MS = 15_000;
const PRESENCE_CHANNEL = "rustpost.presence";

interface PresenceNote {
  page: string;
  looking: boolean;
  /** A page that just started asks the others to say where they stand. */
  query?: boolean;
}

/**
 * Whether the user is looking at a page of this app in this browser: this
 * one, or another that said so in the last `PRESENCE_TTL_MS` (BroadcastChannel).
 * A page says so when it starts (asking the others to say so too), when it
 * gains or loses focus or sight, when it goes away, and again every
 * `PRESENCE_BEAT_MS` while it is looked at; a page that died without a word
 * stops counting after the TTL. Returns what stops it.
 */
export interface Presence {
  /** The user looks at this page. */
  here: () => boolean;
  /** The user looks at another page of the app, as far as this one heard. */
  elsewhere: () => boolean;
  stop: () => void;
}

/** Whether the user looks at this page now. */
export function lookedAtHere(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

export function watchPresence(now: () => number = () => Date.now()): Presence {
  const looking = lookedAtHere;
  const Channel = globalThis.BroadcastChannel;
  if (typeof Channel !== "function") return { here: looking, elsewhere: () => false, stop: () => {} };
  // randomUUID exists only in secure contexts; any id unlikely to repeat does.
  const page = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  const others = new Map<string, number>();
  const channel = new Channel(PRESENCE_CHANNEL);
  channel.onmessage = (event: MessageEvent<PresenceNote>) => {
    const note = event.data;
    if (typeof note?.page !== "string") return;
    if (note.looking) others.set(note.page, now());
    else others.delete(note.page);
    if (note.query) say();
  };
  const say = (value = looking(), query = false) => {
    try {
      channel.postMessage({ page, looking: value, ...(query ? { query } : {}) } satisfies PresenceNote);
    } catch {
      // Closed: the page is going away.
    }
  };
  const changed = () => say();
  const gone = () => say(false);
  const beat = setInterval(() => looking() && say(true), PRESENCE_BEAT_MS);
  window.addEventListener("focus", changed);
  window.addEventListener("blur", changed);
  document.addEventListener("visibilitychange", changed);
  window.addEventListener("pagehide", gone);
  say(looking(), true);
  return {
    here: looking,
    elsewhere: () => {
      const since = now() - PRESENCE_TTL_MS;
      return [...others.values()].some((at) => at > since);
    },
    stop: () => {
      gone();
      clearInterval(beat);
      window.removeEventListener("focus", changed);
      window.removeEventListener("blur", changed);
      document.removeEventListener("visibilitychange", changed);
      window.removeEventListener("pagehide", gone);
      channel.close();
    },
  };
}
