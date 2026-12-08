import { useEffect, useRef, useState, type AnimationEvent } from "react";
import { usePrefs } from "../app/prefs.js";

/**
 * Whether a count of things waiting for the user rose: the moment a "Needs you" counter or badge draws
 * the eye (the user's request in the first local run, ADR 0074). The first count seen counts as risen
 * from 0, so items already waiting when a screen opens are pointed out once too.
 */
export const attentionRose = (previous: number, next: number): boolean => next > previous;

/**
 * Draws attention to a count that rose: returns the props for the element that pulses. The pulse is a
 * short CSS animation (`.attention`, three beats, under 5 s, so it never needs a pause control, WCAG
 * 2.2.2) and ends by itself (`animationend`). Never under reduced motion: the colour alone remains.
 */
export const useAttention = (
  count: number,
): { "data-attention"?: "on"; className: string; onAnimationEnd: (e: AnimationEvent) => void } => {
  const { reducedMotion } = usePrefs();
  const previous = useRef(0);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const rose = attentionRose(previous.current, count);
    previous.current = count;
    if (rose && !reducedMotion) setOn(true);
    if (count === 0) setOn(false);
  }, [count, reducedMotion]);
  const active = on && !reducedMotion;
  return {
    ...(active ? { "data-attention": "on" as const } : {}),
    className: active ? "attention" : "",
    // Only its own pulse ends it, not an animation of something inside.
    onAnimationEnd: (e) => {
      if (e.target === e.currentTarget) setOn(false);
    },
  };
};
