/**
 * The notes an assistant writes into the notes folder (docs/virtual-folders.md
 * in the server repository): titles, folder rules, and the one request the
 * reading pane makes for each message it shows. The labels are in noteLabels.ts.
 */

import { isNoteKind, type AssistantNote, type Email, type Id, type JmapClient, type Mailbox, type NoteKind } from "@rustpost/jmap-client";

/** The subject prefix the server writes for each kind (`[Brief] title`), always in English. */
const SUBJECT_PREFIX: Record<NoteKind, string> = {
  brief: "[Brief]",
  summary: "[Summary]",
  note: "[Note]",
  tasks: "[Tasks]",
};

/** A note's title: its subject without the prefix of its kind, which the chip says. */
export function noteTitle(subject: string | null | undefined, kind: NoteKind): string {
  const text = (subject ?? "").trim();
  const prefix = SUBJECT_PREFIX[kind];
  return text.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase() ? text.slice(prefix.length).trim() : text;
}

export function isNotesFolder(mailbox: Pick<Mailbox, "isNotes"> | undefined | null): boolean {
  return mailbox?.isNotes === true;
}

/**
 * Whether messages may be moved or dropped into a folder. The notes folder
 * takes only notes, which may come back to it (an undo, a restore from the
 * trash), although its rights say that nothing can be added
 * (virtual-folders.md 2, rule 1).
 */
export function acceptsMessages(mailbox: Pick<Mailbox, "isNotes" | "myRights">, allNotes: boolean): boolean {
  return isNotesFolder(mailbox) ? allNotes : mailbox.myRights.mayAddItems !== false;
}

/** A note's preview, which the server takes from its Markdown, without the marks. */
export function notePreview(preview: string): string {
  return preview
    .replace(/\*\*|__|`+/g, "")
    .replace(/(^|\s)(?:#{1,6}|[-*] \[[ xX]\])(?=\s)/g, "$1")
    .replace(/^\s*[-*]\s/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The folder to open a linked message in: the one open now if it holds it, the notes folder for a note, else a folder that is not the trash. */
export function folderFor(mailboxIds: Record<Id, true>, mailboxes: readonly Mailbox[], current: Id | null): Id | null {
  const ids = Object.keys(mailboxIds);
  if (current && ids.includes(current)) return current;
  const held = mailboxes.filter((mailbox) => ids.includes(mailbox.id));
  const rank = (mailbox: Mailbox) => (mailbox.isNotes ? 0 : mailbox.role === "trash" || mailbox.role === "junk" ? 2 : 1);
  return [...held].sort((a, b) => rank(a) - rank(b))[0]?.id ?? ids[0] ?? null;
}

/** A message a note names, with what a link to it shows. */
export type LinkedEmail = Pick<Email, "id" | "subject" | "receivedAt" | "mailboxIds" | "preview">;

/** What the reading pane shows around one message (see noteContext.ts). */
export interface NoteContext {
  /** The message itself when it is a note. */
  note: AssistantNote | null;
  /** The messages the note drew on, those still there, in the order the note gives them. */
  sources: LinkedEmail[];
  /** The newest note about the message that is not in the trash, with its email. */
  about: { note: AssistantNote; email: LinkedEmail } | null;
}

export const NO_NOTE_CONTEXT: NoteContext = { note: null, sources: [], about: null };

/** How many notes about a message are looked at, to skip those in the trash. */
const ABOUT_LIMIT = 5;
const LINKED_PROPERTIES = ["id", "subject", "receivedAt", "mailboxIds", "preview"] as const;

const isString = (value: unknown): value is string => typeof value === "string";
const isIdList = (value: unknown): value is Id[] => Array.isArray(value) && value.every(isString);

/** Whether an answer is a note this page can show (a kind it knows); anything else is left out, not trusted. */
export function isNote(value: unknown): value is AssistantNote {
  if (typeof value !== "object" || value === null) return false;
  const note = value as Partial<AssistantNote>;
  return isString(note.id) && isNoteKind(note.kind) && isString(note.clientName) && isString(note.createdAt) && isIdList(note.about) && isIdList(note.sources);
}

function isLinked(value: unknown): value is LinkedEmail {
  if (typeof value !== "object" || value === null) return false;
  const email = value as Partial<LinkedEmail>;
  return isString(email.id) && isString(email.receivedAt) && typeof email.mailboxIds === "object" && email.mailboxIds !== null;
}

/**
 * One request for everything the reading pane shows around a message: whether
 * it is a note, with its sources, and the newest note about it. Back-references
 * chain the calls, so it is one round trip whatever the answers.
 */
export async function loadNoteContext(
  client: JmapClient,
  accountId: Id,
  emailId: Id,
  trashIds: ReadonlySet<Id>,
  signal: AbortSignal,
): Promise<NoteContext> {
  const batch = client.batch();
  const self = batch.call("Note/get", { accountId, ids: [emailId] });
  const sources = batch.call("Email/get", { accountId, "#ids": self.ref("/list/*/sources"), properties: [...LINKED_PROPERTIES] });
  const about = batch.call("Note/query", { accountId, filter: { about: emailId }, limit: ABOUT_LIMIT });
  const aboutNotes = batch.call("Note/get", { accountId, "#ids": about.ref("/ids") });
  const aboutEmails = batch.call("Email/get", { accountId, "#ids": about.ref("/ids"), properties: [...LINKED_PROPERTIES] });
  const result = await batch.send(signal);

  const note = result.get(self).list.find((candidate) => candidate.id === emailId);
  const own = isNote(note) ? note : null;
  const linked = own ? result.get(sources).list.filter(isLinked) : [];
  const order = new Map(own?.sources.map((id, index) => [id, index]));
  linked.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  const notes = new Map(result.get(aboutNotes).list.filter(isNote).map((candidate) => [candidate.id, candidate]));
  const emails = new Map(result.get(aboutEmails).list.filter(isLinked).map((email) => [email.id, email]));
  let newest: NoteContext["about"] = null;
  // Newest first; a note the user deleted (only in the trash) is not shown as the word on this message.
  for (const id of result.get(about).ids) {
    const candidate = notes.get(id);
    const email = emails.get(id);
    if (!candidate || !email || id === emailId) continue;
    const folders = Object.keys(email.mailboxIds);
    if (folders.length > 0 && folders.every((folder) => trashIds.has(folder))) continue;
    newest = { note: candidate, email };
    break;
  }
  return { note: own, sources: linked, about: newest };
}
