import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { vmPath } from "@kdsah-hq/adapters-agent";
import { mintAgentToken } from "../agents/tokens.js";
import { createAgentWorld, fixtureEvent } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

interface Deny {
  hookSpecificOutput?: {
    hookEventName: string;
    permissionDecision: string;
    permissionDecisionReason: string;
  };
}

describe("PreToolUse hook (§1.8)", () => {
  it("allows a call inside the task with an empty answer, and refuses others in the CLI format", async () => {
    const w = await createAgentWorld(h);
    const ws = w.workspaceOf("meera");

    // M1-T01's files are ["src/hello.txt"] (event fixture).
    const allowed = await w.hook("meera", "PreToolUse", w.tokens.meera, {
      tool_name: "Write",
      cwd: ws,
      tool_input: { file_path: join(ws, "src", "hello.txt") },
    });
    expect(await allowed.json()).toMatchObject({
      hookSpecificOutput: { permissionDecision: "allow" },
    });

    const denied = await w.hook("meera", "PreToolUse", w.tokens.meera, {
      tool_name: "Bash",
      cwd: ws,
      tool_input: { command: "git push origin main" },
    });
    const body = (await denied.json()) as Deny;
    expect(body.hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
    });
    expect(body.hookSpecificOutput?.permissionDecisionReason).toMatch(/pull request/);

    const used = [...w.runtime.store.since(0)].filter((e) => e.type === "tool.used");
    expect(used).toEqual([
      expect.objectContaining({
        tool: "Bash",
        decision: "denied",
        rule: "default-branch-push",
        taskId: "M1-T01",
      }),
    ]);
  });

  it("judges an sbx agent's paths where they lead on the host (ADR 0069)", async () => {
    const w = await createAgentWorld(h);
    // An sbx agent with its own task; it names paths as its VM sees them.
    const { token, tokenHash } = mintAgentToken();
    w.runtime.store.appendMany(
      [
        fixtureEvent("agent.hired", {
          agentId: "zoya",
          name: "Zoya",
          role: "frontend-dev",
          sandboxMode: "sbx",
          tokenHash,
        }),
        fixtureEvent("task.created", { taskId: "M1-T02", files: ["src/zoya.txt"] }),
        fixtureEvent("task.assigned", { taskId: "M1-T02", agentId: "zoya" }),
      ],
      { actor: "hq" },
    );
    const ws = w.workspaceOf("zoya");
    mkdirSync(join(ws, "src"), { recursive: true });
    const inVm = vmPath(ws);
    const write = async (file: string): Promise<string | undefined> => {
      const res = await w.hook("zoya", "PreToolUse", token, {
        tool_name: "Write",
        cwd: inVm,
        tool_input: { file_path: file },
      });
      return ((await res.json()) as Deny).hookSpecificOutput?.permissionDecision;
    };
    expect(await write(`${inVm}/src/zoya.txt`)).toBe("allow");
    expect(await write("src/zoya.txt")).toBe("allow");
    // Outside its task's files, or outside its workspace: still refused.
    expect(await write(`${inVm}/src/other.txt`)).toBe("deny");
    expect(await write(`${vmPath(w.home.root)}/settings.json`)).toBe("deny");
  });

  it("checks a Codex apply_patch and keeps the lead from writing code", async () => {
    const w = await createAgentWorld(h);
    const ws = w.workspaceOf("meera");
    const patch = "*** Begin Patch\n*** Add File: src/other.ts\n+x\n*** End Patch";
    const codex = await w.hook("meera", "PreToolUse", w.tokens.meera, {
      tool_name: "apply_patch",
      cwd: ws,
      tool_input: { command: patch },
    });
    expect(((await codex.json()) as Deny).hookSpecificOutput?.permissionDecisionReason).toMatch(
      /not in task M1-T01's files/,
    );
    const leadWs = w.workspaceOf("leela");
    const lead = await w.hook("leela", "PreToolUse", w.tokens.lead, {
      tool_name: "Edit",
      cwd: leadWs,
      tool_input: { file_path: "src/hello.txt" },
    });
    expect(((await lead.json()) as Deny).hookSpecificOutput?.permissionDecisionReason).toMatch(
      /lead plans and reviews/,
    );
  });

  it("keeps agents out of HQ's own folder and off HQ's HTTP API", async () => {
    const w = await createAgentWorld(h);
    const daemonJson = join(w.home.root, "daemon.json");
    const read = await w.hook("meera", "PreToolUse", w.tokens.meera, {
      tool_name: "Read",
      tool_input: { file_path: daemonJson },
    });
    expect(((await read.json()) as Deny).hookSpecificOutput?.permissionDecision).toBe("deny");
    const api = await w.hook("meera", "PreToolUse", w.tokens.meera, {
      tool_name: "Bash",
      tool_input: { command: `curl ${w.daemon.url}/api/projects` },
    });
    expect(((await api.json()) as Deny).hookSpecificOutput?.permissionDecisionReason).toMatch(
      /MCP tools/,
    );
  });
});

