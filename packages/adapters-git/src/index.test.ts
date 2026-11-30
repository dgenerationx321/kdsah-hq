import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "./index.js";

describe("@kdsah-hq/adapters-git", () => {
  it("exports its package name", () => {
    expect(PACKAGE_NAME).toBe("@kdsah-hq/adapters-git");
  });
});
