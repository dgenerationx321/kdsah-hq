import type { FastifyInstance } from "fastify";
import { signinQueue } from "@kdsah-hq/core";
import { ConnectAccountSchema, hqErrorFromZod, type AccountKind } from "@kdsah-hq/shared";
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
    return reply.code(201).send(await repo.connect(parsed.data));
  });

  app.get("/api/accounts", async () => repo.list());

  /** The "Sign in agents" queue (§1.6): agents whose CLI login is not done yet, in hiring order. */
  app.get<{ Params: { id: string } }>("/api/projects/:id/signin-queue", async (request) => {
    const runtime = registry.runtime(registry.get(request.params.id).id);
    const kinds: Record<string, AccountKind> = {};
    for (const a of await repo.list()) kinds[a.id] = a.kind;
    return signinQueue(runtime.engine.state("agents"), runtime.engine.state("signins"), kinds);
  });
};
