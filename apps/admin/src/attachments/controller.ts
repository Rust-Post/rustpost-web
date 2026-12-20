import { ProblemError } from "@rustpost/jmap-client";
import { fieldErrors } from "../api/http.ts";
import { ATTACHMENT_LIMITS, type AttachmentPolicy, type UpdateAttachmentPolicy } from "../api/attachments.ts";
import { applyChanges, changesOf, missingChanges, sameDraft, toDraft, toUpdate, type Changes, type Draft } from "./draft.ts";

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
 *    `attachments.changed` is decided by the next read: while it waits the
 *    edits that got it stay in the form, frozen. If that read names one of
 *    this page's saves, the change since the edits' base was ours: the edits
 *    stay on top of it, not stored. Otherwise it is a conflict, whatever the
 *    content (another administrator may have saved the same): the form shows
 *    the policy saved now, and the edits stay offered until the
 *    administrator reapplies or discards them, the only ways a conflict
 *    ends; until then no save is sent, so a second 409 cannot replace them,
 *    and the form takes no edits: it shows what is stored, following every
 *    read, so nothing is ever edited on top of a policy older than the one
 *    stored. A lost save of these edits that lands late, and a read that
 *    names it, change only that: the form shows it, its attempt is stored,
 *    and nothing says "saved" while the conflict still offers the edits as
 *    not stored; Reapply or Discard ends it as always. No read is sent while
 *    a conflict is open in production today (the card shows no Check again
 *    or Try again then, and none is on its way when one opens); should one
 *    arrive (the model sends some), the form follows it. What a conflict
 *    offers is one set of changes (`conflictChanges`): of what the
 *    administrator changed (turned on or off, added, removed), only what the
 *    policy stored now doesn't have yet, so it follows such a read too. They
 *    are every change Reapply makes, a custom list replacing the default one
 *    included; the card lists exactly those, and Reapply applies exactly
 *    those on top of the policy stored now; with none left, there is nothing
 *    to reapply. If the read deciding a 409 fails, the edits are unfrozen,
 *    still not stored; the next read that succeeds decides.
 *    A read showing another save past the base of a lost save whose edits
 *    the form holds opens the conflict the same way: saving them again could
 *    only get a 409.
 * 5. What is shown never goes back in time: a read on its way when a save
 *    starts is cancelled, and its answer dropped, because it predates the
 *    save. Once the save ends without a policy of its own, it is sent again.
 *    (A revision read can still drop, to 0, when the domain was deleted and
 *    created again.)
 * 6. A failure is not a fact about the policy: it never changes the saved
 *    policy or the draft. After a save whose outcome is unknown (no answer,
 *    time limit, server error, cancel), and after a 409, the policy is read
 *    again. A read that shows exactly the draft makes it the base, but
 *    confirms nothing.
 * 7. Every request ends: each has a time limit, and `stop()` or opening
 *    another domain cancels every pending request and timer. After `stop()`
 *    nothing changes and nothing is sent until `open()`.
 * 8. A 422 names the field: an invalid extension or too many go under the
 *    list; anything else is said for the whole form.
 * 9. A draft without unsaved edits shows the latest saved policy: when edits
 *    are undone, or a read adopts them, the draft and `base` move to the
 *    policy read last. A draft that is exactly the policy read last has no
 *    unsaved edits, whether a read or an edit made it so: `base` moves to it.
 *    What arrives never makes unsaved edits: a draft without them follows
 *    every read, a read naming a save of this page included. Following a
 *    read never replaces a draft of the same meaning: what only the form
 *    holds (the custom list kept while the default list is chosen) stays.
 *    Only a save's own answer, the list just discarded by the server, and
 *    another domain start the form afresh.
 * 10. Each save attempt has a record in a ledger (`attempts`, the latest
 *    last) whose outcome moves only on definite facts: its own answer (200:
 *    stored; 409: conflict; 422 or another 4xx: refused; none, a server
 *    error, a time limit or a cancel: unknown); a read naming its `saveId`:
 *    stored; a read at another revision than its `expectedRevision` that
 *    doesn't name it: not current. A read names only the save that gave the
 *    revision read, so the attempt either never landed (compare-and-set;
 *    also when the domain was created again) or landed and another save
 *    replaced it: the page can't tell, and never says which. A read at its
 *    `expectedRevision` leaves it unknown,
 *    and a failed read changes nothing. Content never decides: another
 *    administrator may have saved the same. A read naming a save of this
 *    page moves `base` to it, with the edits made since on top. The ledger
 *    starts afresh when another domain opens. A read naming an attempt makes
 *    it stored even after it was taken as not current: "stored" is a fact,
 *    "not current" what the latest read shows (a domain created again can
 *    overturn it). A conflict says how it came: a 409 (the server refused
 *    the save: not saved), or a lost save another save passed (not in what
 *    is stored, saved or not).
 * 11. What the form says about saving is a pure function (`outcomeView`) of
 *    the latest attempt's record, whether a read is on its way, who saved
 *    what is stored now, and the draft; it speaks only while the form holds
 *    that attempt's edits. "Saved" once (`confirmed` counts up) when the
 *    latest attempt is stored and the form holds its edits; a 409 whose
 *    deciding read shows an earlier save of this page with exactly those
 *    edits counts as stored. Not stored after a conflict or a save that is
 *    not current, saying who: an earlier save of yours when one of this
 *    page's saves produced what is stored now, else another administrator
 *    may have saved. Unknown: "checking" while a read is on its way, else
 *    "may have been saved, couldn't confirm" with Check again. A 409 whose
 *    deciding read failed: not stored, couldn't check what is stored now.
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

