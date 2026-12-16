import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import type { Preflight, TlsState } from "../api/tls.ts";
import { RequestTimeout, timing, TlsController, type Clock, type ControllerState, type Mutation, type Outcome, type TlsIo } from "./controller.ts";

/**
 * Model test of the controller's rules (see controller.ts). A fake server,
 * network and clock, driven by a seeded random number generator, answer in
 * any order, late or never, lose requests before and after the server acted,
 * and overlap with every user action. Every rule is checked after every step;
 * a failure prints the seed and the trace.
 */

function rng(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    // xorshift32
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  return {
    next,
    chance: (p: number) => next() < p,
    int: (n: number) => Math.floor(next() * n),
    pick: <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

type Kind = "get" | "change" | "check";

interface Flight {
  id: number;
  kind: Kind;
  mutation?: Mutation;
  names?: string[];
  signal: AbortSignal;
  sentAt: number;
  /** The controller's time limit for this request. */
  limit: number;
  /** The server read or changed its state (an aborted request may still get there). */
  acted: boolean;
  /** What the server will answer once it acted. */
  outcome: { ok: true; value: TlsState | Preflight } | { ok: false; error: unknown } | null;
  /** The promise given to the controller settled. */
  settled: boolean;
  /** The answer is lost: the promise never settles (unless aborted). */
  lost: boolean;
  /** Other batches of the same request (a DNS check): they end with it, or when its signal is aborted. */
  companions: Flight[];
  /** A batch of another flight: the network doesn't answer it by itself. */
  companion: boolean;
  /** The page cancelled it (a stop, a change, a newer check or a time limit), not the controller after it was done. */
  cancelled: boolean;
  resolve: (value: TlsState | Preflight) => void;
  reject: (error: unknown) => void;
}

interface Timer {
  id: number;
  at: number;
  ms: number;
  callback: () => void;
}

/** Lets every settled promise run its callbacks (no timers: the clock is fake). */
async function flush() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

type Status = {
  phase: string;
  renewRequested: boolean;
  nextAttempt?: string | null;
  /** A staged key: waiting for DNS, or switchable. */
  next?: "waiting" | "allowed" | null;
  /** A stored certificate the listener doesn't serve yet. */
  pendingGeneration?: number | null;
};

function tlsAt(version: number, active: boolean | Status): TlsState {
  const status: Status = typeof active === "boolean" ? { phase: active ? "ordering" : "idle", renewRequested: false } : active;
  const stamp = "2026-12-01T00:00:00.000Z";
  return {
    hostname: "mail.example.org",
    source: "acme",
    editable: true,
    httpChallengeAvailable: false,
    certificate: null,
    pendingGeneration: status.pendingGeneration ?? null,
    acme: {
      directory: "https://acme.test/directory",
      contact: null,
      challenge: "tls-alpn-01",
      keyType: "ecdsa-p256",
      names: [],
      eab: false,
      phase: status.phase,
      renewAt: null,
      nextAttempt: status.nextAttempt ?? null,
      renewRequested: status.renewRequested,
      lastError: null,
      // The server's version, so the test can tell answers apart.
      leftOut: [{ name: `v${version}`, reason: "dns.missing", detail: null, until: null }],
    },
    keys: {
      current: null,
      next: status.next
        ? { keyType: "ecdsa-p256", tlsa: null, createdAt: stamp, firstSeenInDns: null, switchAllowedAt: status.next === "allowed" ? stamp : null }
        : null,
    },
    candidates: [],
  };
}

/** The model's own reading of rule 7: when the page should read again, or null. */
function expectedDelay(tls: TlsState | null, at: number, follow: { order: number | null; orderFresh?: boolean; pending: number | null }): number | null {
  const followUntil = follow.order;
  const acme = tls?.acme;
  const options: number[] = [];
  // After an ACME save: follow the server until an order shows.
  const orderShown = Boolean(acme && (acme.phase !== "idle" || acme.renewRequested));
  // Only a state read after the save can show its order.
  if (followUntil !== null && at < followUntil && (!follow.orderFresh || !orderShown)) options.push(timing.pollMs);
  // A new stored certificate: follow it until it is served, for a while.
  if (follow.pending !== null && at < follow.pending && tls?.pendingGeneration != null) options.push(timing.pollMs);
  if (acme && ["ordering", "authorizing", "finalizing", "downloading", "installing"].includes(acme.phase)) options.push(timing.pollMs);
  else if (acme?.renewRequested) {
    const next = acme.nextAttempt ? Date.parse(acme.nextAttempt) : null;
    options.push(next !== null && next > at ? Math.max(timing.pollMs, next - at) : timing.pollMs);
  }
  if (tls?.keys.next && tls.keys.next.switchAllowedAt === null) options.push(timing.slowPollMs);
  return options.length === 0 ? null : Math.min(...options);
}

/** Request timers have these lengths; any other timer is a poll. */
const isRequestTimer = (ms: number) => ms === timing.requestMs || ms === timing.acmeMs;

const versionOf = (tls: TlsState | null) => (tls ? Number(tls.acme!.leftOut[0]!.name.slice(1)) : -1);

async function runModel(seed: number, steps: number): Promise<void> {
  const random = rng(seed);
  const trace: string[] = [];
  const violations: string[] = [];
  let now = 0;
  let timerSeq = 0;
  let timers: Timer[] = [];
  const clock: Clock = {
    now: () => now,
    setTimeout: (callback, ms) => {
      const timer = { id: ++timerSeq, at: now + ms, ms, callback };
      timers.push(timer);
      return timer.id;
    },
    clearTimeout: (handle) => {
      timers = timers.filter((timer) => timer.id !== handle);
    },
  };

  // The server.
  let version = 0;
  let status: Status = { phase: "idle", renewRequested: false };
  const PHASES = ["idle", "idle", "backoff", "ordering", "authorizing", "finalizing", "downloading", "installing"];
  /** The controller should show a load error: its last read (or nothing since) failed. */
  let loadErrorExpected = false;
  /** The timer whose callback runs now: an abort meanwhile is a time limit's. */
  let firing: Timer | null = null;
  /**
   * What the model expects from answers that arrived: applied once the
   * controller has had its microtasks, and only if the controller still
   * listens then (a stop in the same tick cancels it).
   */
  const effects: (() => void)[] = [];
  /** Reads sent so far: a read sent after a failure arrived answers the failure (rule 3). */
  let readsSent = 0;
  /** The action whose failure the page should show (rule 3: never the DANE warning). */
  let failureExpected: string | null = null;
  /** The latest DNS check failed (and nothing replaced it). */
  let checkErrorExpected = false;
  let visible = true;
  const answers = new Map<object, Flight>();
  const flights: Flight[] = [];
  let flightSeq = 0;
  /** Uploads that got the warning, as delivered to the controller. */
  const warned = new Set<string>();
  /** The upload the confirmation must ask about: the last warning, until cancelled or an upload succeeds. */
  let ask: string | null = null;
  /** The user confirmed the warning for this payload and it was not sent yet. */
  let confirmable: string | null = null;
  let stopped = false;
  let stoppedState: ControllerState | null = null;
  let sentAfterStop = false;
  /** A change failed and the controller must read again (rule 3). */
  let readOwed = false;
  /** A change cancelled a read: once the change ends, its state or a new read must replace it (rule 7). */
  let replaceOwed = false;
  /** The user is starting a change: an abort of a read now is the change's. */
  let inUserRun = false;
  /** The controller is running its callbacks. */
  let flushing = false;
  /** Rule 7: after an ACME save answered at t, follow until t + followMs. */
  const follow: { order: number | null; orderFresh: boolean; pending: number | null } = { order: null, orderFresh: false, pending: null };
  let followedPending: number | null = null;
  /** A state the controller shows now: a pending generation newer than any followed starts following it. */
  const seen = (tls: TlsState) => {
    follow.orderFresh = true;
    const pending = tls.pendingGeneration ?? null;
    if (pending === null || (followedPending !== null && pending <= followedPending)) return;
    follow.pending = now + timing.followMs;
    followedPending = pending;
  };
  let latestCheck: Flight | null = null;
  /** Bumped when the page closes; a change of an earlier page must end as refused. */
  let page = 0;
  const outcomes: { outcome: Outcome; stale: boolean }[] = [];
  const tracked: { sentBy: number; settled: boolean }[] = [];
  const track = (promise: Promise<Outcome>) => {
    const entry = { sentBy: page, settled: false };
    tracked.push(entry);
    void promise.then((outcome) => {
      entry.settled = true;
      outcomes.push({ outcome, stale: page !== entry.sentBy });
    });
  };

  const payload = (cert: string, key: string) => `${cert}|${key}`;
  /** Requests on their way, one per signal (the batches of a check share one). */
  const inFlight = (kind: Kind) => [
    ...new Set(flights.filter((flight) => flight.kind === kind && !flight.settled && !flight.signal.aborted).map((flight) => flight.signal)),
  ];

  const send = (kind: Kind, signal: AbortSignal, extra: Partial<Flight>): Promise<TlsState | Preflight> => {
    if (stopped) sentAfterStop = true;
    if (kind !== "check" && inFlight("change").length > 0) violations.push(`rule 2: ${kind} sent while a change waits`);
    if (kind === "get" && inFlight("get").length > 0) violations.push("rule 2: two reads at once");
    if (kind === "get") {
      readOwed = false;
      replaceOwed = false;
      readsSent += 1;
    }
    if (kind === "change") failureExpected = null;
    if (kind === "check") checkErrorExpected = false;
    if (kind === "change") {
      const mutation = extra.mutation!;
      if (mutation.kind === "upload" && mutation.confirmKeyChange) {
        const sent = payload(mutation.cert, mutation.key);
        if (confirmable !== sent || !warned.has(sent)) violations.push(`rule 4: confirmKeyChange sent for ${sent} (confirmed: ${confirmable})`);
        confirmable = null;
      }
    }
    return new Promise((resolve, reject) => {
      const flight: Flight = {
        id: ++flightSeq,
        kind,
        signal,
        sentAt: now,
        limit: extra.mutation?.kind === "acme" ? timing.acmeMs : timing.requestMs,
        acted: false,
        outcome: null,
        settled: false,
        lost: false,
        cancelled: false,
        companions: [],
        companion: false,
        resolve,
        reject,
        ...extra,
      };
      if (kind === "check") latestCheck = flight;
      flights.push(flight);
      if (kind === "check" && random.chance(0.5)) {
        // Another batch of the same check, on the same signal.
        const batch: Flight = { ...flight, id: ++flightSeq, companions: [], companion: true, resolve: () => {}, reject: () => {} };
        flight.companions.push(batch);
        flights.push(batch);
        signal.addEventListener("abort", () => {
          batch.settled = true;
        });
      }
      trace.push(`t=${now} send #${flight.id} ${kind}${extra.mutation ? ` ${extra.mutation.kind}${"confirmKeyChange" in extra.mutation && extra.mutation.confirmKeyChange ? "!" : ""}` : ""}`);
      // Like fetch, aborting rejects at once, whether or not the server acted.
      // Some I/O ignores the signal and may still answer later.
      const ignoresAbort = random.chance(0.3);
      signal.addEventListener("abort", () => {
        if (kind === "get" && inUserRun && !stopped) replaceOwed = true;
        // The controller aborts what is left of a request it is done with
        // (rule 8): that happens while it runs its callbacks.
        if (!flushing) flight.cancelled = true;
        if (flight.settled) return;
        trace.push(`t=${now} abort #${flight.id}${ignoresAbort ? " (ignored)" : ""}`);
        // The server may have acted: the controller must read again (rule 3).
        if (kind === "change" && !stopped) {
          readOwed = true;
          failureExpected = extra.mutation!.kind;
          if (extra.mutation?.kind === "upload") ask = null;
          // A time limit: the settings may have been stored.
          if (extra.mutation?.kind === "acme" && firing !== null) Object.assign(follow, { order: now + timing.followMs, orderFresh: false });
        }
        // Only a time limit aborts while a timer fires (a poll cancels nothing).
        const timedOut = firing !== null;
        if (timedOut && now < flight.sentAt + flight.limit) violations.push(`rule 5: #${flight.id} cut off before its time limit`);
        if (kind === "get" && timedOut) loadErrorExpected = true;
        if (kind === "check" && timedOut) checkErrorExpected = true;
        if (ignoresAbort) return;
        flight.settled = true;
        reject(new DOMException("The request was aborted", "AbortError"));
      });
    });
  };

  const io: TlsIo = {
    get: (signal) => send("get", signal, {}) as Promise<TlsState>,
    mutate: (mutation, signal) => send("change", signal, { mutation }) as Promise<TlsState>,
    preflight: (names, signal) => send("check", signal, { names }) as Promise<Preflight>,
  };

  /** The server handles a request (rule: an aborted request may still reach it). */
  const act = (flight: Flight) => {
    flight.acted = true;
    if (random.chance(0.1)) {
      const unreachable = flight.mutation?.kind === "acme" && random.chance(0.5);
      flight.outcome = {
        ok: false,
        error: unreachable
          ? new ProblemError(502, { code: "acme.unreachable" })
          : random.chance(0.5)
            ? new ProblemError(500, { code: "server.error" })
            : new ProblemError(401, { code: "auth.required" }),
      };
    } else if (flight.kind === "get") {
      // The listener may have loaded the stored certificate meanwhile.
      if (status.pendingGeneration != null && random.chance(0.1)) status = { ...status, pendingGeneration: null };
      // Two nodes: the other one may serve it already (pending N, then null, then N again).
      const node = status.pendingGeneration != null && random.chance(0.3) ? { ...status, pendingGeneration: null } : status;
      flight.outcome = { ok: true, value: tlsAt(version, node) };
    } else if (flight.kind === "check") {
      flight.outcome = { ok: true, value: { results: [], hostnameAddresses: [`192.0.2.${flight.id % 250}`] } };
    } else {
      const mutation = flight.mutation!;
      if (mutation.kind === "upload" && !mutation.confirmKeyChange && random.chance(0.6)) {
        flight.outcome = { ok: false, error: new ProblemError(409, { code: "tls.dane_key_change" }) };
      } else if (random.chance(0.15)) {
        flight.outcome = { ok: false, error: new ProblemError(409, { code: "tls.key_switch_early" }) };
      } else {
        version += 1;
        // Offsets end in 77 ms, so a poll's delay never equals a time limit.
        const offset = random.pick([-60_000_077, -5_077, 7_777, 64_477, 3_600_077]);
        status = {
          phase: random.pick(PHASES),
          renewRequested: random.chance(0.3),
          nextAttempt: random.chance(0.5) ? new Date(now + offset).toISOString() : null,
          next: random.pick([null, null, "waiting", "allowed"] as const),
          pendingGeneration: random.pick([null, null, version]),
        };
        flight.outcome = { ok: true, value: tlsAt(version, status) };
      }
    }
    if (flight.outcome.ok) answers.set(flight.outcome.value, flight);
    trace.push(`t=${now} server acts on #${flight.id} -> ${flight.outcome.ok ? `ok v${version}` : (flight.outcome.error as ProblemError).code}`);
  };

  const deliver = (flight: Flight) => {
    if (flight.settled) return;
    flight.settled = true;
    const outcome = flight.outcome!;
    trace.push(`t=${now} deliver #${flight.id}`);
    // The controller no longer listens to an aborted request, also one
    // cancelled after its answer arrived but before the controller saw it.
    const heard = () => !flight.cancelled;
    if (outcome.ok) {
      // All batches answered.
      for (const batch of flight.companions) batch.settled = true;
      effects.push(() => {
        if (!heard()) return;
        if (flight.kind === "change") replaceOwed = false;
        if (flight.mutation?.kind === "acme") follow.order = now + timing.followMs;
        if (flight.kind !== "check") seen(outcome.value as TlsState);
        if (flight.mutation?.kind === "upload") ask = null;
        if (flight.kind !== "check") loadErrorExpected = false;
        if (flight.kind === "check") checkErrorExpected = false;
      });
      flight.resolve(outcome.value);
      return;
    }
    const error = outcome.error;
    const readsBefore = readsSent;
    effects.push(() => {
      if (!heard()) return;
      if (flight.kind === "get") loadErrorExpected = true;
      if (flight.kind === "check") checkErrorExpected = true;
      if (flight.kind !== "change") return;
      if (error instanceof ProblemError && error.code === "tls.dane_key_change") {
        const mutation = flight.mutation as Extract<Mutation, { kind: "upload" }>;
        const sent = payload(mutation.cert, mutation.key);
        warned.add(sent);
        ask = sent;
      } else {
        if (readsSent === readsBefore) readOwed = true;
        failureExpected = flight.mutation!.kind;
        // A failure that doesn't say whether the settings were stored (rule 7).
        if (flight.mutation?.kind === "acme" && error instanceof ProblemError && error.status >= 500 && error.code !== "acme.unreachable") {
          Object.assign(follow, { order: now + timing.followMs, orderFresh: false });
        }
        if (flight.mutation?.kind === "upload") ask = null;
      }
    });
    flight.reject(error);
  };

  const failNetwork = (flight: Flight) => {
    if (flight.settled) return;
    flight.settled = true;
    trace.push(`t=${now} network error #${flight.id}${flight.acted ? " (after the server acted)" : ""}`);
    const readsBefore = readsSent;
    effects.push(() => {
      if (flight.cancelled) return;
      if (flight.kind === "change" && readsSent === readsBefore) readOwed = true;
      if (flight.kind === "change") failureExpected = flight.mutation!.kind;
      if (flight.mutation?.kind === "acme") Object.assign(follow, { order: now + timing.followMs, orderFresh: false });
      if (flight.mutation?.kind === "upload") ask = null;
      if (flight.kind === "get") loadErrorExpected = true;
      if (flight.kind === "check") checkErrorExpected = true;
    });
    flight.reject(new NetworkError(new TypeError("Failed to fetch")));
  };

  const controller = new TlsController(io, clock);
  const shown = new Set<object>();
  let lastVersion = -1;
  controller.start();
  await flush();

  const uploadPayloads = [
    ["cert-a", "key-a"],
    ["cert-b", "key-b"],
  ] as const;

  const check = (label: string) => {
    const state = controller.getState();
    const fail = (message: string) => violations.push(`${label}: ${message}`);
    if (stopped) {
      if (state !== stoppedState) fail("rule 5: the state changed after stop");
      if (sentAfterStop) fail("rule 5: a request was sent after stop");
      if (timers.length > 0) fail(`rule 5: ${timers.length} timers left after stop`);
      for (const flight of flights) if (!flight.settled && !flight.signal.aborted) fail(`rule 5: #${flight.id} not cancelled by stop`);
    } else {
      // Rule 1: the shown state never goes back, and only answers are shown.
      const shownVersion = versionOf(state.tls);
      if (shownVersion < lastVersion) fail(`rule 1: shown v${shownVersion} after v${lastVersion}`);
      lastVersion = Math.max(lastVersion, shownVersion);
      if (state.tls && !answers.has(state.tls)) fail("rule 3: shown state is not a server answer");
      if (state.tls) shown.add(state.tls);
      // Rule 2: busy only while the change waits, and a change always ends.
      const changes = inFlight("change");
      if (changes.length > 1) fail("rule 2: two changes in flight");
      if (state.busy !== null && changes.length === 0) fail("rule 2: busy without a change in flight");
      if (state.busy === null && changes.length > 0) fail("rule 2: a change in flight without busy");
      if (state.busy !== null && state.failure !== null) fail("rule 3: an old failure stays while another change runs");
      // The read shown as running is the one in flight, and its failure is shown until a later answer.
      if (state.loading !== inFlight("get").length > 0) fail(`loading is ${state.loading} with ${inFlight("get").length} reads in flight`);
      if (Boolean(state.loadError) !== loadErrorExpected) fail(`load error shown: ${Boolean(state.loadError)}, expected ${loadErrorExpected}`);
      // Rule 3: after a failed change, the state is read again.
      if (readOwed) fail("rule 3: a change failed and no read followed");
      if ((state.failure?.action ?? null) !== failureExpected) fail(`rule 3: shows the failure of ${state.failure?.action ?? "nothing"}, expected ${failureExpected ?? "nothing"}`);
      // Rule 4: the confirmation asks about the upload the server warned about last, until cancelled or replaced.
      const asked = state.keyChange ? payload(state.keyChange.cert, state.keyChange.key) : null;
      if (asked !== ask) fail(`rule 4: asks to confirm ${asked}, expected ${ask}`);
      // Rule 5: every request ends by its time limit.
      for (const flight of flights) {
        if (!flight.settled && !flight.signal.aborted && now >= flight.sentAt + flight.limit) fail(`rule 5: #${flight.id} outlived its time limit`);
      }
      // Rule 6: only the latest check is shown.
      const answer = state.preflight.answer;
      if (answer && answers.get(answer) !== latestCheck) fail("rule 6: shows the answer of an older check");
      if (state.preflight.busy && (!latestCheck || latestCheck.settled)) fail("rule 6: check busy without a check in flight");
      if (inFlight("check").length > 1) fail("rule 6: an older check was not cancelled");
      if (!state.preflight.busy && inFlight("check").length > 0) fail("rule 8: a finished check left a request on its way");
      if (Boolean(state.preflight.error) !== checkErrorExpected) fail(`rule 6: check error shown: ${Boolean(state.preflight.error)}, expected ${checkErrorExpected}`);
      // Rule 7: a poll is pending exactly while there is something to follow
      // and nothing is on its way, and it waits as long as the rule says.
      const polls = timers.filter((timer) => !isRequestTimer(timer.ms));
      const idle = inFlight("get").length === 0 && changes.length === 0;
      const due = idle && visible && expectedDelay(state.tls, now, follow) !== null;
      if (polls.length > 1) fail("rule 7: more than one poll pending");
      if (due && polls.length === 0) fail("rule 7: something to follow and nothing follows it");
      if (polls.length > 0 && (!idle || !visible)) fail("rule 7: polls while it should not");
      for (const poll of polls) {
        // What the rule says at the moment the poll was planned.
        const wanted = expectedDelay(state.tls, poll.at - poll.ms, follow);
        if (poll.ms !== wanted) fail(`rule 7: polls after ${poll.ms} ms, expected ${wanted}`);
      }
      if (replaceOwed && changes.length === 0) fail("rule 7: a read a change cancelled was not replaced");
    }
    for (const { outcome, stale } of outcomes.splice(0)) {
      if (stale && outcome !== "refused") fail(`rule 5: a change of a closed page ended as ${outcome}`);
    }
    if (tracked.some((entry) => entry.sentBy !== page && !entry.settled)) fail("rule 5: a change of a closed page never ended");
    if (violations.length > 0) {
      throw new Error(`seed ${seed}: ${violations.join("; ")}\n${trace.slice(-40).join("\n")}`);
    }
  };

  /** The controller has its microtasks; then the model's expectations of what arrived apply. */
  const settle = async () => {
    flushing = true;
    await flush();
    flushing = false;
    for (const effect of effects.splice(0)) effect();
  };

  check("start");
  /** An answer just arrived: the user may act in the same moment, before the controller saw it. */
  let sameTick = false;
  for (let step = 0; step < steps; step += 1) {
    const roll = sameTick ? 45 + random.int(55) : random.int(100);
    sameTick = false;
    const open = flights.filter((flight) => !flight.settled && !flight.companion);
    let arrived = false;
    if (roll < 25 && open.length > 0) {
      // The network and the server.
      const flight = random.pick(open);
      if (!flight.acted && random.chance(0.8)) act(flight);
      else if (flight.acted && !flight.lost) {
        const fate = random.int(10);
        arrived = fate < 7 || fate === 9;
        if (fate < 7) deliver(flight);
        else if (fate < 9) flight.lost = true;
        else failNetwork(flight);
      } else if (!flight.acted) {
        failNetwork(flight);
        arrived = true;
      }
    } else if (roll < 30) {
      // An aborted request may still reach the server.
      const late = flights.find((flight) => flight.settled && !flight.acted && !flight.companion);
      if (late) act(late);
    } else if (roll < 45) {
      // Time passes; timers fire in order.
      now += random.pick([100, 1000, timing.pollMs, timing.requestMs, timing.acmeMs - timing.requestMs]);
      for (;;) {
        const due = timers.filter((timer) => timer.at <= now).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((timer) => timer !== due);
        trace.push(`t=${now} timer ${due.ms}`);
        firing = due;
        due.callback();
        firing = null;
        await settle();
      }
    } else if (roll < 98) {
      // The user.
      const action = random.int(12);
      const state = controller.getState();
      if (action === 0) {
        trace.push(`t=${now} user refresh`);
        controller.refresh();
      } else if (action === 1) {
        trace.push(`t=${now} user saves`);
        inUserRun = true;
        track(controller.run({
          kind: "acme",
          settings: { directory: "https://acme.test/directory", contact: null, challenge: "tls-alpn-01", keyType: "ecdsa-p256", names: [], agreeTerms: true, eab: null },
        }));
        inUserRun = false;
      } else if (action === 2) {
        trace.push(`t=${now} user renews`);
        inUserRun = true;
        track(controller.run({ kind: "renew" }));
        inUserRun = false;
      } else if (action === 3 || action === 4) {
        const [cert, key] = random.pick(uploadPayloads);
        trace.push(`t=${now} user uploads ${cert}`);
        inUserRun = true;
        track(controller.run({ kind: "upload", cert, key, confirmKeyChange: false }));
        inUserRun = false;
      } else if (action === 5) {
        trace.push(`t=${now} user confirms`);
        if (state.keyChange && state.busy === null) confirmable = payload(state.keyChange.cert, state.keyChange.key);
        inUserRun = true;
        track(controller.confirmKeyChange());
        inUserRun = false;
      } else if (action === 6) {
        trace.push(`t=${now} user cancels the confirmation`);
        controller.cancelKeyChange();
        confirmable = null;
        if (!stopped) {
          ask = null;
          // The dialog's failure is the upload's; another action's stays.
          if (failureExpected === "upload") failureExpected = null;
        }
      } else if (action === 7) {
        trace.push(`t=${now} user stages/switches/discards a key`);
        inUserRun = true;
        track(controller.run(random.pick<Mutation>([{ kind: "stageKey" }, { kind: "switchKey", tlsa: "3 1 1 aa" }, { kind: "discardKey", tlsa: "3 1 1 aa" }])));
        inUserRun = false;
      } else if (action === 8 || action === 9) {
        trace.push(`t=${now} user checks DNS`);
        controller.checkDns([`n${random.int(5)}.example.org`]);
      } else if (action === 10) {
        visible = !visible;
        trace.push(`t=${now} page ${visible ? "shown" : "hidden"}`);
        const before = readsSent;
        controller.setVisible(visible);
        // Rule 7: no more reads than following the server needs.
        if (readsSent > before && expectedDelay(state.tls, now, follow) === null) violations.push("rule 7: read on showing the page with nothing to follow");
      } else {
        // The alert of one action: another action's failure stays.
        const kind = random.pick<Mutation["kind"]>(["acme", "renew", "upload", "stageKey", "switchKey", "discardKey"]);
        trace.push(`t=${now} user dismisses the failure of ${kind}`);
        controller.dismissFailure(kind);
        if (!stopped && failureExpected === kind) failureExpected = null;
      }
    } else if (!stopped && random.chance(0.3)) {
      trace.push(`t=${now} page closes`);
      stopped = true;
      page += 1;
      controller.stop();
      stoppedState = controller.getState();
      if (random.chance(0.5)) {
        // React's development double mount: open again in the same tick.
        trace.push(`t=${now} page opens again at once`);
        stopped = false;
        sentAfterStop = false;
        stoppedState = null;
        controller.start();
      }
    } else if (stopped) {
      // React's development double mount, or the page opened again.
      trace.push(`t=${now} page opens again`);
      stopped = false;
      sentAfterStop = false;
      stoppedState = null;
      controller.start();
    }
    if (arrived && random.chance(0.3)) {
      sameTick = true;
      continue;
    }
    await settle();
    check(`step ${step}`);
  }
}

describe("certificates controller, model", () => {
  const base = Number(process.env.MODEL_SEED ?? 1);
  const runs = Number(process.env.MODEL_RUNS ?? 1000);
  it(`keeps every rule over ${runs} seeded runs`, async () => {
    for (let seed = base; seed < base + runs; seed += 1) await runModel(seed, 150);
  }, 120_000);
});

describe("certificates controller, cases", () => {
  function setup() {
    const calls: { kind: string; mutation?: Mutation; signal: AbortSignal; resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
    const io: TlsIo = {
      get: (signal) => new Promise((resolve, reject) => calls.push({ kind: "get", signal, resolve: resolve as (value: unknown) => void, reject })),
      mutate: (mutation, signal) => new Promise((resolve, reject) => calls.push({ kind: "change", mutation, signal, resolve: resolve as (value: unknown) => void, reject })),
      preflight: (_names, signal) => new Promise((resolve, reject) => calls.push({ kind: "check", signal, resolve: resolve as (value: unknown) => void, reject })),
    };
    let timers: { at: number; callback: () => void; id: number }[] = [];
    let now = 0;
    let seq = 0;
    const clock: Clock = {
      now: () => now,
      setTimeout: (callback, ms) => {
        timers.push({ at: now + ms, callback, id: ++seq });
        return seq;
      },
      clearTimeout: (handle) => {
        timers = timers.filter((timer) => timer.id !== handle);
      },
    };
    const advance = async (ms: number) => {
      now += ms;
      for (const timer of timers.filter((entry) => entry.at <= now)) {
        timers = timers.filter((entry) => entry !== timer);
        timer.callback();
      }
      await flush();
    };
    return { calls, controller: new TlsController(io, clock), advance };
  }

  it("drops a read that was on its way when a change started", async () => {
    const { calls, controller } = setup();
    controller.start();
    const read = calls[0]!;
    const outcome = controller.run({ kind: "renew" });
    expect(read.signal.aborted).toBe(true);
    calls[1]!.resolve(tlsAt(2, false));
    expect(await outcome).toBe("done");
    read.resolve(tlsAt(1, false));
    await flush();
    expect(versionOf(controller.getState().tls)).toBe(2);
  });

  it("asks again after a change failed, and keeps what it showed", async () => {
    const { calls, controller } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    const outcome = controller.run({ kind: "switchKey", tlsa: "3 1 1 aa" });
    calls[1]!.reject(new ProblemError(409, { code: "tls.key_switch_early" }));
    expect(await outcome).toBe("failed");
    expect(controller.getState().failure?.action).toBe("switchKey");
    expect(versionOf(controller.getState().tls)).toBe(1);
    expect(calls[2]?.kind).toBe("get");
  });

  it("confirms exactly the upload the server warned about", async () => {
    const { calls, controller } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    const first = controller.run({ kind: "upload", cert: "C", key: "K", confirmKeyChange: false });
    calls[1]!.reject(new ProblemError(409, { code: "tls.dane_key_change" }));
    expect(await first).toBe("confirm");
    expect(controller.getState().keyChange).toEqual({ cert: "C", key: "K" });
    // No read: the warning is an answer, nothing changed on the server.
    expect(calls).toHaveLength(2);
    const second = controller.confirmKeyChange();
    expect(calls[2]!.mutation).toEqual({ kind: "upload", cert: "C", key: "K", confirmKeyChange: true });
    calls[2]!.resolve(tlsAt(2, false));
    expect(await second).toBe("done");
    expect(controller.getState().keyChange).toBeNull();
  });

  it("ends a change that never gets an answer at its time limit", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    const outcome = controller.run({ kind: "renew" });
    await advance(timing.requestMs);
    expect(await outcome).toBe("failed");
    expect(controller.getState().failure?.error).toBeInstanceOf(RequestTimeout);
    expect(controller.getState().busy).toBeNull();
    expect(calls[1]!.signal.aborted).toBe(true);
    // The renewal may have started on the server: read again.
    expect(calls[2]?.kind).toBe("get");
  });

  it("polls while an order runs and stops when it ends", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, true));
    await flush();
    await advance(timing.pollMs);
    expect(calls[1]?.kind).toBe("get");
    calls[1]!.resolve(tlsAt(1, false));
    await flush();
    await advance(timing.pollMs * 3);
    expect(calls).toHaveLength(2);
  });

  it("starts again after a stop, as React's development double mount does", async () => {
    const { calls, controller } = setup();
    const stop = controller.start();
    stop();
    expect(calls[0]!.signal.aborted).toBe(true);
    controller.start();
    expect(calls[1]?.kind).toBe("get");
    calls[0]!.resolve(tlsAt(1, false));
    calls[1]!.resolve(tlsAt(2, false));
    await flush();
    expect(versionOf(controller.getState().tls)).toBe(2);
  });

  it("keeps following an order after the DANE warning (found by the model, seed 11)", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, true));
    await flush();
    const outcome = controller.run({ kind: "upload", cert: "C", key: "K", confirmKeyChange: false });
    calls[1]!.reject(new ProblemError(409, { code: "tls.dane_key_change" }));
    expect(await outcome).toBe("confirm");
    await advance(timing.pollMs);
    expect(calls[2]?.kind).toBe("get");
  });

  it("is not busy after a restart with a change cancelled by the stop (found by the model, seed 4)", async () => {
    const { calls, controller } = setup();
    const stop = controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    void controller.run({ kind: "renew" });
    stop();
    controller.start();
    expect(controller.getState().busy).toBeNull();
    expect(calls[1]!.signal.aborted).toBe(true);
  });

  it("ends a change at stop even when the I/O ignores the abort (found in review)", async () => {
    const { controller } = setup();
    controller.start();
    const outcome = controller.run({ kind: "renew" });
    controller.stop();
    // The fake I/O never settles; the stop alone must end the change.
    expect(await outcome).toBe("refused");
  });

  it("stops asking to confirm once the confirmed upload failed (found in review)", async () => {
    const { calls, controller } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    const first = controller.run({ kind: "upload", cert: "C", key: "K", confirmKeyChange: false });
    calls[1]!.reject(new ProblemError(409, { code: "tls.dane_key_change" }));
    expect(await first).toBe("confirm");
    const second = controller.confirmKeyChange();
    // The server installed it, but the answer was lost.
    calls[2]!.reject(new ProblemError(504, { code: "server.error" }));
    expect(await second).toBe("failed");
    expect(controller.getState().keyChange).toBeNull();
    expect(controller.getState().failure?.action).toBe("upload");
    expect(calls[3]?.kind).toBe("get");
  });

  it("waits longer than the server's 25 s for saving the ACME settings (review D4)", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    const outcome = controller.run({
      kind: "acme",
      settings: { directory: "https://acme.test/directory", contact: null, challenge: "tls-alpn-01", keyType: "ecdsa-p256", names: [], agreeTerms: true, eab: null },
    });
    await advance(35_000);
    expect(calls[1]!.signal.aborted).toBe(false);
    calls[1]!.reject(new ProblemError(502, { code: "acme.unreachable" }));
    expect(await outcome).toBe("failed");
    expect(controller.getState().failure?.error).toBeInstanceOf(ProblemError);
  });

  it("doesn't record the DANE warning as a failure (review M49)", async () => {
    const { calls, controller } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    const outcome = controller.run({ kind: "upload", cert: "C", key: "K", confirmKeyChange: false });
    calls[1]!.reject(new ProblemError(409, { code: "tls.dane_key_change" }));
    expect(await outcome).toBe("confirm");
    expect(controller.getState().failure).toBeNull();
  });

  it("drops the error of the previous DNS check when a new one starts (review M64)", async () => {
    const { calls, controller } = setup();
    controller.checkDns(["a.example.org"]);
    calls[0]!.reject(new ProblemError(503, { code: "server.error" }));
    await flush();
    expect(controller.getState().preflight.error).toBeInstanceOf(ProblemError);
    controller.checkDns(["a.example.org"]);
    expect(controller.getState().preflight.error).toBeNull();
  });

  it("doesn't poll a hidden page, and reads at once when it is shown again", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, true));
    await flush();
    controller.setVisible(false);
    await advance(timing.pollMs * 3);
    expect(calls).toHaveLength(1);
    // An answer that arrives while hidden doesn't start polling either.
    controller.refresh();
    calls[1]!.resolve(tlsAt(1, true));
    await flush();
    await advance(timing.pollMs * 3);
    expect(calls).toHaveLength(2);
    controller.setVisible(true);
    expect(calls[2]?.kind).toBe("get");
  });

  it("ignores a read whose answer arrived in the tick the page closed and opened again (review C1)", async () => {
    const { calls, controller } = setup();
    const stop = controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    stop();
    controller.start();
    await flush();
    controller.refresh();
    // The second read is still on its way: no third one (rule 2), and the old answer didn't end it.
    expect(calls.filter((call) => call.kind === "get")).toHaveLength(2);
    expect(controller.getState().loading).toBe(true);
  });

  it("reads every minute while a staged key waits for DNS, and stops once it may switch (review R3)", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, { phase: "idle", renewRequested: false, next: "waiting" }));
    await flush();
    await advance(timing.slowPollMs - 1);
    expect(calls).toHaveLength(1);
    await advance(1);
    expect(calls[1]?.kind).toBe("get");
    calls[1]!.resolve(tlsAt(1, { phase: "idle", renewRequested: false, next: "allowed" }));
    await flush();
    await advance(timing.slowPollMs * 3);
    expect(calls).toHaveLength(2);
  });

  it("waits for the next allowed attempt instead of polling through a backoff", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, { phase: "backoff", renewRequested: true, nextAttempt: new Date(600_000).toISOString() }));
    await flush();
    await advance(599_999);
    expect(calls).toHaveLength(1);
    await advance(1);
    expect(calls[1]?.kind).toBe("get");
  });

  it("reads again when a DANE warning ends an upload that cancelled a read (CodeRabbit 4897626097)", async () => {
    const { calls, controller } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    controller.refresh();
    const outcome = controller.run({ kind: "upload", cert: "C", key: "K", confirmKeyChange: false });
    expect(calls[1]!.signal.aborted).toBe(true);
    calls[2]!.reject(new ProblemError(409, { code: "tls.dane_key_change" }));
    expect(await outcome).toBe("confirm");
    expect(calls[3]?.kind).toBe("get");
    expect(controller.getState().keyChange).toEqual({ cert: "C", key: "K" });
  });

  it("cancels what is left of a DNS check once it failed (CodeRabbit 4897626102)", async () => {
    const { calls, controller } = setup();
    controller.checkDns(["a.example.org"]);
    calls[0]!.reject(new ProblemError(503, { code: "server.error" }));
    await flush();
    expect(controller.getState().preflight.error).toBeInstanceOf(ProblemError);
    expect(calls[0]!.signal.aborted).toBe(true);
  });

  it("follows the server after an ACME save until the order shows (CodeRabbit 4897626088)", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    const outcome = controller.run({
      kind: "acme",
      settings: { directory: "https://acme.test/directory", contact: null, challenge: "tls-alpn-01", keyType: "ecdsa-p256", names: [], agreeTerms: true, eab: null },
    });
    // The server answers before its worker has started the order.
    calls[1]!.resolve(tlsAt(2, false));
    expect(await outcome).toBe("done");
    await advance(timing.pollMs);
    expect(calls[2]?.kind).toBe("get");
    calls[2]!.resolve(tlsAt(2, false));
    await flush();
    await advance(timing.pollMs);
    expect(calls[3]?.kind).toBe("get");
    // The order shows: now the usual rule decides.
    calls[3]!.resolve(tlsAt(3, { phase: "backoff", renewRequested: false }));
    await flush();
    await advance(timing.followMs);
    expect(calls).toHaveLength(4);
  });

  it("stops following after a minute when no order shows", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    void controller.run({
      kind: "acme",
      settings: { directory: "https://acme.test/directory", contact: null, challenge: "tls-alpn-01", keyType: "ecdsa-p256", names: [], agreeTerms: true, eab: null },
    });
    calls[1]!.resolve(tlsAt(2, false));
    await flush();
    for (let index = 2; ; index += 1) {
      await advance(timing.pollMs);
      if (!calls[index]) break;
      calls[index]!.resolve(tlsAt(2, false));
      await flush();
    }
    const reads = calls.length;
    expect(reads).toBeLessThanOrEqual(2 + timing.followMs / timing.pollMs);
    await advance(timing.followMs * 2);
    expect(calls).toHaveLength(reads);
  });

  it("follows the server after an ACME save whose answer was lost (review R3-A)", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    const outcome = controller.run({
      kind: "acme",
      settings: { directory: "https://acme.test/directory", contact: null, challenge: "tls-alpn-01", keyType: "ecdsa-p256", names: [], agreeTerms: true, eab: null },
    });
    // The server stored the settings; the answer is lost and the time limit ends the save.
    await advance(timing.acmeMs);
    expect(await outcome).toBe("failed");
    const read = calls.length - 1;
    expect(calls[read]?.kind).toBe("get");
    calls[read]!.resolve(tlsAt(1, false));
    await flush();
    await advance(timing.pollMs);
    expect(calls).toHaveLength(read + 2);
  });

  it("doesn't follow a save the server refused", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    const outcome = controller.run({
      kind: "acme",
      settings: { directory: "https://acme.test/directory", contact: null, challenge: "tls-alpn-01", keyType: "ecdsa-p256", names: [], agreeTerms: true, eab: null },
    });
    calls[1]!.reject(new ProblemError(422, { code: "acme.terms" }));
    expect(await outcome).toBe("failed");
    calls[2]!.resolve(tlsAt(1, false));
    await flush();
    await advance(timing.pollMs * 3);
    expect(calls).toHaveLength(3);
  });

  it("follows a stored certificate until it is served, for a minute at most (review R3-B)", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    const outcome = controller.run({ kind: "upload", cert: "C", key: "K", confirmKeyChange: false });
    // As the server: the upload's answer still shows the old certificate, the new one pending.
    calls[1]!.resolve(tlsAt(2, { phase: "idle", renewRequested: false, pendingGeneration: 8 }));
    expect(await outcome).toBe("done");
    await advance(timing.pollMs);
    expect(calls[2]?.kind).toBe("get");
    calls[2]!.resolve(tlsAt(2, { phase: "idle", renewRequested: false, pendingGeneration: 8 }));
    await flush();
    let index = 3;
    // Still pending after a minute (a listener that refused it): the page stops asking.
    for (; index < 30; index += 1) {
      await advance(timing.pollMs);
      if (!calls[index]) break;
      calls[index]!.resolve(tlsAt(2, { phase: "idle", renewRequested: false, pendingGeneration: 8 }));
      await flush();
    }
    expect(index).toBeLessThanOrEqual(2 + timing.followMs / timing.pollMs + 1);
    await advance(timing.followMs);
    expect(calls).toHaveLength(index);
  });

  it("follows a stored certificate a read shows, as after an installed renewal", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, { phase: "idle", renewRequested: false, pendingGeneration: 9 }));
    await flush();
    await advance(timing.pollMs);
    expect(calls[1]?.kind).toBe("get");
  });

  it("doesn't follow again a generation one node keeps pending (N, null, N) (review 4 C-A)", async () => {
    const { calls, controller, advance } = setup();
    // A staged key waits for DNS (a read every minute). Reads alternate between a node that
    // refused generation 8 (still pending there) and one that serves it.
    const state = (index: number) =>
      tlsAt(1, { phase: "idle", renewRequested: false, next: "waiting", pendingGeneration: index % 2 === 0 ? 8 : null });
    controller.start();
    calls[0]!.resolve(state(0));
    await flush();
    for (let second = 0; second < 10 * 60; second += 1) {
      const before = calls.length;
      await advance(1000);
      for (let index = before; index < calls.length; index += 1) {
        calls[index]!.resolve(state(index));
        await flush();
      }
    }
    // 8 was followed once (every 5 s, at most a minute); after that only the slow read: about one a minute.
    expect(calls.length).toBeLessThanOrEqual(14);
  });

  it("doesn't follow a save the server answered with acme.unreachable (nothing stored) (review 4 C-B)", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    calls[0]!.resolve(tlsAt(1, false));
    await flush();
    const outcome = controller.run({
      kind: "acme",
      settings: { directory: "https://acme.test/directory", contact: null, challenge: "tls-alpn-01", keyType: "ecdsa-p256", names: [], agreeTerms: true, eab: null },
    });
    calls[1]!.reject(new ProblemError(502, { code: "acme.unreachable" }));
    expect(await outcome).toBe("failed");
    calls[2]!.resolve(tlsAt(1, false));
    await flush();
    await advance(timing.pollMs * 3);
    expect(calls).toHaveLength(3);
  });

  it("takes no note of a pending generation in a read it no longer waits for (review 4)", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    // The read's answer arrives, and in the same tick a change cancels it.
    calls[0]!.resolve(tlsAt(1, { phase: "idle", renewRequested: false, pendingGeneration: 5 }));
    const outcome = controller.run({ kind: "renew" });
    await flush();
    await advance(20_000);
    // The change's own answer is the first the page shows with generation 5 pending:
    // it is followed for a minute from now, not from the read it dropped.
    const at5 = tlsAt(2, { phase: "idle", renewRequested: false, pendingGeneration: 5 });
    calls[1]!.resolve(at5);
    expect(await outcome).toBe("done");
    for (let step = 0; step < 11; step += 1) {
      await advance(timing.pollMs);
      calls.at(-1)!.resolve(at5);
      await flush();
    }
    // Reads at 25 s … 75 s: past the minute after the dropped read.
    expect(calls.filter((call) => call.kind === "get")).toHaveLength(12);
  });

  it("keeps following a lost ACME save while reads fail, even over an old state in backoff (CodeRabbit 4935058061)", async () => {
    const { calls, controller, advance } = setup();
    controller.start();
    // The settings before the save: an order waits in backoff.
    calls[0]!.resolve(tlsAt(1, { phase: "backoff", renewRequested: false }));
    await flush();
    const outcome = controller.run({
      kind: "acme",
      settings: { directory: "https://acme.test/directory", contact: null, challenge: "tls-alpn-01", keyType: "ecdsa-p256", names: [], agreeTerms: true, eab: null },
    });
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    expect(await outcome).toBe("failed");
    // The read after it fails too: the page keeps asking within the minute.
    calls[2]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    await advance(timing.pollMs);
    expect(calls[3]?.kind).toBe("get");
    // A fresh state shows the order: the usual rules take over (backoff without a renewal asked for: no polling).
    calls[3]!.resolve(tlsAt(2, { phase: "backoff", renewRequested: false }));
    await flush();
    await advance(timing.followMs);
    expect(calls).toHaveLength(4);
  });

  it("shows only the latest DNS check", async () => {
    const { calls, controller } = setup();
    controller.checkDns(["a.example.org"]);
    controller.checkDns(["b.example.org"]);
    expect(calls[0]!.signal.aborted).toBe(true);
    calls[1]!.resolve({ results: [{ name: "b.example.org", status: "ok", addresses: [] }], hostnameAddresses: [] });
    calls[0]!.resolve({ results: [{ name: "a.example.org", status: "ok", addresses: [] }], hostnameAddresses: [] });
    await flush();
    expect(controller.getState().preflight.answer?.results[0]?.name).toBe("b.example.org");
  });
});
