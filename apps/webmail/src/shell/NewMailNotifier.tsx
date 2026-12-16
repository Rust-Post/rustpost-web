import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { MethodError, type Id } from "@rustpost/jmap-client";
import { useEffect, useRef, useState } from "react";
import { jmap } from "../api.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { displayName } from "../mail/format.ts";
import { jmapNewMailReader, NewMailWatcher, type Arrival, type WatchPoint } from "../mail/newMail.ts";
import { useSettings } from "../settings/store.ts";
import { playChime, prepareChime } from "./chime.ts";
import { chooseAlerts } from "./newMailAlerts.ts";
import { lookedAtHere, secureContext, useLeader, useLookedAt, useNotificationAccess } from "./notifications.ts";
import { useShell } from "./ShellContext.tsx";
import { useToast } from "./toasts.tsx";

/** More new messages than this at once make one notification that counts them. */
const SEPARATE = 3;
const ICON = "/icon-192.png";
const LOCK_PREFIX = "rustpost.new-mail.";
/** localStorage: where the watching page left off, for the page that takes over (newMail.ts rule 6). */
const POINT_PREFIX = "rustpost.new-mail.point.";
const SUMMARY_TAG_PREFIX = "rustpost-new-mail-";
const MESSAGE_TAG_PREFIX = "rustpost-mail-";

function readPoint(key: string): WatchPoint | null {
  try {
    const saved = localStorage.getItem(key);
    const point = saved === null ? null : (JSON.parse(saved) as WatchPoint | null);
    return point && typeof point.since === "string" && typeof point.bound === "number" && typeof point.until === "number" && Array.isArray(point.shown) ? point : null;
  } catch {
    return null;
  }
}

function writePoint(key: string, point: WatchPoint | null): void {
  try {
    if (point) localStorage.setItem(key, JSON.stringify(point));
    else localStorage.removeItem(key);
  } catch {
    // Not kept: the next page starts afresh.
  }
}

/**
 * New mail alerts (settings: Mail, Notifications): a chime, a notice in the
 * page and desktop notifications. One page of the browser per account
 * watches, whatever module is open and whether or not it is in view: the page
 * the user looks at, or looked at last (useLeader), so that only it alerts,
 * once per batch, as `chooseAlerts` says; the page that takes over goes on
 * from where the one before left off. A click on a desktop notification
 * brings the page to the front with the message open. What it showed is
 * closed when alerts are turned off, on sign-out and for another account,
 * not when another page takes over.
 */
export function NewMailNotifier() {
  const { t } = useLingui();
  const { me } = useSession();
  const { openMessage } = useShell();
  const toast = useToast();
  const settings = useSettings();
  const access = useNotificationAccess();
  const desktop = settings.newMailNotifications && access === "granted" && secureContext();
  const sound = settings.newMailSound;
  const enabled = desktop || sound;
  const lookedAt = useLookedAt();
  const leader = useLeader(enabled ? LOCK_PREFIX + me.accountId : null, lookedAt);
  const authLost = useAuthLost();
  const { accountId } = me;

  /** What this run showed and is still on screen. */
  const [open] = useState(() => new Set<Notification>());
  const closeAll = () => {
    for (const notification of open) notification.close();
    open.clear();
  };

  const sender = (arrival: Arrival) => displayName(arrival.from?.[0]) || t`Unknown sender`;
  const subject = (arrival: Arrival) => arrival.subject?.trim() || t`(no subject)`;
  const count = (arrivals: Arrival[]) => plural(arrivals.length, { one: "# new message", other: "# new messages" });

  const showDesktop = (arrivals: Arrival[]) => {
    const keep = (notification: Notification, id: Id | null) => {
      open.add(notification);
      notification.onclose = () => open.delete(notification);
      // The browser brings this page to the front as well.
      notification.onclick = () => {
        window.focus();
        openMessage(id);
        notification.close();
      };
    };
    // The watcher goes on if the browser refuses (Chrome on Android wants a service worker).
    if (arrivals.length > SEPARATE) {
      const notification = new Notification(count(arrivals), {
        body: [...new Set(arrivals.map(sender))].slice(0, SEPARATE).join(", "),
        // One per batch: a later one adds to it rather than silently taking its place.
        tag: SUMMARY_TAG_PREFIX + arrivals[0]!.id,
        icon: ICON,
        // The chime is the sound, when it is on: no second one from the system.
        silent: true,
      });
      keep(notification, null);
      return;
    }
    for (const arrival of arrivals) {
      const notification = new Notification(sender(arrival), {
        body: subject(arrival),
        // The same message from another page replaces this one rather than adding to it.
        tag: MESSAGE_TAG_PREFIX + arrival.id,
        icon: ICON,
        // The chime is the sound, when it is on: no second one from the system.
        silent: true,
      });
      keep(notification, arrival.id);
    }
  };

  /** One batch of new mail, found by this page. */
  const alert = (arrivals: Arrival[]) => {
    const choice = chooseAlerts(lookedAtHere(), { sound, desktop });
    if (choice.chime) playChime();
    if (choice.notice) {
      const [first] = arrivals;
      // No button: a toast with one would take the place of an "Undo".
      toast(arrivals.length === 1 && first ? t`New message from ${sender(first)}: ${subject(first)}` : count(arrivals));
    }
    if (choice.desktop) showDesktop(arrivals);
  };

  /**
   * An error that says the session is gone, or belongs to another account now
   * (signed in again in another tab). The session's code finds out about the
   * other account itself; the notifications of this one go now.
   */
  const lost = (error: unknown) => {
    if (authLost(error)) return;
    if (error instanceof MethodError && error.type === "accountNotFound") closeAll();
  };
  // What the watcher calls: those of the last render, which know the language, the settings and the shell of now.
  const alertRef = useRef(alert);
  const lostRef = useRef(lost);
  useEffect(() => {
    alertRef.current = alert;
    lostRef.current = lost;
  });

  // The chime may sound once the user did something on this page (and again after the browser suspended it).
  useEffect(() => (sound ? prepareChime() : undefined), [sound]);

  // Desktop notifications turned off (sound may stay on), or gone with the shell (signed out, another account): what was shown goes.
  useEffect(() => {
    if (desktop) return;
    for (const notification of open) notification.close();
    open.clear();
  }, [desktop, open]);
  useEffect(
    () => () => {
      for (const notification of open) notification.close();
      open.clear();
    },
    [open],
  );
  // Turned off: the next run starts afresh (newMail.ts rule 3). Not on unmount: a page that remounts (React's StrictMode
  // does in development) would wipe the point of the page that watches.
  const pointKey = POINT_PREFIX + accountId;
  useEffect(() => {
    if (!enabled) writePoint(pointKey, null);
  }, [enabled, pointKey]);

  useEffect(() => {
    // Only while enabled: a page holds the lock no longer than that.
    if (!leader) return;
    const reader = jmapNewMailReader(jmap, accountId);
    const watcher = new NewMailWatcher({
      resume: () => readPoint(pointKey),
      save: (point) => writePoint(pointKey, point),
      // A session that is gone is the session's business, as for every other request.
      read: (since, signal) =>
        reader(since, signal).catch((error: unknown) => {
          lostRef.current(error);
          throw error;
        }),
      show: (arrivals) => alertRef.current(arrivals),
      setTimer: (run, ms) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    });
    watcher.start();
    const check = () => watcher.check();
    window.addEventListener("online", check);
    return () => {
      window.removeEventListener("online", check);
      watcher.stop();
    };
  }, [accountId, leader, pointKey]);

  return null;
}
