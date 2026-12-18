import { ProblemError } from "@rustpost/jmap-client";
import { fieldErrors } from "../api/http.ts";
import { ATTACHMENT_LIMITS, type AttachmentPolicy, type UpdateAttachmentPolicy } from "../api/attachments.ts";
import { applyChanges, changesOf, sameDraft, toDraft, toUpdate, type Draft } from "./draft.ts";

/**
 * The state and decisions of a domain's "Blocked attachments" form, without
 * UI or real I/O (rustmail/CLAUDE.md, "Code that can go wrong by timing").
 * The form renders `getState()` and calls the actions; requests go through
 * `AttachmentsIo`, time through `Clock`.
 *
 * Rules:
 *
 * 1. One domain at a time. What is shown, and every request sent, is about
 *    the domain last opened. An answer to a request sent for another domain,
 *    or before `stop()`, is dropped; a draft is never sent to another domain.
 * 2. One request at a time. While a save waits, no read and no other save is
 *    sent, and the draft does not change; a save asked for meanwhile is
 *    refused without a request. A read is not sent while another waits. Only
 *    a draft with unsaved edits is saved.
 * 3. A save is a compare-and-set on what the administrator edited: it sends
 *    as `expectedRevision` the revision of the policy the draft was made
 *    from (`base`). A newer policy read while the draft has unsaved edits
 *    does not move `base`, so the save is refused (409) instead of
 *    overwriting a change the administrator has not seen.
 * 4. Unsaved edits are never dropped behind the administrator's back. A read
 *    replaces the draft only while it has no unsaved edits. A 409
 *    `attachments.changed` is not yet a conflict: the edits stay in the form,
 *    frozen (`checking`), while the policy is read again. If the read names
 *    one of this page's unanswered saves (rule 10), the change since the
 *    edits' base was ours, and the edits stay on top of it. Otherwise it is
 *    a conflict, whatever the content (another administrator may have saved
 *    the same): the form shows the policy saved now, and the edits stay
 *    offered until the administrator reapplies or discards them, the only
 *    ways a conflict ends; until then no save is sent, so a second 409
 *    cannot replace them. They are reapplied as changes (what was turned on
 *    or off, added, removed), on top of what the form shows. If that read
 *    fails, the edits are unfrozen on their old base: the next save gets a
 *    409 and is checked again.
 * 5. What is shown never goes back in time: a read on its way when a save
 *    starts is cancelled, and its answer dropped, because it predates the
 *    save. Once the save ends without a policy of its own, it is sent again.
 * 6. A failure is not a fact about the policy: it never changes the saved
 *    policy or the draft. After a failed save whose outcome is unknown (no
 *    answer, time limit, server error), and after a 409, the policy is read
 *    again. The failure says the outcome is unknown until it is known: the
 *    save landed when a read names its `saveId` (rule 10); it can never land
 *    once a read shows a revision past its `expectedRevision` with another
 *    `saveId` (compare-and-set). A read still at its `expectedRevision`
 *    leaves it unknown: the request may still land. A read that shows
 *    exactly the draft makes it the base, but confirms nothing. A save's
 *    failure is about the edits it was sent with: it is not shown while
 *    another save waits, after an edit, or once those edits are saved. A
 *    successful read or save clears a read's failure.
 * 7. Every request ends: each has a time limit, and `stop()` or opening
 *    another domain cancels every pending request and timer. After `stop()`
 *    nothing changes and nothing is sent until `open()`.
 * 8. A 422 names the field: an invalid extension or too many go under the
 *    list; anything else is said for the whole form.
 * 9. A draft without unsaved edits shows the latest saved policy: when edits
 *    are undone, or a read adopts them, the draft and `base` move to the
 *    policy read last.
 * 10. Each save the server holds is confirmed once (`confirmed` counts up),
 *    and only a save: by its own answer, or by a read whose `saveId` is that
 *    of one of this page's unanswered saves (each sent with a new id, no
 *    definite answer yet: an answer lost, a server error, a time limit, a
 *    cancel). Content never confirms: another administrator may have saved
 *    the same. Such a read moves `base` to that policy and keeps the edits
 *    made since on top of it. An unanswered save is forgotten once it gets
 *    a definite answer, a read confirms it or shows it can never land
 *    (rule 6), a later save succeeds, or another domain opens.
 * 11. The administrator is told what became of the latest save, the one
 *    whose edits the form holds. "Saved" (`confirmed` counts up) only when
 *    a save of this page put exactly those edits in; an earlier lost save
 *    that a read confirms just becomes the base. Otherwise, once the latest save
 *    has ended, the form says it is not stored: a conflict, a failure, or
 *    after a 409 explained by an earlier lost save of this page, "not
 *    stored" with its edits kept to save again; or that its outcome is
 *    still unknown. A read showing another save past it can't tell whether
 *    it never landed or landed and was replaced: what is stored now
 *    doesn't have its edits.
 */

