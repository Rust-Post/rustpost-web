import { NetworkError, ProblemError, type EmailAddress, type Id, type Identity, type JmapClient, type KeyType, type SetError } from "@rustpost/jmap-client";
import type { CryptoProblem } from "../crypto/send.ts";
import { encodedPart, protectedSize, type Protection } from "../crypto/sendLimits.ts";
import { htmlDocument, htmlToText, inlineCids, isBlankHtml, prepareEmailHtml, shownCids } from "./html.ts";
import { isStateMismatch, moves, moveToSent, sentPatch, type SentFolders } from "./moveToSent.ts";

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
  /** `tooLarge`: over the upload limit by itself. `overTotal`: over the limit of the whole message with the parts before it (rule 10). */
  error?: "tooLarge" | "overTotal" | "failed";
  /** Kept in the browser instead of uploaded: encrypted drafts carry their attachments inside (crypto.md 5.6). */
  local?: Blob;
  /** Its upload waits for one of the others to end (rule 11). */
  queued?: boolean;
  /** It failed and its bytes are still here: `retryAttachment` tries it again (rule 11). */
  retry?: boolean;
  /**
   * Why it waits (`overTotal`): the limit of the message, or, encrypted, that
   * of the one upload it is part of; or, an image that would fit, only to be
   * back in the body (rule 10).
   */
  waitsFor?: "message" | "upload" | "body";
}

/** What the list of parts says of their size: a total, its limit, and whether something holds the message back. */
export interface Measure {
  total: number;
  limit: number;
  /** The plain parts against the limit of the message, or the one upload of a signed or encrypted message. */
  of: "message" | "signed" | "encrypted";
  over: boolean;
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
  /** What the parts that go out add up to (rule 10), for the composer to show. */
  attachedBytes: number;
  /** With Sign or Encrypt: about how large the message built from them is, against the limit of one upload (rule 10). */
  protectedBytes: number | null;
  /** How many parts that would go out wait for room (rule 10). */
  waiting: number;
}

export type SendProblem = "noRecipients" | "invalidRecipients" | "uploading" | "attachmentFailed" | "tooLarge" | "noIdentity" | "noDrafts" | "alreadySent";

/** Closing is refused when something would be lost; the composer then stays open. */
export type CloseOutcome =
  | { ok: true; /** It had been sent meanwhile. */ sent?: boolean; /** Nobody has said so yet, nor whom it did not go out to. */ untold?: boolean; failed?: string[] }
  /** Null: closing is given up with nothing to say. The send that failed meanwhile says why, or closing is not wanted any more. */
  | { ok: false; problem: SendProblem | null; failed?: string[] }
  | { ok: false; setError: SetError };

/** Why the message is not complete (`DraftController.unfinished`). */
export type Unfinished = "uploading" | "attachmentFailed" | "tooLarge";

/**
 * A text; a problem, told by its kind (`closing`: it held back closing, not
 * sending); or a problem of a protected send, which has its own dialog.
 */
export type Notice = { text: string } | { problem: SendProblem; closing?: boolean } | { crypto: CryptoProblem };

export type SendOutcome =
  | { ok: true; emailId: Id; /** Recipients it did not go out to. */ failed?: string[] }
  | { ok: false; crypto: CryptoProblem }
  | { ok: false; problem: SendProblem; /** Recipients that the message sent before the changes did not go out to. */ failed?: string[] }
  | { ok: false; setError: SetError }
  | { ok: false; error: unknown };

export interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

/** Sending and saving signed or encrypted messages (crypto/send.ts, loaded on first use). */
/** The emails of a message that were stored to be sent. */
export interface Imported {
  /** The sender's copy. */
  main: Id;
  /** Those that were submitted, and whom each goes to. */
  submitted: { emailId: Id; to: string[] }[];
}

/** A message that was sent without an answer (rule 9): the state that its submission asked for, and what it says. */
interface Doubt extends Imported {
  asked: string;
  content: string;
}

export interface ProtectedHooks {
  /** Once `signal` is aborted they ask nothing more of the server. */
  /**
   * Sends it if the server's record of what it sent is still in the state
   * `asked`, and fails with `stateMismatch` if not. With an error, `imported`
   * is what may have gone out all the same.
   */
  send(controller: DraftController, signal: AbortSignal, asked: string): Promise<SendOutcome | { ok: false; error: unknown; imported: Imported }>;
  save(controller: DraftController, signal: AbortSignal): Promise<Stored>;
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
  /** From the account's mail capability (`maxSizeAttachmentsPerEmail`): what all the parts of one message may add up to. */
  maxAttachmentsBytes?: number;
  /** From the session (`maxConcurrentUpload`): how many uploads may be on their way at once. */
  maxConcurrentUploads?: number;
  /** How long after a change the draft is saved. */
  autosaveMs?: number;
  timers?: Timers;
  now?: () => number;
  /** After a save or a send, so lists and counts catch up. */
  onSaved?: () => void;
  /** A message went out and stays in Drafts: it could not be moved to Sent. */
  onNotMoved?: () => void;
  /** Reads the folders again, when the ones known may be out of date. */
  refreshFolders?: (signal: AbortSignal) => Promise<void>;
  protected?: ProtectedHooks;
  /** The bytes of an uploaded attachment (signing downloads what it signs). */
  download?: (blobId: Id, name: string, type: string, signal?: AbortSignal) => Promise<Blob>;
  /** Encrypted drafts are saved less often (section 2.4). */
  encryptedAutosaveMs?: number;
}

type Stored = { ok: true; draftId: Id } | { ok: false; error: SetError };

export const DEFAULT_MAX_UPLOAD = 50_000_000;
export const DEFAULT_MAX_ATTACHMENTS = 50_000_000;

/**
 * A limit the server announces (an UnsignedInt of RFC 8620/8621), or the
 * default when it announces none. Zero is a limit like any other.
 */
export function serverLimit(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}
export const AUTOSAVE_MS = 3000;
/** An upload that sends nothing for this long is given up (rule 11). */
export const UPLOAD_IDLE_MS = 60_000;
/** How often the progress of uploads is shown. */
export const PROGRESS_MS = 100;
/** At most this many uploads at once, whatever the server allows: the browser has few connections per server. */
export const MAX_PARALLEL_UPLOADS = 4;
export const ENCRYPTED_AUTOSAVE_MS = 30_000;

/** Time limits of requests: the person waits for them when closing. */
const SAVE_TIMEOUT_MS = 60_000;
const DESTROY_TIMEOUT_MS = 30_000;
const LOOK_TIMEOUT_MS = 10_000;
/** How often something is tried again because something else changed first. */
const TRIES = 5;
/** Pauses between tries to remove the drafts of a message that went out: longer each time, up to a limit. */
const CLEANUP_PAUSE_MS = 2000;
const CLEANUP_PAUSE_MAX_MS = 60_000;
/** A send that takes this long counts as one without an answer (rule 6). */
const SEND_TIMEOUT_MS = 120_000;
/** A protected message carries its attachments: it is built and uploaded first. */
const PROTECTED_TIMEOUT_MS = 600_000;

/**
 * What goes out of `attachments` adds up to, when the body shows the images
 * `shown` (rule 10 of DraftController): the files and the images in the body,
 * uploaded or uploading. Not what failed or waits, nor an image out of the body.
 */
