import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  claudeConfigPath,
  isClaudeFolderTrusted,
  createClaudeCodeAdapter,
  createCodexAdapter,
  createDefaultSessionHost,
  hqGitDir,
  setClaudeFolderTrust,
  writePrivate,
} from "@kdsah-hq/adapters-agent";
import type { FetchLike } from "@kdsah-hq/adapters-git";
import { allowedDomains } from "@kdsah-hq/core";
import type { Agent, HqEvent, Logger, SandboxAdapter, SecretStore } from "@kdsah-hq/shared";
import type { AccountRepository } from "../accounts/repository.js";
import { httpsCloneUrl } from "../accounts/select.js";
import { createChecksRunner } from "../checks/runner.js";
import { createProviderFactory, type ProviderFactory } from "../git/providers.js";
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
  /** The daemon's provider factory (shared with the setup routes, ADR 0064); built here when absent. */
  providers?: ProviderFactory;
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
  /**
   * Marks a local Claude Code workspace trusted in Claude Code's config (OQ-14). Default: the user's
   * real `~/.claude.json`; tests inject their own.
   */
  trustFolder?: (dir: string, trusted: boolean) => void;
  /** Reads the trust back (ADR 0075). Default: the user's real `~/.claude.json`; tests inject their own. */
  isFolderTrusted?: (dir: string) => boolean | undefined;
}

/** Agents synced at once per pass: one hung sbx call must not hold up every other sandbox. */
const SYNC_PARALLEL = 4;
/** The HQ port an sbx agent's config points at; a session started for another port cannot reach HQ. */
const HQ_PORT_FILE = "sbx-hq-port";

/**
 * The daemon's real agent wiring (§1.6, P1-15, ADR 0022): per project, the git provider from its
 * remote and connected account, the OS session host (tmux, or node-pty on Windows), and per agent
 * the adapter for its CLI and the sandbox for its mode (Lite or sbx). A project without a GitHub or
 * GitLab remote that agents can reach over https is not run by this daemon.
 */
