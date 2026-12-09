import { isAuthRequired, ProblemError, type Me } from "@rustpost/jmap-client";
import type { AdminMe } from "../api/types.ts";

export type SessionState =
  | { status: "loading" }
  | { status: "anonymous"; expired: boolean }
  | { status: "forbidden"; me: Me }
  /** `me` is signed in, and the server didn't say what it may do here (rule 6). */
  | { status: "unreachable"; me: Me }
  /** `shell` numbers the console this state shows; it changes with the account. */
  | { status: "admin"; me: AdminMe; shell: number };

/**
 * The four requests that say or change who is signed in. Each must settle:
 * give them a time limit.
 */
export interface SessionApi {
  me(): Promise<Me>;
  adminMe(): Promise<AdminMe>;
  login(username: string, password: string): Promise<Me>;
  logout(): Promise<void>;
}

export interface SessionOptions {
  /**
   * Called right before the state shows the console of another admin account
   * than the last one shown, so it can start on a page that account can see.
   */
  onAccountChange?: () => void;
}

export function isForbidden(error: unknown): boolean {
  return error instanceof ProblemError && (error.code === "admin.forbidden" || error.status === 403);
}

/** A 401, whatever its problem code: a proxy may answer it too. */
export function isSignedOut(error: unknown): boolean {
  return isAuthRequired(error) || (error instanceof ProblemError && error.status === 401);
}

function sameAdmin(a: AdminMe, b: AdminMe): boolean {
  return (
    a.accountId === b.accountId &&
    a.username === b.username &&
    a.displayName === b.displayName &&
    JSON.stringify(a.grants) === JSON.stringify(b.grants)
  );
}

/** What the server says about the cookie. */
type Answer =
  | { is: "admin"; me: AdminMe }
  /** Signed in, and the admin API refused the account. */
  | { is: "forbidden"; me: Me }
  | { is: "nobody"; error: unknown }
  /**
   * Nothing about the role: no answer (network, server error), a refusal that
   * the server contradicts, or an answer that is no longer wanted. `seen` is
   * the account the cookie belonged to, if the server got to say.
   */
  | { is: "unknown"; error: unknown; seen?: Me };

/**
 * Decides what the admin console shows: the loading page, the login page,
 * the no-access page or the console of one admin account.
 *
 * The session cookie is shared by every tab, so the answer can change behind
 * this tab's back, and several requests about it can be on their way at once.
 * Six rules keep their answers from crossing:
 *
 * 1. Only the controller's own questions (`adminMe`, `me`) and the user's
 *    actions here decide the state. A 401 or 403 of a page is a reason to
 *    ask, never an answer: it may be older than what is on screen.
 * 2. Everything that decides the state advances `#epoch`. A flow remembers
 *    the epoch it started in and drops its answer if the epoch moved on.
 * 3. What the user does here (sign in, sign out) wins over what a check
 *    observes. It advances the epoch when it starts, so answers on their way
 *    are dropped, and no check starts until it is done. A check asked for
 *    during a sign-in or the first load runs right after it. A sign-in waits
 *    for a logout request that is still on its way: its answer clears the
 *    cookie, whichever cookie that is by then.
 * 4. After signing out here, only a sign-in here that succeeds opens the
 *    console again. If the logout request failed, the cookie may still be
 *    valid, and nothing else (returning to the tab, a late 401 or 403, a
 *    sign-in that failed halfway) may use it.
 * 5. The console's requests carry the number of the shell that sent them. An
 *    answer for an older shell is no reason to ask anything.
 * 6. The no-access page takes the server's word that the account holds no
 *    admin role. The server can also say who is signed in without saying
 *    what they may do: the admin API gave no answer, or it refused an
 *    account that `me` calls an admin (so a proxy or a firewall refused, or
 *    the refusal was for an earlier cookie). Then the tab keeps what it
 *    shows only if that is about the same account and the server didn't
 *    contradict it. Otherwise it shows the "can't tell" page for that
 *    account, which offers to ask again: never the console or the no-access
 *    page of another account, and never "no admin role" for an admin.
 *
 * Known limit: an older server's `me` doesn't say whether the account is an
 * admin, so two refusals in a row count as its word. A proxy that refuses
 * twice, or another tab that changes the account during the check, can then
 * make the no-access page name an account that is an admin. The next check
 * puts it right.
 */
