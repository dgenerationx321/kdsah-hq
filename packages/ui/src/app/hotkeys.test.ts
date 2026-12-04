import { describe, expect, it } from "vitest";
import { decideHotkey, type FocusPlace, type KeyInput } from "./hotkeys.js";

/** ADR 0050: the §1.15 hotkeys, scoped per WCAG 2.1.4. */

const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  key: k,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});

describe("hotkeys", () => {
  it("maps each key on the page body", () => {
    expect(decideHotkey(key("/"), "body", true)).toEqual({ kind: "palette" });
    expect(decideHotkey(key("n"), "body", true)).toEqual({ kind: "inbox" });
    expect(decideHotkey(key("N", { shiftKey: true }), "body", true)).toEqual({ kind: "inbox" });
    expect(decideHotkey(key("3"), "body", true)).toEqual({ kind: "agent", position: 3 });
    expect(decideHotkey(key(" "), "body", true)).toEqual({ kind: "pause" });
    expect(decideHotkey(key("Tab"), "body", true)).toEqual({ kind: "toggleView" });
    expect(decideHotkey(key("Escape", { shiftKey: true }), "body", true)).toEqual({
      kind: "emergency",
    });
    expect(decideHotkey(key("0"), "body", true)).toBeUndefined();
    expect(decideHotkey(key("x"), "body", true)).toBeUndefined();
  });

  it("leaves Space and Tab to a focused control, but keeps the character keys there", () => {
    expect(decideHotkey(key(" "), "control", true)).toBeUndefined();
    expect(decideHotkey(key("Tab"), "control", true)).toBeUndefined();
    expect(decideHotkey(key("Tab", { shiftKey: true }), "body", true)).toBeUndefined();
    expect(decideHotkey(key("/"), "control", true)).toEqual({ kind: "palette" });
  });

  it("never fires while typing, inside a dialog, with a modifier, composing or repeating", () => {
    for (const place of ["editable", "dialog"] as FocusPlace[]) {
      for (const k of ["/", "n", "1", " ", "Tab"]) {
        expect(decideHotkey(key(k), place, true), `${k} in ${place}`).toBeUndefined();
      }
    }
    expect(decideHotkey(key("n", { ctrlKey: true }), "body", true)).toBeUndefined();
    expect(decideHotkey(key("1", { altKey: true }), "body", true)).toBeUndefined();
    expect(decideHotkey(key("/", { metaKey: true }), "body", true)).toBeUndefined();
    expect(decideHotkey(key("n", { isComposing: true }), "body", true)).toBeUndefined();
    expect(decideHotkey(key(" ", { repeat: true }), "body", true)).toBeUndefined();
  });

  it("turns off with the preference, except the emergency stop", () => {
    for (const k of ["/", "n", "1", " ", "Tab"]) {
      expect(decideHotkey(key(k), "body", false), k).toBeUndefined();
    }
    expect(decideHotkey(key("Escape", { shiftKey: true }), "editable", false)).toEqual({
      kind: "emergency",
    });
    // An open dialog owns Escape.
    expect(decideHotkey(key("Escape", { shiftKey: true }), "dialog", true)).toBeUndefined();
    expect(decideHotkey(key("Escape"), "body", true)).toBeUndefined();
  });
});

describe("hotkeys from a page heading (focused after a navigation)", () => {
  it("lets Tab move into the page, so office and dashboard never bounce focus", () => {
    expect(decideHotkey(key("Tab"), "heading", true)).toBeUndefined();
    expect(decideHotkey(key(" "), "heading", true)).toEqual({ kind: "pause" });
    expect(decideHotkey(key("2"), "heading", true)).toEqual({ kind: "agent", position: 2 });
  });

  it("finds N by its physical key on a layout without a Latin N", () => {
    expect(decideHotkey(key("ल", { code: "KeyN" }), "body", true)).toEqual({ kind: "inbox" });
    expect(decideHotkey(key("b", { code: "KeyN" }), "body", true)).toBeUndefined();
  });
});
