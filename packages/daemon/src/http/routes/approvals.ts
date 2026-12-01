import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { ApprovalProofSchema, hqErrorFromZod, type AgentStatus } from "@kdsah-hq/shared";
import type { ApprovalService } from "../../approvals/approval-service.js";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { ProjectRegistry } from "../../projects/registry.js";

/** Agent states in which a session may be running (offline and stopped agents run nothing). */
const RUNNING: readonly AgentStatus[] = [
  "provisioning",
  "signing_in",
  "idle",
  "working",
  "needs_input",
  "paused",
  "stuck",
];

const PasskeyOptionsBody = z.strictObject({ approval: ApprovalProofSchema.optional() });
const RegisterBody = z.strictObject({
  name: z.string().max(60).default("Passkey"),
  // Checked in full by the WebAuthn verifier.
  response: z.looseObject({ id: z.string().min(1).max(1024), type: z.literal("public-key") }),
});
const ApprovalOptionsBody = z.union([
  z.strictObject({
    projectId: z.string().min(1),
    actionId: z.string().min(1),
    decision: z.enum(["approve", "edit", "deny", "answer"]),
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
  const agentsRunning = (): boolean =>
    registry
      .list()
      .some((p) =>
        Object.values(registry.runtime(p.id).engine.state("agents")).some((a) =>
          RUNNING.includes(a.status),
        ),
      );

  app.get("/api/passkeys", () => approvals.list());

  app.post("/api/passkeys/options", async (request) => {
    const body = parse(PasskeyOptionsBody, request.body ?? {}, "The request");
    return approvals.registrationOptions({
      agentsRunning: agentsRunning(),
      ...(body.approval === undefined ? {} : { approval: body.approval as never }),
    });
  });

  app.post("/api/passkeys", async (request, reply) => {
    const body = parse(RegisterBody, request.body, "The passkey");
    const summary = await approvals.register(
      body.response as unknown as RegistrationResponseJSON,
      body.name,
    );
    return reply.code(201).send(summary);
  });

  app.post("/api/approvals/options", async (request) => {
    const body = parse(ApprovalOptionsBody, request.body, "The approval request");
    return approvals.approvalOptions(
      "purpose" in body
        ? { kind: "add-passkey" }
        : {
            kind: "action",
            projectId: body.projectId,
            actionId: body.actionId,
            decision: body.decision,
          },
    );
  });

  // Recovery when every passkey is lost: stop every agent first, so none can register its own.
  app.post("/api/passkeys/reset", { config: { auth: "local" } }, async () => {
    await supervisor?.stopAll();
    approvals.reset();
    return { reset: true, agentsStopped: supervisor !== undefined };
  });
};
