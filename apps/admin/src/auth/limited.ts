import { NetworkError } from "@rustpost/jmap-client";

/**
 * A session request without an answer by then counts as failed, so nothing
 * waits on it forever. Tests shorten it.
 */
export const sessionTiming = { requestMs: 15_000 };

/**
 * Runs a request with a time limit, and aborted when `cancel` is. Built by
 * hand: `AbortSignal.any` is newer than the browsers the build targets.
 */
export async function limited<T>(
  run: (signal: AbortSignal) => Promise<T>,
  cancel?: AbortSignal,
  ms = sessionTiming.requestMs,
): Promise<T> {
  const controller = new AbortController();
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    controller.abort();
  }, ms);
  const onCancel = () => controller.abort(cancel?.reason);
  if (cancel?.aborted) onCancel();
  else cancel?.addEventListener("abort", onCancel, { once: true });
  try {
    return await run(controller.signal);
  } catch (error) {
    // Out of time is like no answer: "can't reach the server".
    throw late ? new NetworkError(error) : error;
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener("abort", onCancel);
  }
}
