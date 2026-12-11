import type { Mailbox } from "@rustpost/jmap-client";

/**
 * Special folders cannot be renamed, moved or deleted (webmail v2 contract).
 * The notes folder can be deleted, but not renamed or moved (virtual-folders.md 2).
 */
export function canRename(mailbox: Mailbox): boolean {
  return !mailbox.role && !mailbox.isNotes && mailbox.myRights.mayRename;
}

/** Whether a subfolder can be made in a folder: never in the notes folder. */
export function canCreateChild(mailbox: Mailbox): boolean {
  return !mailbox.isNotes && mailbox.myRights.mayCreateChild;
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
