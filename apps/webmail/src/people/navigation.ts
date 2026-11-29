/**
 * Requests from other modules to show something in People ("Open contact"
 * and "View in directory" from a name in the reading pane). The shell mounts
 * one module at a time, so the request waits here until People starts.
 */
export interface OpenContactRequest {
  accountId: string;
  id: string;
}

let pending: OpenContactRequest | null = null;

export function requestOpenContact(request: OpenContactRequest): void {
  pending = request;
}

export function takeOpenContactRequest(): OpenContactRequest | null {
  const request = pending;
  pending = null;
  return request;
}
