import type { SpamPreferences, SpamSensitivity } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { PreferencesController, REQUEST_TIME_LIMIT_MS, samePreferences, type PreferencesState, type Timers } from "./preferences.ts";

/**
 * A model test of PreferencesController (preferences.ts, rules 1 to 6). A
 * fake server, driven by a seeded random number generator, acts on requests
 * in any order, late or never; answers them, fails them, or loses the
 * answer; acts on a save after it was aborted; and takes writes from another
 * tab. A fake clock fires the time limits. The user changes, discards,
 * saves, retries and leaves the page at any time. Every rule is checked after
 * every step; a failure prints the seed and the trace. Set MODEL_SEED to run
 * one seed.
 */

const SENSITIVITIES: SpamSensitivity[] = ["low", "normal", "high"];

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

interface Request {
  seq: number;
  kind: "get" | "put";
  /** A save carries the choice of the moment it was sent. */
  sent: SpamPreferences | null;
  signal: AbortSignal;
  sentAt: number;
  /** The server acted on it (read or wrote); its answer is ready. */
  answer: SpamPreferences | null;
  /** The world settled the promise (answered or failed). */
  settled: boolean;
  /** Aborted before the world settled it. */
  abortedEarly: boolean;
  resolve: (value: SpamPreferences) => void;
  reject: (error: unknown) => void;
}

const seen = new Map<string, number>();
const saw = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1);

class World implements Timers {
  readonly next: () => number;
  readonly controller: PreferencesController;
  readonly requests: Request[] = [];
  readonly violations: string[] = [];
  /** What the server holds, and how many writes it has taken. */
  server: SpamPreferences = { sensitivity: "normal", quarantine: true };
  version = 0;
  /** The server version each answer object carries. */
  readonly versionOf = new WeakMap<SpamPreferences, number>();
  now = 0;
  #timers: { at: number; run: () => void; id: number }[] = [];
  #timerId = 0;
  #seq = 0;
  /** Answers handed to the controller in the current step, of requests it had not aborted. */
  delivered: Request[] = [];
  /** Whose session the cookie holds: another sign-in in this browser replaces "A" with "B". */
  account = "A";
  /** An answer of another account reached the controller (rule 7). */
  sawForeign = false;

  constructor(seed: number) {
    this.next = random(seed);
    this.controller = new PreferencesController(
      {
        get: (signal) => this.#send("get", null, signal),
        put: (preferences, signal) => this.#send("put", { ...preferences }, signal),
      },
      this,
      "A",
    );
  }

  setTimeout(run: () => void, ms: number): unknown {
    const id = ++this.#timerId;
    this.#timers.push({ at: this.now + ms, run, id });
    return id;
  }

  get timerCount() {
    return this.#timers.length;
  }

  clearTimeout(handle: unknown): void {
    this.#timers = this.#timers.filter((timer) => timer.id !== handle);
  }

  advance(ms: number) {
    this.now += ms;
    for (;;) {
      const due = this.#timers.filter((timer) => timer.at <= this.now).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.#timers = this.#timers.filter((timer) => timer !== due);
      due.run();
    }
  }

  live(kind?: Request["kind"]) {
    return this.requests.filter((request) => !request.settled && !request.signal.aborted && (!kind || request.kind === kind));
  }

  #send(kind: Request["kind"], sent: SpamPreferences | null, signal: AbortSignal): Promise<SpamPreferences> {
    const state = this.controller.getState();
    if (kind === "get" && this.live("put").length > 0) this.violations.push("rule 3: a load was sent while a save was on its way");
    if (kind === "put" && this.live("put").length > 0) this.violations.push("rule 4: a second save was sent while one was on its way");
    if (kind === "put" && state.saved === null) this.violations.push("rule 6: a save was sent before a load answered");
    if (kind === "put" && this.sawForeign) this.violations.push("rule 7: a save was sent after another account's answer");
    if (kind === "put" && (!sent || !SENSITIVITIES.includes(sent.sensitivity) || typeof sent.quarantine !== "boolean" || !samePreferences(sent, state.draft)))
      this.violations.push(`a save sent ${JSON.stringify(sent)}, not the user's choice ${JSON.stringify(state.draft)}`);
    return new Promise<SpamPreferences>((resolve, reject) => {
      const request: Request = { seq: ++this.#seq, kind, sent, signal, sentAt: this.now, answer: null, settled: false, abortedEarly: false, resolve, reject };
      signal.addEventListener("abort", () => {
        if (!request.settled) request.abortedEarly = true;
      });
      this.requests.push(request);
    });
  }

