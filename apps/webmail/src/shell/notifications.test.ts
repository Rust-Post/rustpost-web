import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFakeLocks } from "../test/fakeLocks.ts";
import { Leadership } from "./leadership.ts";
import { useLeader, useLookedAt } from "./notifications.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("useLeader", () => {
  let fake: ReturnType<typeof installFakeLocks> | null = null;
  afterEach(() => fake?.remove());

  function install() {
    fake = installFakeLocks();
    return fake;
  }

  it("leads one page at a time, and hands over when the leader goes", async () => {
    install();
    const first = renderHook(() => useLeader("job", false));
    const second = renderHook(() => useLeader("job", false));
    await waitFor(() => expect(first.result.current).toBe(true));
    await act(tick);
    expect(second.result.current).toBe(false);
    first.unmount();
    await waitFor(() => expect(second.result.current).toBe(true));
  });

  it("lets go of a lock granted just as it stopped wanting it", async () => {
    install();
    const first = renderHook(({ name }: { name: string | null }) => useLeader(name, false), { initialProps: { name: "job" as string | null } });
    // Granted, but the callback has not run yet.
    first.rerender({ name: null });
    const second = renderHook(() => useLeader("job", false));
    await waitFor(() => expect(second.result.current).toBe(true));
    expect(first.result.current).toBe(false);
  });

  it("does not lead from a grant it gave up, when it asks again behind another page", async () => {
    install();
    const page = renderHook(({ name }: { name: string | null }) => useLeader(name, false), { initialProps: { name: "job" as string | null } });
    const other = renderHook(() => useLeader("job", false));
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
    const other = renderHook(() => useLeader("b", false));
    await waitFor(() => expect(other.result.current).toBe(true));
    const seen: boolean[] = [];
    const page = renderHook(({ name }: { name: string }) => {
      const leads = useLeader(name, false);
      seen.push(leads);
      return leads;
    }, { initialProps: { name: "a" } });
    await waitFor(() => expect(page.result.current).toBe(true));
    seen.length = 0;
    page.rerender({ name: "b" });
    await act(tick);
    expect(seen).not.toContain(true);
  });

  it("hands the job to the page the user turns to", async () => {
    install();
    const first = renderHook(({ looked }: { looked: boolean }) => useLeader("job", looked), { initialProps: { looked: false } });
    await waitFor(() => expect(first.result.current).toBe(true));
    const second = renderHook(({ looked }: { looked: boolean }) => useLeader("job", looked), { initialProps: { looked: false } });
    await act(tick);
    expect(second.result.current).toBe(false);
    second.rerender({ looked: true });
    await waitFor(() => expect(second.result.current).toBe(true));
    expect(first.result.current).toBe(false);
    // And back.
    second.rerender({ looked: false });
    first.rerender({ looked: true });
    await waitFor(() => expect(first.result.current).toBe(true));
    expect(second.result.current).toBe(false);
    // The leader goes: the other takes over.
    first.unmount();
    await waitFor(() => expect(second.result.current).toBe(true));
  });

  it("without Web Locks, leads only while the user looks at the page", () => {
    const page = renderHook(({ looked }: { looked: boolean }) => useLeader("job", looked), { initialProps: { looked: false } });
    expect(page.result.current).toBe(false);
    page.rerender({ looked: true });
    expect(page.result.current).toBe(true);
  });
});

describe("useLeader, turning alerts on", () => {
  it("takes the job over when alerts are turned on in the page the user looks at, while another page holds it", async () => {
    const fake = installFakeLocks();
    try {
      const other = renderHook(() => useLeader("job", false));
      await waitFor(() => expect(other.result.current).toBe(true));
      const page = renderHook(({ name }: { name: string | null }) => useLeader(name, true), { initialProps: { name: null as string | null } });
      page.rerender({ name: "job" });
      await waitFor(() => expect(page.result.current).toBe(true));
      expect(other.result.current).toBe(false);
    } finally {
      fake.remove();
    }
  });
});

describe("useLookedAt", () => {
  afterEach(() => vi.restoreAllMocks());

  it("follows focus and sight", () => {
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const page = renderHook(() => useLookedAt());
    expect(page.result.current).toBe(true);
    focused.mockReturnValue(false);
    act(() => window.dispatchEvent(new Event("blur")));
    expect(page.result.current).toBe(false);
    focused.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event("focus")));
    expect(page.result.current).toBe(true);
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(page.result.current).toBe(false);
    hidden.mockRestore();
  });
});

describe("Leadership, when the browser refuses", () => {
  it("does not ask again and again", async () => {
    let calls = 0;
    const leadership = new Leadership({
      request: () => {
        if (++calls > 100) throw new Error("asks without end");
        return Promise.reject(new DOMException("blocked", "SecurityError"));
      },
    });
    leadership.want("job");
    await tick();
    expect(calls).toBe(1);
    expect(leadership.held).toBe(false);
  });
});
