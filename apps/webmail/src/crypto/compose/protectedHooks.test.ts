import type { JmapClient } from "@rustpost/jmap-client";
import { expect, it, vi } from "vitest";
import { DraftController } from "../../compose/draft.ts";
import { identities } from "../../mock/data.ts";
import { protectedHooks } from "./protectedHooks.ts";

const { sendProtected, saveEncryptedDraft } = vi.hoisted(() => ({ sendProtected: vi.fn(), saveEncryptedDraft: vi.fn() }));
vi.mock("../send.ts", () => ({ sendProtected, saveEncryptedDraft }));

it("sends and saves the message as it was when asked, not when the code has loaded", async () => {
  const client = {} as JmapClient;
  const hooks = protectedHooks(client, "A1", () => "M1");
  const controller = new DraftController({ client, accountId: "A1", mailbox: () => "M1", identities: () => identities() }, { subject: "Now", encrypt: true });
  sendProtected.mockResolvedValue({ ok: true, emailId: "E1", bccFailed: [] });
  saveEncryptedDraft.mockResolvedValue({ ok: true, draftId: "D1" });
  const sending = hooks.send(controller);
  const saving = hooks.save(controller);
  controller.update({ subject: "Later" });
  await Promise.all([sending, saving]);
  expect(sendProtected.mock.calls[0]![1]).toMatchObject({ subject: "Now" });
  expect(saveEncryptedDraft.mock.calls[0]![1]).toMatchObject({ subject: "Now" });
  controller.dispose();
});
