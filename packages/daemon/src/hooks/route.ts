import type { FastifyInstance } from "fastify";
import { z } from "zod";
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
import { toolTarget } from "./target.js";

/**
 * Hook payloads in Claude Code's shape. Unknown fields are ignored on purpose: CLIs add fields between
 * versions, and the fields HQ uses are checked here (pinned per CLI version by contract tests in P1).
 */
const HookPayloadSchema = z.object({
  session_id: z.string().min(1).max(200).optional(),
  transcript_path: z.string().max(4096).optional(),
  cwd: z.string().max(4096).optional(),
  hook_event_name: z.string().max(100).optional(),
  tool_name: z.string().min(1).max(100).optional(),
  tool_input: z.unknown().optional(),
  message: z.string().max(10_000).optional(),
});
type HookPayload = z.infer<typeof HookPayloadSchema>;

const isHookName = (value: string): value is HookName =>
  (HOOK_NAMES as readonly string[]).includes(value);

const stateEvent = (
  caller: AgentCaller,
  status: AgentStatus,
  sessionId: string | undefined,
): HqEvent | undefined => {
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
      const event = stateEvent(caller, "offline", undefined);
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
      if (!parsed.success)
        throw hqErrorFromZod("VALIDATION_FAILED", `${hook} payload is not valid`, parsed.error);
      const events = eventsFor(hook, caller, parsed.data);
      if (events.length > 0) caller.runtime.store.appendMany(events, { actor: caller.agent.id });
      // PreToolUse: no decision means "allow" (enforcement arrives in Phase 1).
      return reply.send({});
    },
  );
};
