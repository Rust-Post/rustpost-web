import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { DEFAULT_BRANDING, type Branding } from "@rustpost/ui";
import { describe, expect, it } from "vitest";
import type { StoredBranding, UpdateBranding } from "../api/branding.ts";
import { BrandingController, SLOTS, canSave, hasUnsaved, isDirty, type BrandingIo, type Slot } from "./controller.ts";
import type { PreparedImage } from "./image.ts";

/** mulberry32: small, and the same everywhere. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Pending {
  kind: "get" | "update" | "prepare";
  /** Lets the outside world act, when it has not yet, and answers. */
  answer(): void;
  /** Fails; `acted` first lets the server do its part (a lost answer). */
  fail(acted: boolean): void;
  aborted: () => boolean;
  slot?: Slot;
  url?: string;
  /** The controller that asked: one that signed out may still get an answer. */
  owner: BrandingController;
}

const look = ({ name, primaryColor, accentColor, logo, logoDark, icon }: Branding): Branding => ({ name, primaryColor, accentColor, logo, logoDark, icon });
const flush = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

/** The server, the picture reader and the network between them and the page. */
class World {
  server: StoredBranding = { ...DEFAULT_BRANDING, revision: 0, updatedAt: null };
  pending: Pending[] = [];
  updates: UpdateBranding[] = [];
  shown: Branding | null = null;
  /** Content the server took, by the revision it gave. */
  #pictures = 0;

  #io: BrandingIo = {
    get: (signal) =>
      this.#request("get", () => ({ ...this.server }), () => signal.aborted),
    update: (body) => {
      this.updates.push(body);
      return this.#request("update", () => this.#update(body), () => false);
    },
    prepare: (_file, slot) => {
      const url = `data:image/png;base64,${slot}${++this.#pictures}`;
      return this.#request("prepare", (): PreparedImage => ({ url, width: 10, height: 10 }), () => false, { slot, url });
    },
    show: (branding) => {
      this.shown = branding;
    },
  };

  controller = new BrandingController(this.#io);
  #detach = this.controller.attach();

  /** The console goes, and comes back with a controller of its own. */
  signOutAndIn(): void {
    this.#detach();
    this.controller = new BrandingController(this.#io);
    this.#detach = this.controller.attach();
  }

  /** The requests of the controller the console has now. */
  get current(): Pending[] {
    return this.pending.filter((request) => request.owner === this.controller);
  }

  #request<T>(kind: Pending["kind"], act: () => T, aborted: () => boolean, extra: { slot?: Slot; url?: string } = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const settle = (run: () => void) => {
        this.pending = this.pending.filter((other) => other !== entry);
        run();
      };
      const entry: Pending = {
        kind,
        aborted,
        owner: this.controller,
        ...extra,
        answer: () =>
          settle(() => {
            try {
              resolve(act());
            } catch (error) {
              reject(error);
            }
          }),
        fail: (acted) =>
          settle(() => {
            if (acted) {
              try {
                act();
              } catch {
                // Refused, and the refusal is lost.
              }
            }
            reject(new NetworkError("lost"));
          }),
      };
      this.pending.push(entry);
    });
  }

  #update(body: UpdateBranding): StoredBranding {
    if (body.expectedRevision !== this.server.revision) throw new ProblemError(409, { code: "branding.changed" });
    const next = { ...this.server, name: body.name, primaryColor: body.primaryColor, accentColor: body.accentColor };
    for (const slot of SLOTS) {
      const sent = body[slot];
      if (sent !== undefined) next[slot] = sent === null ? null : { url: `/api/branding/${sent}`, width: 10, height: 10 };
    }
    this.server = { ...next, revision: this.server.revision + 1 };
    return { ...this.server };
  }

  otherAdmin(name: string): void {
    this.server = { ...this.server, name, revision: this.server.revision + 1 };
  }
}

