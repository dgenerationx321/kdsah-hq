import {
  HqError,
  type Clock,
  type Logger,
  type Notification,
  type NotificationAction,
  type NotificationSettings,
  type Notifier,
} from "@kdsah-hq/shared";
import { createBotApi, redact, type BotApi } from "./api.js";
import { formatMessage, shouldSend } from "./format.js";
import { readUpdate, updateIdOf } from "./updates.js";

/** What the notifier reads each time (the token from SecretStore, the rest from this machine's settings). */
export interface TelegramConfig {
  /** The bot token; undefined until the user connects a bot. */
  token: string | undefined;
  /** The paired chat; undefined until pairing. */
  chatId: number | undefined;
  notifications: NotificationSettings;
  /** Which bot this is (an opaque id, e.g. the account), handed back to `onPaired`. */
  bot?: string;
}

export interface TelegramNotifierOptions {
  config: () => Promise<TelegramConfig>;
  /** Persists the paired chat (this machine's settings); the code itself is never stored. */
  onPaired: (chatId: number, bot: string | undefined) => Promise<void>;
  /** The local UI's address, for links in messages (a function when the port is known only later). */
  uiBase: string | (() => string);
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

/** A listener for buttons; the tap is answered once it has finished. */
export type ActionListener = (a: NotificationAction) => void | Promise<void>;

export interface TelegramNotifier extends Notifier {
  /** Starts long polling (no public URL needed); calling it again restarts cleanly. */
  start(): void;
  stop(): Promise<void>;
  /**
   * Opens pairing: a one-time code the user sends to the bot from a private chat within ten minutes.
   * Refused (NOTIFY_FAILED) when no bot is connected or Telegram refuses its token.
   */
  beginPairing(): Promise<Pairing>;
  /** Whether a pairing code is waiting now. */
  pairing(): boolean;
  onAction(fn: ActionListener): void;
}

const PAIRING_MS = 10 * 60_000;
/** Letters and digits that cannot be mistaken for each other (no 0/O, 1/I/L). */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/**
 * Telegram behind the Notifier seam (§1.18; ADR 0062): notifications to the paired chat (per-event
 * toggles, quiet hours), long polling for its stop-and-go buttons, and pairing with a one-time code.
 * Nothing is ever approved from Telegram. The bot token stays in the API client: every logged error is
 * redacted. Taps from before HQ started (or for another bot) are skipped, never replayed.
 */
export const createTelegramNotifier = (options: TelegramNotifierOptions): TelegramNotifier => {
  const { clock, logger } = options;
  const listeners: ActionListener[] = [];
  let generation = 0;
  let loop: Promise<void> | undefined;
  let abort: AbortController | undefined;
  /** The open pairing code, for the bot (token) it was opened with: another bot never accepts it. */
  let code: { value: string; expires: number; token: string } | undefined;
  /** Where reading resumes, for the bot it belongs to (update ids are per bot). */
  let cursor: { token: string; offset: number } | undefined;
  let lastToken: string | undefined;

  const apiFor = (token: string): BotApi =>
    createBotApi({
      token,
      ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });

  const openCode = (token?: string): string | undefined => {
    if (code === undefined) return undefined;
    if (token !== undefined && code.token !== token) return undefined;
    if (code.expires <= clock.now().getTime()) {
      code = undefined;
      return undefined;
    }
    return code.value;
  };

  const warn = (what: string, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    logger?.warn({ err: redact(message, lastToken) }, what);
  };

  /**
   * Skips everything already waiting for this bot (taps made while HQ was off, or before a restart):
   * they are history, never actions to run now.
   */
  const skipBacklog = async (api: BotApi, token: string, signal: AbortSignal): Promise<void> => {
    const last = await api.getUpdates(-1, 0, signal);
    const id = last.length === 0 ? undefined : updateIdOf(last.at(-1));
    cursor = { token, offset: id === undefined ? 0 : id + 1 };
  };

  /** Still the same bot and the same paired chat (an unpair or a new bot may come during a long poll). */
  const stillPaired = async (cfg: TelegramConfig): Promise<boolean> => {
    const now = await options.config();
    return now.token === cfg.token && now.chatId !== undefined && now.chatId === cfg.chatId;
  };

  const handle = async (
    api: BotApi,
    raw: unknown[],
    cfg: TelegramConfig & { token: string },
    signal: AbortSignal,
  ): Promise<void> => {
    const chatId = cfg.chatId;
    for (const item of raw) {
      const id = updateIdOf(item);
      // Every update read is acknowledged, odd ones too, so none is delivered again.
      if (id !== undefined && cursor !== undefined) cursor.offset = Math.max(cursor.offset, id + 1);
      const update = readUpdate(item, chatId, openCode(cfg.token));
      if (update === undefined || update.kind === "skip") continue;
      if (update.kind === "pair") {
        try {
          await options.onPaired(update.chatId, cfg.bot);
        } catch (error) {
          // Not saved: the code stays open, so the user can send it again.
          warn("The paired chat could not be saved", error);
          continue;
        }
        code = undefined;
        await api
          .sendMessage(
            {
              chat_id: update.chatId,
              text: "KDSah-HQ is paired with this chat. It will tell you what needs you; decisions stay in your browser.",
            },
            signal,
          )
          .catch((error: unknown) => {
            warn("Telegram pairing reply failed", error);
          });
        continue;
      }
      // Unpaired (or another bot connected) while this poll waited: the tap is from a chat no longer
      // paired, so it is dropped like any other chat's.
      if (!(await stillPaired(cfg))) continue;
      let ok = true;
      for (const fn of listeners) {
        try {
          await fn(update.action);
        } catch (error) {
          ok = false;
          warn("A Telegram button could not be carried out", error);
        }
      }
      const said = !ok
        ? "HQ could not do that; open HQ in your browser."
        : update.action.kind === "emergency-stop" || update.action.kind === "emergency-stop-all"
          ? "Stopped"
          : "Done";
      await api.answerCallbackQuery(update.callbackId, said, signal).catch((error: unknown) => {
        warn("Telegram button reply failed", error);
      });
    }
  };

  /** One poll; returns how long to wait before the next (ms), or -1 after an error. */
  const pollOnce = async (signal: AbortSignal): Promise<number> => {
    const cfg = await options.config();
    if (cfg.token === undefined) return 5_000;
    lastToken = cfg.token;
    const api = apiFor(cfg.token);
    // Nothing to listen for: no paired chat and no pairing open.
    if (cfg.chatId === undefined && openCode(cfg.token) === undefined) return 5_000;
    try {
      if (cursor?.token !== cfg.token) await skipBacklog(api, cfg.token, signal);
      const raw = await api.getUpdates(cursor?.offset ?? 0, options.pollSeconds ?? 25, signal);
      await handle(api, raw, { ...cfg, token: cfg.token }, signal);
    } catch (error) {
      if (signal.aborted) return 0;
      warn("Telegram polling failed; trying again", error);
      return -1;
    }
    return 0;
  };

  const run = async (gen: number): Promise<void> => {
    const current = (): boolean => gen === generation;
    let backoff = 1_000;
    while (current()) {
      const controller = new AbortController();
      abort = controller;
      const wait = await pollOnce(controller.signal).catch((error: unknown) => {
        warn("Telegram polling stopped unexpectedly; trying again", error);
        return -1;
      });
      if (!current()) break;
      // -1: an error (back off up to 30 s); >0: nothing to do yet; 0: poll again now.
      const pause = wait < 0 ? backoff : wait;
      backoff = wait < 0 ? Math.min(30_000, backoff * 2) : 1_000;
      // A wake-up (pairing opened, stop) that came during the poll ends the wait at once.
      if (pause > 0 && !controller.signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, pause);
          controller.signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
  };

  const stop = async (): Promise<void> => {
    generation += 1;
    abort?.abort();
    const running = loop;
    loop = undefined;
    await running;
  };

  return {
    async send(n: Notification) {
      const cfg = await options.config();
      if (cfg.token === undefined || cfg.chatId === undefined) return;
      if (!shouldSend(n, cfg.notifications, clock.now())) return;
      lastToken = cfg.token;
      const { text, keyboard } = formatMessage(
        n,
        typeof options.uiBase === "string" ? options.uiBase : options.uiBase(),
      );
      try {
        await apiFor(cfg.token).sendMessage({
          chat_id: cfg.chatId,
          text,
          reply_markup: { inline_keyboard: keyboard },
          link_preview_options: { is_disabled: true },
        });
      } catch (error) {
        warn("A Telegram notification could not be sent", error);
      }
    },
    onAction(fn) {
      listeners.push(fn);
    },
    start() {
      // One poller at a time: a previous one ends at its next check (Telegram allows one long poll).
      generation += 1;
      abort?.abort();
      const gen = generation;
      const previous = loop;
      loop = (async () => {
        await previous;
        if (gen === generation) await run(gen);
      })();
    },
    stop,
    async beginPairing() {
      const cfg = await options.config();
      if (cfg.token === undefined) {
        throw new HqError("NOTIFY_FAILED", "No Telegram bot is connected yet", {
          fix: "Paste the token BotFather gave you in Settings first.",
        });
      }
      lastToken = cfg.token;
      // A bad token would hand out a code that can never work: ask Telegram first.
      let botUsername: string | undefined;
      try {
        botUsername = (await apiFor(cfg.token).getMe()).username;
      } catch (error) {
        if (error instanceof HqError) throw error;
        throw new HqError("NOTIFY_FAILED", redact(String(error), cfg.token));
      }
      let value = "";
      for (let i = 0; i < 6; i += 1) {
        value += CODE_LETTERS[Math.floor(options.random() * CODE_LETTERS.length)] ?? "A";
      }
      const expires = clock.now().getTime() + PAIRING_MS;
      code = { value, expires, token: cfg.token };
      // Wake the poller: it listens now even with no chat paired.
      abort?.abort();
      return {
        code: value,
        expiresAt: new Date(expires).toISOString(),
        ...(botUsername === undefined ? {} : { botUsername }),
      };
    },
    pairing: () => openCode() !== undefined,
  };
};
