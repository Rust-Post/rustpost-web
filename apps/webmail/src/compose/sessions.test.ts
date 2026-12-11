import { describe, expect, it, vi } from "vitest";
import { deferred } from "../test/deferred.ts";
import type { CloseOutcome, DraftController } from "./draft.ts";
import { ComposeSessions, MAX_OPEN } from "./sessions.ts";

/** A composer that closes as `close` says. */
function fake(close: () => Promise<CloseOutcome> = async () => ({ ok: true }), draftId: string | null = "D1") {
  return {
    closeWhile: vi.fn(async (wanted: () => boolean): Promise<CloseOutcome> => {
      const outcome = await close();
      return wanted() ? outcome : { ok: false, problem: null };
    }),
    dispose: vi.fn(),
    releasePreviews: vi.fn(),
    holds: (id: string) => id === draftId,
    getState: () => ({ draftId }),
    unsaved: false,
  };
}
type Fake = ReturnType<typeof fake>;

function setup() {
  const sessions = new ComposeSessions();
  const onSaved = vi.fn();
  const add = (controller: Fake) => sessions.add({ controller: controller as unknown as DraftController, initialHtml: "", focus: "to" }, onSaved);
  const shown = () => sessions.getState().map((session) => session.controller as unknown as Fake);
  const keyOf = (controller: Fake) => sessions.getState().find((session) => (session.controller as unknown) === controller)!.key;
  const unfolded = () => sessions.getState().filter((session) => !session.minimized).map((session) => session.controller as unknown as Fake);
  return { sessions, add, onSaved, shown, keyOf, unfolded };
}

