import type { Id } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { NewMailWatcher, type Arrival, type Created, type NewMailAnswer, type WatchPoint } from "./newMail.ts";

/**
 * A model test of NewMailWatcher (newMail.ts, rules 1 to 5). A fake server
 * keeps a change log; mail arrives in the Inbox or elsewhere, read or not, as
 * a draft, or imported with an old date, and is read, moved into the Inbox or
 * deleted at any time. The server makes each answer at some point after the
 * request was sent, from the mail as it is then; the answer arrives later,
 * fails, never arrives, or arrives after the request was aborted. A fake clock
 * fires the poll and the time limits. The user starts, stops and pokes the
 * watcher at any time. Every rule is checked after every step and at every
 * call of `show`; a failure prints the seed and the trace. Set MODEL_SEED to
 * run one seed.
 */

const INTERVAL = 30_000;
const TIMEOUT = 20_000;
const INBOX = "inbox";
const OTHER = "other";
/** The most created messages one answer carries. */
const PAGE = 3;
const DAY = 24 * 60 * 60 * 1000;

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Message {
  id: Id;
  inbox: boolean;
  seen: boolean;
  draft: boolean;
  junk: boolean;
  receivedAt: number;
  /** Imported with a date of its own, in the past. */
  oldDated: boolean;
  /** The server state that created it. */
  born: number;
  /** The run (user start) that was current when it arrived; 0 while stopped. */
  arrivedInRun: number;
  /** Arrived after the user started that run. */
  step: number;
  deleted: boolean;
}

interface Request {
  seq: number;
  since: string | null;
  signal: AbortSignal;
  sentAt: number;
  run: number;
  /** The start of a watcher that sent it: an answer to an earlier one is stale. */
  session: number;
  /** The page whose watcher sent it. */
  page: number;
  /** The answer, as the server made it; undefined until then. */
  answer?: NewMailAnswer;
  /** What the answer said about each message it names, as the server made it. */
  snapshot?: Map<Id, Message>;
  outcome: "pending" | "resolved" | "rejected";
  abortedEarly: boolean;
  /** Never answered: still in flight for the watcher until it gives up. */
  lost?: boolean;
  resolve: (answer: NewMailAnswer) => void;
  reject: (error: unknown) => void;
}

interface Timer {
  at: number;
  run: () => void;
  cancelled: boolean;
  fired: boolean;
  kind: "poll" | "limit";
  /** The page whose watcher set it. */
  page: number;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The longest a saved point may still be valid for, as NewMailWatcher counts it: the longest wait, a time limit and an interval. */
const MAX_VALID_MS = 8 * INTERVAL + TIMEOUT + INTERVAL;

class World {
  readonly next: () => number;
  /** Two pages; the active one watches, and hands over to the other (rule 6). */
  readonly watchers: NewMailWatcher[] = [];
  active = 0;
  /** The page that handed over and has not heard yet that it no longer watches: both may watch meanwhile. */
  leaving: number | null = null;
  /** Each watcher's current start, and the start of the active one. */
  readonly sessionOf = [0, 0];
  sessions = 0;
  /** Where the last run left off, as the pages share it (localStorage), and the watcher start that saved it. */
  store: WatchPoint | null = null;
  storeSession = 0;
  sessionStartedAt = 0;
  /** The run went on from `store`: its first read must ask from there. */
  resumedFrom: string | null = null;
  readonly trace: string[] = [];
  readonly failures: string[] = [];
  readonly requests: Request[] = [];
  readonly timers: Timer[] = [];
  readonly messages: Message[] = [];
  readonly shown = new Set<Id>();
  now = 1_000_000_000_000;
  /** The server's Email state: the last change. */
  state = 1;
  /** The user's current run: bumped by each start; 0 while stopped. */
  run = 0;
  runs = 0;
  steps = 0;
  /** The request whose answer the world delivered last. */
  delivering: Request | null = null;
  shownThisDelivery = new Set<Id>();
  throwNext = false;
  received = this.now;
  /** Per run: mail received at or before this is not new (rule 1), as the world knows it. */
  readonly bounds = new Map<number, number>();
  /** Per watcher start (session): mail received at or before this is not new, as the world knows it; and when it started. */
  readonly sessionBounds = new Map<number, number>();
  readonly sessionStarts = new Map<number, number>();
  /** Per run: when the user started it. */
  readonly startedAt = new Map<number, number>();
  /** States the server can no longer answer from. */
  readonly forgotten = new Set<string>();
  /** States whose "lost" answer the watcher took, in the current run. */
  readonly lostTaken = new Set<string>();
  /** `show` started a run or asked now: the next read is due at once. */
  askedNow = false;
  /** Reads sent in the current step. */
  reads = 0;

