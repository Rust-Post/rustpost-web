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

export function takeOpenEventRequest(): OpenEventRequest | null {
  const request = pending;
  pending = null;
  return request;
}