export interface AttachmentsIo {
  get: (domain: string, signal: AbortSignal) => Promise<AttachmentPolicy>;
  update: (domain: string, body: UpdateAttachmentPolicy, signal: AbortSignal) => Promise<AttachmentPolicy>;
}

export interface Clock {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export const realClock: Clock = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The time limit of every request, in ms. */
export const REQUEST_MS = 30_000;

/** A request that hit its time limit. */
export class RequestTimeout extends Error {
  constructor() {
    super("The request took too long");
    this.name = "RequestTimeout";
  }
}

/** Why a save failed. */
export interface SaveFailure {
  error: unknown;
  /** A problem with the list (rule 8): the code, and the extension it names, if any. */
  list: { code: string; extension: string | null } | null;
  /** Something to say for the whole form. */
  form: boolean;
  /** No answer or a server error: the edits may be saved, until a read tells (rule 6). */
  unknown: boolean;
  /** A read showed the edits are not in what is stored now (rules 6 and 11). */
  notStored: boolean;
  /** The save this failure is about, when it was sent. */
  saveId: string | null;
}

/** A new save id: 32 hex characters, random (works outside secure contexts too). */
export function randomSaveId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A save sent without a definite answer yet (rule 10). */
interface Unanswered {
  saveId: string;
  expectedRevision: number;
}

export interface Conflict {
  /** The save that got the 409, when it was sent. */
  saveId?: string;
  /** The policy the administrator's edits were made from. */
  from: AttachmentPolicy;
  /** The draft that got the 409. */
  mine: Draft;
}

export interface AttachmentsState {
  domain: string | null;
  /** The policy as the server last told it. */
  saved: AttachmentPolicy | null;
  /** The policy the draft was made from (rule 3). */
  base: AttachmentPolicy | null;
  /** What the form shows; null until a policy is read. */
  draft: Draft | null;
  loading: boolean;
  /** The last read failed. */
  loadError: unknown;
  saving: boolean;
  saveFailure: SaveFailure | null;
  /** Edits a save of another administrator made stale (rule 4). */
  conflict: Conflict | null;
  /** Edits that got a 409, frozen in the form while the read that decides it waits (rule 4). */
  checking: Conflict | null;
  /** How many saves were confirmed (rule 10). */
  confirmed: number;
}

export type SaveOutcome = "saved" | "conflict" | "invalid" | "failed" | "refused" | "stale";

/** The draft has edits that are not saved. */
export function isDirty(state: AttachmentsState): boolean {
  return Boolean(state.draft && state.base && !sameDraft(state.draft, toDraft(state.base)));
}

/** A failed save may have been carried out: no answer, or a server error. */
export function outcomeUnknown(failure: unknown): boolean {
  return !(failure instanceof ProblemError) || failure.status >= 500;
}

function empty(domain: string | null): AttachmentsState {
  return {
    domain,
    saved: null,
    base: null,
    draft: null,
    loading: false,
    loadError: null,
    saving: false,
    saveFailure: null,
    conflict: null,
    checking: null,
    confirmed: 0,
  };
}

interface Pending {
  controller: AbortController;
  timer: unknown;
  /** Rejects when the time limit passes or the request is cancelled, whether or not the I/O honours the abort. */
  expired: Promise<never>;
  cancel: () => void;
}

export class AttachmentsController {
  #io: AttachmentsIo;
  #clock: Clock;
  #state: AttachmentsState = empty(null);
  #listeners = new Set<() => void>();
  #stopped = true;
  #read: Pending | null = null;
  #save: Pending | null = null;
  /** Saves sent without a definite answer yet (rule 10): a read naming one confirms it. */
  #unknown: Unanswered[] = [];
  /** The edits of the latest save sent for this domain (rule 11). */
  #latest: Draft | null = null;
  #newSaveId: () => string;

