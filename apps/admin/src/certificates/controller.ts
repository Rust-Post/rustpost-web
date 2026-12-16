import { ProblemError } from "@rustpost/jmap-client";
import type { AcmeSettings, Preflight, TlsState } from "../api/tls.ts";

/**
 * The Certificates page's state and decisions, without UI or real I/O
 * (rustmail/CLAUDE.md, "Code that can go wrong by timing"). The page renders
 * `getState()` and calls the actions; requests go through `TlsIo`, time
 * through `Clock`.
 *
 * Rules:
 *
 * 1. What is shown never goes back in time. The certificate state shown
 *    comes from the latest answer that can be trusted: a read (GET) sent
 *    before a change started is dropped, whenever it arrives, because the
 *    change's own answer (or the read after it) is newer.
 * 2. One change at a time. While a change (save, renew, upload, a key step)
 *    waits for its answer, no other change and no read is sent; a second
 *    change asked for meanwhile is refused without a request.
 * 3. A failure is not a fact about the state. A failed request never changes
 *    the certificate state shown; it is reported for its own action only.
 *    After a failed change the state is read again, because the server may
 *    have acted before the answer was lost or refused as out of date. The
 *    DANE warning is the exception: it is an answer, and nothing changed.
 * 4. `confirmKeyChange: true` is sent only after the administrator confirmed
 *    the warning, and only with the exact certificate and key that got the
 *    `tls.dane_key_change` answer. The confirmation is asked for until it is
 *    cancelled or the next upload ends, whatever its answer.
 * 5. Every request ends: each has a time limit (longer for saving the ACME
 *    settings, which the server caps at 25 s, so its own answer arrives
 *    first), and `stop()` cancels every
 *    pending request and timer. After `stop()` nothing changes and nothing
 *    is sent until `start()`.
 * 6. Only the latest DNS check counts. Starting a check cancels the one
 *    before; an answer of an older check is never shown.
 * 7. The page follows what changes on the server by itself, without a
 *    reload, and polls no more than that needs (`pollDelay`): every few
 *    seconds while an order runs; at the next allowed attempt while a
 *    renewal asked for waits for it; every minute while a staged key waits
 *    for DNS (the server looks its record up when the state is read); for
 *    a minute after saving the ACME settings, or after a save whose outcome
 *    is unknown, every few seconds until a state read after the save shows
 *    the order (the server may answer before its worker has started it); for a minute after a new
 *    certificate shows as stored but not served yet (pendingGeneration),
 *    every few seconds until it is served; otherwise not at all. A hidden page is not polled; it reads at once
 *    when it is shown again while there is something to follow. A read
 *    that a change cancelled is sent again once the change ends without a
 *    state of its own (the DANE warning).
 * 8. A failed DNS check cancels what is left of it (its other batches).
 */

export type Mutation =
  | { kind: "acme"; settings: AcmeSettings }
  | { kind: "renew" }
  | { kind: "upload"; cert: string; key: string; confirmKeyChange: boolean }
  | { kind: "stageKey" }
  /** Bound to the staged key shown: the server answers tls.key_changed if another one is staged meanwhile. */
  | { kind: "switchKey"; tlsa: string | null }
  | { kind: "discardKey"; tlsa: string | null };

export type ActionKind = Mutation["kind"];

export interface TlsIo {
  get: (signal: AbortSignal) => Promise<TlsState>;
  mutate: (mutation: Mutation, signal: AbortSignal) => Promise<TlsState>;
  preflight: (names: string[], signal: AbortSignal) => Promise<Preflight>;
}

