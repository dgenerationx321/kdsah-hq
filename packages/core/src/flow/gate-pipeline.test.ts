import { describe, expect, it } from "vitest";
import type {
  ActionsState,
  AgentRow,
  AgentsState,
  GateRunRow,
  GateRunsState,
  IdGen,
  PullRequestRow,
  TaskRow,
} from "@kdsah-hq/shared";
import { evaluateReport, planGates, requiredGates, type GateRoleRules } from "./gate-pipeline.js";

/** P2-11: the gate pipeline (§2.5, ADR 0030), pure. */

let n = 0;
const ids: IdGen = { next: () => `hq_${String((n += 1)).padStart(6, "0")}` };

const HEAD = "a".repeat(40);
const NEW_HEAD = "b".repeat(40);

const agent = (id: string, role: string, over: Partial<AgentRow> = {}): AgentRow =>
  ({
    id,
    name: id,
    role,
    cli: "claude-code",
    sandboxMode: "lite",
    status: "idle",
    tokenHash: "x".repeat(64),
    createdAt: "2026-12-03T09:00:00Z",
    ...over,
  }) as unknown as AgentRow;

const team = (...agents: AgentRow[]): AgentsState =>
  Object.fromEntries(agents.map((a) => [a.id, a]));

const task = (over: Partial<TaskRow> = {}): TaskRow =>
  ({
    id: "M1-T01",
    milestoneId: "M1",
    title: "Cart page",
    body: "Build it.",
    role: "frontend-dev",
    files: ["src/cart.ts"],
    needs: [],
    shared: [],
    size: "S",
    acceptance: ["Qty can change"],
    status: "gates",
    rounds: 0,
    assignee: "meera",
    prNumber: 7,
    createdAt: "2026-12-03T10:00:00Z",
    updatedAt: "2026-12-03T10:00:00Z",
    ...over,
  }) as unknown as TaskRow;

const pr = (over: Partial<PullRequestRow> = {}): PullRequestRow =>
  ({
    number: 7,
    taskId: "M1-T01",
    branch: "meera/M1-T01-cart-page",
    title: "[M1-T01] Cart page",
    state: "open",
    headSha: HEAD,
    openedAt: "2026-12-03T10:00:00Z",
    updatedAt: "2026-12-03T10:00:00Z",
    ...over,
  }) as unknown as PullRequestRow;

const run = (runId: string, over: Partial<GateRunRow>): GateRunRow => ({
  runId,
  prNumber: 7,
  gate: "qa",
  round: 1,
  agentId: "quinn" as NonNullable<GateRunRow["agentId"]>,
  headSha: HEAD,
  status: "running",
  startedAt: "2026-12-03T11:00:00Z",
  updatedAt: "2026-12-03T11:00:00Z",
  ...over,
});

const runs = (...rows: GateRunRow[]): GateRunsState =>
  Object.fromEntries(rows.map((r) => [r.runId, r]));

describe("required gates (ADR 0030 §1)", () => {
  it("are the gate roles the team has, never a stopped agent's", () => {
    expect(
      requiredGates(
        team(
          agent("rev", "reviewer"),
          agent("quinn", "qa"),
          agent("sid", "security-engineer", { status: "stopped" }),
          agent("meera", "frontend-dev"),
        ),
      ),
    ).toEqual(["qa", "review"]);
    expect(requiredGates(team(agent("meera", "frontend-dev")))).toEqual([]);
  });

  it("keep the gate of an agent the user stopped since the team was approved (ADR 0044)", () => {
    const approvedAt = "2026-12-03T10:00:00Z";
    const quinn = (over: Partial<AgentRow>) =>
      agent("quinn", "qa", { status: "stopped", reason: "user", ...over });
    // Stopped by the user after the approval: the gate stays, waiting for an agent.
    expect(requiredGates(team(quinn({ stoppedAt: "2026-12-03T11:00:00Z" })), approvedAt)).toEqual([
      "qa",
    ]);
    // Before the approval, or retired by a team change: the team no longer has the role.
    expect(requiredGates(team(quinn({ stoppedAt: "2026-12-03T09:00:00Z" })), approvedAt)).toEqual(
      [],
    );
    expect(
      requiredGates(
        team(quinn({ reason: "retired", stoppedAt: "2026-12-03T11:00:00Z" })),
        approvedAt,
      ),
    ).toEqual([]);
  });
});

