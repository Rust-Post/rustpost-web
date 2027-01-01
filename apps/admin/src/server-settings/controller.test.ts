import { NetworkError, ProblemError } from "@rustpost/jmap-client";
import { describe, expect, it } from "vitest";
import type { StoredServerSettings, UpdateServerSettings } from "../api/serverSettings.ts";
import { LIMITS, ServerSettingsController, canSave, draftProblems, hasUnsaved, type LimitName, type ServerSettingsIo } from "./controller.ts";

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

const STORED: StoredServerSettings = {
  failedLogins: { perUser: 10, perClient: 30, windowMinutes: 15 },
  connectionsPerClient: { imap: 128, smtp: 50, submission: 51, managesieve: 16 },
  trustedNetworks: [{ network: "192.0.2.0/24", note: "Office" }],
  trustMicrosoft: true,
  maxRecipientsPerHour: 1000,
  revision: 4,
  updatedAt: null,
};

interface Pending {
  kind: "get" | "update";
  aborted(): boolean;
  /** Lets the server act and answers. */
  answer(): void;
  /** Loses the answer, before or after the server acted. */
  lose(acted: boolean): void;
}

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

/** The server and the network between it and the page. */
class World {
  server = structuredClone(STORED);
  pending: Pending[] = [];
  updates: UpdateServerSettings[] = [];
  refuse = false;
  broken = false;

  #io: ServerSettingsIo = {
    // What a read answers is what was stored when the server got to it.
    get: (signal) => this.#request("get", () => structuredClone(this.server), () => signal.aborted),
    update: (body) => {
      this.updates.push(body);
      return this.#request("update", () => this.#update(body), () => false);
    },
  };
  controller = new ServerSettingsController(this.#io);

  #update({ expectedRevision, ...settings }: UpdateServerSettings): StoredServerSettings {
    if (this.broken) throw new ProblemError(502, {});
    if (this.refuse) throw new ProblemError(422, { code: "request.invalid" });
    if (expectedRevision !== this.server.revision) throw new ProblemError(409, { code: "settings.changed" });
    this.server = { ...structuredClone(settings), revision: this.server.revision + 1, updatedAt: null };
    return structuredClone(this.server);
  }

  #request<T>(kind: Pending["kind"], act: () => T, aborted: () => boolean): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const done = () => {
        this.pending = this.pending.filter((other) => other !== entry);
      };
      const entry: Pending = {
        kind,
        aborted,
        answer: () => {
          done();
          try {
            resolve(act());
          } catch (error) {
            reject(error);
          }
        },
        lose: (acted) => {
          done();
          try {
            if (acted) act();
          } catch {
            // Refused, and the refusal is lost.
          }
          reject(new NetworkError("lost"));
        },
      };
      this.pending.push(entry);
    });
  }

  otherAdmin(rate: number): void {
    this.server = { ...this.server, maxRecipientsPerHour: rate, revision: this.server.revision + 1 };
  }
}

