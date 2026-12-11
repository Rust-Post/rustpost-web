import { MethodError, NetworkError, ProblemError, type EmailAddress, type EmailSubmission, type Id, type Identity, type JmapClient, type KeyType, type SetError } from "@rustpost/jmap-client";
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
  /** What the composer has to tell. Kept here because a composer is mounted anew when it is maximized or docked. */
  notice: Notice | null;
}

export type SendProblem = "noRecipients" | "invalidRecipients" | "uploading" | "attachmentFailed" | "noIdentity" | "noDrafts" | "alreadySent";

/** Closing is refused when something would be lost; the composer then stays open. */
export type CloseOutcome =
  | { ok: true; /** It had been sent meanwhile. */ sent?: boolean }
  /** Null: closing is given up with nothing to say. The send that failed meanwhile says why, or closing is not wanted any more. */
  | { ok: false; problem: SendProblem | null }
  | { ok: false; setError: SetError };

/** A text (with the problem it is about), or a problem of a protected send, which has its own dialog. */
export type Notice = { text: string; kind?: SendProblem } | { crypto: CryptoProblem };

export type SendOutcome =
  | { ok: true; /** Null when it is not known. */ emailId: Id | null; /** Recipients it did not go out to. */ failed?: string[] }
  | { ok: false; crypto: CryptoProblem }
  | { ok: false; problem: SendProblem; /** Recipients that the message sent before the changes did not go out to. */ failed?: string[] }
  | { ok: false; /** It went out, but not to these, and the server has no copy of it: the composer does. */ notTo: string[] }
  | { ok: false; setError: SetError }
  | { ok: false; error: unknown };

export interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

/** Sending and saving signed or encrypted messages (crypto/send.ts, loaded on first use). */
export interface ProtectedHooks {
  /** Once `signal` is aborted they ask nothing more of the server. */
  send(controller: DraftController, signal: AbortSignal): Promise<SendOutcome>;
  save(controller: DraftController, signal: AbortSignal): Promise<{ ok: true; draftId: Id } | { ok: false; error: SetError }>;
}

export interface DraftEnvironment {
  client: JmapClient;
  accountId: Id;
  /** Role mailboxes, read when needed (they can load late). */
  mailbox: (role: "drafts" | "sent") => Id | undefined;
  identities: () => Identity[];
  /** Asks for the identities and the role mailboxes again, when one that is needed is missing. */
  prepare?: () => Promise<unknown>;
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
  download?: (blobId: Id, name: string, type: string, signal?: AbortSignal) => Promise<Blob>;
  /** Encrypted drafts are saved less often (section 2.4). */
  encryptedAutosaveMs?: number;
}

export const DEFAULT_MAX_UPLOAD = 50_000_000;
export const AUTOSAVE_MS = 3000;
export const ENCRYPTED_AUTOSAVE_MS = 30_000;

/** Time limits of requests: the person waits for them when closing. */
const SAVE_TIMEOUT_MS = 60_000;
const DESTROY_TIMEOUT_MS = 30_000;
const LOOK_TIMEOUT_MS = 10_000;
/** How often moving a sent message is tried while other mail changes. */
const MOVE_TRIES = 5;
/** A send that takes this long counts as one without an answer (rule 6). */
const SEND_TIMEOUT_MS = 120_000;
/** A protected message carries its attachments: it is built and uploaded first. */
const PROTECTED_TIMEOUT_MS = 600_000;

