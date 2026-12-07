import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  HqError,
  hqErrorFromZod,
  ProjectIdSchema,
  SetupCloneBodySchema,
  SetupNewBodySchema,
  SetupTestRunBodySchema,
  type Clock,
  type RegisterProjectConflict,
  type RegisterProjectResult,
  type SetupAccessView,
  type SetupStateView,
} from "@kdsah-hq/shared";
import type { AccountRepository } from "../../accounts/repository.js";
import { accountFor } from "../../accounts/select.js";
import { repoLocation, type ProviderFactory } from "../../git/providers.js";
import type { HqHome } from "../../home.js";
import type { TelegramService } from "../../notify/telegram.js";
import type { ProjectRegistry, RegisterOutcome } from "../../projects/registry.js";
import { runSetupChecks, type CheckEnv } from "../../setup/checks.js";
import { cloneRepository, newRepository } from "../../setup/repo.js";
import { finishSetup, setupState } from "../../setup/state.js";
import { cancelTestRunEvents, testRunEvents } from "../../setup/test-run.js";
import { readMachineSettings } from "../../settings/machine.js";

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
  /** Whether HQ runs the project's agents (absent: none run here). */
  runsAgents: (projectId: string) => boolean;
  /** Why the project's agents cannot run right now (ADR 0070). */
  blockedReason?: (projectId: string) => string | undefined;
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

  // The setup test run (§1.17, OQ-32, ADR 0067): one task for the lead, before the PRD.
  app.post<{ Params: IdParams }>("/api/projects/:id/setup/test-run", async (request, reply) => {
    const project = registry.get(request.params.id);
    const parsed = SetupTestRunBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The README line is not valid", parsed.error);
    }
    const runtime = registry.runtime(project.id);
    if ((runtime.engine.state("spec").current?.inputs.length ?? 0) > 0) {
      throw new HqError("CONFLICT", "The PRD is already given: the lead is working on the spec", {
        fix: "The test run comes before the PRD; this project goes straight on to its spec.",
      });
    }
    // Without a token HQ cannot reach the repository, so the lead would never start (ADR 0070); the
    // repository step comes first in the wizard, so this is said first.
    const location = repoLocation(project);
    if (
      location !== undefined &&
      accountFor(
        (await deps.accounts.list()).filter((a) => a.provider === location.kind),
        project.id,
        location.host,
      ) === undefined
    ) {
      throw new HqError("CONFLICT", `Connect a ${location.host} token for this repository first`, {
        fix:
          location.kind === "gitlab"
            ? "Open the Repository step and connect a project access token with the api and write_repository scopes."
            : "Open the Repository step and connect a fine-grained token with Contents and Pull requests (read and write).",
      });
    }
    if (!deps.hasPasskey()) {
      throw new HqError("CONFLICT", "Agents start only once you have a passkey", {
        fix: "Create your passkey in the wizard first.",
      });
    }
    if (deps.accounts.aiAccounts().length === 0) {
      throw new HqError("CONFLICT", "Connect an AI account first", {
        fix: "The lead needs a Claude or ChatGPT/OpenAI account to work with.",
      });
    }
    if (readMachineSettings(deps.home).sandboxMode === null) {
      throw new HqError("CONFLICT", "Choose where agents run first", {
        fix: "Pick Docker Sandboxes or Lite in the wizard.",
      });
    }
    if (!deps.runsAgents(project.id)) {
      throw new HqError("CONFLICT", "HQ runs no agents for this repository yet", {
        fix: "Give it a GitHub or GitLab https remote and connect a token for it.",
      });
    }
    if (project.status === "paused") {
      throw new HqError("CONFLICT", "The project is paused", {
        fix: "Resume it, then start the test run.",
      });
    }
    const events = testRunEvents(
      runtime.engine.state("tasks"),
      runtime.engine.state("taskNumbers"),
      parsed.data.line,
    );
    runtime.store.appendMany(events, { actor: "user" });
    const created = events[0];
    return reply.code(201).send({ taskId: created?.type === "task.created" ? created.taskId : "" });
  });

  // Cancelling it (OQ-33): no passkey, it only stops work.
  app.post<{ Params: IdParams }>("/api/projects/:id/setup/test-run/cancel", (request) => {
    const project = registry.get(request.params.id);
    const runtime = registry.runtime(project.id);
    runtime.store.appendMany(
      cancelTestRunEvents(runtime.engine.state("tasks"), runtime.engine.state("actions")),
      { actor: "user" },
    );
    return { cancelled: true };
  });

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
