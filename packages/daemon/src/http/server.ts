import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import type { Logger as Pino } from "pino";
import type { AccountRepository } from "../accounts/repository.js";
import { defaultMachineMax } from "../agents/scheduling.js";
import { limitsView } from "../projects/lobby.js";
import type { AgentSupervisor } from "../agents/supervisor.js";
import type { WindowedApprovals } from "../approvals/passkey-window.js";
import type { HqHome } from "../home.js";
import { registerHookRoutes } from "../hooks/route.js";
import { registerMcpRoutes } from "../mcp/route.js";
import type { ProjectRegistry } from "../projects/registry.js";
import { registerWsHub, type TerminalStreams, type WsHubOptions } from "../ws/hub.js";
import type { NetworkService } from "../network/network.js";
import type { Clock, LimitsView } from "@kdsah-hq/shared";
import type { CheckEnv } from "../setup/checks.js";
import { registerAuth, type DaemonTokens } from "./auth.js";
import { registerErrorHandling } from "./errors.js";
import { registerAccountRoutes } from "./routes/accounts.js";
import { registerEmergencyRoutes } from "./routes/emergency.js";
import { registerPrRoutes } from "./routes/prs.js";
import { registerTaskRoutes } from "./routes/tasks.js";
import { registerSettingsRoutes } from "./routes/settings.js";
import { registerMachineSettingsRoutes } from "./routes/machine-settings.js";
import { registerNetworkRoutes } from "./routes/network.js";
import { registerTelegramRoutes } from "./routes/telegram.js";
import type { TelegramService } from "../notify/telegram.js";
import type { ProviderFactory } from "../git/providers.js";
import { registerGitCredentialRoute } from "./routes/git-credential.js";
import { registerActionRoutes } from "./routes/actions.js";
import { registerInputRoutes } from "./routes/input.js";
import { registerLeadChatRoutes } from "./routes/lead-chat.js";
import { registerApprovalRoutes } from "./routes/approvals.js";
import { registerStackRoutes } from "./routes/stack.js";
import type { StackService } from "../setup/stack.js";
import { registerPasskeyPage } from "./routes/passkey-page.js";
import { defaultUiDist, registerUiRoutes } from "./routes/ui.js";
import { registerDaemonRoutes } from "./routes/daemon.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerSetupRoutes } from "./routes/setup.js";

const systemClock: Clock = { now: () => new Date() };

export interface ServerDeps {
  logger: Pino;
  tokens: DaemonTokens;
  /** The bound port (known only after listen when port 0 is used). */
  port: () => number;
  registry: ProjectRegistry;
  /** Passkey approvals for every approval point (ADR 0011). */
  approvals: WindowedApprovals;
  /** Connected accounts (`POST`/`GET /api/accounts`). */
  accounts: AccountRepository;
  /** HQ's home folder (the guard keeps agents out of it and finds their workspaces). */
  home: HqHome;
  onShutdown: () => void;
  ws?: WsHubOptions;
  /** Machine facts for the setup checks (tests inject a fake machine). */
  checkEnv?: () => CheckEnv;
  /** Runs agents and the PR flow for wired projects (absent: no agents run). */
  supervisor?: AgentSupervisor;
  /** Each agent's effective allowlist for the guard (§1.7). */
  network?: NetworkService;
  clock?: Clock;
  /** Agents' terminal streams for the WebSocket (ADR 0012). */
  terminals?: TerminalStreams;
  /** The machine's agent limit when no supervisor runs (tests). */
  machineMax?: number;
  /** The web UI's built files (ADR 0046); the installed `@kdsah-hq/ui` package's by default. */
  uiDist?: string;
  /** Telegram notifications and pairing (ADR 0063). */
  telegram?: TelegramService;
  /** Git providers per project and repository creation (the setup wizard, ADR 0064). */
  providers?: ProviderFactory;
  /** Tests only: the wizard may clone a local bare repository. */
  allowLocalRemotes?: boolean;
  /** Detected stack domains and the user's decisions (OQ-20, ADR 0065). */
  stack?: StackService;
}

