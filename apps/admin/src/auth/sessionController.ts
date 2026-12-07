import { isAuthRequired, ProblemError, type Me } from "@rustpost/jmap-client";
import type { AdminMe } from "../api/types.ts";

export type SessionState =
  | { status: "loading" }
  | { status: "anonymous"; expired: boolean }
  | { status: "forbidden"; me: Me }
  | { status: "retry" }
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
  /** Aborting it must also keep its answer from clearing the cookie. */
  logout(signal: AbortSignal): Promise<void>;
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
  /** No answer (network, server error), or one that is no longer wanted. */
  | { is: "unknown"; error: unknown; accountId?: string };

/**
 * Decides what the admin console shows: the loading page, the login page,
 * the no-access page, a retry prompt or the console of one admin account.
 *
 * The session cookie is shared by every tab, so the answer can change behind
 * this tab's back, and several requests about it can be on their way at once.
 * Five rules keep their answers from crossing:
 *
 * 1. Only the controller's own questions (`adminMe`, `me`) and the user's
 *    actions here decide the state. A 401 or 403 of a page is a reason to
 *    ask, never an answer: it may be older than what is on screen.
 * 2. Everything that decides the state advances `#epoch`. A flow remembers
 *    the epoch it started in and drops its answer if the epoch moved on.
 * 3. What the user does here (sign in, sign out) wins over what a check
 *    observes. It advances the epoch when it starts, so answers on their way
 *    are dropped, and no check starts until it is done. A check asked for
 *    during a sign-in or the first load runs right after it.
 * 4. After signing out here, only signing in here opens the console again.
 *    If the logout request failed, the cookie may still be valid, and nothing
 *    else (returning to the tab, a late 401 or 403) may use it.
 * 5. The console's requests carry the number of the shell that sent them. An
 *    answer for an older shell is no reason to ask anything.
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
  #logout: AbortController | null = null;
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
   * state then stays as it was.
   */
  async signIn(username: string, password: string): Promise<void> {
    const mine = this.#act("in");
    // The answer of an earlier sign-out would clear the cookie of this sign-in.
    this.#logout?.abort();
    try {
      await this.#api.login(username, password);
      if (this.#epoch !== mine) return;
      const answer = await this.#ask(() => this.#epoch !== mine);
      if (this.#epoch !== mine) return;
      if (answer.is === "nobody" || answer.is === "unknown") throw answer.error;
      this.#following = true;
      if (answer.is === "admin") this.#set(this.#admin(answer.me));
      else this.#set({ status: "forbidden", me: answer.me });
    } finally {
      this.#done(mine);
    }
  }

  /** Signs out here. The login page shows when the request is done, or sooner if the session is gone. */
  async signOut(): Promise<void> {
    const mine = this.#act("out");
    this.#following = false;
    // One logout request at a time: a sign-in can then cancel all of them.
    this.#logout?.abort();
    const logout = new AbortController();
    this.#logout = logout;
    try {
      await this.#api.logout(logout.signal);
    } catch {
      // The user is out of this tab either way (rule 4).
    } finally {
      if (this.#logout === logout) this.#logout = null;
      if (this.#epoch === mine) this.#set({ status: "anonymous", expired: false });
      this.#done(mine);
    }
  }

  /**
   * A request of shell `shell` answered 401 or `auth.required`. Returns whether the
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

  /** Try again after dropping a shell whose account changed. */
  readonly retry = (): void => {
    if (this.#state.status === "retry") this.#check();
  };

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
   * Asks the server who the cookie belongs to: the admin API first, and when
   * it refuses, whom it refused (the cookie may not be the one this tab last
   * saw). Stops asking once `stale` says the answer is not wanted.
   */
  async #ask(stale: () => boolean): Promise<Answer> {
    const unwanted: Answer = { is: "unknown", error: null };
    let accountId: string | undefined;
    const failed = (error: unknown): Answer =>
      isSignedOut(error) ? { is: "nobody", error } : { is: "unknown", error, accountId };
    for (let round = 1; ; round += 1) {
      try {
        return { is: "admin", me: await this.#api.adminMe() };
      } catch (error) {
        if (!isForbidden(error)) return failed(error);
      }
      if (stale()) return unwanted;
      let me: Me;
      try {
        me = await this.#api.me();
      } catch (error) {
        return failed(error);
      }
      // Unless the server confirms there is no admin role, the refusal may
      // be for an earlier cookie or from a proxy. Ask once more to tell.
      if (me.admin === false || round === 2) return { is: "forbidden", me };
      accountId = me.accountId;
      if (stale()) return unwanted;
    }
  }

  async #load(): Promise<void> {
    const mine = this.#epoch;
    const answer = await this.#ask(() => this.#epoch !== mine);
    if (this.#epoch !== mine) return;
    if (answer.is === "admin") this.#set(this.#admin(answer.me));
    else if (answer.is === "forbidden") this.#set({ status: "forbidden", me: answer.me });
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
    void (async () => {
      try {
        do {
          this.#again = false;
          await this.#checkOnce();
        } while (this.#again && !this.#stopped);
      } finally {
        this.#checking = false;
      }
    })();
  }

  /** Follows the server's answer. An inconclusive check only retires a shell if the account changed. */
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
      // The same admin account, which the server still says is an admin: the
      // 403 came from somewhere else (a proxy or a firewall). Stay.
      if (now.status === "admin" && now.me.accountId === answer.me.accountId && answer.me.admin === true) return;
      if (now.status === "forbidden" && now.me.accountId === answer.me.accountId) return;
      this.#set({ status: "forbidden", me: answer.me });
    } else if (now.status === "admin" && answer.accountId !== undefined && answer.accountId !== now.me.accountId) {
      this.#set({ status: "retry" });
    }
  }
}
