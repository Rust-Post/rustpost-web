import { isAuthRequired, type Me } from "@rustpost/jmap-client";
import type { Handoff } from "../settings/connected-apps/handoff.ts";

/**
 * Who is signed in, and the mailbox shell built for them: the state of
 * AuthGate (session.tsx), kept here with every decision about it and none of
 * the UI, so that the order of answers can be tested (controller.model.test.ts).
 *
 * The shell holds stores made for one account, so another account gets a new
 * shell, with an id of its own that AuthGate keys the shell by. A Connected
 * apps page that learns of another account from its list asks the session
 * again (`reload`) and gives it what the page that takes its place must know
 * (handoff.ts): the answer that names another account builds the new shell
 * and puts the handoff in it, in one state change. Nothing waits anywhere
 * before that answer, and nothing is left to clean up after it.
 *
 * The rules:
 *
 * 1. A handoff exists only in a shell built because a session read named
 *    another account than the shell on screen, and only the handoff given
 *    to that read. A page opened by navigation, in the shell before or in
 *    the same shell, never gets one.
 * 2. It is taken once (`Delivery.take`), by the first Connected apps page of
 *    that shell when it is put on screen; every later page of the shell
 *    starts with nothing. A render React throws away takes nothing, and a
 *    page mounted again (strict mode) keeps what it took.
 * 3. Nothing an abandoned or older operation does can remove or replace a
 *    handoff it did not create: a session read is answered only if its
 *    request was not given up, was asked by the shell that is the current
 *    one (`from`, when the caller belongs to a shell) in this session, and no
 *    read asked after it has been answered.
 * 4. A session that ends (sign-out, expiry) leaves no handoff for whoever
 *    signs in next: the handoff is part of the signed-in state, a new
 *    session builds its shell empty, and answers to what an ended session
 *    asked change nothing. A session ends for this from the sign-out click
 *    on, though its shell stays until the server answers: a read asked or
 *    answered in that wait builds nothing.
 * 5. The answer of a read asked later is never undone by one asked earlier
 *    (rule 3's last condition), and a sign-out answered after the session it
 *    ended was replaced leaves the new one alone. Nothing ends a session
 *    while its sign-out waits (rules 4, 8), but the click may come when the
 *    session has just ended, before React has taken the shell away.
 * 6. Whatever was kept for an account is forgotten before another account's
 *    shell is built, when someone signs in, and when the session ends: at
 *    the sign-out click and again when the server has answered it.
 * 7. A sign-out clicked again while the server has not answered the first
 *    is the same sign-out: it asks nothing more and waits for the same
 *    answer, and that answer ends the session.
 * 8. An auth.required answer to any other request than a session read is a
 *    reason to ask who is signed in, not a fact (`expire(from)`): the
 *    request may have been sent before a session read already used, or
 *    while a sign-out waits. It asks only for the shell whose request it
 *    answers, while that shell is the current one, so a request of a shell
 *    replaced since (a mail poll sent before another account's shell was
 *    built) or of a session that ended asks nothing. The session then ends
 *    only by that read, under rules 3 to 5.
 */
export interface SessionIO {
  /** Who is signed in now (auth.me). */
  me(signal?: AbortSignal): Promise<Me>;
  logout(): Promise<void>;
  /** Forgets what was kept for the account signed in until now: keys, decrypted mail, the JMAP session. */
  forgetAccount(): void;
  /** Called before a shell for another account starts: the link it opens (settingsHref). */
  openLink(back: string): void;
}

/** What waits for the first Connected apps page of one shell (rule 2). */
export class Delivery {
  #handoff: Handoff | null;

  constructor(handoff: Handoff) {
    this.#handoff = { ...handoff };
  }

  /** The handoff the first time, nothing after. */
  take(): Handoff | null {
    const handoff = this.#handoff;
    this.#handoff = null;
    return handoff;
  }
}

/** One mailbox shell: built for one account, with what waits for its first Connected apps page. */
export interface Shell {
  /** Never reused, so a shell built anew for the same account is still another shell. */
  readonly id: number;
  readonly handoff: Delivery | null;
}

export type SessionState = { status: "loading" } | { status: "anonymous"; expired: boolean } | { status: "signed-in"; me: Me; shell: Shell };

/** What a session read did: a shell was built for another account, the same account was confirmed, or the answer was not used (rule 3). */
export type Reloaded = "changed" | "same" | "stale";
const CHANGED: Reloaded = "changed";
const SAME: Reloaded = "same";
const STALE: Reloaded = "stale";

interface Ticket {
  readonly session: number;
  readonly shell: number;
  readonly asked: number;
}

