import type { JmapClient } from "@rustpost/jmap-client";
import { expect, it, vi } from "vitest";
import { DraftController } from "../../compose/draft.ts";
import { identities } from "../../mock/data.ts";
import { inputFor, protectedHooks } from "./protectedHooks.ts";

const { sendProtected, saveEncryptedDraft } = vi.hoisted(() => ({ sendProtected: vi.fn(), saveEncryptedDraft: vi.fn() }));
vi.mock("../send.ts", () => ({ sendProtected, saveEncryptedDraft }));

it("sends and saves the message as it was when asked, not when the code has loaded", async () => {
  const client = {} as JmapClient;
  const hooks = protectedHooks(client, "A1", () => "M1");
  const controller = new DraftController({ client, accountId: "A1", mailbox: () => "M1", identities: () => identities() }, { subject: "Now", encrypt: true });
  sendProtected.mockResolvedValue({ ok: true, emailId: "E1", failed: [] });
  saveEncryptedDraft.mockResolvedValue({ ok: true, draftId: "D1" });
  const { signal } = new AbortController();
  const sending = hooks.send(controller, signal, "s0");
  const saving = hooks.save(controller, signal);
  controller.update({ subject: "Later" });
  await Promise.all([sending, saving]);
  expect(sendProtected.mock.calls[0]![1]).toMatchObject({ subject: "Now" });
  expect(saveEncryptedDraft.mock.calls[0]![1]).toMatchObject({ subject: "Now" });
  expect(sendProtected.mock.calls[0]![3]).toBe("s0");
  for (const hook of [sendProtected, saveEncryptedDraft]) expect(hook.mock.calls[0]![2]).toBe(signal);
  controller.dispose();
});

it("gives up the download of an attachment with the attempt that asked for it", async () => {
  const client = {} as JmapClient;
  const download = vi.fn(async () => new Blob(["x"]));
  const controller = new DraftController(
    { client, accountId: "A1", mailbox: () => "M1", identities: () => identities(), download },
    { attachments: [{ key: "k", name: "a.pdf", type: "application/pdf", size: 1, status: "ready", loaded: 1, blobId: "B1", inline: false }] },
  );
  const { signal } = new AbortController();
  expect(await inputFor(controller, () => "M1").attachments[0]!.bytes(signal)).toHaveLength(1);
  expect(download).toHaveBeenCalledWith("B1", "a.pdf", "application/pdf", signal);
});

it("passes on what may have gone out, and whether the message is to be encrypted by now", async () => {
  const client = {} as JmapClient;
  const hooks = protectedHooks(client, "A1", () => "M1");
  const controller = new DraftController({ client, accountId: "A1", mailbox: () => "M1", identities: () => identities() }, { sign: true });
  const error = new TypeError("network");
  const imported = { main: "E1", submitted: [{ emailId: "E1", to: [] }] };
  sendProtected.mockClear();
  sendProtected.mockResolvedValueOnce({ ok: false, error, imported }).mockResolvedValueOnce({ ok: false, error });
  const { signal } = new AbortController();
  expect(await hooks.send(controller, signal, "s0")).toEqual({ ok: false, error, imported });
  expect(await hooks.send(controller, signal, "s0")).toEqual({ ok: false, error });
  const { encryptNow } = sendProtected.mock.calls[0]![1] as { encryptNow: () => boolean };
  expect(encryptNow()).toBe(false);
  controller.setSecurity({ encrypt: true });
  expect(encryptNow()).toBe(true);
  controller.dispose();
});

it("gives the folders as they are when they are needed, and says when the message stays in Drafts", () => {
  const onNotMoved = vi.fn();
  let sent = "S1";
  const refreshFolders = vi.fn(async () => {});
  const controller = new DraftController({ client: {} as JmapClient, accountId: "A1", mailbox: () => "M1", identities: () => identities(), onNotMoved, refreshFolders }, {});
  const input = inputFor(controller, (role) => (role === "drafts" ? "D1" : sent));
  sent = "S2";
  expect(input.folders!()).toEqual({ drafts: "D1", sent: "S2" });
  input.notMoved!();
  expect(onNotMoved).toHaveBeenCalled();
  expect(input.refreshFolders).toBe(refreshFolders);
  controller.dispose();
});

it("passes the limit of one upload, and tells a draft too large for it as too large (issue #27)", async () => {
  const client = {} as JmapClient;
  const hooks = protectedHooks(client, "A1", () => "M1");
  const controller = new DraftController({ client, accountId: "A1", mailbox: () => "M1", identities: () => identities(), maxUploadBytes: 7_000_000 }, { encrypt: true });
  expect(inputFor(controller, () => "M1").maxUploadBytes).toBe(7_000_000);
  saveEncryptedDraft.mockResolvedValueOnce({ ok: false, problem: { kind: "tooLarge", limit: 7_000_000 } });
  expect(await hooks.save(controller, new AbortController().signal)).toEqual({ ok: false, error: { type: "tooLarge" } });
  saveEncryptedDraft.mockResolvedValueOnce({ ok: false, problem: { kind: "noOwnKey", type: "openpgp" } });
  expect(await hooks.save(controller, new AbortController().signal)).toEqual({ ok: false, error: { type: "crypto.noOwnKey" } });
  controller.dispose();
});
