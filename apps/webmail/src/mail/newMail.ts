import { MethodError, type Comparator, type EmailAddress, type EmailProperty, type Id, type JmapClient } from "@rustpost/jmap-client";

/**
 * Watches for new mail, to notify the user while the page is open
 * (NewMailNotifier shows what this finds). It keeps the state and makes every
 * decision; the requests and the clock come in through `NewMailWatcherOptions`.
 *
 * Rules, checked by newMail.model.test.ts:
 *
 * 1. Only a message that came into the Inbox after watching started is
 *    shown: it was created after the state this run started from (its first
 *    answer, or where the watcher before it left off, see 6), it is in the
 *    Inbox, unread, not a draft and not junk when the answer that names it was
 *    made, and it was received after the newest message the Inbox had then
 *    (after this watcher started, by this page's clock, if that one is dated later)
 *    and less than a day before watching started (for an empty Inbox).
 *    Mail that was there before, mail that existed elsewhere and is moved into
 *    the Inbox, and mail imported with an old date (an IMAP migration) are
 *    never shown.
 * 2. A message is shown at most once by this watcher, and by the watchers
 *    that hand over to it (6).
 * 3. After `stop`, nothing is shown, not even from an answer to a request sent
 *    before; `start` begins a new run with its own first state (rule 1), so
 *    nothing that arrived while stopped is shown, unless it goes on where
 *    another watcher left off (6), which only the caller may allow.
 * 4. A failed request, one past its time limit and an aborted one show
 *    nothing and leave the state as it was: the next one asks again from there.
 *    When the server cannot tell the changes since that state, the run reads a
 *    new first state and shows nothing of the gap (rule 1 wins over missing one).
 * 5. One request at a time, each with a time limit; `stop` aborts the one in
 *    flight. While running there is always a request in flight or one due,
 *    whatever `show` does. After failures in a row the next request waits
 *    longer, up to `MAX_BACKOFF` intervals.
 * 6. A run that starts where another left off (`resume`, saved by `save`
 *    within `resumeMs` and not later than now) goes on from its state and its
 *    bound, and shows none of what it showed: a watcher that takes over from
 *    another in another page misses nothing and repeats nothing. While its
 *    requests fail, a run keeps the saved point fresh, as it is, so that it
 *    does not age. The caller offers no point saved before the user last turned
 *    watching on, so that rule 3 holds then.
 */

/** Where a run stands, for the watcher that takes over (rule 6). */
export interface WatchPoint {
  since: string;
  bound: number;
  /** The last messages shown, newest last. */
  shown: Id[];
  /** When it was saved, by the clock of the page that saved it. */
  at: number;
}

/** A new message, as shown. */
export interface Arrival {
  id: Id;
  from: EmailAddress[] | null;
  subject: string | null;
  receivedAt: string;
}

/** A message the server created since the state asked about, as it is now. */
export interface Created extends Arrival {
  mailboxIds: Partial<Record<Id, boolean>>;
  keywords: Partial<Record<string, boolean>>;
}

export type NewMailAnswer =
  /** The answer to `read(null)`: where a run starts. `newest` is when the Inbox's newest message was received; null when it is empty. */
  | { kind: "start"; state: string; newest: string | null }
  /** What was created since the state asked about. `inbox` is null when the account has none. */
  | { kind: "changes"; state: string; hasMore: boolean; inbox: Id | null; created: Created[] }
  /** The server cannot tell what changed since that state. */
  | { kind: "lost" };

export interface NewMailWatcherOptions {
  /** With `since` null, where to start; otherwise what was created since then. */
  read(since: string | null, signal: AbortSignal): Promise<NewMailAnswer>;
  /** New messages, oldest first. Called only while running. */
  show(arrivals: Arrival[]): void;
  /** Runs `run` after `ms`; returns what cancels it. */
  setTimer(run: () => void, ms: number): () => void;
  intervalMs?: number;
  timeoutMs?: number;
  /** This page's clock, in ms. */
  now?: () => number;
  /** Where the watcher before this one left off, if one did (rule 6). */
  resume?: () => WatchPoint | null;
  /** Called with where this run stands after each answer it takes, or null when it has no state to go on from (rule 6). */
  save?: (point: WatchPoint | null) => void;
}

/** How many shown ids a saved point keeps. */
const KEEP_SHOWN = 50;
/** How far ahead of this page's clock a saved point may be: pages of one browser share a clock. */
const CLOCK_SLACK_MS = 5_000;

