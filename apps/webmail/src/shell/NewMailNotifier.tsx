import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { MethodError, type Id } from "@rustpost/jmap-client";
import { useEffect, useRef, useState } from "react";
import { jmap } from "../api.ts";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { displayName } from "../mail/format.ts";
import { jmapNewMailReader, NewMailWatcher, type Arrival } from "../mail/newMail.ts";
import { useSettings } from "../settings/store.ts";
import { playChime, prepareChime } from "./chime.ts";
import { chooseAlerts } from "./newMailAlerts.ts";
import { lookedAtHere, secureContext, useLeader, useNotificationAccess, watchPresence, type Presence } from "./notifications.ts";
import { useShell } from "./ShellContext.tsx";
import { useToast } from "./toasts.tsx";

/** More new messages than this at once make one notification that counts them. */
const SEPARATE = 3;
const ICON = "/icon-192.png";
const LOCK_PREFIX = "rustpost.new-mail.";
const ARRIVALS_CHANNEL = "rustpost.new-mail";
const SUMMARY_TAG_PREFIX = "rustpost-new-mail-";
const MESSAGE_TAG_PREFIX = "rustpost-mail-";

/** What the page that found new mail tells the other pages of the browser. */
interface ArrivalsNote {
  accountId: Id;
  arrivals: Arrival[];
}

/**
 * New mail alerts (settings: Mail, Notifications): a chime, a notice in the
 * page and desktop notifications. One page of the browser per account
 * watches (the others would only repeat it), whatever module is open and
 * whether or not the page is in view, and tells the other pages what it
 * found; each page then does what `chooseAlerts` says, so that the page the
 * user looks at chimes and shows a notice, or the finder chimes and shows a
 * desktop notification when the user looks at none. A click on a desktop
 * notification brings the page to the front with the message open. What it
 * showed is closed when it stops: turned off, signed out, another account.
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
  const leader = useLeader(enabled ? LOCK_PREFIX + me.accountId : null);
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
      });
      keep(notification, arrival.id);
    }
  };

  const presence = useRef<Presence | null>(null);

  /** One batch of new mail, found here (`finder`) or heard from the page that found it. */
  const alert = (arrivals: Arrival[], finder: boolean) => {
    const place = { here: presence.current?.here() ?? lookedAtHere(), elsewhere: presence.current?.elsewhere() ?? false, finder };
    const choice = chooseAlerts(place, { sound, desktop });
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
  // What the watcher and the channel call: those of the last render, which know the language, the settings and the shell of now.
  const alertRef = useRef(alert);
  const lostRef = useRef(lost);
  useEffect(() => {
    alertRef.current = alert;
    lostRef.current = lost;
  });

  // Every page says whether it is looked at, and hears what the finder found.
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const watching = watchPresence();
    presence.current = watching;
    const Channel = globalThis.BroadcastChannel;
    const heard = typeof Channel === "function" ? new Channel(ARRIVALS_CHANNEL) : null;
    if (heard) {
      heard.onmessage = (event: MessageEvent<ArrivalsNote>) => {
        if (event.data?.accountId === accountId && Array.isArray(event.data.arrivals)) alertRef.current(event.data.arrivals, false);
      };
    }
    channel.current = heard;
    return () => {
      watching.stop();
      heard?.close();
      if (channel.current === heard) channel.current = null;
    };
  }, [enabled, accountId]);

  // The chime may sound once the user did something on this page.
  useEffect(() => (sound ? prepareChime() : undefined), [sound]);

  useEffect(() => {
    // Only while enabled: a page holds the lock no longer than that.
    if (!leader) return;
    const reader = jmapNewMailReader(jmap, accountId);
    const watcher = new NewMailWatcher({
      // A session that is gone is the session's business, as for every other request.
      read: (since, signal) =>
        reader(since, signal).catch((error: unknown) => {
          lostRef.current(error);
          throw error;
        }),
      show: (arrivals) => {
        try {
          channel.current?.postMessage({ accountId, arrivals } satisfies ArrivalsNote);
        } catch {
          // Closed: this page is going away; it still alerts below.
        }
        alertRef.current(arrivals, true);
      },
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
      // Nothing of this run stays on screen: the user turned it off, signed out or switched accounts.
      for (const notification of open) notification.close();
      open.clear();
    };
  }, [accountId, leader, open]);

  return null;
}
