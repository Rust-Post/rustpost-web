import { ProblemError } from "@rustpost/jmap-client";
import type { EngineDocument, EngineSettings } from "../../api/engine.ts";
import { fieldErrors } from "../../api/http.ts";
import { effectiveAt, getPath, isObject, sameJson, setPath } from "./document.ts";

/**
 * The content filter's settings while an administrator edits them: one
 * document shared by every section of the Antispam page, saved whole with
 * compare-and-set (`expectedVersion`, docs/admin-api.md "Content filter").
 * No UI and no real I/O: the requests and the clock are injected.
 *
 * Rules:
 *
 * 1. Only the administrator changes an edit (setting a field, discarding).
 *    An edit equal to what the server has (or will have, once the save in
 *    flight lands), counting the other edits, is dropped: it is no longer
 *    a change. Nothing the server answers removes an edit that differs.
 *    Setting a field also clears its invalid text and its field errors;
 *    discarding clears them all. Edits never nest: a field inside an
 *    edited object changes that edit. When the settings change under an edit,
 *    the edit is merged into them field by field: a field the
 *    administrator did not change follows the server, so no save ever
 *    sends back a value nobody chose.
 * 2. A save sends the draft (the shown settings plus every edit) with the
 *    version of the settings shown, and only when nothing else is in
 *    flight, nothing typed is invalid and no conflict is pending. A reset
 *    starts only without edits. Once sent, a save or reset is never
 *    abandoned: only its time limit or dispose ends it early.
 * 3. A save that succeeds shows its answer; an edit made while it was in
 *    flight stays an edit on top of it.
 * 4. A save refused with `engine.settings_changed` keeps every edit and
 *    stops further saves until the administrator reloads. Reloading shows
 *    the server's settings with the edits merged in and names the fields
 *    both changed differently (the administrator's value is kept there).
 *    Any other load that merges edits into changed settings (a background
 *    reload, one after an import) names such fields too, added to those
 *    already named: no save may replace another administrator's change
 *    unannounced. Saving again is the administrator's decision.
 * 5. The settings shown never go back to an older version, and an answer to
 *    a request that is no longer the latest of its kind changes nothing.
 * 6. Field errors of a refused save stay at their fields until that field
 *    is edited, discarded or saved; the edits stay.
 * 7. Every request has a time limit; dispose cancels what is in flight, and
 *    after it nothing changes.
 * 8. Invalid text typed into an item of a list is kept under the item's
 *    index (`urls.feeds.2.refreshMinutes`). When settings from the server
 *    change the item shown at that index, the index may name another item
 *    or none, so the text is dropped and the field shows its value again;
 *    text at items the change left alone stays.
 */

export interface EngineIo {
  load(signal: AbortSignal): Promise<EngineSettings>;
  save(settings: EngineDocument, expectedVersion: number, signal: AbortSignal): Promise<EngineSettings>;
  resetWeights(expectedVersion: number, signal: AbortSignal): Promise<EngineSettings>;
}

export interface Timers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const REALTIME: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** How long any request may take. */
export const REQUEST_LIMIT_MS = 30_000;

/** A request ran out of time. */
export class TimeoutError extends Error {
  constructor() {
    super("The request took too long");
    this.name = "TimeoutError";
  }
}

export type Busy = "load" | "save" | "reset" | null;

export interface EngineState {
  /** The settings as the server last answered them; null before the first load. */
  base: EngineSettings | null;
  /** The administrator's changes by path; `undefined` removes the key. */
  edits: Readonly<Record<string, unknown>>;
  /** Fields whose typed text is not a value yet, by path. */
  invalid: Readonly<Record<string, string>>;
  busy: Busy;
  loadError: unknown;
  /** The last save or reset failed for a reason other than its fields. */
  saveError: unknown;
  /** Error code by field path, from a refused save. */
  fieldErrors: Readonly<Record<string, string>>;
  /** Someone else saved first (rule 4). */
  conflict: boolean;
  /** After a reload over a conflict: the fields both changed. */
  overlap: readonly string[] | null;
  /** The server runs without the content filter. */
  unavailable: boolean;
  /** Counts successful saves and resets, for a confirmation. */
  saved: number;
}

const EMPTY: EngineState = {
  base: null,
  edits: {},
  invalid: {},
  busy: null,
  loadError: null,
  saveError: null,
  fieldErrors: {},
  conflict: false,
  overlap: null,
  unavailable: false,
  saved: 0,
};

/** The document with every edit applied. */
export function draftOf(state: Pick<EngineState, "base" | "edits">): EngineDocument | null {
  if (!state.base) return null;
  let draft = state.base.settings;
  for (const [path, value] of Object.entries(state.edits)) draft = setPath(draft, path, value);
  return draft;
}

