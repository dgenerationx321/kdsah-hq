import {
  GATE_OF_ROLE,
  type ActionsState,
  type AgentRow,
  type AgentsState,
  type Finding,
  type GateKind,
  type GateReport,
  type GateRunRow,
  type GateRunsState,
  type HqEvent,
  type IdGen,
  type PullRequestRow,
  type TaskRow,
} from "@kdsah-hq/shared";

export type ReviewGate = Exclude<GateKind, "checks">;

/** The order gates are listed in messages and reports. */
const GATE_ORDER: readonly ReviewGate[] = ["qa", "security", "review"];

const GATE_LABEL: Readonly<Record<ReviewGate, string>> = {
  qa: "QA",
  security: "Security",
  review: "Review",
};

/**
 * Agents a gate run may go to: signed in and running or startable — never one still provisioning or
 * signing in (a nudge would land in its sign-in), stuck, paused, offline or stopped.
 */
const AVAILABLE: ReadonlySet<AgentRow["status"]> = new Set(["idle", "working", "needs_input"]);

/** Agents that still hold a run sent to them: available, or being started for it right now. */
const KEEPS_RUN: ReadonlySet<AgentRow["status"]> = new Set([
  ...AVAILABLE,
  "provisioning",
  "signing_in",
]);

const gateOf = (agent: AgentRow): ReviewGate | undefined => GATE_OF_ROLE[agent.role];

/**
 * Whether the user already decided an escalation of this task and gate since its rounds were last reset
 * (merge anyway or abandon end the task; a send-back resets the rounds), so no second item opens for the
 * same rounds.
 */
const resolvedSinceReset = (
  input: { actions: ActionsState; runs: GateRunsState },
  ref: string,
  prNumber: number,
  gate: GateKind,
): boolean => {
  const lastReset = Object.values(input.runs)
    .filter((r) => r.prNumber === prNumber && r.gate === gate && r.reset === true)
    .reduce((latest, r) => (r.updatedAt > latest ? r.updatedAt : latest), "");
  return Object.values(input.actions).some(
    (a) =>
      a.kind === "escalation" &&
      a.ref === ref &&
      a.status === "resolved" &&
      (a.resolvedAt ?? "") > lastReset,
  );
};

/** Still holds its run: available, being started, or paused for a rate limit (it resumes by itself). */
const keepsRun = (agent: AgentRow): boolean =>
  KEEPS_RUN.has(agent.status) || (agent.status === "paused" && agent.reason === "rate_limit");

/** The gates every PR needs (ADR 0030 §1): each gate role the team has, in a fixed order. */
export const requiredGates = (agents: AgentsState): ReviewGate[] => {
  const present = new Set(
    Object.values(agents)
      .filter((a) => a.status !== "stopped")
      .map(gateOf)
      .filter((g): g is ReviewGate => g !== undefined),
  );
  return GATE_ORDER.filter((g) => present.has(g));
};

export interface GateDispatch {
  agentId: string;
  gate: ReviewGate;
  runId: string;
  /** What HQ tells the agent (also its start prompt when it has no session). */
  message: string;
}

export interface GatePlan {
  events: HqEvent[];
  dispatch: GateDispatch[];
  /**
   * Runs at the current head still waiting for their agent's report: the daemon makes sure each agent
   * has a session to read its request (after a restart, a crash, or a start that had to wait).
   */
  waiting: GateDispatch[];
  /** Required gates no agent can take now (every agent of the role offline, paused or stuck). */
  unavailable: ReviewGate[];
  /** Every required gate has passed at the current head: the task may move to `ready_to_merge`. */
  allPassed: boolean;
}

/** The gate runs of one PR at one head. */
const runsAt = (runs: GateRunsState, prNumber: number, headSha: string): GateRunRow[] =>
  Object.values(runs).filter((r) => r.prNumber === prNumber && r.headSha === headSha);

/** Idle first, then the earliest hired; never a stopped, offline or paused agent. */
const pickAgent = (agents: AgentsState, gate: ReviewGate): AgentRow | undefined =>
  Object.values(agents)
    .filter((a) => gateOf(a) === gate && AVAILABLE.has(a.status))
    .sort(
      (a, b) =>
        Number(b.status === "idle") - Number(a.status === "idle") ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    )[0];

const dispatchMessage = (
  task: TaskRow,
  pr: PullRequestRow,
  gate: ReviewGate,
  round: number,
  handoff: string | undefined,
): string =>
  [
    `Review PR #${String(pr.number)} (task ${task.id}: ${task.title}) as the ${GATE_LABEL[gate]} gate, round ${String(round)}.`,
    `Branch ${pr.branch} at ${pr.headSha.slice(0, 12)}.`,
    handoff === undefined ? "" : `Handoff: ${handoff}`,
    "Call get_my_task for the acceptance criteria and the handoff, then submit_gate_report.",
  ]
    .filter((line) => line !== "")
    .join("\n")
    .slice(0, 4000);