/** Runs one seed; returns what went wrong, with the trace. */
async function run(seed: number, steps = 60): Promise<string | null> {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const world = new World();
  let { controller } = world;
  const trace: string[] = [];
  let stop: (() => void) | null = null;
  /** The revision of the newest answer that set the draft. */
  let base: number | null = null;
  let mustRead = false;
  /** Each slot's newest choice still being read. */
  let reading: Partial<Record<Slot, string>> = {};
  const wrong = (rule: string) => `seed ${seed}: ${rule}\n${trace.join("\n")}`;

  for (let step = 0; step < steps; step += 1) {
    const before = controller.getState();
    const sent = world.updates.length;
    const slot = pick(SLOTS);
    const locked = before.saving || before.loading || !before.stored;
    let mayReplaceDraft = false;
    const op = pick(["open", "close", "edit", "edit", "choose", "choose", "remove", "discard", "defaults", "reload", "save", "save", "save", "other", "answer", "answer", "answer", "answer", "answer", "lose", "loseAfter", "signOut"] as const);
    let label: string = op;
    if (op === "open") {
      stop?.();
      stop = controller.start();
    } else if (op === "close") {
      stop?.();
      stop = null;
    } else if (op === "edit") {
      controller.edit({ name: `n${step}` });
      if (locked && controller.getState().draft !== before.draft) return wrong("rule 2: edited while a request ran");
      if (!locked && controller.getState().draft.name !== `n${step}`) return wrong("an edit was lost");
    } else if (op === "choose") {
      label = `choose ${slot}`;
      void controller.chooseImage(slot, new Blob());
      const mine = world.pending.at(-1);
      if (!locked && mine?.kind === "prepare") reading[slot] = mine.url;
    } else if (op === "remove") {
      label = `remove ${slot}`;
      controller.removeImage(slot);
      if (!locked) delete reading[slot];
    } else if (op === "discard" || op === "defaults") {
      if (op === "discard") controller.discard();
      else controller.useDefaults();
      if (!locked) for (const each of SLOTS) delete reading[each];
      if (op === "discard" && !locked && isDirty(controller.getState())) return wrong("a discard left changes");
      mayReplaceDraft = true;
    } else if (op === "reload") {
      void controller.reload();
    } else if (op === "save") {
      void controller.save();
    } else if (op === "signOut") {
      // Seldom: a session has several steps.
      if (next() < 0.7) continue;
      stop?.();
      stop = null;
      world.signOutAndIn();
      controller = world.controller;
      base = null;
      mustRead = false;
      reading = {};
      trace.push(`${step} signOut`);
      continue;
    } else if (op === "other") {
      world.otherAdmin(`o${step}`);
    } else if (world.pending.length > 0) {
      const request = pick(world.pending);
      label = `${op} ${request.kind} ${request.slot ?? ""}${request.aborted() ? " (aborted)" : ""}`;
      const current = !request.aborted();
      if (request.owner !== controller) {
        const { shown } = world;
        if (op === "answer") request.answer();
        else request.fail(op === "loseAfter");
        await flush();
        trace.push(`${step} ${label} (signed out)`);
        if (world.shown !== shown) return wrong("rule 6: an answer from before sign-out changed the look");
        if (controller.getState() !== before) return wrong("an answer from before sign-out changed the new state");
        continue;
      }
      if (op === "answer") request.answer();
      else request.fail(op === "loseAfter");
      await flush();
      const after = controller.getState();
      if (request.kind === "prepare") {
        const newest = reading[request.slot!] === request.url;
        const applied = after.draft.images[request.slot!]?.url === request.url;
        if (applied !== (newest && op === "answer")) return wrong(`rule 4: a picture was ${applied ? "applied" : "lost"}`);
        if (newest) delete reading[request.slot!];
      } else if (op === "answer" && current && !after.saveError && !after.loadError) {
        base = after.stored!.revision;
        mayReplaceDraft = true;
        mustRead = false;
        for (const each of SLOTS) delete reading[each];
        if (JSON.stringify(look(after.stored!)) !== JSON.stringify(look(world.server)) && base === world.server.revision) return wrong("the answer was not kept as it came");
        if (isDirty(after)) return wrong("the draft is not the stored branding after an answer");
        if (JSON.stringify(world.shown) !== JSON.stringify(look(after.stored!))) return wrong("rule 6: the console shows another look");
      } else if (request.kind === "update") {
        mustRead = true;
        if (after.draft !== before.draft) return wrong("rule 3: a failed save changed the draft");
      } else if (after.draft !== before.draft) {
        return wrong("rule 3: a failed or stale load changed the draft");
      }
    }
    trace.push(`${step} ${label}`);
    await flush();
    const after = controller.getState();
    const newUpdates = world.updates.slice(sent);
    if (newUpdates.length > 0) {
      if (before.saving || before.loading) return wrong("rule 2: a second request");
      if (mustRead) return wrong("rule 5: saved without reading first");
      if (newUpdates[0]!.expectedRevision !== base) return wrong("rule 1: another revision");
      if (Object.keys(reading).length > 0) return wrong("rule 2: saved while a picture was being read");
    }
    if (world.current.filter((p) => p.kind !== "prepare" && !p.aborted()).length > 1) return wrong("rule 2: two requests at once");
    if (!mayReplaceDraft && op === "open" && after.draft !== before.draft) return wrong("rule 3: opening replaced the draft");
    if (world.shown && base !== null && JSON.stringify(world.shown) !== JSON.stringify(look(after.stored!))) return wrong("rule 6: a draft shows in the console");
    for (const each of SLOTS) if (after.reading[each] !== (reading[each] !== undefined)) return wrong(`the ${each} progress is wrong`);
    const waiting = (kind: Pending["kind"]) => world.current.some((p) => p.kind === kind && !p.aborted());
    if (hasUnsaved(after) !== (isDirty(after) || Object.keys(reading).length > 0)) return wrong("signing out would lose something unasked");
    if (after.saving !== waiting("update")) return wrong("saving without a request, or the reverse");
    if (after.loading !== waiting("get")) return wrong("loading without a request, or the reverse");
  }
  return null;
}

