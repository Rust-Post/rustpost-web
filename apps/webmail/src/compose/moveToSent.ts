import { MethodError, type Id, type JmapClient } from "@rustpost/jmap-client";

/** How often the move is tried while other mail changes. */
const TRIES = 5;

/** The folders' ids, as far as they exist. */
export interface SentFolders {
  drafts: Id | undefined;
  sent: Id | undefined;
}

/** What sending changes in the email that was sent. */
export function sentPatch({ drafts, sent }: SentFolders): Record<string, true | null> {
  return { ...(drafts && sent ? { [`mailboxIds/${drafts}`]: null, [`mailboxIds/${sent}`]: true } : {}), "keywords/$draft": null };
}

export function isStateMismatch(error: unknown): boolean {
  return error instanceof MethodError && error.type === "stateMismatch";
}

/**
 * Does it for a message that went out, when the server may not have: in Drafts
 * it would look like a draft. One that is elsewhere stays where it was put.
 * Fails when it stays in Drafts, also for want of a Sent folder. `refresh`
 * reads the folders again before another try.
 */
export async function moveToSent(client: JmapClient, accountId: Id, id: Id, folders: () => SentFolders, signal: AbortSignal, refresh?: () => Promise<void>): Promise<void> {
  // Mail can change between the two requests, and the folders too: then it is looked at again.
  for (let tries = 0; tries < TRIES; tries++) {
    if (tries > 0) await refresh?.();
    const { list, state } = await client.call("Email/get", { accountId, ids: [id], properties: ["id", "mailboxIds"] }, signal);
    if (!list.some((email) => email.mailboxIds[folders().drafts ?? ""])) return;
    const where = folders();
    if (!where.sent) {
      // Perhaps there is one by now.
      if (tries === 0 && refresh) continue;
      // It stays in Drafts, as no draft.
      await client.call("Email/set", { accountId, update: { [id]: sentPatch(where) } }, signal);
      throw new Error("no Sent folder");
    }
    try {
      const response = await client.call("Email/set", { accountId, ifInState: state, update: { [id]: sentPatch(where) } }, signal);
      if (!response.notUpdated?.[id]) return;
    } catch (error) {
      if (!isStateMismatch(error)) throw error;
    }
  }
  throw new Error("not moved to Sent");
}
