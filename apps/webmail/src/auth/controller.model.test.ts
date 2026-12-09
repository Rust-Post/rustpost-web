import { NetworkError, ProblemError, type Me } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { afterList, MAX_STRAY_LISTS, type Handoff } from "../settings/connected-apps/handoff.ts";
import { SessionController, type SessionState, type Shell } from "./controller.ts";

/**
 * A model test of the session and of the handoff between Connected apps
 * pages (controller.ts, rules 1 to 6; handoff.ts, rule 5). A fake world,
 * driven by a seeded random number generator, answers session reads, lists
 * and sign-outs in any order, late, failed, aborted or never; another tab
 * changes or ends the session at any time; React commits a new state late;
 * pages are mounted (in strict mode too), opened again and closed; the user
 * signs out, the session expires and someone signs in. Every rule is checked
 * after every step and at every change of state; a failure prints the seed
 * and the trace. Set MODEL_SEED to run one seed.
 *
 * The pages here do what ConnectedAppsPage does, in the same order: take the
 * handoff when mounted, ask for the list, `afterList`, read the session with
 * the handoff, ask again when the session names the same account.
 */

type Account = "A" | "B";
const PEOPLE: Record<Account, Me> = {
  A: { accountId: "A", username: "a@rustpost.test", displayName: "A" },
  B: { accountId: "B", username: "b@rustpost.test", displayName: "B" },
};
const other = (account: Account): Account => (account === "A" ? "B" : "A");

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

/** One operation of the pages (handoff.ts, rule 5): the stray lists it has had so far. */
interface Operation {
  id: number;
  count: number;
}

interface Page {
  id: number;
  shell: Shell;
  account: string;
  origin: "link" | "nav";
  run: AbortController;
  strays: number;
  refusedFrom: string | null;
  load: "loading" | "shown" | "error" | "stopped";
  operation: Operation;
  mounted: boolean;
}

/** A session read as the controller asked for it. */
interface Read {
  id: number;
  signal?: AbortSignal;
  sentCookie: Account | null;
  resolve: (me: Me) => void;
  reject: (error: unknown) => void;
  /** Set for a reload, not for the first read. */
  reload: { asked: number; generation: number; leaving: boolean; shell: number; handoff: Handoff | null; back: boolean; operation: Operation | null; page: Page | null } | null;
}

interface List {
  id: number;
  page: Page;
  signal: AbortSignal;
  sentCookie: Account | null;
  resolve: (answer: unknown) => void;
  reject: (error: unknown) => void;
}

interface Logout {
  id: number;
  generation: number;
  resolve: () => void;
  reject: (error: unknown) => void;
}

type Cause =
  | { kind: "read"; read: Read }
  | { kind: "list"; list: List }
  | { kind: "logout"; logout: Logout }
  | { kind: "expired"; shell: Shell }
  | { kind: "ui"; what: string };

/** How often each case worth seeing came up, over all the seeds: a model that never reaches one tests nothing of it. */
const seen = new Map<string, number>();
const saw = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1);

const authRequired = () => new ProblemError(401, { code: "auth.required", status: 401 });
const aborted = () => new DOMException("Aborted", "AbortError");

class World {
  readonly next: () => number;
  readonly trace: string[] = [];
  readonly failures: string[] = [];
  readonly controller: SessionController;
  /** Who the shared cookie is for; null when nobody is signed in. */
  cookie: Account | null = "A";
  reads: Read[] = [];
  lists: List[] = [];
  logouts: Logout[] = [];
  /** The link the next shell opens (the URL's hash), and how many times one was given. */
  link: string | null = null;
  links = 0;
  forgets = 0;
  /** What React has on screen: the state of the last commit. */
  committed: SessionState = { status: "loading" };
  page: Page | null = null;
  /** Session generations, as the rules count them: one more whenever a session starts or ends. */
  generation = 0;
  /** The generation the step's answer to a sign-out must end. */
  ends: number | null = null;
  /** The generation a sign-out the server has not answered yet is ending. */
  leaving: number | null = null;
  /** The last reload whose answer changed the state, by the order the reads were asked. */
  lastApplied = 0;
  cause: Cause = { kind: "ui", what: "start" };
  shells = new Map<number, { builtBy: Read | null; taken: Page | null }>();
  /** Every shell built so far, in order. */
  built: Shell[] = [];
  #ids = 0;
  #asked = 0;
  #operations = 0;
  #reload: Read["reload"] | null = null;
  #prev: SessionState = { status: "loading" };
  #forgetsAtPrev = 0;
  #linksAtPrev = 0;

