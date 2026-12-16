import { REQUEST_LIMIT_MS, TimeoutError } from "./settingsController.ts";

/**
 * Runs a one-off request with a time limit (CLAUDE.md, design rule 5):
 * after `limitMs` it is aborted and fails with a TimeoutError. An outer
 * `signal` (a component unmounting, a newer request) aborts it too, and then
 * it fails with the abort as usual.
 */
export async function timed<T>(
  call: (signal: AbortSignal) => Promise<T>,
  { limitMs = REQUEST_LIMIT_MS, signal }: { limitMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, limitMs);
  const forward = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener("abort", forward, { once: true });
  try {
    return await call(controller.signal);
  } catch (error) {
    throw timedOut ? new TimeoutError() : error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
  }
}

/** Uploads of large files get longer. */
export const UPLOAD_LIMIT_MS = 10 * 60_000;
