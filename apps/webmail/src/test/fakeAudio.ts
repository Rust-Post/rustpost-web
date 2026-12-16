import { vi } from "vitest";

/** Web Audio, as far as the chime uses it: what was played is counted in tones. */
export class FakeAudioContext {
  static made: FakeAudioContext[] = [];
  /**
   * Whether the page may play sound. "sticky": once the user did something on
   * the page (Chrome); "gesture": only for audio made or resumed while the
   * user's gesture is handled (Safari), see `gesture`.
   */
  static allowed = true;
  static policy: "sticky" | "gesture" = "sticky";
  /** A user's gesture is being handled. */
  static inGesture = false;
  static may(): boolean {
    return FakeAudioContext.policy === "gesture" ? FakeAudioContext.inGesture : FakeAudioContext.allowed;
  }
  state: AudioContextState = FakeAudioContext.may() ? "running" : "suspended";
  currentTime = 0;
  destination = {};
  tones = 0;
  constructor() {
    FakeAudioContext.made.push(this);
  }
  /** Resumes later, as the browser does, and only if allowed by then. */
  /** Resumes held back by the test: each runs when the test calls it, as when the browser answers late. */
  static held: (() => void)[] = [];
  static holdResume = false;
  resume = vi.fn(async () => {
    if (FakeAudioContext.holdResume) {
      await new Promise<void>((resolve) =>
        FakeAudioContext.held.push(() => {
          this.state = "running";
          resolve();
        }),
      );
      return;
    }
    const may = FakeAudioContext.may();
    await Promise.resolve();
    if (may || (FakeAudioContext.policy === "sticky" && FakeAudioContext.allowed)) this.state = "running";
  });
  close = vi.fn(async () => {
    this.state = "closed";
  });
  createOscillator() {
    return { type: "", frequency: { value: 0 }, connect: (node: unknown) => node, start: () => void this.tones++, stop: () => {} };
  }
  createGain() {
    const ramp = () => {};
    return { gain: { setValueAtTime: ramp, linearRampToValueAtTime: ramp, exponentialRampToValueAtTime: ramp }, connect: (node: unknown) => node };
  }
  /** Chimes played by every context so far (two tones each). */
  static chimes(): number {
    return FakeAudioContext.made.reduce((sum, context) => sum + context.tones, 0) / 2;
  }
  static reset() {
    FakeAudioContext.made = [];
    FakeAudioContext.allowed = true;
    FakeAudioContext.policy = "sticky";
    FakeAudioContext.inGesture = false;
    FakeAudioContext.held = [];
    FakeAudioContext.holdResume = false;
  }
  /** The user clicks: the browser allows sound, and handlers run within the gesture. */
  static gesture(target: EventTarget = window) {
    FakeAudioContext.allowed = true;
    FakeAudioContext.inGesture = true;
    try {
      target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    } finally {
      FakeAudioContext.inGesture = false;
    }
  }
}
