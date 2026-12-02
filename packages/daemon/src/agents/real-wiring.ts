import { join } from "node:path";
import {
  createClaudeCodeAdapter,
  createCodexAdapter,
  createDefaultSessionHost,
} from "@kdsah-hq/adapters-agent";
import type { FetchLike } from "@kdsah-hq/adapters-git";
import { allowedDomains } from "@kdsah-hq/core";
import type { Agent, HqEvent, Logger, SandboxAdapter, SecretStore } from "@kdsah-hq/shared";
import type { AccountRepository } from "../accounts/repository.js";
import { passThroughGateRunner } from "../flow/pass-through-gates.js";
import { createProviderFactory, repoLocation } from "../git/providers.js";
import type { HqHome } from "../home.js";
import type { NetworkService } from "../network/network.js";
import type { ProjectRegistry } from "../projects/registry.js";
import { createLiteSandbox } from "../sandbox/lite/adapter.js";
import { createSbxSandbox } from "../sandbox/sbx/adapter.js";
import { runSbx, type SbxRunner } from "../sandbox/sbx/runner.js";
import type { AgentRuntime, AgentWiring } from "./supervisor.js";

/** What the daemon hands the real wiring once its services exist. */
export interface WiringContext {
  home: HqHome;
  registry: ProjectRegistry;
  accounts: AccountRepository;
  network: NetworkService;
  secrets: SecretStore;
  /** The daemon's bound port (known once it listens; read on use). */
  port: () => number;
  logger: Logger;
}

export interface RealWiringOptions {
  platform?: NodeJS.Platform;
  /** The sbx binary (default `sbx` on PATH). */
  sbxBinary?: string;
  /** Injected sbx runner (tests); default runs the binary. */
  sbxRunner?: SbxRunner;
  fetch?: FetchLike;
  /**
   * How often sbx sandboxes are brought up to date with their agents' allowlists and their blocked
   * requests are read (default 15 s): grants and expiries reach the sandbox within this time (§1.7).
   */
  sbxSyncMs?: number;
  /** PR polling interval (default 10 s: the provider's rate budget is shared by every project). */
  pollMs?: number;
}

/**
 * The daemon's real agent wiring (§1.6, P1-15): per project, the git provider from its remote and
 * connected account, the OS session host (tmux, or node-pty on Windows), and per agent the adapter
 * for its CLI and the sandbox for its mode (Lite or sbx). A project without an https remote on
 * GitHub or GitLab is not run by this daemon.
 */
export const createRealWiring = (
  ctx: WiringContext,
  options: RealWiringOptions = {},
): AgentWiring => {
  const providers = createProviderFactory({
    accounts: ctx.accounts,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const sbxBinary = options.sbxBinary ?? "sbx";
  const sbxRunner = options.sbxRunner ?? runSbx(sbxBinary);
  /** sbx sandboxes with their running agents, kept in step by the sync timer. */
  const synced = new Map<
    string,
    { sandbox: ReturnType<typeof createSbxSandbox>; agents: Map<string, Agent> }
  >();
  let syncing = false;

  const syncSbx = async (): Promise<void> => {
    if (syncing) return; // one pass at a time; a slow sbx never piles calls up
    syncing = true;
    try {
      for (const [projectId, { sandbox, agents }] of synced) {
        for (const agent of agents.values()) {
          try {
            await sandbox.applyNetwork(
              agent,
              allowedDomains(ctx.network.allowlistFor(projectId, agent.id)),
            );
            await sandbox.pollBlocked(agent);
          } catch (error) {
            ctx.logger.warn({ err: error, projectId, agentId: agent.id }, "sbx sync failed");
          }
        }
      }
    } finally {
      syncing = false;
    }
  };
  const timer = setInterval(() => {
    void syncSbx();
  }, options.sbxSyncMs ?? 15_000);
  timer.unref();

  return {
    pollMs: options.pollMs ?? 10_000,

    close() {
      clearInterval(timer);
      synced.clear();
    },

    forProject(projectId, tokens): AgentRuntime | undefined {
      const project = ctx.registry.get(projectId);
      const provider = providers.forProject(projectId, project);
      if (provider === undefined || project.remoteUrl === undefined) {
        ctx.logger.info(
          { projectId, location: repoLocation(project) },
          "project not run by this daemon (no https GitHub or GitLab remote)",
        );
        return undefined;
      }
      const local = (): string => `http://127.0.0.1:${String(ctx.port())}`;
      // From an sbx microVM, HQ on the host is host.docker.internal (ADR 0019).
      const hqUrl = (agent: Agent): string =>
        agent.sandboxMode === "sbx" ? `http://host.docker.internal:${String(ctx.port())}` : local();
      const tokenFor = (agentId: string): string => tokens.tokenFor(agentId);
      const workspaceOf = (agentId: string): string => join(ctx.home.agentsDir(projectId), agentId);
      const record = (event: HqEvent): void => {
        ctx.registry.runtime(projectId).store.append(event, { actor: "hq" });
      };
      const allowlistFor = (agentId: string) => ctx.network.allowlistFor(projectId, agentId);

      const claude = createClaudeCodeAdapter({ hqUrl, tokenFor });
      const codex = createCodexAdapter({ hqUrl, tokenFor, workspaceOf });
      const lite = createLiteSandbox({
        projectId,
        allowlistFor,
        record,
        hqUrl: local,
        logger: ctx.logger,
      });
      const sbxSandbox = createSbxSandbox({
        projectId,
        run: sbxRunner,
        binary: sbxBinary,
        hqPort: ctx.port,
        allowlistFor,
        secrets: ctx.secrets,
        record,
        logger: ctx.logger,
      });
      const agents = new Map<string, Agent>();
      synced.set(projectId, { sandbox: sbxSandbox, agents });
      // The sync timer follows the agents whose sandbox is set up, until they stop.
      const sbx: SandboxAdapter = {
        ...sbxSandbox,
        create: async (agent, workspace) => {
          const handle = await sbxSandbox.create(agent, workspace);
          agents.set(agent.id, agent);
          return handle;
        },
        // A session that outlived the daemon keeps its sandbox (and its rules, reconciled on the next
        // sync from what sbx really has, ADR 0019).
        reattach: (agent) => {
          agents.set(agent.id, agent);
          return Promise.resolve(true);
        },
        stop: async (agent) => {
          agents.delete(agent.id);
          await sbxSandbox.stop(agent);
        },
        destroy: async (agent) => {
          agents.delete(agent.id);
          await sbxSandbox.destroy(agent);
        },
      };

      return {
        adapterFor: (agent) => (agent.cli === "codex" ? codex : claude),
        sandboxFor: (agent) => (agent.sandboxMode === "sbx" ? sbx : lite),
        sessionHost: createDefaultSessionHost({
          hqRoot: ctx.home.root,
          projectId,
          logsDir: ctx.home.projectLogsDir(projectId),
          ...(options.platform === undefined ? {} : { platform: options.platform }),
          onError: (error, agentId) => {
            ctx.logger.warn({ err: error, projectId, agentId }, "agent session error");
          },
        }),
        provider,
        remote: project.remoteUrl,
        gateRunner: passThroughGateRunner,
      };
    },
  };
};
