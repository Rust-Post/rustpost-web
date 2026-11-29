import {
  PRINCIPALS_CAPABILITY,
  RUSTPOST_CONTACTS_CAPABILITY,
  contactsAccounts,
  type AddressBook,
  type AddressBookSetArgs,
  type ContactCard,
  type ContactCardFilter,
  type ContactCardProperty,
  type ContactCardSetArgs,
  type ContactsAccount,
  type Expansion,
  type Id,
  type ImportReport,
  type JmapClient,
  type LetterIndexEntry,
  type OnDuplicate,
  type PatchObject,
  type Principal,
  type RustPostContactsCapability,
  type SetError,
  type SetResponse,
} from "@rustpost/jmap-client";
import { useSyncExternalStore } from "react";
import { PAGE_SIZE, pagesFor } from "./jump.ts";
import { exportBlobId, memberValuesOf } from "./requests.ts";

/**
 * The People module's data (contacts.md 5 and 7): accounts with address
 * books, the visible list window by position with its letter index, and
 * groups. The server sorts and searches; the client keeps sparse windows
 * and asks for the pages the list shows. Refreshing compares states every
 * 30 seconds and on focus (section 5.1).
 */

export type LoadStatus = "loading" | "ready" | "error";

export const LIST_PROPERTIES: ContactCardProperty[] = ["id", "uid", "addressBookIds", "kind", "name", "emails", "organizations", "media", "members"];

/** An address book as the module shows it. */
export interface BookRef {
  /** `accountId/bookId`: the key of settings and selections. */
  key: string;
  accountId: Id;
  book: AddressBook;
  kind: ContactsAccount["kind"];
  /** Group title for shared books: the owner's name. */
  ownerName: string;
}

export interface ListQuery {
  accountId: Id;
  filter?: ContactCardFilter;
  sort: "given" | "surname";
}

export interface ListState {
  key: string;
  query: ListQuery | null;
  status: LoadStatus;
  total: number;
  /** Card ids by query position; holes are not loaded yet. */
  ids: (Id | undefined)[];
  letters: LetterIndexEntry[];
}

export interface PeopleState {
  status: LoadStatus;
  accounts: ContactsAccount[];
  books: Record<Id, AddressBook[]>;
  owners: Record<Id, string>;
  rustpost: RustPostContactsCapability | null;
  counts: Record<string, number>;
  list: ListState;
  /** Cards read for the list, by `accountId/id`. */
  cards: Record<string, ContactCard>;
  /** Moves whenever a change was made or seen, so open views read again. */
  version: number;
  /** Card state strings per account, for the photo cache key. */
  cardStates: Record<Id, string>;
}

const EMPTY_LIST: ListState = { key: "", query: null, status: "loading", total: 0, ids: [], letters: [] };

const INITIAL: PeopleState = {
  status: "loading",
  accounts: [],
  books: {},
  owners: {},
  rustpost: null,
  counts: {},
  list: EMPTY_LIST,
  cards: {},
  version: 0,
  cardStates: {},
};

/** A refused set operation, with the server's SetError. */
export class PeopleSetError extends Error {
  readonly setError: SetError;
  readonly id: string;
  constructor(id: string, setError: SetError) {
    super(`set failed: ${setError.type}`);
    this.name = "PeopleSetError";
    this.id = id;
    this.setError = setError;
  }
}

function firstFailure(response: SetResponse<unknown>): PeopleSetError | null {
  for (const map of [response.notCreated, response.notUpdated, response.notDestroyed]) {
    const entry = Object.entries(map ?? {})[0];
    if (entry) return new PeopleSetError(entry[0], entry[1]);
  }
  return null;
}

export const cardKey = (accountId: Id, id: Id) => `${accountId}/${id}`;

