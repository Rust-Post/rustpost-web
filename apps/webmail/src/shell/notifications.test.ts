import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLeader, watchPresence } from "./notifications.ts";

/** A page of the app elsewhere: what it heard, and how it speaks. */
function otherPage() {
  const heard: { page: string; looking: boolean; query?: boolean }[] = [];
  const channel = new BroadcastChannel("rustpost.presence");
  channel.onmessage = (event: MessageEvent<(typeof heard)[number]>) => heard.push(event.data);
  return { heard, say: (looking: boolean) => channel.postMessage({ page: "other", looking }), close: () => channel.close() };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
let looked = true;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  looked = true;
});

function lookAt() {
  vi.spyOn(document, "hasFocus").mockImplementation(() => looked);
}

describe("watchPresence", () => {
  it("says where it stands when it starts and asks the others; answers when asked", async () => {
    lookAt();
    const other = otherPage();
    const presence = watchPresence();
    await tick();
    expect(other.heard).toEqual([expect.objectContaining({ looking: true, query: true })]);
    other.heard.length = 0;
    new BroadcastChannel("rustpost.presence").postMessage({ page: "third", looking: false, query: true });
    await tick();
    expect(other.heard).toContainEqual(expect.objectContaining({ looking: true }));
    presence.stop();
    other.close();
  });

  it("says when it loses focus, when the page goes away and when it stops", async () => {
    lookAt();
    const other = otherPage();
    const presence = watchPresence();
    await tick();
    other.heard.length = 0;
    looked = false;
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("pagehide"));
    await tick();
    expect(other.heard.map((note) => note.looking)).toEqual([false, false]);
    looked = true;
    window.dispatchEvent(new Event("focus"));
    await tick();
    expect(other.heard.at(-1)?.looking).toBe(true);
    const close = vi.spyOn(BroadcastChannel.prototype, "close");
    presence.stop();
    await tick();
    expect(other.heard.at(-1)?.looking).toBe(false);
    expect(close).toHaveBeenCalled();
    // Stopped: it says nothing more.
    const count = other.heard.length;
    window.dispatchEvent(new Event("focus"));
    await tick();
    expect(other.heard).toHaveLength(count);
    other.close();
  });

  it("says it again every 15 seconds while it is looked at", async () => {
    lookAt();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const other = otherPage();
    const presence = watchPresence();
    await tick();
    other.heard.length = 0;
    vi.advanceTimersByTime(15_000);
    await tick();
    expect(other.heard).toEqual([expect.objectContaining({ looking: true })]);
    presence.stop();
    other.close();
  });

  it("counts another page as looked at until it says otherwise or 45 seconds pass", async () => {
    looked = false;
    lookAt();
    let now = 1_000_000;
    const presence = watchPresence(() => now);
    const other = otherPage();
    expect(presence.elsewhere()).toBe(false);
    other.say(true);
    await tick();
    expect(presence.elsewhere()).toBe(true);
    now += 44_000;
    expect(presence.elsewhere()).toBe(true);
    now += 2_000;
    expect(presence.elsewhere()).toBe(false);
    other.say(true);
    await tick();
    other.say(false);
    await tick();
    expect(presence.elsewhere()).toBe(false);
    presence.stop();
    other.close();
  });
});

/** Web Locks as the browser keeps them: one holder per name, a queue, a grant that runs a moment later, a wait given up by its signal. */
function fakeLocks() {
  const holders = new Map<string, number>();
  const queues = new Map<string, { id: number; signal?: AbortSignal; run: () => void }[]>();
  let ids = 0;
  const next = (name: string) => {
    if (holders.has(name)) return;
    const waiter = queues.get(name)?.shift();
    if (!waiter) return;
    holders.set(name, waiter.id);
    // Granted: the callback runs in a later task, whatever the signal says by then.
    setTimeout(waiter.run, 0);
  };
  const locks = {
    request: (name: string, options: { signal?: AbortSignal }, callback: () => Promise<void> | void) =>
      new Promise<void>((resolve, reject) => {
        const id = ++ids;
        const run = () => {
          void Promise.resolve(callback()).then(() => {
            holders.delete(name);
            resolve();
            next(name);
          });
        };
        options.signal?.addEventListener("abort", () => {
          const queue = queues.get(name) ?? [];
          const at = queue.findIndex((waiter) => waiter.id === id);
          if (at >= 0) {
            queue.splice(at, 1);
            reject(new DOMException("aborted", "AbortError"));
          }
        });
        queues.set(name, [...(queues.get(name) ?? []), { id, signal: options.signal, run }]);
        next(name);
      }),
  };
  return { locks, holder: (name: string) => holders.get(name) };
}

describe("useLeader", () => {
  afterEach(() => void Reflect.deleteProperty(navigator, "locks"));

  function install() {
    const fake = fakeLocks();
    Object.defineProperty(navigator, "locks", { configurable: true, value: fake.locks });
    return fake;
  }

  it("leads one page at a time, and hands over when the leader goes", async () => {
    install();
    const first = renderHook(() => useLeader("job"));
    const second = renderHook(() => useLeader("job"));
    await waitFor(() => expect(first.result.current).toBe(true));
    await act(tick);
    expect(second.result.current).toBe(false);
    first.unmount();
    await waitFor(() => expect(second.result.current).toBe(true));
  });

  it("lets go of a lock granted just as it stopped wanting it", async () => {
    install();
    const first = renderHook(({ name }: { name: string | null }) => useLeader(name), { initialProps: { name: "job" as string | null } });
    // Granted, but the callback has not run yet.
    first.rerender({ name: null });
    const second = renderHook(() => useLeader("job"));
    await waitFor(() => expect(second.result.current).toBe(true));
    expect(first.result.current).toBe(false);
  });

  it("does not lead from a grant it gave up, when it asks again behind another page", async () => {
    install();
    const page = renderHook(({ name }: { name: string | null }) => useLeader(name), { initialProps: { name: "job" as string | null } });
    const other = renderHook(() => useLeader("job"));
    // Turned off and on again before the grant ran: this page now waits behind the other.
    page.rerender({ name: null });
    page.rerender({ name: "job" });
    for (let i = 0; i < 5; i++) {
      await act(tick);
      expect(page.result.current && other.result.current).toBe(false);
    }
    expect(other.result.current).toBe(true);
    other.unmount();
    await waitFor(() => expect(page.result.current).toBe(true));
  });

  it("never says it leads for a name whose lock it does not hold", async () => {
    install();
    const other = renderHook(() => useLeader("b"));
    await waitFor(() => expect(other.result.current).toBe(true));
    const seen: boolean[] = [];
    const page = renderHook(({ name }: { name: string }) => {
      const leads = useLeader(name);
      seen.push(leads);
      return leads;
    }, { initialProps: { name: "a" } });
    await waitFor(() => expect(page.result.current).toBe(true));
    seen.length = 0;
    page.rerender({ name: "b" });
    await act(tick);
    expect(seen).not.toContain(true);
  });
});