/** How old mail may be, when the Inbox was empty as watching started (rule 1). */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The most intervals a request waits after failures in a row (rule 5). */
const MAX_BACKOFF = 8;

export const NEW_MAIL_INTERVAL_MS = 30_000;
export const NEW_MAIL_TIMEOUT_MS = 20_000;

export class NewMailWatcher {
  readonly #options: NewMailWatcherOptions;
  readonly #intervalMs: number;
  readonly #timeoutMs: number;
  /** Bumped by `stop`: a request of an earlier run is stale. */
  #epoch = 0;
  #running = false;
  /** The state the next request asks from; null until the run's first answer, or after the server lost it. */
  #since: string | null = null;
  /** When this run started, by this page's clock, in ms. */
  #startedAt = 0;
  /** Mail received at or before this is not new (rule 1), in ms. */
  #bound = 0;
  /** Requests that failed in a row. */
  #failures = 0;
  readonly #shown = new Set<Id>();
  /** The request in flight. */
  #request: AbortController | null = null;
  /** Cancels the next request that is due. */
  #due: (() => void) | null = null;

  constructor(options: NewMailWatcherOptions) {
    this.#options = options;
    this.#intervalMs = options.intervalMs ?? NEW_MAIL_INTERVAL_MS;
    this.#timeoutMs = options.timeoutMs ?? NEW_MAIL_TIMEOUT_MS;
  }

  get running(): boolean {
    return this.#running;
  }

  /** How recent a saved point must be to go on from it: two polls and a time limit. */
  get #resumeMs(): number {
    return 2 * this.#intervalMs + this.#timeoutMs;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#failures = 0;
    this.#startedAt = (this.#options.now ?? Date.now)();
    const point = this.#options.resume?.() ?? null;
    // What the page before showed is read with every answer (#take).
    if (point && point.at <= this.#startedAt + CLOCK_SLACK_MS && this.#startedAt - point.at <= this.#resumeMs) {
      this.#since = point.since;
      this.#bound = point.bound;
    } else {
      this.#since = null;
      this.#bound = this.#startedAt - MAX_AGE_MS;
    }
    this.#schedule(0);
  }

  stop(): void {
    this.#running = false;
    // What is under way belongs to the run that ends (rule 3).
    this.#epoch++;
    this.#due?.();
    this.#due = null;
    this.#request?.abort();
    this.#request = null;
  }

  /** Asks now rather than at the next tick (the network is back). */
  check(): void {
    if (!this.#running || this.#request) return;
    this.#schedule(0);
  }

  #schedule(ms: number): void {
    this.#due?.();
    this.#due = this.#options.setTimer(() => {
      this.#due = null;
      void this.#read();
    }, ms);
  }

  async #read(): Promise<void> {
    const epoch = this.#epoch;
    const since = this.#since;
    const request = new AbortController();
    this.#request = request;
    const cancelLimit = this.#options.setTimer(() => request.abort(), this.#timeoutMs);
    let answer: NewMailAnswer | null = null;
    try {
      // An abort (the time limit) ends the wait by itself, whether or not the request heeds it (rules 4 and 5).
      answer = await new Promise<NewMailAnswer>((resolve, reject) => {
        request.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        this.#options.read(since, request.signal).then(resolve, reject);
      });
    } catch {
      answer = null;
    } finally {
      cancelLimit();
    }
    // Stopped meanwhile: this run is over (rule 3).
    if (epoch !== this.#epoch) return;
    this.#request = null;
    this.#failures = answer ? 0 : this.#failures + 1;
    const more = answer ? this.#take(answer) : false;
    if (epoch === this.#epoch) {
      if (answer) this.#save();
      else this.#touch();
    }
    // `show` stopped, started again or asked now: that holds (rules 3 and 5).
    if (epoch !== this.#epoch || this.#due) return;
    this.#schedule(more ? 0 : this.#intervalMs * Math.min(MAX_BACKOFF, 2 ** Math.max(0, this.#failures - 1)));
  }

  /** After a failure, while this run still has a state: the saved point stays fresh as it is, whoever saved it (rule 6). */
  #touch(): void {
    const point = this.#since === null ? null : this.#options.resume?.();
    if (point) this.#options.save?.({ ...point, at: (this.#options.now ?? Date.now)() });
  }

  #save(): void {
    if (!this.#options.save) return;
    // Lost: the next watcher starts afresh as this one does (rule 4).
    if (this.#since === null) {
      this.#options.save(null);
      return;
    }
    this.#options.save({
      since: this.#since,
      bound: this.#bound,
      shown: [...this.#shown].slice(-KEEP_SHOWN),
      at: (this.#options.now ?? Date.now)(),
    });
  }

  /** Applies the answer to the request from `#since`. Returns whether to ask again at once. */
  #take(answer: NewMailAnswer): boolean {
    switch (answer.kind) {
      case "lost":
        this.#since = null;
        return true;
      case "start":
        this.#since = answer.state;
        // A message dated in the future does not hold back what comes next.
        if (answer.newest !== null) this.#bound = Math.max(this.#bound, Math.min(Date.parse(answer.newest), this.#startedAt));
        return false;
      case "changes": {
        this.#since = answer.state;
        // What a watcher in another page showed meanwhile, before this one took over (rule 2).
        for (const id of this.#options.resume?.()?.shown ?? []) this.#shown.add(id);
        const { inbox } = answer;
        const arrivals = answer.created
          .filter(
            (email) =>
              inbox !== null &&
              email.mailboxIds[inbox] === true &&
              !email.keywords.$seen &&
              !email.keywords.$draft &&
              !email.keywords.$junk &&
              !email.keywords.$phishing &&
              // A server may name a message again (rule 2).
              !this.#shown.has(email.id) &&
              Date.parse(email.receivedAt) > this.#bound,
          )
          .sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
        for (const email of arrivals) this.#shown.add(email.id);
        if (arrivals.length > 0) {
          try {
            this.#options.show(arrivals.map(({ id, from, subject, receivedAt }) => ({ id, from, subject, receivedAt })));
          } catch {
            // Not shown, and not shown again: the watching goes on (rule 5).
          }
        }
        return answer.hasMore;
      }
    }
  }
}

