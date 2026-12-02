import { availableParallelism, totalmem } from "node:os";
import { tick, type Assignment } from "@kdsah-hq/core";
import type { HqEvent, TaskStatus } from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { ProjectRegistry } from "../projects/registry.js";
import { suggestedMaxAgents } from "../setup/checks.js";

/** Task states whose agent is working (they use a machine slot, §2.5). */
const WORKING: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  "assigned",
  "in_progress",
  "checks",
  "gates",
]);

/** The machine's agent limit (§1.17 suggestion: CPUs and RAM) when the wiring sets none. */
export const defaultMachineMax = (): number =>
  suggestedMaxAgents(availableParallelism(), Math.round(totalmem() / 1024 ** 3));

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
  const workingEverywhere = deps
    .projects()
    .reduce(
      (sum, id) =>
        sum +
        Object.values(registry.runtime(id).engine.state("tasks")).filter((t) =>
          WORKING.has(t.status),
        ).length,
      0,
    );
  const tasks = project.engine.state("tasks");
  const assignments = tick({
    paused: registry.get(projectId).status !== "active",
    tasks,
    agents: project.engine.state("agents"),
    milestones: project.engine.state("milestones"),
    priorities: project.engine.state("priorities"),
    limits: {
      machineFree: deps.machineMax - workingEverywhere,
      projectMaxParallel: registry.config(projectId)?.limits.maxParallel ?? 3,
    },
  });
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
  return { assignments, events };
};
