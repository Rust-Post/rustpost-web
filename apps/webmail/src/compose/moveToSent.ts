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
 */
export async function moveToSent(client: JmapClient, accountId: Id, id: Id, folders: () => SentFolders, signal: AbortSignal): Promise<void> {
  // Mail can change between the two requests, and the folders too: then it is looked at again.
  for (let tries = 0; tries < TRIES; tries++) {
    const { list, state } = await client.call("Email/get", { accountId, ids: [id], properties: ["id", "mailboxIds"] }, signal);
    if (!list.some((email) => email.mailboxIds[folders().drafts ?? ""])) return;
    try {
      const response = await client.call("Email/set", { accountId, ifInState: state, update: { [id]: sentPatch(folders()) } }, signal);
      if (!response.notUpdated?.[id]) return;
    } catch (error) {
      if (!isStateMismatch(error)) throw error;
    }
  }
  throw new Error("not moved to Sent");
}
