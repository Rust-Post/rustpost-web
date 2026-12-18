import type { Identity } from "@rustpost/jmap-client";
import type { Imported } from "../compose/draft.ts";
import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_ID } from "../mock/data.ts";
import { DEMO_KEY_PASSPHRASE } from "../mock/crypto.ts";
import { MAILBOX, mockClient } from "../test/mockClient.ts";
import { CryptoClient } from "./client.ts";
import { draftMarker } from "./compose/original.ts";
import { MemoryKeyStorage } from "./keystore.ts";
import { fromUtf8 } from "./mime/bytes.ts";
import { headerValue, parseEntity } from "./mime/split.ts";
import { readDepsFor } from "./reading/deps.ts";
import { readProtected } from "./reading/pipeline.ts";
import { saveEncryptedDraft, sendProtected, type ProtectedInput } from "./send.ts";
import { CryptoStore } from "./store.ts";

async function setup(options: { canSend?: boolean } = {}) {
  const { server, client } = mockClient({ crypto: {}, ...options });
  const store = new CryptoStore(client, ACCOUNT_ID, new CryptoClient(), new MemoryKeyStorage());
  await store.load();
  const identity = (await client.call("Identity/get", { accountId: ACCOUNT_ID, ids: null })).list[0] as Identity;
  const input = (patch: Partial<ProtectedInput>): ProtectedInput => ({
    type: "openpgp",
    sign: true,
    encrypt: true,
    identity,
    to: [{ name: "Bo Ek", email: "bo@remote.test" }],
    cc: [],
    bcc: [],
    subject: "Door code",
    html: "<p>The code is 4711.</p>",
    inReplyTo: null,
    references: null,
    attachments: [],
    drafts: MAILBOX.drafts,
    sent: MAILBOX.sent,
    ...patch,
  });
  const raw = async (blobId: string) => {
    const response = await server.handle(`/jmap/download/${ACCOUNT_ID}/${blobId}/message.eml?type=message/rfc822`);
    return new Uint8Array(await response!.arrayBuffer());
  };
  return { server, store, input, raw };
}

