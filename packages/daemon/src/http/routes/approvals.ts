import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { wideningChanges } from "@kdsah-hq/core";
import {
  ApprovalProofSchema,
  HqError,
  ProjectSettingsSchema,
  hqErrorFromZod,
  JsonValueSchema,
  ResolveDecisionSchema,
  StackDomainDecisionSchema,
} from "@kdsah-hq/shared";
import type { ApprovalService } from "../../approvals/approval-service.js";
import { actionBinding, openAction } from "../../approvals/binding.js";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { ProjectRegistry } from "../../projects/registry.js";
import type { StackService } from "../../setup/stack.js";
import { currentSettings, settingsBinding } from "./settings.js";

const PasskeyOptionsBody = z.strictObject({ approval: ApprovalProofSchema.optional() });
const b64url = z
  .string()
  .min(1)
  .max(16_384)
  .regex(/^[\w-]+$/u);
/** The registration response's shape; its content is checked by the WebAuthn verifier. */
const RegistrationResponseSchema = z.object({
  id: b64url,
  rawId: b64url,
  type: z.literal("public-key"),
  clientExtensionResults: z.record(z.string(), z.unknown()),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  response: z.object({
    clientDataJSON: b64url,
    attestationObject: b64url,
    authenticatorData: b64url.optional(),
    transports: z.array(z.string().max(32)).max(16).optional(),
    publicKeyAlgorithm: z.number().int().optional(),
    publicKey: b64url.optional(),
  }),
});
const RegisterBody = z.strictObject({
  registrationId: z.string().min(1).max(100),
  name: z.string().max(60).default("Passkey"),
  response: RegistrationResponseSchema,
});
const ApprovalOptionsBody = z.union([
  z.strictObject({
    projectId: z.string().min(1).max(100),
    actionId: z.string().min(1).max(100),
    decision: ResolveDecisionSchema,
    payload: JsonValueSchema.optional(),
    /**
     * The PR head the user looked at (the diff's `head`, ADR 0051): refused if the PR moved on since,
     * so a passkey never confirms a push the user did not see.
     */
    head: z
      .string()
      .regex(/^[0-9a-f]{7,64}$/u)
      .optional(),
  }),
  z.strictObject({ purpose: z.literal("add-passkey") }),
  // A settings change that widens what HQ may do (ADR 0043).
  z.strictObject({
    projectId: z.string().min(1).max(100),
    purpose: z.literal("settings"),
    settings: ProjectSettingsSchema,
  }),
  // Allowing detected stack domains (OQ-20, ADR 0065).
  z.strictObject({
    projectId: z.string().min(1).max(100),
    purpose: z.literal("stack-domains"),
    decisions: z.array(StackDomainDecisionSchema).min(1).max(200),
  }),
]);

const parse = <T>(schema: z.ZodType<T>, body: unknown, what: string): T => {
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw hqErrorFromZod("VALIDATION_FAILED", `${what} is not valid`, parsed.error);
  return parsed.data;
};

/**
 * Passkeys and approvals (OQ-13, ADR 0011). A browser registers a passkey and answers approval
 * challenges with it; the local CLI can only reset passkeys, which first stops every agent.
 */
export const registerApprovalRoutes = (
  app: FastifyInstance,
  deps: {
    approvals: ApprovalService;
    registry: ProjectRegistry;
    supervisor: AgentSupervisor | undefined;
    stack?: StackService;
  },
): void => {
  const { approvals, registry, supervisor, stack } = deps;
  // Asked of the session hosts, not the projections: a crashed hook can leave a stale state.
  const agentsAlive = async (): Promise<boolean> => (await supervisor?.agentsAlive()) ?? false;

  app.get("/api/passkeys", () => approvals.list());

  app.post("/api/passkeys/options", async (request) => {
    const body = parse(PasskeyOptionsBody, request.body ?? {}, "The request");
    return approvals.registrationOptions({
      agentsAlive: await agentsAlive(),
      ...(body.approval === undefined ? {} : { approval: body.approval }),
    });
  });

  app.post("/api/passkeys", async (request, reply) => {
    const body = parse(RegisterBody, request.body, "The passkey");
    // The schema checked the shape; the WebAuthn library's type is wider in places (string enums).
    const response = body.response as RegistrationResponseJSON;
    const summary = await approvals.register({
      registrationId: body.registrationId,
      response,
      name: body.name,
      agentsAlive: await agentsAlive(),
    });
    return reply.code(201).send(summary);
  });

  app.post("/api/approvals/options", async (request) => {
    const body = parse(ApprovalOptionsBody, request.body, "The approval request");
    if ("purpose" in body && body.purpose === "add-passkey") {
      return approvals.approvalOptions({ kind: "add-passkey" });
    }
    if ("purpose" in body && body.purpose === "stack-domains") {
      const project = registry.get(body.projectId);
      if (stack === undefined) {
        throw new HqError("NOT_FOUND", "Stack domains are not available in this daemon");
      }
      if (!stack.check(project.id, body.decisions).widens) {
        throw new HqError("CONFLICT", "These decisions need no passkey", {
          fix: "Save them without a confirmation.",
        });
      }
      return approvals.approvalOptions(stack.binding(project.id, body.decisions));
    }
    if ("purpose" in body) {
      const project = registry.get(body.projectId);
      const from = currentSettings(registry, project.id);
      if (wideningChanges(from, body.settings).length === 0) {
        throw new HqError("CONFLICT", "This settings change needs no passkey", {
          fix: "Save it without a confirmation.",
        });
      }
      return approvals.approvalOptions(settingsBinding(project.id, from, body.settings));
    }
    const project = registry.get(body.projectId);
    const runtime = registry.runtime(project.id);
    const action = openAction(runtime, body.actionId);
    const binding = actionBinding(project.id, runtime, action, body.decision, body.payload);
    if (body.head !== undefined && binding.head !== body.head) {
      throw new HqError("CONFLICT", "The pull request has a newer push than the one shown", {
        fix: "Look at the new diff, then decide again.",
      });
    }
    return approvals.approvalOptions(binding);
  });

  // Recovery when every passkey is lost: stop every agent first, so none can register its own.
  app.post("/api/passkeys/reset", { config: { auth: "local" } }, async () => {
    // Passkeys first: from now on no agent can start (canStartAgents is false) while the stop runs,
    // and no first passkey can be added while any session is still alive.
    approvals.reset();
    const stopped = await supervisor?.stopAll();
    return {
      reset: true,
      agentsStopped: stopped !== undefined,
      stopFailed: stopped?.allStopped === false,
    };
  });
};
