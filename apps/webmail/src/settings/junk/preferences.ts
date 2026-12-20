import { ProblemError, type SpamPreferences } from "@rustpost/jmap-client";

/** The two requests of the page, as the controller sees them (SpamPreferencesApi, or a fake in tests). */
export interface PreferencesIo {
  get(signal: AbortSignal): Promise<SpamPreferences>;
  put(preferences: SpamPreferences, signal: AbortSignal): Promise<SpamPreferences>;
}

/** The clock the time limits run on; the model test drives its own. */
export interface Timers {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface PreferencesState {
  /**
   * `loading` until the first answer, `error` when it failed (retry() asks
   * again), `other` when an answer was another account's (another sign-in
   * replaced this one): nothing is shown or saved then.
   */
  load: "loading" | "ready" | "error" | "other";
  /** What the server holds, as last answered; null before the first answer. */
  saved: SpamPreferences | null;
  /** The user's choice not yet saved; null when they changed nothing. */
  draft: SpamPreferences | null;
  saving: boolean;
  /** The last save failed: the choice is still there to save again. */
  saveFailed: boolean;
  /** The last request's failure, for the page to end a lost session; null after a success. */
  error: unknown;
}

/** How a save ended: `saved` (and the choice it sent is what the server holds), `failed`, or `none` (nothing to save, or already saving). */
export type SaveOutcome = "saved" | "failed" | "none";

const LOADING = "loading";
const READY = "ready";
const ERROR = "error";
const OTHER = "other";
const SAVED = "saved";
const FAILED = "failed";
const NONE = "none";

/** Each request gives up after this long: a hung server must not leave "Saving…" forever. */
export const REQUEST_TIME_LIMIT_MS = 20_000;

export const samePreferences = (a: SpamPreferences | null, b: SpamPreferences | null) =>
  a === b || (a !== null && b !== null && a.sensitivity === b.sensitivity && a.quarantine === b.quarantine);

/** Whether the page has a choice the server does not hold (the settings sheet asks before leaving). */
export const isDirty = (state: PreferencesState) => state.draft !== null && !samePreferences(state.draft, state.saved);

/** What the form shows: the user's choice, else what the server holds. */
export const shownPreferences = (state: PreferencesState) => state.draft ?? state.saved;

/**
 * Load and save of Settings → Junk email.
 *
 * Rules:
 * 1. Only the user changes the choice on screen (change, discard). No answer
 *    replaces it; a save that succeeds clears it only if the user did not
 *    change it again while the save was on its way.
 * 2. A save that fails keeps the user's choice and says so; what the server
 *    holds (`saved`) stays what it last answered.
 * 3. The page never goes back to an older state of the server: a newer
 *    load or a save aborts the load on its way, whose answer no longer
 *    counts, and no load is sent while a save is on its way.
 * 4. One save at a time: save() while saving does nothing.
 * 5. Every request has a time limit, and dispose() aborts what is pending;
 *    after dispose() nothing changes.
 * 6. A failed load can be retried; the form is not shown until a load
 *    answered, so nothing is saved over values the user never saw.
 * 7. An answer for another account than the page's (another sign-in in
 *    this browser) is never shown, and after it nothing is saved.
 */
export class PreferencesController {
  readonly #io: PreferencesIo;
  readonly #timers: Timers;
  readonly #listeners = new Set<() => void>();
  #state: PreferencesState = { load: LOADING, saved: null, draft: null, saving: false, saveFailed: false, error: null };
  /** The signed-in account the page is for; null: not checked. */
  readonly #account: string | null;
  /** The load on its way; a newer load, a save or dispose() aborts it and makes its answer stale (rule 3). */
  #loading: AbortController | null = null;
  readonly #pending = new Set<AbortController>();
  #disposed = false;

  constructor(io: PreferencesIo, timers: Timers = globalThis, account: string | null = null) {
    this.#io = io;
    this.#timers = timers;
    this.#account = account;
  }

