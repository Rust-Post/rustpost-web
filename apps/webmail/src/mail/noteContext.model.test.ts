import type { Id, AssistantNote } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { NoteContextController, type NoteContextState } from "./noteContext.ts";
import type { NoteContext } from "./notes.ts";

/**
 * A model test of NoteContextController (noteContext.ts, rules 1 to 5). A
 * fake world, driven by a seeded random number generator, answers requests
 * in any order, late, with an error, never, or after they were aborted (an
 * abort reaches a fetch late, or not at all); a fake clock fires time limits,
 * also those of requests that ended long ago; the fetch sometimes throws
 * before it returns a promise; and the user opens messages, the same one
 * again, or none, at any time. Every rule is checked after every step and at
 * every change of state; a failure prints the seed and the trace. Set
 * MODEL_SEED to run one seed.
 */

const TIMEOUT = 1000;
const MESSAGES: (Id | null)[] = ["A", "B", "C", null];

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
  emailId: Id;
  signal: AbortSignal;
  sentAt: number;
  /** What the world did with it; an aborted request may still answer. */
  outcome: "pending" | "resolved" | "rejected" | "threw";
  /** When the world answered it. */
  settledAt?: number;
  /** Aborted before the world answered it. */
  abortedEarly: boolean;
  resolve: (context: NoteContext) => void;
  reject: (error: unknown) => void;
}

/** A context that says which request it answers. */
function contextFor(request: Pick<Request, "seq" | "emailId">): NoteContext {
  const note = { id: `${request.emailId}#${request.seq}`, kind: "note", key: null, clientId: "c", clientName: "Claude", createdAt: "2026-12-10T10:00:00Z", about: [], sources: [], inNotesFolder: true } satisfies AssistantNote;
  return { note, sources: [], about: null };
}

const seen = new Map<string, number>();
const saw = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1);

class World {
  readonly next: () => number;
  readonly controller: NoteContextController;
  readonly requests: Request[] = [];
  /** Time limits, each with the request it was started for (the controller starts it just before the fetch). */
  readonly timers: { at: number; seq: number; run: () => void; fired: boolean }[] = [];
  readonly trace: string[] = [];
  readonly failures: string[] = [];
  now = 0;
  /** What the user named last. */
  opened: Id | null = null;
  /** The request made by the last `open` that asked (rule 1). */
  current: Request | null = null;
  /** The fetch throws instead of returning a promise on its next call. */
  throwNext = false;

  constructor(seed: number) {
    this.next = random(seed);
    let seq = 0;
    this.controller = new NoteContextController(
      (emailId, signal) => {
        const request = { seq: ++seq, emailId, signal, sentAt: this.now, outcome: "pending", abortedEarly: false } as Request;
        signal.addEventListener("abort", () => {
          if (request.outcome === "pending") request.abortedEarly = true;
        });
        this.requests.push(request);
        this.current = request;
        this.log(`fetch #${request.seq} for ${emailId}`);
        if (this.throwNext) {
          this.throwNext = false;
          request.outcome = "threw";
          throw new Error("no network");
        }
        return new Promise<NoteContext>((resolve, reject) => {
          request.resolve = resolve;
          request.reject = reject;
        });
      },
      { timeoutMs: TIMEOUT, startTimer: (run, ms) => void this.timers.push({ at: this.now + ms, seq: this.requests.length + 1, run, fired: false }) },
    );
    this.controller.subscribe(() => this.check("change"));
  }

  log(line: string) {
    this.trace.push(line);
  }