  /** The page that handed over hears of it, and stops. */
  stopLeaving() {
    if (this.leaving === null) return;
    this.log(`page ${this.leaving} hears it no longer watches`);
    this.watchers[this.leaving]!.stop();
    this.leaving = null;
  }

  get watcher(): NewMailWatcher {
    return this.watchers[this.active]!;
  }

  get session(): number {
    return this.sessionOf[this.active]!;
  }

  /** The active page starts a watcher: a run of its own, or going on from the page before (rule 6). */
  startWatcher(resume: boolean) {
    this.sessionOf[this.active] = ++this.sessions;
    // A future-dated newest message is clamped to when this watcher started (rule 1).
    this.sessionStartedAt = this.now;
    const fresh = this.store !== null && this.store.until >= this.now && this.store.until - this.now <= MAX_VALID_MS;
    this.sessionStarts.set(this.session, this.now);
    if (resume && fresh) {
      this.resumedFrom = this.store!.since;
      // It goes on with the bound of the watcher that saved the point, as the world knows it (rule 6).
      const expected = this.sessionBounds.get(this.storeSession)!;
      if (this.store!.bound !== expected) this.fail(`rule 6, the point hands over bound ${this.store!.bound}, not ${expected} of the watcher that saved it`);
      this.sessionBounds.set(this.session, expected);
    } else {
      this.resumedFrom = null;
      this.run = ++this.runs;
      this.bounds.set(this.run, this.now - DAY);
      this.startedAt.set(this.run, this.now);
      this.lostTaken.clear();
      this.sessionBounds.set(this.session, this.now - DAY);
    }
    this.log(`page ${this.active} starts (session ${this.session}, run ${this.run}${this.resumedFrom ? `, from ${this.resumedFrom}` : ""})`);
    this.watcher.start();
  }

  constructor(seed: number) {
    this.next = random(seed);
    const inbox = Math.floor(this.next() * 4);
    for (let i = 0; i < inbox; i++) this.arrive({ inbox: true, seen: this.next() < 0.5 });
    for (const page of [0, 1]) this.watchers.push(new NewMailWatcher({
      intervalMs: INTERVAL,
      timeoutMs: TIMEOUT,
      now: () => this.now,
      setTimer: (run, ms) => {
        const timer: Timer = { at: this.now + ms, run, cancelled: false, fired: false, kind: ms === TIMEOUT ? "limit" : "poll", page };
        if (timer.kind === "poll" && ms > 8 * INTERVAL) this.fail(`rule 5, waits ${ms} ms, more than 8 intervals`);
        this.timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      read: (since, signal) => {
        const request = { seq: this.requests.length + 1, since, signal, sentAt: this.now, run: this.run, session: this.sessionOf[page]!, page, outcome: "pending", abortedEarly: false } as Request;
        if (page !== this.active && page !== this.leaving) this.fail(`page ${page} reads while page ${this.active} watches`);
        // Going on from the page before: the first read asks from where it left off (rule 6).
        if (this.resumedFrom !== null && page === this.active) {
          if (since !== this.resumedFrom) this.fail(`rule 6, the run that took over asks from ${since}, not from ${this.resumedFrom}`);
          this.resumedFrom = null;
        }
        signal.addEventListener("abort", () => {
          if (request.outcome === "pending") request.abortedEarly = true;
          this.log(`  #${request.seq} aborted`);
        });
        this.requests.push(request);
        this.log(`  read #${request.seq} since ${since}`);
        if (++this.reads > 20) this.fail("rule 5, reads without end");
        if (since !== null && this.lostTaken.has(`${this.sessionOf[page]}:${since}`)) this.fail(`rule 4, asks again from ${since}, which the server lost`);
        if (this.throwNext) {
          this.throwNext = false;
          request.outcome = "rejected";
          throw new Error("no network");
        }
        return new Promise<NewMailAnswer>((resolve, reject) => {
          request.resolve = resolve;
          request.reject = reject;
        });
      },
      show: (arrivals) => this.onShow(arrivals, page),
      resume: () => this.store,
      save: (point) => {
        if ((page !== this.active && page !== this.leaving) || !this.watchers[page]!.running) this.fail(`rule 6, page ${page} saved while it does not watch`);
        // A watcher that only keeps another's point valid (after a failure) hands over that one's bound.
        const touched = point !== null && this.store !== null && point.since === this.store.since && point.bound === this.store.bound;
        if (!touched) this.storeSession = this.sessionOf[page]!;
        this.store = point;
      },
    }));
  }

  log(line: string) {
    this.trace.push(line);
  }

  fail(message: string) {
    if (this.failures.length === 0) this.failures.push(`step ${this.steps}: ${message}`);
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)]!;
  }

