import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  baseAllowlist,
  evaluatePreToolUse,
  normaliseToolCall,
  type GuardContext,
  type GuardDecision,
} from "@kdsah-hq/core";
import { runGit } from "@kdsah-hq/adapters-git";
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

/**
 * The clone's current branch and its upstream, read only when the command may push (`git push`
 * without a refspec pushes whatever is checked out; ADR 0009). Unknown values make the guard refuse
 * such a push rather than guess.
 */
const gitStateOf = async (
  workspace: string,
  defaultBranch: string,
  command: string | undefined,
): Promise<GuardContext["git"]> => {
  if (command === undefined || !/\bpush\b/.test(command)) return { defaultBranch };
  const read = async (args: string[]): Promise<string | undefined> => {
    try {
      const out = (await runGit(args, { cwd: workspace })).stdout.trim();
      return out === "" || out === "HEAD" ? undefined : out;
    } catch {
      return undefined;
    }
  };
  const currentBranch = await read(["rev-parse", "--abbrev-ref", "HEAD"]);
  const upstream = await read(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  return {
    defaultBranch,
    ...(currentBranch === undefined ? {} : { currentBranch }),
    ...(upstream === undefined ? {} : { upstream: upstream.replace(/^[^/]+\//, "") }),
  };
};

/** Scratch folders: the OS temp folder plus the spellings shells use (`/tmp`, macOS `/private/tmp`). */
const TEMP_DIRS = [...new Set([tmpdir(), "/tmp", "/private/tmp", "/var/tmp"])];

/** The deny answer both Claude Code and Codex enforce (stdout JSON; "allow" is an empty answer). */
const denyBody = (reason: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: reason,
  },
});

/**
 * Decides a `PreToolUse` hook (§1.8, ADR 0009) with the pure guard rules. A refusal is recorded as
 * `tool.used` with the rule (ADR 0007) for the timeline and the audit view; allowed calls are
 * recorded later by `PostToolUse`, so nothing is counted twice.
 */
export const decidePreToolUse = async (
  caller: AgentCaller,
  payload: HookPayload,
  env: GuardEnv,
): Promise<{ body: object; events: HqEvent[] }> => {
  const { agent, runtime, projectId } = caller;
  const workspace = join(env.home.agentsDir(projectId), agent.id);
  const task = currentTask(caller);
  const tool = payload.tool_name;
  const call = tool === undefined ? undefined : normaliseToolCall(tool, payload.tool_input);
  const defaultBranch = defaultBranchOf(runtime);
  const ctx: GuardContext = {
    role: agent.role,
    sandbox: agent.sandboxMode,
    workspace,
    cwd: payload.cwd ?? workspace,
    paths: {
      home: homedir(),
      windows: process.platform === "win32",
      caseInsensitive: process.platform === "win32" || process.platform === "darwin",
    },
    hqHome: env.home.root,
    tempDirs: TEMP_DIRS,
    daemonPort: env.port(),
    git: await gitStateOf(
      workspace,
      defaultBranch,
      call?.kind === "shell" ? call.command : undefined,
    ),
    ...(task === undefined
      ? {}
      : { task: { id: task.id, files: task.files, shared: task.shared } }),
    lockedByOthers: [],
    allowedDomains: baseAllowlist(agent.cli, env.registry.get(projectId).remoteUrl),
  };
  const decision: GuardDecision =
    call === undefined
      ? {
          decision: "deny",
          rule: "unparsed-command",
          reason: "HQ could not tell which tool this is",
        }
      : evaluatePreToolUse(ctx, call);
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
