import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAudioContext } from "../test/fakeAudio.ts";
import { playChime, prepareChime, resetChime } from "./chime.ts";

beforeEach(() => {
  FakeAudioContext.reset();
  vi.stubGlobal("AudioContext", FakeAudioContext);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  resetChime();
  vi.unstubAllGlobals();
});

describe("chime", () => {
  it("plays two tones when the page may play sound", () => {
    playChime();
    expect(FakeAudioContext.chimes()).toBe(1);
  });

  it("stays silent until the user does something on the page, then plays (audio allowed only within a gesture)", async () => {
    FakeAudioContext.policy = "gesture";
    const stop = prepareChime();
    playChime();
    await tick();
    expect(FakeAudioContext.chimes()).toBe(0);
    FakeAudioContext.gesture();
    await tick();
    playChime();
    expect(FakeAudioContext.chimes()).toBe(1);
    stop();
  });

  it("plays at once when audio the browser suspended resumes at once", async () => {
    playChime();
    FakeAudioContext.made[0]!.state = "suspended";
    playChime();
    await tick();
    expect(FakeAudioContext.chimes()).toBe(2);
  });

  it("drops a chime the audio could not play in time, rather than sound it late", async () => {
    let now = 0;
    FakeAudioContext.allowed = false;
    FakeAudioContext.holdResume = true;
    playChime(() => now);
    playChime(() => now);
    // The first resume comes at once, the second a minute later (the user's first click).
    FakeAudioContext.held[0]!();
    await tick();
    expect(FakeAudioContext.chimes()).toBe(1);
    FakeAudioContext.made[0]!.state = "suspended";
    FakeAudioContext.held.length = 0;
    playChime(() => now);
    now = 60_000;
    FakeAudioContext.held[0]!();
    await tick();
    expect(FakeAudioContext.chimes()).toBe(1);
  });

  it("readies the audio again on a later click, after the browser suspended it", async () => {
    FakeAudioContext.policy = "gesture";
    const stop = prepareChime();
    FakeAudioContext.gesture();
    await tick();
    FakeAudioContext.made[0]!.state = "suspended";
    FakeAudioContext.gesture();
    await tick();
    playChime();
    expect(FakeAudioContext.chimes()).toBe(1);
    stop();
  });

  it("readies the audio on a tap, which activates the page only when the finger lifts", async () => {
    FakeAudioContext.policy = "gesture";
    const stop = prepareChime();
    window.dispatchEvent(new Event("pointerdown"));
    FakeAudioContext.inGesture = true;
    window.dispatchEvent(new Event("pointerup"));
    FakeAudioContext.inGesture = false;
    await tick();
    playChime();
    expect(FakeAudioContext.chimes()).toBe(1);
    stop();
  });

  it("stops listening when stopped", async () => {
    FakeAudioContext.policy = "gesture";
    const stop = prepareChime();
    stop();
    FakeAudioContext.gesture();
    await tick();
    playChime();
    await tick();
    expect(FakeAudioContext.chimes()).toBe(0);
  });

  it("does nothing where the browser has no Web Audio", () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(() => playChime()).not.toThrow();
  });
});
