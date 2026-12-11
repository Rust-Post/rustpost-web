import {
  NOTES_CAPABILITY,
  accountCapability,
  MethodError,
  RUSTPOST_SIEVE_CAPABILITY,
  SIEVE_CAPABILITY,
  type Id,
  type JmapClient,
  type Mailbox,
  type RustPostSieveCapability,
  type Session,
  type SieveAccountCapability,
  type SieveDiagnostic,
  type SieveRun,
  type SieveScript,
  type SieveScriptProperty,
  type SieveSetError,
} from "@rustpost/jmap-client";
import { useSyncExternalStore } from "react";
import { generate, oneRuleScript, readBack, RULES_SCRIPT_NAME, type Rule, type RuleSet } from "./sieve.ts";

/**
 * The account's Sieve scripts as the Rules page sees them (sieve.md 7.2,
 * 7.5): the rule script `rustpost-rules` read back into rules, the active
 * script, and every write through `SieveScript/set` with `ifInState`, so a
 * change made over ManageSieve in between is never overwritten.
 */

export const SCRIPT_PROPERTIES: SieveScriptProperty[] = ["id", "name", "blobId", "isActive", "size", "updatedAt", "isGenerated", "errorCount", "lastError", "lastErrorAt"];
const MAILBOX_PROPERTIES: (keyof Mailbox)[] = ["id", "name", "parentId", "role", "sortOrder", "myRights", "totalEmails", "unreadEmails", "totalThreads", "unreadThreads", "isSubscribed"];
export const SIEVE_TYPE = "application/sieve";
export const RUN_POLL_MS = 2000;

export interface Limits {
  maxSizeScript: number;
  maxNumberScripts: number | null;
  maxNumberRedirects: number;
  redirect: "any" | "local" | "off";
  suspended: boolean;
  suspendReason: string | null;
  maxRunMessages: number;
}

export interface ScriptsState {
  status: "idle" | "loading" | "ready" | "error";
  scripts: SieveScript[];
  /** `SieveScript` state, sent as `ifInState` with every write. */
  state: string | null;
  /** Content by blob id, for the scripts read so far. */
  contents: Record<Id, string>;
  /** The rules of `rustpost-rules`: empty when there is no such script, null when it does not read back. */
  ruleSet: RuleSet | null;
  mailboxes: Mailbox[];
  ownAddresses: string[];
  limits: Limits;
  /** Rule ids whose change is being saved, and whether a whole-script write is running. */
  saving: string[];
  runs: Record<Id, SieveRun>;
}

const DEFAULT_LIMITS: Limits = {
  maxSizeScript: 65536,
  maxNumberScripts: 20,
  maxNumberRedirects: 4,
  redirect: "any",
  suspended: false,
  suspendReason: null,
  maxRunMessages: 50000,
};

const INITIAL: ScriptsState = {
  status: "idle",
  scripts: [],
  state: null,
  contents: {},
  ruleSet: { rules: [] },
  mailboxes: [],
  ownAddresses: [],
  limits: DEFAULT_LIMITS,
  saving: [],
  runs: {},
};

/** Why a write failed: a SetError, the state changed elsewhere, or no answer. */
export type SaveFailure =
  | { kind: "setError"; error: SieveSetError }
  | { kind: "stateMismatch" }
  | { kind: "network"; error: unknown };

export class SaveError extends Error {
  readonly failure: SaveFailure;
  constructor(failure: SaveFailure) {
    super(failure.kind);
    this.name = "SaveError";
    this.failure = failure;
  }
}

export interface CheckResult {
  errors: SieveDiagnostic[];
  warnings: SieveDiagnostic[];
  /** The first error's text when the server gave no diagnostics. */
  description: string | null;
}

