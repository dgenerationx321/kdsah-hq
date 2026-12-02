import { describe, expect, it } from "vitest";
import type { AgentRow, TaskRow, WatchdogState } from "@kdsah-hq/shared";
import { scanWatchdog, sleptBetween } from "./watchdog.js";

/** P2-13: the watchdog (§2.5, ADR 0031), pure. */

const T0 = Date.parse("2026-12-03T10:00:00Z");
const min = (m: number): number => T0 + m * 60_000;
const iso = (m: number): string => new Date(min(m)).toISOString();

const agent = (id: string, status: AgentRow["status"], role = "backend-dev"): AgentRow =>
  ({
    id,
    name: id,
    role,
    cli: "claude-code",
    sandboxMode: "lite",
    status,
    tokenHash: "x",
    createdAt: iso(0),
  }) as unknown as AgentRow;

const task = (assignee: string, status: TaskRow["status"] = "in_progress"): TaskRow =>
  ({ id: "M1-T01", assignee, status }) as unknown as TaskRow;

const scan = (input: {
  agents: AgentRow[];
  tasks?: TaskRow[];
  watchdog: WatchdogState;
  now: number;
  awakeSince?: number;
}) =>
  scanWatchdog({
    agents: Object.fromEntries(input.agents.map((a) => [a.id, a])),
    tasks: Object.fromEntries((input.tasks ?? []).map((t) => [t.id, t])),
    watchdog: input.watchdog,
    now: input.now,
    awakeSince: input.awakeSince ?? T0,
    windowMinutes: (role) => (role === "qa" ? 10 : 20),
  }).map(
    (d) =>
      `${d.agentId}:${d.kind}:${String(d.strike)}${d.taskId === undefined ? "" : `:${d.taskId}`}`,
  );

const row = (
  agentId: string,
  lastActivity: number,
  strike: 0 | 1 | 2 | 3 = 0,
  strikeAt?: number,
) => ({
  [agentId]: {
    agentId: agentId as never,
    lastActivityAt: iso(lastActivity),
    strike,
    ...(strikeAt === undefined ? {} : { strikeAt: iso(strikeAt) }),
  },
});

describe("watchdog (§2.5)", () => {
  it("nudges, then restarts, then escalates a silent working agent, a window apart", () => {
    const agents = [agent("ravi", "working")];
    const tasks = [task("ravi")];
    expect(scan({ agents, tasks, watchdog: row("ravi", 0), now: min(19) })).toEqual([]);
    expect(scan({ agents, tasks, watchdog: row("ravi", 0), now: min(20) })).toEqual([
      "ravi:nudge:1:M1-T01",
    ]);
    expect(scan({ agents, tasks, watchdog: row("ravi", 0, 1, 20), now: min(39) })).toEqual([]);
    expect(scan({ agents, tasks, watchdog: row("ravi", 0, 1, 20), now: min(40) })).toEqual([
      "ravi:restart:2:M1-T01",
    ]);
    expect(scan({ agents, tasks, watchdog: row("ravi", 0, 2, 40), now: min(60) })).toEqual([
      "ravi:escalate:3:M1-T01",
    ]);
    expect(scan({ agents, tasks, watchdog: row("ravi", 0, 3, 60), now: min(200) })).toEqual([]);
  });

  it("uses each role's window; leaves idle, stuck and paused agents alone", () => {
    expect(
      scan({ agents: [agent("quinn", "working", "qa")], watchdog: row("quinn", 0), now: min(10) }),
    ).toEqual(["quinn:nudge:1"]);
    for (const status of ["idle", "stuck", "paused", "needs_input"] as const) {
      expect(
        scan({ agents: [agent("ravi", status)], watchdog: row("ravi", 0), now: min(100) }),
      ).toEqual([]);
    }
  });

  it("never counts time asleep: idleness starts again at the wake", () => {
    const agents = [agent("ravi", "working")];
    expect(scan({ agents, watchdog: row("ravi", 0), now: min(300), awakeSince: min(290) })).toEqual(
      [],
    );
    expect(scan({ agents, watchdog: row("ravi", 0), now: min(310), awakeSince: min(290) })).toEqual(
      ["ravi:nudge:1"],
    );
  });

  it("never restarts an agent the user (or an emergency stop) stopped", () => {
    const stopped = { ...agent("ravi", "offline"), reason: "user" } as AgentRow;
    expect(
      scan({ agents: [stopped], tasks: [task("ravi")], watchdog: row("ravi", 0), now: min(500) }),
    ).toEqual([]);
  });

  it("restarts an offline agent with active work twice, then escalates; ignores one without work", () => {
    const agents = [agent("ravi", "offline")];
    const tasks = [task("ravi", "gates")];
    expect(scan({ agents, tasks, watchdog: row("ravi", 0), now: min(20) })).toEqual([
      "ravi:restart:1:M1-T01",
    ]);
    expect(scan({ agents, tasks, watchdog: row("ravi", 0, 1, 20), now: min(40) })).toEqual([
      "ravi:restart:2:M1-T01",
    ]);
    expect(scan({ agents, tasks, watchdog: row("ravi", 0, 2, 40), now: min(60) })).toEqual([
      "ravi:escalate:3:M1-T01",
    ]);
    expect(
      scan({
        agents,
        tasks: [task("ravi", "ready_to_merge")],
        watchdog: row("ravi", 0),
        now: min(60),
      }),
    ).toEqual([]);
  });
});