/** The most created messages one request reads. */
const MAX_CHANGES = 256;
const RECEIVED_AT: EmailProperty = "receivedAt";
const NEWEST_FIRST: Comparator[] = [{ property: RECEIVED_AT, isAscending: false }];
const IDS = "/ids";
const CREATED = "/created";
const CREATED_PROPERTIES: EmailProperty[] = ["id", "mailboxIds", "keywords", "from", "subject", "receivedAt"];

/** `NewMailWatcherOptions.read` over JMAP, for one account. */
export function jmapNewMailReader(client: JmapClient, accountId: Id): NewMailWatcherOptions["read"] {
  return async (since, signal): Promise<NewMailAnswer> => {
    const batch = client.batch();
    if (since === null) {
      const mailboxes = batch.call("Mailbox/get", { accountId, ids: null, properties: ["id", "role"] });
      const state = batch.call("Email/get", { accountId, ids: [], properties: ["id"] });
      const result = await batch.send(signal);
      const inbox = result.get(mailboxes).list.find((mailbox) => mailbox.role === "inbox");
      const emailState = result.get(state).state;
      let newest: string | null = null;
      if (inbox) {
        // Read after the state: a message that comes in between moves the bound past it and is not shown (rule 1 wins over missing one).
        const latest = client.batch();
        const query = latest.call("Email/query", { accountId, filter: { inMailbox: inbox.id }, sort: NEWEST_FIRST, limit: 1 });
        const get = latest.call("Email/get", { accountId, "#ids": query.ref(IDS), properties: ["id", "receivedAt"] });
        const answer = await latest.send(signal);
        newest = answer.get(get).list[0]?.receivedAt ?? null;
      }
      return { kind: "start", state: emailState, newest };
    }
    const changes = batch.call("Email/changes", { accountId, sinceState: since, maxChanges: MAX_CHANGES });
    const get = batch.call("Email/get", {
      accountId,
      "#ids": changes.ref(CREATED),
      properties: CREATED_PROPERTIES,
    });
    const mailboxes = batch.call("Mailbox/get", { accountId, ids: null, properties: ["id", "role"] });
    const result = await batch.send(signal);
    let changed;
    try {
      changed = result.get(changes);
    } catch (error) {
      if (error instanceof MethodError && error.type === "cannotCalculateChanges") return { kind: "lost" };
      throw error;
    }
    const inbox = result.get(mailboxes).list.find((mailbox) => mailbox.role === "inbox")?.id ?? null;
    const created = result.get(get).list.map((email) => ({
      id: email.id,
      from: email.from ?? null,
      subject: email.subject ?? null,
      receivedAt: email.receivedAt,
      mailboxIds: email.mailboxIds ?? {},
      keywords: email.keywords ?? {},
    }));
    return { kind: "changes", state: changed.newState, hasMore: changed.hasMoreChanges, inbox, created };
  };
}