describe("planGates (§2.5)", () => {
  const agents = team(
    agent("quinn", "qa", { status: "working", createdAt: "2026-12-03T08:00:00Z" }),
    agent("quinn2", "qa"),
    agent("rev", "reviewer", { status: "offline" }),
  );

  it("dispatches each required gate once per head, idle agent first, with the handoff", () => {
    const plan = planGates({
      task: task(),
      pr: pr(),
      agents,
      runs: {},
      gates: ["qa", "review"],
      handoff: () => "Cart page done; run pnpm test cart",
      ids,
    });
    // The reviewer is offline: its gate waits for an available reviewer.
    expect(plan.dispatch.map((d) => [d.gate, d.agentId])).toEqual([["qa", "quinn2"]]);
    expect(plan.events[0]).toMatchObject({
      type: "gate.started",
      gate: "qa",
      round: 1,
      agentId: "quinn2",
      headSha: HEAD,
    });
    expect(plan.dispatch[0]?.message).toMatch(
      /Review PR #7 \(task M1-T01: Cart page\) as the QA gate, round 1/u,
    );
    expect(plan.dispatch[0]?.message).toContain("Handoff: Cart page done");
    expect(plan.allPassed).toBe(false);
    const again = planGates({
      task: task(),
      pr: pr(),
      agents,
      runs: runs(run("r1", { agentId: "quinn2" as NonNullable<GateRunRow["agentId"]> })),
      gates: ["qa"],
      ids,
    });
    expect(again.dispatch).toEqual([]);
  });

  it("is done when every gate has passed at the current head; a new push starts over", () => {
    const passed = runs(
      run("r1", { status: "passed" }),
      run("r2", {
        gate: "review",
        status: "passed",
        agentId: "rev" as NonNullable<GateRunRow["agentId"]>,
      }),
    );
    expect(
      planGates({ task: task(), pr: pr(), agents, runs: passed, gates: ["qa", "review"], ids })
        .allPassed,
    ).toBe(true);
    const pushed = planGates({
      task: task({ rounds: 1 }),
      pr: pr({ headSha: NEW_HEAD }),
      agents,
      runs: passed,
      gates: ["qa"],
      ids,
    });
    expect(pushed.allPassed).toBe(false);
    expect(pushed.events[0]).toMatchObject({ round: 2, headSha: NEW_HEAD });
  });

  it("lists open requests to bring to their agents, and gates no agent can take", () => {
    const plan = planGates({
      task: task(),
      pr: pr(),
      agents: team(
        agent("quinn", "qa", { status: "working" }),
        agent("sid", "security-engineer", { status: "offline" }),
      ),
      runs: runs(run("r1", {})),
      gates: ["qa", "security"],
      handoff: () => "Cart done",
      ids,
    });
    expect(plan.waiting.map((w) => [w.runId, w.agentId])).toEqual([["r1", "quinn"]]);
    expect(plan.waiting[0]?.message).toContain("Handoff: Cart done");
    expect(plan.unavailable).toEqual(["security"]);
    expect(plan.dispatch).toEqual([]);
  });

  it("never sends a run to an agent still signing in or stuck", () => {
    const plan = planGates({
      task: task(),
      pr: pr(),
      agents: team(
        agent("quinn", "qa", { status: "signing_in" }),
        agent("q2", "qa", { status: "stuck" }),
      ),
      runs: {},
      gates: ["qa"],
      ids,
    });
    expect(plan.dispatch).toEqual([]);
    // One is still signing in: it will be able to take the gate, so nobody is told it cannot.
    expect(plan.unavailable).toEqual([]);
    const onlyStuck = planGates({
      task: task(),
      pr: pr(),
      agents: team(agent("q2", "qa", { status: "stuck" })),
      runs: {},
      gates: ["qa"],
      ids,
    });
    expect(onlyStuck.unavailable).toEqual(["qa"]);
  });

  it("leaves a run with the agent being started for it: no second dispatch, nothing to report", () => {
    const plan = planGates({
      task: task(),
      pr: pr(),
      agents: team(agent("quinn", "qa", { status: "provisioning" }), agent("q2", "qa")),
      runs: runs(run("r1", {})),
      gates: ["qa"],
      ids,
    });
    expect(plan).toMatchObject({ events: [], dispatch: [], waiting: [], unavailable: [] });
  });

  it("keeps a run whose reviewer is paused for a rate limit: no second dispatch, no notice", () => {
    const plan = planGates({
      task: task(),
      pr: pr(),
      agents: team(
        agent("quinn", "qa", { status: "paused", reason: "rate_limit" }),
        agent("q2", "qa"),
      ),
      runs: runs(run("r1", {})),
      gates: ["qa"],
      ids,
    });
    expect(plan).toMatchObject({ events: [], dispatch: [], waiting: [], unavailable: [] });
  });

  it("sends a gate again when the agent it went to went offline", () => {
    const plan = planGates({
      task: task(),
      pr: pr(),
      agents: team(agent("quinn", "qa", { status: "offline" }), agent("quinn2", "qa")),
      runs: runs(run("r1", {})),
      gates: ["qa"],
      ids,
    });
    expect(plan.dispatch.map((d) => d.agentId)).toEqual(["quinn2"]);
    expect(plan.events.map((e) => e.type)).toEqual(["gate.started", "message.sent"]);
  });

  it("does nothing for a task not in gates", () => {
    expect(
      planGates({
        task: task({ status: "checks" }),
        pr: pr(),
        agents,
        runs: {},
        gates: ["qa"],
        ids,
      }).events,
    ).toEqual([]);
  });
});

