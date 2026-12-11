import { MethodError, type Id, type JmapClient } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { MailStore } from "./store.ts";

/**
 * A model test of moves and deletions that show before the server answers
 * (store.ts, "Changes", rules 1 to 5). A fake server, driven by a seeded
 * random number generator, answers requests in any order; a change may be
 * lost before or after the server made it, and a query answers only so many
 * rows. Meanwhile the user opens folders, selects, flags, moves, undoes and
 * deletes, and the list refreshes. Whenever everything is over, with no
 * answer to a read lost, the list must be the server's, without waiting for
 * the next refresh. A failure
 * prints the seed and the trace. Set MODEL_SEED to run one seed.
 */

const FOLDERS = ["I", "A", "T"] as const;
/** The most rows a query answers. */
const LIMIT = 3;
type Args = Record<string, unknown>;
interface Call {
  name: string;
  args: Args;
}
interface Request {
  seq: number;
  calls: Call[];
  answers: unknown[] | null;
  settle: (answers: unknown[] | Error) => void;
}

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

const seen = new Set<string>();

class World {
  readonly next: () => number;
  readonly store: MailStore;
  readonly trace: string[] = [];
  readonly failures: string[] = [];
  requests: Request[] = [];
  mail = new Map<Id, { folder: Id; at: number; flagged: boolean }>();
  /** The folders that ever held a message. */
  readonly held = new Map<Id, Set<Id>>();
  #seq = 0;
  #version = 0;
  /** Changes under way, and the number of things that may have moved rows so far. */
  changing = 0;
  events = 0;
  /** The message the user selected, until something else could change that. */
  picked: Id | null = null;
  /** A read was lost: the list may wait for the next refresh. */
  lost = false;

  constructor(seed: number) {
    this.next = random(seed);
    for (let i = 0; i < 12; i++) {
      const id = `${FOLDERS[i % 3]}${i}`;
      this.mail.set(id, { folder: FOLDERS[i % 3]!, at: i, flagged: false });
      this.held.set(id, new Set([FOLDERS[i % 3]!]));
    }
    const send = (calls: Call[]) =>
      new Promise<unknown[]>((resolve, reject) => {
        const request: Request = {
          seq: ++this.#seq,
          calls,
          // A question is answered as of the moment it was sent; a change is made when it arrives.
          answers: calls.some((call) => call.name === "Email/set") ? null : this.answer(calls),
          settle: (answers) => (answers instanceof Error ? reject(answers) : resolve(answers)),
        };
        this.requests.push(request);
        this.log(`sent #${request.seq}: ${calls.map((call) => call.name).join(", ")}`);
      });
    const client = {
      session: () => Promise.resolve({ capabilities: {} }),
      call: async (name: string, args: Args) => (await send([{ name, args }]))[0],
      batch: () => {
        const calls: Call[] = [];
        return {
          call: (name: string, args: Args) => {
            const index = calls.push({ name, args }) - 1;
            return { index, ref: () => ({ index }) };
          },
          send: async () => {
            const answers = await send(calls);
            return { get: (handle: { index: number }) => answers[handle.index] };
          },
        };
      },
    } as unknown as JmapClient;
    this.store = new MailStore(client, "account");
    this.store.setErrorHandler(() => {});
  }

  log(line: string) {
    this.trace.push(line);
  }

  fail(message: string) {
    if (this.failures.length === 0) this.failures.push(message);
  }