export class SessionController {
  #io: SessionIO;
  #state: SessionState = { status: "loading" };
  #listeners = new Set<() => void>();
  /** Moves on whenever a session starts or ends: what was asked before belongs to another one. */
  #session = 0;
  #shells = 0;
  /** Session reads asked so far, and the last of them whose answer was used. */
  #asked = 0;
  #answered = 0;
  /** The session a sign-out is ending, while the server has not answered it. */
  #leaving: number | null = null;
  /** That sign-out, for a click on it again (rule 7). */
  #signingOut: Promise<void> | null = null;

  constructor(io: SessionIO) {
    this.#io = io;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): SessionState => this.#state;

  /**
   * The first read of the session, when the app starts. AuthGate asks once;
   * strict mode asks twice and gives the first one up, whose answer a slow
   * server can still give: an answer to a read given up is not used.
   */
  async load(signal: AbortSignal): Promise<void> {
    let me: Me;
    try {
      me = await this.#io.me(signal);
    } catch {
      if (!signal.aborted) this.#set({ status: "anonymous", expired: false });
      return;
    }
    if (!signal.aborted) this.signedIn(me);
  }

  signedIn(me: Me): void {
    this.#io.forgetAccount();
    this.#session++;
    this.#set({ status: "signed-in", me, shell: this.#shell(null) });
  }

  signOut(): Promise<void> {
    this.#io.forgetAccount();
    // Clicked again while the server has not answered: the same sign-out (rule 7).
    if (this.#signingOut && this.#leaving === this.#session) return this.#signingOut;
    // The shell stays until the server answers, but what it asked before is not for any session after this one.
    const session = ++this.#session;
    this.#leaving = session;
    const signingOut = (async () => {
      try {
        await this.#io.logout();
      } finally {
        // Not when the session ended otherwise meanwhile, or another one started (rule 5).
        if (session === this.#session) {
          // Again: until the answer the shell was still there with a cookie that worked.
          this.#io.forgetAccount();
          this.#set({ status: "anonymous", expired: false });
        }
      }
    })();
    this.#signingOut = signingOut;
    return signingOut;
  }

  /**
   * A request of `from` answered auth.required (rule 8): who is signed in is
   * asked again, for that shell, and the session ends if that read answers
   * auth.required too.
   */
  expire(from: Shell): void {
    // A shell that is not the current one, a session that ended or a sign-out that waits ask nothing (reload).
    void this.reload(undefined, undefined, undefined, from).catch(() => undefined);
  }

  /** A session read answered auth.required: what an older read asked is stale already, as the state is no longer signed in. */
  #end(): void {
    this.#io.forgetAccount();
    this.#set({ status: "anonymous", expired: true });
  }

  /**
   * Asks the server who is signed in now: the cookie is shared by the tabs,
   * and another one may have signed in as someone else. Fails like `me`,
   * except that `auth.required` ends the session.
   *
   * "changed" when another account is signed in: the shell is built anew for
   * it, with `handoff` for its first Connected apps page, after `back` was
   * given to `openLink`. "stale" when the answer is not used (rule 3), which
   * is also the answer for a request given up through `signal`. `from` is
   * the shell of a caller that belongs to one: a shell that is no longer the
   * current one asks nothing.
   */
  async reload(signal?: AbortSignal, back?: string, handoff?: Handoff, from?: Shell): Promise<Reloaded> {
    const state = this.#state;
    if (state.status !== "signed-in" || this.#leaving === this.#session) return STALE;
    if (from !== undefined && from.id !== state.shell.id) return STALE;
    const ticket: Ticket = { session: this.#session, shell: state.shell.id, asked: ++this.#asked };
    let fresh: Me;
    try {
      fresh = await this.#io.me(signal);
    } catch (error) {
      if (!isAuthRequired(error)) throw error;
      if (!this.#current(ticket, signal)) return STALE;
      this.#end();
      return STALE;
    }
    const now = this.#current(ticket, signal);
    if (!now) return STALE;
    this.#answered = ticket.asked;
    if (fresh.accountId === now.me.accountId) {
      this.#set({ ...now, me: fresh });
      return SAME;
    }
    this.#io.forgetAccount();
    if (back !== undefined) this.#io.openLink(back);
    this.#set({ status: "signed-in", me: fresh, shell: this.#shell(handoff ?? null) });
    return CHANGED;
  }

  /** The signed-in state when the answer to `ticket` may still be used (rule 3), or null. */
  #current(ticket: Ticket, signal: AbortSignal | undefined): Extract<SessionState, { status: "signed-in" }> | null {
    const state = this.#state;
    if (signal?.aborted || ticket.session !== this.#session || state.status !== "signed-in") return null;
    if (state.shell.id !== ticket.shell || ticket.asked < this.#answered) return null;
    return state;
  }

  #shell(handoff: Handoff | null): Shell {
    return { id: ++this.#shells, handoff: handoff ? new Delivery(handoff) : null };
  }

  #set(state: SessionState): void {
    this.#state = state;
    for (const listener of [...this.#listeners]) listener();
  }
}
