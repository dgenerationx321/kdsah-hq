import type { FastifyInstance } from "fastify";
import { signinQueue } from "@kdsah-hq/core";
import { ConnectAccountSchema, hqErrorFromZod } from "@kdsah-hq/shared";
import type { AccountRepository } from "../../accounts/repository.js";
import type { ProjectRegistry } from "../../projects/registry.js";

/**
 * Accounts and agent sign-in (§2.3, §1.6, ADR 0010): `POST /api/accounts` connects one — the secret goes straight to the
 * SecretStore — and `GET /api/accounts` lists them for Settings. Neither ever returns a secret.
 */
export const registerAccountRoutes = (
  app: FastifyInstance,
  repo: AccountRepository,
  registry: ProjectRegistry,
): void => {
  app.post("/api/accounts", async (request, reply) => {
    const parsed = ConnectAccountSchema.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The account is not valid", parsed.error);
    }
    // A per-project token must name a project HQ knows (NOT_FOUND otherwise).
    if (parsed.data.projectId !== undefined) registry.get(parsed.data.projectId);
    return reply.code(201).send(await repo.connect(parsed.data));
  });

  app.get("/api/accounts", async () => repo.list());

  /** The "Sign in agents" queue (§1.6): agents whose CLI login is not done yet, in hiring order. */
  app.get<{ Params: { id: string } }>("/api/projects/:id/signin-queue", (request) => {
    const runtime = registry.runtime(registry.get(request.params.id).id);
    // Kinds come from global.db alone: the queue never needs (or waits on) the keychain.
    return signinQueue(
      runtime.engine.state("agents"),
      runtime.engine.state("signins"),
      repo.kinds(),
    );
  });
};
