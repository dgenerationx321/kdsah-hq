import {
  approveTeamOutcome,
  sendBackOutcome,
  type AutopilotLimits,
  type TeamContext,
} from "@kdsah-hq/core";
import {
  HqError,
  hqErrorFromZod,
  SendBackPayloadSchema,
  TeamEditPayloadSchema,
  type ActionRow,
  type HqEvent,
  type IdGen,
  type ProjectJson,
  type ResolveDecision,
  type TeamEditPayload,
  type TeamProposalRow,
} from "@kdsah-hq/shared";
import { loadRole, V1_ROLES } from "@kdsah-hq/skills";
import { budgetStatus } from "../cost/status.js";
import { newOpaqueId } from "../crypto.js";
import type { ProjectRuntime } from "../projects/runtime.js";

const ids: IdGen = { next: () => newOpaqueId("hq") };

/** Each catalog role's type from its role file (§1.10): Autopilot's on-demand limit reads this. */
const ROLE_TYPES = Object.fromEntries(V1_ROLES.map((id) => [id, loadRole(id).type]));

/** The plan, the team and the limits a proposal is checked against (§1.9, ADR 0035). */
export const teamContext = (
  runtime: ProjectRuntime,
  config: ProjectJson | undefined,
  machineMax: number,
): TeamContext => {
  const engine = runtime.engine;
  const dailyBudgetUsd = config?.limits.dailyBudgetUsd;
  return {
    state: {
      milestones: engine.state("milestones"),
      draftMilestones: engine.state("draftMilestones"),
      tasks: engine.state("tasks"),
      draftTasks: engine.state("draftTasks"),
      taskNumbers: engine.state("taskNumbers"),
      teamProposals: engine.state("teamProposals"),
      planChanges: engine.state("planChanges"),
      spec: engine.state("spec"),
      agents: engine.state("agents"),
    },
    catalog: V1_ROLES,
    roleTypes: ROLE_TYPES,
    machineMax,
    ...(dailyBudgetUsd === undefined ? {} : { dailyBudgetUsd }),
    ids,
  };
};

/** The user's Copilot / Autopilot setting and limits from the project's settings (§1.9, ADR 0043), with today's spend. */
export const autopilotLimits = (
  runtime: ProjectRuntime,
  config: ProjectJson | undefined,
): AutopilotLimits => {
  const limits = config?.limits;
  return {
    mode: config?.mode ?? "copilot",
    ...(limits?.maxAgents === undefined ? {} : { maxAgents: limits.maxAgents }),
    allowedOnDemandRoles: limits?.allowedOnDemandRoles ?? [],
    ...(limits?.dailyBudgetUsd === undefined ? {} : { dailyBudgetUsd: limits.dailyBudgetUsd }),
    spentTodayUsd: budgetStatus(runtime, config).spentTodayUsd,
  };
};

export type TeamDecision =
  | { decision: "approve" }
  | { decision: "edit"; edit: TeamEditPayload }
  | { decision: "deny"; comment: string };

/** A decision on a team item, checked before any passkey confirmation is spent (§1.9 card). */
export const parseTeamDecision = (decision: ResolveDecision, payload: unknown): TeamDecision => {
  switch (decision) {
    case "approve":
      if (payload !== undefined && payload !== null) {
        throw new HqError("VALIDATION_FAILED", "Approving a team takes no payload", {
          fix: 'To change the team, send { "decision": "edit", "payload": { "agents": [...] } }.',
        });
      }
      return { decision: "approve" };
    case "edit": {
      const edit = TeamEditPayloadSchema.safeParse(payload);
      if (!edit.success)
        throw hqErrorFromZod("VALIDATION_FAILED", "The edit is not valid", edit.error);
      return { decision: "edit", edit: edit.data };
    }
    case "deny": {
      const back = SendBackPayloadSchema.safeParse(payload);
      if (!back.success) {
        throw hqErrorFromZod("VALIDATION_FAILED", "Sending back needs a comment", back.error);
      }
      return { decision: "deny", comment: back.data.comment };
    }
    case "answer":
      throw new HqError("VALIDATION_FAILED", "A team item is approved, edited or sent back");
  }
};

/** The open proposal a team item belongs to. */
export const proposalOf = (runtime: ProjectRuntime, action: ActionRow): TeamProposalRow => {
  const id = action.ref?.startsWith("proposal:") === true ? action.ref.slice(9) : undefined;
  const row = id === undefined ? undefined : runtime.engine.state("teamProposals")[id];
  if (row === undefined) throw new HqError("INTERNAL", `Team item ${action.id} has no proposal`);
  if (row.status !== "open") {
    throw new HqError("CONFLICT", `Team proposal ${row.proposalId} is already decided`);
  }
  return row;
};

/**
 * The events a team decision records, or the refusal (as an error). Pure over the current state, so the
 * route also runs it before the passkey confirmation is spent: an edit HQ would refuse never uses it up.
 */
export const decideTeam = (
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: TeamDecision,
  ctx: TeamContext,
): HqEvent[] => {
  const row = proposalOf(runtime, action);
  const outcome =
    decision.decision === "deny"
      ? sendBackOutcome(ctx.ids, row, decision.comment)
      : approveTeamOutcome(
          ctx,
          row,
          decision.decision === "edit" ? decision.edit : undefined,
          "user",
        );
  if ("refused" in outcome) {
    throw new HqError(
      "CONFLICT",
      outcome.refused,
      outcome.fix === undefined ? {} : { fix: outcome.fix },
    );
  }
  return outcome.events;
};

/**
 * Resolves approval 2 (§1.9; ADR 0035): approve or edit records the team and the plan; send back gives
 * the lead the comment. Deciding (on the state after the passkey check) and recording run without a
 * pause. The caller wakes the lead.
 */
export const resolveTeam = (
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: TeamDecision,
  ctx: TeamContext,
): void => {
  runtime.store.appendMany(decideTeam(runtime, action, decision, ctx), { actor: "user" });
};
