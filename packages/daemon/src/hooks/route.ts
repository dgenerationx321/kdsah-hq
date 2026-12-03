import type { FastifyInstance } from "fastify";
import { deliveryEvents, formatForAgent, inboxFor } from "@kdsah-hq/core";
import {
  HOOK_NAMES,
  HqError,
  hqErrorFromZod,
  type AgentStatus,
  type HookName,
  type HqEvent,
} from "@kdsah-hq/shared";
import { currentTask, HOOK_MOVABLE, identifyAgent, type AgentCaller } from "../agents/identify.js";
import { bearerToken } from "../http/auth.js";
import type { ProjectRegistry } from "../projects/registry.js";
import { decidePreToolUse, type GuardEnv } from "./pretooluse.js";
import { HookPayloadSchema, type HookPayload } from "./schemas.js";
import { toolTarget } from "./target.js";

/** At most this many messages are handed over in one Stop hook; the rest come with the next stop. */
const STOP_HOOK_MESSAGES = 20;

const isHookName = (value: string): value is HookName =>
  (HOOK_NAMES as readonly string[]).includes(value);

const stateEvent = (
  caller: AgentCaller,
  status: AgentStatus,
  sessionId: string | undefined,
  options: { fromAnyState?: boolean } = {},
): HqEvent | undefined => {
  if (options.fromAnyState !== true && !HOOK_MOVABLE.includes(caller.agent.status))
    return undefined;
  const unchanged =
    caller.agent.status === status &&
    (sessionId === undefined || caller.agent.sessionId === sessionId);
  if (unchanged) return undefined;
  return {
    type: "agent.state",
    agentId: caller.agent.id,
    status,
    ...(sessionId === undefined ? {} : { sessionId }),
  };
};

/** What HQ records for each hook (§1.8). Enforcement and detection arrive with Phase 1. */
const eventsFor = (hook: HookName, caller: AgentCaller, payload: HookPayload): HqEvent[] => {
  switch (hook) {
    case "SessionStart": {
      const event = stateEvent(caller, "idle", payload.session_id);
      return event === undefined ? [] : [event];
    }
    case "UserPromptSubmit": {
      const event = stateEvent(caller, "working", undefined);
      return event === undefined ? [] : [event];
    }
    case "PostToolUse": {
      if (payload.tool_name === undefined) return [];
      const task = currentTask(caller);
      const target = toolTarget(payload.tool_input, payload.cwd);
      return [
        {
          type: "tool.used",
          agentId: caller.agent.id,
          ...(task === undefined ? {} : { taskId: task.id }),
          tool: payload.tool_name,
          ...(target === undefined ? {} : { target }),
        },
      ];
    }
    case "Stop": {
      const event = stateEvent(caller, "idle", undefined);
      return event === undefined ? [] : [event];
    }
    case "SessionEnd": {
      // The session is really gone, whatever state the agent was in.
      const event = stateEvent(caller, "offline", undefined, { fromAnyState: true });
      return event === undefined ? [] : [event];
    }
    case "PreToolUse":
    case "Notification":
      return [];
  }
};

/** `POST /hooks/:agentId/:event` (§2.3): identity from the agent's token, never from the URL. */
export const registerHookRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  guard: Omit<GuardEnv, "registry">,
): void => {
  app.post<{ Params: { agentId: string; event: string } }>(
    "/hooks/:agentId/:event",
    // A Write of a large file arrives whole in PreToolUse; the bridge already drops tool responses.
    { config: { auth: "agent" }, bodyLimit: 16 * 1024 * 1024 },
    async (request, reply) => {
      const caller = identifyAgent(registry, bearerToken(request));
      if (caller === undefined)
        throw new HqError("UNAUTHORIZED", "Missing, unknown or stopped agent token");
      if (caller.agent.id !== request.params.agentId) {
        throw new HqError("FORBIDDEN", "This token belongs to a different agent");
      }
      const hook = request.params.event;
      if (!isHookName(hook)) throw new HqError("NOT_FOUND", `Unknown hook: ${hook}`);
      const parsed = HookPayloadSchema.safeParse(request.body ?? {});
      if (
        parsed.success &&
        parsed.data.hook_event_name !== undefined &&
        parsed.data.hook_event_name !== hook
      ) {
        throw new HqError(
          "VALIDATION_FAILED",
          `The payload is for ${parsed.data.hook_event_name}, but was sent to ${hook}`,
          { fix: "Check the hook commands in the agent's settings." },
        );
      }
      if (!parsed.success)
        throw hqErrorFromZod("VALIDATION_FAILED", `${hook} payload is not valid`, parsed.error);
      // §1.8/§1.12: a Notification or Stop may report a rate limit (ADR 0033).
      if (hook === "Notification" || hook === "Stop") {
        guard.detectRateLimit?.(caller.projectId, caller.agent.id, hook, parsed.data);
      }
      // §1.14: each Stop brings the turn's usage, read from the CLI's transcript (ADR 0032).
      const transcript = parsed.data.transcript_path;
      if (hook === "Stop" && typeof transcript === "string" && transcript !== "") {
        guard.recordUsage?.(caller.projectId, caller.agent.id, transcript, parsed.data.session_id);
      }
      // §1.6: a busy agent receives its queued messages through its Stop hook. Instead of going idle
      // it is told to continue with them (P1-04 renders this decision in each CLI's own format).
      // Only an agent HQ has not paused, stopped or flagged: a paused or waiting agent must not be
      // told to keep working; its messages wait for check_inbox or the wake nudge after it resumes.
      if (hook === "Stop" && HOOK_MOVABLE.includes(caller.agent.status)) {
        const { agent, runtime } = caller;
        const queued = inboxFor(
          runtime.engine.state("messages"),
          agent.id,
          agent.role === "lead",
          STOP_HOOK_MESSAGES,
        );
        if (queued.length > 0) {
          runtime.store.appendMany(deliveryEvents(queued, agent.id, "stop_hook"), {
            actor: agent.id,
          });
          return reply.send({ decision: "block", reason: formatForAgent(queued) });
        }
      }
      // §1.8: every tool call is checked before it runs; a refusal goes back in the CLI's format.
      if (hook === "PreToolUse") {
        const { body, events } = await decidePreToolUse(caller, parsed.data, {
          ...guard,
          registry,
        });
        if (events.length > 0) caller.runtime.store.appendMany(events, { actor: caller.agent.id });
        return reply.send(body);
      }
      const events = eventsFor(hook, caller, parsed.data);
      if (events.length > 0) caller.runtime.store.appendMany(events, { actor: caller.agent.id });
      return reply.send({});
    },
  );
};
