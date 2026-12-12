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
function expectedDelay(tls: TlsState | null, at: number): number | null {
  const acme = tls?.acme;
  const options: number[] = [];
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
  const inFlight = (kind: Kind) => flights.filter((flight) => flight.kind === kind && !flight.settled && !flight.signal.aborted);

  const send = (kind: Kind, signal: AbortSignal, extra: Partial<Flight>): Promise<TlsState | Preflight> => {
    if (stopped) sentAfterStop = true;
    if (kind !== "check" && inFlight("change").length > 0) violations.push(`rule 2: ${kind} sent while a change waits`);
    if (kind === "get" && inFlight("get").length > 0) violations.push("rule 2: two reads at once");
    if (kind === "get") {
      readOwed = false;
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
        resolve,
        reject,
        ...extra,
      };
      if (kind === "check") latestCheck = flight;
      flights.push(flight);
      trace.push(`t=${now} send #${flight.id} ${kind}${extra.mutation ? ` ${extra.mutation.kind}${"confirmKeyChange" in extra.mutation && extra.mutation.confirmKeyChange ? "!" : ""}` : ""}`);
      // Like fetch, aborting rejects at once, whether or not the server acted.
      // Some I/O ignores the signal and may still answer later.
      const ignoresAbort = random.chance(0.3);
      signal.addEventListener("abort", () => {
        if (flight.settled) return;
        trace.push(`t=${now} abort #${flight.id}${ignoresAbort ? " (ignored)" : ""}`);
        // The server may have acted: the controller must read again (rule 3).
        if (kind === "change" && !stopped) {
          readOwed = true;
          failureExpected = extra.mutation!.kind;
          if (extra.mutation?.kind === "upload") ask = null;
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
      flight.outcome = { ok: false, error: random.chance(0.5) ? new ProblemError(500, { code: "server.error" }) : new ProblemError(401, { code: "auth.required" }) };
    } else if (flight.kind === "get") {
      flight.outcome = { ok: true, value: tlsAt(version, status) };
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
    const heard = () => !flight.signal.aborted;
    if (outcome.ok) {
      effects.push(() => {
        if (!heard()) return;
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
      if (flight.signal.aborted) return;
      if (flight.kind === "change" && readsSent === readsBefore) readOwed = true;
      if (flight.kind === "change") failureExpected = flight.mutation!.kind;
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
      if (Boolean(state.preflight.error) !== checkErrorExpected) fail(`rule 6: check error shown: ${Boolean(state.preflight.error)}, expected ${checkErrorExpected}`);
      // Rule 7: a poll is pending exactly while there is something to follow
      // and nothing is on its way, and it waits as long as the rule says.
      const polls = timers.filter((timer) => !isRequestTimer(timer.ms));
      const idle = inFlight("get").length === 0 && changes.length === 0;
      const due = idle && visible && expectedDelay(state.tls, now) !== null;
      if (polls.length > 1) fail("rule 7: more than one poll pending");
      if (due && polls.length === 0) fail("rule 7: something to follow and nothing follows it");
      if (!due && polls.length > 0) fail("rule 7: polls while it should not");
      for (const poll of polls) {
        const wanted = expectedDelay(state.tls, poll.at - poll.ms);
        if (poll.ms !== wanted) fail(`rule 7: polls after ${poll.ms} ms, expected ${wanted}`);
      }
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
    await flush();
    for (const effect of effects.splice(0)) effect();
  };

  check("start");
  /** An answer just arrived: the user may act in the same moment, before the controller saw it. */
  let sameTick = false;
  for (let step = 0; step < steps; step += 1) {
    const roll = sameTick ? 45 + random.int(55) : random.int(100);
    sameTick = false;
    const open = flights.filter((flight) => !flight.settled);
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
      const late = flights.find((flight) => flight.settled && !flight.acted);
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
        track(controller.run({
          kind: "acme",
          settings: { directory: "https://acme.test/directory", contact: null, challenge: "tls-alpn-01", keyType: "ecdsa-p256", names: [], agreeTerms: true, eab: null },
        }));
      } else if (action === 2) {
        trace.push(`t=${now} user renews`);
        track(controller.run({ kind: "renew" }));
      } else if (action === 3 || action === 4) {
        const [cert, key] = random.pick(uploadPayloads);
        trace.push(`t=${now} user uploads ${cert}`);
        track(controller.run({ kind: "upload", cert, key, confirmKeyChange: false }));
      } else if (action === 5) {
        trace.push(`t=${now} user confirms`);
        if (state.keyChange && state.busy === null) confirmable = payload(state.keyChange.cert, state.keyChange.key);
        track(controller.confirmKeyChange());
      } else if (action === 6) {
        trace.push(`t=${now} user cancels the confirmation`);
        controller.cancelKeyChange();
        confirmable = null;
        if (!stopped) {
          ask = null;
          failureExpected = null;
        }
      } else if (action === 7) {
        trace.push(`t=${now} user stages/switches/discards a key`);
        track(controller.run(random.pick<Mutation>([{ kind: "stageKey" }, { kind: "switchKey" }, { kind: "discardKey" }])));
      } else if (action === 8 || action === 9) {
        trace.push(`t=${now} user checks DNS`);
        controller.checkDns([`n${random.int(5)}.example.org`]);
      } else if (action === 10) {
        visible = !visible;
        trace.push(`t=${now} page ${visible ? "shown" : "hidden"}`);
        const before = readsSent;
        controller.setVisible(visible);
        // Rule 7: no more reads than following the server needs.
        if (readsSent > before && expectedDelay(state.tls, now) === null) violations.push("rule 7: read on showing the page with nothing to follow");
      } else {
        trace.push(`t=${now} user dismisses the failure`);
        controller.dismissFailure();
        if (!stopped) failureExpected = null;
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
    const outcome = controller.run({ kind: "switchKey" });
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
