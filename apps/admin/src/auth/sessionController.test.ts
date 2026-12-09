import { NetworkError, ProblemError, type Me } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import type { AdminMe } from "../api/types.ts";
import { SessionController, type SessionApi, type SessionState } from "./sessionController.ts";

/**
 * A model of the browser and the server around one admin tab. The browser
 * keeps one cookie for every tab; a request carries the cookie of the moment
 * it is sent, the server answers for that cookie when the request reaches it,
 * and a new cookie takes effect when the answer arrives. Requests arrive in
 * any order, late, or never. The user does what the page on screen allows,
 * and other tabs sign in and out. Random runs check the controller's rules
 * after every step.
 */

/** Deterministic random numbers, so a failing seed replays. */
function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}
type Random = ReturnType<typeof random>;

const NAMES = ["A", "B", "U", "V"] as const;
type Account = (typeof NAMES)[number];

const problem = (status: number, code: string) => new ProblemError(status, { code });
const adminOf = (id: Account): AdminMe => ({
  accountId: id,
  username: `${id}@example.org`,
  displayName: id,
  grants: [{ role: "server_admin", scope: "*" }],
});

interface Request {
  name: string;
  /** The session cookie it carries. */
  cookie: number | null;
  processed: boolean;
  aborted: boolean;
  /** What the tab gets: an answer, a 401 or 403, or nothing. */
  outcome: "ok" | "lost" | number;
  /** Sent before the controller was stopped: its answer is for nobody. */
  dead: boolean;
  /** Reaches the server. */
  process: () => void;
  /** The answer reaches the tab. */
  deliver: () => void;
}

class World {
  /** Whether each account has an admin role now; a server administrator can change it. */
  readonly admin: Record<Account, boolean> = { A: true, B: true, U: false, V: false };
  /** The browser's cookie: a session id. */
  jar: number | null = null;
  readonly sessions = new Map<number, Account>();
  /** Requests and answers can be lost. */
  unreliable = true;
  /** Something in front of the server can answer 403 for an admin. */
  proxy: boolean;
  /** It refuses this many of the next admin questions for sure. */
  refusals = 0;
  readonly requests: Request[] = [];
  readonly sent: Record<string, number> = { me: 0, adminMe: 0, login: 0, logout: 0 };
  /** Sessions that a sign-in of this tab opened. */
  readonly own = new Set<number>();
  /** The account of the last `me` answer that reached the tab. */
  lastMe: Account | null = null;
  /** An older server: `me` doesn't say whether the account is an admin. */
  old = false;
  /** The answer of a sign-out of this tab is about to clear the cookie. */
  onLogoutAnswer: (request: Request) => void = () => {};
  readonly #random: Random;
  #lastSession = 0;

  constructor(rng: Random, proxy: boolean) {
    this.#random = rng;
    this.proxy = proxy;
  }

  me(id: Account): Me {
    const me: Me = { accountId: id, username: `${id}@example.org`, displayName: id };
    return this.old ? me : { ...me, admin: this.admin[id] };
  }

  account(cookie = this.jar): Account | null {
    return cookie === null ? null : (this.sessions.get(cookie) ?? null);
  }