  /** Whether an answer belongs to another account than the page's (rule 7). */
  #foreign(answer: SpamPreferences): boolean {
    return this.#account !== null && answer.accountId !== undefined && answer.accountId !== this.#account;
  }

  getState = (): PreferencesState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Loads what the server holds (the first time, and to retry a failed load). */
  load(): void {
    if (this.#disposed || this.#state.saving || this.#state.load === OTHER) return;
    this.#loading?.abort();
    const current = new AbortController();
    this.#loading = current;
    if (this.#state.load === "error") this.#set({ load: LOADING });
    void this.#request(current, (signal) => this.#io.get(signal)).then(
      // A load that a newer one, a save or dispose() made stale was aborted: its answer does not come here.
      (answer) => {
        this.#loading = null;
        if (this.#foreign(answer)) this.#set({ load: OTHER, saved: null, draft: null, error: null });
        else this.#set({ load: READY, saved: answer, error: null });
      },
      (error: unknown) => {
        if (this.#loading !== current) return;
        this.#loading = null;
        // A failed reload keeps the form the user has; only a first load shows the error.
        this.#set(this.#state.saved === null ? { load: ERROR, error } : { error });
      },
    );
  }

  /** The user's choice. */
  change(preferences: SpamPreferences): void {
    if (this.#disposed) return;
    this.#set({ draft: { ...preferences }, saveFailed: false });
  }

  discard(): void {
    if (this.#disposed) return;
    this.#set({ draft: null, saveFailed: false });
  }

  /** Saves the user's choice. Resolves once the save is over; never rejects. */
  async save(): Promise<SaveOutcome> {
    const { draft, saving, load } = this.#state;
    if (this.#disposed || saving || load !== READY || draft === null) return NONE;
    const sent = draft;
    // A load sent before this save may answer with what the server held before it (rule 3).
    this.#loading?.abort();
    this.#loading = null;
    this.#set({ saving: true, saveFailed: false });
    try {
      // The account the page was loaded for: the server refuses the save
      // if another sign-in replaced it (rule 7).
      const account = this.#account ?? this.#state.saved?.accountId;
      const body = account === undefined ? sent : { ...sent, accountId: account };
      const answer = await this.#request(new AbortController(), (signal) => this.#io.put(body, signal));
      // dispose() aborts the save, so an answer never comes here after it.
      // The user may have changed the choice again meanwhile: that one stays to be saved (rule 1).
      if (this.#foreign(answer)) {
        this.#set({ saving: false, load: OTHER, saved: null, draft: null, error: null });
        return FAILED;
      }
      const keep = this.#state.draft !== null && !samePreferences(this.#state.draft, sent);
      this.#set({ saving: false, saved: answer, draft: keep ? this.#state.draft : null, error: null });
      return SAVED;
    } catch (error) {
      if (this.#disposed) return NONE;
      if (error instanceof ProblemError && error.code === "preferences.account_changed") {
        this.#set({ saving: false, load: OTHER, saved: null, draft: null, error: null });
        return FAILED;
      }
      this.#set({ saving: false, saveFailed: true, error });
      return FAILED;
    }
  }

  /** Aborts what is pending; the page is gone. */
  dispose(): void {
    this.#disposed = true;
    this.#loading = null;
    for (const controller of this.#pending) controller.abort();
    this.#pending.clear();
    this.#listeners.clear();
  }

  /** Runs one request with a time limit and a way to abort it (rule 5). */
  async #request<T>(controller: AbortController, send: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.#pending.add(controller);
    const timer = this.#timers.setTimeout(() => controller.abort(), REQUEST_TIME_LIMIT_MS);
    try {
      return await new Promise<T>((resolve, reject) => {
        // The answer of an aborted request does not count, even if the fetch ignores the signal.
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
        send(controller.signal).then(resolve, reject);
      });
    } finally {
      this.#timers.clearTimeout(timer);
      this.#pending.delete(controller);
    }
  }

  #set(patch: Partial<PreferencesState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }
}
