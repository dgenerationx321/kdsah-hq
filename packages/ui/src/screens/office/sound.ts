/**
 * The office's optional soft sounds (§1.15 "optional soft sounds for Needs you and merges"; off unless
 * the user turns them on in Settings). Made with WebAudio from two or three short sine notes: no audio
 * files to load, nothing for the CSP to allow.
 */
export type OfficeSound = "needsYou" | "merged";

const NOTES: Record<OfficeSound, readonly number[]> = {
  // Two notes, down: something waits for you.
  needsYou: [880, 660],
  // Three notes, up: merged.
  merged: [523.25, 659.25, 783.99],
};

let context: AudioContext | undefined;

/** Plays a sound quietly; a browser that blocks or lacks audio simply plays nothing. */
export const playSound = (sound: OfficeSound): void => {
  try {
    context ??= new AudioContext();
    const ctx = context;
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    NOTES[sound].forEach((frequency, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = frequency;
      const at = ctx.currentTime + i * 0.09;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.08, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.25);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.3);
    });
  } catch {
    // No audio here: the office stays silent.
  }
};