/** The daemon's HTTP + WebSocket API (§2.3). Routes are added task by task. */
export const buildServer = async (deps: ServerDeps): Promise<FastifyInstance> => {
  const loggerInstance: FastifyBaseLogger = deps.logger;
  const app: FastifyInstance = Fastify({
    loggerInstance,
    // The CLI and UI send small JSON bodies; uploads (PRD files) get their own limit later.
    bodyLimit: 1024 * 1024,
    // On stop, end every open connection (including half-open WebSocket upgrades) so a stuck
    // client can never keep the daemon from shutting down.
    forceCloseConnections: true,
  });
  registerErrorHandling(app);
  registerAuth(app, deps.tokens, deps.port);
  // Agents running on this machine across the projects it runs (ADR 0045).
  const limits = (): LimitsView =>
    limitsView(
      deps.registry,
      deps.registry
        .list()
        .map((p) => p.id)
        .filter((id) => deps.supervisor?.isWired(id) !== false),
      deps.supervisor?.machineMax ?? deps.machineMax ?? defaultMachineMax(),
    );
  registerProjectRoutes(
    app,
    deps.registry,
    (projectId) => {
      const host = deps.supervisor?.sessionHostFor(projectId);
      return host === undefined ? null : { kind: host.kind, survivesRestart: host.survivesRestart };
    },
    (projectId) => deps.network?.allowlistsOf(projectId) ?? {},
    (projectId) => deps.network?.configError(projectId) ?? null,
    limits,
    deps.supervisor,
  );
  registerDaemonRoutes(app, deps.onShutdown);
  registerSetupRoutes(app, {
    ...(deps.checkEnv === undefined ? {} : { checkEnv: deps.checkEnv }),
    home: deps.home,
    registry: deps.registry,
    accounts: deps.accounts,
    hasPasskey: () => deps.approvals.hasPasskey(),
    telegram: deps.telegram,
    providers: deps.providers,
    clock: deps.clock ?? systemClock,
    ...(deps.allowLocalRemotes === true ? { allowLocalRemotes: true } : {}),
    runsAgents: (projectId) => deps.supervisor?.isWired(projectId) === true,
    blockedReason: (projectId) => deps.supervisor?.recoveryError(projectId),
  });
  registerPasskeyPage(app, deps.tokens, deps.port);
  registerUiRoutes(app, { distDir: deps.uiDist ?? defaultUiDist(), port: deps.port });
  registerHookRoutes(app, deps.registry, {
    home: deps.home,
    port: deps.port,
    ...(deps.network === undefined ? {} : { network: deps.network }),
    detectRateLimit: (projectId, agentId, hook, payload) => {
      deps.supervisor?.detectRateLimit(projectId, agentId, hook, payload);
    },
    recordUsage: (projectId, agentId, transcriptPath, sessionId) => {
      deps.supervisor?.recordUsage(projectId, agentId, transcriptPath, sessionId);
    },
  });
  const supervisor = deps.supervisor;
  const machineMax = (): number => supervisor?.machineMax ?? deps.machineMax ?? defaultMachineMax();
  registerMcpRoutes(
    app,
    deps.registry,
    (projectId, agentId) => {
      supervisor?.wake(projectId, agentId);
    },
    machineMax,
    deps.home,
    {
      // The agents' wiring has the project's provider; without one, the daemon's own factory.
      provider: (projectId) =>
        supervisor?.providerFor(projectId) ??
        deps.providers?.forProject(projectId, deps.registry.get(projectId)),
      reconcile: (projectId) => {
        supervisor?.reconcile(projectId).catch(() => undefined);
      },
    },
  );
  registerActionRoutes(
    app,
    deps.registry,
    deps.supervisor,
    deps.approvals,
    deps.clock ?? systemClock,
    machineMax,
    deps.home,
  );
  registerApprovalRoutes(app, {
    approvals: deps.approvals,
    registry: deps.registry,
    supervisor: deps.supervisor,
    ...(deps.stack === undefined ? {} : { stack: deps.stack }),
  });
  if (deps.stack !== undefined) {
    registerStackRoutes(app, {
      registry: deps.registry,
      approvals: deps.approvals,
      stack: deps.stack,
    });
  }
  registerEmergencyRoutes(app, deps.registry, deps.supervisor);
  registerTaskRoutes(app, deps.registry, deps.supervisor);
  registerPrRoutes(app, deps.registry, deps.supervisor);
  registerSettingsRoutes(app, {
    registry: deps.registry,
    approvals: deps.approvals,
    supervisor: deps.supervisor,
  });
  registerNetworkRoutes(app, { registry: deps.registry, network: deps.network });
  registerMachineSettingsRoutes(app, {
    home: deps.home,
    registry: deps.registry,
    supervisor: deps.supervisor,
  });
  registerTelegramRoutes(app, deps.telegram);
  registerInputRoutes(app, deps.registry, deps.home, deps.supervisor);
  registerLeadChatRoutes(app, { registry: deps.registry, supervisor: deps.supervisor });
  registerAccountRoutes(app, deps.accounts, deps.registry);
  registerGitCredentialRoute(app, deps.registry, deps.accounts);
  await registerWsHub(app, deps.registry, deps.ws, deps.terminals, limits);
  return app;
};
