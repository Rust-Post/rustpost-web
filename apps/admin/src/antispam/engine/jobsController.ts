import { ProblemError } from "@rustpost/jmap-client";
import { jobActive, type Job } from "../../api/bayes.ts";
import { Poller } from "./poller.ts";
import { REALTIME, REQUEST_LIMIT_MS, TimeoutError, type Timers } from "./settingsController.ts";

/**
 * The training jobs while an administrator watches them (docs/admin-api.md,
 * "Content filter: Bayes and training"). No UI and no real I/O.
 *
 * Rules:
 *
 * 1. While a shown job is queued or running, the list is read again every
 *    interval, one request at a time, and only while the page is visible.
 *    Otherwise it is read only when asked and after a cancel fails.
 * 2. A job never goes back: a finished job stays finished, and an answer
 *    that is not newer than the shown job (its `updatedAt`, then its
 *    progress) does not replace it. The list is shown newest first.
 * 3. A cancel goes out once per job; while it is pending the job says so.
 *    Its answer is a job like any other (rule 2). `job.ended` means there
 *    was nothing to cancel: the list is read again. Any other failure is
 *    shown and the job can be cancelled again.
 * 4. A job started on this page is shown at once, and polling follows it.
 * 5. Every request has a time limit; dispose cancels what is in flight and
 *    after it nothing changes.
 */

export interface JobsIo {
  list(signal: AbortSignal): Promise<Job[]>;
  cancel(id: string, signal: AbortSignal): Promise<Job>;
}

export interface JobsState {
  /** Newest first. Null before the first answer. */
  jobs: readonly Job[] | null;
  loadError: unknown;
  /** Jobs whose cancel is in flight. */
  cancelling: readonly string[];
  /** The last cancel that failed, with its job. */
  cancelError: { id: string; error: unknown } | null;
}

const ENDED = ["done", "failed", "cancelled"];

function progressOf(job: Job): number {
  return job.progress?.processed ?? 0;
}

/** Whether `next` may replace `shown` (rule 2). */
export function newer(shown: Job, next: Job): boolean {
  if (ENDED.includes(shown.state) && !ENDED.includes(next.state)) return false;
  const a = shown.updatedAt ?? shown.createdAt;
  const b = next.updatedAt ?? next.createdAt;
  if (b !== a) return b > a;
  if (ENDED.includes(next.state) && !ENDED.includes(shown.state)) return true;
  return progressOf(next) >= progressOf(shown);
}

function merge(jobs: readonly Job[], incoming: readonly Job[]): Job[] {
  const byId = new Map(jobs.map((job) => [job.id, job]));
  for (const job of incoming) {
    const shown = byId.get(job.id);
    if (!shown || newer(shown, job)) byId.set(job.id, job);
  }
  return [...byId.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id.localeCompare(a.id)));
}

export class JobsController {
  #state: JobsState = { jobs: null, loadError: null, cancelling: [], cancelError: null };
  readonly #listeners = new Set<() => void>();
  readonly #io: JobsIo;
  readonly #timers: Timers;
  readonly #limit: number;
  readonly #poller: Poller;
  readonly #cancels = new Map<string, AbortController>();
  #disposed = false;

  constructor(
    io: JobsIo,
    {
      timers = REALTIME,
      limitMs = REQUEST_LIMIT_MS,
      intervalMs = 2000,
      now,
    }: { timers?: Timers; limitMs?: number; intervalMs?: number; now?: () => number } = {},
  ) {
    this.#io = io;
    this.#timers = timers;
    this.#limit = limitMs;
    this.#poller = new Poller((signal) => this.#refresh(signal), { intervalMs, timers, limitMs, now });
  }

  getState = (): JobsState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<JobsState>) {
    if (this.#disposed) return;
    this.#state = { ...this.#state, ...patch };
    this.#poller.setWanted(this.#wanted());
    for (const listener of this.#listeners) listener();
  }

  #wanted(): boolean {
    return (this.#state.jobs ?? []).some(jobActive);
  }

  /** The first read, and a retry. */
  start(): void {
    this.#poller.runNow();
  }

  setVisible(visible: boolean): void {
    this.#poller.setVisible(visible);
  }

  async #refresh(signal: AbortSignal): Promise<void> {
    // The poller runs one read at a time, so answers come in order.
    try {
      const jobs = await this.#io.list(signal);
      this.#set({ jobs: merge(this.#state.jobs ?? [], jobs), loadError: null });
    } catch (error) {
      this.#set({ loadError: signal.aborted ? new TimeoutError() : error });
    }
  }

  /** A job started here: show it now (rule 4). */
  add(job: Job): void {
    this.#set({ jobs: merge(this.#state.jobs ?? [], [job]) });
    this.#poller.setWanted(this.#wanted());
  }

  async cancel(id: string): Promise<void> {
    if (this.#disposed || this.#cancels.has(id)) return;
    const job = this.#state.jobs?.find((candidate) => candidate.id === id);
    if (!job || !jobActive(job)) return;
    const controller = new AbortController();
    this.#cancels.set(id, controller);
    let timedOut = false;
    const timer = this.#timers.set(() => {
      timedOut = true;
      controller.abort();
    }, this.#limit);
    this.#set({ cancelling: [...this.#state.cancelling, id], cancelError: null });
    let answer: Job | null = null;
    let failure: unknown = null;
    try {
      answer = await this.#io.cancel(id, controller.signal);
    } catch (error) {
      failure = timedOut ? new TimeoutError() : error;
    } finally {
      this.#timers.clear(timer);
      this.#cancels.delete(id);
    }
    const cancelling = this.#state.cancelling.filter((other) => other !== id);
    if (answer) {
      this.#set({ cancelling, jobs: merge(this.#state.jobs ?? [], [answer]) });
      return;
    }
    if (failure instanceof ProblemError && (failure.code === "job.ended" || failure.code === "not_found")) {
      this.#set({ cancelling });
    } else {
      this.#set({ cancelling, cancelError: { id, error: failure } });
    }
    // What the job is now is the server's to say.
    if (!this.#disposed) this.#poller.runNow();
  }

  dispose(): void {
    this.#disposed = true;
    this.#poller.dispose();
    for (const controller of this.#cancels.values()) controller.abort();
    this.#cancels.clear();
    this.#listeners.clear();
  }
}