  // The server ----------------------------------------------------------------

  arrive({ inbox = true, seen = false, draft = false, junk = false, oldDated = false, future = false } = {}) {
    this.received = Math.max(this.received + 1000, this.now);
    this.state++;
    const message: Message = {
      id: `M${this.messages.length + 1}`,
      inbox,
      seen,
      draft,
      junk,
      oldDated,
      // An old date: years ago, or just before the newest mail; or a date years ahead.
      receivedAt: future
        ? this.now + 365 * DAY
        : oldDated
          ? this.next() < 0.5
            ? 1_000 + this.messages.length
            : this.received - Math.floor(this.next() * 20) * 1000 - 1500
          : this.received,
      born: this.state,
      arrivedInRun: this.run,
      step: this.steps,
      deleted: false,
    };
    this.messages.push(message);
    this.log(`arrive ${message.id} ${inbox ? "inbox" : "other"}${seen ? " seen" : ""}${draft ? " draft" : ""}${junk ? " junk" : ""}${oldDated ? " old" : ""}${future ? " future" : ""}`);
  }

  live(): Message[] {
    return this.messages.filter((message) => !message.deleted);
  }

  change(message: Message, what: Partial<Message>, label: string) {
    Object.assign(message, what);
    this.state++;
    this.log(`${label} ${message.id}`);
  }

  /** The server makes the answer, from the mail as it is now. */
  process(request: Request) {
    const live = this.live();
    if (request.since === null) {
      const inbox = live.filter((message) => message.inbox);
      const newest = inbox.length ? Math.max(...inbox.map((message) => message.receivedAt)) : null;
      request.answer = { kind: "start", state: String(this.state), newest: newest === null ? null : iso(newest) };
      // A server can always answer from the state it hands out now.
      this.forgotten.delete(String(this.state));
      request.snapshot = new Map();
    } else if (this.forgotten.has(request.since) || this.next() < 0.05) {
      // Once it cannot answer from a state, it never can again.
      this.forgotten.add(request.since);
      request.answer = { kind: "lost" };
      request.snapshot = new Map();
    } else {
      const since = Number(request.since);
      const created = live.filter((message) => message.born > since).sort((a, b) => a.born - b.born);
      const page = created.slice(0, PAGE);
      const hasMore = created.length > PAGE;
      const state = hasMore ? page[page.length - 1]!.born : this.state;
      // Now and then the account has no Inbox at all.
      const noInbox = this.next() < 0.03;
      request.snapshot = new Map(page.map((message) => [message.id, { ...message, inbox: message.inbox && !noInbox }]));
      request.answer = {
        kind: "changes",
        state: String(state),
        hasMore,
        inbox: noInbox ? null : INBOX,
        created: page.map(
          (message): Created => ({
            id: message.id,
            from: [{ name: `Sender of ${message.id}`, email: "someone@example.com" }],
            subject: `Subject ${message.id}`,
            receivedAt: iso(message.receivedAt),
            mailboxIds: { [message.inbox ? INBOX : OTHER]: true },
            keywords: { ...(message.seen ? { $seen: true } : {}), ...(message.draft ? { $draft: true } : {}), ...(message.junk ? { $junk: true } : {}) },
          }),
        ),
      };
    }
    this.log(`  server answers #${request.seq}: ${JSON.stringify(request.answer).slice(0, 160)}`);
  }

  // Checks --------------------------------------------------------------------

  /** Whether the answer of `request` says this message is new mail (rule 1). */
  qualifies(request: Request, id: Id): boolean {
    const then = request.snapshot?.get(id);
    const bound = this.sessionBounds.get(request.session) ?? Infinity;
    return then !== undefined && then.inbox && !then.seen && !then.draft && !then.junk && then.receivedAt > bound && then.arrivedInRun === request.run && request.run !== 0;
  }

