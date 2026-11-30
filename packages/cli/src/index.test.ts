import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "./index.js";

describe("@kdsah-hq/cli", () => {
  it("exports its package name", () => {
    expect(PACKAGE_NAME).toBe("@kdsah-hq/cli");
  });
});
