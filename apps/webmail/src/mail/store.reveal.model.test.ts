import type { Id, JmapClient } from "@rustpost/jmap-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK_TIMEOUT_MS, MailStore, type Revealed } from "./store.ts";

/**
 * A model test of following a link to a message (MailStore.reveal, rules 1 to
 * 3). A fake server, driven by a seeded random number generator, answers
 * requests in any order, late, with an error, or after they were aborted; an
 * answer carries the state of the moment its request was sent. Meanwhile the
 * user opens folders, tabs and searches, selects messages and follows other
 * links, the list refreshes, other sessions move and delete messages, and
 * the clock reaches time limits. The rules are checked after every step; a
 * failure prints the seed and the trace. Set MODEL_SEED to run one seed.
 */

const FOLDERS = ["I", "A", "N"] as const;
/** Rows the server's lists answer with, so some messages are past the first page. */
const PAGE = 2;

type Args = Record<string, unknown>;
interface Call {
  name: string;
  args: Args;
}
interface Request {
  seq: number;
  calls: Call[];
  signal: AbortSignal | undefined;
  /** The answers as of the moment it was sent. */
  answers: unknown[];
  settled: boolean;
  resolve: (answers: unknown[]) => void;
  reject: (error: unknown) => void;
}
interface Mail {
  id: Id;
  mailboxIds: Record<Id, true>;
  at: number;
  flagged: boolean;
}
type Pick =
  | { kind: "folder"; id: Id }
  | { kind: "message"; id: Id | null; folder: Id | null }
  | {
      kind: "link";
      id: Id;
      /** What was on screen when it was followed (rule 3). */
      before: string;
      requests: Request[];
      outcome: Revealed | null;
      /** Its message was moved or deleted since. */
      left: boolean;
      /** Its time ran out while it waited. */
      expired: boolean;
    };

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

const seen = new Map<string, number>();
const saw = (what: string) => void seen.set(what, (seen.get(what) ?? 0) + 1);

class World {
  readonly next: () => number;
  readonly store: MailStore;
  readonly trace: string[] = [];
  readonly failures: string[] = [];
  requests: Request[] = [];
  /** The link being followed, if it still waits. */
  following: Extract<Pick, { kind: "link" }> | null = null;
  #seq = 0;
  #version = 0;
  #refreshes = 0;
  mail: Mail[] = [];
  /** Errors reported to the user. */
  reported = 0;
  last: Pick = { kind: "folder", id: "I" };
  /** The message the last link that opened one opened, while it stays selected. */
  linked: Id | null = null;

