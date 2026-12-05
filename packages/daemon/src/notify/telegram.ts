import { randomInt } from "node:crypto";
import {
  createTelegramNotifier,
  type Pairing,
  type TelegramConfig,
  type TelegramNotifier,
} from "@kdsah-hq/notify-telegram";
import type { Clock, Logger, NotificationAction, TelegramStatus } from "@kdsah-hq/shared";
import type { AccountRepository } from "../accounts/repository.js";
import type { AgentSupervisor } from "../agents/supervisor.js";
import type { HqHome } from "../home.js";
import type { SecretRegistry } from "../log/secret-registry.js";
import {
  emergencyStopAll,
  emergencyStopProject,
  pauseProject,
  resumeProject,
} from "../projects/control.js";
import type { ProjectRegistry } from "../projects/registry.js";
import {
  readMachineSettings,
  readTelegramPairing,
  updateMachineSettings,
} from "../settings/machine.js";
import { notificationFor } from "./map.js";

export interface TelegramService {
  /** Starts polling and watching every project's events; call once the daemon listens. */
  start(): void;
  stop(): Promise<void>;
  status(): Promise<TelegramStatus>;
  /** Opens pairing (NOTIFY_FAILED when no bot is connected or Telegram refuses its token). */
  beginPairing(): Promise<Pairing>;
  /** Forgets the paired chat; nothing is sent until the user pairs again. */
  unpair(): void;
}

export interface TelegramServiceOptions {
  home: HqHome;
  registry: ProjectRegistry;
  supervisor: AgentSupervisor | undefined;
  accounts: AccountRepository;
  /** Every secret read here is added, so the token never reaches a log line. */
  secrets: SecretRegistry;
  clock: Clock;
  logger: Logger;
  /** The local UI's address (the port is known once the daemon listens). */
  uiBase: () => string;
  /** The Bot API's address (a fake in tests). */
  baseUrl?: string;
  /** Seconds a long poll waits (tests use short ones). */
  pollSeconds?: number;
  /** How often new projects are picked up (default 5 s). */
  rescanMs?: number;
}

/**
 * The daemon's side of Telegram (§1.18; ADR 0063): the bot is the newest connected Telegram account
 * (its token only in SecretStore), the paired chat and the notification choices live in this machine's
 * settings. Live events of every project become notifications; the buttons run the very code the UI's
 * pause, resume and emergency-stop buttons run. Nothing is approved from Telegram.
 */
export const createTelegramService = (options: TelegramServiceOptions): TelegramService => {
  const { home, registry, supervisor, accounts, secrets, logger } = options;
  /** The token of one account, read once (the keychain is slow and may prompt). */
  let cached: { accountId: string; token: string | undefined } | undefined;
  let botUsername: string | undefined;

  const tokenOf = async (accountId: string): Promise<string | undefined> => {
    if (cached?.accountId === accountId) return cached.token;
    const token = await accounts.secretOf(accountId).catch((error: unknown) => {
      logger.warn({ err: error }, "The Telegram bot token could not be read");
      return undefined;
    });
    if (token !== undefined) secrets.add(token);
    cached = { accountId, token };
    return token;
  };

  const config = async (): Promise<TelegramConfig & { accountId?: string }> => {
    const notifications = readMachineSettings(home).notifications;
    const accountId = accounts.latestWithSecret("telegram");
    if (accountId === undefined) return { token: undefined, chatId: undefined, notifications };
    const pairing = readTelegramPairing(home);
    // A chat paired through another bot does not count: a new bot is paired again.
    const chatId = pairing?.accountId === accountId ? pairing.chatId : undefined;
    return { accountId, token: await tokenOf(accountId), chatId, notifications };
  };

  const notifier: TelegramNotifier = createTelegramNotifier({
    config,
    onPaired(chatId) {
      const accountId = accounts.latestWithSecret("telegram");
      if (accountId === undefined) {
        return Promise.reject(new Error("The Telegram bot was removed while pairing"));
      }
      updateMachineSettings(home, {
        telegram: { accountId, chatId, ...(botUsername === undefined ? {} : { botUsername }) },
      });
      logger.info({ accountId }, "Telegram chat paired");
      return Promise.resolve();
    },
    uiBase: options.uiBase,
    clock: options.clock,
    logger,
    random: () => randomInt(0, 2 ** 31) / 2 ** 31,
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
    ...(options.pollSeconds === undefined ? {} : { pollSeconds: options.pollSeconds }),
  });

  const act = async (a: NotificationAction): Promise<void> => {
    logger.info({ action: a }, "Telegram button");
    switch (a.kind) {
      case "pause":
        pauseProject(registry, a.projectId);
        return;
      case "resume":
        resumeProject(registry, a.projectId);
        return;
      case "emergency-stop":
        await emergencyStopProject(registry, supervisor, a.projectId);
        return;
      case "emergency-stop-all":
        await emergencyStopAll(registry, supervisor);
        return;
    }
  };
  notifier.onAction(act);

  /** One subscription per project, to live events only (history is never sent). */
  const watched = new Map<string, () => void>();
  const watch = (): void => {
    for (const project of registry.list()) {
      if (watched.has(project.id)) continue;
      try {
        const unsubscribe = registry.runtime(project.id).store.subscribe((event) => {
          // The project's name and status now: a pause shows Resume, an active one Pause.
          let current;
          try {
            current = registry.get(project.id);
          } catch {
            return;
          }
          const n = notificationFor(event, {
            id: current.id,
            name: current.name,
            status: current.status === "paused" ? "paused" : "active",
          });
          if (n !== undefined) void notifier.send(n);
        });
        watched.set(project.id, unsubscribe);
      } catch (error) {
        logger.warn(
          { err: error, projectId: project.id },
          "Telegram cannot watch this project yet",
        );
      }
    }
  };
  let rescan: ReturnType<typeof setInterval> | undefined;

  return {
    start() {
      watch();
      rescan ??= setInterval(watch, options.rescanMs ?? 5_000);
      rescan.unref();
      notifier.start();
    },
    async stop() {
      if (rescan !== undefined) clearInterval(rescan);
      rescan = undefined;
      for (const unsubscribe of watched.values()) unsubscribe();
      watched.clear();
      await notifier.stop();
    },
    async status() {
      const cfg = await config();
      const pairing = readTelegramPairing(home);
      const paired = cfg.chatId !== undefined;
      const name = paired ? pairing?.botUsername : botUsername;
      return {
        connected: cfg.token !== undefined,
        paired,
        pairingOpen: notifier.pairing(),
        ...(name === undefined ? {} : { botUsername: name }),
      };
    },
    async beginPairing() {
      const pairing = await notifier.beginPairing();
      botUsername = pairing.botUsername;
      return pairing;
    },
    unpair() {
      if (readTelegramPairing(home) === undefined) return;
      updateMachineSettings(home, { telegram: undefined });
      logger.info("Telegram chat unpaired");
    },
  };
};
