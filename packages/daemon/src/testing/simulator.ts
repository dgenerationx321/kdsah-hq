import { parseEvent, type RoleId } from "@kdsah-hq/shared";
import { mintAgentToken } from "../agents/tokens.js";
import type { ProjectRuntime } from "../projects/runtime.js";

/**
 * The Phase 3 gate simulator (phase-3.md P3-14, test-only, ADR 0001): a lead and `agents - 1` workers,
 * the workers driven through the task lifecycle — handed the task by the lead (who walks to their desk),
 * working (tools, messages, tokens), paused by a rate limit (off to the lounge and back), PR opened,
 * checks, gates, ready, merged, idle, the next task — with the task and agent events HQ records, at a
 * steady rate. It does not run gates or terminals. No AI, no network, no processes: it measures what the
 * UI and the daemon do with the event stream. Lives in the daemon's `testing` entry only; nothing in a
 * production start can reach it.
 */
export interface Simulator {
  /** The simulated agents' ids (the lead first). */
  agents: readonly string[];
  /** Starts taking a step every `intervalMs` (one lifecycle step of one worker each). */
  start(): void;
  stop(): void;
  /** Takes one step now (tests drive it exactly). */
  step(): void;
  /** Steps taken so far. */
  steps(): number;
  /** Adds an Inbox item (a question for the user), validated like every event. */
  inboxItem(n: number): void;
  /** Why the simulator stopped by itself, if it did (an event the projections refused). */
  error(): Error | undefined;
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

/** Lifecycle steps per task. */
const STEPS = 12;

/** One worker's place in its loop. */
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
 * Hires the team (and one milestone to work in), then — once started — walks the workers through their
 * lifecycles round-robin, one step every `intervalMs`.
 */
export const createSimulator = (
  runtime: ProjectRuntime,
  options: { agents?: number; intervalMs?: number } = {},
): Simulator => {
  const count = Math.max(2, options.agents ?? 20);
  const intervalMs = options.intervalMs ?? 50;
  const append = (events: unknown[]): void => {
    runtime.store.appendMany(
      events.map((e) => parseEvent(e)),
      { actor: "hq" },
    );
  };
  const hire = (agentId: string, name: string, role: RoleId): void => {
    append([
      {
        type: "agent.hired",
        agentId,
        name,
        role,
        cli: "claude-code",
        modelTier: "medium",
        sandboxMode: "lite",
        tokenHash: mintAgentToken().tokenHash,
      },
      { type: "agent.state", agentId, status: "idle" },
    ]);
  };

  append([
    {
      type: "plan.created",
      milestones: [
        { milestoneId: "M1", title: "Simulated work", position: 0, acceptance: ["Runs"] },
      ],
    },
  ]);
  const lead = "sim-lead";
  hire(lead, "Sim Lead", "lead");
  const lanes: Lane[] = [];
  for (let i = 1; i < count; i += 1) {
    const agentId = `sim${String(i).padStart(2, "0")}`;
    const role = ROLES[(i - 1) % ROLES.length] ?? "frontend-dev";
    hire(agentId, `Sim ${String(i)}`, role);
    lanes.push({ agentId, role, step: 0, taskId: "", prNumber: 0 });
  }

  let taskNo = 0;
  let prNo = 0;
  let steps = 0;
  let next = 0;
  let failed: Error | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  /** The events of one lane's next step; the lane moves on. */
  const advance = (lane: Lane): unknown[] => {
    const { agentId } = lane;
    const s = lane.step;
    lane.step = (lane.step + 1) % STEPS;
    switch (s) {
      case 0: {
        taskNo += 1;
        lane.taskId = `M1-T${String(taskNo).padStart(2, "0")}`;
        // The lead hands the task over: it walks to the worker's desk (§1.15).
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
        // A rate limit: off to the lounge…
        return [
          {
            type: "agent.state",
            agentId,
            status: "paused",
            reason: "rate_limit",
            resetAt: new Date(Date.now() + 60_000).toISOString(),
          },
        ];
      case 6:
        // …and back to the desk.
        return [{ type: "agent.state", agentId, status: "working" }];
      case 7:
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
      case 8:
        return [{ type: "task.status", taskId: lane.taskId, from: "checks", to: "gates" }];
      case 9:
        return [{ type: "task.status", taskId: lane.taskId, from: "gates", to: "ready_to_merge" }];
      case 10:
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

  const stop = (): void => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  const step = (): void => {
    const lane = lanes[next % lanes.length];
    next += 1;
    if (lane === undefined) return;
    append(advance(lane));
    steps += 1;
  };

  return {
    agents: [lead, ...lanes.map((l) => l.agentId)],
    start() {
      timer ??= setInterval(() => {
        try {
          step();
        } catch (error) {
          // A refused event stops the simulator; the test reads why instead of crashing its worker.
          failed = error instanceof Error ? error : new Error(String(error));
          stop();
        }
      }, intervalMs);
    },
    stop,
    step,
    steps: () => steps,
    inboxItem(n) {
      append([
        {
          type: "action.created",
          actionId: `act_sim${String(n).padStart(4, "0")}`,
          kind: "question",
          title: `Latency probe ${String(n)}`,
        },
      ]);
    },
    error: () => failed,
  };
};
