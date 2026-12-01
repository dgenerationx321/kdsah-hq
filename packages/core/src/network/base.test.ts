import { describe, expect, it } from "vitest";
import { baseAllowlist, gitHostOf } from "./base.js";

describe("base allowlist (§1.7)", () => {
  it("has the CLI's AI provider, the git host and the package registries", () => {
    const list = baseAllowlist("claude-code", "https://github.com/kumar/shop.git");
    expect(list).toEqual(
      expect.arrayContaining(["anthropic.com", "github.com", "registry.npmjs.org"]),
    );
    expect(list).not.toContain("openai.com");
    expect(baseAllowlist("codex", "git@git.example.com:team/app.git")).toEqual(
      expect.arrayContaining(["openai.com", "git.example.com"]),
    );
  });

  it("reads hosts from every git remote spelling", () => {
    expect(gitHostOf("https://gitlab.com/a/b.git")).toBe("gitlab.com");
    expect(gitHostOf("git@github.com:a/b.git")).toBe("github.com");
    expect(gitHostOf("ssh://git@Git.Example.com:2222/a/b")).toBe("git.example.com");
    expect(gitHostOf("/local/bare.git")).toBeUndefined();
    expect(gitHostOf(undefined)).toBeUndefined();
  });
});
