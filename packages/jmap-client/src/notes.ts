/**
 * The notes an assistant writes over MCP into the notes folder: `Note/get`,
 * `Note/query` and the `isNotes` mailbox property. See section 7 of
 * `docs/virtual-folders.md` in the server repository.
 */
import type { GetResponse, Id, QueryResponse, ResultReference, UTCDate } from "./types.ts";

/** Needed in `using` for `Note/*`; also tells that mailboxes carry `isNotes`. */
export const NOTES_CAPABILITY = "https://rustpost.org/ns/jmap/notes";

/** The kinds of note, a fixed list. */
export const NOTE_KINDS = ["brief", "summary", "note", "tasks"] as const;

export type NoteKind = (typeof NOTE_KINDS)[number];

export function isNoteKind(value: unknown): value is NoteKind {
  return typeof value === "string" && (NOTE_KINDS as readonly string[]).includes(value);
}

/** `accountCapabilities["https://rustpost.org/ns/jmap/notes"]`. */
export interface NotesAccountCapability {
  kinds: string[];
}

/**
 * What the server records about a note next to its email; the id is the
 * email's. Named apart from the JSContact `Note` of contacts.ts.
 */
export interface AssistantNote {
  id: Id;
  kind: NoteKind;
  /** The assistant's own name for the note (`daily-2026-12-10`), or null. */
  key: string | null;
  clientId: string;
  /** The client's name, as the server cleaned it. */
  clientName: string;
  createdAt: UTCDate;
  /** Emails the note is about, those that still exist. */
  about: Id[];
  /** Emails the note drew on, those that still exist. */
  sources: Id[];
  /** Still in the notes folder (the user may have moved or copied it out). */
  inNotesFolder: boolean;
}

export type NoteProperty = keyof AssistantNote;

/** `Note/get`: `ids` is required (email ids; an email that is not a note is in `notFound`). */
export interface NoteGetArgs {
  accountId: Id;
  ids?: Id[];
  "#ids"?: ResultReference;
  properties?: NoteProperty[];
}

export interface NoteFilter {
  kind?: NoteKind;
  /** An email id: the notes about that email. */
  about?: Id;
  clientId?: string;
  inNotesFolder?: boolean;
}

/** `Note/query`: newest first, no sort argument; `limit` is at most 256. */
export interface NoteQueryArgs {
  accountId: Id;
  filter?: NoteFilter;
  position?: number;
  limit?: number;
}

export interface NoteMethodMap {
  "Note/get": { args: NoteGetArgs; response: GetResponse<AssistantNote> };
  "Note/query": { args: NoteQueryArgs; response: QueryResponse };
}
