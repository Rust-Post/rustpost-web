import { NetworkError } from "@rustpost/jmap-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DOWNLOAD_IDLE_MS, downloadPart, inMessageOrder } from "./carry.ts";

describe("inMessageOrder", () => {
  const file = (name: string) => `file:${name}`;

  it("keeps a file before an image that comes after it in the message", () => {
    // [file6, image6] with room for one: the file was first, so it must stay first.
    expect(inMessageOrder(["report.pdf", "chart.png"], ["chart.png"], ["image:chart.png"], file)).toEqual(["file:report.pdf", "image:chart.png"]);
  });

  it("puts each image in its place among the files, and the ones only in the body after them", () => {
    const attachments = ["a.png", "b.pdf", "c.png", "d.pdf"];
    const referenced = ["a.png", "c.png", "body.png"];
    const images = ["image:a", "image:c", "image:body"];
    expect(inMessageOrder(attachments, referenced, images, file)).toEqual(["image:a", "file:b.pdf", "image:c", "file:d.pdf", "image:body"]);
  });

  it("leaves out the files that are not carried, and keeps the images", () => {
    expect(inMessageOrder(["a.pdf", "b.png"], ["b.png"], ["image:b"], () => null)).toEqual(["image:b"]);
  });

  it("carries once an inline image listed both as an attachment and in the body, as two objects (review D2)", () => {
    const asAttachment = { partId: "3", name: "logo.png" };
    const inBody = { partId: "3", name: "logo.png" };
    const report = { partId: "2", name: "report.pdf" };
    const ordered = inMessageOrder([report, asAttachment], [asAttachment, inBody], ["image:first", "image:second"], (part) => `file:${part.name}`, (part) => part.partId);
    expect(ordered).toEqual(["file:report.pdf", "image:first"]);
  });
});