  constructor(seed: number) {
    this.next = random(seed);
    this.controller = new SessionController({
      me: (signal) =>
        new Promise<Me>((resolve, reject) => {
          const reload = this.#reload;
          this.#reload = null;
          const read: Read = { id: ++this.#ids, signal, sentCookie: this.cookie, resolve, reject, reload: reload ? { ...reload, asked: ++this.#asked } : null };
          this.reads.push(read);
          this.log(`read #${read.id} asked${reload ? ` (reload by ${reload.page ? `page ${reload.page.id}` : "another caller"}, shell ${reload.shell})` : " (load)"}`);
        }),
      logout: () =>
        new Promise<void>((resolve, reject) => {
          const logout = { id: ++this.#ids, generation: this.generation, resolve, reject };
          this.logouts.push(logout);
          this.log(`logout #${logout.id} asked`);
        }),
      forgetAccount: () => {
        this.forgets++;
      },
      openLink: (back) => {
        this.link = back;
        this.links++;
      },
    });
    this.controller.subscribe(() => this.#changed());
  }

  log(line: string): void {
    this.trace.push(line);
  }

  fail(rule: string, detail: string): void {
    this.failures.push(`${rule}: ${detail}`);
    this.log(`FAIL ${rule}: ${detail}`);
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)]!;
  }

  operation(): Operation {
    return { id: ++this.#operations, count: 0 };
  }

  /** A reload by a page, with its handoff, or by another caller with neither (like the consent page). */
  reload(page: Page | null, signal: AbortSignal | undefined, handoff: Handoff | null) {
    const state = this.controller.getSnapshot();
    this.#reload = {
      asked: 0,
      generation: this.generation,
      leaving: this.leaving === this.generation,
      // A page asks from the shell it is in, which React may not have replaced yet.
      shell: page ? page.shell.id : state.status === "signed-in" ? state.shell.id : -1,
      handoff,
      back: page !== null,
      operation: page?.operation ?? null,
      page,
    };
    const answer = this.controller.reload(signal, page ? "#settings/connected-apps" : undefined, handoff ?? undefined, page?.shell);
    this.#reload = null;
    return answer;
  }

  /**
   * A request of `shell` answered auth.required: the controller may ask who is
   * signed in for it (rule 8), and that read is checked like any other.
   */
  authRequired(shell: Shell) {
    this.#reload = {
      asked: 0,
      generation: this.generation,
      leaving: this.leaving === this.generation,
      shell: shell.id,
      handoff: null,
      back: false,
      operation: null,
      page: null,
    };
    const reads = this.reads.length;
    this.controller.expire(shell);
    this.#reload = null;
    if (this.reads.length > reads) saw("an auth.required that asks who is signed in");
  }

