import { useEffect, useState } from "react";
import { usePrefs } from "../app/prefs.js";

/** How long an element stays marked: the three beats (3 × 4 × --dur-slow = 3 s) and a little slack. */
export const ATTENTION_MS = 3_500;

/**
 * The last count each counter showed, per counter (e.g. `hud:<project>`), kept outside the components:
 * a screen switch or a Suspense fallback remounts them, and a remount must not pulse again for items
 * the user was already shown (ADR 0074).
 */
const lastSeen = new Map<string, number>();

/**
 * Whether a counter should pulse: its count rose since it last showed one. A counter seen for the first
 * time counts from 0, so items already waiting when HQ opens are pointed out once.
 */
export const attentionRose = (previous: number | undefined, next: number): boolean =>
  next > (previous ?? 0);

/**
 * Draws the eye to a count of waiting items that rose (the user's request, OQ-35, ADR 0074): true for
 * `ATTENTION_MS`, while `.attention` plays its three beats (under 5 s, so WCAG 2.2.2 needs no pause
 * control). Never under reduced motion. A rise while it is already on does not start it again.
 */
export const useAttention = (key: string, count: number): boolean => {
  const { reducedMotion } = usePrefs();
  const [on, setOn] = useState(false);
  const empty = count === 0;
  useEffect(() => {
    const rose = attentionRose(lastSeen.get(key), count);
    lastSeen.set(key, count);
    if (rose && !reducedMotion) setOn(true);
  }, [key, count, reducedMotion]);
  // The timer runs from the start of the pulse: later rises do not extend it. Reduced motion switched on
  // or nothing left waiting ends it at once.
  useEffect(() => {
    if (!on) return;
    if (reducedMotion || empty) {
      setOn(false);
      return;
    }
    const timer = setTimeout(() => {
      setOn(false);
    }, ATTENTION_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [on, reducedMotion, empty]);
  return on && !reducedMotion;
};
