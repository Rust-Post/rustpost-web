import type { Identity } from "@rustpost/jmap-client";
import { describe, expect, it, vi } from "vitest";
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

  it("updates a saved draft by creating the new version and destroying the old one in one request", async () => {
    const { controller, server, clock } = setup();
    controller.update({ subject: "First" });
    await controller.save();
    const first = controller.getState().draftId!;
    expect(server.emails.find((email) => email.id === first)?.mailboxIds).toEqual({ [MAILBOX.drafts]: true });

    controller.update({ subject: "Second" });
    clock.flush();
    await controller.save();
    const request = server.requests.at(-1)!;
    expect(request.methodCalls).toHaveLength(1);
    expect(request.methodCalls[0]![1]).toMatchObject({ destroy: [first] });
    const second = controller.getState().draftId!;
    expect(second).not.toBe(first);
    expect(server.emails.some((email) => email.id === first)).toBe(false);
    expect(server.emails.find((email) => email.id === second)?.subject).toBe("Second");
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
    expect(server.requests.length - before).toBe(1);
    const request = server.requests.at(-1)!;
    expect(request.using).toEqual(["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"]);
    const [store, submit] = request.methodCalls;
    expect(store![0]).toBe("Email/set");
    expect(store![1]).toMatchObject({ destroy: [draftId] });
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

    it("saves the default security with a message that was changed before", () => {
      const { controller } = setup();
      controller.update({ subject: "Plan" });
      const before = controller.version;
      controller.setSecurity({ sign: true }, true);
      expect(controller.version).toBeGreaterThan(before);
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
});
