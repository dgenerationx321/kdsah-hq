import { describe, expect, it } from "vitest";
import { UI_PROJECTIONS } from "@kdsah-hq/core";
import {
  figures,
  idleReason,
  recentMerges,
  teamOrder,
  waitingForYou,
  workingNow,
  type ProjectState,
} from "./selectors.js";

/** The Lobby, HUD and Home reads (ADR 0049) over hand-made projection states. */

const empty = (): ProjectState =>
  Object.fromEntries(Object.keys(UI_PROJECTIONS).map((name) => [name, {}])) as ProjectState;

const agent = (id: string, status: string, createdAt: string, extra: object = {}) => ({
  id,
  name: id,
  role: "dev",
  status,
  createdAt,
  ...extra,
});

const state = (over: Partial<Record<keyof ProjectState, object>>): ProjectState =>
  ({ ...empty(), ...over }) as ProjectState;

describe("selectors", () => {
  const agents = {
    zoe: agent("zoe", "idle", "2026-12-04T09:00:00.000Z"),
    asha: agent("asha", "working", "2026-12-04T10:00:00.000Z"),
    kabir: agent("kabir", "idle", "2026-12-04T10:00:00.000Z"),
    old: agent("old", "stopped", "2026-12-04T08:00:00.000Z"),
  };

  it("orders the team by hire time, then id, without stopped agents", () => {
    expect(teamOrder(state({ agents })).map((a) => a.id)).toEqual(["zoe", "asha", "kabir"]);
  });

  it("lists every agent the working count counts, with its task, even in checks or gates", () => {
    const s = state({
      agents,
      tasks: {
        "M1-T01": { id: "M1-T01", status: "in_progress", assignee: "asha", title: "Grid" },
        // Kabir is idle but his task is in gates: he still holds a slot and is listed with it.
        "M1-T02": { id: "M1-T02", status: "gates", assignee: "kabir", title: "Cart" },
        "M1-T03": { id: "M1-T03", status: "done", assignee: "zoe", title: "Old" },
      },
    });
    const now = workingNow(s);
    expect(now.map((w) => [w.agent.id, w.position, w.task?.id])).toEqual([
      ["asha", 2, "M1-T01"],
      ["kabir", 3, "M1-T02"],
    ]);
    expect(figures(s, new Date()).agentsWorking).toBe(now.length);
  });

  it("says why nobody works: paused with its reason, a rate limit, no team, or idle", () => {
    expect(
      idleReason(
        state({
          agents,
          projectStatus: { current: { status: "paused", reason: "budget", since: "t" } },
        }),
      ),
    ).toEqual({ kind: "paused", reason: "budget" });
    expect(
      idleReason(
        state({
          agents: {
            a: agent("a", "paused", "t", {
              reason: "rate_limit",
              resetAt: "2026-12-04T18:00:00.000Z",
            }),
          },
        }),
      ),
    ).toEqual({ kind: "rateLimit", resetAt: "2026-12-04T18:00:00.000Z" });
    expect(idleReason(empty())).toEqual({ kind: "noTeam" });
    expect(idleReason(state({ agents: { a: agent("a", "idle", "t") } }))).toEqual({ kind: "idle" });
    // A resumed project is active again.
    expect(
      idleReason(state({ agents, projectStatus: { current: { status: "active", since: "t" } } })),
    ).toEqual({ kind: "idle" });
  });

  it("keeps open Inbox items newest first and the last five merges", () => {
    const s = state({
      actions: {
        a: { id: "a", status: "open", createdAt: "2026-12-04T09:00:00.000Z" },
        b: { id: "b", status: "resolved", createdAt: "2026-12-04T11:00:00.000Z" },
        c: { id: "c", status: "open", createdAt: "2026-12-04T10:00:00.000Z" },
      },
      pullRequests: Object.fromEntries(
        Array.from({ length: 7 }, (_, i) => [
          String(i + 1),
          {
            number: i + 1,
            state: i === 6 ? "open" : "merged",
            updatedAt: `2026-12-04T1${String(i)}:00:00.000Z`,
          },
        ]),
      ),
    });
    expect(waitingForYou(s).map((a) => a.id)).toEqual(["c", "a"]);
    expect(recentMerges(s).map((pr) => pr.number)).toEqual([6, 5, 4, 3, 2]);
  });
});
