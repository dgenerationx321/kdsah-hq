import type { Writable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { HqError, type Clock, type SecretStore } from "@kdsah-hq/shared";
import { createAccountRepository, type AccountRepository } from "../accounts/repository.js";
import { createApprovalService } from "../approvals/approval-service.js";
import { withPasskeyWindow, type WindowedApprovals } from "../approvals/passkey-window.js";
import { readPasskeyWindow, updateMachineSettings } from "../settings/machine.js";
import { createPasskeyStore } from "../approvals/passkey-store.js";
import { randomToken } from "../crypto.js";
import { ensureHome, type HqHome } from "../home.js";
import { buildServer } from "../http/server.js";
import { createTerminalMirrors } from "../terminals/mirrors.js";
import { createNetworkService, type NetworkService } from "../network/network.js";
import { createSkillContext } from "../skills/context.js";
import { createStackService } from "../setup/stack.js";
import { createTelegramService } from "../notify/telegram.js";
import { createProviderFactory, type ProviderFactory } from "../git/providers.js";
import type { TerminalStreams } from "../ws/hub.js";
import { DailyFileStream } from "../log/daily-file-stream.js";
import { createLogger, type DaemonLogger } from "../log/logger.js";
import { createSecretRegistry, type SecretRegistry } from "../log/secret-registry.js";
import {
  createAgentSupervisor,
  type AgentSupervisor,
  type AgentWiring,
} from "../agents/supervisor.js";
import type { WiringContext } from "../agents/real-wiring.js";
import { createProjectRegistry, type ProjectRegistry } from "../projects/registry.js";
import { createKeychainSecretStore } from "../secrets/keychain.js";
import { openGlobalDb, type GlobalDb } from "../storage/global/open-global-db.js";
import type { CheckEnv } from "../setup/checks.js";
import type { WsHubOptions } from "../ws/hub.js";
import { readDaemonFile, removeDaemonFileIfOwned, writeDaemonFile } from "./daemon-file.js";
import { pingDaemon } from "./discover.js";
import { acquireDaemonLock, type DaemonLock } from "./lock.js";
import { isPidAlive } from "./pid.js";

export const DEFAULT_PORT = 7420;

export interface StartDaemonOptions {
  home: HqHome;
  version: string;
  /** Default 7420; 0 picks a free port (tests). */
  port?: number;
  clock?: Clock;
  /** How often ended grants are revoked (default 30 s). */
  grantSweepMs?: number;
  logLevel?: string;
  /** Overrides the daily log files (tests). */
  logStream?: Writable;
  /** WebSocket tuning (tests). */
  ws?: WsHubOptions;
  /** Machine facts for the setup checks (tests). */
  checkEnv?: () => CheckEnv;
  /**
   * How agents, sessions and git providers are wired per project: a wiring (tests), or a factory that
   * builds one from the daemon's services (the real wiring, `main.ts`).
   */
  agents?: AgentWiring | ((ctx: WiringContext) => AgentWiring);
  /** Overrides every projection's snapshot interval (tests). */
  snapshotEvery?: number;
  /** Where secrets live; the OS keychain by default (tests inject an in-memory store). */
  secretStore?: SecretStore;
  /** The machine's agent limit when no agents run here (tests); the supervisor's own otherwise. */
  machineMax?: number;
  /** The web UI's built files (tests); the installed `@kdsah-hq/ui` package's by default. */
  uiDist?: string;
  /**
   * Git providers per project and repository creation (tests inject fakes); built from the connected
   * accounts by default and shared by the agents' wiring and the setup routes (ADR 0064).
   */
  providers?: ProviderFactory;
  /** Tests only: the setup wizard may clone a local bare repository instead of an https address. */
  allowLocalRemotes?: boolean;
  /** Telegram's Bot API address and long-poll seconds (tests point it at a fake). */
  telegram?: { baseUrl: string; pollSeconds?: number };
}

export interface RunningDaemon {
  /** Network access per agent (§1.7). */
  network: NetworkService;
  /** Always 127.0.0.1 (§1.3); exposed so tests can assert it. */
  host: string;
  port: number;
  url: string;
  localToken: string;
  browserToken: string;
  logger: DaemonLogger;
  secrets: SecretRegistry;
  /** Connected accounts (metadata in global.db, secrets in the SecretStore). */
  accounts: AccountRepository;
  /** Passkey approvals (ADR 0011). */
  approvals: WindowedApprovals;
  globalDb: GlobalDb;
  registry: ProjectRegistry;
  supervisor: AgentSupervisor | undefined;
  /** Graceful, idempotent stop (§1.4). */
  stop(reason?: string): Promise<void>;
  /** Resolves once the daemon has fully stopped, whoever asked. */
  stopped: Promise<void>;
}

const systemClock: Clock = { now: () => new Date() };

const listen = async (app: FastifyInstance, port: number): Promise<number> => {
  try {
    await app.listen({ host: "127.0.0.1", port });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
      throw new HqError("PORT_IN_USE", `Port ${String(port)} is already used by another program`, {
        cause: error,
        fix: "Pick another port: npx kdsah-hq --port 8420",
      });
    }
    throw error;
  }
  const address = app.server.address();
  if (address === null || typeof address === "string" || address.address !== "127.0.0.1") {
    throw new HqError("INTERNAL", "The daemon must listen on 127.0.0.1 only");
  }
  return address.port;
};

