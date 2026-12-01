import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  baseAllowlist,
  evaluatePreToolUse,
  normaliseToolCall,
  type GuardContext,
} from "@kdsah-hq/core";
import type { HqEvent } from "@kdsah-hq/shared";
import { currentTask, type AgentCaller } from "../agents/identify.js";
import type { HqHome } from "../home.js";
import type { ProjectRegistry } from "../projects/registry.js";
import type { ProjectRuntime } from "../projects/runtime.js";
import type { HookPayload } from "./schemas.js";
import { toolTarget } from "./target.js";

/** What the guard needs from the daemon that is not in the event log. */
export interface GuardEnv {
  home: HqHome;
  registry: ProjectRegistry;
  port: () => number;
}

const defaultBranches = new WeakMap<ProjectRuntime, string>();

/** The project's default branch, from its `project.created` event (read once, then cached). */
const defaultBranchOf = (runtime: ProjectRuntime): string => {
  const cached = defaultBranches.get(runtime);
  if (cached !== undefined) return cached;
  for (const e of runtime.store.since(0, { types: ["project.created"] })) {
    if (e.type === "project.created") {
      defaultBranches.set(runtime, e.defaultBranch);
      return e.defaultBranch;
    }
  }
  return "main";
};

/** The deny answer both Claude Code and Codex enforce (stdout JSON; "allow" is an empty answer). */
const denyBody = (reason: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: reason,
  },
});

/**
 * Decides a `PreToolUse` hook (§1.8) with the pure guard rules. A refusal is recorded as `tool.used`
 * with the rule (ADR 0007) for the timeline and the audit view; allowed calls are recorded later by
 * `PostToolUse`, so nothing is counted twice.
 */
export const decidePreToolUse = (
  caller: AgentCaller,
  payload: HookPayload,
  env: GuardEnv,
): { body: object; events: HqEvent[] } => {
  const { agent, runtime, projectId } = caller;
  const workspace = join(env.home.agentsDir(projectId), agent.id);
  const task = currentTask(caller);
  const ctx: GuardContext = {
    role: agent.role,
    sandbox: agent.sandboxMode,
    workspace,
    cwd: payload.cwd ?? workspace,
    caseInsensitive: process.platform === "win32" || process.platform === "darwin",
    hqHome: env.home.root,
    tempDirs: [tmpdir()],
    daemonPort: env.port(),
    defaultBranch: defaultBranchOf(runtime),
    ...(task === undefined
      ? {}
      : { task: { id: task.id, files: task.files, shared: task.shared } }),
    lockedByOthers: [],
    allowedDomains: baseAllowlist(agent.cli, env.registry.get(projectId).remoteUrl),
  };
  const tool = payload.tool_name;
  const decision =
    tool === undefined
      ? ({
          decision: "deny",
          rule: "unparsed-command",
          reason: "HQ could not tell which tool this is",
        } as const)
      : evaluatePreToolUse(ctx, normaliseToolCall(tool, payload.tool_input));
  if (decision.decision === "allow") return { body: {}, events: [] };
  const target = toolTarget(payload.tool_input, payload.cwd);
  return {
    body: denyBody(decision.reason),
    events: [
      {
        type: "tool.used",
        agentId: agent.id,
        ...(task === undefined ? {} : { taskId: task.id }),
        tool: tool ?? "unknown",
        ...(target === undefined ? {} : { target }),
        decision: "denied",
        rule: decision.rule,
      },
    ],
  };
};