describe("ComposeSessions", () => {
  it("folds the composers before a new one", async () => {
    const { add, unfolded } = setup();
    const [a, b] = [fake(), fake()];
    await add(a);
    await add(b);
    expect(unfolded()).toEqual([b]);
    expect(MAX_OPEN).toBe(3);
  });

  it("closes the oldest one when there is one too many, and says its draft is saved", async () => {
    const { add, shown, onSaved } = setup();
    const all = [fake(), fake(), fake(), fake()];
    for (const controller of all) await add(controller);
    expect(shown()).toEqual(all.slice(1));
    expect(all.map((controller) => controller.closeWhile.mock.calls.length)).toEqual([1, 0, 0, 0]);
    expect(all[0]!.releasePreviews).toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("says nothing about one that held nothing", async () => {
    const { add, onSaved } = setup();
    for (const controller of [fake(undefined, null), fake(), fake(), fake()]) await add(controller);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("says nothing about one that was sent meanwhile", async () => {
    const { add, onSaved } = setup();
    for (const controller of [fake(async () => ({ ok: true, sent: true })), fake(), fake(), fake()]) await add(controller);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("keeps the one that refuses to close, and closes the next", async () => {
    const { add, shown } = setup();
    const stuck = fake(async () => ({ ok: false, problem: "attachmentFailed" }));
    const [b, c, d] = [fake(), fake(), fake()];
    for (const controller of [stuck, b, c, d]) await add(controller);
    expect(shown()).toEqual([stuck, c, d]);
  });

  it("keeps them all when they all refuse, and leaves the new one alone even if it was folded", async () => {
    const { sessions, add, shown, keyOf } = setup();
    const all = [1, 2, 3, 4].map(() => fake(async () => ({ ok: false, problem: "uploading" })));
    for (const controller of all.slice(0, 3)) await add(controller);
    const adding = add(all[3]!);
    sessions.toggle(keyOf(all[3]!));
    await adding;
    expect(shown()).toEqual(all);
    expect(all[3]!.closeWhile).not.toHaveBeenCalled();
  });

  it("does not close a second one when the oldest went away while the first attempt waited", async () => {
    const { sessions, add, shown, keyOf, onSaved } = setup();
    const gate = deferred<CloseOutcome>();
    const slow = fake(() => gate.promise);
    const [b, c, d] = [fake(), fake(), fake()];
    for (const controller of [slow, b, c]) await add(controller);
    const adding = add(d);
    sessions.remove(keyOf(slow)); // its message was sent
    gate.resolve({ ok: true });
    await adding;
    expect(shown()).toEqual([b, c, d]);
    expect(b.closeWhile).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("leaves alone one that was unfolded while another refused", async () => {
    const { sessions, add, shown, keyOf } = setup();
    const gate = deferred<CloseOutcome>();
    const slow = fake(() => gate.promise);
    const [b, c, d] = [fake(), fake(), fake()];
    for (const controller of [slow, b, c]) await add(controller);
    const adding = add(d);
    sessions.toggle(keyOf(b));
    gate.resolve({ ok: false, problem: "uploading" });
    await adding;
    expect(b.closeWhile).not.toHaveBeenCalled();
    expect(shown()).toEqual([slow, b, d]);
  });

  it("keeps the one that was unfolded while it was saved, and closes the next", async () => {
    const { sessions, add, shown, keyOf } = setup();
    const gate = deferred<CloseOutcome>();
    const slow = fake(() => gate.promise);
    const [b, c, d] = [fake(), fake(), fake()];
    for (const controller of [slow, b, c]) await add(controller);
    const adding = add(d);
    sessions.toggle(keyOf(slow));
    gate.resolve({ ok: true });
    await adding;
    expect(shown()).toEqual([slow, c, d]);
  });

  it("unfolds one at a time", async () => {
    const { sessions, add, keyOf, unfolded } = setup();
    const [a, b] = [fake(), fake()];
    await add(a);
    await add(b);
    sessions.toggle(keyOf(a));
    expect(unfolded()).toEqual([a]);
    sessions.toggle(keyOf(a));
    expect(unfolded()).toEqual([]);
  });

  it("opens a draft once, also while it is on its way, and unfolds it after that", async () => {
    const { sessions, add, keyOf, unfolded } = setup();
    const gate = deferred<void>();
    const draft = fake(undefined, "D7");
    const open = vi.fn(async () => {
      await gate.promise;
      await add(draft);
    });
    const opening = sessions.openDraft("D7", open);
    void sessions.openDraft("D7", open);
    gate.resolve();
    await opening;
    expect(open).toHaveBeenCalledTimes(1);

    await sessions.openDraft("D7", open);
    expect(unfolded()).toEqual([draft]); // open already: it stays as it is
    sessions.toggle(keyOf(draft));
    await sessions.openDraft("D7", open);
    expect(unfolded()).toEqual([draft]);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it.each(["done", "failed"])("does not open a draft that is being discarded, until that is %s", async (end) => {
    const { sessions, add, keyOf } = setup();
    const draft = fake(undefined, "D7");
    await add(draft);
    const gate = deferred<void>();
    sessions.remove(keyOf(draft), gate.promise);
    const open = vi.fn(async () => {});
    await sessions.openDraft("D7", open);
    expect(open).not.toHaveBeenCalled();
    await sessions.openDraft("D8", open);
    expect(open).toHaveBeenCalledTimes(1);
    if (end === "done") gate.resolve();
    else gate.reject(new Error("offline"));
    await new Promise((resolve) => setTimeout(resolve));
    await sessions.openDraft("D7", open);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("opens a draft after an attempt that failed", async () => {
    const { sessions } = setup();
    await expect(sessions.openDraft("D7", () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    const open = vi.fn(async () => {});
    await sessions.openDraft("D7", open);
    expect(open).toHaveBeenCalled();
  });

  it("knows whether something would be lost, and stops everything at the end", async () => {
    const { sessions, add } = setup();
    const [a, b] = [fake(), fake()];
    await add(a);
    await add(b);
    expect(sessions.unsaved()).toBe(false);
    a.unsaved = true;
    expect(sessions.unsaved()).toBe(true);
    sessions.dispose();
    for (const controller of [a, b]) expect(controller.dispose).toHaveBeenCalled();
  });
});