describe("sending protected messages (docs/crypto.md 4.4, 5.6)", () => {
  it("asks to unlock before signing, then sends an encrypted message with a separate copy per Bcc recipient", async () => {
    const { server, store, input, raw } = await setup();
    const message = input({ bcc: [{ name: null, email: "cy@remote.test" }] });
    expect(await sendProtected(store, message)).toMatchObject({ ok: false, problem: { kind: "locked" } });
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const sent = await sendProtected(store, message);
    expect(sent).toMatchObject({ ok: true, failed: [] });
    const calls = server.requests.flatMap((request) => request.methodCalls);
    const imported = calls.find(([name]) => name === "Email/import")!;
    expect(Object.keys((imported[1] as { emails: object }).emails)).toEqual(["d1", "b1"]);
    const submission = calls.find(([name]) => name === "EmailSubmission/set")![1] as { create: Record<string, { envelope: { rcptTo: { email: string }[] } }>; onSuccessDestroyEmail: string[] };
    expect(submission.create.s1!.envelope.rcptTo.map((address) => address.email)).toEqual(["bo@remote.test"]);
    expect(submission.create.s2!.envelope.rcptTo.map((address) => address.email)).toEqual(["cy@remote.test"]);
    expect(submission.onSuccessDestroyEmail).toEqual(["#s2"]);
    // The Sent copy remembers the Bcc in its outer header block; the Bcc copy is gone.
    const inSent = server.emails.filter((email) => email.mailboxIds[MAILBOX.sent] && email.security === "pgp-encrypted");
    expect(inSent).toHaveLength(1);
    expect(server.emails.filter((email) => email.mailboxIds[MAILBOX.drafts] && email.security)).toHaveLength(0);
    const bytes = await raw(inSent[0]!.blobId);
    const outer = parseEntity(bytes);
    expect(headerValue(outer.headers, "bcc")).toBe("cy@remote.test");
    expect(headerValue(outer.headers, "subject")).toBe("[...]");
    expect(headerValue(outer.headers, "autocrypt")).toMatch(/^addr=demo@rustpost\.test; keydata=/);
    // The sender reads the Sent copy: signed by their own (local) key, no Bcc inside.
    const report = await readProtected(bytes, inSent[0]!, readDepsFor(store), { from: "demo@rustpost.test" });
    expect(report).toMatchObject({ outcome: "ok", encrypted: true });
    expect(report.signature).toMatchObject({ status: "valid", verified: true });
    expect(report.email?.subject).toBe("Door code");
    expect(report.innerHeaders.some((header) => header.key === "bcc")).toBe(false);
    // Looked-up keys are pinned (section 7.5).
    await store.loadPeers();
    expect(store.getState().peers.map((peer) => [peer.email, peer.source]).sort()).toEqual([
      ["bo@remote.test", "lookup"],
      ["cy@remote.test", "lookup"],
    ]);
  }, 60_000);

  it("sends to Bcc recipients only, and keeps the message in Sent", async () => {
    const { server, store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    expect(await sendProtected(store, input({ to: [], bcc: [{ name: null, email: "cy@remote.test" }] }))).toMatchObject({ ok: true, failed: [] });
    const stored = () => server.emails.filter((email) => email.security === "pgp-encrypted" && (email.mailboxIds[MAILBOX.drafts] || email.mailboxIds[MAILBOX.sent]));
    await vi.waitFor(() => expect(stored().map((email) => [Object.keys(email.mailboxIds), email.keywords.$draft])).toEqual([[[MAILBOX.sent], undefined]]));
  }, 60_000);

  it("says so when a message to Bcc recipients only is refused, and leaves nothing behind", async () => {
    const { server, store, input } = await setup({ canSend: false });
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const before = server.emails.length;
    expect(await sendProtected(store, input({ to: [], bcc: [{ name: null, email: "cy@remote.test" }] }))).toMatchObject({ ok: false, setError: { type: "forbiddenToSend" } });
    await vi.waitFor(() => expect(server.emails).toHaveLength(before));
  }, 60_000);

  it("says that a message to a Bcc recipient went out, whatever becomes of its copy in Sent", async () => {
    const { store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const call = store.client.call.bind(store.client);
    vi.spyOn(store.client, "call").mockImplementation((name, args, signal) => (name === "Email/set" ? new Promise(() => {}) : call(name, args, signal)));
    expect(await sendProtected(store, input({ to: [], bcc: [{ name: null, email: "cy@remote.test" }] }))).toMatchObject({ ok: true });
  }, 60_000);

  it("says that a message was refused, whatever becomes of what it left behind", async () => {
    const { store, input } = await setup({ canSend: false });
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const call = store.client.call.bind(store.client);
    vi.spyOn(store.client, "call").mockImplementation((name, args, signal) => (name === "Email/set" ? new Promise(() => {}) : call(name, args, signal)));
    expect(await sendProtected(store, input({}))).toMatchObject({ ok: false, setError: { type: "forbiddenToSend" } });
  }, 60_000);

  it.each(["send", "save"] as const)("reads no more attachments once it is given up (%s)", async (what) => {
    const { store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const late = new AbortController();
    const first = vi.fn(async () => (late.abort(), new Uint8Array([1])));
    const second = vi.fn(async () => new Uint8Array([2]));
    const attachments = [first, second].map((bytes, index) => ({ name: `${index}.pdf`, type: "application/pdf", size: 1, inline: false, bytes }));
    await (what === "send" ? sendProtected : saveEncryptedDraft)(store, input({ attachments }), late.signal).catch(() => {});
    expect(first).toHaveBeenCalledWith(late.signal);
    expect(second).not.toHaveBeenCalled();
  }, 60_000);

  it.each(["d1", "b1"])("sends nothing when one of its emails cannot be stored (%s)", async (key) => {
    const { server, store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const call = store.client.call.bind(store.client);
    vi.spyOn(store.client, "call").mockImplementation((name, args, signal) => {
      const { emails } = args as { emails?: Record<string, object> };
      return call(name, (emails ? { ...args, emails: { ...emails, [key]: { ...emails[key], blobId: "gone" } } } : args) as never, signal);
    });
    expect(await sendProtected(store, input({ bcc: [{ name: null, email: "cy@remote.test" }] }))).toMatchObject({ ok: false, setError: expect.anything() as unknown });
    expect(server.submissions).toHaveLength(0);
    await vi.waitFor(() => expect(server.emails.filter((email) => email.security === "pgp-encrypted" && email.mailboxIds[MAILBOX.drafts])).toEqual([]));
  }, 60_000);

  it("is not sent when another message was sent since it was asked", async () => {
    const { server, store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    expect(await sendProtected(store, input({}), undefined, "old")).toMatchObject({ ok: false, error: { type: "stateMismatch" } });
    expect(server.submissions).toHaveLength(0);
    await vi.waitFor(() => expect(server.emails.filter((email) => email.security === "pgp-encrypted" && email.mailboxIds[MAILBOX.drafts])).toEqual([]));
    expect(await sendProtected(store, input({}), undefined, "s0")).toMatchObject({ ok: true });
  }, 60_000);

  it.each(["Email/import", "EmailSubmission/set"])("says what may have gone out when there is no answer to %s", async (lost) => {
    const { store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const send = store.client.send.bind(store.client);
    vi.spyOn(store.client, "send").mockImplementation((calls, signal) => (calls.some(([name]) => name === lost || name === "EmailSubmission/get") ? Promise.reject(new TypeError("network")) : send(calls, signal)));
    const outcome = await sendProtected(store, input({ bcc: [{ name: null, email: "cy@remote.test" }] }));
    expect(outcome.ok).toBe(false);
    if (lost === "Email/import") return expect(outcome).not.toHaveProperty("imported");
    const { imported } = outcome as { imported: Imported };
    expect(imported.submitted.map(({ to }) => to)).toEqual([["bo@remote.test"], ["cy@remote.test"]]);
    expect(imported.submitted.findIndex(({ emailId }) => emailId === imported.main)).toBe(0);
  }, 60_000);

  it("tidies Drafts when the server sent the message and did not", async () => {
    const { server, store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const batch = store.client.batch.bind(store.client);
    vi.spyOn(store.client, "batch").mockImplementation(() => {
      const real = batch();
      const call = real.call.bind(real);
      real.call = ((name: never, args: object) => call(name, { ...args, onSuccessUpdateEmail: undefined, onSuccessDestroyEmail: undefined } as never)) as typeof real.call;
      return real;
    });
    expect(await sendProtected(store, input({ bcc: [{ name: null, email: "cy@remote.test" }] }))).toMatchObject({ ok: true, failed: [] });
    const stored = () => server.emails.filter((email) => email.security === "pgp-encrypted" && (email.mailboxIds[MAILBOX.drafts] || email.mailboxIds[MAILBOX.sent]));
    await vi.waitFor(() => expect(stored().map((email) => Object.keys(email.mailboxIds))).toEqual([[MAILBOX.sent]]));
  }, 60_000);

  it("does not go out in the clear when Encrypt was turned on meanwhile", async () => {
    const { server, store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const methods = () => server.requests.flatMap((request) => request.methodCalls).map(([name]) => name);
    expect(await sendProtected(store, input({ encrypt: false, encryptNow: () => true }))).toMatchObject({ ok: false });
    expect(methods()).not.toContain("Email/import");
    // Turned on while it was stored.
    const late = vi.fn(() => methods().includes("Email/import"));
    expect(await sendProtected(store, input({ encrypt: false, encryptNow: late }))).toMatchObject({ ok: false });
    expect(methods()).toContain("Email/import");
    expect(server.submissions).toHaveLength(0);
    await vi.waitFor(() => expect(server.emails.filter((email) => email.security === "pgp-signed" && email.mailboxIds[MAILBOX.drafts])).toEqual([]));
    expect(await sendProtected(store, input({ encrypt: false, encryptNow: () => false }))).toMatchObject({ ok: true });
  }, 60_000);

  it("moves the message to Sent with the folders as they are by then, or says that it could not", async () => {
    const { server, store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    // Sent was gone when the message was put together.
    const notMoved = vi.fn();
    expect(await sendProtected(store, input({ sent: "Mgone", folders: () => ({ drafts: MAILBOX.drafts, sent: MAILBOX.sent }), notMoved }))).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(server.emails.filter((email) => email.security === "pgp-encrypted" && email.mailboxIds[MAILBOX.sent])).toHaveLength(1));
    expect(await sendProtected(store, input({ sent: "Mgone", folders: () => ({ drafts: MAILBOX.drafts, sent: "Mgone" }), notMoved }))).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(notMoved).toHaveBeenCalledTimes(1));
    // A Sent folder that turns up while it is sent.
    expect(await sendProtected(store, input({ sent: undefined, folders: () => ({ drafts: MAILBOX.drafts, sent: MAILBOX.sent }), notMoved }))).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(server.emails.filter((email) => email.security === "pgp-encrypted" && email.mailboxIds[MAILBOX.sent])).toHaveLength(2));
    expect(notMoved).toHaveBeenCalledTimes(1);
    // Without a Sent folder, after reading the folders again.
    const refreshFolders = vi.fn(async () => {});
    expect(await sendProtected(store, input({ sent: undefined, folders: () => ({ drafts: MAILBOX.drafts, sent: undefined }), notMoved, refreshFolders }))).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(notMoved).toHaveBeenCalledTimes(2));
    expect(refreshFolders).toHaveBeenCalled();
  }, 60_000);

  it("gives up tidying after some time, also while it waits for the session", async () => {
    const { store, input } = await setup({ canSend: false });
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    const send = store.client.send.bind(store.client);
    let session: ReturnType<typeof vi.spyOn> | undefined;
    vi.spyOn(store.client, "send").mockImplementation(async (calls, signal) => {
      const result = await send(calls, signal);
      if (calls.some(([name]) => name === "EmailSubmission/set")) {
        // The session changed with this answer, and cannot be fetched.
        store.client.forgetSession();
        session = vi.spyOn(store.client.http, "get").mockImplementation(() => new Promise(() => {}));
      }
      return result;
    });
    expect(await sendProtected(store, input({}))).toMatchObject({ ok: false, setError: { type: "forbiddenToSend" } });
    await vi.waitFor(() => expect(session).toHaveBeenCalledWith("/jmap/session", limit.signal));
    timeout.mockRestore();
  }, 60_000);

  it("looks up no keys once it is given up", async () => {
    const { store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const late = new AbortController();
    const lookup = vi.spyOn(store, "lookup");
    vi.spyOn(store, "loadPeers").mockImplementation(async () => late.abort());
    await sendProtected(store, input({}), late.signal).catch(() => {});
    expect(lookup).not.toHaveBeenCalled();
  }, 60_000);

  it.each(["send", "save"] as const)("asks nothing more of the server once it is given up (%s)", async (what) => {
    const { server, store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const run = what === "send" ? sendProtected : saveEncryptedDraft;
    const imports = () => server.requests.flatMap((request) => request.methodCalls).filter(([name]) => name === "Email/import").length;
    const upload = store.client.upload.bind(store.client);
    const uploads = vi.spyOn(store.client, "upload");

    // Given up while it uploads: the upload can still arrive, the message is not stored.
    const late = new AbortController();
    uploads.mockImplementationOnce(async (body, type) => {
      const answer = await upload(body, type);
      late.abort();
      return answer;
    });
    await run(store, input({ sign: false }), late.signal).catch(() => {});
    expect(uploads.mock.calls[0]![2]?.signal).toBe(late.signal);
    expect(imports()).toBe(0);

    // Given up before that: it does not even upload.
    uploads.mockClear();
    await run(store, input({ sign: false }), AbortSignal.abort()).catch(() => {});
    expect(uploads).not.toHaveBeenCalled();
  }, 60_000);

  it("says whom it did not go out to when only the copies for Bcc did, and does not call it a failure", async () => {
    const { server, store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const batch = store.client.batch.bind(store.client);
    vi.spyOn(store.client, "batch").mockImplementation(() => {
      const real = batch();
      const call = real.call.bind(real);
      // The server takes the copy for Bcc only.
      real.call = ((name: string, args: { create?: Record<string, object> }) =>
        call(name as never, (name === "EmailSubmission/set" ? { ...args, create: { ...args.create, s1: { ...args.create!.s1, identityId: "nobody" } } } : args) as never)) as typeof real.call;
      return real;
    });
    expect(await sendProtected(store, input({ bcc: [{ name: null, email: "cy@remote.test" }] }))).toMatchObject({ ok: true, failed: ["bo@remote.test"] });
    const stored = () => server.emails.filter((email) => email.security === "pgp-encrypted" && (email.mailboxIds[MAILBOX.drafts] || email.mailboxIds[MAILBOX.sent]));
    await vi.waitFor(() => expect(stored().map((email) => Object.keys(email.mailboxIds))).toEqual([[MAILBOX.sent]]));
  }, 60_000);

  it("stops for recipients without a key and for a changed key", async () => {
    const { store, input } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    expect(await sendProtected(store, input({ to: [{ name: null, email: "eva@other.test" }, { name: null, email: "bo@remote.test" }] }))).toMatchObject({
      ok: false,
      problem: { kind: "missingKeys", addresses: ["eva@other.test"] },
    });
    // A pinned key for Bo that differs from what WKD now serves.
    const other = await store.crypto.call("generateOpenpgp", { name: "Bo", emails: ["bo@remote.test"], expiresIn: 0, passphrase: "x", argon2: { passes: 1, parallelism: 1, memoryExponent: 10 } });
    await store.savePeer({ type: "openpgp", email: "bo@remote.test", publicKey: other.publicKey, source: "lookup" });
    store.forgetLookups();
    const outcome = await sendProtected(store, input({}));
    expect(outcome).toMatchObject({ ok: false, problem: { kind: "keyChanged" } });
  }, 60_000);

  it("signs without encrypting (no unlock is needed to encrypt to oneself, but signing needs one)", async () => {
    const { server, store, input, raw } = await setup();
    await store.unlock(DEMO_KEY_PASSPHRASE);
    expect(await sendProtected(store, input({ encrypt: false, bcc: [{ name: null, email: "cy@remote.test" }] }))).toMatchObject({ ok: true });
    const email = server.emails.find((candidate) => candidate.security === "pgp-signed")!;
    expect(email.mailboxIds[MAILBOX.sent]).toBe(true);
    const calls = server.requests.flatMap((request) => request.methodCalls);
    expect(Object.keys((calls.find(([name]) => name === "Email/import")![1] as { emails: object }).emails)).toEqual(["d1"]);
    const report = await readProtected(await raw(email.blobId), email, readDepsFor(store), { from: "demo@rustpost.test" });
    expect(report.signature).toMatchObject({ status: "valid", matchesFrom: true });
  }, 60_000);

  it("saves an encrypted draft to the sender only, leaving the previous one alone, and reads it back", async () => {
    const { server, store, input, raw } = await setup();
    const first = await saveEncryptedDraft(store, input({ sign: false }));
    expect(first.ok).toBe(true);
    const second = await saveEncryptedDraft(store, input({ sign: false, subject: "Door code (v2)" }));
    if (!second.ok) throw new Error("not saved");
    const drafts = server.emails.filter((email) => email.mailboxIds[MAILBOX.drafts] && email.security === "pgp-encrypted");
    // What becomes of the previous version is up to the draft controller.
    expect(drafts.map((email) => email.id)).toEqual([second.draftId, first.ok && first.draftId]);
    expect(drafts[0]!.keywords).toMatchObject({ $draft: true });
    const bytes = await raw(drafts[0]!.blobId);
    expect(fromUtf8(bytes)).not.toContain("4711");
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const report = await readProtected(bytes, drafts[0]!, readDepsFor(store), { from: "demo@rustpost.test" });
    expect(report.email?.subject).toBe("Door code (v2)");
    expect(draftMarker(report.innerHeaders)).toEqual({ sign: false, encrypt: true, type: "openpgp" });
  }, 60_000);

  it("puts only the inline images the HTML uses inside the protected message", async () => {
    const { server, store, input, raw } = await setup();
    const part = (name: string, inline: boolean, cid?: string) => ({ name, type: inline ? "image/png" : "text/plain", size: 2, inline, cid, bytes: async () => new Uint8Array([1, 2]) });
    const html = '<p>Logo <img src="blob:x/1" data-cid="used@rustpost"><img src="blob:x/2" data-cid="gone@rustpost"></p>';
    const saved = await saveEncryptedDraft(store, input({ sign: false, html, attachments: [part("used.png", true, "used@rustpost"), part("spare.png", true, "spare@rustpost"), part("notes.txt", false)] }));
    if (!saved.ok) throw new Error("not saved");
    const draft = server.emails.find((email) => email.id === saved.draftId)!;
    await store.unlock(DEMO_KEY_PASSPHRASE);
    const report = await readProtected(await raw(draft.blobId), draft, readDepsFor(store), { from: "demo@rustpost.test" });
    expect(report.parts.map(({ part }) => [part.name, part.cid])).toEqual([
      ["used.png", "<used@rustpost>"],
      ["notes.txt", null],
    ]);
    const sentHtml = Object.values(report.email!.bodyValues).map((value) => value.value).join("");
    expect(sentHtml).toContain('<p>Logo <img src="cid:used@rustpost"></p>');
  }, 60_000);

  describe("the limit of one upload (issue #27)", () => {
    const file = (size: number) => ({ name: "big.bin", type: "application/octet-stream", size, inline: false, bytes: async () => new Uint8Array(size) });

    it("refuses, before building it, a message whose attachments would not fit once encrypted, and says the limit", async () => {
      const { store, input } = await setup();
      await store.unlock(DEMO_KEY_PASSPHRASE);
      const upload = vi.spyOn(store.client, "upload");
      // 1 MB of attachments, encrypted, is about 3 MB with what the message holds around them: over 2 MB.
      const outcome = await sendProtected(store, input({ attachments: [file(1_000_000)], maxUploadBytes: 2_000_000 }));
      expect(outcome).toEqual({ ok: false, problem: { kind: "tooLarge", limit: 2_000_000 } });
      expect(upload).not.toHaveBeenCalled();
    }, 60_000);

    it("refuses, once it is built, a message larger than estimated (a long body), before uploading it", async () => {
      const { store, input } = await setup();
      await store.unlock(DEMO_KEY_PASSPHRASE);
      const upload = vi.spyOn(store.client, "upload");
      const html = `<p>${"long text ".repeat(300_000)}</p>`;
      const estimateOnly = 1_600_000; // above the estimate without attachments, below the 3 MB body built and armored
      const outcome = await sendProtected(store, input({ html, maxUploadBytes: estimateOnly }));
      expect(outcome).toEqual({ ok: false, problem: { kind: "tooLarge", limit: estimateOnly } });
      expect(upload).not.toHaveBeenCalled();
    }, 60_000);

    it("does not count an inline image the body no longer shows (review of #27)", async () => {
      const { store, input } = await setup();
      await store.unlock(DEMO_KEY_PASSPHRASE);
      const hidden = { name: "photo.png", type: "image/png", size: 1_000_000, inline: true, cid: "gone@rustpost", bytes: async () => new Uint8Array(1_000_000) };
      const outcome = await sendProtected(store, input({ html: "<p>No image</p>", attachments: [hidden], maxUploadBytes: 2_000_000 }));
      expect(outcome).not.toMatchObject({ ok: false, problem: { kind: "tooLarge" } });
    }, 60_000);

    it("refuses to save an encrypted draft larger than one upload", async () => {
      const { store, input } = await setup();
      const upload = vi.spyOn(store.client, "upload");
      expect(await saveEncryptedDraft(store, input({ sign: false, attachments: [file(1_000_000)], maxUploadBytes: 1_000_000 }))).toEqual({ ok: false, problem: { kind: "tooLarge", limit: 1_000_000 } });
      expect(upload).not.toHaveBeenCalled();
    }, 60_000);
  });
});
