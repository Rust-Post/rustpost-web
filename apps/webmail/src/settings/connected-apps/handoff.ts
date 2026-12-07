/**
 * What a Connected apps page hands to the page that takes its place when the
 * shell is built anew for another account (auth/session.tsx). The page that
 * learnt that the account changed goes away with the shell of the account
 * before, in the middle of one operation: reading the list again until it is
 * the signed-in account's. The operation is one, however many shells it
 * crosses, so everything it has to remember crosses with it, here, and
 * nothing of it lives in a page alone.
 *
 * The rules:
 *
 * 1. A handoff waits only across that step. The page leaves it before it
 *    reads the session again, since the new shell starts before the page
 *    resumes, and takes it back when no shell was built (the same account
 *    after all, a request that failed or was given up).
 * 2. The page the new shell opens takes it when it starts, once: after that
 *    nothing waits, and a page opened later starts with nothing.
 * 3. A session that ends (sign-out, expiry) drops it: it is not for whoever
 *    signs in next.
 * 4. The lists in a row that were another account's than the session's are
 *    counted over the whole operation, not per page: after MAX_STRAY_LISTS
 *    of them the page stops asking and shows an error, whichever shells
 *    asked. A server whose list and session name each other's account in
 *    turn would otherwise have the shell built again without end, each new
 *    page counting from zero.
 * 5. The count belongs to one operation. A list the page can show, or an
 *    answer it cannot read, ends the operation; the next one starts from
 *    zero, and only the user starts it: by opening the page, with "Try
 *    again", or with a removal the server refuses.
 */
export interface Handoff {
  /**
   * The account a removal was for when the server refused it because another
   * one is signed in now (docs/mcp.md 6.3), for the next page to say; null
   * when there is none.
   */
  refusedFrom: string | null;
  /** Lists in a row, so far, that were another account's than the session's. */
  strays: number;
}

/**
 * How many lists in a row may be another account's than the one the session
 * names before the page stops asking: each one costs a session reload and a
 * new list, and often a new shell.
 */
export const MAX_STRAY_LISTS = 3;

let pending: Handoff | null = null;

export function leaveHandoff(handoff: Handoff): void {
  pending = { ...handoff };
}

/**
 * The handoff waiting, if any. It stays until `settleHandoff`: the page can
 * mount twice in a row (React's strict mode), and a handoff taken by the
 * first mount would be lost.
 */
export function pendingHandoff(): Handoff | null {
  return pending;
}

/** Nothing waits any more: a page holds the handoff, no shell was built for another account, or the session ended. */
export function settleHandoff(): void {
  pending = null;
}
