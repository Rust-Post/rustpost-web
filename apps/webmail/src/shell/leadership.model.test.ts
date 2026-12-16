import { describe, expect, it } from "vitest";
import { Leadership, type LockGrant } from "./leadership.ts";

/**
 * A model test of Leadership (leadership.ts, rules 1 to 4). A fake of the
 * browser's Web Locks keeps one holder and a line per name; what the browser
 * does later (running a granted callback, telling a page its lock was stolen
 * or its wait given up, releasing a lock whose callback ended) happens as
 * events delivered in any order. Pages want a name, another or none, claim
 * and stop at any time. Rule 1 is checked after every step; rules 2 and 3
 * whenever every event has been delivered. Set MODEL_SEED to run one seed.
 */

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

interface Req {
  seq: number;
  page: number;
  name: string;
  callback: () => Promise<void> | void;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  state: "queued" | "granted" | "running" | "done";
  /** Taken by a steal: its rejection is on its way. */
  stolen: boolean;
}

class World {
  readonly next: () => number;
  readonly pages: Leadership[] = [];
  /** What each page was last asked to want. */
  readonly wants: (string | null)[] = [];
  readonly holder = new Map<string, Req>();
  readonly lines = new Map<string, Req[]>();
  /** What the browser does later. */
  readonly events: { label: string; run: () => void }[] = [];
  readonly trace: string[] = [];
  readonly failures: string[] = [];
  seq = 0;
  steps = 0;

  constructor(seed: number, count: number) {
    this.next = random(seed);
    for (let i = 0; i < count; i++) {
      const page = i;
      const locks: LockGrant = { request: (name, options, callback) => this.request(page, name, options, callback) };
      this.pages.push(new Leadership(locks));
      this.wants.push(null);
    }
  }

  log(line: string) {
    this.trace.push(line);
  }

  fail(message: string) {
    if (this.failures.length === 0) this.failures.push(`step ${this.steps}: ${message}`);
  }

  later(label: string, run: () => void) {
    this.events.push({ label, run });
  }

  /** Pages whose next request the browser refuses. */
  readonly refuse = new Set<number>();
  /** Pages the browser refused: they want, and may neither hold nor wait. */
  readonly refused = new Set<number>();

  request(page: number, name: string, options: { steal?: boolean; signal?: AbortSignal }, callback: () => Promise<void> | void): Promise<unknown> {
    if (++this.requestsThisStep > 20) this.fail(`rule 5: page ${page} asks without end`);
    if (this.refuse.delete(page)) {
      this.refused.add(page);
      this.log(`  page ${page} requests ${name}: refused`);
      return Promise.reject(new DOMException("blocked", "SecurityError"));
    }
    this.refused.delete(page);
    return new Promise((resolve, reject) => {
      const req: Req = { seq: ++this.seq, page, name, callback, resolve, reject, state: "queued", stolen: false };
      this.allReqs.set(req.seq, page);
      this.log(`  page ${page} requests ${name}${options.steal ? " (steal)" : ""} #${req.seq}`);
      if (options.steal) {
        const held = this.holder.get(name);
        if (held) {
          held.stolen = true;
          held.state = "done";
          this.later(`#${held.seq} learns it was stolen`, () => held.reject(new DOMException("stolen", "AbortError")));
        }
        this.holder.delete(name);
        this.grant(req);
        return;
      }
      options.signal?.addEventListener("abort", () => {
        if (req.state !== "queued") return;
        this.lines.set(name, (this.lines.get(name) ?? []).filter((other) => other !== req));
        req.state = "done";
        this.later(`#${req.seq} learns its wait was given up`, () => req.reject(new DOMException("aborted", "AbortError")));
      });
      this.lines.set(name, [...(this.lines.get(name) ?? []), req]);
      this.pump(name);
    });
  }

  grant(req: Req) {
    this.holder.set(req.name, req);
    req.state = "granted";
    // The callback runs even if the lock was stolen meanwhile (Web Locks 4.4).
    this.later(`#${req.seq} runs its callback`, () => {
      if (req.state === "granted") req.state = "running";
      void Promise.resolve(req.callback()).then(() =>
        this.later(`#${req.seq} releases`, () => {
          if (this.holder.get(req.name) === req) this.holder.delete(req.name);
          if (req.state === "running") req.state = "done";
          // A stolen lock was released by the steal: its end changes nothing.
          req.resolve(undefined);
          this.pump(req.name);
        }),
      );
    });
  }

  pump(name: string) {
    if (this.holder.has(name)) return;
    const line = this.lines.get(name) ?? [];
    const first = line.shift();
    if (first) this.grant(first);
  }