export class SessionController {
  readonly #api: SessionApi;
  readonly #options: SessionOptions;
  readonly #listeners = new Set<() => void>();
  #state: SessionState = { status: "loading" };
  #epoch = 0;
  /** The pending sign-in or sign-out, with the epoch it started in. */
  #action: { epoch: number; kind: "in" | "out" } | null = null;
  /** Whether checks may run: not after signing out here (rule 4). */
  #following = true;
  /** A check was asked for while it could not run (rule 3). */
  #wanted = false;
  #shell = 0;
  /** The account of the last console shown. */
  #account: string | null = null;
  #checking = false;
  #again = false;
  /** The checks that are running, until the last one is done. It never rejects. */
  #run: Promise<void> | null = null;
  /** The logout request on its way, if any. It never rejects. */
  #loggingOut: Promise<void> | null = null;
  #stopped = false;

  constructor(api: SessionApi, options: SessionOptions = {}) {
    this.#api = api;
    this.#options = options;
  }

  readonly getState = (): SessionState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Finds out who is signed in when the page loads. Returns how to stop. */
  start(): () => void {
    this.#stopped = false;
    if (this.#state.status === "loading") void this.#load();
    return () => {
      // Nothing may change the state after this, on its way or new.
      this.#stopped = true;
      this.#epoch += 1;
    };
  }

  /**
   * Signs in from the login page. Rejects with the failure to show there; the
   * state, and whether checks may run, then stay as they were. A sign-in that
   * the server accepted without saying what the account may do is done: the
   * "can't tell" page takes over (rule 6).
   */
  async signIn(username: string, password: string): Promise<void> {
    const mine = this.#act("in");
    try {
      await this.#loggingOut;
      if (this.#epoch !== mine) return;
      await this.#api.login(username, password);
      if (this.#epoch !== mine) return;
      const answer = await this.#ask(() => this.#epoch !== mine);
      if (this.#epoch !== mine) return;
      if (answer.is === "nobody") throw answer.error;
      const seen = answer.is === "unknown" ? answer.seen : undefined;
      if (answer.is === "unknown" && !seen) throw answer.error;
      this.#following = true;
      if (answer.is === "admin") this.#set(this.#admin(answer.me));
      else if (answer.is === "forbidden") this.#set({ status: "forbidden", me: answer.me });
      else if (seen) this.#unsure(seen);
    } finally {
      this.#done(mine);
    }
  }

  /** Signs out here. The login page shows when the request is done, or sooner if the session is gone. */
  async signOut(): Promise<void> {
    const mine = this.#act("out");
    this.#following = false;
    // One logout request at a time; a second click waits for the first.
    if (!this.#loggingOut) {
      const request = (async () => {
        try {
          await this.#api.logout();
        } catch {
          // The user is out of this tab either way (rule 4).
        }
      })();
      this.#loggingOut = request;
      void request.then(() => {
        if (this.#loggingOut === request) this.#loggingOut = null;
      });
    }
    await this.#loggingOut;
    if (this.#epoch === mine) this.#set({ status: "anonymous", expired: false });
    this.#done(mine);
  }

  /**
   * A request of shell `shell` answered `auth.required`. Returns whether the
   * console goes away right now, so the page need not show the failure.
   */
  expire(shell: number): boolean {
    if (!this.#isShell(shell)) return false;
    // While signing out the user wants to leave: the shell goes now instead
    // of when the logout request settles.
    if (this.#action?.kind === "out") {
      this.#set({ status: "anonymous", expired: false });
      return !this.#stopped;
    }
    this.#check();
    return false;
  }

  /**
   * A request of shell `shell` answered 403: another tab may have signed in
   * with another account.
   */
  recheck(shell: number): void {
    if (this.#isShell(shell)) this.#check();
  }

  /** The user came back to the tab, where another tab's change shows up. */
  tabReturned(): void {
    this.#check();
  }

  /** The user asked to try again. Resolves when the server was asked, whatever it said. */
  async retry(): Promise<void> {
    this.#check();
    await this.#run;
  }

  #isShell(shell: number): boolean {
    return this.#state.status === "admin" && this.#state.shell === shell;
  }

  /** Starts a user action (rule 3) and returns its epoch. */
  #act(kind: "in" | "out"): number {
    this.#epoch += 1;
    this.#action = { epoch: this.#epoch, kind };
    this.#again = false;
    // The action drops the answer of a check on its way. If a sign-in then
    // fails, nothing fresher replaces that answer, so ask again after it.
    if (kind === "in" && this.#checking) this.#wanted = true;
    return this.#epoch;
  }

  /** Ends the user action that started in epoch `mine`, unless a newer one replaced it. */
  #done(mine: number): void {
    if (this.#action?.epoch !== mine) return;
    this.#action = null;
    this.#runWanted();
  }

  #runWanted(): void {
    const wanted = this.#wanted;
    this.#wanted = false;
    if (wanted) this.#check();
  }

  #set(next: SessionState): void {
    this.#epoch += 1;
    if (this.#stopped || next === this.#state) return;
    if (next.status === "admin") {
      const changed = this.#account !== null && this.#account !== next.me.accountId;
      this.#account = next.me.accountId;
      if (changed) this.#options.onAccountChange?.();
    }
    this.#state = next;
    for (const listener of [...this.#listeners]) listener();
  }

  /** The state for admin `me`: the same shell while the account is the same. */
  #admin(me: AdminMe): SessionState {
    const now = this.#state;
    if (now.status === "admin" && now.me.accountId === me.accountId) {
      return sameAdmin(now.me, me) ? now : { status: "admin", me, shell: now.shell };
    }
    this.#shell += 1;
    return { status: "admin", me, shell: this.#shell };
  }

  /**
   * The server says `seen` is signed in, and not what it may do (rule 6).
   * What is on screen stays if it is about that account and the server
   * didn't contradict it; otherwise the "can't tell" page replaces it.
   */
  #unsure(seen: Me): void {
    const now = this.#state;
    const same =
      (now.status === "admin" || now.status === "forbidden" || now.status === "unreachable") &&
      now.me.accountId === seen.accountId;
    // The no-access page says the account is no admin, and the server now says it is.
    const contradicted = now.status === "forbidden" && seen.admin === true;
    if (same && !contradicted) return;
    this.#set({ status: "unreachable", me: seen });
  }

  /**
   * Asks the server who the cookie belongs to: the admin API first, and when
   * it refuses, whom it refused (the cookie may not be the one this tab last
   * saw). Stops asking once `stale` says the answer is not wanted.
   */
  async #ask(stale: () => boolean): Promise<Answer> {
    let seen: Me | undefined;
    const failed = (error: unknown): Answer => (isSignedOut(error) ? { is: "nobody", error } : { is: "unknown", error, seen });
    for (let round = 1; ; round += 1) {
      try {
        return { is: "admin", me: await this.#api.adminMe() };
      } catch (error) {
        if (!isForbidden(error)) return failed(error);
      }
      if (stale()) return { is: "unknown", error: null };
      try {
        seen = await this.#api.me();
      } catch (error) {
        return failed(error);
      }
      if (seen.admin === false) return { is: "forbidden", me: seen };
      // The server didn't say that the account is no admin, so the refusal
      // may have been for an earlier cookie, or come from a proxy. Ask once
      // more to tell. After two refusals, a server that calls the account an
      // admin contradicts them: that is no word about the role (rule 6). An
      // older server doesn't say either way, and the refusals stand.
      if (round === 2) return seen.admin === true ? { is: "unknown", error: null, seen } : { is: "forbidden", me: seen };
      if (stale()) return { is: "unknown", error: null };
    }
  }

  async #load(): Promise<void> {
    const mine = this.#epoch;
    const answer = await this.#ask(() => this.#epoch !== mine);
    if (this.#epoch !== mine) return;
    if (answer.is === "admin") this.#set(this.#admin(answer.me));
    else if (answer.is === "forbidden") this.#set({ status: "forbidden", me: answer.me });
    else if (answer.is === "unknown" && answer.seen) this.#unsure(answer.seen);
    // Not signed in, or the server can't be reached: the login page.
    else this.#set({ status: "anonymous", expired: false });
    this.#runWanted();
  }

  /** Runs one check at a time; a request during a run gets one more run after it. */
  #check(): void {
    if (this.#stopped) return;
    if (this.#state.status === "loading" || this.#action?.kind === "in") {
      this.#wanted = true;
      return;
    }
    if (!this.#following) return;
    if (this.#checking) {
      this.#again = true;
      return;
    }
    this.#checking = true;
    this.#run = (async () => {
      try {
        do {
          this.#again = false;
          await this.#checkOnce();
        } while (this.#again && !this.#stopped);
      } finally {
        this.#checking = false;
        this.#run = null;
      }
    })();
  }

  /** Asks the server who is signed in and follows the answer. No answer at all changes nothing. */
  async #checkOnce(): Promise<void> {
    const mine = this.#epoch;
    const answer = await this.#ask(() => this.#epoch !== mine);
    if (this.#epoch !== mine) return;
    const now = this.#state;
    if (answer.is === "admin") {
      this.#set(this.#admin(answer.me));
    } else if (answer.is === "nobody") {
      this.#set(now.status === "anonymous" ? now : { status: "anonymous", expired: true });
    } else if (answer.is === "forbidden") {
      if (now.status === "forbidden" && now.me.accountId === answer.me.accountId) return;
      this.#set({ status: "forbidden", me: answer.me });
    } else if (answer.seen) {
      this.#unsure(answer.seen);
    }
  }
}
