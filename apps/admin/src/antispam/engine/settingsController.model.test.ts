import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import type { EngineDocument, EngineSettings } from "../../api/engine.ts";
import { effectiveAt, effectiveDocument, getPath, sameJson, setPath } from "./document.ts";
import { EngineSettingsController, canSave, draftOf, type Timers } from "./settingsController.ts";

/**
 * Model test of EngineSettingsController: a fake server with
 * compare-and-set, another tab that saves too, and a network that answers
 * late, in any order, loses requests before or after the server acted,
 * lets aborted requests reach the server, and runs out of time. Every rule
 * of the controller is checked after every step; a failure prints the seed
 * and the trace.
 */

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LIMIT = 1000;

const initialDocument = (): EngineDocument =>
  ({
    mode: "native",
    observe: false,
    limits: { maxUrls: 200, maxMimeParts: 200 },
    analyzers: {},
    rules: {},
    categories: {},
    rspamd: { url: "http://127.0.0.1:11333", password: "", breaker: { failures: 5, openSeconds: 30 } },
    // A section this console does not know: it must survive every save.
    classify: { enabled: false, labels: ["rp-finance"] },
  }) as unknown as EngineDocument;

/** Paths the administrator edits, with the values they pick from. */
const FIELDS: [string, unknown[]][] = [
  ["observe", [true, false]],
  ["limits.maxUrls", [0, 50, 200, 300]],
  ["rspamd.url", ["http://127.0.0.1:11333", "http://rspamd.test:11333"]],
  ["rules.URL_IP", [undefined, { weight: 2 }, { enabled: false }]],
  // Analyzers and caps: missing means their defaults; the panels write them whole, defaults filled in.
  [
    "analyzers.bayes",
    [
      undefined,
      { enabled: false, multiplier: 1, observe: false },
      { enabled: true, multiplier: 2, observe: false },
      { enabled: true, multiplier: 1, observe: false },
      { enabled: true, multiplier: 1, observe: true },
    ],
  ],
  [
    "analyzers.llm",
    [
      undefined,
      { enabled: false, multiplier: 1, observe: true },
      { enabled: true, multiplier: 1, observe: true },
      { enabled: true, multiplier: 1, observe: false },
    ],
  ],
  ["categories.url", [undefined, { maxPositive: 5, maxNegative: 0 }, { maxPositive: 6, maxNegative: 0 }, { maxPositive: 7, maxNegative: -1 }]],
  // A parent and one of its children.
  [
    "rspamd.breaker",
    [
      { failures: 5, openSeconds: 30 },
      { failures: 9, openSeconds: 30 },
    ],
  ],
  ["rspamd.breaker.failures", [3, 5, 9]],
];

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}.`);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function withoutEmpty(value: unknown): unknown {
  if (!isObject(value)) return value;
  const kept: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    const clean = withoutEmpty(inner);
    if (!(isObject(clean) && Object.keys(clean).length === 0)) kept[key] = clean;
  }
  return kept;
}

/** The leaves where `next` differs from `current`, as [path, value]. */
function leafChanges(current: unknown, next: unknown, path: string): [string, unknown][] {
  if (sameJson(current, next)) return [];
  // An object where there was none, or none where there was one, is its leaves.
  if ((isObject(current) || current === undefined) && (isObject(next) || next === undefined)) {
    const before = isObject(current) ? current : {};
    const after = isObject(next) ? next : {};
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) => leafChanges(before[key], after[key], `${path}.${key}`));
  }
  return [[path, next]];
}

/** The value `path` has in `settings` with every other edit applied, as the server applies it. */
function reference(settings: unknown, edits: Readonly<Record<string, unknown>>, path: string): unknown {
  let document = settings;
  for (const [other, value] of Object.entries(edits)) if (!under(other, path)) document = setPath(document, other, value);
  return effectiveAt(document, path);
}

/** What a value at `path` means, as the server applies it (a missing analyzer or cap: its defaults). */
const meaning = (path: string, value: unknown) => effectiveAt(setPath({}, path, value), path);

/** A cap the server takes: both bounds. */
const partialCap = (document: unknown) =>
  Object.values((getPath(document, "categories") as Record<string, Record<string, unknown>> | undefined) ?? {}).some(
    (cap) => typeof cap?.maxPositive !== "number" || typeof cap?.maxNegative !== "number",
  );

class FakeServer {
  version = 0;
  document = initialDocument();
  history = new Map<number, EngineDocument>([[0, initialDocument()]]);

  view(): EngineSettings {
    return { settings: this.document, version: this.version, source: this.version ? "database" : "default", updatedAt: null, analyzers: [] };
  }

  #commit(document: EngineDocument) {
    this.version += 1;
    this.document = document;
    this.history.set(this.version, document);
  }

  save(document: EngineDocument, expected: number): EngineSettings {
    if (expected !== this.version) throw new ProblemError(409, { code: "engine.settings_changed" }, null);
    if (getPath(document, "limits.maxUrls") === 0) {
      throw new ProblemError(422, { code: "request.invalid", errors: [{ field: "limits.maxUrls", code: "value.range" }] } as { code: string }, null);
    }
    this.#commit(document);
    return this.view();
  }

  reset(expected: number): EngineSettings {
    if (expected !== this.version) throw new ProblemError(409, { code: "engine.settings_changed" }, null);
    this.#commit({ ...this.document, rules: {}, categories: {} });
    return this.view();
  }

  otherTab(path: string, value: unknown) {
    this.#commit(setPath(this.document, path, value));
  }
}

interface Pending {
  id: number;
  sentAt: number;
  kind: "load" | "save" | "reset";
  act: () => EngineSettings;
  acted: boolean;
  result?: { ok: true; value: EngineSettings } | { ok: false; error: unknown };
  signal: AbortSignal;
  resolve: (value: EngineSettings) => void;
  reject: (error: unknown) => void;
}

class FakeTimers implements Timers {
  now = 0;
  #next = 1;
  readonly due = new Map<number, { at: number; callback: () => void }>();
  set(callback: () => void, ms: number) {
    const id = this.#next++;
    this.due.set(id, { at: this.now + ms, callback });
    return id;
  }
  clear(handle: unknown) {
    this.due.delete(handle as number);
  }
  advance(ms: number) {
    this.now += ms;
    for (const [id, timer] of [...this.due]) {
      if (timer.at <= this.now) {
        this.due.delete(id);
        timer.callback();
      }
    }
  }
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

async function run(seed: number, steps: number): Promise<void> {
  const random = rng(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const server = new FakeServer();
  const timers = new FakeTimers();
  const pending: Pending[] = [];
  const trace: string[] = [];
  const failures: string[] = [];
  let ids = 0;
  let disposed = false;
  let conflict = false;
  let callsAfterDispose = 0;
  // Set by the IO when a request leaves, checked by the main loop.
  let sentWrong: string | null = null;

  const controllerRef: { current: EngineSettingsController | null } = { current: null };
  const send = (kind: Pending["kind"], act: () => EngineSettings, signal: AbortSignal) =>
    new Promise<EngineSettings>((resolve, reject) => {
      if (disposed) callsAfterDispose += 1;
      const request: Pending = { id: ++ids, sentAt: timers.now, kind, act, acted: false, signal, resolve, reject };
      pending.push(request);
      trace.push(`  -> ${kind} #${ids}`);
      // Rule 2: no request leaves while another is in flight, a conflict is
      // pending, or (for a save) something typed is invalid; a reset needs no edits.
      if (pending.some((other) => other !== request && !other.signal.aborted)) {
        if (kind !== "load") sentWrong = `${kind} sent while another request is in flight`;
      }
      if (kind !== "load" && conflict) sentWrong = `${kind} sent during a conflict`;
      const state = controllerRef.current?.getState();
      if (kind === "save" && state && Object.keys(state.invalid).length > 0) sentWrong = "save sent with invalid text";
      if (kind === "reset" && state && Object.keys(state.edits).length > 0) sentWrong = "reset sent over edits";
      // Like fetch: an abort rejects at once, though the request may still reach the server.
      signal.addEventListener(
        "abort",
        () => {
          if (kind !== "load" && !disposed && timers.now - request.sentAt < LIMIT) sentWrong = `${kind} #${request.id} abandoned`;
          reject(new DOMException("aborted", "AbortError"));
        },
        { once: true },
      );
    });
  const controller = new EngineSettingsController(
    {
      load: (signal) => send("load", () => server.view(), signal),
      save: (document, expected, signal) => {
        const state = controllerRef.current!.getState();
        // The request carries the state of the moment it is sent (rule 2).
        if (expected !== state.base?.version) sentWrong = `save sent with version ${expected}, shown ${state.base?.version}`;
        else if (!sameJson(document, draftOf(state))) sentWrong = "save sent something other than the draft";
        else if (partialCap(document)) sentWrong = "save sent a cap the server refuses";
        else if (!sameJson(getPath(document, "classify"), getPath(server.history.get(expected), "classify"))) sentWrong = "save dropped a section";
        const copy = structuredClone(document);
        return send("save", () => server.save(copy, expected), signal);
      },
      resetWeights: (expected, signal) => send("reset", () => server.reset(expected), signal),
    },
    { timers, limitMs: LIMIT },
  );
  controllerRef.current = controller;

  /** What the administrator meant, by path, while it is an edit. */
  const intent = new Map<string, unknown>();
  let lastVersion = -1;
  let lastSaved = 0;
  /** The fields a conflict reload must name, once it answered. */
  let expectedOverlap: string[] | null = null;
  /** The fields any other load must name, once it answered. */
  let expectedNamed: string[] | null = null;
  let expectFieldError = false;
  let frozen: unknown = null;

  const check = () => {
    const state = controller.getState();
    if (sentWrong) failures.push(sentWrong);
    sentWrong = null;
    if (disposed) {
      if (state !== frozen) failures.push("state changed after dispose");
      if (callsAfterDispose > 0) failures.push("request sent after dispose");
      if (pending.some((request) => !request.signal.aborted)) failures.push("a request outlived dispose");
      return;
    }
    // Rule 4: a refused save stops saves until a reload answers.
    if (state.base && state.conflict !== conflict) failures.push(`conflict is ${state.conflict}, expected ${conflict}`);
    const live = pending.filter((request) => !request.signal.aborted);
    const saving = live.some((request) => request.kind === "save");
    // Rule 1: an edit is a change (a save in flight may still change what the server has).
    for (const path of Object.keys(state.edits)) {
      if (state.base && !saving && sameJson(reference(state.base.settings, state.edits, path), meaning(path, state.edits[path])))
        failures.push(`edit of ${path} equals the server's`);
    }
    if (expectedOverlap) {
      const named = state.overlap ?? [];
      const related = (a: string, b: string) => under(a, b) || under(b, a);
      for (const leaf of expectedOverlap)
        if (!named.some((path) => related(path, leaf))) failures.push(`overlap misses ${leaf}: ${JSON.stringify(named)}`);
      for (const path of named)
        if (!expectedOverlap.some((leaf) => related(path, leaf))) failures.push(`overlap names ${path}, which only one side changed`);
      expectedOverlap = null;
    }
    if (expectedNamed) {
      const named = state.overlap ?? [];
      const related = (a: string, b: string) => under(a, b) || under(b, a);
      for (const leaf of expectedNamed) if (!named.some((path) => related(path, leaf))) failures.push(`a load did not name ${leaf}: ${JSON.stringify(named)}`);
      expectedNamed = null;
    }
    // Rule 6: a successful save leaves no field error; a refused one names its field.
    if (state.saved > lastSaved && Object.keys(state.fieldErrors).length > 0) failures.push("field errors left after a successful save");
    lastSaved = state.saved;
    if (expectFieldError && !state.fieldErrors["limits.maxUrls"]) failures.push("a refused field has no error");
    expectFieldError = false;
    // Rule 7: nothing runs past its time limit.
    for (const request of pending) {
      if (!request.signal.aborted && timers.now - request.sentAt >= LIMIT) failures.push(`${request.kind} #${request.id} ran past its limit`);
    }
    // Rule 5: never back to an older version, and only what the server had.
    if (state.base) {
      if (state.base.version < lastVersion) failures.push(`version went back from ${lastVersion} to ${state.base.version}`);
      lastVersion = state.base.version;
      if (!sameJson(state.base.settings, server.history.get(state.base.version))) failures.push("shown settings are not the server's");
    }
    // Rule 1: an edit is never lost, and nothing nobody chose is shown (or saved):
    // with no save in flight, the draft is the server's settings plus the intended leaves.
    const draft = draftOf(state);
    if (draft && partialCap(draft)) failures.push(`a cap lost a bound: ${JSON.stringify(getPath(draft, "categories"))}`);
    if (state.base && !saving) {
      let expected: unknown = effectiveDocument(state.base.settings);
      for (const [leaf, value] of intent) expected = setPath(expected, leaf, value);
      // As the server applies them: an empty object and none mean the same, a missing analyzer or cap its defaults.
      if (!sameJson(withoutEmpty(effectiveDocument(draft)), withoutEmpty(effectiveDocument(expected))))
        failures.push(`the draft is not the server's settings plus the edits: ${JSON.stringify(draft)} vs ${JSON.stringify(expected)}`);
    }
    for (const [path, value] of intent) {
      if (!sameJson(effectiveAt(draft, path), value))
        failures.push(
          `edit of ${path} lost: meant ${JSON.stringify(value)}, draft ${JSON.stringify(getPath(draft, path))}, edits ${JSON.stringify(state.edits)}, base ${JSON.stringify(getPath(state.base?.settings, path))}`,
        );
      else if (!saving && state.base && sameJson(effectiveAt(state.base.settings, path), value)) intent.delete(path);
    }
    // Rule 2: one request at a time, and busy says so.
    if (live.length > 1) failures.push(`${live.length} requests in flight`);
    if ((state.busy !== null) !== live.length > 0) failures.push(`busy is ${state.busy} with ${live.length} requests in flight`);
    // Rule 7: nothing outlives its time limit.
    if (timers.due.size > live.length) failures.push("a timer outlived its request");
  };

  const settle = (request: Pending, result: Pending["result"]) => {
    pending.splice(pending.indexOf(request), 1);
    if (!result || request.signal.aborted) return;
    const code = !result.ok && result.error instanceof ProblemError ? result.error.code : null;
    if (request.kind !== "load" && code === "engine.settings_changed") conflict = true;
    if (request.kind === "load" && result.ok) {
      // Rule 4: the reload after a conflict names exactly the fields both
      // changed differently; any other load names them too.
      const shown = controllerRef.current!.getState().base;
      if (shown) {
        const both = [...intent].filter(([leaf, meant]) => {
          const before = effectiveAt(shown.settings, leaf);
          const now = effectiveAt((result.value as EngineSettings).settings, leaf);
          return !sameJson(before, now) && !sameJson(meant, now);
        });
        if (conflict) expectedOverlap = both.map(([leaf]) => leaf);
        else expectedNamed = both.map(([leaf]) => leaf);
      }
    }
    if (request.kind === "load" && result.ok) conflict = false;
    if (request.kind === "save" && code === "request.invalid") expectFieldError = true;
    if (result.ok) request.resolve(result.value);
    else request.reject(result.error);
  };
  const act = (request: Pending) => {
    if (request.acted) return;
    request.acted = true;
    try {
      request.result = { ok: true, value: structuredClone(request.act()) };
    } catch (error) {
      request.result = { ok: false, error };
    }
  };

  void controller.load();
  check();
  for (let step = 0; step < steps && failures.length === 0; step++) {
    const state = controller.getState();
    const roll = random();
    if (disposed) {
      trace.push("user acts after dispose");
      controller.set("observe", true);
      void controller.save();
      void controller.load();
    } else if (roll < 0.22) {
      const [path, values] = pick(FIELDS);
      const value = pick(values);
      trace.push(`set ${path} = ${JSON.stringify(value)}`);
      const editsBefore = Object.keys(state.edits).sort();
      const noChange = Boolean(state.base) && leafChanges(effectiveAt(draftOf(state), path), meaning(path, value), path).length === 0;
      controller.set(path, value);
      // Rule 1: a field without an edit set to what it shows is no change.
      if (
        noChange &&
        !editsBefore.some((other) => under(other, path) || under(path, other)) &&
        !sameJson(Object.keys(controller.getState().edits).sort(), editsBefore)
      ) {
        failures.push(`setting ${path} to what it shows made an edit`);
      }
      if (state.base) {
        // The administrator means the leaves this changes, nothing else.
        for (const [leaf, meant] of leafChanges(effectiveAt(draftOf(state), path), meaning(path, value), path)) {
          // Within a value already meant as a whole, the whole changes; else the leaf replaces what lies below it.
          const whole = [...intent.keys()].find((other) => other !== leaf && under(leaf, other));
          if (whole) {
            intent.set(whole, setPath(intent.get(whole), leaf.slice(whole.length + 1), meant));
            continue;
          }
          for (const other of [...intent.keys()]) if (under(other, leaf)) intent.delete(other);
          intent.set(leaf, meant);
        }
      }
      const after = controller.getState();
      if (Object.keys(after.invalid).some((other) => under(other, path))) failures.push(`set ${path} left its invalid text`);
      if (Object.keys(after.fieldErrors).some((other) => under(other, path))) failures.push(`set ${path} left its field error`);
    } else if (roll < 0.25) {
      trace.push("type invalid text in limits.maxMimeParts");
      controller.setInvalid("limits.maxMimeParts", "abc");
    } else if (roll < 0.28) {
      trace.push("fix limits.maxMimeParts");
      controller.set("limits.maxMimeParts", 100);
      if (state.base && getPath(draftOf(state), "limits.maxMimeParts") !== 100) intent.set("limits.maxMimeParts", 100);
    } else if (roll < 0.3) {
      trace.push("discard");
      controller.discard();
      intent.clear();
      const after = controller.getState();
      if (Object.keys(after.invalid).length > 0 || Object.keys(after.fieldErrors).length > 0)
        failures.push("discard left invalid text or field errors");
    } else if (roll < 0.4) {
      trace.push(`save (can: ${canSave(state)}, conflict: ${state.conflict})`);
      void controller.save();
    } else if (roll < 0.43) {
      trace.push("reset weights");
      void controller.resetWeights();
    } else if (roll < 0.47) {
      trace.push("reload");
      void controller.load();
    } else if (roll < 0.53) {
      const [path, values] = pick(FIELDS);
      const value = pick(values);
      if (getPath(server.document, path) !== 0) {
        trace.push(`other tab saves ${path} = ${JSON.stringify(value)}`);
        server.otherTab(path, value);
      }
    } else if (roll < 0.75 && pending.length > 0) {
      const request = pick(pending);
      trace.push(`answer ${request.kind} #${request.id}${request.signal.aborted ? " (aborted)" : ""}`);
      // An aborted request may still have reached the server.
      if (!request.signal.aborted || random() < 0.5) act(request);
      settle(request, request.result ?? { ok: false, error: new NetworkError(new Error("lost")) });
    } else if (roll < 0.8 && pending.length > 0) {
      const request = pick(pending);
      trace.push(`server acts on ${request.kind} #${request.id}, answer still on its way`);
      act(request);
    } else if (roll < 0.85 && pending.length > 0) {
      const request = pick(pending);
      const after = random() < 0.5;
      trace.push(`${request.kind} #${request.id} lost ${after ? "after" : "before"} the server acted`);
      if (after) act(request);
      settle(request, { ok: false, error: new NetworkError(new Error("lost")) });
    } else if (roll < 0.95) {
      const ms = Math.floor(random() * LIMIT * 0.8);
      trace.push(`time passes ${ms} ms`);
      timers.advance(ms);
    } else if (roll < 0.96) {
      trace.push("dispose");
      disposed = true;
      controller.dispose();
      frozen = controller.getState();
    }
    await flush();
    check();
  }
  if (failures.length > 0) {
    throw new Error(`seed ${seed}: ${failures.join("; ")}\n${trace.slice(-Number(process.env.TRACE ?? 60)).join("\n")}`);
  }
}

describe("engine settings controller: model", () => {
  it("keeps its rules under random interleavings", async () => {
    const seeds = Number(process.env.MODEL_SEEDS ?? 400);
    const first = Number(process.env.MODEL_SEED ?? 1);
    for (let seed = first; seed < first + seeds; seed++) await run(seed, 140);
    expect(true).toBe(true);
  }, 120_000);
});
