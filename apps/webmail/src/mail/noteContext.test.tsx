import type { AssistantNote, Id } from "@rustpost/jmap-client";
import { renderHook } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { NoteContextController, useNoteContext } from "./noteContext.ts";
import type { NoteContext } from "./notes.ts";

/** Direct tests of the cases the model test found or a reviewer would ask about (noteContext.ts, rules 1 to 5). */

function contextFor(emailId: Id): NoteContext {
  const note: AssistantNote = { id: emailId, kind: "note", key: null, clientId: "c", clientName: "Claude", createdAt: "2026-12-10T10:00:00Z", about: [], sources: [], inNotesFolder: true };
  return { note, sources: [], about: null };
}

/** A controller whose requests wait for the test, with a clock the test moves. */
function harness() {
  const requests: { emailId: Id; signal: AbortSignal; resolve: (context: NoteContext) => void; reject: (error: unknown) => void }[] = [];
  const timers: { run: () => void; at: number }[] = [];
  let now = 0;
  const controller = new NoteContextController(
    (emailId, signal) => new Promise<NoteContext>((resolve, reject) => void requests.push({ emailId, signal, resolve, reject })),
    { timeoutMs: 1000, startTimer: (run, ms) => void timers.push({ run, at: now + ms }) },
  );
  const advance = (ms: number) => {
    now += ms;
    for (const timer of timers.filter((candidate) => candidate.at <= now)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.run();
    }
  };
  return { controller, requests, advance };
}

const settle = () => act(async () => {});

describe("note context", () => {
  it("drops the answer for a message the user left, and shows the one for the message open now", async () => {
    const { controller, requests } = harness();
    controller.open("A");
    controller.open("B");
    expect(requests.map((request) => [request.emailId, request.signal.aborted])).toEqual([["A", true], ["B", false]]);
    requests[0]!.resolve(contextFor("A"));
    await settle();
    expect(controller.getState()).toEqual({ emailId: "B", status: "loading" });
    requests[1]!.resolve(contextFor("B"));
    await settle();
    expect(controller.getState()).toEqual({ emailId: "B", status: "ready", context: contextFor("B") });
  });

  it("drops a late error for a message the user left", async () => {
    const { controller, requests } = harness();
    controller.open("A");
    controller.open("B");
    requests[0]!.reject(new Error("serverFail"));
    await settle();
    expect(controller.getState()).toEqual({ emailId: "B", status: "loading" });
  });

  it("asks once for a message opened twice, and again for one opened after another", () => {
    const { controller, requests } = harness();
    controller.open("A");
    controller.open("A");
    controller.open("B");
    controller.open("A");
    expect(requests.map((request) => request.emailId)).toEqual(["A", "B", "A"]);
  });

  it("asks again for a message closed and opened again, and ignores the close of one left before", async () => {
    const { controller, requests } = harness();
    const first = renderHook(() => useNoteContext(controller, "A"));
    first.unmount();
    expect(controller.getState()).toEqual({ emailId: null, status: "idle" });
    expect(requests[0]!.signal.aborted).toBe(true);
    const second = renderHook(() => useNoteContext(controller, "A"));
    expect(requests.map((request) => request.emailId)).toEqual(["A", "A"]);
    act(() => requests[0]!.resolve(contextFor("other")));
    await settle();
    expect(second.result.current).toBeNull();
    act(() => requests[1]!.resolve(contextFor("A")));
    await settle();
    expect(second.result.current).toEqual(contextFor("A"));
    controller.close("B");
    expect(controller.getState().emailId).toBe("A");
  });

  it("gives up after the time limit, aborts the request and ignores its late answer", async () => {
    const { controller, requests, advance } = harness();
    controller.open("A");
    advance(999);
    expect(controller.getState().status).toBe("loading");
    advance(1);
    expect(controller.getState()).toEqual({ emailId: "A", status: "failed" });
    expect(requests[0]!.signal.aborted).toBe(true);
    requests[0]!.resolve(contextFor("A"));
    await settle();
    expect(controller.getState()).toEqual({ emailId: "A", status: "failed" });
  });

  it("keeps an answer that came in time when the time limit passes later", async () => {
    const { controller, requests, advance } = harness();
    controller.open("A");
    requests[0]!.resolve(contextFor("A"));
    await settle();
    advance(5000);
    expect(controller.getState()).toEqual({ emailId: "A", status: "ready", context: contextFor("A") });
  });

  it("shows nothing when the request throws before it starts", async () => {
    const controller = new NoteContextController(() => {
      throw new Error("no session");
    });
    expect(() => controller.open("A")).not.toThrow();
    await settle();
    expect(controller.getState()).toEqual({ emailId: "A", status: "failed" });
  });

  it("never gives a component the context of the message shown before, not even on its first render", async () => {
    const { controller, requests } = harness();
    controller.open("A");
    requests[0]!.resolve(contextFor("A"));
    await settle();
    // A new reading pane for B renders once with the controller still on A, then opens B.
    const seen: (NoteContext | null)[] = [];
    renderHook(() => {
      const context = useNoteContext(controller, "B");
      seen.push(context);
      return context;
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((context) => context === null)).toBe(true);
    expect(requests.map((request) => request.emailId)).toEqual(["A", "B"]);
  });
});