  constructor(seed: number) {
    this.next = random(seed);
    for (let i = 0; i < 9; i++) this.mail.push({ id: `${FOLDERS[i % 3]}${i}`, mailboxIds: { [FOLDERS[i % 3]!]: true }, at: i, flagged: false });
    const send = (calls: Call[], signal?: AbortSignal) =>
      new Promise<unknown[]>((resolve, reject) => {
        const request: Request = { seq: ++this.#seq, calls, signal, answers: this.answer(calls), settled: false, resolve, reject };
        this.requests.push(request);
        // Only links bring a signal.
        if (signal?.aborted) this.fail(`rule 1: a link that ended sent #${request.seq}`);
        if (signal) this.following?.requests.push(request);
        this.log(`sent #${request.seq}: ${calls.map((call) => call.name).join(", ")}`);
      });
    const client = {
      session: () => Promise.resolve({ capabilities: { "https://rustpost.org/ns/jmap/notes": {} } }),
      call: async (name: string, args: Args, signal?: AbortSignal) => (await send([{ name, args }], signal))[0],
      batch: () => {
        const calls: Call[] = [];
        return {
          call: (name: string, args: Args) => {
            const index = calls.push({ name, args }) - 1;
            return { index, ref: () => ({ index }) };
          },
          send: async (signal?: AbortSignal) => {
            const answers = await send(calls, signal);
            return { get: (handle: { index: number }) => answers[handle.index] };
          },
        };
      },
    } as unknown as JmapClient;
    this.store = new MailStore(client, "account");
    this.store.setErrorHandler(() => void this.reported++);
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

  in(folder: Id): Mail[] {
    return this.mail.filter((mail) => mail.mailboxIds[folder]).sort((a, b) => b.at - a.at);
  }

  answer(calls: Call[]): unknown[] {
    const state = String(this.#version);
    const answers: { ids?: Id[] }[] = [];
    for (const { name, args } of calls) {
      const ref = args["#ids"] as { index: number } | undefined;
      const ids = ref ? (answers[ref.index]!.ids ?? []) : ((args.ids as Id[] | null) ?? []);
      if (name === "Mailbox/get") {
        const list = FOLDERS.map((id) => ({ id, name: id, parentId: null, role: id === "I" ? "inbox" : id === "A" ? "archive" : null, isNotes: id === "N", unreadEmails: 0, totalEmails: 0, myRights: {} }));
        answers.push({ state, list } as never);
      } else if (name === "Email/query" || name === "Note/query") {
        const filter = args.filter as { inMailbox?: Id };
        const all = this.in(filter.inMailbox ?? "N");
        // It tells of the list, not of flags, nor of messages elsewhere.
        answers.push({ queryState: all.map((mail) => mail.id).join(), ids: all.slice(0, PAGE).map((mail) => mail.id), total: all.length } as never);
      } else {
        const list = this.mail.filter((mail) => ids.includes(mail.id)).map((mail) => ({ id: mail.id, threadId: mail.id, mailboxIds: { ...mail.mailboxIds }, keywords: mail.flagged ? { $flagged: true } : {}, receivedAt: String(mail.at) }));
        answers.push({ state, list: name === "Note/get" ? [] : list } as never);
      }
    }
    return answers;
  }

  /** Another session moves or deletes a message. */
  changeMail() {
    if (this.mail.length === 0) return;
    this.#version++;
    // Often the one a link opened.
    const mail = (this.next() < 0.4 && this.mail.find((other) => other.id === this.linked)) || this.choose(this.mail);
    if (this.next() < 0.3) {
      mail.flagged = !mail.flagged;
      this.log(`flagged ${mail.id}: ${mail.flagged}`);
      return;
    }
    if (this.last.kind === "link" && this.last.id === mail.id) this.last.left = true;
    if (this.next() < 0.3) {
      this.mail = this.mail.filter((other) => other !== mail);
      this.log(`deleted ${mail.id}`);
    } else {
      const to = this.choose(FOLDERS);
      mail.mailboxIds = { [to]: true };
      this.log(`moved ${mail.id} to ${to}`);
    }
  }

  /**
   * Asks for what changed. With nothing else going on when it ends, and
   * nothing changed while it ran, the message a link opened is let go if it
   * left (rule 2), and what is on screen is what the server has.
   */
  refresh() {
    const ours = ++this.#refreshes;
    const version = this.#version;
    const { last } = this;
    const outcome = last.kind === "link" ? last.outcome : null;
    this.store.refresh().then(
      () => {
        const { selectedId, mailboxId, ids, emails } = this.store.getState();
        const pending = this.requests.some((request) => !request.settled && !request.signal);
        const undisturbed = !pending && ours === this.#refreshes && version === this.#version && last === this.last && outcome === (last.kind === "link" ? last.outcome : null);
        if (!undisturbed) return;
        saw("a refresh with nothing else going on");
        for (const id of new Set([...ids, ...(selectedId ? [selectedId] : [])])) {
          const mail = this.mail.find((other) => other.id === id);
          if (id === this.linked) saw("a linked message still selected after a refresh");
          if (!mail?.mailboxIds[mailboxId!]) this.fail(`rule 2: ${id} is on screen after a refresh, though it left ${mailboxId}`);
          else if (Boolean(emails[id]?.keywords.$flagged) !== mail.flagged) this.fail(`${id} shows ${mail.flagged ? "not " : ""}flagged after a refresh`);
        }
      },
      () => this.log("refresh failed"),
    );
  }

  picked(pick: Pick) {
    const before = this.last;
    // The message a link opened stays what the link opened until another is selected.
    if (pick.kind === "folder" || (pick.kind === "message" && pick.id !== this.linked)) this.linked = null;
    this.last = pick;
    this.log(`picked ${JSON.stringify({ ...pick, requests: undefined })}`);
    // Rule 1: what was picked before ends its request.
    if (before.kind === "link" && before.outcome === null) {
      saw("a pick while a link waits");
      if (before.requests.some((request) => !request.settled && !request.signal?.aborted)) this.fail(`rule 1: link to ${before.id} still asks after ${pick.kind} was picked`);
    }
  }

  /** What is on screen. */
  screen(): string {
    const { mailboxId, search, noteKind, selectedId } = this.store.getState();
    return JSON.stringify({ mailboxId, search, noteKind, selectedId });
  }

  follow(id: Id) {
    const pick: Extract<Pick, { kind: "link" }> = { kind: "link", id, before: this.screen(), requests: [], outcome: null, left: false, expired: false };
    this.following = pick;
    const revealing = this.store.reveal(id);
    if (pick.requests.length !== 1) return this.fail(`link to ${id} sent ${pick.requests.length} requests`);
    this.picked(pick);
    revealing.then(
      (outcome) => {
        pick.outcome = outcome;
        this.log(`link to ${id}: ${outcome}`);
        const state = this.store.getState();
        // Rule 1: it opens something only while nothing else was picked.
        if (this.last !== pick && outcome === "opened") this.fail(`rule 1: link to ${id} opened after ${this.last.kind} was picked`);
        if (this.last !== pick) saw("a link that gave way");
        if (this.last === pick && outcome === "superseded") this.fail(`rule 1: link to ${id} gave way to nothing`);
        if (outcome === "opened") {
          const asked = (pick.requests.at(-1)!.answers.at(-1) as { list: Mail[] }).list[0];
          // Rule 2: in a folder that held it when the server was asked last.
          if (!asked?.mailboxIds[state.mailboxId!]) this.fail(`rule 2: ${id} opened in ${state.mailboxId}, which did not hold it`);
          this.linked = id;
          saw(state.ids.includes(id) ? "a link to a listed message" : "a link to a message past the first page");
          // With no await since it opened.
          if (state.search || state.noteKind) this.fail(`rule 2: ${id} opened in a search or a tab`);
          if (state.selectedId !== id) this.fail(`rule 2: ${state.selectedId} is selected as the link to ${id} opens`);
        }
        if (outcome === "gone") {
          saw("a link to a message that is gone");
          if ((pick.requests.at(-1)!.answers.at(-1) as { list: Mail[] }).list.length > 0 && pick.requests.length < 4) this.fail(`rule 3: ${id} called gone, but the server has it`);
        }
        if (outcome === "failed") saw("a link that failed");
        if (pick.expired && this.last === pick && outcome !== "failed") this.fail(`rule 3: link to ${id} ${outcome}, though its time ran out`);
        if (pick.requests.length > 2) saw("a link whose message moved meanwhile");
      },
      (error: unknown) => this.fail(`reveal threw: ${String(error)}`),
    );
  }

  /** Every rule, against what the world knows. */
  check() {
    const state = this.store.getState();
    const { last } = this;
    if (last.kind === "folder") {
      if (state.mailboxId !== last.id) this.fail(`rule 1: ${state.mailboxId} is open, ${last.id} was picked`);
      if (state.selectedId !== null) this.fail(`rule 1: ${state.selectedId} is selected, nothing was picked in ${last.id}`);
    } else if (last.kind === "message") {
      if (state.mailboxId !== last.folder) this.fail(`rule 1: ${state.mailboxId} is open, a message of ${last.folder} was picked`);
      if (state.selectedId !== last.id && state.selectedId !== null) this.fail(`rule 1: ${state.selectedId} is selected, ${last.id} was picked`);
      if (state.selectedId !== null && state.selectedId !== this.linked && !state.ids.includes(state.selectedId) && state.listStatus === "ready") this.fail(`rule 2: ${state.selectedId}, picked in the list, stays selected out of it`);
    } else if (last.outcome === "opened") {
      if (state.selectedId !== last.id && !(last.left && state.selectedId === null)) this.fail(`rule 2: ${state.selectedId} is selected, the link opened ${last.id}`);
      if (state.selectedId === last.id && (!state.emails[last.id] || !state.selection.includes(last.id))) this.fail(`rule 2: commands would not act on ${last.id}`);
      if (state.selectedId === null && last.left) saw("a linked message that left");
    } else {
      // Waiting, gone or failed: a row selected before may have left the list, no more than that.
      const nothing = JSON.stringify({ ...(JSON.parse(last.before) as object), selectedId: null });
      if (this.screen() !== last.before && this.screen() !== nothing) this.fail(`rule 3: ${this.screen()} with a link that opened nothing, was ${last.before}`);
      if (last.expired && last.outcome === null) this.fail(`rule 3: the link to ${last.id} waits past its time limit`);
    }
  }
}

/** Lets promise callbacks run: an answer arrives. Nothing else is settled. */
async function deliver() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

async function step(world: World) {
  const { store } = world;
  const pending = world.requests.filter((request) => !request.settled);
  // With a linked message open the user mostly lets it be, or there would be little to see of it.
  const roll = world.linked !== null && world.next() < 0.8 ? world.choose([0, 0.45, 0.45, 0.505, 0.55, 0.9, 0.9, 0.9, 0.9, 0.9]) : world.next();
  if (roll < 0.08) {
    const open = store.getState().mailboxId;
    const folder = open && world.next() < 0.5 ? open : world.choose(FOLDERS);
    void store.openMailbox(folder);
    // The folder already open keeps its selection.
    const { selectedId } = store.getState();
    world.picked(selectedId === null ? { kind: "folder", id: folder } : { kind: "message", id: selectedId, folder });
  } else if (roll < 0.09) {
    // The search box says what it has said: no pick.
    void store.setSearch(store.getState().search);
    world.log("search box read again");
  } else if (roll < 0.12) {
    const folder = store.getState().mailboxId;
    if (!folder) return;
    if (store.getState().search === "x") {
      void store.setSearch("");
      world.picked({ kind: "folder", id: folder });
      await deliver();
      world.check();
      return;
    }
    void store.setSearch("x");
    world.picked({ kind: "folder", id: folder });
  } else if (roll < 0.15) {
    if (store.getState().mailboxId !== "N" || store.getState().search) return;
    void store.setNoteKind("brief");
    world.picked(store.getState().selectedId === null ? { kind: "folder", id: "N" } : { kind: "message", id: store.getState().selectedId, folder: "N" });
  } else if (roll < 0.24) {
    const { ids, mailboxId } = store.getState();
    if (ids.length === 0) return;
    const id = world.choose(ids);
    const how = world.next();
    // A message may be picked again by a click on its row: then the list holds it.
    if (how < 0.8) store.select(id);
    else if (how < 0.9) store.selectRange(id, [id]);
    else {
      // A check mark: one more row, or one less.
      const before = store.getState();
      const other = before.selection.length === 0 && before.selectedId === null;
      store.toggleSelected(id);
      if (!other) {
        // What is selected now is the list's business, not the link's: start over from a plain click.
        world.picked({ kind: "message", id: store.getState().selectedId, folder: mailboxId });
        store.select(id);
      }
    }
    world.picked({ kind: "message", id, folder: mailboxId });
    if (store.getState().selectedId !== id) world.fail(`picked ${id}, selected ${store.getState().selectedId}`);
  } else if (roll < 0.42) {
    world.follow(world.next() < 0.1 ? "nowhere" : world.mail.length > 0 ? world.choose(world.mail).id : "nowhere");
  } else if (roll < 0.5) {
    world.refresh();
  } else if (roll < 0.51) {
    void store.loadMore();
    world.log("read further");
  } else if (roll < 0.56) {
    world.changeMail();
  } else if (roll < 0.575 && world.last.kind === "link" && world.last.outcome === null) {
    // A key, a click somewhere: what shows stays as it is.
    const { mailboxId, selectedId } = store.getState();
    saw("a link cancelled");
    store.cancelLink();
    world.picked(selectedId === null && mailboxId ? { kind: "folder", id: mailboxId } : { kind: "message", id: selectedId, folder: mailboxId });
  } else if (roll < 0.59) {
    world.log("clock +time limit");
    vi.advanceTimersByTime(LINK_TIMEOUT_MS);
    const waiting = world.last.kind === "link" && world.last.outcome === null ? world.last : null;
    if (waiting) {
      saw("a time limit");
      waiting.expired = true;
      if (waiting.requests.some((request) => !request.settled && !request.signal?.aborted)) world.fail(`rule 3: the link to ${waiting.id} asks on past its time limit`);
    }
  } else if (pending.length > 0) {
    const request = world.choose(pending);
    request.settled = true;
    const aborted = request.signal?.aborted === true;
    if (aborted ? world.next() < 0.7 : world.next() < 0.12) {
      world.log(`error #${request.seq}`);
      const { reported, last } = world;
      request.reject(new Error("no answer"));
      await deliver();
      // Rule 1: a link that gave way says nothing of its failure.
      const link = request.signal !== undefined;
      if (link && (last.kind !== "link" || !last.requests.includes(request)) && world.reported !== reported) world.fail(`rule 1: the failure of link request #${request.seq} was reported after it gave way`);
    } else {
      if (aborted) saw("an answer after an abort");
      world.log(`answer #${request.seq}`);
      request.resolve(request.answers);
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
    for (const request of world.requests.filter((candidate) => !candidate.settled)) {
      request.settled = true;
      request.resolve(request.answers);
    }
  }
  await starting;
  for (let i = 0; i < steps && world.failures.length === 0; i++) await step(world);
  if (world.failures.length > 0) throw new Error(`seed ${seed}: ${world.failures[0]}\n${world.trace.slice(-50).join("\n")}`);
}

describe("following a link, model", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  it("keeps every rule whatever the order of answers, errors, picks and changes", async () => {
    const one = process.env.MODEL_SEED;
    const seeds = one ? [Number(one)] : Array.from({ length: Number(process.env.MODEL_RUNS ?? 2000) }, (_, i) => i + 1);
    for (const seed of seeds) await run(seed, 150);
    if (one) return;
    const cases = [
      "a pick while a link waits",
      "a link that gave way",
      "a link to a listed message",
      "a link to a message past the first page",
      "a link to a message that is gone",
      "a link that failed",
      "a link cancelled",
      "a linked message that left",
      "a linked message still selected after a refresh",
      "a refresh with nothing else going on",
      "a time limit",
      "a link whose message moved meanwhile",
      "an answer after an abort",
    ];
    expect(cases.filter((what) => !seen.has(what))).toEqual([]);
  }, 60_000);
});
