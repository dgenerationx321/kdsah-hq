import { describe, expect, it } from "vitest";
import type { ActionsState, Prices, StoredEvent } from "@kdsah-hq/shared";
import { costsProjection, usageOffsetsProjection } from "../projections/costs.js";
import { budgetDecisions, overBudget } from "./budget.js";
import { ratesFor, sumByModel, usdOf } from "./price.js";

/** P2-15: pricing, budgets and the cost projections (§1.14, ADR 0032), pure. */

const prices: Prices = {
  version: 1,
  updatedAt: "2026-11-03",
  currency: "USD",
  models: {
    "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    "claude-opus-5": { input: 5, output: 25 },
  },
};

const usage = (model: string, input = 1_000_000, output = 0, cacheRead = 0, cacheWrite = 0) => ({
  model,
  inputTokens: input,
  outputTokens: output,
  cacheRead,
  cacheWrite,
});

describe("pricing", () => {
  it("matches a model exactly or with only a date, context or version suffix", () => {
    expect(ratesFor(prices, "claude-opus-5-5")?.input).toBe(4);
    expect(ratesFor(prices, "claude-opus-5-5-20260401")?.input).toBe(4);
    expect(ratesFor(prices, "claude-opus-5-5[1m]")?.input).toBe(4);
    expect(ratesFor(prices, "claude-opus-5-5-20260401[1m]")?.input).toBe(4);
    expect(ratesFor(prices, "claude-opus-5-6")).toBeUndefined();
    expect(ratesFor(prices, "gpt-5-codex")).toBeUndefined();
  });

  it("never spends long on a hostile model id from a transcript", () => {
    const started = Date.now();
    expect(ratesFor(prices, `${"-12345678".repeat(20_000)}x`)).toBeUndefined();
    expect(ratesFor(prices, `claude-opus-5-5${"-12345678".repeat(20)}`)).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(100);
  });

  it("prices every token kind; cache rates default to 0.1x and 1.25x input", () => {
    expect(
      usdOf(
        usage("claude-opus-5-5", 1_000_000, 1_000_000, 1_000_000, 1_000_000),
        ratesFor(prices, "claude-opus-5-5"),
      ),
    ).toBeCloseTo(29.2);
    expect(
      usdOf(usage("claude-opus-5", 0, 0, 1_000_000, 1_000_000), ratesFor(prices, "claude-opus-5")),
    ).toBeCloseTo(0.5 + 6.25);
    expect(usdOf(usage("unknown"), undefined)).toBeUndefined();
  });

  it("sums a stop's usages per model", () => {
    expect(sumByModel([usage("a", 1, 2), usage("b", 5), usage("a", 3, 4)])).toEqual([
      usage("a", 4, 6),
      usage("b", 5),
    ]);
  });
});

describe("budgets (§1.14)", () => {
  const base = { day: "2026-12-03", actions: {} as ActionsState };
  it("warns at 80 % and pauses at 100 %, per scope", () => {
    expect(
      budgetDecisions({
        ...base,
        spentTodayUsd: 7,
        spentTotalUsd: 7,
        limits: { dailyBudgetUsd: 10 },
      }),
    ).toEqual([]);
    expect(
      budgetDecisions({
        ...base,
        spentTodayUsd: 8,
        spentTotalUsd: 95,
        limits: { dailyBudgetUsd: 10, projectBudgetUsd: 100 },
      }),
    ).toEqual([
      {
        scope: "daily",
        level: 80,
        spentUsd: 8,
        limitUsd: 10,
        ref: "budget:daily:80:2026-12-03:10",
      },
      { scope: "project", level: 80, spentUsd: 95, limitUsd: 100, ref: "budget:project:80:100" },
    ]);
    expect(
      budgetDecisions({
        ...base,
        spentTodayUsd: 10.5,
        spentTotalUsd: 0,
        limits: { dailyBudgetUsd: 10 },
      })[0],
    ).toMatchObject({
      level: 100,
    });
    expect(budgetDecisions({ ...base, spentTodayUsd: 99, spentTotalUsd: 99, limits: {} })).toEqual(
      [],
    );
  });

  it("raises each scope and level once (a day for the daily budget)", () => {
    const actions = {
      a1: { kind: "budget", ref: "budget:daily:80:2026-12-03:10" },
    } as unknown as ActionsState;
    expect(
      budgetDecisions({
        ...base,
        actions,
        spentTodayUsd: 9,
        spentTotalUsd: 9,
        limits: { dailyBudgetUsd: 10 },
      }),
    ).toEqual([]);
    expect(
      budgetDecisions({
        ...base,
        day: "2026-12-04",
        actions,
        spentTodayUsd: 9,
        spentTotalUsd: 9,
        limits: { dailyBudgetUsd: 10 },
      }),
    ).toHaveLength(1);
  });
});

