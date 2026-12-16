/** What the user asked for (settings, and the browser's permission for desktop notifications). */
export interface AlertWishes {
  sound: boolean;
  desktop: boolean;
}

/** What the page that found a batch of new mail does about it. */
export interface AlertChoice {
  /** Play the chime. */
  chime: boolean;
  /** Show a notice in the page (a toast). */
  notice: boolean;
  /** Show a desktop notification. */
  desktop: boolean;
}

/**
 * What the page that found new mail does. That page is the one the user
 * looks at, or looked at last (useLeader): no other page alerts.
 *
 * Rules, checked by newMailAlerts.test.ts:
 *
 * 1. When the user looks at it: the chime (if sound is on) and a notice in the
 *    page; no desktop notification.
 * 2. Otherwise: the chime (if sound is on) and a desktop notification (if
 *    those are on).
 */
export function chooseAlerts(lookedAt: boolean, wishes: AlertWishes): AlertChoice {
  if (lookedAt) return { chime: wishes.sound, notice: true, desktop: false };
  return { chime: wishes.sound, notice: false, desktop: wishes.desktop };
}
