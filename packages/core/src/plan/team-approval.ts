import {
  JsonValueSchema,
  type AgentsState,
  type HqEvent,
  type IdGen,
  type ProposeTeamInput,
  type ProposedAgent,
  type TaskRow,
  type TeamEditPayload,
  type TeamProposalRow,
} from "@kdsah-hq/shared";
import { hasStarted, specPending, type PlannerState } from "./planner.js";
import { validatePlan } from "./validate-plan.js";
import { validateTeam, type TeamCheck } from "./validate-team.js";

/** The plan, the team and the limits a proposal is checked against (§1.9, ADR 0026, 0035). */
export interface TeamContext {
  state: PlannerState & { agents: AgentsState };
  /** The role catalog (§1.10). */
  catalog: readonly string[];
  /** Each catalog role's type from its role file: what Autopilot trusts, never the proposal's claim. */
  roleTypes: Readonly<Record<string, "always-on" | "gate" | "on-demand">>;
  machineMax: number;
  accountMax?: Partial<Record<"claude" | "codex", number>>;
  dailyBudgetUsd?: number;
  ids: IdGen;
}

/** The user's Autopilot limits (§1.9 "Control modes", `project.json`). */
export interface AutopilotLimits {
  mode: "copilot" | "autopilot";
  maxAgents?: number;
  allowedOnDemandRoles: readonly string[];
  dailyBudgetUsd?: number;
  spentTodayUsd: number;
}

export type ProposeOutcome =
  | { refused: string; fix?: string }
  | {
      events: HqEvent[];
      proposalId: string;
      actionId: string;
      check: TeamCheck;
      /** Approved by Autopilot within the user's limits; the user is only told (§1.9). */
      autoApproved: boolean;
    };

export type ApprovalOutcome = { refused: string; fix?: string } | { events: HqEvent[] };

/** Approved task states that still need a worker (finished and abandoned ones do not). */
const OPEN_TASK: ReadonlySet<TaskRow["status"]> = new Set<TaskRow["status"]>([
  "todo",
  "assigned",
  "in_progress",
  "checks",
  "gates",
  "ready_to_merge",
  "blocked",
]);

const MAX_LISTED = 10;
const BODY_MAX = 10_000;

const listed = (sentences: readonly string[]): string => {
  const head = sentences.slice(0, MAX_LISTED).join("; ");
  const more = sentences.length - MAX_LISTED;
  return more > 0 ? `${head}; and ${String(more)} more` : head;
};

const checkTeam = (ctx: TeamContext, proposal: ProposeTeamInput): TeamCheck => {
  const { state } = ctx;
  const planRoles = new Set<string>([
    ...Object.values(state.draftTasks).map((t) => t.role),
    // Approved open tasks with their pending changes applied: a cancelled one needs no worker, a
    // changed role needs the new one (ADR 0036).
    ...Object.values(state.tasks)
      .filter((t) => OPEN_TASK.has(t.status) && state.planChanges[t.id]?.cancel !== true)
      .map((t) => state.planChanges[t.id]?.changes.role ?? t.role),
  ]);
  const lead = Object.values(state.agents).find((a) => a.role === "lead" && a.status !== "stopped");
  return validateTeam({
    proposal,
    catalog: ctx.catalog,
    planRoles,
    milestones: new Set([...Object.keys(state.milestones), ...Object.keys(state.draftMilestones)]),
    machineMax: ctx.machineMax,
    ...(ctx.accountMax === undefined ? {} : { accountMax: ctx.accountMax }),
    // Agents run Claude Code or Codex; a proposal names them claude / codex (§1.9).
    lead: lead === undefined ? null : { cli: lead.cli === "codex" ? "codex" : "claude" },
    ...(ctx.dailyBudgetUsd === undefined ? {} : { dailyBudgetUsd: ctx.dailyBudgetUsd }),
  });
};

