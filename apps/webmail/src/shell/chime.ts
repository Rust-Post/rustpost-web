/**
 * The new-mail chime: two short tones made with Web Audio, so there is no
 * sound file to ship. Browsers let a page play sound only after the user did
 * something on it (a click, a tap, a key), and some (Safari) only resume
 * audio inside such a gesture, also after they suspended it in the
 * background; `prepareChime` readies the audio on every gesture while it is
 * not running, and until then the chime stays silent.
 */

/** The two notes, in Hz, and how long each sounds, in seconds. */
const NOTES = [880, 1318.5];
const NOTE_S = 0.14;
const VOLUME = 0.18;
/** A tap activates the page only when the finger lifts: pointerup, touchend, click. */
const GESTURES: (keyof WindowEventMap)[] = ["pointerdown", "pointerup", "touchend", "click", "keydown"];
/** A chime that waits longer than this for the audio to resume is dropped: it would sound late, for mail long seen. */
const LATE_MS = 500;

let context: AudioContext | null = null;

function audio(): AudioContext | null {
  if (context) return context;
  try {
    // Throws where there is no Web Audio.
    context = new globalThis.AudioContext();
  } catch {
    return null;
  }
  return context;
}

/** Readies the audio on the user's gestures on this page, while it is not running. Returns what stops listening. */
export function prepareChime(): () => void {
  const ready = () => {
    const ctx = audio();
    if (ctx && ctx.state !== "running") void ctx.resume().catch(() => {});
  };
  for (const gesture of GESTURES) window.addEventListener(gesture, ready, true);
  return () => {
    for (const gesture of GESTURES) window.removeEventListener(gesture, ready, true);
  };
}

/** Plays the chime, if the page may play sound by now; otherwise nothing. */
export function playChime(now: () => number = () => Date.now()): void {
  const ctx = audio();
  if (!ctx) return;
  if (ctx.state === "running") {
    tones(ctx);
    return;
  }
  // Suspended (the browser may suspend audio a page does not use): it plays if it resumes at once.
  const asked = now();
  ctx.resume().then(
    () => {
      if (ctx.state === "running" && now() - asked < LATE_MS) tones(ctx);
    },
    () => {},
  );
}

function tones(ctx: AudioContext): void {
  const start = ctx.currentTime + 0.01;
  NOTES.forEach((frequency, index) => {
    const at = start + index * NOTE_S;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    // A soft attack and a fading tail, so that it does not click.
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(VOLUME, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + NOTE_S * 1.8);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + NOTE_S * 2);
  });
}

/** Forgets the audio; tests use it between cases. */
export function resetChime(): void {
  void context?.close().catch(() => {});
  context = null;
}
