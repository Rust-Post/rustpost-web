import { MethodError, NetworkError, ProblemError, type BatchResult, type Identity, type JmapClient, type KeyType } from "@rustpost/jmap-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_ID, identities } from "../mock/data.ts";
import { deferred } from "../test/deferred.ts";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { recipient } from "./addresses.ts";
import { DraftController, PROGRESS_MS, UPLOAD_IDLE_MS, serverLimit, type ProtectedHooks, type Timers } from "./draft.ts";
import { moveToSent } from "./moveToSent.ts";
import { ComposeSessions } from "./sessions.ts";

/** Timers that only fire when the test says so: no real waiting, no flakiness. */
function manualTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>();
  const armed = new Map<number, number>();
  let next = 0;
  const timers: Timers = {
    setTimeout: (fn, ms) => {
      armed.set(ms, (armed.get(ms) ?? 0) + 1);
      pending.set(++next, { fn, ms });
      return next;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
  };
  return {
    timers,
    get count() {
      return pending.size;
    },
    /** How many timers of this duration were ever set. */
    armedOf(ms: number) {
      return armed.get(ms) ?? 0;
    },
    /** How many timers of this duration are set. */
    countOf(ms: number) {
      return [...pending.values()].filter((timer) => timer.ms === ms).length;
    },
    /** Runs every timer that is due now. */
    flush() {
      const due = [...pending.values()];
      pending.clear();
      due.forEach(({ fn }) => fn());
    },
    /** Runs the timers of this duration: that much time passed for them. */
    fire(ms: number) {
      const due = [...pending].filter(([, timer]) => timer.ms === ms);
      for (const [handle] of due) pending.delete(handle);
      due.forEach(([, { fn }]) => fn());
    },
  };
}

function setup(options: { identities?: Identity[]; canSend?: boolean; maxAttachmentsBytes?: number; maxUploadBytes?: number; maxConcurrentUploads?: number } = {}) {
  const { client, server } = mockClient({ canSend: options.canSend });
  const clock = manualTimers();
  let saved = 0;
  const list = options.identities ?? identities();
  const controller = new DraftController(
    {
      client,
      accountId: ACCOUNT_ID,
      mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent),
      identities: () => list,
      timers: clock.timers,
      onSaved: () => saved++,
      maxAttachmentsBytes: options.maxAttachmentsBytes,
      maxUploadBytes: options.maxUploadBytes,
      maxConcurrentUploads: options.maxConcurrentUploads,
    },
    { identityId: "I1", html: "<p></p>" },
  );
  /** Waits until every upload has finished (polls; no fixed delays). */
  const uploaded = () => vi.waitFor(() => expect(controller.getState().attachments.some((attachment) => attachment.status === "uploading")).toBe(false));
  return { client, server, clock, controller, savedCount: () => saved, uploaded };
}

/** Does `act` in place of the next request that submits a message: `go` makes it, with its arguments changed by `patch`. */
function onSubmit(client: JmapClient, act: (go: () => Promise<BatchResult>, signal?: AbortSignal) => Promise<BatchResult>, patch = (args: object): object => args) {
  // On top of what a test put there before.
  const batch = vi.isMockFunction(client.batch) ? (vi.mocked(client.batch).getMockImplementation() as () => ReturnType<JmapClient["batch"]>) : client.batch.bind(client);
  let next = true;
  vi.spyOn(client, "batch").mockImplementation(() => {
    const real = batch();
    const call = real.call.bind(real);
    const send = real.send.bind(real);
    let submits = false;
    real.call = ((name: string, args: object) => {
      submits ||= name === "EmailSubmission/set";
      return call(name as never, (submits && next ? patch(args) : args) as never);
    }) as typeof real.call;
    real.send = (signal) => {
      if (!submits || !next) return send(signal);
      next = false;
      return act(() => send(signal), signal);
    };
    return real;
  });
}

const offline = () => Promise.reject(new TypeError("network"));

/** What the server answers, except that the method fails. */
async function failing(go: () => Promise<BatchResult>): Promise<BatchResult> {
  const result = await go();
  result.get = () => {
    throw new Error("serverFail");
  };
  return result;
}

