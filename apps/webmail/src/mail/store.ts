import {
  MethodError,
  type Email,
  type EmailProperty,
  type Id,
  type JmapClient,
  type Mailbox,
  type Session,
} from "@rustmail/jmap-client";
import { useSyncExternalStore } from "react";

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

export type ListEmail = Pick<Email, (typeof LIST_PROPERTIES)[number]>;

const MESSAGE_PROPERTIES: EmailProperty[] = [
  ...LIST_PROPERTIES,
  "blobId",
  "cc",
  "bcc",
  "replyTo",
  "sender",
  "sentAt",
  "messageId",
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
const FALLBACK_NAME = "attachment";
const SORT = [{ property: "receivedAt", isAscending: false }];

export type LoadStatus = "loading" | "ready" | "error";

export interface MailState {
  mailboxStatus: LoadStatus;
  mailboxes: Mailbox[];
  mailboxId: Id | null;
  search: string;
  listStatus: LoadStatus;
  ids: Id[];
  total: number;
  loadingMore: boolean;
  emails: Record<Id, ListEmail>;
  selectedId: Id | null;
  messages: Record<Id, { status: LoadStatus; email?: Email }>;
}

const INITIAL: MailState = {
  mailboxStatus: "loading",
  mailboxes: [],
  mailboxId: null,
  search: "",
  listStatus: "loading",
  ids: [],
  total: 0,
  loadingMore: false,
  emails: {},
  selectedId: null,
  messages: {},
};

export class MailStore {
  readonly client: JmapClient;
  readonly accountId: Id;
  session: Session | null = null;
  #state: MailState = INITIAL;
  #listeners = new Set<() => void>();
  #mailboxState: string | null = null;
  #queryState: string | null = null;
  #emailState: string | null = null;
  /** Bumped when the list's folder or search changes; stale answers are dropped. */
  #generation = 0;
  #onError: (error: unknown) => void = () => {};

  constructor(client: JmapClient, accountId: Id) {
    this.client = client;
    this.accountId = accountId;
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
    const mailboxes = batch.call("Mailbox/get", { accountId: this.accountId, ids: null, properties: MAILBOX_PROPERTIES });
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

  async openMailbox(mailboxId: Id, search = ""): Promise<void> {
    const generation = ++this.#generation;
    const sameList = mailboxId === this.#state.mailboxId && search === this.#state.search;
    this.#set({
      mailboxId,
      search,
      listStatus: sameList && this.#state.ids.length > 0 ? "ready" : "loading",
      ids: sameList ? this.#state.ids : [],
      selectedId: sameList ? this.#state.selectedId : null,
    });
    try {
      await this.#loadList(generation, 0, PAGE_SIZE, false);
    } catch (error) {
      if (generation === this.#generation) this.#set({ listStatus: "error" });
      this.#onError(error);
    }
  }

  setSearch(text: string): Promise<void> {
    if (!this.#state.mailboxId) return Promise.resolve();
    return this.openMailbox(this.#state.mailboxId, text.trim());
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

  #filter() {
    const { mailboxId, search } = this.#state;
    return { inMailbox: mailboxId ?? "", ...(search ? { text: search } : {}) };
  }

  async #loadList(generation: number, position: number, limit: number, append: boolean) {
    const batch = this.client.batch();
    const query = batch.call("Email/query", {
      accountId: this.accountId,
      filter: this.#filter(),
      sort: SORT,
      position,
      limit,
      calculateTotal: true,
    });
    const get = batch.call("Email/get", {
      accountId: this.accountId,
      "#ids": query.ref("/ids"),
      properties: [...LIST_PROPERTIES],
    });
    const result = await batch.send();
    if (generation !== this.#generation) return;
    const queryResponse = result.get(query);
    const getResponse = result.get(get);
    if (append && queryResponse.queryState !== this.#queryState) {
      // The list changed underneath; start over rather than mix two versions.
      await this.#loadList(generation, 0, position + limit, false);
      return;
    }
    this.#queryState = queryResponse.queryState;
    this.#emailState = getResponse.state;
    const emails = { ...this.#state.emails };
    for (const email of getResponse.list) emails[email.id] = email as ListEmail;
    const ids = append ? [...this.#state.ids, ...queryResponse.ids] : queryResponse.ids;
    this.#set({
      listStatus: "ready",
      ids,
      total: queryResponse.total ?? ids.length,
      emails,
      selectedId: this.#state.selectedId && ids.includes(this.#state.selectedId) ? this.#state.selectedId : null,
    });
  }

  /**
   * Polling step: asks for mailboxes, the current query and the Email state in
   * one request, and only fetches or redraws what changed.
   */
  async refresh(): Promise<void> {
    const { mailboxId } = this.#state;
    if (!mailboxId) return;
    const generation = this.#generation;
    const batch = this.client.batch();
    const mailboxes = batch.call("Mailbox/get", { accountId: this.accountId, ids: null, properties: MAILBOX_PROPERTIES });
    const query = batch.call("Email/query", {
      accountId: this.accountId,
      filter: this.#filter(),
      sort: SORT,
      position: 0,
      limit: Math.max(PAGE_SIZE, this.#state.ids.length),
      calculateTotal: true,
    });
    const state = batch.call("Email/get", { accountId: this.accountId, ids: [], properties: ["id"] });
    const result = await batch.send();
    const mailboxResponse = result.get(mailboxes);
    if (mailboxResponse.state !== this.#mailboxState) {
      this.#mailboxState = mailboxResponse.state;
      this.#set({ mailboxes: mailboxResponse.list });
    }
    if (generation !== this.#generation) return;
    const queryResponse = result.get(query);
    const emailState = result.get(state).state;
    if (queryResponse.queryState === this.#queryState && emailState === this.#emailState) return;

    const get = await this.client.call("Email/get", {
      accountId: this.accountId,
      ids: queryResponse.ids,
      properties: [...LIST_PROPERTIES],
    });
    if (generation !== this.#generation) return;
    this.#queryState = queryResponse.queryState;
    this.#emailState = get.state;
    const emails = { ...this.#state.emails };
    for (const email of get.list) emails[email.id] = email as ListEmail;
    const ids = queryResponse.ids;
    this.#set({
      ids,
      total: queryResponse.total ?? ids.length,
      emails,
      selectedId: this.#state.selectedId && ids.includes(this.#state.selectedId) ? this.#state.selectedId : null,
    });
  }

  select(id: Id | null): void {
    if (id !== this.#state.selectedId) this.#set({ selectedId: id });
  }

  /** Loads the full message (headers, body values, attachments) once. */
  async loadMessage(id: Id): Promise<void> {
    const existing = this.#state.messages[id];
    if (existing && existing.status !== "error") return;
    this.#set({ messages: { ...this.#state.messages, [id]: { status: "loading" } } });
    try {
      const response = await this.client.call("Email/get", {
        accountId: this.accountId,
        ids: [id],
        properties: MESSAGE_PROPERTIES,
        fetchHTMLBodyValues: true,
        fetchTextBodyValues: true,
        maxBodyValueBytes: 2_000_000,
      });
      const email = response.list[0];
      this.#set({
        messages: { ...this.#state.messages, [id]: email ? { status: "ready", email } : { status: "error" } },
      });
    } catch (error) {
      this.#set({ messages: { ...this.#state.messages, [id]: { status: "error" } } });
      this.#onError(error);
    }
  }

  /** Sets or clears a keyword, optimistically, and reverts if the server refuses. */
  async setKeyword(ids: Id[], keyword: "$seen" | "$flagged", value: boolean): Promise<void> {
    const before = this.#state;
    const changed = ids.filter((id) => {
      const email = before.emails[id];
      return email && Boolean(email.keywords[keyword]) !== value;
    });
    if (changed.length === 0) return;

    const emails = { ...before.emails };
    const messages = { ...before.messages };
    const unreadDelta = new Map<Id, number>();
    for (const id of changed) {
      const email = emails[id]!;
      const keywords = { ...email.keywords };
      if (value) keywords[keyword] = true;
      else delete keywords[keyword];
      emails[id] = { ...email, keywords };
      const full = messages[id]?.email;
      if (full) messages[id] = { status: "ready", email: { ...full, keywords } };
      if (keyword === "$seen") {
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

    const revert = () => {
      const now = this.#state;
      const restored = { ...now.emails };
      const restoredMessages = { ...now.messages };
      for (const id of changed) {
        if (before.emails[id]) restored[id] = before.emails[id];
        const full = restoredMessages[id]?.email;
        if (full && before.emails[id]) {
          restoredMessages[id] = { status: "ready", email: { ...full, keywords: before.emails[id].keywords } };
        }
      }
      this.#set({ emails: restored, messages: restoredMessages, mailboxes: before.mailboxes });
    };

    try {
      const response = await this.client.call("Email/set", {
        accountId: this.accountId,
        update: Object.fromEntries(changed.map((id) => [id, { [`keywords/${keyword}`]: value ? true : null }])),
      });
      const refused = Object.entries(response.notUpdated ?? {});
      if (refused.length > 0) {
        revert();
        const [id, setError] = refused[0]!;
        this.#onError(new MethodError("Email/set", id, { ...setError }));
        return;
      }
      this.#emailState = response.newState;
    } catch (error) {
      revert();
      this.#onError(error);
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