  onShow(arrivals: Arrival[], page: number) {
    this.log(`  page ${page} shows ${arrivals.map((arrival) => arrival.id).join(",")}`);
    if (page !== this.active && page !== this.leaving) this.fail(`rule 3, page ${page} shows while page ${this.active} watches`);
    if (!this.watchers[page]!.running || this.run === 0) this.fail(`rule 3, shown while stopped: ${arrivals.map((a) => a.id)}`);
    const request = this.delivering;
    if (!request) {
      this.fail("shown with no answer delivered");
      return;
    }
    if (request.abortedEarly) this.fail(`rule 4, shown from #${request.seq}, which was aborted before its answer`);
    if (request.session !== this.sessionOf[page]) this.fail(`rule 3, shown from #${request.seq} of session ${request.session} in session ${this.sessionOf[page]}`);
    for (const arrival of arrivals) {
      if (this.shown.has(arrival.id)) this.fail(`rule 2, ${arrival.id} shown twice`);
      this.shown.add(arrival.id);
      this.shownThisDelivery.add(arrival.id);
      const message = this.messages.find((m) => m.id === arrival.id);
      if (!message) this.fail(`shown ${arrival.id}, which never existed`);
      else if (message.receivedAt <= (this.sessionBounds.get(request.session) ?? Infinity)) this.fail(`rule 1, shown ${arrival.id}, received before the bound`);
      else if (message.arrivedInRun !== this.run) this.fail(`rule 1, shown ${arrival.id}, which arrived in run ${message.arrivedInRun}, in run ${this.run}`);
      if (!this.qualifies(request, arrival.id)) this.fail(`rule 1, shown ${arrival.id}, which #${request.seq}'s answer does not make new mail`);
    }
    // What shows it may act on the watcher there and then.
    const act = page === this.active ? this.next() : 1;
    if (act < 0.04) {
      this.log("  user stops, from show");
      this.run = 0;
      this.stopLeaving();
      this.watcher.stop();
      this.store = null;
    } else if (act < 0.06) {
      this.log("  user stops and starts, from show");
      this.stopLeaving();
      this.watcher.stop();
      this.store = null;
      this.startWatcher(false);
      this.askedNow = true;
    } else if (act < 0.1) {
      this.log("  check, from show");
      this.watcher.check();
      this.askedNow = true;
    }
    // The browser may refuse to show it.
    if (this.next() < 0.1) {
      this.log("  show throws");
      throw new Error("Illegal constructor");
    }
  }

  check(when: string) {
    const live = this.requests.filter((request) => request.outcome === "pending" && !request.signal.aborted);
    const polls = this.timers.filter((timer) => timer.kind === "poll" && !timer.cancelled && !timer.fired);
    if (this.watcher.running !== (this.run !== 0)) this.fail(`watcher says running=${this.watcher.running}, user run ${this.run} (${when})`);
    if (this.leaving === null && this.watchers[1 - this.active]!.running) this.fail(`page ${1 - this.active} still watches after it handed over (${when})`);
    // Per watcher: one request at a time, and always one in flight or due.
    for (const page of [0, 1]) {
      const mine = live.filter((request) => request.page === page);
      if (mine.length > 1) this.fail(`rule 5, page ${page} has ${mine.length} requests in flight (${when})`);
      const watching = this.watchers[page]!.running && (page === this.active || page === this.leaving);
      if (watching && mine.length === 0 && !polls.some((timer) => timer.page === page)) this.fail(`rule 5, page ${page} watches with nothing in flight or due (${when})`);
    }
    if (this.run === 0 && live.length > 0) this.fail(`rule 5, request #${live[0]!.seq} still in flight after stop (${when})`);
    if (this.run === 0 && polls.length > 0) this.fail(`rule 5, a poll is still due after stop (${when})`);
    for (const request of live) {
      if (this.now - request.sentAt >= TIMEOUT) this.fail(`rule 5, request #${request.seq} in flight past its time limit (${when})`);
    }
  }

  // Steps ---------------------------------------------------------------------

  async flush() {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }

