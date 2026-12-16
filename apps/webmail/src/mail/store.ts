import {
  CRYPTO_CAPABILITY,
  MethodError,
  NetworkError,
  NOTES_CAPABILITY,
  type Email,
  type EmailProperty,
  type Id,
  type Identity,
  type Keyword,
  type JmapClient,
  type Mailbox,
  type MailboxRole,
  type AssistantNote,
  type NoteKind,
  type PatchObject,
  type Session,
  type SetError,
} from "@rustpost/jmap-client";
import { useSyncExternalStore } from "react";
import { NoteContextController } from "./noteContext.ts";
import { folderFor, fromAssistant, isNote, loadNoteContext, NO_NOTE_CONTEXT } from "./notes.ts";

export const LIST_PROPERTIES = [
  "id",
  "threadId",
  "mailboxIds",
  "keywords",
  "receivedAt",
  "from",
  "to",
  "subject",
  "preview",
  "hasAttachment",
  "size",
] as const satisfies readonly EmailProperty[];

export type ListEmail = Pick<Email, (typeof LIST_PROPERTIES)[number]> & Pick<Email, "security">;

export const MESSAGE_PROPERTIES: EmailProperty[] = [
  ...LIST_PROPERTIES,
  "blobId",
  "cc",
  "bcc",
  "replyTo",
  "sender",
  "sentAt",
  "messageId",
  "inReplyTo",
  "references",
  "textBody",
  "htmlBody",
  "attachments",
  "bodyValues",
];

const MAILBOX_PROPERTIES: (keyof Mailbox)[] = [
  "id",
  "name",
  "parentId",
  "role",
  "sortOrder",
  "totalEmails",
  "unreadEmails",
  "totalThreads",
  "unreadThreads",
  "myRights",
  "isSubscribed",
];

export const PAGE_SIZE = 100;
/** The most messages asked for or deleted in one call: under the server's limits (maxObjectsInGet, maxObjectsInSet). */
const OBJECTS_LIMIT = 250;
/** How often a deletion checks again, when mail keeps changing between the check and the deletion. */
const DESTROY_TRIES = 5;
/** The most `Note/query` may be asked for. */
const NOTE_QUERY_LIMIT = 256;
/** How long a link waits for its message. */
export const LINK_TIMEOUT_MS = 15_000;
const FALLBACK_NAME = "attachment";
const SORT = [{ property: "receivedAt", isAscending: false }];

export type LoadStatus = "loading" | "ready" | "error";

export interface MailState {
  mailboxStatus: LoadStatus;
  mailboxes: Mailbox[];
  mailboxId: Id | null;
  search: string;
  /** In the notes folder, the kind its tab shows; null for all of them. */
  noteKind: NoteKind | null;
  listStatus: LoadStatus;
  ids: Id[];
  total: number;
  loadingMore: boolean;
  emails: Record<Id, ListEmail>;
  /** What the server records of the notes seen so far (in the notes folder, the trash, or opened), by email id. */
  notes: Record<Id, AssistantNote>;
  /** The message shown in the reading pane (the focused row). */
  selectedId: Id | null;
  /** All selected rows; one entry for a plain click, several for multi-select. */
  selection: Id[];
  /** Where a shift-click range starts. */
  anchorId: Id | null;
  messages: Record<Id, { status: LoadStatus; email?: Email }>;
  identities: Identity[];
  identityStatus: LoadStatus;
  /** Thread id to the ids of its emails, oldest first (conversation view). */
  threads: Record<Id, Id[]>;
}

const INITIAL: MailState = {
  mailboxStatus: "loading",
  mailboxes: [],
  mailboxId: null,
  search: "",
  noteKind: null,
  listStatus: "loading",
  ids: [],
  total: 0,
  loadingMore: false,
  emails: {},
  notes: {},
  selectedId: null,
  selection: [],
  anchorId: null,
  messages: {},
  identities: [],
  identityStatus: "loading",
  threads: {},
};

/**
 * What became of a link to a message (`MailStore.reveal`): it opened; the
 * message is in no folder any more; it could not be asked for, which was
 * reported; or the user picked something else meanwhile.
 */
export type Revealed = "opened" | "gone" | "failed" | "superseded";

/** Which list: a folder's, all of it, what a search finds in it, or (the notes folder) the notes of one kind. */
interface ListKey {
  mailboxId: Id;
  search: string;
  noteKind: NoteKind | null;
}

/** Some rows of a list, read in one request. */
interface Page {
  ids: Id[];
  total: number;
  queryState: string;
  emailState: string;
  emails: ListEmail[];
  /** What says which rows are notes, where that is asked for. */
  notes: AssistantNote[];
  /** The message asked for besides. */
  also: ListEmail | undefined;
}

/** What a link opens (`MailStore.reveal`). */
interface Linked {
  email: ListEmail;
  folder: Id;
  page: Page | null;
  /** The local changes, and the Email state, as of which it was read. */
  mutations: number;
  asOf: string;
}

/** A refused set operation, with the server's SetError. */
export type SetResult = { ok: true; id: Id } | { ok: false; error: SetError };

/** What a move did, so it can be undone. */
export interface MoveReceipt {
  ids: Id[];
  from: Id;
  to: Id;
}

/** Keyword changes that go with a move (junk and not junk). */
export type KeywordPatch = Record<string, true | null>;

