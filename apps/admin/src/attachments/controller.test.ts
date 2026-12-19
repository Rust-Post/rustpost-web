import { NetworkError, ProblemError, type ProblemDocument } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import type { AttachmentPolicy, UpdateAttachmentPolicy } from "../api/attachments.ts";
import { changesOf } from "./draft.ts";
import { AttachmentsController, conflictChanges, isDirty, isFrozen, outcomeView, randomSaveId, REQUEST_MS, type Clock } from "./controller.ts";

/** One case per rule and per defect found, next to the model test. */

const DEFAULTS = ["bat", "exe", "js"];

function policy(domain: string, revision: number, patch: Partial<AttachmentPolicy> = {}): AttachmentPolicy {
  const useDefaults = patch.useDefaults ?? true;
  return {
    domain,
    enabled: true,
    useDefaults,
    extensions: useDefaults ? [...DEFAULTS] : [],
    blockEncrypted: false,
    defaults: [...DEFAULTS],
    revision,
    updatedAt: revision === 0 ? null : `2026-12-${String(revision).padStart(2, "0")}T09:00:00Z`,
    saveId: null,
    ...patch,
  };
}

interface Call {
  kind: "get" | "put";
  domain: string;
  body?: UpdateAttachmentPolicy;
  signal: AbortSignal;
  resolve: (value: AttachmentPolicy) => void;
  reject: (error: unknown) => void;
}

async function flush() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function setup() {
  const calls: Call[] = [];
  let timers: { id: number; callback: () => void }[] = [];
  /** The time limit of each request, in ms. */
  const limits: number[] = [];
  let seq = 0;
  const clock: Clock = {
    setTimeout: (callback, ms) => {
      limits.push(ms);
      timers.push({ id: ++seq, callback });
      return seq;
    },
    clearTimeout: (handle) => {
      timers = timers.filter((timer) => timer.id !== handle);
    },
  };
  const request = (kind: "get" | "put", domain: string, signal: AbortSignal, body?: UpdateAttachmentPolicy) =>
    new Promise<AttachmentPolicy>((resolve, reject) => calls.push({ kind, domain, body, signal, resolve, reject }));
  let ids = 0;
  const controller = new AttachmentsController(
    { get: (domain, signal) => request("get", domain, signal), update: (domain, body, signal) => request("put", domain, signal, body) },
    clock,
    () => `save${++ids}`,
  );
  /** Fires every time limit set so far. */
  const expire = () => {
    const due = timers;
    timers = [];
    for (const timer of due) timer.callback();
  };
  return { calls, controller, expire, limits, state: () => controller.getState() };
}

async function opened(domain = "example.org", first = policy("example.org", 3)) {
  const world = setup();
  world.controller.open(domain);
  world.calls[0]!.resolve(first);
  await flush();
  return world;
}

