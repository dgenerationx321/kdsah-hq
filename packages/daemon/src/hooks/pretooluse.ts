import { homedir, tmpdir } from "node:os";
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  allowedDomains,
  baseAllowlist,
  evaluatePreToolUse,
  locksHeldByOthers,
  normaliseToolCall,
  type GuardContext,
  type GuardDecision,
  type ToolCall,
} from "@kdsah-hq/core";
import { hostPathFromVm } from "@kdsah-hq/adapters-agent";
import { runGit } from "@kdsah-hq/adapters-git";
import type { HqEvent } from "@kdsah-hq/shared";
import { currentTask, type AgentCaller } from "../agents/identify.js";
import type { HqHome } from "../home.js";
import type { ProjectRegistry } from "../projects/registry.js";
import type { NetworkService } from "../network/network.js";
import type { ProjectRuntime } from "../projects/runtime.js";
import type { HookPayload } from "./schemas.js";
import { toolTarget } from "./target.js";

/** What the guard needs from the daemon that is not in the event log. */
export interface GuardEnv {
  home: HqHome;
  registry: ProjectRegistry;
  port: () => number;
  /** Each agent's effective allowlist (§1.7); absent: the base layer only (tests of the guard). */
  network?: NetworkService;
  /** Checks a Notification or Stop for a rate limit (ADR 0033); absent when no agents run here. */
  detectRateLimit?: (
    projectId: string,
    agentId: string,
    hook: "Notification" | "Stop",
    payload: unknown,
  ) => void;
  /** Records usage from a Stop hook's transcript (§1.14); absent when no agents run here. */
  recordUsage?: (
    projectId: string,
    agentId: string,
    transcriptPath: string,
    sessionId?: string,
  ) => void;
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

/**
 * Where a path really leads on disk: the longest part of it that exists is resolved through links
 * (`realpath`), and the rest is appended. Undefined when nothing could be resolved.
 */
const realLocation = (path: string, cwd: string): string | undefined => {
  let head = resolve(cwd, path);
  const tail: string[] = [];
  for (let i = 0; i < 64; i += 1) {
    try {
      const real = realpathSync.native(head);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch {
      const parent = dirname(head);
      if (parent === head) return undefined;
      tail.push(basename(head));
      head = parent;
    }
  }
  return undefined;
};

/**
 * Adds, for each file a Read/Write call names, the place it really leads to — so a symlink or another
 * name for HQ's folder (`/proc/self/root`, an 8.3 short name, a volume GUID) is judged by its target
 * (ADR 0009). Both the given and the real path must pass.
 */
const withRealPaths = (
  call: ToolCall,
  cwd: string,
  toHost: (path: string) => string = (p) => p,
): ToolCall => {
  if (call.kind !== "read" && call.kind !== "write") return call;
  // Each path is judged where it really leads; the guard's own folders are real paths too, so a
  // folder reached through an alias (macOS /var → /private/var, an 8.3 name) still matches.
  return { ...call, paths: call.paths.map((p) => realLocation(toHost(p), cwd) ?? p) };
};

/** A folder's real path (as `realLocation`), or the folder itself when nothing resolves. */
const real = (path: string): string => realLocation(path, "/") ?? path;

/** Scratch folders: the OS temp folder plus the spellings shells use (`/tmp`, macOS `/private/tmp`). */
const TEMP_DIRS = [
  ...new Set([tmpdir(), "/tmp", "/private/tmp", "/var/tmp"].flatMap((d) => [d, real(d)])),
];

/** The deny answer both Claude Code and Codex enforce (stdout JSON; "allow" is an empty answer). */
/**
 * An explicit allow (ADR 0015): an empty answer means "no decision" to the CLIs, which then ask a human
 * for every edit — HQ's guard is the one decider (§1.2 enforce, don't ask).
 */
export const ALLOW_BODY = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "allow",
    permissionDecisionReason: "Checked by KDSah-HQ",
  },
} as const;

/**
 * MCP tools of any server but HQ's own (`mcp__<server>__<tool>`): the user's own MCP servers (a GitHub
 * server with their token, a filesystem server) would bypass the path guard and the Team MCP ACL, so
 * they are refused for every CLI (ADR 0016). Claude Code also loads only HQ's server
 * (`--strict-mcp-config`); Codex has no such switch.
 */
export const isForeignMcpTool = (tool: string | undefined): boolean =>
  tool !== undefined && tool.startsWith("mcp__") && !tool.startsWith("mcp__kdsah-hq__");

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
/** Each task's latest assignment (its `task.assigned` event id): who took a lock first (ADR 0023). */
const assignedOrder = (runtime: ProjectRuntime): Map<string, number> => {
  const order = new Map<string, number>();
  for (const event of runtime.store.since(0, { types: ["task.assigned"] })) {
    if (event.type === "task.assigned") order.set(event.taskId, event.id);
  }
  return order;
};

export const decidePreToolUse = async (
  caller: AgentCaller,
  payload: HookPayload,
  env: GuardEnv,
): Promise<{ body: object; events: HqEvent[] }> => {
  const { agent, runtime, projectId } = caller;
  const workspace = real(join(env.home.agentsDir(projectId), agent.id));
  const task = currentTask(caller);
  const tool = payload.tool_name;
  // An sbx agent on a Windows host names paths as its VM sees them (`/d/…`, ADR 0069): judge them
  // where they lead on the host.
  const toHost = (path: string): string =>
    agent.sandboxMode === "sbx" ? hostPathFromVm(path) : path;
  const cwd = payload.cwd === undefined ? workspace : real(toHost(payload.cwd));
  const given = tool === undefined ? undefined : normaliseToolCall(tool, payload.tool_input);
  const call = given === undefined ? undefined : withRealPaths(given, cwd, toHost);
  const defaultBranch = defaultBranchOf(runtime);
  const ctx: GuardContext = {
    role: agent.role,
    sandbox: agent.sandboxMode,
    workspace,
    cwd,
    paths: {
      home: real(homedir()),
      windows: process.platform === "win32",
      caseInsensitive: process.platform === "win32" || process.platform === "darwin",
    },
    hqHome: real(env.home.root),
    tempDirs: TEMP_DIRS,
    daemonPort: env.port(),
    git: await gitStateOf(
      workspace,
      defaultBranch,
      call?.kind === "shell" ? call.command : undefined,
    ),
    ...(task === undefined
      ? {}
      : {
          task: {
            id: task.id,
            files: task.files,
            shared: task.shared,
            ...(task.origin === undefined ? {} : { origin: task.origin }),
          },
        }),
    lockedByOthers: locksHeldByOthers(
      runtime.engine.state("tasks"),
      agent.id,
      assignedOrder(runtime),
    ),
    allowedDomains:
      env.network === undefined
        ? baseAllowlist(agent.cli, env.registry.get(projectId).remoteUrl)
        : allowedDomains(env.network.allowlistFor(projectId, agent.id)),
  };
  const decision: GuardDecision = isForeignMcpTool(tool)
    ? {
        decision: "deny",
        rule: "foreign-mcp",
        reason:
          "Only KDSah-HQ's Team MCP tools may be used; other MCP servers are not allowed for agents",
      }
    : call === undefined
      ? {
          decision: "deny",
          rule: "unparsed-command",
          reason: "HQ could not tell which tool this is",
        }
      : evaluatePreToolUse(ctx, call);
  if (decision.decision === "allow") {
    // Codex documents only "deny" for PreToolUse (its approvals are off, ADR 0016); Claude Code needs
    // an explicit allow, or it asks a human (ADR 0015).
    return { body: agent.cli === "codex" ? {} : ALLOW_BODY, events: [] };
  }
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
