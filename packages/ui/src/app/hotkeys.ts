/**
 * The §1.15 hotkeys, scoped per WCAG 2.1.4 (ADR 0050). A pure decision from the key and where focus is,
 * so the rules are unit-tested; the layer that acts on them lives in `HotkeyLayer`.
 */

export type HotkeyAction =
  | { kind: "palette" }
  | { kind: "emergency" }
  | { kind: "inbox" }
  | { kind: "toggleView" }
  | { kind: "pause" }
  | { kind: "agent"; position: number };

/**
 * Where the key was pressed: `body` (the page itself or the office canvas: nothing else wants the key),
 * `heading` (the page heading focused after a navigation: `Tab` moves on from it into the page, so a
 * keyboard user is never bounced between office and dashboard), `control` (a link, button or other
 * control: it keeps Tab and Space), `editable` (typing), `dialog` (an open dialog owns the keyboard).
 */
export type FocusPlace = "body" | "heading" | "control" | "editable" | "dialog";

export interface KeyInput {
  key: string;
  code?: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}

const TEXT_INPUTS = new Set([
  "text",
  "search",
  "email",
  "url",
  "tel",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
]);

/** Classifies the focused element (the event target). */
export const focusPlace = (target: Element | null): FocusPlace => {
  if (target === null || target === document.body || target === document.documentElement) {
    return "body";
  }
  if (target.closest('[role="dialog"], [role="alertdialog"]') !== null) return "dialog";
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    return "editable";
  }
  if (target instanceof HTMLInputElement) {
    return TEXT_INPUTS.has(target.type) ? "editable" : "control";
  }
  if (target instanceof HTMLElement && target.isContentEditable) return "editable";
  // The office canvas itself (not the HUD buttons floating over it) takes keys like the page body.
  if (target.hasAttribute("data-office-canvas")) return "body";
  // A heading focused after a navigation (ADR 0049) is a place to read, not a control.
  if (target.hasAttribute("data-page-heading")) return "heading";
  return "control";
};

/**
 * What a key press means, or undefined to leave it to the browser:
 * - `Shift`+`Esc` (emergency stop) works everywhere except inside a dialog, even with shortcuts off;
 * - the rest only with shortcuts on, never with Ctrl / Alt / Meta, while composing text, on a repeat,
 *   inside an input or a dialog;
 * - `Space` on the page body or a page heading, `Tab` only on the page body (on a control they keep their
 *   meaning; from a heading `Tab` moves into the page).
 */
export const decideHotkey = (
  e: KeyInput,
  place: FocusPlace,
  shortcutsOn: boolean,
): HotkeyAction | undefined => {
  if (e.isComposing === true) return undefined;
  if (e.ctrlKey || e.altKey || e.metaKey) return undefined;
  if (e.key === "Escape" && e.shiftKey) {
    return place === "dialog" || e.repeat === true ? undefined : { kind: "emergency" };
  }
  if (!shortcutsOn || e.repeat === true) return undefined;
  if (place === "dialog" || place === "editable") return undefined;
  if (e.key === " ") {
    return (place === "body" || place === "heading") && !e.shiftKey ? { kind: "pause" } : undefined;
  }
  if (e.key === "Tab") return place === "body" && !e.shiftKey ? { kind: "toggleView" } : undefined;
  if (e.key === "/") return { kind: "palette" };
  // `N` by its letter, or by its physical key on layouts without a Latin N (Hindi InScript).
  if (e.key === "n" || e.key === "N" || (e.code === "KeyN" && !/^[a-z]$/iu.test(e.key))) {
    return { kind: "inbox" };
  }
  if (/^[1-9]$/u.test(e.key)) return { kind: "agent", position: Number(e.key) };
  return undefined;
};
