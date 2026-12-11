/**
 * Settings delete an app's notes on their own endpoint; the mail module hears
 * about it here, so it shows no list, card or banner of a note that is gone.
 */
const target = new EventTarget();
const EVENT = "notes-removed";

export function announceNotesRemoved(): void {
  target.dispatchEvent(new Event(EVENT));
}

export function onNotesRemoved(listener: () => void): () => void {
  target.addEventListener(EVENT, listener);
  return () => target.removeEventListener(EVENT, listener);
}