/**
 * The gate stage for one task (§2.5, ADR 0030), pure: each required gate without a run at the PR's
 * current head gets one, to an available agent of its role; once every required gate has passed at that
 * head, the task may move on to the merge item.
 */
export const planGates = (input: {
  task: TaskRow;
  pr: PullRequestRow;
  agents: AgentsState;
  runs: GateRunsState;
  gates: readonly ReviewGate[];
  /** The latest handoff summary for the task (read only when a request is written). */
  handoff?: () => string | undefined;
  ids: IdGen;
}): GatePlan => {
  const { task, pr } = input;
  const plan: GatePlan = {
    events: [],
    dispatch: [],
    waiting: [],
    unavailable: [],
    allPassed: false,
  };
  let handoff: { value: string | undefined } | undefined;
  const handoffText = (): string | undefined => {
    handoff ??= { value: input.handoff?.() };
    return handoff.value;
  };
  if (task.status !== "gates" || input.gates.length === 0) return plan;
  const current = runsAt(input.runs, pr.number, pr.headSha);
  const round = task.rounds + 1;
  let passed = 0;
  for (const gate of input.gates) {
    const mine = current.filter((r) => r.gate === gate);
    if (mine.some((r) => r.status === "passed")) {
      passed += 1;
      continue;
    }
    // A run whose agent can no longer do it (stopped, offline, paused, stuck) goes to another agent;
    // one whose agent is being started for it stays with that agent.
    const statusOf = (r: GateRunRow) =>
      r.agentId === undefined ? undefined : input.agents[r.agentId]?.status;
    const holds = (r: GateRunRow): boolean => {
      const who = r.agentId === undefined ? undefined : input.agents[r.agentId];
      return who !== undefined && keepsRun(who);
    };
    if (mine.some((r) => r.status === "failed")) continue;
    const open = mine.find((r) => r.status === "running" && holds(r));
    if (open?.agentId !== undefined) {
      const status = statusOf(open);
      // While it is starting there is nothing to do; once it runs, make sure it has the request.
      if (status === undefined || !AVAILABLE.has(status)) continue;
      plan.waiting.push({
        agentId: open.agentId,
        gate,
        runId: open.runId,
        message: dispatchMessage(task, pr, gate, open.round, handoffText()),
      });
      continue;
    }
    const agent = pickAgent(input.agents, gate);
    if (agent === undefined) {
      // Dispatched once an agent of the role is available; only when none is even starting is the gate
      // reported as one nobody can take.
      const starting = Object.values(input.agents).some((a) => gateOf(a) === gate && keepsRun(a));
      if (!starting) plan.unavailable.push(gate);
      continue;
    }
    const runId = input.ids.next();
    plan.events.push({
      type: "gate.started",
      prNumber: pr.number,
      gate,
      runId,
      round,
      agentId: agent.id,
      headSha: pr.headSha,
    });
    const message = dispatchMessage(task, pr, gate, round, handoffText());
    plan.events.push({
      type: "message.sent",
      messageId: input.ids.next(),
      threadId: input.ids.next(),
      fromId: "hq",
      toId: agent.id,
      kind: "info",
      body: message,
    });
    plan.dispatch.push({
      agentId: agent.id,
      gate,
      runId,
      message,
    });
  }
  plan.allPassed = passed === input.gates.length;
  return plan;
};

export interface GateRoleRules {
  /** May this gate fail a PR (role file `gate.can_block`). */
  canBlock: boolean;
  /** Severities that block (role file `gate.block_on`). */
  blockOn: readonly Finding["severity"][];
  /** Rounds before the lead is told (lower of the role's `escalation.max_rounds` and the project's). */
  maxRounds: number;
}

export type ReportOutcome = { refused: string } | { events: HqEvent[] };

const findingLine = (f: Finding): string =>
  `- [${f.severity}] ${f.file === undefined ? "" : `${f.file}${f.line === undefined ? "" : `:${String(f.line)}`}: `}${f.message}${f.fix === undefined ? "" : ` (fix: ${f.fix})`}`;

const summary = (gate: ReviewGate, round: number, findings: readonly Finding[]): string =>
  `${GATE_LABEL[gate]} gate, round ${String(round)}:\n${findings.map(findingLine).join("\n")}`;

/**
 * A gate agent's report (§1.8 `submit_gate_report`, ADR 0030 §4–6), pure: accepted only from the agent
 * the open run at the PR's current head went to, checked against the role's blocking rules; a fail sends
 * the task back to its author with the findings, and past the round limit tells the lead, then opens one
 * escalation item for the user.
 */