export function limitsFrom(session: Session | null): Limits {
  if (!session) return DEFAULT_LIMITS;
  const sieve = accountCapability<SieveAccountCapability>(session, SIEVE_CAPABILITY);
  const rustpost = accountCapability<RustPostSieveCapability>(session, RUSTPOST_SIEVE_CAPABILITY);
  return {
    maxSizeScript: sieve?.maxSizeScript ?? DEFAULT_LIMITS.maxSizeScript,
    maxNumberScripts: sieve?.maxNumberScripts ?? null,
    maxNumberRedirects: sieve?.maxNumberRedirects ?? DEFAULT_LIMITS.maxNumberRedirects,
    redirect: rustpost?.redirect ?? "any",
    suspended: rustpost?.suspended ?? false,
    suspendReason: rustpost?.suspendReason ?? null,
    maxRunMessages: rustpost?.maxRunMessages ?? DEFAULT_LIMITS.maxRunMessages,
  };
}

/** The UTF-8 size of a script, as the server counts it (after CRLF line ends). */
export function scriptBytes(text: string): number {
  return new TextEncoder().encode(text.replace(/\r?\n/g, "\r\n")).length;
}

export function ruleScriptOf(state: Pick<ScriptsState, "scripts">): SieveScript | null {
  return state.scripts.find((script) => script.name === RULES_SCRIPT_NAME) ?? null;
}

export function activeScriptOf(state: Pick<ScriptsState, "scripts">): SieveScript | null {
  return state.scripts.find((script) => script.isActive) ?? null;
}

export type RulesView =
  /** The rule list; `banner` when the rules exist but do not run. */
  | { kind: "rules"; banner: "otherActive" | "noneActive" | null }
  /** The raw editor on `script` (sieve.md 7.5). */
  | { kind: "raw"; script: SieveScript | null; reason: "handWritten" | "changed" };

/** What the Rules page shows for these scripts. */
export function rulesView(state: Pick<ScriptsState, "scripts" | "ruleSet">): RulesView {
  const rules = ruleScriptOf(state);
  const active = activeScriptOf(state);
  if (rules && state.ruleSet === null) return { kind: "raw", script: active ?? rules, reason: active && active.id !== rules.id ? "handWritten" : "changed" };
  if (active && (!rules || active.id !== rules.id)) {
    return rules ? { kind: "rules", banner: "otherActive" } : { kind: "raw", script: active, reason: "handWritten" };
  }
  if (rules && !active) return { kind: "rules", banner: "noneActive" };
  return { kind: "rules", banner: null };
}

