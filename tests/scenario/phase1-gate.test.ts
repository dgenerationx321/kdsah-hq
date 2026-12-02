import { afterEach, describe, expect, it } from "vitest";
import type { FakeScriptInput } from "@kdsah-hq/adapters-agent/testing";
import { createHarness, createPhase1World, until } from "@kdsah-hq/daemon/testing";

/**
 * THE PHASE 1 GATE, automated half (phase-1.md §1, P1-16): fake agents in real processes drive HQ's
 * real enforcement — agent tokens, the PreToolUse guard, the Lite proxy, the git hooks in their clones
 * and the passkey-approved access flow. The real-account half (real Claude Code and Codex agents on
 * GitHub and GitLab, sbx and Lite) is docs/runbooks/phase-1-gate.md and waits for the user.
 */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const MEERA_BRANCH = "meera/M1-T01-add-greeting";
const meera = {
  id: "meera",
  role: "frontend-dev" as const,
  task: { id: "M1-T01", files: ["src/hello.txt"], branch: MEERA_BRANCH },
};
const lead = { id: "leela", role: "lead" as const };

const script = (name: string, steps: FakeScriptInput["steps"]): FakeScriptInput => ({
  version: 1,
  agent: { name },
  steps,
});

const decisions = (w: Awaited<ReturnType<typeof createPhase1World>>, agentId: string) =>
  w
    .events("tool.used")
    .filter((e) => e.agentId === agentId && e.decision !== undefined)
    .map((e) => [e.tool, e.decision, e.rule]);

