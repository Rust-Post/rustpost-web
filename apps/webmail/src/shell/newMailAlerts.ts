/** Where a page stands when new mail is found: whether the user looks at it, at another page of the webmail, and whether it found the mail. */
export interface AlertPlace {
  /** The user is looking at this page. */
  here: boolean;
  /** The user is looking at another page of the webmail in this browser. */
  elsewhere: boolean;
  /** This page found the mail (it holds the lock and watches); the others heard of it. */
  finder: boolean;
}

/** What the user asked for (settings, and the browser's permission for desktop notifications). */
export interface AlertWishes {
  sound: boolean;
  desktop: boolean;
}

/** What one page does about one batch of new mail. */
export interface AlertChoice {
  /** Play the chime. */
  chime: boolean;
  /** Show a notice in the page (a toast). */
  notice: boolean;
  /** Show a desktop notification. */
  desktop: boolean;
}

const NOTHING: AlertChoice = { chime: false, notice: false, desktop: false };

/**
 * What a page does about new mail. Every page of the account gets each batch
 * (the finder from its watcher, the others over a channel), and decides alone.
 *
 * Rules, checked by newMailAlerts.test.ts:
 *
 * 1. The page the user looks at plays the chime (if sound is on) and shows a
 *    notice in the page; no page shows a desktop notification.
 * 2. When the user looks at no page of the webmail, the finder plays the chime
 *    (if sound is on) and shows a desktop notification (if those are on).
 * 3. Every other page does nothing. As the user looks at one page at most,
 *    the chime sounds once per batch in the browser.
 */
export function chooseAlerts(place: AlertPlace, wishes: AlertWishes): AlertChoice {
  if (place.here) return { chime: wishes.sound, notice: true, desktop: false };
  if (place.elsewhere || !place.finder) return NOTHING;
  return { chime: wishes.sound, notice: false, desktop: wishes.desktop };
}
