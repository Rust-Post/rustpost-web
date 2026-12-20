import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { jobActive, type Job } from "../../api/bayes.ts";
import { JobsController } from "./jobsController.ts";
import type { Timers } from "./settingsController.ts";

/**
 * Model test of JobsController and its Poller: a server whose jobs advance,
 * finish and get cancelled on their own clock (updatedAt with one-second
 * resolution, so answers tie), a network that answers late, in any order,
 * loses requests before or after the server acted and lets aborted ones
 * reach it, a page that is hidden and shown, and a clock. Every rule is
 * checked after every step.
 */

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LIMIT = 1000;
const INTERVAL = 300;
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString();

class FakeTimers implements Timers {
  now = 0;
  #next = 1;
  readonly due = new Map<number, { at: number; callback: () => void }>();
  set(callback: () => void, ms: number) {
    const id = this.#next++;
    this.due.set(id, { at: this.now + ms, callback });
    return id;
  }
  clear(handle: unknown) {
    this.due.delete(handle as number);
  }
  advance(ms: number) {
    const end = this.now + ms;
    for (;;) {
      const next = [...this.due].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      this.now = Math.max(this.now, next[1].at);
      this.due.delete(next[0]);
      next[1].callback();
    }
    this.now = end;
  }
}

class FakeServer {
  jobs = new Map<string, Job>();
  /** Every version of every job the server ever had. */
  history = new Map<string, Job[]>();
  #seq = 0;
  constructor(private readonly clock: () => number) {}

  #record(job: Job) {
    this.jobs.set(job.id, job);
    this.history.set(job.id, [...(this.history.get(job.id) ?? []), job]);
  }

  start(): Job {
    const id = `job${++this.#seq}`;
    const at = iso(this.clock());
    const job: Job = {
      id,
      kind: "train-mailbox",
      state: "queued",
      params: {},
      progress: { processed: 0 },
      error: null,
      createdBy: "a",
      createdAt: `${at}#${String(this.#seq).padStart(3, "0")}`,
      updatedAt: at,
    };
    this.#record(job);
    return job;
  }

  advance(id: string, random: () => number) {
    const job = this.jobs.get(id);
    if (!job || !jobActive(job)) return;
    // A queued job first starts running with nothing processed yet.
    const starting = job.state === "queued";
    const processed = starting ? 0 : (job.progress?.processed ?? 0) + 10;
    const state = !starting && random() < 0.2 ? (random() < 0.5 ? "done" : "failed") : "running";
    this.#record({ ...job, state, progress: { processed }, updatedAt: iso(this.clock()) });
  }

  list(): Job[] {
    return [...this.jobs.values()].reverse();
  }

  cancel(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new ProblemError(404, { code: "not_found" }, null);
    if (!jobActive(job)) throw new ProblemError(409, { code: "job.ended" }, null);
    this.#record({ ...job, state: "cancelled", updatedAt: iso(this.clock()) });
    return this.jobs.get(id)!;
  }
}

interface Pending {
  id: number;
  kind: "list" | "cancel" | "start";
  target?: string;
  sentAt: number;
  act: () => unknown;
  acted: boolean;
  result?: { ok: true; value: unknown } | { ok: false; error: unknown };
  signal: AbortSignal;
  resolve: (value: never) => void;
}

const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

