import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { firstLoad } from "../build/budget.js";

/** The first-load budget the UI build enforces (§1.16). */
describe("first-load budget", () => {
  it("counts only the entry files, gzipped, against the budget", () => {
    // Random bytes do not compress: about 8 kB gzipped.
    const big = randomBytes(4000).toString("hex");
    const result = firstLoad(
      [
        { fileName: "assets/index.js", initial: true, source: "console.log(1)" },
        { fileName: "assets/index.css", initial: true, source: ":root{}" },
        { fileName: "assets/Gallery.js", initial: false, source: big },
      ],
      1,
    );
    expect(result.ok).toBe(true);
    expect(result.files).toEqual(["assets/index.js", "assets/index.css"]);
    expect(firstLoad([{ fileName: "assets/index.js", initial: true, source: big }], 1).ok).toBe(
      false,
    );
  });
});