export interface Clock {
  now: () => number;
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export const timing = {
  /** The time limit of every request, in ms. */
  requestMs: 30_000,
  /** The time limit of saving the ACME settings, which reads the authority's directory and account. */
  acmeMs: 45_000,
  /** Between reads while an order runs, in ms. */
  pollMs: 5_000,
  /** Between reads while a staged key waits for DNS, in ms. */
  slowPollMs: 60_000,
  /** How long the page follows the server after saving the ACME settings, in ms. */
  followMs: 60_000,
};

/** A request that hit its time limit. */
export class RequestTimeout extends Error {
  constructor() {
    super("The request took too long");
    this.name = "RequestTimeout";
  }
}

export interface PreflightView {
  /** The names of the latest check. */
  names: string[];
  answer: Preflight | null;
  busy: boolean;
  error: unknown;
}

export interface ControllerState {
  tls: TlsState | null;
  /** A read is on its way. */
  loading: boolean;
  /** The last read failed (the state shown, if any, is older). */
  loadError: unknown;
  /** The change waiting for its answer. */
  busy: ActionKind | null;
  /** The last change that failed, with why. Cleared when another starts. */
  failure: { action: ActionKind; error: unknown } | null;
  /** An upload the server refused until the key change is confirmed (rule 4). */
  keyChange: { cert: string; key: string } | null;
  preflight: PreflightView;
}

/** What became of a change. */
export type Outcome = "done" | "failed" | "confirm" | "refused";

const ACTIVE_PHASES = new Set(["ordering", "authorizing", "finalizing", "downloading", "installing"]);

/** An order runs, or one was asked for. */
export function orderActive(tls: TlsState | null): boolean {
  const acme = tls?.acme;
  return Boolean(acme && (ACTIVE_PHASES.has(acme.phase) || acme.renewRequested));
}

/** The state shows an order: running, waiting to retry, or asked for. */
function orderShown(tls: TlsState | null): boolean {
  const acme = tls?.acme;
  return Boolean(acme && (acme.phase !== "idle" || acme.renewRequested));
}

/**
 * A failed change may have been carried out: no answer (time limit, network)
 * or a server error, except acme.unreachable, which stores nothing.
 */
export function outcomeUnknown(failure: unknown): boolean {
  return !(failure instanceof ProblemError) || (failure.status >= 500 && failure.code !== "acme.unreachable");
}

/** Until when the page follows the server for something it is waiting to see (rule 7). */
export interface Follow {
  /** After an ACME save: until a state read after it shows an order. */
  order: number | null;
  /**
   * A state was read after the save (its own answer, or a read since): only
   * such a state can show the order; an older one (say in backoff) can't.
   */
  orderFresh?: boolean;
  /** After a new stored certificate showed up: until it is served. */
  pending: number | null;
}

/** When to read the state again (rule 7), in ms from `now`, or null for never. */
export function pollDelay(tls: TlsState | null, now: number, follow: Follow = { order: null, pending: null }): number | null {
  const delays: number[] = [];
  if (follow.order !== null && now < follow.order && (!follow.orderFresh || !orderShown(tls))) delays.push(timing.pollMs);
  if (follow.pending !== null && now < follow.pending && tls?.pendingGeneration != null) delays.push(timing.pollMs);
  const acme = tls?.acme;
  if (acme && ACTIVE_PHASES.has(acme.phase)) delays.push(timing.pollMs);
  else if (acme?.renewRequested) {
    // A renewal asked for during a backoff starts at the next allowed attempt.
    const next = acme.nextAttempt ? Date.parse(acme.nextAttempt) : Number.NaN;
    delays.push(Number.isFinite(next) && next > now ? Math.max(timing.pollMs, next - now) : timing.pollMs);
  }
  if (tls?.keys.next && !tls.keys.next.switchAllowedAt) delays.push(timing.slowPollMs);
  return delays.length > 0 ? Math.min(...delays) : null;
}

interface Pending {
  controller: AbortController;
  timer: unknown;
  /** Rejects when the time limit passes or the request is cancelled, whether or not the I/O honours the abort. */
  expired: Promise<never>;
  cancel: () => void;
}

export class TlsController {
  #io: TlsIo;
  #clock: Clock;
  #state: ControllerState = {
    tls: null,
    loading: false,
    loadError: null,
    busy: null,
    failure: null,
    keyChange: null,
    preflight: { names: [], answer: null, busy: false, error: null },
  };
  #listeners = new Set<() => void>();
  #stopped = false;
  #read: Pending | null = null;
  #change: Pending | null = null;
  #check: Pending | null = null;
  #poll: unknown = null;
  #hidden = false;
  /** Rule 7: until when to follow the server after an ACME save. */
  #follow: Follow = { order: null, orderFresh: false, pending: null };
  /** The highest stored-not-served generation followed: each newer one is followed once. */
  #followedPending: number | null = null;

