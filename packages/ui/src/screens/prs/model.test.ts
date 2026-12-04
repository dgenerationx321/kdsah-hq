import { describe, expect, it } from "vitest";
import { UI_PROJECTIONS } from "@kdsah-hq/core";
import type { GateRunRow, PullRequestRow, TaskRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";
import { canRevert, checkedNewest, isRevertPr, openItemOf, prList, runsOf } from "./model.js";

/** The PRs and gates screen's pure reads (P3-08 part A). */

const empty = (): ProjectState =>
  Object.fromEntries(
    Object.entries(UI_PROJECTIONS).map(([name, r]) => [name, r.initial]),
  ) as ProjectState;

const pr = (number: number, state: PullRequestRow["state"], taskId?: string): PullRequestRow =>
  ({
    number,
    state,
    branch: `meera/${String(number)}`,
    title: `PR ${String(number)}`,
    headSha: "a".repeat(40),
    openedAt: "2026-12-04T10:00:00Z",
    updatedAt: "2026-12-04T10:00:00Z",
    ...(taskId === undefined ? {} : { taskId }),
  }) as unknown as PullRequestRow;

const run = (runId: string, gate: GateRunRow["gate"], round: number, prNumber = 1): GateRunRow => ({
  runId,
  gate,
  round,
  prNumber,
  status: "passed",
  startedAt: `2026-12-04T10:0${String(round)}:00Z`,
  updatedAt: "2026-12-04T10:00:00Z",
});

describe("PRs and gates", () => {
  const state: ProjectState = {
    ...empty(),
    pullRequests: {
      "1": pr(1, "merged", "M1-T01"),
      "2": pr(2, "open", "M1-T02"),
      "3": pr(3, "merged", "M1-T03"),
      "4": pr(4, "open"),
    },
    tasks: {
      "M1-T01": { id: "M1-T01", status: "done" },
      "M1-T03": { id: "M1-T03", status: "todo", revertPr: 4 },
    } as unknown as ProjectState["tasks"],
    gateRuns: {
      a: run("a", "security", 2),
      b: run("b", "checks", 1),
      c: run("c", "qa", 1),
      d: run("d", "security", 1),
      e: run("e", "checks", 1, 2),
    },
    actions: {
      x: { id: "x", kind: "merge", status: "open", prNumber: 2 },
      y: { id: "y", kind: "merge", status: "resolved", prNumber: 1 },
    } as unknown as ProjectState["actions"],
  };

  it("lists PRs newest first, by state", () => {
    expect(prList(state, "all").map((p) => p.number)).toEqual([4, 3, 2, 1]);
    expect(prList(state, "merged").map((p) => p.number)).toEqual([3, 1]);
  });

  it("orders a PR's runs: checks first, then each gate by name and round", () => {
    expect(runsOf(state, 1).map((r) => r.runId)).toEqual(["b", "c", "d", "a"]);
  });

  it("finds the open item about a PR", () => {
    expect(openItemOf(state, 2)?.id).toBe("x");
    expect(openItemOf(state, 1)).toBeUndefined();
  });

  it("offers revert only for a merged PR of a done task, never for a revert PR", () => {
    const at = (n: number): PullRequestRow => {
      const found = state.pullRequests[String(n)];
      if (found === undefined) throw new Error(`no PR ${String(n)}`);
      return found;
    };
    expect(canRevert(state, at(1))).toBe(true);
    expect(canRevert(state, at(2))).toBe(false);
    // M1-T03 is not done (it waits for its revert PR #4).
    expect(canRevert(state, at(3))).toBe(false);
    expect(isRevertPr(state, at(4))).toBe(true);
    const done = { ...state, tasks: { "M1-T01": { id: "M1-T01", status: "done" } as TaskRow } };
    expect(canRevert(done as unknown as ProjectState, pr(4, "merged", "M1-T01"))).toBe(true);
  });

  it("knows whether HQ's checks ran on the newest push", () => {
    expect(checkedNewest({ ...pr(1, "open"), checkedSha: "a".repeat(40) })).toBe(true);
    expect(checkedNewest({ ...pr(1, "open"), checkedSha: "b".repeat(40) })).toBe(false);
    expect(checkedNewest(pr(1, "open"))).toBe(false);
  });
});
