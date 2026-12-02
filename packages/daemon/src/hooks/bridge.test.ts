import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hookBridgeBin, writeTokenFile } from "@kdsah-hq/adapters-agent";
import { createAgentWorld } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const runBridge = (
  args: { url: string; agentId: string; tokenFile: string },
  hook: string,
  input: unknown,
): Promise<string> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [
      hookBridgeBin(),
      args.url,
      args.agentId,
      args.tokenFile,
      hook,
    ]);
    let stdout = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
    child.on("close", () => {
      resolve(stdout);
    });
    child.stdin.end(JSON.stringify(input));
  });

/** The hook bridge against the real daemon: identity from the token, the guard's decision back. */
describe("hook bridge → daemon (§1.8)", () => {
  it("gets the guard's refusal for a push to the default branch, and an explicit allow otherwise", async () => {
    const w = await createAgentWorld(h);
    const workspace = w.workspaceOf("meera");
    mkdirSync(join(workspace, ".git"), { recursive: true });
    const tokenFile = writeTokenFile(workspace, w.tokens.meera);
    const args = { url: w.daemon.url, agentId: "meera", tokenFile };
    const refused = await runBridge(args, "PreToolUse", {
      session_id: "s1",
      cwd: workspace,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "git push origin HEAD:main" },
    });
    expect(JSON.parse(refused)).toMatchObject({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" },
    });
    // An allowed call is an explicit allow, so Claude Code does not ask a human (ADR 0015).
    const allowed = await runBridge(args, "PreToolUse", {
      cwd: workspace,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "git status" },
    });
    expect(JSON.parse(allowed)).toMatchObject({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
    });
  });

  it("is refused for another agent's id, even with a valid token", async () => {
    const w = await createAgentWorld(h);
    const workspace = w.workspaceOf("meera");
    mkdirSync(join(workspace, ".git"), { recursive: true });
    const tokenFile = writeTokenFile(workspace, w.tokens.meera);
    const out = await runBridge({ url: w.daemon.url, agentId: "ravi", tokenFile }, "PreToolUse", {
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_input: { file_path: "README.md" },
    });
    expect(JSON.parse(out)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });
});