  /** The server acts on a request: reads what it holds, or writes what the save carried. Also after an abort. */
  act(request: Request) {
    if (request.kind === "put") {
      this.server = { ...request.sent! };
      this.version++;
      if (request.signal.aborted) saw("aborted save reached the server");
    }
    request.answer = { ...this.server, accountId: this.account };
    this.versionOf.set(request.answer, this.version);
  }

  settle(request: Request, ok: boolean) {
    request.settled = true;
    if (ok) {
      if (!request.signal.aborted) this.delivered.push(request);
      if (!request.signal.aborted && request.answer!.accountId !== "A") this.sawForeign = true;
      else saw("answer after abort");
      request.resolve(request.answer!);
    } else {
      request.reject(new Error("failed"));
    }
  }
}

/** Lets every promise chain the step started run to its end (no timers: the clock is the world's). */
async function flush() {
  for (let i = 0; i < 25; i++) await Promise.resolve();
}

function choice(next: () => number): SpamPreferences {
  return { sensitivity: SENSITIVITIES[Math.floor(next() * 3)]!, quarantine: next() < 0.5 };
}

async function run(seed: number, steps = 160) {
  const world = new World(seed);
  const { controller } = world;
  const trace: string[] = [];
  let disposed = false;
  let frozen: PreferencesState | null = null;
  let highest = -1;
  const fail = (message: string): never => {
    throw new Error(`seed ${seed}: ${message}\n${trace.join("\n")}\nstate ${JSON.stringify(controller.getState())}`);
  };

  controller.load();
  trace.push("load");
  for (let step = 0; step < steps; step++) {
    const before = controller.getState();
    world.delivered = [];
    const roll = world.next();
    let user = false;
    // After dispose the user's handlers may still fire (a stale closure): they must change nothing.
    if (roll < 0.12) {
      const value = choice(world.next);
      controller.change(value);
      user = true;
      trace.push(`change ${JSON.stringify(value)}`);
    } else if (roll < 0.22) {
      // save() never rejects; a throw inside it would surface here as a failure of the run.
      controller.save().catch((error: unknown) => world.violations.push(`save() rejected: ${String(error)}`));
      user = true;
      trace.push("save");
    } else if (roll < 0.25) {
      controller.discard();
      user = true;
      trace.push("discard");
    } else if (roll < 0.3) {
      controller.load();
      trace.push("load");
    } else if (roll < 0.31 && !disposed) {
      controller.dispose();
      disposed = true;
      frozen = controller.getState();
      trace.push("dispose");
      if (world.requests.some((request) => !request.settled && !request.signal.aborted)) fail("rule 5: dispose left a request running");
    } else if (roll < 0.33 && world.account === "A" && world.next() < 0.3) {
      world.account = "B";
      trace.push("another sign-in replaces the session");
    } else if (roll < 0.36) {
      world.server = choice(world.next);
      world.version++;
      trace.push(`other tab writes v${world.version}`);
    } else if (roll < 0.5) {
      world.advance(Math.floor(world.next() * REQUEST_TIME_LIMIT_MS * 0.6));
      trace.push(`clock ${world.now}`);
    } else {
      const open = world.requests.filter((request) => !request.settled);
      const request = open[Math.floor(world.next() * open.length)];
      if (request) {
        const what = world.next();
        if (!request.answer && what < 0.5) {
          world.act(request);
          trace.push(`server acts on #${request.seq} ${request.kind} -> v${world.version}`);
        } else if (request.answer && what < 0.8) {
          world.settle(request, true);
          trace.push(`answer #${request.seq} ${request.kind} v${world.versionOf.get(request.answer)}${request.signal.aborted ? " (aborted)" : ""}`);
        } else {
          world.settle(request, false);
          trace.push(`fail #${request.seq} ${request.kind}${request.answer ? " after acting" : ""}`);
        }
      }
    }
    await flush();
    const state = controller.getState();
    if (world.violations.length > 0) fail(world.violations[0]!);
    const now = controller.getState();
    // Rule 7: another account's answer is never shown, and the page stops.
    if (now.saved?.accountId !== undefined && now.saved.accountId !== "A") fail("rule 7: another account's preferences are shown");
    if (world.sawForeign && !disposed && now.load !== "other") fail("rule 7: the page goes on after another account's answer");
    // The page has stopped for another account: the other rules are about a running page.
    if (world.sawForeign) {
      saw("stopped for another account");
      continue;
    }
    // Rule 5: after dispose nothing changes.
    if (frozen && state !== frozen) fail("rule 5: the state changed after dispose");
    // Rule 5: nothing runs past its time limit.
    for (const request of world.live()) {
      if (world.now - request.sentAt > REQUEST_TIME_LIMIT_MS) fail(`rule 5: request #${request.seq} runs past its time limit`);
    }
    // Time limits end with their request.
    if (world.timerCount > world.live().length) fail(`${world.timerCount} time limits for ${world.live().length} requests on their way`);
    // Rule 4 and the saving flag: saving while, and only while, a save is on its way.
    if (!disposed && state.saving !== world.live("put").length > 0) fail(`saving is ${state.saving} with ${world.live("put").length} saves on their way`);
    // Rule 6: the form is shown only with what the server answered.
    if ((state.load === "ready") !== (state.saved !== null)) fail("rule 6: ready without an answer, or an answer without ready");
    // Rule 1: only the user changes the choice; a save it answered clears the choice it sent.
    if (!user && !samePreferences(state.draft, before.draft)) {
      const cleared = state.draft === null && world.delivered.some((request) => request.kind === "put" && samePreferences(request.sent, before.draft));
      if (!cleared) fail("rule 1: the choice on screen changed without the user");
      saw("save clears the choice");
    }
    if (user && trace.at(-1)?.startsWith("change") && !disposed && (state.draft === null || state.saveFailed)) fail("rule 1: a change was not kept, or still shows the last failure");
    // Rule 2: a failed save keeps the choice and says so; saved stays.
    if (before.saving && !state.saving && !disposed) {
      const answered = world.delivered.some((request) => request.kind === "put");
      if (!answered) {
        if (!state.saveFailed) fail("rule 2: a failed save does not say so");
        if (!samePreferences(state.draft, before.draft) && !user) fail("rule 2: a failed save lost the choice");
        saw("save failed");
      }
    }
    // A save the server answered is what the page shows as saved.
    const answeredSave = world.delivered.find((request) => request.kind === "put");
    if (answeredSave && !disposed && state.saved !== answeredSave.answer) fail("a save's answer is not what the page shows as saved");
    if (answeredSave && !disposed && samePreferences(answeredSave.sent, before.draft) && state.draft !== null) fail("rule 1: a saved choice still shows as unsaved");
    // Rule 6: a retry shows that it is loading, not the old failure.
    if (state.load === "error" && world.live("get").length > 0) fail("rule 6: still shows the failure while a load is on its way");
    // Rule 3: the page never goes back to an older state of the server, and shows only answers it was given now.
    if (state.saved !== before.saved) {
      if (!world.delivered.some((request) => request.answer === state.saved)) fail("rule 3: saved is not an answer the server gave in this step");
      const version = world.versionOf.get(state.saved!)!;
      if (version < highest) fail(`rule 3: went back from v${highest} to v${version}`);
      highest = version;
    }
  }
}

describe("PreferencesController (model)", () => {
  it("keeps every rule under any order of answers, failures, time limits and user actions", async () => {
    const only = process.env.MODEL_SEED;
    const seeds = only ? [Number(only)] : Array.from({ length: 400 }, (_, index) => index + 1);
    for (const seed of seeds) await run(seed);
    // The model reaches the cases it is about.
    for (const what of ["aborted save reached the server", "answer after abort", "save clears the choice", "save failed"]) {
      expect(seen.get(what) ?? 0, what).toBeGreaterThan(0);
    }
  }, 60_000);
});