/** A keyword as one token of a JMAP patch path (RFC 6901: `~` and `/` escaped). */
const pointerToken = (name: string) => name.replace(/~/g, "~0").replace(/\//g, "~1");

export class SetErrorFailure extends Error {
  readonly setError: SetError;
  constructor(setError: SetError) {
    super(`set failed: ${setError.type}`);
    this.name = "SetErrorFailure";
    this.setError = setError;
  }
}

/**
 * The notes of an answer. What says which messages are notes is extra: a
 * failed answer (`answer` throws) leaves them plain messages, and a note this
 * page cannot read is left out.
 */
function knownNotes(answer: () => AssistantNote[]): AssistantNote[] {
  try {
    return answer().filter(isNote);
  } catch {
    return [];
  }
}

export class MailStore {
  readonly client: JmapClient;
  readonly accountId: Id;
  session: Session | null = null;
  #state: MailState = INITIAL;
  #listeners = new Set<() => void>();
  #mailboxState: string | null = null;
  #queryState: string | null = null;
  /**
   * The server's Email state that everything on screen was read at: the rows,
   * and a message a link opened past them. A refresh reads nothing while the
   * server still has it, so it is null when something was read at another
   * state, or not read: the next refresh then reads it all.
   */
  #emailState: string | null = null;
  /** Bumped when the list's folder or search changes; stale answers are dropped. */
  #generation = 0;
  /**
   * Bumped when a local change starts and when it ends: what was read across
   * either may be from before the change ("Changes", rule 4).
   */
  #mutations = 0;
  /** Local changes the server has not answered yet. */
  #changing = 0;
  /** A read of the list that is still due, of at least `depth` rows if the list is the same by then. */
  #owed: { depth: number; generation: number } | null = null;
  /** Refreshes started, and the one on screen: one that started before it, as it ends later, is from before it. */
  #refreshes = 0;
  #shown = 0;
  /** The reads that were due, while they run. */
  #reading: Promise<void> | null = null;
  /** Bumped by every pick of the user: a folder, a tab, a search, a message, a link (reveal, rule 1). */
  #picks = 0;
  /** The request of the link followed last, while it waits. */
  #linking: AbortController | null = null;
  /** The message a link opened, while it is selected and in the open folder (reveal, rule 2). */
  #pinned: Id | null = null;
  #onError: (error: unknown) => void = () => {};

  /** `security` exists only on servers with the crypto capability (docs/crypto.md 5.2). */
  #withSecurity(properties: EmailProperty[]): EmailProperty[] {
    return this.session?.capabilities[CRYPTO_CAPABILITY] ? [...properties, "security"] : properties;
  }

  #listProperties(): EmailProperty[] {
    return this.#withSecurity([...LIST_PROPERTIES]);
  }

  #messageProperties(): EmailProperty[] {
    return this.#withSecurity(MESSAGE_PROPERTIES);
  }

  /** The notes folder and `Note/*` exist only on servers with the notes capability (virtual-folders.md 7). */
  get notesSupported(): boolean {
    return Boolean(this.session?.capabilities[NOTES_CAPABILITY]);
  }

  #mailboxProperties(): (keyof Mailbox)[] {
    return this.notesSupported ? [...MAILBOX_PROPERTIES, "isNotes"] : MAILBOX_PROPERTIES;
  }

  /** The banner, sources and card around the message in the reading pane, one request per message. */
  readonly noteContext: NoteContextController;

  constructor(client: JmapClient, accountId: Id) {
    this.client = client;
    this.accountId = accountId;
    this.noteContext = new NoteContextController((emailId, signal) => {
      if (!this.notesSupported) return Promise.resolve(NO_NOTE_CONTEXT);
      const trash = new Set(this.#state.mailboxes.filter((mailbox) => mailbox.role === "trash").map((mailbox) => mailbox.id));
      return loadNoteContext(this.client, this.accountId, emailId, trash, signal);
    });
    // A note opened in any folder is known as one from then on (replies, moves).
    this.noteContext.subscribe(() => {
      const opened = this.noteContext.getState();
      if (opened.status !== "ready") return;
      const known = [opened.context.note, opened.context.about?.note].filter((note) => note != null && this.#state.notes[note.id] !== note) as AssistantNote[];
      if (known.length > 0) this.#set({ notes: this.#mergeNotes(known) });
    });
  }

  /** Where background failures (polling, keyword updates) are reported. */
  setErrorHandler(handler: (error: unknown) => void): void {
    this.#onError = handler;
  }

  report = (error: unknown): void => {
    this.#onError(error);
  };

  getState = (): MailState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<MailState>) {
    this.#state = { ...this.#state, ...patch };
    if (this.#state.selectedId !== this.#pinned) this.#pinned = null;
    for (const listener of this.#listeners) listener();
  }

  #started: Promise<void> | null = null;

  /** First load: mailboxes, then the inbox list. Safe to call twice. */
  start(): Promise<void> {
    this.#started ??= this.#start().catch((error: unknown) => {
      this.#started = null;
      throw error;
    });
    return this.#started;
  }

  async #start(): Promise<void> {
    this.session = await this.client.session();
    const batch = this.client.batch();
    const mailboxes = batch.call("Mailbox/get", { accountId: this.accountId, ids: null, properties: this.#mailboxProperties() });
    try {
      const result = await batch.send();
      const response = result.get(mailboxes);
      this.#mailboxState = response.state;
      const inbox = response.list.find((mailbox) => mailbox.role === "inbox") ?? response.list[0];
      this.#set({ mailboxStatus: "ready", mailboxes: response.list });
      if (inbox) await this.openMailbox(inbox.id);
    } catch (error) {
      this.#set({ mailboxStatus: "error", listStatus: "error" });
      throw error;
    }
  }

  mailboxByRole(role: MailboxRole): Mailbox | undefined {
    return this.#state.mailboxes.find((mailbox) => mailbox.role === role);
  }

  #isNotesFolder(mailboxId: Id | null): boolean {
    return this.#state.mailboxes.some((mailbox) => mailbox.id === mailboxId && mailbox.isNotes === true);
  }

  /** Whether a folder's list asks which of its messages are notes: in the notes folder for its rows, in the trash to put them back. */
  #listsNotes(mailboxId: Id): boolean {
    const folder = this.#state.mailboxes.find((mailbox) => mailbox.id === mailboxId);
    return this.notesSupported && (folder?.isNotes === true || folder?.role === "trash");
  }

  /** Whether every one of these messages is known to be a note. */
  areNotes(ids: readonly Id[]): boolean {
    return ids.length > 0 && ids.every((id) => this.#state.notes[id] !== undefined);
  }

  /** Whether a message is an assistant's, which takes no replies, as far as this page knows. */
  fromAssistant(id: Id): boolean {
    return this.#state.notes[id] !== undefined || fromAssistant(this.#state.emails[id]);
  }

  /** Notes were deleted elsewhere (settings). */
  notesRemoved(): void {
    this.noteContext.reload();
    // What was read before is from before they were.
    this.#mutations++;
    this.#owe(0, this.#generation);
  }

  /** The user picked something: a link followed before gives way to it. */
  #pick(): number {
    this.#linking?.abort();
    this.#linking = null;
    return ++this.#picks;
  }

  /**
   * Opens a folder's list. In the notes folder `kind` picks a tab; a search
   * covers the whole folder, so it shows every kind.
   */
  openMailbox(mailboxId: Id, search = "", kind: NoteKind | null = null): Promise<void> {
    this.#pick();
    return this.#open(mailboxId, search, kind);
  }

  async #open(mailboxId: Id, search = "", kind: NoteKind | null = null): Promise<void> {
    const generation = ++this.#generation;
    const noteKind = kind && !search && this.#isNotesFolder(mailboxId) ? kind : null;
    const sameList = mailboxId === this.#state.mailboxId && search === this.#state.search && noteKind === this.#state.noteKind;
    this.#set({
      mailboxId,
      search,
      noteKind,
      listStatus: sameList && this.#state.ids.length > 0 ? "ready" : "loading",
      ids: sameList ? this.#state.ids : [],
      // The page being fetched, if any, was for the list before.
      loadingMore: false,
      selectedId: sameList ? this.#state.selectedId : null,
      selection: sameList ? this.#state.selection : [],
      anchorId: sameList ? this.#state.anchorId : null,
    });
    try {
      await this.#loadList(generation, 0, PAGE_SIZE, false);
    } catch (error) {
      if (generation === this.#generation) this.#set({ listStatus: "error" });
      this.#onError(error);
    }
  }

  /**
   * Searches the open folder; clearing the search shows all of it. The search
   * already shown asks nothing: the box is read again whenever the view is
   * drawn anew, which is no pick of the user's.
   */
  setSearch(text: string): Promise<void> {
    const { mailboxId, search } = this.#state;
    const next = text.trim();
    if (!mailboxId || next === search) return Promise.resolve();
    return this.openMailbox(mailboxId, next);
  }

  /** The tab of the notes folder: one kind of note, or all of them. */
  setNoteKind(kind: NoteKind | null): Promise<void> {
    const { mailboxId } = this.#state;
    if (!mailboxId || !this.#isNotesFolder(mailboxId)) return Promise.resolve();
    return this.openMailbox(mailboxId, "", kind);
  }

  /**
   * Opens a message a link names (a note's source, the note on a card): its
   * folder, with the message selected. Rules, checked by
   * store.reveal.model.test.ts:
   *
   * 1. What the user did last wins. A folder, tab, search, message or link
   *    picked after this link, or `cancelLink`, makes it open nothing,
   *    whatever answers later, and ends its request.
   * 2. A message it opened is selected, in a folder that holds it, and known
   *    (`emails`), so commands act on it, listed or not. It stays selected
   *    through refreshes until something else is selected or it leaves the
   *    folder.
   * 3. Nothing changes until it opens, all at once. A message that is gone,
   *    or that could not be had within LINK_TIMEOUT_MS, opens nothing.
   *
   * `opening` is called when it is about to open something.
   */
  async reveal(id: Id, opening?: () => void): Promise<Revealed> {
    const pick = this.#pick();
    const linking = new AbortController();
    this.#linking = linking;
    // Settles when the link gives way or its time is up, whatever the requests do.
    const ended = new Promise<never>((_resolve, reject) => {
      linking.signal.addEventListener("abort", () => reject(new NetworkError("a link that ended")));
    });
    const timer = setTimeout(() => linking.abort(), LINK_TIMEOUT_MS);
    try {
      let found: Linked | null;
      do {
        found = await Promise.race([this.#find(id, linking.signal), ended]);
        if (pick !== this.#picks) return "superseded";
        if (!found) return "gone";
        // Found in the open list, which is another one by now: a folder that was deleted or emptied, say.
      } while (!found.page && !this.#isOpen(found.folder));
      opening?.();
      this.#show(id, found);
      return "opened";
    } catch (error) {
      if (pick !== this.#picks) return "superseded";
      this.#onError(error);
      return "failed";
    } finally {
      clearTimeout(timer);
      if (this.#linking === linking) this.#linking = null;
    }
  }

  /** Whether a folder's whole list is the open one, and read. */
  #isOpen(folder: Id): boolean {
    const { mailboxId, search, noteKind, listStatus } = this.#state;
    return mailboxId === folder && !search && !noteKind && listStatus === "ready";
  }

  /**
   * A linked message, the folder to open it in and that folder's first page
   * (none when it is the open list), all read together. Null when it is gone.
   */
  async #find(id: Id, signal: AbortSignal): Promise<Linked | null> {
    const mutations = this.#mutations;
    const listed = this.#emailState;
    const response = await this.client.call("Email/get", { accountId: this.accountId, ids: [id], properties: this.#listProperties() }, signal);
    // The list was read meanwhile: it may know better.
    if (listed !== this.#emailState && response.state !== this.#emailState && !signal.aborted) return this.#find(id, signal);
    let email = response.list[0] as ListEmail | undefined;
    // Where it is now, which need not be where it was when the link was made, nor where it was an answer ago.
    // A link that ended asks nothing more.
    for (let tries = 0; email && tries < 3 && !signal.aborted; tries++) {
      const folder = folderFor(email.mailboxIds, this.#state.mailboxes, this.#state.mailboxId);
      if (!folder) return null;
      if (tries === 0 && this.#isOpen(folder)) return { email, folder, page: null, mutations, asOf: response.state };
      const page = await this.#readPage({ mailboxId: folder, search: "", noteKind: null }, 0, PAGE_SIZE, { also: id, signal });
      email = page.also;
      if (email?.mailboxIds[folder]) return { email, folder, page, mutations, asOf: page.emailState };
    }
    // It is somewhere, but moved at every look.
    if (email) throw new NetworkError("a message that keeps moving");
    return null;
  }

  /** Opens a linked message, at once (reveal, rule 3). */
  #show(id: Id, { email, folder, page, mutations, asOf }: Linked) {
    const { ids, emails } = this.#state;
    // The open list's row is at least as new as what the link asked for.
    const known = !page && ids.includes(id) && emails[id] ? emails[id] : email;
    if (page) {
      this.#generation++;
      this.#queryState = page.queryState;
      this.#emailState = page.emailState;
    }
    this.#set({
      ...(page
        ? { mailboxId: folder, search: "", noteKind: null, listStatus: "ready" as const, ids: page.ids, total: page.total, loadingMore: false, notes: this.#mergeNotes(page.notes) }
        : {}),
      emails: { ...emails, ...Object.fromEntries((page?.emails ?? []).map((row) => [row.id, row])), [id]: known },
      selectedId: id,
      selection: [id],
      anchorId: id,
    });
    this.#pinned = id;
    // Mail changed while it was read: the message may have left the folder, which a refresh tells.
    if (asOf !== this.#emailState || mutations !== this.#mutations || this.#changing > 0) this.#owe(0, this.#generation);
  }

  /** The user did something else: a link still on its way opens nothing (reveal, rule 1). */
  cancelLink(): void {
    this.#pick();
  }

  async loadMore(): Promise<void> {
    const { ids, total, loadingMore, listStatus } = this.#state;
    if (loadingMore || listStatus !== "ready" || ids.length >= total) return;
    const generation = this.#generation;
    this.#set({ loadingMore: true });
    try {
      await this.#loadList(generation, ids.length, PAGE_SIZE, true);
    } catch (error) {
      this.#onError(error);
    } finally {
      if (generation === this.#generation) this.#set({ loadingMore: false });
    }
  }

  /** The open list. */
  #list(): ListKey {
    const { mailboxId, search, noteKind } = this.#state;
    return { mailboxId: mailboxId ?? "", search, noteKind };
  }

  /**
   * A list's query in `batch`: `Note/query` for a tab of the notes folder,
   * `Email/query` otherwise. Both answer the same `QueryResponse`.
   */
  #query(batch: ReturnType<JmapClient["batch"]>, list: ListKey, position: number, limit: number) {
    const { mailboxId, search, noteKind } = list;
    if (noteKind) return batch.call("Note/query", { accountId: this.accountId, filter: { kind: noteKind, inNotesFolder: true }, position, limit: Math.min(limit, NOTE_QUERY_LIMIT) });
    const filter = { inMailbox: mailboxId, ...(search ? { text: search } : {}) };
    return batch.call("Email/query", { accountId: this.accountId, filter, sort: SORT, position, limit, calculateTotal: true });
  }

  /** Rows of a list, with the notes among them where the list asks for that, and one message more if `also` names it. */
  async #readPage(list: ListKey, position: number, limit: number, { also, signal }: { also?: Id; signal?: AbortSignal } = {}): Promise<Page> {
    const batch = this.client.batch();
    const properties = this.#listProperties();
    const query = this.#query(batch, list, position, limit);
    const get = batch.call("Email/get", { accountId: this.accountId, "#ids": query.ref("/ids"), properties });
    const notes = this.#listsNotes(list.mailboxId) ? batch.call("Note/get", { accountId: this.accountId, "#ids": query.ref("/ids") }) : null;
    const one = also ? batch.call("Email/get", { accountId: this.accountId, ids: [also], properties }) : null;
    const result = await batch.send(signal);
    const { ids, queryState, total } = result.get(query);
    const { list: emails, state } = result.get(get);
    return {
      ids,
      total: total ?? ids.length,
      queryState,
      emailState: state,
      emails: emails as ListEmail[],
      notes: notes ? knownNotes(() => result.get(notes).list) : [],
      also: one ? (result.get(one).list[0] as ListEmail | undefined) : undefined,
    };
  }

  /**
   * A list up to `depth` rows, of which `ids` were read: a query answers only
   * so many (256). One pass, whatever changes meanwhile, or a list of mail
   * that keeps changing would be read without end: rows that moved may then
   * be missing, for the next refresh to find.
   */
  async #readRest(generation: number, list: ListKey, ids: Id[], depth: number): Promise<Pick<Page, "ids" | "emails" | "notes">> {
    const all = new Set(ids);
    const emails: ListEmail[] = [];
    const notes: AssistantNote[] = [];
    for (let position = ids.length; position < depth && generation === this.#generation; ) {
      const page = await this.#readPage(list, position, depth - position);
      if (page.ids.length === 0) break;
      position += page.ids.length;
      for (const id of page.ids) all.add(id);
      emails.push(...page.emails);
      notes.push(...page.notes);
    }
    return { ids: [...all], emails, notes };
  }

  /** Notes merged into the state's. */
  #mergeNotes(list: AssistantNote[]): Record<Id, AssistantNote> {
    if (list.length === 0) return this.#state.notes;
    const notes = { ...this.#state.notes };
    for (const note of list) notes[note.id] = note;
    return notes;
  }

  /** Keeps the selection to rows that are still in the list. */
  #selectionFor(ids: Id[]): Pick<MailState, "selectedId" | "selection" | "anchorId"> {
    const present = new Set(ids);
    const { selectedId, selection, anchorId } = this.#state;
    const pinned = selectedId !== null && selectedId === this.#pinned;
    return {
      selectedId: selectedId && (present.has(selectedId) || pinned) ? selectedId : null,
      selection: selection.filter((id) => present.has(id) || (pinned && id === selectedId)),
      anchorId: anchorId && present.has(anchorId) ? anchorId : null,
    };
  }

  async #loadList(generation: number, position: number, limit: number, append: boolean): Promise<void> {
    const mutations = this.#mutations;
    const list = this.#list();
    const page = await this.#readPage(list, position, limit);
    if (generation !== this.#generation) return;
    if (append && (page.queryState !== this.#queryState || this.#state.ids.length !== position)) {
      // The list changed underneath; start over rather than mix two versions.
      return this.#loadList(generation, 0, position + limit, false);
    }
    const rest = append
      ? { ids: [...new Set([...this.#state.ids, ...page.ids])], emails: [], notes: [] }
      : await this.#readRest(generation, list, page.ids, Math.min(limit, page.total));
    if (generation !== this.#generation) return;
    this.#queryState = page.queryState;
    // Not read: the pages before this one, and a message a link opened, which may be past them.
    const unread = append || this.#pinned !== null;
    this.#emailState = !unread || page.emailState === this.#emailState ? page.emailState : null;
    const emails = { ...this.#state.emails };
    for (const email of [...page.emails, ...rest.emails]) emails[email.id] = email;
    const { ids } = rest;
    this.#set({
      listStatus: "ready",
      ids,
      total: page.total,
      emails,
      notes: this.#mergeNotes([...page.notes, ...rest.notes]),
      ...this.#selectionFor(ids),
    });
    // Shown all the same, as there is nothing else to show; but it is read again.
    if (mutations !== this.#mutations || this.#changing > 0) this.#owe(position + limit, generation);
  }

  /**
   * Polling step: asks for mailboxes, the current query and the Email state in
   * one request, and only fetches or redraws what changed. It reads at least
   * `depth` rows, and all those on screen.
   */
  async refresh(depth = 0): Promise<void> {
    const { mailboxId } = this.#state;
    if (!mailboxId) return;
    const refreshing = ++this.#refreshes;
    const wanted = Math.max(PAGE_SIZE, this.#state.ids.length, depth);
    const list = this.#list();
    const generation = this.#generation;
    const mutations = this.#mutations;
    const batch = this.client.batch();
    const mailboxes = batch.call("Mailbox/get", { accountId: this.accountId, ids: null, properties: this.#mailboxProperties() });
    const query = this.#query(batch, list, 0, wanted);
    const state = batch.call("Email/get", { accountId: this.accountId, ids: [], properties: ["id"] });
    const result = await batch.send();
    if (mutations !== this.#mutations || refreshing < this.#shown) return this.#owe(depth, generation);
    this.#shown = refreshing;
    const mailboxResponse = result.get(mailboxes);
    if (mailboxResponse.state !== this.#mailboxState) {
      this.#mailboxState = mailboxResponse.state;
      this.#set({ mailboxes: mailboxResponse.list });
    }
    if (generation !== this.#generation) return;
    const queryResponse = result.get(query);
    const emailState = result.get(state).state;
    const failed = this.#state.listStatus === "error";
    if (!failed && queryResponse.queryState === this.#queryState && emailState === this.#emailState) return;

    const fetch = this.client.batch();
    const pinned = this.#pinned;
    const asked = pinned && !queryResponse.ids.includes(pinned) ? [...queryResponse.ids, pinned] : queryResponse.ids;
    const getCall = fetch.call("Email/get", { accountId: this.accountId, ids: asked, properties: this.#listProperties() });
    const notesCall = this.#listsNotes(mailboxId) ? fetch.call("Note/get", { accountId: this.accountId, ids: queryResponse.ids }) : null;
    const fetched = await fetch.send();
    const get = fetched.get(getCall);
    const rest = await this.#readRest(generation, list, queryResponse.ids, Math.min(wanted, queryResponse.total ?? 0));
    if (generation !== this.#generation) return;
    if (mutations !== this.#mutations || refreshing < this.#shown) return this.#owe(depth, generation);
    if (this.#changing > 0) this.#owe(depth, generation);
    const rows = [...(get.list as ListEmail[]), ...rest.emails];
    // The message a link opened, gone from the folder: it goes as a row would.
    if (pinned && this.#pinned === pinned && !rows.find((email) => email.id === pinned)?.mailboxIds?.[mailboxId]) this.#pinned = null;
    this.#queryState = queryResponse.queryState;
    // A link may have opened a message since the rows were asked for.
    this.#emailState = this.#pinned === null || rows.some((email) => email.id === this.#pinned) ? get.state : null;
    const emails = { ...this.#state.emails };
    for (const email of rows) emails[email.id] = email;
    // Full messages whose keywords or folders changed elsewhere follow along.
    const messages = { ...this.#state.messages };
    for (const email of rows) {
      const full = messages[email.id]?.email;
      if (full) messages[email.id] = { status: "ready", email: { ...full, keywords: email.keywords, mailboxIds: email.mailboxIds } };
    }
    const { ids } = rest;
    this.#set({
      // A list that had failed is back.
      ...(failed ? { listStatus: "ready" as const } : {}),
      ids,
      total: queryResponse.total ?? ids.length,
      emails,
      messages,
      notes: this.#mergeNotes([...(notesCall ? knownNotes(() => fetched.get(notesCall).list) : []), ...rest.notes]),
      ...this.#selectionFor(ids),
    });
  }

  // Selection -----------------------------------------------------------------

  /** A plain click: this row only. */
  select(id: Id | null): void {
    this.#pick();
    const { selectedId, selection } = this.#state;
    if (id === selectedId && selection.length === (id ? 1 : 0)) return;
    this.#set({ selectedId: id, selection: id ? [id] : [], anchorId: id });
  }

  /** Ctrl/Cmd-click or a row checkbox: add or remove one row. */
  toggleSelected(id: Id): void {
    this.#pick();
    const { selection, selectedId } = this.#state;
    // A single focused row counts as selected, so the first toggle keeps it.
    const current = selection.length === 0 && selectedId ? [selectedId] : selection;
    const selected = current.includes(id);
    const next = selected ? current.filter((other) => other !== id) : [...current, id];
    this.#set({
      selection: next,
      selectedId: selected ? (next.length === 1 ? next[0]! : selectedId === id ? null : selectedId) : id,
      anchorId: id,
    });
  }

  /** Shift-click: everything between the anchor and this row. */
  selectRange(id: Id, order?: Id[]): void {
    const { anchorId, selectedId } = this.#state;
    const ids = order ?? this.#state.ids;
    const anchor = anchorId ?? selectedId ?? id;
    const from = ids.indexOf(anchor);
    const to = ids.indexOf(id);
    if (from === -1 || to === -1) {
      this.select(id);
      return;
    }
    this.#pick();
    const [start, end] = from <= to ? [from, to] : [to, from];
    this.#set({ selection: ids.slice(start, end + 1), selectedId: id, anchorId: anchor });
  }

  selectAll(): void {
    this.#pick();
    const { ids } = this.#state;
    this.#set({ selection: [...ids], anchorId: ids[0] ?? null });
  }

  clearSelection(): void {
    this.#set({ selection: this.#state.selectedId ? [this.#state.selectedId] : [] });
  }

  /** What commands act on: the selection, or the message in the reading pane. */
  targets(): Id[] {
    const { selection, selectedId } = this.#state;
    if (selection.length > 0) return selection;
    return selectedId ? [selectedId] : [];
  }

  // Changes -------------------------------------------------------------------
  //
  // Moves and deletions show before the server answers. Rules, checked by
  // store.changes.model.test.ts:
  //
  // 1. A change that failed never puts rows into another list than the one
  //    it took them from: the user may have opened another folder meanwhile,
  //    and what is deleted there would be these messages.
  // 2. What the user selected since then stays selected.
  // 3. After a move, a deletion or any change that failed, the list is read
  //    again, even when the server's states say that nothing changed: the
  //    rows on screen may not be the server's. It reads as many rows as
  //    there were before the change.
  // 4. What was read while a change started or ended, or while one was under
  //    way, may be from before it: it is read again when the change is over.
  //    Until then a refresh that met a change's start or end shows nothing.
  //    Each such end causes one read, so reading does not go on by itself.
  // 5. Deleting for good deletes only what the server has in the folder then:
  //    a list can be wrong, and this cannot be undone.

  /** Puts back what a failed change took out of the list, where the list is still as the change left it (rules 1 and 2). */
  #takeBack(before: MailState, after: MailState, pinned: Id | null) {
    const now = this.#state;
    const sameList = now.ids === after.ids;
    const sameSelection = sameList && now.selectedId === after.selectedId && now.selection === after.selection;
    this.#set({
      ...(sameList ? { ids: before.ids, total: before.total } : {}),
      ...(now.mailboxes === after.mailboxes ? { mailboxes: before.mailboxes } : {}),
      ...(sameSelection ? { selectedId: before.selectedId, selection: before.selection, anchorId: before.anchorId } : {}),
    });
    if (sameSelection) this.#pinned = pinned;
  }

  /** Makes a read due, as deep as any due before it for the same list. */
  #due(depth: number, generation: number): void {
    const owed = this.#owed;
    // What the open list is due stays due, whatever an older read of another list still asks for.
    if (owed?.generation === this.#generation && generation !== this.#generation) return;
    this.#owed = owed?.generation === generation ? { depth: Math.max(depth, owed.depth), generation } : { depth, generation };
  }

  #changeStarts(): void {
    this.#changing++;
    this.#mutations++;
  }

  /** A change ended: the server made it, refused it or was never asked. `depth`: the list is to be read again (rule 3). */
  #changeEnds(depth?: number, generation = this.#generation): Promise<void> {
    this.#changing--;
    this.#mutations++;
    if (depth !== undefined) this.#due(depth, generation);
    return this.#readOwed();
  }

  /** Notes that the list is to be read again: when the changes under way are over, or now if there are none (rule 4). */
  #owe(depth: number, generation: number): void {
    this.#due(depth, generation);
    if (this.#changing === 0) void this.#readOwed().catch(() => {});
  }

  /**
   * Reads the list and the folders, whatever their states say, if that is
   * due. One read at a time: what becomes due during one is read after it, so
   * that deleting message after message does not read the list for each.
   */
  #readOwed(): Promise<void> {
    if (!this.#owed) return Promise.resolve();
    this.#reading ??= this.#readWhileOwed();
    return this.#reading;
  }

  async #readWhileOwed(): Promise<void> {
    let failure: { error: unknown } | null = null;
    try {
      do {
        const { depth, generation } = this.#owed!;
        this.#owed = null;
        this.#queryState = null;
        this.#mailboxState = null;
        // One that failed does not stop what became due meanwhile.
        await this.refresh(generation === this.#generation ? depth : 0).catch((error: unknown) => {
          failure = { error };
          if (this.#owed) this.#due(depth, generation);
        });
        // With a change under way its end reads, or this would go on until then.
      } while (this.#owed && this.#changing === 0);
    } finally {
      this.#reading = null;
    }
    if (failure) throw (failure as { error: unknown }).error;
  }

  /**
   * Sends `Email/set` updates and reports refused ones. Returns the ids the
   * server accepted. Throws on transport or method errors. The state in the
   * answer is not recorded: what others changed just before was not read.
   */
  async #updateEmails(patches: Record<Id, PatchObject>): Promise<Id[]> {
    const response = await this.client.call("Email/set", { accountId: this.accountId, update: patches });
    const refused = Object.entries(response.notUpdated ?? {});
    if (refused.length > 0) {
      const [id, setError] = refused[0]!;
      this.#onError(new MethodError("Email/set", id, { ...setError }));
    }
    return Object.keys(patches).filter((id) => !response.notUpdated?.[id]);
  }

  /**
   * Sets or clears keywords, optimistically, and reverts if the server
   * refuses. Several keywords change together, in one patch per email (a
   * category written in two cases), each named exactly as the email has
   * it.
   */
  setKeyword(ids: Id[], keyword: "$seen" | "$flagged", value: boolean): Promise<void>;
  setKeyword(ids: Id[], keywords: readonly Keyword[], value: boolean): Promise<void>;
  async setKeyword(ids: Id[], keyword: Keyword | readonly Keyword[], value: boolean): Promise<void> {
    const names = typeof keyword === "string" ? [keyword] : [...keyword];
    if (names.length === 0) return;
    const before = this.#state;
    const changed = ids.filter((id) => {
      const email = before.emails[id];
      return email && names.some((name) => Boolean(email.keywords[name]) !== value);
    });
    if (changed.length === 0) return;
    this.#changeStarts();

    const emails = { ...before.emails };
    const messages = { ...before.messages };
    const unreadDelta = new Map<Id, number>();
    for (const id of changed) {
      const email = emails[id]!;
      const keywords = { ...email.keywords };
      for (const name of names) {
        if (value) keywords[name] = true;
        else delete keywords[name];
      }
      emails[id] = { ...email, keywords };
      const full = messages[id]?.email;
      if (full) messages[id] = { status: "ready", email: { ...full, keywords } };
      if (names.includes("$seen") && Boolean(email.keywords.$seen) !== value) {
        for (const mailboxId of Object.keys(email.mailboxIds)) {
          unreadDelta.set(mailboxId, (unreadDelta.get(mailboxId) ?? 0) + (value ? -1 : 1));
        }
      }
    }
    const mailboxes = before.mailboxes.map((mailbox) => {
      const delta = unreadDelta.get(mailbox.id);
      return delta ? { ...mailbox, unreadEmails: Math.max(0, mailbox.unreadEmails + delta) } : mailbox;
    });
    this.#set({ emails, messages, mailboxes });

    const revert = (failed: Id[]) => {
      const now = this.#state;
      const restored = { ...now.emails };
      const restoredMessages = { ...now.messages };
      for (const id of failed) {
        if (before.emails[id]) restored[id] = before.emails[id];
        const full = restoredMessages[id]?.email;
        if (full && before.emails[id]) {
          restoredMessages[id] = { status: "ready", email: { ...full, keywords: before.emails[id].keywords } };
        }
      }
      // Only a change of $seen moved the counts.
      this.#set({ emails: restored, messages: restoredMessages, ...(unreadDelta.size > 0 ? { mailboxes: before.mailboxes } : {}) });
    };

    const patch: PatchObject = Object.fromEntries(names.map((name) => [`keywords/${pointerToken(name)}`, value ? true : null]));
    try {
      const accepted = await this.#updateEmails(Object.fromEntries(changed.map((id) => [id, patch])));
      const failed = changed.filter((id) => !accepted.includes(id));
      if (failed.length > 0) revert(failed);
      void this.#changeEnds(failed.length > 0 ? 0 : undefined).catch(() => {});
    } catch (error) {
      revert(changed);
      this.#onError(error);
      // The server may have made it all the same.
      void this.#changeEnds(0).catch(() => {});
    }
  }

  /**
   * The row to select after `removed` leave the list: the next one, else the
   * previous. None after a message that was not in the list (a link opened
   * it): no row is next to it, and opening one would mark it read.
   */
  #nextAfter(removed: Set<Id>): Id | null {
    const { ids, selectedId } = this.#state;
    if (!selectedId || !removed.has(selectedId)) return selectedId;
    const index = ids.indexOf(selectedId);
    if (index === -1) return null;
    for (let i = index + 1; i < ids.length; i++) if (!removed.has(ids[i]!)) return ids[i]!;
    for (let i = index - 1; i >= 0; i--) if (!removed.has(ids[i]!)) return ids[i]!;
    return null;
  }

  /** Takes emails out of the visible list and the folder counts, before the server answers. */
  #removeLocally(ids: Id[], to: Id | null) {
    const state = this.#state;
    const removed = new Set(ids);
    const next = this.#nextAfter(removed);
    const counts = new Map<Id, { total: number; unread: number }>();
    const bump = (mailboxId: Id, total: number, unread: number) => {
      const entry = counts.get(mailboxId) ?? { total: 0, unread: 0 };
      counts.set(mailboxId, { total: entry.total + total, unread: entry.unread + unread });
    };
    for (const id of ids) {
      const email = state.emails[id];
      if (!email) continue;
      const unread = email.keywords.$seen ? 0 : 1;
      if (state.mailboxId) bump(state.mailboxId, -1, -unread);
      if (to) bump(to, 1, unread);
    }
    const mailboxes = state.mailboxes.map((mailbox) => {
      const change = counts.get(mailbox.id);
      return change
        ? {
            ...mailbox,
            totalEmails: Math.max(0, mailbox.totalEmails + change.total),
            unreadEmails: Math.max(0, mailbox.unreadEmails + change.unread),
          }
        : mailbox;
    });
    const remaining = state.ids.filter((id) => !removed.has(id));
    this.#set({
      ids: remaining,
      total: Math.max(0, state.total - (state.ids.length - remaining.length)),
      mailboxes,
      selectedId: next,
      selection: next ? [next] : [],
      anchorId: next,
    });
  }

  /**
   * Moves emails from the open folder to another one (also archive, delete to
   * the trash, junk). Returns what moved so the caller can offer undo, or null
   * if nothing did.
   */
  async move(ids: Id[], to: Id, keywords: KeywordPatch = {}): Promise<MoveReceipt | null> {
    const from = this.#state.mailboxId;
    if (!from) return null;
    const moving = ids.filter((id) => this.#state.emails[id] && (from !== to || Object.keys(keywords).length > 0));
    if (moving.length === 0) return null;
    this.#changeStarts();
    const generation = this.#generation;
    const before = this.#state;
    const pinned = this.#pinned;
    if (from !== to) this.#removeLocally(moving, to);
    const after = this.#state;
    const patch = (): PatchObject => ({
      ...(from !== to ? { [`mailboxIds/${from}`]: null, [`mailboxIds/${to}`]: true } : {}),
      ...Object.fromEntries(Object.entries(keywords).map(([keyword, value]) => [`keywords/${keyword}`, value])),
    });
    try {
      const accepted = await this.#updateEmails(Object.fromEntries(moving.map((id) => [id, patch()])));
      void this.#changeEnds(before.ids.length, generation).catch(this.report);
      return accepted.length > 0 ? { ids: accepted, from, to } : null;
    } catch (error) {
      this.#takeBack(before, after, pinned);
      this.#onError(error);
      // Said already; the poller asks again.
      void this.#changeEnds(before.ids.length, generation).catch(() => {});
      return null;
    }
  }

  /** Moves emails back where they came from. */
  async undoMove(receipt: MoveReceipt, keywords: KeywordPatch = {}): Promise<void> {
    this.#changeStarts();
    const state = this.#state;
    if (state.mailboxId === receipt.from) {
      // Put the rows back where they were, so the list does not jump.
      const back = new Set(receipt.ids);
      const ids = [...back, ...state.ids.filter((id) => !back.has(id))].sort((a, b) =>
        (state.emails[b]?.receivedAt ?? "").localeCompare(state.emails[a]?.receivedAt ?? ""),
      );
      this.#set({ ids, total: state.total + receipt.ids.length });
    }
    try {
      await this.#updateEmails(
        Object.fromEntries(
          receipt.ids.map((id) => [
            id,
            {
              [`mailboxIds/${receipt.to}`]: null,
              [`mailboxIds/${receipt.from}`]: true,
              ...Object.fromEntries(Object.entries(keywords).map(([keyword, value]) => [`keywords/${keyword}`, value])),
            },
          ]),
        ),
      );
    } catch (error) {
      this.#onError(error);
    }
    await this.#changeEnds(0).catch(this.report);
  }

  /** Deletes emails for good (`Email/set destroy`). Only used in the trash, after confirmation. Returns how many went. */
  async destroy(ids: Id[]): Promise<number> {
    const folder = this.#state.mailboxId;
    const asked = ids.filter((id) => this.#state.emails[id]);
    if (!folder || asked.length === 0) return 0;
    this.#changeStarts();
    const generation = this.#generation;
    const before = this.#state;
    const pinned = this.#pinned;
    this.#removeLocally(asked, null);
    const after = this.#state;
    let destroyed = 0;
    try {
      for (let i = 0; i < asked.length; i += OBJECTS_LIMIT) destroyed += await this.#destroyIn(folder, asked.slice(i, i + OBJECTS_LIMIT));
      void this.#changeEnds(before.ids.length, generation).catch(this.report);
    } catch (error) {
      if (destroyed === 0) this.#takeBack(before, after, pinned);
      this.#onError(error);
      void this.#changeEnds(before.ids.length, generation).catch(() => {});
    }
    return destroyed;
  }

  /** Deletes for good those of `ids` that are in `folder`, as of the moment they are deleted ("Changes", rule 5). */
  async #destroyIn(folder: Id, ids: Id[]): Promise<number> {
    for (let tries = 1; ; tries++) {
      const { list, state } = await this.client.call("Email/get", { accountId: this.accountId, ids, properties: ["id", "mailboxIds"] });
      const there = list.filter((email) => email.mailboxIds[folder]).map((email) => email.id);
      if (there.length === 0) return 0;
      try {
        const response = await this.client.call("Email/set", { accountId: this.accountId, ifInState: state, destroy: there });
        const refused = Object.entries(response.notDestroyed ?? {});
        if (refused.length > 0) this.#onError(new MethodError("Email/set", refused[0]![0], { ...refused[0]![1] }));
        return response.destroyed?.length ?? 0;
      } catch (error) {
        // Mail changed since: perhaps one of these was put back.
        if (!(error instanceof MethodError && error.type === "stateMismatch") || tries === DESTROY_TRIES) throw error;
      }
    }
  }

  /** Every email id in a folder (for "Empty folder"), up to `limit`. */
  async allIdsIn(mailboxId: Id, limit = 256): Promise<Id[]> {
    const response = await this.client.call("Email/query", {
      accountId: this.accountId,
      filter: { inMailbox: mailboxId },
      sort: SORT,
      position: 0,
      limit,
    });
    return response.ids;
  }

  /** Deletes everything in a folder for good. */
  async emptyMailbox(mailboxId: Id): Promise<number> {
    const ids = await this.allIdsIn(mailboxId);
    if (ids.length === 0) return 0;
    this.#changeStarts();
    let destroyed = 0;
    try {
      for (let i = 0; i < ids.length; i += OBJECTS_LIMIT) destroyed += await this.#destroyIn(mailboxId, ids.slice(i, i + OBJECTS_LIMIT));
    } catch (error) {
      void this.#changeEnds(0).catch(() => {});
      if (destroyed === 0) throw error;
      // Some went: that is said too.
      this.#onError(error);
      return destroyed;
    }
    await this.#changeEnds(0).catch(this.report);
    // No pick of the user's: that was a request ago.
    if (this.#state.mailboxId === mailboxId) await this.#open(mailboxId);
    return destroyed;
  }

  // Folders -------------------------------------------------------------------

  async #mailboxSet(args: { create?: Record<string, unknown>; update?: Record<Id, PatchObject>; destroy?: Id[]; onDestroyRemoveEmails?: boolean }): Promise<SetResult> {
    this.#changeStarts();
    let response;
    try {
      response = await this.client.call("Mailbox/set", { accountId: this.accountId, ...args });
    } catch (error) {
      // The server may have made it all the same.
      void this.#changeEnds(0).catch(() => {});
      throw error;
    }
    void this.#changeEnds().catch(() => {});
    const error =
      Object.values(response.notCreated ?? {})[0] ?? Object.values(response.notUpdated ?? {})[0] ?? Object.values(response.notDestroyed ?? {})[0];
    await this.reloadMailboxes();
    if (error) return { ok: false, error };
    const created = Object.values(response.created ?? {})[0];
    return { ok: true, id: created?.id ?? Object.keys(response.updated ?? {})[0] ?? response.destroyed?.[0] ?? "" };
  }

  async reloadMailboxes(signal?: AbortSignal): Promise<void> {
    const response = await this.client.call("Mailbox/get", { accountId: this.accountId, ids: null, properties: this.#mailboxProperties() }, signal);
    this.#mailboxState = response.state;
    this.#set({ mailboxes: response.list });
  }

  createMailbox(name: string, parentId: Id | null): Promise<SetResult> {
    return this.#mailboxSet({ create: { k1: { name: name.trim(), parentId, isSubscribed: true } } });
  }

  renameMailbox(id: Id, name: string): Promise<SetResult> {
    return this.#mailboxSet({ update: { [id]: { name: name.trim() } } });
  }

  moveMailbox(id: Id, parentId: Id | null): Promise<SetResult> {
    return this.#mailboxSet({ update: { [id]: { parentId } } });
  }

  async destroyMailbox(id: Id, removeEmails: boolean): Promise<SetResult> {
    const result = await this.#mailboxSet({ destroy: [id], onDestroyRemoveEmails: removeEmails });
    if (result.ok && this.#state.mailboxId === id) {
      const inbox = this.mailboxByRole("inbox");
      if (inbox) await this.#open(inbox.id);
    }
    return result;
  }

  // Messages and threads --------------------------------------------------------

  #loading = new Map<Id, Promise<Email | undefined>>();

  /** Loads the full message (headers, body values, attachments) once. */
  loadMessage(id: Id): Promise<Email | undefined> {
    const existing = this.#state.messages[id];
    if (existing?.status === "ready") return Promise.resolve(existing.email);
    const pending = this.#loading.get(id);
    if (pending) return pending;
    this.#set({ messages: { ...this.#state.messages, [id]: { status: "loading" } } });
    const load = this.client
      .call("Email/get", {
        accountId: this.accountId,
        ids: [id],
        properties: this.#messageProperties(),
        fetchHTMLBodyValues: true,
        fetchTextBodyValues: true,
        maxBodyValueBytes: 2_000_000,
      })
      .then((response) => {
        const email = response.list[0];
        this.#set({
          messages: { ...this.#state.messages, [id]: email ? { status: "ready", email } : { status: "error" } },
        });
        return email;
      })
      .catch((error: unknown) => {
        this.#set({ messages: { ...this.#state.messages, [id]: { status: "error" } } });
        this.#onError(error);
        return undefined;
      })
      .finally(() => this.#loading.delete(id));
    this.#loading.set(id, load);
    return load;
  }

  /** Forgets a cached message so the next load fetches it again (an edited draft). */
  forgetMessage(id: Id): void {
    if (!this.#state.messages[id]) return;
    const messages = { ...this.#state.messages };
    delete messages[id];
    this.#set({ messages });
  }

  /** Bumped when the threads are forgotten; an answer to what was asked before is not remembered. */
  #threadGeneration = 0;

  /** Forgets which messages the conversations have, so that they are asked for again. */
  forgetThreads(): void {
    this.#threadGeneration++;
    this.#set({ threads: {} });
  }

  /** Conversation view: the thread's email ids and their full messages, in one request. */
  async loadThread(threadId: Id): Promise<void> {
    if (this.#state.threads[threadId]) return;
    const generation = this.#threadGeneration;
    const batch = this.client.batch();
    const thread = batch.call("Thread/get", { accountId: this.accountId, ids: [threadId] });
    const get = batch.call("Email/get", {
      accountId: this.accountId,
      "#ids": thread.ref("/list/*/emailIds"),
      properties: this.#messageProperties(),
      fetchHTMLBodyValues: true,
      fetchTextBodyValues: true,
      maxBodyValueBytes: 2_000_000,
    });
    try {
      const result = await batch.send();
      const emailIds = result.get(thread).list[0]?.emailIds ?? [];
      const messages = { ...this.#state.messages };
      for (const email of result.get(get).list) messages[email.id] = { status: "ready", email };
      this.#set({ messages, ...(generation === this.#threadGeneration ? { threads: { ...this.#state.threads, [threadId]: emailIds } } : {}) });
    } catch (error) {
      this.#onError(error);
    }
  }

  // Identities ------------------------------------------------------------------

  #identities: Promise<void> | null = null;

  /** The user's sending addresses (primary first). Needs the submission capability. */
  loadIdentities(): Promise<Identity[]> {
    this.#identities ??= this.client
      .call("Identity/get", { accountId: this.accountId, ids: null })
      .then((response) => {
        this.#set({ identities: response.list, identityStatus: "ready" });
        if (response.list.length === 0) this.#identities = null; // Asked again next time.
      })
      .catch((error: unknown) => {
        this.#identities = null;
        this.#set({ identityStatus: "error" });
        throw error;
      });
    // As they are now: a signature may have been edited since they were loaded.
    return this.#identities.then(() => this.#state.identities);
  }

  async updateIdentity(id: Id, patch: Partial<Pick<Identity, "name" | "textSignature" | "htmlSignature">>): Promise<SetResult> {
    const response = await this.client.call("Identity/set", { accountId: this.accountId, update: { [id]: patch } });
    const error = response.notUpdated?.[id];
    if (error) return { ok: false, error };
    this.#set({
      identities: this.#state.identities.map((identity) => (identity.id === id ? { ...identity, ...patch } : identity)),
    });
    return { ok: true, id };
  }

  /** A signature edited in settings. */
  applyIdentity(identity: Identity): void {
    this.#set({ identities: this.#state.identities.map((candidate) => (candidate.id === identity.id ? identity : candidate)) });
  }

  /** After sending or saving: folder counts and the list catch up. */
  touched(): void {
    this.#mutations++;
    void this.refresh().catch(this.report);
  }

  /** Marks the original of a reply or forward (best effort). */
  async markOriginal(id: Id, keyword: "$answered" | "$forwarded"): Promise<void> {
    try {
      await this.#updateEmails({ [id]: { [`keywords/${keyword}`]: true } });
    } catch {
      // Cosmetic only; the message was sent.
    }
  }

  downloadUrl(blobId: Id, name: string | null, type: string): string | null {
    if (!this.session) return null;
    return this.client.downloadUrl(this.session, this.accountId, blobId, name ?? FALLBACK_NAME, type);
  }
}

export function useMailState<T>(store: MailStore, select: (state: MailState) => T): T {
  return useSyncExternalStore(
    store.subscribe,
    () => select(store.getState()),
    () => select(store.getState()),
  );
}