export function isDirty(state: Pick<EngineState, "edits" | "invalid">): boolean {
  return Object.keys(state.edits).length > 0 || Object.keys(state.invalid).length > 0;
}

/** Whether a save may start now (rules 2 and 4). */
export function canSave(state: EngineState): boolean {
  return Boolean(state.base) && state.busy === null && !state.conflict && isDirty(state) && Object.keys(state.invalid).length === 0;
}

function problemCode(error: unknown): string | null {
  return error instanceof ProblemError ? error.code : null;
}

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}.`);

/** Rule 8: the invalid text whose list item is the same once `after` is shown. */
function invalidAfter(invalid: Readonly<Record<string, string>>, before: EngineDocument | null, after: EngineDocument | null): Record<string, string> {
  return Object.fromEntries(
    Object.entries(invalid).filter(([key]) => {
      const parts = key.split(".");
      const index = parts.findIndex((part) => /^\d+$/.test(part));
      if (index <= 0) return true;
      const list = parts.slice(0, index).join(".");
      const item = (document: EngineDocument | null) => {
        const items = getPath(document, list);
        return Array.isArray(items) ? (items as unknown[])[Number(parts[index])] : undefined;
      };
      return sameJson(item(before), item(after));
    }),
  );
}

/**
 * What `path` would hold without its own edit, as the server applies it:
 * `settings` with every other edit applied, a missing analyzer or cap as
 * its defaults (the panels write those objects whole, defaults filled in).
 */
function referenceFor(settings: EngineDocument, edits: Readonly<Record<string, unknown>>, path: string): unknown {
  let document = settings;
  for (const [other, value] of Object.entries(edits)) {
    if (!under(other, path)) document = setPath(document, other, value);
  }
  return effectiveAt(document, path);
}

/** What an edit means at `path`, as the server applies it (a removed analyzer: its defaults). */
function meaning(path: string, value: unknown): unknown {
  return effectiveAt(setPath({}, path, value), path);
}

/**
 * Three-way merge of one edit when the settings under it changed:
 * `ancestor` is what the edit was made against, `ours` the edit, `theirs`
 * the new settings. Fields only one side changed take that side's value;
 * objects merge field by field; a field both changed differently keeps
 * ours and is named in `conflicts`.
 */
export function merge3(ancestor: unknown, ours: unknown, theirs: unknown, path: string, conflicts: string[]): unknown {
  if (sameJson(ours, ancestor)) return theirs;
  if (sameJson(theirs, ancestor) || sameJson(ours, theirs)) return ours;
  // Objects merge field by field; a missing object (removed: back to its
  // defaults) counts as an empty one.
  const objectOrNone = (value: unknown) => value === undefined || isObject(value);
  if (objectOrNone(ancestor) && objectOrNone(ours) && objectOrNone(theirs)) {
    const [a, o, t] = [ancestor, ours, theirs].map((value) => (isObject(value) ? value : {})) as Record<string, unknown>[];
    const merged: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(a!), ...Object.keys(o!), ...Object.keys(t!)])) {
      const value = merge3(a![key], o![key], t![key], `${path}.${key}`, conflicts);
      if (value !== undefined) merged[key] = value;
    }
    return merged;
  }
  conflicts.push(path);
  return ours;
}

function withoutUnchanged(edits: Record<string, unknown>, settings: EngineDocument): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(edits)) {
    if (!sameJson(referenceFor(settings, edits, path), meaning(path, value))) kept[path] = value;
  }
  return kept;
}

/** Field errors that belong to `path` or lie below it. */
function errorsWithout(errors: Readonly<Record<string, string>>, path: string): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [field, code] of Object.entries(errors)) {
    if (field !== path && !field.startsWith(`${path}.`) && !field.startsWith(`${path}[`)) kept[field] = code;
  }
  return kept;
}

export class EngineSettingsController {
  #state: EngineState = EMPTY;
  readonly #listeners = new Set<() => void>();
  readonly #io: EngineIo;
  readonly #timers: Timers;
  readonly #limit: number;
  /** Bumped by every request; an answer for an older one is stale (rule 5). */
  #generation = 0;
  #inflight: AbortController | null = null;
  /**
   * For each edited field, the value (as the server applies it) the edit was
   * made against; every set writes it afresh, so an old one is never used.
   */
  #origins: Record<string, unknown> = {};
  /** Edits made against the save in flight: if it fails, against the shown settings again. */
  readonly #fromSent = new Set<string>();
  /** The document of the save in flight. */
  #sentDraft: EngineDocument | null = null;
  #disposed = false;

  constructor(io: EngineIo, { timers = REALTIME, limitMs = REQUEST_LIMIT_MS }: { timers?: Timers; limitMs?: number } = {}) {
    this.#io = io;
    this.#timers = timers;
    this.#limit = limitMs;
  }

  getState = (): EngineState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<EngineState>) {
    if (this.#disposed) return;
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  /** Runs one request with a time limit; null when it went stale. */
  async #run<T>(call: (signal: AbortSignal) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown } | null> {
    this.#inflight?.abort();
    const generation = ++this.#generation;
    const controller = new AbortController();
    this.#inflight = controller;
    let timedOut = false;
    const timer = this.#timers.set(() => {
      timedOut = true;
      controller.abort();
    }, this.#limit);
    let result: { ok: true; value: T } | { ok: false; error: unknown };
    try {
      result = { ok: true, value: await call(controller.signal) };
    } catch (error) {
      result = { ok: false, error: timedOut ? new TimeoutError() : error };
    } finally {
      this.#timers.clear(timer);
      if (this.#inflight === controller) this.#inflight = null;
    }
    return generation !== this.#generation ? null : result;
  }

  /**
   * Shows settings from the server. With one request at a time (rule 2) and
   * stale answers dropped, an answer is never older than the shown settings.
   */
  /**
   * Shows new settings from the server, merging every edit into them
   * (rule 1): fields the administrator did not change follow the server.
   * Returns the fields both changed.
   */
  #accept(settings: EngineSettings, edits: Record<string, unknown>): Pick<EngineState, "base" | "edits"> & { conflicts: string[] } {
    const conflicts: string[] = [];
    const merged: Record<string, unknown> = {};
    for (const [path, value] of Object.entries(edits)) {
      // What the field would show without its edit, and what the edit means,
      // both with defaults filled in, so a missing object is its defaults.
      const theirs = referenceFor(settings.settings, edits, path);
      // Every edit got its origin when it was set.
      const result = merge3(this.#origins[path], meaning(path, value), theirs, path, conflicts);
      // A removed object (back to its defaults) that merges to its defaults stays removed.
      merged[path] = value === undefined && sameJson(result, meaning(path, undefined)) ? undefined : result;
      this.#origins[path] = theirs;
    }
    const kept = withoutUnchanged(merged, settings.settings);
    return { base: settings, edits: kept, conflicts };
  }

  /** The first load, a retry, and the reload after a conflict (rule 4). */
  async load(): Promise<void> {
    if (this.#disposed || this.#state.busy === "save" || this.#state.busy === "reset") return;
    const before = this.#state.base;
    this.#set({ busy: "load", loadError: null });
    const result = await this.#run((signal) => this.#io.load(signal));
    if (!result) return;
    if (!result.ok) {
      const unavailable = problemCode(result.error) === "engine.unavailable";
      this.#set({ busy: null, loadError: unavailable ? null : result.error, unavailable });
      return;
    }
    const state = this.#state;
    const { conflicts, ...accepted } = this.#accept(result.value, state.edits as Record<string, unknown>);
    // Fields the server changed that the administrator changed too: the
    // reload after a conflict names exactly those, any other load adds
    // the ones it found (rule 4).
    const overlap = state.conflict && before ? conflicts : conflicts.length > 0 ? [...new Set([...(state.overlap ?? []), ...conflicts])] : state.overlap;
    const invalid = invalidAfter(state.invalid, draftOf(state), draftOf(accepted));
    this.#set({ ...accepted, invalid, busy: null, unavailable: false, conflict: false, overlap });
  }

  /** The administrator changes a field (rule 1). */
  set(path: string, value: unknown): void {
    if (!this.#state.base) return;
    // Edits never nest: a field inside an edited object changes that edit.
    const parent = Object.keys(this.#state.edits).find((other) => other !== path && under(path, other));
    if (parent !== undefined) {
      this.set(parent, setPath(this.#state.edits[parent], path.slice(parent.length + 1), value));
      return;
    }
    const state = this.#state;
    const edits: Record<string, unknown> = { ...state.edits };
    // Paths below or above an edited path stay consistent: the newest wins.
    for (const existing of Object.keys(edits)) {
      if (existing.startsWith(`${path}.`)) delete edits[existing];
    }
    // While a save is in flight the server will have either the shown settings or what was sent.
    // A field without an edit set to what it shows is no change.
    const edited = Object.keys(state.edits).some((other) => under(other, path) || under(path, other));
    const meant = meaning(path, value);
    const unchanged =
      sameJson(referenceFor(state.base!.settings, edits, path), meant) &&
      (this.#sentDraft === null || !edited || sameJson(referenceFor(this.#sentDraft, edits, path), meant));
    if (unchanged) delete edits[path];
    else {
      // What the edit is made against, for the merge when the settings change
      // under it: what the field showed before it was first edited, or, for
      // a field already edited while a save is in flight, what was sent.
      if (this.#sentDraft && edited) {
        this.#origins[path] = referenceFor(this.#sentDraft, edits, path);
        this.#fromSent.add(path);
      } else {
        this.#origins[path] = referenceFor(state.base!.settings, edits, path);
      }
      edits[path] = value;
    }
    const invalid = Object.fromEntries(Object.entries(state.invalid).filter(([other]) => !under(other, path)));
    this.#set({ edits, invalid, fieldErrors: errorsWithout(state.fieldErrors, path) });
  }

  /** A field holds text that is not a value yet; it blocks saving. */
  setInvalid(path: string, text: string): void {
    if (!this.#state.base) return;
    this.#set({ invalid: { ...this.#state.invalid, [path]: text }, fieldErrors: errorsWithout(this.#state.fieldErrors, path) });
  }

  /** Drops every edit, or only those under `paths`. */
  discard(paths?: readonly string[]): void {
    const state = this.#state;
    if (!paths) {
      this.#set({ edits: {}, invalid: {}, fieldErrors: {}, overlap: null, saveError: null });
      return;
    }
    const listed = (path: string) => paths.some((prefix) => under(path, prefix));
    const edits = Object.fromEntries(Object.entries(state.edits).filter(([path]) => !listed(path)));
    const invalid = Object.fromEntries(Object.entries(state.invalid).filter(([path]) => !listed(path)));
    const fieldErrors = Object.fromEntries(Object.entries(state.fieldErrors).filter(([path]) => !listed(path)));
    this.#set({ edits, invalid, fieldErrors });
  }

  async save(): Promise<boolean> {
    const state = this.#state;
    if (this.#disposed || !canSave(state)) return false;
    const base = state.base!;
    const draft = draftOf(state)!;
    this.#set({ busy: "save", saveError: null });
    this.#sentDraft = draft;
    const result = await this.#run((signal) => this.#io.save(draft, base.version, signal));
    if (!result) return false;
    this.#sentDraft = null;
    return this.#finish(result, draft);
  }

  /** Puts weights, multipliers and caps back to their defaults (server side). */
  async resetWeights(): Promise<boolean> {
    const state = this.#state;
    if (this.#disposed || !state.base || state.busy !== null || state.conflict || isDirty(state)) return false;
    this.#set({ busy: "reset", saveError: null });
    const result = await this.#run((signal) => this.#io.resetWeights(state.base!.version, signal));
    if (!result) return false;
    return this.#finish(result, null);
  }

  #finish(result: { ok: true; value: EngineSettings } | { ok: false; error: unknown }, sent: EngineDocument | null): boolean {
    const state = this.#state;
    if (result.ok) {
      // Edits made while the save was in flight stay (rule 3): wherever the
      // draft now differs from what was sent.
      const draft = draftOf(state);
      const later: Record<string, unknown> = {};
      for (const [path, value] of Object.entries(state.edits)) {
        if (!sent || !sameJson(getPath(sent, path), getPath(draft, path))) later[path] = value;
      }
      // Our own save: what both "changed" is only what this save sent.
      const { base, edits } = this.#accept(result.value, later);
      const accepted = { base, edits };
      // The server took the whole document: nothing it refused is left.
      const invalid = invalidAfter(state.invalid, draft, draftOf(accepted));
      this.#set({ ...accepted, invalid, busy: null, overlap: null, fieldErrors: {}, saved: state.saved + 1 });
      return true;
    }
    // The save did not land (as far as this page knows): edits made during it were made against the shown settings.
    for (const path of this.#fromSent) {
      if (path in state.edits && state.base) this.#origins[path] = referenceFor(state.base.settings, state.edits, path);
    }
    this.#fromSent.clear();
    const code = problemCode(result.error);
    // Nothing is in flight any more: an edit made meanwhile that equals the shown settings is no change.
    const edits = state.base ? withoutUnchanged(state.edits as Record<string, unknown>, state.base.settings) : state.edits;
    if (code === "engine.settings_changed") {
      this.#set({ busy: null, edits, conflict: true, saveError: null });
      return false;
    }
    const fields = fieldErrors(result.error);
    if (code === "request.invalid" && fields.length > 0) {
      const errors: Record<string, string> = {};
      for (const entry of fields) errors[entry.field] ??= entry.code;
      this.#set({ busy: null, edits, fieldErrors: errors, saveError: null });
      return false;
    }
    this.#set({ busy: null, edits, saveError: result.error, unavailable: code === "engine.unavailable" || state.unavailable });
    return false;
  }

  dispose(): void {
    this.#disposed = true;
    this.#inflight?.abort();
    this.#inflight = null;
    this.#listeners.clear();
  }
}
