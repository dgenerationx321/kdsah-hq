import { availableParallelism, totalmem } from "node:os";
import { orphanedTasks, tick, WORKING, type Assignment } from "@kdsah-hq/core";
import type { AgentStatus, HqEvent } from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { ProjectRegistry } from "../projects/registry.js";
import type { ProjectRuntime } from "../projects/runtime.js";
import { suggestedMaxAgents } from "../setup/checks.js";

/** Agent states that run a session doing work (the lead and gate agents count too, §1.4). */
const RUNNING: ReadonlySet<AgentStatus> = new Set<AgentStatus>([
  "provisioning",
  "signing_in",
  "working",
  "needs_input",
  "stuck",
]);

/** The machine's agent limit (§1.17 suggestion: CPUs and RAM) when the wiring sets none. */
export const defaultMachineMax = (): number =>
  suggestedMaxAgents(availableParallelism(), Math.round(totalmem() / 1024 ** 3));

/** The agents of one project that count against the machine limit (see `machineRunning`). */
export const runningAgentIds = (runtime: ProjectRuntime): Set<string> => {
  const engine = runtime.engine;
  const running = new Set(
    Object.values(engine.state("agents"))
      .filter((a) => RUNNING.has(a.status))
      .map((a) => a.id as string),
  );
  for (const t of Object.values(engine.state("tasks"))) {
    if (WORKING.has(t.status) && t.assignee !== undefined) running.add(t.assignee);
  }
  return running;
};

/**
 * Agents running across every project this daemon runs (§1.4): each agent running a session for work,
 * plus each agent holding a working task — in paused projects too.
 */
export const machineRunning = (registry: ProjectRegistry, projects: readonly string[]): number =>
  projects.reduce((sum, id) => sum + runningAgentIds(registry.runtime(id)).size, 0);

export interface Scheduled {
  assignments: Assignment[];
  /** `task.assigned` and a message to each agent saying what it got. */
  events: HqEvent[];
}

/**
 * One scheduler pass for a project (§2.5, ADR 0027): the pure `tick` over its projections and limits —
 * the machine's free agents across every project this daemon runs, the project's `maxParallel`, and
 * nothing while the project is paused. Returns the events to record; the supervisor records them in the
 * project's queue and gets each agent going.
 */
export const scheduleProject = (
  projectId: string,
  deps: { registry: ProjectRegistry; machineMax: number; projects: () => readonly string[] },
): Scheduled => {
  const { registry } = deps;
  const project = registry.runtime(projectId);
  // The machine limit counts concurrent agents across projects (§1.4): every agent running a session
  // for work, plus every agent holding a working task — in paused projects too, since pausing assigns
  // nothing new but does not stop the agents already running.
  const runningEverywhere = machineRunning(registry, deps.projects());
  const tasks = project.engine.state("tasks");
  const assignments = tick({
    paused: registry.get(projectId).status !== "active",
    tasks,
    agents: project.engine.state("agents"),
    milestones: project.engine.state("milestones"),
    priorities: project.engine.state("priorities"),
    held: new Set(Object.keys(project.engine.state("planChanges"))),
    limits: {
      machineFree: deps.machineMax - runningEverywhere,
      projectMaxParallel: registry.config(projectId)?.limits.maxParallel ?? 3,
    },
  });
  // Work back from a stopped agent (a gate or the user sent it back to its author, ADR 0044): to todo.
  const returned: HqEvent[] = orphanedTasks(tasks, project.engine.state("agents")).map((t) => ({
    type: "task.status",
    taskId: t.id,
    from: t.status,
    to: "todo",
    reason: "its agent was stopped",
  }));
  const events: HqEvent[] = assignments.flatMap((a): HqEvent[] => [
    {
      type: "task.assigned",
      taskId: a.taskId,
      agentId: a.agentId,
      branch: a.branch,
    },
    {
      type: "message.sent",
      messageId: newOpaqueId("msg"),
      threadId: newOpaqueId("thr"),
      fromId: "hq",
      toId: a.agentId,
      kind: "info",
      body: `Task ${a.taskId} is yours: ${tasks[a.taskId]?.title ?? ""}. Call get_my_task to start; your branch is ${a.branch}.`,
    },
  ]);
  return { assignments, events: [...returned, ...events] };
};
