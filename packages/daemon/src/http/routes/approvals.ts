import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import {
  ApprovalProofSchema,
  hqErrorFromZod,
  JsonValueSchema,
  ResolveDecisionSchema,
} from "@kdsah-hq/shared";
import type { ApprovalService } from "../../approvals/approval-service.js";
import { actionBinding, openAction } from "../../approvals/binding.js";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { ProjectRegistry } from "../../projects/registry.js";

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
  }),
  z.strictObject({ purpose: z.literal("add-passkey") }),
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
  },
): void => {
  const { approvals, registry, supervisor } = deps;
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
    if ("purpose" in body) return approvals.approvalOptions({ kind: "add-passkey" });
    const project = registry.get(body.projectId);
    const runtime = registry.runtime(project.id);
    const action = openAction(runtime, body.actionId);
    return approvals.approvalOptions(
      actionBinding(project.id, runtime, action, body.decision, body.payload),
    );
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