describe("DraftController", () => {
  it("does not save an untouched draft, and saves a few seconds after a change", async () => {
    const { controller, clock, server } = setup();
    expect(clock.count).toBe(0);
    controller.update({ subject: "Plan", to: [recipient({ name: null, email: "ana@example.org" })] });
    controller.update({ html: "<p>Hello <strong>Ana</strong></p>" });
    expect(clock.count).toBe(1); // one timer, however many changes
    expect(server.requests).toHaveLength(0);
    clock.flush();
    await controller.save();
    expect(controller.getState()).toMatchObject({ saveStatus: "saved", dirty: false });
    const [call] = server.requests.at(-1)!.methodCalls;
    expect(call![0]).toBe("Email/set");
    const create = (call![1].create as Record<string, Record<string, unknown>>).d1!;
    expect(create).toMatchObject({
      mailboxIds: { [MAILBOX.drafts]: true },
      keywords: { $draft: true, $seen: true },
      from: [{ name: "Demo User", email: "demo@rustpost.test" }],
      to: [{ name: null, email: "ana@example.org" }],
      subject: "Plan",
      htmlBody: [{ partId: "html", type: "text/html" }],
      textBody: [{ partId: "text", type: "text/plain" }],
    });
    const bodies = create.bodyValues as Record<string, { value: string }>;
    expect(bodies.html!.value).toContain("<p>Hello <strong>Ana</strong></p>");
    expect(bodies.text!.value).toBe("Hello Ana");
    expect(call![1].destroy).toBeUndefined();
  });

  it("updates a saved draft by creating the new version, then destroying the old one", async () => {
    const { controller, client, server, clock } = setup();
    controller.update({ subject: "First" });
    await controller.save();
    const first = controller.getState().draftId!;
    expect(server.emails.find((email) => email.id === first)?.mailboxIds).toEqual({ [MAILBOX.drafts]: true });

    controller.update({ subject: "Second" });
    clock.flush();
    await controller.save();
    expect(server.requests.slice(-2).map((request) => request.methodCalls.map(([, args]) => Object.keys(args)))).toEqual([[["accountId", "create"]], [["accountId", "destroy"]]]);
    expect(server.requests.at(-1)!.methodCalls[0]![1]).toMatchObject({ destroy: [first] });
    const second = controller.getState().draftId!;
    expect(second).not.toBe(first);
    expect(server.emails.some((email) => email.id === first)).toBe(false);
    expect(server.emails.find((email) => email.id === second)?.subject).toBe("Second");

    // One that is gone, destroyed here or elsewhere, is not asked for again.
    const destroyed = () => server.requests.at(-1)!.methodCalls[0]![1].destroy;
    controller.update({ subject: "Third" });
    await controller.save();
    expect(destroyed()).toEqual([second]);
    const third = controller.getState().draftId!;
    await client.call("Email/set", { accountId: ACCOUNT_ID, destroy: [third] });
    for (const subject of ["Fourth", "Fifth"]) {
      controller.update({ subject });
      await controller.save();
    }
    expect(destroyed()).not.toContain(third);
  });

  it("stores the message and sends it with ifInState, onSuccessUpdateEmail and the submission capability", async () => {
    const { controller, server } = setup();
    controller.update({ to: [recipient({ name: "Demo", email: "demo@rustpost.test" })], subject: "Ping", html: "<p>Hi</p>" });
    await controller.save();
    const draftId = controller.getState().draftId!;
    controller.update({ html: "<p>Hi again</p>" });
    const before = server.requests.length;
    const outcome = await controller.send();
    expect(outcome.ok).toBe(true);
    const [look, store, submission] = server.requests.slice(before);
    expect(look!.methodCalls).toEqual([["EmailSubmission/get", expect.objectContaining({ ids: [] }), expect.any(String)]]);
    expect(store!.methodCalls.map(([name]) => name)).toEqual(["Email/set"]);
    expect(store!.methodCalls[0]![1]).not.toHaveProperty("destroy");
    expect(submission!.using).toEqual(["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"]);
    expect(submission!.methodCalls[0]).toEqual([
      "EmailSubmission/set",
      {
        accountId: ACCOUNT_ID,
        ifInState: "s0",
        create: { s1: { identityId: "I1", emailId: expect.any(String) as string } },
        onSuccessUpdateEmail: {
          "#s1": { [`mailboxIds/${MAILBOX.drafts}`]: null, [`mailboxIds/${MAILBOX.sent}`]: true, "keywords/$draft": null },
        },
      },
      expect.any(String),
    ]);
    const sent = server.emails.find((email) => email.subject === "Ping" && email.mailboxIds[MAILBOX.sent]);
    await vi.waitFor(() => expect(server.emails.some((email) => email.id === draftId)).toBe(false));
    expect(sent?.keywords.$draft).toBeUndefined();
    expect(server.emails.some((email) => email.subject === "Ping" && email.mailboxIds[MAILBOX.inbox])).toBe(true);
  });

  it("submits the saved draft directly when nothing changed since", async () => {
    const { controller, server } = setup();
    controller.update({ to: [recipient({ name: null, email: "a@example.org" })], subject: "Saved" });
    await controller.save();
    const draftId = controller.getState().draftId!;
    await controller.send();
    const request = server.requests.at(-1)!;
    expect(request.methodCalls.map(([name]) => name)).toEqual(["EmailSubmission/set"]);
    expect(request.methodCalls[0]![1]).toMatchObject({ create: { s1: { emailId: draftId } } });
  });

  it("checks recipients and uploads before sending", async () => {
    const { controller } = setup();
    expect(await controller.send()).toEqual({ ok: false, problem: "noRecipients" });
    controller.update({ to: [recipient({ name: null, email: "not-an-address" })] });
    expect(await controller.send()).toEqual({ ok: false, problem: "invalidRecipients" });
  });

  it("returns the server's SetError when sending is refused", async () => {
    const { controller } = setup({ canSend: false });
    controller.update({ to: [recipient({ name: null, email: "a@example.org" })], subject: "x" });
    const outcome = await controller.send();
    expect(outcome).toMatchObject({ ok: false, setError: { type: "forbiddenToSend" } });
    // The stored copy is kept as the draft, so nothing is lost.
    expect(controller.getState().draftId).toBeTruthy();
  });

  it("uploads attachments, refuses files over the limit and references blobs in the draft", async () => {
    const { controller, server, uploaded } = setup();
    const [added] = controller.addFiles([{ blob: new Blob(["hello"], { type: "text/plain" }), name: "notes.txt", type: "text/plain" }]);
    const big = { size: 60_000_000, type: "video/mp4" } as Blob;
    const [tooBig] = controller.addFiles([{ blob: big, name: "movie.mp4", type: "video/mp4" }]);
    expect(tooBig).toMatchObject({ status: "error", error: "tooLarge" });
    await uploaded();
    const ready = controller.getState().attachments.find((attachment) => attachment.key === added!.key)!;
    expect(ready).toMatchObject({ status: "ready", size: 5 });
    expect(server.blob(ready.blobId!)).toBeTruthy();
    const object = controller.emailObject();
    expect(object.attachments).toEqual([{ blobId: ready.blobId, name: "notes.txt", type: "text/plain", disposition: "attachment" }]);
  });

  describe("uploads with a time limit, a few at once (rule 11)", () => {
    const file = (name: string, n = 2) => ({ blob: new Blob([new Uint8Array(n)]), name, type: "application/octet-stream" });
    /** Uploads that end only when the test says so. */
    function heldUploads(client: JmapClient) {
      const calls: { name: string; signal?: AbortSignal; onProgress?: (loaded: number, total: number) => void; answer: ReturnType<typeof deferred<{ blobId: string; size: number }>> }[] = [];
      vi.spyOn(client, "upload").mockImplementation((blob, _type, options = {}) => {
        const answer = deferred<{ blobId: string; size: number }>();
        options.signal?.addEventListener("abort", () => answer.reject(new DOMException("Aborted", "AbortError")));
        calls.push({ name: (blob as File).name ?? "", signal: options.signal, onProgress: options.onProgress, answer });
        return answer.promise as never;
      });
      return calls;
    }
    const states = (controller: DraftController) => controller.getState().attachments.map((part) => `${part.name}:${part.queued ? "queued" : (part.error ?? part.status)}`);

    it("runs at most the uploads the server allows at once, and starts the others in their order as each one ends", async () => {
      const { client, controller } = setup({ maxConcurrentUploads: 2 });
      const calls = heldUploads(client);
      controller.addFiles(["a", "b", "c", "d"].map((name) => file(name)));
      expect(calls).toHaveLength(2);
      expect(states(controller)).toEqual(["a:uploading", "b:uploading", "c:queued", "d:queued"]);
      calls[1]!.answer.resolve({ blobId: "Bb", size: 2 });
      await vi.waitFor(() => expect(calls).toHaveLength(3));
      expect(states(controller)).toEqual(["a:uploading", "b:ready", "c:uploading", "d:queued"]);
      // Still uploading as far as sending goes.
      expect(controller.unfinished()).toBe("uploading");
    });

    it("never runs more than four at once, whatever the server allows, and at least one", () => {
      expect(setup({ maxConcurrentUploads: 50 }).controller.uploadSlots).toBe(4);
      expect(setup({ maxConcurrentUploads: 0 }).controller.uploadSlots).toBe(1);
      expect(setup().controller.uploadSlots).toBe(4);
    });

    it("gives up an upload that sends nothing for the time limit, and lets the next one start", async () => {
      const { client, clock, controller } = setup({ maxConcurrentUploads: 1 });
      const calls = heldUploads(client);
      controller.addFiles([file("stuck"), file("next")]);
      expect(clock.countOf(UPLOAD_IDLE_MS)).toBe(1);
      clock.fire(UPLOAD_IDLE_MS);
      expect(calls[0]!.signal!.aborted).toBe(true);
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "failed", retry: true });
      expect(controller.unfinished()).toBe("uploading");
      // The first one's time limit is gone with it; the second has its own.
      expect(clock.countOf(UPLOAD_IDLE_MS)).toBe(1);
    });

    it("starts the time limit again whenever bytes go, and keeps none once the upload ends", async () => {
      const { client, clock, controller } = setup();
      const calls = heldUploads(client);
      controller.addFiles([file("slow")]);
      calls[0]!.onProgress!(1, 2);
      // The time limit was set anew, and the one before let go.
      expect(clock.armedOf(UPLOAD_IDLE_MS)).toBe(2);
      expect(clock.countOf(UPLOAD_IDLE_MS)).toBe(1);
      expect(calls[0]!.signal!.aborted).toBe(false);
      calls[0]!.answer.resolve({ blobId: "B1", size: 2 });
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("ready"));
      expect(clock.countOf(UPLOAD_IDLE_MS)).toBe(0);
      expect(clock.countOf(PROGRESS_MS)).toBe(0);
    });

    it("sets no time limit again for progress that comes after the upload ended", async () => {
      const { client, clock, controller } = setup();
      const calls = heldUploads(client);
      controller.addFiles([file("done")]);
      calls[0]!.answer.resolve({ blobId: "B1", size: 2 });
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("ready"));
      calls[0]!.onProgress!(1, 2);
      expect(clock.countOf(UPLOAD_IDLE_MS)).toBe(0);
      // Nor is it shown: the part arrived whole.
      clock.fire(PROGRESS_MS);
      expect(controller.getState().attachments[0]!.loaded).toBe(2);
    });

    it("offers no new try for a file the server refused as too large", async () => {
      const { client, controller } = setup();
      vi.spyOn(client, "upload").mockRejectedValue(new ProblemError(413, {}, null));
      controller.addFiles([file("huge")]);
      await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "tooLarge" }));
      expect(controller.getState().attachments[0]!.retry).toBeUndefined();
    });

    it("uploads once a file that waits its turn while Encrypt goes off, on and off again", async () => {
      const { client } = setup();
      const calls = heldUploads(client);
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), maxConcurrentUploads: 1, protected: { save: vi.fn(), send: vi.fn() } },
        { identityId: "I1", html: "<p></p>", encrypt: true },
      );
      controller.addFiles([file("a"), file("b")]);
      controller.setSecurity({ encrypt: false });
      controller.setSecurity({ encrypt: true });
      controller.setSecurity({ encrypt: false });
      calls[0]!.answer.resolve({ blobId: "Ba", size: 2 });
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      calls[1]!.answer.resolve({ blobId: "Bb", size: 2 });
      await vi.waitFor(() => expect(controller.getState().attachments.every((part) => part.status === "ready")).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toHaveLength(2);
    });

    it("refuses as too large, with nothing to try again, a 413 that comes as the time limit ends (review of #26)", async () => {
      const { client, clock, controller } = setup();
      const calls = heldUploads(client);
      controller.addFiles([file("huge")]);
      calls[0]!.answer.reject(new ProblemError(413, {}, null));
      clock.fire(UPLOAD_IDLE_MS);
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("error"));
      // The time limit came first in the controller: what it decides then stands.
      expect(controller.getState().attachments[0]!.error).toBe("failed");
      // A 413 that comes first is a size, not a stall.
      const second = setup();
      const held = heldUploads(second.client);
      second.controller.addFiles([file("huge")]);
      held[0]!.answer.reject(new ProblemError(413, {}, null));
      await vi.waitFor(() => expect(second.controller.getState().attachments[0]).toMatchObject({ status: "error", error: "tooLarge" }));
      second.clock.fire(UPLOAD_IDLE_MS);
      expect(second.controller.getState().attachments[0]!.retry).toBeUndefined();
    });

    it("fails the part and frees its slot at the time limit, even if the transport never gives up (review of #26)", async () => {
      const { client, clock, controller } = setup({ maxConcurrentUploads: 1 });
      const calls: { resolve: (value: { blobId: string; size: number }) => void }[] = [];
      // A transport that ignores the abort: its promise never settles.
      vi.spyOn(client, "upload").mockImplementation(() => new Promise((resolve) => calls.push({ resolve: resolve as never })) as never);
      controller.addFiles([file("stuck"), file("next")]);
      clock.fire(UPLOAD_IDLE_MS);
      expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "failed", retry: true });
      expect(calls).toHaveLength(2);
      expect(controller.getState().attachments[1]!.queued).toBeUndefined();
      // Its answer, when it comes at last, is too late.
      calls[0]!.resolve({ blobId: "Blate", size: 2 });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "failed" });
    });

    it("starts a part tried again from nothing, and refuses it as too large without another try (review M10, M12)", async () => {
      const { client, clock, controller } = setup();
      const calls = heldUploads(client);
      const [part] = controller.addFiles([file("again", 100)]);
      calls[0]!.onProgress!(60, 100);
      clock.fire(PROGRESS_MS);
      clock.fire(UPLOAD_IDLE_MS);
      controller.retryAttachment(part!.key);
      expect(controller.getState().attachments[0]).toMatchObject({ status: "uploading", loaded: 0 });
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      calls[1]!.answer.reject(new ProblemError(413, {}, null));
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.error).toBe("tooLarge"));
      expect(controller.getState().attachments[0]!.retry).toBeUndefined();
    });

    it("lets a failed upload in when Encrypt is turned on, as it needs no upload any more (review of #26)", async () => {
      const { client, clock } = setup();
      heldUploads(client);
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { save: vi.fn(), send: vi.fn() } },
        { identityId: "I1", html: "<p></p>" },
      );
      controller.addFiles([file("plain")]);
      clock.fire(UPLOAD_IDLE_MS);
      expect(controller.getState().attachments[0]).toMatchObject({ error: "failed", retry: true });
      controller.setSecurity({ encrypt: true });
      expect(controller.getState().attachments[0]).toMatchObject({ status: "ready" });
      expect(controller.getState().attachments[0]!.local).toBeInstanceOf(Blob);
    });

    it("tells listeners only of decided states while uploads wait their turn (review M20)", async () => {
      const { client, controller } = setup({ maxConcurrentUploads: 1, maxAttachmentsBytes: 4 });
      const calls = heldUploads(client);
      const [a] = controller.addFiles([file("a", 3), file("b", 3), file("c", 1)]);
      const wrong: string[] = [];
      controller.subscribe(() => {
        const state = controller.getState();
        const waiting = state.attachments.filter((part) => part.error === "overTotal").length;
        if (state.waiting !== waiting) wrong.push(`${state.waiting} told, ${waiting} waiting`);
      });
      controller.removeAttachment(a!.key);
      calls[0]!.answer.resolve({ blobId: "Ba", size: 3 });
      await vi.waitFor(() => expect(calls.length).toBeGreaterThan(1));
      expect(wrong).toEqual([]);
    });

    describe("an upload that does not get through while Encrypt is on (second review of #26)", () => {
      function encrypted(encrypt: boolean) {
        const { client, clock } = setup();
        const calls = heldUploads(client);
        const controller = new DraftController(
          { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { save: vi.fn(), send: vi.fn() } },
          { identityId: "I1", html: "<p></p>", encrypt },
        );
        return { controller, clock, calls };
      }

      it("keeps the bytes here when its time limit ends it", async () => {
        const { controller, clock } = encrypted(true);
        controller.addFiles([file("kept")]);
        controller.setSecurity({ encrypt: false });
        controller.setSecurity({ encrypt: true });
        clock.fire(UPLOAD_IDLE_MS);
        expect(controller.getState().attachments[0]).toMatchObject({ status: "ready" });
        expect(controller.unfinished()).toBeNull();
      });

      it("keeps the bytes here when it fails, whether Encrypt came before or after the failure", async () => {
        for (const encryptFirst of [true, false]) {
          const { controller, calls } = encrypted(false);
          controller.addFiles([file("plain")]);
          if (encryptFirst) controller.setSecurity({ encrypt: true });
          calls[0]!.answer.reject(new NetworkError(new Error("offline")));
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (!encryptFirst) controller.setSecurity({ encrypt: true });
          expect(controller.getState().attachments[0]!.status, `Encrypt ${encryptFirst ? "before" : "after"}`).toBe("ready");
        }
      });

      it("refuses a part the server found too large, whether Encrypt came before or after the 413 (review of #32)", async () => {
        for (const encryptFirst of [true, false]) {
          const { controller, calls } = encrypted(false);
          controller.addFiles([file("huge")]);
          if (encryptFirst) controller.setSecurity({ encrypt: true });
          calls[0]!.answer.reject(new ProblemError(413, {}, null));
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (!encryptFirst) controller.setSecurity({ encrypt: true });
          // Encrypted, the message only grows: it would be refused all the same.
          expect(controller.getState().attachments[0], `Encrypt ${encryptFirst ? "before" : "after"}`).toMatchObject({ status: "error", error: "tooLarge" });
          expect(controller.getState().attachments[0]!.retry).toBeUndefined();
        }
      });

      it("keeps refusing a part with its bytes here that the server found too large once Encrypt was off (review of #32)", async () => {
        const { controller, calls } = encrypted(true);
        controller.addFiles([file("huge")]);
        controller.setSecurity({ encrypt: false });
        calls[0]!.answer.reject(new ProblemError(413, {}, null));
        await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "tooLarge" }));
        controller.setSecurity({ encrypt: true });
        expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "tooLarge" });
      });
    });

    describe("whether what holds the message back was all refused as too large (second review of #32)", () => {
      it("looks only at the parts that go out: an image taken out of the body counts no more", async () => {
        const { client, controller } = setup();
        const calls = heldUploads(client);
        controller.addFiles([file("doc")]);
        const [image] = controller.addFiles([file("image")], true);
        controller.update({ html: `<p>x<img src="${image!.previewUrl}" data-cid="${image!.cid}"></p>` });
        calls[0]!.answer.reject(new ProblemError(413, {}, null));
        calls[1]!.answer.reject(new NetworkError(new Error("offline")));
        await vi.waitFor(() => expect(controller.getState().attachments.every((part) => part.status === "error")).toBe(true));
        // The image failed for another reason: adding it again may help.
        expect(controller.failedAsTooLarge()).toBe(false);
        controller.update({ html: "<p>x</p>" });
        expect(controller.unfinished()).toBe("attachmentFailed");
        expect(controller.failedAsTooLarge()).toBe(true);
      });

      it("is not so when nothing failed, and an image of the body has no part", () => {
        const { controller } = setup();
        controller.update({ html: '<p>x<img src="blob:x/gone" data-cid="gone@rustpost"></p>' });
        expect(controller.unfinished()).toBe("attachmentFailed");
        expect(controller.failedAsTooLarge()).toBe(false);
      });
    });

    it("keeps no bytes of a removed part, whether its upload failed before or after it was removed (review of #32)", async () => {
      for (const failFirst of [true, false]) {
        const { client, controller } = setup();
        const calls = heldUploads(client);
        const { blob } = file("gone");
        const set = vi.spyOn(Map.prototype, "set");
        controller.addFiles([{ blob, name: "gone", type: "application/octet-stream" }]);
        const { key } = controller.getState().attachments[0]!;
        if (failFirst) {
          calls[0]!.answer.reject(new NetworkError(new Error("offline")));
          await vi.waitFor(() => expect(controller.getState().attachments[0]!.retry).toBe(true));
        }
        controller.removeAttachment(key);
        if (!failFirst) calls[0]!.answer.reject(new NetworkError(new Error("offline")));
        await new Promise((resolve) => setTimeout(resolve, 0));
        const holding = set.mock.contexts.filter((map) => [...(map as Map<unknown, unknown>).values()].includes(blob));
        set.mockRestore();
        expect(holding, `failed ${failFirst ? "before" : "after"} it was removed`).toEqual([]);
      }
    });

    it("keeps no bytes for a new try once the composer is gone (second review of #26)", async () => {
      const { client, controller } = setup();
      heldUploads(client);
      const { blob } = file("big");
      controller.addFiles([{ blob, name: "big", type: "application/octet-stream" }]);
      const kept = vi.spyOn(Map.prototype, "set");
      controller.dispose();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const holding = kept.mock.calls.filter(([, value]) => value === blob);
      kept.mockRestore();
      expect(holding).toEqual([]);
    });

    it("changes nothing when the upload of a removed part answers late (second review of #26)", async () => {
      const { client, controller } = setup({ maxConcurrentUploads: 2 });
      // A transport that does not hear of the abort: each upload reaches the server when the test says.
      const upload = client.upload.bind(client);
      const calls: (() => void)[] = [];
      vi.spyOn(client, "upload").mockImplementation(
        (blob, type) =>
          new Promise((resolve, reject) => {
            calls.push(() => void upload(blob, type).then(resolve, reject));
          }) as never,
      );
      const [gone] = controller.addFiles([file("gone"), file("stays")]);
      controller.removeAttachment(gone!.key);
      calls[1]!();
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("ready"));
      expect(await controller.save()).toBe(true);
      expect(controller.getState().dirty).toBe(false);
      calls[0]!();
      await new Promise((resolve) => setTimeout(resolve, 20));
      // The answer for the removed part is no change to save.
      expect(controller.getState().dirty).toBe(false);
    });

    it("shows how far uploads got at most every PROGRESS_MS, in one change", () => {
      const { client, clock, controller } = setup();
      const calls = heldUploads(client);
      controller.addFiles([file("a", 100), file("b", 100)]);
      const heard = vi.fn();
      controller.subscribe(heard);
      for (let loaded = 1; loaded <= 50; loaded++) {
        calls[0]!.onProgress!(loaded, 100);
        calls[1]!.onProgress!(loaded * 2, 100);
      }
      expect(heard).not.toHaveBeenCalled();
      clock.fire(PROGRESS_MS);
      expect(heard).toHaveBeenCalledTimes(1);
      expect(controller.getState().attachments.map((part) => part.loaded)).toEqual([50, 100]);
    });

    it("tries a failed upload again, and it is sent this time", async () => {
      const { client, clock, controller } = setup();
      const calls = heldUploads(client);
      const [part] = controller.addFiles([file("again")]);
      clock.fire(UPLOAD_IDLE_MS);
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.error).toBe("failed"));
      controller.retryAttachment(part!.key);
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      expect(states(controller)).toEqual(["again:uploading"]);
      calls[1]!.answer.resolve({ blobId: "B2", size: 2 });
      await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ status: "ready", blobId: "B2" }));
      expect(controller.getState().attachments[0]!.retry).toBeUndefined();
    });

    it("lets a part tried again wait for room when others took it meanwhile (rule 10)", async () => {
      const { client, clock, controller } = setup({ maxAttachmentsBytes: 4 });
      heldUploads(client);
      const [first] = controller.addFiles([file("first", 3)]);
      clock.fire(UPLOAD_IDLE_MS);
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.error).toBe("failed"));
      controller.addFiles([file("second", 3)]);
      controller.retryAttachment(first!.key);
      expect(states(controller)).toEqual(["first:overTotal", "second:uploading"]);
    });

    it("does not start the upload of a part removed while it waited its turn", async () => {
      const { client, controller } = setup({ maxConcurrentUploads: 1 });
      const calls = heldUploads(client);
      const [, second] = controller.addFiles([file("a"), file("b")]);
      controller.removeAttachment(second!.key);
      calls[0]!.answer.resolve({ blobId: "Ba", size: 2 });
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("ready"));
      expect(calls).toHaveLength(1);
    });

    it("keeps here the bytes of a part that waited its turn when Encrypt was turned on", async () => {
      const { client, controller } = setup({ maxConcurrentUploads: 1 });
      const calls = heldUploads(client);
      const protectedController = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), maxConcurrentUploads: 1, protected: { save: vi.fn(), send: vi.fn() } },
        { identityId: "I1", html: "<p></p>" },
      );
      void controller;
      protectedController.addFiles([file("a"), file("b")]);
      protectedController.setSecurity({ encrypt: true });
      calls[0]!.answer.resolve({ blobId: "Ba", size: 2 });
      await vi.waitFor(() => expect(protectedController.getState().attachments[1]!.status).toBe("ready"));
      expect(calls).toHaveLength(1);
      expect(protectedController.getState().attachments[1]!.local).toBeInstanceOf(Blob);
    });

    it("cannot try again a part that stalled and came in when Encrypt was turned on (model, seed 231)", async () => {
      const { client, clock } = setup();
      heldUploads(client);
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { save: vi.fn(), send: vi.fn() } },
        { identityId: "I1", html: "<p></p>", encrypt: true },
      );
      const [part] = controller.addFiles([file("kept")]);
      controller.setSecurity({ encrypt: false });
      clock.fire(UPLOAD_IDLE_MS);
      await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ error: "failed", retry: true }));
      controller.setSecurity({ encrypt: true });
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("ready"));
      expect(controller.getState().attachments[0]!.retry).toBeUndefined();
      controller.retryAttachment(part!.key);
      expect(controller.getState().attachments[0]!.status).toBe("ready");
    });

    it("keeps here at once the parts waiting their turn when Encrypt is turned on, not behind a slow upload (prereview of #32)", async () => {
      const { client } = setup();
      const calls = heldUploads(client);
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), maxConcurrentUploads: 1, protected: { save: vi.fn(), send: vi.fn() } },
        { identityId: "I1", html: "<p></p>" },
      );
      controller.addFiles([file("slow"), file("queued")]);
      expect(states(controller)).toEqual(["slow:uploading", "queued:queued"]);
      controller.setSecurity({ encrypt: true });
      // Nothing has to be uploaded any more: the part that waited its turn holds nothing back.
      expect(controller.getState().attachments[1]).toMatchObject({ status: "ready", queued: undefined });
      expect(controller.getState().attachments[1]!.local).toBeInstanceOf(Blob);
      expect(states(controller)).toEqual(["slow:uploading", "queued:ready"]);
      // Nor is it uploaded once the slow one ends.
      calls[0]!.answer.resolve({ blobId: "Bs", size: 2 });
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("ready"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toHaveLength(1);
    });

    describe("a notice about the parts (rule 12, CodeRabbit 4991514519)", () => {
      const refused = () => new ProblemError(413, {}, null);
      const offlineNow = () => new NetworkError(new Error("offline"));

      it("tells the reason that is left when the one it told ends, until nothing holds the message back", async () => {
        const { client, controller } = setup({ maxAttachmentsBytes: 5 });
        const calls = heldUploads(client);
        controller.addFiles([file("a"), file("b"), file("late", 3)]);
        controller.setNotice({ problem: "uploading" });
        calls[0]!.answer.reject(offlineNow());
        // One failed and gave its room to the one that waited: two are on their way.
        await vi.waitFor(() => expect(states(controller)).toEqual(["a:failed", "b:uploading", "late:uploading"]));
        expect(controller.getState().notice).toEqual({ problem: "uploading" });
        calls[1]!.answer.resolve({ blobId: "Bb", size: 2 });
        calls[2]!.answer.resolve({ blobId: "Bl", size: 3 });
        await vi.waitFor(() => expect(controller.getState().notice).toEqual({ problem: "attachmentFailed" }));
        controller.addFiles([file("more")]);
        expect(states(controller)).toEqual(["a:failed", "b:ready", "late:ready", "more:overTotal"]);
        controller.removeAttachment(controller.getState().attachments[0]!.key);
        // The failure is gone; a part still waits for room.
        expect(controller.getState().notice).toEqual({ problem: "tooLarge" });
        controller.removeAttachment(controller.getState().attachments[2]!.key);
        expect(controller.getState().notice).toBeNull();
      });

      it("still goes by closing after it tells another reason", async () => {
        const { client, controller } = setup();
        const calls = heldUploads(client);
        controller.addFiles([file("a")]);
        controller.setNotice({ problem: "uploading", closing: true });
        calls[0]!.answer.reject(offlineNow());
        await vi.waitFor(() => expect(controller.getState().notice).toEqual({ problem: "attachmentFailed", closing: true }));
      });

      it("does not come back with a later upload once it is over", async () => {
        const { client, controller } = setup();
        const calls = heldUploads(client);
        controller.addFiles([file("a")]);
        controller.setNotice({ problem: "uploading" });
        calls[0]!.answer.resolve({ blobId: "Ba", size: 2 });
        await vi.waitFor(() => expect(controller.getState().notice).toBeNull());
        controller.addFiles([file("b")]);
        expect(controller.unfinished()).toBe("uploading");
        expect(controller.getState().notice).toBeNull();
      });

      it("is over at once when nothing holds the message back by the time it is told", () => {
        const { controller } = setup();
        controller.setNotice({ problem: "uploading" });
        expect(controller.getState().notice).toBeNull();
      });

      it("leaves the other notices as they are", async () => {
        const { client, controller } = setup();
        const calls = heldUploads(client);
        for (const notice of [{ text: "The server did not answer." }, { problem: "noRecipients" as const }]) {
          controller.setNotice(notice);
          controller.addFiles([file("a")]);
          calls.at(-1)!.answer.reject(refused());
          await vi.waitFor(() => expect(controller.unfinished()).toBe("attachmentFailed"));
          expect(controller.getState().notice).toEqual(notice);
          controller.removeAttachment(controller.getState().attachments[0]!.key);
        }
      });
    });

    describe("the download of a carried part (prereview of #32)", () => {
      const carried = () => {
        let cancelled = 0;
        const bytes = deferred<Blob>();
        return { entry: { name: "report.pdf", type: "application/pdf", size: 2, bytes: bytes.promise, cancel: () => void cancelled++ }, bytes, cancelled: () => cancelled };
      };

      it("is given up when the part is removed before its bytes came", () => {
        const { controller } = setup();
        const part = carried();
        controller.addPending([part.entry]);
        controller.removeAttachment(controller.getState().attachments[0]!.key);
        expect(part.cancelled()).toBe(1);
      });

      it("is given up when the composer is gone before its bytes came, and not once they came", async () => {
        const { controller } = setup();
        const waiting = carried();
        const done = carried();
        controller.addPending([waiting.entry, done.entry]);
        done.bytes.resolve(new Blob([new Uint8Array(2)]));
        // Its bytes came: nothing is left to give up for it.
        await new Promise((resolve) => setTimeout(resolve, 0));
        controller.dispose();
        expect(waiting.cancelled()).toBe(1);
        expect(done.cancelled()).toBe(0);
      });
    });
  });

  describe("the limit of one upload for a signed or encrypted message (rule 10)", () => {
    /** A file that says it is `size` bytes, without holding them. */
    const sized = (size: number, name = `f${size}.bin`) => ({ blob: Object.defineProperty(new Blob(["x"]), "size", { value: size }), name, type: "application/octet-stream" });
    function protectedSetup(fields: { encrypt?: boolean; sign?: boolean; cryptoType?: KeyType; draftId?: string } = {}, maxAttachmentsBytes?: number) {
      const { client, clock } = setup();
      // The server answers with the size it was told.
      const upload = client.upload.bind(client);
      vi.spyOn(client, "upload").mockImplementation(async (blob, type, options) => ({ ...(await upload(blob, type, options)), size: blob.size }));
      const hooks = { save: vi.fn(async () => ({ ok: true as const, draftId: "Dsealed" })), send: vi.fn() };
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: hooks, maxAttachmentsBytes },
        { identityId: "I1", html: "<p>Plan</p>", ...fields },
      );
      const settled = () => vi.waitFor(() => expect(controller.getState().attachments.some((part) => part.status === "uploading")).toBe(false));
      return { controller, hooks, settled, client, clock };
    }

    it("refuses, encrypted, a file that the parts alone would take, but the encrypted message would not (issue #27)", () => {
      const { controller } = protectedSetup({ encrypt: true });
      // 25 MB encrypted is about 48 MB, under 50 MB; with 10 MB more it is about 67 MB, although 35 MB of parts fit 50 MB.
      expect(controller.addFiles([sized(25_000_000)])[0]).toMatchObject({ status: "ready" });
      expect(controller.addFiles([sized(10_000_000)])[0]).toMatchObject({ error: "overTotal" });
      expect(controller.getState().attachedBytes).toBe(25_000_000);
      expect(controller.getState().protectedBytes).toBeGreaterThan(45_000_000);
      expect(controller.getState().protectedBytes).toBeLessThan(50_000_000);
      expect(controller.unfinished()).toBe("tooLarge");
    });

    it("uploads a part once, however often Encrypt goes on and off", async () => {
      const { controller, client, settled } = protectedSetup({ encrypt: true });
      controller.addFiles([sized(1_000)]);
      expect(client.upload).not.toHaveBeenCalled();
      for (const encrypt of [false, true, false]) {
        controller.setSecurity({ encrypt });
        await settled();
      }
      // The server has it since the first time.
      expect(client.upload).toHaveBeenCalledTimes(1);
      expect(controller.getState().attachments[0]).toMatchObject({ status: "ready" });
    });

    it("lets the waiting file in when Encrypt is turned off", async () => {
      const { controller, settled } = protectedSetup({ encrypt: true });
      controller.addFiles([sized(25_000_000), sized(10_000_000, "later")]);
      controller.setSecurity({ encrypt: false });
      await settled();
      expect(controller.getState().attachments.map((part) => part.error ?? part.status)).toEqual(["ready", "ready"]);
      expect(controller.getState().protectedBytes).toBeNull();
      expect(controller.unfinished()).toBeNull();
    });

    it("holds the message back, and saves no encrypted draft, when Encrypt is turned on over the limit", async () => {
      const { controller, hooks, settled } = protectedSetup();
      controller.addFiles([sized(30_000_000)]);
      await settled();
      controller.setSecurity({ encrypt: true });
      expect(controller.unfinished()).toBe("tooLarge");
      expect(await controller.save()).toBe(false);
      expect(controller.getState().saveError).toEqual({ type: "tooLarge" });
      expect(hooks.save).not.toHaveBeenCalled();
    });

    it("holds back sending, signed only, but still saves the plain draft", async () => {
      const { controller, hooks, settled } = protectedSetup();
      controller.update({ to: [recipient({ name: null, email: "a@example.org" })], subject: "x" });
      controller.addFiles([sized(40_000_000)]);
      await settled();
      controller.setSecurity({ sign: true });
      // Signed, the message is about a third larger than its parts.
      expect(controller.getState().protectedBytes).toBeGreaterThan(50_000_000);
      expect(controller.unfinished()).toBe("tooLarge");
      const saved = await controller.save();
      expect({ saved, error: controller.getState().saveError }).toEqual({ saved: true, error: null });
      expect(hooks.save).not.toHaveBeenCalled();
      expect(hooks.send).not.toHaveBeenCalled();
    });

    it("counts nothing more for Sign when there is nothing to sign with: the message goes out as it is", () => {
      const { client, clock } = setup();
      const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers }, { identityId: "I1", html: "<p></p>", sign: true });
      expect(controller.addFiles([sized(40_000_000)]).map((part) => part.error ?? part.status)).toEqual(["uploading"]);
      expect(controller.getState().protectedBytes).toBeNull();
    });

    it("closes, signed only, once the plain draft holds everything (review of #27)", async () => {
      const { controller, settled } = protectedSetup();
      controller.addFiles([sized(40_000_000)]);
      await settled();
      controller.setSecurity({ sign: true });
      expect(controller.unfinished()).toBe("tooLarge");
      expect(await controller.save()).toBe(true);
      expect(await controller.close()).toEqual({ ok: true });
    });

    it("lets a file in, signed only, whether Sign came before or after it, and closes (second review of #27)", async () => {
      for (const signFirst of [true, false]) {
        const { controller, settled } = protectedSetup();
        if (signFirst) controller.setSecurity({ sign: true });
        // 40 MB fits the plain draft; signed, the message is about 55 MB.
        const [part] = controller.addFiles([sized(40_000_000)]);
        expect(part!.error, `Sign ${signFirst ? "before" : "after"}`).toBeUndefined();
        await settled();
        if (!signFirst) controller.setSecurity({ sign: true });
        expect(controller.getState().attachments[0]!.status).toBe("ready");
        // Sending says it: the signed message is too large for one upload.
        expect(controller.unfinished()).toBe("tooLarge");
        expect(controller.passes()).toBe("upload");
        expect(await controller.save()).toBe(true);
        expect(await controller.close()).toEqual({ ok: true });
      }
    });

    it("says which limit a waiting file waits for (second review of #27)", () => {
      // The limit of the message: 12 MB of parts pass 10 MB, while the encrypted message, about 23 MB, fits one upload.
      const small = protectedSetup({ encrypt: true }, 10_000_000).controller;
      small.addFiles([sized(6_000_000), sized(6_000_000, "second")]);
      expect(small.getState().attachments[1]).toMatchObject({ error: "overTotal", waitsFor: "message" });
      expect(small.passes()).toBe("message");
      // The limit of one upload: 35 MB of parts fit 50 MB, the encrypted message does not.
      const large = protectedSetup({ encrypt: true }).controller;
      large.addFiles([sized(25_000_000), sized(10_000_000, "second")]);
      expect(large.getState().attachments[1]).toMatchObject({ error: "overTotal", waitsFor: "upload" });
      expect(large.passes()).toBe("upload");
      // Encrypt off: the second one comes in, and nothing is passed.
      large.setSecurity({ encrypt: false });
      expect(large.passes()).toBeNull();
    });

    it("says the limit of the message when an image brought back takes the parts over it (second review of #27)", () => {
      const { controller } = setup({ maxAttachmentsBytes: 4 });
      const [image] = controller.addFiles([{ blob: new Blob([new Uint8Array(3)]), name: "a.png", type: "image/png" }], true);
      const withImage = `<p>x<img src="${image!.previewUrl}" data-cid="${image!.cid}"></p>`;
      controller.update({ html: withImage });
      controller.update({ html: "<p>x</p>" });
      expect(controller.addFiles([{ blob: new Blob([new Uint8Array(3)]), name: "b.bin", type: "application/octet-stream" }])[0]!.error).toBeUndefined();
      controller.update({ html: withImage });
      // Nothing waits, and what came in passes the limit of the message: no protection to blame.
      expect(controller.passes()).toBe("message");
    });

    it("says no limit for a waiting image that is not in the body (second review of #27)", () => {
      const { controller } = setup({ maxAttachmentsBytes: 4 });
      controller.addFiles([{ blob: new Blob([new Uint8Array(3)]), name: "a.bin", type: "application/octet-stream" }]);
      controller.addPending([{ name: "out.png", type: "image/png", size: 3, inline: true, cid: "out@rustpost", bytes: Promise.resolve(new Blob([new Uint8Array(3)])) }]);
      expect(controller.getState().attachments[1]).toMatchObject({ error: "overTotal", inline: true });
      expect(controller.passes()).toBeNull();
    });

    describe("what the list tells of the size (third review of #27)", () => {
      it("tells the parts against the limit of the message when that one holds an encrypted message back", () => {
        // 6 MB came in, 6 MB more would pass 10 MB; encrypted, 12 MB would be about 23 MB, under 50 MB.
        const { controller } = protectedSetup({ encrypt: true }, 10_000_000);
        controller.addFiles([sized(6_000_000), sized(6_000_000, "second")]);
        expect(controller.measure()).toEqual({ total: 6_000_000, limit: 10_000_000, of: "message", over: true });
      });

      it("tells the parts against the limit of the message when an image brought back takes a signed message over it", () => {
        const { controller } = protectedSetup({ sign: true }, 10_000_000);
        const [image] = controller.addFiles([sized(5_000_000, "i.png")], true);
        const withImage = `<p>x<img src="blob:x/i" data-cid="${image!.cid}"></p>`;
        controller.update({ html: withImage });
        controller.update({ html: "<p>x</p>" });
        controller.addFiles([sized(6_000_000)]);
        controller.update({ html: withImage });
        expect(controller.passes()).toBe("message");
        expect(controller.measure()).toEqual({ total: 11_000_000, limit: 10_000_000, of: "message", over: true });
      });

      it("tells the encrypted message against the limit of one upload when nothing is over and it is nearer to that one", () => {
        const { controller } = protectedSetup({ encrypt: true });
        controller.addFiles([sized(20_000_000)]);
        const measure = controller.measure();
        expect(measure).toMatchObject({ limit: 50_000_000, of: "encrypted", over: false });
        expect(measure.total).toBe(controller.getState().protectedBytes);
      });

      it("says a waiting image out of the body waits only to be back, signed only, though signed it would not fit", () => {
        const { controller } = protectedSetup({ sign: true });
        controller.update({ html: '<p>x<img src="blob:x/i" data-cid="img@x"></p>' });
        const [file] = controller.addFiles([sized(25_000_000)]);
        controller.addPending([{ name: "img.png", type: "image/png", size: 30_000_000, inline: true, cid: "img@x", bytes: Promise.resolve(sized(30_000_000).blob) }]);
        expect(controller.getState().attachments[1]).toMatchObject({ error: "overTotal", waitsFor: "message" });
        controller.update({ html: "<p>x</p>" });
        controller.removeAttachment(file!.key);
        controller.addFiles([sized(10_000_000)]);
        // 40 MB of parts fit the draft; signed, about 55 MB would not: the draft decides, so it waits only to be back.
        expect(controller.getState().attachments.find((part) => part.name === "img.png")).toMatchObject({ error: "overTotal", waitsFor: "body" });
      });

      it("says a waiting image out of the body waits only to be back once it would fit, Encrypt off", () => {
        const { controller } = protectedSetup({ encrypt: true });
        controller.update({ html: '<p>x<img src="blob:x/i" data-cid="img@x"></p>' });
        controller.addFiles([sized(25_000_000)]);
        controller.addPending([{ name: "img.png", type: "image/png", size: 10_000_000, inline: true, cid: "img@x", bytes: Promise.resolve(sized(10_000_000).blob) }]);
        expect(controller.getState().attachments[1]).toMatchObject({ error: "overTotal", waitsFor: "upload" });
        controller.update({ html: "<p>x</p>" });
        // Out of the body, encrypted it would still not fit.
        expect(controller.getState().attachments[1]!.waitsFor).toBe("upload");
        controller.setSecurity({ encrypt: false });
        expect(controller.getState().attachments[1]).toMatchObject({ error: "overTotal", waitsFor: "body" });
        expect(controller.passes()).toBeNull();
      });
    });

    it("decides again when OpenPGP turns to S/MIME, whose encrypted message is a little smaller (review of #27)", () => {
      const { controller } = protectedSetup({ encrypt: true });
      controller.setSecurity({ cryptoType: "openpgp" });
      // About 50.01 MB with the OpenPGP armor (lines of 64), 49.77 MB in S/MIME (lines of 76).
      const [part] = controller.addFiles([sized(26_100_000)]);
      expect(part).toMatchObject({ error: "overTotal" });
      controller.setSecurity({ cryptoType: "smime" });
      expect(controller.getState().attachments[0]).toMatchObject({ status: "ready" });
      expect(controller.getState().protectedBytes).toBeLessThan(50_000_000);
    });

    describe("a reopened encrypted draft (issue #43)", () => {
      /** A part of the decrypted draft: its bytes are here. */
      const kept = (size: number, name: string) => ({ name, type: "application/octet-stream", size, bytes: Promise.resolve(sized(size, name).blob) });
      const states = (controller: DraftController) => controller.getState().attachments.map((part) => `${part.name}:${part.error ?? part.status}`);

      it("lets every part back in when only the estimate is over the limit, and saves them in one draft", async () => {
        const { controller, hooks, settled } = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" });
        // About 50.4 MB by the estimate; the draft the server took was below 50 MB.
        controller.addPending([kept(26_300_000, "plan.pdf"), kept(1, "note.txt")], "openpgp");
        await settled();
        expect(controller.getState().protectedBytes).toBeGreaterThan(50_000_000);
        expect(states(controller)).toEqual(["plan.pdf:ready", "note.txt:ready"]);
        expect(controller.unfinished(true)).toBeNull();
        controller.update({ subject: "Plan v2" });
        expect(await controller.save()).toBe(true);
        expect(hooks.save).toHaveBeenCalledTimes(1);
        expect(controller.getState().draftId).toBe("Dsealed");
        expect(states(controller)).toEqual(["plan.pdf:ready", "note.txt:ready"]);
        expect(await controller.close()).toEqual({ ok: true });
      });

      it("still goes by the estimate for sending, which is larger than the draft", async () => {
        const { controller, settled } = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" });
        controller.addPending([kept(26_300_000, "plan.pdf")], "openpgp");
        await settled();
        expect(controller.unfinished()).toBe("tooLarge");
        expect(controller.passes()).toBe("upload");
      });

      it("takes back a notice from closing once the draft can be stored, though it is still too large to send (rule 12)", async () => {
        const { controller, settled } = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" });
        controller.addPending([kept(26_300_000, "plan.pdf")], "openpgp");
        await settled();
        const [added] = controller.addFiles([sized(1_000, "late.txt")]);
        controller.setNotice({ problem: "tooLarge", closing: true });
        expect(controller.getState().notice).toEqual({ problem: "tooLarge", closing: true });
        controller.removeAttachment(added!.key);
        expect(controller.unfinished()).toBe("tooLarge");
        expect(controller.getState().notice).toBeNull();
      });

      it("tells to wait for the uploads that turning Encrypt off starts, in place of the limit (rule 12, review of #44)", async () => {
        const { controller, settled } = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" });
        controller.addPending([kept(26_300_000, "plan.pdf")], "openpgp");
        await settled();
        controller.setNotice({ problem: "tooLarge" });
        controller.setSecurity({ encrypt: false });
        expect(controller.unfinished()).toBe("uploading");
        expect(controller.getState().notice).toEqual({ problem: "uploading" });
        await settled();
        expect(controller.getState().notice).toBeNull();
      });

      it("measures a part added since by the estimate, with the others", async () => {
        const { controller, settled } = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" });
        controller.addPending([kept(26_300_000, "plan.pdf")], "openpgp");
        await settled();
        const [added] = controller.addFiles([sized(1_000, "late.txt")]);
        expect(controller.getState().attachments[1]).toMatchObject({ key: added!.key, error: "overTotal", waitsFor: "upload" });
        expect(controller.unfinished(true)).toBe("tooLarge");
        controller.removeAttachment(added!.key);
        expect(controller.unfinished(true)).toBeNull();
      });

      it("measures them by the estimate again when the draft is encrypted with the other type", async () => {
        const { controller, hooks, settled } = protectedSetup({ encrypt: true, cryptoType: "smime", draftId: "Dold" });
        // About 50.7 MB in S/MIME, 51 MB with the OpenPGP armor.
        controller.addPending([kept(26_600_000, "plan.pdf")], "smime");
        await settled();
        expect(controller.unfinished(true)).toBeNull();
        controller.setSecurity({ cryptoType: "openpgp" });
        expect(controller.unfinished(true)).toBe("tooLarge");
        expect(await controller.save()).toBe(false);
        expect(hooks.save).not.toHaveBeenCalled();
        // It came in, and stays in (rule 10).
        expect(states(controller)).toEqual(["plan.pdf:ready"]);
        controller.setSecurity({ cryptoType: "smime" });
        expect(controller.unfinished(true)).toBeNull();
      });

      /** Encrypt off, the parts are uploaded, and the uploads stall: they fail, with their bytes here. */
      async function failedWhilePlain(parts: ReturnType<typeof kept>[], html = "<p>Plan</p>") {
        const setup = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" });
        const { controller, client, clock, settled } = setup;
        controller.update({ html });
        controller.addPending(parts, "openpgp");
        await settled();
        vi.spyOn(client, "upload").mockImplementation((_blob, _type, options = {}) => new Promise((_resolve, reject) => options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))));
        controller.setSecurity({ encrypt: false });
        clock.fire(UPLOAD_IDLE_MS);
        await vi.waitFor(() => expect(controller.getState().attachments.every((part) => part.error === "failed")).toBe(true));
        return setup;
      }

      it("lets the parts of the draft back in when Encrypt is turned on again after they failed (mutation check)", async () => {
        const { controller, settled } = await failedWhilePlain([kept(26_300_000, "plan.pdf"), kept(1, "note.txt")]);
        controller.setSecurity({ encrypt: true });
        await settled();
        expect(states(controller)).toEqual(["plan.pdf:ready", "note.txt:ready"]);
      });

      it("measures a part of the draft by the estimate when one added since came in before it (mutation check)", async () => {
        const { controller } = await failedWhilePlain([kept(26_300_000, "plan.pdf")]);
        controller.addFiles([sized(1_000, "late.txt")]);
        controller.setSecurity({ encrypt: true });
        expect(controller.getState().attachments[0]).toMatchObject({ name: "plan.pdf", error: "overTotal", waitsFor: "upload" });
      });

      it("says that an image of the draft out of the body waits only to be back (mutation check)", async () => {
        const image = { ...kept(1, "logo.png"), type: "image/png", inline: true, cid: "logo@rustpost" };
        const { controller } = await failedWhilePlain([kept(26_300_000, "plan.pdf"), image], '<p>Plan</p><img src="blob:x/logo" data-cid="logo@rustpost">');
        controller.update({ html: "<p>Plan</p>" });
        controller.setSecurity({ encrypt: true });
        expect(controller.getState().attachments[1]).toMatchObject({ name: "logo.png", error: "overTotal", waitsFor: "body" });
      });

      it("keeps the type the draft was encrypted with when the default type is the other one (review of #43)", async () => {
        const { controller, hooks, settled } = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" });
        controller.addPending([kept(26_300_000, "plan.pdf"), kept(1, "note.txt")], "openpgp");
        await settled();
        // What the composer applies from the settings when the person has both types and prefers S/MIME (rule 4).
        // Sign was decided for S/MIME, whose key may be all the person has: it does not hold either (second review of #43).
        controller.setSecurity({ cryptoType: "smime", sign: true }, true);
        expect(controller.getState()).toMatchObject({ cryptoType: "openpgp", sign: false });
        controller.update({ subject: "Plan v2" });
        expect(await controller.save()).toBe(true);
        expect(hooks.save).toHaveBeenCalledTimes(1);
      });

      it("takes a default meant for its own type", () => {
        const { controller } = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" });
        controller.setSecurity({ cryptoType: "openpgp", sign: true }, true);
        expect(controller.getState()).toMatchObject({ cryptoType: "openpgp", sign: true });
      });

      it("takes the default type for a new encrypted message, a reply to an encrypted one (second review of #43)", () => {
        const { controller } = protectedSetup({ encrypt: true, cryptoType: "smime" });
        controller.setSecurity({ cryptoType: "openpgp" }, true);
        expect(controller.getState().cryptoType).toBe("openpgp");
      });

      it("takes a default type that it keeps out for no change, after a save too (mutation check)", async () => {
        const { controller, hooks, settled } = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" });
        controller.addPending([kept(1, "note.txt")], "openpgp");
        await settled();
        controller.update({ subject: "Plan v2" });
        expect(await controller.save()).toBe(true);
        controller.setSecurity({ cryptoType: "smime" }, true);
        expect(controller.getState().dirty).toBe(false);
        expect(hooks.save).toHaveBeenCalledTimes(1);
      });

      it("still takes the default type for a draft that was not stored encrypted", () => {
        const { controller } = protectedSetup({ cryptoType: "openpgp", draftId: "Dold" });
        controller.setSecurity({ cryptoType: "smime" }, true);
        expect(controller.getState().cryptoType).toBe("smime");
      });

      it("holds the parts of the draft to the limit of the message all the same (review of #43)", async () => {
        const { controller } = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" }, 20_000_000);
        controller.addPending([kept(26_300_000, "plan.pdf")], "openpgp");
        expect(controller.getState().attachments[0]).toMatchObject({ error: "overTotal", waitsFor: "message" });
      });

      it("lets in by the estimate the parts of a message that are not those of the draft", () => {
        const { controller } = protectedSetup({ encrypt: true, cryptoType: "openpgp" });
        controller.addPending([kept(26_300_000, "plan.pdf")]);
        expect(controller.getState().attachments[0]).toMatchObject({ error: "overTotal", waitsFor: "upload" });
      });

      it("does not close when the draft, once built, really is too large", async () => {
        const { controller, hooks, settled } = protectedSetup({ encrypt: true, cryptoType: "openpgp", draftId: "Dold" });
        hooks.save.mockResolvedValue({ ok: false, error: { type: "tooLarge" } } as never);
        controller.addPending([kept(26_300_000, "plan.pdf")], "openpgp");
        await settled();
        controller.update({ subject: "Plan v2" });
        expect(await controller.close()).toEqual({ ok: false, setError: { type: "tooLarge" } });
      });
    });

    it("counts nothing more when Sign and Encrypt are off", () => {
      const { controller } = protectedSetup();
      expect(controller.addFiles([sized(30_000_000), sized(20_000_000)]).map((part) => part.error ?? part.status)).toEqual(["uploading", "uploading"]);
      expect(controller.getState().protectedBytes).toBeNull();
    });
  });

  describe("the limit of the whole message (rule 10)", () => {
    it("takes the limits the server announces, zero included, and the default only when there is none (CodeRabbit on #30)", () => {
      expect(serverLimit(0, 50)).toBe(0);
      expect(serverLimit(7, 50)).toBe(7);
      for (const absent of [undefined, null, "10", -1, 1.5, Number.NaN]) expect(serverLimit(absent, 50)).toBe(50);
    });

    it("lets in only empty files when the limit is zero", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 0 });
      const added = controller.addFiles([bytes(1, "one"), bytes(0, "empty")]);
      expect(added.map((part) => part.error ?? part.status)).toEqual(["overTotal", "uploading"]);
      await uploaded();
    });

    const bytes = (n: number, name = `f${n}.bin`) => ({ blob: new Blob([new Uint8Array(n)]), name, type: "application/octet-stream" });

    it("refuses, before uploading it, a file that takes the parts over the limit", async () => {
      // The reported case, scaled down: 40 MB and then 37 MB, with 50 MB per message.
      const { controller, client, uploaded } = setup({ maxAttachmentsBytes: 50 });
      const upload = vi.spyOn(client, "upload");
      controller.addFiles([bytes(40, "T31.zip")]);
      const [second] = controller.addFiles([bytes(37, "Dual colour.3mf")]);
      expect(second).toMatchObject({ status: "error", error: "overTotal" });
      await uploaded();
      expect(upload).toHaveBeenCalledTimes(1);
      expect(controller.attachedBytes()).toBe(40);
      // Not "could not be uploaded, add it again": it is too much, and something has to go.
      expect(controller.unfinished()).toBe("tooLarge");
      // Removing the refused file is the way out (rule 3).
      controller.removeAttachment(second!.key);
      expect(controller.unfinished()).toBeNull();
    });

    it("takes a file that brings the parts exactly to the limit", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      controller.addFiles([bytes(6)]);
      expect(controller.addFiles([bytes(4)])[0]).toMatchObject({ status: "uploading" });
      await uploaded();
      expect(controller.attachedBytes()).toBe(10);
      expect(controller.unfinished()).toBeNull();
    });

    it("refuses only the files of one pick that do not fit, and keeps the others", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      const added = controller.addFiles([bytes(4, "a"), bytes(4, "b"), bytes(4, "c"), bytes(1, "d")]);
      expect(added.map((part) => part.error ?? part.status)).toEqual(["uploading", "uploading", "overTotal", "uploading"]);
      await uploaded();
      expect(controller.attachedBytes()).toBe(9);
    });

    it("lets the waiting files that fit come in, in the order they were added, when a file is removed", async () => {
      const { controller, client, uploaded } = setup({ maxAttachmentsBytes: 10 });
      const upload = vi.spyOn(client, "upload");
      const [first] = controller.addFiles([bytes(6)]);
      const [big, small] = controller.addFiles([bytes(8, "big"), bytes(5, "small")]);
      expect([big, small].map((part) => part!.error)).toEqual(["overTotal", "overTotal"]);
      await uploaded();
      expect(upload).toHaveBeenCalledTimes(1);
      controller.removeAttachment(first!.key);
      // The first in line fits; the next one does not after it.
      const state = () => controller.getState().attachments.map((part) => `${part.name}:${part.error ?? part.status}`);
      expect(state()).toEqual(["big:uploading", "small:overTotal"]);
      await uploaded();
      expect(upload).toHaveBeenCalledTimes(2);
      expect(controller.getState().attachments[0]).toMatchObject({ name: "big", status: "ready" });
    });

    it("counts the files already there when parts come back from the server, and fails a waiting one whose bytes cannot be had", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      controller.addFiles([bytes(6)]);
      controller.addPending([{ name: "carried.pdf", type: "application/pdf", size: 5, bytes: Promise.reject(new TypeError("network")) }]);
      expect(controller.getState().attachments[1]).toMatchObject({ name: "carried.pdf", status: "error", error: "overTotal" });
      await uploaded();
      await new Promise((resolve) => setTimeout(resolve, 0));
      // Not "waiting for room": making room would not bring it, so the person is told it failed.
      expect(controller.getState().attachments[1]).toMatchObject({ status: "error", error: "failed" });
      expect(controller.getState().waiting).toBe(0);
      expect(controller.unfinished()).toBe("attachmentFailed");
    });

    it("lets in a smaller waiting file that fits behind a larger one that does not", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      controller.addFiles([bytes(7, "seven")]);
      const [two] = controller.addFiles([bytes(2, "two")]);
      controller.addFiles([bytes(8, "eight"), bytes(3, "three")]);
      const state = () => controller.getState().attachments.map((part) => `${part.name}:${part.error ?? part.status}`);
      expect(state().slice(2)).toEqual(["eight:overTotal", "three:overTotal"]);
      await uploaded();
      controller.removeAttachment(two!.key);
      expect(state().slice(1)).toEqual(["eight:overTotal", "three:uploading"]);
      await uploaded();
    });

    it("lets a waiting file in once: a later removal does not upload it again", async () => {
      const { controller, client, uploaded } = setup({ maxAttachmentsBytes: 20 });
      const upload = vi.spyOn(client, "upload");
      const [first] = controller.addFiles([bytes(12)]);
      const [waiting] = controller.addFiles([bytes(9, "waiting")]);
      controller.removeAttachment(first!.key);
      await uploaded();
      const [other] = controller.addFiles([bytes(2)]);
      await uploaded();
      controller.removeAttachment(other!.key);
      await uploaded();
      expect(upload).toHaveBeenCalledTimes(3);
      expect(controller.getState().attachments).toEqual([expect.objectContaining({ key: waiting!.key, status: "ready" })]);
    });

    const image = (controller: DraftController, size: number) => {
      const [added] = controller.addFiles([{ blob: new Blob([new Uint8Array(size)], { type: "image/png" }), name: `image${size}.png`, type: "image/png" }], true);
      return { added: added!, html: `<p>x<img src="${added!.previewUrl}" data-cid="${added!.cid}"></p>` };
    };

    it("lets a waiting file in when an image is taken out of the body", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      const shot = image(controller, 6);
      controller.update({ html: shot.html });
      await uploaded();
      const [file] = controller.addFiles([bytes(6, "file")]);
      expect(file).toMatchObject({ error: "overTotal" });
      controller.update({ html: "<p>x</p>" });
      expect(controller.getState().attachments.find((part) => part.key === file!.key)).toMatchObject({ status: "uploading" });
      expect(controller.getState().attachedBytes).toBe(6);
      await uploaded();
      expect(controller.unfinished()).toBeNull();
    });

    it("does not count an image out of the body while it uploads", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      const shot = image(controller, 6);
      controller.update({ html: shot.html });
      // Undo takes it out before its upload ends.
      controller.update({ html: "<p>x</p>" });
      expect(controller.addFiles([bytes(6)])[0]).toMatchObject({ status: "uploading" });
      await uploaded();
      expect(controller.unfinished()).toBeNull();
    });

    it("does not let in, nor count, a waiting image that is out of the body", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      controller.addPending([
        { name: "a.pdf", type: "application/pdf", size: 6, bytes: Promise.resolve(new Blob([new Uint8Array(6)])) },
        { name: "chart.png", type: "image/png", size: 6, inline: true, cid: "chart@rustpost", previewUrl: "blob:x/chart", bytes: Promise.resolve(new Blob([new Uint8Array(6)])) },
      ]);
      controller.update({ html: '<p>x<img src="blob:x/chart" data-cid="chart@rustpost"></p>' });
      await uploaded();
      expect(controller.unfinished()).toBe("tooLarge");
      expect(controller.getState().waiting).toBe(1);
      // The person deletes the image from the body: it no longer holds the message back, nor waits.
      controller.update({ html: "<p>x</p>" });
      expect(controller.unfinished()).toBeNull();
      expect(controller.getState().waiting).toBe(0);
      const [b] = controller.addFiles([bytes(5, "b")]);
      expect(b).toMatchObject({ error: "overTotal" });
      controller.removeAttachment(controller.getState().attachments[0]!.key);
      const state = () => controller.getState().attachments.map((part) => `${part.name}:${part.error ?? part.status}`);
      expect(state()).toEqual(["chart.png:overTotal", "b:uploading"]);
      await uploaded();
    });

    it("lets a waiting file in when a forwarded part turns out smaller than it said", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      controller.addPending([{ name: "fwd.pdf", type: "application/pdf", size: 8, bytes: Promise.resolve(new Blob([new Uint8Array(3)])) }]);
      const [later] = controller.addFiles([bytes(5, "later")]);
      expect(later).toMatchObject({ error: "overTotal" });
      await uploaded();
      expect(controller.getState().attachments.map((part) => `${part.name}:${part.error ?? part.status}:${part.size}`)).toEqual(["fwd.pdf:ready:3", "later:ready:5"]);
      expect(controller.getState().attachedBytes).toBe(8);
    });

    it("counts a forwarded part that came in at the size of its bytes once they are here, before its upload answers (review D1)", async () => {
      const { client, controller } = setup({ maxAttachmentsBytes: 10 });
      vi.spyOn(client, "upload").mockImplementation(() => new Promise(() => {}));
      controller.addPending([{ name: "fwd.pdf", type: "application/pdf", size: 4, bytes: Promise.resolve(new Blob([new Uint8Array(9)])) }]);
      await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ status: "uploading", size: 9 }));
      const [later] = controller.addFiles([bytes(5, "later")]);
      expect(later).toMatchObject({ error: "overTotal" });
    });

    it("refuses a forwarded part that came in once its bytes are larger than one upload, and does not upload it", async () => {
      const { client, controller } = setup({ maxAttachmentsBytes: 20, maxUploadBytes: 12 });
      const upload = vi.spyOn(client, "upload");
      controller.addPending([{ name: "fwd.pdf", type: "application/pdf", size: 4, bytes: Promise.resolve(new Blob([new Uint8Array(13)])) }]);
      await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "tooLarge", size: 13 }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(upload).not.toHaveBeenCalled();
    });

    it("lets in a forwarded part that said it was larger than one upload once its bytes fit", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 20, maxUploadBytes: 12 });
      controller.addPending([{ name: "fwd.pdf", type: "application/pdf", size: 15, bytes: Promise.resolve(new Blob([new Uint8Array(6)])) }]);
      expect(controller.getState().attachments[0]).toMatchObject({ error: "tooLarge" });
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).not.toBe("error"));
      await uploaded();
      expect(controller.getState().attachments[0]).toMatchObject({ status: "ready", size: 6 });
    });

    it("lets a part refused for the size it said wait for room once its bytes fit one upload but not the message", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 20, maxUploadBytes: 12 });
      controller.addFiles([bytes(10)]);
      controller.addPending([{ name: "fwd.pdf", type: "application/pdf", size: 15, bytes: Promise.resolve(new Blob([new Uint8Array(11)])) }]);
      await uploaded();
      await vi.waitFor(() => expect(controller.getState().attachments[1]).toMatchObject({ status: "error", error: "overTotal", size: 11 }));
      expect(controller.getState().waiting).toBe(1);
    });

    it("keeps refused a part that said it was larger than one upload when its bytes cannot be had", async () => {
      const { controller } = setup({ maxUploadBytes: 12 });
      const lost = deferred<Blob>();
      controller.addPending([{ name: "fwd.pdf", type: "application/pdf", size: 15, bytes: lost.promise }]);
      lost.reject(new TypeError("network"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "tooLarge" });
    });

    it("never lets in, when room opens, a waiting part whose bytes turned out larger than one upload (review M3)", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 20, maxUploadBytes: 12 });
      const [a, b] = controller.addFiles([bytes(8, "a"), bytes(8, "b")]);
      controller.addPending([{ name: "fwd.pdf", type: "application/pdf", size: 5, bytes: Promise.resolve(new Blob([new Uint8Array(13)])) }]);
      await vi.waitFor(() => expect(controller.getState().attachments[2]).toMatchObject({ error: "tooLarge", size: 13 }));
      await uploaded();
      controller.removeAttachment(a!.key);
      controller.removeAttachment(b!.key);
      expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "tooLarge" });
    });

    it("keeps a waiting part whose bytes are exactly one upload, at that size (review M9)", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 20, maxUploadBytes: 12 });
      controller.addFiles([bytes(10)]);
      controller.addPending([{ name: "fwd.pdf", type: "application/pdf", size: 11, bytes: Promise.resolve(new Blob([new Uint8Array(12)])) }]);
      await uploaded();
      await vi.waitFor(() => expect(controller.getState().attachments[1]).toMatchObject({ error: "overTotal", size: 12 }));
    });

    it("does not let a waiting part whose bytes could not be had come in when room opens (review M6)", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      const [six] = controller.addFiles([bytes(6)]);
      controller.addPending([{ name: "lost.pdf", type: "application/pdf", size: 5, bytes: Promise.reject(new TypeError("network")) }]);
      await uploaded();
      await vi.waitFor(() => expect(controller.getState().attachments[1]).toMatchObject({ error: "failed" }));
      controller.removeAttachment(six!.key);
      expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "failed" });
    });

    it("lets a waiting forwarded part in when its bytes turn out to fit (CodeRabbit on #30)", async () => {
      // Announced as 6 and 5, the downloads hold 6 and 3: 9 bytes, under the limit of 10.
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      controller.update({ to: [recipient({ name: null, email: "a@example.org" })], subject: "x" });
      controller.addPending([
        { name: "six.pdf", type: "application/pdf", size: 6, bytes: Promise.resolve(new Blob([new Uint8Array(6)])) },
        { name: "three.pdf", type: "application/pdf", size: 5, bytes: Promise.resolve(new Blob([new Uint8Array(3)])) },
      ]);
      expect(controller.getState().attachments[1]).toMatchObject({ error: "overTotal" });
      await uploaded();
      await uploaded();
      expect(controller.getState().attachments.map((part) => `${part.name}:${part.error ?? part.status}:${part.size}`)).toEqual(["six.pdf:ready:6", "three.pdf:ready:3"]);
      expect(controller.getState().attachedBytes).toBe(9);
      expect(controller.unfinished()).toBeNull();
    });

    it("keeps a waiting forwarded part waiting at its real size, and refuses one larger than one upload", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10, maxUploadBytes: 12 });
      controller.addFiles([bytes(8)]);
      const big = deferred<Blob>();
      controller.addPending([
        { name: "four.pdf", type: "application/pdf", size: 3, bytes: Promise.resolve(new Blob([new Uint8Array(4)])) },
        { name: "huge.pdf", type: "application/pdf", size: 5, bytes: big.promise },
      ]);
      big.resolve(new Blob([new Uint8Array(13)]));
      await uploaded();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const state = controller.getState().attachments.slice(1).map((part) => `${part.name}:${part.error ?? part.status}:${part.size}`);
      expect(state).toEqual(["four.pdf:overTotal:4", "huge.pdf:tooLarge:13"]);
      expect(controller.getState().waiting).toBe(1);
    });

    it("holds the message back, and shows the real total, when a forwarded part turns out larger than it said", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      controller.update({ to: [recipient({ name: null, email: "a@example.org" })], subject: "x" });
      controller.addPending([{ name: "fwd.pdf", type: "application/pdf", size: 4, bytes: Promise.resolve(new Blob([new Uint8Array(9)])) }]);
      controller.addFiles([bytes(5, "later")]);
      await uploaded();
      expect(controller.getState().attachedBytes).toBe(14);
      expect(controller.unfinished()).toBe("tooLarge");
    });

    it("saves parts that come exactly to the limit", async () => {
      const { controller, client, uploaded } = setup({ maxAttachmentsBytes: 10 });
      controller.addFiles([bytes(10)]);
      await uploaded();
      const call = vi.spyOn(client, "call");
      expect(await controller.save()).toBe(true);
      expect(call).toHaveBeenCalledWith("Email/set", expect.objectContaining({ create: expect.anything() }));
    });

    it("counts the parts a draft is opened with", () => {
      const { client, clock } = setup();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers },
        { identityId: "I1", html: "<p></p>", attachments: [{ key: "k1", name: "a.pdf", type: "application/pdf", size: 7, status: "ready", loaded: 7, inline: false, blobId: "B1" }] },
      );
      expect(controller.getState().attachedBytes).toBe(7);
    });

    it("keeps the room of pasted images that fit for them, before the editor puts them into the body", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      const png = (size: number, name: string) => ({ blob: new Blob([new Uint8Array(size)], { type: "image/png" }), name, type: "image/png" });
      const [first, second] = controller.addFiles([png(5, "first.png"), png(6, "second.png")], true);
      expect(second).toMatchObject({ error: "overTotal", inline: false });
      controller.update({ html: `<p><img src="${first!.previewUrl}" data-cid="${first!.cid}"></p>` });
      await uploaded();
      expect(controller.getState().attachments.map((part) => `${part.name}:${part.error ?? part.status}`)).toEqual(["first.png:ready", "second.png:overTotal"]);
      expect(controller.getState().attachedBytes).toBe(5);
    });

    it("does not count a failed upload as a file waiting for room", async () => {
      const { controller, client, uploaded } = setup({ maxAttachmentsBytes: 10 });
      vi.spyOn(client, "upload").mockRejectedValueOnce(new TypeError("network"));
      controller.addFiles([bytes(4, "broken")]);
      await uploaded();
      expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "failed" });
      expect(controller.getState().waiting).toBe(0);
    });

    it("tells its listeners of a state already decided, once per change", async () => {
      const { controller, uploaded } = setup({ maxAttachmentsBytes: 10 });
      const [a] = controller.addFiles([bytes(6, "a")]);
      controller.addFiles([bytes(6, "b")]);
      await uploaded();
      const seen: string[] = [];
      controller.subscribe(() => {
        const state = controller.getState();
        const waiting = state.attachments.filter((part) => part.error === "overTotal").length;
        seen.push(`${state.attachedBytes}/${controller.attachedBytes()} ${state.waiting}/${waiting}`);
      });
      controller.removeAttachment(a!.key);
      // Every state a listener sees is decided: the total and the waiting count it shows are the real ones.
      for (const line of seen) expect(line).toMatch(/^(\d+)\/\1 (\d+)\/\2$/);
      expect(seen.length).toBeLessThanOrEqual(2);
      await uploaded();
    });

    it("does not upload a part whose bytes arrive after it was removed", async () => {
      const { controller, client } = setup();
      const upload = vi.spyOn(client, "upload");
      const bytes = deferred<Blob>();
      controller.addPending([{ name: "late.pdf", type: "application/pdf", size: 1, bytes: bytes.promise }]);
      controller.removeAttachment(controller.getState().attachments[0]!.key);
      bytes.resolve(new Blob(["x"]));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(upload).not.toHaveBeenCalled();
    });

    it("keeps a refused image of a forwarded message in its place in the body, so removing it takes it out", () => {
      const { controller } = setup({ maxAttachmentsBytes: 10 });
      controller.addPending([
        { name: "report.pdf", type: "application/pdf", size: 8, bytes: new Promise<Blob>(() => {}) },
        { name: "chart.png", type: "image/png", size: 5, inline: true, cid: "chart@rustpost", previewUrl: "blob:x/chart", bytes: new Promise<Blob>(() => {}) },
      ]);
      expect(controller.getState().attachments[1]).toMatchObject({ error: "overTotal", inline: true, cid: "chart@rustpost" });
    });

    it("does not count a forwarded image that could not be fetched", () => {
      const { controller } = setup({ maxAttachmentsBytes: 10 });
      const failed = Promise.reject(new TypeError("network"));
      failed.catch(() => {});
      controller.addPending([
        { name: "chart.png", type: "image/png", size: 6, bytes: failed, failed: true },
        { name: "report.pdf", type: "application/pdf", size: 6, bytes: new Promise<Blob>(() => {}) },
      ]);
      expect(controller.getState().attachments.map((part) => part.error ?? part.status)).toEqual(["failed", "uploading"]);
    });

    it("does not ask the server to store parts over the limit, and says why", async () => {
      const { controller, client, uploaded } = setup({ maxAttachmentsBytes: 10 });
      const [image] = controller.addFiles([{ blob: new Blob([new Uint8Array(6)], { type: "image/png" }), name: "shot.png", type: "image/png" }], true);
      const withImage = `<p>x<img src="${image!.previewUrl}" data-cid="${image!.cid}"></p>`;
      controller.update({ html: withImage });
      await uploaded();
      controller.update({ html: "<p>x</p>" });
      controller.addFiles([bytes(6)]);
      await uploaded();
      controller.update({ html: withImage });
      const call = vi.spyOn(client, "call");
      expect(await controller.save()).toBe(false);
      expect(controller.getState()).toMatchObject({ saveStatus: "error", saveError: { type: "tooLarge" } });
      expect(call).not.toHaveBeenCalled();
    });

    it("holds the message back, and says why, when an image brought back into the body takes the parts over", async () => {
      const { controller, client, uploaded } = setup({ maxAttachmentsBytes: 10 });
      controller.update({ to: [recipient({ name: null, email: "a@example.org" })], subject: "x" });
      const [image] = controller.addFiles([{ blob: new Blob([new Uint8Array(6)], { type: "image/png" }), name: "shot.png", type: "image/png" }], true);
      const withImage = `<p>x<img src="${image!.previewUrl}" data-cid="${image!.cid}"></p>`;
      controller.update({ html: withImage });
      await uploaded();
      // Taken out of the body, the image no longer counts, so a file fits.
      controller.update({ html: "<p>x</p>" });
      expect(controller.addFiles([bytes(6)])[0]).toMatchObject({ status: "uploading" });
      await uploaded();
      // Undo brings the image back.
      controller.update({ html: withImage });
      expect(controller.attachedBytes()).toBe(12);
      expect(controller.unfinished()).toBe("tooLarge");
      const call = vi.spyOn(client, "call");
      expect(await controller.send()).toEqual({ ok: false, problem: "tooLarge" });
      expect(call.mock.calls.some(([name, args]) => name === "Email/set" && "create" in (args as object))).toBe(false);
      expect(await controller.close()).toMatchObject({ ok: false, problem: "tooLarge" });
    });
  });

  it("turns inline images into cid parts", async () => {
    const { controller, uploaded } = setup();
    const [image] = controller.addFiles([{ blob: new Blob([new Uint8Array([137, 80])], { type: "image/png" }), name: "shot.png", type: "image/png" }], true);
    await uploaded();
    controller.addFiles([{ blob: new Blob([new Uint8Array([137, 80])], { type: "image/png" }), name: "removed.png", type: "image/png" }], true);
    await uploaded();
    controller.update({ html: `<p>See <img src="${image!.previewUrl}" data-cid="${image!.cid}"></p>` });
    const object = controller.emailObject();
    const html = (object.bodyValues as Record<string, { value: string }>).html!.value;
    expect(html).toContain(`src="cid:${image!.cid}"`);
    expect(html).not.toContain("blob:");
    expect(object.attachments).toEqual([expect.objectContaining({ disposition: "inline", cid: image!.cid, type: "image/png" })]);
  });

  it("leaves out an inline image whose part failed, instead of sending a dangling cid", async () => {
    const { controller, uploaded } = setup();
    controller.addPending([{ name: "logo.png", type: "image/png", size: 2, inline: true, cid: "lost@rustpost", previewUrl: "blob:x/1", bytes: Promise.reject(new Error("offline")) }]);
    await uploaded();
    controller.update({ html: '<p>Logo <img src="blob:x/1" data-cid="lost@rustpost" alt="Wren &amp; Co"></p>' });
    const object = controller.emailObject();
    const bodies = object.bodyValues as Record<string, { value: string }>;
    expect(bodies.html!.value).not.toContain("<img");
    expect(bodies.html!.value).toContain("<p>Logo [Wren &amp; Co]</p>");
    expect(bodies.text!.value).toBe("Logo [Wren & Co]");
    expect(object.attachments).toEqual([]);
  });

  describe("with an image or a file that has not arrived", () => {
    const png = () => new Blob([new Uint8Array([137, 80])], { type: "image/png" });
    const to = [recipient({ name: null, email: "ana@example.org" })];
    const showing = (cid: string) => `<p>See <img src="blob:x/1" data-cid="${cid}" alt="Chart"></p>`;

    /** A composer with an image pasted into the body; the test ends its upload. */
    function pasted() {
      const context = setup();
      const gate = deferred<void>();
      const upload = context.client.upload.bind(context.client);
      vi.spyOn(context.client, "upload").mockImplementationOnce(async (...args) => {
        await gate.promise;
        return upload(...args);
      });
      const [image] = context.controller.addFiles([{ blob: png(), name: "chart.png", type: "image/png" }], true);
      context.controller.update({ to, subject: "Chart", html: showing(image!.cid!) });
      const fail = async () => {
        gate.reject(new TypeError("offline"));
        await context.uploaded();
      };
      const finish = async () => {
        gate.resolve();
        await context.uploaded();
      };
      const stored = () => context.server.emails.find((email) => email.id === context.controller.getState().draftId);
      return { ...context, image: image!, fail, finish, stored };
    }

    it("does not send without an image whose upload failed", async () => {
      const { controller, server, image, fail } = pasted();
      await fail();
      expect(await controller.send()).toEqual({ ok: false, problem: "attachmentFailed" });
      expect(server.requests.flatMap((request) => request.methodCalls).filter(([name]) => name.endsWith("/set"))).toEqual([]);
      // Deleting it from the body is enough.
      controller.update({ html: "<p>See</p>" });
      expect(controller.getState().attachments).toEqual([expect.objectContaining({ key: image.key, status: "error" })]);
      expect((await controller.send()).ok).toBe(true);
    });

    it("does not send without a file whose upload failed, until it is removed", async () => {
      const { controller, client, uploaded } = setup();
      vi.spyOn(client, "upload").mockRejectedValueOnce(new TypeError("offline"));
      const [file] = controller.addFiles([{ blob: png(), name: "plan.pdf", type: "application/pdf" }]);
      controller.update({ to });
      await uploaded();
      expect(await controller.send()).toEqual({ ok: false, problem: "attachmentFailed" });
      controller.removeAttachment(file!.key);
      expect((await controller.send()).ok).toBe(true);
    });

    it("does not send an image whose attachment was removed", async () => {
      const { controller, image, finish } = pasted();
      await finish();
      controller.removeAttachment(image.key); // and Undo brought the image back
      expect(await controller.send()).toEqual({ ok: false, problem: "attachmentFailed" });
    });

    it("lists a pasted image over the size limit as a failed file", async () => {
      const { controller } = setup();
      controller.update({ to });
      const [image] = controller.addFiles([{ blob: { size: 60_000_000, type: "image/png" } as Blob, name: "huge.png", type: "image/png" }], true);
      expect(image).toMatchObject({ status: "error", error: "tooLarge", inline: false });
      expect(await controller.send()).toEqual({ ok: false, problem: "attachmentFailed" });
    });

    it("stays open while an image uploads, and then closes with the image in the draft", async () => {
      const { controller, image, finish, stored } = pasted();
      expect(await controller.close()).toEqual({ ok: false, problem: "uploading" });
      await finish();
      expect(await controller.close()).toEqual({ ok: true });
      expect(stored()?.attachments).toEqual([expect.objectContaining({ cid: image.cid, disposition: "inline" })]);
    });

    it("stays open for a file that uploads when nothing else changed", async () => {
      const { controller, client } = setup();
      vi.spyOn(client, "upload").mockReturnValueOnce(new Promise(() => {}));
      controller.addFiles([{ blob: png(), name: "plan.pdf", type: "application/pdf" }]);
      expect(await controller.close()).toEqual({ ok: false, problem: "uploading" });
    });

    it("stays open when the draft was already saved without the image", async () => {
      const { controller, fail } = pasted();
      await fail();
      await controller.save();
      expect(controller.getState()).toMatchObject({ saveStatus: "saved", dirty: false });
      expect(await controller.close()).toEqual({ ok: false, problem: "attachmentFailed" });
    });

    it("stays open when the draft cannot be saved", async () => {
      const { controller, client, server } = setup();
      controller.update({ subject: "Plan" });
      vi.spyOn(client, "call").mockRejectedValueOnce(new TypeError("offline"));
      expect(await controller.close()).toEqual({ ok: false, setError: { type: "serverFail" } });
      controller.update({ subject: "Plan B" });
      expect(await controller.close()).toEqual({ ok: true });
      expect(server.emails.some((email) => email.subject === "Plan B")).toBe(true);
    });

    const refused = { ok: false as const, error: { type: "crypto.noOwnKey" } };
    it.each<[string, boolean, () => Promise<unknown>, string]>([
      ["the server refuses the draft", false, async () => ({ notCreated: { d1: { type: "overQuota" } } }), "overQuota"],
      ["the request fails", false, async () => Promise.reject(new TypeError("offline")), "serverFail"],
      ["the encrypted draft is refused", true, async () => refused, "crypto.noOwnKey"],
      ["encrypting the draft fails", true, async () => Promise.reject(new Error("worker")), "serverFail"],
    ])("stays open, after one try, when %s", async (_name, encrypt, answer, type) => {
      const { client, clock } = setup();
      const save = vi.fn(answer);
      vi.spyOn(client, "call").mockImplementation(save as never);
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { save: save as never, send: vi.fn() } },
        { identityId: "I1", encrypt },
      );
      controller.update({ subject: "Plan" });
      expect(await controller.close()).toEqual({ ok: false, setError: expect.objectContaining({ type }) });
      expect(save).toHaveBeenCalledTimes(1);
    });

    it("saves what was written while a send the server refused was on its way", async () => {
      const { controller, server } = setup({ canSend: false });
      controller.update({ to, subject: "One" });
      const sending = controller.send();
      await Promise.resolve();
      expect(controller.getState().sending).toBe(true);
      controller.update({ subject: "Two" });
      expect((await sending).ok).toBe(false);
      expect(await controller.close()).toEqual({ ok: true });
      expect(server.emails.find((email) => email.id === controller.getState().draftId)?.subject).toBe("Two");
    });

    it("saves an unchanged message that could not be sent", async () => {
      const { client, server, clock } = setup();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers },
        { identityId: "I1", to, subject: "Re: plan", html: "<p>Quote</p>" },
      );
      const call = client.call.bind(client);
      const stores = vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => (name === "Email/set" ? ({ notCreated: { d1: { type: "overQuota" } } } as never) : call(name, args, signal)));
      expect(await controller.send()).toEqual({ ok: false, setError: { type: "overQuota" } });
      stores.mockRestore();
      expect(await controller.close()).toEqual({ ok: true });
      expect(server.emails.find((email) => email.id === controller.getState().draftId)?.subject).toBe("Re: plan");
    });

    it.each([
      ["before", true],
      ["after", false],
    ])("keeps a file whose upload fails %s Encrypt is turned on again", async (_name, again) => {
      const { client, clock } = setup();
      const gate = deferred<never>();
      vi.spyOn(client, "upload").mockReturnValueOnce(gate.promise);
      const save = vi.fn(async () => ({ ok: true as const, draftId: "D1" }));
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { save, send: vi.fn() } },
        { identityId: "I1", encrypt: true },
      );
      controller.addFiles([{ blob: png(), name: "a.pdf", type: "application/pdf" }]);
      expect(client.upload).not.toHaveBeenCalled(); // encrypted: nothing leaves the browser in the clear
      controller.setSecurity({ encrypt: false });
      if (!again) controller.setSecurity({ encrypt: true });
      gate.reject(new TypeError("offline"));
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe(again ? "error" : "ready"));
      if (again) controller.setSecurity({ encrypt: true });
      expect(controller.getState().attachments[0]).toMatchObject({ status: "ready" });
      expect(await controller.close()).toEqual({ ok: true });
    });

    it("does not take the default security for a change", async () => {
      const { client, server, clock } = setup();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers },
        { identityId: "I1", html: "<p>Plan</p>", draftId: "Dstored" },
      );
      controller.addPending([{ name: "a.pdf", type: "application/pdf", size: 2, bytes: new Promise(() => {}) }]);
      controller.setSecurity({ sign: true }, true);
      expect(controller.getState()).toMatchObject({ sign: true, dirty: false });
      expect(await controller.close()).toEqual({ ok: true });
      expect(server.requests).toHaveLength(0);
    });

    it("saves the default security with a message that was changed before", async () => {
      const { controller } = setup();
      controller.update({ subject: "Plan" });
      await controller.save();
      controller.setSecurity({ sign: true }, true);
      expect(controller.getState()).toMatchObject({ sign: true, dirty: true });
    });

    it("stays open when there is nowhere to save the draft", async () => {
      const { controller } = setup({ identities: [] });
      controller.update({ subject: "Plan" });
      expect(await controller.close()).toEqual({ ok: false, problem: "noIdentity" });

      const { client, clock } = setup();
      const noDrafts = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => undefined, identities: () => identities(), timers: clock.timers });
      noDrafts.update({ subject: "Plan" });
      expect(await noDrafts.close()).toEqual({ ok: false, problem: "noDrafts" });
    });

    it("closes an emptied message without saving it, and is over then", async () => {
      const { controller, server, clock } = setup();
      controller.update({ subject: "Plan" });
      controller.update({ subject: "" });
      expect(await controller.close()).toEqual({ ok: true });
      expect(server.requests).toHaveLength(0);
      controller.update({ subject: "Too late" });
      expect(clock.count).toBe(0);
      expect(controller.getState().subject).toBe("");
    });

    it("saves what is written while closing saves", async () => {
      const { controller, server } = setup();
      controller.update({ subject: "One" });
      const closing = controller.close();
      controller.update({ subject: "Two" });
      expect(await closing).toEqual({ ok: true });
      expect(server.emails.find((email) => email.id === controller.getState().draftId)?.subject).toBe("Two");
    });

    it("closes a reopened draft nobody changed at once, and leaves it as it is stored", async () => {
      const { client, server, clock } = setup();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers },
        { identityId: "I1", html: "<p>Plan</p>", draftId: "Dstored" },
      );
      controller.addPending([
        { name: "a.pdf", type: "application/pdf", size: 2, bytes: Promise.resolve(png()) },
        { name: "b.pdf", type: "application/pdf", size: 2, bytes: new Promise(() => {}) },
      ]);
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("ready"));
      expect(clock.count).toBe(0);
      const before = server.requests.length;
      expect(await controller.close()).toEqual({ ok: true });
      expect(server.requests).toHaveLength(before);
    });

    it("counts again, when Encrypt is turned back on, a file whose upload failed but whose bytes are kept here (rule 10)", async () => {
      const { client, clock } = setup();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { save: vi.fn(), send: vi.fn() } },
        { identityId: "I1", html: "<p>Plan</p>", encrypt: true },
      );
      controller.addFiles([{ blob: new Blob([new Uint8Array(4)]), name: "kept.bin", type: "application/octet-stream" }]);
      expect(controller.getState().attachedBytes).toBe(4);
      vi.spyOn(client, "upload").mockRejectedValue(new TypeError("network"));
      controller.setSecurity({ encrypt: false });
      await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "failed" }));
      expect(controller.getState().attachedBytes).toBe(0);
      controller.setSecurity({ encrypt: true });
      expect(controller.getState().attachments[0]).toMatchObject({ status: "ready" });
      expect(controller.getState().attachedBytes).toBe(4);
    });

    it("lets a failed file kept here in again with Encrypt only if there is room (rule 10)", async () => {
      const { client, clock } = setup();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, maxAttachmentsBytes: 10, protected: { save: vi.fn(), send: vi.fn() } },
        { identityId: "I1", html: "<p>Plan</p>", encrypt: true },
      );
      controller.addFiles([{ blob: new Blob([new Uint8Array(6)]), name: "kept.bin", type: "application/octet-stream" }]);
      const upload = vi.spyOn(client, "upload").mockRejectedValueOnce(new TypeError("network"));
      controller.setSecurity({ encrypt: false });
      await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "failed" }));
      upload.mockRestore();
      controller.addFiles([{ blob: new Blob([new Uint8Array(6)]), name: "second.bin", type: "application/octet-stream" }]);
      await vi.waitFor(() => expect(controller.getState().attachments[1]).toMatchObject({ status: "ready" }));
      controller.setSecurity({ encrypt: true });
      expect(controller.getState().attachments.map((part) => `${part.name}:${part.error ?? part.status}`)).toEqual(["kept.bin:overTotal", "second.bin:ready"]);
      expect(controller.getState().attachedBytes).toBe(6);
      // Room again: it comes in, kept here.
      controller.removeAttachment(controller.getState().attachments[1]!.key);
      expect(controller.getState().attachments[0]).toMatchObject({ status: "ready" });
    });

    it("counts a forwarded part kept here for an encrypted message at the size of its bytes", async () => {
      const { client, clock } = setup();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { save: vi.fn(), send: vi.fn() } },
        { identityId: "I1", html: "<p>Plan</p>", encrypt: true },
      );
      controller.addPending([{ name: "fwd.pdf", type: "application/pdf", size: 8, bytes: Promise.resolve(new Blob([new Uint8Array(3)])) }]);
      await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ status: "ready", size: 3 }));
      expect(controller.getState().attachedBytes).toBe(3);
    });

    it("does not upload a file that waits for room when Encrypt is turned off, and lets it in once there is room", async () => {
      const { client, clock } = setup();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, maxAttachmentsBytes: 10, protected: { save: vi.fn(), send: vi.fn() } },
        { identityId: "I1", html: "<p>Plan</p>", encrypt: true },
      );
      controller.addFiles([{ blob: new Blob([new Uint8Array(6)]), name: "kept.bin", type: "application/octet-stream" }]);
      const failing = vi.spyOn(client, "upload").mockRejectedValueOnce(new TypeError("network"));
      controller.setSecurity({ encrypt: false });
      await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ status: "error", error: "failed" }));
      failing.mockRestore();
      controller.addFiles([{ blob: new Blob([new Uint8Array(6)]), name: "second.bin", type: "application/octet-stream" }]);
      await vi.waitFor(() => expect(controller.getState().attachments[1]).toMatchObject({ status: "ready" }));
      controller.setSecurity({ encrypt: true });
      const upload = vi.spyOn(client, "upload");
      controller.setSecurity({ encrypt: false });
      expect(upload).not.toHaveBeenCalled();
      expect(controller.getState().attachedBytes).toBeLessThanOrEqual(10);
      controller.removeAttachment(controller.getState().attachments[1]!.key);
      await vi.waitFor(() => expect(controller.getState().attachments[0]).toMatchObject({ status: "ready", error: undefined }));
      expect(controller.unfinished()).toBeNull();
    });

    it("uploads a part that arrives after Encrypt was turned off", async () => {
      const { client, clock } = setup();
      const bytes = deferred<Blob>();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { save: vi.fn(), send: vi.fn() } },
        { identityId: "I1", html: "<p>Plan</p>", encrypt: true },
      );
      controller.addPending([{ name: "a.pdf", type: "application/pdf", size: 2, bytes: bytes.promise }]);
      controller.setSecurity({ encrypt: false });
      bytes.resolve(png());
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("ready"));
      expect(controller.emailObject().attachments).toEqual([expect.objectContaining({ name: "a.pdf" })]);
    });

    it("saves an encrypted draft again when a part arrives after a save", async () => {
      const { client, clock } = setup();
      const bytes = deferred<Blob>();
      const save = vi.fn(async () => ({ ok: true as const, draftId: "D1" }));
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { save, send: vi.fn() } },
        { identityId: "I1", html: "<p>Plan</p>", encrypt: true },
      );
      controller.addPending([{ name: "a.pdf", type: "application/pdf", size: 2, bytes: bytes.promise }]);
      controller.update({ subject: "Plan" });
      await controller.save();
      bytes.resolve(png());
      await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("ready"));
      expect(await controller.close()).toEqual({ ok: true });
      expect(save).toHaveBeenCalledTimes(2);
    });
  });

  it("discards the saved copy", async () => {
    const { controller, server } = setup();
    controller.update({ subject: "Throw away" });
    await controller.save();
    const draftId = controller.getState().draftId!;
    await controller.discard();
    expect(server.emails.some((email) => email.id === draftId)).toBe(false);
  });

  describe("with a version in Drafts", () => {
    const to = [recipient({ name: null, email: "ana@example.org" })];
    const pdf = () => new Blob(["x"], { type: "application/pdf" });

    /** A draft stored with a file, opened again: the file is on its way until `arrive` or `fail`. */
    async function reopened() {
      const context = setup();
      const first = context.controller;
      first.update({ to, subject: "Offer" });
      first.addFiles([{ blob: pdf(), name: "offer.pdf", type: "application/pdf" }]);
      await context.uploaded();
      await first.close();
      const original = first.getState().draftId!;
      const gate = deferred<Blob>();
      const controller = new DraftController(first.environment, { identityId: "I1", to, subject: "Offer", html: "<p></p>", draftId: original });
      controller.addPending([{ name: "offer.pdf", type: "application/pdf", size: 1, bytes: gate.promise }]);
      const settled = (status: string) => vi.waitFor(() => expect(controller.getState().attachments[0]?.status).toBe(status));
      return {
        ...context,
        controller,
        original,
        arrive: () => (gate.resolve(pdf()), settled("ready")),
        fail: () => (gate.reject(new TypeError("offline")), settled("error")),
        drafts: () => context.server.emails.filter((email) => email.subject?.startsWith("Offer") && email.mailboxIds[MAILBOX.drafts]).map((email) => email.id),
      };
    }

    it("keeps it until a newer one holds the files that come back from it", async () => {
      const { controller, original, arrive, drafts } = await reopened();
      controller.update({ subject: "Offer 2" });
      await controller.save();
      const without = controller.getState().draftId!;
      expect(drafts()).toEqual([without, original]);
      expect([original, without].map((id) => controller.holds(id))).toEqual([true, true]);
      controller.update({ subject: "Offer 3" });
      await controller.save();
      expect(drafts()).toEqual([controller.getState().draftId, original]);
      await arrive();
      expect(await controller.close()).toEqual({ ok: true });
      expect(drafts()).toEqual([controller.getState().draftId]);
    });

    it("keeps it when a file cannot be fetched, until the person removes the file", async () => {
      const { controller, original, fail, drafts } = await reopened();
      await fail();
      controller.update({ subject: "Offer 2" });
      await controller.save();
      expect(drafts()).toContain(original);
      expect(await controller.close()).toEqual({ ok: false, problem: "attachmentFailed" });
      controller.removeAttachment(controller.getState().attachments[0]!.key);
      expect(await controller.close()).toEqual({ ok: true });
      expect(drafts()).toEqual([controller.getState().draftId]);
    });

    it("keeps it when a file arrives only after the new one was on its way", async () => {
      const { controller, client, original, arrive, drafts } = await reopened();
      const call = client.call.bind(client);
      const gate = deferred<void>();
      vi.spyOn(client, "call").mockImplementationOnce(async (...args) => {
        const answer = await call(...args);
        await gate.promise;
        return answer;
      });
      controller.update({ subject: "Offer 2" });
      const saving = controller.save();
      await arrive();
      gate.resolve();
      await saving;
      expect(drafts()).toContain(original);
      await controller.save();
      expect(drafts()).toEqual([controller.getState().draftId]);
    });

    it("keeps it when the server refuses the new one", async () => {
      const { controller, client, original, arrive, drafts } = await reopened();
      await arrive();
      controller.update({ subject: "Offer 2" });
      const call = vi.spyOn(client, "call").mockResolvedValueOnce({ notCreated: { d1: { type: "overQuota" } } } as never);
      expect(await controller.save()).toBe(false);
      expect(call).toHaveBeenCalledTimes(1);
      expect(drafts()).toEqual([original]);
      call.mockRestore();
      expect(await controller.save()).toBe(true);
      expect(drafts()).toEqual([controller.getState().draftId]);
    });

    it("tries again to destroy one that could not be destroyed", async () => {
      const { controller, client, original, arrive, drafts } = await reopened();
      await arrive();
      const call = client.call.bind(client);
      vi.spyOn(client, "call").mockImplementationOnce(call).mockRejectedValueOnce(new TypeError("offline"));
      controller.update({ subject: "Offer 2" });
      expect(await controller.save()).toBe(true);
      expect(drafts()).toContain(original);
      controller.update({ subject: "Offer 3" });
      await controller.save();
      expect(drafts()).toEqual([controller.getState().draftId]);
    });

    it("keeps it when a protected message is refused", async () => {
      const { client, server, clock } = setup();
      const send = vi.fn(async () => ({ ok: false as const, setError: { type: "forbiddenToSend" } }));
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send, save: vi.fn() } },
        { identityId: "I1", html: "<p></p>", sign: true },
      );
      controller.update({ to, subject: "Signed" });
      await controller.save();
      expect((await controller.send()).ok).toBe(false);
      expect(await controller.close()).toEqual({ ok: true });
      expect(server.emails.filter((email) => email.subject === "Signed").map((email) => email.id)).toEqual([controller.getState().draftId]);
    });
  });

  describe("while the message is on its way", () => {
    /** A message whose sending waits for `go`; `saved` when its draft is up to date, so that the draft is what is sent. */
    async function sending(options: Parameters<typeof setup>[0] & { saved?: boolean } = {}) {
      const context = setup(options);
      const { controller, client, server } = context;
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Trip" });
      await controller.save();
      controller.update({ subject: "Trip!" });
      if (options.saved) await controller.save();
      const gate = deferred<void>();
      const asked = deferred<void>();
      onSubmit(client, async (go) => {
        asked.resolve();
        await gate.promise;
        return go();
      });
      const outcome = controller.send();
      await asked.promise;
      const inDrafts = () => server.emails.filter((email) => email.subject?.startsWith("Trip") && email.mailboxIds[MAILBOX.drafts]).length;
      const inSent = () => server.emails.filter((email) => email.subject === "Trip!" && email.mailboxIds[MAILBOX.sent]).length;
      return { ...context, outcome, go: () => gate.resolve(), inDrafts, inSent };
    }

    it("is not sent again", async () => {
      const { controller, outcome, go, server } = await sending();
      const again = controller.send();
      go();
      expect([(await outcome).ok, (await again).ok]).toEqual([true, true]);
      expect(server.requests.flatMap((request) => request.methodCalls).filter(([name]) => name === "EmailSubmission/set")).toHaveLength(1);
    });

    it.each([
      ["Encrypt is turned on", (controller: DraftController) => controller.setSecurity({ encrypt: true }), false],
      ["Encrypt is turned on and off", (controller: DraftController) => (controller.setSecurity({ encrypt: true }), controller.setSecurity({ encrypt: false })), true],
      ["another kind of key is chosen", (controller: DraftController) => controller.setSecurity({ cryptoType: "smime" }), true],
      ["the settings turn Encrypt on", (controller: DraftController) => controller.setSecurity({ encrypt: true }, true), true],
    ])("is over or not when %s meanwhile", async (_name, change, over) => {
      const { controller, outcome, go } = await sending({ saved: true });
      change(controller);
      go();
      expect((await outcome).ok).toBe(over);
      expect(controller.getState().encrypt).toBe(!over);
    });

    it("has the default security that comes meanwhile, when it could not be sent", async () => {
      const { controller, outcome, go } = await sending({ saved: true, canSend: false });
      controller.setSecurity({ encrypt: true }, true);
      go();
      expect((await outcome).ok).toBe(false);
      expect(controller.getState().encrypt).toBe(true);
    });

    it("is not sent when it is discarded while it is stored", async () => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Never mind" });
      const call = client.call.bind(client);
      let discarding: Promise<unknown> | undefined;
      vi.spyOn(client, "call").mockImplementation((name, args, signal) => {
        if (name === "Email/set" && "create" in args) discarding = controller.discard();
        return call(name, args, signal);
      });
      expect((await controller.send()).ok).toBe(false);
      await discarding;
      expect(server.submissions).toHaveLength(0);
      expect(server.emails.some((email) => email.subject === "Never mind")).toBe(false);
    });

    it("is not saved: no draft is left over", async () => {
      const { controller, outcome, go, inDrafts, inSent } = await sending();
      const saving = controller.save();
      go();
      await outcome;
      await saving;
      await vi.waitFor(() => expect(inDrafts()).toBe(0));
      expect(inSent()).toBe(1);
    });

    it.each([
      ["a stored one", { saved: true }],
      ["one that is stored with it", {}],
    ])("keeps what is changed meanwhile as a message of its own: %s", async (_name, options) => {
      const { controller, outcome, go, inDrafts, inSent, server } = await sending(options);
      controller.update({ html: "<p>One more thing</p>" });
      const closing = controller.close();
      go();
      expect(await outcome).toMatchObject({ ok: false, problem: "alreadySent" });
      expect(await closing).toEqual({ ok: false, problem: null });
      expect(controller.getState()).toMatchObject({ sending: false, dirty: true, html: "<p>One more thing</p>" });
      expect(inSent()).toBe(1);
      expect(await controller.close()).toEqual({ ok: true });
      expect(inSent()).toBe(1);
      await vi.waitFor(() => expect(inDrafts()).toBe(1));
      const draft = server.emails.find((email) => email.id === controller.getState().draftId)!;
      expect(draft.mailboxIds).toEqual({ [MAILBOX.drafts]: true });
    });

    it.each<[string, (controller: DraftController) => void]>([
      ["the subject", (controller) => controller.update({ subject: "Trip, later" })],
      ["the recipients", (controller) => controller.update({ cc: [recipient({ name: null, email: "eva@example.org" })] })],
      ["the address it is sent from", (controller) => controller.update({ identityId: "I2" })],
      ["a file", (controller) => void controller.addFiles([{ blob: new Blob(["x"]), name: "a.pdf", type: "application/pdf" }])],
    ])("stays open when %s changed meanwhile, and the list catches up", async (_name, change) => {
      const { controller, outcome, go, savedCount } = await sending({ saved: true });
      change(controller);
      const before = savedCount();
      go();
      expect(await outcome).toMatchObject({ ok: false, problem: "alreadySent" });
      expect(savedCount()).toBe(before + 1);
    });

    it("sends what was changed meanwhile when it is sent again", async () => {
      const { controller, outcome, go, inSent, inDrafts } = await sending({ saved: true });
      controller.update({ html: "<p>One more thing</p>" });
      go();
      await outcome;
      expect((await controller.send()).ok).toBe(true);
      expect(inSent()).toBe(2);
      await vi.waitFor(() => expect(inDrafts()).toBe(0));
    });

    it("keeps nothing when what was changed meanwhile was changed back, or is discarded", async () => {
      for (const then of ["back", "discard"]) {
        const { controller, outcome, go, inDrafts } = await sending({ saved: true });
        const { html } = controller.getState();
        controller.update({ html: "<p>One more thing</p>" });
        if (then === "back") controller.update({ html });
        else void controller.discard();
        go();
        expect((await outcome).ok, then).toBe(true);
        await vi.waitFor(() => expect(inDrafts(), then).toBe(0));
      }
    });

    it("is over with a protected message that went out to some, when the server has a copy", async () => {
      const { client, clock } = setup();
      const send = vi.fn(async () => ({ ok: true as const, emailId: "E9", failed: ["bo@remote.test"] }));
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send, save: vi.fn() } },
        { to: [recipient({ name: null, email: "bo@remote.test" })], subject: "Door code", encrypt: true },
      );
      expect(await controller.send()).toEqual({ ok: true, emailId: "E9", failed: ["bo@remote.test"] });
    });

    it("is not sent in the clear when Encrypt is turned on while it is stored", async () => {
      const { client, server, clock } = setup();
      const send = vi.fn(async () => ({ ok: true as const, emailId: "E9" }));
      const controller: DraftController = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send, save: vi.fn() } },
        { to: [recipient({ name: null, email: "bo@remote.test" })], subject: "Door code" },
      );
      const call = client.call.bind(client);
      vi.spyOn(client, "call").mockImplementation((name, args, signal) => {
        if (name === "Email/set" && "create" in args) controller.setSecurity({ encrypt: true });
        return call(name, args, signal);
      });
      expect((await controller.send()).ok).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);
      expect(server.submissions).toHaveLength(0);
    });

    it("is sent encrypted when Encrypt is turned on while it is signed", async () => {
      const { client, clock } = setup();
      const send = vi.fn<ProtectedHooks["send"]>(async (controller) => {
        if (controller.getState().encrypt) return { ok: true, emailId: "E9" };
        controller.setSecurity({ encrypt: true });
        return { ok: false, error: new Error("to be encrypted") };
      });
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send, save: vi.fn() } },
        { to: [recipient({ name: null, email: "bo@remote.test" })], sign: true },
      );
      expect((await controller.send()).ok).toBe(true);
      expect(send).toHaveBeenCalledTimes(2);
    });

    it("says only once that it went out", async () => {
      const { controller, client } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "One" });
      await controller.save();
      onSubmit(client, offline);
      expect((await controller.send()).ok).toBe(false);
      onSubmit(client, (go) => (controller.update({ subject: "Two" }), go()));
      expect(await controller.send()).toMatchObject({ ok: false, problem: "alreadySent" });
      expect((await controller.send()).ok).toBe(true);
    });

    it("keeps what is changed while a protected message is sent", async () => {
      const { client, clock } = setup();
      const gate = deferred<void>();
      const send = vi.fn(async () => (await gate.promise, { ok: true as const, emailId: "E9", failed: ["bo@remote.test"] }));
      const save = vi.fn(async () => ({ ok: true as const, draftId: "E10" }));
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send, save } },
        { to: [recipient({ name: null, email: "bo@remote.test" })], subject: "Door code", encrypt: true },
      );
      const outcome = controller.send();
      await vi.waitFor(() => expect(send).toHaveBeenCalled());
      controller.update({ subject: "Door code, new" });
      gate.resolve();
      expect(await outcome).toEqual({ ok: false, problem: "alreadySent", failed: ["bo@remote.test"] });
      expect(await controller.close()).toEqual({ ok: true });
      expect(controller.getState()).toMatchObject({ subject: "Door code, new", draftId: "E10", dirty: false });
    });

    it("closes once it is sent", async () => {
      const { controller, outcome, go, inDrafts } = await sending({ saved: true });
      let closed = false;
      const closing = controller.close().finally(() => (closed = true));
      await new Promise((resolve) => setTimeout(resolve));
      expect(closed).toBe(false);
      go();
      await outcome;
      expect(await closing).toEqual({ ok: true, sent: true });
      await vi.waitFor(() => expect(inDrafts()).toBe(0));
    });

    it("stays open when it could not be sent, so that this is seen", async () => {
      const { controller, outcome, go, inDrafts } = await sending({ canSend: false });
      const closing = controller.close();
      go();
      expect((await outcome).ok).toBe(false);
      expect(await closing).toEqual({ ok: false, problem: null });
      expect(await controller.close()).toEqual({ ok: true });
      expect(inDrafts()).toBe(1);
    });

    it.each([false, true])("cannot be discarded any more (draft up to date: %s)", async (saved) => {
      const { controller, outcome, go, inDrafts, inSent } = await sending({ saved });
      const discarding = controller.discard();
      await new Promise((resolve) => setTimeout(resolve));
      go();
      expect((await outcome).ok).toBe(true);
      expect(await discarding).toEqual({ sent: true });
      await vi.waitFor(() => expect(inDrafts()).toBe(0));
      expect(inSent()).toBe(1);
    });

    it("is kept when nobody changed it and it could not be sent", async () => {
      const { client, server, clock } = setup({ canSend: false });
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers },
        { identityId: "I1", to: [recipient({ name: null, email: "ana@example.org" })], subject: "Re: untouched", html: "<p>Hi</p>" },
      );
      const outcome = controller.send();
      expect(await controller.close()).toEqual({ ok: false, problem: null });
      expect((await outcome).ok).toBe(false);
      expect(await controller.close()).toEqual({ ok: true });
      expect(server.emails.filter((email) => email.subject === "Re: untouched")).toHaveLength(1);
    });

    it("is not safe yet to leave", async () => {
      const { controller, outcome, go } = await sending({ saved: true });
      expect(controller.unsaved).toBe(true);
      go();
      await outcome;
      expect(controller.unsaved).toBe(false);
    });

    it("has the list read again once it is sent", async () => {
      const { controller, savedCount } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Trip" });
      const before = savedCount();
      await controller.send();
      await vi.waitFor(() => expect(savedCount()).toBe(before + 1));
    });

    it("saves what was typed meanwhile when it could not be sent", async () => {
      const { controller, outcome, go, clock } = await sending({ canSend: false });
      controller.update({ subject: "Trip! Not yet" });
      expect(clock.count).toBe(0);
      go();
      await outcome;
      expect(clock.count).toBe(1);
    });
  });

  describe("when the answer to sending the stored draft is lost", () => {
    /** `arrived`: the server had sent it. `look`: how the question about it ends. */
    async function lost({ arrived, look = "answers" }: { arrived: boolean; look?: "answers" | "fails" }, prepare?: (context: ReturnType<typeof setup>) => Promise<void>, firstLook: (() => Promise<void>) | null = null) {
      const context = setup();
      await prepare?.(context);
      const { controller, client, server } = context;
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Lost" });
      await controller.save();
      const draftId = controller.getState().draftId!;
      const batch = client.batch.bind(client);
      const lookups = vi.spyOn(client, "batch");
      let lose = true;
      let fail = look === "fails";
      let slow = firstLook;
      lookups.mockImplementation(() => {
        const real = batch();
        const send = real.send.bind(real);
        const names: string[] = [];
        const call = real.call.bind(real);
        real.call = ((name: never, args: never) => (names.push(name), call(name, args))) as typeof real.call;
        real.send = async (...args) => {
          if (names.includes("EmailSubmission/set") && lose) {
            lose = false;
            if (arrived) await send(...args);
            throw new TypeError("network");
          }
          if (names.includes("EmailSubmission/get") && fail && !lose) throw new TypeError("offline");
          if (names.includes("EmailSubmission/get") && !lose) await slow?.();
          return send(...args);
        };
        return real;
      });
      const outcome = await controller.send();
      const submissions = () => server.requests.flatMap((request) => request.methodCalls).filter(([name]) => name === "EmailSubmission/set").length;
      const isThere = () => server.emails.some((email) => email.id === draftId);
      return { ...context, draftId, outcome, submissions, isThere, online: () => (fail = false), duringLook: (act: () => Promise<void>) => (slow = act) };
    }

    it("takes it as sent when it went out", async () => {
      const { controller, outcome, draftId, isThere } = await lost({ arrived: true });
      expect(outcome).toEqual({ ok: true, emailId: draftId });
      await controller.discard();
      expect(isThere()).toBe(true);
    });

    it("says it failed when it did not, and sends it the next time", async () => {
      const { controller, outcome, submissions } = await lost({ arrived: false });
      expect(outcome.ok).toBe(false);
      expect((await controller.send()).ok).toBe(true);
      expect(submissions()).toBe(1);
    });

    it("does not send it again before it knows", async () => {
      const { controller, outcome, submissions, online, draftId } = await lost({ arrived: true, look: "fails" });
      expect(outcome).toEqual({ ok: false, error: new TypeError("network") });
      expect(await controller.send()).toEqual({ ok: false, error: new TypeError("offline") });
      online();
      expect(await controller.send()).toEqual({ ok: true, emailId: draftId });
      expect(submissions()).toBe(1);
    });

    it("does not take the changes made since for sent", async () => {
      const { controller, online, server } = await lost({ arrived: true, look: "fails" });
      controller.update({ subject: "Lost, changed" });
      expect(await controller.save()).toBe(true);
      online();
      expect(await controller.send()).toEqual({ ok: false, problem: "alreadySent" });
      expect(server.emails.some((email) => email.subject === "Lost, changed")).toBe(true);
      // The person knows now, and sends it.
      expect((await controller.send()).ok).toBe(true);
      expect(server.emails.some((email) => email.subject === "Lost, changed" && email.mailboxIds[MAILBOX.sent])).toBe(true);
    });

    it("tells that it went out when this turns up while the changes are saved", async () => {
      const { controller, online, submissions } = await lost({ arrived: true, look: "fails" });
      online();
      controller.update({ subject: "Lost, changed" });
      expect(await controller.save()).toBe(true);
      expect(await controller.send()).toEqual({ ok: false, problem: "alreadySent" });
      expect(submissions()).toBe(1);
    });

    it("tells that it went out when the changes are not saved yet", async () => {
      const { controller, online, submissions } = await lost({ arrived: true, look: "fails" });
      online();
      controller.update({ subject: "Lost, changed" });
      expect(await controller.send()).toEqual({ ok: false, problem: "alreadySent" });
      expect(submissions()).toBe(1);
      expect(await controller.close()).toEqual({ ok: true });
    });

    it("does not take what is changed while it looks for sent", async () => {
      const { controller, online, duringLook } = await lost({ arrived: true, look: "fails" });
      online();
      duringLook(async () => controller.update({ subject: "Lost, changed" }));
      expect(await controller.send()).toEqual({ ok: false, problem: "alreadySent" });
      expect(controller.getState()).toMatchObject({ subject: "Lost, changed", dirty: true });
    });

    it("does not send without a file that is added while it looks", async () => {
      const { controller, client, online, duringLook, submissions } = await lost({ arrived: false, look: "fails" });
      online();
      vi.spyOn(client, "upload").mockReturnValue(new Promise(() => {}));
      duringLook(async () => void controller.addFiles([{ blob: new Blob(["x"]), name: "late.pdf", type: "application/pdf" }]));
      expect(await controller.send()).toEqual({ ok: false, problem: "uploading" });
      expect(submissions()).toBe(0);
    });

    it("does not destroy the only version with an image that Undo brings back while it looks", async () => {
      let shown = "";
      const { controller, online, duringLook, isThere } = await lost({ arrived: false, look: "fails" }, async ({ controller: fresh, uploaded }) => {
        const [image] = fresh.addFiles([{ blob: new Blob(["x"], { type: "image/png" }), name: "a.png", type: "image/png" }], true);
        shown = `<p>See <img src="blob:x/1" data-cid="${image!.cid}"></p>`;
        await uploaded();
        fresh.update({ html: shown });
      });
      online();
      duringLook(async () => controller.update({ html: shown }));
      controller.update({ html: "<p>See</p>" });
      await controller.save();
      expect(isThere()).toBe(true);
    });

    it("keeps what is changed while it looks right after the answer is lost", async () => {
      let change = () => {};
      const { controller, outcome } = await lost({ arrived: true }, async (context) => {
        change = () => context.controller.update({ subject: "Lost, changed" });
      }, async () => change());
      expect(outcome).toEqual({ ok: false, problem: "alreadySent" });
      expect(controller.getState()).toMatchObject({ subject: "Lost, changed", dirty: true });
    });

    it("looks up a draft no more once it is destroyed", async () => {
      const { controller, online, client } = await lost({ arrived: false, look: "fails" });
      online();
      controller.update({ subject: "Lost, changed" });
      await controller.save();
      const call = vi.spyOn(client, "call");
      expect((await controller.send()).ok).toBe(true);
      expect(call.mock.calls.flatMap(([name, args]) => (name === "EmailSubmission/get" ? [(args as { ids: unknown }).ids] : []))).toEqual([[]]);
    });

    // Whatever another program does to the email, and with or without a Sent folder to move it to.
    const unmarked = { "keywords/$draft": null };
    const moved = { "keywords/$draft": null, [`mailboxIds/${MAILBOX.drafts}`]: null, [`mailboxIds/${MAILBOX.archive}`]: true };
    const putBack = { "keywords/$draft": true, mailboxIds: { [MAILBOX.drafts]: true } };
    it.each(
      [true, false].flatMap((arrived) =>
        [true, false].flatMap((folder) => [["left alone", null], ["unmarked", unmarked], ["moved", moved], ["put back", putBack]].map(([name, patch]) => ({ arrived, folder, name, patch: patch as Record<string, unknown> | null }))),
      ),
    )("goes by what the server sent (it went out: $arrived, Sent folder: $folder, the draft is $name)", async ({ arrived, folder, patch }) => {
      const { client, server, clock } = setup();
      let sent = folder ? MAILBOX.sent : undefined;
      const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : sent), identities: () => identities(), timers: clock.timers });
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Lost" });
      await controller.save();
      const id = controller.getState().draftId!;
      const other = async (change: Record<string, unknown> | null) => {
        if (change) expect((await client.call("Email/set", { accountId: ACCOUNT_ID, update: { [id]: change } })).notUpdated?.[id]).toBeUndefined();
      };
      onSubmit(client, async (go) => {
        if (arrived) await go();
        await other(patch);
        sent = MAILBOX.sent; // A folder that turns up later changes nothing.
        return offline();
      });
      expect(await controller.send()).toMatchObject(arrived ? { ok: true, emailId: id } : { ok: false });
      expect(server.requests.flatMap((request) => request.methodCalls).filter(([name]) => name === "EmailSubmission/set")).toHaveLength(arrived ? 1 : 0);
      if (arrived) return;
      // It is still to be sent, once.
      expect(await controller.send()).toEqual({ ok: true, emailId: id });
      expect(server.requests.flatMap((request) => request.methodCalls).filter(([name]) => name === "EmailSubmission/set")).toHaveLength(1);
    });

    const submissionsOf = (server: ReturnType<typeof setup>["server"]) => server.requests.flatMap((request) => request.methodCalls).filter(([name]) => name === "EmailSubmission/set").length;

    it("does not take another message that went out for it", async () => {
      const { outcome } = await lost({ arrived: false }, async ({ client, clock }) => {
        const other = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers });
        other.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Another" });
        expect((await other.send()).ok).toBe(true);
      });
      expect(outcome).toEqual({ ok: false, error: new TypeError("network") });
    });

    it.each([true, false])("does not take an earlier time that it went out for this one (it went out now: %s)", async (arrived) => {
      const { controller: first, client, server, clock } = setup();
      const to = [recipient({ name: null, email: "ana@example.org" })];
      first.update({ to, subject: "Again" });
      await first.save();
      const id = first.getState().draftId!;
      expect((await first.send()).ok).toBe(true);
      // Put back into Drafts, opened there and sent as it is.
      await client.call("Email/set", { accountId: ACCOUNT_ID, update: { [id]: { mailboxIds: { [MAILBOX.drafts]: true } } } });
      const again = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers },
        { draftId: id, to, subject: "Again" },
      );
      onSubmit(client, async (go) => {
        if (arrived) await go();
        return offline();
      });
      expect((await again.send()).ok).toBe(arrived);
      if (!arrived) expect((await again.send()).ok).toBe(true);
      expect(submissionsOf(server)).toBe(2);
    });

    it("does not send while it cannot see what went out before", async () => {
      const { controller: first, client, server, clock } = setup();
      const to = [recipient({ name: null, email: "ana@example.org" })];
      first.update({ to, subject: "Plan" });
      await first.save();
      const again = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers },
        { draftId: first.getState().draftId, to, subject: "Plan" },
      );
      const call = vi.spyOn(client, "call").mockRejectedValueOnce(new TypeError("offline"));
      // Not the error that says it may have gone out.
      expect(await again.send()).toEqual({ ok: false, setError: { type: "serverFail" } });
      expect(submissionsOf(server)).toBe(0);
      expect((await again.send()).ok).toBe(true);
      expect(call.mock.calls.filter(([name]) => name === "EmailSubmission/get")).toHaveLength(2);
    });

    it.each(["lost", "answered"])("moves what went out to Sent when the server did not (the answer is %s)", async (answer) => {
      const { controller, client, server, savedCount } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Left" });
      await controller.save();
      const before = savedCount();
      onSubmit(
        client,
        async (go) => {
          const result = await go();
          return answer === "lost" ? offline() : result;
        },
        (args) => ({ ...args, onSuccessUpdateEmail: undefined }),
      );
      expect((await controller.send()).ok).toBe(true);
      const left = () => server.emails.find((email) => email.subject === "Left" && !email.mailboxIds[MAILBOX.inbox])!;
      await vi.waitFor(() => expect(left()).toMatchObject({ mailboxIds: { [MAILBOX.sent]: true }, keywords: expect.not.objectContaining({ $draft: true }) }));
      expect(left().mailboxIds[MAILBOX.drafts]).toBeUndefined();
      await vi.waitFor(() => expect(savedCount()).toBe(before + 2)); // after sending, and after moving
    });

    it("stores a reopened draft anew to send it", async () => {
      const { controller: first, client, server, clock } = setup();
      const to = [recipient({ name: null, email: "ana@example.org" })];
      first.update({ to, subject: "Plan" });
      await first.save();
      const draftId = first.getState().draftId!;
      const again = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers },
        { draftId, to, subject: "Plan" },
      );
      const outcome = await again.send();
      expect(outcome).toMatchObject({ ok: true, emailId: expect.not.stringContaining(draftId) as string });
      await vi.waitFor(() => expect(server.emails.some((email) => email.id === draftId)).toBe(false));
    });

    it.each(["put elsewhere", "left alone"])("looks again when mail changes before it moves what went out (the message is %s)", async (what) => {
      const { controller, client, server, online, draftId } = await lost({ arrived: true, look: "fails" });
      const set = (change: Record<string, unknown>) => call("Email/set", { accountId: ACCOUNT_ID, update: { [draftId]: change } });
      const call = client.call.bind(client);
      await set({ mailboxIds: { [MAILBOX.drafts]: true } });
      let reads = 0;
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        const answer = await call(name, args, signal);
        if (name === "Email/get" && "ids" in args && args.ids?.includes(draftId) && ++reads === 1) await set(what === "left alone" ? { "keywords/$flagged": true } : { mailboxIds: { [MAILBOX.trash]: true } });
        return answer;
      });
      online();
      await controller.discard();
      await vi.waitFor(() => expect(reads).toBe(2));
      await vi.waitFor(() => expect(server.emails.find((email) => email.id === draftId)!.mailboxIds).toEqual({ [what === "left alone" ? MAILBOX.sent : MAILBOX.trash]: true }));
    });

    it("leaves what went out where the person put it", async () => {
      const { controller, client, server, online, draftId } = await lost({ arrived: true, look: "fails" });
      await client.call("Email/set", { accountId: ACCOUNT_ID, update: { [draftId]: { mailboxIds: { [MAILBOX.trash]: true } } } });
      online();
      await controller.discard();
      const there = () => server.requests.flatMap((request) => request.methodCalls).some(([name, args]) => name === "Email/get" && (args.ids as string[]).includes(draftId));
      await vi.waitFor(() => expect(there()).toBe(true));
      await new Promise((resolve) => setTimeout(resolve));
      expect(server.emails.find((email) => email.id === draftId)!.mailboxIds).toEqual({ [MAILBOX.trash]: true });
    });

    /** The server gets to the submission that was lost: it asked for the state before any other. */
    const arrives = (client: JmapClient, emailId: string, ifInState: string) => client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, ifInState, create: { s1: { identityId: "I1", emailId } } });
    const stateOf = async (client: JmapClient) => (await client.call("EmailSubmission/get", { accountId: ACCOUNT_ID, ids: [] })).state;

    it("remembers every version that it sent without an answer", async () => {
      const { controller, client, draftId, isThere, server } = await lost({ arrived: false });
      const state = await stateOf(client);
      controller.update({ subject: "Lost, changed" });
      onSubmit(client, offline);
      expect((await controller.send()).ok).toBe(false);
      await arrives(client, draftId, state);
      expect(await controller.send()).toEqual({ ok: false, problem: "alreadySent" });
      await vi.waitFor(() => expect(server.emails.find((email) => email.id === draftId)!.mailboxIds).toEqual({ [MAILBOX.sent]: true }));
      expect(server.submissions).toHaveLength(1);
      await controller.discard();
      expect(isThere()).toBe(true);
    });

    it.each(["before", "after"])("goes out once when the first one arrives just %s the second", async (order) => {
      const { controller, client, draftId, server } = await lost({ arrived: false });
      const state = await stateOf(client);
      onSubmit(client, async (go) => {
        if (order === "before") await arrives(client, draftId, state);
        const result = await go();
        if (order === "after") await expect(arrives(client, draftId, state)).rejects.toMatchObject({ type: "stateMismatch" });
        return result;
      });
      expect((await controller.send()).ok).toBe(true);
      expect(server.submissions).toHaveLength(1);
    });

    it("tells of the first one when it arrives before the second, with changes", async () => {
      const { controller, client, draftId, server } = await lost({ arrived: false });
      const state = await stateOf(client);
      controller.update({ subject: "Lost, changed" });
      onSubmit(client, async (go) => {
        await arrives(client, draftId, state);
        return go();
      });
      expect(await controller.send()).toEqual({ ok: false, problem: "alreadySent" });
      expect(server.submissions).toHaveLength(1);
      // The person knows now.
      expect((await controller.send()).ok).toBe(true);
      expect(server.submissions).toHaveLength(2);
    });

    it.each(["EmailSubmission/get", "Email/set"])("does not destroy it when it arrives while it is discarded (around %s)", async (around) => {
      const { controller, client, draftId, isThere } = await lost({ arrived: false });
      const state = await stateOf(client);
      const call = client.call.bind(client);
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        if (name === around) {
          vi.mocked(client.call).mockImplementation(call);
          const answer = around === "EmailSubmission/get" ? await call(name, args, signal) : null;
          await client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, ifInState: state, create: { s1: { identityId: "I1", emailId: draftId } }, onSuccessUpdateEmail: { "#s1": { "keywords/$draft": null } } });
          if (answer) return answer;
        }
        return call(name, args, signal);
      });
      expect(await controller.discard()).toMatchObject({ sent: true });
      expect(isThere()).toBe(true);
    });

    it("says whether a message that is discarded went out", async () => {
      const { controller, online } = await lost({ arrived: true, look: "fails" });
      online();
      expect(await controller.discard()).toEqual({ sent: true, failed: [] });
      const other = await lost({ arrived: false });
      expect(await other.controller.discard()).toEqual({ sent: false });
    });

    it("gives up discarding it when mail changes all the time", async () => {
      const { controller, client, isThere } = await lost({ arrived: false });
      const call = client.call.bind(client);
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        const answer = await call(name, args, signal);
        return name === "Email/get" ? ({ ...answer, state: "old" } as never) : answer;
      });
      await expect(controller.discard()).rejects.toMatchObject({ type: "stateMismatch" });
      expect(isThere()).toBe(true);
    });

    it("says that it did not go out once another message went out first", async () => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Mine" });
      await controller.save();
      const other = server.emails.find((email) => email.from?.[0]?.email === "demo@rustpost.test" && email.mailboxIds[MAILBOX.sent])!;
      onSubmit(client, async () => {
        await client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: "I1", emailId: other.id } } });
        return offline();
      });
      expect(await controller.send()).toEqual({ ok: false, setError: { type: "serverFail" } });
      // Nothing is in doubt: this is plainly not sent either.
      vi.spyOn(client, "call").mockRejectedValue(new TypeError("offline"));
      expect(await controller.send()).toEqual({ ok: false, setError: { type: "serverFail" } });
    });

    it("keeps the one in doubt that can still go out, and forgets the one that cannot", async () => {
      const { controller, client, server, draftId } = await lost({ arrived: false });
      const first = await stateOf(client);
      const other = server.emails.find((email) => email.from?.[0]?.email === "demo@rustpost.test" && email.mailboxIds[MAILBOX.sent])!;
      await client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: "I1", emailId: other.id } } });
      const second = await stateOf(client);
      controller.update({ subject: "Lost, changed" });
      await controller.save();
      const id = controller.getState().draftId!;
      onSubmit(client, offline);
      expect((await controller.send()).ok).toBe(false);
      await expect(arrives(client, draftId, first)).rejects.toMatchObject({ type: "stateMismatch" });
      await arrives(client, id, second);
      expect(await controller.send()).toEqual({ ok: true, emailId: id });
      expect(server.submissions).toHaveLength(2);
    });

    it("plainly does not send it when it is refused or cannot be reached, with nothing in doubt", async () => {
      const { controller, client } = await lost({ arrived: false });
      controller.update({ subject: "Lost, changed" });
      await controller.save(); // the one in doubt is gone
      const call = vi.spyOn(client, "call");
      const refused = new ProblemError(401, { code: "auth.required" });
      call.mockRejectedValueOnce(refused);
      expect(await controller.send()).toEqual({ ok: false, error: refused });
      call.mockRejectedValueOnce(new TypeError("offline"));
      expect(await controller.send()).toEqual({ ok: false, setError: { type: "serverFail" } });
    });

    it.each([
      ["as it is", false],
      ["with changes", true],
    ])("finds out when it is closed %s", async (_name, changed) => {
      const { controller: first, client, server, clock } = setup();
      const to = [recipient({ name: null, email: "ana@example.org" })];
      first.update({ to, subject: "Plan" });
      await first.save();
      const draftId = first.getState().draftId!;
      const again = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers },
        { draftId, to, subject: "Plan" },
      );
      const call = client.call.bind(client);
      let online = true;
      vi.spyOn(client, "call").mockImplementation((name, args, signal) => (online ? call(name, args, signal) : Promise.reject(new TypeError("offline"))));
      onSubmit(client, async (go) => {
        await go();
        online = false;
        return offline();
      });
      expect((await again.send()).ok).toBe(false);
      online = true;
      if (changed) {
        again.update({ subject: "Plan, changed" });
        // Folding it away does not tell.
        expect(await again.closeWhile(() => true)).toEqual({ ok: false, problem: null });
        expect(await again.close()).toEqual({ ok: false, problem: "alreadySent", failed: [] });
        expect(await again.close()).toEqual({ ok: true });
        expect(server.emails.some((email) => email.subject === "Plan, changed")).toBe(true);
      } else expect(await again.close()).toEqual({ ok: true, sent: true, untold: true, failed: [] });
      // The draft it came from does not stay as if it was not sent.
      await vi.waitFor(() => expect(server.emails.some((email) => email.id === draftId)).toBe(false));
      expect(server.submissions).toHaveLength(1);
    });

    it.each([
      ["discard", true],
      ["send", true],
      ["discard", false],
    ] as const)("destroys the draft it came from also outside Drafts (%s, still marked: %s)", async (act, marked) => {
      const { controller: first, client, server, clock } = setup();
      const to = [recipient({ name: null, email: "ana@example.org" })];
      first.update({ to, subject: "Plan" });
      await first.save();
      const draftId = first.getState().draftId!;
      await client.call("Email/set", { accountId: ACCOUNT_ID, update: { [draftId]: { mailboxIds: { [MAILBOX.archive]: true }, ...(marked ? {} : { "keywords/$draft": null }) } } });
      const again = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers },
        { draftId, to, subject: "Plan" },
      );
      await again[act]();
      await vi.waitFor(() => expect(server.emails.some((email) => email.id === draftId)).toBe(false));
    });

    it("leaves only the one that may go out", async () => {
      const { controller: first, client, server, clock } = setup();
      const to = [recipient({ name: null, email: "ana@example.org" })];
      first.update({ to, subject: "Plan" });
      await first.save();
      const draftId = first.getState().draftId!;
      const again = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers },
        { draftId, to, subject: "Plan" },
      );
      onSubmit(client, offline);
      expect((await again.send()).ok).toBe(false);
      await vi.waitFor(() => expect(server.emails.filter((email) => email.subject === "Plan").map(({ id }) => id)).toEqual([again.getState().draftId]));
      expect(again.getState().draftId).not.toBe(draftId);
    });

    it("does not destroy the newest version when it gets late to the older ones", async () => {
      const { controller: first, client, server, clock } = setup();
      const to = [recipient({ name: null, email: "ana@example.org" })];
      first.update({ to, subject: "Plan" });
      await first.save();
      const again = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers },
        { draftId: first.getState().draftId, to, subject: "Plan" },
      );
      const call = client.call.bind(client);
      const gate = deferred<void>();
      let held = false;
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        if (name === "Email/get" && !held) {
          held = true;
          await gate.promise;
        }
        return call(name, args, signal);
      });
      onSubmit(client, offline);
      expect((await again.send()).ok).toBe(false);
      await vi.waitFor(() => expect(held).toBe(true));
      again.update({ subject: "Plan, changed" });
      expect(await again.save()).toBe(true);
      gate.resolve();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(server.emails.flatMap(({ id, subject }) => (["Plan", "Plan, changed"].includes(subject ?? "") ? [id] : []))).toEqual([again.getState().draftId]);
    });

    it("leaves a message in doubt that is sent while it looks for an earlier one", async () => {
      const { controller, client, server, draftId } = await lost({ arrived: false });
      const other = server.emails.find((email) => email.from?.[0]?.email === "demo@rustpost.test" && email.mailboxIds[MAILBOX.sent])!;
      const elsewhere = () => client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: "I1", emailId: other.id } } });
      await elsewhere();
      const call = client.call.bind(client);
      const held = deferred<void>();
      let hold = true;
      let offline = false;
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        if (name === "EmailSubmission/get" && offline) throw new TypeError("offline");
        const answer = await call(name, args, signal);
        // The answer of the closing's look comes late, as the server had it then.
        if (name === "EmailSubmission/get" && (args as { ids: unknown }).ids === null && hold) {
          hold = false;
          await held.promise;
        }
        return answer;
      });
      const closing = controller.closeWhile(() => false);
      await vi.waitFor(() => expect(hold).toBe(false));
      await elsewhere();
      controller.update({ subject: "Lost, changed" });
      onSubmit(client, async (go) => {
        await go();
        offline = true;
        return offline ? Promise.reject(new TypeError("network")) : go();
      });
      expect((await controller.send()).ok).toBe(false);
      held.resolve();
      await closing;
      offline = false;
      expect(await controller.send()).toMatchObject({ ok: true });
      expect(server.submissions.filter(({ emailId }) => emailId !== other.id && emailId !== draftId)).toHaveLength(1);
    });

    it("moves what went out to Sent with the folders as they are by then", async () => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Moved late" });
      await controller.save();
      const id = controller.getState().draftId!;
      await client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: "I1", emailId: id } } });
      // The Sent folder known is out of date, until the folders are read again.
      let sent = "Mgone";
      const refresh = vi.fn(async () => void (sent = MAILBOX.sent));
      await moveToSent(client, ACCOUNT_ID, id, () => ({ drafts: MAILBOX.drafts, sent }), new AbortController().signal, refresh);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(server.emails.find((email) => email.id === id)!.mailboxIds).toEqual({ [MAILBOX.sent]: true });
      await expect(moveToSent(client, ACCOUNT_ID, id, () => ({ drafts: MAILBOX.sent, sent: "Mgone" }), new AbortController().signal)).rejects.toThrow("not moved");
    });

    it.each(["plain", "protected"])("says when a message that went out stays in Drafts (%s)", async (kind) => {
      const { client, clock } = setup();
      const onNotMoved = vi.fn();
      const send = vi.fn<ProtectedHooks["send"]>(async (controller) => {
        controller.environment.onNotMoved?.();
        return { ok: true, emailId: "E9" };
      });
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : "Mgone"), identities: () => identities(), timers: clock.timers, onNotMoved, protected: { send, save: vi.fn() } },
        { to: [recipient({ name: null, email: "ana@example.org" })], subject: "Stays", sign: kind === "protected" },
      );
      expect((await controller.send()).ok).toBe(true);
      await vi.waitFor(() => expect(onNotMoved).toHaveBeenCalledTimes(1));
    });

    it.each([
      ["there is none", undefined, undefined],
      ["the one known is gone, and there is none", "Mgone", undefined],
      ["the one known is gone", "Mgone", MAILBOX.sent],
      ["turns up", undefined, MAILBOX.sent],
    ])("moves a sent message, or says that it stays, when the Sent folder %s", async (_name, before, after) => {
      const { client, server, clock } = setup();
      const onNotMoved = vi.fn();
      let sent: string | undefined = before;
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : sent), identities: () => identities(), timers: clock.timers, onNotMoved, refreshFolders: async () => void (sent = after) },
        { to: [recipient({ name: null, email: "ana@example.org" })], subject: "Where" },
      );
      expect((await controller.send()).ok).toBe(true);
      const where = () => server.emails.find((email) => email.subject === "Where" && !email.mailboxIds[MAILBOX.inbox])!;
      if (after) await vi.waitFor(() => expect(where().mailboxIds).toEqual({ [MAILBOX.sent]: true }));
      else await vi.waitFor(() => expect(onNotMoved).toHaveBeenCalledTimes(1));
      expect(where().keywords.$draft).toBeUndefined();
      if (after) await controller.settled;
      expect(onNotMoved).toHaveBeenCalledTimes(after ? 0 : 1);
    });

    it("moves a sent message when the Sent folder turns up while it is sent", async () => {
      const { client, server, clock } = setup();
      let sent: string | undefined;
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : sent), identities: () => identities(), timers: clock.timers },
        { to: [recipient({ name: null, email: "ana@example.org" })], subject: "Turns up" },
      );
      onSubmit(client, (go) => ((sent = MAILBOX.sent), go()));
      expect((await controller.send()).ok).toBe(true);
      await vi.waitFor(() => expect(server.emails.find((email) => email.subject === "Turns up" && !email.mailboxIds[MAILBOX.inbox])!.mailboxIds).toEqual({ [MAILBOX.sent]: true }));
    });

    it("gives up moving when reading the folders does not answer", async () => {
      const { controller, client } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Stuck" });
      await controller.save();
      const id = controller.getState().draftId!;
      await client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: "I1", emailId: id } } });
      const given: AbortSignal[] = [];
      const moving = moveToSent(client, ACCOUNT_ID, id, () => ({ drafts: MAILBOX.drafts, sent: "Mgone" }), AbortSignal.timeout(50), (signal) => (given.push(signal), new Promise(() => {})));
      await expect(moving).rejects.toBeTruthy();
      // Its request is given up too.
      expect(given.map((signal) => signal.aborted)).toEqual([true]);
    });

    it("keeps the drafts of a sent message reserved for good when they cannot be removed", async () => {
      const { controller, client } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "One" });
      await controller.save();
      controller.update({ subject: "Two" });
      const call = client.call.bind(client);
      const destroys = vi.fn();
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        if (name === "Email/set" && "destroy" in args) {
          destroys();
          const ids = (args as { destroy: string[] }).destroy;
          return { notDestroyed: Object.fromEntries(ids.map((id) => [id, { type: "forbidden" }])) } as never;
        }
        return call(name, args, signal);
      });
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        expect((await controller.send()).ok).toBe(true);
        let settled = false;
        void controller.settled.then(() => (settled = true));
        // Not tried again either: the server said no.
        await vi.advanceTimersByTimeAsync(120_000);
        expect(settled).toBe(false);
        expect(destroys).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("holds a message that went out while it is still in Drafts", async () => {
      const { controller, client, online, draftId } = await lost({ arrived: true, look: "fails" });
      await client.call("Email/set", { accountId: ACCOUNT_ID, update: { [draftId]: { mailboxIds: { [MAILBOX.drafts]: true }, "keywords/$draft": true } } });
      const call = client.call.bind(client);
      const gate = deferred<void>();
      let moving = false;
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        if (name === "Email/get" && "ids" in args && args.ids?.includes(draftId)) {
          moving = true;
          await gate.promise;
        }
        return call(name, args, signal);
      });
      online();
      expect((await controller.send()).ok).toBe(true);
      await vi.waitFor(() => expect(moving).toBe(true));
      // It cannot be opened as a draft meanwhile.
      expect(controller.holds(draftId)).toBe(true);
      gate.resolve();
      await vi.waitFor(() => expect(controller.holds(draftId)).toBe(false));
    });

    it("does not let a message that went out and stays in Drafts be opened again", async () => {
      const { client, clock } = setup();
      const onNotMoved = vi.fn();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : undefined), identities: () => identities(), timers: clock.timers, onNotMoved },
        { to: [recipient({ name: null, email: "ana@example.org" })], subject: "Stays" },
      );
      const sessions = new ComposeSessions();
      await sessions.add({ controller, initialHtml: "", focus: "to" }, () => {});
      const outcome = await controller.send();
      expect(outcome.ok).toBe(true);
      sessions.remove(sessions.getState()[0]!.key, controller.settled);
      await vi.waitFor(() => expect(onNotMoved).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 20));
      const open = vi.fn(async () => {});
      await sessions.openDraft((outcome as { emailId: string }).emailId, open);
      expect(open).not.toHaveBeenCalled();
    });

    it("keeps the drafts of a sent message reserved while it moves the message", async () => {
      const { controller, client } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Moving" });
      onSubmit(client, (go) => go(), (args) => ({ ...args, onSuccessUpdateEmail: undefined }));
      const call = client.call.bind(client);
      const gate = deferred<void>();
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        if (name === "Email/get") await gate.promise;
        return call(name, args, signal);
      });
      expect((await controller.send()).ok).toBe(true);
      let settled = false;
      void controller.settled.then(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      gate.resolve();
      await vi.waitFor(() => expect(settled).toBe(true));
    });

    it("keeps the drafts of a sent message reserved while it tries to remove them", async () => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "One" });
      await controller.save();
      const first = controller.getState().draftId!;
      controller.update({ subject: "Two" });
      const call = client.call.bind(client);
      let refusals = 2;
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        if (name === "Email/set" && "destroy" in args && refusals-- > 0) throw new TypeError("offline");
        return call(name, args, signal);
      });
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        expect((await controller.send()).ok).toBe(true);
        let settled = false;
        void controller.settled.then(() => (settled = true));
        await vi.advanceTimersByTimeAsync(2000);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(4000);
        await vi.waitFor(() => expect(settled).toBe(true));
      } finally {
        vi.useRealTimers();
      }
      expect(server.emails.some((email) => email.id === first)).toBe(false);
    });

    it("keeps the drafts of a sent message from being opened until they are gone", async () => {
      const { controller, client } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "One" });
      await controller.save();
      controller.update({ subject: "Two" });
      const call = client.call.bind(client);
      const gate = deferred<void>();
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        if (name === "Email/set" && "destroy" in args) await gate.promise;
        return call(name, args, signal);
      });
      expect((await controller.send()).ok).toBe(true);
      let settled = false;
      void controller.settled.then(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(settled).toBe(false);
      gate.resolve();
      await vi.waitFor(() => expect(settled).toBe(true));
    });

    it("closes also when it cannot find out", async () => {
      const { controller } = await lost({ arrived: true, look: "fails" });
      expect(await controller.close()).toEqual({ ok: true });
    });

    it("does not destroy the draft it came from when that was sent from elsewhere", async () => {
      const { controller: first, client, server, clock } = setup();
      const to = [recipient({ name: null, email: "ana@example.org" })];
      first.update({ to, subject: "Plan" });
      await first.save();
      const draftId = first.getState().draftId!;
      const again = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers },
        { draftId, to, subject: "Plan" },
      );
      expect((await first.send()).ok).toBe(true);
      again.update({ subject: "Plan, changed" });
      await again.save();
      expect((await again.send()).ok).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(server.emails.find((email) => email.id === draftId)?.mailboxIds).toEqual({ [MAILBOX.sent]: true });
    });

    describe("a protected one, with a copy for Bcc", () => {
      /** The sender's copy and the one for Bcc, of which `went` were sent; the answer is lost. */
      async function half(went: string[], submitted: string[]) {
        const { client, server, clock } = setup();
        const create = (subject: string) => ({ mailboxIds: { [MAILBOX.drafts]: true }, from: [{ name: null, email: "demo@rustpost.test" }], to: [{ name: null, email: "ana@example.org" }], subject });
        const { created } = await client.call("Email/set", { accountId: ACCOUNT_ID, create: { main: create("Main"), copy: create("Copy") } as never });
        const id = (key: string) => created![key]!.id;
        const send = vi.fn<ProtectedHooks["send"]>().mockResolvedValueOnce({
          ok: false,
          error: new TypeError("network"),
          imported: { main: id("main"), submitted: submitted.map((key) => ({ emailId: id(key), to: [`${key}@remote.test`] })) },
        });
        const controller = new DraftController(
          { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers, protected: { send, save: vi.fn(async () => ({ ok: true as const, draftId: "E1" })) } },
          { to: [recipient({ name: null, email: "bo@remote.test" })], encrypt: true },
        );
        const call = client.call.bind(client);
        vi.spyOn(client, "call").mockImplementation((name, args, signal) => (name === "EmailSubmission/get" && send.mock.calls.length > 0 ? Promise.reject(new TypeError("offline")) : call(name, args, signal)));
        expect((await controller.send()).ok).toBe(false);
        for (const key of went) await call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: "I1", emailId: id(key) } } });
        vi.mocked(client.call).mockImplementation(call);
        const where = () => ["Main", "Copy"].map((subject) => Object.keys(server.emails.find((email) => email.subject === subject && !email.mailboxIds[MAILBOX.inbox])?.mailboxIds ?? {})[0]);
        return { controller, send, where };
      }

      it.each([
        ["Bcc only", ["copy"], ["copy"], undefined],
        ["only To", ["main"], ["main", "copy"], ["copy@remote.test"]],
        ["only Bcc", ["copy"], ["main", "copy"], ["main@remote.test"]],
      ])("keeps the sender's copy and says whom it did not go to: %s", async (_name, went, submitted, failed) => {
        for (const then of ["send", "save"]) {
          const { controller, send, where } = await half(went, submitted);
          if (then === "save") {
            controller.update({ subject: "Changed" });
            await controller.save();
          }
          const outcome = await controller.send();
          expect(outcome).toMatchObject(then === "send" ? { ok: true } : { ok: false, problem: "alreadySent" });
          expect((outcome as { failed?: string[] }).failed).toEqual(failed);
          expect(send).toHaveBeenCalledTimes(1);
          await vi.waitFor(() => expect(where()[0]).toBe(MAILBOX.sent));
        }
      });

      it("says whom it did not go to when it is closed or discarded", async () => {
        const closed = await half(["main"], ["main", "copy"]);
        expect(await closed.controller.close()).toEqual({ ok: true, sent: true, untold: true, failed: ["copy@remote.test"] });
        const discarded = await half(["main"], ["main", "copy"]);
        expect(await discarded.controller.discard()).toEqual({ sent: true, failed: ["copy@remote.test"] });
      });

      it("leaves none of them in Drafts when it did not go out", async () => {
        const { controller, where } = await half([], ["main", "copy"]);
        await controller.discard();
        expect(where()).toEqual([undefined, undefined]);
      });
    });

    it("sends it again when another message is sent first", async () => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Mine" });
      await controller.save();
      const other = server.emails.find((email) => email.from?.[0]?.email === "demo@rustpost.test" && email.mailboxIds[MAILBOX.sent])!;
      onSubmit(client, async (go) => {
        await client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: "I1", emailId: other.id } } });
        return go();
      });
      expect((await controller.send()).ok).toBe(true);
      expect(server.submissions).toHaveLength(2);
    });

    it("gives up, without sending, when others are always first", async () => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Mine" });
      const call = client.call.bind(client);
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        const answer = await call(name, args, signal);
        return name === "EmailSubmission/get" ? ({ ...answer, state: "old" } as never) : answer;
      });
      expect(await controller.send()).toEqual({ ok: false, setError: { type: "serverFail" } });
      expect(server.submissions).toHaveLength(0);
    });

    it("says that it could not be sent when storing it fails", async () => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Mine" });
      const call = client.call.bind(client);
      vi.spyOn(client, "call").mockImplementation((name, args, signal) => (name === "Email/set" ? Promise.reject(new TypeError("network")) : call(name, args, signal)));
      expect(await controller.send()).toEqual({ ok: false, setError: { type: "serverFail" } });
      expect(submissionsOf(server)).toBe(0);
    });

    it("says that a protected message could have gone out only when it could", async () => {
      const { client, clock } = setup();
      const error = new TypeError("network");
      const send = vi.fn<ProtectedHooks["send"]>();
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send, save: vi.fn() } },
        { to: [recipient({ name: null, email: "bo@remote.test" })], encrypt: true },
      );
      send.mockResolvedValueOnce({ ok: false, error });
      expect(await controller.send()).toEqual({ ok: false, setError: { type: "serverFail" } });
      send.mockRejectedValueOnce(error);
      expect(await controller.send()).toEqual({ ok: false, setError: { type: "serverFail" } });
      send.mockResolvedValueOnce({ ok: false, error, imported: { main: "E1", submitted: [{ emailId: "E1", to: [] }] } });
      expect(await controller.send()).toEqual({ ok: false, error });
      expect(send.mock.calls.map(([, , asked]) => asked)).toEqual(["s0", "s0", "s0"]);
      // Another message first: again.
      send.mockResolvedValueOnce({ ok: false, error: new MethodError("EmailSubmission/set", "c0", { type: "stateMismatch" }) });
      send.mockResolvedValueOnce({ ok: true, emailId: "E9" });
      expect(await controller.send()).toEqual({ ok: true, emailId: "E9" });
    });

    it.each([false, true])("knows that a protected message went out after all (changed since: %s)", async (changed) => {
      const { client, server, clock } = setup();
      const other = server.emails.find((email) => email.from?.[0]?.email === "demo@rustpost.test" && email.mailboxIds[MAILBOX.sent])!;
      const send = vi.fn<ProtectedHooks["send"]>().mockResolvedValueOnce({ ok: false, error: new TypeError("network"), imported: { main: other.id, submitted: [{ emailId: other.id, to: [] }] } });
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send, save: vi.fn() } },
        { to: [recipient({ name: null, email: "bo@remote.test" })], encrypt: true },
      );
      expect((await controller.send()).ok).toBe(false);
      await arrives(client, other.id, "s0");
      if (changed) controller.update({ subject: "Changed" });
      expect(await controller.send()).toEqual(changed ? { ok: false, problem: "alreadySent" } : { ok: true, emailId: other.id });
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("asks nothing more when the server moved it to Sent", async () => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Moved" });
      await controller.save();
      const call = vi.spyOn(client, "call");
      expect((await controller.send()).ok).toBe(true);
      expect(call.mock.calls.map(([name]) => name)).toEqual(["EmailSubmission/get"]);
      expect(submissionsOf(server)).toBe(1);
    });

    it.each(["saved", "changed"])("does not send it twice when the server failed after sending it (%s)", async (state) => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Failed" });
      if (state === "saved") await controller.save();
      onSubmit(client, failing);
      expect((await controller.send()).ok).toBe(true);
      expect(submissionsOf(server)).toBe(1);
    });

    it("notices when it goes out after it was looked up", async () => {
      for (const then of ["send", "discard"]) {
        const { controller, client, server, draftId, isThere } = await lost({ arrived: false });
        await client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: "I1", emailId: draftId } } });
        if (then === "send") expect(await controller.send()).toEqual({ ok: true, emailId: draftId });
        else await controller.discard();
        expect(isThere(), then).toBe(true);
        expect(submissionsOf(server), then).toBe(1);
      }
    });

    it("is still in doubt after another version was destroyed", async () => {
      let shown = "";
      const { controller, online, isThere, server } = await lost({ arrived: true, look: "fails" }, async ({ controller: fresh, uploaded }) => {
        const [image] = fresh.addFiles([{ blob: new Blob(["x"], { type: "image/png" }), name: "a.png", type: "image/png" }], true);
        shown = `<p>See <img src="blob:x/1" data-cid="${image!.cid}"></p>`;
        await uploaded();
        fresh.update({ html: shown });
      });
      controller.update({ html: "<p>One</p>" });
      await controller.save();
      const one = controller.getState().draftId!;
      controller.update({ html: "<p>Two</p>" });
      const saving = controller.save();
      controller.update({ html: shown }); // Undo: only the version in doubt holds the image.
      await saving;
      expect(server.emails.some((email) => email.id === one)).toBe(false);
      online();
      await controller.discard();
      expect(isThere()).toBe(true);
    });

    it("does not destroy as a draft what went out and is still in Drafts", async () => {
      const { controller, client, online, draftId, isThere } = await lost({ arrived: true, look: "fails" });
      await client.call("Email/set", { accountId: ACCOUNT_ID, update: { [draftId]: { "keywords/$draft": true, mailboxIds: { [MAILBOX.drafts]: true } } } });
      online();
      await controller.discard();
      expect(isThere()).toBe(true);
    });

    it("does not destroy it before it knows, when it was changed and saved", async () => {
      const { controller, isThere, online, server } = await lost({ arrived: true, look: "fails" });
      controller.update({ html: "<p>Again</p>" });
      expect(await controller.save()).toBe(true);
      expect(isThere()).toBe(true);
      online();
      controller.update({ html: "<p>And again</p>" });
      await controller.save();
      expect(isThere()).toBe(true);
      await controller.discard();
      expect(server.emails.filter((email) => email.subject === "Lost" && !email.mailboxIds[MAILBOX.inbox]).map((email) => Object.keys(email.mailboxIds))).toEqual([[MAILBOX.sent]]);
    });

    it("does not destroy it when it is discarded", async () => {
      const { controller, isThere, online } = await lost({ arrived: true, look: "fails" });
      await expect(controller.discard()).rejects.toThrow("offline");
      expect(isThere()).toBe(true);
      online();
    });

    it("sends what is changed while it looks, when it did not go out", async () => {
      const { controller, online, duringLook, server } = await lost({ arrived: false, look: "fails" });
      online();
      duringLook(async () => controller.update({ subject: "Lost, changed" }));
      expect((await controller.send()).ok).toBe(true);
      expect(server.emails.filter((email) => email.mailboxIds[MAILBOX.sent]).map((email) => email.subject)).toContain("Lost, changed");
    });

    it("does not take a draft that is gone, or one stored without $draft, for sent", async () => {
      for (const change of ["gone", "plain"]) {
        const { controller, client, online, server, draftId } = await lost({ arrived: false, look: "fails" });
        online();
        if (change === "gone") await client.call("Email/set", { accountId: ACCOUNT_ID, destroy: [draftId] });
        else await client.call("Email/set", { accountId: ACCOUNT_ID, update: { [draftId]: { "keywords/$draft": null } } });
        const outcome = await controller.send();
        // Says so if and only if it went out now.
        expect(outcome.ok, change).toBe(change === "plain");
        expect(server.emails.some((email) => email.subject === "Lost" && email.mailboxIds[MAILBOX.sent]), change).toBe(outcome.ok);
      }
    });

    it("destroys it when it was discarded and had not gone out", async () => {
      const { controller, isThere } = await lost({ arrived: false });
      await controller.discard();
      expect(isThere()).toBe(false);
    });
  });

  describe("when there is never an answer", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const never = () => new Promise<never>(() => {});
    const to = [recipient({ name: null, email: "ana@example.org" })];
    // What the protected hooks are told to stop by.
    let signals: AbortSignal[] = [];
    beforeEach(() => void (signals = []));
    const hang = (_controller: DraftController, signal: AbortSignal) => (signals.push(signal), never());
    const protect = { send: hang, save: hang };

    it.each([
      ["a save", {}, 60_000],
      ["an encrypted save", { encrypt: true }, 600_000],
    ])("closing is refused at some point: %s", async (_name, fields, limit) => {
      const { client, clock } = setup();
      vi.spyOn(client, "call").mockImplementation((_method, _args, signal) => (signals.push(signal!), never()));
      const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: protect }, fields);
      controller.update({ subject: "Plan" });
      const closing = controller.close();
      await vi.advanceTimersByTimeAsync(limit);
      expect(await closing).toMatchObject({ ok: false });
      // A draft that is stored late is to be known, or it would stay.
      expect(signals.map((signal) => signal?.aborted)).toEqual([_name === "a save" ? undefined : true]);
    });

    it("neither destroying versions nor looking up a draft holds up the rest", async () => {
      const { controller, client, server } = setup();
      const call = client.call.bind(client);
      const given: AbortSignal[] = [];
      vi.spyOn(client, "call").mockImplementation((name, args, signal) => {
        if (signal) given.push(signal);
        return "destroy" in args || name === "EmailSubmission/get" ? never() : call(name, args, signal);
      });
      controller.update({ to, subject: "One" });
      await controller.save();
      controller.update({ subject: "Two" });
      const closing = controller.save();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await closing).toBe(true);
      vi.spyOn(client, "batch").mockImplementation(() => ({ call: () => ({}), send: () => Promise.reject(new TypeError("offline")) }) as never);
      const sending = controller.send();
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await sending).ok).toBe(false);
      expect(given.filter((signal) => signal.aborted)).toHaveLength(2);
      expect(server.emails.some((email) => email.subject === "Two")).toBe(true);
    });

    it.each([
      ["a message", {}, 120_000],
      ["a signed message", { sign: true }, 600_000],
    ])("sending fails at some point: %s", async (_name, fields, limit) => {
      const { client, clock } = setup();
      onSubmit(client, (_go, signal) => (signals.push(signal!), never()));
      const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: protect }, { to, ...fields });
      const sending = controller.send();
      await vi.advanceTimersByTimeAsync(limit);
      expect((await sending).ok).toBe(false);
      expect(signals.map((signal) => signal.aborted)).toEqual([true]);
      expect(controller.getState().sending).toBe(false);
    });

    it.each(["saved again", "discarded", "left"])("a draft that is stored too late does not stay (%s)", async (then) => {
      const { controller, client, server } = setup();
      const call = client.call.bind(client);
      const gate = deferred<void>();
      vi.spyOn(client, "call").mockImplementationOnce(async (...args) => (await gate.promise, call(...args)));
      controller.update({ subject: "Late" });
      const closing = controller.close();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await closing).toMatchObject({ ok: false });
      const late = () => server.emails.filter((email) => email.subject === "Late" && email.id !== controller.getState().draftId);
      if (then === "saved again") expect(await controller.save()).toBe(true);
      if (then === "discarded") await controller.discard();
      gate.resolve();
      await vi.advanceTimersByTimeAsync(100);
      if (then !== "left") return expect(late()).toEqual([]);
      // Nothing else holds the message yet.
      expect(late()).toHaveLength(1);
      expect(await controller.close()).toEqual({ ok: true });
      await vi.advanceTimersByTimeAsync(100);
      expect(late()).toEqual([]);
    });

    it.each([
      ["went out", { ok: true as const, emailId: "E9", failed: ["eva@example.org"] }, { ok: true, emailId: "E9", failed: ["eva@example.org"] }],
      ["may have", { ok: false as const, error: new TypeError("network"), imported: { main: "E9", submitted: [{ emailId: "E9", to: [] }] } }, { ok: true, emailId: "E9" }],
    ])("learns late that a signed message %s", async (_name, answer, expected) => {
      const { client, clock } = setup();
      const gate = deferred<void>();
      const send = vi.fn<ProtectedHooks["send"]>(async () => (await gate.promise, answer));
      const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send, save: vi.fn() } }, { to, sign: true });
      const sending = controller.send();
      await vi.advanceTimersByTimeAsync(600_000);
      expect((await sending).ok).toBe(false);
      gate.resolve();
      await vi.advanceTimersByTimeAsync(1);
      const call = client.call.bind(client);
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => (name === "EmailSubmission/get" ? ({ state: "s1", list: [{ id: "S1", emailId: "E9" }] } as never) : call(name, args, signal)));
      const again = controller.send();
      await vi.advanceTimersByTimeAsync(1000);
      expect(await again).toEqual(expected);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("a draft that is stored too late stays while it is the only one with the last changes", async () => {
      const { controller, client, server } = setup();
      controller.update({ subject: "One" });
      await controller.save();
      const call = client.call.bind(client);
      const gate = deferred<void>();
      vi.spyOn(client, "call").mockImplementationOnce(async (...args) => (await gate.promise, call(...args)));
      controller.update({ subject: "Two" });
      const saving = controller.save();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await saving).toBe(false);
      gate.resolve();
      await vi.advanceTimersByTimeAsync(100);
      const stored = () => server.emails.flatMap((email) => (["One", "Two", "Three"].includes(email.subject ?? "") ? [email.subject] : []));
      expect(stored().sort()).toEqual(["One", "Two"]);
      controller.update({ subject: "Three" });
      const last = controller.save();
      await vi.advanceTimersByTimeAsync(100);
      expect(await last).toBe(true);
      expect(stored()).toEqual(["Three"]);
    });

    it("a draft that is stored too late stays while it is the only one with a file", async () => {
      const { client, clock } = setup();
      const gate = deferred<{ ok: true; draftId: string }>();
      const save = vi.fn(() => gate.promise);
      const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send: vi.fn(), save } }, { encrypt: true });
      controller.addFiles([{ blob: new Blob(["x"]), name: "a.pdf", type: "application/pdf" }]);
      const saving = controller.save();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(await saving).toBe(false);
      // The file is uploaded now, and stored without it in the meantime.
      vi.spyOn(client, "upload").mockReturnValue(new Promise(() => {}));
      controller.setSecurity({ encrypt: false });
      controller.update({ subject: "Plain" });
      const plain = controller.save();
      await vi.advanceTimersByTimeAsync(100);
      expect(await plain).toBe(true);
      const destroys = vi.spyOn(client, "call");
      gate.resolve({ ok: true, draftId: "E77" });
      await vi.advanceTimersByTimeAsync(100);
      expect(destroys.mock.calls.filter(([name, args]) => name === "Email/set" && JSON.stringify(args).includes("E77"))).toEqual([]);
    });

    it("what is missing is not waited for forever", async () => {
      const { client, clock } = setup();
      const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => [], prepare: never, timers: clock.timers });
      controller.update({ subject: "Plan" });
      const closing = controller.close();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await closing).toEqual({ ok: false, problem: "noIdentity" });
    });
  });

  it("stores the message again when its draft was destroyed elsewhere, so that Send and Close have it", async () => {
    for (const act of ["send", "close"] as const) {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Elsewhere" });
      await controller.save();
      await client.call("Email/set", { accountId: ACCOUNT_ID, destroy: [controller.getState().draftId!] });
      expect((await controller.send()).ok).toBe(false);
      expect((await controller[act]()).ok).toBe(true);
      expect(server.emails.filter((email) => email.subject === "Elsewhere").map((email) => Object.keys(email.mailboxIds))).toEqual([[act === "send" ? MAILBOX.sent : MAILBOX.drafts]]);
    }
  });

  it("does not bring back what was emptied and closed while it was saved", async () => {
    const { controller, server } = setup();
    controller.update({ subject: "Emptied" });
    void controller.save();
    controller.update({ subject: "" });
    expect(await controller.close()).toEqual({ ok: true });
    await new Promise((resolve) => setTimeout(resolve));
    expect(server.emails.some((email) => email.subject === "Emptied")).toBe(false);
  });

  it.each(["sign", "encrypt"] as const)("goes by what is chosen while Send waits for a save (%s)", async (what) => {
    const { client, server, clock } = setup();
    const protect = { send: vi.fn(async () => ({ ok: true as const, emailId: "E1" })), save: vi.fn(async () => ({ ok: true as const, draftId: "D1" })) };
    const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: protect });
    controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Secret" });
    void controller.save();
    const sending = controller.send();
    controller.setSecurity({ [what]: true });
    expect((await sending).ok).toBe(true);
    expect(protect.send).toHaveBeenCalledTimes(1);
    expect(server.requests.flatMap((request) => request.methodCalls).some(([name]) => name === "EmailSubmission/set")).toBe(false);
  });

  it("saves as it is encrypted by then when it had to ask for the identities", async () => {
    const { client, server, clock } = setup();
    let list: Identity[] = [];
    const save = vi.fn(async () => ({ ok: true as const, draftId: "D1" }));
    const controller: DraftController = new DraftController({
      client,
      accountId: ACCOUNT_ID,
      mailbox: () => MAILBOX.drafts,
      identities: () => list,
      prepare: async () => {
        list = identities();
        controller.setSecurity({ encrypt: true });
      },
      timers: clock.timers,
      protected: { save, send: vi.fn() },
    });
    controller.update({ subject: "Secret" });
    await controller.save();
    expect(save).toHaveBeenCalled();
    expect(server.emails.some((email) => email.subject === "Secret")).toBe(false);
  });

  it("stores the recipients, the thread and the chosen address", () => {
    const { client } = setup();
    const ana = { name: null, email: "ana@example.org" };
    const controller = new DraftController(
      { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities() },
      { identityId: identities()[1]!.id, cc: [recipient(ana)], bcc: [recipient({ ...ana, email: "bo@example.org" })], inReplyTo: ["a@b"], references: ["c@d", "a@b"] },
    );
    expect(controller.emailObject()).toMatchObject({ from: [{ email: identities()[1]!.email }], cc: [ana], bcc: [{ email: "bo@example.org" }], inReplyTo: ["a@b"], references: ["c@d", "a@b"] });
  });

  it("fails to discard when a version is left", async () => {
    const { controller, client, savedCount } = setup();
    controller.update({ subject: "Never mind" });
    await controller.save();
    const draftId = controller.getState().draftId!;
    vi.spyOn(client, "call").mockResolvedValueOnce({ notDestroyed: { [draftId]: { type: "forbidden" } } } as never);
    const before = savedCount();
    await expect(controller.discard()).rejects.toThrow();
    expect(savedCount()).toBe(before + 1); // the list is read again
  });

  it("is not sent any more after it was discarded", async () => {
    const { controller, server } = setup();
    controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Never mind" });
    await controller.save();
    void controller.discard();
    expect((await controller.send()).ok).toBe(false);
    expect(server.requests.flatMap((request) => request.methodCalls).some(([name]) => name === "EmailSubmission/set")).toBe(false);
  });

  it("closes only while closing is wanted", async () => {
    const { controller, server } = setup();
    controller.update({ subject: "Wanted" });
    let wanted = true;
    const closing = controller.closeWhile(() => wanted);
    wanted = false;
    expect(await closing).toEqual({ ok: false, problem: null });
    controller.update({ subject: "Wanted still" });
    expect(await controller.save()).toBe(true);
    expect(server.emails.some((email) => email.subject === "Wanted still")).toBe(true);
  });

  it("stores a reopened draft that was emptied", async () => {
    const { controller, server } = setup();
    controller.update({ subject: "Old" });
    await controller.save();
    controller.update({ subject: "" });
    expect(controller.unsaved).toBe(true);
    expect(await controller.close()).toEqual({ ok: true });
    expect(server.emails.some((email) => email.subject === "Old")).toBe(false);
  });

  it("asks again for the identities when there are none, to save, to close and to send", async () => {
    for (const act of ["save", "close", "send"] as const) {
      const { client, server, clock } = setup();
      let list: Identity[] = [];
      const prepare = vi.fn(async () => {
        list = identities();
      });
      const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => list, prepare, timers: clock.timers });
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Late" });
      await controller[act]();
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(server.emails.some((email) => email.subject === "Late"), act).toBe(true);
    }
  });

  it("says that it could not be saved when the identities cannot be had", async () => {
    const { client, clock } = setup();
    const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => [], prepare: () => Promise.reject(new Error("offline")), timers: clock.timers });
    controller.update({ subject: "Late" });
    expect(await controller.save()).toBe(false);
    expect(controller.getState().saveStatus).toBe("error");
    expect(await controller.close()).toEqual({ ok: false, problem: "noIdentity" });
  });

  it.each(["discard", "dispose"] as const)("is not stored when it is over while the identities are asked for (%s)", async (end) => {
    const { client, server, clock } = setup();
    const gate = deferred<void>();
    let list: Identity[] = [];
    const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => list, prepare: () => gate.promise, timers: clock.timers });
    controller.update({ subject: "Late" });
    void controller.save();
    const ending = controller[end]();
    list = identities();
    gate.resolve();
    await ending;
    await new Promise((resolve) => setTimeout(resolve));
    expect(server.emails.some((email) => email.subject === "Late")).toBe(false);
  });

  it("uploads nothing when it is over", () => {
    const { controller, client } = setup();
    const upload = vi.spyOn(client, "upload");
    controller.dispose();
    controller.addFiles([{ blob: new Blob(["x"]), name: "plan.pdf", type: "application/pdf" }]);
    expect(upload).not.toHaveBeenCalled();
  });

  it("does not let the default security overrule what the person chose", () => {
    const { controller } = setup();
    controller.setSecurity({ sign: true }, true);
    expect(controller.securityChosen).toBe(false);
    controller.setSecurity({ sign: false });
    controller.setSecurity({ sign: true }, true);
    expect(controller.getState().sign).toBe(false);
    expect(controller.securityChosen).toBe(true);
  });

  it("uploads a file once when Encrypt goes off, on and off", async () => {
    const { client, clock } = setup();
    const protect = { send: vi.fn(), save: vi.fn(async () => ({ ok: true as const, draftId: "D1" })) };
    const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: protect }, { encrypt: true });
    const upload = vi.spyOn(client, "upload");
    controller.addFiles([{ blob: new Blob(["x"]), name: "plan.pdf", type: "application/pdf" }]);
    for (const encrypt of [false, true, false]) controller.setSecurity({ encrypt });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("stores a deleted image again when Undo brings it back while it is saved without it", async () => {
    const { controller, client, server, uploaded } = setup();
    const [image] = controller.addFiles([{ blob: new Blob(["x"], { type: "image/png" }), name: "a.png", type: "image/png" }], true);
    const shown = `<p>See <img src="blob:x/1" data-cid="${image!.cid}"></p>`;
    await uploaded();
    controller.update({ subject: "Undo", html: shown });
    await controller.save();
    const first = controller.getState().draftId!;
    const call = client.call.bind(client);
    const gate = deferred<void>();
    vi.spyOn(client, "call").mockImplementationOnce(async (...args) => {
      const answer = await call(...args);
      await gate.promise;
      return answer;
    });
    controller.update({ html: "<p>See</p>" });
    const saving = controller.save();
    controller.update({ html: shown });
    gate.resolve();
    await saving;
    expect(server.emails.some((email) => email.id === first)).toBe(true); // the only one that holds it
    await controller.close();
    expect(server.emails.filter((email) => email.subject === "Undo").map((email) => email.attachments.length)).toEqual([1]);
  });

  it("tries again to destroy a version that the server refuses to destroy", async () => {
    const { controller, client, server } = setup();
    controller.update({ subject: "One" });
    await controller.save();
    const first = controller.getState().draftId!;
    const call = client.call.bind(client);
    vi.spyOn(client, "call").mockImplementationOnce(call).mockResolvedValueOnce({ notDestroyed: { [first]: { type: "forbidden" } } } as never);
    controller.update({ subject: "Two" });
    await controller.save();
    controller.update({ subject: "Three" });
    await controller.save();
    expect(server.emails.filter((email) => ["One", "Two", "Three"].includes(email.subject ?? "")).map((email) => email.subject)).toEqual(["Three"]);
  });

  it("leaves no draft behind when it is discarded while it is saved", async () => {
    const { controller, server } = setup();
    controller.update({ subject: "Never mind" });
    void controller.save();
    controller.update({ subject: "Never mind!" });
    void controller.save(); // after the one in flight
    await controller.discard();
    await new Promise((resolve) => setTimeout(resolve));
    expect(server.emails.filter((email) => email.subject?.startsWith("Never mind"))).toEqual([]);
  });

  it("knows whether leaving now would lose something", async () => {
    const { controller, client } = setup();
    expect(controller.unsaved).toBe(false);
    controller.update({ subject: "Plan" });
    expect(controller.unsaved).toBe(true);
    controller.update({ subject: "" });
    expect(controller.unsaved).toBe(false);
    controller.update({ subject: "Plan" });
    await controller.save();
    expect(controller.unsaved).toBe(false);
    vi.spyOn(client, "upload").mockRejectedValueOnce(new TypeError("offline"));
    controller.addFiles([{ blob: new Blob(["x"]), name: "plan.pdf", type: "application/pdf" }]);
    await vi.waitFor(() => expect(controller.getState().attachments[0]!.status).toBe("error"));
    await controller.save();
    expect(controller.getState().dirty).toBe(false);
    expect(controller.unsaved).toBe(true);
    controller.dispose();
    expect(controller.unsaved).toBe(false);
  });
});
