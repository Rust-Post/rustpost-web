import type { Mailbox } from "@rustmail/jmap-client";

/** Special folders cannot be renamed, moved or deleted (webmail v2 contract). */
export function canRename(mailbox: Mailbox): boolean {
  return !mailbox.role && mailbox.myRights.mayRename;
}

export function canDelete(mailbox: Mailbox): boolean {
  return !mailbox.role && mailbox.myRights.mayDelete;
}

/** Folder names are path segments on the server (IMAP uses `/`). */
export function folderNameProblem(name: string): "empty" | "slash" | null {
  if (!name.trim()) return "empty";
  if (name.includes("/")) return "slash";
  return null;
}