/** Runs one seed; returns what went wrong, with the trace. */
async function run(seed: number, seen: Set<string>): Promise<string | null> {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const world = new World();
  const { controller } = world;
  const trace: string[] = [];
  const wrong = (rule: string) => `seed ${seed}: ${rule}\n${trace.join("\n")}`;
  let stop: (() => void) | null = null;
  /** The revision of the answer the draft was made from. */
  let base: number | null = null;
  let mustRead = false;
  for (let step = 0; step < 60; step += 1) {
    const before = controller.getState();
    const sent = world.updates.length;
    const locked = before.saving || before.loading || !before.draft;
    let mayReplace = false;
    const op = pick(["open", "close", "edit", "edit", "edit", "add", "remove", "discard", "reload", "save", "save", "save", "other", "refuse", "answer", "answer", "answer", "answer", "lose", "loseAfter"] as const);
    let label: string = op;
    if (op === "open") {
      stop?.();
      stop = controller.start();
    } else if (op === "close") {
      stop?.();
      stop = null;
    } else if (op === "edit" || op === "add" || op === "remove") {
      if (op === "edit") controller.setLimit("maxRecipientsPerHour", String(step + 1));
      else if (op === "add") {
        controller.addNetwork();
        controller.editNetwork(controller.getState().draft?.networks.at(-1)?.id ?? -1, { network: `10.0.0.${step}` });
      } else controller.removeNetwork(before.draft?.networks[0]?.id ?? -1);
      const { draft } = controller.getState();
      if (locked && draft !== before.draft) return wrong("rule 2: edited while a request ran");
      if (!locked && controller.getState().justSaved) return wrong("a changed draft is called saved");
      if (!locked && op === "edit" && draft!.limits.maxRecipientsPerHour !== String(step + 1)) return wrong("an edit was lost");
      if (!locked && op === "add" && draft!.networks.length !== before.draft!.networks.length + 1) return wrong("a row was lost");
      mayReplace = true;
    } else if (op === "discard") {
      controller.discard();
      if (!locked && hasUnsaved(controller.getState())) return wrong("a discard left changes");
      mayReplace = true;
    } else if (op === "reload") void controller.reload();
    else if (op === "save") void controller.save();
    else if (op === "other") world.otherAdmin(5000 + step);
    else if (op === "refuse") world.refuse = next() < 0.3;
    else if (world.pending.length > 0) {
      const request = pick(world.pending);
      const gone = request.aborted();
      const { server } = world;
      label = `${op} ${request.kind}${gone ? " (given up)" : ""}`;
      if (op === "answer") request.answer();
      else request.lose(op === "loseAfter");
      await flush();
      const after = controller.getState();
      if (gone) {
        seen.add("given up");
        if (after !== before) return wrong("rule 5: a load that was given up changed something");
      } else if (op === "answer" && !after.saveError && !after.loadError) {
        seen.add(request.kind);
        base = after.stored!.revision;
        mustRead = false;
        mayReplace = true;
        if (JSON.stringify(after.stored) !== JSON.stringify(world.server)) return wrong("the answer was not kept as it came");
        if (hasUnsaved(after)) return wrong("the draft is not what is stored after an answer");
        if (after.justSaved !== (request.kind === "update")) return wrong("the wrong thing is called saved");
      } else if (request.kind === "update") {
        const refused = op === "answer" && world.refuse;
        seen.add(refused ? "refused" : op === "answer" ? "changed" : op);
        if (!refused) mustRead = true;
        if (op === "answer" && world.server !== server) return wrong("a refused save changed the server");
        if (after.justSaved) return wrong("a failed save is called saved");
      } else if (!after.loadError) return wrong("a failed load is not shown");
    }
    trace.push(`${step} ${label}`);
    await flush();
    const after = controller.getState();
    if (!mayReplace && after.draft !== before.draft) return wrong("rule 3: the draft was replaced");
    const update = world.updates[sent];
    if (update) {
      if (locked) return wrong("rule 2: a second request");
      if (mustRead) return wrong("rule 4: saved without reading first");
      if (update.expectedRevision !== base) return wrong("rule 1: another revision");
    }
    const waiting = (kind: Pending["kind"]) => world.pending.filter((p) => p.kind === kind && !p.aborted()).length;
    if (waiting("get") + waiting("update") > 1) return wrong("rule 2: two requests at once");
    if (after.saving !== waiting("update") > 0) return wrong("saving without a request, or the reverse");
    if (after.loading !== waiting("get") > 0) return wrong("loading without a request, or the reverse");
    if (after.saving && (after.saveError || after.justSaved)) return wrong("the last save's result shows while saving");
    if (after.loading && (after.loadError || after.justSaved)) return wrong("the last load's failure shows while loading");
    if (after.mustReload !== mustRead) return wrong("rule 4: the page does not say that it must reload, or the reverse");
    if (after.mustReload && !after.saveError && !after.loading) return wrong("nothing says why it can't be saved");
  }
  return null;
}

async function opened() {
  const world = new World();
  world.controller.start();
  world.pending[0]!.answer();
  await flush();
  return world;
}

