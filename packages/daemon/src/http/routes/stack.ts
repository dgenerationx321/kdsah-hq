import type { FastifyInstance } from "fastify";
import {
  DecideStackDomainsBodySchema,
  HqError,
  hqErrorFromZod,
  type StackView,
} from "@kdsah-hq/shared";
import type { WindowedApprovals } from "../../approvals/passkey-window.js";
import type { ProjectRegistry } from "../../projects/registry.js";
import type { StackService } from "../../setup/stack.js";

interface IdParams {
  id: string;
}

/**
 * Detected stack domains (§1.7 "confirmed at setup", OQ-20, ADR 0065): what was detected and decided,
 * and the user's decisions. Allowing a domain widens what agents may reach, so it needs a passkey bound
 * to exactly these decisions; denying applies at once.
 */
export const registerStackRoutes = (
  app: FastifyInstance,
  deps: { registry: ProjectRegistry; approvals: WindowedApprovals; stack: StackService },
): void => {
  const { registry, approvals, stack } = deps;

  app.get<{ Params: IdParams }>("/api/projects/:id/stack", (request): StackView =>
    stack.view(registry.get(request.params.id).id),
  );

  app.post<{ Params: IdParams }>("/api/projects/:id/stack/domains", async (request) => {
    const project = registry.get(request.params.id);
    const parsed = DecideStackDomainsBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The decisions are not valid", parsed.error);
    }
    const { decisions, approval } = parsed.data;
    const { widens } = stack.check(project.id, decisions);
    let passkeyId: string | undefined;
    if (widens) {
      const binding = stack.binding(project.id, decisions);
      // Without a proof only the user's passkey window may let it through (ADR 0082).
      if (approval === undefined && !approvals.skips(binding)) {
        throw new HqError("APPROVAL_REQUIRED", "Allowing these domains needs your passkey", {
          fix: "Confirm with your passkey (Windows Hello, Touch ID or a security key).",
        });
      }
      ({ passkeyId } = await approvals.verify(approval, binding));
      // Decided elsewhere while the passkey was asked: these decisions were measured against old state.
      if (!stack.check(project.id, decisions).widens) {
        throw new HqError("CONFLICT", "These domains were decided while you were confirming", {
          fix: "Open the list again and decide on what it shows now.",
        });
      }
    }
    registry.runtime(project.id).store.appendMany(
      [
        ...(passkeyId === undefined
          ? []
          : [{ type: "approval.confirmed" as const, scope: "stack" as const, passkeyId }]),
        {
          type: "stack.domains.decided" as const,
          decisions: decisions.map((d) => ({ ...d, domain: d.domain.toLowerCase() })),
        },
      ],
      { actor: "user" },
    );
    return stack.view(project.id);
  });
};
