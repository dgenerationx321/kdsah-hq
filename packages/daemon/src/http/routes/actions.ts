import type { FastifyInstance } from "fastify";
import {
  AnswerPayloadSchema,
  HqError,
  hqErrorFromZod,
  ResolveActionBodySchema,
  type ActionRow,
  type Clock,
  type EscalationPayload,
  type ResolveDecision,
} from "@kdsah-hq/shared";
import { checkAccessDecision, parseAccessApproval, resolveAccess } from "../../actions/access.js";
import { parseEscalationDecision, resolveEscalation } from "../../actions/escalation.js";
import { answerQuestion } from "../../actions/question.js";
import {
  parseMilestoneDecision,
  resolveMilestone,
  type MilestoneDecision,
} from "../../actions/milestone.js";
import { parseSpecDecision, resolveSpec, type SpecDecision } from "../../actions/spec.js";
import {
  decideTeam,
  parseTeamDecision,
  proposalOf,
  resolveTeam,
  teamContext,
  type TeamDecision,
} from "../../actions/team.js";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { WindowedApprovals } from "../../approvals/passkey-window.js";
import { actionBinding, openAction } from "../../approvals/binding.js";
import type { HqHome } from "../../home.js";
import type { ProjectRegistry } from "../../projects/registry.js";
import type { ProjectRuntime } from "../../projects/runtime.js";

type AccessApproval = ReturnType<typeof parseAccessApproval>;

/**
 * The lead has a decision to read (ADR 0039): with agents run here it is nudged, or started if its session
 * is gone; otherwise there is nobody to reach.
 */
const reachLead = async (
  runtime: ProjectRuntime,
  projectId: string,
  supervisor: AgentSupervisor | undefined,
): Promise<void> => {
  if (supervisor?.isWired(projectId) === true) {
    await supervisor.reachLead(projectId);
    return;
  }
  wakeLead(runtime, (agentId) => supervisor?.wake(projectId, agentId));
};

/** Wakes the project's lead (it has a new decision to read). */
export const wakeLead = (runtime: ProjectRuntime, wake: (agentId: string) => void): void => {
  const lead = Object.values(runtime.engine.state("agents")).find(
    (a) => a.role === "lead" && a.status !== "stopped",
  );
  if (lead !== undefined) wake(lead.id);
};

type Prepared =
  | { kind: "merge"; decision: "approve" | "deny" }
  | { kind: "question"; text: string }
  | { kind: "access"; decision: "approve" | "deny"; approval?: AccessApproval }
  | { kind: "team"; decision: TeamDecision }
  | { kind: "spec"; decision: SpecDecision }
  | { kind: "milestone"; decision: MilestoneDecision }
  | { kind: "escalation"; decision: EscalationPayload }
  | { kind: "notice" };

/** Items that only inform (ADR 0051): the fix is elsewhere (Settings, Team); "Done" closes them. */
const notice = (decision: ResolveDecision, payload: unknown): Prepared => {
  if (decision !== "approve" || (payload !== undefined && payload !== null)) {
    throw new HqError("VALIDATION_FAILED", "This item can only be marked done", {
      fix: 'Send { "decision": "approve" } with no payload.',
    });
  }
  return { kind: "notice" };
};

/** The decision checked against the item's kind, before any passkey confirmation is spent. */
const prepare = (
  runtime: ProjectRuntime,
  action: ActionRow,
  decision: ResolveDecision,
  payload: unknown,
): Prepared => {
  switch (action.kind) {
    case "merge":
      if (decision !== "approve" && decision !== "deny") {
        throw new HqError("VALIDATION_FAILED", "A merge item can only be approved or denied");
      }
      return { kind: "merge", decision };
    case "question": {
      if (decision !== "answer") {
        throw new HqError("VALIDATION_FAILED", "A question can only be answered", {
          fix: 'Send { "decision": "answer", "payload": { "text": "…" } }.',
        });
      }
      const answer = AnswerPayloadSchema.safeParse(payload);
      if (!answer.success) {
        throw hqErrorFromZod("VALIDATION_FAILED", "The answer is not valid", answer.error);
      }
      return { kind: "question", text: answer.data.text };
    }
    case "access": {
      if (decision !== "approve" && decision !== "deny") {
        throw new HqError("VALIDATION_FAILED", "An access request can only be approved or denied");
      }
      checkAccessDecision(runtime, action, decision);
      if (decision === "deny") return { kind: "access", decision };
      return { kind: "access", decision, approval: parseAccessApproval(payload) };
    }
    case "escalation":
      // A watchdog escalation (a stuck agent, ADR 0031) has no PR or gate to decide: it only informs.
      if (action.ref?.startsWith("watchdog:") === true) return notice(decision, payload);
      return {
        kind: "escalation",
        decision: parseEscalationDecision(runtime, action, decision, payload),
      };
    case "milestone":
      return {
        kind: "milestone",
        decision: parseMilestoneDecision(runtime, action, decision, payload),
      };
    case "spec":
      return { kind: "spec", decision: parseSpecDecision(runtime, action, decision, payload) };
    case "team":
      proposalOf(runtime, action);
      return { kind: "team", decision: parseTeamDecision(decision, payload) };
    case "budget":
    case "auth":
      return notice(decision, payload);
  }
};

