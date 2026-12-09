/**
 * What a Connected apps page gives the page that takes its place when the
 * shell is built anew for another account. The page that learnt that the
 * account changed goes away with the shell of the account before, in the
 * middle of one operation: reading the list again until it is the signed-in
 * account's. The operation is one, however many shells it crosses, so what it
 * has to remember crosses with it.
 *
 * The page passes the handoff to the session read (`reload` in
 * auth/session.tsx), and the answer that builds the new shell puts it in that
 * shell for its first Connected apps page to take: auth/controller.ts holds
 * the rules of who gets it (1 to 4 there). The rule of the count is this one:
 *
 * 5. The lists in a row that were another account's than the session's are
 *    counted over the whole operation, whichever shells asked for them: after
 *    MAX_STRAY_LISTS of them the page stops asking and shows an error. A
 *    server whose list and session name each other's account in turn would
 *    otherwise have the shell built again without end, each new page counting
 *    from zero. A list the page can show, or an answer it cannot read, ends
 *    the operation (`afterList`); the next one starts from zero, and only the
 *    user starts it: by opening the page, with "Try again", or with a removal
 *    the server refuses.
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

/**
 * What the page does with a list answer, `strays` being the count so far:
 * show it (the operation ends, and the count with it), stop asking, or read
 * the session again. `listed` is the account the list is for, or null when
 * the answer is not a list the page can read.
 */
export type ListStep = { kind: "show" } | { kind: "stop"; strays: number } | { kind: "ask"; strays: number };

export function afterList(strays: number, listed: string | null, signedIn: string): ListStep {
  if (listed === null || listed === signedIn) return { kind: "show" };
  const next = strays + 1;
  return next >= MAX_STRAY_LISTS ? { kind: "stop", strays: next } : { kind: "ask", strays: next };
}