/**
 * Starts the one daemon for this machine (§1.3, §1.4): lock, global.db, HTTP on 127.0.0.1, then
 * `daemon.json`. Anything that fails part-way is undone, so a failed start leaves nothing behind.
 */
export const startDaemon = async (options: StartDaemonOptions): Promise<RunningDaemon> => {
  const { home, version } = options;
  const clock = options.clock ?? systemClock;
  ensureHome(home);

  const secrets = createSecretRegistry();
  const ownStream =
    options.logStream === undefined
      ? new DailyFileStream({ dir: home.logsDir, name: "daemon", clock, secrets })
      : undefined;
  const stream = ownStream ?? options.logStream;
  if (stream === undefined) throw new HqError("INTERNAL", "No log stream");
  const logger = createLogger({
    stream,
    clock,
    ...(options.logLevel === undefined ? {} : { level: options.logLevel }),
  });

  const undo: (() => void | Promise<void>)[] = [];
  // Runs last (first pushed): the log file closes after everything else has logged.
  if (ownStream !== undefined) {
    undo.push(
      () =>
        new Promise<void>((resolve) => {
          ownStream.end(() => {
            resolve();
          });
        }),
    );
  }
  const unwind = async (): Promise<void> => {
    for (const step of undo.splice(0).reverse()) {
      try {
        await step();
      } catch (error) {
        logger.port.error({ err: error }, "cleanup step failed");
      }
    }
  };

  try {
    const lock: DaemonLock = await acquireDaemonLock(home.daemonLock, {
      pid: process.pid,
      now: () => clock.now(),
      isAlive: isPidAlive,
      probe: async () => {
        const info = readDaemonFile(home.daemonJson);
        return info !== undefined && (await pingDaemon(info));
      },
      advertisedPid: () => readDaemonFile(home.daemonJson)?.pid,
    });
    undo.push(() => {
      lock.release();
    });

    const globalDb = openGlobalDb(home.globalDb);
    undo.push(() => {
      globalDb.close();
    });
    let boundPortForApprovals = 0;
    // How long one passkey approval lasts is this machine's setting (OQ-36, ADR 0082). Anything but
    // "every time" is said in the log at each start: the file is read only now.
    const initialWindow = readPasskeyWindow(home);
    if (initialWindow !== "always") {
      logger.port.warn(
        { window: initialWindow },
        "passkey approvals last longer than one decision",
      );
    }
    const approvals = withPasskeyWindow(
      createApprovalService({
        store: createPasskeyStore(globalDb),
        clock,
        port: () => boundPortForApprovals,
        logger: logger.port,
      }),
      {
        clock,
        initial: initialWindow,
        persist: (window) => {
          updateMachineSettings(home, { approvals: { passkeyWindow: window } });
        },
      },
    );
    const secretStore = options.secretStore ?? createKeychainSecretStore({ registry: secrets });
    const accounts = createAccountRepository({ globalDb, secrets: secretStore, clock });
    const providers = options.providers ?? createProviderFactory({ accounts });

    const registry = createProjectRegistry({
      home,
      globalDb,
      clock,
      logger: logger.port,
      ...(options.snapshotEvery === undefined ? {} : { snapshotEvery: options.snapshotEvery }),
    });
    undo.push(() => {
      registry.closeAll();
    });

    // Skill delivery (§1.10): one context per daemon, so package files are read once per change
    // and one third-party skill is fetched at a time.
    const skills = createSkillContext({ cacheDir: home.skillsCacheDir });
    // Detected stack domains join the network only once the user allows them (OQ-20, ADR 0065).
    const stack = createStackService({ registry, skills });
    const network = createNetworkService({
      registry,
      clock,
      logger: logger.port,
      stackDomainsOf: (id) => stack.allowed(id),
    });
    // §1.7: one-hour grants end on time even while nobody is looking.
    const sweeper = setInterval(() => {
      network.sweepExpired();
    }, options.grantSweepMs ?? 30_000);
    sweeper.unref();
    undo.push(() => {
      clearInterval(sweeper);
    });
    const mirrors = createTerminalMirrors(logger.port);
    undo.push(() => {
      mirrors.closeAll();
    });
    let boundPort = 0;
    const wiring =
      typeof options.agents === "function"
        ? options.agents({
            home,
            registry,
            accounts,
            network,
            secrets: secretStore,
            port: () => boundPort,
            logger: logger.port,
            providers,
          })
        : options.agents;
    const supervisor =
      wiring === undefined
        ? undefined
        : createAgentSupervisor({
            home,
            registry,
            wiring,
            logger: logger.port,
            skills,
            canStartAgents: () => approvals.hasPasskey(),
            mirrors,
            aiAccounts: () => accounts.aiAccounts(),
          });
    undo.push(() => supervisor?.stop());
    const terminals: TerminalStreams | undefined =
      supervisor === undefined
        ? undefined
        : {
            subscribe: (projectId, agentId, fn) => {
              const host = supervisor.sessionHostFor(projectId);
              return host === undefined
                ? undefined
                : mirrors.subscribe(projectId, agentId, host, fn);
            },
          };

    // Telegram (§1.18, ADR 0063): links in messages point at this daemon's own address.
    const telegram = createTelegramService({
      home,
      registry,
      supervisor,
      accounts,
      secrets,
      clock,
      logger: logger.port,
      uiBase: () => `http://localhost:${String(boundPort)}`,
      ...(options.telegram === undefined
        ? {}
        : {
            baseUrl: options.telegram.baseUrl,
            ...(options.telegram.pollSeconds === undefined
              ? {}
              : { pollSeconds: options.telegram.pollSeconds }),
          }),
    });
    undo.push(() => telegram.stop());

    const tokens = { local: randomToken(), browser: randomToken() };
    secrets.add(tokens.local);
    secrets.add(tokens.browser);

    let requestStop: () => void = () => undefined;
    const app = await buildServer({
      logger: logger.pino,
      tokens,
      port: () => boundPort,
      registry,
      home,
      accounts,
      approvals,
      onShutdown: () => {
        requestStop();
      },
      ...(options.ws === undefined ? {} : { ws: options.ws }),
      ...(options.checkEnv === undefined ? {} : { checkEnv: options.checkEnv }),
      ...(supervisor === undefined ? {} : { supervisor }),
      ...(terminals === undefined ? {} : { terminals }),
      ...(options.machineMax === undefined ? {} : { machineMax: options.machineMax }),
      ...(options.uiDist === undefined ? {} : { uiDist: options.uiDist }),
      network,
      clock,
      telegram,
      providers,
      stack,
      ...(options.allowLocalRemotes === true ? { allowLocalRemotes: true } : {}),
    });
    undo.push(() => app.close());
    boundPort = await listen(app, options.port ?? DEFAULT_PORT);
    boundPortForApprovals = boundPort;
    // A racing starter may have taken a stale-looking lock over while we started; then it wins.
    if (!lock.isHeld()) {
      throw new HqError(
        "DAEMON_STARTING",
        "Another KDSah-HQ daemon took over while this one started",
        {
          fix: "Run the command again; it will use the running daemon.",
        },
      );
    }

    writeDaemonFile(home.daemonJson, {
      version: 1,
      pid: process.pid,
      port: boundPort,
      startedAt: clock.now().toISOString(),
      cliVersion: version,
      localToken: tokens.local,
    });
    undo.push(() => {
      removeDaemonFileIfOwned(home.daemonJson, tokens.local);
    });

    let resolveStopped: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => {
      resolveStopped = resolve;
    });
    let stopping: Promise<void> | undefined;
    const stop = (reason = "requested"): Promise<void> => {
      stopping ??= (async () => {
        logger.port.info({ reason }, "daemon stopping");
        await unwind();
        logger.port.info({ reason }, "daemon stopped");
        resolveStopped();
      })();
      return stopping;
    };
    requestStop = () => {
      void stop("shutdown route");
    };

    logger.port.info({ port: boundPort, version }, "daemon started");
    telegram.start();

    // §2.5 recovery on start: every wired project is reconciled with its provider and its agents are
    // restarted where needed; then PRs are polled. A failing project is logged, not fatal, and its
    // recovery is retried by the poller until it succeeds.
    if (supervisor !== undefined) {
      for (const project of registry.list()) {
        if (!supervisor.isWired(project.id)) continue;
        try {
          await supervisor.recover(project.id);
        } catch (error) {
          logger.port.warn(
            { err: error, projectId: project.id },
            "recovery failed for project; polling will retry it",
          );
        }
      }
      supervisor.startPolling();
    }
    return {
      host: "127.0.0.1",
      port: boundPort,
      url: `http://127.0.0.1:${String(boundPort)}`,
      localToken: tokens.local,
      browserToken: tokens.browser,
      logger,
      secrets,
      accounts,
      approvals,
      globalDb,
      registry,
      supervisor,
      network,
      stop,
      stopped,
    };
  } catch (error) {
    logger.port.error({ err: error }, "daemon failed to start");
    await unwind();
    throw error;
  }
};
