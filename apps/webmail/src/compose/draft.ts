import { ProblemError, type EmailAddress, type Id, type Identity, type JmapClient, type KeyType, type SetError } from "@rustpost/jmap-client";
import type { CryptoProblem } from "../crypto/send.ts";
import { htmlDocument, htmlToText, inlineCids, isBlankHtml, prepareEmailHtml, shownCids } from "./html.ts";

export interface DraftAttachment {
  key: string;
  name: string;
  type: string;
  size: number;
  status: "uploading" | "ready" | "error";
  /** Bytes sent so far while uploading. */
  loaded: number;
  blobId?: Id;
  /** Shown in the body (an image with a Content-ID) rather than listed. */
  inline: boolean;
  cid?: string;
  /** Local object URL of an inline image, for the editor. */
  previewUrl?: string;
  error?: "tooLarge" | "failed";
  /** Kept in the browser instead of uploaded: encrypted drafts carry their attachments inside (crypto.md 5.6). */
  local?: Blob;
}

export interface DraftFields {
  identityId: Id | null;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  /** Editor HTML (inline images still point at local previews). */
  html: string;
  inReplyTo: string[] | null;
  references: string[] | null;
  /** OpenPGP or S/MIME protection (docs/crypto.md 7.2). */
  sign: boolean;
  encrypt: boolean;
  cryptoType: KeyType;
}

export interface DraftState extends DraftFields {
  attachments: DraftAttachment[];
  /** The server copy in Drafts, once saved. */
  draftId: Id | null;
  saveStatus: "idle" | "saving" | "saved" | "error";
  savedAt: number | null;
  saveError: SetError | null;
  /** Changed since the last save. */
  dirty: boolean;
  sending: boolean;
}

export type SendProblem = "noRecipients" | "invalidRecipients" | "uploading" | "attachmentFailed" | "noIdentity" | "noDrafts";

/** Closing is refused when something would be lost; the composer then stays open. */
export type CloseOutcome = { ok: true } | { ok: false; problem: SendProblem } | { ok: false; setError: SetError };

export type SendOutcome =
  | { ok: true; emailId: Id; bccFailed?: string[] }
  | { ok: false; crypto: CryptoProblem }
  | { ok: false; problem: SendProblem }
  | { ok: false; setError: SetError }
  | { ok: false; error: unknown };

export interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

/** Sending and saving signed or encrypted messages (crypto/send.ts, loaded on first use). */
export interface ProtectedHooks {
  send(controller: DraftController): Promise<SendOutcome>;
  save(controller: DraftController): Promise<{ ok: true; draftId: Id } | { ok: false; error: SetError }>;
}

export interface DraftEnvironment {
  client: JmapClient;
  accountId: Id;
  /** Role mailboxes, read when needed (they can load late). */
  mailbox: (role: "drafts" | "sent") => Id | undefined;
  identities: () => Identity[];
  /** From the session (`maxSizeUpload`); the contract's limit is 50 MB. */
  maxUploadBytes?: number;
  /** How long after a change the draft is saved. */
  autosaveMs?: number;
  timers?: Timers;
  now?: () => number;
  /** After a save or a send, so lists and counts catch up. */
  onSaved?: () => void;
  protected?: ProtectedHooks;
  /** The bytes of an uploaded attachment (signing downloads what it signs). */
  download?: (blobId: Id, name: string, type: string) => Promise<Blob>;
  /** Encrypted drafts are saved less often (section 2.4). */
  encryptedAutosaveMs?: number;
}

export const DEFAULT_MAX_UPLOAD = 50_000_000;
export const AUTOSAVE_MS = 3000;
export const ENCRYPTED_AUTOSAVE_MS = 30_000;

const DEFAULT_TIMERS: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

let keyCounter = 0;
const nextKey = () => `a${++keyCounter}`;

/** A Content-ID for an inline image: unique, and only characters every client accepts. */
export function newContentId(): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  return `${random.replace(/[^a-zA-Z0-9]/g, "").slice(0, 24)}@rustpost`;
}