describe("over budget (ADR 0032 §5)", () => {
  it("is decided from the spend every time, whatever was raised before", () => {
    expect(
      overBudget({ spentTodayUsd: 10, spentTotalUsd: 10, limits: { dailyBudgetUsd: 10 } }),
    ).toBe("daily");
    expect(
      overBudget({ spentTodayUsd: 5, spentTotalUsd: 100, limits: { projectBudgetUsd: 100 } }),
    ).toBe("project");
    expect(
      overBudget({ spentTodayUsd: 10, spentTotalUsd: 10, limits: { dailyBudgetUsd: 20 } }),
    ).toBeUndefined();
    expect(overBudget({ spentTodayUsd: 99, spentTotalUsd: 99, limits: {} })).toBeUndefined();
  });

  it("warns again after the limit is raised", () => {
    const actions = {
      a1: { kind: "budget", ref: "budget:project:100:100" },
    } as unknown as ActionsState;
    const again = budgetDecisions({
      day: "2026-12-03",
      actions,
      spentTodayUsd: 0,
      spentTotalUsd: 200,
      limits: { projectBudgetUsd: 200 },
    });
    expect(again.map((d) => d.ref)).toEqual(["budget:project:100:200"]);
  });
});

describe("cost projections", () => {
  let id = 0;
  const recorded = (over: Record<string, unknown>): StoredEvent =>
    ({
      type: "usage.recorded",
      agentId: "ravi",
      usage: { ...usage("claude-opus-5-5", 100, 50), usdEstimate: 0.25 },
      mode: "api",
      id: (id += 1),
      at: "2026-12-03T10:00:00.000Z",
      actor: "hq",
      ...over,
    }) as unknown as StoredEvent;

  it("adds tokens and spend per agent, task, day and project; subscription spend is an equivalent", () => {
    let state = costsProjection.apply({}, recorded({ taskId: "M1-T01" }));
    state = costsProjection.apply(state, recorded({ mode: "subscription" }));
    state = costsProjection.apply(state, recorded({ usage: usage("gpt-5-codex", 10, 5) }));
    expect(state["task:M1-T01"]).toMatchObject({ inputTokens: 100, apiUsd: 0.25 });
    expect(state.project).toMatchObject({
      inputTokens: 210,
      apiUsd: 0.25,
      equivalentUsd: 0.25,
      unpricedTokens: 15,
    });
    expect(state["day:2026-12-03"]?.apiUsd).toBe(0.25);
    expect(state["agent:ravi"]?.outputTokens).toBe(105);
    // Per model (ADR 0055): the unpriced model has its own row, with no spend.
    expect(state["model:gpt-5-codex"]).toMatchObject({
      kind: "model",
      inputTokens: 10,
      unpricedTokens: 15,
    });
    expect(Object.keys(state).filter((k) => k.startsWith("model:"))).toHaveLength(2);
  });

  it("remembers where each transcript was read up to", () => {
    const state = usageOffsetsProjection.apply(
      {},
      recorded({ transcriptPath: "/t.jsonl", nextOffset: 512 }),
    );
    expect(state["/t.jsonl"]).toEqual({ agentId: "ravi", transcriptPath: "/t.jsonl", offset: 512 });
  });
});