describe("the branding controller", () => {
  it("keeps its rules in any order of answers", async () => {
    let failure: string | null = null;
    for (let seed = 1; seed <= 1500 && !failure; seed += 1) failure = await run(seed);
    expect(failure).toBeNull();
  }, 60_000);

  async function opened() {
    const world = new World();
    world.server = { ...world.server, name: "Acme", icon: { url: "/api/branding/icon/1", width: 9, height: 9 }, revision: 4 };
    world.controller.start();
    world.pending[0]!.answer();
    await flush();
    return world;
  }

  it("sends only the images that changed, and the revision it read", async () => {
    const world = await opened();
    const { controller } = world;
    controller.edit({ primaryColor: " #1A6BB8 " });
    void controller.chooseImage("logo", new Blob());
    expect(canSave(controller.getState())).toBe(false);
    world.pending[0]!.answer();
    await flush();
    void controller.save();
    expect(world.updates).toEqual([{ name: "Acme", primaryColor: "#1a6bb8", accentColor: null, logo: "logo1", expectedRevision: 4 }]);
  });

  it("has nothing to save until something changes", async () => {
    const { controller } = await opened();
    expect(canSave(controller.getState())).toBe(false);
    controller.edit({ name: "Acme " });
    expect(canSave(controller.getState())).toBe(false);
    controller.edit({ name: "Other" });
    expect(canSave(controller.getState())).toBe(true);
  });

  it("keeps the draft when the page is opened again", async () => {
    const world = await opened();
    world.controller.edit({ name: "Mine" });
    world.controller.start();
    expect(world.pending).toEqual([]);
    expect(world.controller.getState().draft.name).toBe("Mine");
  });

  it("reads again when it is opened with nothing unfinished", async () => {
    const world = await opened();
    world.otherAdmin("Theirs");
    world.controller.start();
    world.pending[0]!.answer();
    await flush();
    expect(world.controller.getState().draft.name).toBe("Theirs");

    void world.controller.chooseImage("logo", new Blob());
    world.controller.start();
    expect(world.pending.map((request) => request.kind)).toEqual(["prepare"]);
  });

  it("saves again once the branding someone else saved was loaded", async () => {
    const world = await opened();
    const { controller } = world;
    world.otherAdmin("Theirs");
    controller.edit({ name: "Mine" });
    void controller.save();
    world.pending[0]!.answer();
    await flush();
    expect(controller.getState().mustReload).toBe(true);
    void controller.reload();
    world.pending[0]!.answer();
    await flush();
    expect(controller.getState().draft.name).toBe("Theirs");
    controller.edit({ name: "Mine" });
    void controller.save();
    world.pending[0]!.answer();
    await flush();
    expect(world.server).toMatchObject({ name: "Mine", revision: 6 });
  });

  it("doesn't change the look when a save is answered after sign-out", async () => {
    const world = await opened();
    world.controller.edit({ name: "Old" });
    void world.controller.save();
    world.signOutAndIn();
    world.otherAdmin("New");
    // The save landed first; its answer is the slow one.
    world.server = { ...world.server, revision: 5 };
    world.controller.start();
    const [late, load] = world.pending;
    load!.answer();
    await flush();
    expect(world.shown?.name).toBe("New");
    world.server = { ...world.server, revision: 4 };
    late!.answer();
    await flush();
    expect(world.shown?.name).toBe("New");
  });

  it("still changes the look when a save is answered after the page closed", async () => {
    const world = await opened();
    const close = world.controller.start();
    world.pending[0]!.answer();
    await flush();
    world.controller.edit({ name: "Mine" });
    void world.controller.save();
    close();
    world.pending[0]!.answer();
    await flush();
    expect(world.shown?.name).toBe("Mine");
  });

  it("changes the look again once it is attached again, as React's strict mode does", async () => {
    const world = await opened();
    world.controller.attach()();
    world.controller.attach();
    world.controller.edit({ name: "Mine" });
    void world.controller.save();
    world.pending[0]!.answer();
    await flush();
    expect(world.shown?.name).toBe("Mine");
  });

  it("sends null for a removed image", async () => {
    const world = await opened();
    world.controller.useDefaults();
    void world.controller.save();
    expect(world.updates).toEqual([{ name: null, primaryColor: null, accentColor: null, icon: null, expectedRevision: 4 }]);
  });

  it("doesn't save an unfinished colour or a name that is too long", async () => {
    const { controller } = await opened();
    controller.edit({ primaryColor: "#1a6" });
    expect(canSave(controller.getState())).toBe(false);
    controller.edit({ primaryColor: "", name: "Ac\tme" });
    expect(canSave(controller.getState())).toBe(false);
    controller.edit({ name: "x".repeat(61) });
    expect(canSave(controller.getState())).toBe(false);
    controller.edit({ name: "x".repeat(60) });
    expect(canSave(controller.getState())).toBe(true);
  });

  it("can save again after the server refused a value", async () => {
    const world = new World();
    const controller = new BrandingController({
      get: async () => world.server,
      update: async () => {
        throw new ProblemError(422, { code: "request.invalid" });
      },
      prepare: async () => ({ url: "data:,", width: 1, height: 1 }),
      show: () => {},
    });
    controller.start();
    await flush();
    controller.edit({ name: "x" });
    await controller.save();
    expect(controller.getState()).toMatchObject({ mustReload: false, saving: false });
    expect(canSave(controller.getState())).toBe(true);
  });
});
