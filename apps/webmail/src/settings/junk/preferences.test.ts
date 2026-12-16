import { ProblemError, type SpamPreferences } from "@rustpost/jmap-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../../test/deferred.ts";
import { isDirty, PreferencesController, REQUEST_TIME_LIMIT_MS, shownPreferences } from "./preferences.ts";

const NORMAL: SpamPreferences = { sensitivity: "normal", quarantine: true };
const HIGH: SpamPreferences = { sensitivity: "high", quarantine: true };
const LOW: SpamPreferences = { sensitivity: "low", quarantine: false };

/** A controller whose requests the test answers one by one. */
function setup() {
  const gets: ReturnType<typeof deferred<SpamPreferences>>[] = [];
  const puts: (ReturnType<typeof deferred<SpamPreferences>> & { sent: SpamPreferences; signal: AbortSignal })[] = [];
  const controller = new PreferencesController({
    get: () => {
      const answer = deferred<SpamPreferences>();
      gets.push(answer);
      return answer.promise;
    },
    put: (sent, signal) => {
      const answer = Object.assign(deferred<SpamPreferences>(), { sent, signal });
      puts.push(answer);
      return answer.promise;
    },
  });
  return { controller, gets, puts };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe("PreferencesController", () => {
  it("names the account it was loaded for in a save, and stops when the server says it changed", async () => {
    const { controller, gets, puts } = setup();
    controller.load();
    gets[0]!.resolve({ ...NORMAL, accountId: "A" });
    await settle();
    controller.change(HIGH);
    const saving = controller.save();
    expect(puts[0]!.sent).toEqual({ ...HIGH, accountId: "A" });
    puts[0]!.reject(new ProblemError(409, { code: "preferences.account_changed", title: "The signed-in account changed" }));
    expect(await saving).toBe("failed");
    const state = controller.getState();
    expect(state.load).toBe("other");
    expect(state.saved).toBeNull();
    expect(state.draft).toBeNull();
    // Nothing more is loaded or saved for the old account.
    controller.load();
    expect(gets).toHaveLength(1);
  });

  it("drops the answer of a load sent before a save, which holds what the server had before it", async () => {
    const { controller, gets, puts } = setup();
    controller.load();
    gets[0]!.resolve(NORMAL);
    await settle();
    controller.load(); // a reload, still on its way when the user saves
    controller.change(HIGH);
    const saving = controller.save();
    puts[0]!.resolve(HIGH);
    await saving;
    gets[1]!.resolve(NORMAL);
    await settle();
    expect(controller.getState().saved).toEqual(HIGH);
    expect(isDirty(controller.getState())).toBe(false);
  });

  it("keeps a choice made while the save was on its way, to be saved next", async () => {
    const { controller, gets, puts } = setup();
    controller.load();
    gets[0]!.resolve(NORMAL);
    await settle();
    controller.change(HIGH);
    const saving = controller.save();
    controller.change(LOW);
    puts[0]!.resolve(HIGH);
    expect(await saving).toBe("saved");
    expect(shownPreferences(controller.getState())).toEqual(LOW);
    expect(isDirty(controller.getState())).toBe(true);
  });

  it("keeps the choice when the save fails, and saves it again", async () => {
    const { controller, gets, puts } = setup();
    controller.load();
    gets[0]!.resolve(NORMAL);
    await settle();
    controller.change(LOW);
    const first = controller.save();
    puts[0]!.reject(new Error("502"));
    expect(await first).toBe("failed");
    expect(controller.getState()).toMatchObject({ saved: NORMAL, draft: LOW, saveFailed: true, saving: false });
    const second = controller.save();
    expect(puts[1]!.sent).toEqual(LOW);
    puts[1]!.resolve(LOW);
    expect(await second).toBe("saved");
    expect(controller.getState()).toMatchObject({ saved: LOW, draft: null, saveFailed: false });
  });

  it("gives up on a save that does not answer in time, and ignores its late answer", async () => {
    vi.useFakeTimers();
    const { controller, gets, puts } = setup();
    controller.load();
    gets[0]!.resolve(NORMAL);
    await vi.advanceTimersByTimeAsync(0);
    controller.change(HIGH);
    const saving = controller.save();
    await vi.advanceTimersByTimeAsync(REQUEST_TIME_LIMIT_MS);
    expect(puts[0]!.signal.aborted).toBe(true);
    expect(await saving).toBe("failed");
    puts[0]!.resolve(HIGH);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getState()).toMatchObject({ saved: NORMAL, draft: HIGH, saveFailed: true });
  });

  it("aborts what is on its way when the page goes, and changes nothing after", async () => {
    const { controller, gets, puts } = setup();
    controller.load();
    gets[0]!.resolve(NORMAL);
    await settle();
    controller.change(HIGH);
    void controller.save();
    const before = controller.getState();
    controller.dispose();
    expect(puts[0]!.signal.aborted).toBe(true);
    puts[0]!.resolve(HIGH);
    controller.change(LOW);
    await settle();
    expect(controller.getState()).toBe(before);
  });
});
