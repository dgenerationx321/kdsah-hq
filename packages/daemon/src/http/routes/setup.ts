import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  HqError,
  hqErrorFromZod,
  ProjectIdSchema,
  SetupCloneBodySchema,
  SetupNewBodySchema,
  type Clock,
  type RegisterProjectConflict,
  type RegisterProjectResult,
  type SetupAccessView,
  type SetupStateView,
} from "@kdsah-hq/shared";
import type { AccountRepository } from "../../accounts/repository.js";
import type { ProviderFactory } from "../../git/providers.js";
import type { HqHome } from "../../home.js";
import type { TelegramService } from "../../notify/telegram.js";
import type { ProjectRegistry, RegisterOutcome } from "../../projects/registry.js";
import { runSetupChecks, type CheckEnv } from "../../setup/checks.js";
import { cloneRepository, newRepository } from "../../setup/repo.js";
import { finishSetup, setupState } from "../../setup/state.js";

export interface SetupRouteDeps {
  checkEnv?: () => CheckEnv;
  home: HqHome;
  registry: ProjectRegistry;
  accounts: AccountRepository;
  hasPasskey: () => boolean;
  telegram: TelegramService | undefined;
  providers: ProviderFactory | undefined;
  clock: Clock;
  /** Tests only: clone from a local bare repository (see `RepoSetupDeps.allowLocalRemotes`). */
  allowLocalRemotes?: boolean;
}

const SetupStateQuerySchema = z.strictObject({ project: ProjectIdSchema.optional() });

interface IdParams {
  id: string;
}

/** A registration's answer, as `POST /api/projects` gives it (201 / 200 / 409). */
export const sendRegistration = (reply: FastifyReply, outcome: RegisterOutcome) => {
  if (outcome.kind === "conflict") {
    const body: RegisterProjectConflict = {
      code: "PROJECT_REMOTE_EXISTS",
      message:
        outcome.reason === "same-id"
          ? `This folder is another copy of project ${outcome.existing.id} (${outcome.existing.repoRoot})`
          : `Project ${outcome.existing.id} (${outcome.existing.repoRoot}) already uses this remote`,
      existingId: outcome.existing.id as RegisterProjectConflict["existingId"],
      options: ["open-existing", "create-new"],
    };
    return reply.code(409).send(body);
  }
  const body: RegisterProjectResult = {
    project: outcome.project,
    created: outcome.kind === "created",
  };
  return reply.code(outcome.kind === "created" ? 201 : 200).send(body);
};

/**
 * The setup wizard's backend (§1.17, §2.3, ADR 0064): the prerequisite checks, what is already done,
 * connecting a repository by cloning it or creating it, the token's access and one-click branch
 * protection, and finishing. Registering a local folder is `POST /api/projects`.
 */
export const registerSetupRoutes = (app: FastifyInstance, deps: SetupRouteDeps): void => {
  const { registry } = deps;
  const providers = (): ProviderFactory => {
    if (deps.providers === undefined) {
      throw new HqError("NOT_FOUND", "Repository providers are not available in this daemon");
    }
    return deps.providers;
  };
  const repoDeps = () => ({
    home: deps.home,
    registry,
    accounts: deps.accounts,
    providers: providers(),
    ...(deps.allowLocalRemotes === true ? { allowLocalRemotes: true } : {}),
  });

  app.get("/api/setup/checks", async () => runSetupChecks(deps.checkEnv?.()));

  app.get("/api/setup/state", (request): Promise<SetupStateView> => {
    const query = SetupStateQuerySchema.safeParse(request.query);
    if (!query.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The setup state query is not valid", query.error);
    }
    return setupState(deps, query.data.project);
  });

  app.post("/api/setup/finish", () => ({ finishedAt: finishSetup(deps.home, deps.clock.now()) }));

  app.post("/api/setup/clone", async (request, reply) => {
    const parsed = SetupCloneBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod(
        "VALIDATION_FAILED",
        "The repository address is not valid",
        parsed.error,
      );
    }
    return sendRegistration(reply, await cloneRepository(repoDeps(), parsed.data));
  });

  app.post("/api/setup/new", async (request, reply) => {
    const parsed = SetupNewBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The new repository is not valid", parsed.error);
    }
    return sendRegistration(reply, await newRepository(repoDeps(), parsed.data));
  });

  /** The project's provider, counted as the user's own action (ADR 0020). */
  const providerOf = (id: string) => {
    const project = registry.get(id);
    const provider = providers().forProject(project.id, project);
    if (provider === undefined) {
      throw new HqError("CONFLICT", "This repository has no GitHub or GitLab https remote", {
        fix: "Add an https origin on GitHub or GitLab (git remote add origin https://…), then try again.",
      });
    }
    return provider.forUserAction?.() ?? provider;
  };

  app.post<{ Params: IdParams }>(
    "/api/setup/projects/:id/access",
    (request): Promise<SetupAccessView> => providerOf(request.params.id).checkAccess(),
  );

  // One click from the wizard (§1.11): provider-side protection of the default branch. It only narrows
  // what can reach the branch, so no passkey; it is logged.
  app.post<{ Params: IdParams }>("/api/setup/projects/:id/protect", async (request) => {
    const provider = providerOf(request.params.id);
    await provider.protectDefaultBranch();
    request.log.info({ projectId: request.params.id }, "default branch protected from setup");
    return provider.checkAccess();
  });
};
