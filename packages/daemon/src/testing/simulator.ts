import { parseEvent, type RoleId } from "@kdsah-hq/shared";
import { mintAgentToken } from "../agents/tokens.js";
import type { ProjectRuntime } from "../projects/runtime.js";

/**
 * The Phase 3 gate simulator (phase-3.md P3-14, test-only, ADR 0001): `agents` fake agents driven through
 * the whole task lifecycle — assigned, working (tools, messages, tokens), PR opened, checks, gates, ready,
 * merged, idle, next task — by appending the same events HQ records for real agents, at a steady rate.
 * No AI, no network, no processes: it measures what the UI and the daemon do with the event stream. Lives
 * in the daemon's `testing` entry only; nothing in a production start can reach it.
 */
export interface Simulator {
  /** The simulated agents' ids. */
  agents: readonly string[];
  /** Starts appending events every `intervalMs` (one lifecycle step of one agent each). */
  start(): void;
  /** Stops; resolves once no step is running. */
  stop(): void;
  /** Lifecycle steps appended so far. */
  steps(): number;
}

const ROLES: readonly RoleId[] = [
  "frontend-dev",
  "backend-dev",
  "frontend-dev",
  "backend-dev",
  "qa",
  "reviewer",
  "security-engineer",
];

/** One agent's place in its loop. */
interface Lane {
  agentId: string;
  role: RoleId;
  step: number;
  taskId: string;
  prNumber: number;
}

/** A git SHA from a number, so every simulated PR has its own head. */
const sha = (n: number): string => n.toString(16).padStart(40, "0");

/**
 * Hires `agents` agents (and one milestone to work in), then — once started — walks them through their
 * lifecycles round-robin, one step every `intervalMs`.
 */
export const createSimulator = (
  runtime: ProjectRuntime,
  options: { agents?: number; intervalMs?: number } = {},
): Simulator => {
  const count = options.agents ?? 20;
  const intervalMs = options.intervalMs ?? 50;
  const append = (events: unknown[]): void => {
    runtime.store.appendMany(
      events.map((e) => parseEvent(e)),
      { actor: "hq" },
    );
  };

  append([
    {
      type: "plan.created",
      milestones: [
        { milestoneId: "M1", title: "Simulated work", position: 0, acceptance: ["Runs"] },
      ],
    },
  ]);
  const lanes: Lane[] = [];
  for (let i = 0; i < count; i += 1) {
    const agentId = `sim${String(i + 1).padStart(2, "0")}`;
    const role = ROLES[i % ROLES.length] ?? "frontend-dev";
    append([
      {
        type: "agent.hired",
        agentId,
        name: `Sim ${String(i + 1)}`,
        role,
        cli: "claude-code",
        modelTier: "medium",
        sandboxMode: "lite",
        tokenHash: mintAgentToken().tokenHash,
      },
      { type: "agent.state", agentId, status: "idle" },
    ]);
    lanes.push({ agentId, role, step: 0, taskId: "", prNumber: 0 });
  }

  let taskNo = 0;
  let prNo = 0;
  let steps = 0;
  let next = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  /** The events of one lane's next step; the lane moves on. */
  const advance = (lane: Lane): unknown[] => {
    const { agentId } = lane;
    const s = lane.step;
    lane.step = (lane.step + 1) % 10;
    switch (s) {
      case 0: {
        taskNo += 1;
        lane.taskId = `M1-T${String(taskNo).padStart(2, "0")}`;
        return [
          {
            type: "task.created",
            taskId: lane.taskId,
            milestoneId: "M1",
            title: `Simulated task ${String(taskNo)}`,
            body: "A simulated task for the performance gate.",
            role: lane.role,
            files: [`sim/${lane.taskId}.txt`],
            needs: [],
            shared: [],
            size: "S",
            acceptance: ["It runs"],
          },
          {
            type: "task.assigned",
            taskId: lane.taskId,
            agentId,
            branch: `${agentId}/${lane.taskId}`,
          },
          { type: "agent.state", agentId, status: "working" },
        ];
      }
      case 1:
        return [{ type: "task.status", taskId: lane.taskId, from: "assigned", to: "in_progress" }];
      case 2:
        return [
          {
            type: "tool.used",
            agentId,
            taskId: lane.taskId,
            tool: "Write",
            target: `sim/${lane.taskId}.txt`,
            decision: "allowed",
            rule: "file-scope",
          },
        ];
      case 3:
        return [
          {
            type: "message.sent",
            messageId: `msg_${agentId}_${String(steps)}`,
            threadId: `thr_${agentId}_${String(steps)}`,
            fromId: agentId,
            toId: "lead",
            kind: "info",
            body: `Working on ${lane.taskId}.`,
          },
        ];
      case 4:
        return [
          {
            type: "usage.recorded",
            agentId,
            taskId: lane.taskId,
            usage: {
              model: "fake-small",
              inputTokens: 1200,
              outputTokens: 300,
              cacheRead: 0,
              cacheWrite: 0,
            },
          },
        ];
      case 5:
        prNo += 1;
        lane.prNumber = prNo;
        return [
          {
            type: "pr.opened",
            prNumber: lane.prNumber,
            taskId: lane.taskId,
            branch: `${agentId}/${lane.taskId}`,
            title: `[${lane.taskId}] Simulated task`,
            headSha: sha(lane.prNumber),
          },
          { type: "task.status", taskId: lane.taskId, from: "in_progress", to: "checks" },
        ];
      case 6:
        return [{ type: "task.status", taskId: lane.taskId, from: "checks", to: "gates" }];
      case 7:
        return [{ type: "task.status", taskId: lane.taskId, from: "gates", to: "ready_to_merge" }];
      case 8:
        return [
          {
            type: "pr.merged",
            prNumber: lane.prNumber,
            taskId: lane.taskId,
            mergeSha: sha(lane.prNumber + 1_000_000),
            by: "user",
          },
          { type: "task.status", taskId: lane.taskId, from: "ready_to_merge", to: "done" },
        ];
      default:
        return [{ type: "agent.state", agentId, status: "idle" }];
    }
  };

  return {
    agents: lanes.map((l) => l.agentId),
    start() {
      timer ??= setInterval(() => {
        const lane = lanes[next % lanes.length];
        next += 1;
        if (lane === undefined) return;
        append(advance(lane));
        steps += 1;
      }, intervalMs);
    },
    stop() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
    steps: () => steps,
  };
};