describe("sleep detection (§1.12)", () => {
  it("sees a clock gap well beyond the check interval", () => {
    expect(sleptBetween(min(0), min(0) + 15_000, 15_000)).toBe(false);
    expect(sleptBetween(min(0), min(1), 15_000)).toBe(false);
    expect(sleptBetween(min(0), min(5), 15_000)).toBe(true);
  });
});

describe("watchdog projection (ADR 0031)", () => {
  it("lets an agent's own lifecycle move the clock, but only progress clear the strike", async () => {
    const { watchdogProjection } = await import("../projections/watchdog.js");
    const at = (m: number) => iso(m);
    const stored = (e: Record<string, unknown>, actor: string, m: number) =>
      ({ ...e, id: m, at: at(m), actor }) as never;
    let state = watchdogProjection.apply(
      {},
      stored({ type: "agent.hired", agentId: "ravi" }, "hq", 0),
    );
    state = watchdogProjection.apply(
      state,
      stored(
        { type: "watchdog.stuck", agentId: "ravi", strike: 2, action: "restart", idleMinutes: 40 },
        "hq",
        40,
      ),
    );
    // The restarted session starts (SessionStart → agent.state by the agent): clock moves, strike stays.
    state = watchdogProjection.apply(
      state,
      stored({ type: "agent.state", agentId: "ravi", status: "idle" }, "ravi", 41),
    );
    expect(state.ravi).toMatchObject({ strike: 2, lastActivityAt: at(41) });
    // HQ's own events about it are not activity at all.
    state = watchdogProjection.apply(
      state,
      stored({ type: "agent.state", agentId: "ravi", status: "working" }, "hq", 42),
    );
    expect(state.ravi?.lastActivityAt).toBe(at(41));
    // Real progress clears the strike.
    state = watchdogProjection.apply(
      state,
      stored({ type: "tool.used", agentId: "ravi", tool: "Edit", target: "src/a.ts" }, "ravi", 43),
    );
    expect(state.ravi).toMatchObject({ strike: 0, lastActivityAt: at(43) });
    // Escalated (strike 3), then back through its own hooks: watched from scratch again.
    state = watchdogProjection.apply(
      state,
      stored(
        { type: "watchdog.stuck", agentId: "ravi", strike: 3, action: "escalate", idleMinutes: 60 },
        "hq",
        100,
      ),
    );
    state = watchdogProjection.apply(
      state,
      stored({ type: "agent.state", agentId: "ravi", status: "working" }, "ravi", 101),
    );
    expect(state.ravi?.strike).toBe(0);
  });
});
