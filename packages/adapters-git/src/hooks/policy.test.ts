import { describe, expect, it } from "vitest";
import {
  addedLines,
  checkPush,
  parseBranch,
  parsePushLines,
  scanSecrets,
  secretFile,
} from "./policy.js";

const A = "a".repeat(40);
const B = "b".repeat(40);
const Z = "0".repeat(40);
const facts = (isAncestor: (a: string, b: string) => boolean | undefined = () => true) => ({
  defaultBranch: "main",
  agentId: "meera",
  isAncestor,
});
const push = (remoteRef: string, localSha = A, remoteSha = Z) =>
  parsePushLines(`refs/heads/x ${localSha} ${remoteRef} ${remoteSha}\n`);

describe("branch names", () => {
  it("accepts the agent's own task branch and returns its task", () => {
    expect(parseBranch("meera", "meera/M1-T03-login-form")).toEqual({ ok: true, taskId: "M1-T03" });
  });
  it.each([
    "main",
    "meera/login-form",
    "meera/M1-T03",
    "meera/M1-T03-Login",
    "ravi/M1-T03-login",
    "meera/M1-T03-login--x",
    "meera/M1-T03-login/extra",
  ])("refuses %s", (branch) => {
    expect(parseBranch("meera", branch).ok).toBe(false);
  });
});

describe("pre-push policy", () => {
  it("allows a new task branch and a fast-forward", () => {
    expect(checkPush(push("refs/heads/meera/M1-T03-login"), facts())).toEqual([]);
    expect(checkPush(push("refs/heads/meera/M1-T03-login", A, B), facts())).toEqual([]);
  });
  it("refuses the default branch, deletions, tags, other branches and force pushes", () => {
    expect(checkPush(push("refs/heads/main"), facts())[0]).toMatch(/default branch/u);
    expect(checkPush(push("refs/heads/meera/M1-T03-login", Z, A), facts())[0]).toMatch(/Deleting/u);
    expect(checkPush(push("refs/tags/v1"), facts())[0]).toMatch(/Only task branches/u);
    expect(checkPush(push("refs/heads/ravi/M1-T03-x"), facts())[0]).toMatch(/another agent/u);
    expect(
      checkPush(
        push("refs/heads/meera/M1-T03-login", A, B),
        facts(() => false),
      )[0],
    ).toMatch(/Force-pushing/u);
    expect(
      checkPush(
        push("refs/heads/meera/M1-T03-login", A, B),
        facts(() => undefined),
      )[0],
    ).toMatch(/git fetch/u);
  });
  it("checks every ref of a multi-ref push", () => {
    const lines = parsePushLines(
      `refs/heads/a ${A} refs/heads/meera/M1-T03-x ${Z}\nrefs/heads/b ${A} refs/heads/main ${B}\n`,
    );
    expect(checkPush(lines, facts())).toHaveLength(1);
  });
});

describe("secret scan", () => {
  it.each([
    ["-----BEGIN OPENSSH PRIVATE KEY-----", "private key"], // kdsah-hq:allow-secret (test data)
    ["key = AKIAIOSFODNN7EXAMPLE", "AWS access key"], // kdsah-hq:allow-secret (test data)
    [`token: ghp_${"x".repeat(36)}`, "GitHub token"],
    ["GITLAB=glpat-abcdefghij1234567890", "GitLab token"], // kdsah-hq:allow-secret (test data)
    ["const k = 'sk-ant-api03-abcdefghijklmnopqrstuv'", "Anthropic API key"], // kdsah-hq:allow-secret (test data)
    [`stripe sk_live_${"a".repeat(24)}`, "Stripe live key"],
  ])("finds %s", (line, name) => {
    expect(scanSecrets([line]).map((f) => f.name)).toContain(name);
  });
  it("leaves ordinary code alone", () => {
    expect(
      scanSecrets([
        "const apiKey = process.env.API_KEY;",
        "// see https://github.com/org/repo",
        "sk-learn is a library",
        "AKIA is a prefix",
      ]),
    ).toEqual([]);
  });
  it("knows files that hold secrets, and allows examples", () => {
    for (const path of [".env", "app/.env.local", "certs/server.pem", "id_ed25519", "x.p12"]) {
      expect(secretFile(path)).toBe(true);
    }
    for (const path of [".env.example", "env.ts", "src/key.ts", "docs/credentials.md"]) {
      expect(secretFile(path)).toBe(false);
    }
  });
});

describe("added lines of a diff", () => {
  it("reads hunk additions only, including content that starts with ++", () => {
    const diff = [
      "diff --git a/x b/x",
      "--- a/x",
      "+++ b/x",
      "@@ -0,0 +1,2 @@",
      "+plain",
      "+++starts with plus",
      "-removed",
    ].join("\n");
    expect(addedLines(diff)).toEqual(["plain", "++starts with plus"]);
  });
});
