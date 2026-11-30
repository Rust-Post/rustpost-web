/**
 * Requests from other modules to show something in the calendar ("View in
 * calendar" in the invitation banner). The shell mounts one module at a
 * time, so the request waits here until the calendar module starts.
 */
export interface OpenEventRequest {
  /** Defaults to the user's own account. */
  accountId?: string;
  eventId: string;
}

let pending: OpenEventRequest | null = null;

export function requestOpenEvent(request: OpenEventRequest): void {
  pending = request;
}

/**
 * The request waiting, if any. It stays until `settleOpenEventRequest`:
 * the module can mount twice in a row (a remount while it loads, or React's
 * strict mode), and a request taken by the first mount would be lost.
 */
export function pendingOpenEventRequest(): OpenEventRequest | null {
  return pending;
}

/** Marks `request` handled, unless a newer one has replaced it. */
export function settleOpenEventRequest(request: OpenEventRequest): void {
  if (pending === request) pending = null;
}
