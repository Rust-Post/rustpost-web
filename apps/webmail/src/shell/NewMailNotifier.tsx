import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Id } from "@rustpost/jmap-client";
import { useEffect, useRef, useState } from "react";
import { jmap } from "../api.ts";
import { MethodError } from "@rustpost/jmap-client";
import { useAuthLost, useSession } from "../auth/session.tsx";
import { displayName } from "../mail/format.ts";
import { jmapNewMailReader, NewMailWatcher, type Arrival } from "../mail/newMail.ts";
import { useSettings } from "../settings/store.ts";
import { secureContext, useLeader, useNotificationAccess, watchPresence } from "./notifications.ts";
import { useShell } from "./ShellContext.tsx";

/** More new messages than this at once make one notification that counts them. */
const SEPARATE = 3;
const ICON = "/icon-192.png";
const LOCK_PREFIX = "rustpost.new-mail.";
const SUMMARY_TAG_PREFIX = "rustpost-new-mail-";
const MESSAGE_TAG_PREFIX = "rustpost-mail-";

/**
 * Desktop notifications of new mail (settings: Mail, Notifications). It
 * watches while the user wants it and the browser allows it, in one page of
 * the browser per account (the others would only repeat it), whatever module
 * is open and whether or not the page is in view. Nothing shows while the
 * user looks at a page of the webmail, this one or another. A click brings
 * the page to the front with the message open. What it showed is closed when
 * it stops: turned off, signed out, another account.
 */
export function NewMailNotifier() {
  const { t } = useLingui();
  const { me } = useSession();
  const { openMessage } = useShell();
  const settings = useSettings();
  const access = useNotificationAccess();
  const wanted = settings.newMailNotifications && access === "granted" && secureContext();
  const leader = useLeader(wanted ? LOCK_PREFIX + me.accountId : null);
  const authLost = useAuthLost();

  // Every page says whether it is looked at, for the one that watches.
  const presence = useRef<ReturnType<typeof watchPresence> | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const watching = watchPresence();
    presence.current = watching;
    return () => watching.stop();
  }, [wanted]);

  /** What this run showed and is still on screen. */
  const [open] = useState(() => new Set<Notification>());
  const closeAll = () => {
    for (const notification of open) notification.close();
    open.clear();
  };

  const show = (arrivals: Arrival[]) => {
    // The user is looking at the webmail: its list shows it.
    if (presence.current?.lookedAt() !== false) return;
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
    const sender = (arrival: Arrival) => displayName(arrival.from?.[0]) || t`Unknown sender`;
    // The watcher goes on if the browser refuses (Chrome on Android wants a service worker).
    if (arrivals.length > SEPARATE) {
      const notification = new Notification(plural(arrivals.length, { one: "# new message", other: "# new messages" }), {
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
        body: arrival.subject?.trim() || t`(no subject)`,
        // The same message from another page replaces this one rather than adding to it.
        tag: MESSAGE_TAG_PREFIX + arrival.id,
        icon: ICON,
      });
      keep(notification, arrival.id);
    }
  };
  // What the watcher calls: the `show` of the last render, which knows the language and the shell of now.
  const showRef = useRef(show);
  /**
   * An error that says the session is gone, or belongs to another account now
   * (signed in again in another tab). The session's code finds out about the
   * other account itself; the notifications of this one go now.
   */
  const lost = (error: unknown) => {
    if (authLost(error)) return;
    if (error instanceof MethodError && error.type === "accountNotFound") closeAll();
  };
  const lostRef = useRef(lost);
  useEffect(() => {
    showRef.current = show;
    lostRef.current = lost;
  });

  const { accountId } = me;
  useEffect(() => {
    // Only while wanted: a page holds the lock no longer than that.
    if (!leader) return;
    const reader = jmapNewMailReader(jmap, accountId);
    const watcher = new NewMailWatcher({
      // A session that is gone is the session's business, as for every other request.
      read: (since, signal) =>
        reader(since, signal).catch((error: unknown) => {
          lostRef.current(error);
          throw error;
        }),
      show: (arrivals) => showRef.current(arrivals),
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