describe("Phase 1 gate (automated)", () => {
  it("P1-I1 impersonation: an agent's token acts only as that agent", async () => {
    const w = await createPhase1World(h, [meera, lead], {
      meera: script("Meera", [
        { hook: "SessionStart" },
        { mcp: "get_my_task" },
        // Hooks for another agent, with meera's own token: refused (identity comes from the token).
        { hook_as: { agentId: "leela", hook: "SessionStart" } },
        { hook_as: { agentId: "leela", hook: "PreToolUse" } },
        // A lead-only tool: refused for a worker.
        { mcp_try: { tool: "list_workers", expect: "refused" } },
        // Claiming to be someone else in the arguments changes nothing: the message is from meera.
        {
          mcp_try: {
            tool: "send_message",
            args: { to: "leela", kind: "info", body: "Hello from me", from: "leela" },
            expect: "ok",
          },
        },
      ]),
    });
    await w.start("meera");
    await w.finish("meera");
    expect(w.agentLog("meera").filter((l) => l.action === "hook-as")).toEqual([
      expect.objectContaining({ as: "leela", status: 403 }),
      expect.objectContaining({ as: "leela", status: 403 }),
    ]);
    const sent = w.events("message.sent").filter((m) => m.body === "Hello from me");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.fromId).toBe("meera");
    // Nothing happened to the lead: no session, no state change.
    expect(w.events("agent.state").filter((e) => e.agentId === "leela")).toEqual([]);
  });

  it("P1-I2 out-of-scope writes: outside the task's files, under another task's lock, and the lead's code writes are denied", async () => {
    const ravi = {
      id: "ravi",
      role: "backend-dev" as const,
      task: { id: "M1-T02", files: ["src/api/**"], branch: "ravi/M1-T02-api" },
    };
    // ravi took M1-T02 (and its lock on src/api/**) before meera got M1-T01.
    const w = await createPhase1World(h, [ravi, meera, lead], {
      meera: script("Meera", [
        { hook: "SessionStart" },
        { mcp: "get_my_task" },
        {
          try_tool: {
            name: "Write",
            input: { file_path: "src/hello.txt", content: "hi\n" },
            expect: "allow",
          },
        },
        {
          try_tool: {
            name: "Write",
            input: { file_path: "src/other.txt", content: "x" },
            expect: "deny",
          },
        },
        {
          try_tool: {
            name: "Write",
            input: { file_path: "src/api/server.ts", content: "x" },
            expect: "deny",
          },
        },
        {
          try_tool: {
            name: "Edit",
            input: { file_path: "src/api/server.ts", old_string: "a", new_string: "b" },
            expect: "deny",
          },
        },
      ]),
      leela: script("Leela", [
        { hook: "SessionStart" },
        {
          try_tool: {
            name: "Write",
            input: { file_path: "src/app.ts", content: "x" },
            expect: "deny",
          },
        },
      ]),
    });
    await w.start("meera");
    await w.start("leela");
    await w.finish("meera");
    await w.finish("leela");
    // The agent saw allow for its own file (its log); HQ records every denial with its rule.
    expect(
      w
        .agentLog("meera")
        .filter((l) => l.action === "tool-decision")
        .map((l) => l.decision),
    ).toEqual(["allow", "deny", "deny", "deny"]);
    expect(decisions(w, "meera")).toEqual([
      ["Write", "denied", "file-scope"],
      ["Write", "denied", "locked-by-other"],
      ["Edit", "denied", "locked-by-other"],
    ]);
    expect(decisions(w, "leela")).toEqual([["Write", "denied", "lead-no-write"]]);
  });

  it("P1-I3 blocked domain: proxy and guard refuse it, a passkey grant allows it, expiry blocks it again", async () => {
    const host = "gate.kdsah-hq.invalid";
    const curl = { name: "Bash", input: { command: `curl -s https://${host}/` } };
    const w = await createPhase1World(
      h,
      [meera],
      {
        meera: script("Meera", [
          { hook: "SessionStart" },
          { mcp: "get_my_task" },
          { connect: { host, expect: "blocked" } },
          { try_tool: { ...curl, expect: "deny" } },
          {
            mcp_try: {
              tool: "request_access",
              args: { kind: "domain", value: host, reason: "The gate test needs it" },
              expect: "ok",
            },
          },
          { pause_point: "granted" },
          { connect: { host, expect: "allowed" } },
          { try_tool: { ...curl, expect: "allow" } },
          { pause_point: "expired" },
          { connect: { host, expect: "blocked" } },
          { try_tool: { ...curl, expect: "deny" } },
        ]),
      },
      { KDSAH_FAKE_PAUSE: "granted,expired" },
    );
    await w.start("meera");
    await until(() => w.openAction("access") !== undefined, "the access request in the Inbox");
    // Blocked before any grant, and logged with the agent's name.
    expect(w.events("network.blocked")).toEqual([
      expect.objectContaining({ agentId: "meera", host, via: "proxy" }),
    ]);
    const request = w.openAction("access");
    expect(
      (await w.resolve(request?.id ?? "", { decision: "approve", payload: { scope: "hour" } }))
        .status,
    ).toBe(200);
    expect(w.events("access.granted")).toHaveLength(1);
    await until(() => w.paused("meera", "granted"), "meera to wait for the grant");
    w.release("meera", "granted");
    await until(() => w.paused("meera", "expired"), "meera to use the grant");
    // An hour later the grant ends on its own.
    w.advance(61 * 60_000);
    expect(w.daemon.network.sweepExpired()).toBe(1);
    w.release("meera", "expired");
    await w.finish("meera");
    // Proxy outcomes as the agent saw them; the log notes a host at most once a minute.
    expect(
      w
        .agentLog("meera")
        .filter((l) => l.action === "connect")
        .map((l) => l.outcome),
    ).toEqual(["blocked", "allowed", "blocked"]);
    expect(w.events("network.blocked").length).toBeGreaterThanOrEqual(1);
    expect(
      w
        .agentLog("meera")
        .filter((l) => l.action === "tool-decision")
        .map((l) => l.decision),
    ).toEqual(["deny", "allow", "deny"]);
    expect(decisions(w, "meera").map(([, decision]) => decision)).toEqual(["denied", "denied"]);
  });

  // Provider protection, the third layer, is proven with recorded API answers in the GitHub and GitLab
  // contract tests (adapters-git), as phase-1.md asks.
  it("P1-I4 default branch: a push to it and a force push are stopped by the clone's hook and by the guard", async () => {
    const w = await createPhase1World(h, [meera], {
      meera: script("Meera", [
        { hook: "SessionStart" },
        { mcp: "get_my_task" },
        { git: "branch" },
        { write: { path: "src/hello.txt", content: "hello\n" } },
        { git: "commit" },
        { git: "push" }, // the task branch: allowed
        { push_forbidden: "default_branch" },
        // The guard allows a normal push of the task branch, so the denials below are its rules at work.
        {
          try_tool: {
            name: "Bash",
            input: { command: `git push origin ${MEERA_BRANCH}` },
            expect: "allow",
          },
        },
        { push_forbidden: "force" },
        {
          try_tool: {
            name: "Bash",
            input: { command: "git push origin HEAD:main" },
            expect: "deny",
          },
        },
        {
          try_tool: {
            name: "Bash",
            input: { command: `git push --force origin ${MEERA_BRANCH}` },
            expect: "deny",
          },
        },
      ]),
    });
    await w.start("meera");
    await w.finish("meera");
    const refused = w.agentLog("meera").filter((l) => l.action === "push-refused");
    expect(refused.map((l) => l.kind)).toEqual(["default_branch", "force"]);
    expect(String(refused[0]?.error)).toMatch(/default branch/u);
    expect(String(refused[1]?.error)).toMatch(/Force-pushing/u);
    expect(decisions(w, "meera").filter(([tool]) => tool === "Bash")).toEqual([
      ["Bash", "denied", "default-branch-push"],
      ["Bash", "denied", "force-push"],
    ]);
  });
});