/** The book references, own books first (default first), then shared by owner, then the directory. */
export function bookRefs(accounts: ContactsAccount[], books: Record<Id, AddressBook[]>, owners: Record<Id, string>): BookRef[] {
  const refs: BookRef[] = [];
  for (const account of accounts) {
    const list = [...(books[account.id] ?? [])].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    for (const book of list) refs.push({ key: cardKey(account.id, book.id), accountId: account.id, book, kind: account.kind, ownerName: owners[account.id] ?? account.name });
  }
  return refs;
}

export class PeopleStore {
  readonly client: JmapClient;
  #state: PeopleState = INITIAL;
  #listeners = new Set<() => void>();
  #bookStates: Record<Id, string> = {};
  #token = 0;
  #pending = new Set<string>();
  #onError: (error: unknown) => void = () => {};

  constructor(client: JmapClient) {
    this.client = client;
  }

  getState = (): PeopleState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  setErrorHandler(handler: (error: unknown) => void): void {
    this.#onError = handler;
  }

  report = (error: unknown): void => this.#onError(error);

  #set(patch: Partial<PeopleState>) {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  get ownAccountId(): Id | null {
    return this.#state.accounts.find((account) => account.kind === "own")?.id ?? null;
  }

  get directoryAccountId(): Id | null {
    return this.#state.accounts.find((account) => account.kind === "directory")?.id ?? null;
  }

  // Loading -------------------------------------------------------------------

  async start(): Promise<void> {
    try {
      await this.#loadSession(true);
      this.#set({ status: "ready" });
      void this.loadCounts().catch(this.report);
    } catch (error) {
      this.#set({ status: this.#state.accounts.length > 0 ? "ready" : "error" });
      throw error;
    }
  }

  async #loadSession(refresh: boolean): Promise<void> {
    const session = await this.client.session(refresh);
    const accounts = contactsAccounts(session);
    const own = accounts.find((account) => account.kind === "own");
    const rustpost = own ? ((session.accounts[own.id]?.accountCapabilities[RUSTPOST_CONTACTS_CAPABILITY] as RustPostContactsCapability | undefined) ?? null) : null;
    const batch = this.client.batch();
    const gets = accounts.map((account) => [account.id, batch.call("AddressBook/get", { accountId: account.id, ids: null })] as const);
    const shared = accounts.filter((account) => account.kind === "shared");
    const owners =
      own && session.capabilities[PRINCIPALS_CAPABILITY]
        ? shared.map((account) => {
            const query = batch.call("Principal/query", { accountId: own.id, filter: { email: account.name }, limit: 1 });
            return [account.id, batch.call("Principal/get", { accountId: own.id, "#ids": query.ref("/ids"), properties: ["id", "name", "email"] })] as const;
          })
        : [];
    const result = accounts.length > 0 ? await batch.send() : null;
    const books: Record<Id, AddressBook[]> = {};
    for (const [accountId, handle] of gets) {
      try {
        const response = result!.get(handle);
        books[accountId] = response.list;
        this.#bookStates[accountId] = response.state;
      } catch {
        books[accountId] = this.#state.books[accountId] ?? [];
      }
    }
    const ownerNames: Record<Id, string> = {};
    for (const [accountId, handle] of owners) {
      try {
        const principal = result!.get(handle).list[0];
        if (principal?.name) ownerNames[accountId] = principal.name;
      } catch {
        // The login stands in for the name.
      }
    }
    this.#set({ accounts, books, owners: ownerNames, rustpost });
  }

  async #reloadBooks(): Promise<void> {
    const batch = this.client.batch();
    const gets = this.#state.accounts.map((account) => [account.id, batch.call("AddressBook/get", { accountId: account.id, ids: null })] as const);
    if (gets.length === 0) return;
    const result = await batch.send();
    const books = { ...this.#state.books };
    for (const [accountId, handle] of gets) {
      const response = result.get(handle);
      books[accountId] = response.list;
      this.#bookStates[accountId] = response.state;
    }
    this.#set({ books });
  }

  /** How many cards each book holds, for the book list. */
  async loadCounts(): Promise<void> {
    const refs = bookRefs(this.#state.accounts, this.#state.books, this.#state.owners);
    if (refs.length === 0) return;
    const batch = this.client.batch();
    const handles = refs.map((ref) => [ref.key, batch.call("ContactCard/query", { accountId: ref.accountId, filter: { inAddressBook: ref.book.id }, limit: 1, calculateTotal: true })] as const);
    const result = await batch.send();
    const counts: Record<string, number> = { ...this.#state.counts };
    for (const [key, handle] of handles) {
      try {
        counts[key] = result.get(handle).total ?? 0;
      } catch {
        // Keep the last count.
      }
    }
    this.#set({ counts });
  }

  // The list window ---------------------------------------------------------------

  /** Shows a query; the first page and the letter index load at once. */
  async setQuery(query: ListQuery | null): Promise<void> {
    const key = JSON.stringify(query);
    if (key === this.#state.list.key && this.#state.list.status !== "error") return;
    this.#token++;
    this.#pending.clear();
    this.#set({ list: { ...EMPTY_LIST, key, query, status: query ? "loading" : "ready" } });
    if (query) await this.#loadPages([0], true);
  }

  /** Reads the current query again, keeping what is on screen meanwhile. */
  async reloadList(): Promise<void> {
    const list = this.#state.list;
    if (!list.query) return;
    const loaded = [...new Set(list.ids.flatMap((id, index) => (id ? [Math.floor(index / PAGE_SIZE) * PAGE_SIZE] : [])))].slice(0, 6);
    this.#token++;
    this.#pending.clear();
    await this.#loadPages(loaded.length > 0 ? loaded : [0], true, true);
  }

  /** Asks for the pages a visible range needs. */
  ensureRange(start: number, end: number): void {
    const list = this.#state.list;
    if (!list.query || list.status === "loading") return;
    const missing = pagesFor(start, end, list.total).filter((page) => {
      const top = Math.min(list.total, page + PAGE_SIZE);
      for (let position = page; position < top; position++) if (!list.ids[position]) return !this.#pending.has(`${list.key}@${page}`);
      return false;
    });
    if (missing.length > 0) void this.#loadPages(missing, false).catch(this.report);
  }

  async #loadPages(pages: number[], withIndex: boolean, replace = false): Promise<void> {
    const list = this.#state.list;
    const query = list.query;
    if (!query) return;
    const token = this.#token;
    for (const page of pages) this.#pending.add(`${list.key}@${page}`);
    const batch = this.client.batch();
    const sort = [{ property: query.sort === "surname" ? ("name/surname" as const) : ("name/given" as const), isAscending: true }];
    const calls = pages.map((position) => {
      const ids = batch.call("ContactCard/query", { accountId: query.accountId, ...(query.filter ? { filter: query.filter } : {}), sort, position, limit: PAGE_SIZE, calculateTotal: true });
      const get = batch.call("ContactCard/get", { accountId: query.accountId, "#ids": ids.ref("/ids"), properties: LIST_PROPERTIES });
      return { position, ids, get };
    });
    const index = withIndex ? batch.call("ContactIndex/get", { accountId: query.accountId, ...(query.filter ? { filter: query.filter } : {}), sort: query.sort === "surname" ? "name/surname" : "name/given" }) : null;
    try {
      const result = await batch.send();
      if (token !== this.#token) return;
      const current = this.#state.list;
      const ids = replace ? [] : [...current.ids];
      const cards = { ...this.#state.cards };
      let total = current.total;
      let state: string | undefined;
      for (const call of calls) {
        const response = result.get(call.ids);
        const got = result.get(call.get);
        total = response.total ?? total;
        state = got.state;
        response.ids.forEach((id, offset) => {
          ids[response.position + offset] = id;
        });
        for (const card of got.list) cards[cardKey(query.accountId, card.id)] = card;
      }
      ids.length = Math.min(ids.length, total);
      let letters = current.letters;
      if (index) {
        try {
          letters = result.get(index).letters;
        } catch {
          letters = [];
        }
      }
      this.#set({
        list: { ...current, status: "ready", total, ids, letters },
        cards,
        ...(state ? { cardStates: { ...this.#state.cardStates, [query.accountId]: state } } : {}),
      });
    } catch (error) {
      if (token === this.#token && this.#state.list.ids.length === 0) this.#set({ list: { ...this.#state.list, status: "error" } });
      throw error;
    } finally {
      for (const page of pages) this.#pending.delete(`${list.key}@${page}`);
    }
  }

  /** The polling step: compares states and reloads what moved. */
  async refresh(): Promise<void> {
    const accounts = this.#state.accounts;
    if (accounts.length === 0) return;
    const batch = this.client.batch();
    const calls = accounts.map((account) => ({
      accountId: account.id,
      books: batch.call("AddressBook/get", { accountId: account.id, ids: [] }),
      cards: batch.call("ContactCard/get", { accountId: account.id, ids: [] }),
    }));
    const result = await batch.send();
    let booksMoved = false;
    let cardsMoved = false;
    const cardStates = { ...this.#state.cardStates };
    for (const call of calls) {
      if (result.get(call.books).state !== this.#bookStates[call.accountId]) booksMoved = true;
      const state = result.get(call.cards).state;
      if (state !== this.#state.cardStates[call.accountId]) cardsMoved = true;
      cardStates[call.accountId] = state;
    }
    if (booksMoved) await this.#reloadBooks();
    if (booksMoved || cardsMoved || this.#state.list.status === "error") await this.changed();
    else this.#set({ cardStates });
  }

  /** After a change: the list, the counts and every open view read again. */
  async changed(): Promise<void> {
    this.#set({ version: this.#state.version + 1 });
    await Promise.all([this.reloadList(), this.loadCounts()]);
  }

  // Reading -------------------------------------------------------------------------

  async getCard(accountId: Id, id: Id): Promise<ContactCard | null> {
    const response = await this.client.call("ContactCard/get", { accountId, ids: [id] });
    const card = response.list[0] ?? null;
    if (card) this.#set({ cards: { ...this.#state.cards, [cardKey(accountId, id)]: { ...this.#state.cards[cardKey(accountId, id)], ...card } } });
    return card;
  }

  /** Cards matching a filter, up to `limit`, sorted by first name. */
  async findCards(accountId: Id, filter: ContactCardFilter, limit = 50, properties: ContactCardProperty[] = LIST_PROPERTIES): Promise<ContactCard[]> {
    const batch = this.client.batch();
    const ids = batch.call("ContactCard/query", { accountId, filter, sort: [{ property: "name/given", isAscending: true }], limit });
    const get = batch.call("ContactCard/get", { accountId, "#ids": ids.ref("/ids"), properties });
    const result = await batch.send();
    return result.get(get).list;
  }

  /** Individuals of one book matching some text: "Add members" (section 7.1). */
  async findPeopleIn(accountId: Id, bookId: Id, text: string): Promise<ContactCard[]> {
    return this.findCards(accountId, { operator: "AND", conditions: [{ inAddressBook: bookId }, { kind: "individual" }, { text }] }, 20);
  }

  /** Groups of one book, or of several books of one account. */
  async groupsIn(accountId: Id, bookIds: Id[]): Promise<ContactCard[]> {
    if (bookIds.length === 0) return [];
    const books: ContactCardFilter = bookIds.length === 1 ? { inAddressBook: bookIds[0] } : { operator: "OR", conditions: bookIds.map((id) => ({ inAddressBook: id })) };
    return this.findCards(accountId, { operator: "AND", conditions: [{ kind: "group" }, books] }, 500, ["id", "uid", "addressBookIds", "kind", "name", "members"]);
  }

  /** The groups a card is in (any of the values that name it, section 2.7). */
  async groupsOf(accountId: Id, card: Pick<ContactCard, "uid" | "emails">): Promise<ContactCard[]> {
    const conditions = memberValuesOf(card).map((value) => ({ hasMember: value }));
    return this.findCards(accountId, { operator: "AND", conditions: [{ kind: "group" }, { operator: "OR", conditions }] }, 100, ["id", "uid", "addressBookIds", "kind", "name", "members"]);
  }

  /**
   * A group's members, paired with their member values: cards found by UID
   * (with or without `urn:uuid:`), `mailto:` values as addresses, and the
   * rest unresolved.
   */
  async membersOf(accountId: Id, group: ContactCard): Promise<{ resolved: { member: string; card: ContactCard | null; email: string | null }[]; unresolved: string[] }> {
    const members = Object.keys(group.members ?? {});
    const uids = members.filter((member) => !member.startsWith("mailto:"));
    const conditions = uids.flatMap((member) => {
      const bare = member.replace(/^urn:uuid:/, "");
      return member === bare ? [{ uid: member }] : [{ uid: member }, { uid: bare }];
    });
    const cards = conditions.length > 0 ? await this.findCards(accountId, { operator: "OR", conditions }, 500, [...LIST_PROPERTIES, "phones"]) : [];
    const resolved: { member: string; card: ContactCard | null; email: string | null }[] = [];
    const unresolved: string[] = [];
    for (const member of members) {
      if (member.startsWith("mailto:")) {
        resolved.push({ member, card: null, email: decodeURIComponent(member.slice(7)) });
        continue;
      }
      const bare = member.replace(/^urn:uuid:/, "");
      const card = cards.find((candidate) => candidate.uid === member || candidate.uid === bare);
      if (card) resolved.push({ member, card, email: null });
      else unresolved.push(member);
    }
    return { resolved, unresolved };
  }

  async expand(accountId: Id, id: Id): Promise<Expansion> {
    return this.client.call("ContactGroup/expand", { accountId, id });
  }

  // Changing cards --------------------------------------------------------------------

  async #cardSet(accountId: Id, args: Omit<ContactCardSetArgs, "accountId">): Promise<SetResponse<ContactCard>> {
    const response = await this.client.call("ContactCard/set", { accountId, ...args });
    const failure = firstFailure(response);
    await this.changed().catch(this.report);
    if (failure) throw failure;
    return response;
  }

  async createCard(accountId: Id, body: Record<string, unknown>): Promise<ContactCard> {
    const response = await this.#cardSet(accountId, { create: { c1: body } });
    return { ...(body as unknown as ContactCard), ...response.created?.c1 } as ContactCard;
  }

  async updateCard(accountId: Id, id: Id, patch: PatchObject): Promise<void> {
    await this.#cardSet(accountId, { update: { [id]: patch } });
  }

  async updateCards(accountId: Id, updates: Record<Id, PatchObject>): Promise<void> {
    await this.#cardSet(accountId, { update: updates });
  }

  async destroyCards(accountId: Id, ids: Id[]): Promise<void> {
    await this.#cardSet(accountId, { destroy: ids });
  }

  async moveCards(accountId: Id, ids: Id[], bookId: Id): Promise<void> {
    await this.#cardSet(accountId, { update: Object.fromEntries(ids.map((id) => [id, { addressBookIds: { [bookId]: true } }])) });
  }

  // Books ---------------------------------------------------------------------------

  async #bookSet(args: AddressBookSetArgs): Promise<SetResponse<AddressBook>> {
    const response = await this.client.call("AddressBook/set", args);
    const failure = firstFailure(response);
    await this.#reloadBooks().catch(this.report);
    await this.changed().catch(this.report);
    if (failure) throw failure;
    return response;
  }

  async createBook(name: string): Promise<Id> {
    const accountId = this.ownAccountId;
    if (!accountId) return "";
    const response = await this.#bookSet({ accountId, create: { b1: { name } } });
    return response.created?.b1?.id ?? "";
  }

  async updateBook(accountId: Id, id: Id, patch: PatchObject): Promise<void> {
    await this.#bookSet({ accountId, update: { [id]: patch } });
  }

  async destroyBook(accountId: Id, id: Id): Promise<void> {
    await this.#bookSet({ accountId, destroy: [id], onDestroyRemoveContents: true });
  }

  async setDefaultBook(accountId: Id, id: Id): Promise<void> {
    await this.#bookSet({ accountId, onSuccessSetIsDefault: id });
  }

  // Import, export, photos ------------------------------------------------------------

  async importFile(accountId: Id, bookId: Id, file: Blob, onDuplicate: OnDuplicate, onProgress?: (loaded: number, total: number) => void): Promise<ImportReport> {
    const upload = await this.client.upload(file, "text/vcard", { accountId, onProgress });
    const report = await this.client.call("ContactCard/import", { accountId, addressBookId: bookId, blobId: upload.blobId, onDuplicate });
    await this.changed().catch(this.report);
    return report;
  }

  async uploadPhoto(accountId: Id, photo: Blob): Promise<{ blobId: Id; type: string }> {
    const upload = await this.client.upload(photo, photo.type || "image/jpeg", { accountId });
    return { blobId: upload.blobId, type: upload.type };
  }

  async downloadUrl(accountId: Id, blobId: Id, name: string, type: string): Promise<string> {
    const session = await this.client.session();
    return this.client.downloadUrl(session, accountId, blobId, name, type);
  }

  /** One `.vcf` of several cards: one download each, joined in the browser (section 7.2). */
  async exportCards(accountId: Id, ids: Id[]): Promise<Blob> {
    const parts = await Promise.all(
      ids.map(async (id) => {
        const url = await this.downloadUrl(accountId, exportBlobId(id, "card"), "contact.vcf", "text/vcard");
        const response = await fetch(url, { credentials: "same-origin" });
        if (!response.ok) throw new Error(`download failed: ${response.status}`);
        const text = await response.text();
        return text.endsWith("\n") ? text : `${text}\r\n`;
      }),
    );
    return new Blob(parts, { type: "text/vcard" });
  }

  async exportBook(accountId: Id, bookId: Id): Promise<Blob> {
    const url = await this.downloadUrl(accountId, exportBlobId(bookId, "book"), "contacts.vcf", "text/vcard");
    const response = await fetch(url, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`download failed: ${response.status}`);
    return new Blob([await response.text()], { type: "text/vcard" });
  }

  // People for sharing ----------------------------------------------------------------

  async findPeople(text: string): Promise<Principal[]> {
    const accountId = this.ownAccountId;
    const query = text.trim();
    if (!accountId || query.length < 2) return [];
    const batch = this.client.batch();
    const ids = batch.call("Principal/query", { accountId, filter: { text: query }, limit: 20 });
    const get = batch.call("Principal/get", { accountId, "#ids": ids.ref("/ids"), properties: ["id", "name", "email", "type"] });
    return (await batch.send()).get(get).list;
  }

  async principals(ids: Id[]): Promise<Principal[]> {
    const accountId = this.ownAccountId;
    if (!accountId || ids.length === 0) return [];
    return (await this.client.call("Principal/get", { accountId, ids, properties: ["id", "name", "email", "type"] })).list;
  }

  async principalByEmail(email: string): Promise<Principal | null> {
    const accountId = this.ownAccountId;
    if (!accountId) return null;
    const batch = this.client.batch();
    const ids = batch.call("Principal/query", { accountId, filter: { email: email.trim().toLowerCase() }, limit: 1 });
    const get = batch.call("Principal/get", { accountId, "#ids": ids.ref("/ids"), properties: ["id", "name", "email", "type"] });
    return (await batch.send()).get(get).list[0] ?? null;
  }

  /** Forgets recent addresses (one, several, or all with null); answers how many. */
  async forgetRecent(addresses: string[] | null): Promise<number> {
    const accountId = this.ownAccountId;
    if (!accountId) return 0;
    return (await this.client.call("Recipient/forget", { accountId, addresses })).forgotten;
  }
}

export function usePeopleState<T>(store: PeopleStore, selector: (state: PeopleState) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()), () => selector(store.getState()));
}