/** What the user reads on the team item: the lead's reason, the team, the plan to approve, notes. */
const describe = (ctx: TeamContext, proposal: ProposeTeamInput, check: TeamCheck): string => {
  const { state } = ctx;
  const team = proposal.agents.map((a) => {
    const tier = a.modelTier === undefined ? "" : `, ${a.modelTier}`;
    const joins = a.joinAt === undefined ? "" : ` (joins at ${a.joinAt})`;
    return `- ${String(a.count)} × ${a.role} (${a.cli}${tier})${joins}: ${a.why}`;
  });
  const drafts = Object.values(state.draftTasks);
  const milestoneIds = [
    ...new Set([
      ...Object.values(state.draftMilestones)
        .sort((x, y) => x.position - y.position)
        .map((m) => m.id as string),
      ...drafts.map((t) => t.milestoneId as string),
    ]),
  ];
  const plan = milestoneIds.map((id) => {
    const title = state.draftMilestones[id]?.title ?? state.milestones[id]?.title ?? id;
    const tasks = drafts
      .filter((t) => t.milestoneId === id)
      .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }))
      .map((t) => `  - ${t.id} ${t.title} (${t.role}, ${t.size})`);
    return [`- ${id} ${title}${state.milestones[id] === undefined ? "" : " (approved)"}`, ...tasks];
  });
  const changes = Object.values(state.planChanges)
    .sort((a, b) => a.taskId.localeCompare(b.taskId, "en", { numeric: true }))
    .map((c) => {
      const title = state.tasks[c.taskId]?.title ?? c.taskId;
      if (c.cancel === true) return `- ${c.taskId} ${title}: cancel (${c.reason})`;
      // The new values, so the user approves what will apply (each cut to 160 characters).
      const fields = Object.entries(c.changes).map(([field, value]) => {
        const text = Array.isArray(value) ? value.join(", ") : value;
        return `    ${field}: ${text.length > 160 ? `${text.slice(0, 159)}…` : text}`;
      });
      return [`- ${c.taskId} ${title}: change (${c.reason})`, ...fields].join("\n");
    });
  // The plan comes first, and is never cut: the caller refuses a proposal too long to show whole,
  // so everything approval records is on the item.
  const lines = [
    drafts.length === 0 && milestoneIds.length === 0
      ? changes.length === 0
        ? "Plan: no changes."
        : "Plan: no new tasks."
      : `Plan to approve: ${String(milestoneIds.length)} milestones, ${String(drafts.length)} tasks.`,
    ...plan.flat(),
    ...(changes.length === 0 ? [] : ["", "Changes to approved tasks:", ...changes]),
    "",
    `Team (at most ${String(proposal.parallelMax)} tasks at once):`,
    ...team,
    "",
    `Why: ${proposal.reason}`,
    ...(check.notes.length === 0 ? [] : ["", "Notes:", ...check.notes.map((n) => `- ${n}`)]),
  ];
  return lines.join("\n");
};

/**
 * Autopilot approves a proposal only inside every limit the user set (§1.9): Autopilot mode, a set
 * `maxAgents` the whole team (with the lead) fits in, no custom roles, on-demand roles the user allowed,
 * and today's spend under the daily budget. Anything else waits for the user, as in Copilot.
 */
export const autopilotAllows = (
  limits: AutopilotLimits,
  proposal: ProposeTeamInput,
  check: TeamCheck,
  roleTypes: TeamContext["roleTypes"],
): boolean => {
  if (limits.mode !== "autopilot" || limits.maxAgents === undefined) return false;
  const total = proposal.agents.reduce((sum, a) => sum + a.count, 0) + 1;
  if (total > limits.maxAgents) return false;
  if (check.customRoles.length > 0) return false;
  // The role file says what a role is; the proposal's `type` is only a hint (a custom role has none).
  const onDemand = proposal.agents.filter((a) => (roleTypes[a.role] ?? a.type) === "on-demand");
  if (onDemand.some((a) => !limits.allowedOnDemandRoles.includes(a.role))) return false;
  if (limits.dailyBudgetUsd !== undefined && limits.spentTodayUsd >= limits.dailyBudgetUsd) {
    return false;
  }
  return true;
};

/**
 * `propose_team` (§1.8, §1.9; ADR 0035): the proposal carries the lead's draft plan. HQ refuses it while
 * another proposal waits, while the plan has problems, or while the team breaks a rule; otherwise it
 * records the proposal and opens the team item (approval 2), which Autopilot may approve at once.
 */
