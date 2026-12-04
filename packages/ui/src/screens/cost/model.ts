import type { CostRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";

/** Pure reads for the Cost screen (P3-09, §1.14, ADR 0032, ADR 0055). */

/** One line of a breakdown: who or what, and its spend. */
export interface Line {
  key: string;
  label: string;
  apiUsd: number;
  equivalentUsd: number;
  tokens: number;
  unpricedTokens: number;
}

const tokensOf = (r: CostRow): number =>
  r.inputTokens + r.outputTokens + r.cacheRead + r.cacheWrite;

const line = (key: string, label: string, r: CostRow): Line => ({
  key,
  label,
  apiUsd: r.apiUsd,
  equivalentUsd: r.equivalentUsd,
  tokens: tokensOf(r),
  unpricedTokens: r.unpricedTokens,
});

const bySpend = (a: Line, b: Line): number =>
  b.apiUsd + b.equivalentUsd - (a.apiUsd + a.equivalentUsd) || b.tokens - a.tokens;

/**
 * Each line's share for its bar, by the measure the list is sorted by: spend (API plus subscription at
 * API prices), or tokens when nothing in the list is priced.
 */
export const shares = (lines: readonly Line[]): number[] => {
  const spend = lines.map((l) => l.apiUsd + l.equivalentUsd);
  const measure = spend.some((n) => n > 0) ? spend : lines.map((l) => l.tokens);
  const top = Math.max(...measure, 0);
  return measure.map((n) => (top > 0 ? n / top : 0));
};

/** The UTC day (`YYYY-MM-DD`) of a date: budgets count the UTC day (ADR 0032). */
export const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

/** Today's row, or nothing spent yet. */
export const today = (state: ProjectState, now: Date): CostRow | undefined =>
  state.costs[`day:${utcDay(now)}`];

/** The last `days` UTC days, oldest first, each with its spend (0 when none). */
export const daily = (
  state: ProjectState,
  now: Date,
  days = 14,
): { day: string; apiUsd: number; equivalentUsd: number }[] =>
  Array.from({ length: days }, (_, i) => {
    const d = new Date(now.getTime() - (days - 1 - i) * 86_400_000);
    const day = utcDay(d);
    const row = state.costs[`day:${day}`];
    return { day, apiUsd: row?.apiUsd ?? 0, equivalentUsd: row?.equivalentUsd ?? 0 };
  });

/** Spend per agent (by name), highest first. */
export const perAgent = (state: ProjectState): Line[] =>
  Object.values(state.costs)
    .filter((r) => r.kind === "agent")
    .map((r) => {
      const id = r.key.slice("agent:".length);
      return line(id, state.agents[id]?.name ?? id, r);
    })
    .sort(bySpend);

/** Spend per model, highest first. */
export const perModel = (state: ProjectState): Line[] =>
  Object.values(state.costs)
    .filter((r) => r.kind === "model")
    .map((r) => {
      const model = r.key.slice("model:".length);
      return line(model, model, r);
    })
    .sort(bySpend);

/** Spend per milestone (its tasks' rows added up), in plan order; work outside a task is left out. */
export const perMilestone = (state: ProjectState): Line[] => {
  const sums = new Map<string, CostRow>();
  for (const r of Object.values(state.costs)) {
    if (r.kind !== "task") continue;
    const milestoneId = state.tasks[r.key.slice("task:".length)]?.milestoneId;
    if (milestoneId === undefined) continue;
    const s = sums.get(milestoneId);
    sums.set(
      milestoneId,
      s === undefined
        ? { ...r, key: milestoneId }
        : {
            ...s,
            inputTokens: s.inputTokens + r.inputTokens,
            outputTokens: s.outputTokens + r.outputTokens,
            cacheRead: s.cacheRead + r.cacheRead,
            cacheWrite: s.cacheWrite + r.cacheWrite,
            apiUsd: s.apiUsd + r.apiUsd,
            equivalentUsd: s.equivalentUsd + r.equivalentUsd,
            unpricedTokens: s.unpricedTokens + r.unpricedTokens,
          },
    );
  }
  return Object.values(state.milestones)
    .sort((a, b) => a.position - b.position)
    .flatMap((m) => {
      const r = sums.get(m.id);
      return r === undefined ? [] : [line(m.id, `${m.id} · ${m.title}`, r)];
    });
};

/** A budget bar (§1.14): spent of the limit, warned at 80 %, paused at 100 %. */
export interface Budget {
  spentUsd: number;
  limitUsd: number;
  level: "ok" | "warn" | "spent";
}

const budget = (spentUsd: number, limitUsd: number | undefined): Budget | undefined =>
  limitUsd === undefined || limitUsd <= 0
    ? undefined
    : {
        spentUsd,
        limitUsd,
        level: spentUsd >= limitUsd ? "spent" : spentUsd >= limitUsd * 0.8 ? "warn" : "ok",
      };

/** Today's and the project's budget, where the settings set one; only API spend counts (ADR 0032). */
// The daemon reads limits from the project's config, which equals these settings once they are seeded;
// a project whose settings cannot be read yet shows no budget here.
export const budgets = (state: ProjectState, now: Date): { daily?: Budget; project?: Budget } => {
  const limits = state.settings.current?.settings.limits;
  const daily = budget(today(state, now)?.apiUsd ?? 0, limits?.dailyBudgetUsd);
  const project = budget(state.costs.project?.apiUsd ?? 0, limits?.projectBudgetUsd);
  return {
    ...(daily === undefined ? {} : { daily }),
    ...(project === undefined ? {} : { project }),
  };
};

/**
 * Estimate vs actual (§1.14): each approved team's estimate (low / medium / high tokens) beside the
 * tokens used, for the milestones that approval created (ADR 0055), in plan order.
 */
export const estimateVsActual = (
  state: ProjectState,
): {
  milestoneId: string;
  title: string;
  estimate?: "low" | "medium" | "high";
  tokens: number;
}[] => {
  const levels = new Map<string, "low" | "medium" | "high">();
  for (const p of Object.values(state.teamProposals)) {
    if (p.status !== "approved") continue;
    const ids = p.milestoneIds ?? [];
    ids.forEach((id, i) => {
      const level = p.proposal.estimate.tokensByMilestone[i];
      if (level !== undefined) levels.set(id, level);
    });
  }
  const actual = new Map(perMilestone(state).map((l) => [l.key, l.tokens]));
  return Object.values(state.milestones)
    .sort((a, b) => a.position - b.position)
    .map((m) => {
      const estimate = levels.get(m.id);
      return {
        milestoneId: m.id,
        title: m.title,
        ...(estimate === undefined ? {} : { estimate }),
        tokens: actual.get(m.id) ?? 0,
      };
    });
};