  /** Every change of state the controller makes, checked against what caused it. */
  #changed(): void {
    const prev = this.#prev;
    const next = this.controller.getSnapshot();
    this.#prev = next;
    const cause = this.cause;
    const forgot = this.forgets > this.#forgetsAtPrev;
    const linked = this.links > this.#linksAtPrev;
    this.#forgetsAtPrev = this.forgets;
    this.#linksAtPrev = this.links;
    this.log(`  state ${show(prev)} -> ${show(next)}`);
    if (next.status === "signed-in" && (prev.status !== "signed-in" || prev.shell !== next.shell)) this.built.push(next.shell);
    const read = cause.kind === "read" ? cause.read : null;
    /** Whatever a reload's answer does, a session or a shell built, or a session ended, it may do it only when all of these hold (rules 3 to 5). */
    const usable = (read: Read, reload: NonNullable<Read["reload"]>) => {
      if (read.signal?.aborted) this.fail("rule 3", `read #${read.id} was given up, and its answer was used`);
      if (reload.generation !== this.generation) this.fail("rule 4", `read #${read.id} was asked in another session, and its answer was used`);
      if (reload.leaving || this.leaving === this.generation) this.fail("rule 4", `read #${read.id} was used while a sign-out waited for the server`);
      if (prev.status !== "signed-in" || prev.shell.id !== reload.shell) this.fail("rule 3", `read #${read.id} was asked from shell ${reload.shell}, not from the one on screen`);
      if (reload.asked < this.lastApplied) this.fail("rule 5", `read #${read.id} was answered after a read asked later`);
    };
    const applied = (changed: boolean) => {
      const reload = read?.reload;
      if (!read || !reload) return this.fail("rule 3", `the state changed without a session read: ${describeCause(cause)}`);
      usable(read, reload);
      this.lastApplied = Math.max(this.lastApplied, reload.asked);
      if (prev.status === "signed-in" && next.status === "signed-in" && (prev.me.accountId !== next.me.accountId) !== changed) {
        this.fail("rule 1", `the shell was ${changed ? "" : "not "}built anew, from ${prev.me.accountId} to ${next.me.accountId}`);
      }
      if (changed) {
        if (!forgot) this.fail("rule 6", `the shell for ${next.status === "signed-in" ? next.me.accountId : "?"} was built before the account before was forgotten`);
        if (linked !== reload.back) this.fail("rule 1", `the new shell ${reload.back ? "got no link" : "got a link it was not given"}`);
        if (next.status === "signed-in" && (next.shell.handoff !== null) !== (reload.handoff !== null)) this.fail("rule 1", "the new shell holds another handoff than the read's");
      }
    };
    if (next.status === "signed-in" && (prev.status !== "signed-in" || prev.shell.id !== next.shell.id)) {
      if (cause.kind === "ui" && cause.what === "sign in") {
        if (!forgot) this.fail("rule 6", "someone signed in and what was kept for the account before was not forgotten");
        if (next.shell.handoff !== null) this.fail("rule 4", "a shell built by a sign-in holds a handoff");
        this.shells.set(next.shell.id, { builtBy: null, taken: null });
        return;
      }
      if (read && read.reload === null) {
        if (prev.status !== "loading") this.fail("rule 3", "the first read was used after the session had started or ended");
        if (read.signal?.aborted) this.fail("rule 3", "a first read that was given up was used");
        if (next.shell.handoff !== null) this.fail("rule 1", "the first shell holds a handoff");
        this.generation++;
        this.shells.set(next.shell.id, { builtBy: null, taken: null });
        return;
      }
      applied(true);
      saw(read?.reload?.handoff ? "a shell built with a handoff" : "a shell built by a read without one");
      this.shells.set(next.shell.id, { builtBy: read, taken: null });
      return;
    }
    if (next.status === "signed-in") {
      applied(false);
      if (prev.status === "signed-in" && prev.shell !== next.shell) this.fail("rule 3", "a read for the same account replaced the shell's handoff");
      return;
    }
    if (next.status === "anonymous") {
      if (prev.status === "signed-in" && !forgot) this.fail("rule 6", "the session ended and the account was not forgotten");
      if (cause.kind === "logout" && cause.logout.generation !== this.generation) this.fail("rule 5", `logout #${cause.logout.id} ended a session that started after it`);
      if (read?.reload) usable(read, read.reload);
      // Rule 8: an auth.required answers for the shell that asked, and ends the session only while that shell is the current one.
      // Rule 8: an auth.required of another request than a session read ends nothing by itself; only the read it asks for can.
      if (cause.kind === "expired" || cause.kind === "list") this.fail("rule 8", `${describeCause(cause)} ended ${show(prev)} without a session read`);
      if (read && !read.reload && (prev.status !== "loading" || read.signal?.aborted)) this.fail("rule 3", "a first read given up, or answered after the session had started, was used");
      this.generation++;
      return;
    }
    this.fail("rule 4", "the state went back to loading");
  }

  /** What React does when it renders the state the controller holds now. */
  commit(): void {
    const state = this.controller.getSnapshot();
    if (state === this.committed) return;
    const before = this.committed;
    this.committed = state;
    if (state.status !== "signed-in") {
      if (this.page) this.unmount("the shell went away");
      return;
    }
    if (before.status === "signed-in" && before.shell.id === state.shell.id) return;
    if (this.page) this.unmount("its shell was replaced");
    this.log(`commit: shell ${state.shell.id} for ${state.me.accountId} on screen`);
    // AppShell reads the link once when it starts.
    if (this.link !== null) {
      this.link = null;
      this.mount("link", this.next() < 0.5);
    }
  }

  unmount(why: string): void {
    const page = this.page!;
    this.log(`page ${page.id} unmounted: ${why}`);
    page.mounted = false;
    page.run.abort();
    this.page = null;
  }

  mount(origin: Page["origin"], strict: boolean): void {
    const state = this.committed;
    if (state.status !== "signed-in") return;
    if (this.page) this.unmount("another page took its place");
    const page: Page = {
      id: ++this.#ids,
      shell: state.shell,
      account: state.me.accountId,
      origin,
      run: new AbortController(),
      strays: 0,
      refusedFrom: null,
      load: "loading",
      operation: this.operation(),
      mounted: true,
    };
    this.page = page;
    this.log(`page ${page.id} mounted by ${origin} in shell ${state.shell.id}${strict ? " (strict mode)" : ""}`);
    this.#take(page);
    this.#ask(page);
    if (strict) {
      saw("a page mounted in strict mode");
      // React's strict mode runs the effects again: the list request is given up and asked anew, and the handoff taken again.
      page.run.abort();
      this.#take(page);
      this.#ask(page);
    }
  }

  /** The page's layout effect: the handoff of its shell, if it is the first to take it (rules 1, 2). */
  #take(page: Page): void {
    const info = this.shells.get(page.shell.id);
    const handed = page.shell.handoff?.take() ?? null;
    if (!info) return this.fail("rule 1", `page ${page.id} is in shell ${page.shell.id}, which no transition built`);
    if (handed) {
      const builtBy = info.builtBy?.reload;
      if (page.origin !== "link") this.fail("rule 1", `page ${page.id}, opened by navigation, got a handoff`);
      if (info.taken) this.fail("rule 2", `page ${page.id} got the handoff page ${info.taken.id} had taken`);
      if (!builtBy || JSON.stringify(builtBy.handoff) !== JSON.stringify(handed)) this.fail("rule 1", `page ${page.id} got ${JSON.stringify(handed)}, not the handoff of the read that built its shell`);
      if (builtBy && builtBy.shell === page.shell.id) this.fail("rule 1", `page ${page.id} got a handoff made in its own shell`);
      info.taken = page;
      page.strays = handed.strays;
      page.refusedFrom = handed.refusedFrom;
      page.operation = builtBy?.operation ?? this.operation();
      if (page.operation.count !== handed.strays) this.fail("rule 5", `page ${page.id} starts at ${handed.strays} stray lists, the operation has had ${page.operation.count}`);
      this.log(`page ${page.id} took ${JSON.stringify(handed)}`);
      saw(handed.refusedFrom ? "a refusal handed over" : "a count handed over");
    } else if (info.builtBy?.reload?.handoff && !info.taken) {
      this.fail("rule 2", `page ${page.id}, the first of shell ${page.shell.id}, got nothing of the handoff it was built with`);
    }
  }

  /** The page's list effect, as ConnectedAppsPage runs it. */
  #ask(page: Page): void {
    if (page.operation.count >= MAX_STRAY_LISTS) this.fail("rule 5", `page ${page.id} asks for a list after ${page.operation.count} stray lists in a row`);
    const run = new AbortController();
    page.run = run;
    const { signal } = run;
    const answer = new Promise<unknown>((resolve, reject) => {
      const list: List = { id: ++this.#ids, page, signal, sentCookie: this.cookie, resolve, reject };
      this.lists.push(list);
      this.log(`list #${list.id} asked by page ${page.id}`);
    });
    answer
      .then(async (value) => {
        if (signal.aborted) return;
        const listed = typeof value === "object" && value !== null && "accountId" in value ? String(value.accountId) : null;
        const step = afterList(page.strays, listed, page.account);
        // Only a readable list of another account is a stray one; anything else ends the operation.
        if ((step.kind === "show") !== (listed === null || listed === page.account)) this.fail("rule 5", `page ${page.id} took a list of ${listed ?? "nothing readable"} for ${step.kind}`);
        if (step.kind === "show") {
          page.strays = 0;
          page.load = listed === null ? "error" : "shown";
          page.operation = this.operation();
          return;
        }
        page.operation.count++;
        page.strays = step.strays;
        if (page.operation.count !== page.strays) this.fail("rule 5", `page ${page.id} counts ${page.strays} stray lists, the operation has had ${page.operation.count}`);
        if (page.operation.count > MAX_STRAY_LISTS) this.fail("rule 5", `operation ${page.operation.id} has had ${page.operation.count} stray lists`);
        if (step.kind === "stop") {
          saw("a page that stopped at MAX_STRAY_LISTS");
          page.load = "stopped";
          return;
        }
        const reloaded = await this.reload(page, signal, { refusedFrom: page.refusedFrom, strays: step.strays });
        if (reloaded === "same" && !signal.aborted) this.#again(page);
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (error instanceof ProblemError && error.status === 401) {
          this.authRequired(page.shell);
          return;
        }
        page.load = "error";
      });
  }

  /** setAttempt: the effect's cleanup gives up the run, and it runs again. */
  #again(page: Page): void {
    page.run.abort();
    this.#ask(page);
  }

  refuse(page: Page): void {
    this.log(`page ${page.id}: a removal for ${page.account} is refused`);
    page.refusedFrom = page.account;
    page.load = "loading";
    this.#again(page);
  }

  remove(page: Page): void {
    this.log(`page ${page.id}: a removal succeeds`);
    page.refusedFrom = null;
  }

  tryAgain(page: Page): void {
    this.log(`page ${page.id}: try again`);
    page.strays = 0;
    page.operation = this.operation();
    page.load = "loading";
    this.#again(page);
  }

  /** The rules that hold between steps, whatever happened. */
  check(): void {
    const page = this.page;
    if (page) {
      if (page.strays !== page.operation.count) this.fail("rule 5", `page ${page.id} counts ${page.strays}, its operation ${page.operation.count}`);
      if (page.load === "shown" && page.strays !== 0) this.fail("rule 5", `page ${page.id} shows a list and still counts ${page.strays}`);
      if (page.operation.count > MAX_STRAY_LISTS) this.fail("rule 5", `page ${page.id} is past MAX_STRAY_LISTS`);
    }
  }
}