  async deliver(request: Request, how: "resolve" | "reject") {
    const before = request.signal.aborted;
    this.delivering = request;
    this.shownThisDelivery = new Set();
    if (how === "resolve" && request.answer) {
      request.outcome = "resolved";
      this.log(`deliver #${request.seq}${before ? " (after abort)" : ""}`);
      request.resolve(request.answer);
    } else {
      request.outcome = "rejected";
      this.log(`fail #${request.seq}${before ? " (after abort)" : ""}`);
      request.reject(new Error("network"));
    }
    await this.flush();
    // A first state taken: mail received up to the Inbox's newest then is not new (rule 1).
    // Taken by the watcher that asked, while it still watches (the active page, or the one leaving).
    const current = this.watchers[request.page]!.running && this.sessionOf[request.page] === request.session && this.run !== 0;
    if (how === "resolve" && request.answer?.kind === "start" && !before && current && request.answer.newest !== null) {
      const session = request.session;
      // Up to the Inbox's newest as the answer came, or that moment for a future-dated one (rule 1).
      this.sessionBounds.set(session, Math.max(this.sessionBounds.get(session)!, Math.min(Date.parse(request.answer.newest), this.now)));
    }
    if (this.askedNow) {
      this.askedNow = false;
      const asking = this.requests.some((other) => other.seq > request.seq && other.outcome === "pending");
      const due = this.timers.some((timer) => timer.kind === "poll" && !timer.cancelled && !timer.fired && timer.at <= this.now);
      if (this.run !== 0 && !asking && !due) this.fail(`rule 5, asked now from show, and nothing is due now`);
    }
    const taken = how === "resolve" && !before && request.session === this.session && this.run !== 0;
    // What the leaving page takes counts for it alone.
    const takenByLeaving = how === "resolve" && !before && this.leaving !== null && request.session === this.sessionOf[this.leaving];
    if (takenByLeaving && request.answer?.kind === "lost") this.lostTaken.add(`${request.session}:${request.since}`);
    // An answer ends the failures in a row: the next request is due within one interval.
    if (taken) {
      const late = this.timers.some((timer) => timer.page === this.active && timer.kind === "poll" && !timer.cancelled && !timer.fired && timer.at > this.now + INTERVAL);
      if (late) this.fail(`rule 5, after #${request.seq} answered, the next request waits more than one interval`);
    }
    // Per watcher: the page that handed over does not know what the other one heard.
    if (taken && request.answer?.kind === "lost") this.lostTaken.add(`${request.session}:${request.since}`);
    if (taken && request.answer?.kind === "start") this.lostTaken.delete(`${request.session}:${request.answer.state}`);
    // More changes wait: the watcher that heard so asks for them at once, unless it stopped or started again.
    const stillThere = this.watchers[request.page]!.running && this.sessionOf[request.page] === request.session;
    if ((taken || takenByLeaving) && stillThere && request.answer?.kind === "changes" && request.answer.hasMore) {
      const asking = this.requests.some((other) => other.page === request.page && other.seq > request.seq && other.outcome !== "rejected");
      const due = this.timers.some((timer) => timer.page === request.page && timer.kind === "poll" && !timer.cancelled && !timer.fired && timer.at <= this.now);
      if (!asking && !due) this.fail(`rule 5, #${request.seq} said more changes wait, and page ${request.page} does not ask for them now`);
    }
    // An answer in time, of this run, to the request in flight: what it makes new mail is shown now (rule 1, and nothing missed).
    if (how === "resolve" && request.answer?.kind === "changes" && !before && request.session === this.session && this.run !== 0) {
      for (const created of request.answer.created) {
        if (this.qualifies(request, created.id) && !this.shown.has(created.id)) this.fail(`missed ${created.id} in #${request.seq}'s answer`);
      }
    }
    this.delivering = null;
  }

