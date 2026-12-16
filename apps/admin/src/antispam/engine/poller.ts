import { REALTIME, REQUEST_LIMIT_MS, type Timers } from "./settingsController.ts";

/** How often the console reads changing lists again; tests shorten them. */
export const POLLING = { jobsMs: 2000, modelMs: 3000, statsMs: 15_000 };

/**
 * Runs a task again and again while wanted, for lists that change on their
 * own (training jobs, statistics).
 *
 * Rules:
 *
 * 1. At most one run is in flight; the next starts `intervalMs` after the
 *    previous one ended.
 * 2. Nothing runs while the page is hidden or the poller is not wanted;
 *    becoming visible runs at once when the last run is older than the
 *    interval. A run asked for (`runNow`) is never lost: it starts at once,
 *    after the run in flight, or when the page is shown.
 * 3. Each run has a time limit; dispose aborts the run in flight, and after
 *    it nothing runs.
 */
export class Poller {
  readonly #task: (signal: AbortSignal) => Promise<void>;
  readonly #interval: number;
  readonly #timers: Timers;
  readonly #limit: number;
  readonly #now: () => number;
  #wanted = false;
  #visible = true;
  #running: AbortController | null = null;
  #timer: unknown = null;
  #lastEnd = -Infinity;
  /** A run asked for during a run or while hidden. */
  #pendingRun = false;
  #disposed = false;

  constructor(
    task: (signal: AbortSignal) => Promise<void>,
    {
      intervalMs,
      timers = REALTIME,
      limitMs = REQUEST_LIMIT_MS,
      now = () => Date.now(),
    }: { intervalMs: number; timers?: Timers; limitMs?: number; now?: () => number },
  ) {
    this.#task = task;
    this.#interval = intervalMs;
    this.#timers = timers;
    this.#limit = limitMs;
    this.#now = now;
  }

  get running(): boolean {
    return this.#running !== null;
  }

  setWanted(wanted: boolean): void {
    if (this.#disposed || wanted === this.#wanted) return;
    this.#wanted = wanted;
    this.#schedule();
  }

  setVisible(visible: boolean): void {
    if (this.#disposed || visible === this.#visible) return;
    this.#visible = visible;
    if (visible && this.#pendingRun && !this.#running) {
      this.#cancelTimer();
      void this.#run();
      return;
    }
    this.#schedule();
  }

  /**
   * Runs now, whatever the interval; during a run, right after it; while
   * the page is hidden, as soon as it is shown.
   */
  runNow(): void {
    if (this.#disposed) return;
    if (this.#running || !this.#visible) {
      this.#pendingRun = true;
      return;
    }
    this.#cancelTimer();
    void this.#run();
  }

  #cancelTimer() {
    if (this.#timer !== null) this.#timers.clear(this.#timer);
    this.#timer = null;
  }

  #schedule() {
    this.#cancelTimer();
    if (this.#disposed || !this.#wanted || !this.#visible || this.#running) return;
    const wait = Math.max(0, this.#lastEnd + this.#interval - this.#now());
    if (wait === 0) {
      void this.#run();
      return;
    }
    // Any change of wanted or visible cancels this timer first.
    this.#timer = this.#timers.set(() => {
      this.#timer = null;
      void this.#run();
    }, wait);
  }

  async #run(): Promise<void> {
    this.#pendingRun = false;
    const controller = new AbortController();
    this.#running = controller;
    const limit = this.#timers.set(() => controller.abort(), this.#limit);
    try {
      await this.#task(controller.signal);
    } catch {
      // The task reports its own failures.
    } finally {
      this.#timers.clear(limit);
      if (this.#running === controller) this.#running = null;
    }
    if (this.#disposed) return;
    this.#lastEnd = this.#now();
    if (this.#pendingRun && this.#visible) {
      void this.#run();
      return;
    }
    this.#schedule();
  }

  dispose(): void {
    this.#disposed = true;
    this.#cancelTimer();
    this.#running?.abort();
    this.#running = null;
  }
}