describe("evaluateReport (ADR 0030 §4–6)", () => {
  const rules: GateRoleRules = { canBlock: true, blockOn: ["critical", "high"], maxRounds: 2 };
  const base = {
    agentId: "quinn",
    role: "qa",
    task: task(),
    pr: pr(),
    runs: runs(run("r1", {})),
    actions: {} as ActionsState,
    rules,
    ids,
  };
  const high = {
    severity: "high" as const,
    file: "src/cart.ts",
    line: 3,
    message: "Qty 0 crashes",
    fix: "Guard it",
  };

  it("accepts a pass from the agent the run went to", () => {
    const out = evaluateReport({ ...base, report: { prNumber: 7, verdict: "pass", findings: [] } });
    expect(out).toEqual({
      events: [
        {
          type: "gate.passed",
          prNumber: 7,
          gate: "qa",
          runId: "r1",
          round: 1,
          report: { verdict: "pass", findings: [] },
        },
      ],
    });
  });

  it("refuses reports nobody asked for, for an old head, or that break the role's rules", () => {
    const refused = (
      over: Partial<typeof base>,
      report: Parameters<typeof evaluateReport>[0]["report"],
    ) =>
      "refused" in evaluateReport({ ...base, ...over, report })
        ? (evaluateReport({ ...base, ...over, report }) as { refused: string }).refused
        : "accepted";
    const pass = { prNumber: 7, verdict: "pass" as const, findings: [] };
    expect(refused({ agentId: "quinn2" }, pass)).toMatch(/has not asked you to review PR #7/u);
    expect(refused({ pr: pr({ headSha: NEW_HEAD }) }, pass)).toMatch(/newer push/u);
    expect(refused({ role: "frontend-dev" }, pass)).toMatch(/does not review PRs/u);
    expect(refused({ pr: pr({ state: "merged" }) }, pass)).toMatch(/is not open/u);
    expect(
      refused(
        {},
        { prNumber: 7, verdict: "fail", findings: [{ severity: "medium", message: "meh" }] },
      ),
    ).toMatch(/A fail needs at least one finding of severity critical or high/u);
    expect(refused({}, { prNumber: 7, verdict: "pass", findings: [high] })).toMatch(
      /says pass but lists a high finding, which blocks/u,
    );
    expect(
      refused(
        { rules: { ...rules, canBlock: false } },
        { prNumber: 7, verdict: "fail", findings: [high] },
      ),
    ).toMatch(/may not fail a PR/u);
  });

  it("matches a report to the run at the current head even when an older run is still open", () => {
    // QA's run at the old head was never answered (Security failed first); the author pushed again.
    const twoRuns = runs(
      run("old", { headSha: "c".repeat(40) }),
      run("new", { round: 2, headSha: HEAD }),
    );
    const out = evaluateReport({
      ...base,
      runs: twoRuns,
      report: { prNumber: 7, verdict: "pass", findings: [] },
    });
    if (!("events" in out)) throw new Error(out.refused);
    expect(out.events[0]).toMatchObject({ type: "gate.passed", runId: "new", round: 2 });
  });

  it("sends a fail back to the author with the findings", () => {
    const out = evaluateReport({
      ...base,
      report: { prNumber: 7, verdict: "fail", findings: [high] },
    });
    if (!("events" in out)) throw new Error(out.refused);
    expect(out.events.map((e) => e.type)).toEqual(["gate.failed", "task.status", "message.sent"]);
    const message = out.events[2];
    expect(message).toMatchObject({ toId: "meera", fromId: "hq" });
    expect(message?.type === "message.sent" ? message.body : "").toContain(
      "- [high] src/cart.ts:3: Qty 0 crashes (fix: Guard it)",
    );
  });

  it("tells the lead one round past the limit, then opens one escalation item", () => {
    const fail = { prNumber: 7, verdict: "fail" as const, findings: [high] };
    const failed = (k: number) =>
      Array.from({ length: k }, (_, i) =>
        run(`f${String(i)}`, { status: "failed", headSha: "c".repeat(40) }),
      );
    const types = (k: number, actions: ActionsState = {}) => {
      const out = evaluateReport({
        ...base,
        runs: runs(run("r1", {}), ...failed(k)),
        actions,
        report: fail,
      });
      if (!("events" in out)) throw new Error(out.refused);
      return out.events.map((e) => (e.type === "message.sent" ? `message:${e.toId}` : e.type));
    };
    expect(types(1)).toEqual(["gate.failed", "task.status", "message:meera"]);
    expect(types(2)).toEqual(["gate.failed", "task.status", "message:meera", "message:lead"]);
    expect(types(3)).toEqual(["gate.failed", "task.status", "message:meera", "action.created"]);
    const open = {
      a1: { kind: "escalation", ref: "M1-T01:qa", status: "open" },
    } as unknown as ActionsState;
    expect(types(4, open)).toEqual(["gate.failed", "task.status", "message:meera"]);
  });

  it("starts the rounds again after a send-back: reset runs no longer count (ADR 0041)", () => {
    const fail = { prNumber: 7, verdict: "fail" as const, findings: [high] };
    const reset = Array.from({ length: 4 }, (_, i) =>
      run(`old${String(i)}`, {
        status: "failed",
        headSha: "c".repeat(40),
        reset: true,
        updatedAt: "2026-12-03T12:00:00.000Z",
      }),
    );
    const decided = {
      a1: {
        kind: "escalation",
        ref: "M1-T01:qa",
        status: "resolved",
        resolvedAt: "2026-12-03T11:00:00.000Z",
      },
    } as unknown as ActionsState;
    const types = (fresh: number) => {
      const newFails = Array.from({ length: fresh }, (_, i) =>
        run(`new${String(i)}`, { status: "failed", headSha: "d".repeat(40) }),
      );
      const out = evaluateReport({
        ...base,
        runs: runs(run("r1", {}), ...reset, ...newFails),
        actions: decided,
        report: fail,
      });
      if (!("events" in out)) throw new Error(out.refused);
      return out.events.map((e) => (e.type === "message.sent" ? `message:${e.toId}` : e.type));
    };
    // Counting starts again from the reset (limit 2): the lead at the 3rd failure, the user at the 4th.
    expect(types(0)).toEqual(["gate.failed", "task.status", "message:meera"]);
    expect(types(1)).toEqual(["gate.failed", "task.status", "message:meera"]);
    expect(types(2)).toEqual(["gate.failed", "task.status", "message:meera", "message:lead"]);
    expect(types(3)).toEqual(["gate.failed", "task.status", "message:meera", "action.created"]);
  });
});