/**
 * `POST /api/projects/:id/actions/:actionId` (§2.3): resolve an Inbox item, by its kind.
 * - merge (§1.9): approve merges the checked head through the provider; deny sends the task back to
 *   its author (ADR 0003). Runs in the project's work queue.
 * - question (`ask_user`, §1.8): answer with `{ text }`; the agent gets it as a message and is woken.
 * - escalation (ADR 0041, OQ-22): answer with `{ choice: send_back, note }`, `{ choice: merge_anyway }` or
 *   `{ choice: abandon, note? }`; the author and the lead are told and woken.
 * - milestone (approval 4, ADR 0040): approve completes it and restarts the lead with a summary; send
 *   back (`deny`, `{ comment }`) tells the lead.
 * - spec (approval 1, ADR 0039): approve with `{ answers }` or send back (`deny`, `{ comment }`); the lead
 *   is told and woken.
 * - team (approval 2, §1.9, ADR 0035): approve, edit `{ agents }` or send back (`deny`, `{ comment }`);
 *   the lead is told and woken.
 * - budget, auth and watchdog escalations (ADR 0051): they only inform; `approve` with no payload
 *   marks them done.
 */
export const registerActionRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
  approvals: WindowedApprovals,
  clock: Clock,
  /** The machine's agent limit, for checking an edited team (§1.9). */
  machineMax: () => number,
  /** HQ's home (spec answers are stored there, ADR 0039). */
  home: HqHome,
): void => {
  app.post<{ Params: { id: string; actionId: string } }>(
    "/api/projects/:id/actions/:actionId",
    async (request, reply) => {
      const parsed = ResolveActionBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw hqErrorFromZod("VALIDATION_FAILED", "The decision is not valid", parsed.error);
      }
      const project = registry.get(request.params.id);
      const runtime = registry.runtime(project.id);
      const action = openAction(runtime, request.params.actionId);
      const { decision, payload } = parsed.data;
      // Check the decision fits the item before the passkey confirmation is used up.
      const run = prepare(runtime, action, decision, payload);
      if (run.kind === "merge" && supervisor?.isWired(project.id) !== true) {
        throw new HqError("CONFLICT", "No agents or git provider are connected for this project");
      }
      // A team decision HQ would refuse (an edit that breaks a rule, a plan with problems now) is
      // refused before the passkey confirmation is spent; it is decided again after the check.
      if (run.kind === "team") {
        decideTeam(
          runtime,
          action,
          run.decision,
          teamContext(runtime, registry.config(project.id), machineMax()),
        );
      }
      // Every approval point needs the user's passkey for exactly this decision, payload and (for a
      // merge) PR head (ADR 0011).
      const binding = actionBinding(project.id, runtime, action, decision, payload);
      const { passkeyId } = await approvals.verify(parsed.data.approval, binding);
      // Who confirmed what, for the audit (ADR 0045); the decision's own events follow.
      runtime.store.append(
        { type: "approval.confirmed", scope: "action", actionId: action.id, decision, passkeyId },
        { actor: "user" },
      );

      switch (run.kind) {
        case "merge": {
          if (supervisor === undefined) throw new HqError("INTERNAL", "No supervisor");
          return reply.send(
            await supervisor.resolveMerge(project.id, action.id, run.decision, binding.head),
          );
        }
        case "question": {
          const { agentId } = answerQuestion(runtime, action, run.text);
          supervisor?.wake(project.id, agentId);
          return reply.send(runtime.engine.state("actions")[action.id]);
        }
        case "access": {
          const { agentId } = resolveAccess(runtime, action, run.decision, run.approval, clock);
          supervisor?.wake(project.id, agentId);
          return reply.send(runtime.engine.state("actions")[action.id]);
        }
        case "escalation": {
          const authors = resolveEscalation(runtime, action, run.decision);
          for (const agentId of authors) supervisor?.wake(project.id, agentId);
          void reachLead(runtime, project.id, supervisor);
          return reply.send(runtime.engine.state("actions")[action.id]);
        }
        case "milestone": {
          const { summary } = resolveMilestone(runtime, action, run.decision);
          const lead = Object.values(runtime.engine.state("agents")).find(
            (a) => a.role === "lead" && a.status !== "stopped",
          );
          if (lead !== undefined) {
            if (summary !== undefined && supervisor?.isWired(project.id) === true) {
              // §1.9: the lead restarts for the next milestone with a summary built from events.
              // On failure the lead is offline (session_lost): hiring restarts it with the summary.
              await supervisor.startAgent(project.id, lead.id, summary).catch((error: unknown) => {
                request.log.warn(
                  { err: error, projectId: project.id },
                  "could not restart the lead",
                );
              });
            } else {
              supervisor?.wake(project.id, lead.id);
            }
          }
          return reply.send(runtime.engine.state("actions")[action.id]);
        }
        case "spec": {
          resolveSpec(home, project.id, runtime, action, run.decision);
          void reachLead(runtime, project.id, supervisor);
          return reply.send(runtime.engine.state("actions")[action.id]);
        }
        case "notice": {
          runtime.store.append(
            { type: "action.resolved", actionId: action.id, resolution: "approved", by: "user" },
            { actor: "user" },
          );
          return reply.send(runtime.engine.state("actions")[action.id]);
        }
        case "team": {
          const ctx = teamContext(runtime, registry.config(project.id), machineMax());
          resolveTeam(runtime, action, run.decision, ctx);
          void reachLead(runtime, project.id, supervisor);
          return reply.send(runtime.engine.state("actions")[action.id]);
        }
      }
    },
  );
};
