import { describe, expect, it } from "vitest";
import { parseRoute, projectPath } from "./router.js";

/** ADR 0049: the page's addresses. */
describe("routes", () => {
  it("leads / to the Lobby and a project to its office by default", () => {
    expect(parseRoute("/")).toEqual({ kind: "lobby" });
    expect(parseRoute("/passkeys")).toEqual({ kind: "passkeys" });
    expect(parseRoute("/passkeys/x")).toEqual({ kind: "notFound" });
    expect(parseRoute("/p/shop-7f3a2c")).toEqual({
      kind: "project",
      projectId: "shop-7f3a2c",
      screen: "office",
    });
    expect(parseRoute("/p/shop-7f3a2c/inbox/")).toEqual({
      kind: "project",
      projectId: "shop-7f3a2c",
      screen: "inbox",
    });
  });

  it("/setup is the setup wizard (ADR 0064)", () => {
    expect(parseRoute("/setup")).toEqual({ kind: "setup" });
  });

  it("refuses unknown screens, extra parts, other prefixes and broken encodings", () => {
    for (const path of [
      "/p",
      "/p/x/nope",
      "/p/x/home/more",
      "/q/x",
      "/p/%E0%A4/home",
      "/setup/x",
    ]) {
      expect(parseRoute(path), path).toEqual({ kind: "notFound" });
    }
  });

  it("round-trips ids through the path, the office being the project's own path", () => {
    expect(projectPath("shop-7f3a2c")).toBe("/p/shop-7f3a2c");
    expect(projectPath("shop-7f3a2c", "home")).toBe("/p/shop-7f3a2c/home");
    const odd = "a/b c";
    expect(parseRoute(projectPath(odd, "team"))).toEqual({
      kind: "project",
      projectId: odd,
      screen: "team",
    });
  });
});
