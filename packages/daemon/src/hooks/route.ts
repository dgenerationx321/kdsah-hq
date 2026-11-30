import type { FastifyInstance } from "fastify";
import {
  HOOK_NAMES,
  HqError,
  hqErrorFromZod,
  type AgentStatus,
  type HookName,
  type HqEvent,
} from "@kdsah-hq/shared";
import { currentTask, identifyAgent, type AgentCaller } from "../agents/identify.js";
import { bearerToken } from "../http/auth.js";
import type { ProjectRegistry } from "../projects/registry.js";
import { HookPayloadSchema, type HookPayload } from "./schemas.js";
import { toolTarget } from "./target.js";

const isHookName = (value: string): value is HookName =>
  (HOOK_NAMES as readonly string[]).includes(value);

/**
 * States a session hook may move an agent out of. paused / needs_input / stuck carry a reason set by
 * HQ (budget, rate limit, watchdog…) that a routine hook must not silently undo.
 */
const HOOK_MOVABLE: readonly AgentStatus[] = [
  "provisioning",
  "signing_in",
  "idle",
  "working",
  "offline",
];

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
export const registerHookRoutes = (app: FastifyInstance, registry: ProjectRegistry): void => {
  app.post<{ Params: { agentId: string; event: string } }>(
    "/hooks/:agentId/:event",
    { config: { auth: "agent" } },
    (request, reply) => {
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
      const events = eventsFor(hook, caller, parsed.data);
      if (events.length > 0) caller.runtime.store.appendMany(events, { actor: caller.agent.id });
      // PreToolUse: no decision means "allow" (enforcement arrives in Phase 1).
      return reply.send({});
    },
  );
};