function show(state: SessionState): string {
  return state.status === "signed-in" ? `signed-in ${state.me.accountId} shell ${state.shell.id}${state.shell.handoff ? " (handoff)" : ""}` : state.status;
}

function describeCause(cause: Cause): string {
  switch (cause.kind) {
    case "read":
      return `read #${cause.read.id}`;
    case "list":
      return `list #${cause.list.id}`;
    case "logout":
      return `logout #${cause.logout.id}`;
    case "expired":
      return `auth.required for shell ${cause.shell.id}`;
    case "ui":
      return cause.what;
  }
}

/** Lets every continuation of the step run; React may commit in the middle of them. */
async function settleStep(world: World): Promise<void> {
  const split = Math.floor(world.next() * 12);
  for (let i = 0; i < split; i++) await Promise.resolve();
  if (world.next() < 0.3) world.commit();
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

function take<T>(items: T[], item: T): void {
  items.splice(items.indexOf(item), 1);
}

async function step(world: World): Promise<void> {
  const state = world.controller.getSnapshot();
  const screen = world.committed;
  const page = world.page;
  const actions: [number, () => void][] = [];
  if (world.built.length > 1) {
    actions.push([1, () => {
      // A request of any shell built so far, often one replaced since, answers auth.required late.
      const shell = world.pick(world.built);
      world.cause = { kind: "expired", shell };
      world.log(`a late request of shell ${shell.id} answers auth.required`);
      const state = world.controller.getSnapshot();
      if (state.status !== "signed-in" || state.shell !== shell) saw("auth.required from a shell replaced since");
      world.authRequired(shell);
    }]);
  }
  if (world.reads.length > 0) {
    actions.push([6, () => {
      const read = world.pick(world.reads);
      take(world.reads, read);
      world.cause = { kind: "read", read };
      const mode = world.pick(["now", "now", "sent", "fail", "abort"] as const);
      const cookie = mode === "sent" ? read.sentCookie : world.cookie;
      if (read.signal?.aborted) saw("a read given up that answers");
      if (read.reload && world.lastApplied > read.reload.asked) saw("a read answered after one asked later");
      world.log(`read #${read.id} answers (${mode}${read.signal?.aborted ? ", given up" : ""}): ${mode === "fail" ? "network error" : (cookie ?? "401")}`);
      if (mode === "fail") read.reject(new NetworkError(new TypeError("Failed to fetch")));
      else if (mode === "abort" && read.signal?.aborted) read.reject(aborted());
      else if (cookie === null) read.reject(authRequired());
      else read.resolve({ ...PEOPLE[cookie] });
    }]);
    actions.push([1, () => {
      const read = world.pick(world.reads);
      take(world.reads, read);
      world.log(`read #${read.id} is lost`);
    }]);
  }
  if (world.lists.length > 0) {
    actions.push([6, () => {
      const list = world.pick(world.lists);
      take(world.lists, list);
      world.cause = { kind: "list", list };
      // "crossed": a server whose list names the account its session does not (connectedApps.test.tsx, alternatingServer).
      const mode = world.pick(["now", "now", "sent", "crossed", "crossed", "unreadable", "fail", "abort"] as const);
      const cookie = mode === "sent" ? list.sentCookie : mode === "crossed" && world.cookie !== null ? other(world.cookie) : world.cookie;
      world.log(`list #${list.id} answers (${mode}${list.signal.aborted ? ", given up" : ""}): ${mode === "fail" ? "network error" : mode === "unreadable" ? "unreadable" : (cookie ?? "401")}`);
      if (mode === "fail") list.reject(new NetworkError(new TypeError("Failed to fetch")));
      else if (mode === "abort" && list.signal.aborted) list.reject(aborted());
      else if (mode === "unreadable") list.resolve({});
      else if (cookie === null) list.reject(authRequired());
      else list.resolve({ accountId: cookie, grants: [] });
    }]);
  }
  if (world.logouts.length > 0) {
    actions.push([3, () => {
      const logout = world.pick(world.logouts);
      take(world.logouts, logout);
      world.cause = { kind: "logout", logout };
      const mode = world.pick(["acted", "acted", "acted after which it was lost", "lost before the server"] as const);
      world.log(`logout #${logout.id} answers: ${mode}`);
      // The answer to the sign-out of the session on screen ends it (rules 5, 7).
      if (logout.generation === world.generation) world.ends = world.generation;
      if (logout.generation !== world.generation) saw("a sign-out answered after the session changed");
      if (mode !== "lost before the server") world.cookie = null;
      if (mode === "acted") logout.resolve();
      else logout.reject(new NetworkError(new TypeError("Failed to fetch")));
    }]);
  }
  actions.push([2, () => {
    world.cause = { kind: "ui", what: "another tab" };
    world.cookie = world.cookie === null ? world.pick(["A", "B"] as const) : world.next() < 0.85 ? other(world.cookie) : null;
    world.log(`another tab: the cookie is ${world.cookie ?? "nobody's"}`);
  }]);
  if (state !== screen) actions.push([4, () => world.commit()]);
  if (screen.status === "signed-in") {
    actions.push([3, () => {
      world.cause = { kind: "ui", what: "navigation" };
      world.mount("nav", world.next() < 0.3);
    }]);
    if (page) actions.push([1, () => world.unmount("Settings closed")]);
    if (page?.load === "shown") {
      actions.push([5, () => world.refuse(page)]);
      actions.push([1, () => world.remove(page)]);
    }
    if (page && (page.load === "error" || page.load === "stopped")) actions.push([2, () => world.tryAgain(page)]);
    actions.push([0.5, () => {
      world.cause = { kind: "ui", what: "sign out" };
      world.log("the user signs out");
      // The rules count a session as ended from the sign-out on; a second click while it waits is the same sign-out (rule 7).
      if (world.leaving === world.generation) saw("a sign-out clicked again while it waits");
      else world.generation++;
      world.leaving = world.generation;
      const forgets = world.forgets;
      void world.controller.signOut().catch(() => undefined);
      if (world.forgets === forgets) world.fail("rule 6", "the sign-out forgot nothing at the click");
    }]);
    actions.push([0.5, () => {
      // Another request of the shell on screen (a mail poll, a calendar load) answers auth.required.
      world.cause = { kind: "expired", shell: screen.shell };
      world.log(`a request of shell ${screen.shell.id}, on screen, answers auth.required`);
      world.authRequired(screen.shell);
    }]);
    actions.push([1, () => {
      world.cause = { kind: "ui", what: "another caller" };
      world.log("another caller reads the session");
      void world.reload(null, undefined, null).catch(() => undefined);
    }]);
  }
  if (screen.status === "anonymous") {
    actions.push([3, () => {
      const account = world.pick(["A", "B"] as const);
      world.cause = { kind: "ui", what: "sign in" };
      world.log(`${account} signs in`);
      world.cookie = account;
      world.generation++;
      world.controller.signedIn({ ...PEOPLE[account] });
    }]);
  }
  const total = actions.reduce((sum, [weight]) => sum + weight, 0);
  let roll = world.next() * total;
  for (const [weight, action] of actions) {
    roll -= weight;
    if (roll < 0) {
      action();
      break;
    }
  }
  await settleStep(world);
  if (world.ends !== null && world.ends === world.generation) world.fail("rule 7", "the server answered the sign-out of the session on screen, and the session goes on");
  world.ends = null;
  world.check();
}

async function run(seed: number, steps: number): Promise<void> {
  const world = new World(seed);
  // AuthGate's first read, in strict mode: the first effect is given up.
  const first = new AbortController();
  void world.controller.load(first.signal);
  first.abort();
  void world.controller.load(new AbortController().signal);
  for (let i = 0; i < steps && world.failures.length === 0; i++) {
    world.log(`-- step ${i}`);
    await step(world);
  }
  if (world.failures.length > 0) {
    throw new Error(`seed ${seed}: ${world.failures[0]}\n${world.trace.slice(-120).join("\n")}`);
  }
}

describe("session and handoff model", () => {
  it("keeps every rule whatever the order of answers, aborts, sign-outs and navigation", async () => {
    const one = process.env.MODEL_SEED;
    const seeds = one ? [Number(one)] : Array.from({ length: Number(process.env.MODEL_RUNS ?? 1500) }, (_, i) => i + 1);
    for (const seed of seeds) await run(seed, 200);
    if (one) return;
    const cases = [
      "a shell built with a handoff",
      "a shell built by a read without one",
      "a refusal handed over",
      "a count handed over",
      "a page that stopped at MAX_STRAY_LISTS",
      "a read given up that answers",
      "a read answered after one asked later",
      "a page mounted in strict mode",
      "a sign-out answered after the session changed",
      "a sign-out clicked again while it waits",
      "auth.required from a shell replaced since",
      "an auth.required that asks who is signed in",
    ];
    expect(Object.fromEntries(cases.map((what) => [what, (seen.get(what) ?? 0) > 0]))).toEqual(Object.fromEntries(cases.map((what) => [what, true])));
    console.log(Object.fromEntries(seen));
  }, 120_000);
});
