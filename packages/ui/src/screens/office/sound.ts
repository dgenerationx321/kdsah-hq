/**
 * The office's optional soft sounds (§1.15 "optional soft sounds for Needs you and merges"; off unless
 * the user turns them on in Settings). Made with WebAudio from two or three short sine notes: no audio
 * files to load, nothing for the CSP to allow.
 *
 * Browsers start audio only after the user does something on the page, so the context is made (or
 * resumed) on a click or key press while sounds are on, and a sound plays only once audio runs — never
 * queued up to burst out later.
 */
export type OfficeSound = "needsYou" | "merged";

const NOTES: Record<OfficeSound, readonly number[]> = {
  // Two notes, down: something waits for you.
  needsYou: [880, 660],
  // Three notes, up: merged.
  merged: [523.25, 659.25, 783.99],
};

let context: AudioContext | undefined;

/** Called from a user's click or key press: makes audio ready to play. */
export const unlockSound = (): void => {
  try {
    context ??= new AudioContext();
    if (context.state === "suspended") void context.resume().catch(() => undefined);
  } catch {
    // No audio here.
  }
};

/** Plays a sound quietly if audio is running; otherwise nothing (and nothing waits to play later). */
export const playSound = (sound: OfficeSound): void => {
  const ctx = context;
  if (ctx?.state !== "running") return;
  try {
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
