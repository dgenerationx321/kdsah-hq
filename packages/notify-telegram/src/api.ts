import { z } from "zod";
import { HqError } from "@kdsah-hq/shared";

/**
 * The Telegram Bot API, as HQ uses it (§1.18): only outbound HTTPS calls — long polling, no webhook and
 * no public URL. The Bot API puts the bot token in the URL path, so it must never reach an error, a log
 * line or an event: every message that leaves this module goes through `redact` first.
 */

/**
 * A bot token as BotFather gives it: the bot's number, a colon, then letters, digits, `_` and `-`. Only
 * such tokens are used, so none can hold characters a URL would rewrite (and `redact` then miss).
 */
export const TelegramTokenSchema = z.string().regex(/^\d{3,20}:[A-Za-z0-9_-]{30,100}$/u, {
  error: "must be the token BotFather gave you, like 123456789:AAE…",
});

/** Takes the token out of any text. */
export const redact = (text: string, token: string | undefined): string => {
  if (token === undefined || token === "") return text;
  return text.split(token).join("[redacted]");
};

export interface InlineButton {
  text: string;
  callback_data: string;
}

export interface SendMessage {
  chat_id: number;
  text: string;
  reply_markup?: { inline_keyboard: InlineButton[][] };
  link_preview_options?: { is_disabled: boolean };
}

export interface BotApi {
  /** The bot's own name (to show the user which bot to message). */
  getMe(signal?: AbortSignal): Promise<{ id: number; username?: string }>;
  /**
   * Waits up to `timeout` seconds for updates from `offset` (long polling). A negative offset returns
   * only the last updates and forgets the ones before (used to skip what came while HQ was off).
   */
  getUpdates(offset: number, timeout: number, signal?: AbortSignal): Promise<unknown[]>;
  sendMessage(message: SendMessage, signal?: AbortSignal): Promise<void>;
  answerCallbackQuery(id: string, text: string, signal?: AbortSignal): Promise<void>;
}

export interface BotApiOptions {
  token: string;
  /** The Bot API's address (a fake one in tests). */
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** How long a call may take beyond what it asked Telegram to wait (a dead connection never hangs HQ). */
const SLACK_MS = 10_000;
const CALL_MS = 15_000;

/** A Bot API client; errors are HqErrors with the token taken out of their message. */
export const createBotApi = (options: BotApiOptions): BotApi => {
  const { token } = options;
  const base = (options.baseUrl ?? "https://api.telegram.org").replace(/\/$/u, "");
  const doFetch = options.fetch ?? fetch;
  const call = async (
    method: string,
    body: unknown,
    signal: AbortSignal | undefined,
    limitMs: number,
  ): Promise<unknown> => {
    const timeout = AbortSignal.timeout(limitMs);
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    let res: Response;
    try {
      res = await doFetch(`${base}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: combined,
      });
    } catch (error) {
      // The caller stopped it (HQ shutting down, pairing woke the poller): not a failure.
      if (signal?.aborted === true) throw error;
      const message = timeout.aborted
        ? "the call timed out"
        : error instanceof Error
          ? error.message
          : String(error);
      throw new HqError(
        "NOTIFY_FAILED",
        redact(`Telegram could not be reached: ${message}`, token),
        {
          fix: "Check this computer's internet connection; HQ tries again by itself.",
        },
      );
    }
    let json: { ok?: unknown; result?: unknown; description?: unknown; error_code?: unknown };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new HqError(
        "NOTIFY_FAILED",
        `Telegram answered ${method} with something that is not JSON`,
      );
    }
    if (json.ok !== true) {
      const description = typeof json.description === "string" ? json.description : res.statusText;
      // A wrong token is refused (401); a malformed one is not found (404). Either way: paste it again.
      // Never an UNAUTHORIZED: that would read as the browser's own session failing.
      const badToken = res.status === 401 || res.status === 404 || json.error_code === 401;
      throw new HqError(
        "NOTIFY_FAILED",
        redact(`Telegram refused ${method}: ${description}`, token),
        badToken
          ? {
              fix: "The bot token is not valid: paste the token BotFather gave you again in Settings.",
            }
          : {},
      );
    }
    return json.result;
  };
  return {
    async getMe(signal) {
      const r = (await call("getMe", {}, signal, CALL_MS)) as { id?: unknown; username?: unknown };
      return {
        id: typeof r.id === "number" ? r.id : 0,
        ...(typeof r.username === "string" ? { username: r.username } : {}),
      };
    },
    async getUpdates(offset, timeout, signal) {
      const r = await call(
        "getUpdates",
        { offset, timeout, allowed_updates: ["message", "callback_query"] },
        signal,
        timeout * 1000 + SLACK_MS,
      );
      return Array.isArray(r) ? (r as unknown[]) : [];
    },
    async sendMessage(message, signal) {
      await call("sendMessage", message, signal, CALL_MS);
    },
    async answerCallbackQuery(id, text, signal) {
      await call("answerCallbackQuery", { callback_query_id: id, text }, signal, CALL_MS);
    },
  };
};
