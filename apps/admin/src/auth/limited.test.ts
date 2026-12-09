import { NetworkError } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import { limited } from "./limited.ts";

/** A request that only ends when its signal aborts, like a fetch that hangs. */
const hanging = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason as Error);
    else signal.addEventListener("abort", () => reject(signal.reason as Error));
  });

describe("limited", () => {
  it("gives the answer of a request that is in time", async () => {
    await expect(limited(() => Promise.resolve("answer"), undefined, 20)).resolves.toBe("answer");
  });

  it("aborts a request that takes too long, as a network failure", async () => {
    let seen: AbortSignal | null = null;
    const result = limited(
      (signal) => {
        seen = signal;
        return hanging(signal);
      },
      undefined,
      20,
    );
    await expect(result).rejects.toBeInstanceOf(NetworkError);
    expect(seen!.aborted).toBe(true);
  });

  it("aborts the request when it is cancelled, with the reason of the cancel", async () => {
    const cancel = new AbortController();
    const result = limited(hanging, cancel.signal, 10_000);
    cancel.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });

  it("fails at once when it was cancelled before it starts", async () => {
    const cancel = new AbortController();
    cancel.abort();
    await expect(limited(hanging, cancel.signal, 10_000)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("passes the failure of the request on", async () => {
    const failure = new Error("refused");
    await expect(limited(() => Promise.reject(failure), undefined, 20)).rejects.toBe(failure);
  });
});
