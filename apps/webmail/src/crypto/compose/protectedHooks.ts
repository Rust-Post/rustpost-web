/**
 * The draft controller's protected send and save (docs/crypto.md 5.6),
 * loading `crypto/send.ts` on first use.
 */
import type { Id, JmapClient, KeyCandidate } from "@rustpost/jmap-client";
import type { DraftController, ProtectedHooks } from "../../compose/draft.ts";
import type { ProtectedInput } from "../send.ts";
import { getCryptoStore } from "../store.ts";

/** Keys the person picked in the send dialogs, per composer. */
const choices = new WeakMap<DraftController, Map<string, KeyCandidate>>();

export function chooseKey(controller: DraftController, address: string, key: KeyCandidate): void {
  let map = choices.get(controller);
  if (!map) {
    map = new Map();
    choices.set(controller, map);
  }
  map.set(address.toLowerCase(), key);
}

export function inputFor(controller: DraftController, mailbox: (role: "drafts" | "sent") => Id | undefined): ProtectedInput {
  const state = controller.getState();
  const identity = controller.identity()!;
  return {
    type: state.cryptoType,
    sign: state.sign,
    encrypt: state.encrypt,
    encryptNow: () => controller.getState().encrypt,
    identity,
    to: state.to,
    cc: state.cc,
    bcc: state.bcc,
    subject: state.subject,
    html: state.html,
    inReplyTo: state.inReplyTo,
    references: state.references,
    attachments: state.attachments
      .filter((attachment) => attachment.status === "ready")
      .map((attachment) => ({ name: attachment.name, type: attachment.type, size: attachment.size, inline: attachment.inline, cid: attachment.cid, bytes: (signal) => controller.attachmentBytes(attachment, signal) })),
    drafts: mailbox("drafts")!,
    sent: mailbox("sent"),
    folders: () => ({ drafts: mailbox("drafts"), sent: mailbox("sent") }),
    notMoved: controller.environment.onNotMoved,
    refreshFolders: controller.environment.refreshFolders,
    chosen: choices.get(controller),
    maxUploadBytes: controller.maxUploadBytes,
  };
}

export function protectedHooks(client: JmapClient, accountId: Id, mailbox: (role: "drafts" | "sent") => Id | undefined): ProtectedHooks {
  const store = () => getCryptoStore(client, accountId);
  return {
    send: async (controller, signal, asked) => {
      // Read before the first wait: this is the message the controller just checked.
      const input = inputFor(controller, mailbox);
      const { sendProtected } = await import("../send.ts");
      const outcome = await sendProtected(store(), input, signal, asked);
      if (outcome.ok) return { ok: true, emailId: outcome.emailId, failed: outcome.failed };
      if ("problem" in outcome) return { ok: false, crypto: outcome.problem };
      if ("setError" in outcome) return { ok: false, setError: outcome.setError };
      return outcome.imported ? { ok: false, error: outcome.error, imported: outcome.imported } : { ok: false, error: outcome.error };
    },
    save: async (controller, signal) => {
      const input = inputFor(controller, mailbox);
      const { saveEncryptedDraft } = await import("../send.ts");
      const result = await saveEncryptedDraft(store(), input, signal);
      if (result.ok) return { ok: true, draftId: result.draftId };
      // Too large is a size of this draft, as for any other (rule 10); else there is no key to encrypt it to.
      if ("problem" in result) return { ok: false, error: { type: result.problem.kind === "tooLarge" ? "tooLarge" : "crypto.noOwnKey" } };
      return { ok: false, error: result.setError };
    },
  };
}