export const createRealWiring = (
  ctx: WiringContext,
  options: RealWiringOptions = {},
): AgentWiring => {
  // An injected fetch (tests) builds its own factory; otherwise the daemon's shared one.
  const providers =
    options.fetch === undefined
      ? (ctx.providers ?? createProviderFactory({ accounts: ctx.accounts }))
      : createProviderFactory({ accounts: ctx.accounts, fetch: options.fetch });
  const sbxBinary = options.sbxBinary ?? "sbx";
  const sbxRunner = options.sbxRunner ?? runSbx(sbxBinary);
  const trustFolder =
    options.trustFolder ??
    ((dir: string, trusted: boolean) => {
      setClaudeFolderTrust(claudeConfigPath(), dir, trusted);
    });
  const isFolderTrusted =
    options.isFolderTrusted ?? ((dir: string) => isClaudeFolderTrusted(claudeConfigPath(), dir));
  /** sbx sandboxes with their running agents, kept in step by the sync timer. */
  const synced = new Map<
    string,
    {
      sandbox: ReturnType<typeof createSbxSandbox>;
      agents: Map<string, Agent>;
      serial: <T>(agentId: string, work: () => Promise<T>) => Promise<T>;
    }
  >();
  const unwiredLogged = new Set<string>();

  const syncSbx = async (): Promise<void> => {
    const work: (() => Promise<void>)[] = [];
    for (const [projectId, { sandbox, agents, serial }] of synced) {
      for (const agentId of agents.keys()) {
        work.push(() =>
          serial(agentId, async () => {
            const agent = agents.get(agentId); // stopped meanwhile: nothing to do
            if (agent === undefined) return;
            try {
              await sandbox.applyNetwork(
                agent,
                allowedDomains(ctx.network.allowlistFor(projectId, agent.id)),
              );
              await sandbox.pollBlocked(agent);
            } catch (error) {
              ctx.logger.warn({ err: error, projectId, agentId }, "sbx sync failed");
            }
          }),
        );
      }
    }
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(SYNC_PARALLEL, work.length) }, async () => {
        while (next < work.length) {
          const job = work[next];
          next += 1;
          await job?.();
        }
      }),
    );
  };
  let pass: Promise<void> | undefined;
  const timer = setInterval(() => {
    // One pass at a time; a slow sbx never piles calls up.
    pass ??= syncSbx().finally(() => {
      pass = undefined;
    });
  }, options.sbxSyncMs ?? 15_000);
  timer.unref();

  return {
    pollMs: options.pollMs ?? 10_000,

    async close() {
      clearInterval(timer);
      await pass; // nothing writes after the daemon stops
      synced.clear();
    },

    forProject(projectId, tokens): AgentRuntime | undefined {
      const project = ctx.registry.get(projectId);
      const provider = providers.forProject(projectId, project);
      const clone = httpsCloneUrl(project.remoteUrl);
      if (provider === undefined || clone === undefined) {
        if (!unwiredLogged.has(projectId)) {
          unwiredLogged.add(projectId);
          ctx.logger.warn(
            { projectId, provider: project.provider },
            "project not run by this daemon: its remote is not a GitHub or GitLab repository reachable over https or SSH",
          );
        }
        return undefined;
      }
      unwiredLogged.delete(projectId);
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

      const claude = createClaudeCodeAdapter({
        hqUrl,
        tokenFor,
        trustFolder,
        isFolderTrusted,
      });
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
      // Per agent, sandbox changes and sync passes run one after another, so a pass never finishes
      // on a sandbox that was stopped or removed meanwhile.
      const chains = new Map<string, Promise<unknown>>();
      const serial = <T>(agentId: string, work: () => Promise<T>): Promise<T> => {
        const run = (chains.get(agentId) ?? Promise.resolve()).then(work);
        chains.set(
          agentId,
          run.catch(() => undefined),
        );
        return run;
      };
      synced.set(projectId, { sandbox: sbxSandbox, agents, serial });
      const sbx: SandboxAdapter = {
        ...sbxSandbox,
        create: (agent, workspace) =>
          serial(agent.id, async () => {
            const handle = await sbxSandbox.create(agent, workspace);
            writePrivate(join(hqGitDir(workspace), HQ_PORT_FILE), String(ctx.port()));
            agents.set(agent.id, agent);
            return handle;
          }),
        // A session that outlived the daemon keeps its sandbox (its rules are reconciled from what sbx
        // really has on the next sync) — unless HQ now listens on another port than its config says.
        reattach: (agent, workspace) =>
          serial(agent.id, () => {
            let port: string | undefined;
            try {
              port = readFileSync(join(hqGitDir(workspace), HQ_PORT_FILE), "utf8").trim();
            } catch {
              port = undefined;
            }
            if (port !== String(ctx.port())) return Promise.resolve(false);
            agents.set(agent.id, agent);
            return Promise.resolve(true);
          }),
        stop: (agent) =>
          serial(agent.id, async () => {
            agents.delete(agent.id);
            await sbxSandbox.stop(agent);
          }),
        destroy: (agent) =>
          serial(agent.id, async () => {
            agents.delete(agent.id);
            await sbxSandbox.destroy(agent);
          }),
      };

      return {
        adapterFor: (agent) => (agent.cli === "codex" ? codex : claude),
        sandboxFor: (agent) => (agent.sandboxMode === "sbx" ? sbx : lite),
        // ADR 0032: API-key accounts are billed per token and count against budgets.
        billingOf: (agent) =>
          agent.accountId !== undefined && ctx.accounts.kinds()[agent.accountId] === "api_key"
            ? "api"
            : "subscription",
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
        // Agents clone and push over https with HQ's credential helper, whatever the user's remote is.
        remote: clone.url,
        // HQ's own checks at each PR head (ADR 0029); gate agents come with the gate pipeline (P2-11).
        gateRunner: createChecksRunner({
          cloneDir: join(ctx.home.projectDir(projectId), "checks"),
          authorOf: (pr) => {
            const engine = ctx.registry.runtime(projectId).engine;
            const task = Object.values(engine.state("tasks")).find((t) => t.prNumber === pr.number);
            const agent =
              task?.assignee === undefined ? undefined : engine.state("agents")[task.assignee];
            return agent === undefined
              ? undefined
              : { workspace: workspaceOf(agent.id), sandboxMode: agent.sandboxMode };
          },
          config: () => ctx.registry.config(projectId),
        }),
      };
    },
  };
};