  constructor(io: AttachmentsIo, clock: Clock = realClock, newSaveId: () => string = randomSaveId) {
    this.#io = io;
    this.#clock = clock;
    this.#newSaveId = newSaveId;
  }

  getState = (): AttachmentsState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /**
   * Shows this domain's policy; returns `stop`. Opening the same domain
   * again (React's development double mount) keeps the draft and reads
   * afresh; another domain starts empty (rule 1).
   */
  open = (domain: string): (() => void) => {
    this.#cancelAll();
    this.#stopped = false;
    const same = domain === this.#state.domain;
    // Another domain starts afresh (rule 1): coming back later, an old save of this page is no news to tell.
    // (`#latest` is only read with a save of this list, so it needs no reset.)
    if (!same) this.#unknown = [];
    this.#state = same ? { ...this.#state, loading: false, saving: false } : empty(domain);
    this.#notify();
    this.refresh();
    return this.stop;
  };

  /** Nothing is sent or shown any more; `open` resets what was on its way. */
  stop = (): void => {
    this.#stopped = true;
    this.#cancelAll();
  };

  /** Reads the policy, unless a read or a save is on its way. */
  refresh = (): void => {
    const domain = this.#state.domain;
    if (this.#stopped || this.#read || this.#save || domain === null) return;
    const pending = this.#begin();
    this.#read = pending;
    this.#set({ loading: true });
    this.#limit(pending, this.#io.get(domain, pending.controller.signal)).then(
      (policy) => {
        // Another domain, a stop or a save forgot this read (rules 1 and 5).
        if (this.#read !== pending) return;
        this.#read = null;
        this.#end(pending);
        this.#adopt(policy);
        this.#set({ loading: false, loadError: null });
      },
      (failure: unknown) => {
        if (this.#read !== pending) return;
        this.#read = null;
        this.#end(pending);
        // The read that was to decide a 409 failed: the edits are unfrozen on their old base (rule 4).
        this.#set({ loading: false, loadError: failure, checking: null });
      },
    );
  };

  /** Saves the draft (rules 2 and 3). */
  save = async (): Promise<SaveOutcome> => {
    const state = this.#state;
    const { domain, draft, base } = state;
    if (this.#stopped || this.#save || domain === null || !draft || !base || !isDirty(state) || state.conflict || state.checking) return "refused";
    if (!draft.useDefaults && draft.custom.length > ATTACHMENT_LIMITS.maxExtensions) {
      this.#set({ saveFailure: { error: null, list: { code: "value.range", extension: null }, form: false, unknown: false, notStored: false, saveId: null } });
      return "invalid";
    }
    // Its answer would predate the save (rule 5).
    const cancelledRead = this.#read !== null;
    if (this.#read) this.#end(this.#read, true);
    this.#read = null;
    const pending = this.#begin();
    this.#save = pending;
    const body = toUpdate(draft, base.revision, this.#newSaveId());
    // Sent: a read naming it confirms it (rule 10).
    this.#unknown = [...this.#unknown, { saveId: body.saveId, expectedRevision: body.expectedRevision }];
    this.#latest = draft;
    this.#set({ saving: true, loading: false, saveFailure: null });
    let policy: AttachmentPolicy;
    try {
      policy = await this.#limit(pending, this.#io.update(domain, body, pending.controller.signal));
    } catch (failure) {
      if (this.#save !== pending) return "stale";
      this.#save = null;
      this.#end(pending);
      return this.#failed(failure, { from: base, mine: draft, saveId: body.saveId }, body, cancelledRead);
    }
    if (this.#save !== pending) return "stale";
    this.#save = null;
    this.#end(pending);
    // Stored: no earlier body can be stored after it (compare-and-set), so none is left to confirm.
    this.#unknown = [];
    // No conflict is open: a save is refused meanwhile (rule 4).
    this.#set({ saved: policy, base: policy, draft: toDraft(policy), saving: false, loadError: null, confirmed: this.#state.confirmed + 1 });
    return "saved";
  };

  setEnabled = (enabled: boolean) => this.#edit((draft) => ({ ...draft, enabled }));
  setUseDefaults = (useDefaults: boolean) => this.#edit((draft) => ({ ...draft, useDefaults }));
  setBlockEncrypted = (blockEncrypted: boolean) => this.#edit((draft) => ({ ...draft, blockEncrypted }));
  /** Adds extensions to the custom list (already checked by `parseExtensions`). */
  add = (extensions: string[]) =>
    this.#edit((draft) => ({ ...draft, custom: [...new Set([...draft.custom, ...extensions])].sort() }));
  remove = (extension: string) => this.#edit((draft) => ({ ...draft, custom: draft.custom.filter((candidate) => candidate !== extension) }));
  /** Copies the built-in list into the custom list. */
  resetToDefaults = () => {
    const defaults = this.#state.saved?.defaults;
    if (defaults) this.#edit((draft) => ({ ...draft, custom: [...defaults].sort() }));
  };

  /** Applies the edits that got a 409 on top of the form (rule 4). */
  reapply = (): void => {
    const { conflict, draft, saved } = this.#state;
    // No conflict is open while a save waits or a 409 is checked (rule 4); after stop `#set` changes nothing.
    // A conflict comes with the read that decided it, so there is a draft and a saved policy.
    if (!conflict) return;
    this.#set({ draft: applyChanges(draft!, changesOf(conflict.from, conflict.mine), saved!.defaults), conflict: null });
  };

  /** Drops the edits that got a 409 (rule 4). */
  discard = (): void => {
    this.#set({ conflict: null });
  };

  #edit(change: (draft: Draft) => Draft): void {
    const { draft } = this.#state;
    // Rule 2: the draft being saved stays as it was sent; rule 4: so do the edits a 409 is checked for.
    if (this.#save || this.#state.checking || !draft) return;
    this.#set({ draft: change(draft), saveFailure: null });
  }

  /** A policy read from the server for the current domain (rules 3, 4, 6, 9 and 10). */
  #adopt(policy: AttachmentPolicy): void {
    const state = this.#state;
    const { draft, checking, saveFailure } = state;
    const fresh = toDraft(policy);
    // Rule 10: only a read naming one of this page's unanswered saves confirms it; content never does.
    const mine = this.#unknown.some((sent) => sent.saveId === policy.saveId);
    // Rule 11: "saved" only when this page's save put exactly the latest save's edits in; else it just becomes the base.
    const told = mine && this.#latest !== null && sameDraft(this.#latest, fresh);
    // Rule 6: the read settles the save it names, and those that can never land past this revision.
    this.#unknown = this.#unknown.filter((sent) => sent.saveId !== policy.saveId && policy.revision <= sent.expectedRevision);
    const confirmed = state.confirmed + (told ? 1 : 0);
    // Rule 6: an unknown outcome is known once the save can never land; while the read is still at its
    // expected revision, it stays unknown. A save that landed has its edits saved: `settle` drops the failure.
    const pending = saveFailure?.saveId != null && this.#unknown.some((sent) => sent.saveId === saveFailure.saveId);
    const failure = saveFailure?.unknown && !pending ? { ...saveFailure, unknown: false, notStored: true } : saveFailure;
    const known = { saved: policy, confirmed, saveFailure: failure };
    if (checking) {
      // The read that decides a 409 (rule 4): this page's own lost save, or a conflict.
      if (mine) {
        // Rule 11: the 409 was definite: its edits are not stored; they stay, to be saved again, and the form
        // says so. If an earlier save of this page stored the same, the draft is clean and `settle` drops it.
        const notStored: SaveFailure = { error: null, list: null, form: true, unknown: false, notStored: true, saveId: checking.saveId ?? null };
        this.#set({ ...known, saveFailure: notStored, base: policy, draft: checking.mine, checking: null });
      }
      else this.#set({ ...known, base: policy, draft: fresh, checking: null, conflict: checking });
      return;
    }
    if (!draft || mine || sameDraft(draft, fresh)) {
      // Nothing to keep yet; or this page's save is in, with later edits on top; or the draft is what is saved.
      this.#set({ ...known, base: policy, draft: draft ?? fresh });
    } else {
      // Edits keep their base (rule 3); a draft without edits follows the read (rule 9, in `settle`).
      this.#set(known);
    }
  }

  #failed(failure: unknown, edits: Conflict, body: UpdateAttachmentPolicy, cancelledRead: boolean): SaveOutcome {
    // A save refused outright stays listed until a read passes its revision: no read can name it (rule 10).
    const unknown = outcomeUnknown(failure);
    if (failure instanceof ProblemError && failure.status === 409 && failure.code === "attachments.changed") {
      // Not yet a conflict: the read decides it (rule 4).
      this.#set({ saving: false, checking: edits });
      this.refresh();
      return "conflict";
    }
    if (failure instanceof ProblemError && failure.status === 422) {
      this.#set({ saving: false, saveFailure: invalidFailure(failure, body) });
      if (cancelledRead) this.refresh();
      return "invalid";
    }
    this.#set({ saving: false, saveFailure: { error: failure, list: null, form: true, unknown, notStored: false, saveId: body.saveId } });
    if (unknown || cancelledRead) this.refresh();
    return "failed";
  }

  #begin(): Pending {
    const controller = new AbortController();
    let expire: (error: Error) => void = () => {};
    const expired = new Promise<never>((_resolve, reject) => {
      expire = reject;
    });
    // Nobody may wait on it (a request that answers first): no unhandled rejection.
    expired.catch(() => {});
    const timer = this.#clock.setTimeout(() => {
      expire(new RequestTimeout());
      controller.abort();
    }, REQUEST_MS);
    const cancel = () => expire(new DOMException("The request was cancelled", "AbortError"));
    return { controller, timer, expired, cancel };
  }

  /** The request's answer, or its time limit or cancellation (rule 7). */
  #limit<T>(pending: Pending, request: Promise<T>): Promise<T> {
    return Promise.race([request, pending.expired]);
  }

  #end(pending: Pending, abort = false): void {
    this.#clock.clearTimeout(pending.timer);
    if (!abort) return;
    pending.cancel();
    pending.controller.abort();
  }

