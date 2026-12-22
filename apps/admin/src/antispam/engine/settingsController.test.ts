import { ProblemError } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import type { EngineDocument, EngineSettings } from "../../api/engine.ts";
import { setPath } from "./document.ts";
import { EngineSettingsController, canSave, draftOf, isDirty, TimeoutError, type Timers } from "./settingsController.ts";

/** Direct cases of EngineSettingsController, one per rule a reviewer or the model named. */

const doc = (patch: Record<string, unknown> = {}): EngineDocument =>
  ({ mode: "native", observe: false, limits: { maxUrls: 200 }, rules: {}, classify: { enabled: true }, ...patch }) as unknown as EngineDocument;
const view = (settings: EngineDocument, version: number): EngineSettings => ({
  settings,
  version,
  source: "database",
  updatedAt: null,
  analyzers: [],
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const manual = (): Timers & { fire: () => void } => {
  const callbacks: (() => void)[] = [];
  return {
    set: (callback) => callbacks.push(callback),
    clear: () => {},
    fire: () => callbacks.splice(0).forEach((callback) => callback()),
  };
};

function setup() {
  const loads: ReturnType<typeof deferred<EngineSettings>>[] = [];
  const saves: { settings: EngineDocument; expected: number; answer: ReturnType<typeof deferred<EngineSettings>> }[] = [];
  const timers = manual();
  const controller = new EngineSettingsController(
    {
      load: () => {
        const answer = deferred<EngineSettings>();
        loads.push(answer);
        return answer.promise;
      },
      save: (settings, expected) => {
        const answer = deferred<EngineSettings>();
        saves.push({ settings, expected, answer });
        return answer.promise;
      },
      resetWeights: () => deferred<EngineSettings>().promise,
    },
    { timers },
  );
  return { controller, loads, saves, timers };
}

const tick = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("engine settings controller", () => {
  it("saves the whole document with the shown version, keeping sections it does not know", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 3));
    await tick();
    controller.set("observe", true);
    expect(isDirty(controller.getState())).toBe(true);
    void controller.save();
    expect(saves[0]!.expected).toBe(3);
    expect(saves[0]!.settings).toEqual(doc({ observe: true }));
    saves[0]!.answer.resolve(view(doc({ observe: true }), 4));
    await tick();
    expect(controller.getState().base?.version).toBe(4);
    expect(isDirty(controller.getState())).toBe(false);
    expect(controller.getState().saved).toBe(1);
  });

  it("keeps an edit made while a save is in flight", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("observe", true);
    void controller.save();
    controller.set("limits.maxUrls", 50);
    saves[0]!.answer.resolve(view(doc({ observe: true }), 2));
    await tick();
    expect(controller.getState().edits).toEqual({ "limits.maxUrls": 50 });
    expect(draftOf(controller.getState())).toEqual(doc({ observe: true, limits: { maxUrls: 50 } }));
  });

  it("places field errors at their fields and clears one when it is edited", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("limits.maxUrls", 0);
    controller.set("observe", true);
    void controller.save();
    saves[0]!.answer.reject(
      new ProblemError(
        422,
        {
          code: "request.invalid",
          errors: [
            { field: "limits.maxUrls", code: "value.range" },
            { field: "rules.X.weight", code: "weight.range" },
          ],
        } as { code: string },
        null,
      ),
    );
    await tick();
    expect(controller.getState().fieldErrors).toEqual({ "limits.maxUrls": "value.range", "rules.X.weight": "weight.range" });
    expect(controller.getState().edits).toEqual({ "limits.maxUrls": 0, observe: true });
    controller.set("limits.maxUrls", 20);
    expect(controller.getState().fieldErrors).toEqual({ "rules.X.weight": "weight.range" });
    controller.set("rules.X", { weight: 1 });
    expect(controller.getState().fieldErrors).toEqual({});
  });

  it("stops saving on a conflict, then reloads with the edits on top and names the fields both changed", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("observe", true);
    controller.set("limits.maxUrls", 50);
    void controller.save();
    saves[0]!.answer.reject(new ProblemError(409, { code: "engine.settings_changed" }, null));
    await tick();
    expect(controller.getState().conflict).toBe(true);
    expect(canSave(controller.getState())).toBe(false);
    void controller.save();
    expect(saves).toHaveLength(1);

    void controller.load();
    // The other tab changed maxUrls too, and the mode.
    loads[1]!.resolve(view(setPath(doc({ mode: "shadow" }), "limits.maxUrls", 300), 2));
    await tick();
    const state = controller.getState();
    expect(state.conflict).toBe(false);
    expect(state.overlap).toEqual(["limits.maxUrls"]);
    expect(draftOf(state)).toEqual(doc({ mode: "shadow", observe: true, limits: { maxUrls: 50 } }));
    void controller.save();
    expect(saves[1]!.expected).toBe(2);
  });

  it("refuses to save typed text that is not a value", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.setInvalid("limits.maxUrls", "abc");
    expect(isDirty(controller.getState())).toBe(true);
    expect(canSave(controller.getState())).toBe(false);
    void controller.save();
    expect(saves).toHaveLength(0);
    controller.set("limits.maxUrls", 10);
    expect(controller.getState().invalid).toEqual({});
  });

  it("gives up on a request that takes too long and says so", async () => {
    const { controller, loads, saves, timers } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("observe", true);
    void controller.save();
    timers.fire();
    await tick();
    // The fake does not reject on abort: the controller still must not wait for it.
    expect(saves).toHaveLength(1);
    saves[0]!.answer.reject(new DOMException("aborted", "AbortError"));
    await tick();
    expect(controller.getState().saveError).toBeInstanceOf(TimeoutError);
    expect(controller.getState().busy).toBeNull();
    expect(controller.getState().edits).toEqual({ observe: true });
  });

  it("reports a server without the content filter", async () => {
    const { controller, loads } = setup();
    void controller.load();
    loads[0]!.reject(new ProblemError(409, { code: "engine.unavailable" }, null));
    await tick();
    expect(controller.getState().unavailable).toBe(true);
    expect(controller.getState().loadError).toBeNull();
  });

  it("keeps an edit made during a save that puts a field back to its saved value", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("limits.maxUrls", 300);
    void controller.save();
    controller.set("limits.maxUrls", 200);
    expect(controller.getState().edits).toEqual({ "limits.maxUrls": 200 });
    saves[0]!.answer.resolve(view(doc({ limits: { maxUrls: 300 } }), 2));
    await tick();
    expect(draftOf(controller.getState())!.limits.maxUrls).toBe(200);
  });

  it("keeps a child set back to its saved value under an edited parent", async () => {
    const { controller, loads } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc({ rspamd: { breaker: { failures: 3, openSeconds: 30 } } }), 1));
    await tick();
    controller.set("rspamd.breaker", { failures: 9, openSeconds: 60 });
    controller.set("rspamd.breaker.failures", 3);
    expect(draftOf(controller.getState())!.rspamd.breaker).toEqual({ failures: 3, openSeconds: 60 });
    // Edits never nest: the child changed the parent's edit.
    expect(controller.getState().edits).toEqual({ "rspamd.breaker": { failures: 3, openSeconds: 60 } });
  });

  it("clears every invalid text and field error on discard, and field errors on a successful save", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("limits.maxUrls", 0);
    void controller.save();
    saves[0]!.answer.reject(
      new ProblemError(422, { code: "request.invalid", errors: [{ field: "rules.X.weight", code: "weight.range" }] } as { code: string }, null),
    );
    await tick();
    controller.setInvalid("observe", "x");
    controller.discard();
    expect(controller.getState().invalid).toEqual({});
    expect(controller.getState().fieldErrors).toEqual({});
    controller.set("limits.maxUrls", 0);
    void controller.save();
    saves[1]!.answer.reject(
      new ProblemError(422, { code: "request.invalid", errors: [{ field: "rules.X.weight", code: "weight.range" }] } as { code: string }, null),
    );
    await tick();
    controller.set("limits.maxUrls", 10);
    void controller.save();
    saves[2]!.answer.resolve(view(doc({ limits: { maxUrls: 10 } }), 2));
    await tick();
    expect(controller.getState().fieldErrors).toEqual({});
  });

  it("keeps the other administrator's change to a field this one did not touch, after a conflict reload", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc({ analyzers: { bayes: { enabled: true, multiplier: 1, observe: false } } }), 1));
    await tick();
    controller.set("analyzers.bayes", { enabled: false, multiplier: 1, observe: false });
    void controller.save();
    saves[0]!.answer.reject(new ProblemError(409, { code: "engine.settings_changed" }, null));
    await tick();
    void controller.load();
    loads[1]!.resolve(view(doc({ analyzers: { bayes: { enabled: true, multiplier: 2, observe: false } } }), 2));
    await tick();
    const state = controller.getState();
    expect(draftOf(state)!.analyzers.bayes).toEqual({ enabled: false, multiplier: 2, observe: false });
    // Only "enabled" was the administrator's, and the other did not change it: no overlap.
    expect(state.overlap).toEqual([]);
  });

  it("names a field both changed differently, keeping this administrator's value", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc({ analyzers: { bayes: { enabled: true, multiplier: 1, observe: false } } }), 1));
    await tick();
    controller.set("analyzers.bayes.multiplier", 3);
    void controller.save();
    saves[0]!.answer.reject(new ProblemError(409, { code: "engine.settings_changed" }, null));
    await tick();
    void controller.load();
    loads[1]!.resolve(view(doc({ analyzers: { bayes: { enabled: false, multiplier: 2, observe: false } } }), 2));
    await tick();
    expect(draftOf(controller.getState())!.analyzers.bayes).toEqual({ enabled: false, multiplier: 3, observe: false });
    expect(controller.getState().overlap).toEqual(["analyzers.bayes.multiplier"]);
    // Discarding clears the overlap note.
    controller.discard();
    expect(controller.getState().overlap).toBeNull();
  });

  it("says a save found the server without the content filter", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("observe", true);
    void controller.save();
    saves[0]!.answer.reject(new ProblemError(409, { code: "engine.unavailable" }, null));
    await tick();
    expect(controller.getState().unavailable).toBe(true);
  });

  it("clears a field's server error when invalid text is typed in it", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("limits.maxUrls", 0);
    void controller.save();
    saves[0]!.answer.reject(
      new ProblemError(422, { code: "request.invalid", errors: [{ field: "limits.maxUrls", code: "value.range" }] } as { code: string }, null),
    );
    await tick();
    expect(controller.getState().fieldErrors).toEqual({ "limits.maxUrls": "value.range" });
    controller.setInvalid("limits.maxUrls", "x");
    expect(controller.getState().fieldErrors).toEqual({});
  });

  it("keeps a cap removed while the other administrator changed it removed, not empty", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc({ categories: { url: { maxPositive: 6, maxNegative: 0 } } }), 1));
    await tick();
    controller.set("categories.url", undefined);
    void controller.save();
    saves[0]!.answer.reject(new ProblemError(409, { code: "engine.settings_changed" }, null));
    await tick();
    void controller.load();
    loads[1]!.resolve(view(doc({ categories: { url: { maxPositive: 7, maxNegative: 0 } } }), 2));
    await tick();
    // An empty cap would be refused by the server (both fields are required).
    expect(draftOf(controller.getState())!.categories).toEqual({});
    expect(controller.getState().overlap).toEqual(["categories.url.maxPositive"]);
  });

  /** Saves, is refused for a conflict, and reloads `next` as version 2. */
  async function conflictReload(setup_: ReturnType<typeof setup>, next: EngineDocument) {
    const { controller, loads, saves } = setup_;
    void controller.save();
    saves.at(-1)!.answer.reject(new ProblemError(409, { code: "engine.settings_changed" }, null));
    await tick();
    void controller.load();
    loads.at(-1)!.resolve(view(next, 2));
    await tick();
  }

  it("merges an analyzer written with its defaults against the defaults of an unsaved one", async () => {
    const context = setup();
    const { controller, loads } = context;
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    // What the "Only observe" switch writes for an analyzer never saved.
    controller.set("analyzers.bayes", { enabled: true, multiplier: 1, observe: true });
    await conflictReload(context, doc({ analyzers: { bayes: { enabled: true, multiplier: 2, observe: false } } }));
    const state = controller.getState();
    expect(draftOf(state)!.analyzers.bayes).toEqual({ enabled: true, multiplier: 2, observe: true });
    expect(state.overlap).toEqual([]);
  });

  it("merges a cap against the defaults when the other administrator restored them, never leaving half a cap", async () => {
    const context = setup();
    const { controller, loads } = context;
    void controller.load();
    loads[0]!.resolve(view(doc({ categories: { url: { maxPositive: 6, maxNegative: 0 } } }), 1));
    await tick();
    controller.set("categories.url", { maxPositive: 7, maxNegative: 0 });
    await conflictReload(context, doc({ categories: {} }));
    const state = controller.getState();
    // Both changed maxPositive (7 here, the default 5 there): this administrator's stays, named.
    expect(draftOf(state)!.categories).toEqual({ url: { maxPositive: 7, maxNegative: 0 } });
    expect(state.overlap).toEqual(["categories.url.maxPositive"]);
  });

  it("does not name a field both set to the same value", async () => {
    const context = setup();
    const { controller, loads } = context;
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("limits.maxUrls", 300);
    controller.set("observe", true);
    await conflictReload(context, doc({ limits: { maxUrls: 300 }, observe: false, mode: "shadow" }));
    expect(controller.getState().overlap).toEqual([]);
  });

  it("names a field another administrator changed when a background load answers", async () => {
    const { controller, loads } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("limits.maxUrls", 300);
    // A load while editing (a revisit, an import), with the same field saved elsewhere.
    void controller.load();
    loads[1]!.resolve(view(doc({ limits: { maxUrls: 250 } }), 2));
    await tick();
    expect(controller.getState().overlap).toEqual(["limits.maxUrls"]);
    expect(draftOf(controller.getState())!.limits.maxUrls).toBe(300);
  });

  it("names nothing when a background load changes only fields not edited", async () => {
    const { controller, loads } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("limits.maxUrls", 300);
    void controller.load();
    loads[1]!.resolve(view(doc({ observe: true }), 2));
    await tick();
    expect(controller.getState().overlap).toBeNull();
    expect(draftOf(controller.getState())!.observe).toBe(true);
    expect(draftOf(controller.getState())!.limits.maxUrls).toBe(300);
  });

  it("forgets what a discarded edit was made against", async () => {
    const context = setup();
    const { controller, loads } = context;
    void controller.load();
    loads[0]!.resolve(view(doc(), 1));
    await tick();
    controller.set("limits.maxUrls", 300);
    controller.discard();
    void controller.load();
    loads[1]!.resolve(view(doc({ limits: { maxUrls: 250 } }), 2));
    await tick();
    // Made against 250 now, not 200: when the other administrator puts back 200, both changed it.
    controller.set("limits.maxUrls", 300);
    await conflictReload(context, doc({ limits: { maxUrls: 200 } }));
    expect(controller.getState().overlap).toEqual(["limits.maxUrls"]);
  });

  it("drops an edit the save sent when the server answers it normalized", async () => {
    const { controller, loads, saves } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc({ phishing: { protectedDomains: [] } }), 1));
    await tick();
    controller.set("phishing.protectedDomains", ["Bank.Example"]);
    void controller.save();
    saves[0]!.answer.resolve(view(doc({ phishing: { protectedDomains: ["bank.example"] } }), 2));
    await tick();
    expect(controller.getState().edits).toEqual({});
  });
  it("drops text typed into a list item when the server changes that item, and keeps it otherwise (rule 8)", async () => {
    const feed = (name: string) => ({ name, url: `https://${name}.example/list`, enabled: true, action: "junk", refreshMinutes: 60 });
    const urls = (...names: string[]) => ({ urls: { feeds: names.map(feed) } });
    const { controller, loads } = setup();
    void controller.load();
    loads[0]!.resolve(view(doc(urls("a", "b", "c")), 1));
    await tick();
    controller.setInvalid("urls.feeds.2.refreshMinutes", "15.5");
    controller.setInvalid("limits.maxUrls", "x");
    // The list is the same: the text stays at its item.
    void controller.load();
    loads[1]!.resolve(view(doc({ ...urls("a", "b", "c"), observe: true }), 2));
    await tick();
    expect(controller.getState().invalid).toEqual({ "urls.feeds.2.refreshMinutes": "15.5", "limits.maxUrls": "x" });
    // Another administrator added "d" after it: the item at index 2 is still "c".
    void controller.load();
    loads[2]!.resolve(view(doc(urls("a", "b", "c", "d")), 3));
    await tick();
    expect(controller.getState().invalid).toEqual({ "urls.feeds.2.refreshMinutes": "15.5", "limits.maxUrls": "x" });
    // Another administrator replaced "c" with "e": that item is another list.
    void controller.load();
    loads[3]!.resolve(view(doc(urls("a", "b", "e", "d")), 4));
    await tick();
    expect(controller.getState().invalid).toEqual({ "limits.maxUrls": "x" });
    // Removing "a" moves "e" to index 1, whose text is dropped too.
    controller.setInvalid("urls.feeds.2.refreshMinutes", "15.5");
    void controller.load();
    loads[4]!.resolve(view(doc(urls("b", "e", "d")), 5));
    await tick();
    expect(controller.getState().invalid).toEqual({ "limits.maxUrls": "x" });
  });
});
