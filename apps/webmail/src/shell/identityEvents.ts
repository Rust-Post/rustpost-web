import type { Identity } from "@rustpost/jmap-client";

/**
 * Settings and the mail module load identities separately; when a signature
 * changes in settings, the mail module hears about it here so new messages
 * use it at once.
 */
const target = new EventTarget();
const EVENT = "identity-changed";

export function announceIdentity(identity: Identity): void {
  target.dispatchEvent(new CustomEvent<Identity>(EVENT, { detail: identity }));
}

export function onIdentityChanged(listener: (identity: Identity) => void): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<Identity>).detail);
  target.addEventListener(EVENT, handler);
  return () => target.removeEventListener(EVENT, handler);
}