/** `name (backup YYYY-MM-DD)`, with a counter when that name is taken. */
export function backupName(name: string, taken: readonly string[], now = new Date()): string {
  const date = now.toISOString().slice(0, 10);
  const base = `${name} (backup ${date})`;
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${name} (backup ${date} ${n})`;
    if (!taken.includes(candidate)) return candidate;
  }
}

export class ScriptsStore {
  readonly client: JmapClient;
  readonly accountId: Id;
  #state: ScriptsState = INITIAL;
  #listeners = new Set<() => void>();
  #session: Session | null = null;
  /** Writes run one after another, each with the state the previous one left. */
  #queue: Promise<unknown> = Promise.resolve();
  #loading: Promise<void> | null = null;
  #timers = new Map<Id, ReturnType<typeof setTimeout>>();
  /** Runs started from this window, whose end is announced. */
  readonly watched = new Set<Id>();

  constructor(client: JmapClient, accountId: Id) {
    this.client = client;
    this.accountId = accountId;
  }

  getState = (): ScriptsState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<ScriptsState>) {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  setSession(session: Session | null): void {
    this.#session = session;
    this.#set({ limits: limitsFrom(session) });
  }

  /** Scripts, folders and addresses; then the content of the active and the rule script. */
  load(): Promise<void> {
    this.#loading ??= this.#load().finally(() => {
      this.#loading = null;
    });
    return this.#loading;
  }

  async #load(): Promise<void> {
    if (this.#state.status !== "ready") this.#set({ status: "loading" });
    try {
      const batch = this.client.batch();
      const scripts = batch.call("SieveScript/get", { accountId: this.accountId, ids: null, properties: SCRIPT_PROPERTIES });
      const session = this.#session ?? (await this.client.session());
      // The notes folder says what it is only on servers with notes (virtual-folders.md 7).
      const properties: (keyof Mailbox)[] = session.capabilities[NOTES_CAPABILITY] ? [...MAILBOX_PROPERTIES, "isNotes"] : MAILBOX_PROPERTIES;
      const mailboxes = batch.call("Mailbox/get", { accountId: this.accountId, ids: null, properties });
      const identities = batch.call("Identity/get", { accountId: this.accountId, ids: null, properties: ["id", "email"] });
      const result = await batch.send();
      const scriptList = result.get(scripts);
      let ownAddresses: string[] = [];
      try {
        ownAddresses = result.get(identities).list.map((identity) => identity.email);
      } catch {
        // Without submission rights the own-address check only knows the login.
      }
      await this.#applyScripts(scriptList.list, scriptList.state);
      this.#set({ status: "ready", mailboxes: result.get(mailboxes).list, ownAddresses });
    } catch (error) {
      if (this.#state.status !== "ready") this.#set({ status: "error" });
      throw error;
    }
  }

  /** Re-reads only the state (`ids: []`) and reloads when something changed elsewhere. */
  async checkState(): Promise<void> {
    if (this.#state.status !== "ready") return;
    const response = await this.client.call("SieveScript/get", { accountId: this.accountId, ids: [], properties: ["id"] });
    if (response.state !== this.#state.state) await this.load();
  }

  async #applyScripts(scripts: SieveScript[], state: string): Promise<void> {
    const wanted = scripts.filter((script) => script.isActive || script.name === RULES_SCRIPT_NAME);
    const contents: Record<Id, string> = {};
    for (const script of wanted) contents[script.blobId] = this.#state.contents[script.blobId] ?? (await this.content(script));
    const rules = scripts.find((script) => script.name === RULES_SCRIPT_NAME);
    const ruleSet = rules ? readBack(contents[rules.blobId] ?? "") : { rules: [] };
    this.#set({ scripts, state, contents: { ...this.#state.contents, ...contents }, ruleSet });
  }

  /** Downloads a script's content (`/jmap/download/…`, type application/sieve). */
  async content(script: Pick<SieveScript, "blobId" | "name">): Promise<string> {
    const cached = this.#state.contents[script.blobId];
    if (cached !== undefined) return cached;
    const session = this.#session ?? (await this.client.session());
    const url = this.client.downloadUrl(session, this.accountId, script.blobId, `${script.name}.sieve`, SIEVE_TYPE);
    const response = await fetch(url, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`download failed: ${response.status}`);
    const text = new TextDecoder().decode(await response.arrayBuffer());
    this.#set({ contents: { ...this.#state.contents, [script.blobId]: text } });
    return text;
  }

  #enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(job, job);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async #upload(text: string): Promise<Id> {
    try {
      const uploaded = await this.client.upload(new Blob([text.replace(/\r?\n/g, "\r\n")], { type: SIEVE_TYPE }), SIEVE_TYPE);
      return uploaded.blobId;
    } catch (error) {
      throw new SaveError({ kind: "network", error });
    }
  }

  /**
   * One `SieveScript/set` with `ifInState`, then `SieveScript/get` in the same
   * request, so the list and the new blob ids arrive in one round trip.
   * Throws a SaveError; a stateMismatch reloads first.
   */
  async #write(args: Record<string, unknown>, extra?: (batch: ReturnType<JmapClient["batch"]>) => void): Promise<void> {
    const batch = this.client.batch();
    extra?.(batch);
    const set = batch.call("SieveScript/set", { accountId: this.accountId, ifInState: this.#state.state, ...args });
    const get = batch.call("SieveScript/get", { accountId: this.accountId, ids: null, properties: SCRIPT_PROPERTIES });
    let result;
    try {
      result = await batch.send();
    } catch (error) {
      throw new SaveError({ kind: "network", error });
    }
    let response;
    try {
      response = result.get(set);
    } catch (error) {
      if (error instanceof MethodError && error.type === "stateMismatch") {
        await this.load().catch(() => undefined);
        throw new SaveError({ kind: "stateMismatch" });
      }
      throw new SaveError({ kind: "network", error });
    }
    const failed = Object.values({ ...response.notCreated, ...response.notUpdated, ...response.notDestroyed })[0];
    const list = result.get(get);
    await this.#applyScripts(list.list, list.state);
    if (failed) throw new SaveError({ kind: "setError", error: failed });
  }

  /**
   * Saves the rules: regenerates `rustpost-rules`, uploads it, writes it and
   * activates it if needed. The list shows `next` at once; a failure puts the
   * previous rules back and throws.
   */
  saveRules(next: RuleSet, changed: Id[] = []): Promise<void> {
    const previous = this.#state.ruleSet;
    this.#set({ ruleSet: next, saving: [...this.#state.saving, ...changed] });
    const done = () => this.#set({ saving: this.#state.saving.filter((id) => !changed.includes(id)) });
    return this.#enqueue(async () => {
      try {
        const text = generate(next);
        const blobId = await this.#upload(text);
        const existing = ruleScriptOf(this.#state);
        const activate = existing?.isActive ? {} : { onSuccessActivateScript: existing ? existing.id : "#rules" };
        await this.#write(existing ? { update: { [existing.id]: { blobId } }, ...activate } : { create: { rules: { name: RULES_SCRIPT_NAME, blobId } }, ...activate });
      } catch (error) {
        if (!(error instanceof SaveError && error.failure.kind === "stateMismatch")) this.#set({ ruleSet: previous });
        throw error;
      } finally {
        done();
      }
    });
  }

  /** Makes the rule script the active one ("Use my rules"). */
  useRules(): Promise<void> {
    const rules = ruleScriptOf(this.#state);
    if (!rules) return Promise.resolve();
    return this.#enqueue(() => this.#write({ onSuccessActivateScript: rules.id }));
  }

  /** Upload and `SieveScript/validate`: errors and warnings with line and column. */
  async check(text: string): Promise<CheckResult> {
    const blobId = await this.#upload(text);
    const response = await this.client.call("SieveScript/validate", { accountId: this.accountId, blobId });
    return {
      errors: response.error ? (response.error.rustpostDiagnostics ?? []) : [],
      warnings: response.rustpostWarnings ?? [],
      description: response.error && !response.error.rustpostDiagnostics?.length ? (response.error.description ?? response.error.type) : null,
    };
  }

  /**
   * Saves a script's text (the raw editor): validate and set in one request.
   * `script` null creates `name` and activates it. Returns the warnings.
   */
  saveScript(script: SieveScript | null, name: string, text: string): Promise<SieveDiagnostic[]> {
    return this.#enqueue(async () => {
      const blobId = await this.#upload(text);
      let warnings: SieveDiagnostic[] = [];
      const batch = this.client.batch();
      const validate = batch.call("SieveScript/validate", { accountId: this.accountId, blobId });
      const set = batch.call("SieveScript/set", {
        accountId: this.accountId,
        ifInState: this.#state.state,
        ...(script ? { update: { [script.id]: { blobId } } } : { create: { raw: { name, blobId } }, onSuccessActivateScript: "#raw" }),
      });
      const get = batch.call("SieveScript/get", { accountId: this.accountId, ids: null, properties: SCRIPT_PROPERTIES });
      let result;
      try {
        result = await batch.send();
      } catch (error) {
        throw new SaveError({ kind: "network", error });
      }
      try {
        warnings = result.get(validate).rustpostWarnings ?? [];
      } catch {
        // Validation is advisory here; the set below decides.
      }
      let response;
      try {
        response = result.get(set);
      } catch (error) {
        if (error instanceof MethodError && error.type === "stateMismatch") {
          await this.load().catch(() => undefined);
          throw new SaveError({ kind: "stateMismatch" });
        }
        throw new SaveError({ kind: "network", error });
      }
      const list = result.get(get);
      await this.#applyScripts(list.list, list.state);
      const failed = Object.values({ ...response.notCreated, ...response.notUpdated })[0];
      if (failed) throw new SaveError({ kind: "setError", error: failed });
      return warnings;
    });
  }

  /**
   * "Start over with rules" (sieve.md 7.5): a broken `rustpost-rules` is
   * renamed to a dated backup, an empty rule script is created and
   * activated. Nothing is deleted.
   */
  startOver(now = new Date()): Promise<void> {
    return this.#enqueue(async () => {
      const blobId = await this.#upload(generate({ rules: [] }));
      const existing = ruleScriptOf(this.#state);
      const names = this.#state.scripts.map((script) => script.name);
      if (existing) {
        // Renamed first, in its own call: within one call creations run before updates.
        await this.#write({ update: { [existing.id]: { name: backupName(existing.name, names, now) } } });
      }
      await this.#write({ create: { rules: { name: RULES_SCRIPT_NAME, blobId } }, onSuccessActivateScript: "#rules" });
    });
  }

  /** The Scripts dialog: choose the active script, or none. */
  activate(id: Id | null): Promise<void> {
    return this.#enqueue(() => this.#write(id ? { onSuccessActivateScript: id } : { onSuccessDeactivateScript: true }));
  }

  rename(id: Id, name: string): Promise<void> {
    return this.#enqueue(() => this.#write({ update: { [id]: { name } } }));
  }

  destroy(id: Id): Promise<void> {
    return this.#enqueue(() => this.#write({ destroy: [id] }));
  }

  /** "Upload a script": creates it, inactive. */
  create(name: string, text: string): Promise<void> {
    return this.#enqueue(async () => {
      const blobId = await this.#upload(text);
      await this.#write({ create: { upload: { name, blobId } } });
    });
  }

  // Runs ----------------------------------------------------------------------

  /** Starts "Run on a folder" for one rule and polls it until it ends. */
  async startRun(rule: Rule, mailboxId: Id): Promise<SieveRun> {
    const script = oneRuleScript(rule);
    if (!script) throw new SaveError({ kind: "setError", error: { type: "invalidProperties", properties: ["script"] } });
    let response;
    try {
      response = await this.client.call("SieveRun/set", { accountId: this.accountId, create: { run: { mailboxId, name: rule.name, script } } });
    } catch (error) {
      throw new SaveError({ kind: "network", error });
    }
    const failed = response.notCreated?.run;
    if (failed) throw new SaveError({ kind: "setError", error: failed });
    const created = response.created!.run!;
    const run: SieveRun = {
      id: created.id!,
      mailboxId,
      name: rule.name,
      state: created.state ?? "queued",
      total: created.total ?? 0,
      processed: 0,
      matched: 0,
      error: null,
      createdAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.watched.add(run.id);
    this.#set({ runs: { ...this.#state.runs, [run.id]: run } });
    this.#poll(run.id);
    return run;
  }

  #poll(id: Id) {
    clearTimeout(this.#timers.get(id));
    this.#timers.set(
      id,
      setTimeout(() => {
        void this.client
          .call("SieveRun/get", { accountId: this.accountId, ids: [id] })
          .then((response) => {
            const run = response.list[0];
            if (!run) {
              this.#timers.delete(id);
              return;
            }
            this.#set({ runs: { ...this.#state.runs, [id]: run } });
            if (run.state === "queued" || run.state === "running") this.#poll(id);
            else this.#timers.delete(id);
          })
          .catch(() => this.#poll(id));
      }, RUN_POLL_MS),
    );
  }

  /** Cancel stops a queued or running run (it ends `cancelled`). */
  async cancelRun(id: Id): Promise<void> {
    await this.client.call("SieveRun/set", { accountId: this.accountId, destroy: [id] });
    const run = this.#state.runs[id];
    if (run) this.#set({ runs: { ...this.#state.runs, [id]: { ...run, state: "cancelled" } } });
  }

  dispose(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}

const stores = new Map<string, ScriptsStore>();

export function scriptsStore(client: JmapClient, accountId: Id): ScriptsStore {
  let store = stores.get(accountId);
  if (!store) {
    store = new ScriptsStore(client, accountId);
    stores.set(accountId, store);
  }
  return store;
}

/** Tests start every app with a fresh mock server. */
export function resetScriptsStores(): void {
  for (const store of stores.values()) store.dispose();
  stores.clear();
}

export function useScripts<T>(store: ScriptsStore, select: (state: ScriptsState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.getState()), () => select(store.getState()));
}