  constructor(io: TlsIo, clock: Clock = realClock) {
    this.#io = io;
    this.#clock = clock;
  }

  getState = (): ControllerState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /**
   * Reads the state; returns `stop`. Starting again after `stop` (React's
   * development double mount) reads afresh and keeps what was shown.
   */
  start = (): (() => void) => {
    this.#stopped = false;
    this.refresh();
    return this.stop;
  };

  stop = (): void => {
    // Nothing is on its way any more, should the page start again.
    this.#set({ busy: null, preflight: { ...this.#state.preflight, busy: false } });
    this.#stopped = true;
    for (const pending of [this.#read, this.#change, this.#check]) if (pending) this.#end(pending, true);
    this.#read = this.#change = this.#check = null;
    if (this.#poll !== null) this.#clock.clearTimeout(this.#poll);
    this.#poll = null;
  };

  /** The page became visible or hidden (rule 7). */
  setVisible = (visible: boolean): void => {
    this.#hidden = !visible;
    if (this.#hidden) return this.#clearPoll();
    if (this.#delay() !== null) this.refresh();
  };

  /** Reads the state again, unless a read or a change is on its way (rule 2). */
  refresh = (): void => {
    if (this.#stopped || this.#read || this.#change) return;
    this.#clearPoll();
    const pending = this.#begin();
    this.#read = pending;
    this.#set({ loading: true });
    this.#limit(pending, this.#io.get(pending.controller.signal)).then(
      (tls) => {
        // A change or a stop cancels and forgets the read on its way (rule 1).
        if (this.#read !== pending) return;
        this.#read = null;
        this.#end(pending);
        this.#seen(tls);
        this.#set({ tls, loading: false, loadError: null });
        this.#schedulePoll();
      },
      (failure: unknown) => {
        if (this.#read !== pending) return;
        this.#read = null;
        this.#end(pending);
        this.#set({ loading: false, loadError: failure });
        this.#schedulePoll();
      },
    );
  };

  /** Sends a change (rule 2). */
  run = (mutation: Mutation): Promise<Outcome> => {
    if (this.#stopped || this.#change) return Promise.resolve("refused");
    // A read on its way would answer from before this change (rule 1).
    const cancelledRead = this.#read !== null;
    if (this.#read) {
      this.#end(this.#read, true);
      this.#read = null;
    }
    this.#clearPoll();
    const pending = this.#begin(mutation.kind === "acme" ? timing.acmeMs : timing.requestMs);
    this.#change = pending;
    this.#set({ busy: mutation.kind, failure: null, loading: false });
    return this.#limit(pending, this.#io.mutate(mutation, pending.controller.signal)).then(
      (tls): Outcome => {
        // Stopped since (and maybe started again): not this page's change any more.
        if (this.#change !== pending) return "refused";
        this.#change = null;
        this.#end(pending);
        if (mutation.kind === "acme") this.#follow = { ...this.#follow, order: this.#clock.now() + timing.followMs, orderFresh: true };
        this.#seen(tls);
        const keyChange = mutation.kind === "upload" ? null : this.#state.keyChange;
        this.#set({ tls, busy: null, loadError: null, keyChange });
        this.#schedulePoll();
        return "done";
      },
      (failure: unknown): Outcome => {
        if (this.#change !== pending) return "refused";
        this.#change = null;
        this.#end(pending);
        if (mutation.kind === "upload" && failure instanceof ProblemError && failure.code === "tls.dane_key_change") {
          // The warning is an answer about this certificate and key (rule 4),
          // but it brings no state: a read it cancelled is sent again (rule 7).
          this.#set({ busy: null, keyChange: { cert: mutation.cert, key: mutation.key } });
          if (cancelledRead) this.refresh();
          else this.#schedulePoll();
          return "confirm";
        }
        // The settings may have been stored although the answer was lost (rule 7).
        // Until a read shows the state after it, even when reads fail meanwhile.
        if (mutation.kind === "acme" && outcomeUnknown(failure)) {
          this.#follow = { ...this.#follow, order: this.#clock.now() + timing.followMs, orderFresh: false };
        }
        // Whatever became of an upload, a pending confirmation no longer holds (rule 4).
        const keyChange = mutation.kind === "upload" ? null : this.#state.keyChange;
        this.#set({ busy: null, failure: { action: mutation.kind, error: failure }, keyChange });
        // The server may have acted, or the page is out of date (rule 3).
        this.refresh();
        return "failed";
      },
    );
  };

  /** Sends the upload that got the warning again, confirmed (rule 4). */
  confirmKeyChange = (): Promise<Outcome> => {
    const pending = this.#state.keyChange;
    if (!pending) return Promise.resolve("refused");
    return this.run({ kind: "upload", cert: pending.cert, key: pending.key, confirmKeyChange: true });
  };

  cancelKeyChange = (): void => {
    // The dialog's failure is the upload's; another action's failure stays.
    this.#set({ keyChange: null, failure: this.#state.failure?.action === "upload" ? null : this.#state.failure });
  };

  /** Clears the failure of this action only: a failure of another action stays shown. */
  dismissFailure = (action: ActionKind): void => {
    if (this.#state.failure?.action !== action) return;
    this.#set({ failure: null });
  };

  /** Checks the DNS of these names; a newer check replaces this one (rule 6). */
  checkDns = (names: string[]): void => {
    if (this.#stopped) return;
    if (this.#check) this.#end(this.#check, true);
    const pending = this.#begin();
    this.#check = pending;
    this.#set({ preflight: { names, answer: null, busy: true, error: null } });
    this.#limit(pending, this.#io.preflight(names, pending.controller.signal)).then(
      (answer) => {
        if (this.#check !== pending) return;
        this.#end(pending);
        this.#set({ preflight: { names, answer, busy: false, error: null } });
      },
      (failure: unknown) => {
        if (this.#check !== pending) return;
        // What is left of the check (its other batches) is cancelled (rule 8).
        this.#end(pending, true);
        this.#set({ preflight: { names, answer: null, busy: false, error: failure } });
      },
    );
  };

  #begin(limitMs = timing.requestMs): Pending {
    const controller = new AbortController();
    let expire: (error: Error) => void = () => {};
    const expired = new Promise<never>((_resolve, reject) => {
      expire = reject;
    });
    const timer = this.#clock.setTimeout(() => {
      expire(new RequestTimeout());
      controller.abort();
    }, limitMs);
    const cancel = () => expire(new DOMException("The request was cancelled", "AbortError"));
    return { controller, timer, expired, cancel };
  }

  /**
   * The request's answer, or its time limit (rule 5). A request cancelled
   * before its I/O answered ends in the failure branch, even when the I/O
   * answers anyway. One cancelled after its I/O answered, but before this
   * race settled, still ends in the success branch: both branches check that
   * the request is still the current one.
   */
  #limit<T>(pending: Pending, request: Promise<T>): Promise<T> {
    return Promise.race([request, pending.expired]);
  }

  #end(pending: Pending, abort = false): void {
    this.#clock.clearTimeout(pending.timer);
    if (!abort) return;
    pending.cancel();
    pending.controller.abort();
  }

  #clearPoll(): void {
    if (this.#poll === null) return;
    this.#clock.clearTimeout(this.#poll);
    this.#poll = null;
  }

  /** Rule 7. Called once nothing is on its way. */
  #delay(): number | null {
    return pollDelay(this.#state.tls, this.#clock.now(), this.#follow);
  }

  /** Rule 7: a newly stored certificate is followed until it is served, for a while. */
  #seen(tls: TlsState): void {
    // A state read now is after any save being followed (rule 7).
    this.#follow.orderFresh = true;
    const pending = tls.pendingGeneration ?? null;
    // A generation one node refused stays pending there: N, null, N again is not new.
    if (pending === null || (this.#followedPending !== null && pending <= this.#followedPending)) return;
    this.#follow.pending = this.#clock.now() + timing.followMs;
    this.#followedPending = pending;
  }

  #schedulePoll(): void {
    const delay = this.#hidden ? null : this.#delay();
    if (delay === null) return;
    this.#poll = this.#clock.setTimeout(() => {
      this.#poll = null;
      this.refresh();
    }, delay);
  }

  #set(patch: Partial<ControllerState>): void {
    if (this.#stopped) return;
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }
}
