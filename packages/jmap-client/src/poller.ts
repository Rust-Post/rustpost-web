interface Listenable {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface PollerOptions {
  /** Runs one refresh. It decides itself whether anything changed. */
  refresh: () => Promise<void>;
  /** Milliseconds between refreshes. The v1 contract asks for 30 s. */
  intervalMs?: number;
  /** Where to listen for focus and visibility; defaults to `window`/`document`. */
  target?: Listenable;
  doc?: Listenable & { readonly visibilityState: string };
  onError?: (error: unknown) => void;
}

/**
 * Calls `refresh` on an interval and when the window regains focus. Never
 * runs two refreshes at once; a request during a refresh is coalesced into one
 * more run after it. Skips timer ticks while the page is hidden.
 */
export function startPolling(options: PollerOptions): () => void {
  const intervalMs = options.intervalMs ?? 30_000;
  const target: Listenable | undefined = options.target ?? globalThis.window;
  const doc = options.doc ?? (globalThis.document as PollerOptions["doc"]);
  let running = false;
  let again = false;
  let stopped = false;

  const run = async () => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await options.refresh();
    } catch (error) {
      options.onError?.(error);
    } finally {
      running = false;
      if (again && !stopped) {
        again = false;
        void run();
      }
    }
  };

  const tick = () => {
    if (doc?.visibilityState !== "hidden") void run();
  };
  const onFocus = () => void run();
  const onVisibility = () => {
    if (doc?.visibilityState === "visible") void run();
  };

  const timer = setInterval(tick, intervalMs);
  target?.addEventListener("focus", onFocus);
  doc?.addEventListener("visibilitychange", onVisibility);

  return () => {
    stopped = true;
    clearInterval(timer);
    target?.removeEventListener("focus", onFocus);
    doc?.removeEventListener("visibilitychange", onVisibility);
  };
}
