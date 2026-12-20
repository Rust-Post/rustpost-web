/**
 * Which page of the browser does a job that every open page would otherwise
 * repeat (watching for new mail), through a Web Lock: the page that holds it.
 * A page the user turns to takes it over (`claim` steals the lock), so the
 * page doing the job is the one the user looks at, or looked at last; the
 * others wait in line and one of them takes over when it goes away.
 *
 * Rules, checked by leadership.model.test.ts:
 *
 * 1. A page says it holds the lock only while the browser grants it the lock
 *    for the name it wants now. When another page steals it, the browser tells
 *    this one a moment later; until then both may say so (the browser's own
 *    delay, and nothing shorter is possible).
 * 2. A page that wants the lock and does not hold it is in line for it: when
 *    the holder lets go, some waiting page gets it.
 * 3. `claim` makes this page the holder, at once if the browser allows.
 * 4. `want(null)` and `stop` let go of the lock and leave the line.
 * 5. When the browser refuses a request (not a steal), the page asks no
 *    more: it does not wait, and a lock it held before stays held.
 */

export interface LockGrant {
  /** Resolves when the lock is released; rejects when it was taken from this page, or the wait was given up. */
  request(name: string, options: { steal?: boolean; signal?: AbortSignal }, callback: () => Promise<void> | void): Promise<unknown>;
}

export class Leadership {
  readonly #locks: LockGrant;
  #name: string | null = null;
  #held = false;
  /** Bumped by every request this page makes: an answer to an earlier one is stale. */
  #round = 0;
  /** The request whose grant this page holds, while it holds one. */
  #heldRound: number | null = null;
  #waiting: AbortController | null = null;
  #release: (() => void) | null = null;
  readonly #listeners = new Set<() => void>();

  constructor(locks: LockGrant) {
    this.#locks = locks;
  }

  /** Whether this page holds the lock it wants. */
  get held(): boolean {
    return this.#held;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The name of the lock this page holds, or null. */
  getHeldName = (): string | null => (this.#held ? this.#name : null);

  /** The lock this page wants, or null for none (rule 4). */
  want(name: string | null): void {
    if (name === this.#name) return;
    this.#letGo();
    this.#name = name;
    if (name !== null) this.#request(false);
  }

  /**
   * Takes the lock over now, if this page wants one (rule 3). Also when it
   * thinks it holds it: another page may have stolen it, and the browser has
   * not told this one yet.
   */
  claim(): void {
    if (this.#name === null) return;
    this.#request(true);
  }

  stop(): void {
    this.want(null);
  }

  #request(steal: boolean): void {
    const name = this.#name!;
    const round = ++this.#round;
    // A steal takes the lock from whoever holds it, this page too: the grant held before ends with it.
    const before = this.#heldRound;
    if (steal) this.#heldRound = null;
    // A wait in line before gives way to this request.
    this.#waiting?.abort();
    const waiting = steal ? null : new AbortController();
    this.#waiting = waiting;
    let release = () => {};
    const kept = new Promise<void>((resolve) => (release = resolve));
    this.#locks
      .request(name, steal ? { steal: true } : { signal: waiting!.signal }, () => {
        if (round !== this.#round) return;
        this.#heldRound = round;
        this.#release = release;
        this.#set(true);
        return kept;
      })
      .then(
        () => {},
        (error: unknown) => {
          const taken = error instanceof DOMException && error.name === "AbortError";
          // Refused: asking again would only be refused again, and a lock held before is still held (rule 5).
          if (!taken) {
            // The steal asked for last: the grant held before it still holds. (Refusals come at once, before any later request.)
            if (round === this.#round) this.#heldRound = before;
            return;
          }
          // Taken from this page: the lock it holds, or the one it just asked for and may not have heard of yet.
          // Any other AbortError is a wait this page gave up itself.
          if (round !== this.#heldRound && round !== this.#round) return;
          this.#heldRound = null;
          this.#release = null;
          this.#set(false);
          // Back in line (rule 2).
          this.#request(false);
        },
      );
  }

  #letGo(): void {
    this.#round++;
    this.#heldRound = null;
    this.#waiting?.abort();
    this.#waiting = null;
    this.#release?.();
    this.#release = null;
    this.#set(false);
  }

  #set(held: boolean): void {
    if (held === this.#held) return;
    this.#held = held;
    for (const listener of this.#listeners) listener();
  }
}