  async advance(ms: number) {
    const until = this.now + ms;
    for (let fired = 0; ; fired++) {
      if (fired > 1000) {
        this.fail("rule 5, timers without end");
        return;
      }
      const due = this.timers.filter((timer) => !timer.cancelled && !timer.fired && timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.now = Math.max(this.now, due.at);
      due.fired = true;
      due.run();
      await this.flush();
      // Timers due at the same instant all fire before anything is checked.
      const same = this.timers.some((timer) => !timer.cancelled && !timer.fired && timer.at <= this.now);
      if (!same) this.check("timer");
    }
    this.now = until;
  }

  async step() {
    this.steps++;
    this.reads = 0;
    const r = this.next();
    const pending = this.requests.filter((request) => request.outcome === "pending" && !request.lost);
    if (r < 0.15) {
      const kind = this.next();
      if (kind < 0.55) this.arrive({ inbox: true });
      else if (kind < 0.65) this.arrive({ inbox: true, seen: true });
      else if (kind < 0.7) this.arrive({ inbox: true, draft: true });
      else if (kind < 0.75) this.arrive({ inbox: true, junk: true });
      else if (kind < 0.85) this.arrive({ inbox: false });
      else if (kind < 0.88) this.arrive({ inbox: true, future: true });
      else this.arrive({ inbox: true, oldDated: true });
    } else if (r < 0.22) {
      const message = this.live().length ? this.pick(this.live()) : null;
      if (message) {
        const what = this.next();
        if (what < 0.4) this.change(message, { seen: true }, "read");
        else if (what < 0.7) this.change(message, { inbox: true }, "move to inbox");
        else if (what < 0.85) this.change(message, { inbox: false }, "move out");
        else this.change(message, { deleted: true }, "delete");
      }
    } else if (r < 0.3) {
      if (this.run === 0) {
        this.log("user turns it on");
        this.startWatcher(false);
      } else if (this.next() < 0.4) {
        // The user turns to the other page: it takes over (rule 6). The page
        // before hears of it a moment later when going on from it is possible.
        this.log(`page ${1 - this.active} takes over`);
        const fresh = this.store !== null && this.store.until >= this.now && this.store.until - this.now <= MAX_VALID_MS;
        this.stopLeaving();
        if (fresh && this.next() < 0.6) this.leaving = this.active;
        else this.watcher.stop();
        this.active = 1 - this.active;
        this.startWatcher(true);
      } else if (this.next() < 0.3) {
        // A page may say "on" again while it is on.
        this.log("user starts again");
        this.watcher.start();
      } else if (this.next() < 0.3) {
        this.log("user stops");
        this.run = 0;
        this.stopLeaving();
        this.watcher.stop();
        // The caller forgets where it stood (rule 6).
        this.store = null;
      }
    } else if (r < 0.315 && this.leaving !== null) {
      this.stopLeaving();
    } else if (r < 0.33) {
      this.log("check");
      if (this.next() < 0.3) this.throwNext = true;
      this.watcher.check();
    } else if (r < 0.5) {
      const unprocessed = pending.filter((request) => !request.answer);
      if (unprocessed.length) this.process(this.pick(unprocessed));
    } else if (r < 0.75) {
      if (pending.length) {
        // Mostly the answer the server made, as on a good network.
        const answered = pending.filter((request) => request.answer);
        const request = answered.length && this.next() < 0.8 ? this.pick(answered) : this.pick(pending);
        // The server may make the answer just before it is sent back.
        if (!request.answer && this.next() < 0.7) this.process(request);
        if (request.signal.aborted && this.next() < 0.5) await this.deliver(request, "reject");
        else if (!request.answer || this.next() < 0.1) await this.deliver(request, "reject");
        else await this.deliver(request, "resolve");
      }
    } else if (r < 0.76) {
      // A request is lost: nothing ever comes back.
      if (pending.length) {
        const request = this.pick(pending);
        request.lost = true;
        this.log(`lose #${request.seq}`);
      }
    } else {
      const ms = this.pick([0, 500, 500, 2_000, 2_000, 5_000, 5_000, 10_000, 25_000, 40_000]);
      this.log(`advance ${ms}`);
      await this.advance(ms);
    }
    await this.flush();
    this.check("step");
  }
}

async function runSeed(seed: number, steps: number): Promise<World> {
  const world = new World(seed);
  for (let i = 0; i < steps && world.failures.length === 0; i++) await world.step();
  return world;
}

describe("NewMailWatcher model", () => {
  it("keeps rules 1 to 5 under any order of answers, failures and user actions", async () => {
    const one = process.env.MODEL_SEED;
    const seeds = one ? [Number(one)] : Array.from({ length: 400 }, (_, i) => i + 1);
    let shown = 0;
    for (const seed of seeds) {
      const world = await runSeed(seed, 600);
      if (world.failures.length > 0) {
        throw new Error(`seed ${seed}: ${world.failures[0]}\n${world.trace.slice(-80).join("\n")}`);
      }
      shown += world.shown.size;
    }
    // The model reaches what it checks: new mail is shown, often.
    expect(shown).toBeGreaterThan(seeds.length * 5);
  });
});