export const proposeTeamOutcome = (
  ctx: TeamContext,
  proposal: ProposeTeamInput,
  limits: AutopilotLimits,
): ProposeOutcome => {
  const noSpec = specPending(ctx.state);
  if (noSpec !== undefined) return noSpec;
  if (Object.values(ctx.state.teamProposals).some((p) => p.status === "open")) {
    return {
      refused: "A team proposal is already waiting for the user's decision",
      fix: "Wait for it to be approved or sent back before proposing again.",
    };
  }
  const planProblems = validatePlan(ctx.state).map((p) => p.message);
  if (planProblems.length > 0) {
    return {
      refused: `The plan still has problems: ${listed(planProblems)}`,
      fix: "Fix them with update_task (read_plan lists them), then propose the team again.",
    };
  }
  const check = checkTeam(ctx, proposal);
  const typeClashes = proposal.agents.flatMap((a) => {
    const real = ctx.roleTypes[a.role];
    return a.type !== undefined && real !== undefined && a.type !== real
      ? [`${a.role}'s role file says ${real}, not ${a.type}; drop type or set it to ${real}`]
      : [];
  });
  const problems = [...check.problems.map((p) => p.message), ...typeClashes];
  if (problems.length > 0) {
    return {
      refused: `The team cannot be proposed: ${listed(problems)}`,
      fix: "Change the proposal and call propose_team again.",
    };
  }
  const body = describe(ctx, proposal, check);
  if (body.length > BODY_MAX) {
    return {
      refused: `The proposal is too long for the user to read in one item (${String(body.length)} characters; at most ${String(BODY_MAX)})`,
      fix: "Approve fewer milestones now (plan the later ones after this one), or shorten the reason and the why lines.",
    };
  }
  const proposalId = ctx.ids.next();
  const actionId = ctx.ids.next();
  const changesPlan =
    Object.keys(ctx.state.draftTasks).length > 0 ||
    Object.keys(ctx.state.draftMilestones).length > 0 ||
    Object.keys(ctx.state.planChanges).length > 0;
  const events: HqEvent[] = [
    { type: "team.proposed", proposalId, actionId, proposal },
    {
      type: "action.created",
      actionId,
      kind: "team",
      title: changesPlan ? "Approve the team and the plan" : "Approve the team change",
      body,
      ref: `proposal:${proposalId}`,
    },
  ];
  const autoApproved = autopilotAllows(limits, proposal, check, ctx.roleTypes);
  if (autoApproved) {
    const row: TeamProposalRow = {
      proposalId,
      actionId,
      proposal,
      status: "open",
      proposedAt: "",
    };
    const approval = approveTeamOutcome(ctx, row, undefined, "autopilot");
    if ("refused" in approval) return approval;
    events.push(...approval.events);
  }
  return { events, proposalId, actionId, check, autoApproved };
};

/** The proposal with the user's edits: kept roles only, each with its new count, CLI, tier and names. */
const edited = (
  proposal: ProposeTeamInput,
  edit: TeamEditPayload,
): { refused: string } | { agents: (ProposedAgent & { names?: string[] })[] } => {
  const agents: (ProposedAgent & { names?: string[] })[] = [];
  for (const change of edit.agents) {
    const original = proposal.agents.find((a) => a.role === change.role);
    if (original === undefined) {
      return {
        refused: `${change.role} was not in the proposal; an edit can only keep or change the roles the lead proposed`,
      };
    }
    agents.push({
      ...original,
      count: change.count,
      cli: change.cli,
      ...(change.modelTier === undefined ? {} : { modelTier: change.modelTier }),
      ...(change.names === undefined ? {} : { names: change.names }),
    });
  }
  return { agents };
};

/**
 * Approval 2 (§1.9; ADR 0025, 0035): records the decision, the team as approved, and the draft plan as
 * `plan.created` + `task.created` — only while the plan still has no problems and the (edited) team
 * still passes validation. The lead is told.
 */