/** What a 422 named (rule 8). */
export interface Invalid {
  /** A problem with the list: the code, and the extension it names, if any. */
  list: { code: string; extension: string | null } | null;
  /** Something to say for the whole form. */
  form: boolean;
}

/** A new save id: 32 hex characters, random (works outside secure contexts too). */
export function randomSaveId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type AttemptOutcome = "pending" | "stored" | "unknown" | "refused" | "conflict" | "notCurrent";

/** A save attempt in the ledger (rule 10). */
export interface Attempt {
  saveId: string;
  expectedRevision: number;
  /** The policy its edits were made from. */
  from: AttachmentPolicy;
  edits: Draft;
  outcome: AttemptOutcome;
  /** Why it was refused, or why its outcome is unknown. */
  error: unknown;
  /** For a 422. */
  invalid: Invalid | null;
  /** A 409 the read after it decided (rule 4). */
  decided: boolean;
}

export interface Conflict {
  /** The policy the administrator's edits were made from. */
  from: AttachmentPolicy;
  /** The draft that got the 409, or the lost save's. */
  mine: Draft;
  /**
   * How it came (rule 10): "refused", a 409 (not saved); "passed", a lost save another save passed (not
   * in what is stored, but it may have been saved before that other save).
   */
  cause: "refused" | "passed";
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
  /** The save attempts of this domain, the latest last (rule 10). */
  attempts: readonly Attempt[];
  /** A draft refused here, with too many extensions to send. */
  tooMany: Draft | null;
  /** Edits a save of another administrator made stale (rule 4). */
  conflict: Conflict | null;
  /** How many times "saved" was said (rule 11). */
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

/** The latest attempt, while the form holds its edits (rule 11). */
function heldAttempt(state: AttachmentsState): Attempt | null {
  const latest = state.attempts.at(-1);
  return latest && state.draft && sameDraft(state.draft, latest.edits) ? latest : null;
}

/**
 * What an open conflict offers to reapply (rule 4): of the administrator's changes, those the policy
 * stored now doesn't have. The card lists these, and Reapply applies these: one source for both.
 */
export function conflictChanges(state: AttachmentsState): Changes | null {
  const { conflict, saved } = state;
  if (!conflict || !saved) return null;
  return missingChanges(changesOf(conflict.from, conflict.mine), saved);
}

/** A 409 waits for the read that decides it: its edits stay as they are (rule 4). */
export function isFrozen(state: AttachmentsState): boolean {
  const held = heldAttempt(state);
  return Boolean(held && held.outcome === "conflict" && !held.decided && state.loading);
}

export type OutcomeView =
  | { kind: "none" }
  | { kind: "saving" }
  | { kind: "checking" }
  | { kind: "unconfirmed" }
  | { kind: "notStored"; by: "mine" | "other" }
  | { kind: "notStoredUnchecked" }
  | { kind: "refused"; error: unknown; invalid: Invalid | null }
  | { kind: "tooMany" };

const NONE: OutcomeView = { kind: "none" };

/** What the form says about saving (rule 11): a pure function of the state. */
export function outcomeView(state: AttachmentsState): OutcomeView {
  if (state.saving) return { kind: "saving" };
  // An edit clears it, so it is about the edits the form holds.
  if (state.tooMany) return { kind: "tooMany" };
  const held = heldAttempt(state);
  if (!held) return NONE;
  // What is stored now came from a save of this page.
  const by = state.attempts.some((attempt) => attempt.saveId === state.saved?.saveId) ? "mine" : "other";
  switch (held.outcome) {
    case "unknown":
      return state.loading ? { kind: "checking" } : { kind: "unconfirmed" };
    case "refused":
      return { kind: "refused", error: held.error, invalid: held.invalid };
    case "notCurrent":
      // Another save past it opens the conflict (rule 4), and the form then has no unsaved edits; else one
      // of this page's is what is stored.
      return !isDirty(state) ? NONE : { kind: "notStored", by };
    case "conflict":
      if (!held.decided) return state.loading ? { kind: "checking" } : { kind: "notStoredUnchecked" };
      // A conflict shows itself (the form then has no unsaved edits); a 409 explained by a save of this page
      // leaves the edits, not stored.
      return !isDirty(state) ? NONE : { kind: "notStored", by };
    default:
      return NONE;
  }
}

/** Rule 10: what a policy read (or a save's own answer) tells about each attempt. */
function settleLedger(attempts: readonly Attempt[], policy: AttachmentPolicy): Attempt[] {
  return attempts.map((attempt) => {
    // Named by a read: stored, a fact, even over "not current", what a read showed (a domain created again can overturn it).
    if (attempt.saveId === policy.saveId) return attempt.outcome === "stored" ? attempt : { ...attempt, outcome: "stored" };
    if (attempt.outcome === "unknown" && policy.revision !== attempt.expectedRevision) return { ...attempt, outcome: "notCurrent" };
    return attempt;
  });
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
    attempts: [],
    tooMany: null,
    conflict: null,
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
    // Another domain starts afresh, ledger included (rules 1 and 10).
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
    // A read on its way is the latest word: the failure of the one before is not shown any more.
    this.#set({ loading: true, loadError: null });
    this.#limit(pending, this.#io.get(domain, pending.controller.signal)).then(
      (policy) => {
        // Another domain, a stop or a save forgot this read (rules 1 and 5).
        if (this.#read !== pending) return;
        this.#read = null;
        this.#end(pending);
        // Its failure, if any, went when it started.
        this.#adopt(policy);
        this.#set({ loading: false });
      },
      (failure: unknown) => {
        if (this.#read !== pending) return;
        this.#read = null;
        this.#end(pending);
        // A failed read changes no outcome; a 409 waiting for it is unfrozen, still undecided (rules 4 and 10).
        this.#set({ loading: false, loadError: failure });
      },
    );
  };

  /** Saves the draft (rules 2 and 3). */
  save = async (): Promise<SaveOutcome> => {
    const state = this.#state;
    const { domain, draft, base } = state;
    // While a conflict is open the form has no unsaved edits (rule 4), so nothing is saved then either.
    if (this.#stopped || this.#save || domain === null || !draft || !base || !isDirty(state) || isFrozen(state)) return "refused";
    if (!draft.useDefaults && draft.custom.length > ATTACHMENT_LIMITS.maxExtensions) {
      this.#set({ tooMany: draft });
      return "invalid";
    }
    // Its answer would predate the save (rule 5).
    const cancelledRead = this.#read !== null;
    if (this.#read) this.#end(this.#read, true);
    this.#read = null;
    const pending = this.#begin();
    this.#save = pending;
    const body = toUpdate(draft, base.revision, this.#newSaveId());
    const attempt: Attempt = {
      saveId: body.saveId,
      expectedRevision: body.expectedRevision,
      from: base,
      edits: draft,
      outcome: "pending",
      error: null,
      invalid: null,
      decided: false,
    };
    this.#set({ saving: true, loading: false, attempts: [...state.attempts, attempt] });
    let policy: AttachmentPolicy;
    try {
      policy = await this.#limit(pending, this.#io.update(domain, body, pending.controller.signal));
    } catch (failure) {
      if (this.#save !== pending) return "stale";
      this.#save = null;
      this.#end(pending);
      return this.#failed(failure, body, cancelledRead);
    }
    if (this.#save !== pending) return "stale";
    this.#save = null;
    this.#end(pending);
    // Its own answer: stored. An earlier unknown save can't land after it (compare-and-set), and only the latest
    // attempt is ever said (rule 11), so the others need no update. No conflict is open meanwhile (rule 4).
    const attempts = this.#mark(body.saveId, { outcome: "stored" });
    this.#set({ saved: policy, base: policy, draft: toDraft(policy), saving: false, loadError: null, attempts, confirmed: this.#state.confirmed + 1 });
    return "saved";
  };

  setEnabled = (enabled: boolean) => this.#edit((draft) => ({ ...draft, enabled }));
  setUseDefaults = (useDefaults: boolean) => this.#edit((draft) => ({ ...draft, useDefaults }));
  setBlockEncrypted = (blockEncrypted: boolean) => this.#edit((draft) => ({ ...draft, blockEncrypted }));
  /** Adds extensions to the custom list (already checked by `parseExtensions`). */
  add = (extensions: string[]) =>
    this.#edit((draft) => ({ ...draft, custom: [...new Set([...draft.custom, ...extensions])].sort() }));
  remove = (extension: string) => this.#edit((draft) => ({ ...draft, custom: draft.custom.filter((candidate) => candidate !== extension) }));
  /** Adds the built-in types to the custom list; the administrator's own types stay. */
  addDefaults = () => {
    const defaults = this.#state.saved?.defaults;
    if (defaults) this.add(defaults);
  };

  /** Applies the edits that got a 409 on top of the policy stored now (rule 4). */
  reapply = (): void => {
    const { conflict, saved } = this.#state;
    // No conflict is open while a save waits or a 409 is checked (rule 4); after stop `#set` changes nothing.
    // A conflict comes with the read that decided it, so there is a saved policy; the form shows it, and
    // `base` is it (no edits while a conflict is open, rule 9).
    if (!conflict) return;
    // Exactly what the card lists (rule 4).
    this.#set({ draft: applyChanges(toDraft(saved!), conflictChanges(this.#state)!, saved!.defaults), conflict: null });
  };

  /** Drops the edits that got a 409 (rule 4). */
  discard = (): void => {
    this.#set({ conflict: null });
  };

  #edit(change: (draft: Draft) => Draft): void {
    const { draft } = this.#state;
    // Rule 2: the draft being saved stays as it was sent; rule 4: so do the edits a 409 is checked for, and
    // the form takes no edits while a conflict is open.
    if (this.#save || isFrozen(this.#state) || this.#state.conflict || !draft) return;
    const next = change(draft);
    // An edit that changes nothing is no edit: what the form says about the edits it holds stays.
    if (JSON.stringify(next) === JSON.stringify(draft)) return;
    this.#set({ draft: next, tooMany: null });
  }

  /** A policy read from the server for the current domain (rules 3, 4, 6, 9, 10 and 11). */
  #adopt(policy: AttachmentPolicy): void {
    const state = this.#state;
    const fresh = toDraft(policy);
    const latestBefore = state.attempts.at(-1);
    const attempts = settleLedger(state.attempts, policy);
    // What is stored now came from a save of this page (rule 10).
    const named = state.attempts.some((attempt) => attempt.saveId === policy.saveId);
    // A form without unsaved edits follows what is read (rule 9): moving `base` alone would make edits
    // the administrator never made.
    const kept = isDirty(state) ? state.draft : null;
    let { draft, base, conflict } = state;
    // The form, following the read: kept as it is when it means the same (rule 9).
    const follow = (current: Draft | null) => (current && sameDraft(current, fresh) ? current : fresh);
    const latest = attempts.at(-1);
    if (latest && latest.outcome === "conflict" && !latest.decided) {
      // The read that decides a 409 (rule 4), while the form holds its edits.
      let decided: Attempt = { ...latest, decided: true };
      if (draft && sameDraft(draft, latest.edits)) {
        if (named) {
          // The change since its base was this page's own: the edits stay on top. With exactly
          // these edits stored, they count as stored (rule 11).
          if (sameDraft(fresh, latest.edits)) decided = { ...decided, outcome: "stored" };
          base = policy;
        } else {
          conflict = { from: latest.from, mine: latest.edits, cause: "refused" };
          draft = follow(draft);
          base = policy;
        }
      } else if (!draft || named) {
        // A draft that is exactly the policy read is adopted by `settle` (rule 9).
        base = policy;
        draft = kept ?? follow(draft);
      }
      attempts[attempts.length - 1] = decided;
    } else if (latest && latestBefore?.outcome === "unknown" && latest.outcome === "notCurrent" && !named && draft && sameDraft(draft, latest.edits) && !sameDraft(fresh, latest.edits)) {
      // Another save is in, past the base of the edits the form holds, and it isn't those edits: saving them
      // again could only get a 409, so the conflict opens now, as after one (rule 4).
      conflict = { from: latest.from, mine: latest.edits, cause: "passed" };
      draft = follow(draft);
      base = policy;
    } else if (!draft || named) {
      // Nothing to keep yet; or this page's save is in, with later edits on top. A draft that is exactly
      // what is saved is adopted by `settle` (rule 9).
      base = policy;
      draft = kept ?? follow(draft);
    }
    // Rule 11: "saved" once, when the latest attempt became stored and the form holds its edits.
    const now = attempts.at(-1);
    // Not while a conflict is open: it still offers those edits as not stored (rule 4).
    const told = Boolean(now && now.outcome === "stored" && latestBefore?.outcome !== "stored" && draft && sameDraft(draft, now.edits) && !conflict);
    this.#set({ saved: policy, base, draft, conflict, attempts, confirmed: state.confirmed + (told ? 1 : 0) });
  }

  /** The ledger with one attempt changed. */
  #mark(saveId: string, change: Partial<Attempt>): Attempt[] {
    return this.#state.attempts.map((attempt) => (attempt.saveId === saveId ? { ...attempt, ...change } : attempt));
  }

  #failed(failure: unknown, body: UpdateAttachmentPolicy, cancelledRead: boolean): SaveOutcome {
    if (failure instanceof ProblemError && failure.status === 409 && failure.code === "attachments.changed") {
      // Not stored; the read decides what it means (rule 4).
      this.#set({ saving: false, attempts: this.#mark(body.saveId, { outcome: "conflict" }) });
      this.refresh();
      return "conflict";
    }
    if (failure instanceof ProblemError && failure.status === 422) {
      this.#set({ saving: false, attempts: this.#mark(body.saveId, { outcome: "refused", error: failure, invalid: invalidFailure(failure, body) }) });
      if (cancelledRead) this.refresh();
      return "invalid";
    }
    const unknown = outcomeUnknown(failure);
    this.#set({ saving: false, attempts: this.#mark(body.saveId, { outcome: unknown ? "unknown" : "refused", error: failure }) });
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
    // A save cancelled on its way may still land: its outcome is unknown (rule 10).
    if (this.#save) {
      const attempts = this.#state.attempts.map((attempt) => (attempt.outcome === "pending" ? { ...attempt, outcome: "unknown" as const } : attempt));
      this.#state = { ...this.#state, attempts };
    }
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
 * Rule 9: a draft without unsaved edits follows the latest policy read; a draft that is exactly the
 * latest policy read has no unsaved edits, however it got there (an edit, or a read).
 */
function settle(state: AttachmentsState): AttachmentsState {
  const { draft, base, saved } = state;
  if (!draft || !base || !saved || base === saved) return state;
  if (sameDraft(draft, toDraft(saved))) return { ...state, base: saved };
  return isDirty(state) ? state : { ...state, base: saved, draft: toDraft(saved) };
}

/** Rule 8: `extensions` or `extensions[3]` go under the list; the rest is for the form. */
function invalidFailure(failure: ProblemError, body: UpdateAttachmentPolicy): Invalid {
  let list: Invalid["list"] = null;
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
  return { list, form: form || list === null };
}