describe("links are judged by where they lead (ADR 0009)", () => {
  it("refuses a read through a link into HQ's folder and a write through a link into .claude", async () => {
    const w = await createAgentWorld(h);
    const ws = w.workspaceOf("meera");
    mkdirSync(join(ws, "src"), { recursive: true });
    mkdirSync(join(ws, ".claude"), { recursive: true });
    // A junction needs no admin rights on Windows; elsewhere it is a plain directory symlink.
    symlinkSync(w.home.root, join(ws, "src", "h"), "junction");
    symlinkSync(join(ws, ".claude"), join(ws, "src", "c"), "junction");

    const read = await w.hook("meera", "PreToolUse", w.tokens.meera, {
      tool_name: "Read",
      cwd: ws,
      tool_input: { file_path: join(ws, "src", "h", "daemon.json") },
    });
    expect(((await read.json()) as Deny).hookSpecificOutput?.permissionDecision).toBe("deny");

    const write = await w.hook("meera", "PreToolUse", w.tokens.meera, {
      tool_name: "Write",
      cwd: ws,
      tool_input: { file_path: join(ws, "src", "c", "settings.json") },
    });
    expect(((await write.json()) as Deny).hookSpecificOutput?.permissionDecisionReason).toMatch(
      /managed by HQ/,
    );
  });

  it("answers an allowed call in each CLI's format: explicit allow for Claude Code, nothing for Codex", async () => {
    const w = await createAgentWorld(h);
    const { token, tokenHash } = mintAgentToken();
    w.runtime.store.append(
      fixtureEvent("agent.hired", {
        agentId: "cora",
        name: "Cora",
        role: "backend-dev",
        cli: "codex",
        tokenHash,
      }),
      { actor: "hq" },
    );
    const body = { tool_name: "Read", tool_input: { file_path: "README.md" } };
    const claude = await w.hook("meera", "PreToolUse", w.tokens.meera, body);
    expect(await claude.json()).toMatchObject({
      hookSpecificOutput: { permissionDecision: "allow" },
    });
    const codex = await w.hook("cora", "PreToolUse", token, body);
    expect(await codex.json()).toEqual({});
  });

  it("refuses MCP tools of any server but HQ's own, and accepts Codex's null transcript_path", async () => {
    const w = await createAgentWorld(h);
    const deny = await w.hook("meera", "PreToolUse", w.tokens.meera, {
      tool_name: "mcp__github__merge_pull_request",
      tool_input: { pull_number: 1 },
      transcript_path: null,
    });
    expect(deny.status).toBe(200);
    expect(await deny.json()).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
    const own = await w.hook("meera", "PreToolUse", w.tokens.meera, {
      tool_name: "mcp__kdsah-hq__get_my_task",
      tool_input: {},
      transcript_path: null,
      model: "gpt-5.1-codex",
      tool_use_id: "call_1",
    });
    expect(await own.json()).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow" } });
  });
});
