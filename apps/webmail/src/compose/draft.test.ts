import type { Identity } from "@rustpost/jmap-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_ID, identities } from "../mock/data.ts";
import { deferred } from "../test/deferred.ts";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { recipient } from "./addresses.ts";
import { DraftController, type Timers } from "./draft.ts";

/** Timers that only fire when the test says so: no real waiting, no flakiness. */
function manualTimers() {
  const pending = new Map<number, () => void>();
  let next = 0;
  const timers: Timers = {
    setTimeout: (fn) => {
      pending.set(++next, fn);
      return next;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
  };
  return {
    timers,
    get count() {
      return pending.size;
    },
    /** Runs every timer that is due now. */
    flush() {
      const due = [...pending.values()];
      pending.clear();
      due.forEach((fn) => fn());
    },
  };
}

function setup(options: { identities?: Identity[]; canSend?: boolean } = {}) {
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
    },
    { identityId: "I1", html: "<p></p>" },
  );
  /** Waits until every upload has finished (polls; no fixed delays). */
  const uploaded = () => vi.waitFor(() => expect(controller.getState().attachments.some((attachment) => attachment.status === "uploading")).toBe(false));
  return { client, server, clock, controller, savedCount: () => saved, uploaded };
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

  it("sends in one request with onSuccessUpdateEmail and the submission capability", async () => {
    const { controller, server } = setup();
    controller.update({ to: [recipient({ name: "Demo", email: "demo@rustpost.test" })], subject: "Ping", html: "<p>Hi</p>" });
    await controller.save();
    const draftId = controller.getState().draftId!;
    controller.update({ html: "<p>Hi again</p>" });
    const before = server.requests.length;
    const outcome = await controller.send();
    expect(outcome.ok).toBe(true);
    const request = server.requests[before]!;
    expect(request.using).toEqual(["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"]);
    const [store, submit] = request.methodCalls;
    expect(store![0]).toBe("Email/set");
    expect(store![1]).not.toHaveProperty("destroy");
    expect(submit).toEqual([
      "EmailSubmission/set",
      {
        accountId: ACCOUNT_ID,
        create: { s1: { identityId: "I1", emailId: "#d1" } },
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
      const before = server.requests.length;
      expect(await controller.send()).toEqual({ ok: false, problem: "attachmentFailed" });
      expect(server.requests).toHaveLength(before);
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
      const batch = { call: (name: string) => name, send: async () => ({ get: () => ({ notCreated: { d1: { type: "overQuota" } } }) }) };
      vi.spyOn(client, "batch").mockReturnValueOnce(batch as never);
      expect(await controller.send()).toEqual({ ok: false, setError: { type: "overQuota" } });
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
      const batch = client.batch.bind(client);
      vi.spyOn(client, "batch").mockImplementationOnce(() => {
        const real = batch();
        const send = real.send.bind(real);
        real.send = async (...args) => (await gate.promise, send(...args));
        return real;
      });
      const outcome = controller.send();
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

    it("keeps a protected message that went out to some, when there is no other copy", async () => {
      const { client, clock } = setup();
      const send = vi.fn(async () => ({ ok: true as const, emailId: null, failed: ["bo@remote.test"] }));
      const save = vi.fn(async () => ({ ok: true as const, draftId: "E10" }));
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send, save } },
        { to: [recipient({ name: null, email: "bo@remote.test" })], subject: "Door code", encrypt: true },
      );
      expect(await controller.send()).toEqual({ ok: false, notTo: ["bo@remote.test"] });
      expect(await controller.close()).toEqual({ ok: true });
      expect(controller.getState()).toMatchObject({ subject: "Door code", draftId: "E10" });
    });

    it("says only once that it went out", async () => {
      const { controller, client } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "One" });
      await controller.save();
      const batch = client.batch.bind(client);
      const submits = vi.spyOn(client, "batch");
      const sending = (then: () => Promise<void> | void, arrives: boolean) =>
        submits.mockImplementationOnce(() => {
          const real = batch();
          const send = real.send.bind(real);
          real.send = async (...args) => {
            await then();
            if (!arrives) throw new TypeError("network");
            return send(...args);
          };
          return real;
        });
      sending(() => {}, false);
      expect((await controller.send()).ok).toBe(false);
      submits.mockImplementationOnce(batch); // the look
      sending(() => controller.update({ subject: "Two" }), true);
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
      await discarding;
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
          if (names.includes("EmailSubmission/get") && fail) throw new TypeError("offline");
          if (names.includes("EmailSubmission/get")) await slow?.();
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
      expect(outcome.ok).toBe(false);
      expect((await controller.send()).ok).toBe(false);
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
      const call = vi.spyOn(client, "call").mockRejectedValue(new TypeError("offline"));
      expect((await controller.send()).ok).toBe(true);
      expect(call.mock.calls.some(([name]) => name === "EmailSubmission/get")).toBe(false);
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
      const batch = client.batch.bind(client);
      vi.spyOn(client, "batch").mockImplementationOnce(() => {
        const real = batch();
        const send = real.send.bind(real);
        real.send = async (...args) => {
          if (arrived) await send(...args);
          await other(patch);
          sent = MAILBOX.sent; // A folder that turns up later changes nothing.
          throw new TypeError("network");
        };
        return real;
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
      const batch = client.batch.bind(client);
      let lose = true;
      vi.spyOn(client, "batch").mockImplementation(() => {
        const real = batch();
        const send = real.send.bind(real);
        let submits = false;
        const call = real.call.bind(real);
        real.call = ((name: never, args: never) => ((submits ||= name === "EmailSubmission/set"), call(name, args))) as typeof real.call;
        real.send = async (...args) => {
          if (!submits || !lose) return send(...args);
          lose = false;
          if (arrived) await send(...args);
          throw new TypeError("network");
        };
        return real;
      });
      expect((await again.send()).ok).toBe(arrived);
      if (!arrived) expect((await again.send()).ok).toBe(true);
      expect(submissionsOf(server)).toBe(2);
      // What went out before is asked once: later, it would count what went out now.
      const asked = server.requests.flatMap((request) => request.methodCalls).filter(([name]) => name === "EmailSubmission/get");
      expect(asked).toHaveLength(arrived ? 2 : 3);
    });

    it("does not send a reopened draft while it cannot tell what went out before", async () => {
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
      const batch = client.batch.bind(client);
      vi.spyOn(client, "batch").mockImplementationOnce(() => {
        const real = batch();
        const call = real.call.bind(real);
        real.call = ((name: never, args: object) => call(name, { ...args, onSuccessUpdateEmail: undefined } as never)) as typeof real.call;
        const send = real.send.bind(real);
        real.send = async (...args) => {
          const result = await send(...args);
          if (answer === "lost") throw new TypeError("network");
          return result;
        };
        return real;
      });
      expect((await controller.send()).ok).toBe(true);
      const left = () => server.emails.find((email) => email.subject === "Left" && !email.mailboxIds[MAILBOX.inbox])!;
      await vi.waitFor(() => expect(left()).toMatchObject({ mailboxIds: { [MAILBOX.sent]: true }, keywords: expect.not.objectContaining({ $draft: true }) }));
      expect(left().mailboxIds[MAILBOX.drafts]).toBeUndefined();
      await vi.waitFor(() => expect(savedCount()).toBe(before + 2)); // after sending, and after moving
    });

    it("asks what went out before only for the reopened draft as it was", async () => {
      const { controller: first, client, server, clock } = setup();
      first.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Plan" });
      await first.save();
      for (const saved of [true, false]) {
        const again = new DraftController(
          { client, accountId: ACCOUNT_ID, mailbox: (role) => (role === "drafts" ? MAILBOX.drafts : MAILBOX.sent), identities: () => identities(), timers: clock.timers },
          { draftId: first.getState().draftId, to: first.getState().to, subject: "Plan" },
        );
        again.update({ subject: "Plan, changed" });
        if (saved) await again.save();
        expect((await again.send()).ok).toBe(true);
      }
      expect(server.requests.flatMap((request) => request.methodCalls).some(([name]) => name === "EmailSubmission/get")).toBe(false);
    });

    it("asks nothing before it sends a reopened draft that is to be signed or encrypted", async () => {
      const { client, clock } = setup();
      const send = vi.fn(async () => ({ ok: true as const, emailId: "E9" }));
      const call = vi.spyOn(client, "call").mockRejectedValue(new TypeError("offline"));
      const controller = new DraftController(
        { client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: { send, save: vi.fn() } },
        { draftId: "E1", to: [recipient({ name: null, email: "ana@example.org" })], encrypt: true },
      );
      expect((await controller.send()).ok).toBe(true);
      expect(call.mock.calls.filter(([name]) => name === "EmailSubmission/get")).toHaveLength(0);
    });

    it.each(["put elsewhere", "left alone"])("looks again when mail changes before it moves what went out (the message is %s)", async (what) => {
      const { controller, client, server, online, draftId } = await lost({ arrived: true, look: "fails" });
      const set = (change: Record<string, unknown>) => call("Email/set", { accountId: ACCOUNT_ID, update: { [draftId]: change } });
      const call = client.call.bind(client);
      await set({ mailboxIds: { [MAILBOX.drafts]: true } });
      let reads = 0;
      vi.spyOn(client, "call").mockImplementation(async (name, args, signal) => {
        const answer = await call(name, args, signal);
        if (name === "Email/get" && ++reads === 1) await set(what === "left alone" ? { "keywords/$flagged": true } : { mailboxIds: { [MAILBOX.trash]: true } });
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

    it("remembers every version that it sent without an answer", async () => {
      const { controller, client, draftId, isThere, submissions } = await lost({ arrived: false });
      // The next version is stored, and its submission fails.
      controller.update({ subject: "Lost, changed" });
      const batch = (Object.getPrototypeOf(client) as typeof client).batch.bind(client);
      vi.spyOn(client, "batch").mockImplementation(() => {
        const real = batch();
        const names: string[] = [];
        const call = real.call.bind(real);
        real.call = ((name: never, args: object) => (names.push(name), call(name, (name === "EmailSubmission/set" ? { ...args, create: {} } : args) as never))) as typeof real.call;
        const send = real.send.bind(real);
        real.send = async (...args) => {
          const result = await send(...args);
          const get = result.get.bind(result);
          result.get = ((handle: { callId: string }) => {
            if (names[Number(handle.callId.slice(1))] === "EmailSubmission/set") throw new Error("serverFail");
            return get(handle as never);
          }) as typeof result.get;
          return result;
        };
        return real;
      });
      expect((await controller.send()).ok).toBe(false);
      vi.mocked(client.batch).mockImplementation(batch);
      // Now the first one goes out.
      await client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: "I1", emailId: draftId } } });
      const before = submissions();
      expect(await controller.send()).toEqual({ ok: false, problem: "alreadySent" });
      expect(submissions()).toBe(before);
      await controller.discard();
      expect(isThere()).toBe(true);
    });

    it.each(["before", "after"])("takes the version that the composer holds for sent when an earlier one went out too (%s it)", async (order) => {
      const { controller, client, draftId, submissions } = await lost({ arrived: false });
      controller.update({ subject: "Lost, changed" });
      const batch = (Object.getPrototypeOf(client) as typeof client).batch.bind(client);
      vi.spyOn(client, "batch").mockImplementationOnce(batch).mockImplementationOnce(() => {
        const real = batch();
        const send = real.send.bind(real);
        real.send = async (...args) => {
          // The first one goes out now, and the submission of the second fails.
          const first = () => client.call("EmailSubmission/set", { accountId: ACCOUNT_ID, create: { s1: { identityId: "I1", emailId: draftId } } });
          if (order === "before") await first();
          const result = await send(...args);
          if (order === "after") await first();
          const get = result.get.bind(result);
          result.get = ((handle: { callId: string }) => {
            if (handle.callId === "c1") throw new Error("serverFail");
            return get(handle as never);
          }) as typeof result.get;
          return result;
        };
        return real;
      });
      expect((await controller.send()).ok).toBe(true);
      expect(submissions()).toBe(2);
    });

    it("takes it as sent when storing it fails after it went out with it", async () => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Failed" });
      const batch = client.batch.bind(client);
      vi.spyOn(client, "batch").mockImplementationOnce(() => {
        const real = batch();
        const send = real.send.bind(real);
        real.send = async (...args) => {
          const result = await send(...args);
          const get = result.get.bind(result);
          result.get = ((handle: { callId: string }) => {
            if (handle.callId === "c0") throw new Error("serverFail");
            return get(handle as never);
          }) as typeof result.get;
          return result;
        };
        return real;
      });
      expect((await controller.send()).ok).toBe(true);
      expect(submissionsOf(server)).toBe(1);
    });

    it("asks nothing more when the server moved it to Sent", async () => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Moved" });
      await controller.save();
      const call = vi.spyOn(client, "call");
      expect((await controller.send()).ok).toBe(true);
      expect(call).not.toHaveBeenCalled();
      expect(submissionsOf(server)).toBe(1);
    });

    it.each(["saved", "changed"])("does not send it twice when the server failed after sending it (%s)", async (state) => {
      const { controller, client, server } = setup();
      controller.update({ to: [recipient({ name: null, email: "ana@example.org" })], subject: "Failed" });
      if (state === "saved") await controller.save();
      const batch = client.batch.bind(client);
      vi.spyOn(client, "batch").mockImplementationOnce(() => {
        const real = batch();
        const names: string[] = [];
        const call = real.call.bind(real);
        real.call = ((name: never, args: never) => (names.push(name), call(name, args))) as typeof real.call;
        const send = real.send.bind(real);
        real.send = async (...args) => {
          const result = await send(...args);
          const get = result.get.bind(result);
          result.get = ((handle: { callId: string }) => {
            if (names[Number(handle.callId.slice(1))] === "EmailSubmission/set") throw new Error("serverFail");
            return get(handle as never);
          }) as typeof result.get;
          return result;
        };
        return real;
      });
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
      expect(signals.map((signal) => signal.aborted)).toEqual([true]);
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
      vi.spyOn(client, "batch").mockImplementation(() => ({ call: () => ({}), send: (signal: AbortSignal) => (signals.push(signal), never()) }) as never);
      const controller = new DraftController({ client, accountId: ACCOUNT_ID, mailbox: () => MAILBOX.drafts, identities: () => identities(), timers: clock.timers, protected: protect }, { to, ...fields });
      const sending = controller.send();
      await vi.advanceTimersByTimeAsync(limit);
      expect((await sending).ok).toBe(false);
      expect(signals.map((signal) => signal.aborted)).toEqual([true]);
      expect(controller.getState().sending).toBe(false);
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