  /** Another tab, or this tab's sign-in, opens a session. */
  open(account: Account): number {
    this.#lastSession += 1;
    this.sessions.set(this.#lastSession, account);
    return this.#lastSession;
  }

  /**
   * A request. `serve` answers when it reaches the server, for the cookie it
   * carries; `arrive` is what the answer does to the browser.
   */
  send<T>(name: string, serve: (request: Request) => { value: T; arrive?: () => void }, signal?: AbortSignal): Promise<T> {
    this.sent[name] = (this.sent[name] ?? 0) + 1;
    return new Promise<T>((resolve, reject) => {
      let answer: () => void = () => reject(new NetworkError("never reached the server"));
      const request: Request = {
        name,
        cookie: this.jar,
        processed: false,
        aborted: false,
        outcome: "lost",
        dead: false,
        process: () => {
          request.processed = true;
          if (this.unreliable && this.#random.chance(0.06)) {
            answer = () => reject(new NetworkError("lost on the way"));
            return;
          }
          try {
            const { value, arrive } = serve(request);
            // The answer can be lost after the server acted on the request.
            if (this.unreliable && this.#random.chance(0.06)) {
              answer = () => reject(new NetworkError("answer lost"));
              return;
            }
            request.outcome = "ok";
            answer = () => {
              arrive?.();
              resolve(value);
            };
          } catch (error) {
            if (error instanceof ProblemError) request.outcome = error.status;
            answer = () => reject(error as Error);
          }
        },
        // The browser drops the answer of an aborted request, cookie included.
        deliver: () => {
          if (!request.aborted) answer();
        },
      };
      // An aborted request may still reach the server later.
      signal?.addEventListener("abort", () => {
        request.aborted = true;
        reject(new DOMException("Aborted", "AbortError"));
      });
      this.requests.push(request);
    });
  }

  readonly api: SessionApi = {
    me: () =>
      this.send("me", (request) => {
        const account = this.account(request.cookie);
        if (!account) throw problem(401, "auth.required");
        return { value: this.me(account), arrive: () => (this.lastMe = account) };
      }),
    adminMe: () =>
      this.send("adminMe", (request) => {
        const account = this.account(request.cookie);
        if (!account) throw problem(401, "auth.required");
        if (!this.admin[account]) throw problem(403, "admin.forbidden");
        if (this.refusals > 0) {
          this.refusals -= 1;
          throw problem(403, "admin.forbidden");
        }
        if (this.proxy && this.#random.chance(0.3)) throw problem(403, "admin.forbidden");
        return { value: adminOf(account) };
      }),
    login: (username, password) =>
      this.send("login", () => {
        if (password !== "right") throw problem(401, "auth.invalid_credentials");
        const session = this.open(username as Account);
        return {
          value: this.me(username as Account),
          arrive: () => {
            this.jar = session;
            this.own.add(session);
          },
        };
      }),
    logout: () =>
      this.send<void>("logout", (request) => {
        if (request.cookie !== null) this.sessions.delete(request.cookie);
        return {
          value: undefined,
          // The server's answer always clears the cookie, whatever it is by then.
          arrive: () => {
            this.onLogoutAnswer(request);
            this.jar = null;
          },
        };
      }),
  };

  /** What a page of the console gets for a request that carried `cookie`. */
  pageAnswer(cookie: number | null): 200 | 401 | 403 {
    const account = this.account(cookie);
    if (!account) return 401;
    if (!this.admin[account]) return 403;
    // The role refuses the action, or a proxy does.
    return this.unreliable && this.#random.chance(0.15) ? 403 : 200;
  }
}

/** Lets every promise continuation that is ready run. */
async function flush() {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
}

const show = (state: SessionState) =>
  state.status === "admin"
    ? `admin(${state.me.accountId}#${state.shell})`
    : state.status === "forbidden" || state.status === "unreachable"
      ? `${state.status}(${state.me.accountId})`
      : state.status === "anonymous"
        ? `anonymous(${state.expired ? "expired" : "plain"})`
        : state.status;

interface PageRequest {
  name: string;
  shell: number;
  processed: boolean;
  process: () => void;
  deliver: () => void;
}

async function run(seed: number, steps: number) {
  const rng = random(seed);
  /** Whether a proxy answers 403 for an admin now and then in this run. */
  const proxied = seed % 2 === 0;
  const world = new World(rng, proxied);
  world.old = seed % 3 === 0;
  let switches = 0;
  const session = new SessionController(world.api, { onAccountChange: () => (switches += 1) });
  const log: string[] = [];
  /** The first broken rule. Some are found inside promise callbacks, where a throw would not fail the run. */
  let broken: Error | null = null;
  const fail = (text: string): never => {
    broken ??= new Error(`seed ${seed}: ${text}\n${log.join("\n")}`);
    throw broken;
  };
  const settle = async () => {
    await flush();
    if (broken) throw broken;
  };

  /** The user signed out here and no sign-in here has succeeded since, role check included. */
  let lockedOut = false;
  /** A sign-in whose promise has not settled, and the state it started in. */
  let signingIn: { state: SessionState } | null = null;
  let signIns = 0;
  /** Sign-outs whose promise has not settled. */
  let signingOut = 0;
  /** Reasons to check that the controller got: returns to the tab and answers of the current shell. */
  let triggers = 0;
  let leftLoading = false;
  let topShell = 0;
  let lastAccount: Account | null = null;
  let expectedSwitches = 0;
  let stopped: SessionState | null = null;
  const pages: PageRequest[] = [];
  /** The step delivered an answer from before a restart: the state and the count of requests before it. */
  let dead: { state: SessionState; sent: number } | null = null;
  const deadAnswer = () => dead;
  const asked = () => world.sent.me! + world.sent.adminMe!;
  const totalSent = () => Object.values(world.sent).reduce((sum, count) => sum + count, 0);
  let sentAtStop = 0;

  world.onLogoutAnswer = (request) => {
    // The cookie of a sign-in that came after this sign-out must survive it.
    if (world.jar !== null && world.jar !== request.cookie && world.own.has(world.jar)) {
      fail("the answer of an old sign-out cleared the cookie of a newer sign-in");
    }
  };

  const check = (before: SessionState, action: string, delivered: string | null) => {
    const after = session.getState();
    log.push(`${action} -> ${show(after)} cookie=${world.account() ?? "-"}${lockedOut ? " locked" : ""}`);
    if (stopped) {
      if (after !== stopped) fail(`${action}: the state changed after stopping`);
      if (totalSent() !== sentAtStop) fail(`${action}: a request was sent after stopping`);
      return;
    }
    // A login page keeps its message: no session ended while it was showing.
    if (before.status === "anonymous" && after.status === "anonymous" && after !== before) {
      fail(`${action}: the login page changed its message`);
    }
    // Rule 6: the no-access page never names an account that the server's
    // answer calls an admin, whatever a proxy refused and however often the
    // account or its role changed during the check.
    if (after.status === "forbidden" && after.me.admin === true) {
      fail(`${action}: no access for ${after.me.accountId}, whom the server calls an admin`);
    }
    // A page about one account stays as it is while the answers are about that
    // account: it keeps what the user typed or saw (a retry message, for one).
    if (
      (before.status === "forbidden" || before.status === "unreachable") &&
      after.status === before.status &&
      after.me.accountId === before.me.accountId &&
      after !== before
    ) {
      fail(`${action}: the ${before.status} page of ${before.me.accountId} started over`);
    }
    if (after.status === "unreachable") {
      // Rule 6: the "can't tell" page is for an account the server didn't
      // call a non-admin, it never replaces that account's own console, and
      // only an answer to the controller's own questions brings it up.
      if (after.me.admin === false) fail(`${action}: can't tell about ${after.me.accountId}, whom the server calls no admin`);
      if (before.status === "admin" && before.me.accountId === after.me.accountId) {
        fail(`${action}: the console closed although the account is the same`);
      }
      if (after !== before && !delivered?.startsWith("me:") && !delivered?.startsWith("adminMe:")) {
        fail(`${action}: the can't-tell page came up without an answer to a question`);
      }
      // It names the account that the server last said is signed in.
      if (after !== before && after.me.accountId !== world.lastMe) {
        fail(`${action}: can't tell about ${after.me.accountId}, but the server last said ${world.lastMe ?? "nobody"}`);
      }
    }
    // Rule 4: after signing out here, the only change left is to the login page.
    if (lockedOut) {
      if (after !== before && after.status !== "anonymous") fail(`${action}: changed to ${show(after)} after signing out here`);
      if (after.status === "anonymous" && after.expired) fail(`${action}: a sign-out shown as an ended session`);
    }
    if (after.status !== "loading") leftLoading = true;
    else if (leftLoading) fail(`${action}: back to loading`);
    if (after.status === "admin") {
      const sameConsole = before.status === "admin" && before.me.accountId === after.me.accountId;
      if (sameConsole && after.shell !== before.shell) fail(`${action}: the same account got a new shell`);
      if (!sameConsole && after.shell <= topShell) fail(`${action}: a new console reuses shell ${after.shell}`);
      topShell = Math.max(topShell, after.shell);
      const account = after.me.accountId as Account;
      if (lastAccount !== null && lastAccount !== account) expectedSwitches += 1;
      lastAccount = account;
    }
    if (switches !== expectedSwitches) fail(`${action}: ${switches} account changes announced, expected ${expectedSwitches}`);
    // Rule 1: only the controller's own questions find that the session ended.
    // And only a 401: no answer at all says nothing.
    if (after !== before && after.status === "anonymous" && after.expired && delivered !== "adminMe:401" && delivered !== "me:401") {
      fail(`${action}: the session ended without an answer that says so`);
    }
    // Rule 3: nothing but the sign-in itself acts while it is on its way.
    if (signingIn && after !== signingIn.state) fail(`${action}: the state changed during a sign-in`);
    // One check at a time, next to at most one sign-in or first load.
    const live = world.requests.filter(
      (request) => !request.aborted && !request.dead && (request.name === "me" || request.name === "adminMe"),
    );
    if (live.length > 2) fail(`${action}: ${live.length} questions on their way at once`);
  };

  const signIn = (account: Account, password: string) => {
    const started = { state: session.getState() };
    signingIn = started;
    signIns += 1;
    session.signIn(account, password).then(
      () => {
        signingIn = null;
        if (stopped) return;
        const after = session.getState();
        if (after.status === "anonymous" || after.status === "loading") fail(`a sign-in resolved on ${show(after)}`);
        lockedOut = false;
      },
      () => {
        signingIn = null;
        if (!stopped && session.getState() !== started.state) fail(`a failed sign-in changed the state to ${show(session.getState())}`);
      },
    )
      // `fail` recorded it; the run stops at the next step.
      .catch(() => {});
  };

  const pageRequest = (shell: number): PageRequest => {
    const cookie = world.jar;
    let status: 200 | 401 | 403 | null = null;
    const page: PageRequest = {
      shell,
      name: `page request of shell ${shell}`,
      processed: false,
      process: () => {
        page.processed = true;
        status = rng.chance(0.05) ? null : world.pageAnswer(cookie);
      },
      deliver: () => {
        const now = session.getState();
        const current = now.status === "admin" && now.shell === shell;
        const requests = world.requests.length;
        if (current && (status === 401 || status === 403)) triggers += 1;
        if (status === 401) session.expire(shell);
        if (status === 403) session.recheck(shell);
        // Rule 5: the answer of an older shell changes and starts nothing.
        if (!current && (session.getState() !== now || world.requests.length !== requests)) {
          fail(`an answer (${status}) for shell ${shell} acted on ${show(now)}`);
        }
        // While signing out, a 401 takes the console away at once.
        if (current && status === 401 && signingOut > 0 && !stopped && session.getState().status !== "anonymous") {
          fail("a 401 during a sign-out left the console");
        }
      },
    };
    return page;
  };

  let stop = session.start();
  if (rng.chance(0.5)) {
    // React's StrictMode mounts, unmounts and mounts again: the first load is for nobody.
    stop();
    for (const request of world.requests) request.dead = true;
    stop = session.start();
  }
  await settle();

  const take = <T>(list: T[], item: T) => list.splice(list.indexOf(item), 1);
  const stopAt = rng.chance(0.05) ? Math.floor(steps / 2) : -1;
  // How likely an answer moves on rather than something new happening: some
  // runs are chaos, in others the longer exchanges get to finish.
  const pace = rng.pick([1, 2, 6, 15]);

  for (let step = 0; step < steps; step += 1) {
    if (step === stopAt) {
      // The gate unmounts: the user can do nothing more here.
      stop();
      stopped = session.getState();
      sentAtStop = totalSent();
    }
    const before = session.getState();
    const actions: [string, () => string | null | void][] = [];
    const waiting = world.requests.filter((request) => !request.processed);
    const answered = world.requests.filter((request) => request.processed);
    if (waiting.length) {
      const request = rng.pick(waiting);
      for (let weight = 0; weight < pace; weight += 1) actions.push([`server gets ${request.name}`, request.process]);
    }
    if (answered.length) {
      const request = rng.pick(answered);
      const act = () => {
        take(world.requests, request);
        const sent = totalSent();
        request.deliver();
        if (request.dead) dead = { state: before, sent };
        return request.aborted ? null : `${request.name}:${request.outcome}`;
      };
      for (let weight = 0; weight < pace; weight += 1) actions.push([`tab gets ${request.name}`, act]);
    }
    const pagesWaiting = pages.filter((page) => !page.processed);
    const pagesAnswered = pages.filter((page) => page.processed);
    if (pagesWaiting.length) {
      const page = rng.pick(pagesWaiting);
      actions.push([`server gets ${page.name}`, page.process]);
    }
    if (pagesAnswered.length) {
      const page = rng.pick(pagesAnswered);
      actions.push([
        `tab gets ${page.name}`,
        () => {
          take(pages, page);
          page.deliver();
        },
      ]);
    }
    const other = rng.pick(NAMES);
    actions.push([
      `another tab signs in as ${other}`,
      () => {
        world.jar = world.open(other);
      },
    ]);
    actions.push([
      "another tab signs out",
      () => {
        if (world.jar !== null) world.sessions.delete(world.jar);
        world.jar = null;
      },
    ]);
    const changed = rng.pick(["A", "B", "U"] as const);
    actions.push([
      `the role of ${changed} changes`,
      () => {
        world.admin[changed] = !world.admin[changed];
      },
    ]);
    actions.push([
      "the session ends on the server",
      () => {
        if (world.jar !== null) world.sessions.delete(world.jar);
      },
    ]);
    if (!stopped) {
      for (let weight = 0; weight < 2; weight += 1) {
        actions.push([
          "the user returns to the tab",
          () => {
            triggers += 1;
            session.tabReturned();
          },
        ]);
      }
      if (before.status === "anonymous" && !signingIn) {
        const account = rng.pick(NAMES);
        const password = rng.chance(0.8) ? "right" : "wrong";
        actions.push([`the user signs in as ${account} (${password})`, () => signIn(account, password)]);
      }
      if (before.status === "unreachable") {
        actions.push([
          "the user tries again",
          () => {
            triggers += 1;
            void session.retry();
          },
        ]);
      }
      if (before.status === "admin" || before.status === "forbidden" || before.status === "unreachable") {
        actions.push([
          "the user signs out",
          () => {
            lockedOut = true;
            signingOut += 1;
            void session.signOut().then(() => (signingOut -= 1));
          },
        ]);
      }
      if (before.status === "admin") {
        const shell = before.shell;
        actions.push(["a page sends a request", () => void pages.push(pageRequest(shell))]);
      }
    }
    const [name, act] = rng.pick(actions);
    dead = null;
    const delivered = act() ?? null;
    await settle();
    const old = deadAnswer();
    if (old && (session.getState() !== old.state || totalSent() !== old.sent)) {
      fail(`${name}: an answer from before the restart acted`);
    }
    check(before, name, delivered);
  }

  // Then the network works, and the user comes back to the tab once, with
  // whatever is still on its way. When all of it has arrived, the tab must
  // show what the cookie says.
  world.unreliable = false;
  world.proxy = false;
  if (!stopped) {
    triggers += 1;
    session.tabReturned();
    await settle();
  }
  for (let guard = 0; world.requests.length || pages.length; guard += 1) {
    if (guard > 500) fail("requests never stop");
    const before = session.getState();
    const request = world.requests.shift();
    let delivered: string | null = null;
    if (request) {
      if (!request.processed) request.process();
      request.deliver();
      delivered = request.aborted ? null : `${request.name}:${request.outcome}`;
    } else {
      const page = pages.shift()!;
      if (!page.processed) page.process();
      page.deliver();
    }
    await settle();
    check(before, `then ${request?.name ?? "a page answer"} arrives`, delivered);
  }
  if (signingIn) fail("a sign-in never settled");
  if (signingOut) fail("a sign-out never settled");
  if (stopped) return;

  const end = session.getState();
  const account = world.account();
  const expected = lockedOut || !account ? "anonymous" : world.admin[account] ? `admin(${account})` : `forbidden(${account})`;
  const got = end.status === "anonymous" || end.status === "loading" ? end.status : `${end.status}(${end.me.accountId})`;
  if (got !== expected) fail(`settled on ${show(end)}, expected ${expected}`);
  // No request storm: each reason to ask costs at most one round of questions.
  const budget = 4 * (triggers + signIns + 1);
  if (asked() > budget) fail(`${asked()} questions for ${triggers} reasons to ask and ${signIns} sign-ins`);
}

describe("session controller, random runs", () => {
  it("keeps its rules whatever order the answers arrive in", async () => {
    for (let seed = 1; seed <= 3000; seed += 1) await run(seed, 60);
  }, 120_000);

  it("keeps its rules in long runs", async () => {
    for (let seed = 5000; seed < 5300; seed += 1) await run(seed, 400);
  }, 120_000);
});

/** One tab against a reliable server, with each answer delivered by hand. */
function tab(signedInAs: Account | null = null) {
  const world = new World(random(1), false);
  world.unreliable = false;
  if (signedInAs) world.jar = world.open(signedInAs);
  const session = new SessionController(world.api);
  const waiting = (name: string) => world.requests.filter((request) => request.name === name && !request.aborted);
  const take = (name: string) => {
    const request = waiting(name)[0];
    if (!request) throw new Error(`no ${name} request is waiting`);
    world.requests.splice(world.requests.indexOf(request), 1);
    return request;
  };
  /** The server answers the oldest `name` request and the tab gets the answer. */
  const answer = async (name: string) => {
    const request = take(name);
    request.process();
    request.deliver();
    await flush();
  };
  /** The oldest `name` request never gets an answer. */
  const lose = async (name: string) => {
    take(name).deliver();
    await flush();
  };
  const shell = () => {
    const state = session.getState();
    if (state.status !== "admin") throw new Error(`no console: ${show(state)}`);
    return state.shell;
  };
  return { world, session, waiting, answer, lose, shell, state: () => show(session.getState()) };
}

describe("session controller", () => {
  it("asks again after a failed sign-in dropped the answer of a check", async () => {
    const { world, session, waiting, answer, state } = tab();
    session.start();
    await answer("adminMe");
    expect(state()).toBe("anonymous(plain)");
    world.jar = world.open("B");
    session.tabReturned();
    const failed = session.signIn("A", "wrong").catch((error: unknown) => error);
    await flush();
    await answer("adminMe");
    expect(state()).toBe("anonymous(plain)");
    await answer("login");
    expect(await failed).toBeInstanceOf(ProblemError);
    expect(waiting("adminMe")).toHaveLength(1);
    await answer("adminMe");
    expect(state()).toBe("admin(B#1)");
  });

  it("asks nothing more after a sign-in once the checks asked for earlier are done", async () => {
    const { session, answer, waiting, state } = tab();
    session.start();
    // A return to the tab during the first load: one check after it.
    session.tabReturned();
    await answer("adminMe");
    await answer("adminMe");
    expect(state()).toBe("anonymous(plain)");
    const signedIn = session.signIn("B", "right");
    await flush();
    await answer("login");
    await answer("adminMe");
    await signedIn;
    expect(state()).toBe("admin(B#1)");
    expect(waiting("adminMe")).toHaveLength(0);
    expect(waiting("me")).toHaveLength(0);
  });

  it("changes nothing when a check gets no answer", async () => {
    const { session, lose, answer, state } = tab("A");
    session.start();
    await answer("adminMe");
    session.tabReturned();
    await lose("adminMe");
    expect(state()).toBe("admin(A#1)");
  });

  it("shows no access when the role of the admin on screen is revoked", async () => {
    const { world, session, answer, state } = tab("B");
    session.start();
    await answer("adminMe");
    world.admin.B = false;
    session.tabReturned();
    await answer("adminMe");
    await answer("me");
    expect(state()).toBe("forbidden(B)");
  });

  it("keeps the console when something else refuses an admin who still has the role", async () => {
    const { world, session, answer, state, waiting } = tab("B");
    session.start();
    await answer("adminMe");
    // A proxy refuses twice, and `me` calls the account an admin both times.
    world.refusals = 2;
    session.tabReturned();
    for (const name of ["adminMe", "me", "adminMe", "me"]) await answer(name);
    expect(waiting("adminMe")).toHaveLength(0);
    expect(waiting("me")).toHaveLength(0);
    expect(state()).toBe("admin(B#1)");
  });

  it("closes the console when the cookie is another account's and its role can't be read", async () => {
    const { world, session, answer, lose, state } = tab("A");
    session.start();
    await answer("adminMe");
    world.jar = world.open("B");
    // A proxy refuses once; `me` says B is signed in; the second try gets no answer.
    world.refusals = 1;
    session.tabReturned();
    await answer("adminMe");
    await answer("me");
    await lose("adminMe");
    expect(state()).toBe("unreachable(B)");
    // Trying again asks once more.
    session.tabReturned();
    await answer("adminMe");
    expect(state()).toBe("admin(B#2)");
  });

  it("can't tell, instead of no access, when something else refuses another admin twice", async () => {
    const { world, session, answer, state, waiting } = tab("A");
    session.start();
    await answer("adminMe");
    // Another tab signs in as B, an admin, and a proxy refuses the admin API twice.
    world.jar = world.open("B");
    world.refusals = 2;
    session.tabReturned();
    for (const name of ["adminMe", "me", "adminMe", "me"]) await answer(name);
    expect(waiting("adminMe")).toHaveLength(0);
    expect(state()).toBe("unreachable(B)");
    const tried = session.retry();
    await answer("adminMe");
    await tried;
    expect(state()).toBe("admin(B#2)");
  });

  it("can't tell, instead of no access, when the first load is refused twice for an admin", async () => {
    const { world, session, answer, state } = tab("B");
    world.refusals = 2;
    session.start();
    for (const name of ["adminMe", "me", "adminMe", "me"]) await answer(name);
    expect(state()).toBe("unreachable(B)");
  });

  it("takes two refusals as an older server's word that the account is no admin", async () => {
    const { world, session, answer, state } = tab("B");
    world.old = true;
    world.refusals = 2;
    session.start();
    for (const name of ["adminMe", "me", "adminMe", "me"]) await answer(name);
    expect(state()).toBe("forbidden(B)");
  });

  it("leaves the no-access page when the server now calls the account an admin and something else refuses", async () => {
    const { world, session, answer, state } = tab("U");
    session.start();
    await answer("adminMe");
    await answer("me");
    expect(state()).toBe("forbidden(U)");
    world.admin.U = true;
    world.refusals = 2;
    session.tabReturned();
    for (const name of ["adminMe", "me", "adminMe", "me"]) await answer(name);
    expect(state()).toBe("unreachable(U)");
  });

  it("keeps the no-access page when the role of the same account can't be read", async () => {
    const { world, session, answer, lose, state } = tab("U");
    world.old = true;
    session.start();
    for (const name of ["adminMe", "me", "adminMe", "me"]) await answer(name);
    expect(state()).toBe("forbidden(U)");
    session.tabReturned();
    await answer("adminMe");
    await answer("me");
    await lose("adminMe");
    expect(state()).toBe("forbidden(U)");
  });

  it("ends a sign-in on the can't-tell page when the server accepts it and doesn't say what the account may do", async () => {
    const { world, session, answer, lose, state } = tab("A");
    session.start();
    await answer("adminMe");
    void session.signOut();
    await answer("logout");
    world.refusals = 1;
    const signedIn = session.signIn("B", "right");
    await flush();
    for (const name of ["login", "adminMe", "me"]) await answer(name);
    await lose("adminMe");
    await signedIn;
    expect(state()).toBe("unreachable(B)");
    // The sign-in was not reported as failed, so the next answer may open the console.
    session.tabReturned();
    await answer("adminMe");
    expect(state()).toBe("admin(B#2)");
  });

  it("moves the can't-tell page to the account that the server says is signed in now", async () => {
    const { world, session, answer, lose, state } = tab("B");
    world.refusals = 1;
    session.start();
    await answer("adminMe");
    await answer("me");
    await lose("adminMe");
    expect(state()).toBe("unreachable(B)");
    world.jar = world.open("A");
    world.refusals = 1;
    session.tabReturned();
    await answer("adminMe");
    await answer("me");
    await lose("adminMe");
    expect(state()).toBe("unreachable(A)");
  });

  it("can't tell from the login page either, once the server says who is signed in", async () => {
    const { world, session, answer, lose, state } = tab();
    session.start();
    await answer("adminMe");
    expect(state()).toBe("anonymous(plain)");
    world.jar = world.open("B");
    world.refusals = 1;
    session.tabReturned();
    await answer("adminMe");
    await answer("me");
    await lose("adminMe");
    expect(state()).toBe("unreachable(B)");
  });

  it("keeps the console when the account is the same and its role can't be read", async () => {
    const { world, session, answer, lose, state } = tab("A");
    session.start();
    await answer("adminMe");
    world.refusals = 1;
    session.tabReturned();
    await answer("adminMe");
    await answer("me");
    await lose("adminMe");
    expect(state()).toBe("admin(A#1)");
  });

  it("asks the admin API again when an older server doesn't say whether the account is an admin", async () => {
    const { world, session, answer, state } = tab("U");
    world.old = true;
    session.start();
    // Refused for U; then another tab signs in as B before the tab asks who that was.
    world.requests[0]!.process();
    world.jar = world.open("B");
    await answer("adminMe");
    await answer("me");
    await answer("adminMe");
    expect(state()).toBe("admin(B#1)");
  });

  it("stays signed out when a sign-in after a sign-out fails halfway", async () => {
    const { session, answer, lose, state, waiting } = tab("A");
    session.start();
    await answer("adminMe");
    void session.signOut();
    await lose("logout");
    expect(state()).toBe("anonymous(plain)");
    // The password is right, and then the role can't be read.
    const failed = session.signIn("A", "right").catch((error: unknown) => error);
    await flush();
    await answer("login");
    await lose("adminMe");
    expect(await failed).toBeInstanceOf(NetworkError);
    expect(state()).toBe("anonymous(plain)");
    // The cookie is valid, but the sign-in was reported as failed: nothing may use it.
    session.tabReturned();
    await flush();
    expect(waiting("adminMe")).toHaveLength(0);
    expect(state()).toBe("anonymous(plain)");
  });

  it("waits for the logout request before it sends a sign-in", async () => {
    const { world, session, answer, shell, state, waiting } = tab("A");
    session.start();
    await answer("adminMe");
    void session.signOut();
    // The server ended the session, and a page learns it before the logout answer arrives.
    world.requests[0]!.process();
    expect(session.expire(shell())).toBe(true);
    const signedIn = session.signIn("B", "right");
    await flush();
    expect(waiting("login")).toHaveLength(0);
    await answer("logout");
    expect(waiting("login")).toHaveLength(1);
    await answer("login");
    await answer("adminMe");
    await signedIn;
    expect(state()).toBe("admin(B#2)");
    // The logout answer cleared the old cookie before the new one was set.
    expect(world.account()).toBe("B");
  });

  it("leaves the unreachable page for whatever the next answer says", async () => {
    const { world, session, answer, lose, state } = tab("A");
    session.start();
    await answer("adminMe");
    world.jar = world.open("U");
    world.admin.U = true;
    world.refusals = 1;
    session.tabReturned();
    await answer("adminMe");
    await answer("me");
    await lose("adminMe");
    expect(state()).toBe("unreachable(U)");
    // By now U has no admin role: trying again shows no access.
    world.admin.U = false;
    const tried = session.retry();
    await answer("adminMe");
    await answer("me");
    await tried;
    expect(state()).toBe("forbidden(U)");
  });

  it("closes the no-access page too when another account is signed in and its role can't be read", async () => {
    const { world, session, answer, lose, state } = tab("U");
    session.start();
    await answer("adminMe");
    await answer("me");
    expect(state()).toBe("forbidden(U)");
    world.jar = world.open("B");
    world.refusals = 1;
    session.tabReturned();
    await answer("adminMe");
    await answer("me");
    await lose("adminMe");
    expect(state()).toBe("unreachable(B)");
  });

  it("can't tell when the first load can't read the role of the account it saw", async () => {
    const { world, session, answer, lose, state } = tab("B");
    world.refusals = 1;
    session.start();
    await answer("adminMe");
    await answer("me");
    await lose("adminMe");
    expect(state()).toBe("unreachable(B)");
  });

  it("shows the login page when the first load gets no answer at all", async () => {
    const { session, lose, state } = tab("B");
    session.start();
    await lose("adminMe");
    expect(state()).toBe("anonymous(plain)");
  });

  it("tells when a retry is done, whatever the server said", async () => {
    const { session, answer, lose, state } = tab("A");
    session.start();
    await answer("adminMe");
    let done = false;
    void session.retry().then(() => (done = true));
    await flush();
    expect(done).toBe(false);
    await lose("adminMe");
    expect(done).toBe(true);
    expect(state()).toBe("admin(A#1)");
  });

  it("sends a logout request for every sign-out, one at a time", async () => {
    const { world, session, answer, state, waiting } = tab("A");
    session.start();
    await answer("adminMe");
    void session.signOut();
    // A second click while the first request is on its way sends nothing more.
    void session.signOut();
    await flush();
    expect(waiting("logout")).toHaveLength(1);
    await answer("logout");
    expect(state()).toBe("anonymous(plain)");
    const signedIn = session.signIn("B", "right");
    await flush();
    await answer("login");
    await answer("adminMe");
    await signedIn;
    void session.signOut();
    await flush();
    expect(waiting("logout")).toHaveLength(1);
    await answer("logout");
    expect(state()).toBe("anonymous(plain)");
    expect(world.account()).toBeNull();
  });

  it("sends no sign-in after stopping, even one that was waiting for a logout", async () => {
    const { session, answer, shell, waiting } = tab("A");
    const stop = session.start();
    await answer("adminMe");
    void session.signOut();
    session.expire(shell());
    void session.signIn("B", "right");
    await flush();
    stop();
    await answer("logout");
    expect(waiting("login")).toHaveLength(0);
  });

  it("takes the console away at once for a 401 while signing out, and says so", async () => {
    const { session, answer, shell, state, waiting } = tab("A");
    session.start();
    await answer("adminMe");
    const current = shell();
    // Not signing out: the 401 is a reason to ask, and the page shows its failure.
    expect(session.expire(current)).toBe(false);
    expect(waiting("adminMe")).toHaveLength(1);
    await answer("adminMe");
    expect(state()).toBe("admin(A#1)");
    void session.signOut();
    expect(session.expire(current)).toBe(true);
    expect(state()).toBe("anonymous(plain)");
  });

  it("changes nothing after stopping, not even for a 401 during a sign-out", async () => {
    const { session, answer, shell, state } = tab("A");
    const stop = session.start();
    await answer("adminMe");
    const current = shell();
    void session.signOut();
    stop();
    expect(session.expire(current)).toBe(false);
    await answer("logout");
    expect(state()).toBe("admin(A#1)");
  });
});