describe("attachments controller", () => {
  it("loads the domain's policy and saves the edits against its revision", async () => {
    const { calls, controller, state } = await opened();
    expect(state().draft).toEqual({ enabled: true, useDefaults: true, custom: DEFAULTS, blockEncrypted: false });
    controller.setUseDefaults(false);
    controller.add(["iso"]);
    controller.remove("bat");
    controller.setBlockEncrypted(true);
    const outcome = controller.save();
    expect(calls[1]!.body).toEqual({ enabled: true, useDefaults: false, extensions: ["exe", "iso", "js"], blockEncrypted: true, expectedRevision: 3, saveId: "save1" });
    calls[1]!.resolve(policy("example.org", 4, { useDefaults: false, extensions: ["exe", "iso", "js"], blockEncrypted: true }));
    expect(await outcome).toBe("saved");
    expect(isDirty(state())).toBe(false);
    expect(state().base?.revision).toBe(4);
  });

  it("refuses a second save while one waits, and edits meanwhile (rule 2)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    const first = controller.save();
    expect(await controller.save()).toBe("refused");
    controller.setEnabled(true);
    expect(state().draft?.enabled).toBe(false);
    expect(calls.filter((call) => call.kind === "put")).toHaveLength(1);
    calls[1]!.resolve(policy("example.org", 4, { enabled: false }));
    expect(await first).toBe("saved");
  });

  it("keeps the revision the edits were made from when a newer policy is read (rule 3)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    controller.refresh();
    calls[1]!.resolve(policy("example.org", 5, { blockEncrypted: true }));
    await flush();
    expect(state().draft?.enabled).toBe(false);
    expect(state().saved?.revision).toBe(5);
    void controller.save();
    expect(calls[2]!.body?.expectedRevision).toBe(3);
  });

  it("on 409 shows the policy saved now and offers the edits to reapply as changes (rule 4)", async () => {
    const { calls, controller, state } = await opened("example.org", policy("example.org", 3, { useDefaults: false, extensions: ["exe", "js"] }));
    controller.add(["lnk"]);
    controller.setBlockEncrypted(true);
    const outcome = controller.save();
    calls[1]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    expect(await outcome).toBe("conflict");
    // Not a conflict yet: the edits stay in the form, frozen, until the read decides.
    expect(state().conflict).toBeNull();
    expect(isFrozen(state())).toBe(true);
    expect(state().attempts.at(-1)).toMatchObject({ outcome: "conflict", decided: false });
    expect(state().draft?.custom).toEqual(["exe", "js", "lnk"]);
    controller.setEnabled(false);
    expect(state().draft?.enabled).toBe(true);
    expect(calls[2]!.kind).toBe("get");
    // Another administrator added iso and turned blocking off.
    calls[2]!.resolve(policy("example.org", 4, { useDefaults: false, extensions: ["exe", "iso", "js"], enabled: false }));
    await flush();
    expect(state().draft).toEqual({ enabled: false, useDefaults: false, custom: ["exe", "iso", "js"], blockEncrypted: false });
    expect(state().conflict?.mine.custom).toEqual(["exe", "js", "lnk"]);
    controller.reapply();
    // Theirs (iso, blocking off) and mine (lnk, password-protected archives) together.
    expect(state().draft).toEqual({ enabled: false, useDefaults: false, custom: ["exe", "iso", "js", "lnk"], blockEncrypted: true });
    expect(state().conflict).toBeNull();
    void controller.save();
    expect(calls[3]!.body?.expectedRevision).toBe(4);
  });

  it("drops the offered edits only when asked (rule 4)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    calls[2]!.resolve(policy("example.org", 4, { blockEncrypted: true }));
    await flush();
    controller.refresh();
    calls[3]!.resolve(policy("example.org", 5, { blockEncrypted: true }));
    await flush();
    expect(state().conflict).not.toBeNull();
    controller.discard();
    expect(state().conflict).toBeNull();
    expect(state().draft?.enabled).toBe(true);
  });

  it("drops a read sent before a save started, and sends it again after a refused save (rule 5)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    controller.refresh();
    const outcome = controller.save();
    expect(calls[1]!.signal.aborted).toBe(true);
    calls[2]!.resolve(policy("example.org", 4, { enabled: false }));
    expect(await outcome).toBe("saved");
    // The old read answers late, from before the save.
    calls[1]!.resolve(policy("example.org", 3));
    await flush();
    expect(state().saved?.revision).toBe(4);

    controller.setEnabled(true);
    controller.refresh();
    const refused = controller.save();
    calls[4]!.reject(new ProblemError(422, { code: "request.invalid", errors: [{ field: "enabled", code: "value.invalid" }] } as ProblemDocument));
    expect(await refused).toBe("invalid");
    expect(calls[5]?.kind).toBe("get");
  });

  it("confirms a lost save only by its id: a read with its content and another id confirms nothing (rule 10)", async () => {
    const { calls, controller, state, expire } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    expire();
    expect(await outcome).toBe("failed");
    expect(outcomeView(state()).kind).toBe("checking");
    expect(calls[2]!.kind).toBe("get");
    // Another administrator saved the same: the draft is what is saved, but this save is not confirmed.
    calls[2]!.resolve(policy("example.org", 4, { enabled: false, saveId: "other" }));
    await flush();
    expect(isDirty(state())).toBe(false);
    expect(state().confirmed).toBe(0);

    controller.setBlockEncrypted(true);
    const second = controller.save();
    calls[3]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await second;
    // The read is lost; the user saves again, and the first one had gone through.
    calls[4]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    const third = controller.save();
    calls[5]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    expect(await third).toBe("conflict");
    // The read names the second save: it was this page's own change, not a conflict.
    calls[6]!.resolve(policy("example.org", 5, { enabled: false, blockEncrypted: true, saveId: calls[3]!.body!.saveId }));
    await flush();
    expect(state().conflict).toBeNull();
    expect(state().confirmed).toBe(1);
    expect(isDirty(state())).toBe(false);
  });

  it("does not read again after a definite refusal", async () => {
    const { calls, controller } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    calls[1]!.reject(new ProblemError(403, { code: "admin.forbidden" }));
    expect(await outcome).toBe("failed");
    expect(calls).toHaveLength(2);
  });

  it("forgets a domain's save and draft when another domain opens (rules 1 and 7)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    controller.open("acme.example");
    expect(calls[1]!.signal.aborted).toBe(true);
    expect(await outcome).toBe("stale");
    expect(state()).toMatchObject({ domain: "acme.example", draft: null, saving: false });
    calls[1]!.resolve(policy("example.org", 4, { enabled: false }));
    await flush();
    expect(state().saved).toBeNull();
    expect(calls[2]).toMatchObject({ kind: "get", domain: "acme.example" });
    calls[2]!.resolve(policy("acme.example", 0));
    await flush();
    expect(state().draft?.enabled).toBe(true);
    expect(await controller.save()).toBe("refused");
  });

  it("keeps the draft through React's double mount and reads again", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    controller.stop();
    controller.refresh();
    expect(calls).toHaveLength(1);
    controller.open("example.org");
    expect(state().draft?.enabled).toBe(false);
    calls[1]!.resolve(policy("example.org", 3));
    await flush();
    expect(state().draft?.enabled).toBe(false);
  });

  it("ends a request whose I/O ignores the abort when its time limit passes (rule 7)", async () => {
    const { calls, controller, state, expire } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    expect(calls[1]!.signal.aborted).toBe(false);
    expire();
    expect(await outcome).toBe("failed");
    expect(state().saving).toBe(false);
    expect(REQUEST_MS).toBe(30_000);
  });

  it("puts a 422 about an extension under the list, naming it (rule 8)", async () => {
    const { calls, controller, state } = await opened();
    controller.setUseDefaults(false);
    controller.add(["iso"]);
    const outcome = controller.save();
    calls[1]!.reject(new ProblemError(422, { code: "request.invalid", errors: [{ field: "extensions[2]", code: "extension.invalid" }] } as ProblemDocument));
    expect(await outcome).toBe("invalid");
    expect(outcomeView(state())).toMatchObject({ kind: "refused", invalid: { list: { code: "extension.invalid", extension: "iso" }, form: false } });
  });

  it("refuses more than 500 extensions without a request", async () => {
    const { calls, controller, state } = await opened();
    controller.setUseDefaults(false);
    // Exactly one too many: 3 + 498 = 501.
    controller.add(Array.from({ length: 501 - DEFAULTS.length }, (_, index) => `x${index}`));
    expect(state().draft?.custom).toHaveLength(501);
    expect(await controller.save()).toBe("invalid");
    expect(outcomeView(state()).kind).toBe("tooMany");
    expect(calls).toHaveLength(1);
  });

  it("refuses to save while the edits of a conflict wait, so a second 409 cannot replace them (review R1)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    calls[2]!.resolve(policy("example.org", 4, { blockEncrypted: true }));
    await flush();
    controller.setBlockEncrypted(false);
    expect(await controller.save()).toBe("refused");
    expect(calls).toHaveLength(3);
    expect(state().conflict?.mine.enabled).toBe(false);
  });

  it("shows the latest policy read when the edits are undone (review R2, rule 9)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    calls[1]!.reject(new ProblemError(500, { code: "server.error" }));
    await outcome;
    calls[2]!.resolve(policy("example.org", 4, { blockEncrypted: true }));
    await flush();
    controller.setEnabled(true);
    expect(state().draft?.blockEncrypted).toBe(true);
    expect(state().base?.revision).toBe(4);
  });

  it("clears the failure of a lost save that went through (review R3)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    calls[1]!.reject(new ProblemError(500, { code: "server.error" }));
    await outcome;
    expect(outcomeView(state()).kind).toBe("checking");
    calls[2]!.resolve(policy("example.org", 4, { enabled: false }));
    await flush();
    expect(outcomeView(state()).kind).toBe("none");
  });

  it("clears a failed read once a save answers", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    controller.refresh();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    expect(state().loadError).not.toBeNull();
    const outcome = controller.save();
    calls[2]!.resolve(policy("example.org", 4, { enabled: false }));
    expect(await outcome).toBe("saved");
    expect(state().loadError).toBeNull();
  });

  it("says a 422 without field errors for the whole form (rule 8)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    calls[1]!.reject(new ProblemError(422, { code: "request.invalid" }));
    expect(await outcome).toBe("invalid");
    expect(outcomeView(state())).toMatchObject({ kind: "refused", invalid: { list: null, form: true } });
  });

  it("sends exactly 500 extensions", async () => {
    const { calls, controller } = await opened();
    controller.setUseDefaults(false);
    controller.add(Array.from({ length: 500 - DEFAULTS.length }, (_, index) => `x${index}`));
    void controller.save();
    expect(calls[1]!.body?.extensions).toHaveLength(500);
  });

  it("confirms a save when the read after its 409 shows exactly the edits (review: the false conflict alert)", async () => {
    const { calls, controller, state } = await opened();
    controller.setBlockEncrypted(true);
    // Stored, but answered 500; the read after it fails too.
    const first = controller.save();
    calls[1]!.reject(new ProblemError(500, { code: "server.error" }));
    expect(await first).toBe("failed");
    expect(state().attempts.at(-1)?.outcome).toBe("unknown");
    calls[2]!.reject(new ProblemError(503, { code: "server.error" }));
    await flush();
    expect(state().loadError).not.toBeNull();
    // Saving again gets a 409: the revision moved with the first save.
    const second = controller.save();
    calls[3]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    expect(await second).toBe("conflict");
    expect(state().conflict).toBeNull();
    const before = state().confirmed;
    calls[4]!.resolve(policy("example.org", 4, { blockEncrypted: true, saveId: calls[1]!.body!.saveId }));
    await flush();
    expect(state()).toMatchObject({ conflict: null, loadError: null, confirmed: before + 1 });
    expect(outcomeView(state()).kind).toBe("none");
    expect(isDirty(state())).toBe(false);
  });

  it("treats a 409 with another code as a failure, not a conflict (review #24)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    calls[1]!.reject(new ProblemError(409, { code: "domain.not_empty" }));
    expect(await outcome).toBe("failed");
    expect(state().conflict).toBeNull();
    expect(outcomeView(state())).toMatchObject({ kind: "refused" });
    expect(calls).toHaveLength(2);
  });

  it("gives every request a 30 s time limit (review #32)", async () => {
    const { controller, limits } = await opened();
    controller.setEnabled(false);
    void controller.save();
    expect(limits).toEqual([30_000, 30_000]);
  });

  it("keeps a lost save's outcome unknown while a read is still at its revision: it may still land (review defect 2)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await outcome;
    expect(state().attempts.at(-1)?.outcome).toBe("unknown");
    calls[2]!.resolve(policy("example.org", 3));
    await flush();
    // Still unknown, and no read on its way: "may have been saved, couldn't confirm", with Check again.
    expect(state().attempts.at(-1)?.outcome).toBe("unknown");
    expect(outcomeView(state()).kind).toBe("unconfirmed");
    // It lands after all: a later read names it.
    controller.refresh();
    calls[3]!.resolve(policy("example.org", 4, { enabled: false, saveId: calls[1]!.body!.saveId }));
    await flush();
    expect(state().confirmed).toBe(1);
    expect(outcomeView(state()).kind).toBe("none");
  });

  it("opens the conflict when a read shows another save past a lost save's base (review D3)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await outcome;
    calls[2]!.resolve(policy("example.org", 4, { blockEncrypted: true, saveId: "other" }));
    await flush();
    // Not "save them again" (that could only get a 409): the conflict, with the edits offered.
    expect(state().conflict?.mine).toMatchObject({ enabled: false });
    expect(state().conflict?.from.revision).toBe(3);
    expect(state().draft).toMatchObject({ enabled: true, blockEncrypted: true });
    expect(outcomeView(state()).kind).toBe("none");
    expect(state().confirmed).toBe(0);
  });

  it("calls a 409 a conflict when the read names no save of this page, even with its content (review: ABA)", async () => {
    const { calls, controller, state } = await opened();
    // A: blocking off, lost.
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    calls[2]!.resolve(policy("example.org", 3));
    await flush();
    // C on top, saved: 409.
    controller.setBlockEncrypted(true);
    void controller.save();
    calls[3]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    // Another administrator saved A's content as r5: not this page's save.
    calls[4]!.resolve(policy("example.org", 5, { enabled: false, saveId: "other" }));
    await flush();
    expect(state().confirmed).toBe(0);
    expect(state().conflict?.mine).toMatchObject({ enabled: false, blockEncrypted: true });
    controller.reapply();
    expect(state().draft).toMatchObject({ enabled: false, blockEncrypted: true });
  });

  it("unfreezes the edits when the read after a 409 fails (review defect 3)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    expect(isFrozen(state())).toBe(true);
    calls[2]!.reject(new ProblemError(503, { code: "server.error" }));
    await flush();
    expect(isFrozen(state())).toBe(false);
    expect(state().conflict).toBeNull();
    // Not stored, and nothing to tell what is stored now (review A).
    expect(outcomeView(state()).kind).toBe("notStoredUnchecked");
    expect(state().loadError).not.toBeNull();
    // The edits are there, editable, on their old base; the next save is checked again.
    controller.setBlockEncrypted(true);
    expect(state().draft).toMatchObject({ enabled: false, blockEncrypted: true });
    void controller.save();
    expect(calls[3]!.body?.expectedRevision).toBe(3);
  });

  it("confirms a lost save from the body it sent, and keeps later edits on top (review M1)", async () => {
    const { calls, controller, state } = await opened();
    // D1: stored as r4, its answer lost.
    controller.setBlockEncrypted(true);
    const first = controller.save();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    expect(await first).toBe("failed");
    // D2 is edited before the read lands.
    controller.setEnabled(false);
    calls[2]!.resolve(policy("example.org", 4, { blockEncrypted: true, saveId: calls[1]!.body!.saveId }));
    await flush();
    // D1 is in, but the form holds D2: no "saved" yet (rule 11).
    expect(state()).toMatchObject({ confirmed: 0, conflict: null });
    expect(state().base?.revision).toBe(4);
    expect(state().draft).toMatchObject({ enabled: false, blockEncrypted: true });
    // Saving D2 goes on from r4: no 409, no "another administrator".
    const second = controller.save();
    expect(calls[3]!.body).toMatchObject({ enabled: false, blockEncrypted: true, expectedRevision: 4 });
    calls[3]!.resolve(policy("example.org", 5, { enabled: false, blockEncrypted: true }));
    expect(await second).toBe("saved");
    expect(state().confirmed).toBe(1);
  });

  it("confirms an earlier lost save and still says the later one was not saved (model seed 95)", async () => {
    const { calls, controller, state } = await opened();
    // D1 is lost, and the read after it fails.
    controller.setBlockEncrypted(true);
    void controller.save();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    calls[2]!.reject(new ProblemError(503, { code: "server.error" }));
    await flush();
    // D2 is lost too.
    controller.setEnabled(false);
    void controller.save();
    calls[3]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    // The read shows D1 stored as r4: D2, sent against r3, can't be stored any more.
    calls[4]!.resolve(policy("example.org", 4, { blockEncrypted: true, saveId: calls[1]!.body!.saveId }));
    await flush();
    // D1 is in, but the latest save, D2, is not: no "saved" (rule 11).
    expect(state().confirmed).toBe(0);
    expect(state().base?.revision).toBe(4);
    expect(state().draft).toMatchObject({ enabled: false, blockEncrypted: true });
    expect(outcomeView(state())).toEqual({ kind: "notStored", by: "mine" });
  });

  it("says the latest save was not stored when the read after its 409 shows an earlier lost save (review class E)", async () => {
    const { calls, controller, state } = await opened();
    // D1, lost; the read is still at r3.
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    calls[2]!.resolve(policy("example.org", 3));
    await flush();
    // D2 against r3; meanwhile D1 lands as r4, so D2 gets 409.
    controller.setBlockEncrypted(true);
    void controller.save();
    calls[3]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    calls[4]!.resolve(policy("example.org", 4, { enabled: false, saveId: calls[1]!.body!.saveId }));
    await flush();
    // D1 is the base; D2 is not stored, its edits kept to save again, and no "saved".
    expect(state().confirmed).toBe(0);
    expect(state().conflict).toBeNull();
    expect(state().base?.revision).toBe(4);
    expect(state().draft).toMatchObject({ enabled: false, blockEncrypted: true });
    expect(state().attempts.at(-1)).toMatchObject({ saveId: calls[3]!.body!.saveId, outcome: "conflict", decided: true });
    // Said as an earlier save of this admin, not another administrator (review E).
    expect(outcomeView(state())).toEqual({ kind: "notStored", by: "mine" });
    void controller.save();
    expect(calls[5]!.body?.expectedRevision).toBe(4);
  });

  it("tells nothing about a save from an earlier visit of a domain (model seed 33)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    controller.open("acme.example");
    controller.open("example.org");
    const read = calls.at(-1)!;
    expect(read).toMatchObject({ kind: "get", domain: "example.org" });
    // The old save landed meanwhile: that is what is stored now, not news of a save made here.
    read.resolve(policy("example.org", 4, { enabled: false, saveId: calls[1]!.body!.saveId }));
    await flush();
    expect(state().confirmed).toBe(0);
  });

  it("still says the 409 save is not stored after its deciding read fails, and decides on the next read (review A)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    calls[2]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    expect(outcomeView(state()).kind).toBe("notStoredUnchecked");
    // Check again: another administrator saved r4. A conflict, with the edits offered.
    controller.refresh();
    calls[3]!.resolve(policy("example.org", 4, { blockEncrypted: true, saveId: "other" }));
    await flush();
    expect(state().conflict?.mine).toMatchObject({ enabled: false });
    expect(state().draft).toMatchObject({ enabled: true, blockEncrypted: true });
  });

  it("says a lost save may have been saved, with Check again, once no read is on its way (review B)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    expect(outcomeView(state()).kind).toBe("checking");
    calls[2]!.reject(new ProblemError(503, { code: "server.error" }));
    await flush();
    // The failed read changes no outcome: still unknown, said as such.
    expect(state().attempts.at(-1)?.outcome).toBe("unknown");
    expect(outcomeView(state()).kind).toBe("unconfirmed");
    controller.refresh();
    expect(outcomeView(state()).kind).toBe("checking");
  });

  it("settles a lost save when a read shows the domain created again, at revision 0 (review D)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    calls[2]!.resolve(policy("example.org", 0));
    await flush();
    expect(state().attempts.at(-1)?.outcome).toBe("neverLanded");
    // The domain was created again: a conflict with what it holds now.
    expect(state().conflict?.mine).toMatchObject({ enabled: false });
    expect(state().saved?.revision).toBe(0);
  });

  it("lists only the admin's own changes in a conflict, from the policy the edits were made from (review T1)", async () => {
    const { calls, controller, state } = await opened();
    controller.setUseDefaults(false);
    controller.add(["iso"]);
    // A read while the edits are unsaved: another administrator removed exe (r4); base stays r3 (rule 3).
    controller.refresh();
    calls[1]!.resolve(policy("example.org", 4, { useDefaults: false, extensions: ["bat", "js"], saveId: "other" }));
    await flush();
    void controller.save();
    calls[2]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    calls[3]!.resolve(policy("example.org", 4, { useDefaults: false, extensions: ["bat", "js"], saveId: "other" }));
    await flush();
    const conflict = state().conflict!;
    expect(conflict.from.revision).toBe(3);
    expect(changesOf(conflict.from, conflict.mine)).toEqual({ useDefaults: false, added: ["iso"], removed: [] });
  });

  it("moves base to an earlier save of this page a read names, after an undecided 409 and later edits (review T2)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new NetworkError(new TypeError("Failed to fetch")));
    await flush();
    calls[2]!.resolve(policy("example.org", 3));
    await flush();
    controller.setBlockEncrypted(true);
    void controller.save();
    calls[3]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    calls[4]!.reject(new ProblemError(503, { code: "server.error" }));
    await flush();
    controller.setUseDefaults(false);
    controller.remove("bat");
    controller.refresh();
    calls[5]!.resolve(policy("example.org", 4, { enabled: false, saveId: calls[1]!.body!.saveId }));
    await flush();
    expect(state().base?.revision).toBe(4);
  });

  it("adopts a read showing exactly the draft after an undecided 409 and later edits (review T3)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    calls[2]!.reject(new ProblemError(503, { code: "server.error" }));
    await flush();
    controller.setEnabled(true);
    controller.setBlockEncrypted(true);
    controller.refresh();
    calls[3]!.resolve(policy("example.org", 4, { blockEncrypted: true, saveId: "other" }));
    await flush();
    expect(isDirty(state())).toBe(false);
  });

  it("clears a read's failure when the next read starts (review D1)", async () => {
    const { calls, controller, state } = await opened();
    controller.refresh();
    calls[1]!.reject(new ProblemError(503, { code: "server.error" }));
    await flush();
    expect(state().loadError).not.toBeNull();
    controller.refresh();
    expect(state()).toMatchObject({ loading: true, loadError: null });
  });

  it("has no unsaved edits once an edit makes the draft exactly the policy read last (model seed 46)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    // Read meanwhile: another administrator turned blocking off and archives on (r4); base stays r3.
    controller.refresh();
    calls[1]!.resolve(policy("example.org", 4, { enabled: false, blockEncrypted: true, saveId: "other" }));
    await flush();
    expect(state().base?.revision).toBe(3);
    // One more edit makes the form exactly what is stored, without passing through r3.
    controller.setBlockEncrypted(true);
    expect(isDirty(state())).toBe(false);
    expect(state().base?.revision).toBe(4);
    expect(await controller.save()).toBe("refused");
  });

  it("stores a save a read names after it was taken as never landed, as after a domain created again (review D4)", async () => {
    const { calls, controller, expire, state } = await opened("example.org", policy("example.org", 0));
    controller.setBlockEncrypted(true);
    void controller.save();
    const put = calls[1]!;
    expire();
    await flush();
    // Another administrator saved r7 meanwhile: taken as never landed, and the conflict opens.
    calls[2]!.resolve(policy("example.org", 7, { enabled: false, saveId: "other-1" }));
    await flush();
    expect(state().attempts[0]!.outcome).toBe("neverLanded");
    // The domain is created again (r0), and the late save lands on it.
    controller.refresh();
    calls[3]!.resolve(policy("example.org", 8, { blockEncrypted: true, saveId: put.body!.saveId }));
    await flush();
    expect(state().attempts[0]!.outcome).toBe("stored");
    expect(state().saved?.saveId).toBe(put.body!.saveId);
  });

  it("confirms nothing when a read equals edits that were never sent (review L4)", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    controller.refresh();
    calls[1]!.resolve(policy("example.org", 4, { enabled: false }));
    await flush();
    expect(state().confirmed).toBe(0);
    expect(isDirty(state())).toBe(false);
    expect(state().base?.revision).toBe(4);
  });

  it("does not confirm a save the server refused outright, even when a read shows the same", async () => {
    const { calls, controller, state } = await opened();
    controller.setEnabled(false);
    const outcome = controller.save();
    calls[1]!.reject(new ProblemError(403, { code: "admin.forbidden" }));
    await outcome;
    controller.refresh();
    calls[2]!.resolve(policy("example.org", 4, { enabled: false }));
    await flush();
    expect(state().confirmed).toBe(0);
  });

  it("makes save ids the contract allows, a new one each time", () => {
    const ids = new Set(Array.from({ length: 50 }, () => randomSaveId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("sends a new save id with each attempt", async () => {
    const { calls, controller } = await opened();
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.reject(new ProblemError(403, { code: "admin.forbidden" }));
    await flush();
    void controller.save();
    expect([calls[1]!.body!.saveId, calls[2]!.body!.saveId]).toEqual(["save1", "save2"]);
  });

  it("adds the built-in types to the custom list and keeps the administrator's own (review: Add the default types)", async () => {
    const { controller, state } = await opened("example.org", policy("example.org", 3, { useDefaults: false, extensions: ["exe", "pkg"] }));
    controller.addDefaults();
    expect(state().draft?.custom).toEqual(["bat", "exe", "js", "pkg"]);
    expect(state().draft?.useDefaults).toBe(false);
  });

  it("takes no edits while a conflict is open, and reapplies on top of what is stored then (model seed 1393)", async () => {
    const { calls, controller, state } = await opened("example.org", policy("example.org", 3, { useDefaults: false, extensions: ["exe", "js"] }));
    controller.setBlockEncrypted(true);
    void controller.save();
    calls[1]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    calls[2]!.resolve(policy("example.org", 4, { useDefaults: false, extensions: ["exe", "iso", "js"], saveId: "other-1" }));
    await flush();
    expect(state().conflict).not.toBeNull();
    // The form shows what is stored and takes no edits: none could be made on a policy older than the stored one.
    controller.setBlockEncrypted(true);
    controller.add(["lnk"]);
    expect(state().draft).toEqual({ enabled: true, useDefaults: false, custom: ["exe", "iso", "js"], blockEncrypted: false });
    // Another administrator saves again; the form follows.
    controller.refresh();
    calls[3]!.resolve(policy("example.org", 5, { useDefaults: false, extensions: ["exe", "iso", "js", "msi"], saveId: "other-2" }));
    await flush();
    expect(isDirty(state())).toBe(false);
    controller.reapply();
    // The change listed (block password-protected archives) on top of r5, which the save will expect.
    expect(state().draft).toEqual({ enabled: true, useDefaults: false, custom: ["exe", "iso", "js", "msi"], blockEncrypted: true });
    expect(isDirty(state())).toBe(true);
    void controller.save();
    expect(calls[4]!.body?.expectedRevision).toBe(5);
  });

  it("reapplies exactly the changes it lists: a type the stored default list has keeps it the default list (review 11 M1)", async () => {
    const { calls, controller, state } = await opened("example.org", policy("example.org", 3, { useDefaults: false, extensions: ["exe"], blockEncrypted: true }));
    controller.add(["js"]);
    controller.setBlockEncrypted(false);
    void controller.save();
    calls[1]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    // Another administrator switched to the default list, which blocks .js.
    calls[2]!.resolve(policy("example.org", 4, { useDefaults: true, blockEncrypted: true, saveId: "other-1" }));
    await flush();
    expect(state().conflict).not.toBeNull();
    // Listed: only what the stored policy doesn't have.
    expect(conflictChanges(state())).toEqual({ added: [], removed: [], blockEncrypted: false });
    controller.reapply();
    expect(state().draft).toMatchObject({ useDefaults: true, blockEncrypted: false });
  });

  it("keeps the custom list the form holds while the default list is chosen when a read names an earlier save (CodeRabbit 4985911396)", async () => {
    const { calls, controller, expire, state } = await opened("example.org", policy("example.org", 3));
    // An earlier save of this page, with the default list, goes through.
    controller.setEnabled(false);
    void controller.save();
    calls[1]!.resolve(policy("example.org", 4, { enabled: false, saveId: calls[1]!.body!.saveId }));
    await flush();
    // A second save is lost; its recovery read waits.
    controller.setEnabled(true);
    void controller.save();
    expire();
    await flush();
    expect(calls[3]!.kind).toBe("get");
    // Meanwhile: blocking off again, a custom list with pdf, then the default list again: no unsaved edits.
    controller.setEnabled(false);
    controller.setUseDefaults(false);
    controller.add(["pdf"]);
    controller.setUseDefaults(true);
    expect(isDirty(state())).toBe(false);
    // The read, at the same revision, names the earlier save.
    calls[3]!.resolve(policy("example.org", 4, { enabled: false, saveId: calls[1]!.body!.saveId }));
    await flush();
    controller.setUseDefaults(false);
    expect(state().draft?.custom).toContain("pdf");
  });

  it("lists the custom list Reapply makes when its edits land on a stored default list (review 12)", async () => {
    const { calls, controller, state } = await opened("example.org", policy("example.org", 3, { useDefaults: false, extensions: ["bat", "exe"] }));
    controller.remove("bat");
    void controller.save();
    calls[1]!.reject(new ProblemError(409, { code: "attachments.changed" }));
    await flush();
    // Another administrator switched to the default list.
    calls[2]!.resolve(policy("example.org", 4, { useDefaults: true, saveId: "other-1" }));
    await flush();
    expect(conflictChanges(state())).toEqual({ useDefaults: false, added: [], removed: ["bat"] });
    controller.reapply();
    expect(state().draft).toMatchObject({ useDefaults: false, custom: ["exe", "js"] });
  });

  it("says nothing is saved while a conflict offers the edits, even when their lost save lands late (review 10)", async () => {
    const { calls, controller, expire, state } = await opened("example.org", policy("example.org", 0));
    controller.setBlockEncrypted(true);
    void controller.save();
    const put = calls[1]!;
    expire();
    await flush();
    // Another administrator's save is read past the lost save's base: the conflict opens.
    calls[2]!.resolve(policy("example.org", 7, { enabled: false, saveId: "other-1" }));
    await flush();
    expect(state().conflict).not.toBeNull();
    // The domain was created again and the lost save landed on it; a read names it.
    controller.refresh();
    calls[3]!.resolve(policy("example.org", 8, { blockEncrypted: true, saveId: put.body!.saveId }));
    await flush();
    expect(state().attempts[0]!.outcome).toBe("stored");
    expect(state().draft?.blockEncrypted).toBe(true);
    expect(state().conflict).not.toBeNull();
    expect(state().confirmed).toBe(0);
  });

  it("follows a read naming a late save of this page when the form has no unsaved edits (model seed 693)", async () => {
    const { calls, controller, expire, state } = await opened("example.org", policy("example.org", 3));
    controller.setEnabled(false);
    void controller.save();
    const put = calls[1]!;
    expire();
    await flush();
    // The read after the time limit shows the policy unchanged: the save may still land.
    calls[2]!.resolve(policy("example.org", 3));
    await flush();
    // The administrator undoes the edit: nothing unsaved.
    controller.setEnabled(true);
    expect(isDirty(state())).toBe(false);
    // The save lands late; a read names it.
    controller.refresh();
    calls[3]!.resolve(policy("example.org", 4, { enabled: false, saveId: put.body!.saveId }));
    await flush();
    // The form shows it, with no edits the administrator never made.
    expect(state().draft?.enabled).toBe(false);
    expect(state().base?.revision).toBe(4);
    expect(isDirty(state())).toBe(false);
  });
});
