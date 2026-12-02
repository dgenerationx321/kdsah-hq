import type { ProjectJson } from "@kdsah-hq/shared";
import type { ProjectRuntime } from "../projects/runtime.js";

/** Today's (UTC) and the project's API spend against its limits (ADR 0032 §5). */
export const budgetStatus = (
  project: ProjectRuntime,
  config: ProjectJson | undefined,
  now: Date = new Date(),
): {
  spentTodayUsd: number;
  spentTotalUsd: number;
  limits: { dailyBudgetUsd?: number | undefined; projectBudgetUsd?: number | undefined };
  day: string;
} => {
  const costs = project.engine.state("costs");
  const day = now.toISOString().slice(0, 10);
  return {
    spentTodayUsd: costs[`day:${day}`]?.apiUsd ?? 0,
    spentTotalUsd: costs.project?.apiUsd ?? 0,
    limits: config?.limits ?? {},
    day,
  };
};
