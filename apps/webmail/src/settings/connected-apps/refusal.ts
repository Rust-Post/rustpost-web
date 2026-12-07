/**
 * A removal the server refused because another account is signed in now
 * (docs/mcp.md 6.3). The page that learnt it goes away with the shell of the
 * account before (auth/session.tsx), so the refusal waits here for the page
 * the new shell opens, which says it.
 */
export interface RefusedRemoval {
  /** The account the removal was for. */
  from: string;
}

let pending: RefusedRemoval | null = null;

export function leaveRefusedRemoval(from: string): void {
  pending = { from };
}

/**
 * The refusal waiting, if any. It stays until `settleRefusedRemoval`: the
 * page can mount twice in a row (React's strict mode), and a refusal taken
 * by the first mount would be lost.
 */
export function pendingRefusedRemoval(): RefusedRemoval | null {
  return pending;
}

/** Nothing waits any more: a page holds the refusal, or the account did not change after all. */
export function settleRefusedRemoval(): void {
  pending = null;
}