  fail(message: string) {
    if (this.failures.length === 0) this.failures.push(message);
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)]!;
  }

  /** Every rule, against what the world knows. */
  check(when: string) {
    const state: NoteContextState = this.controller.getState();
    const where = `${when}: ${JSON.stringify(state.status === "ready" ? { ...state, context: state.context.note?.id } : state)}`;
    // Rule 1: the state names what the user named last.
    if (state.emailId !== this.opened) this.fail(`rule 1, names ${state.emailId} after ${this.opened} was opened, ${where}`);
    if (state.emailId === null && state.status !== "idle") this.fail(`rule 1, not idle without a message, ${where}`);
    // Rule 1: a context is the answer to the request of the last opening that asked.
    if (state.status === "ready") {
      const expected = this.current ? contextFor(this.current).note!.id : null;
      if (state.context.note?.id !== expected) this.fail(`rule 1, shows ${state.context.note?.id}, expected ${expected}, ${where}`);
    }
    // Rule 3: at most one request in flight, and only the current one.
    const live = this.requests.filter((request) => !request.signal.aborted && request.outcome === "pending");
    if (live.length > 1) this.fail(`rule 3, ${live.length} requests in flight, ${where}`);
    if (live.length === 1 && live[0] !== this.current) this.fail(`rule 3, request #${live[0]!.seq} in flight is not the current one, ${where}`);
    if (live.length === 1 && state.status !== "loading") this.fail(`rule 3, request #${live[0]!.seq} in flight while ${state.status}, ${where}`);
    // Rule 4: nothing waits past its time limit.
    if (state.status === "loading" && this.current && this.now - this.current.sentAt >= TIMEOUT) this.fail(`rule 4, still loading after the time limit, ${where}`);
    if (this.current && this.now - this.current.sentAt >= TIMEOUT && !this.current.signal.aborted && this.current.outcome === "pending") {
      this.fail(`rule 4, request #${this.current.seq} not aborted after its time limit, ${where}`);
    }
    // An answer in time is what shows, then and later; an error in time shows nothing.
    const current = this.current;
    if (current && state.emailId === current.emailId && current.settledAt !== undefined && current.settledAt - current.sentAt < TIMEOUT && !current.abortedEarly) {
      const expected = current.outcome === "resolved" ? "ready" : "failed";
      if (state.status !== expected && when === "step") this.fail(`rule 1, ${state.status} after request #${current.seq} was ${current.outcome} in time, ${where}`);
    }
    if (current?.settledAt !== undefined && current.settledAt - current.sentAt < TIMEOUT && current.outcome === "resolved" && state.emailId === current.emailId && state.status === "failed") {
      this.fail(`rule 5, failed after request #${current.seq} answered in time, ${where}`);
    }
    // Rule 5: a failure shows nothing; it happens only for a failure of the current request.
    if (state.status === "failed" && this.current) {
      const timedOut = this.now - this.current.sentAt >= TIMEOUT;
      if (this.current.outcome === "resolved" && !timedOut) this.fail(`rule 5, failed though request #${this.current.seq} answered in time, ${where}`);
      if (this.current.outcome === "pending" && !timedOut && !this.current.signal.aborted) this.fail(`rule 5, failed while request #${this.current.seq} waits, ${where}`);
    }
  }

  open(emailId: Id | null) {
    const before = this.requests.length;
    const asks = emailId !== null && emailId !== this.opened;
    if (emailId === this.opened) saw("the same message opened again");
    this.opened = emailId;
    if (emailId !== null && this.next() < 0.1) {
      this.throwNext = true;
      saw("a fetch that throws");
    }
    this.log(`open ${emailId}`);
    try {
      this.controller.open(emailId);
    } catch (error) {
      this.fail(`open threw: ${String(error)}`);
    }
    this.throwNext = false;
    // Rule 2: one request per opened message, none for the same one.
    const asked = this.requests.length - before;
    if (asked !== (asks ? 1 : 0)) this.fail(`rule 2, open ${emailId} made ${asked} requests`);
  }

  /** A pane went away: the one that shows the open message, or one left before. */
  close(emailId: Id) {
    const before = this.requests.length;
    if (emailId === this.opened) this.opened = null;
    else saw("a close that comes late");
    this.log(`close ${emailId}`);
    this.controller.close(emailId);
    if (this.requests.length !== before) this.fail(`rule 2, close ${emailId} made a request`);
  }

  advance(ms: number) {
    this.now += ms;
    this.log(`clock +${ms} = ${this.now}`);
    for (const timer of this.timers) {
      if (!timer.fired && timer.at <= this.now) {
        timer.fired = true;
        const stale = this.current?.seq !== timer.seq || this.current.outcome !== "pending";
        if (stale) saw("a time limit firing after its request ended");
        else saw("a time limit reached");
        timer.run();
      }
    }
  }
}

/** Lets promise callbacks run: an answer arrives. Not a settle round before checking: rules are checked at every change too. */
async function deliver() {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

async function step(world: World): Promise<void> {
  const pending = world.requests.filter((request) => request.outcome === "pending");
  const roll = world.next();
  if (roll < 0.3 || pending.length === 0) {
    if (world.next() < 0.2) world.close(world.pick(["A", "B", "C"]));
    else world.open(world.pick(MESSAGES));
  } else if (roll < 0.55) {
    const request = world.pick(pending);
    request.outcome = "resolved";
    request.settledAt = world.now;
    if (request !== world.current) saw("an answer for an earlier request");
    if (request.signal.aborted) saw("an answer after an abort");
    world.log(`answer #${request.seq}`);
    request.resolve(contextFor(request));
  } else if (roll < 0.7) {
    const request = world.pick(pending);
    request.outcome = "rejected";
    request.settledAt = world.now;
    if (request !== world.current) saw("an error for an earlier request");
    world.log(`error #${request.seq}`);
    request.reject(new Error("serverFail"));
  } else if (roll < 0.8) {
    // An abort reaches the fetch, which then rejects, as fetch does.
    const aborted = pending.filter((request) => request.signal.aborted);
    if (aborted.length === 0) return;
    const request = world.pick(aborted);
    request.outcome = "rejected";
    world.log(`abort error #${request.seq}`);
    request.reject(new DOMException("aborted", "AbortError"));
  } else {
    world.advance(Math.floor(world.next() * TIMEOUT * 0.8));
  }
  await deliver();
  world.check("step");
}

async function run(seed: number, steps: number): Promise<void> {
  const world = new World(seed);
  for (let i = 0; i < steps && world.failures.length === 0; i++) {
    world.log(`-- step ${i}`);
    await step(world);
  }
  if (world.failures.length > 0) {
    throw new Error(`seed ${seed}: ${world.failures[0]}\n${world.trace.slice(-60).join("\n")}`);
  }
}

describe("note context model", () => {
  it("keeps every rule whatever the order of answers, errors, aborts and time limits", async () => {
    const one = process.env.MODEL_SEED;
    const seeds = one ? [Number(one)] : Array.from({ length: Number(process.env.MODEL_RUNS ?? 800) }, (_, i) => i + 1);
    for (const seed of seeds) await run(seed, 120);
    if (one) return;
    const cases = [
      "the same message opened again",
      "a fetch that throws",
      "a close that comes late",
      "an answer for an earlier request",
      "an answer after an abort",
      "an error for an earlier request",
      "a time limit reached",
      "a time limit firing after its request ended",
    ];
    expect(Object.fromEntries(cases.map((what) => [what, (seen.get(what) ?? 0) > 0]))).toEqual(Object.fromEntries(cases.map((what) => [what, true])));
  }, 60_000);
});