export const approveTeamOutcome = (
  ctx: TeamContext,
  row: TeamProposalRow,
  edit: TeamEditPayload | undefined,
  by: "user" | "autopilot",
): ApprovalOutcome => {
  const { state } = ctx;
  const planProblems = validatePlan(state).map((p) => p.message);
  if (planProblems.length > 0) {
    return {
      refused: `The plan has problems now: ${listed(planProblems)}`,
      fix: "Send it back to the lead with a comment.",
    };
  }
  let agents: (ProposedAgent & { names?: string[] })[] = row.proposal.agents;
  if (edit !== undefined) {
    const result = edited(row.proposal, edit);
    if ("refused" in result) return { refused: result.refused };
    agents = result.agents;
    const check = checkTeam(ctx, {
      ...row.proposal,
      agents: agents.map((a): ProposedAgent => {
        const line = { ...a };
        delete line.names;
        return line;
      }),
    });
    if (check.problems.length > 0) {
      return {
        refused: `The edited team breaks a rule: ${listed(check.problems.map((p) => p.message))}`,
        fix: "Change the edit, or send the proposal back to the lead.",
      };
    }
  }
  const milestones = Object.values(state.draftMilestones).sort((a, b) => a.position - b.position);
  const tasks = Object.values(state.draftTasks).sort((a, b) =>
    a.id.localeCompare(b.id, "en", { numeric: true }),
  );
  const events: HqEvent[] = [
    {
      type: "action.resolved",
      actionId: row.actionId,
      resolution: edit === undefined ? "approved" : "edited",
      by,
      ...(edit === undefined ? {} : { payload: JsonValueSchema.parse(edit) }),
    },
    {
      type: "team.approved",
      proposalId: row.proposalId,
      actionId: row.actionId,
      agents,
      edited: edit !== undefined,
    },
  ];
  if (milestones.length > 0) {
    events.push({
      type: "plan.created",
      milestones: milestones.map((m) => ({
        milestoneId: m.id,
        title: m.title,
        position: m.position,
        acceptance: m.acceptance,
        goal: m.goal,
      })),
    });
  }
  for (const t of tasks) {
    events.push({
      type: "task.created",
      taskId: t.id,
      milestoneId: t.milestoneId,
      title: t.title,
      body: t.body,
      role: t.role,
      files: t.files,
      needs: t.needs,
      size: t.size,
      acceptance: t.acceptance,
      shared: t.shared,
      implements: t.implements,
      ...(t.sizeReason === undefined ? {} : { sizeReason: t.sizeReason }),
    });
  }
  // Changes to approved tasks that have not started (ADR 0036); the projection drops any whose task
  // left todo, so each still applies.
  const changes = Object.values(state.planChanges).filter((c) => {
    const task = state.tasks[c.taskId];
    return task !== undefined && !hasStarted(task);
  });
  for (const c of changes) {
    events.push(
      c.cancel === true
        ? { type: "task.status", taskId: c.taskId, from: "todo", to: "cancelled", reason: c.reason }
        : { type: "task.revised", taskId: c.taskId, changes: c.changes, reason: c.reason },
    );
  }
  const who = by === "autopilot" ? "Autopilot (within the user's limits)" : "The user";
  const how = edit === undefined ? "approved" : "approved with edits";
  events.push({
    type: "message.sent",
    messageId: ctx.ids.next(),
    threadId: ctx.ids.next(),
    fromId: by === "autopilot" ? "hq" : "user",
    toId: "lead",
    kind: "decision",
    body: `${who} ${how} the team and the plan (${String(tasks.length)} tasks${changes.length === 0 ? "" : `, ${String(changes.length)} changes to approved tasks`}). HQ hires the team; the scheduler assigns the tasks. Call list_workers and read_plan to see them.`,
  });
  return { events };
};

/** Send back (§1.9): the team item is resolved as denied and the lead gets the user's comment. */
export const sendBackOutcome = (
  ids: IdGen,
  row: TeamProposalRow,
  comment: string,
): ApprovalOutcome => ({
  events: [
    {
      type: "action.resolved",
      actionId: row.actionId,
      resolution: "denied",
      by: "user",
      payload: { comment },
    },
    {
      type: "message.sent",
      messageId: ids.next(),
      threadId: ids.next(),
      fromId: "user",
      toId: "lead",
      kind: "decision",
      body: `The user sent the team and plan back: ${comment.length > 3900 ? `${comment.slice(0, 3899)}…` : comment}\nChange the plan or the team, then call propose_team again.`,
    },
  ],
});
