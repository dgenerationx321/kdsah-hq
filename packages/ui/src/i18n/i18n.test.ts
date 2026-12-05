import { describe, expect, it } from "vitest";
import { en } from "./en.js";
import { hi } from "./hi.js";

/** Hindi and English strings from day one (§1.15); the key sets are also enforced by typecheck. */
describe("strings", () => {
  it("Hindi has exactly the English keys", () => {
    expect(Object.keys(hi).sort()).toEqual(Object.keys(en).sort());
  });

  it("no string is empty, and Hindi text is written in Devanagari", () => {
    for (const [key, text] of Object.entries(en)) expect(text.trim(), key).not.toBe("");
    // Brand names, paths and examples may stay Latin; every other Hindi string has Devanagari in it.
    // Product and system names stay in Latin script in Hindi too.
    const latinOnly = new Set([
      "app.name",
      "gallery.repoPlaceholder",
      "setup.os.macos",
      "setup.os.windows",
      "setup.os.linux",
      "setup.check.node",
      "setup.check.git",
      "setup.check.tmux",
      "setup.check.sbx",
      // The proposed README line: committed to the user's repository as written.
      "setup.testrun.default",
    ]);
    for (const [key, text] of Object.entries(hi)) {
      expect(text.trim(), key).not.toBe("");
      if (!latinOnly.has(key)) expect(text, key).toMatch(/[ऀ-ॿ]/u);
    }
  });
});