describe("the server settings controller", () => {
  it("keeps its rules in any order of answers", async () => {
    let failure: string | null = null;
    const seen = new Set<string>();
    for (let seed = 1; seed <= 1000 && !failure; seed += 1) failure = await run(seed, seen);
    expect(failure).toBeNull();
    expect([...seen].sort()).toEqual(["changed", "get", "given up", "lose", "loseAfter", "refused", "update"]);
  }, 60_000);

  it("sends every setting back as it was read, with the change", async () => {
    const world = await opened();
    const { controller } = world;
    expect(canSave(controller.getState())).toBe(false);
    controller.setLimit("perUser", " 12 ");
    controller.addNetwork();
    expect(canSave(controller.getState())).toBe(false);
    controller.editNetwork(controller.getState().draft!.networks[1]!.id, { network: " 10.0.0.0/8 ", note: " VPN " });
    controller.setTrustMicrosoft(false);
    void controller.save();
    const { revision, ...rest } = STORED;
    expect(world.updates).toEqual([
      {
        ...rest,
        updatedAt: undefined,
        failedLogins: { perUser: 12, perClient: 30, windowMinutes: 15 },
        trustedNetworks: [...STORED.trustedNetworks, { network: "10.0.0.0/8", note: "VPN" }],
        trustMicrosoft: false,
        expectedRevision: revision,
      },
    ]);
  });

  it("takes whole numbers in each field's range only", async () => {
    const { controller } = await opened();
    for (const name of Object.keys(LIMITS) as LimitName[]) {
      const [low, high] = LIMITS[name];
      for (const [value, good] of [[low, true], [high, true], [low - 1, false], [high + 1, false], ["", false], ["1e1", false], ["7.5", false], ["-7", false]] as const) {
        controller.setLimit(name, String(value));
        // A second change, so that the values read before can be saved too.
        controller.setTrustMicrosoft(false);
        expect([name, value, canSave(controller.getState())]).toEqual([name, value, good]);
        expect([name, value, !draftProblems(controller.getState().draft!).limits.has(name)]).toEqual([name, value, good]);
      }
      controller.discard();
    }
  });

  it("doesn't save a note the server refuses", async () => {
    const { controller } = await opened();
    const { id } = controller.getState().draft!.networks[0]!;
    for (const [note, good] of [["x".repeat(200), true], ["x".repeat(201), false], ["a\tb", false]] as const) {
      controller.editNetwork(id, { note });
      expect(canSave(controller.getState())).toBe(good);
    }
  });

  it("reads again after an error of the server, which may have saved", async () => {
    const world = await opened();
    world.broken = true;
    world.controller.setLimit("perUser", "11");
    void world.controller.save();
    world.pending[0]!.answer();
    await flush();
    expect(world.controller.getState().mustReload).toBe(true);
    expect(canSave(world.controller.getState())).toBe(false);
  });

  it("drops a refusal once a value is corrected, and can save again", async () => {
    const world = await opened();
    const { controller } = world;
    world.refuse = true;
    controller.setLimit("perUser", "11");
    void controller.save();
    world.pending[0]!.answer();
    await flush();
    expect(controller.getState().saveError).toBeInstanceOf(ProblemError);
    expect(canSave(controller.getState())).toBe(true);
    controller.setLimit("perUser", "12");
    expect(controller.getState().saveError).toBeNull();
  });

  it("can load again after an answer that makes no sense", async () => {
    let answer: unknown = {};
    const controller = new ServerSettingsController({
      get: () => Promise.resolve(answer as StoredServerSettings),
      update: () => Promise.reject(new Error("unused")),
    });
    await controller.reload();
    expect(controller.getState()).toMatchObject({ loading: false, loadError: expect.any(TypeError) });
    answer = STORED;
    await controller.reload();
    expect(controller.getState()).toMatchObject({ loadError: null, stored: STORED });
  });

  it("keeps a draft when the page is opened again, and reads again without one", async () => {
    const world = await opened();
    world.otherAdmin(7);
    world.controller.start();
    world.pending[0]!.answer();
    await flush();
    expect(world.controller.getState().draft!.limits.maxRecipientsPerHour).toBe("7");
    world.controller.setLimit("perUser", "11");
    world.controller.start();
    expect(world.pending).toEqual([]);
  });
});