export const evaluateReport = (input: {
  agentId: string;
  role: string;
  report: GateReport & { prNumber: number };
  task: TaskRow | undefined;
  pr: PullRequestRow | undefined;
  runs: GateRunsState;
  actions: ActionsState;
  rules: GateRoleRules;
  ids: IdGen;
}): ReportOutcome => {
  const { report, rules } = input;
  const gate = GATE_OF_ROLE[input.role];
  if (gate === undefined) return { refused: `Your role (${input.role}) does not review PRs` };
  const pr = input.pr;
  if (pr?.state !== "open") return { refused: `PR #${String(report.prNumber)} is not open` };
  // The caller's open runs on this PR; the one at the current head answers (older ones were superseded).
  const mine = Object.values(input.runs).filter(
    (r) =>
      r.prNumber === pr.number &&
      r.gate === gate &&
      r.agentId === input.agentId &&
      r.status === "running",
  );
  const open = mine.find((r) => r.headSha === pr.headSha) ?? mine[0];
  if (open === undefined) {
    return {
      refused: `HQ has not asked you to review PR #${String(pr.number)}; wait until it does (get_my_task shows your reviews)`,
    };
  }
  if (open.headSha !== pr.headSha) {
    return {
      refused: `PR #${String(pr.number)} has a newer push than the one you reviewed; HQ will ask you again`,
    };
  }
  const task = input.task;
  if (task?.prNumber !== pr.number || task.status !== "gates") {
    return { refused: `PR #${String(pr.number)} is not waiting for gate reports right now` };
  }
  const blocking = report.findings.filter((f) => rules.blockOn.includes(f.severity));
  const severities = rules.blockOn.join(" or ");
  if (report.verdict === "fail" && !rules.canBlock) {
    return { refused: `Your role may not fail a PR; report pass and list the findings as notes` };
  }
  if (report.verdict === "fail" && blocking.length === 0) {
    return {
      refused: `A fail needs at least one finding of severity ${severities}; report pass and list the others as notes`,
    };
  }
  if (report.verdict === "pass" && blocking.length > 0) {
    return {
      refused: `Your report says pass but lists a ${blocking[0]?.severity ?? ""} finding, which blocks: report fail`,
    };
  }
  const run = { prNumber: pr.number, gate, runId: open.runId, round: open.round };
  const verdict = { verdict: report.verdict, findings: report.findings };
  if (report.verdict === "pass") {
    return { events: [{ type: "gate.passed", ...run, report: verdict }] };
  }
  const events: HqEvent[] = [
    { type: "gate.failed", ...run, report: verdict },
    { type: "task.status", taskId: task.id, from: "gates", to: "in_progress" },
  ];
  const detail = summary(gate, open.round, report.findings);
  if (task.assignee !== undefined) {
    events.push({
      type: "message.sent",
      messageId: input.ids.next(),
      threadId: input.ids.next(),
      fromId: "hq",
      toId: task.assignee,
      kind: "info",
      body: `PR #${String(pr.number)} (task ${task.id}) did not pass. Fix these and push again:\n\n${detail}`.slice(
        0,
        4000,
      ),
    });
  }
  // Failures of this gate for this task's PR, this one included.
  const failures =
    Object.values(input.runs).filter(
      (r) =>
        r.prNumber === pr.number && r.gate === gate && r.status === "failed" && r.reset !== true,
    ).length + 1;
  if (failures === rules.maxRounds + 1) {
    events.push({
      type: "message.sent",
      messageId: input.ids.next(),
      threadId: input.ids.next(),
      fromId: "hq",
      toId: "lead",
      kind: "blocker",
      body: `Task ${task.id} has failed the ${GATE_LABEL[gate]} gate ${String(failures)} times (limit ${String(rules.maxRounds)}). Help its author, or change the plan.\n\n${detail}`.slice(
        0,
        4000,
      ),
    });
  }
  const ref = `${task.id}:${gate}`;
  // One open item per task and gate; after a send-back (rounds reset) a later item may open again.
  const escalated = Object.values(input.actions).some(
    (a) => a.kind === "escalation" && a.ref === ref && a.status === "open",
  );
  if (
    failures >= rules.maxRounds + 2 &&
    !escalated &&
    !resolvedSinceReset(input, ref, pr.number, gate)
  ) {
    events.push({
      type: "action.created",
      actionId: input.ids.next(),
      kind: "escalation",
      title: `${task.id} keeps failing the ${GATE_LABEL[gate]} gate`,
      body: `It failed ${String(failures)} times, the lead was told after ${String(rules.maxRounds + 1)}.\n\n${detail}`.slice(
        0,
        10_000,
      ),
      taskId: task.id,
      prNumber: pr.number,
      ref,
    });
  }
  return { events };
};
