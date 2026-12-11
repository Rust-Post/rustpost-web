import type { Identity } from "@rustpost/jmap-client";
import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_ID, identities } from "../mock/data.ts";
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

  it("discards the saved copy", async () => {
    const { controller, server } = setup();
    controller.update({ subject: "Throw away" });
    await controller.save();
    const draftId = controller.getState().draftId!;
    await controller.discard();
    expect(server.emails.some((email) => email.id === draftId)).toBe(false);
  });
});
