import { describe, expect, it } from "vitest";
import { UI_PROJECTIONS } from "@kdsah-hq/core";
import type { CostRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";
import {
  budgets,
  daily,
  estimateVsActual,
  perAgent,
  perMilestone,
  perModel,
  shares,
  today,
  utcDay,
} from "./model.js";

/** The Cost screen's pure reads (P3-09 part A). */

const empty = (): ProjectState =>
  Object.fromEntries(
    Object.entries(UI_PROJECTIONS).map(([name, r]) => [name, r.initial]),
  ) as ProjectState;

const row = (
  key: string,
  kind: CostRow["kind"],
  apiUsd: number,
  tokens: number,
  equivalentUsd = 0,
): CostRow => ({
  key,
  kind,
  inputTokens: tokens,
  outputTokens: 0,
  cacheRead: 0,
  cacheWrite: 0,
  apiUsd,
  equivalentUsd,
  unpricedTokens: 0,
});

const NOW = new Date("2026-12-05T10:00:00Z");

const seeded = (): ProjectState => {
  const s = empty();
  const rows = [
    row("agent:meera", "agent", 2, 100),
    row("agent:kabir", "agent", 3, 50),
    row("model:fake-small", "model", 5, 150),
    row("model:fake-big", "model", 0, 400, 7),
    row("day:2026-12-05", "day", 4, 120, 1),
    row("day:2026-12-01", "day", 1, 30),
    row("project", "project", 5, 150, 7),
    row("task:M1-T01", "task", 1, 40),
    row("task:M1-T02", "task", 2, 60),
    row("task:M2-T01", "task", 2, 50),
    row("task:gone", "task", 9, 9),
  ];
  return {
    ...s,
    costs: Object.fromEntries(rows.map((r) => [r.key, r])),
    agents: {
      meera: { id: "meera", name: "Meera" },
      kabir: { id: "kabir", name: "Kabir" },
    } as unknown as ProjectState["agents"],
    milestones: {
      M2: { id: "M2", title: "Cart", position: 2 },
      M1: { id: "M1", title: "Shell", position: 1 },
      M3: { id: "M3", title: "Checkout", position: 3 },
    } as unknown as ProjectState["milestones"],
    tasks: {
      "M1-T01": { id: "M1-T01", milestoneId: "M1" },
      "M1-T02": { id: "M1-T02", milestoneId: "M1" },
      "M2-T01": { id: "M2-T01", milestoneId: "M2" },
    } as unknown as ProjectState["tasks"],
  };
};

describe("cost reads", () => {
  it("counts the UTC day and fills the last two weeks oldest first", () => {
    expect(utcDay(new Date("2026-12-05T23:30:00-02:00"))).toBe("2026-12-06");
    const s = seeded();
    expect(today(s, NOW)?.apiUsd).toBe(4);
    const days = daily(s, NOW);
    expect(days).toHaveLength(14);
    expect(days[0]?.day).toBe("2026-11-22");
    expect(days.at(-1)).toEqual({ day: "2026-12-05", apiUsd: 4, equivalentUsd: 1 });
    expect(days.find((d) => d.day === "2026-12-01")?.apiUsd).toBe(1);
    expect(days.find((d) => d.day === "2026-12-02")?.apiUsd).toBe(0);
  });

  it("breaks spend down per agent (by name) and per model, highest first", () => {
    const s = seeded();
    expect(perAgent(s).map((l) => l.label)).toEqual(["Kabir", "Meera"]);
    expect(perModel(s).map((l) => l.key)).toEqual(["fake-big", "fake-small"]);
  });

  it("adds tasks up per milestone in plan order and leaves out unknown tasks", () => {
    const lines = perMilestone(seeded());
    expect(lines.map((l) => [l.key, l.apiUsd, l.tokens])).toEqual([
      ["M1", 3, 100],
      ["M2", 2, 50],
    ]);
  });

  it("warns at 80 % and says spent at 100 %; only API spend counts", () => {
    const s = seeded();
    expect(budgets(s, NOW)).toEqual({});
    const withLimits = (daily: number, project: number): ProjectState => ({
      ...s,
      settings: {
        ...s.settings,
        current: { settings: { limits: { dailyBudgetUsd: daily, projectBudgetUsd: project } } },
      } as unknown as ProjectState["settings"],
    });
    expect(budgets(withLimits(5, 100), NOW)).toEqual({
      daily: { spentUsd: 4, limitUsd: 5, level: "warn" },
      project: { spentUsd: 5, limitUsd: 100, level: "ok" },
    });
    expect(budgets(withLimits(4, 5), NOW).daily?.level).toBe("spent");
    expect(budgets(withLimits(4, 5), NOW).project?.level).toBe("spent");
  });

  it("sets each approved team's estimate beside the milestones that approval created", () => {
    const s = seeded();
    const proposal = (status: string, levels: string[], milestoneIds?: string[]) => ({
      status,
      proposal: { estimate: { tokensByMilestone: levels } },
      ...(milestoneIds === undefined ? {} : { milestoneIds }),
    });
    const withTeams = {
      ...s,
      teamProposals: {
        first: proposal("approved", ["low", "high"], ["M1", "M2"]),
        second: proposal("approved", ["medium"], ["M3"]),
        sentBack: proposal("sent_back", ["high"], ["M3"]),
        noPlan: proposal("approved", ["high"]),
      },
    } as unknown as ProjectState;
    expect(estimateVsActual(withTeams)).toEqual([
      { milestoneId: "M1", title: "Shell", estimate: "low", tokens: 100 },
      { milestoneId: "M2", title: "Cart", estimate: "high", tokens: 50 },
      { milestoneId: "M3", title: "Checkout", estimate: "medium", tokens: 0 },
    ]);
  });

  it("sizes the bars by the measure the list is sorted by", () => {
    const priced = perModel(seeded());
    const [big, small] = priced;
    if (big === undefined || small === undefined) throw new Error("two models expected");
    // fake-big: $7 at API prices; fake-small: $5 of API spend.
    expect(shares(priced)).toEqual([1, 5 / 7]);
    const unpriced = [
      { ...big, apiUsd: 0, equivalentUsd: 0, tokens: 50 },
      { ...small, apiUsd: 0, equivalentUsd: 0, tokens: 100 },
    ];
    expect(shares(unpriced)).toEqual([0.5, 1]);
    expect(shares([])).toEqual([]);
  });

  it("keeps API, subscription and unpriced use apart when a milestone mixes them", () => {
    const s = seeded();
    const mixed = {
      ...s,
      costs: {
        ...s.costs,
        "task:M1-T01": { ...row("task:M1-T01", "task", 1, 40, 2), unpricedTokens: 10 },
      },
    };
    const m1 = perMilestone(mixed)[0];
    expect([m1?.apiUsd, m1?.equivalentUsd, m1?.unpricedTokens]).toEqual([3, 2, 10]);
    expect(perAgent({ ...s, agents: {} }).map((l) => l.label)).toEqual(["kabir", "meera"]);
  });
});