describe("downloadPart (prereview of #32)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A body that gives `size` bytes every `every` ms, `count` times, and then ends; it stops giving any after `stallAfter`. */
  function trickle(count: number, every: number, size: number, stallAfter = Infinity) {
    let sent = 0;
    return new ReadableStream<Uint8Array>({
      pull(stream) {
        if (sent >= count) return stream.close();
        if (sent >= stallAfter) return new Promise(() => {});
        return new Promise<void>((resolve) =>
          setTimeout(() => {
            sent++;
            stream.enqueue(new Uint8Array(size));
            resolve();
          }, every),
        );
      },
    });
  }

  /** A fetch that answers with `body`, or never; it keeps the signal of each request, and does not heed it. */
  function serving(body: ReadableStream<Uint8Array> | null) {
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        signals.push(init!.signal!);
        return body ? Promise.resolve(new Response(body, { headers: { "Content-Type": "application/pdf" } })) : new Promise(() => {});
      }),
    );
    return signals;
  }

  it("keeps a download that is slow but moving, however long the whole takes", async () => {
    vi.useFakeTimers();
    // 800 kB in 400 s: 2 kB/s, as when several parts share a slow line.
    const signals = serving(trickle(80, 5000, 10_000));
    const blob = downloadPart("/jmap/download/x", {});
    await vi.advanceTimersByTimeAsync(400_000);
    await expect(blob).resolves.toMatchObject({ size: 800_000, type: "application/pdf" });
    expect(signals[0]!.aborted).toBe(false);
  });

  it("gives up a download that gets no bytes for the time limit, though the transport does not", async () => {
    vi.useFakeTimers();
    const signals = serving(trickle(10, 5000, 10_000, 2));
    const outcome = downloadPart("/jmap/download/x", {}).then(
      () => "done",
      (error: unknown) => (error instanceof NetworkError ? "no bytes in time" : error),
    );
    await vi.advanceTimersByTimeAsync(10_000 + DOWNLOAD_IDLE_MS - 1);
    expect(signals[0]!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toBe("no bytes in time");
    expect(signals[0]!.aborted).toBe(true);
  });

  it("gives up a download whose answer never starts (second prereview of #32)", async () => {
    vi.useFakeTimers();
    const signals = serving(null);
    const outcome = downloadPart("/jmap/download/x", {}).then(
      () => "done",
      (error: unknown) => (error instanceof NetworkError ? "no bytes in time" : error),
    );
    await vi.advanceTimersByTimeAsync(DOWNLOAD_IDLE_MS);
    expect(await outcome).toBe("no bytes in time");
    expect(signals[0]!.aborted).toBe(true);
  });

  it("counts the limit from the request until the first bytes: headers alone do not start it again (CodeRabbit 4991514510)", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const silent = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) });
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        signals.push(init!.signal!);
        return new Promise((resolve) => setTimeout(() => resolve(new Response(silent)), DOWNLOAD_IDLE_MS - 1000));
      }),
    );
    const outcome = downloadPart("/jmap/download/x", {}).then(
      () => "done",
      (error: unknown) => (error instanceof NetworkError ? "no bytes in time" : error),
    );
    await vi.advanceTimersByTimeAsync(DOWNLOAD_IDLE_MS - 1);
    expect(signals[0]!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals[0]!.aborted).toBe(true);
    expect(await outcome).toBe("no bytes in time");
  });

  it("lets go of the body of an error answer, which nothing else would end (review of #44)", async () => {
    const signals: AbortSignal[] = [];
    const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        signals.push(init!.signal!);
        return new Response(stalled, { status: 503 });
      }),
    );
    await expect(downloadPart("/jmap/download/x", {})).rejects.toThrow("download failed: 503");
    expect(signals[0]!.aborted).toBe(true);
  });

  it("gives up an answer without a stream too when nothing comes", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, headers: new Headers(), body: null, blob: () => new Promise(() => {}) })));
    const outcome = downloadPart("/jmap/download/x", {}).then(
      () => "done",
      (error: unknown) => (error instanceof NetworkError ? "no bytes in time" : error),
    );
    await vi.advanceTimersByTimeAsync(DOWNLOAD_IDLE_MS);
    expect(await outcome).toBe("no bytes in time");
  });

  it("leaves no time limit and no listener behind once it is done", async () => {
    vi.useFakeTimers();
    serving(trickle(2, 10, 5));
    const stop = new AbortController();
    const added = vi.spyOn(stop.signal, "addEventListener");
    const removed = vi.spyOn(stop.signal, "removeEventListener");
    const blob = downloadPart("/jmap/download/x", {}, stop.signal);
    await vi.advanceTimersByTimeAsync(100);
    expect((await blob).size).toBe(10);
    expect(vi.getTimerCount()).toBe(0);
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith("abort", added.mock.calls[0]![1]);
  });

  it("does not take an error page for the bytes of the part (second prereview of #32)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Not found", { status: 404 })));
    await expect(downloadPart("/jmap/download/x", {})).rejects.toThrow("download failed: 404");
  });

  it("lets go of the rest of the body once it gives up (second prereview of #32)", async () => {
    vi.useFakeTimers();
    let cancelled = false;
    const body = trickle(10, 5000, 10_000, 1);
    const reader = body.getReader.bind(body);
    body.getReader = (() => {
      const inner = reader();
      const cancel = inner.cancel.bind(inner);
      inner.cancel = (reason?: unknown) => {
        cancelled = true;
        return cancel(reason);
      };
      return inner;
    }) as typeof body.getReader;
    serving(body);
    const outcome = downloadPart("/jmap/download/x", {}).catch(() => "given up");
    await vi.advanceTimersByTimeAsync(5000 + DOWNLOAD_IDLE_MS);
    expect(await outcome).toBe("given up");
    expect(cancelled).toBe(true);
  });

  it("does not start a download whose signal was aborted already (second prereview of #32)", async () => {
    const signals = serving(null);
    const stop = new AbortController();
    stop.abort();
    const outcome = downloadPart("/jmap/download/x", {}, stop.signal).then(
      () => "done",
      () => "given up",
    );
    expect(await outcome).toBe("given up");
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("gives it up at once when its signal is aborted, though the transport never answers", async () => {
    const signals = serving(null);
    const stop = new AbortController();
    const outcome = downloadPart("/jmap/download/x", {}, stop.signal).then(
      () => "done",
      () => "given up",
    );
    stop.abort();
    expect(await outcome).toBe("given up");
    expect(signals[0]!.aborted).toBe(true);
  });
});
