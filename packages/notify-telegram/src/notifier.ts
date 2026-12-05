import type {
  Clock,
  Logger,
  Notification,
  NotificationAction,
  NotificationSettings,
  Notifier,
} from "@kdsah-hq/shared";
import { createBotApi, redact, type BotApi } from "./api.js";
import { formatMessage, shouldSend } from "./format.js";
import { readUpdate } from "./updates.js";

/** What the notifier reads each time (the token from SecretStore, the rest from this machine's settings). */
export interface TelegramConfig {
  /** The bot token; undefined until the user connects a bot. */
  token: string | undefined;
  /** The paired chat; undefined until pairing. */
  chatId: number | undefined;
  notifications: NotificationSettings;
}

export interface TelegramNotifierOptions {
  config: () => Promise<TelegramConfig>;
  /** Persists the paired chat (this machine's settings); the code itself is never stored. */
  onPaired: (chatId: number) => Promise<void>;
  /** The local UI's address, for links in messages. */
  uiBase: string;
  clock: Clock;
  logger?: Logger;
  /** A random source for pairing codes (crypto in production). */
  random: () => number;
  /** The Bot API's address and fetch (a fake in tests). */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Seconds a long poll waits (25 in production; short in tests). */
  pollSeconds?: number;
}

export interface Pairing {
  code: string;
  expiresAt: string;
  botUsername?: string;
}

export interface TelegramNotifier extends Notifier {
  /** Starts long polling (no public URL needed); safe to call again after `stop`. */
  start(): void;
  stop(): Promise<void>;
  /** Opens pairing: a one-time code the user sends to the bot within ten minutes. */
  beginPairing(): Promise<Pairing>;
  /** Whether a pairing code is waiting now. */
  pairing(): boolean;
}

const PAIRING_MS = 10 * 60_000;
/** Letters and digits that cannot be mistaken for each other (no 0/O, 1/I/L). */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/**
 * Telegram behind the Notifier seam (§1.18; ADR 0062): notifications to the paired chat (per-event
 * toggles, quiet hours), long polling for its two kinds of buttons — pause / resume a project, emergency
 * stop — and pairing with a one-time code. Nothing is ever approved from Telegram. The bot token stays
 * in the API client: every logged error is redacted.
 */
export const createTelegramNotifier = (options: TelegramNotifierOptions): TelegramNotifier => {
  const { clock, logger } = options;
  const listeners: ((a: NotificationAction) => void)[] = [];
  let running = false;
  const isRunning = (): boolean => running;
  let loop: Promise<void> | undefined;
  let abort: AbortController | undefined;
  let code: { value: string; expires: number } | undefined;
  let offset = 0;

  const apiFor = (token: string): BotApi =>
    createBotApi({
      token,
      ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });

  const openCode = (): string | undefined => {
    if (code === undefined) return undefined;
    if (code.expires <= clock.now().getTime()) {
      code = undefined;
      return undefined;
    }
    return code.value;
  };

  const warn = (what: string, error: unknown, token: string | undefined): void => {
    const message = error instanceof Error ? error.message : String(error);
    logger?.warn({ err: redact(message, token) }, what);
  };

  const pollOnce = async (signal: AbortSignal): Promise<number> => {
    const cfg = await options.config();
    if (cfg.token === undefined) return 5_000;
    const api = apiFor(cfg.token);
    const pairingCode = openCode();
    // Nothing to listen for: no paired chat and no pairing open.
    if (cfg.chatId === undefined && pairingCode === undefined) return 5_000;
    let raw: unknown[];
    try {
      raw = await api.getUpdates(offset, options.pollSeconds ?? 25, signal);
    } catch (error) {
      if (signal.aborted) return 0;
      warn("Telegram polling failed; trying again", error, cfg.token);
      return -1;
    }
    for (const item of raw) {
      const update = readUpdate(item, cfg.chatId, pairingCode);
      if (update === undefined) continue;
      offset = Math.max(offset, update.updateId + 1);
      if (update.kind === "pair") {
        code = undefined;
        await options.onPaired(update.chatId);
        await api
          .sendMessage({
            chat_id: update.chatId,
            text: "KDSah-HQ is paired with this chat. It will tell you what needs you; decisions stay in your browser.",
          })
          .catch((error: unknown) => {
            warn("Telegram pairing reply failed", error, cfg.token);
          });
      } else if (update.kind === "action") {
        for (const fn of listeners) fn(update.action);
        await api
          .answerCallbackQuery(
            update.callbackId,
            update.action.kind === "emergency-stop" ? "Stopping" : "Done",
          )
          .catch((error: unknown) => {
            warn("Telegram button reply failed", error, cfg.token);
          });
      }
    }
    return 0;
  };

  const run = async (): Promise<void> => {
    let backoff = 1_000;
    while (running) {
      abort = new AbortController();
      const wait = await pollOnce(abort.signal).catch((error: unknown) => {
        warn("Telegram polling stopped unexpectedly; trying again", error, undefined);
        return -1;
      });
      // (Read through a function: stop() may have run while this poll waited.)
      if (!isRunning()) break;
      // -1: an error (back off up to 30 s); >0: nothing to do yet; 0: poll again now.
      const pause = wait < 0 ? backoff : wait;
      backoff = wait < 0 ? Math.min(30_000, backoff * 2) : 1_000;
      // A wake-up (pairing opened, stop) that came during the poll ends the wait at once.
      const signal = abort.signal;
      if (pause > 0 && !signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, pause);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
  };

  return {
    async send(n: Notification) {
      const cfg = await options.config();
      if (cfg.token === undefined || cfg.chatId === undefined) return;
      if (!shouldSend(n, cfg.notifications, clock.now())) return;
      const { text, keyboard } = formatMessage(n, options.uiBase);
      try {
        await apiFor(cfg.token).sendMessage({
          chat_id: cfg.chatId,
          text,
          reply_markup: { inline_keyboard: keyboard },
          disable_web_page_preview: true,
        });
      } catch (error) {
        warn("A Telegram notification could not be sent", error, cfg.token);
      }
    },
    onAction(fn) {
      listeners.push(fn);
    },
    start() {
      if (running) return;
      running = true;
      loop = run();
    },
    async stop() {
      running = false;
      abort?.abort();
      await loop;
      loop = undefined;
    },
    async beginPairing() {
      const cfg = await options.config();
      let value = "";
      for (let i = 0; i < 6; i += 1) {
        value += CODE_LETTERS[Math.floor(options.random() * CODE_LETTERS.length)] ?? "A";
      }
      const expires = clock.now().getTime() + PAIRING_MS;
      code = { value, expires };
      // Wake the poller: it listens now even with no chat paired.
      abort?.abort();
      let botUsername: string | undefined;
      if (cfg.token !== undefined) {
        try {
          botUsername = (await apiFor(cfg.token).getMe()).username;
        } catch (error) {
          warn("Telegram could not name the bot", error, cfg.token);
        }
      }
      return {
        code: value,
        expiresAt: new Date(expires).toISOString(),
        ...(botUsername === undefined ? {} : { botUsername }),
      };
    },
    pairing: () => openCode() !== undefined,
  };
};