  async flush() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }

  async deliver(index: number) {
    const [event] = this.events.splice(index, 1);
    this.log(`event: ${event!.label}`);
    event!.run();
    await this.flush();
  }

  /** Rule 1, after every step. */
  check() {
    this.pages.forEach((page, i) => {
      if (!page.held) return;
      const name = this.wants[i] ?? null;
      if (name === null) {
        this.fail(`rule 1: page ${i} says it holds a lock while it wants none`);
        return;
      }
      const held = this.holder.get(name);
      const mine = held?.page === i;
      // Stolen, and not told yet.
      const told = !this.events.some((event) => event.label.endsWith("learns it was stolen") && this.isPage(event.label, i));
      if (!mine && told) this.fail(`rule 1: page ${i} says it holds ${name}, which the browser gives to ${held ? `page ${held.page}` : "nobody"}`);
    });
  }

  isPage(label: string, page: number): boolean {
    const seq = Number(/#(\d+)/.exec(label)?.[1]);
    return this.allReqs.get(seq) === page;
  }

  readonly allReqs = new Map<number, number>();

  /** Rules 2 and 3, once everything the browser had to do is done. */
  async quiesce(claimer: number | null) {
    for (let guard = 0; this.events.length > 0; guard++) {
      if (guard > 500) {
        this.fail("events without end");
        return;
      }
      await this.deliver(0);
    }
    for (const name of new Set(this.wants.filter((want, i): want is string => want !== null && !this.refused.has(i)))) {
      const holders = this.pages.filter((page, i) => page.held && this.wants[i] === name).length;
      if (holders !== 1) this.fail(`rule 2: ${holders} pages hold ${name} with every event delivered`);
      const held = this.holder.get(name);
      if (held && this.wants[held.page] !== name) this.fail(`rule 4: page ${held.page} keeps ${name}, which it no longer wants`);
    }
    for (const [name, held] of this.holder) {
      if (this.wants[held.page] !== name) this.fail(`rule 4: page ${held.page} keeps ${name}, which it no longer wants`);
    }
    // In line once at most, and only for what it wants and does not hold.
    for (const [name, line] of this.lines) {
      const pages = line.map((req) => req.page);
      for (const page of new Set(pages)) {
        if (pages.filter((other) => other === page).length > 1) this.fail(`rule 4: page ${page} is in line for ${name} more than once`);
        if (this.wants[page] !== name) this.fail(`rule 4: page ${page} is in line for ${name}, which it no longer wants`);
        if (this.holder.get(name)?.page === page) this.fail(`rule 4: page ${page} is in line for ${name}, which it holds`);
      }
    }
    if (claimer !== null && this.wants[claimer] !== null && !this.refused.has(claimer) && !this.pages[claimer]!.held) this.fail(`rule 3: page ${claimer} claimed and does not hold`);
    // Refused: not in line (the line check above), and holding only a lock it held before.
    this.pages.forEach((page, i) => {
      if (this.refused.has(i) && page.held && this.holder.get(this.wants[i] ?? "")?.page !== i) this.fail(`rule 5: page ${i} says it holds after the browser refused it`);
    });
  }

  requestsThisStep = 0;

  async step() {
    this.steps++;
    this.requestsThisStep = 0;
    const r = this.next();
    const i = Math.floor(this.next() * this.pages.length);
    const page = this.pages[i]!;
    let claimer: number | null = null;
    if (r < 0.2) {
      const name = this.next() < 0.85 ? "A" : this.next() < 0.5 ? "B" : null;
      this.log(`page ${i} wants ${name}`);
      const kept = page.held && this.wants[i] === name;
      this.wants[i] = name;
      page.want(name);
      // Wanting what it holds keeps it.
      if (kept && !page.held) this.fail(`rule 4: page ${i} let go of ${name} when asked to want it again`);
    } else if (r < 0.32) {
      this.log(`page ${i} claims`);
      page.claim();
      // A claim the browser refused promises nothing (rule 5).
      claimer = this.refused.has(i) ? null : i;
    } else if (r < 0.37 && this.next() < 0.2) {
      // The browser refuses this page's next request (blocked storage): it must not ask again and again.
      this.log(`page ${i}: the browser refuses its next request`);
      this.refuse.add(i);
    } else if (r < 0.36) {
      this.log(`page ${i} stops`);
      this.wants[i] = null;
      page.stop();
    } else if (this.events.length > 0) {
      await this.deliver(Math.floor(this.next() * this.events.length));
    }
    await this.flush();
    this.check();
    if (claimer !== null && this.next() < 0.5) {
      // Nobody else acts until the claim settles.
      this.log("quiesce after claim");
      await this.quiesce(claimer);
    } else if (this.next() < 0.05) {
      this.log("quiesce");
      await this.quiesce(null);
    }
  }
}

describe("Leadership model", () => {
  it("keeps rules 1 to 4 whatever the pages do and whenever the browser answers", async () => {
    const one = process.env.MODEL_SEED;
    const seeds = one ? [Number(one)] : Array.from({ length: 300 }, (_, i) => i + 1);
    let holds = 0;
    for (const seed of seeds) {
      const world = new World(seed, 2 + (seed % 3));
      for (let i = 0; i < 300 && world.failures.length === 0; i++) {
        await world.step();
        holds += world.pages.filter((page) => page.held).length;
      }
      if (world.failures.length > 0) throw new Error(`seed ${seed}: ${world.failures[0]}\n${world.trace.slice(-60).join("\n")}`);
    }
    // The model reaches what it checks.
    expect(holds).toBeGreaterThan(seeds.length * 50);
  });
});
