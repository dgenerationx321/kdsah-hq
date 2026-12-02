import type { ActionsState } from "@kdsah-hq/shared";

export type BudgetScope = "daily" | "project";

export interface BudgetDecision {
  scope: BudgetScope;
  level: 80 | 100;
  spentUsd: number;
  limitUsd: number;
  /** The Inbox item's `ref`, so each scope and level is raised once a day. */
  ref: string;
}

/**
 * The budget checks (§1.14, ADR 0032 §5), pure: for each limit the project sets, 80 % of it spent raises a
 * warning and 100 % a pause — each once per scope, level and day (an open or resolved Inbox item with the
 * same `ref` means it was raised already). Only API-mode spend counts.
 */
export const budgetDecisions = (input: {
  spentTodayUsd: number;
  spentTotalUsd: number;
  limits: { dailyBudgetUsd?: number | undefined; projectBudgetUsd?: number | undefined };
  /** Today, UTC (`YYYY-MM-DD`). */
  day: string;
  actions: ActionsState;
}): BudgetDecision[] => {
  const raised = new Set(
    Object.values(input.actions)
      .filter((a) => a.kind === "budget" && a.ref !== undefined)
      .map((a) => a.ref),
  );
  const decisions: BudgetDecision[] = [];
  const check = (scope: BudgetScope, spentUsd: number, limitUsd: number | undefined): void => {
    if (limitUsd === undefined || limitUsd <= 0) return;
    const level = spentUsd >= limitUsd ? 100 : spentUsd >= limitUsd * 0.8 ? 80 : undefined;
    if (level === undefined) return;
    // Once per scope, level and limit (and day, for the daily budget): a raised limit warns again.
    const ref = `budget:${scope}:${String(level)}${scope === "daily" ? `:${input.day}` : ""}:${String(limitUsd)}`;
    if (raised.has(ref)) return;
    decisions.push({ scope, level, spentUsd, limitUsd, ref });
  };
  check("daily", input.spentTodayUsd, input.limits.dailyBudgetUsd);
  check("project", input.spentTotalUsd, input.limits.projectBudgetUsd);
  return decisions;
};

/**
 * Which budget, if any, is spent (100 %) right now (ADR 0032 §5): decided from the spend on every check,
 * never from earlier warnings, so a pause cannot be lost to a raised limit or a resume.
 */
export const overBudget = (input: {
  spentTodayUsd: number;
  spentTotalUsd: number;
  limits: { dailyBudgetUsd?: number | undefined; projectBudgetUsd?: number | undefined };
}): BudgetScope | undefined => {
  const { dailyBudgetUsd, projectBudgetUsd } = input.limits;
  if (dailyBudgetUsd !== undefined && dailyBudgetUsd > 0 && input.spentTodayUsd >= dailyBudgetUsd) {
    return "daily";
  }
  if (
    projectBudgetUsd !== undefined &&
    projectBudgetUsd > 0 &&
    input.spentTotalUsd >= projectBudgetUsd
  ) {
    return "project";
  }
  return undefined;
};