/** Fails when `ask` takes longer than `ms`, whatever it waits for; its request is given up then. */
async function within<T>(ms: number, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new NetworkError("no answer in time"));
    }, ms);
  });
  try {
    return await Promise.race([ask(controller.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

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
 * the draft a few seconds after each change (a new version, and then the
 * destruction of the previous one) and sends it with one request
 * (`EmailSubmission/set` with `onSuccessUpdateEmail`).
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
 * 5. A stored version is destroyed only once another one holds everything it
 *    holds, except what the person took out. Until then both stay in Drafts.
 * 6. While the message is on its way it is not sent again, saved or closed.
 *    A message that went out leaves no draft behind, and nothing destroys it.
 *    When the answer to sending the stored draft is lost, that draft may be the
 *    sent message: it is looked up before it is sent again or destroyed. If it
 *    went out and was changed since, the person is told before it goes again.
 *    Only the server's record of what it sent tells, and only of this time: a
 *    reopened draft can have been sent before. What was changed while the
 *    message was on its way stays, as a message of its own.
 * 7. Over is over: after it was sent, discarded or closed, nothing is sent or
 *    saved any more. The same goes for an attempt that took too long.
 * 8. What to send or destroy is decided after the last wait, not before: the
 *    person goes on writing while the controller waits.
 */
export class DraftController {
  readonly #env: DraftEnvironment;
  readonly #timers: Timers;
  #state: DraftState;
  #listeners = new Set<() => void>();
  #timer: unknown = null;
  #version = 0;
  #saving: Promise<boolean> | null = null;
  #sending: Promise<SendOutcome> | null = null;
  #sent = false;
  /** What the last send was to send, once there was one. */
  #going: string | null = null;
  /** The versions that were sent without an answer (rule 6). */
  readonly #doubts = new Set<Id>();
  /** The reopened draft, until it is known what the server had sent before, and the submissions of that. */
  #reopened: Id | null;
  readonly #sentBefore = new Set<Id>();
  /** One of them that turned out to have gone out, when the person still has to be told. */
  #untold: Id | null = null;
  #securityChosen = false;
  #disposed = false;
  /** The versions in Drafts, each with the keys of the attachments it holds (rule 5). */
  readonly #stored = new Map<Id, Set<string>>();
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
      notice: null,
    };
    this.#reopened = initial.draftId ?? null;
    if (initial.draftId) this.#stored.set(initial.draftId, new Set());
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

  setNotice(notice: Notice | null): void {
    this.#set({ notice });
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
   * kept in the browser. A `byDefault` change comes from the settings (rule 4),
   * and is too late once the person has chosen.
   */
  setSecurity(patch: Partial<Pick<DraftFields, "sign" | "encrypt" | "cryptoType">>, byDefault = false): void {
    if (byDefault && this.#securityChosen) return;
    if (!byDefault) this.#securityChosen = true;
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
        if (attachment.local && !attachment.blobId && !this.#uploads.has(attachment.key)) {
          this.#patchAttachment(attachment.key, { status: "uploading" });
          void this.#upload(attachment.key, attachment.local);
        }
      }
    }
  }

  /** Bytes of an attachment for a protected message: kept here, or downloaded. */
  async attachmentBytes(attachment: DraftAttachment, signal?: AbortSignal): Promise<Uint8Array> {
    if (attachment.local) return new Uint8Array(await attachment.local.arrayBuffer());
    if (!attachment.blobId || !this.#env.download) throw new Error("attachment not available");
    return new Uint8Array(await (await this.#env.download(attachment.blobId, attachment.name, attachment.type, signal)).arrayBuffer());
  }

  /** Whether the person chose what to sign or encrypt; the defaults do not apply then. */
  get securityChosen(): boolean {
    return this.#securityChosen;
  }

  get environment(): DraftEnvironment {
    return this.#env;
  }

  /** Whether `id` is a stored version of this message. */
  holds(id: Id): boolean {
    return this.#stored.has(id);
  }

  /** Whether leaving now would lose something: closing would be refused or would have to save first. */
  get unsaved(): boolean {
    if (this.#disposed) return false;
    if (this.#sending) return true;
    return this.#version > 0 && !this.#worthless() && (this.#state.dirty || this.unfinished() !== null);
  }

  /** Nothing in it, and nothing stored that would come back. */
  #worthless(): boolean {
    return this.isEmpty() && this.#stored.size === 0;
  }

  /** `draftId` now holds `version` of the message, with the attachments `keys`. */
  #saved(draftId: Id, version: number, keys: Set<string>): void {
    this.#stored.set(draftId, keys);
    this.#set({ draftId, saveStatus: "saved", saveError: null, savedAt: this.#env.now?.() ?? Date.now(), dirty: this.#version !== version });
  }

  /** The attachments a version stored now would hold. */
  #storable(): Set<string> {
    return new Set(this.#parts().flatMap((attachment) => (attachment.status === "ready" ? [attachment.key] : [])));
  }

  /** Destroys the versions that `current` makes unnecessary (rule 5). One that could not be destroyed is tried again after the next save. */
  async #sweep(current: Id): Promise<void> {
    const outdated = () => {
      const held = this.#stored.get(current);
      const wanted = new Set(this.#parts().map((attachment) => attachment.key));
      const lacks = (keys: Set<string>) => [...keys].some((key) => wanted.has(key) && !held?.has(key));
      return [...this.#stored].flatMap(([id, keys]) => (id === current || lacks(keys) ? [] : [id]));
    };
    await this.#destroy(outdated).catch(() => {});
  }

  /** Destroys the stored versions that `pick` answers, asked again after a wait (rule 8). Fails when one is left. */
  async #destroy(pick: () => Id[]): Promise<void> {
    if (pick().some((id) => this.#doubts.has(id))) await this.#lookUp();
    const doomed = pick();
    if (doomed.length === 0) return;
    const response = await within(DESTROY_TIMEOUT_MS, (signal) => this.#env.client.call("Email/set", { accountId: this.#env.accountId, destroy: doomed }, signal));
    const gone = (id: Id) => response.destroyed?.includes(id) || response.notDestroyed?.[id]?.type === "notFound";
    for (const id of doomed.filter(gone)) {
      this.#stored.delete(id);
      this.#doubts.delete(id);
    }
    if (doomed.some((id) => this.#stored.has(id))) throw new Error("a stored version is left");
  }

  /** Looks up the versions that were sent without an answer: one that went out is no draft, and the person has to be told. Fails while that cannot be known. */
  async #lookUp(): Promise<void> {
    if (this.#doubts.size === 0) return;
    for (const { id, emailId } of await this.#submissions()) {
      if (this.#sentBefore.has(id) || !this.#doubts.delete(emailId)) continue;
      // The version that the composer holds counts most: after another one, it would be sent again.
      if (!this.#untold || this.#untold !== this.#state.draftId) this.#untold = emailId;
      this.#stored.delete(emailId);
      this.#moveToSent(emailId);
    }
  }

  /** The server's record of what it sent, oldest first. The folder and keywords of an email prove nothing: other programs change them too. */
  async #submissions(): Promise<Pick<EmailSubmission, "id" | "emailId">[]> {
    const { list } = await within(LOOK_TIMEOUT_MS, (signal) => this.#env.client.call("EmailSubmission/get", { accountId: this.#env.accountId, ids: null, properties: ["id", "emailId"] }, signal));
    return list;
  }

  /** What sending changes in the email. */
  #sentPatch(): Record<string, true | null> {
    const drafts = this.#env.mailbox("drafts");
    const sent = this.#env.mailbox("sent");
    return { ...(drafts && sent ? { [`mailboxIds/${drafts}`]: null, [`mailboxIds/${sent}`]: true } : {}), "keywords/$draft": null };
  }

  /** For a message that went out when the server may not have got to that: in Drafts it would look like a draft. Elsewhere the person may have put it. */
  #moveToSent(id: Id): void {
    const { client, accountId, mailbox } = this.#env;
    within(DESTROY_TIMEOUT_MS, async (signal) => {
      // Mail can change between the two: then it is looked at again.
      for (let tries = 0; tries < MOVE_TRIES; tries++) {
        const { list, state } = await client.call("Email/get", { accountId, ids: [id], properties: ["id", "mailboxIds"] }, signal);
        if (!list.some((email) => email.mailboxIds[mailbox("drafts") ?? ""])) return;
        try {
          await client.call("Email/set", { accountId, ifInState: state, update: { [id]: this.#sentPatch() } }, signal);
          return;
        } catch (error) {
          if (!(error instanceof MethodError && error.type === "stateMismatch")) throw error;
        }
      }
    })
      .catch(() => {})
      .then(() => this.#env.onSaved?.());
  }

  /** The answer to sending `id` is lost (rule 6). */
  async #unanswered(id: Id | null, error: unknown): Promise<SendOutcome> {
    if (id) this.#doubts.add(id);
    const now = await this.#earlierSend().catch(() => null);
    if (now) return now;
    throw error;
  }

  /** Whether an earlier send went out after all: as the message is now, or before it was changed. Null when it did not. */
  async #earlierSend(): Promise<SendOutcome | null> {
    await this.#lookUp();
    const id = this.#untold;
    this.#untold = null;
    if (!id) return null;
    return id === this.#state.draftId && !this.#state.dirty ? { ok: true, emailId: id } : { ok: false, problem: "alreadySent" };
  }

  /** How the message is sent when it is to be signed or encrypted. */
  #protected(): ProtectedHooks | null {
    return this.#state.sign || this.#state.encrypt ? (this.#env.protected ?? null) : null;
  }

  /** What the person wrote, to tell whether it changed. */
  #content(): string {
    const { identityId, subject, html } = this.#state;
    const { to, cc, bcc } = this.emailObject();
    return JSON.stringify([identityId, to, cc, bcc, subject, html, this.#parts().map((attachment) => attachment.key)]);
  }

  /** What a message cannot be stored or sent without. */
  #lacking(): "noIdentity" | "noDrafts" | null {
    if (!this.identity()) return "noIdentity";
    return this.#env.mailbox("drafts") ? null : "noDrafts";
  }

  /** Tries to get what is lacking, and answers what still is. */
  async #prepare(): Promise<"noIdentity" | "noDrafts" | null> {
    await within(LOOK_TIMEOUT_MS, async () => this.#env.prepare?.()).catch(() => {});
    return this.#lacking();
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
    // Once it is known whether the message went out (rule 6).
    if (this.#sending) return this.#sending.then(() => this.save());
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
    const lacking = this.#lacking() && (await this.#prepare());
    if (this.#disposed) return true; // over meanwhile
    // Never a plain draft of an encrypted message (section 7.2).
    if (lacking || (this.#state.encrypt && !this.#env.protected)) {
      this.#set({ saveStatus: "error", saveError: { type: "serverFail" } });
      return false;
    }
    const version = this.#version;
    const keys = this.#storable();
    this.#set({ saveStatus: "saving" });
    try {
      const result = this.#state.encrypt ? await within(PROTECTED_TIMEOUT_MS, (signal) => this.#env.protected!.save(this, signal)) : await this.#store();
      if (!result.ok) {
        this.#set({ saveStatus: "error", saveError: result.error });
        return false;
      }
      this.#saved(result.draftId, version, keys);
      await this.#sweep(result.draftId);
      this.#env.onSaved?.();
      if (this.#state.dirty) this.#schedule();
      return true;
    } catch (error) {
      this.#set({ saveStatus: "error", saveError: { type: error instanceof ProblemError ? error.code : "serverFail" } });
      return false;
    }
  }

  async #store(): Promise<{ ok: true; draftId: Id } | { ok: false; error: SetError }> {
    const response = await within(SAVE_TIMEOUT_MS, (signal) => this.#env.client.call("Email/set", { accountId: this.#env.accountId, create: { d1: this.emailObject() } }, signal));
    const created = response.created?.d1;
    return created ? { ok: true, draftId: created.id } : { ok: false, error: response.notCreated?.d1 ?? { type: "serverFail" } };
  }

  /** Checks that can fail before anything is sent. */
  problem(): SendProblem | null {
    const state = this.#state;
    const recipients = [...state.to, ...state.cc, ...state.bcc];
    const lacking = this.#lacking();
    if (lacking) return lacking;
    if (recipients.length === 0) return "noRecipients";
    if (recipients.some((address) => "valid" in address && address.valid === false)) return "invalidRecipients";
    return this.unfinished();
  }

  /** The attachments that belong to the message: an inline image counts while the body shows it. */
  #parts(shown = shownCids(this.#state.html)): DraftAttachment[] {
    return this.#state.attachments.filter((attachment) => !attachment.inline || shown.has(attachment.cid ?? ""));
  }

  /** Why the message is not complete yet: something the composer shows would be missing from it (rule 1). */
  unfinished(): "uploading" | "attachmentFailed" | null {
    const shown = shownCids(this.#state.html);
    const parts = this.#parts(shown);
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
  send(): Promise<SendOutcome> {
    this.#sending ??= this.#send()
      .catch((error: unknown): SendOutcome => ({ ok: false, error }))
      .then((outcome) => {
        this.#sending = null;
        const changed = this.#going !== null && this.#content() !== this.#going;
        const notTo = outcome.ok && !outcome.emailId && outcome.failed?.length ? outcome.failed : null;
        if (outcome.ok && !this.#disposed && (changed || notTo)) {
          // The message is sent, and what the composer holds is not, or is nowhere else.
          if (outcome.emailId) {
            this.#stored.delete(outcome.emailId);
            this.#doubts.delete(outcome.emailId);
          }
          this.#set({ sending: false, draftId: null, saveStatus: "idle", savedAt: null });
          this.update({});
          this.#env.onSaved?.();
          return notTo && !changed ? { ok: false, notTo } : { ok: false, problem: "alreadySent", failed: outcome.failed };
        }
        if (outcome.ok) {
          this.#sent = true;
          this.dispose();
          void this.#destroy(() => [...this.#stored.keys()].filter((id) => id !== outcome.emailId))
            .catch(() => {})
            .then(() => this.#env.onSaved?.());
          return outcome;
        }
        this.#set({ sending: false });
        // What could not go out and is stored nowhere is to be saved like any change.
        if (("setError" in outcome || "error" in outcome) && !this.#state.draftId) this.update({});
        else if (this.#state.dirty) this.#schedule();
        return outcome;
      });
    return this.#sending;
  }

  async #send(): Promise<SendOutcome> {
    this.#cancelTimer();
    this.#set({ sending: true });
    if (this.#saving) await this.#saving.catch(() => {});
    if (this.#lacking()) await this.#prepare();
    const earlier = this.#doubts.size > 0 || this.#untold ? await this.#earlierSend() : null;
    if (earlier) return earlier;
    // A protected message is stored anew.
    if (this.#reopened && this.#reopened === this.#state.draftId && !this.#state.dirty && !this.#protected()) {
      const before = await this.#submissions().catch(() => null);
      for (const { id } of before ?? []) this.#sentBefore.add(id);
      if (before) this.#reopened = null;
    }
    // From here to the request nothing waits (rule 8).
    if (this.#disposed) throw new Error("the message is over");
    const problem = this.problem();
    if (problem) return { ok: false, problem };
    this.#going = this.#content();
    const hooks = this.#protected();
    if (hooks) return within(PROTECTED_TIMEOUT_MS, (signal) => hooks.send(this, signal));
    const state = this.#state;
    const version = this.#version;
    const keys = this.#storable();
    const identity = this.identity()!;
    const current = Boolean(state.draftId) && !state.dirty;
    // Not known whether it was sent before. Nothing is sent now: that is not the error of a request that may have arrived.
    if (current && state.draftId === this.#reopened) return { ok: false, setError: { type: "serverFail" } };
    const batch = this.#env.client.batch();
    const store = current ? null : batch.call("Email/set", { accountId: this.#env.accountId, create: { d1: this.emailObject() } });
    const submit = batch.call("EmailSubmission/set", {
      accountId: this.#env.accountId,
      create: { s1: { identityId: identity.id, emailId: current ? state.draftId! : "#d1" } },
      onSuccessUpdateEmail: { "#s1": this.#sentPatch() },
    });
    let result: Awaited<ReturnType<typeof batch.send>>;
    try {
      result = await within(SEND_TIMEOUT_MS, (signal) => batch.send(signal));
    } catch (error) {
      return this.#unanswered(current ? state.draftId : null, error);
    }
    let failure: unknown;
    const submitted = () => {
      try {
        return result.get(submit);
      } catch (error) {
        failure = error;
        return null;
      }
    };
    let emailId = state.draftId;
    if (store) {
      let stored: ReturnType<typeof result.get<"Email/set">>;
      try {
        stored = result.get(store);
      } catch (error) {
        // It can have failed after it stored the message, which went out then.
        if (submitted()?.created?.s1) return { ok: true, emailId: null };
        throw error;
      }
      const created = stored.created?.d1;
      if (!created) return { ok: false, setError: stored.notCreated?.d1 ?? { type: "serverFail" } };
      emailId = created.id;
      // The fields can change while the message is on its way.
      this.#saved(created.id, version, keys);
    }
    const submission = submitted();
    // It can have failed after the message went out.
    if (!submission) return this.#unanswered(emailId, failure);
    if (submission.created?.s1) {
      if (!(emailId! in (result.implicit(submit, "Email/set")?.updated ?? {}))) this.#moveToSent(emailId!);
      return { ok: true, emailId: emailId! };
    }
    const refused = submission.notCreated?.s1 ?? { type: "serverFail" };
    if (current && refused.properties?.includes("emailId")) {
      // The stored draft is gone, destroyed elsewhere: the message is stored nowhere now.
      this.#stored.delete(emailId!);
      this.#set({ draftId: null });
    } else await this.#sweep(emailId!); // Not sent, but stored.
    this.#env.onSaved?.();
    return { ok: false, setError: refused };
  }

  /** Deletes the saved copy, if there is one, and stops everything. A message that went out meanwhile stays sent. */
  async discard(): Promise<void> {
    this.dispose(); // First: no other save starts now.
    if (this.#sending) await this.#sending;
    if (this.#saving) await this.#saving.catch(() => {});
    if (this.#sent) return;
    if (this.#stored.size === 0) return;
    // The list catches up also when only some of them are gone.
    await this.#destroy(() => [...this.#stored.keys()]).finally(() => this.#env.onSaved?.());
  }

  /** Saves pending changes and closes, or says why the composer has to stay open (rule 2). */
  close(): Promise<CloseOutcome> {
    return this.closeWhile(() => true);
  }

  /** Closes unless `wanted` stops being true meanwhile. */
  async closeWhile(wanted: () => boolean): Promise<CloseOutcome> {
    // Again after each wait: the person can go on writing meanwhile.
    for (;;) {
      if (this.#sending) {
        if (!(await this.#sending).ok) return { ok: false, problem: null };
        continue;
      }
      // What it stores decides whether an emptied message is worth anything.
      if (this.#saving) {
        await this.#saving.catch(() => {});
        continue;
      }
      if (!wanted()) return { ok: false, problem: null };
      if (this.#version === 0 || this.#disposed || this.#worthless()) break;
      // Checked even when nothing is left to save: a draft saved while a part was missing is stored without it.
      const unfinished = this.unfinished();
      if (unfinished) return { ok: false, problem: unfinished };
      if (!this.#state.dirty) break;
      const lacking = this.#lacking() && (await this.#prepare());
      if (lacking) return { ok: false, problem: lacking };
      if (!(await this.save())) return { ok: false, setError: this.#state.saveError ?? { type: "serverFail" } };
    }
    this.dispose();
    return this.#sent ? { ok: true, sent: true } : { ok: true };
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
    const stored = this.#stored.get(this.#state.draftId ?? "");
    for (const attachment of added) stored?.add(attachment.key);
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
    if (this.#disposed) return;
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