  choose<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)]!;
  }

  listed(folder: Id): Id[] {
    return [...this.mail].filter(([, mail]) => mail.folder === folder).sort(([, a], [, b]) => b.at - a.at).map(([id]) => id);
  }

  answer(calls: Call[]): unknown[] {
    const answers: { ids?: Id[] }[] = [];
    for (const { name, args } of calls) {
      const state = String(this.#version);
      const ref = args["#ids"] as { index: number } | undefined;
      const ids = ref ? (answers[ref.index]!.ids ?? []) : ((args.ids as Id[] | null) ?? []);
      if (name === "Mailbox/get") {
        const list = FOLDERS.map((id) => ({ id, name: id, parentId: null, role: id === "I" ? "inbox" : id === "T" ? "trash" : "archive", unreadEmails: 0, totalEmails: this.listed(id).length, myRights: {} }));
        answers.push({ state, list } as never);
      } else if (name === "Email/query") {
        const all = this.listed((args.filter as { inMailbox: Id }).inMailbox);
        const { position = 0, limit = LIMIT } = args as { position?: number; limit?: number };
        answers.push({ queryState: state, ids: all.slice(position, position + Math.min(limit, LIMIT)), total: all.length } as never);
      } else if (name === "Email/get") {
        const list = ids.flatMap((id) => {
          const mail = this.mail.get(id);
          return mail ? [{ id, threadId: id, mailboxIds: { [mail.folder]: true }, keywords: mail.flagged ? { $flagged: true } : {}, receivedAt: String(mail.at).padStart(3, "0") }] : [];
        });
        answers.push({ state, list } as never);
      } else {
        answers.push(this.change(args) as never);
      }
    }
    return answers;
  }

  /** The server makes a change. */
  change(args: Args): unknown {
    if (args.ifInState !== undefined && args.ifInState !== String(this.#version)) throw new MethodError("Email/set", "c", { type: "stateMismatch" });
    // Rule 5.
    for (const id of (args.destroy ?? []) as Id[]) {
      if (this.mail.get(id)?.folder !== "T") this.fail(`rule 5: ${id} is deleted for good out of ${this.mail.get(id)?.folder}`);
    }
    this.#version++;
    this.events++;
    for (const [id, patch] of Object.entries((args.update ?? {}) as Record<Id, Record<string, unknown>>)) {
      const to = Object.entries(patch).find(([key, value]) => key.startsWith("mailboxIds/") && value === true)?.[0].slice("mailboxIds/".length);
      const mail = this.mail.get(id);
      if (mail && to) {
        mail.folder = to;
        this.held.get(id)!.add(to);
      }
      if (mail && "keywords/$flagged" in patch) mail.flagged = patch["keywords/$flagged"] === true;
    }
    for (const id of (args.destroy ?? []) as Id[]) this.mail.delete(id);
    return { oldState: "", newState: String(this.#version), updated: {}, destroyed: args.destroy ?? [] };
  }

  /** Starts a change; its end may move rows too. */
  start(what: string, change: Promise<unknown>) {
    this.changing++;
    this.events++;
    this.picked = null;
    this.log(what);
    const end = () => {
      this.changing--;
      this.events++;
      this.log(`${what}: over`);
    };
    change.then(end, (error: unknown) => {
      end();
      this.fail(`${what} threw: ${String(error)}`);
    });
  }

  check() {
    const { ids, mailboxId } = this.store.getState();
    // Rule 1: no row in a folder that never held it.
    const strangers = ids.filter((id) => !this.held.get(id)!.has(mailboxId!));
    if (strangers.length > 0) this.fail(`rule 1: ${mailboxId} lists ${strangers.join(", ")}, which it never held`);
    if (new Set(ids).size !== ids.length) this.fail(`${mailboxId} lists a row twice: ${ids.join()}`);
    // Rules 3 and 4: all over, the list is the server's.
    if (this.requests.length === 0 && this.changing === 0 && !this.lost) {
      seen.add("all over");
      const server = this.listed(mailboxId!);
      if (ids.join() !== server.join()) this.fail(`rule 3: ${mailboxId} shows ${ids.join()} when all is over, the server has ${server.join()}`);
      for (const id of ids) {
        const flagged = Boolean(this.store.getState().emails[id]!.keywords.$flagged);
        if (flagged !== this.mail.get(id)!.flagged) this.fail(`rule 4: ${id} shows ${flagged ? "" : "not "}flagged when all is over`);
      }
    }
  }
}

async function deliver() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

async function step(world: World) {
  const { store } = world;
  const roll = world.next();
  const { mailboxId, ids, selectedId } = store.getState();
  if (roll < 0.1) {
    const folder = world.choose(FOLDERS);
    world.events++;
    world.picked = null;
    world.lost = false;
    world.log(`open ${folder}`);
    void store.openMailbox(folder);
    if (world.changing > 0 && folder !== mailboxId) seen.add("a folder opened during a change");
  } else if (roll < 0.2 && ids.length > 0) {
    const id = world.choose(ids);
    // A click on the row already selected changes nothing.
    if (id !== selectedId) world.picked = id;
    store.select(id);
    world.log(`selected ${id}`);
  } else if (roll < 0.34 && ids.length > 0) {
    const id = selectedId ?? world.choose(ids);
    const to = world.choose(FOLDERS.filter((folder) => folder !== mailboxId));
    const moving = store.move([id], to);
    world.start(`move ${id} from ${mailboxId} to ${to}`, moving);
    if (world.next() < 0.3) {
      world.start(
        "undo",
        moving.then((receipt) => (receipt ? store.undoMove(receipt) : undefined)),
      );
    }
  } else if (roll < 0.36 && ids.length > 0) {
    const id = world.choose(ids);
    const { emails } = store.getState();
    world.start(`flag ${id}`, store.setKeyword([id], "$flagged", !emails[id]!.keywords.$flagged));
  } else if (roll < 0.39 && mailboxId === "T" && ids.length > 0) {
    const id = world.choose(ids);
    // What the user deletes for good is a message this folder held.
    if (!world.held.get(id)!.has("T")) world.fail(`rule 1: ${id} would be deleted for good from a folder that never held it`);
    world.start(`destroy ${id}`, store.destroy([id]));
  } else if (roll < 0.46) {
    const { events, changing } = world;
    const folder = mailboxId;
    const sentSoFar = world.requests.length;
    world.log("refresh");
    store.refresh().then(
      () => {
        // Rule 3: a refresh with nothing else going on shows the server's list.
        if (changing > 0 || events !== world.events || store.getState().listStatus !== "ready" || sentSoFar > 0) return;
        seen.add("a quiet refresh");
        const shown = store.getState();
        if (shown.mailboxId === folder && [...shown.ids].sort().join() !== world.listed(folder!).sort().join()) {
          world.fail(`rule 3: ${folder} shows ${shown.ids.join()} after a refresh, the server has ${world.listed(folder!).join()}`);
        }
      },
      () => world.log("refresh failed"),
    );
  } else if (world.requests.length > 0) {
    const request = world.choose(world.requests);
    world.requests = world.requests.filter((other) => other !== request);
    const change = request.answers === null;
    const fate = world.next();
    if (fate < (change ? 0.35 : 0.1)) {
      // The change is lost on the way there, or its answer on the way back.
      let made = change && world.next() < 0.5;
      if (made) {
        try {
          world.answer(request.calls);
        } catch {
          // Refused, which nobody hears.
          made = false;
        }
      }
      if (change) seen.add(made ? "a change made whose answer was lost" : "a change lost");
      world.log(`error #${request.seq}${made ? ", though made" : ""}`);
      if (!change) world.lost = true;
      const before = store.getState();
      request.settle(new Error("no answer"));
      await deliver();
      // Rule 2: in another list, or with another message selected, the selection stays.
      const now = store.getState();
      if (change && before.mailboxId === now.mailboxId && before.selectedId !== null && now.selectedId !== before.selectedId && world.picked === before.selectedId) {
        world.fail(`rule 2: ${before.selectedId} was selected, ${now.selectedId} is after a change failed`);
      }
    } else {
      world.log(`answer #${request.seq}`);
      let answers: unknown[] | Error;
      try {
        answers = request.answers ?? world.answer(request.calls);
      } catch (error) {
        seen.add("a deletion that has to check again");
        answers = error as Error;
      }
      request.settle(answers);
    }
  }
  await deliver();
  world.check();
}

async function run(seed: number, steps: number) {
  const world = new World(seed);
  // The first load is not what is tested: it answers at once.
  const starting = world.store.start();
  for (let i = 0; i < 3; i++) {
    await deliver();
    for (const request of world.requests.splice(0)) request.settle(request.answers!);
  }
  await starting;
  for (let i = 0; i < steps && world.failures.length === 0; i++) await step(world);
  if (world.failures.length > 0) throw new Error(`seed ${seed}: ${world.failures[0]}\n${world.trace.slice(-50).join("\n")}`);
}

describe("changes that show before the server answers, model", () => {
  it("keeps every rule whatever is lost, late or opened meanwhile", async () => {
    const one = process.env.MODEL_SEED;
    const seeds = one ? [Number(one)] : Array.from({ length: Number(process.env.MODEL_RUNS ?? 400) }, (_, i) => i + 1);
    for (const seed of seeds) await run(seed, 120);
    if (one) return;
    const cases = ["all over", "a deletion that has to check again", "a folder opened during a change", "a quiet refresh", "a change made whose answer was lost", "a change lost"];
    expect(cases.filter((what) => !seen.has(what))).toEqual([]);
  }, 60_000);
});