/**
 * One message being written. Keeps the fields, uploads attachments, saves
 * the draft a few seconds after each change (a new version and the
 * destruction of the previous one, in one request) and sends it with one
 * request (`EmailSubmission/set` with `onSuccessUpdateEmail`).
 *
 * 1. What the composer shows is what goes out. While an attachment, or an
 *    image in the body, is still uploading or could not be uploaded, the
 *    message is not sent.
 * 2. Closing loses nothing. The composer closes once the stored draft holds
 *    everything in it; until then closing is refused, with the reason. Only
 *    `discard` throws work away.
 * 3. A refusal always has a way out: removing the attachment or the image
 *    that causes it. An inline image that is not in the body causes none.
 * 4. A file the person adds is a change from that moment, not from the end of
 *    its upload. The parts of a draft or a forward coming back from the server,
 *    and the person's default security, are not a change: until the person makes
 *    one, closing keeps the stored draft as it is.
 */
export class DraftController {
  readonly #env: DraftEnvironment;
  readonly #timers: Timers;
  #state: DraftState;
  #listeners = new Set<() => void>();
  #timer: unknown = null;
  #version = 0;
  #savedVersion = 0;
  #saving: Promise<boolean> | null = null;
  #disposed = false;
  #uploads = new Map<string, AbortController>();