  #cancelAll(): void {
    for (const pending of [this.#read, this.#save]) if (pending) this.#end(pending, true);
    this.#read = this.#save = null;
  }

  #set(patch: Partial<AttachmentsState>): void {
    if (this.#stopped) return;
    this.#state = settle({ ...this.#state, ...patch });
    this.#notify();
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }
}

/**
 * Rule 9: a draft without unsaved edits follows the latest policy read, and
 * a failure about edits no longer unsaved is not shown (rule 6).
 */
function settle(state: AttachmentsState): AttachmentsState {
  const { draft, base, saved } = state;
  if (!draft || !base || !saved || isDirty(state)) return state;
  const next = base === saved ? state : { ...state, base: saved, draft: toDraft(saved) };
  return next.saveFailure ? { ...next, saveFailure: null } : next;
}

/** Rule 8: `extensions` or `extensions[3]` go under the list; the rest is for the form. */
function invalidFailure(failure: ProblemError, body: UpdateAttachmentPolicy): SaveFailure {
  let list: SaveFailure["list"] = null;
  let form = false;
  for (const entry of fieldErrors(failure)) {
    const match = /^extensions(?:\[(\d+)\])?$/.exec(entry.field);
    if (!match) {
      form = true;
      continue;
    }
    const index = match[1] === undefined ? null : Number(match[1]);
    list ??= { code: entry.code, extension: index === null ? null : (body.extensions[index] ?? null) };
  }
  return { error: failure, list, form: form || list === null, unknown: false, notStored: false, saveId: body.saveId };
}