export function attachedBytes(attachments: DraftAttachment[], shown: Set<string>): number {
  return loadOf(attachments, shown).bytes;
}

/**
 * What parts take of the limits of a message (rule 10): their bytes, what they
 * add to it signed or encrypted, and whether the reopened draft held every one
 * of them.
 */
interface Load {
  bytes: number;
  encoded: number;
  held: boolean;
}

const withPart = (load: Load, size: number, name: string, held = false): Load => ({ bytes: load.bytes + size, encoded: load.encoded + encodedPart(size, name), held: load.held && held });

/** The load of what goes out of `attachments`, as `attachedBytes` counts it. `held`: the keys of the parts the reopened draft held. */
function loadOf(attachments: DraftAttachment[], shown: Set<string>, held: ReadonlySet<string> = new Set()): Load {
  let load: Load = { bytes: 0, encoded: 0, held: true };
  for (const attachment of attachments) {
    if (attachment.status === "error") continue;
    if (attachment.inline && !shown.has(attachment.cid ?? "")) continue;
    load = withPart(load, attachment.size, attachment.name, held.has(attachment.key));
  }
  return load;
}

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
 * destruction of the previous one), stores the last one before it sends it and
 * sends it (`EmailSubmission/set` with `onSuccessUpdateEmail`).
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
 *    one, closing keeps the stored draft as it is. A reopened encrypted draft
 *    keeps the type it was encrypted with: a default meant for the other type
 *    is not applied to it, nor what was decided with it (Sign).
 * 5. A stored version is destroyed only once another one holds everything it
 *    holds, except what the person took out. Until then both stay in Drafts.
 * 6. While the message is on its way it is not sent again, saved or closed.
 *    A message that went out leaves no draft behind, and nothing destroys it.
 *    What was changed while it was on its way stays, as a message of its own.
 * 7. Over is over: after it was sent, discarded or closed, nothing is sent or
 *    saved any more. The same goes for an attempt that took too long.
 * 8. What to send or destroy is decided after the last wait, not before: the
 *    person goes on writing while the controller waits.
 * 9. A message goes out once, whatever answers are lost. Every submission asks
 *    for the state that the server's record of what it sent had when it was last
 *    looked at (`ifInState`), so of two that may both arrive the server refuses
 *    one. A version whose answer is lost is in doubt: it is sent, destroyed or
 *    followed by another only after a look at that record. If it went out and
 *    was changed since, the person is told before it goes again. A reopened
 *    draft is stored anew to be sent, as it can have been sent before.
 * 10. The parts of a message never add up to more than the server takes. A
 *    file that would take them over the limit is refused when it is added,
 *    before it is uploaded, and says so; the files before it stay. What counts
 *    is what goes out: the files and the images in the body, uploaded or
 *    uploading. A refused file waits, listed. Whenever room opens (a part
 *    removed or failed, an image taken out of the body), the waiting parts
 *    that go out and now fit come in, in the order they were added; a part
 *    that came in never goes back to waiting, unless it failed meanwhile.
 *    While one waits, the message is not sent or closed, and says why; the
 *    draft is saved without it. Should
 *    the parts get over the limit all the same (an image brought back into the
 *    body, a forwarded part larger than it said), it is not sent, saved or
 *    closed either (signed only, the draft is saved as it is, and closes). A forwarded part counts at the size of its bytes once
 *    they are here, whether it waits or came in; if they cannot be had, it
 *    fails. A part the person tries again after it failed comes in like a
 *    waiting one. Signed or encrypted, the message is built here and uploaded
 *    as one blob, larger than its parts (crypto/sendLimits.ts): then the parts
 *    must also fit, in that blob, the limit of one upload. Encrypted, the
 *    draft is that one upload too, so a part that would not fit in it waits;
 *    turning Encrypt on or off decides again: on, it can take the parts over
 *    the limit; off, it can let waiting parts in. Signed only, the draft is
 *    stored as it is: a part comes in whether Sign is on or not, and a
 *    message too large once signed is not sent, and says so. A waiting part
 *    says which limit it waits for. The size of a signed or encrypted message
 *    is an estimate, a little above the real one; but a reopened encrypted
 *    draft was one upload the server took. While every part that goes out is
 *    one it held and the draft is encrypted the same way, the estimate does
 *    not make a part wait, nor keep the draft from being saved or closed: a
 *    draft that really grew too large is refused once it is built. A part
 *    added since is measured by the estimate with the others. Sending always
 *    goes by the estimate: the sent message is larger than the draft.
 * 11. No upload hangs the message, and few run at once. At most
 *    `maxConcurrentUploads` uploads are on their way; the others wait their
 *    turn in the order they came in, listed as waiting to
 *    upload; for sending they are uploading. An upload that sends
 *    nothing and gets no answer for `UPLOAD_IDLE_MS` is aborted, and its part
 *    fails. A part that failed while its bytes are here can be tried again.
 *    A part the server refused as too large (413) stays refused, whether
 *    Encrypt was on before the answer or turned on after it: encrypted, the
 *    message only grows. It is not tried again. Turning Encrypt on keeps here
 *    at once the bytes of the parts waiting their turn: nothing holds them back.
 *    The download of a carried part is given up when it gets no bytes for a
 *    while (however long the whole takes, as the parts share the line), and
 *    at once when the part is removed or the composer is gone.
 *    How far uploads got is shown at most every `PROGRESS_MS`, and changes
 *    nothing else.
 * 12. A notice about the parts says what holds the message back now, not what
 *    did when Send was pressed: when one reason ends and another is left, it
 *    tells the other one. Once nothing holds it back the notice is over, and
 *    a later upload does not bring it back. One that came from closing goes by
 *    what holds back closing, which can differ from what holds back sending.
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
  /** What the send on its way says. */
  #going = "";
  #discarded = false;
  #doubts: Doubt[] = [];
  /** One of them that turned out to have gone out, but not to `failed`, when the person still has to be told. */
  #untold: { id: Id; content: string; failed: string[] } | null = null;
  readonly #reopened: Id | null;
  /** Whether the message is a reopened encrypted draft, whose type a default does not change (rule 4). */
  readonly #storedEncrypted: boolean;
  #securityChosen = false;
  /** The default security that came while the message was on its way: then it would look like a change of the person's. */
  #defaultSecurity: Parameters<DraftController["setSecurity"]>[0] | null = null;
  #disposed = false;
  /** The versions in Drafts, each with the keys of the attachments it holds (rule 5). */
  readonly #stored = new Map<Id, Set<string>>();
  #uploads = new Map<string, AbortController>();
  /** The parts of the reopened encrypted draft, and the type it was encrypted with: it held them all in one upload (rule 10). */
  readonly #held = new Set<string>();
  #heldAs: KeyType | null = null;
  /** The bytes of the parts refused for the limit of the message, until they come in (rule 10). */
  readonly #waiting = new Map<string, Blob | Promise<Blob>>();
  /** The uploads waiting for a free slot, in their order (rule 11). */
  #queue: { key: string; blob: Blob }[] = [];
  /** The bytes of the parts whose upload failed, for trying them again (rule 11). */
  readonly #retryBytes = new Map<string, Blob>();
  /** Gives up the download of a carried part whose bytes are not here yet (rule 11). */
  readonly #downloads = new Map<string, () => void>();
  /** How far each upload got since the progress was last shown. */
  #loaded = new Map<string, number>();
  #progressTimer: unknown = null;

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
      attachedBytes: attachedBytes(initial.attachments ?? [], shownCids(initial.html ?? "")),
      protectedBytes: null,
      waiting: 0,
    };
    const protection = this.#protection();
    if (protection) this.#state.protectedBytes = protectedSize(loadOf(this.#state.attachments, shownCids(this.#state.html)).encoded, protection);
    this.#reopened = initial.draftId ?? null;
    this.#storedEncrypted = Boolean(initial.draftId && this.#state.encrypt);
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
    // While rule 10 is decided, its own changes wait for the decision: listeners hear of the state once, decided.
    if (this.#deciding) return;
    // Rule 10 is decided after every change of what goes out: the parts (added, removed, failed, a new size) or
    // the body that shows images. Here, so that no path can leave it out.
    // Sign and Encrypt change how large the message is (rule 10).
    if (patch.attachments !== undefined || patch.html !== undefined || patch.sign !== undefined || patch.encrypt !== undefined || patch.cryptoType !== undefined) this.#reconcile();
    this.#followNotice();
    this.#notify();
  }

  #notify() {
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

  /** Rule 12 in one place, run by `#set` after every change: no path can leave a notice about the parts behind. */
  #followNotice() {
    const { notice } = this.#state;
    if (!notice || !("problem" in notice)) return;
    if (notice.problem !== "uploading" && notice.problem !== "attachmentFailed" && notice.problem !== "tooLarge") return;
    const now = this.unfinished(notice.closing);
    if (now !== notice.problem) this.#state = { ...this.#state, notice: now && { ...notice, problem: now } };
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
    // The default was decided for its type, Sign with it: for the other type, none of it holds.
    if (byDefault && this.#storedEncrypted && patch.cryptoType !== undefined && patch.cryptoType !== this.#state.cryptoType) return;
    if (byDefault && this.#sending) {
      this.#defaultSecurity = { ...this.#defaultSecurity, ...patch };
      return;
    }
    if (!byDefault) this.#securityChosen = true;
    // Encrypt goes off: the bytes kept here are uploaded. One change with it, as in between nothing would seem to hold
    // the message back (rule 12). Not a part that waits for room, nor one that failed: only #reconcile lets a part in (rule 10).
    const kept = new Map<string, Blob>();
    if (this.#state.encrypt && patch.encrypt === false) {
      for (const { key, local, blobId, status } of this.#state.attachments) {
        if (local && !blobId && status !== "error" && !this.#uploads.has(key) && !this.#queue.some((entry) => entry.key === key)) kept.set(key, local);
      }
    }
    const change = kept.size === 0 ? patch : { ...patch, attachments: this.#state.attachments.map((part) => (kept.has(part.key) ? { ...part, status: "uploading" as const } : part)) };
    if (byDefault && this.#version === 0) this.#set(change);
    else this.update(change);
    for (const [key, local] of kept) this.#upload(key, local);
    if (this.#keepsLocal()) {
      // Nothing has to be uploaded any more. Those waiting their turn keep their bytes here at once: waiting for a
      // slot, they would hold the message back behind uploads that no longer matter (rule 11).
      const queued = this.#queue;
      this.#queue = [];
      for (const { key, blob } of queued) this.#arrived(key, { local: blob, loaded: blob.size, size: blob.size, queued: undefined });
      // Their upload failed, but nothing has to be uploaded any more: they come in again like waiting files,
      // if there is room (rule 10). Counted again as they were, they could take the parts over the limit.
      for (const attachment of this.#state.attachments) {
        // One the server found too large would only be larger encrypted (rule 11).
        if (attachment.status !== "error" || attachment.error === "tooLarge") continue;
        const bytes = attachment.local ?? this.#retryBytes.get(attachment.key);
        if (bytes) this.#wait(attachment.key, bytes);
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

  /** Whether `id` is a stored version of this message, or the message that went out, while it may still look like a draft. */
  holds(id: Id): boolean {
    return this.#stored.has(id) || this.#inDrafts.has(id);
  }

  /** What went out and is in Drafts until it is moved; it stays there if that fails. */
  readonly #inDrafts = new Set<Id>();

  /** Whether leaving now would lose something: closing would be refused or would have to save first. */
  get unsaved(): boolean {
    if (this.#disposed) return false;
    if (this.#sending) return true;
    return this.#version > 0 && !this.#worthless() && (this.#state.dirty || this.unfinished(true) !== null);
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
      if (current !== this.#state.draftId) return []; // Another one by now.
      const held = this.#stored.get(current);
      const wanted = new Set(this.#parts().map((attachment) => attachment.key));
      const lacks = (keys: Set<string>) => [...keys].some((key) => wanted.has(key) && !held?.has(key));
      return [...this.#stored].flatMap(([id, keys]) => (id === current || lacks(keys) ? [] : [id]));
    };
    await this.#destroy(outdated).catch(() => {});
  }

  /** Destroys the stored versions that `pick` answers, asked again after a wait (rule 8). Fails when one is left. */
  async #destroy(pick: () => Id[]): Promise<void> {
    const { client, accountId } = this.#env;
    for (let tries = 1; ; tries++) {
      let ifInState: string | undefined;
      if (pick().some((id) => id === this.#reopened || this.#doubts.some(({ main }) => main === id))) {
        // Read before the look: one that goes out after it changes the mail (rule 9).
        const mail = await within(LOOK_TIMEOUT_MS, (signal) => client.call("Email/get", { accountId, ids: this.#reopened ? [this.#reopened] : [], properties: ["id", "mailboxIds", "keywords"] }, signal));
        ifInState = mail.state;
        // The reopened draft can be sent from elsewhere: the server's record tells, as it does not tell one put away.
        const { drafts } = this.#folders();
        if (drafts && mail.list.some((email) => !email.mailboxIds[drafts] && !email.keywords.$draft)) {
          const { list } = await within(LOOK_TIMEOUT_MS, (signal) => client.call("EmailSubmission/get", { accountId, ids: null, properties: ["id", "emailId"] }, signal));
          if (list.some(({ emailId }) => emailId === this.#reopened)) this.#stored.delete(this.#reopened!);
        }
        if (this.#doubts.length > 0) await this.#look();
      }
      const doomed = pick();
      if (doomed.length === 0) return;
      try {
        const response = await within(DESTROY_TIMEOUT_MS, (signal) => client.call("Email/set", { accountId, ...(ifInState ? { ifInState } : {}), destroy: doomed }, signal));
        const gone = (id: Id) => response.destroyed?.includes(id) || response.notDestroyed?.[id]?.type === "notFound";
        for (const id of doomed.filter(gone)) this.#stored.delete(id);
        this.#doubts = this.#doubts.filter(({ submitted }) => submitted.some(({ emailId }) => this.#stored.has(emailId)));
      } catch (error) {
        if (isStateMismatch(error) && tries < TRIES) continue;
        throw error;
      }
      if (doomed.some((id) => this.#stored.has(id))) throw new Error("a stored version is left");
      return;
    }
  }

  /**
   * The state of the server's record of what it sent, for the next submission
   * to ask for (rule 9). Settles the versions in doubt that it can. The folder
   * and keywords of an email prove nothing: other programs change them too.
   */
  async #look(): Promise<string> {
    const ask = (ids: Id[] | null) => within(LOOK_TIMEOUT_MS, (signal) => this.#env.client.call("EmailSubmission/get", { accountId: this.#env.accountId, ids, properties: ["id", "emailId"] }, signal));
    // Those in doubt now: one that comes meanwhile is for the next look.
    const settled = [...this.#doubts];
    const { state } = await ask([]);
    // Nothing went out since they were sent. They still can.
    if (settled.every(({ asked }) => asked === state)) return state;
    const record = await ask(null);
    const sent = new Set(record.list.map(({ emailId }) => emailId));
    for (const { main, submitted, content } of this.#doubts) {
      if (!submitted.some(({ emailId }) => sent.has(emailId))) continue;
      this.#untold = { id: main, content, failed: submitted.flatMap(({ emailId, to }) => (sent.has(emailId) ? [] : to)) };
      this.#stored.delete(main);
      this.#moveToSent(main);
    }
    // The server refuses the others from now on.
    this.#doubts = this.#doubts.filter((doubt) => !settled.includes(doubt) || doubt.asked === record.state);
    return record.state;
  }

  #folders(): SentFolders {
    return { drafts: this.#env.mailbox("drafts"), sent: this.#env.mailbox("sent") };
  }

  /** Moves what went out to Sent, if the server did not; the drafts of the message stay reserved until then (`settled`), and for good if it fails. */
  #moveToSent(id: Id): void {
    this.#inDrafts.add(id);
    const moving = within(DESTROY_TIMEOUT_MS, (signal) => moveToSent(this.#env.client, this.#env.accountId, id, () => this.#folders(), signal, this.#env.refreshFolders))
      .then(
        () => void this.#inDrafts.delete(id),
        () => {
          this.#env.onNotMoved?.();
          // It stays in Drafts, and held, while the page does: opened, it would be sent again.
          return new Promise<never>(() => {});
        },
      )
      .then(() => this.#env.onSaved?.());
    this.#moving = Promise.all([this.#moving, moving]).then(() => {});
  }

  #moving: Promise<void> = Promise.resolve();

  /** Whether an earlier send turned out to have gone out: as the message is now, or before it was changed. */
  #earlierSend(): SendOutcome | null {
    const untold = this.#untold;
    this.#untold = null;
    if (!untold) return null;
    const failed = untold.failed.length > 0 ? { failed: untold.failed } : {};
    return untold.content === this.#content() ? { ok: true, emailId: untold.id, ...failed } : { ok: false, problem: "alreadySent", ...failed };
  }

  /** How the message is sent when it is to be signed or encrypted. */
  #protected(): ProtectedHooks | null {
    return this.#state.sign || this.#state.encrypt ? (this.#env.protected ?? null) : null;
  }

  /** What the person wrote and chose, to tell whether it changed. */
  #content(): string {
    const { identityId, subject, html, sign, encrypt, cryptoType } = this.#state;
    const { to, cc, bcc } = this.emailObject();
    const security = sign || encrypt ? [sign, encrypt, cryptoType] : [];
    return JSON.stringify([identityId, to, cc, bcc, subject, html, this.#parts().map((attachment) => attachment.key), security]);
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
    // The server would refuse it: the version stored before stays (rule 10). An encrypted draft is one upload.
    if (this.#tooLarge(this.#load(), true)) {
      this.#set({ saveStatus: "error", saveError: { type: "tooLarge" } });
      return false;
    }
    // Never a plain draft of an encrypted message (section 7.2).
    if (lacking || (this.#state.encrypt && !this.#env.protected)) {
      this.#set({ saveStatus: "error", saveError: { type: "serverFail" } });
      return false;
    }
    const version = this.#version;
    const keys = this.#storable();
    this.#set({ saveStatus: "saving" });
    try {
      const result = await (this.#state.encrypt ? this.#storing(PROTECTED_TIMEOUT_MS, keys, (signal) => this.#env.protected!.save(this, signal)) : this.#store(keys));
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

  #store(keys: Set<string>): Promise<Stored> {
    return this.#storing(SAVE_TIMEOUT_MS, keys, async () => {
      // Not given up: the answer, late as it is, tells which version it stored.
      const response = await this.#env.client.call("Email/set", { accountId: this.#env.accountId, create: { d1: this.emailObject() } });
      const created = response.created?.d1;
      return created ? { ok: true, draftId: created.id } : { ok: false, error: response.notCreated?.d1 ?? { type: "serverFail" } };
    });
  }

  /** Stores a version within `ms`. One that is stored later is one too many: it goes when the next one is stored. */
  async #storing(ms: number, keys: Set<string>, ask: (signal: AbortSignal) => Promise<Stored>): Promise<Stored> {
    let storing: Promise<Stored> | undefined;
    try {
      return await within(ms, (signal) => (storing = ask(signal)));
    } catch (error) {
      storing?.then(
        (late) => {
          if (!late.ok) return;
          this.#stored.set(late.draftId, keys);
          if (this.#sent || this.#discarded) return this.#destroy(() => [late.draftId]).catch(() => {});
          if (this.#state.draftId && !this.#state.dirty && !this.#disposed) return this.#sweep(this.#state.draftId);
        },
        () => {},
      );
      throw error;
    }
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

  /**
   * Why the message is not complete yet: something the composer shows would be
   * missing from it (rule 1). `draft`: for closing, when what counts is whether
   * the draft can be stored; signed only, it is stored as it is (rule 10).
   */
  unfinished(draft = false): Unfinished | null {
    const shown = shownCids(this.#state.html);
    const parts = this.#parts(shown);
    if (parts.some((attachment) => attachment.status === "uploading")) return "uploading";
    if (parts.some((attachment) => attachment.status === "error" && attachment.error !== "overTotal")) return "attachmentFailed";
    // Waiting for room: nothing to add again, something to remove.
    if (parts.some((attachment) => attachment.error === "overTotal")) return "tooLarge";
    const cids = new Set(inlineCids(parts));
    if (![...shown].every((cid) => cids.has(cid))) return "attachmentFailed";
    return this.#tooLarge(this.#load(shown), draft) ? "tooLarge" : null;
  }

  /** What goes out takes of the limits now (rule 10). */
  #load(shown = shownCids(this.#state.html)): Load {
    return loadOf(this.#state.attachments, shown, this.#held);
  }

  /**
   * How the message goes out: signed or encrypted, it is built here and
   * uploaded as one blob. A draft is, only when encrypted.
   */
  #protection(draft = false): Protection | null {
    const { sign, encrypt, cryptoType } = this.#state;
    if (!this.#env.protected || !(encrypt || (sign && !draft))) return null;
    return { encrypt, type: cryptoType };
  }

  /** Whether parts that take `load` are more than the server takes (rule 10): by themselves, or in the one blob of a protected message. */
  #tooLarge(load: Load, draft = false): boolean {
    if (load.bytes > this.maxAttachmentsBytes) return true;
    const protection = this.#protection(draft);
    if (!protection) return false;
    // The reopened draft held these parts, encrypted the same way, in one upload: the estimate does not refuse
    // them. Its check after the build refuses a draft that really grew too large. A draft is protected only encrypted.
    if (draft && load.held && protection.type === this.#heldAs) return false;
    return protectedSize(load.encoded, protection) > this.maxUploadBytes;
  }

  /**
   * The limit that holds the message back for sending (rule 10): that of the
   * message, or that of the one upload of a signed or encrypted message. A
   * waiting part says which; else what came in passes it.
   */
  passes(): "message" | "upload" | null {
    const shown = shownCids(this.#state.html);
    const waiting = this.#parts(shown).find((attachment) => attachment.error === "overTotal");
    // One that goes out is in the body: it waits for a limit.
    if (waiting) return waiting.waitsFor === "upload" ? "upload" : "message";
    const load = this.#load(shown);
    if (load.bytes > this.maxAttachmentsBytes) return "message";
    return this.#tooLarge(load) ? "upload" : null;
  }

  /**
   * What the parts add up to, told against the limit that matters (rule 10):
   * the one that holds the message back, else, signed or encrypted, the one
   * it is nearer to. `over` when something holds it back.
   */
  measure(): Measure {
    const { attachedBytes, protectedBytes, encrypt } = this.#state;
    const passes = this.passes();
    const sealed = protectedBytes !== null && (passes === "upload" || (passes === null && protectedBytes / this.maxUploadBytes >= attachedBytes / this.maxAttachmentsBytes));
    return sealed
      ? { total: protectedBytes, limit: this.maxUploadBytes, of: encrypt ? "encrypted" : "signed", over: passes !== null }
      : { total: attachedBytes, limit: this.maxAttachmentsBytes, of: "message", over: passes !== null };
  }

  /**
   * Whether the parts that failed and hold the message back were all refused
   * as too large (rule 11): adding them again would bring the same answer.
   * Only the parts that go out count, as in `unfinished`.
   */
  failedAsTooLarge(): boolean {
    const failed = this.#parts().filter((attachment) => attachment.status === "error" && attachment.error !== "overTotal");
    return failed.length > 0 && failed.every((attachment) => attachment.error === "tooLarge");
  }

  /** What goes out adds up to now (rule 10). */
  attachedBytes(shown = shownCids(this.#state.html)): number {
    return attachedBytes(this.#state.attachments, shown);
  }

  /**
   * Sends: the latest version is stored (unless the saved draft is already
   * current) and submitted, and on success the server moves it from Drafts to
   * Sent and removes `$draft`.
   */
  send(): Promise<SendOutcome> {
    this.#sending ??= this.#send()
      .catch((error: unknown): SendOutcome => ({ ok: false, error }))
      .then((outcome) => {
        this.#sending = null;
        if (outcome.ok && !this.#disposed && this.#content() !== this.#going) {
          // The message is sent, and what was changed since is not.
          this.#stored.delete(outcome.emailId);
          this.#set({ sending: false, draftId: null, saveStatus: "idle", savedAt: null });
          this.update({});
          this.#takeDefaultSecurity();
          this.#env.onSaved?.();
          return { ok: false, problem: "alreadySent", failed: outcome.failed };
        }
        if (outcome.ok) {
          this.#over(outcome.emailId);
          return outcome;
        }
        this.#set({ sending: false });
        this.#takeDefaultSecurity();
        // What could not go out and is stored nowhere is to be saved like any change.
        if (("setError" in outcome || "error" in outcome) && !this.#state.draftId) this.update({});
        else if (this.#state.dirty) this.#schedule();
        return outcome;
      });
    return this.#sending;
  }

  /** The message went out: no draft stays. */
  #over(emailId: Id): void {
    this.#sent = true;
    this.dispose();
    // Until they are gone they are not to be opened: they would be sent again.
    const destroying = (async () => {
      for (let tries = 1; ; tries++) {
        try {
          return await this.#destroy(() => [...this.#stored.keys()].filter((id) => id !== emailId));
        } catch (error) {
          this.#env.onSaved?.();
          // Refused: they stay, and so does the reservation, while the page does.
          if (!(error instanceof NetworkError || error instanceof TypeError)) return new Promise<never>(() => {});
          // Without an answer: tried again a little later, as long as the page is open.
          await new Promise((resolve) => setTimeout(resolve, Math.min(CLEANUP_PAUSE_MS * tries, CLEANUP_PAUSE_MAX_MS)));
        }
      }
    })().then(() => this.#env.onSaved?.());
    this.#cleanup = Promise.all([destroying, this.#moving]).then(() => {});
  }

  #cleanup: Promise<void> = Promise.resolve();

  /** Once the drafts of a message that went out are gone, or could not be: until then they are not to be opened. */
  get settled(): Promise<void> {
    return this.#cleanup;
  }

  #takeDefaultSecurity(): void {
    const patch = this.#defaultSecurity;
    this.#defaultSecurity = null;
    if (patch) this.setSecurity(patch, true);
  }

  async #send(): Promise<SendOutcome> {
    this.#cancelTimer();
    this.#set({ sending: true });
    if (this.#saving) await this.#saving.catch(() => {});
    if (this.#lacking()) await this.#prepare();
    for (let tries = 0; tries < TRIES; tries++) {
      const outcome = await this.#attempt();
      if (outcome) return outcome;
    }
    return { ok: false, setError: { type: "serverFail" } };
  }

  /** Sends it, or answers null when something else was sent first and it was not. */
  async #attempt(): Promise<SendOutcome | null> {
    let asked: string;
    try {
      asked = await this.#look();
    } catch (error) {
      return this.#notSent(error);
    }
    this.#going = this.#content();
    const earlier = this.#earlierSend();
    if (earlier) return earlier;
    // From here to the first request nothing waits (rule 8).
    if (this.#disposed) throw new Error("the message is over");
    const problem = this.problem();
    if (problem) return { ok: false, problem };
    const hooks = this.#protected();
    if (hooks) return this.#attemptProtected(hooks, asked);
    const { accountId, client } = this.#env;
    const version = this.#version;
    const keys = this.#storable();
    const identity = this.identity()!;
    // What the server is asked to do once it sent it: without a Sent folder, no move.
    const patch = sentPatch(this.#folders());
    let id = this.#state.draftId;
    if (!id || this.#state.dirty || id === this.#reopened) {
      let stored: Stored;
      try {
        stored = await this.#store(keys);
      } catch (error) {
        return this.#notSent(error);
      }
      if (!stored.ok) return { ok: false, setError: stored.error };
      id = stored.draftId;
      // The fields can change while the message is on its way.
      this.#saved(id, version, keys);
      if (this.#disposed) throw new Error("the message is over");
      // Encrypt was turned on meanwhile: not in the clear.
      if (this.#protected()) return null;
    }
    const batch = client.batch();
    const submit = batch.call("EmailSubmission/set", {
      accountId,
      ifInState: asked,
      create: { s1: { identityId: identity.id, emailId: id } },
      onSuccessUpdateEmail: { "#s1": patch },
    });
    try {
      const result = await within(SEND_TIMEOUT_MS, (signal) => batch.send(signal));
      const submission = result.get(submit);
      if (submission.created?.s1) {
        this.#doubts = this.#doubts.filter(({ main }) => main !== id);
        if (!(id in (result.implicit(submit, "Email/set")?.updated ?? {})) || !moves(patch)) this.#moveToSent(id);
        return { ok: true, emailId: id };
      }
      const refused = submission.notCreated?.s1 ?? { type: "serverFail" };
      if (refused.properties?.includes("emailId")) {
        // The stored draft is gone, destroyed elsewhere: the message is stored nowhere now.
        this.#stored.delete(id);
        this.#set({ draftId: null });
      } else await this.#sweep(id); // Not sent, but stored.
      this.#env.onSaved?.();
      return { ok: false, setError: refused };
    } catch (error) {
      if (isStateMismatch(error)) return null;
      const outcome = await this.#unanswered({ main: id, submitted: [{ emailId: id, to: [] }], asked, content: this.#going }, error);
      if (!outcome.ok) void this.#sweep(id); // It holds everything.
      return outcome;
    }
  }

  /** The outcome of a send that may have gone out all the same (rule 9). */
  async #unanswered(doubt: Doubt, error: unknown): Promise<SendOutcome> {
    this.#doubts.push(doubt);
    await this.#look().catch(() => {});
    return this.#earlierSend() ?? this.#notSent(error);
  }

  async #attemptProtected(hooks: ProtectedHooks, asked: string): Promise<SendOutcome | null> {
    const { encrypt } = this.#state;
    const content = this.#going;
    const doubt = (imported: Imported): Doubt => {
      // They are in Drafts.
      for (const id of [imported.main, ...imported.submitted.map(({ emailId }) => emailId)]) this.#stored.set(id, new Set());
      return { ...imported, asked, content };
    };
    let sending: ReturnType<ProtectedHooks["send"]> | undefined;
    let outcome: Awaited<ReturnType<ProtectedHooks["send"]>>;
    try {
      outcome = await within(PROTECTED_TIMEOUT_MS, (signal) => (sending = hooks.send(this, signal, asked).catch((error: unknown) => ({ ok: false as const, error }))));
    } catch (error) {
      // Its answer, late as it is, tells whether it went out.
      void sending?.then((late) => {
        if (late.ok) this.#untold = { id: late.emailId, content, failed: late.failed ?? [] };
        else if ("imported" in late) this.#doubts.push(doubt(late.imported));
      });
      throw error;
    }
    if (outcome.ok || !("error" in outcome)) return outcome;
    if ("imported" in outcome) return this.#unanswered(doubt(outcome.imported), outcome.error);
    // Something else was sent first, or Encrypt was turned on: not in the clear.
    if (isStateMismatch(outcome.error) || (!encrypt && this.#state.encrypt)) return null;
    return this.#notSent(outcome.error);
  }

  /** The outcome of a send that failed before the message could go out: the request that got no answer was another one. */
  #notSent(error: unknown): SendOutcome {
    if (this.#doubts.length > 0 || (error instanceof ProblemError && error.status < 500)) return { ok: false, error };
    return { ok: false, setError: { type: "serverFail" } };
  }

  /** Deletes the saved copy, if there is one, and stops everything. A message that went out stays sent: the answer tells. */
  async discard(): Promise<{ sent: boolean; /** Whom it did not go out to. */ failed?: string[] }> {
    this.#discarded = true;
    this.dispose(); // First: no other save starts now.
    if (this.#sending) await this.#sending;
    if (this.#saving) await this.#saving.catch(() => {});
    if (this.#sent) return { sent: true };
    // The list catches up also when only some of them are gone.
    if (this.#stored.size > 0) await this.#destroy(() => [...this.#stored.keys()]).finally(() => this.#env.onSaved?.());
    return this.#untold ? { sent: true, failed: this.#untold.failed } : { sent: false };
  }

  /** Saves pending changes and closes, or says why the composer has to stay open (rule 2). */
  close(): Promise<CloseOutcome> {
    return this.closeWhile(() => true, true);
  }

  /** Closes unless `wanted` stops being true meanwhile, or there is something to tell and nobody is told. */
  async closeWhile(wanted: () => boolean, tells = false): Promise<CloseOutcome> {
    let looked = false;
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
      // It may have gone out (rule 9). Closing does not depend on the answer.
      if (this.#doubts.length > 0 && !looked) {
        looked = true;
        await this.#look().catch(() => {});
        continue;
      }
      if (!wanted()) return { ok: false, problem: null };
      if (this.#untold) {
        if (!tells) return { ok: false, problem: null };
        const { failed } = this.#untold;
        const earlier = this.#earlierSend()!;
        if (!earlier.ok) return { ok: false, problem: "alreadySent", failed };
        this.#over(earlier.emailId);
        return { ok: true, sent: true, untold: true, failed };
      }
      if (this.#version === 0 || this.#disposed || this.#worthless()) break;
      // Checked even when nothing is left to save: a draft saved while a part was missing is stored without it.
      const unfinished = this.unfinished(true);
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

  get maxAttachmentsBytes(): number {
    return this.#env.maxAttachmentsBytes ?? DEFAULT_MAX_ATTACHMENTS;
  }

  /**
   * Adds files and uploads them. Inline images get a Content-ID and a local
   * preview URL for the editor. A file over the limit of one upload fails; one
   * that does not fit under the limit of the message waits, listed, as a file
   * (rule 10). Returns the new entries.
   */
  addFiles(files: { blob: Blob; name: string; type: string }[], inline = false): DraftAttachment[] {
    const keep = this.#keepsLocal();
    // Decided here, in order, for the editor to put the images that fit into the body at once.
    let held = this.#load();
    const added = files.map(({ blob, name, type }): DraftAttachment => {
      const tooLarge = blob.size > this.maxUploadBytes;
      // What the draft holds decides (rule 10): signed only, it is stored unsigned.
      const fits = !tooLarge && !this.#tooLarge(withPart(held, blob.size, name), true);
      if (fits) held = withPart(held, blob.size, name);
      const base = { key: nextKey(), name, type: type || "application/octet-stream", size: blob.size, loaded: 0 };
      if (!fits) return { ...base, status: "error", inline: false, error: tooLarge ? "tooLarge" : "overTotal" };
      const image = inline ? { cid: newContentId(), previewUrl: typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : undefined } : {};
      return keep ? { ...base, status: "ready", loaded: blob.size, inline, local: blob, ...image } : { ...base, status: "uploading", inline, ...image };
    });
    added.forEach((attachment, index) => {
      if (attachment.error === "overTotal") this.#waiting.set(attachment.key, files[index]!.blob);
    });
    // Decided above. The editor puts the images into the body right after: deciding again before that would
    // give their room away. Nothing waiting can fit now that did not before, so only the total changes.
    this.#deciding = true;
    try {
      this.#set({ attachments: [...this.#state.attachments, ...added] });
    } finally {
      this.#deciding = false;
    }
    added.forEach((attachment, index) => {
      if (attachment.status === "uploading") this.#upload(attachment.key, files[index]!.blob);
    });
    this.#recount();
    if (added.length > 0) this.update({});
    return added;
  }

  /**
   * Adds attachments whose bytes are still being fetched (forwarding, or
   * reopening a draft): listed at once, uploaded when `bytes` resolves. They
   * come in like waiting files, in their order (rule 10). `heldEncrypted`:
   * they are the parts of the reopened draft, which held them all, encrypted
   * with that type, in one upload.
   */
  addPending(
    entries: {
      name: string;
      type: string;
      size: number;
      inline?: boolean;
      cid?: string;
      previewUrl?: string;
      bytes: Promise<Blob>;
      /** Its bytes could not be had: listed as failed, it does not count. */
      failed?: boolean;
      /** Gives up the download of `bytes`: called once the part is removed or the composer is gone before they came. */
      cancel?: () => void;
    }[],
    heldEncrypted?: KeyType,
  ): void {
    const added = entries.map((entry): DraftAttachment => {
      const error = entry.failed ? "failed" : entry.size > this.maxUploadBytes ? "tooLarge" : "overTotal";
      // A waiting image stays in the body: removing its part takes it out (rule 3).
      return { key: nextKey(), name: entry.name, type: entry.type, size: entry.size, status: "error", error, loaded: 0, inline: Boolean(entry.inline), cid: entry.cid, previewUrl: entry.previewUrl };
    });
    added.forEach((attachment, index) => {
      const { bytes, cancel } = entries[index]!;
      // Fetched already, whether or not the part comes in.
      bytes.catch(() => {});
      if (cancel) {
        this.#downloads.set(attachment.key, cancel);
        const settled = () => this.#downloads.delete(attachment.key);
        bytes.then(settled, settled);
      }
      if (attachment.error === "overTotal") this.#waiting.set(attachment.key, bytes);
      // Before anything else hears of them (#carry listens later): the size of the bytes decides from now on.
      bytes.then(
        (blob) => this.#sized(attachment.key, blob),
        () => {
          // One that came in fails in #carry; one refused for its size stays refused.
          if (this.#waiting.get(attachment.key) !== bytes) return;
          this.#waiting.delete(attachment.key);
          this.#failed(attachment.key, "failed");
        },
      );
    });
    const stored = this.#stored.get(this.#state.draftId ?? "");
    for (const attachment of added) stored?.add(attachment.key);
    if (heldEncrypted) {
      this.#heldAs = heldEncrypted;
      for (const attachment of added) this.#held.add(attachment.key);
    }
    // Listed, and let in as far as there is room.
    this.#set({ attachments: [...this.#state.attachments, ...added] });
  }

  /**
   * The bytes of a carried part are here. From now on its size is theirs, for
   * the limit of the message and for the limit of one upload (rule 10),
   * whether it waits, came in or was refused for the size it said.
   */
  #sized(key: string, blob: Blob) {
    // Removed meanwhile. It cannot have been uploaded yet: its upload starts after this.
    const part = this.#state.attachments.find((candidate) => candidate.key === key);
    if (!part) return;
    const refused = part.error === "tooLarge";
    if (blob.size > this.maxUploadBytes) {
      this.#waiting.delete(key);
      return this.#patchAttachment(key, { size: blob.size, status: "error", error: "tooLarge" });
    }
    // A waiting part keeps its promise, which is resolved now; one refused for the size it said waits from now on.
    if (refused) this.#waiting.set(key, blob);
    this.#patchAttachment(key, refused ? { size: blob.size, error: "overTotal" } : { size: blob.size });
  }

  /**
   * Rule 10 in one place, run by `#set` after every change of what goes out:
   * the waiting parts that go out and fit come in, in the order they were
   * added, and the total is kept in the state. A part that came in stays in.
   */
  #reconcile() {
    this.#deciding = true;
    try {
      const shown = shownCids(this.#state.html);
      let held = loadOf(this.#state.attachments, shown, this.#held);
      for (const attachment of this.#state.attachments) {
        const bytes = this.#waiting.get(attachment.key);
        if (!bytes) continue;
        // An image out of the body does not go out: it waits until it is back.
        if (attachment.inline && !shown.has(attachment.cid ?? "")) continue;
        const after = withPart(held, attachment.size, attachment.name, this.#held.has(attachment.key));
        if (this.#tooLarge(after, true)) continue;
        held = after;
        this.#waiting.delete(attachment.key);
        this.#patchAttachment(attachment.key, { status: "uploading", error: undefined });
        this.#carry(attachment.key, bytes);
      }
      this.#recount(shown);
    } finally {
      this.#deciding = false;
    }
  }

  /** While rule 10 is being decided: the changes it makes do not decide it again. */
  #deciding = false;

  #recount(shown = shownCids(this.#state.html)) {
    const load = loadOf(this.#state.attachments, shown, this.#held);
    // Each waiting part waits for the limit it would pass after the parts that came in, as the draft holds them;
    // an image out of the body that would fit waits only to be back.
    const waitsFor = (attachment: DraftAttachment): DraftAttachment["waitsFor"] => {
      if (attachment.error !== "overTotal") return attachment.waitsFor;
      const after = withPart(load, attachment.size, attachment.name, this.#held.has(attachment.key));
      if (after.bytes > this.maxAttachmentsBytes) return "message";
      if (this.#tooLarge(after, true)) return "upload";
      return attachment.inline && !shown.has(attachment.cid ?? "") ? "body" : "message";
    };
    if (this.#state.attachments.some((attachment) => waitsFor(attachment) !== attachment.waitsFor)) {
      this.#quietly(this.#state.attachments.map((attachment) => (waitsFor(attachment) === attachment.waitsFor ? attachment : { ...attachment, waitsFor: waitsFor(attachment) })));
    }
    const parts = this.#state.attachments;
    const protection = this.#protection();
    const sealed = protection ? protectedSize(load.encoded, protection) : null;
    const waiting = parts.filter((attachment) => attachment.error === "overTotal" && (!attachment.inline || shown.has(attachment.cid ?? ""))).length;
    if (load.bytes !== this.#state.attachedBytes || sealed !== this.#state.protectedBytes || waiting !== this.#state.waiting) this.#set({ attachedBytes: load.bytes, protectedBytes: sealed, waiting });
  }

  /** Uploads a part that came in once its bytes are here, or keeps them here for an encrypted message. */
  #carry(key: string, bytes: Blob | Promise<Blob>) {
    const deliver = (blob: Blob) => {
      // Removed meanwhile, or refused once its bytes showed its size.
      if (this.#disposed || this.#state.attachments.find((candidate) => candidate.key === key)?.status !== "uploading") return;
      // Encrypt may have changed since: where the bytes go is decided now.
      if (this.#keepsLocal()) this.#arrived(key, { local: blob, loaded: blob.size, size: blob.size });
      else this.#upload(key, blob);
    };
    if (bytes instanceof Blob) return deliver(bytes);
    bytes.then(deliver, () => this.#failed(key, "failed"));
  }

  /** A part that failed no longer counts: its room may let a waiting one in. With its bytes, it can be tried again. */
  #failed(key: string, error: "tooLarge" | "failed", bytes?: Blob) {
    if (bytes && error === "failed" && this.#state.attachments.some((attachment) => attachment.key === key)) this.#retryBytes.set(key, bytes);
    this.#patchAttachment(key, { status: "error", error, retry: this.#retryBytes.has(key) || undefined });
  }

  /** Tries a part whose upload failed again: it comes in like a waiting part, when there is room (rules 10, 11). */
  retryAttachment(key: string): void {
    // Only a part that failed has its bytes kept for this.
    const bytes = this.#retryBytes.get(key);
    if (bytes) this.#wait(key, bytes);
  }

  /** A part that failed waits again, with its bytes, to come in when there is room (rule 10). Nothing more to try again. */
  #wait(key: string, bytes: Blob) {
    this.#retryBytes.delete(key);
    this.#waiting.set(key, bytes);
    this.#patchAttachment(key, { error: "overTotal", retry: undefined, loaded: 0 });
  }

  /** Encrypted messages carry their attachments inside, so the bytes stay here. */
  #keepsLocal(): boolean {
    return this.#state.encrypt && Boolean(this.#env.protected);
  }

  /** An attachment is ready. A save made before lacks it, unless nothing was changed yet (rule 4). */
  #arrived(key: string, patch: Partial<DraftAttachment>) {
    // Removed meanwhile: what comes for it is no change.
    if (!this.#state.attachments.some((attachment) => attachment.key === key)) return;
    this.#patchAttachment(key, { ...patch, status: "ready" });
    if (this.#version > 0) this.update({});
  }

  #patchAttachment(key: string, patch: Partial<DraftAttachment>) {
    if (!this.#state.attachments.some((attachment) => attachment.key === key)) return; // removed meanwhile
    this.#set({ attachments: this.#state.attachments.map((attachment) => (attachment.key === key ? { ...attachment, ...patch } : attachment)) });
  }

  /**
   * How far an upload got, shown at most every PROGRESS_MS (rule 11). It changes nothing that goes out, so
   * rule 10 is not decided again for it.
   */
  #progress(key: string, loaded: number) {
    if (this.#disposed) return;
    this.#loaded.set(key, loaded);
    if (this.#progressTimer !== null) return;
    this.#progressTimer = this.#timers.setTimeout(() => {
      this.#progressTimer = null;
      const loaded = this.#loaded;
      this.#loaded = new Map();
      this.#quietly(this.#state.attachments.map((attachment) => (loaded.has(attachment.key) ? { ...attachment, loaded: loaded.get(attachment.key)! } : attachment)));
    }, PROGRESS_MS);
  }

  /** A change of the parts that changes nothing that goes out: rule 10 is not decided again for it. */
  #quietly(attachments: DraftAttachment[]) {
    if (this.#disposed) return;
    this.#state = { ...this.#state, attachments };
    if (!this.#deciding) this.#notify();
  }

  get uploadSlots(): number {
    return Math.max(1, Math.min(this.#env.maxConcurrentUploads ?? MAX_PARALLEL_UPLOADS, MAX_PARALLEL_UPLOADS));
  }

  /** Puts an upload in line; it starts as soon as a slot is free (rule 11). */
  #upload(key: string, blob: Blob): void {
    if (this.#disposed) return;
    this.#queue.push({ key, blob });
    this.#pump();
  }

  /** Starts the uploads in line while there are free slots, in their order, and shows which ones wait. */
  #pump() {
    while (!this.#disposed && this.#uploads.size < this.uploadSlots && this.#queue.length > 0) {
      // One removed while it waited its turn left the line then.
      const { key, blob } = this.#queue.shift()!;
      // None waits while Encrypt is on: turning it on kept their bytes here (setSecurity).
      void this.#transfer(key, blob);
    }
    const queued = new Set(this.#queue.map((entry) => entry.key));
    if (this.#state.attachments.some((attachment) => Boolean(attachment.queued) !== queued.has(attachment.key))) {
      this.#quietly(this.#state.attachments.map((attachment) => (Boolean(attachment.queued) === queued.has(attachment.key) ? attachment : { ...attachment, queued: queued.has(attachment.key) || undefined })));
    }
  }

  /**
   * One upload, given up when it sends nothing and gets no answer for
   * UPLOAD_IDLE_MS (rule 11). It ends once, by its answer or by its time
   * limit, whichever comes first: the time limit does not wait for the
   * transport to give up, which may never happen.
   */
  async #transfer(key: string, blob: Blob): Promise<void> {
    const controller = new AbortController();
    this.#uploads.set(key, controller);
    const attachment = this.#state.attachments.find((candidate) => candidate.key === key);
    let ended = false;
    let idle: unknown = null;
    /** Its time limit, its progress and its slot go; false if it had ended already. */
    const end = (): boolean => {
      if (ended) return false;
      ended = true;
      this.#timers.clearTimeout(idle);
      this.#loaded.delete(key);
      // With no other progress to show, nothing is left to wait for.
      if (this.#loaded.size === 0 && this.#progressTimer !== null) {
        this.#timers.clearTimeout(this.#progressTimer);
        this.#progressTimer = null;
      }
      this.#uploads.delete(key);
      return true;
    };
    const wait = () => {
      if (idle !== null) this.#timers.clearTimeout(idle);
      // It cannot fire once the upload ended: end() lets it go.
      idle = this.#timers.setTimeout(() => {
        controller.abort();
        end();
        this.#unsent(key, blob, "failed");
        this.#pump();
      }, UPLOAD_IDLE_MS);
    };
    wait();
    let outcome: () => void;
    try {
      const answer = await this.#env.client.upload(blob, attachment?.type ?? blob.type, {
        signal: controller.signal,
        onProgress: (loaded) => {
          if (ended) return;
          wait();
          this.#progress(key, loaded);
        },
      });
      outcome = () => this.#arrived(key, { blobId: answer.blobId, loaded: blob.size, size: answer.size || blob.size });
    } catch (error) {
      outcome = () => this.#unsent(key, blob, error instanceof ProblemError && error.status === 413 ? "tooLarge" : "failed");
    }
    // Its time limit ended it already: the part failed then, and what comes now is too late.
    if (!end()) return;
    outcome();
    this.#pump();
  }

  /**
   * An upload that did not get through, by its time limit or by an error. In
   * one place, whatever ended it: with Encrypt on meanwhile, the bytes kept
   * here are enough, unless the server found them too large; else the part
   * fails (rules 10, 11).
   */
  #unsent(key: string, blob: Blob, error: "tooLarge" | "failed") {
    // The composer is gone: nothing is kept for it.
    if (this.#disposed) return;
    if (error === "failed" && this.#keepsLocal()) this.#arrived(key, { local: blob, loaded: blob.size, size: blob.size });
    else this.#failed(key, error, blob);
  }

  removeAttachment(key: string): void {
    this.#uploads.get(key)?.abort();
    this.#downloads.get(key)?.();
    this.#downloads.delete(key);
    const attachment = this.#state.attachments.find((candidate) => candidate.key === key);
    if (attachment?.previewUrl && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(attachment.previewUrl);
    // Its bytes are let go of (a forwarded part's are in memory) before the parts change.
    this.#waiting.delete(key);
    this.#retryBytes.delete(key);
    this.#queue = this.#queue.filter((entry) => entry.key !== key);
    this.#set({ attachments: this.#state.attachments.filter((candidate) => candidate.key !== key) });
    this.update({});
  }

  dispose(): void {
    this.#cancelTimer();
    for (const upload of this.#uploads.values()) upload.abort();
    for (const cancel of this.#downloads.values()) cancel();
    this.#downloads.clear();
    // The bytes of waiting parts (a forwarded part's are in memory) are let go of with the composer.
    this.#waiting.clear();
    this.#retryBytes.clear();
    this.#queue = [];
    if (this.#progressTimer !== null) this.#timers.clearTimeout(this.#progressTimer);
    this.#disposed = true;
  }

  /** Frees local preview URLs once the composer is gone. */
  releasePreviews(): void {
    for (const attachment of this.#state.attachments) {
      if (attachment.previewUrl && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(attachment.previewUrl);
    }
  }
}