  constructor(env: DraftEnvironment, initial: Partial<DraftFields> & { draftId?: Id | null; attachments?: DraftAttachment[] } = {}) {
    this.#env = env;
    this.#timers = env.timers ?? DEFAULT_TIMERS;
    this.#state = {
      identityId: initial.identityId ?? env.identities()[0]?.id ?? null,
      to: initial.to ?? [],
      cc: initial.cc ?? [],
      bcc: initial.bcc ?? [],
      subject: initial.subject ?? "",
      html: initial.html ?? "",
      inReplyTo: initial.inReplyTo ?? null,
      references: initial.references ?? null,
      sign: initial.sign ?? false,
      encrypt: initial.encrypt ?? false,
      cryptoType: initial.cryptoType ?? "openpgp",
      attachments: initial.attachments ?? [],
      draftId: initial.draftId ?? null,
      saveStatus: initial.draftId ? "saved" : "idle",
      savedAt: null,
      saveError: null,
      dirty: false,
      sending: false,
    };
  }

  getState = (): DraftState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<DraftState>) {
    if (this.#disposed) return;
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  /** A change by the person writing: remember it and save soon. */
  update(fields: Partial<DraftFields>): void {
    this.#version++;
    this.#set({ ...fields, dirty: true });
    this.#schedule();
  }

  /** Whether the draft holds anything worth keeping. */
  isEmpty(): boolean {
    const state = this.#state;
    return (
      state.to.length + state.cc.length + state.bcc.length === 0 &&
      !state.subject.trim() &&
      isBlankHtml(state.html) &&
      state.attachments.length === 0
    );
  }

  #schedule() {
    if (this.#timer !== null || this.#disposed || this.#state.sending) return;
    this.#timer = this.#timers.setTimeout(() => {
      this.#timer = null;
      void this.save();
    }, this.#state.encrypt ? (this.#env.encryptedAutosaveMs ?? ENCRYPTED_AUTOSAVE_MS) : (this.#env.autosaveMs ?? AUTOSAVE_MS));
  }

  #cancelTimer() {
    if (this.#timer !== null) this.#timers.clearTimeout(this.#timer);
    this.#timer = null;
  }

  /**
   * Turns Sign or Encrypt on or off. Turning Encrypt off uploads the attachments
   * kept in the browser. A `byDefault` change comes from the settings (rule 4).
   */
  setSecurity(patch: Partial<Pick<DraftFields, "sign" | "encrypt" | "cryptoType">>, byDefault = false): void {
    const wasEncrypted = this.#state.encrypt;
    if (byDefault && this.#version === 0) this.#set(patch);
    else this.update(patch);
    if (this.#keepsLocal()) {
      // Their upload failed, but nothing has to be uploaded any more.
      for (const attachment of this.#state.attachments) {
        if (attachment.local && attachment.status === "error") this.#patchAttachment(attachment.key, { status: "ready", error: undefined });
      }
    }
    if (wasEncrypted && patch.encrypt === false) {
      for (const attachment of this.#state.attachments) {
        if (attachment.local && !attachment.blobId) {
          this.#patchAttachment(attachment.key, { status: "uploading" });
          void this.#upload(attachment.key, attachment.local);
        }
      }
    }
  }

  /** Bytes of an attachment for a protected message: kept here, or downloaded. */
  async attachmentBytes(attachment: DraftAttachment): Promise<Uint8Array> {
    if (attachment.local) return new Uint8Array(await attachment.local.arrayBuffer());
    if (!attachment.blobId || !this.#env.download) throw new Error("attachment not available");
    return new Uint8Array(await (await this.#env.download(attachment.blobId, attachment.name, attachment.type)).arrayBuffer());
  }

  get environment(): DraftEnvironment {
    return this.#env;
  }

  /** Marks the state saved after a protected save stored `draftId`. */
  protectedSaved(draftId: Id, version: number): void {
    this.#savedVersion = version;
    this.#set({ draftId, saveStatus: "saved", saveError: null, savedAt: this.#env.now?.() ?? Date.now(), dirty: this.#version !== this.#savedVersion });
  }

  get version(): number {
    return this.#version;
  }

  identity(): Identity | undefined {
    const identities = this.#env.identities();
    return identities.find((identity) => identity.id === this.#state.identityId) ?? identities[0];
  }

  /** The Email object for `Email/set create` (webmail v2 contract). */
  emailObject(): Record<string, unknown> {
    const state = this.#state;
    const identity = this.identity();
    const drafts = this.#env.mailbox("drafts");
    const ready = state.attachments.filter((attachment) => attachment.status === "ready" && attachment.blobId);
    const { html, cids } = prepareEmailHtml(state.html, inlineCids(ready));
    const attachments = ready
      .filter((attachment) => !attachment.inline || (attachment.cid && cids.has(attachment.cid)))
      .map((attachment) => ({
        blobId: attachment.blobId,
        name: attachment.name,
        type: attachment.type,
        disposition: attachment.inline ? "inline" : "attachment",
        ...(attachment.inline ? { cid: attachment.cid } : {}),
      }));
    const plain = (addresses: EmailAddress[]) => addresses.map(({ name, email }) => ({ name: name || null, email }));
    return {
      mailboxIds: drafts ? { [drafts]: true } : {},
      keywords: { $draft: true, $seen: true },
      from: identity ? [{ name: identity.name || null, email: identity.email }] : [],
      to: plain(state.to),
      cc: plain(state.cc),
      bcc: plain(state.bcc),
      ...(identity?.replyTo?.length ? { replyTo: identity.replyTo } : {}),
      subject: state.subject,
      inReplyTo: state.inReplyTo,
      references: state.references,
      htmlBody: [{ partId: "html", type: "text/html" }],
      textBody: [{ partId: "text", type: "text/plain" }],
      bodyValues: {
        html: { value: htmlDocument(html) },
        text: { value: htmlToText(html) },
      },
      attachments,
    };
  }

  /** Saves now (or after the save in flight). Resolves when the draft is stored (true) or failed (false). */
  save(): Promise<boolean> {
    this.#cancelTimer();
    if (this.#saving) {
      // Coalesce: one more save after the current one, if anything changed.
      return this.#saving.then(() => (this.#state.dirty ? this.save() : true));
    }
    if (!this.#state.dirty || this.#disposed) return Promise.resolve(true);
    this.#saving = this.#save().finally(() => {
      this.#saving = null;
    });
    return this.#saving;
  }

  async #save(): Promise<boolean> {
    const version = this.#version;
    const previous = this.#state.draftId;
    if (!this.#env.mailbox("drafts") || !this.identity()) return false;
    if (this.#state.encrypt) {
      // Never a plain draft of an encrypted message (section 7.2).
      if (!this.#env.protected) return false;
      this.#set({ saveStatus: "saving" });
      try {
        const result = await this.#env.protected.save(this);
        if (!result.ok) {
          this.#set({ saveStatus: "error", saveError: result.error });
          return false;
        }
        this.protectedSaved(result.draftId, version);
        this.#env.onSaved?.();
        if (this.#state.dirty) this.#schedule();
        return true;
      } catch (error) {
        this.#set({ saveStatus: "error", saveError: { type: error instanceof ProblemError ? error.code : "serverFail" } });
        return false;
      }
    }
    this.#set({ saveStatus: "saving" });
    try {
      const response = await this.#env.client.call("Email/set", {
        accountId: this.#env.accountId,
        create: { d1: this.emailObject() },
        ...(previous ? { destroy: [previous] } : {}),
      });
      const created = response.created?.d1;
      if (!created) {
        this.#set({ saveStatus: "error", saveError: response.notCreated?.d1 ?? { type: "serverFail" } });
        return false;
      }
      this.#savedVersion = version;
      this.#set({
        draftId: created.id,
        saveStatus: "saved",
        saveError: null,
        savedAt: this.#env.now?.() ?? Date.now(),
        dirty: this.#version !== this.#savedVersion,
      });
      this.#env.onSaved?.();
      if (this.#state.dirty) this.#schedule();
      return true;
    } catch (error) {
      this.#set({ saveStatus: "error", saveError: { type: error instanceof ProblemError ? error.code : "serverFail" } });
      return false;
    }
  }

  /** Checks that can fail before anything is sent. */
  problem(): SendProblem | null {
    const state = this.#state;
    const recipients = [...state.to, ...state.cc, ...state.bcc];
    if (!this.identity()) return "noIdentity";
    if (!this.#env.mailbox("drafts")) return "noDrafts";
    if (recipients.length === 0) return "noRecipients";
    if (recipients.some((address) => "valid" in address && address.valid === false)) return "invalidRecipients";
    return this.#unfinished();
  }

  /** Why the message is not complete yet: something the composer shows would be missing from it (rule 1). */
  #unfinished(): SendProblem | null {
    const shown = shownCids(this.#state.html);
    const parts = this.#state.attachments.filter((attachment) => !attachment.inline || shown.has(attachment.cid ?? ""));
    if (parts.some((attachment) => attachment.status === "uploading")) return "uploading";
    if (parts.some((attachment) => attachment.status === "error")) return "attachmentFailed";
    const cids = new Set(inlineCids(parts));
    return [...shown].every((cid) => cids.has(cid)) ? null : "attachmentFailed";
  }

  /**
   * Sends in one request: the latest version is stored (unless the saved
   * draft is already current) and submitted, and on success the server moves
   * it from Drafts to Sent and removes `$draft`.
   */
  async send(): Promise<SendOutcome> {
    this.#cancelTimer();
    if (this.#saving) await this.#saving.catch(() => {});
    const problem = this.problem();
    if (problem) return { ok: false, problem };
    if ((this.#state.sign || this.#state.encrypt) && this.#env.protected) {
      this.#set({ sending: true });
      try {
        const outcome = await this.#env.protected.send(this);
        this.#set({ sending: false });
        if (outcome.ok) this.dispose();
        return outcome;
      } catch (error) {
        this.#set({ sending: false });
        return { ok: false, error };
      }
    }
    const state = this.#state;
    const version = this.#version;
    const drafts = this.#env.mailbox("drafts")!;
    const sent = this.#env.mailbox("sent");
    const identity = this.identity()!;
    const current = Boolean(state.draftId) && !state.dirty;
    this.#set({ sending: true });
    try {
      const batch = this.#env.client.batch();
      const store = current
        ? null
        : batch.call("Email/set", {
            accountId: this.#env.accountId,
            create: { d1: this.emailObject() },
            ...(state.draftId ? { destroy: [state.draftId] } : {}),
          });
      const submit = batch.call("EmailSubmission/set", {
        accountId: this.#env.accountId,
        create: { s1: { identityId: identity.id, emailId: current ? state.draftId! : "#d1" } },
        onSuccessUpdateEmail: {
          "#s1": {
            ...(sent ? { [`mailboxIds/${drafts}`]: null, [`mailboxIds/${sent}`]: true } : {}),
            "keywords/$draft": null,
          },
        },
      });
      const result = await batch.send();
      let emailId = state.draftId;
      if (store) {
        const stored = result.get(store);
        const created = stored.created?.d1;
        if (!created) {
          // The previous version may be gone already; the composer still holds the text.
          if (state.draftId && stored.destroyed?.includes(state.draftId)) this.#set({ draftId: null });
          this.#version++; // what was to be sent is stored nowhere now
          this.#set({ sending: false, dirty: true });
          return { ok: false, setError: stored.notCreated?.d1 ?? { type: "serverFail" } };
        }
        emailId = created.id;
        // The fields can change while the message is on its way.
        this.#savedVersion = version;
        this.#set({ draftId: created.id, dirty: this.#version !== version });
      }
      const submission = result.get(submit);
      const refused = submission.notCreated?.s1;
      this.#env.onSaved?.();
      if (refused || !submission.created?.s1) {
        this.#set({ sending: false });
        return { ok: false, setError: refused ?? { type: "serverFail" } };
      }
      this.#set({ sending: false });
      this.dispose();
      return { ok: true, emailId: emailId! };
    } catch (error) {
      this.#set({ sending: false });
      return { ok: false, error };
    }
  }

  /** Deletes the saved copy, if there is one, and stops everything. */
  async discard(): Promise<void> {
    this.#cancelTimer();
    if (this.#saving) await this.#saving.catch(() => {});
    const draftId = this.#state.draftId;
    this.dispose();
    if (draftId) {
      await this.#env.client.call("Email/set", { accountId: this.#env.accountId, destroy: [draftId] });
      this.#env.onSaved?.();
    }
  }

  /** Saves pending changes and closes, or says why the composer has to stay open (rule 2). */
  async close(): Promise<CloseOutcome> {
    // Again after each save: the person can go on writing while it runs.
    while (this.#version > 0 && !this.#disposed && !this.isEmpty()) {
      // Checked even when nothing is left to save: a draft saved while a part was missing is stored without it.
      const unfinished = this.#unfinished();
      if (unfinished) return { ok: false, problem: unfinished };
      if (!this.#state.dirty) break;
      if (!this.identity()) return { ok: false, problem: "noIdentity" };
      if (!this.#env.mailbox("drafts")) return { ok: false, problem: "noDrafts" };
      if (!(await this.save())) return { ok: false, setError: this.#state.saveError ?? { type: "serverFail" } };
    }
    this.dispose();
    return { ok: true };
  }

  // Attachments ----------------------------------------------------------------

  get maxUploadBytes(): number {
    return this.#env.maxUploadBytes ?? DEFAULT_MAX_UPLOAD;
  }

  /**
   * Adds files and uploads them. Inline images get a Content-ID and a local
   * preview URL for the editor. Returns the new entries.
   */
  addFiles(files: { blob: Blob; name: string; type: string }[], inline = false): DraftAttachment[] {
    const keep = this.#keepsLocal();
    const added = files.map(({ blob, name, type }): DraftAttachment => {
      const tooLarge = blob.size > this.maxUploadBytes;
      if (keep && !tooLarge) {
        return {
          key: nextKey(),
          name,
          type: type || "application/octet-stream",
          size: blob.size,
          status: "ready",
          loaded: blob.size,
          inline,
          local: blob,
          ...(inline ? { cid: newContentId(), previewUrl: typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : undefined } : {}),
        };
      }
      return {
        key: nextKey(),
        name,
        type: type || "application/octet-stream",
        size: blob.size,
        status: tooLarge ? "error" : "uploading",
        loaded: 0,
        // An image over the limit never gets into the body: it is listed like any file that failed.
        inline: inline && !tooLarge,
        ...(inline && !tooLarge ? { cid: newContentId(), previewUrl: typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : undefined } : {}),
        ...(tooLarge ? { error: "tooLarge" as const } : {}),
      };
    });
    this.#set({ attachments: [...this.#state.attachments, ...added] });
    added.forEach((attachment, index) => {
      if (attachment.status === "uploading") void this.#upload(attachment.key, files[index]!.blob);
    });
    if (added.length > 0) this.update({});
    return added;
  }

  /**
   * Adds attachments whose bytes are still being fetched (forwarding, or
   * reopening a draft): listed at once, uploaded when `bytes` resolves.
   */
  addPending(entries: { name: string; type: string; size: number; inline?: boolean; cid?: string; previewUrl?: string; bytes: Promise<Blob> }[]): void {
    const added = entries.map((entry): DraftAttachment => ({
      key: nextKey(),
      name: entry.name,
      type: entry.type,
      size: entry.size,
      status: "uploading",
      loaded: 0,
      inline: Boolean(entry.inline),
      cid: entry.cid,
      previewUrl: entry.previewUrl,
    }));
    this.#set({ attachments: [...this.#state.attachments, ...added] });
    added.forEach((attachment, index) => {
      entries[index]!.bytes.then(
        // Encrypt may have changed since: where the bytes go is decided now.
        (blob) => (this.#keepsLocal() ? this.#arrived(attachment.key, { local: blob, loaded: blob.size }) : this.#upload(attachment.key, blob)),
        () => this.#patchAttachment(attachment.key, { status: "error", error: "failed" }),
      );
    });
  }

  /** Encrypted messages carry their attachments inside, so the bytes stay here. */
  #keepsLocal(): boolean {
    return this.#state.encrypt && Boolean(this.#env.protected);
  }

  /** An attachment is ready. A save made before lacks it, unless nothing was changed yet (rule 4). */
  #arrived(key: string, patch: Partial<DraftAttachment>) {
    this.#patchAttachment(key, { ...patch, status: "ready" });
    if (this.#version > 0) this.update({});
  }

  #patchAttachment(key: string, patch: Partial<DraftAttachment>) {
    this.#set({ attachments: this.#state.attachments.map((attachment) => (attachment.key === key ? { ...attachment, ...patch } : attachment)) });
  }

  async #upload(key: string, blob: Blob): Promise<void> {
    const controller = new AbortController();
    this.#uploads.set(key, controller);
    const attachment = this.#state.attachments.find((candidate) => candidate.key === key);
    try {
      const answer = await this.#env.client.upload(blob, attachment?.type ?? blob.type, {
        signal: controller.signal,
        onProgress: (loaded) => this.#patchAttachment(key, { loaded }),
      });
      if (!this.#state.attachments.some((candidate) => candidate.key === key)) return; // removed meanwhile
      this.#arrived(key, { blobId: answer.blobId, loaded: blob.size, size: answer.size || blob.size });
    } catch (error) {
      if (controller.signal.aborted) return;
      // Encrypt was turned on again meanwhile: the bytes kept here are enough.
      if (this.#keepsLocal() && this.#state.attachments.some((candidate) => candidate.key === key && candidate.local)) {
        this.#arrived(key, { loaded: blob.size });
        return;
      }
      const tooLarge = error instanceof ProblemError && error.status === 413;
      this.#patchAttachment(key, { status: "error", error: tooLarge ? "tooLarge" : "failed" });
    } finally {
      this.#uploads.delete(key);
    }
  }

  removeAttachment(key: string): void {
    this.#uploads.get(key)?.abort();
    const attachment = this.#state.attachments.find((candidate) => candidate.key === key);
    if (attachment?.previewUrl && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(attachment.previewUrl);
    this.#set({ attachments: this.#state.attachments.filter((candidate) => candidate.key !== key) });
    this.update({});
  }

  dispose(): void {
    this.#cancelTimer();
    for (const upload of this.#uploads.values()) upload.abort();
    this.#disposed = true;
  }

  /** Frees local preview URLs once the composer is gone. */
  releasePreviews(): void {
    for (const attachment of this.#state.attachments) {
      if (attachment.previewUrl && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(attachment.previewUrl);
    }
  }
}