async function run(seed: number, steps: number): Promise<void> {
  const random = rng(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const timers = new FakeTimers();
  const server = new FakeServer(() => timers.now);
  const pending: Pending[] = [];
  const trace: string[] = [];
  const failures: string[] = [];
  let ids = 0;
  let visible = true;
  let disposed = false;
  let sentWrong: string | null = null;
  const controllerRef: { current: JobsController | null } = { current: null };

  /** Whether the controller should be reading the list now (rule 1). */
  const wanted = () => (controllerRef.current?.getState().jobs ?? []).some(jobActive);
  /** A read the controller owes: asked for, or after a cancel failed (rule 1). */
  let owed = true;
  let lastListEnd = -Infinity;
  let earlyReads = 0;
  /** Reads while nothing runs that a failed cancel allows (one each). */
  let unaskedReads = 0;
  /** Jobs whose 202 answer reached the page: shown at once (rule 4). */
  const started = new Set<string>();

  const send = <T>(kind: Pending["kind"], act: () => T, signal: AbortSignal, target?: string) =>
    new Promise<T>((resolve, reject) => {
      if (disposed) sentWrong = `${kind} sent after dispose`;
      const live = pending.filter((request) => !request.signal.aborted);
      if (kind === "list" && live.some((request) => request.kind === "list")) sentWrong = "two list requests in flight";
      if (kind === "list" && !visible) sentWrong = "list read while hidden";
      if (kind === "list" && !wanted() && !owed) {
        if (unaskedReads > 0) unaskedReads -= 1;
        else sentWrong = "list read while nothing is running";
      }
      if (kind === "list" && !owed && timers.now - lastListEnd < INTERVAL) {
        // One early read per failed cancel: it may have failed while a read was already on its way.
        if (earlyReads > 0) earlyReads -= 1;
        else sentWrong = "list read again before the interval";
      }
      if (kind === "list") owed = false;
      if (kind === "cancel" && !(controllerRef.current?.getState().jobs ?? []).some((job) => job.id === target && jobActive(job))) {
        sentWrong = `cancel of ${target}, which is not shown running`;
      }
      if (kind === "cancel" && live.some((request) => request.kind === "cancel" && request.target === target))
        sentWrong = `second cancel of ${target}`;
      const request: Pending = { id: ++ids, kind, target, sentAt: timers.now, act, acted: false, signal, resolve: resolve as (value: never) => void };
      (request as unknown as { reject: (error: unknown) => void }).reject = reject;
      pending.push(request);
      trace.push(`  -> ${kind}${target ? ` ${target}` : ""} #${ids}`);
      signal.addEventListener(
        "abort",
        () => {
          if (kind === "cancel") cancelEnded();
          if (kind === "list") lastListEnd = timers.now;
          reject(new DOMException("aborted", "AbortError"));
        },
        { once: true },
      );
    });
  const cancelEnded = () => {
    earlyReads += 1;
    unaskedReads += 1;
    owed = true;
  };

  const controller = new JobsController(
    {
      list: (signal) => send("list", () => server.list(), signal),
      cancel: (id, signal) => send("cancel", () => server.cancel(id), signal, id),
    },
    { timers, limitMs: LIMIT, intervalMs: INTERVAL, now: () => timers.now },
  );
  controllerRef.current = controller;
  /** The newest shown version of every job, to check it never goes back. */
  const shown = new Map<string, Job>();
  let frozen: unknown = null;

  const check = () => {
    if (sentWrong) failures.push(sentWrong);
    sentWrong = null;
    const state = controller.getState();
    if (disposed) {
      if (state !== frozen) failures.push("state changed after dispose");
      if (pending.some((request) => request.kind !== "start" && !request.signal.aborted)) failures.push("a request outlived dispose");
      return;
    }
    for (const job of state.jobs ?? []) {
      // Only what the server had (no made-up job).
      if (!(server.history.get(job.id) ?? []).some((version) => JSON.stringify(version) === JSON.stringify(job)))
        failures.push(`${job.id} is not a version the server had`);
      const before = shown.get(job.id);
      if (before) {
        const ended = !jobActive(before);
        if (ended && jobActive(job)) failures.push(`${job.id} went from ${before.state} back to ${job.state}`);
        if (before.state === "running" && job.state === "queued") failures.push(`${job.id} went from running back to queued`);
        if ((job.updatedAt ?? "") < (before.updatedAt ?? "")) failures.push(`${job.id} went back in time`);
        if (job.updatedAt === before.updatedAt && (job.progress?.processed ?? 0) < (before.progress?.processed ?? 0))
          failures.push(`${job.id} progress went back`);
      }
      shown.set(job.id, job);
    }
    for (const id of started) if (!(state.jobs ?? []).some((job) => job.id === id)) failures.push(`started ${id} not shown`);
    const order = (state.jobs ?? []).map((job) => job.createdAt);
    if (order.some((at, index) => index > 0 && at > order[index - 1]!)) failures.push("jobs not newest first");
    for (const request of pending) {
      if (request.kind !== "start" && !request.signal.aborted && timers.now - request.sentAt >= LIMIT)
        failures.push(`${request.kind} #${request.id} ran past its limit`);
    }
    // Rule 1: while wanted and visible, a read is in flight or due within the interval.
    const listing = pending.some((request) => request.kind === "list" && !request.signal.aborted);
    if (wanted() && visible && !listing && timers.due.size === 0) failures.push("polling stalled");
    if (owed && visible && !listing && !disposed) failures.push("an owed read was not sent");
  };

  const act = (request: Pending) => {
    if (request.acted) return;
    request.acted = true;
    try {
      request.result = { ok: true, value: structuredClone(request.act()) };
    } catch (error) {
      request.result = { ok: false, error };
    }
  };
  const settle = (request: Pending, result: Pending["result"]) => {
    pending.splice(pending.indexOf(request), 1);
    if (request.kind === "cancel" && !request.signal.aborted && !result?.ok) cancelEnded();
    if (!result || request.signal.aborted) return;
    if (request.kind === "start") {
      if (result.ok) {
        controller.add(result.value as Job);
        started.add((result.value as Job).id);
      }
      return;
    }
    if (request.kind === "list") lastListEnd = timers.now;
    const reject = (request as unknown as { reject: (error: unknown) => void }).reject;
    if (result.ok) request.resolve(result.value as never);
    else reject(result.error);
  };

  controller.start();
  await flush();
  check();
  for (let step = 0; step < steps && failures.length === 0; step++) {
    const roll = random();
    const state = controller.getState();
    const jobs = [...server.jobs.keys()];
    if (disposed) {
      trace.push("user acts after dispose, time passes");
      void controller.cancel(pick(jobs.length ? jobs : ["x"]));
      controller.start();
      controller.setVisible(random() < 0.5);
      timers.advance(Math.floor(random() * 2000));
    } else if (roll < 0.08) {
      // The job's 202 answer comes later, like any answer.
      const id = ++ids;
      trace.push(`start job, request #${id}`);
      pending.push({
        id,
        kind: "start",
        sentAt: timers.now,
        act: () => server.start(),
        acted: false,
        signal: new AbortController().signal,
        resolve: () => {},
      });
    } else if (roll < 0.2 && jobs.length > 0) {
      const id = pick(jobs);
      trace.push(`server advances ${id}`);
      server.advance(id, random);
    } else if (roll < 0.28 && (state.jobs ?? []).length > 0) {
      // Mostly a running job; sometimes one that has ended (the button is gone, the call must do nothing).
      const active = state.jobs!.filter(jobActive);
      const id = pick(active.length > 0 && random() < 0.8 ? active : state.jobs!).id;
      trace.push(`cancel ${id}`);
      void controller.cancel(id);
    } else if (roll < 0.33) {
      visible = !visible;
      trace.push(visible ? "page shown" : "page hidden");
      controller.setVisible(visible);
    } else if (roll < 0.58 && pending.length > 0) {
      const request = pick(pending);
      trace.push(`answer ${request.kind} #${request.id}${request.signal.aborted ? " (aborted)" : ""}`);
      if (!request.signal.aborted || random() < 0.5) act(request);
      settle(request, request.result ?? { ok: false, error: new NetworkError(new Error("lost")) });
    } else if (roll < 0.64 && pending.length > 0) {
      const request = pick(pending);
      trace.push(`server acts on ${request.kind} #${request.id}`);
      act(request);
    } else if (roll < 0.69 && pending.length > 0) {
      const request = pick(pending);
      trace.push(`${request.kind} #${request.id} lost`);
      if (random() < 0.5) act(request);
      settle(request, { ok: false, error: new NetworkError(new Error("lost")) });
    } else if (roll < 0.98) {
      const ms = Math.floor(random() * 700);
      trace.push(`time passes ${ms} ms`);
      timers.advance(ms);
    } else {
      trace.push("dispose");
      disposed = true;
      controller.dispose();
      frozen = controller.getState();
    }
    await flush();
    check();
  }
  if (failures.length > 0) throw new Error(`seed ${seed}: ${failures.join("; ")}\n${trace.slice(-50).join("\n")}`);
}

describe("jobs controller: model", () => {
  it("keeps its rules under random interleavings", async () => {
    const seeds = Number(process.env.MODEL_SEEDS ?? 1500);
    const first = Number(process.env.MODEL_SEED ?? 1);
    for (let seed = first; seed < first + seeds; seed++) await run(seed, 160);
    expect(true).toBe(true);
  }, 120_000);
});
