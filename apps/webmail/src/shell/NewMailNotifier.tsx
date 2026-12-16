import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Id } from "@rustpost/jmap-client";
import { useEffect, useRef } from "react";
import { jmap } from "../api.ts";
import { useSession } from "../auth/session.tsx";
import { displayName } from "../mail/format.ts";
import { jmapNewMailReader, NewMailWatcher, type Arrival } from "../mail/newMail.ts";
import { useSettings } from "../settings/store.ts";
import { useLeader, useNotificationAccess } from "./notifications.ts";
import { useShell } from "./ShellContext.tsx";

/** More new messages than this at once make one notification that counts them. */
const SEPARATE = 3;
const ICON = "/icon-192.png";
const LOCK_PREFIX = "rustpost.new-mail.";
const SUMMARY_TAG = "rustpost-new-mail";
const MESSAGE_TAG_PREFIX = "rustpost-mail-";

/**
 * Desktop notifications of new mail (settings: Mail, Notifications). It
 * watches while the user wants it and the browser allows it, in one page of
 * the browser per account (the others would only repeat it), whatever module
 * is open and whether or not the page is in view. A click brings the page to
 * the front with the message open.
 */
export function NewMailNotifier() {
  const { t } = useLingui();
  const { me } = useSession();
  const { openMessage } = useShell();
  const settings = useSettings();
  const access = useNotificationAccess();
  const wanted = settings.newMailNotifications && access === "granted";
  const leader = useLeader(wanted ? LOCK_PREFIX + me.accountId : null);

  const show = (arrivals: Arrival[]) => {
    // The user is looking at this page: the list shows it.
    if (document.visibilityState === "visible" && document.hasFocus()) return;
    const open = (notification: Notification, id: Id | null) => {
      notification.onclick = (event) => {
        event.preventDefault();
        window.focus();
        openMessage(id);
        notification.close();
      };
    };
    const sender = (arrival: Arrival) => displayName(arrival.from?.[0]) || t`Unknown sender`;
    try {
      if (arrivals.length > SEPARATE) {
        const notification = new Notification(plural(arrivals.length, { one: "# new message", other: "# new messages" }), {
          body: [...new Set(arrivals.map(sender))].slice(0, SEPARATE).join(", "),
          tag: SUMMARY_TAG,
          icon: ICON,
        });
        open(notification, null);
        return;
      }
      for (const arrival of arrivals) {
        const notification = new Notification(sender(arrival), {
          body: arrival.subject?.trim() || t`(no subject)`,
          // The same message from another page replaces this one rather than adding to it.
          tag: MESSAGE_TAG_PREFIX + arrival.id,
          icon: ICON,
        });
        open(notification, arrival.id);
      }
    } catch {
      // The browser shows none from a page (Chrome on Android wants a service worker): nothing to do.
    }
  };
  // What the watcher calls: the `show` of the last render, which knows the language and the shell of now.
  const showRef = useRef(show);
  useEffect(() => {
    showRef.current = show;
  });

  const { accountId } = me;
  useEffect(() => {
    if (!wanted || !leader) return;
    const watcher = new NewMailWatcher({
      read: jmapNewMailReader(jmap, accountId),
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
    };
  }, [accountId, wanted, leader]);

  return null;
}
